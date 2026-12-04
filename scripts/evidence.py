"""Rules of evidence (statement 14D): runs the platform for real and writes what it did.

    uv run python scripts/evidence.py            # ~1 min; writes docs/EVIDENCE.md + docs/evidence/run-<ts>.json

Every result carries one label: implemented (the code path runs on the supplied data), simulated (the effect is
applied to an in-memory stand-in, not a real mesh), measured (a number taken from this run), proposed (designed,
not built). Nothing in the report is typed in by hand: re-run the script and it is rebuilt from scratch.
"""

import json
import os
import platform
import socket
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
from datetime import UTC, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
os.environ.setdefault("TWOLEAF_DISABLE_BACKENDS", "twoleaf_lm,base_lm,ollama,claude")  # deterministic: rules
os.environ["TWOLEAF_VERIFY_DELAY"] = "0"
os.environ["TWOLEAF_DB"] = str(Path(tempfile.mkdtemp()) / "evidence.db")

from fastapi.testclient import TestClient

from twoleaf.app import config, worker
from twoleaf.app.api import app

ONCALL = {"actor": "nadia@kolapata.example", "role": "sre-oncall"}
c = TestClient(app, raise_server_exceptions=False)
now = lambda: datetime.now(UTC).isoformat(timespec="seconds")


def sh(*cmd) -> str:
    try:
        return subprocess.run(cmd, check=False, capture_output=True, text=True, cwd=ROOT, timeout=20).stdout.strip()
    except Exception:  # noqa: BLE001
        return "unavailable"


def fresh_db() -> str:
    """Each section starts on its own empty store, so one section's incidents never answer for another's."""
    os.environ["TWOLEAF_DB"] = str(Path(tempfile.mkdtemp()) / "evidence.db")
    config.build.cache_clear()
    return os.environ["TWOLEAF_DB"]


def latest(scenario: str, reading: str) -> dict:
    inc = next(i for i in c.get("/incidents").json()["incidents"] if i["scenario_key"] == f"{scenario}.{reading}")
    return c.get(f"/incidents/{inc['id']}").json()


def scenarios() -> list[dict]:
    """Replay every fixture set through the API and drive the first executable step to verification."""
    rows = []
    for reading, folder in config.FIXTURE_SETS.items():
        names = sorted({p.name.split(".")[0].replace("scenario-", "") for p in folder.glob("*.json")
                        if "index" not in p.name})
        for s in names:
            t0 = time.perf_counter()
            c.post(f"/replay/{s}", params={"reading": reading})
            worker.run(once=True)
            d = latest(s, reading)
            a = d["analysis"]["attribution"]
            cause = a.get("cause") or {}
            plan = d["plan"] or d["analysis"]["plan"]
            step = next((p for p in plan if p["kind"] not in ("escalate", "close")), None)
            row = {"set": reading, "scenario": s, "title": d["title"], "state": d["state"],
                   "severity": d["severity"], "cause_object": cause.get("object"), "field": cause.get("field"),
                   "change": f"{cause.get('previous_value')} -> {cause.get('current_value')}"
                   if cause.get("field") else None, "confidence": a["confidence"],
                   "ruled_out": len(a.get("ruled_out", [])), "analysis_ms": round((time.perf_counter() - t0) * 1000),
                   "first_step": step and step["kind"],
                   "stopped_by": step and next((g["guard"] for g in step["guards"] if g["verdict"] != "pass"), None)}
            if step and d["state"] == "AWAITING_APPROVAL":
                c.post(f"/incidents/{d['id']}/approvals", json={**ONCALL, "action_id": step["id"], "decision": "approve"})
                r = c.post(f"/incidents/{d['id']}/actions",
                           json={**ONCALL, "action_id": step["id"], "idempotency_key": f"ev-{reading}-{s}"})
                worker.run(once=True)
                worker.run(once=True)
                v = c.get(f"/incidents/{d['id']}").json()
                ver = v.get("verification") or {}
                row.update(execute_http=r.status_code, after_state=v["state"],
                           verified={k: ver.get(k) for k in ("cause_removed", "symptom_resolved")} if ver else None,
                           error_rate={"before": (ver.get("before") or {}).get("rate"),
                                       "after": (ver.get("after") or {}).get("rate")} if ver else None)
            rows.append(row)
    return rows


