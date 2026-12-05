"""HTTP API (statement §11 routes, at / and /api) plus replay, autonomy, kill switch, health and metrics.

Run:  uv run uvicorn twoleaf.app.api:app --port 8001     (scripts/run.sh starts two instances + the worker)
Writes go through IncidentService; remediation is queued in the outbox and applied by the worker.
"""

import collections
import json
import os
import socket
import threading
import time
from pathlib import Path

from fastapi import APIRouter, Body, FastAPI, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles

from twoleaf.adapters.fixtures import loader
from twoleaf.app import worker
from twoleaf.app.config import FIXTURE_SETS, ROOT, build, fixture_path, read_config
from twoleaf.core.errors import DomainError, Invalid, NotFound

INSTANCE = os.environ.get("TWOLEAF_INSTANCE") or f"{socket.gethostname()}:{os.getpid()}"
app = FastAPI(title="TWOLEAF", version="1.0", description="SLO-aware incident commander for a service mesh")
r = APIRouter()


def svc():
    return build()[0]


def store():
    return build()[1]


# The platform's own traffic (14B), per instance: Prometheus scrapes both instances and sums them.
REQUESTS: collections.Counter = collections.Counter()  # (route template, status class) -> count
LATENCY: collections.deque = collections.deque(maxlen=5000)  # (finished at, seconds), newest last


@app.middleware("http")
async def instance_header(request: Request, call_next):
    t0 = time.perf_counter()
    resp = await call_next(request)
    route = getattr(request.scope.get("route"), "path", "static")  # template, so ids never explode the labels
    REQUESTS[(route, f"{resp.status_code // 100}xx")] += 1
    LATENCY.append((time.time(), time.perf_counter() - t0))
    resp.headers["X-Twoleaf-Instance"] = INSTANCE
    return resp


def own_traffic(window_s: float = 60.0) -> dict:
    """Request rate and latency of this API instance over the last minute (measured in the middleware)."""
    cut = time.time() - window_s
    recent = sorted(d for t, d in LATENCY if t >= cut)
    q = lambda p: round(recent[min(len(recent) - 1, int(p * len(recent)))] * 1000, 1) if recent else None
    return {"instance": INSTANCE, "window_s": window_s, "requests_per_s": round(len(recent) / window_s, 2),
            "latency_ms": {"p50": q(0.50), "p95": q(0.95), "p99": q(0.99)}, "samples": len(recent),
            "server_errors_total": sum(n for (_, c), n in REQUESTS.items() if c == "5xx"),
            "requests_total": sum(REQUESTS.values()),
            "method": "server-side time from request received to response returned, in-process middleware"}


@app.exception_handler(DomainError)
async def domain_error(_: Request, e: DomainError):
    return JSONResponse(e.body(), status_code=e.status)


@app.exception_handler(RequestValidationError)
async def bad_body(_: Request, e: RequestValidationError):
    fields = [".".join(str(p) for p in err["loc"][1:]) for err in e.errors()]
    return JSONResponse({"error": "VALIDATION_FAILED", "message": "the request body is not valid JSON or is "
                         "missing fields", "detail": {"fields": fields}}, status_code=422)


def _body(b) -> dict:
    if not isinstance(b, dict):
        raise Invalid("the body must be a JSON object", {"field": "body"})
    return b


def _summary(inc: dict) -> dict:
    an = inc["analysis"]
    return {"id": inc["id"], "title": inc["title"], "state": inc["state"], "severity": inc["severity"],
            "scenario_key": inc["scenario_key"], "updated_at": inc["updated_at"],
            "indicator": an["observe"]["user_visible"], "cause": (an["attribution"].get("cause") or {}).get("object"),
            "confidence": an["attribution"]["confidence"], "autonomy": svc().autonomy(inc)}


# ---- statement §11 ----
@r.get("/services")
def services():
    out = {}
    for key in store().observation_keys():
        ctx = (store().observation(key) or {}).get("context") or {}
        # a parallel branch is a nested list: ["gateway-edge", "payments-api", ["ledger-service", "kyc-service"]]
        edge = {s for p in ctx.get("edge_path") or [] for s in (p if isinstance(p, list) else [p]) if isinstance(s, str)}
        for s in ctx.get("services") or []:
            if isinstance(s, dict) and isinstance(s.get("id"), str):
                out[s["id"]] = {**s, "on_edge_path": s["id"] in edge}
    return {"services": sorted(out.values(), key=lambda s: s["id"])}


@r.get("/slo")
def get_slo():
    c = svc().cfg()["slo"]
    return {k: v for k, v in c.items() if k != "mechanisms"}


