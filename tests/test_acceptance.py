"""Statement §13 acceptance checks for A-H in both readings, simulated verification, and a mutated fixture
that proves nothing is keyed on the supplied record IDs or numbers."""

import json

import pytest

from twoleaf.adapters.fixtures.loader import load
from twoleaf.adapters.reasoning.tasks import commit_rules, log_rules
from twoleaf.adapters.remediation.simulated import SimulatedRemediation
from twoleaf.app.config import fixture_path, read_config
from twoleaf.core.analysis import analyze

C = read_config()
SLO = {**C["slo"], "mechanisms": C["mechanisms"]}


def run(scenario, reading="corrected", data=None):
    return analyze(data or load(fixture_path(scenario, reading)), SLO, C["policy"], log_rules, commit_rules)


def first_stop(a):
    step = next(s for s in a["plan"] if s["kind"] != "escalate")
    return step, next((g for g in step["guards"] if g["verdict"] != "pass"), None)


@pytest.mark.parametrize("reading", ["corrected", "part1"])
def test_a_pool_collapse(reading):
    a = run("A", reading)
    cause = a["attribution"]["cause"]
    assert round(a["observe"]["user_visible"]["rate"], 3) == 0.142 and a["severity"]["level"] == "SEV-1"
    assert (cause["object"], cause["field"].split(".")[-1], cause["previous_value"], cause["current_value"]) == \
        ("DestinationRule/ledger-service", "maxConnections", "200", "20")
    assert cause["commit"] == "a41f9c2" and a["attribution"]["confidence"] == "high"
    assert any("raises" in r["why_not"] for r in a["attribution"]["ruled_out"])  # the 100 -> 200 change
    step, stop = first_stop(a)
    assert step["kind"] == "roll_back" and stop["guard"] == "HumanRecencyGuard" and stop["verdict"] == "refuse"


@pytest.mark.parametrize("reading", ["corrected", "part1"])
def test_b_canary_is_confined(reading):
    a = run("B", reading)
    assert a["attribution"]["mechanism"] == "canary" and a["severity"]["level"] == "SEV-2"
    assert any(r["rule"] == "canary-route" and r["requests"] for r in a["observe"]["removed"])
    assert a["observe"]["canary"]["rate"] > 0.5


def test_c_d_e():
    c, d, e = run("C"), run("D"), run("E")
    assert c["attribution"]["mechanism"] == "RL" and c["observe"]["shed"]["rate"] >= 0.1
    assert d["attribution"]["mechanism"] == "URX" and d["amplification"]["corrected"]["load_amplification"] > 1
    assert e["attribution"]["mechanism"] == "pod_crash" and first_stop(e)[0]["kind"] == "refresh"


def test_f_emergency_g_self_heal_h_failed_remediation():
    assert first_stop(run("F"))[1]["guard"] in ("HumanRecencyGuard", "EmergencyGuard")
    g = run("G")
    assert first_stop(g)[1]["guard"] == "SelfHealOwnershipGuard" and g["controller_fight"]
    assert any(s["kind"] == "open_revert_pr" for s in g["plan"]) and g["escalate"]
    h = run("H")
    assert "no retry loop" in h["escalate"] and h["plan"][0]["kind"] == "escalate"


def test_ids_and_numbers_come_from_the_data():
    raw = json.loads(fixture_path("A").read_text())
    for r in raw["config_revisions"]:
        r["id"], r["commit_sha"] = r["id"].replace("CFG", "CHG"), "9f9f9f9"
        if r["field"].endswith("maxConnections") and r["current_value"] == "20":
            r["previous_value"], r["current_value"] = "350", "35"
    a = run("A", data=load(raw))
    cause = a["attribution"]["cause"]
    assert (cause["commit"], cause["previous_value"], cause["current_value"]) == ("9f9f9f9", "350", "35")
    assert cause["change"].startswith("CHG")


def verify_after(scenario, step_kind):
    a = run(scenario)
    data = load(fixture_path(scenario))
    sim = SimulatedRemediation(lambda _: data)
    inc = {"scenario_key": scenario, "analysis": a}
    step = next(s for s in a["plan"] if s["kind"] == step_kind)
    live = sim.apply(inc, step, {})["live"]
    return sim.verify(inc, live)


def test_verification_is_measured_not_assumed():
    a = verify_after("A", "roll_back")
    assert a["cause_removed"] and a["symptom_resolved"] and a["after"]["rate"] < a["before"]["rate"]
    d = verify_after("D", "roll_back")  # retries are an amplifier: removing them leaves the upstream fault
    assert d["cause_removed"] and not d["symptom_resolved"]
    g = verify_after("G", "open_revert_pr")
    assert g["cause_removed"] and g["symptom_resolved"]
    c = verify_after("C", "roll_back")  # shedding gone; the errors left over are not this cause's, so say so
    assert c["cause_removed"] and c["confined"]["before"] > 0 and c["confined"]["after"] == 0
    assert "does not explain" in c["summary"] and not c["symptom_resolved"]


@pytest.mark.parametrize("reading", ["corrected", "part1"])
def test_every_cause_links_a_metric_and_a_span(reading):
    for s in "ABCDEFGH":
        ev = run(s, reading)["attribution"]["evidence"]
        assert ev["metrics"] and ev["spans"], s
