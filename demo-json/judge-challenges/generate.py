"""Build small, deterministic synthetic files for Replay telemetry → Upload JSON."""

import json
from datetime import datetime, timedelta
from itertools import accumulate
from pathlib import Path

HERE = Path(__file__).resolve().parent
END = datetime.fromisoformat("2026-10-17T11:00:00+06:00")
START = END - timedelta(minutes=5)
COLUMNS = ["timestamp", "route", "service", "outcome", "attempt_number", "is_canary", "mesh_rejected", "latency_ms"]
ROUTE = "/v1/payments/charge"
SERVICE = "payments-api"
UPSTREAM = "ledger-service"
POOL = "trafficPolicy.connectionPool.tcp.maxConnections"
CLUSTER = f"outbound|8080||{UPSTREAM}.payments.svc.cluster.local"


def window(start=START):
    return {"start": start.isoformat(), "end": END.isoformat()}


def rows(*groups):
    """Each group holds a count, outcome, attempt number, canary flag and mesh rejection flag."""
    table = []
    for count, outcome, attempt, canary, shed in groups:
        for i in range(count):
            route = ROUTE + "/canary" if canary else ROUTE
            table.append([299 * i // max(1, count - 1), route, SERVICE, outcome, attempt, canary, shed,
                          60 if outcome == "success" else 250])
    return {"columns": COLUMNS, "rows": sorted(table, key=lambda row: row[0])}


def revision(name, sha, field, old, new, *, age, human=False, kind="DestinationRule", prefix="destinationrules"):
    when = (END - timedelta(minutes=age)).isoformat()
    return {
        "id": f"judge:{sha}", "repository": "demo/mesh", "path": f"{prefix}/{name}.yaml",
        "object_kind": kind, "object_name": name, "field": field, "previous_value": old,
        "current_value": new, "commit_sha": sha,
        "author": "sre-oncall@example.test" if human else "deploy-bot@example.test",
        "committed_at": when, "synced_at": when, "message": f"Set {field} from {old} to {new}",
    }


def evidence(flag, message, metric, value):
    return {
        "metric_series": [{"id": "judge-metric", "name": metric, "labels": {"cluster": CLUSTER,
                           "response_flags": flag}, **{f"window_{k}": v for k, v in window().items()}, "value": value}],
        "log_lines": [{"id": "judge-log", "timestamp": (START + timedelta(minutes=1)).isoformat(),
                       "service": SERVICE, "message": message, "response_flags": flag, "trace_id": "judge-trace",
                       "upstream_cluster": CLUSTER, "reporter": "source"}],
        "trace_spans": [{"id": "judge-span", "trace_id": "judge-trace", "span_id": "judge-client",
                         "service": SERVICE, "span_kind": "CLIENT", "status_code": "ERROR",
                         "attributes": {"http.response.status_code": 503, "server.address": UPSTREAM,
                                        "response_flags": flag}}],
    }


def request_data(observations, **signals):
    return {"window": window(), "request_observations": observations, **signals}


def pool_data(revisions):
    return request_data(
        rows((184, "success", 1, False, False), (16, "error", 1, False, False)),
        **evidence("UO", "upstream connect error; reset reason: overflow", "envoy_cluster_upstream_rq_pending_overflow", 16),
        config_revisions=revisions,
    )


def counter_data(minutes_with_errors):
    """Six hours at 1,000 requests/minute, with 40 failures/minute in the final faulty stretch."""
    minutes = 360
    errors = [0] * (minutes - minutes_with_errors) + [40] * minutes_with_errors
    return {
        "window": {**window(END - timedelta(minutes=minutes)), "step_seconds": 60},
        "counters": [
            {"name": "istio_requests_total", "labels": {"reporter": "destination", "destination_service": SERVICE,
             "response_code": code}, "values": list(accumulate(increments, initial=0))}
            for code, increments in (("200", [1_000 - e for e in errors]), ("503", errors))
        ],
    }


def case(slug, title, expected, data):
    return slug, {"_demo": {"synthetic": True, "expected_rules_mode": expected}, "scenario": f"judge-{slug}",
                  "title": title, **data}


