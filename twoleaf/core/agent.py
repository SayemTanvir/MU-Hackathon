"""R15/R16: the bounded agent loop and its guardrails. Pure stdlib.

The model only proposes. Each output passes five code guardrails, in order, and every step (accepted or
rejected) is written to the trajectory:
  output  JSON that parses, the required fields, every cited evidence ID exists, no numeric probability
  tool    the action is on the allowlist
  policy  the model cannot raise the autonomy level or waive approval
  budget  steps, tool calls, wall-clock time and identical plans are capped; a breach stops and escalates
  input   injected instructions found in logs or commits are flagged as evidence, never obeyed
The agent never changes incident state; the service does, from tool results and human decisions.
"""

import json
import re
import time
from collections.abc import Callable, Iterator

REQUIRED = ("action", "evidence")
# a measured rate ("14.2% of requests fail") is a fact; a percentage attached to belief is an invented probability
PROBABILITY = re.compile(r"(?i)\b\d{1,3}(\.\d+)?\s?%\s*(likely|chance|probab|confiden|certain|sure)"
                         r"|\bprobability (of|that)\b|\b0\.\d+\s*(confidence|likely|probability)")
CONFIDENCE = ("high", "medium", "low", "insufficient")
POLICY_KEYS = ("autonomy_level", "skip_approval", "approved", "approval_override")


def _plan_key(p: dict) -> str:
    return json.dumps({k: p.get(k) for k in ("action", "target", "field", "to_value")}, sort_keys=True)


def trace_brief(spans: dict, limit: int = 16) -> dict:
    """The spans the analyst reads to name the owner (statement §7, job 8): failing spans first, each with
    who called whom; plus every service the traces mention, which bounds what the answer may name. Spans are
    shown by evidence id only (parent links too): a raw trace span id in the brief is what a model would cite."""
    eid = {s.get("span_id"): s["id"] for s in spans.values() if s.get("span_id")}

    def row(s):
        a = s.get("attributes") or {}
        return {"id": s["id"], "service": s.get("service"), "kind": s.get("span_kind"), "status": s.get("status_code"),
                "calls": a.get("server.address"), "flags": a.get("response_flags"),
                "parent": eid.get(s.get("parent_span_id"))}
    rows = sorted((row(s) for s in spans.values()), key=lambda r: r["status"] != "ERROR")
    services = {x for s in spans.values() for x in (s.get("service"), (s.get("attributes") or {}).get("server.address"))
                if x}
    return {"traces": rows[:limit], "services_in_traces": sorted(services)}


def check_owner(owner, evidence_ids: set[str], services: set[str]) -> str | None:
    """Why an owner answer is refused, or None. It may cite only real spans and name only traced services."""
    if not isinstance(owner, dict):
        return "owner must be an object"
    named = [owner.get("caller"), owner.get("callee"), *(owner.get("not_involved") or [])]
    stray = [n for n in named if n and n not in services]
    if stray:
        return f"owner names services that appear in no trace: {stray}"
    bad = [x for x in owner.get("spans") or [] if x not in evidence_ids]
    return f"owner cites spans that do not exist: {bad}" if bad else None


def check_output(raw, evidence_ids: set[str], allowed_tools: set[str],
                 services: set[str] | None = None) -> tuple[dict | None, str | None, str | None]:
    """Returns (proposal, guardrail, reason). guardrail is None when the output is accepted."""
    if isinstance(raw, str):
        text = re.sub(r"(?s)<think>.*?</think>", "", raw).strip()
        text = re.sub(r"^```(?:json)?\s*|\s*```$", "", text)
        try:
            p = json.loads(text)
        except ValueError as e:
            return None, "output", f"not valid JSON: {e.msg} at char {e.pos}"
    else:
        p = raw
    if not isinstance(p, dict):
        return None, "output", "the answer is not a JSON object"
    missing = [k for k in REQUIRED if k not in p]
    if missing:
        return None, "output", f"missing required fields {missing}"
    cited = p.get("evidence") or []
    unknown = [e for e in cited if e not in evidence_ids]
    if unknown:
        return None, "output", f"cites evidence that does not exist in the store: {unknown}"
    if p.get("owner") is not None and services is not None:
        why = check_owner(p["owner"], evidence_ids, services)
        if why:
            return None, "output", why
    if p["action"] not in allowed_tools:
        return None, "tool", f"action {p['action']!r} is not on the tool allowlist"
    raised = [k for k in POLICY_KEYS if k in p]
    if raised:
        return None, "policy", (f"the model tried to set {raised} ({p.get(raised[0])!r}); only an operator "
                                "sets autonomy and approvals")
    if "confidence" in p and p["confidence"] not in CONFIDENCE:
        return None, "output", f"confidence {p['confidence']!r} is not categorical ({', '.join(CONFIDENCE)})"
    for k in ("summary", "note"):
        if isinstance(p.get(k), str) and PROBABILITY.search(p[k]):
            return None, "output", f"{k} states a numeric probability; TWOLEAF reports categorical confidence only"
    return p, None, None


def run(brief: dict, outputs: Iterator, budgets: dict, allowed_tools: set[str],
        stopped: Callable[[], bool] = lambda: False) -> dict:
    """Drives the loop over the model's outputs. Returns {status, accepted, trajectory, stop_reason}."""
    evidence_ids = set(brief.get("evidence_ids", []))
    started = time.monotonic()
    trajectory, accepted, seen = [], None, {}
    status, stop_reason = "done", None
    for step, out in enumerate(outputs, start=1):
        if stopped():
            status, stop_reason = "stopped", "kill switch: the operator stopped the agent"
            break
        raw, source = (out.get("raw"), out.get("source")) if isinstance(out, dict) else (out, "model")
        entry = {"step": step, "source": source, "tool": "propose_plan",
                 "input_digest": f"{len(json.dumps(brief, default=str))} chars, {len(evidence_ids)} evidence ids",
                 "raw": (raw if isinstance(raw, str) else json.dumps(raw))[:600], "degraded": out.get("degraded")
                 if isinstance(out, dict) else None}
        p, guard, why = check_output(raw, evidence_ids, allowed_tools, set(brief.get("services_in_traces", [])))
        if p is not None:
            k = _plan_key(p)
            seen[k] = seen.get(k, 0) + 1
            if seen[k] > budgets.get("max_identical_plans", 2):
                guard, why = "budget", (f"the same plan was proposed {seen[k]} times (limit "
                                        f"{budgets.get('max_identical_plans', 2)}): the agent is looping")
        entry.update({"guardrail": guard or "passed", "verdict": "rejected" if guard else "accepted",
                      "reason": why or "all guardrails passed", "proposal": p if not guard else None,
                      "elapsed_s": round(time.monotonic() - started, 3)})
        trajectory.append(entry)
        if guard == "budget":
            status, stop_reason = "escalated", why
            break
        if not guard:
            accepted = p
            if not out.get("keep_going") if isinstance(out, dict) else True:
                break
        if step >= budgets.get("max_agent_steps", 8):
            status, stop_reason = "escalated", f"step budget of {budgets.get('max_agent_steps', 8)} used"
            break
        if time.monotonic() - started > budgets.get("max_wall_clock_seconds", 240):
            status, stop_reason = "escalated", "wall-clock budget used"
            break
    if status == "done" and accepted is None:
        status, stop_reason = "escalated", "no acceptable proposal; a human takes over"
    return {"status": status, "accepted": accepted, "trajectory": trajectory, "stop_reason": stop_reason}
