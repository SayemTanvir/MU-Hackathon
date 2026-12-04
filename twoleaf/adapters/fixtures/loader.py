"""Telemetry adapter: parses the organizers' compact (or verbose) scenario files (statement Appendix A).

`load` takes a path or the already-parsed JSON, so the API can store an uploaded file and the worker can
analyse it later from the store (the module itself satisfies the Telemetry port).
"""

import json
from datetime import datetime, timedelta
from pathlib import Path

from twoleaf.core.model import ConfigRevision, RequestObs


def _ts(v, start: datetime) -> datetime:
    return start + timedelta(seconds=v) if isinstance(v, (int, float)) else datetime.fromisoformat(v)


def _find(data: dict, *words: str):
    for k, v in data.items():
        if any(w in k for w in words):
            return v
    return []


def load(src: str | Path | dict) -> dict:
    data = src if isinstance(src, dict) else json.loads(Path(src).read_text(encoding="utf-8"))
    window = data.get("window") or {}
    if "counters" in data:  # 1-minute counters carry no timestamps: the window places them in time
        if not (window.get("start") and window.get("end")):
            raise ValueError("window.start and window.end are required for counter series")
        if not data["counters"] or not all(c.get("values") for c in data["counters"]):
            raise ValueError("counters is empty or a counter has no values")
        return _load_series(data)
    start = datetime.fromisoformat(window["start"]) if "start" in window else None
    ro = data["request_observations"]
    if isinstance(ro, dict):  # compact: columns once, rows as arrays; id derived from position
        if not ro.get("columns") or "rows" not in ro:
            raise ValueError("request_observations needs columns and rows")
        rows = [dict(zip(ro["columns"], r), id=f"REQ-{n:05d}") for n, r in enumerate(ro["rows"], start=1)]
    else:
        rows = ro
    if not rows:
        raise ValueError("request_observations has no rows")
    if start is None and any(isinstance(r.get("timestamp"), (int, float)) for r in rows):
        raise ValueError("window.start is required: timestamps are offsets from it")
    fields = RequestObs.__dataclass_fields__
    obs = [RequestObs(**{**{k: v for k, v in r.items() if k in fields}, "timestamp": _ts(r["timestamp"], start)})
           for r in rows]
    rfields = ConfigRevision.__dataclass_fields__
    def when(v):
        return datetime.fromisoformat(v) if v else None

    revisions = [
        ConfigRevision(**{**{k: v for k, v in r.items() if k in rfields},
                          **{k: when(r.get(k)) for k in ("committed_at", "merged_at", "synced_at")}})
        for r in _find(data, "revision")
    ]
    return {
        "meta": {k: data.get(k) for k in ("scenario", "title", "window", "notes", "source", "errata", "reading",
                                          "corrections")},
        "context": data.get("context", {}),
        "requests": obs,
        "revisions": revisions,
        "metrics": _find(data, "metric"),
        "logs": _find(data, "log"),
        "spans": _find(data, "span", "trace"),
    }


# ---------------------------------------------------------------- Part II files: 72 h counters + OTLP + 4 change sources

def _attrs(items: list) -> dict:
    return {a["key"]: next(iter(a["value"].values()), None) for a in items or []}


def _object(e: dict) -> tuple[str, str]:
    """(kind, name) of what a change event touched, from its path, resource, image or flag."""
    if e["source"] == "git":
        path = e.get("path") or ""
        folder, _, file = path.rpartition("/")
        kinds = {"destinationrules": "DestinationRule", "virtualservices": "VirtualService", "deployments": "Deployment"}
        return kinds.get(folder.split("/")[-1], folder or "File"), file.rsplit(".", 1)[0] or path
    if e["source"] == "gitops":
        return "Deployment", (e.get("image") or "").split(":")[0] or e.get("app", "")
    if e["source"] == "k8s_audit":
        kind, _, name = (e.get("resource") or "").partition("/")
        return {"configmap": "ConfigMap", "destinationrule": "DestinationRule"}.get(kind, kind or "Resource"), name
    return "FeatureFlag", e.get("flag", "")


