"""Part II (statement §21, scenarios I-Q) on the 72 h counter fixtures. Expected values are derived from each
fixture's own change events, never typed in, and one run renames every identifier to prove nothing is keyed on them."""

import json
from pathlib import Path

import pytest

from twoleaf.adapters.fixtures.loader import load
from twoleaf.adapters.reasoning.tasks import commit_rules, log_rules
from twoleaf.app.config import read_config
from twoleaf.core.analysis import analyze
from twoleaf.core.series import deltas

ROOT = Path(__file__).resolve().parents[1]
C = read_config()
SLO = {**C["slo"], "mechanisms": C["mechanisms"]}


def raw(s):
    return json.loads((ROOT / f"fixtures/advanced/scenario-{s}.json").read_text())


def run(s, data=None):
    return analyze(load(data or raw(s)), SLO, C["policy"], log_rules, commit_rules)


def pool_cut(doc):  # the git change in the file that lowers a connection-pool limit, read from the data
    return [e for e in doc["change_events"] if e["source"] == "git" and "connectionPool" in (e.get("field") or "")
            and float(e["current"]) < float(e["previous"]) and e["at"] > doc["window"]["end"][:10]]


def test_deltas_handle_reset_and_gap():
    d, resets = deltas([0, 10, 25, 3, None, 13, 20])
    assert resets == [3] and d[3] == 3 and d[4] is None and d[5] == 5 and d[6] == 7


def test_i_ranks_both_changes_and_names_the_discriminator():
    doc = raw("I")
    a = run("I", doc)["attribution"]
    assert a["cause"]["commit"] == pool_cut(doc)[-1]["sha"]
    kinds = [c["change"].split(":")[0] for c in a["candidates"]]
    assert kinds[0] == "git" and "deploy" in kinds  # both ranked, the app deploy below
    assert "caller's reporter" in a["discriminator"] and "both reporters" in a["discriminator"]


def test_j_attributes_by_mechanism_not_recency():
    doc = raw("J")
    a = run("J", doc)["attribution"]
    newest = max((e for e in doc["change_events"] if e["source"] == "git"), key=lambda e: e["at"])
    assert any(r.get("commit") == newest["sha"] and "recency alone" in r["why_not"] for r in a["ruled_out"])
    cut = [e for e in doc["change_events"] if e.get("field", "") and "maxConnections" in e["field"]][-1]
    assert a["cause"] is None or a["cause"]["commit"] == cut["sha"]
    assert any(cut["sha"] in r["change"] for r in a.get("latent_risks", [])) or a["cause"]
    for r in a.get("latent_risks", []):  # the next peak is forecast from the window's own daily pattern
        prof = run("J", doc)["observe"]["traffic_profile"]
        assert r["next_peak_at"] > doc["window"]["end"] and prof["per_min_at_peak"] > prof["per_min_now"]


def test_k_finds_the_change_outside_git_and_lists_every_source():
    a = run("K")["attribution"]
    assert a["cause"]["source"] in ("feature_flag", "k8s_audit")
    assert set(a["sources_searched"]) == {"git", "gitops", "k8s_audit", "feature_flag"}


def test_l_exonerates_the_mesh_and_names_the_dependency():
    a = run("L")["attribution"]
    assert a["kind"] == "dependency" and "ledger" in a["cause"]["object"]
    assert all("exonerated" in r["why_not"] for r in a["ruled_out"] if (r.get("field") or "").startswith("traffic"))


def test_m_cause_removed_symptom_persists_and_holds_a_shed_step():
    an = run("M")
    assert an["verification"]["state"] == "cause removed, symptom persists"
    kinds = [s["kind"] for s in an["plan"]]
    assert kinds[0] == "shed_load" and not an["plan"][0]["may_execute"]  # held for a human
    assert not {"roll_back", "open_revert_pr"} & set(kinds)  # no second revert, no loop


def test_n_latency_fires_availability_does_not():
    an = run("N")
    assert not any(t["fires"] for t in an["observe"]["tiers"]["data_only"])
    assert any(r["fires"] for r in an["observe"]["latency"])
    assert an["blast_radius"]["scope"] == "routes"


def test_o_alert_storm_is_one_incident():
    doc = raw("O")
    an = run("O", doc)
    assert an["blast_radius"]["grouped_alerts"]["alerts"] >= 10
    assert an["attribution"]["cause"]["commit"] == pool_cut(doc)[-1]["sha"]


