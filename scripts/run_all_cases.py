"""End-to-end scenario runner against a TWOLEAF API.

Lists scenarios dynamically from GET /scenarios (never hard-codes scenario IDs), replays each one,
follows its worker job, drives AWAITING_APPROVAL incidents through approval -> execution -> verification ->
closure, commits the postmortem to Git when RESOLVED or ESCALATED, and prints a summary table.
Exits non-zero if any API request or worker job fails unexpectedly.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable

ONCALL = {"actor": "nadia@kolapata.example", "role": "sre-oncall"}
Requester = Callable[[str, str, dict | None], tuple[int, dict]]


def http_requester(base: str, timeout: float = 15.0) -> Requester:
    base = base.rstrip("/")

    def call(method: str, path: str, body: dict | None = None) -> tuple[int, dict]:
        data = None if body is None else json.dumps(body).encode("utf-8")
        headers = {} if body is None else {"content-type": "application/json"}
        req = urllib.request.Request(f"{base}{path}", data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                raw = resp.read().decode("utf-8")
                return resp.status, (json.loads(raw) if raw else {})
        except urllib.error.HTTPError as e:
            raw = e.read().decode("utf-8")
            try:
                parsed = json.loads(raw) if raw else {}
            except json.JSONDecodeError:
                parsed = {"message": raw}
            return e.code, parsed

    return call


def pick_step(inc: dict) -> dict | None:
    """Pick the first actionable step not permanently refused by SelfHealOwnershipGuard."""
    live = [s for s in inc.get("plan", []) if s.get("kind") != "escalate" and not s.get("rejected")]
    for s in live:
        if not any(g.get("verdict") != "pass" and g.get("guard") == "SelfHealOwnershipGuard" for g in s.get("guards", [])):
            return s
    return None


def wait_job(req: Requester, job_id: int, poll_s: float = 0.15, timeout_s: float = 90.0) -> dict:
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        code, job = req("GET", f"/jobs/{job_id}", None)
        if code != 200:
            raise RuntimeError(f"GET /jobs/{job_id} -> HTTP {code}: {job}")
        if job.get("status") in ("done", "failed"):
            return job
        time.sleep(poll_s)
    raise RuntimeError(f"job {job_id} timed out after {timeout_s}s")


def wait_settled_after_execute(req: Requester, inc_id: str, poll_s: float = 0.15, timeout_s: float = 60.0) -> dict:
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        code, inc = req("GET", f"/incidents/{inc_id}", None)
        if code != 200:
            raise RuntimeError(f"GET /incidents/{inc_id} -> HTTP {code}: {inc}")
        state = inc.get("state")
        if state == "ESCALATED":
            return inc
        if state == "VERIFYING" and inc.get("verification") is not None:
            return inc
        time.sleep(poll_s)
    raise RuntimeError(f"incident {inc_id} did not finish verification within {timeout_s}s")


def format_git_summary(inc: dict) -> str:
    parts: list[str] = []
    for act in (inc.get("actions") or {}).values():
        g = act.get("git")
        if g:
            if g.get("merge"):
                parts.append(f"PR#{g.get('pr')} {g['merge'][:7]}")
            elif g.get("commit"):
                parts.append(g["commit"][:7])
    pm = (inc.get("postmortem") or {}).get("commit")
    if pm:
        parts.append(f"pm:{pm[:7]}")
    return ", ".join(parts) if parts else "—"


def run_suite(
    req: Requester,
    reading_filter: str | None = None,
    limit: int | None = None,
    poll_s: float = 0.15,
    tick_worker: Callable[[], None] | None = None,
) -> list[dict]:
    code, body = req("GET", "/scenarios", None)
    if code != 200 or not isinstance(body.get("scenarios"), list):
        raise RuntimeError(f"GET /scenarios failed: HTTP {code} {body}")

    items = [s for s in body["scenarios"] if not reading_filter or s["reading"] == reading_filter]
    if limit is not None:
        items = items[:limit]
    if not items:
        raise RuntimeError(f"no scenarios matched reading={reading_filter!r}")

    results: list[dict] = []
    for item in items:
        scen, reading = item["scenario"], item["reading"]
        q = urllib.parse.urlencode({"reading": reading})
        code, rep = req("POST", f"/replay/{urllib.parse.quote(scen)}?{q}", None)
        if code != 202:
            raise RuntimeError(f"POST /replay/{scen}?{q} -> HTTP {code}: {rep}")

        if tick_worker:
            tick_worker()
        job = wait_job(req, int(rep["job"]), poll_s=poll_s)
        if job.get("status") != "done":
            raise RuntimeError(f"analysis job for {scen}.{reading} failed: {job.get('note')}")

        inc_id = job.get("incident")
        if not inc_id:
            results.append({
                "reading": reading,
                "scenario": scen,
                "incident": "—",
                "state": "NO_INCIDENT",
                "git": "—",
                "verdict": "ok (within budget)",
            })
            continue

        code, inc = req("GET", f"/incidents/{inc_id}", None)
        if code != 200:
            raise RuntimeError(f"GET /incidents/{inc_id} -> HTTP {code}: {inc}")

        if inc["state"] == "AWAITING_APPROVAL":
            step = pick_step(inc)
            if step is not None:
                code, app_res = req("POST", f"/incidents/{inc_id}/approvals", {
                    **ONCALL,
                    "action_id": step["id"],
                    "decision": "approve",
                })
                if code != 200:
                    raise RuntimeError(f"approve {inc_id}/{step['id']} -> HTTP {code}: {app_res}")

                idem_key = f"run-all-{inc_id}-{step['id']}-v{inc.get('plan_version', 1)}"
                code, act_res = req("POST", f"/incidents/{inc_id}/actions", {
                    **ONCALL,
                    "action_id": step["id"],
                    "action": step["kind"],
                    "target": step.get("target"),
                    "idempotency_key": idem_key,
                })
                if code not in (200, 202):
                    raise RuntimeError(f"execute {inc_id}/{step['id']} -> HTTP {code}: {act_res}")

                if tick_worker:
                    tick_worker()
                    tick_worker()
                inc = wait_settled_after_execute(req, inc_id, poll_s=poll_s)

                ver = inc.get("verification") or {}
                if inc["state"] == "VERIFYING" and ver.get("symptom_resolved"):
                    code, v_res = req("POST", f"/incidents/{inc_id}/verification", {**ONCALL, "outcome": "recovered"})
                    if code != 200:
                        raise RuntimeError(f"verify {inc_id} -> HTTP {code}: {v_res}")
                    code, c_res = req("POST", f"/incidents/{inc_id}/closure", {
                        **ONCALL,
                        "summary": "automated end-to-end verification",
                    })
                    if code != 200:
                        raise RuntimeError(f"close {inc_id} -> HTTP {code}: {c_res}")
                    inc = c_res

        if inc["state"] in ("RESOLVED", "ESCALATED") and not (inc.get("postmortem") or {}).get("commit"):
            code, pm_res = req("POST", f"/incidents/{inc_id}/postmortem", {**ONCALL})
            if code != 200:
                raise RuntimeError(f"postmortem {inc_id} -> HTTP {code}: {pm_res}")
            code, inc = req("GET", f"/incidents/{inc_id}", None)
            if code != 200:
                raise RuntimeError(f"reload {inc_id} -> HTTP {code}")

        results.append({
            "reading": reading,
            "scenario": scen,
            "incident": inc_id,
            "state": inc["state"],
            "git": format_git_summary(inc),
            "verdict": "ok",
        })

    return results


def print_table(rows: list[dict]) -> None:
    cols = [("reading", "Set"), ("scenario", "Scenario"), ("incident", "Incident"),
            ("state", "Final State"), ("git", "Git Commit / PR"), ("verdict", "Verdict")]
    widths = {k: max(len(title), *(len(str(r[k])) for r in rows)) for k, title in cols}
    header = " | ".join(title.ljust(widths[k]) for k, title in cols)
    sep = "-+-".join("-" * widths[k] for k, _ in cols)
    print(header)
    print(sep)
    for r in rows:
        print(" | ".join(str(r[k]).ljust(widths[k]) for k, _ in cols))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Replay and verify all TWOLEAF scenarios end-to-end.")
    parser.add_argument("--api", default="http://127.0.0.1:8019/api", help="Base API URL (default: http://127.0.0.1:8019/api)")
    parser.add_argument("--reading", default=None, help="Optional reading set filter (e.g. corrected, advanced)")
    parser.add_argument("--limit", type=int, default=None, help="Optional max scenarios to run")
    args = parser.parse_args(argv)

    try:
        rows = run_suite(http_requester(args.api), reading_filter=args.reading, limit=args.limit)
    except Exception as exc:  # noqa: BLE001
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1

    print_table(rows)
    print(f"\nVerified {len(rows)} scenario(s) with 0 errors.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