@r.put("/slo")
def put_slo(body: dict = Body(...)):
    """Change the objective (or an exclusion) and recompute every stored incident from stored data."""
    b = _body(body)
    over = store().setting("slo_override", {}) or {}
    if "objective" in b:
        o = b["objective"]
        if not isinstance(o, (int, float)) or not 0.5 < o < 1:
            raise Invalid("objective must be a number between 0.5 and 1, e.g. 0.999", {"field": "objective"})
        over["objective"] = float(o)
    if "exclusions" in b:
        ex = b["exclusions"]
        if not isinstance(ex, list) or not all(isinstance(x, dict) and isinstance(x.get("id"), str)
                                               and isinstance(x.get("enabled"), bool) for x in ex):
            raise Invalid("exclusions must be a list of {id, enabled}", {"field": "exclusions"})
        over["exclusions"] = ex
    if not over:
        raise Invalid("give objective or exclusions", {"fields": ["objective", "exclusions"]})
    svc()._role(b, "set_slo")  # fields first, then authorisation (statement §12 order)
    with store().tx():
        store().set_setting("slo_override", over)
        store().append(None, "slo", "slo_changed", b.get("actor") or "operator", over)
        jobs = [store().enqueue("analyze", {"key": k}) for k in store().observation_keys()]
    return {"slo": get_slo(), "recompute_jobs": jobs}


@r.get("/observations")
def observations(key: str | None = None, limit: int = Query(50, ge=0, le=5000)):
    if key is None:
        return {"stored": store().observation_keys()}
    raw = store().observation(key)
    if raw is None:
        raise NotFound(f"no stored observations for {key}", {"key": key})
    ro = raw.get("request_observations") or {}
    rows = ro.get("rows", ro) if isinstance(ro, dict) else ro
    return {"key": key, "window": raw.get("window"), "requests_total": len(rows),
            "requests": {"columns": ro.get("columns") if isinstance(ro, dict) else None, "rows": rows[:limit]},
            **{k: v for k, v in raw.items() if k not in ("request_observations",)}}


@r.get("/incidents")
def incidents(severity: str | None = None, status: str | None = None, service: str | None = None):
    out = [_summary(i) for i in store().incidents()]
    return {"incidents": [i for i in out if (not severity or i["severity"] == severity)
                          and (not status or i["state"] == status)
                          and (not service or service in json.dumps(i))]}


@r.get("/incidents/{incident_id}")
def incident(incident_id: str):
    inc = svc()._get(incident_id)
    return {**inc, "autonomy_effective": svc().autonomy(inc), "history": store().events(incident_id=incident_id)}


@r.post("/incidents/{incident_id}/attribution")
def attribution(incident_id: str, body: dict = Body(...)):
    return svc().confirm_attribution(incident_id, _body(body))


@r.patch("/incidents/{incident_id}")
def patch(incident_id: str, body: dict = Body(...)):
    return svc().patch(incident_id, _body(body))


@r.post("/incidents/{incident_id}/plans")
def plans(incident_id: str, body: dict = Body(...)):
    return svc().create_plan(incident_id, _body(body))


@r.post("/incidents/{incident_id}/approvals")
def approvals(incident_id: str, body: dict = Body(...)):
    return svc().approve(incident_id, _body(body))


@r.post("/incidents/{incident_id}/actions")
def actions(incident_id: str, body: dict = Body(...)):
    code, out = svc().execute(incident_id, _body(body))
    return JSONResponse(out, status_code=code)


@r.post("/incidents/{incident_id}/verification")
def verification(incident_id: str, body: dict = Body(...)):
    return svc().record_verification(incident_id, _body(body))


@r.post("/incidents/{incident_id}/closure")
def closure(incident_id: str, body: dict = Body(...)):
    return svc().close(incident_id, _body(body))


@r.get("/revisions")
def revisions(path: str | None = None):
    seen = {}
    for key in store().observation_keys():
        for rev in loader.load(store().observation(key))["revisions"]:
            if not path or rev.path.startswith(path) or rev.repository.startswith(path):
                seen[(rev.id, rev.commit_sha)] = {**{k: getattr(rev, k) for k in rev.__dataclass_fields__},
                                                  "object": rev.object, "scenario_key": key}
    return {"revisions": sorted(seen.values(), key=lambda x: str(x["committed_at"]))}


@r.get("/history/{entity_id:path}")
def history(entity_id: str):
    ev = store().events(entity_id=entity_id)
    if not ev:
        raise NotFound(f"no history for {entity_id}", {"entity_id": entity_id})
    return {"entity_id": entity_id, "events": ev}


