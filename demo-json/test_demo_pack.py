"""Check the demo pack and exercise both telemetry formats through Upload JSON."""

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from twoleaf.app import config, worker
from twoleaf.app.api import app

PACK = Path(__file__).resolve().parent


@pytest.fixture(scope="module")
def demo_inputs():
    files = sorted(PACK.glob("[0-9]*/*.json"))
    assert files, "Demo pack has no uploadable fixtures"
    return {file: json.loads(file.read_text(encoding="utf-8")) for file in files}


def test_demo_headers_preserve_the_source_telemetry(demo_inputs):
    upload_ids = set()
    for file, payload in demo_inputs.items():
        assert next(iter(payload)) == "_demo", file
        note = payload["_demo"]
        assert note["scenario"] and note["expected_rules_mode"], file
        assert payload["scenario"] not in upload_ids, file
        upload_ids.add(payload["scenario"])

        fixture = PACK.parent / note["source_fixture"]
        source = json.loads(fixture.read_text(encoding="utf-8"))
        source["scenario"] = payload["scenario"]
        assert {k: v for k, v in payload.items() if k != "_demo"} == source, file


@pytest.mark.parametrize("telemetry_key", ["request_observations", "counters"])
def test_demo_telemetry_upload_matches_its_header(demo_inputs, telemetry_key, tmp_path, monkeypatch):
    payload = next(data for data in demo_inputs.values() if telemetry_key in data)
    expected = payload["_demo"]["expected_rules_mode"]
    monkeypatch.setenv("TWOLEAF_DB", str(tmp_path / "twoleaf.db"))
    monkeypatch.setenv("TWOLEAF_DISABLE_BACKENDS", "twoleaf_lm,base_lm,ollama,claude")
    config.build.cache_clear()
    try:
        with TestClient(app) as client:
            upload = client.post("/api/observations", json=payload)
            assert upload.status_code == 202, upload.text
            assert upload.json()["key"] == f"{payload['scenario']}.upload"
            worker.run(once=True)
            job_response = client.get(f"/api/jobs/{upload.json()['job']}")
            assert job_response.status_code == 200, job_response.text
            job = job_response.json()
            assert job["status"] == "done" and job["progress"]
            result = client.get(f"/api/incidents/{job['incident']}")
            assert result.status_code == 200, result.text
            incident = result.json()
        actual = incident["analysis"]["observe"]["user_visible"]
        assert incident["state"] == expected["after_upload"]
        assert (actual["errors"], actual["total"]) == (
            expected["user_visible"]["errors"], expected["user_visible"]["total"]
        )
    finally:
        config.build.cache_clear()