def cases():
    main_change = revision(UPSTREAM, "c421a92", POOL, "240", "36", age=47)
    more_recent = revision("fx-rates", "f013a77", "trafficPolicy.connectionPool.http.idleTimeout", "30s", "45s", age=8)
    pool_outcome = {"state": "AWAITING_APPROVAL", "user_visible": [16, 200], "mechanism": "UO",
                    "confidence": "high", "object": f"DestinationRule/{UPSTREAM}", "field": POOL,
                    "change_values": ["240", "36"], "first_guard": "AutonomyGuard"}

    yield case("conflicting-changes", "Judge · Two changes, one explains the overflow", {
        **pool_outcome, "ruled_out_sha": more_recent["commit_sha"], "workflow": "RESOLVED",
    }, pool_data([main_change, more_recent]))

    yield case("missing-evidence", "Judge · Errors visible, root cause unknown", {
        "state": "NEEDS_REVIEW", "user_visible": [16, 200], "confidence": "insufficient",
        "gaps": ["no log evidence", "no span evidence", "no change whose field can produce this failure"],
    }, {"window": window(), "request_observations": pool_data([])["request_observations"]})

    for age, guard in ((29, "HumanRecencyGuard"), (30, "AutonomyGuard")):
        yield case(f"human-change-{age}m", f"Judge · On-call changed the limit {age} minutes ago", {
            **pool_outcome, "first_guard": guard,
            **({"guard_age_min": 29, "blocked_action": "HUMAN_RECENT_CHANGE"} if age == 29 else {}),
        }, pool_data([revision(UPSTREAM, "e293a14", POOL, "240", "36", age=age, human=True)]))

    yield case("mixed-traffic", "Judge · Stable, canary, shed and retry traffic together", {
        "state": "AWAITING_APPROVAL", "user_visible": [0, 500], "raw": [125, 625], "severity": "SEV-2",
        "mechanism": "canary", "page": False,
        "excluded": {"canary-route": 40, "mesh-local-rate-limit": 70, "retried-attempt": 15},
    }, request_data(rows((500, "success", 1, False, False), (35, "error", 1, True, False),
                         (5, "error", 2, True, False), (70, "error", 1, False, True),
                         (15, "error", 2, False, False)),
                    **evidence("-", "upstream returned 503 to canary", "http_requests_errors_total", 40),
                    config_revisions=[revision(f"{UPSTREAM}-canary", "b5749a2", "subsets[canary].labels.version",
                                               "v70", "v71", age=9)]))

    yield case("short-burst", "Judge · Four percent errors for only five minutes", {
        "state": "NO_INCIDENT", "user_visible": [200, 5000], "raw": [200, 360000], "tier_one_burn": [40, 10 / 3],
        "page": False,
    }, counter_data(5))

    yield case("sustained-failure", "Judge · Four percent errors for an hour", {
        "state": "NEEDS_REVIEW", "user_visible": [200, 5000], "raw": [2400, 360000], "tier_one_burn": [40, 40],
        "severity": "SEV-1", "page": True, "confidence": "insufficient",
    }, counter_data(60))

    yield case("retry-amplifier", "Judge · Removing retries leaves the primary failure", {
        "state": "AWAITING_APPROVAL", "user_visible": [4, 100], "raw": [12, 108], "mechanism": "URX",
        "attempts_per_failed_request": 3, "workflow": "ESCALATED",
    }, request_data(rows((96, "success", 1, False, False), (4, "error", 1, False, False),
                         (4, "error", 2, False, False), (4, "error", 3, False, False)),
                    **evidence("URX", "retry exhausted; upstream returned an error", "envoy_cluster_upstream_rq_retry", 8),
                    config_revisions=[revision("payments-to-ledger", "a2c5e17", "http[0].retries.attempts", "0", "2",
                                               age=70, kind="VirtualService", prefix="virtualservices")]))

    healthy = rows((100, "success", 1, False, False))
    yield case("healthy-upload", "Judge · Healthy traffic should create no incident", {
        "state": "NO_INCIDENT", "user_visible": [0, 100],
    }, request_data(healthy))

    yield case("missing-counter-window", "Judge · Invalid counter file without window.end", {
        "upload_status": 422, "error": "VALIDATION_FAILED", "message": "window.start and window.end",
    }, {"window": {"start": START.isoformat()}, "counters": counter_data(5)["counters"][:1]})

    verbose = [dict(zip(COLUMNS, row, strict=True), id=f"judge-request-{i}")
               for i, row in enumerate(healthy["rows"][:2], 1)]
    yield case("verbose-format", "Judge · Row objects instead of compact rows", {
        "state": "NO_INCIDENT", "user_visible": [0, 2],
    }, request_data(verbose))


def serialize(payload):
    return "{\n" + ",\n".join(f"  {json.dumps(key)}: {json.dumps(value, ensure_ascii=False)}"
                               for key, value in payload.items()) + "\n}\n"


if __name__ == "__main__":
    for name, payload in cases():
        (HERE / f"{name}.json").write_text(serialize(payload), encoding="utf-8")