# ---- ours: replay, agent, autonomy, kill switch ----
def _titles() -> dict[str, str]:
    """Each scenario's title from the fixture indexes (the statement's own names), by id."""
    out: dict[str, str] = {}
    for f in sorted({folder / "index.json" for folder in FIXTURE_SETS.values()} | {ROOT / "fixtures/index.json"}):
        if f.exists():
            d = json.loads(f.read_text())
            for item in [*(d.get("scenarios") or []), *(d.get("variants") or [])]:
                if isinstance(item, dict) and item.get("id") and item.get("title"):
                    out.setdefault(str(item["id"]), str(item["title"]))
    return out


@r.get("/scenarios")
def scenarios():
    out, titles = [], _titles()
    for reading, folder in FIXTURE_SETS.items():
        for f in sorted(folder.glob("*.json")):  # Part II variants are named by case, not "scenario-<letter>"
            if f.name == "index.json":
                continue
            sid = f.name.split(".")[0].removeprefix("scenario-")
            out.append({"scenario": sid, "reading": reading, "file": str(f.relative_to(ROOT)),
                        "title": titles.get(sid)})
    return {"scenarios": out}


@r.post("/replay/{scenario}")
def replay(scenario: str, reading: str = "corrected", agent: str | None = None):
    """Store a fixture as observations; the worker analyses it (asynchronous, poll /incidents)."""
    try:
        raw = json.loads(fixture_path(scenario, reading).read_text())
    except KeyError as e:
        raise Invalid(f"reading must be one of {list(FIXTURE_SETS)}", {"field": "reading"}) from e
    except FileNotFoundError as e:
        raise NotFound(f"scenario {scenario} has no fixture in the {reading} set", {"scenario": scenario}) from e
    key = f"{scenario}.{reading}"
    out = svc().ingest(key, raw, agent=agent)
    return JSONResponse(out, status_code=202)


@r.get("/incidents/{incident_id}/actions/{action_id}/preview")
def preview(incident_id: str, action_id: str):
    """Dry run: the step applied to a copy of the live state, measured on the stored traffic. Nothing runs."""
    return svc().preview(incident_id, action_id)


@r.get("/incidents/{incident_id}/git")
def git_history(incident_id: str):
    """The incident's local Git repository as it is now: commits on every branch, newest first."""
    return svc().git_history(incident_id)


@r.get("/incidents/{incident_id}/postmortem")
def postmortem_read(incident_id: str):
    return svc().postmortem(incident_id)


@r.post("/incidents/{incident_id}/postmortem")
def postmortem_publish(incident_id: str, body: dict = Body(...)):
    return svc().publish_postmortem(incident_id, _body(body))


@r.get("/jobs/{job_id}")
def job(job_id: int):
    """Where a queued job is (replay and upload return its id): pending, claimed, done or failed.
    A finished analysis names its incident, so the page can open it."""
    j = store().job(job_id)
    if not j:
        raise NotFound(f"no job {job_id}", {"job": job_id})
    note = j["note"] or ""
    j["incident"] = note.split()[1] if j["status"] == "done" and note.startswith("incident ") else None
    return j


@r.post("/observations")
def upload(body: dict = Body(...), key: str | None = None):
    """Ingest a telemetry file in the statement's format (judges' own fixtures)."""
    b = _body(body)
    k = key or f"{b.get('scenario') or 'upload'}.upload"
    return JSONResponse(svc().ingest(k, b, actor="upload"), status_code=202)


@r.post("/incidents/{incident_id}/agent")
def rerun_agent(incident_id: str, adapter: str | None = None):
    return svc().run_agent(incident_id, adapter)


@r.get("/incidents/{incident_id}/trajectory")
def trajectory(incident_id: str):
    svc()._get(incident_id)
    return {"incident": incident_id, "steps": [e for e in store().events(entity_id=f"{incident_id}/agent")
                                               if e["kind"] == "agent_step"]}


@r.post("/autonomy")
def autonomy(body: dict = Body(...)):
    b = _body(body)
    if b.get("incident"):
        return svc().set_autonomy(b["incident"], b)
    return svc().set_platform_autonomy(b)


@r.post("/chaos")
def chaos(body: dict = Body(...)):
    """Fault injection for the demo: {"actor", "role", "telemetry_down": ["database"|"file", ...]}."""
    return svc().chaos(_body(body))


def mode() -> str:
    """read-only when remediation cannot be recorded (store) or no telemetry path is left."""
    paths = svc().telemetry.health().values()
    return "normal" if store().writable() and any(v == "up" for v in paths) else "read-only"


@r.post("/killswitch")
def killswitch(body: dict = Body(...)):
    return svc().kill_switch(_body(body))


@r.get("/ai/status")
def ai_status():
    return store().setting("ai_status") or build()[2].status()


# ---- operations ----
@r.get("/healthz")
def healthz():
    return {"status": "ok", "instance": INSTANCE}