def _changes_to_revisions(events: list[dict]) -> list[ConfigRevision]:
    """Every event that changed something becomes a ConfigRevision, whatever its source, so the safety chain and the
    recovery ladder treat a flag flip or a kubectl edit like a commit. Reads and plain syncs are not changes; a sync
    that names a commit sets that commit's synced_at."""
    synced = {e["revision"]: datetime.fromisoformat(e["at"]) for e in events
              if e["source"] == "gitops" and e.get("revision") and e.get("result", "Succeeded") == "Succeeded"}
    out = []
    for n, e in enumerate(events, start=1):
        at = datetime.fromisoformat(e["at"])
        kind, name = _object(e)
        src = e["source"]
        if src == "git" and e.get("field"):
            sha = e.get("sha", "")
            out.append(ConfigRevision(f"git:{sha}:{n}", e.get("repo", ""), e.get("path", ""), kind, name, e["field"],
                                      str(e.get("previous")), str(e.get("current")), sha, e.get("author", ""), at,
                                      e.get("message", ""), bool(e.get("is_emergency")), at, synced.get(sha)))
        elif src == "gitops" and e.get("image"):
            out.append(ConfigRevision(f"deploy:{n}", "gitops", e.get("app", ""), kind, name, "image", "",
                                      e["image"], e.get("revision", "(deploy)"), e.get("initiated_by", ""), at,
                                      f"deploy {e['image']} ({e.get('controller', '')})", False, at, at))
        elif src == "k8s_audit" and e.get("verb", "").lower() not in ("get", "list", "watch"):
            out.append(ConfigRevision(f"audit:{n}", "k8s_audit", e.get("resource", ""), kind, name,
                                      # an audit entry at Metadata level names the object, not the values: "" = unknown
                                      e.get("field") or "", str(e.get("previous", "")),
                                      str(e.get("value", "")), "(no commit)", e.get("user", ""), at,
                                      f"kubectl {e.get('verb')} {e.get('resource')}: {e.get('note', '')}", False, at, at))
        elif src == "feature_flag":
            out.append(ConfigRevision(f"flag:{n}", "feature_flag", e.get("provider", ""), kind, name, e.get("flag", ""),
                                      str(e.get("previous")), str(e.get("current")), "(no commit)", e.get("actor", ""),
                                      at, f"flag {e.get('flag')} {e.get('previous')} -> {e.get('current')}", False, at, at))
    return out


def _load_series(data: dict) -> dict:
    logs, spans = [], []
    for rl in (data.get("otlp", {}).get("logs") or {}).get("resourceLogs", []):
        svc = _attrs(rl["resource"].get("attributes")).get("service.name")
        for sl in rl.get("scopeLogs", []):
            for r in sl.get("logRecords", []):
                body = r.get("body") or {}
                logs.append({"id": f"log:{len(logs) + 1}", "service": svc, "severity": r.get("severityText"),
                             "timestamp": datetime.fromtimestamp(int(r["timeUnixNano"]) / 1e9).isoformat(),
                             "message": str(next(iter(body.values()), "")) if isinstance(body, dict) else str(body),
                             "trace_id": r.get("traceId"), "attributes": _attrs(r.get("attributes"))})
    for rs in (data.get("otlp", {}).get("traces") or {}).get("resourceSpans", []):
        svc = _attrs(rs["resource"].get("attributes")).get("service.name")
        for ss in rs.get("scopeSpans", []):
            for s in ss.get("spans", []):
                a = _attrs(s.get("attributes"))
                code = a.get("http.response.status_code") or a.get("http.status_code")  # stable and legacy names
                spans.append({"id": f"span:{s['spanId']}", "span_id": s["spanId"], "trace_id": s["traceId"],
                              "parent_span_id": s.get("parentSpanId") or None, "service": svc, "name": s.get("name"),
                              "span_kind": {1: "INTERNAL", 2: "SERVER", 3: "CLIENT"}.get(s.get("kind"), str(s.get("kind"))),
                              "status_code": "ERROR" if (s.get("status") or {}).get("code") == 2 else "OK",
                              "duration_ms": (int(s["endTimeUnixNano"]) - int(s["startTimeUnixNano"])) / 1e6,
                              "attributes": {**a, "http.response.status_code": int(code) if code else None}})
    ctx = data.get("context", {})
    for w in ctx.get("sync_windows", []):  # Part II files list windows beside the controllers
        for c in ctx.get("controllers", []):
            if c.get("name") == w.get("controller"):
                c.setdefault("sync_windows", []).append({**w, "active": w.get("active", w.get("active_at_end"))})
    return {
        "meta": {k: data.get(k) for k in ("scenario", "title", "window", "notes")},
        "context": ctx,
        "requests": [], "metrics": [], "logs": logs, "spans": spans,
        "series": data["counters"], "change_events": data.get("change_events", []),
        "revisions": _changes_to_revisions(data.get("change_events", [])),
    }
