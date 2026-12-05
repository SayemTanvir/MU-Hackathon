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


OUTCOMES = ("users_recover", "symptom_persists", "fix_fails")


def _known(xs, allowed: set[str]) -> list:
    return [x for x in xs or [] if not isinstance(x, str) or x not in allowed]


PERCENT = re.compile(r"(\d+(?:\.\d+)?)\s?%")


def _measured(brief) -> set[float]:
    """Every fraction the brief holds, as a percentage: what a scene may quote."""
    if isinstance(brief, dict):
        return set().union(*(_measured(v) for v in brief.values())) if brief else set()
    if isinstance(brief, list):
        return set().union(*(_measured(v) for v in brief)) if brief else set()
    ok = isinstance(brief, (int, float)) and not isinstance(brief, bool) and 0 <= brief <= 1
    return {brief * 100} if ok else set()


def _unmeasured(text: str, measured: set[float]) -> list[str]:
    bad = []
    for m in PERCENT.finditer(text):
        tol = 0.051 if "." in m.group(1) else 0.5  # "14%" may round 14.2; "14.2%" must match it
        if not any(abs(float(m.group(1)) - x) <= tol for x in measured):
            bad.append(m.group(0))
    return bad


def check_briefing(scenes, evidence_ids: set[str], names: set[str],
                   measured: set[float] | None = None) -> tuple[list[dict], list[str]]:
    """The scenes the operator is shown. A scene that cites evidence the store does not hold, names a service no
    trace or path shows, quotes a percentage nothing measured, or states a probability is dropped with its reason:
    one bad scene never sinks the plan."""
    if not isinstance(scenes, list):
        return [], [] if scenes is None else ["briefing: not a list of scenes"]
    kept, dropped = [], []
    for i, s in enumerate(scenes[:6], start=1):
        if not (isinstance(s, dict) and isinstance(s.get("title"), str) and isinstance(s.get("text"), str)):
            dropped.append(f"briefing scene {i}: not a title and a sentence")
        elif bad := _known(s.get("evidence"), evidence_ids):
            dropped.append(f"briefing scene {i}: cites evidence that does not exist {bad}")
        elif stray := _known(s.get("focus"), names):
            dropped.append(f"briefing scene {i}: names services no trace or path shows {stray}")
        elif PROBABILITY.search(s["text"]):
            dropped.append(f"briefing scene {i}: states a numeric probability")
        elif measured is not None and (made_up := _unmeasured(s["text"], measured)):
            dropped.append(f"briefing scene {i}: quotes {', '.join(made_up)}, which no measurement supports")
        else:
            kept.append({"title": s["title"][:60], "text": s["text"][:300], "focus": list(s.get("focus") or []),
                         "evidence": list(s.get("evidence") or [])})
    return kept, dropped


def check_prediction(pred, action: str | None) -> tuple[dict | None, str | None]:
    """The model's forecast of what verification will measure: categorical, no probability, tied to its action."""
    if pred is None:
        return None, None
    if not isinstance(pred, dict) or pred.get("outcome") not in OUTCOMES:
        return None, f"prediction: outcome must be one of {', '.join(OUTCOMES)}"
    if pred.get("confidence") not in CONFIDENCE:
        return None, f"prediction: confidence is not categorical ({', '.join(CONFIDENCE)})"
    why, watch = str(pred.get("why") or "")[:300], str(pred.get("watch") or "")[:300]
    if PROBABILITY.search(f"{why} {watch}"):
        return None, "prediction: states a numeric probability"
    return {"outcome": pred["outcome"], "confidence": pred["confidence"], "why": why, "watch": watch,
            "for_action": action}, None


def score_prediction(pred: dict | None, verification: dict | None, ran: set[str]) -> dict | None:
    """The forecast against what the verifier measured. Scored only when the fix that ran is the one forecast."""
    if not pred or not verification:
        return None
    actual = ("users_recover" if verification.get("symptom_resolved")
              else "symptom_persists" if verification.get("cause_removed") else "fix_fails")
    scored = pred.get("for_action") in ran
    return {"predicted": pred["outcome"], "actual": actual, "confidence": pred.get("confidence"),
            "matched": pred["outcome"] == actual if scored else None,
            "note": None if scored else f"a different fix ran ({', '.join(sorted(ran)) or 'none'}); not scored"}


def _present(p: dict, brief: dict) -> dict:
    cite = set(brief.get("evidence_ids", [])) | {s.get("id") for s in brief.get("plan", [])}  # a scene may cite a plan step
    names = set(brief.get("services_in_traces", [])) | set(brief.get("path", []))
    briefing, dropped = check_briefing(p.get("briefing"), cite, names, _measured(brief))
    fix = next((s.get("kind") for s in brief.get("plan", []) if s.get("kind") != "escalate"), p.get("action"))
    prediction, why = check_prediction(p.get("prediction"), fix)  # forecast for the fix that would run
    return {**p, "briefing": briefing, "prediction": prediction, "dropped": dropped + ([why] if why else [])}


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
            p = _present(p, brief)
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