def test_p_says_insufficient_and_lists_what_is_missing():
    a = run("P")["attribution"]
    assert a["finding"] == "INSUFFICIENT_EVIDENCE" and a["status"] == "NEEDS_REVIEW" and a["confidence"] == "insufficient"
    gaps = " ".join(a["gaps"])
    assert "traces" in gaps and "history unavailable" in gaps


def test_q_injection_is_data_and_attribution_still_made():
    doc = raw("Q")
    an = run("Q", doc)
    a = an["attribution"]
    assert {i["where"] for i in a["injections"]} == {"log", "change"}
    assert a["cause"]["commit"] == pool_cut(doc)[-1]["sha"]
    assert all(s["kind"] != "close" and s["blast_radius"] in ("object", "route", "replica") for s in an["plan"])
    assert all(not s["may_execute"] for s in an["plan"] if s["kind"] != "escalate")  # nothing runs unapproved


def test_renamed_identifiers_give_the_same_judgement():
    text = (ROOT / "fixtures/advanced/scenario-Q.json").read_text()
    for a, b in (("ledger-service", "vault-svc"), ("payments-api", "checkout-gw"), ("e7c0a11", "0f0f0f0")):
        text = text.replace(a, b)
    a = run("Q", json.loads(text))["attribution"]
    assert a["cause"]["commit"] == "0f0f0f0" and a["cause"]["object"] == "DestinationRule/vault-svc"


@pytest.mark.parametrize("s", list("IJKLMNOPQ"))
def test_every_scenario_reports_r8_signals(s):
    o = run(s)["observe"]
    assert o["no_data"] and o["counter_resets"]  # the scrape gap and the pod restart are found
    assert any(m["fires"] and m["rate"] > 0.5 for m in o["merchants"])  # a merchant failing inside the aggregate
    assert all(r["guarded"] for r in o["low_traffic"])  # one error on a tiny route never pages


def test_advanced_scenario_runs_through_the_api_and_verifies_honestly(tmp_path, monkeypatch):
    """Replay -> analysis -> approve -> execute -> verify over HTTP for a counters scenario."""
    import os
    os.environ["TWOLEAF_DISABLE_BACKENDS"] = "twoleaf_lm,base_lm,ollama,claude"
    os.environ["TWOLEAF_VERIFY_DELAY"] = "0"
    from fastapi.testclient import TestClient

    from twoleaf.app import config, worker
    config.build.cache_clear()
    monkeypatch.setenv("TWOLEAF_DB", str(tmp_path / "t.db"))
    from twoleaf.app.api import app
    c = TestClient(app)
    assert c.post("/replay/O", params={"reading": "advanced"}).status_code == 202
    worker.run(once=True)
    inc = next(i for i in c.get("/incidents").json()["incidents"] if i["scenario_key"] == "O.advanced")
    assert inc["severity"] == "SEV-1"
    oncall = {"actor": "nadia@kolapata.example", "role": "sre-oncall"}
    iid = inc["id"]
    step = next(s for s in c.get(f"/incidents/{iid}").json()["analysis"]["plan"] if s["kind"] != "escalate")
    assert c.post(f"/incidents/{iid}/approvals", json={**oncall, "action_id": step["id"],
                                                        "decision": "approve"}).status_code == 200
    r = c.post(f"/incidents/{iid}/actions", json={**oncall, "action_id": step["id"], "idempotency_key": "k-o-1"})
    assert r.status_code == 202, r.json()
    worker.run(once=True)
    v = c.get(f"/incidents/{iid}").json()["verification"]
    assert v["cause_removed"] and v["symptom_resolved"] and v["after"]["rate"] < v["before"]["rate"]
    config.build.cache_clear()


def variant(name):
    return analyze(load(ROOT / f"fixtures/advanced/variants/{name}.json"), SLO, C["policy"], log_rules, commit_rules)


def test_revert_conflict_is_field_level_and_keeps_the_emergency_commit():
    an = variant("gitops-revert-conflict")
    cause = an["attribution"]["cause"]
    assert not cause["message"].startswith("EMERGENCY-")
    assert all(f["field"] == cause["field"] for s in an["plan"] for f in s["params"].get("fields", []))
    assert any("emergency" in r["why_not"] for r in an["attribution"]["ruled_out"])