def idempotency() -> dict:
    """Two identical submissions with one key: one effect, two records (14D)."""
    fresh_db()
    c.post("/replay/A", params={"reading": "corrected"})
    worker.run(once=True)
    d = latest("A", "corrected")
    step = next(p for p in d["plan"] if p["kind"] != "escalate")
    c.post(f"/incidents/{d['id']}/approvals", json={**ONCALL, "action_id": step["id"], "decision": "approve"})
    body = {**ONCALL, "action_id": step["id"], "idempotency_key": "ev-dup"}
    before = c.get("/dashboard").json()["platform"]["actions"]
    codes = [c.post(f"/incidents/{d['id']}/actions", json=body).status_code for _ in range(2)]
    worker.run(once=True)
    after = c.get("/dashboard").json()["platform"]["actions"]
    return {"label": "measured", "http": codes, "effects_applied": after["executed"] - before["executed"],
            "replay_records": after["replayed"] - before["replayed"], "at": now()}


def fail_closed() -> dict:
    """Another writer holds the store: remediation is refused, reads keep working (14C)."""
    fresh_db()
    c.post("/replay/F", params={"reading": "corrected"})
    worker.run(once=True)
    d = latest("F", "corrected")
    step = next(p for p in d["plan"] if p["kind"] != "escalate")
    c.post(f"/incidents/{d['id']}/approvals", json={**ONCALL, "action_id": step["id"], "decision": "approve"})
    hold = sqlite3.connect(os.environ["TWOLEAF_DB"], isolation_level=None)
    hold.execute("BEGIN IMMEDIATE")
    try:
        r = c.post(f"/incidents/{d['id']}/actions", json={**ONCALL, "action_id": step["id"], "idempotency_key": "ev-fc"})
        out = {"execute_while_locked": [r.status_code, r.json().get("error")],
               "read_while_locked": c.get(f"/incidents/{d['id']}").status_code, "mode_while_locked": c.get("/status").json()["mode"]}
    finally:
        hold.execute("ROLLBACK")
        hold.close()
    r = c.post(f"/incidents/{d['id']}/actions", json={**ONCALL, "action_id": step["id"], "idempotency_key": "ev-fc"})
    worker.run(once=True)
    return {"label": "measured", **out, "execute_after_unlock": r.status_code, "mode_after": c.get("/status").json()["mode"],
            "at": now()}


def telemetry_failover() -> dict:
    """Preferred telemetry path taken down mid-incident: the backup carries the action; both down stops it (14C)."""
    fresh_db()
    c.post("/replay/A", params={"reading": "corrected"})
    worker.run(once=True)
    d = latest("A", "corrected")
    step = next(p for p in d["plan"] if p["kind"] != "escalate")
    c.post(f"/incidents/{d['id']}/approvals", json={**ONCALL, "action_id": step["id"], "decision": "approve"})
    c.post("/chaos", json={**ONCALL, "telemetry_down": ["database"]})
    one = c.post(f"/incidents/{d['id']}/actions", json={**ONCALL, "action_id": step["id"], "idempotency_key": "ev-tf"})
    worker.run(once=True)
    switch = [e["data"] for e in c.get("/history/telemetry/A.corrected").json()["events"]
              if e["kind"] == "telemetry_failover"]
    c.post("/chaos", json={**ONCALL, "telemetry_down": ["database", "file"]})
    both = c.post(f"/incidents/{d['id']}/actions", json={**ONCALL, "action_id": step["id"], "idempotency_key": "ev-tf2"})
    out = {"label": "measured", "one_path_down": one.status_code, "path_used": switch[0] if switch else None,
           "both_down": [both.status_code, both.json().get("error")], "mode_both_down": c.get("/status").json()["mode"],
           "read_both_down": c.get(f"/incidents/{d['id']}").status_code}
    c.post("/chaos", json={**ONCALL, "telemetry_down": []})
    return {**out, "mode_after": c.get("/status").json()["mode"], "at": now()}


