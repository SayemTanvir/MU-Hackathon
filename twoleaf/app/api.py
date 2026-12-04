"""HTTP API (statement §11 routes, at / and /api) plus replay, autonomy, kill switch, health and metrics.

Run:  uv run uvicorn twoleaf.app.api:app --port 8001     (scripts/run.sh starts two instances + the worker)
Writes go through IncidentService; remediation is queued in the outbox and applied by the worker.
"""

import json
import os
import socket
import threading
from pathlib import Path

from fastapi import APIRouter, Body, FastAPI, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles

from twoleaf.adapters.fixtures import loader
from twoleaf.app import worker
from twoleaf.app.config import FIXTURE_SETS, ROOT, build, fixture_path
from twoleaf.core.errors import DomainError, Invalid, NotFound

INSTANCE = os.environ.get("TWOLEAF_INSTANCE") or f"{socket.gethostname()}:{os.getpid()}"
app = FastAPI(title="TWOLEAF", version="1.0", description="SLO-aware incident commander for a service mesh")
r = APIRouter()


def svc():
    return build()[0]


def store():
    return build()[1]


@app.middleware("http")
async def instance_header(request: Request, call_next):
    resp = await call_next(request)
    resp.headers["X-Twoleaf-Instance"] = INSTANCE
    return resp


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
        ctx = (store().observation(key) or {}).get("context", {})
        edge = set(ctx.get("edge_path", []))
        for s in ctx.get("services", []):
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
        if not isinstance(b["exclusions"], list):
            raise Invalid("exclusions must be a list of {id, enabled}", {"field": "exclusions"})
        over["exclusions"] = b["exclusions"]
    if not over:
        raise Invalid("give objective or exclusions", {"fields": ["objective", "exclusions"]})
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
@r.get("/scenarios")
def scenarios():
    out = []
    for reading, folder in FIXTURE_SETS.items():
        for f in sorted(folder.glob("scenario-*.json")):
            sid = f.name.split(".")[0].removeprefix("scenario-")
            out.append({"scenario": sid, "reading": reading, "file": str(f.relative_to(ROOT))})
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
    svc()._role(b, "set_autonomy")
    if b.get("level") not in ("L0", "L1", "L2", "L3"):
        raise Invalid("level must be L0, L1, L2 or L3", {"field": "level"})
    store().set_setting("autonomy", b["level"])
    store().append(None, "platform", "autonomy_changed", b["actor"], {"to": b["level"]})
    return {"autonomy": b["level"]}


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
    hb = store().heartbeats() if not problems else {}
    age = hb.get("worker")
    if age is None or age > worker.STALE_SECONDS:
        warnings.append(f"worker heartbeat {'missing' if age is None else f'{age}s old'}")
    body = {"ready": not problems, "instance": INSTANCE, "problems": problems, "warnings": warnings,
            "worker_heartbeat_age_s": age}
    return JSONResponse(body, status_code=200 if not problems else 503)


@r.get("/status")
def status():
    q = store().queue_stats()
    return {"instance": INSTANCE, "queue": q, "heartbeats": store().heartbeats(),
            "kill_switch": bool(store().setting("kill_switch", False)), "autonomy": svc().autonomy(),
            "incidents": len(store().incidents()), "ai": store().setting("ai_status") or build()[2].status()}


@r.get("/alerts")
def alerts():
    return {"alerts": worker.alerts(store())}


@r.get("/metrics", response_class=PlainTextResponse)
def metrics():
    return worker.prometheus(store(), INSTANCE)


app.include_router(r)
app.include_router(r, prefix="/api", include_in_schema=False)

if os.environ.get("TWOLEAF_INLINE_WORKER") == "1":  # one-process mode for a laptop demo
    threading.Thread(target=worker.run, kwargs={"name": "worker"}, daemon=True).start()

_dist = Path(ROOT / "web/dist")
if _dist.exists():
    app.mount("/", StaticFiles(directory=_dist, html=True), name="ui")