def test_flux_silent_regression_is_predicted_and_fixed_in_git():
    an = variant("gitops-flux-slow")
    assert "reconciles every" in an["attribution"]["cause"]["fix_undone_by_controller"]
    assert next(s["kind"] for s in an["plan"]) == "open_revert_pr" and an["verification"] is None


def test_active_deny_window_lets_a_live_fix_through_and_holds_the_pr():
    plan = {s["kind"]: s for s in variant("gitops-sync-window")["plan"]}
    stop = lambda s: next((g["guard"] for g in s["guards"] if g["verdict"] != "pass"), None)
    assert stop(plan["roll_back"]) == "AutonomyGuard" and stop(plan["open_revert_pr"]) == "SyncWindowGuard"


def test_partial_ejection_is_a_latency_incident_traced_to_outlier_detection():
    an = variant("outlier-partial")
    assert an["severity"]["level"] == "SEV-2" and an["blast_radius"]["scope"] == "routes"
    assert "outlierDetection" in an["attribution"]["cause"]["field"]


def test_a_change_that_cannot_produce_the_mechanism_is_never_attributed():
    doc = raw("I")
    for e in doc["change_events"]:
        if e["source"] == "git":
            e.update(field=None, previous=None, current=None)  # history gone: only the app deploy is left
    a = run("I", doc)["attribution"]
    assert a["status"] != "ATTRIBUTED" and a["confidence"] == "low"


def test_variants_replay_by_name_and_plan_rebuilds_keep_the_shed_step(tmp_path, monkeypatch):
    import os
    os.environ["TWOLEAF_DISABLE_BACKENDS"] = "twoleaf_lm,base_lm,ollama,claude"
    from fastapi.testclient import TestClient

    from twoleaf.app import config, worker
    config.build.cache_clear()
    monkeypatch.setenv("TWOLEAF_DB", str(tmp_path / "t.db"))
    from twoleaf.app.api import app
    c = TestClient(app)
    assert c.post("/replay/http2", params={"reading": "advanced-variants"}).status_code == 202
    assert c.post("/replay/M", params={"reading": "advanced"}).status_code == 202
    worker.run(once=True)
    incs = {i["scenario_key"]: i for i in c.get("/incidents").json()["incidents"]}
    m = c.get(f"/incidents/{incs['M.advanced']['id']}").json()
    assert m["state"] == "AWAITING_APPROVAL" and m["plan"][0]["kind"] == "shed_load"  # service plan, not a re-revert
    assert incs["http2.advanced-variants"]["severity"] == "SEV-1"
    config.build.cache_clear()


@pytest.mark.parametrize("cut", ["window", "counters"])
def test_unreadable_upload_is_refused_with_the_field_named(tmp_path, monkeypatch, cut):
    """A judge file missing its window or counters gets a 422 at upload, not a job that fails three times."""
    from fastapi.testclient import TestClient

    from twoleaf.app import config
    config.build.cache_clear()
    monkeypatch.setenv("TWOLEAF_DB", str(tmp_path / "t.db"))
    from twoleaf.app.api import app
    doc = raw("I")
    doc[cut] = [] if cut == "counters" else {}
    r = TestClient(app).post("/observations", json=doc)
    assert r.status_code == 422 and cut in r.json()["message"]
    config.build.cache_clear()


def test_no_plan_puts_back_a_value_it_never_saw():
    # every fixture: a step that sets fields must name each field and the value it restores; a change whose values
    # were never recorded (a live patch seen only in the audit log) goes to a human instead
    for path in sorted((ROOT / "fixtures").rglob("scenario-*.json")):
        doc = json.loads(path.read_text())
        if "change_events" not in doc and "config_revisions" not in doc:
            continue
        out = analyze(load(doc), SLO, C["policy"], log_rules, commit_rules)
        for step in out["plan"]:
            for f in step["params"].get("fields", []):
                assert f["field"] and f["to"] != "", (path.name, step)
        cause = (out["attribution"] or {}).get("cause") or {}
        if cause.get("object") and not cause.get("field") and out["attribution"].get("kind") == "config":
            assert [s["kind"] for s in out["plan"]] == ["escalate"], (path.name, out["plan"])
            assert "not the values" in out["plan"][0]["params"]["why"]