def amplification() -> dict:
    """Bounded amplification (14C): every outbound connection the platform opens during one full cycle
    (replay -> analysis -> approve -> execute -> verify), counted at the socket layer."""
    import socket as _s
    fresh_db()
    seen, real = [], _s.socket.connect

    def counting(self, addr):
        seen.append(str(addr))
        return real(self, addr)
    _s.socket.connect = counting
    try:
        t0 = time.time()
        c.post("/replay/A", params={"reading": "corrected"})
        worker.run(once=True)
        d = latest("A", "corrected")
        step = next(p for p in d["plan"] if p["kind"] != "escalate")
        c.post(f"/incidents/{d['id']}/approvals", json={**ONCALL, "action_id": step["id"], "decision": "approve"})
        c.post(f"/incidents/{d['id']}/actions", json={**ONCALL, "action_id": step["id"], "idempotency_key": "ev-amp"})
        worker.run(once=True)
        worker.run(once=True)
        secs = round(time.time() - t0, 2)
    finally:
        _s.socket.connect = real
    return {"label": "measured", "cycle_seconds": secs, "outbound_connections": len(seen), "destinations": seen[:10],
            "note": "Telemetry is read from the stored copy (database, then file); the platform never polls the "
                    "monitored services, so its load on them is zero by construction. With AI enabled the only "
                    "outbound calls go to the model endpoints, bounded by the agent budgets in config/agent.yaml.",
            "at": now()}


def worker_stop() -> dict:
    """No worker: the API answers and the job waits; when the worker returns the job runs (14A)."""
    fresh_db()
    config.build()[1]  # a new store has no heartbeat: the worker is gone
    t = c.post("/replay/D", params={"reading": "corrected"})
    queued = c.get("/status").json()["queue"]
    reads = [c.get("/incidents").status_code, c.get("/readyz").status_code]
    stalled = [a["alert"] for a in c.get("/alerts").json()["alerts"]]
    worker.run(once=True)
    return {"label": "measured", "replay_http": t.status_code, "queue_while_stopped": queued,
            "reads_while_stopped": reads, "alerts_while_stopped": stalled,
            "after_restart": latest("D", "corrected")["state"], "alerts_after": [a["alert"] for a in c.get("/alerts").json()["alerts"]
                                                                   if a["alert"] == "WorkerStalled"], "at": now()}


def alert_history() -> list[dict]:
    return [{"at": e["at"], "kind": e["kind"], "alert": e["entity_id"].removeprefix("alert/")}
            for e in c.get("/alerts").json()["history"]]


