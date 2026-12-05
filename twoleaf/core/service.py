"""IncidentCommand: the driving port. Every state change goes through here and is written as an event.

Validation order for every write (statement §12): fields -> identifier resolution -> idempotency ->
authorisation and approval -> state preconditions. Remediation never runs inside a request: the API queues
it in the outbox and the worker applies it. Pure stdlib; the store, clock, telemetry, reasoning and
remediation are ports.
"""

import copy
from collections.abc import Callable

from twoleaf.core import agent as agent_loop
from twoleaf.core import lifecycle as L
from twoleaf.core import postmortem
from twoleaf.core.analysis import analyze, plan
from twoleaf.core.errors import (
    ApprovalRequired,
    FailClosed,
    Forbidden,
    HumanRecentChange,
    Invalid,
    InvalidTransitionError,
    NotFound,
    NotVerified,
    Refused,
    TelemetryUnavailable,
)

SEVERITIES = ("SEV-1", "SEV-2", "SEV-3")
LEVELS = ("L0", "L1", "L2", "L3")


def _need(body: dict, *fields: str) -> None:
    """Every named field is required text (actor, ids, keys, decisions): 123 is not an idempotency key."""
    missing = [f for f in fields if body.get(f) in (None, "")]
    if missing:
        raise Invalid(f"missing or empty field(s): {', '.join(missing)}", {"fields": missing})
    wrong = [f for f in fields if not isinstance(body[f], str)]
    if wrong:
        raise Invalid(f"field(s) must be text: {', '.join(wrong)}", {"fields": wrong})


