"""The single worker: claims outbox jobs (analyze, execute, verify), writes a heartbeat, derives alerts.

Run:  uv run python -m twoleaf.app.worker
A job claimed by a worker that died is handed out again after 60 s; idempotency keys stop double effects.
A job that raises is put back with a growing pause and tried up to MAX_ATTEMPTS times; then the incident
is escalated so it never sits in EXECUTING forever.
"""

import os
import signal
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
        attempt = job["attempts"] + 1  # claim() counted it; the row was read before that
        inc = service.analyze(p["key"], p.get("agent"), progress=lambda st: build()[1].job_progress(
            job["id"], {**st, "attempt": attempt, "at": time.time()}))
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


STOPPING = threading.Event()  # SIGTERM: finish the job in hand, claim no more, exit (a release rolls the worker)


def run(name: str = "worker", once: bool = False) -> None:
    if not once and threading.current_thread() is threading.main_thread():
        signal.signal(signal.SIGTERM, lambda *_: STOPPING.set())
    _, store, reasoning = build()
    store.heartbeat("worker")
    stop = threading.Event()
    threading.Thread(target=_beat, args=(stop,), daemon=True).start()
    try:
        _loop(name, once, store, reasoning)
    finally:
        stop.set()


def _loop(name: str, once: bool, store, reasoning) -> None:
    checked = 0.0
    while not STOPPING.is_set():
        if time.monotonic() - checked > 5:  # alert transitions are recorded even when no request arrives
            track_alerts(store)
            checked = time.monotonic()
        job = store.claim(name)
        if job is None:
            if once:
                return
            time.sleep(0.3)
            continue
        try:
            note = handle(job)
            store.finish(job["id"], True, note)
            track_alerts(store)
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


QUEUE_AGE_LIMIT = 60  # seconds a queued job may wait before the worker counts as stalled

# The three alerts of statement 14B, each with its condition, observation window and recovery condition.
ALERT_RULES = {
    "SLOBurnRate": {
        "condition": "firing: user-visible burn above a page_ladder tier threshold on both its short and long window; "
                     "pending: the short window is above tier 1 while the long window catches up (time to page shown)",
        "window": "each tier's short and long window, from config/slo.yaml page_ladder",
        "recovery": "verification measures the symptom gone, or a human closes the incident"},
    "WorkerStalled": {
        "condition": f"worker heartbeat older than {STALE_SECONDS} s, or the oldest queued job waiting longer "
                     f"than {QUEUE_AGE_LIMIT} s",
        "window": "evaluated on every /alerts, /dashboard and /metrics read (both API instances) and worker loop",
        "recovery": f"heartbeat younger than {STALE_SECONDS} s and no job waiting longer than {QUEUE_AGE_LIMIT} s"},
    "SelfHealRevert": {
        "condition": "a self-healing controller re-applied the old value over a fix (seen in the change history "
                     "after the fix was applied)",
        "window": "from the fix to the incident's decision time",
        "recovery": "the fix lands in Git so the controller itself applies it, or a human closes the incident"},
}


def alerts(store) -> list[dict]:
    """Alerts firing now, derived from open incidents and from the platform's own health."""
    out = []
    for inc in store.incidents():
        if inc["state"] == "RESOLVED":
            continue
        an = inc["analysis"]
        obs = an["observe"]
        tiers = obs["tiers"][obs["active_assumption"]]
        fired = [t["tier"] for t in tiers if t.get("fires")]
        burn = obs["user_visible"]["burn_rate"]
        eta = next((t["minutes_to_fire"] for t in tiers if t.get("minutes_to_fire")), None)
        state = "firing" if fired else "pending" if tiers and burn >= tiers[0]["threshold"] else None
        if state and not (inc.get("verification") or {}).get("symptom_resolved"):
            out.append({"alert": "SLOBurnRate", "incident": inc["id"], "severity": inc["severity"], "state": state,
                        "burn_rate": round(burn, 2), "tiers_firing": fired, "minutes_to_page": eta,
                        "summary": inc["title"]})
        undone = (an["attribution"].get("cause") or {}).get("fix_undone_by_controller")
        if undone:
            out.append({"alert": "SelfHealRevert", "incident": inc["id"], "severity": "SEV-2", "summary": undone})
    q = store.queue_stats()
    hb = store.heartbeats().get("worker")
    if hb is None or hb > STALE_SECONDS or q["oldest_age_seconds"] > QUEUE_AGE_LIMIT:
        out.append({"alert": "WorkerStalled", "severity": "SEV-2",
                    "summary": f"worker heartbeat {'missing' if hb is None else f'{hb}s old'}; {q['depth']} jobs "
                               f"waiting, oldest {q['oldest_age_seconds']}s"})
    for a in out:
        a.setdefault("state", "firing")
        a["rule"] = ALERT_RULES[a["alert"]]
    return out


def track_alerts(store) -> list[dict]:
    """Compare with the last evaluation and record alert_fired / alert_cleared events: the evidence that each
    alert both fires and clears. Any API instance or the worker may evaluate; the store transaction serialises."""
    now = alerts(store)
    key = lambda a: f"{a['alert']}:{a.get('incident') or 'platform'}"
    try:
        with store.tx():
            before = store.setting("alerts_state", {})  # key -> pending | firing
            current = {key(a): a for a in now}
            for k, a in current.items():
                if before.get(k) != a["state"]:
                    store.append(a.get("incident"), f"alert/{k}", f"alert_{'fired' if a['state'] == 'firing' else 'pending'}",
                                 "alerting", {k2: a[k2] for k2 in a if k2 != "rule"})
            for k in sorted(before.keys() - current.keys()):
                store.append(None, f"alert/{k}", "alert_cleared", "alerting", {"alert": k.split(":")[0],
                             "subject": k.split(":", 1)[1], "recovery": ALERT_RULES[k.split(":")[0]]["recovery"]})
            now_state = {k: a["state"] for k, a in current.items()}
            if before != now_state:
                store.set_setting("alerts_state", now_state)
    except Exception as e:  # noqa: BLE001 - a read-only store still answers with what is firing
        for a in now:
            a["recorded"] = f"not recorded: {type(e).__name__}"
    return now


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