@r.get("/readyz")
def readyz():
    # Ready means this instance can serve requests, so it depends only on the shared store.
    # A stale worker is reported as a warning, not a failure: there is one worker for both
    # instances, and failing here would take both out of the balancer, while 14A requires the
    # API and the incident list to stay up when the worker stops. The worker-stall alert covers it.
    problems, warnings = [], []
    try:
        store().ping()
    except Exception as e:  # noqa: BLE001
        problems.append(f"store: {type(e).__name__}")
    m = mode() if not problems else "read-only"
    if m == "read-only" and not problems:
        warnings.append("read-only: the store cannot take a write or no telemetry path is up; remediation is refused")
    hb = store().heartbeats() if not problems else {}
    age = hb.get("worker")
    if age is None or age > worker.STALE_SECONDS:
        warnings.append(f"worker heartbeat {'missing' if age is None else f'{age}s old'}")
    body = {"ready": not problems, "mode": m, "telemetry_paths": svc().telemetry.health(), "instance": INSTANCE, "problems": problems, "warnings": warnings,
            "worker_heartbeat_age_s": age}
    return JSONResponse(body, status_code=200 if not problems else 503)


@r.get("/status")
def status():
    q = store().queue_stats()
    return {"instance": INSTANCE, "mode": mode(), "telemetry_paths": svc().telemetry.health(), "queue": q,
            "heartbeats": store().heartbeats(),
            "kill_switch": bool(store().setting("kill_switch", False)), "autonomy": svc().autonomy(),
            "incidents": len(store().incidents()), "ai": store().setting("ai_status") or build()[2].status()}


@r.get("/alerts")
def alerts():
    return {"alerts": worker.track_alerts(store()), "rules": worker.ALERT_RULES,
            "history": [e for e in store().iter_events() if e["kind"] in ("alert_fired", "alert_pending", "alert_cleared")][-50:]}


@r.get("/dashboard")
def dashboard():
    """Everything the 14B live dashboard shows, in one read: per service, then the platform itself."""
    services = []
    ladder = {t["tier"]: t for t in read_config()["slo"].get("page_ladder", [])}  # tier results carry no windows
    for inc in store().incidents():
        an = inc["analysis"]
        o = an["observe"]
        uv = o["user_visible"]
        tiers = o["tiers"][o["active_assumption"]]
        services.append({
            "incident": inc["id"], "state": inc["state"], "severity": inc["severity"],
            "service": o.get("edge_service") or (an["blast_radius"].get("services") or ["unknown"])[0],
            "requests_per_min": round(uv["total"] / max(uv.get("window_minutes") or o.get("window_minutes") or 1, 1), 1),
            "user_visible_error_rate": uv["rate"], "burn_rate": round(uv["burn_rate"], 2),
            "burn_windows": [{k: t.get(k) if t.get(k) is not None else ladder.get(t.get("tier"), {}).get(k)
                              for k in ("tier", "short_min", "long_min", "burn_short", "burn_long", "threshold",
                                        "fires")} for t in tiers],
            "budget_remaining_fraction": round(1 - o["budget"]["consumed_fraction"], 4) if o.get("budget") else None,
            "excluded_by_rule": {x["rule"]: x["requests"] for x in o.get("removed", [])}})
    q = store().queue_stats()
    return {"services": services,
            "platform": {"mode": mode(), "telemetry_paths": svc().telemetry.health(),
                         "worker_heartbeat_age_s": store().heartbeats().get("worker"), "queue": q,
                         "actions": {"executed": store().count_events("action_executed"),
                                     "refused": store().count_events("action_refused"),
                                     "replayed": store().count_events("action_replayed"),
                                     "failed": store().count_events("job_failed")},
                         "traffic": own_traffic(), "alerts": worker.track_alerts(store())}}


@r.get("/metrics", response_class=PlainTextResponse)
def metrics():
    t = own_traffic()
    lines = [f'twoleaf_http_requests_total{{route="{rt}",code="{c}",instance="{INSTANCE}"}} {n}'
             for (rt, c), n in sorted(REQUESTS.items())]
    lines += [f'twoleaf_http_latency_ms{{quantile="{k[1:]}",instance="{INSTANCE}"}} {v}'
              for k, v in t["latency_ms"].items() if v is not None]
    return worker.prometheus(store(), INSTANCE) + "\n".join(lines) + ("\n" if lines else "")


app.include_router(r)
app.include_router(r, prefix="/api", include_in_schema=False)

if os.environ.get("TWOLEAF_INLINE_WORKER") == "1":  # one-process mode for a laptop demo
    threading.Thread(target=worker.run, kwargs={"name": "worker"}, daemon=True).start()

_dist = Path(ROOT / "web/dist")
if _dist.exists():
    app.mount("/", StaticFiles(directory=_dist, html=True), name="ui")