class IncidentService:
    def __init__(self, store, clock, config: Callable[[], dict], telemetry, reasoning, remediation=None):
        self.store, self.clock, self.config = store, clock, config
        self.telemetry, self.reasoning, self.remediation = telemetry, reasoning, remediation

    # ---- config with operator overrides (objective change recomputes from stored data) ----
    def cfg(self) -> dict:
        c = copy.deepcopy(self.config())
        c["slo"].update(self.store.setting("slo_override", {}) or {})
        c["slo"]["mechanisms"] = c["mechanisms"]
        return c

    def _role(self, body: dict, permission: str) -> str:
        _need(body, "actor")
        roles = self.cfg()["policy"]["roles"]
        role = body.get("role") or self.cfg()["policy"].get("default_role", "viewer")
        if role not in roles:
            raise Invalid(f"unknown role {role!r}", {"roles": list(roles)})
        if permission not in roles[role]:
            holders = [r for r, perms in roles.items() if permission in perms]
            raise Forbidden(f"{body['actor']} ({role}) may not {permission}",
                            {"permission": permission, "held_by_roles": holders})
        return body["actor"]

    def _get(self, incident_id: str) -> dict:
        inc = self.store.get(incident_id)
        if not inc:
            raise NotFound(f"incident {incident_id} not found", {"incident": incident_id})
        return inc

    def _move(self, inc: dict, to: str, actor: str, reason: str) -> None:
        try:
            L.check(inc["state"], to)
        except L.InvalidTransition as e:
            raise InvalidTransitionError(str(e), {"current_state": inc["state"], "requested": to}) from e
        self.store.append(inc["id"], inc["id"], "state_changed", actor, {"from": inc["state"], "to": to,
                                                                          "reason": reason})
        inc["state"] = to
        inc["updated_at"] = self.clock.now().isoformat()

    def autonomy(self, inc: dict | None = None) -> str:
        if self.store.setting("kill_switch", False):
            return "L0"
        if inc and inc.get("autonomy"):
            return inc["autonomy"]
        return self.store.setting("autonomy", self.cfg()["policy"].get("autonomy_default", "L2"))

    # ---- ingest and analysis (worker) ----
    def ingest(self, key: str, raw: dict, actor: str = "replay", agent: str | None = None) -> dict:
        if not isinstance(raw, dict) or "request_observations" not in raw and "counters" not in raw:
            raise Invalid("not a telemetry file: needs request_observations", {"field": "request_observations"})
        health = self.telemetry.health() if hasattr(self.telemetry, "health") else {}
        if health and not any(v == "up" for v in health.values()):  # a 202 now would fail silently in the worker
            raise TelemetryUnavailable("no telemetry path is up: nothing can be analysed, read-only mode",
                                       {"key": key, "failed": [f"{p}: {v}" for p, v in health.items()],
                                        "mode": "read-only"})
        try:  # refuse an unreadable file now, not three failed jobs later
            self.telemetry.load(raw)
            if hasattr(self.telemetry, "mirror"):
                self.telemetry.mirror(key, raw)  # the independent backup path (14C)
        except (KeyError, TypeError, ValueError) as e:
            raise Invalid(f"telemetry file cannot be read: {e}", {"reason": str(e)}) from e
        with self.store.tx():
            self.store.save_observation(key, raw)
            job = self.store.enqueue("analyze", {"key": key, "agent": agent})
            self.store.append(None, key, "observations_stored", actor,
                              {"key": key, "requests": len((raw.get("request_observations") or {}).get("rows", [])),
                               "job": job})
        return {"key": key, "job": job, "status": "queued"}

    def analyze(self, key: str, agent_adapter: str | None = None, progress=None) -> dict | None:
        """progress(stage) is told each stage as it is reached (the worker shows them on the page, live)."""
        say = progress or (lambda stage: None)
        if self.store.observation(key) is None and not hasattr(self.telemetry, "fetch"):
            raise NotFound(f"no stored observations for {key}")
        data = self._observations(key)
        n_req, n_chg = len(data.get("requests") or []), len(data.get("revisions") or [])
        say({"stage": "telemetry", "detail": f"{n_req:,} requests and {n_chg} recorded changes" if n_req
             else f"metric series and {n_chg} recorded changes"})
        c = self.cfg()
        existing = next((i for i in self.store.incidents() if i["scenario_key"] == key and i["state"] != L.RESOLVED),
                        None)
        ai_notes = []

        def classify(line):
            out = self.reasoning.classify_log(line)
            ai_notes.append(("log", line, out))
            n = sum(1 for k, *_ in ai_notes if k == "log")
            say({"stage": "logs", "detail": f"read {n} log line{'s' * (n != 1)}: {out.get('mode') or 'no failure mode'}",
                 "source": out.get("source")})
            return out

        def judge(change):
            out = self.reasoning.judge_commit(change)
            ai_notes.append(("commit", change.get("message"), out))
            n = sum(1 for k, *_ in ai_notes if k == "commit")
            say({"stage": "commits", "detail": f"judged {n} commit message{'s' * (n != 1)}: "
                                               f"{out.get('intent') or 'unclear'} intent", "source": out.get("source")})
            return out

        an = analyze(data, c["slo"], c["policy"], classify, judge, self.autonomy(existing))
        an.pop("evidence_index_full", None)
        uv = an["observe"]["user_visible"]
        say({"stage": "measure", "detail": f"{uv['rate']:.2%} of requests fail ({uv['errors']:,.0f} of "
                                           f"{uv['total']:,.0f}), budget burning {uv['burn_rate']:.1f}x: "
                                           f"{an['severity']['level']}"})
        if an["severity"]["level"] == "none":
            self.store.set_setting(f"scan:{key}", {"at": self.clock.now().isoformat(), "severity": "none",
                                                   "indicator": an["observe"]["user_visible"]})
            self.store.append(None, key, "no_incident", "twoleaf", {"indicator": an["observe"]["user_visible"]})
            return None
        injections = [{"source": k, "text": str(t)[:200], "reader": o.get("source")} for k, t, o in ai_notes
                      if o.get("injection_suspected")]
        degraded = sorted({o.get("degraded") for _, _, o in ai_notes if o.get("degraded")})
        with self.store.tx():
            if existing:  # re-analysis from stored data (objective changed): history kept, numbers recomputed
                existing["analysis"] = an
                existing["severity"] = an["severity"]["level"]
                existing["updated_at"] = self.clock.now().isoformat()
                self.store.append(existing["id"], existing["id"], "recomputed", "twoleaf",
                                  {"objective": c["slo"]["objective"], "indicator": an["observe"]["user_visible"],
                                   "severity": an["severity"]})
                self.store.put(existing)
                say({"stage": "updated", "detail": f"{existing['id']} already handles this telemetry: refreshed, "
                                                   "no second incident"})
                return existing
            inc = {"id": self.store.next_id("INC"), "scenario_key": key, "title": an["title"],
                   "state": L.DETECTED, "severity": an["severity"]["level"], "autonomy": None,
                   "created_at": self.clock.now().isoformat(), "updated_at": self.clock.now().isoformat(),
                   "analysis": an, "plan": [], "plan_version": 0, "approvals": {}, "actions": {}, "attempts": 0,
                   "verification": None, "closure": None, "agent": None, "ai": {"degraded": degraded,
                                                                                "injections": injections}}
            self.store.append(inc["id"], inc["id"], "incident_detected", "twoleaf", {
                "severity": an["severity"], "indicator": an["observe"]["user_visible"],
                "objective": c["slo"]["objective"], "scenario_key": key})
            for item in injections:
                self.store.append(inc["id"], inc["id"], "injection_flagged", "guardrail:input", item)
            self._move(inc, L.ATTRIBUTING, "twoleaf", "analysis started")
            att = an["attribution"]
            self.store.append(inc["id"], inc["id"], "attribution_proposed", "twoleaf", {
                "status": att["status"], "cause": att.get("cause"), "confidence": att["confidence"],
                "evidence": att["evidence"], "ruled_out": att["ruled_out"], "gaps": att["gaps"]})
            self.store.put(inc)
        cause = att.get("cause") or {}
        say({"stage": "cause", "detail": (f"{(cause.get('field') or 'change').split('.')[-1]} "
                                          f"{cause.get('previous_value')} -> {cause.get('current_value')} on "
                                          f"{cause.get('object')} ({att['confidence']} confidence)")
             if att["status"] == "ATTRIBUTED" and cause.get("object") else f"{att['status'].lower().replace('_', ' ')}"
                                                                          f": {'; '.join(att['gaps'][:1]) or 'a human looks'}"})
        say({"stage": "agent", "detail": "the AI agent is cross-checking the evidence"})
        self.run_agent(inc["id"], agent_adapter)
        inc = self._get(inc["id"])
        ag = inc.get("agent") or {}
        acc = ag.get("accepted") or {}
        say({"stage": "agent", "detail": (f"agrees with the cause, {acc.get('confidence')} confidence, cites "
                                          f"{len(acc.get('evidence') or [])} evidence ids" if acc.get("attribution_agrees")
                                          else f"{ag.get('status')}: {ag.get('stop_reason') or 'does not confirm the cause'}"),
             "source": ag.get("adapter")})
        with self.store.tx():
            if att["status"] == "ATTRIBUTED":
                self._move(inc, L.ATTRIBUTED, "twoleaf", f"{att['confidence']} confidence, evidence linked")
                self.store.append(inc["id"], inc["id"], "cause_attributed", "twoleaf", {"cause": att.get("cause"),
                                                                                        "confidence": att["confidence"]})
                self._plan_and_route(inc, "twoleaf")
            else:
                self._move(inc, att["status"], "twoleaf", "; ".join(att["gaps"]) or att.get("summary", "review"))
            self.store.put(inc)
        first = next((s for s in inc["plan"] if s["kind"] != "escalate"), None)
        stop = first and next((g for g in first["guards"] if g["verdict"] != "pass"), None)
        say({"stage": "plan", "detail": (f"{first['kind'].replace('_', ' ')} {first.get('target') or ''}: "
                                         + (f"held by {stop['guard']}" if stop else "all safety checks pass"))
             if first else f"no automatic step: {inc['state'].lower().replace('_', ' ')}", "state": inc["state"]})
        return inc

    def _plan_and_route(self, inc: dict, actor: str, edits: list | None = None) -> None:
        c = self.cfg()
        data = self._observations(inc["scenario_key"], inc["id"])
        steps = plan(data, inc["analysis"]["attribution"], c["slo"], c["policy"], self.autonomy(inc))
        for e in edits or []:
            step = next((s for s in steps if s["id"] == e.get("action_id")), None)
            if step is None:
                raise NotFound(f"action {e.get('action_id')} is not in the plan")
            step["params"] = {**step["params"], **(e.get("params") or {})}
            step["edited_by"] = actor
        inc["plan"], inc["plan_version"] = steps, inc.get("plan_version", 0) + 1
        # An approval is for the plan it was given on. A new plan (other autonomy, edits, a fresh analysis) is
        # approved again: kept, it was neither shown on the step nor safe to use for changed params.
        voided, inc["approvals"] = sorted(inc.get("approvals") or {}), {}
        if inc["state"] != L.PLANNING:
            self._move(inc, L.PLANNING, actor, "recovery plan from the ladder")
        self.store.append(inc["id"], f"{inc['id']}/plan-{inc['plan_version']}", "plan_created", actor, {
            "plan_version": inc["plan_version"], "steps": steps, "edits": edits or [], "approvals_voided": voided})
        an = inc["analysis"]
        if an.get("escalate"):
            self._escalate(inc, actor, an["escalate"])
            return
        first = next((s for s in steps if s["kind"] != "escalate"), None)
        if first is None:
            self._escalate(inc, actor, "no safe automatic step: a human decides")
            return
        if first["may_execute"]:
            self._queue(inc, first, actor if actor != "twoleaf" else "twoleaf-agent", first["idempotency_key"])
            return
        stop = next(g for g in first["guards"] if g["verdict"] != "pass")
        self.store.append(inc["id"], f"{inc['id']}/{first['id']}", "action_held", "twoleaf", {
            "action": first["kind"], "target": first["target"], "guard": stop["guard"], "verdict": stop["verdict"],
            "reason": stop["reason"], "evidence": stop.get("evidence")})
        self._move(inc, L.AWAITING_APPROVAL, "twoleaf", f"{stop['guard']}: {stop['reason']}")

    def _recheck(self, inc: dict) -> None:
        """Show every step as the safety chain sees it now (autonomy, kill switch, approvals). Plans nothing new,
        keeps approvals and runs nothing: execute() checks the chain again anyway."""
        c, data, fresh = self.cfg(), self._observations(inc["scenario_key"], inc["id"]), {}
        for step in inc["plan"]:
            who = (inc["approvals"].get(step["id"]) or {}).get("by")
            if who not in fresh:
                fresh[who] = {s["id"]: s for s in plan(data, inc["analysis"]["attribution"], c["slo"], c["policy"],
                                                       self.autonomy(inc), who)}
            now = fresh[who].get(step["id"])
            if now:
                step.update(guards=now["guards"], may_execute=now["may_execute"] and not step.get("rejected"))

    def recheck_open_plans(self) -> None:
        """After a platform-wide switch (default autonomy, kill switch) every plan awaiting a human shows it."""
        for inc in self.store.incidents():
            if inc["state"] in (L.AWAITING_APPROVAL, L.PLANNING) and inc.get("plan"):
                with self.store.tx():
                    self._recheck(inc)
                    self.store.put(inc)

    def set_platform_autonomy(self, body: dict) -> dict:
        _need(body, "actor", "level")
        if body["level"] not in LEVELS:
            raise Invalid(f"level must be one of {LEVELS}", {"field": "level"})
        actor = self._role(body, "set_autonomy")
        self.store.set_setting("autonomy", body["level"])
        self.store.append(None, "platform", "autonomy_changed", actor, {"to": body["level"]})
        self.recheck_open_plans()
        return {"autonomy": body["level"]}

    def _escalate(self, inc: dict, actor: str, why: str) -> None:
        bundle = {k: inc["analysis"].get(k) for k in ("observe", "attribution", "blast_radius", "severity",
                                                       "controller_fight", "failed_remediation")}
        self.store.append(inc["id"], inc["id"], "escalated", actor, {"reason": why, "evidence_bundle": bundle,
                                                                     "plan": inc.get("plan")})
        if inc["state"] != L.ESCALATED:
            self._move(inc, L.ESCALATED, actor, why)

    def _queue(self, inc: dict, step: dict, actor: str, key: str) -> dict:
        self.store.idem_put(key, {"status": "queued", "action_id": step["id"], "incident": inc["id"]})
        job = self.store.enqueue("execute", {"incident": inc["id"], "action_id": step["id"], "key": key,
                                             "actor": actor})
        self.store.append(inc["id"], f"{inc['id']}/{step['id']}", "action_queued", actor, {"action": step["kind"], "key": key,
                                                                          "job": job, "target": step["target"]})
        inc["actions"][step["id"]] = {"status": "queued", "key": key, "by": actor}
        if inc["state"] != L.EXECUTING:
            self._move(inc, L.EXECUTING, actor, f"{step['kind']} queued for the worker")
        return {"status": "queued", "job": job, "action_id": step["id"], "idempotency_key": key}

    # ---- agent ----
    def run_agent(self, incident_id: str, adapter: str | None = None) -> dict:
        inc = self._get(incident_id)
        c = self.cfg()
        an = inc["analysis"]
        idx = an["evidence_index"]
        ids = [*idx["metrics"], *idx["logs"], *idx["spans"], *idx["changes"]]
        brief = {"incident": inc["id"], "title": an["title"], "severity": an["severity"],
                 "indicator": an["observe"]["user_visible"], "removed": an["observe"]["removed"],
                 "attribution": {k: an["attribution"].get(k) for k in ("status", "mechanism", "cause", "confidence",
                                                                      "evidence", "ruled_out", "gaps")},
                 "plan": [{**{k: s[k] for k in ("id", "kind", "target", "may_execute")},
                           "blocked_by": next((f"{g['guard']}: {g['reason']}" for g in s["guards"]
                                               if g["verdict"] != "pass"), None)}
                          for s in inc.get("plan") or an.get("plan") or []],
                 "evidence_ids": ids, "allowed_actions": c["agent"]["tools"]["write"],
                 "log_reads": an["correlate"]["log_reads"], "path": (an.get("blast_radius") or {}).get("services") or [],
                 **agent_loop.trace_brief(idx["spans"])}
        tools = set(c["agent"]["tools"]["write"]) | set(c["agent"]["tools"]["propose"])
        outputs = self.reasoning.analyst_outputs(brief, adapter)
        result = agent_loop.run(brief, iter(outputs), c["agent"]["budgets"], tools,
                                stopped=lambda: bool(self.store.setting("kill_switch", False)))
        with self.store.tx():
            for t in result["trajectory"]:
                self.store.append(inc["id"], f"{inc['id']}/agent", "agent_step", f"agent:{t['source']}", t)
                if t["verdict"] == "rejected":
                    self.store.append(inc["id"], f"{inc['id']}/agent", "guardrail_rejected", f"guardrail:{t['guardrail']}",
                                      {"step": t["step"], "guardrail": t["guardrail"], "reason": t["reason"]})
            inc = self._get(incident_id)
            inc["agent"] = {"status": result["status"], "stop_reason": result["stop_reason"],
                            "accepted": result["accepted"], "steps": len(result["trajectory"]),
                            "adapter": adapter or "chain", "source": next((t["source"] for t in reversed(
                                result["trajectory"]) if t["verdict"] == "accepted"), None)}
            if result["status"] in ("escalated", "stopped") and adapter == "fault":
                why = f"agent stopped: {result['stop_reason']}"
                if L.ESCALATED in L.TRANSITIONS[inc["state"]] or inc["state"] == L.ESCALATED:
                    self._escalate(inc, "guardrail:budget", why)
                else:  # mid-analysis: record it; the state machine escalates once planning allows it
                    inc["analysis"]["escalate"] = why
                    self.store.append(inc["id"], inc["id"], "agent_escalated", "guardrail:budget",
                                      {"reason": why, "trajectory_steps": len(result["trajectory"])})
            self.store.put(inc)
        return inc["agent"]

    # ---- human commands (API) ----
    def confirm_attribution(self, incident_id: str, body: dict) -> dict:
        _need(body, "actor", "decision")
        if body["decision"] not in ("confirm", "decline"):
            raise Invalid("decision must be confirm or decline", {"field": "decision"})
        inc = self._get(incident_id)
        changes = inc["analysis"]["evidence_index"]["changes"]
        proposed = inc["analysis"]["attribution"].get("cause") or {}
        if body["decision"] == "confirm":
            if body.get("change_event"):
                hit = [k for k, v in changes.items() if body["change_event"] in (k, v["commit"])]
                if not hit:
                    raise NotFound(f"change {body['change_event']} is not a recorded change; nothing was substituted",
                                   {"change_event": body["change_event"]})
                change = hit[0]
            elif proposed.get("object"):  # the cause TWOLEAF proposed, as shown (a slow upstream has no commit)
                change = proposed.get("change") or proposed["object"]
            else:
                raise Invalid("there is no proposed cause to confirm: name a recorded change", {"field": "change_event"})
        actor = self._role(body, "confirm_attribution")
        with self.store.tx():
            if body["decision"] == "decline":
                inc["approvals"] = {}  # the plan rests on the declined cause
                self._move(inc, L.NEEDS_REVIEW, actor, body.get("reason") or "declined by operator")
                self.store.append(inc["id"], inc["id"], "attribution_declined", actor, {"reason": body.get("reason")})
            else:
                if inc["state"] == L.NEEDS_REVIEW:  # statement 9: review moves to ATTRIBUTING on a reviewer's input
                    self._move(inc, L.ATTRIBUTING, actor, f"reviewer supplied the cause: {change}")
                # after a plan exists, confirming is a sign-off: recorded, then planned again below
                if inc["state"] not in (L.ATTRIBUTED, L.PLANNING, L.AWAITING_APPROVAL):
                    self._move(inc, L.ATTRIBUTED, actor, "operator confirmed the cause")
                att, rec = inc["analysis"]["attribution"], changes.get(change) or {}
                # the ladder plans from the attribution: a recorded change the reviewer names becomes the cause.
                # TWOLEAF's own confidence is kept, not raised. No incident yet (a latent risk) has nothing to revert.
                if rec and change != proposed.get("change") and att.get("finding", att.get("status")) != "NO_INCIDENT":
                    att = {**att, "status": "ATTRIBUTED", "kind": "config", "cause": {
                        "change": change, **{k: rec.get(k) for k in ("source", "object", "field", "previous_value",
                                                                     "current_value", "commit", "author", "message",
                                                                     "committed_at")}, "same_commit_fields": []}}
                inc["analysis"]["attribution"] = {**att, "attributed_by": actor}
                self.store.append(inc["id"], inc["id"], "cause_attributed", actor, {"change": change, **{
                    k: body.get(k, rec.get(k)) for k in ("object", "field", "previous_value", "current_value")},
                    "ruled_out": body.get("ruled_out")})
                self._plan_and_route(inc, actor)
            self.store.put(inc)
        return inc

    def patch(self, incident_id: str, body: dict) -> dict:
        _need(body, "actor", "reason")
        if not body.get("severity") and not body.get("state"):
            raise Invalid("give severity or state", {"fields": ["severity", "state"]})
        if body.get("severity") and body["severity"] not in SEVERITIES:
            raise Invalid(f"severity must be one of {SEVERITIES}", {"field": "severity"})
        if body.get("state") and body["state"] != L.NEEDS_REVIEW:
            raise Invalid("only a move back to NEEDS_REVIEW is allowed here", {"field": "state"})
        inc = self._get(incident_id)
        actor = self._role(body, "confirm_attribution")
        with self.store.tx():
            if body.get("severity"):
                self.store.append(inc["id"], inc["id"], "severity_changed", actor,
                                  {"from": inc["severity"], "to": body["severity"], "reason": body["reason"]})
                inc["severity"] = body["severity"]
            if body.get("state"):
                self._move(inc, L.NEEDS_REVIEW, actor, body["reason"])
            self.store.put(inc)
        return inc

    def create_plan(self, incident_id: str, body: dict) -> dict:
        _need(body, "actor")
        edits = body.get("edits")
        if edits is not None and not (isinstance(edits, list) and all(
                isinstance(e, dict) and isinstance(e.get("params", {}), dict) for e in edits)):
            raise Invalid("edits must be a list of {action_id, params}", {"field": "edits"})
        inc = self._get(incident_id)
        actor = self._role(body, "approve")
        if inc["state"] not in (L.ATTRIBUTED, L.PLANNING, L.AWAITING_APPROVAL, L.ESCALATED):
            raise InvalidTransitionError(f"cannot plan from {inc['state']}", {"current_state": inc["state"]})
        with self.store.tx():
            if inc["state"] == L.AWAITING_APPROVAL:
                self._move(inc, L.PLANNING, actor, "plan revised")
            if inc["state"] == L.ESCALATED:
                self._move(inc, L.PLANNING, actor, "human resumed the incident")
                inc["analysis"]["escalate"] = None
            self._plan_and_route(inc, actor, body.get("edits"))
            self.store.put(inc)
        return inc

    def approve(self, incident_id: str, body: dict) -> dict:
        _need(body, "actor", "action_id", "decision")
        if body["decision"] not in ("approve", "reject", "escalate"):
            raise Invalid("decision must be approve, reject or escalate", {"field": "decision"})
        inc = self._get(incident_id)
        step = next((s for s in inc["plan"] if s["id"] == body["action_id"]), None)
        if step is None:
            raise NotFound(f"action {body['action_id']} is not in the current plan", {"action_id": body["action_id"]})
        actor = self._role(body, "approve")
        if inc["state"] not in (L.AWAITING_APPROVAL, L.PLANNING):
            raise InvalidTransitionError(f"nothing awaits approval in {inc['state']}", {"current_state": inc["state"]})
        with self.store.tx():
            if body["decision"] == "approve":
                inc["approvals"][step["id"]] = {"by": actor, "at": self.clock.now().isoformat(),
                                                "comment": body.get("comment")}
                step.pop("rejected", None)  # the approver changed their mind: the approval is the decision now
                self._recheck(inc)  # the approver owns the recency/emergency call
                self.store.append(inc["id"], f"{inc['id']}/{step['id']}", "approval_granted", actor,
                                  {"action": step["kind"], "target": step["target"], "comment": body.get("comment")})
            elif body["decision"] == "reject":
                inc["approvals"].pop(step["id"], None)
                step["rejected"] = {"by": actor, "at": self.clock.now().isoformat(), "comment": body.get("comment")}
                step["may_execute"] = False
                self.store.append(inc["id"], f"{inc['id']}/{step['id']}", "approval_rejected", actor, {"comment": body.get("comment")})
                inc["approvals"] = {}  # statement 9: a rejected plan goes to review; a reviewer's input plans again
                self._move(inc, L.NEEDS_REVIEW, actor, f"plan rejected: {body.get('comment') or step['kind']}")
            else:
                self._escalate(inc, actor, body.get("comment") or "escalated by operator")
            self.store.put(inc)
        return inc

    def _observations(self, key: str, incident_id: str | None = None) -> dict:
        """Telemetry for one key. With two paths the adapter fails over and the switch is recorded."""
        if not hasattr(self.telemetry, "fetch"):
            return self.telemetry.load(self.store.observation(key))
        data, how = self.telemetry.fetch(key)
        if how["failed"]:
            self.store.append(incident_id, f"telemetry/{key}", "telemetry_failover", "telemetry", how)
        return data

    def chaos(self, body: dict) -> dict:
        """Take a telemetry path down or bring it back, to show the failover (fault injection, recorded)."""
        _need(body, "actor")
        down = body.get("telemetry_down", [])
        if not isinstance(down, list) or not set(down) <= {"database", "file"}:
            raise Invalid("telemetry_down must be a list of database and/or file", {"field": "telemetry_down"})
        self._role(body, "kill_switch")
        self.store.set_setting("chaos_telemetry_down", down)
        self.store.append(None, "platform", "chaos", body["actor"], {"telemetry_down": down})
        return {"telemetry_down": down}

    def _fail_closed(self, inc: dict) -> None:
        if not self.store.writable():
            raise FailClosed("the state store / audit trail cannot be written, so no remediation runs; analysis "
                             "stays readable (read-only mode)", {"current_state": inc["state"], "mode": "read-only"})

    def execute(self, incident_id: str, body: dict) -> tuple[int, dict]:
        _need(body, "actor", "action_id", "idempotency_key")
        inc = self._get(incident_id)
        step = next((s for s in inc["plan"] if s["id"] == body["action_id"]), None)
        if step is None:
            raise NotFound(f"action {body['action_id']} is not in the current plan", {"action_id": body["action_id"]})
        if step.get("rejected"):
            raise Refused(f"{step['kind']} was rejected by {step['rejected']['by']}: approve it again or re-plan",
                          {"current_state": inc["state"], "rejected": step["rejected"]})
        self._fail_closed(inc)
        prior = self.store.idem_get(body["idempotency_key"])
        if prior:
            return self._replayed(inc, step, body, prior)
        actor = self._role(body, "execute")
        c = self.cfg()
        data = self._observations(inc["scenario_key"], inc["id"])
        approver = (inc["approvals"].get(step["id"]) or {}).get("by")
        fresh = plan(data, inc["analysis"]["attribution"], c["slo"], c["policy"], self.autonomy(inc), approver)
        now_step = next((s for s in fresh if s["id"] == step["id"]), step)
        stop = next((g for g in now_step["guards"] if g["verdict"] != "pass"), None)
        if stop:
            with self.store.tx():
                self.store.append(inc["id"], f"{inc['id']}/{step['id']}", "action_refused", actor, {
                    "guard": stop["guard"], "reason": stop["reason"], "evidence": stop.get("evidence"),
                    "approved_by": approver, "state_left_in": inc["state"]})
            detail = {"guard": stop["guard"], "current_state": inc["state"], "approved_by": approver,
                      **(stop.get("evidence") or {})}
            if stop["guard"] in ("HumanRecencyGuard", "EmergencyGuard"):
                raise HumanRecentChange(stop["reason"], {**detail, "approval_granted": bool(approver),
                                                         "approver_role": c["policy"].get("approver_role"),
                                                         "offer": "review: an approver can take ownership"})
            if stop["guard"] in ("AutonomyGuard", "ApprovalGuard") and stop["verdict"] == "hold":
                raise ApprovalRequired(f"approval not granted: {stop['reason']}",
                                       {**detail, "approver_role": c["policy"].get("approver_role")})
            raise Refused(stop["reason"], detail)
        if inc["state"] not in (L.AWAITING_APPROVAL, L.PLANNING):
            raise InvalidTransitionError(f"cannot execute from {inc['state']}", {"current_state": inc["state"]})
        with self.store.tx():
            # Check the key again under the write lock. Two identical requests that arrive at the same
            # moment (one on each API instance) both pass the check above; only one may queue the action.
            prior = self.store.idem_get(body["idempotency_key"])
            if prior:
                return self._replayed(inc, step, body, prior)
            out = self._queue(inc, now_step, actor, body["idempotency_key"])
            self.store.put(inc)
        return 202, out

    def _replayed(self, inc: dict, step: dict, body: dict, prior: dict) -> tuple[int, dict]:
        self.store.append(inc["id"], f"{inc['id']}/{step['id']}", "action_replayed", body["actor"],
                          {"key": body["idempotency_key"], "original": prior})
        return 200, {"replayed": True, "original": prior}

    def set_autonomy(self, incident_id: str, body: dict) -> dict:
        _need(body, "actor", "level")
        if body["level"] not in (*LEVELS, "platform"):  # "platform": drop the override, follow the platform level
            raise Invalid(f"level must be one of {LEVELS} or platform", {"field": "level"})
        inc = self._get(incident_id)
        actor = self._role(body, "set_autonomy")
        level = None if body["level"] == "platform" else body["level"]
        with self.store.tx():
            self.store.append(inc["id"], inc["id"], "autonomy_changed", actor, {"from": self.autonomy(inc),
                                                                                "to": body["level"]})
            inc["autonomy"] = level
            if inc["state"] in (L.AWAITING_APPROVAL, L.PLANNING):
                if inc["state"] == L.AWAITING_APPROVAL:
                    self._move(inc, L.PLANNING, actor, f"autonomy now {body['level']}: re-plan")
                self._plan_and_route(inc, actor)
            self.store.put(inc)
        return inc

    def kill_switch(self, body: dict) -> dict:
        _need(body, "actor")
        on = body.get("on", True)
        if not isinstance(on, bool):  # "false" as a string must not switch everything off
            raise Invalid("on must be true or false", {"field": "on"})
        self._role(body, "kill_switch")
        self.store.set_setting("kill_switch", on)
        self.store.append(None, "platform", "kill_switch", body["actor"], {"on": on})
        self.recheck_open_plans()
        return {"kill_switch": on}

    def preview(self, incident_id: str, action_id: str) -> dict:
        """What a step would do, measured on the stored traffic with the fix applied to a copy: nothing runs."""
        inc = self._get(incident_id)
        step = next((s for s in inc["plan"] if s["id"] == action_id), None)
        if step is None:
            raise NotFound(f"action {action_id} is not in the plan", {"action_id": action_id})
        if step["kind"] == "escalate":
            raise Invalid("a hand-over changes nothing, so there is nothing to preview", {"action_id": action_id})
        live = self.store.setting(f"live:{inc['scenario_key']}", {}) or {}
        return {"action_id": action_id, "kind": step["kind"], "target": step.get("target"),
                **self.remediation.preview(inc, step, live)}

    def git_history(self, incident_id: str) -> dict:
        inc = self._get(incident_id)
        return self.remediation.history(inc["scenario_key"]) or {"repo": None, "commits": [], "branches": []}

    def postmortem(self, incident_id: str) -> dict:
        inc = self._get(incident_id)
        return {"incident": inc["id"], "markdown": postmortem.write(inc, self.store.events(incident_id=inc["id"])),
                "committed": inc.get("postmortem")}

    def publish_postmortem(self, incident_id: str, body: dict) -> dict:
        """Commit the postmortem next to the fix in Git, once the incident is resolved or with a human."""
        _need(body, "actor")
        actor = self._role(body, "verify")
        inc = self._get(incident_id)
        if inc["state"] not in (L.RESOLVED, L.ESCALATED):
            raise InvalidTransitionError(f"a postmortem is written once the incident is resolved or escalated, it is "
                                         f"{inc['state']}", {"current_state": inc["state"]})
        text = postmortem.write(inc, self.store.events(incident_id=inc["id"]))
        out = self.remediation.publish(inc, f"postmortems/{inc['id']}.md", text,
                                       f"Postmortem {inc['id']}: {inc['title']}\n\nWritten by TWOLEAF from the "
                                       f"incident and its audit trail; published by {actor}.", actor)
        with self.store.tx():
            inc = self._get(incident_id)
            inc["postmortem"] = {"by": actor, "at": self.clock.now().isoformat(), **(out or {"commit": None})}
            self.store.append(inc["id"], inc["id"], "postmortem_published", actor, inc["postmortem"])
            self.store.put(inc)
        return {"incident": inc["id"], "markdown": text, "committed": inc["postmortem"]}

    def record_verification(self, incident_id: str, body: dict) -> dict:
        _need(body, "actor", "outcome")
        if body["outcome"] not in ("recovered", "not_recovered"):
            raise Invalid("outcome must be recovered or not_recovered", {"field": "outcome"})
        inc = self._get(incident_id)
        actor = self._role(body, "verify")
        if inc["state"] != L.VERIFYING:
            raise InvalidTransitionError(f"verification needs VERIFYING, the incident is {inc['state']}",
                                         {"current_state": inc["state"]})
        with self.store.tx():
            if body["outcome"] == "recovered" and not (inc.get("verification") or {}).get("symptom_resolved"):
                raise NotVerified("the measured indicator has not recovered; a human cannot overrule the numbers",
                                  {"verification": inc.get("verification")})
            self.store.append(inc["id"], inc["id"], "verification_recorded", actor, {
                "outcome": body["outcome"], "note": body.get("note"), "measured": inc.get("verification")})
            if body["outcome"] == "recovered":
                inc["verification"] = {**(inc.get("verification") or {}), "confirmed_by": actor}
            else:
                self._move(inc, L.PLANNING, actor, "operator: not recovered")
            self.store.put(inc)
        return inc

    def close(self, incident_id: str, body: dict) -> dict:
        _need(body, "actor")
        inc = self._get(incident_id)
        actor = self._role(body, "close")
        v = inc.get("verification") or {}
        if not (v.get("symptom_resolved") and v.get("confirmed_by")):
            self.store.append(inc["id"], inc["id"], "closure_refused", actor, {"reason": "no recorded verification"})
            raise NotVerified("a verification must be recorded first (measured recovery + a human confirmation)",
                              {"current_state": inc["state"], "verification": v or None})
        with self.store.tx():
            self._move(inc, L.RESOLVED, actor, "closed by a human after verified recovery")
            budget = inc["analysis"]["observe"]["budget"]
            inc["closure"] = {"by": actor, "at": self.clock.now().isoformat(), "summary": body.get("summary"),
                              "recovery": v, "budget_consumed_errors": budget["consumed_errors"],
                              "budget_consumed_fraction": budget["consumed_fraction"]}
            self.store.append(inc["id"], inc["id"], "incident_closed", actor, inc["closure"])
            self.store.put(inc)
        return inc

    # ---- worker jobs ----
    def run_action(self, payload: dict) -> dict:
        done = self.store.idem_get(payload["key"])
        if done and done.get("status") == "applied":  # a re-claimed job after a worker crash: never apply twice
            return done
        inc = self._get(payload["incident"])
        self._fail_closed(inc)  # checked again at apply time: the store may have gone away while queued
        step = next(s for s in inc["plan"] if s["id"] == payload["action_id"])
        live = self.store.setting(f"live:{inc['scenario_key']}", {}) or {}
        result = self.remediation.apply(inc, step, live)
        with self.store.tx():
            self.store.set_setting(f"live:{inc['scenario_key']}", result["live"])
            outcome = {"status": "applied", "action_id": step["id"], "incident": inc["id"],
                       "before": result["before"], "after": result["after"], "note": result.get("note"),
                       **({"git": result["git"]} if result.get("git") else {})}  # the commit, when it went to Git
            self.store.idem_put(payload["key"], outcome)
            self.store.append(inc["id"], f"{inc['id']}/{step['id']}", "action_executed", payload["actor"], {
                **outcome, "evidence": inc["analysis"]["attribution"]["evidence"], "key": payload["key"]})
            inc["actions"][step["id"]] = {**inc["actions"].get(step["id"], {}), "status": "applied", **outcome}
            inc["attempts"] = inc.get("attempts", 0) + 1
            self._move(inc, L.VERIFYING, payload["actor"], "action applied: measure before closing")
            self.store.enqueue("verify", {"incident": inc["id"]})
            self.store.put(inc)
        return outcome

    def job_gave_up(self, kind: str, payload: dict, attempts: int, error: str) -> None:
        """A worker job kept failing: hand the incident to a human instead of leaving it stuck."""
        iid = payload.get("incident")
        inc = self.store.get(iid) if iid else None
        if inc is None or kind not in ("execute", "verify") or inc["state"] not in (L.EXECUTING, L.VERIFYING):
            return
        with self.store.tx():
            if kind == "execute" and payload.get("action_id") in inc["actions"]:
                inc["actions"][payload["action_id"]]["status"] = "failed"
            self._escalate(inc, "twoleaf", f"{kind} job failed {attempts} times, last error: {error}")
            self.store.put(inc)

    def run_verification(self, payload: dict) -> dict:
        inc = self._get(payload["incident"])
        if inc["state"] != L.VERIFYING:
            return {"skipped": inc["state"]}
        live = self.store.setting(f"live:{inc['scenario_key']}", {}) or {}
        m = self.remediation.verify(inc, live)
        c = self.cfg()
        with self.store.tx():
            inc["verification"] = m
            pred = ((inc.get("agent") or {}).get("accepted") or {}).get("prediction")
            if pred and not inc.get("forecast"):  # the AI's forecast, scored once against the first measurement
                ran = {s["kind"] for s in inc.get("plan") or [] if (inc["actions"].get(s["id"]) or {}).get("status") == "applied"}
                inc["forecast"] = agent_loop.score_prediction(pred, m, ran)
                self.store.append(inc["id"], inc["id"], "forecast_scored", "twoleaf-verifier", inc["forecast"])
            self.store.append(inc["id"], inc["id"], "cause_removed" if m["cause_removed"] else "cause_present",
                              "twoleaf-verifier", {"live": m.get("live_values")})
            self.store.append(inc["id"], inc["id"], "symptom_resolved" if m["symptom_resolved"] else
                              "symptom_persists", "twoleaf-verifier", m)
            if not m["symptom_resolved"]:
                if inc["attempts"] >= c["policy"].get("max_remediation_attempts", 1):
                    self._escalate(inc, "twoleaf-verifier",
                                   ("cause removed, symptom persists" if m["cause_removed"] else "fix did not hold")
                                   + f": {m['summary']}; max attempts reached, no retry loop")
                else:
                    self._move(inc, L.PLANNING, "twoleaf-verifier", m["summary"])
            self.store.put(inc)
        return m
