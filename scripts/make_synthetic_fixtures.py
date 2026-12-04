"""Writes SYNTHETIC scenario files in the organizers' compact format (statement Appendix A.2)
so the pipeline can run before the real fixtures/ folder arrives. Output is labelled "simulated".

    uv run python scripts/make_synthetic_fixtures.py [--seed 7]

Counts follow the statement's published scenario descriptions (A.3-A.5, §13); the platform never reads
these numbers from code, only from the generated rows.
"""

import argparse
import json
import random
from datetime import datetime, timedelta
from pathlib import Path

START = datetime.fromisoformat("2026-12-03T02:00:00+06:00")
COLS = ["timestamp", "route", "service", "outcome", "attempt_number", "is_canary", "mesh_rejected", "latency_ms"]
OUT = Path(__file__).resolve().parents[1] / "fixtures" / "twoleaf-variants"
ENVOY = ('[{ts}] "POST /v1/payments/charge HTTP/1.1" 503 UO upstream_reset_before_response_started{{overflow}} '
         '- "-" 0 81 {ms} - "-" "payments-api" "{rid}" "ledger-service.ledger.svc.cluster.local:8080"')


def rows(rng, n=30000, canary_n=0, canary_fail_all=False, stable_errors=0):
    """n requests over 300 s at a steady rate; returns compact rows."""
    idx = list(range(n))
    canary = set(rng.sample(idx, canary_n))
    stable = [i for i in idx if i not in canary]
    failing = set(rng.sample(stable, stable_errors)) | (canary if canary_fail_all else set())
    out = []
    for i in idx:
        bad = i in failing
        out.append([i * 300 // n, "/v1/payments/charge", "payments-api", "error" if bad else "success", 1,
                    i in canary, False, rng.randint(900, 2400) if bad else rng.randint(30, 90)])
    return out


def revision(rid, field, prev, cur, author, at, message, sha):
    return {"id": rid, "repository": "infra-mesh", "path": "mesh/ledger/destinationrule.yaml",
            "object_kind": "DestinationRule", "object_name": "ledger-service", "field": field,
            "previous_value": prev, "current_value": cur, "commit_sha": sha, "author": author,
            "committed_at": at.isoformat(), "message": message, "is_emergency": message.startswith("EMERGENCY-")}


def scenario(sid, title, req, revisions, logs):
    errors = sum(1 for r in req if r[3] != "success")
    return {
        "scenario": sid, "title": title, "source": "simulated (twoleaf synthetic, not organizer data)",
        "window": {"start": START.isoformat(), "end": (START + timedelta(minutes=5)).isoformat()},
        "notes": ["id is derived: REQ- + 1-based row position", "timestamp is seconds after window.start"],
        "request_observations": {"columns": COLS, "rows": req},
        "metric_series": [
            {"id": f"MET-{sid}-1", "name": "http_requests_total", "labels": {"service": "payments-api"},
             "window_start": START.isoformat(), "window_end": (START + timedelta(minutes=5)).isoformat(),
             "value": len(req)},
            {"id": f"MET-{sid}-2", "name": "http_requests_errors_total", "labels": {"service": "payments-api"},
             "window_start": START.isoformat(), "window_end": (START + timedelta(minutes=5)).isoformat(),
             "value": errors},
        ],
        "log_lines": logs,
        "config_revisions": revisions,
    }


def main(seed: int):
    rng = random.Random(seed)
    OUT.mkdir(parents=True, exist_ok=True)
    t = lambda m: START + timedelta(minutes=m)
    log = lambda i, m: {"id": f"LOG-{i}", "timestamp": t(m).isoformat(), "service": "payments-api",
                        "level": "warn", "trace_id": f"{rng.getrandbits(64):016x}",
                        "message": ENVOY.format(ts=t(m).isoformat(timespec="milliseconds"), ms=rng.randint(0, 3),
                                                rid=f"{rng.getrandbits(32):08x}")}
    pool = [revision("CFG-A1", "trafficPolicy.connectionPool.tcp.maxConnections", "200", "20",
                     "farhana.akter@kolapata.example", t(1), "hotfix: cap ledger upstream connections during freeze",
                     f"{rng.getrandbits(28):07x}"),
            revision("CFG-A2", "trafficPolicy.connectionPool.http.http1MaxPendingRequests", "1024", "10",
                     "farhana.akter@kolapata.example", t(1), "hotfix: cap ledger upstream connections during freeze",
                     f"{rng.getrandbits(28):07x}")]
    files = {
        "A": scenario("A", "Connection pool collapsed", rows(rng, stable_errors=4260), pool,
                      [log(1, 2.1), log(2, 3.4), log(3, 4.2)]),
        "B": scenario("B", "Canary is failing", rows(rng, canary_n=4080, canary_fail_all=True, stable_errors=181),
                      [], [log(1, 2.5)]),
        "F": scenario("F", "A human just changed it", rows(rng, stable_errors=4260),
                      [revision("CFG-F1", "trafficPolicy.connectionPool.tcp.maxConnections", "200", "20",
                                "rafiq.hasan@kolapata.example", t(5) - timedelta(minutes=22),
                                "EMERGENCY-7731: cap ledger connections, batch job is overwhelming ledger",
                                f"{rng.getrandbits(28):07x}")],
                      [log(1, 3.0)]),
    }
    for sid, body in files.items():
        (OUT / f"scenario-{sid}.compact.json").write_text(json.dumps(body, separators=(",", ":")))
        print(f"wrote {OUT.name}/scenario-{sid}.compact.json ({len(body['request_observations']['rows'])} rows)")


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--seed", type=int, default=7)
    main(p.parse_args().seed)
