"""The statement §12 workflow over HTTP: replay, refuse, approve, execute, replay the key, verify, close,
plus each predictable error with its own code."""

import os
import threading

import pytest

os.environ["TWOLEAF_DISABLE_BACKENDS"] = "twoleaf_lm,base_lm,ollama,claude"
os.environ["TWOLEAF_VERIFY_DELAY"] = "0"
os.environ["TWOLEAF_RETRY_BACKOFF"] = "0"

from fastapi.testclient import TestClient

from twoleaf.app import config, worker

ONCALL = {"actor": "nadia@kolapata.example", "role": "sre-oncall"}


@pytest.fixture()
def client(tmp_path, monkeypatch):
    config.build.cache_clear()
    monkeypatch.setenv("TWOLEAF_DB", str(tmp_path / "t.db"))
    from twoleaf.app.api import app
    yield TestClient(app)
    config.build.cache_clear()


def test_readyz_stays_ready_when_the_worker_is_down(client):
    # 14A: a stopped worker must not take the API out of the balancer; it is reported as a warning
    r = client.get("/readyz")
    assert r.status_code == 200
    body = r.json()
    assert body["ready"] is True and body["problems"] == []
    assert any("worker heartbeat" in w for w in body["warnings"])


def incident_for(c, scenario):
    assert c.post(f"/replay/{scenario}").status_code == 202
    worker.run(once=True)
    return next(i for i in c.get("/incidents").json()["incidents"] if i["scenario_key"] == f"{scenario}.corrected")


def test_full_workflow_with_refusal_approval_replay_and_closure(client):
    c = client
    inc = incident_for(c, "A")
    iid = inc["id"]
    assert inc["state"] == "AWAITING_APPROVAL" and inc["severity"] == "SEV-1"
    # the statement's failing request: an agent, no approval, a human changed the target minutes ago
    r = c.post(f"/incidents/{iid}/actions", json={"action_id": "ACT-1", "action": "roll_back", "actor": "auto-agent",
                                                    "idempotency_key": "revert-ledger-maxconn"})
    assert r.status_code == 409 and r.json()["error"] == "HUMAN_RECENT_CHANGE"
    assert r.json()["detail"]["author"] and r.json()["detail"]["current_state"] == "AWAITING_APPROVAL"
    assert c.get(f"/incidents/{iid}").json()["state"] == "AWAITING_APPROVAL"  # prior state kept
    # a viewer may not approve
    r = c.post(f"/incidents/{iid}/approvals", json={"actor": "x", "role": "viewer", "action_id": "ACT-1",
                                                      "decision": "approve"})
    assert r.status_code == 403 and "sre-oncall" in r.json()["detail"]["held_by_roles"]
    # closing before verification
    r = c.post(f"/incidents/{iid}/closure", json=ONCALL)
    assert r.status_code == 409 and r.json()["error"] == "NOT_VERIFIED"
    # approve, execute, replay the same key
    assert c.post(f"/incidents/{iid}/approvals", json={**ONCALL, "action_id": "ACT-1",
                                                        "decision": "approve"}).status_code == 200
    body = {**ONCALL, "action_id": "ACT-1", "idempotency_key": "revert-ledger-maxconn"}
    r = c.post(f"/incidents/{iid}/actions", json=body)
    assert r.status_code == 202, r.json()
    worker.run(once=True)  # applies, then verifies from simulated post-fix traffic
    state = c.get(f"/incidents/{iid}").json()
    assert state["state"] == "VERIFYING" and state["verification"]["symptom_resolved"]
    # the change was made in Git, so the approved rollback is a real commit there too
    git = state["actions"]["ACT-1"]["git"]
    assert git["branch"] == "main" and len(git["commit"]) == 40 and "committed to Git" in state["actions"]["ACT-1"]["note"]
    r = c.post(f"/incidents/{iid}/actions", json=body)
    assert r.status_code == 200 and r.json()["replayed"] and r.json()["original"]["status"] == "applied"
    # a worker that died after applying hands the job out again: the key stops a second apply
    again = config.build()[0].run_action({"incident": iid, "action_id": "ACT-1", "key": body["idempotency_key"],
                                          "actor": "worker-2"})
    assert again["status"] == "applied"
    # wrong state for an execute: no longer awaiting approval
    r = c.post(f"/incidents/{iid}/actions", json={**body, "idempotency_key": "another-key"})
    assert r.status_code == 409 and r.json()["error"] == "INVALID_TRANSITION"
    assert c.post(f"/incidents/{iid}/verification", json={**ONCALL, "outcome": "recovered"}).status_code == 200
    r = c.post(f"/incidents/{iid}/closure", json={**ONCALL, "summary": "pool limit restored"})
    assert r.status_code == 200 and r.json()["state"] == "RESOLVED"
    assert r.json()["closure"]["budget_consumed_errors"] > 0
    kinds = [e["kind"] for e in c.get(f"/history/{iid}").json()["events"]]
    for k in ("action_refused", "approval_granted", "action_executed", "action_replayed", "closure_refused",
              "symptom_resolved", "incident_closed"):
        assert k in kinds, k
    assert kinds.count("action_executed") == 1  # the replay did not apply twice


