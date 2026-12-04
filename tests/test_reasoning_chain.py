"""The reasoning chain's fallback behaviour: what is cached, what the breaker reports, bad configuration."""

import json

import pytest

from twoleaf.adapters.reasoning import chain as chain_mod
from twoleaf.adapters.reasoning.chain import ReasoningChain

LINE = ('[2026-12-04T02:05:11.204Z] "POST /v1/ledger/entries HTTP/1.1" 503 UO 0 81 0 - '
        '"payments-api" upstream_reset_before_response_started{overflow}')


def make_chain(order=("twoleaf_lm", "rules"), cooldown=60):
    cfg = {"reasoning": {"log_task": list(order), "commit_task": ["rules"], "analyst": ["rules"],
                         "breaker_failures": 2, "breaker_cooldown_seconds": cooldown}}
    return ReasoningChain(cfg, env={"TWOLEAF_DISABLE_BACKENDS": ""})


def model_answer():
    return json.dumps({"mode": "upstream_overflow", "flag": "UO", "cited_text": "503 UO", "confidence": "high",
                       "injection_suspected": False})


def test_answer_given_during_an_outage_is_not_reused_once_the_model_is_back(monkeypatch):
    c = make_chain()
    up = {"ok": False}

    def call(backend, system, user, schema):
        if not up["ok"]:
            raise ConnectionError("GPU box unreachable")
        return model_answer()

    monkeypatch.setattr(c, "_call", call)
    first = c.classify_log(LINE)
    assert first["source"] == "rules" and "unavailable" in first["degraded"]
    up["ok"] = True  # TWOLEAF-LM is served again
    second = c.classify_log(LINE)
    assert second["source"] == "twoleaf_lm" and second["degraded"] is None


def test_a_clean_answer_is_cached(monkeypatch):
    c = make_chain()
    calls = []
    monkeypatch.setattr(c, "_call", lambda *a: calls.append(1) or model_answer())
    assert c.classify_log(LINE)["source"] == "twoleaf_lm"
    assert c.classify_log(LINE)["source"] == "twoleaf_lm"
    assert len(calls) == 1


def test_breaker_reports_half_open_after_its_cooldown(monkeypatch):
    c = make_chain()
    monkeypatch.setattr(c, "_call", lambda *a: (_ for _ in ()).throw(ConnectionError("down")))
    c.classify_log(LINE)
    c.classify_log(LINE + " again")  # second failure in a row opens the circuit
    assert c.status()["backends"]["twoleaf_lm"]["circuit"] == "open"
    clock = [chain_mod.time.monotonic() + 61]
    monkeypatch.setattr(chain_mod.time, "monotonic", lambda: clock[0])
    assert c.status()["backends"]["twoleaf_lm"]["circuit"] == "half_open"
    assert c.status()["backends"]["ollama"]["circuit"] == "closed"


def test_unknown_backend_name_is_a_clear_config_error():
    with pytest.raises(ValueError, match="unknown backend 'olama'"):
        make_chain(order=("olama", "rules"))
