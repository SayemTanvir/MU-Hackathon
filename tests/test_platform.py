"""Statement 14B/14C on the running API: fail-closed remediation with a read-only mode, the three alerts
firing and clearing with recorded evidence, and the live dashboard's fields."""

import os
import sqlite3

import pytest

os.environ["TWOLEAF_DISABLE_BACKENDS"] = "twoleaf_lm,base_lm,ollama,claude"
os.environ["TWOLEAF_VERIFY_DELAY"] = "0"

ONCALL = {"actor": "nadia@kolapata.example", "role": "sre-oncall"}


@pytest.fixture
def api(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient

    from twoleaf.app import config
    config.build.cache_clear()
    db = tmp_path / "t.db"
    monkeypatch.setenv("TWOLEAF_DB", str(db))
    from twoleaf.app.api import app
    yield TestClient(app), db
    config.build.cache_clear()


def _incident(c, scenario="A", reading="corrected"):
    from twoleaf.app import worker
    assert c.post(f"/replay/{scenario}", params={"reading": reading}).status_code == 202
    worker.run(once=True)
    inc = c.get("/incidents").json()["incidents"][0]
    step = next(s for s in c.get(f"/incidents/{inc['id']}").json()["plan"] if s["kind"] != "escalate")
    return inc["id"], step["id"]


def test_locked_store_refuses_remediation_but_analysis_stays_readable(api):
    c, db = api
    iid, sid = _incident(c)
    assert c.post(f"/incidents/{iid}/approvals", json={**ONCALL, "action_id": sid, "decision": "approve"}).is_success
    holder = sqlite3.connect(db, isolation_level=None)
    holder.execute("BEGIN IMMEDIATE")  # another writer holds the store: no write can land
    try:
        r = c.post(f"/incidents/{iid}/actions", json={**ONCALL, "action_id": sid, "idempotency_key": "k-fc"})
        assert r.status_code == 503 and r.json()["error"] == "FAIL_CLOSED"
        assert c.get(f"/incidents/{iid}").status_code == 200  # analysis is still served
        assert c.get("/status").json()["mode"] == "read-only"
        assert c.get("/readyz").json()["mode"] == "read-only"
    finally:
        holder.execute("ROLLBACK")
        holder.close()
    assert c.get("/status").json()["mode"] == "normal"
    r = c.post(f"/incidents/{iid}/actions", json={**ONCALL, "action_id": sid, "idempotency_key": "k-fc"})
    assert r.status_code == 202  # the same key works once the store is back: nothing was half-applied


def test_burn_alert_fires_and_clears_with_recorded_evidence(api):
    from twoleaf.app import worker
    c, _ = api
    iid, sid = _incident(c)
    a = c.get("/alerts").json()
    burn = [x for x in a["alerts"] if x["alert"] == "SLOBurnRate"]
    assert burn and burn[0]["incident"] == iid and burn[0]["rule"]["recovery"]
    assert set(a["rules"]) == {"SLOBurnRate", "WorkerStalled", "SelfHealRevert"}
    c.post(f"/incidents/{iid}/approvals", json={**ONCALL, "action_id": sid, "decision": "approve"})
    c.post(f"/incidents/{iid}/actions", json={**ONCALL, "action_id": sid, "idempotency_key": "k-al"})
    worker.run(once=True)
    worker.run(once=True)
    assert c.get(f"/incidents/{iid}").json()["verification"]["symptom_resolved"]
    a = c.get("/alerts").json()
    assert not [x for x in a["alerts"] if x["alert"] == "SLOBurnRate"]
    kinds = [(e["kind"], e["entity_id"]) for e in a["history"]]
    assert {("alert_fired", f"alert/SLOBurnRate:{iid}"), ("alert_pending", f"alert/SLOBurnRate:{iid}")} & set(kinds)
    assert ("alert_cleared", f"alert/SLOBurnRate:{iid}") in kinds


def test_self_heal_revert_alert_comes_from_the_change_history(api):
    c, _ = api
    _incident(c, "gitops-flux-slow", "advanced-variants")
    fired = [x for x in c.get("/alerts").json()["alerts"] if x["alert"] == "SelfHealRevert"]
    assert fired and "reconciles every" in fired[0]["summary"]


def test_dashboard_has_every_14b_field(api):
    c, _ = api
    _incident(c)
    d = c.get("/dashboard").json()
    s = d["services"][0]
    for k in ("service", "requests_per_min", "user_visible_error_rate", "burn_rate", "burn_windows",
              "budget_remaining_fraction", "excluded_by_rule"):
        assert s[k] is not None, k
    for w in s["burn_windows"]:  # every tier names its windows, so the dashboard can label the bars
        assert w["short_min"] and w["long_min"] and w["threshold"], w
    p = d["platform"]
    assert {"executed", "refused", "replayed", "failed"} <= set(p["actions"])
    assert p["traffic"]["requests_per_s"] > 0 and p["traffic"]["latency_ms"]["p95"] is not None
    assert "twoleaf_http_requests_total" in c.get("/metrics").text


def test_config_cache_hands_out_copies_and_rereads_on_change(tmp_path, monkeypatch):
    from twoleaf.app import config
    a = config.read_config()
    a["policy"]["autonomy_default"] = "L9"  # one caller's change must not leak to the next
    assert config.read_config()["policy"].get("autonomy_default") != "L9"
    config._config_cache["stamp"] = None  # what an edit on disk does: the next read parses again
    assert config.read_config() == config.read_config()


def test_telemetry_fails_over_to_the_second_path_and_stops_when_both_fail(api):
    from twoleaf.app import worker
    c, _ = api
    admin = ONCALL
    iid, sid = _incident(c)
    assert c.post(f"/incidents/{iid}/approvals", json={**ONCALL, "action_id": sid, "decision": "approve"}).is_success
    assert c.post("/chaos", json={**admin, "telemetry_down": ["database"]}).status_code == 200
    assert c.get("/status").json()["telemetry_paths"]["database"].startswith("down")
    r = c.post(f"/incidents/{iid}/actions", json={**ONCALL, "action_id": sid, "idempotency_key": "k-tf"})
    assert r.status_code == 202  # the file path carried it
    worker.run(once=True)
    hist = c.get("/history/telemetry/A.corrected").json()
    used = [e["data"] for e in hist["events"] if e["kind"] == "telemetry_failover"]
    assert used and used[0]["path"] == "file" and "database" in used[0]["failed"][0]
    c.post("/chaos", json={**admin, "telemetry_down": ["database", "file"]})
    assert c.get("/status").json()["mode"] == "read-only"
    r = c.post(f"/incidents/{iid}/actions", json={**ONCALL, "action_id": sid, "idempotency_key": "k-tf2"})
    assert r.status_code == 503 and r.json()["error"] == "TELEMETRY_UNAVAILABLE"
    assert c.get(f"/incidents/{iid}").status_code == 200  # what was analysed stays readable
    r = c.post("/replay/D")  # new telemetry is refused up front, not queued to fail in the worker
    assert r.status_code == 503 and r.json()["error"] == "TELEMETRY_UNAVAILABLE"
    c.post("/chaos", json={**admin, "telemetry_down": []})
    assert c.get("/status").json()["mode"] == "normal"


def test_an_upload_is_mirrored_so_it_survives_losing_the_database_copy(api):
    import json
    from pathlib import Path

    from twoleaf.app import worker
    c, db = api
    doc = json.loads((Path(__file__).resolve().parents[1] / "fixtures/corrected/scenario-A.compact.json").read_text())
    assert c.post("/observations", params={"key": "judge-1.upload"}, json=doc).status_code == 202
    assert (db.parent / "observations/judge-1.upload.json").exists()
    c.post("/chaos", json={**ONCALL, "telemetry_down": ["database"]})
    worker.run(once=True)
    assert any(i["scenario_key"] == "judge-1.upload" for i in c.get("/incidents").json()["incidents"])


def test_trace_owner_is_named_from_spans_and_checked_by_the_guardrail(api):
    """Statement §7 job 8: caller vs constrained callee from the traces; an answer naming a service no trace
    mentions, or citing a span that does not exist, is refused by the output guardrail."""
    from twoleaf.core import agent
    c, _ = api
    iid, _ = _incident(c)
    inc = c.get(f"/incidents/{iid}").json()
    owner = inc["agent"]["accepted"]["owner"]
    assert owner["caller"] != owner["callee"] and owner["spans"]
    spans = inc["analysis"]["evidence_index"]["spans"]
    brief = agent.trace_brief(spans)
    assert owner["callee"] in brief["services_in_traces"] and owner["caller"] in brief["services_in_traces"]
    # the model may only copy ids that exist: no raw trace span id (e.g. "b1-cli") reaches the brief
    shown = {v for r in brief["traces"] for k, v in r.items() if k in ("id", "parent") and v}
    assert shown <= set(spans) and not any("span_id" in r for r in brief["traces"])
    ids, svcs = set(spans), set(brief["services_in_traces"])
    assert agent.check_owner({**owner, "callee": "ledger-servise"}, ids, svcs)  # a look-alike name is refused
    assert agent.check_owner({**owner, "spans": ["SPN-INVENTED"]}, ids, svcs)
    assert agent.check_owner(owner, ids, svcs) is None


def test_every_fixture_is_listed_and_each_listed_scenario_resolves(api):
    """The UI builds its replay buttons from GET /scenarios: Part II variants (named by case) must be there, and
    every entry must open with POST /replay, so a listed button never 404s."""
    from twoleaf.app import config
    c, _ = api
    listed = c.get("/scenarios").json()["scenarios"]
    for reading, folder in config.FIXTURE_SETS.items():
        files = {f.name for f in folder.glob("*.json")} - {"index.json"}
        assert len([s for s in listed if s["reading"] == reading]) == len(files), reading
    for s in listed:
        assert config.fixture_path(s["scenario"], s["reading"]).exists(), s
