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
    window = data.get("window", {})
    start = datetime.fromisoformat(window["start"]) if "start" in window else None
    ro = data["request_observations"]
    if isinstance(ro, dict):  # compact: columns once, rows as arrays; id derived from position
        rows = [dict(zip(ro["columns"], r), id=f"REQ-{n:05d}") for n, r in enumerate(ro["rows"], start=1)]
    else:
        rows = ro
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
