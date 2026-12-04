"""Verify scripts/run_all_cases.py drives dynamically listed scenarios through Git commit and postmortem."""

from pathlib import Path

from fastapi.testclient import TestClient

from scripts.run_all_cases import run_suite
from twoleaf.app import config, worker
from twoleaf.app.api import app


def test_run_all_cases_drives_scenarios_to_git_and_postmortem(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("TWOLEAF_DB", str(tmp_path / "cases.db"))
    monkeypatch.setenv("TWOLEAF_DISABLE_BACKENDS", "twoleaf_lm,base_lm,ollama,claude")
    monkeypatch.setenv("TWOLEAF_VERIFY_DELAY", "0")
    config.build.cache_clear()
    client = TestClient(app, raise_server_exceptions=False)

    def req(method: str, path: str, body: dict | None = None) -> tuple[int, dict]:
        resp = client.request(method, f"/api{path}", json=body)
        return resp.status_code, (resp.json() if resp.content else {})

    rows = run_suite(
        req,
        reading_filter="corrected",
        limit=2,
        poll_s=0.01,
        tick_worker=lambda: worker.run(once=True),
    )
    config.build.cache_clear()

    assert len(rows) == 2
    assert all(r["verdict"] == "ok" for r in rows)
    resolved = [r for r in rows if r["state"] == "RESOLVED"]
    assert resolved, f"expected at least one RESOLVED scenario, got {rows}"
    assert "pm:" in resolved[0]["git"]


def test_postmortem_handles_whitespace_commit_and_angle_bracket_author(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("TWOLEAF_DB", str(tmp_path / "authorship.db"))
    monkeypatch.setenv("TWOLEAF_DISABLE_BACKENDS", "twoleaf_lm,base_lm,ollama,claude")
    monkeypatch.setenv("TWOLEAF_VERIFY_DELAY", "0")
    config.build.cache_clear()
    client = TestClient(app, raise_server_exceptions=False)

    rep = client.post("/api/replay/authorship-ambiguity?reading=advanced-variants")
    assert rep.status_code == 202
    worker.run(once=True)
    job = client.get(f"/api/jobs/{rep.json()['job']}").json()
    inc_id = job["incident"]
    inc = client.get(f"/api/incidents/{inc_id}").json()
    step = next(s for s in inc["plan"] if s["kind"] != "escalate")

    oncall = {"actor": "nadia@kolapata.example", "role": "sre-oncall"}
    assert client.post(f"/api/incidents/{inc_id}/approvals", json={**oncall, "action_id": step["id"], "decision": "approve"}).status_code == 200
    assert client.post(f"/api/incidents/{inc_id}/actions", json={**oncall, "action_id": step["id"], "action": step["kind"], "target": step["target"], "idempotency_key": "k1"}).status_code == 202
    worker.run(once=True)
    worker.run(once=True)
    assert client.post(f"/api/incidents/{inc_id}/verification", json={**oncall, "outcome": "recovered"}).status_code == 200
    assert client.post(f"/api/incidents/{inc_id}/closure", json={**oncall, "summary": "done"}).status_code == 200

    pm = client.post(f"/api/incidents/{inc_id}/postmortem", json=oncall)
    config.build.cache_clear()
    assert pm.status_code == 200, pm.text
    assert pm.json()["committed"]["commit"]