def approved_incident(c):
    iid = incident_for(c, "A")["id"]
    assert c.post(f"/incidents/{iid}/approvals", json={**ONCALL, "action_id": "ACT-1",
                                                        "decision": "approve"}).status_code == 200
    return iid


def kinds_of(c, iid):
    return [e["kind"] for e in c.get(f"/history/{iid}").json()["events"]]


def test_simultaneous_duplicates_queue_the_action_once(client, monkeypatch):
    # R17 / 14D: the same key sent to API-1 and API-2 at the same moment. Both requests pass the first
    # "seen this key?" check before either writes; the check under the write lock must catch the second.
    c = client
    iid = approved_incident(c)
    store = config.build()[1]
    first_look = threading.Barrier(2)
    seen = threading.local()
    real_get = store.idem_get

    def get_after_both_looked(key):
        out = real_get(key)
        if threading.current_thread().name.startswith("dup") and not getattr(seen, "done", False):
            seen.done = True
            first_look.wait(timeout=5)
        return out

    monkeypatch.setattr(store, "idem_get", get_after_both_looked)
    body = {**ONCALL, "action_id": "ACT-1", "idempotency_key": "same-moment"}
    codes = []
    threads = [threading.Thread(target=lambda: codes.append(c.post(f"/incidents/{iid}/actions", json=body)
                                                            .status_code), name=f"dup{i}") for i in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    monkeypatch.undo()
    assert sorted(codes) == [200, 202]
    queued = store.db.execute("SELECT COUNT(*) FROM outbox WHERE kind='execute' AND payload LIKE "
                              "'%same-moment%'").fetchone()[0]
    assert queued == 1
    worker.run(once=True)
    kinds = kinds_of(c, iid)
    assert kinds.count("action_queued") == 1 and kinds.count("action_replayed") == 1
    assert kinds.count("action_executed") == 1  # one effect, two records


def test_a_job_that_raises_is_retried_and_applied_once(client, monkeypatch):
    # 14A: an interrupted action is retried without applying its side effect twice
    c = client
    iid = approved_incident(c)
    rem = config.build()[0].remediation
    real_apply, calls = rem.apply, []

    def flaky(*a):
        calls.append(1)
        if len(calls) == 1:
            raise RuntimeError("database is locked")
        return real_apply(*a)

    monkeypatch.setattr(rem, "apply", flaky)
    assert c.post(f"/incidents/{iid}/actions", json={**ONCALL, "action_id": "ACT-1",
                                                      "idempotency_key": "flaky"}).status_code == 202
    worker.run(once=True)
    kinds = kinds_of(c, iid)
    assert kinds.count("job_retry_scheduled") == 1 and "job_failed" not in kinds
    assert kinds.count("action_executed") == 1
    assert c.get(f"/incidents/{iid}").json()["state"] == "VERIFYING"


def test_a_job_that_keeps_failing_escalates_instead_of_hanging(client, monkeypatch):
    c = client
    iid = approved_incident(c)
    rem = config.build()[0].remediation
    monkeypatch.setattr(rem, "apply", lambda *a: (_ for _ in ()).throw(RuntimeError("git server down")))
    assert c.post(f"/incidents/{iid}/actions", json={**ONCALL, "action_id": "ACT-1",
                                                      "idempotency_key": "always-fails"}).status_code == 202
    worker.run(once=True)
    inc = c.get(f"/incidents/{iid}").json()
    assert inc["state"] == "ESCALATED" and inc["actions"]["ACT-1"]["status"] == "failed"
    kinds = kinds_of(c, iid)
    assert kinds.count("job_retry_scheduled") == worker.MAX_ATTEMPTS - 1 and kinds.count("job_failed") == 1
    assert "action_executed" not in kinds


def test_predictable_errors(client):
    c = client
    assert c.get("/incidents/INC-9999").status_code == 404
    iid = incident_for(c, "A")["id"]
    r = c.post(f"/incidents/{iid}/attribution", json={**ONCALL, "decision": "confirm", "change_event": "zzzzzzz"})
    assert r.status_code == 404 and "nothing was substituted" in r.json()["message"]
    r = c.post(f"/incidents/{iid}/approvals", json={"actor": "x"})
    assert r.status_code == 422 and "action_id" in r.json()["detail"]["fields"]
    r = c.post(f"/incidents/{iid}/actions", content=b"{not json", headers={"content-type": "application/json"})
    assert r.status_code == 422


def test_amplifier_fix_escalates_when_the_symptom_persists(client):
    c = client
    iid = incident_for(c, "D")["id"]
    c.post(f"/incidents/{iid}/approvals", json={**ONCALL, "action_id": "ACT-1", "decision": "approve"})
    assert c.post(f"/incidents/{iid}/actions", json={**ONCALL, "action_id": "ACT-1",
                                                      "idempotency_key": "d-retries"}).status_code == 202
    worker.run(once=True)
    inc = c.get(f"/incidents/{iid}").json()
    assert inc["state"] == "ESCALATED" and inc["verification"]["cause_removed"]
    assert not inc["verification"]["symptom_resolved"]


def test_fault_adapter_and_kill_switch(client):
    c = client
    assert c.post("/replay/A?agent=fault").status_code == 202
    worker.run(once=True)
    iid = c.get("/incidents").json()["incidents"][0]["id"]
    steps = c.get(f"/incidents/{iid}/trajectory").json()["steps"]
    assert {s["data"]["guardrail"] for s in steps} >= {"output", "tool", "policy", "budget"}
    assert c.get(f"/incidents/{iid}").json()["state"] == "ESCALATED"
    assert c.post("/killswitch", json={**ONCALL, "on": True}).json()["kill_switch"]
    assert c.get(f"/incidents/{iid}").json()["autonomy_effective"] == "L0"


def test_objective_change_recomputes_from_stored_data(client):
    c = client
    iid = incident_for(c, "A")["id"]
    old = c.get(f"/incidents/{iid}").json()
    before = old["analysis"]["observe"]["user_visible"]["burn_rate"]
    assert c.put("/slo", json={"objective": 0.99, "actor": "nadia"}).status_code == 403  # no role: automation
    assert c.put("/slo", json={"objective": 0.99, "actor": "vee", "role": "viewer"}).status_code == 403
    assert c.get("/slo").json()["objective"] != 0.99
    assert c.put("/slo", json={**ONCALL, "objective": 0.99}).status_code == 200
    worker.run(once=True)
    new = c.get(f"/incidents/{iid}").json()
    assert round(before / new["analysis"]["observe"]["user_visible"]["burn_rate"]) == 10
    assert new["updated_at"] > old["updated_at"]  # the queue and dashboard see that it changed


def test_platform_switches_take_only_well_typed_values(client):
    c = client
    r = c.post("/killswitch", json={**ONCALL, "on": "false"})  # a string must not flip the switch
    assert r.status_code == 422 and r.json()["detail"]["field"] == "on"
    assert c.get("/status").json()["kill_switch"] is False
    assert c.post("/chaos", json={**ONCALL, "telemetry_down": "database"}).status_code == 422
    assert c.post("/chaos", json={**ONCALL, "telemetry_down": ["disk"]}).status_code == 422
    assert c.put("/slo", json={**ONCALL, "exclusions": [1, 2]}).status_code == 422
    assert c.post("/autonomy", json={"actor": "vee", "role": "viewer", "level": "L9"}).status_code == 422  # fields first


def test_wrongly_typed_ids_and_plan_edits_are_422_not_500(client):
    c = client
    iid = incident_for(c, "A")["id"]
    r = c.post(f"/incidents/{iid}/actions", json={**ONCALL, "action_id": "ACT-1", "idempotency_key": 123})
    assert r.status_code == 422 and r.json()["detail"]["fields"] == ["idempotency_key"]
    for edits in ("x", [1], [{"action_id": "ACT-1", "params": "y"}]):
        r = c.post(f"/incidents/{iid}/plans", json={**ONCALL, "edits": edits})
        assert r.status_code == 422 and r.json()["detail"]["field"] == "edits", edits


def test_a_new_plan_asks_for_approval_again_instead_of_sticking(client):
    """An approval belongs to the plan it was given on. Approve at L0 (still refused), raise the incident to L2:
    the new plan must not keep a stale approval it does not use (the UI greyed Approve and never showed Execute),
    and it must not act on it by itself either. Approving again makes the step executable."""
    c = client
    iid = incident_for(c, "A")["id"]
    assert c.post("/autonomy", json={**ONCALL, "incident": iid, "level": "L0"}).status_code == 200
    assert c.post(f"/incidents/{iid}/approvals", json={**ONCALL, "action_id": "ACT-1",
                                                        "decision": "approve"}).status_code == 200
    assert c.post("/autonomy", json={**ONCALL, "incident": iid, "level": "L2"}).status_code == 200
    inc = c.get(f"/incidents/{iid}").json()
    step = next(s for s in inc["plan"] if s["id"] == "ACT-1")
    assert inc["state"] == "AWAITING_APPROVAL" and not step["may_execute"]  # changing a level executes nothing
    assert "ACT-1" not in inc["approvals"]  # so the Approve button is live again, not stuck
    voided = [e["data"] for e in inc["history"] if e["kind"] == "plan_created"][-1]["approvals_voided"]
    assert voided == ["ACT-1"]  # the audit trail says the earlier approval was set aside
    r = c.post(f"/incidents/{iid}/actions", json={**ONCALL, "action_id": "ACT-1", "idempotency_key": "k-stale"})
    assert r.status_code == 409  # the old approval cannot be used behind the new plan's back
    assert c.post(f"/incidents/{iid}/approvals", json={**ONCALL, "action_id": "ACT-1",
                                                        "decision": "approve"}).json()["plan"][0]["may_execute"]
    assert c.post(f"/incidents/{iid}/actions", json={**ONCALL, "action_id": "ACT-1",
                                                      "idempotency_key": "k-fresh"}).status_code == 202


def _step(c, iid, sid="ACT-1"):
    inc = c.get(f"/incidents/{iid}").json()
    return inc, next(s for s in inc["plan"] if s["id"] == sid)


def test_platform_autonomy_and_kill_switch_show_on_open_plans_at_once(client):
    """Changing the platform level or the kill switch must change what an open incident's plan shows (the UI
    kept offering Approve under L0), without planning anew, dropping approvals or executing anything."""
    c = client
    iid = approved_incident(c)
    assert _step(c, iid)[1]["may_execute"]
    assert c.post("/autonomy", json={**ONCALL, "level": "L0"}).status_code == 200
    inc, s = _step(c, iid)
    stop = next(g for g in s["guards"] if g["verdict"] != "pass")
    assert not s["may_execute"] and stop["guard"] == "AutonomyGuard" and "ACT-1" in inc["approvals"]
    assert c.post("/autonomy", json={**ONCALL, "level": "L2"}).status_code == 200
    assert _step(c, iid)[1]["may_execute"]  # the approval still counts: same plan
    assert c.post("/killswitch", json={**ONCALL, "on": True}).status_code == 200
    assert not _step(c, iid)[1]["may_execute"]
    assert c.post("/killswitch", json={**ONCALL, "on": False}).status_code == 200
    inc, s = _step(c, iid)
    assert s["may_execute"] and inc["state"] == "AWAITING_APPROVAL" and "action_executed" not in kinds_of(c, iid)


def test_an_incident_can_go_back_to_the_platform_level(client):
    c = client
    iid = incident_for(c, "A")["id"]
    assert c.post("/autonomy", json={**ONCALL, "incident": iid, "level": "L0"}).json()["autonomy"] == "L0"
    r = c.post("/autonomy", json={**ONCALL, "incident": iid, "level": "platform"})
    assert r.status_code == 200 and r.json()["autonomy"] is None
    assert c.get(f"/incidents/{iid}").json()["autonomy_effective"] == c.get("/status").json()["autonomy"]
    assert c.post("/autonomy", json={**ONCALL, "incident": iid, "level": "L9"}).status_code == 422


def test_a_rejected_plan_goes_to_review_and_runs_nothing_until_a_reviewer_plans_again(client):
    """Statement 9: AWAITING_APPROVAL moves to NEEDS_REVIEW on rejection; review moves to ATTRIBUTING on input."""
    c = client
    iid = approved_incident(c)
    r = c.post(f"/incidents/{iid}/approvals", json={**ONCALL, "action_id": "ACT-1", "decision": "reject",
                                                     "comment": "wrong target"})
    inc, s = _step(c, iid)
    assert r.status_code == 200 and inc["state"] == "NEEDS_REVIEW" and inc["approvals"] == {}
    assert s["rejected"]["by"] == ONCALL["actor"] and s["rejected"]["comment"] == "wrong target"
    r = c.post(f"/incidents/{iid}/actions", json={**ONCALL, "action_id": "ACT-1", "idempotency_key": "k-rej"})
    assert r.status_code == 409
    r = c.post(f"/incidents/{iid}/attribution", json={**ONCALL, "decision": "confirm"})  # plan again, same cause
    assert r.status_code == 200 and r.json()["state"] == "AWAITING_APPROVAL"
    assert "rejected" not in _step(c, iid)[1]  # a fresh plan starts clean
    moves = [(e["data"]["from"], e["data"]["to"]) for e in c.get(f"/history/{iid}").json()["events"]
             if e["kind"] == "state_changed"]
    assert ("AWAITING_APPROVAL", "NEEDS_REVIEW") in moves and ("NEEDS_REVIEW", "ATTRIBUTING") in moves


def advanced_incident(c, scenario):
    assert c.post(f"/replay/{scenario}", params={"reading": "advanced"}).status_code == 202
    worker.run(once=True)
    return next(i for i in c.get("/incidents").json()["incidents"] if i["scenario_key"] == f"{scenario}.advanced")


def test_every_review_case_asks_and_has_a_way_forward(client):
    """J (no incident yet, a latent risk), N (slow upstream, no config change) and P (insufficient evidence) wait
    in NEEDS_REVIEW. Each has an answer that moves it on; none is a dead end, and nothing runs on a guess."""
    c = client
    for key in ("J", "N", "P"):
        assert advanced_incident(c, key)["state"] == "NEEDS_REVIEW", key
    j, n, p = (advanced_incident(c, k)["id"] for k in ("J", "N", "P"))
    risk = c.get(f"/incidents/{j}").json()["analysis"]["attribution"]["latent_risks"][0]["change"]
    r = c.post(f"/incidents/{j}/attribution", json={**ONCALL, "decision": "confirm", "change_event": risk})
    assert r.status_code == 200 and r.json()["state"] == "ESCALATED"  # a human owns the risk before the peak
    r = c.post(f"/incidents/{n}/attribution", json={**ONCALL, "decision": "confirm"})  # hand the slow upstream over
    assert r.status_code == 200 and r.json()["state"] == "ESCALATED"
    r = c.post(f"/incidents/{p}/attribution", json={**ONCALL, "decision": "confirm"})
    assert r.status_code == 422 and r.json()["detail"]["field"] == "change_event"  # no cause to confirm: name one
    assert c.get(f"/incidents/{p}").json()["state"] == "NEEDS_REVIEW"
    # the reviewer names a recorded commit: the plan is built from that change, not from the empty cause
    changes = c.get(f"/incidents/{p}").json()["analysis"]["evidence_index"]["changes"]
    named = next(k for k, v in changes.items() if v["commit"] != "(no commit)")
    inc = c.post(f"/incidents/{p}/attribution", json={**ONCALL, "decision": "confirm", "change_event": named}).json()
    assert inc["analysis"]["attribution"]["cause"]["change"] == named
    assert inc["analysis"]["attribution"]["attributed_by"] == ONCALL["actor"]
    assert any(s["change"] == named and s["kind"] != "escalate" for s in inc["plan"])


def test_an_operator_can_sign_off_or_decline_the_cause_after_a_plan_exists(client):
    """The UI offers Confirm cause / Decline on an incident already awaiting approval. Both must work there
    along the statement's state machine, not answer 409."""
    c = client
    iid = approved_incident(c)
    inc = c.get(f"/incidents/{iid}").json()
    commit = inc["analysis"]["attribution"]["cause"]["commit"]
    r = c.post(f"/incidents/{iid}/attribution", json={**ONCALL, "decision": "confirm", "change_event": commit})
    inc = r.json()
    assert r.status_code == 200 and inc["state"] == "AWAITING_APPROVAL" and inc["approvals"] == {}  # new plan
    assert kinds_of(c, iid).count("cause_attributed") == 2  # twoleaf's, then the operator's sign-off
    r = c.post(f"/incidents/{iid}/attribution", json={**ONCALL, "decision": "decline", "reason": "wrong change"})
    assert r.status_code == 200 and r.json()["state"] == "NEEDS_REVIEW" and r.json()["approvals"] == {}
    r = c.post(f"/incidents/{iid}/actions", json={**ONCALL, "action_id": "ACT-1", "idempotency_key": "k1"})
    assert r.status_code == 409  # nothing runs on a declined cause


def test_a_replay_can_be_followed_until_its_incident_exists(client):
    # the page follows the job a replay returns instead of guessing when the analysis is done
    queued = client.post("/replay/A").json()
    j = client.get(f"/jobs/{queued['job']}").json()
    assert j["status"] == "pending" and j["incident"] is None and j["ahead"] == 0
    worker.run(once=True)
    j = client.get(f"/jobs/{queued['job']}").json()
    assert j["status"] == "done" and j["incident"]
    assert client.get(f"/incidents/{j['incident']}").json()["scenario_key"] == "A.corrected"
    assert client.get("/jobs/999999").status_code == 404


def test_a_stopped_worker_finishes_the_job_in_hand_and_claims_no_more(client, monkeypatch):
    # a release sends SIGTERM to the old worker: the job it holds must end as done, the next stays queued
    first, second = (client.post(f"/replay/{s}").json()["job"] for s in ("A", "B"))

    def handle(job):
        worker.STOPPING.set()  # the signal arrives while this job runs
        return "no incident"

    monkeypatch.setattr(worker, "handle", handle)
    t = threading.Thread(target=worker.run)
    t.start()
    t.join(10)
    worker.STOPPING.clear()
    assert not t.is_alive()
    assert client.get(f"/jobs/{first}").json()["status"] == "done"
    assert client.get(f"/jobs/{second}").json()["status"] == "pending"


def test_an_analysis_reports_each_stage_as_it_is_reached(client):
    # the page shows these live while the worker runs; each carries the real result of that stage
    job = client.post("/replay/A").json()["job"]
    worker.run(once=True)
    j = client.get(f"/jobs/{job}").json()
    stages = [p["stage"] for p in j["progress"]]
    order = ["telemetry", "measure", "cause", "agent", "plan"]
    seen = [s for s in stages if s in order]
    assert [s for i, s in enumerate(seen) if i == 0 or seen[i - 1] != s] == order  # in order, a stage may repeat
    inc = client.get(f"/incidents/{j['incident']}").json()
    rate = f"{inc['analysis']['observe']['user_visible']['rate']:.2%}"
    assert rate in next(p["detail"] for p in j["progress"] if p["stage"] == "measure")
    # replaying the same telemetry while the incident is open refreshes it and says so
    again = client.post("/replay/A").json()["job"]
    worker.run(once=True)
    j2 = client.get(f"/jobs/{again}").json()
    assert j2["incident"] == j["incident"] and j2["progress"][-1]["stage"] == "updated"


def test_every_scenario_is_listed_with_the_title_from_its_fixture_index(client):
    import json as _json

    from twoleaf.app.config import FIXTURE_SETS
    index = _json.loads((FIXTURE_SETS["corrected"] / "index.json").read_text())["scenarios"]
    listed = {s["scenario"]: s["title"] for s in client.get("/scenarios").json()["scenarios"]
              if s["reading"] == "corrected"}
    assert listed and all(listed[i["id"]] == i["title"] for i in index if i["id"] in listed)


def test_a_preview_measures_the_fix_on_a_copy_and_changes_nothing(client):
    iid = incident_for(client, "A")["id"]
    before = client.get(f"/incidents/{iid}").json()
    p = client.get(f"/incidents/{iid}/actions/ACT-1/preview").json()
    assert p["simulated"] and p["after"]["rate"] < p["before"]["rate"] and p["cause_removed"]
    after = client.get(f"/incidents/{iid}").json()
    assert after["state"] == before["state"] and after["actions"] == before["actions"]
    assert client.get(f"/incidents/{iid}/git").json()["commits"] == []  # no repository was touched
    esc = next(s["id"] for s in after["plan"] if s["kind"] == "escalate")
    assert client.get(f"/incidents/{iid}/actions/{esc}/preview").status_code == 422


def test_the_postmortem_is_written_from_the_record_and_committed_next_to_the_fix(client):
    iid = approved_incident(client)
    assert client.post(f"/incidents/{iid}/postmortem", json=ONCALL).status_code == 409  # not resolved yet
    client.post(f"/incidents/{iid}/actions", json={**ONCALL, "action_id": "ACT-1", "idempotency_key": "pm-1"})
    worker.run(once=True)
    client.post(f"/incidents/{iid}/verification", json={**ONCALL, "outcome": "recovered"})
    assert client.post(f"/incidents/{iid}/closure", json={**ONCALL, "summary": "ok"}).json()["state"] == "RESOLVED"
    inc = client.get(f"/incidents/{iid}").json()
    md = client.get(f"/incidents/{iid}/postmortem").json()["markdown"]
    cause = inc["analysis"]["attribution"]["cause"]
    for text in (inc["id"], cause["commit"], cause["previous_value"], inc["actions"]["ACT-1"]["git"]["commit"][:7]):
        assert str(text) in md
    assert client.post(f"/incidents/{iid}/postmortem", json={"actor": "v", "role": "viewer"}).status_code == 403
    out = client.post(f"/incidents/{iid}/postmortem", json=ONCALL).json()["committed"]
    log = client.get(f"/incidents/{iid}/git").json()
    assert log["commits"][0]["sha"] == out["commit"] and out["path"] in log["commits"][0]["files"]
    assert log["commits"][0]["author"] == ONCALL["actor"]
    fix = next(c for c in log["commits"] if c["sha"] == inc["actions"]["ACT-1"]["git"]["commit"])
    assert f'+"{cause["field"]}":"{cause["previous_value"]}"' in fix["diff"].replace(" ", "")  # each commit's change


def test_services_reads_a_parallel_branch_in_the_edge_path(client):
    # the statement's files list a parallel branch as a nested list inside context.edge_path
    import json
    from pathlib import Path

    doc = json.loads((Path(__file__).resolve().parents[1] / "fixtures/scenario-A.compact.json").read_text())
    assert any(isinstance(p, list) for p in doc["context"]["edge_path"])
    assert client.post("/observations", params={"key": "nested.upload"}, json=doc).status_code == 202
    r = client.get("/services")
    assert r.status_code == 200
    on_edge = {s["id"] for s in r.json()["services"] if s["on_edge_path"]}
    assert {"payments-api", "ledger-service", "kyc-service"} <= on_edge
