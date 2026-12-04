"""The single worker: claims outbox jobs (analyze, execute, verify), writes a heartbeat, derives alerts.

Run:  uv run python -m twoleaf.app.worker
A job claimed by a worker that died is handed out again after 60 s; idempotency keys stop double effects.
A job that raises is put back with a growing pause and tried up to MAX_ATTEMPTS times; then the incident
is escalated so it never sits in EXECUTING forever.
"""

import os
import threading
import time
import traceback

from twoleaf.app.config import build

STALE_SECONDS = 15
VERIFY_DELAY = float(os.environ.get("TWOLEAF_VERIFY_DELAY", "3"))  # stands in for the 5-min hold (simulated)
MAX_ATTEMPTS = 3  # a job that raises is retried; after this many tries the incident is escalated to a human
RETRY_BACKOFF = float(os.environ.get("TWOLEAF_RETRY_BACKOFF", "2"))  # seconds before the 2nd try, doubling after


def handle(job: dict) -> str:
    service = build()[0]
    p = job["payload"]
    if job["kind"] == "analyze":
        inc = service.analyze(p["key"], p.get("agent"))
        return f"incident {inc['id']} {inc['state']}" if inc else "no incident"
    if job["kind"] == "execute":
        return str(service.run_action(p)["note"])
    if job["kind"] == "verify":
        time.sleep(VERIFY_DELAY)
        return service.run_verification(p).get("summary", "")
    raise ValueError(f"unknown job kind {job['kind']}")


def _beat(stop: threading.Event) -> None:
    store = build()[1]
    while not stop.wait(2):  # its own thread: a long AI call must not make the worker look dead
        store.heartbeat("worker")


def run(name: str = "worker", once: bool = False) -> None:
    _, store, reasoning = build()
    store.heartbeat("worker")
    stop = threading.Event()
    threading.Thread(target=_beat, args=(stop,), daemon=True).start()
    try:
        _loop(name, once, store, reasoning)
    finally:
        stop.set()


def _loop(name: str, once: bool, store, reasoning) -> None:
    while True:
        job = store.claim(name)
        if job is None:
            if once:
                return
            time.sleep(0.3)
            continue
        try:
            note = handle(job)
            store.finish(job["id"], True, note)
            store.set_setting("ai_status", reasoning.status())  # the API shows what the worker's AI did
        except Exception as e:  # noqa: BLE001 - a failed job is recorded, the worker keeps going
            error = f"{type(e).__name__}: {e}"
            attempts = job["attempts"] + 1  # claim() counted this attempt; the row was read before that
            incident = job["payload"].get("incident")
            if attempts < MAX_ATTEMPTS:
                # 14A: an interrupted job is retried. Retrying is safe because run_action checks the
                # idempotency key first, so an effect that already happened is never applied again.
                delay = RETRY_BACKOFF * 2 ** (attempts - 1)
                store.release(job["id"], error, delay)
                store.append(incident, f"job/{job['id']}", "job_retry_scheduled", name,
                             {"kind": job["kind"], "attempt": attempts, "of": MAX_ATTEMPTS,
                              "retry_in_s": delay, "error": error})
                continue
            store.finish(job["id"], False, error)
            store.append(incident, f"job/{job['id']}", "job_failed", name,
                         {"kind": job["kind"], "attempts": attempts, "error": error,
                          "trace": traceback.format_exc()[-1500:]})
            build()[0].job_gave_up(job["kind"], job["payload"], attempts, error)


def alerts(store) -> list[dict]:
    """Firing alerts derived from open incidents (burn-rate tiers) and from the platform itself."""
    out = []
    for inc in store.incidents():
        if inc["state"] == "RESOLVED":
            continue
        obs = inc["analysis"]["observe"]
        tiers = obs["tiers"][obs["active_assumption"]]
        fired = [t for t in tiers if t.get("fires")]
        out.append({"alert": "SLOBurnRate", "incident": inc["id"], "severity": inc["severity"],
                    "state": "firing", "burn_rate": round(obs["user_visible"]["burn_rate"], 2),
                    "tiers_firing": [t["tier"] for t in fired], "summary": inc["title"]})
    q = store.queue_stats()
    hb = store.heartbeats().get("worker")
    if hb is None or hb > STALE_SECONDS:
        out.append({"alert": "WorkerDown", "severity": "SEV-2", "state": "firing",
                    "summary": f"worker heartbeat {'missing' if hb is None else f'{hb}s old'}"})
    if q["oldest_age_seconds"] > 60:
        out.append({"alert": "QueueStuck", "severity": "SEV-3", "state": "firing",
                    "summary": f"{q['depth']} jobs waiting, oldest {q['oldest_age_seconds']}s"})
    return out


def prometheus(store, instance: str) -> str:
    q = store.queue_stats()
    lines = ["# TYPE twoleaf_incidents gauge"]
    by = {}
    for inc in store.incidents():
        by[(inc["state"], inc["severity"])] = by.get((inc["state"], inc["severity"]), 0) + 1
        obs = inc["analysis"]["observe"]
        lines.append(f'twoleaf_burn_rate{{incident="{inc["id"]}",severity="{inc["severity"]}"}} '
                     f'{obs["user_visible"]["burn_rate"]:.4f}')
    lines += [f'twoleaf_incidents{{state="{s}",severity="{v}"}} {n}' for (s, v), n in sorted(by.items())]
    lines += [f"twoleaf_queue_depth {q['depth']}", f"twoleaf_queue_oldest_seconds {q['oldest_age_seconds']}",
              f"twoleaf_jobs_failed_total {q['failed']}",
              f"twoleaf_guardrail_rejections_total {store.count_events('guardrail_rejected')}",
              f"twoleaf_actions_refused_total {store.count_events('action_refused')}",
              f"twoleaf_actions_executed_total {store.count_events('action_executed')}",
              f"twoleaf_replays_total {store.count_events('action_replayed')}",
              f'twoleaf_up{{instance="{instance}"}} 1']
    return "\n".join(lines) + "\n"


if __name__ == "__main__":
    run(os.environ.get("TWOLEAF_WORKER_NAME", "worker"))