def latency(db: str, seconds: float = 8, concurrency: int = 8) -> dict:
    """A real uvicorn instance on a free port, hit by `concurrency` threads for `seconds`; client-side timing."""
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    sock.close()
    env = {**os.environ, "TWOLEAF_INSTANCE": "evidence", "TWOLEAF_DB": db}
    p = subprocess.Popen([sys.executable, "-m", "uvicorn", "twoleaf.app.api:app", "--port", str(port), "--log-level",
                          "warning"], cwd=ROOT, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    base = f"http://127.0.0.1:{port}"
    try:
        for _ in range(100):
            try:
                urllib.request.urlopen(base + "/healthz", timeout=1)
                break
            except OSError:
                time.sleep(0.2)
        out = {}
        for route in ("/incidents", "/dashboard"):
            times, errors, stop = [], [0], time.time() + seconds

            def hit(route=route, times=times, errors=errors, stop=stop):
                while time.time() < stop:
                    t0 = time.perf_counter()
                    try:
                        urllib.request.urlopen(base + route, timeout=10).read()
                        times.append(time.perf_counter() - t0)
                    except OSError:
                        errors[0] += 1
            ts = [threading.Thread(target=hit) for _ in range(concurrency)]
            [t.start() for t in ts]
            [t.join() for t in ts]
            times.sort()
            q = lambda f, times=times: round(times[min(len(times) - 1, int(f * len(times)))] * 1000, 1)
            out[route] = {"requests": len(times), "errors": errors[0], "rps": round(len(times) / seconds, 1),
                          "p50_ms": q(0.5), "p95_ms": q(0.95), "p99_ms": q(0.99)}
        return {"label": "measured", "concurrency": concurrency, "duration_s": seconds,
                "method": "one uvicorn process on this machine, Python urllib clients in threads on the same host, "
                          "time from request sent to body read; the store holds every incident of section 2",
                "routes": out, "at": now()}
    finally:
        p.terminate()
        p.wait(10)


def ai() -> dict:
    rows = []
    for f in sorted((ROOT / "docs/eval").glob("lm-eval*.json")):
        d = json.loads(f.read_text())
        rows += [{"file": f.name, **r} for r in d["rows"] if r["family"] != "seen"]
    return {"label": "measured", "note": "accuracy on held-out wordings the model never saw in training; "
            "see MODEL_CARD.md for the method", "rows": rows}


def main() -> None:
    started = now()
    run = {"started": started, "commit": sh("git", "rev-parse", "HEAD"), "dirty": bool(sh("git", "status", "--porcelain", "--", "twoleaf", "config")),
           "environment": {"os": platform.platform(), "python": platform.python_version(),
                           "machine": platform.machine(), "uv_lock_sha": sh("shasum", "uv.lock")[:12]},
           "ai_backends": "disabled for this run (rules), so every number reproduces; the AI path is in section 7",
           "seed": "organizer fixtures as committed (fixtures/), no randomness in the platform",
           "scenarios": []}
    scen_db = fresh_db()
    run["scenarios"] = scenarios()
    run["alerts"] = alert_history()
    run.update(idempotency=idempotency(), fail_closed=fail_closed(), telemetry_failover=telemetry_failover(),
               amplification=amplification(), worker_stop=worker_stop())
    run["latency"] = latency(scen_db)
    run["ai"] = ai()
    run["finished"] = now()
    out = ROOT / "docs/evidence"
    out.mkdir(parents=True, exist_ok=True)
    raw = out / f"run-{started.replace(':', '').replace('+0000', 'Z')}.json"
    raw.write_text(json.dumps(run, indent=1, default=str))
    (ROOT / "docs/EVIDENCE.md").write_text(report(run, raw.relative_to(ROOT)))
    print("wrote", raw, "and docs/EVIDENCE.md")


def report(r: dict, raw: Path) -> str:
    L = ["# Rules of evidence", "",
         (f"Generated by `scripts/evidence.py` at {r['started']} on commit `{r['commit'][:12]}`"
         f"{' (working tree had uncommitted changes)' if r['dirty'] else ''}. Raw results: `{raw}`."), "",
         ("Labels: **implemented** = the code path runs on the supplied data · **simulated** = the effect lands on an "
         "in-memory stand-in for the mesh, not a real cluster · **measured** = a number taken in this run · "
         "**proposed** = designed, not built."), "",
         "## 1. Environment", "",
         f"- OS `{r['environment']['os']}`, Python {r['environment']['python']}, `{r['environment']['machine']}`",
         f"- Dependencies pinned in `uv.lock` (sha1 {r['environment']['uv_lock_sha']}), `web/package-lock.json`",
         f"- Workload: {r['seed']}", f"- AI: {r['ai_backends']}", "",
         "## 2. Failure injection: every scenario replayed (implemented; remediation simulated)", "",
         ("Test steps: `POST /replay/{scenario}` → worker analysis → approve the first executable step as on-call → "
         "`POST /actions` → worker applies it to the simulated mesh → measured verification."), "",
         ("| Set | Scenario | State after analysis | Severity | Cause (object · field · old → new) | Conf. | Ruled out | "
         "First step | Held by | After execute | Error rate before → after |"),
         "|---|---|---|---|---|---|---|---|---|---|---|"]
    for s in r["scenarios"]:
        cause = " · ".join(x for x in (s["cause_object"], s["field"], s["change"]) if x) or "—"
        er = s.get("error_rate") or {}
        fmt = lambda v: f"{v:.2%}" if isinstance(v, (int, float)) else "—"
        L.append(f"| {s['set']} | {s['scenario']} | {s['state']} | {s['severity']} | {cause} | {s['confidence']} | "
                 f"{s['ruled_out']} | {s['first_step'] or '—'} | {s['stopped_by'] or '—'} | "
                 f"{s.get('after_state', '—')} | {fmt(er.get('before'))} → {fmt(er.get('after'))} |")
    i, f, w, lat = r["idempotency"], r["fail_closed"], r["worker_stop"], r["latency"]
    L += ["", ("Expected: every scenario reaches a decision (a held step, an escalation, or a stated lack of evidence); "
          "no 5xx. Observed: the table above. Limitation: remediation is simulated, so “after” rates come from "
          "removing the attributed failure class from the replayed traffic, not from a live mesh."), "",
          "## 3. Concurrency and replay integrity (measured)", "",
          (f"Two identical `POST /actions` with one idempotency key → HTTP {i['http']}, effects applied "
          f"**{i['effects_applied']}**, replay records **{i['replay_records']}** ({i['at']}). Expected 202 then 200, "
          "one effect, one replay record beside the original."), "",
          "## 4. Fail-closed and read-only mode (measured)", "",
          (f"A second SQLite connection holds the write lock. `POST /actions` → **{f['execute_while_locked'][0]} "
          f"{f['execute_while_locked'][1]}**; `GET /incidents/{{id}}` → {f['read_while_locked']}; `/status` mode "
          f"**{f['mode_while_locked']}**. Lock released → the same request with the same key → "
          f"{f['execute_after_unlock']}, mode {f['mode_after']} ({f['at']})."), "",
          "## 4b. Telemetry failover across two independent paths (measured)", "",
          (f"Paths: the database copy (preferred) and a file copy on disk (backup). Database path taken down with "
           f"`POST /chaos` → executing an approved step → **{r['telemetry_failover']['one_path_down']}**, served by "
           f"`{(r['telemetry_failover']['path_used'] or {}).get('path')}` after "
           f"{(r['telemetry_failover']['path_used'] or {}).get('failed')}. Both paths down → "
           f"**{r['telemetry_failover']['both_down'][0]} {r['telemetry_failover']['both_down'][1]}**, mode "
           f"**{r['telemetry_failover']['mode_both_down']}**, incident still readable "
           f"({r['telemetry_failover']['read_both_down']}); paths restored → mode {r['telemetry_failover']['mode_after']} "
           f"({r['telemetry_failover']['at']})."), "",
          "## 4c. Bounded amplification (measured)", "",
          (f"One full cycle (replay → analysis → approve → execute → verify, {r['amplification']['cycle_seconds']} s) "
           f"opened **{r['amplification']['outbound_connections']}** outbound connections"
           f"{' to ' + str(r['amplification']['destinations']) if r['amplification']['destinations'] else ''}. "
           f"{r['amplification']['note']}"), "",
          "## 5. Worker stopped (measured)", "",
          (f"Heartbeat removed, scenario queued: replay → {w['replay_http']}, queue {w['queue_while_stopped']}, "
          f"`/incidents` and `/readyz` → {w['reads_while_stopped']}, alerts {w['alerts_while_stopped']}. Worker back "
          f"→ incident {w['after_restart']}, WorkerStalled still firing: {bool(w['alerts_after'])} ({w['at']})."), "",
          "## 5b. Rolling release and rollback of TWOLEAF (measured, `scripts/rolling_release.py`)", "",
          ("Each run replaces api-1 then api-2 with the target commit (a git worktree, same port, shared database), "
           "waiting for /readyz and for HAProxy to route to the new process before the next one, while a probe "
           "calls GET /api/incidents through HAProxy every 50 ms. Rollback is the same procedure aimed at the "
           "previous commit."), "", "| Run (UTC) | Target | Instance steps (ready / in rotation, s) | Probe ok | Probe failed |",
          "|---|---|---|---|---|"]
    for f in sorted((ROOT / "docs/evidence").glob("release-*.json"))[-4:]:
        rel = json.loads(f.read_text())
        steps = ", ".join(
            f"{x['instance']} {x['ready_after_s']} / {x['in_rotation_after_s']}"
            if "ready_after_s" in x else f"{x['instance']} ({x.get('old_exited_after_s', 0)}s)"
            for x in rel["steps"]
        )
        L.append(f"| {rel['started']} | `{rel['ref']}` = {rel['version']} | {steps} | {rel['probe']['ok']} | "
                 f"{rel['probe']['failed']} |")
    L += ["", "## 6. Alerts: definitions and firing / clearing (measured)", ""]
    for name, rule in worker.ALERT_RULES.items():
        L.append(f"- **{name}**: condition: {rule['condition']}; window: {rule['window']}; recovery: {rule['recovery']}")
    L += ["", "| Time (UTC) | Event | Alert : subject |", "|---|---|---|"]
    L += [f"| {a['at']} | {a['kind']} | {a['alert']} |" for a in r["alerts"][-30:]]
    L += ["", "## 7. Platform latency (measured)", "", (f"Method: {lat['method']}. Concurrency {lat['concurrency']}, "
          f"{lat['duration_s']} s per route ({lat['at']})."), "", "| Route | Requests | Errors | Req/s | p50 ms | p95 ms | p99 ms |",
          "|---|---|---|---|---|---|---|"]
    L += [f"| `GET {k}` | {v['requests']} | {v['errors']} | {v['rps']} | {v['p50_ms']} | {v['p95_ms']} | {v['p99_ms']} |"
          for k, v in lat["routes"].items()]
    L += ["", "## 8. AI components (measured offline; see MODEL_CARD.md)", "",
          ("Held-out accuracy (wordings never seen in training). `ok` = right label, `guarded` = right label and "
          "passed the output guardrails. In every file here `twoleaf` is v1, the production adapter when the file was "
          "written; `twoleaf-v4` is the adapter now served as `twoleaf` (see MODEL_CARD.md). `heldout3` is the set "
          "written by hand after training."), "", "| Eval file | Model | Task | Family | n | ok % | guarded % |",
          "|---|---|---|---|---|---|---|"]
    L += [f"| {a['file']} | {a['model']} | {a['task']} | {a['family']} | {a['n']} | {a['ok']} | {a['guarded']} |"
          for a in r["ai"]["rows"]]
    L += ["", "## 8b. Engineering skills and end-to-end tooling (implemented)", "",
          ("- Project skills in `.claude/skills/`: `twoleaf-frontend`, `twoleaf-backend`, `twoleaf-verify-all-cases` "
           "(`scripts/run_all_cases.py`), and `twoleaf-release` (`scripts/rolling_release.py`), alongside user-level "
           "design/workflow skills (`ui-ux-pro-max`, `impeccable`, `agy-customizations`, `superpowers:*`).")]
    L += ["", "## 9. Proposed, not built", "",
          "- A live telemetry path (Prometheus / OTLP) as a third source; today both paths hold supplied fixtures.", ("- The rollback of TWOLEAF itself runs through the release script, not through the platform's own R5 "
           "remediation path (14A asks for the same path)."),
          "- A notification port, and pushing to a remote Git host (GitHub, Gitea): fixes are committed to local repositories only.", "",
          "## 10. Limitations", "",
          "- Remediation and verification act on a simulated mesh built from the replayed fixtures. A fix of a change made in Git is also a real commit (implemented) in a local repository rebuilt from the recorded history, `var/infra-mesh/<database>/<scenario>/`: a rollback on main, a revert PR as branch + CI check + merge by the approver; the GitOps sync to a cluster stays simulated.",
          "- Latency is measured on one laptop against one instance, client and server on the same host.",
          "- This run disables the language-model backends so it reproduces exactly; section 8 measures the models.",
          f"- Finished {r['finished']}.", ""]
    return "\n".join(L)


if __name__ == "__main__":
    main()
