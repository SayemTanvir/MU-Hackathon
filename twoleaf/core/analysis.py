"""The judgement pipeline for one scenario: Observe -> Correlate -> Attribute -> Decide. Pure stdlib.

analyze() takes the loaded telemetry, the config and two Reasoning functions (log line -> failure mode, change ->
intent), and returns plain data: the indicator with every exclusion, the burn ladder under both readings,
the failure mechanism with linked evidence, the ranked attribution (or a named decline), blast radius,
severity and the recovery plan with each step's safety-chain verdict. Nothing here knows a scenario letter
or a record ID: everything is computed from the data and config.
"""

import re
from collections import Counter
from collections.abc import Callable
from datetime import datetime, timedelta

from twoleaf.core.model import Action, ConfigRevision
from twoleaf.core.safety_chain import Context, run_chain
from twoleaf.core.sli import EXCLUSIONS, burn_ladder, compute_sli

LIMIT_WORDS = ("max", "pending", "tokens", "connections", "requests", "pool")


def svc_name(label: str | None) -> str:
    """outbound|8080||ledger-service.payments.svc.cluster.local -> ledger-service (label normalisation)."""
    if not label:
        return ""
    s = str(label).split("||")[-1].split(":")[0]
    return s.split(".")[0].strip()


def _num(v) -> float | None:
    try:
        return float(str(v).rstrip("s"))
    except ValueError:
        return None


def _decision_time(data: dict) -> datetime:
    ctx, w = data["context"], data["meta"].get("window") or {}
    if ctx.get("decision_time"):
        return datetime.fromisoformat(ctx["decision_time"])
    if w.get("end"):
        return datetime.fromisoformat(w["end"])
    return max(r.timestamp for r in data["requests"])


def observe(data: dict, cfg: dict) -> dict:
    reqs = data["requests"]
    excl = [e["id"] for e in cfg["exclusions"] if e.get("enabled", True)]
    objective = cfg["objective"]
    budget = 1 - objective
    s = compute_sli(reqs, excl)
    tiers = {a: [t.__dict__ for t in burn_ladder(reqs, excl, objective, cfg["page_ladder"], a)]
             for a in ("data_only", "clean_prior")}
    canary = [r for r in reqs if r.is_canary]
    shed = sum(r.mesh_rejected for r in reqs)
    held_min = ((max(r.timestamp for r in reqs) - min(r.timestamp for r in reqs)).total_seconds() + 1) / 60
    per_30d = s.total / held_min * 60 * 24 * cfg.get("window_days", 30)
    return {
        "objective": objective, "budget_fraction": budget, "exclusions_enabled": excl,
        "raw": {"errors": s.errors_raw, "total": s.total_raw, "rate": s.raw_rate},
        "removed": [{"rule": k, "requests": v, "why": EXCLUSIONS[k][0]} for k, v in s.removed.items()],
        "user_visible": {"errors": s.errors, "total": s.total, "rate": s.rate, "burn_rate": s.rate / budget},
        "without_rule": {k: compute_sli(reqs, [e for e in excl if e != k]).rate for k in excl},
        "tiers": tiers, "active_assumption": cfg["long_window_assumption"],
        "budget": {"window_days": cfg.get("window_days", 30), "allowed_errors": round(per_30d * budget),
                   "consumed_errors": s.errors,
                   "consumed_fraction": s.errors / (per_30d * budget) if per_30d else 0.0},
        "canary": {"total": len(canary), "errors": sum(r.outcome != "success" for r in canary),
                   "rate": (sum(r.outcome != "success" for r in canary) / len(canary)) if canary else 0.0},
        "shed": {"requests": shed, "rate": shed / len(reqs) if reqs else 0.0},
        "window_minutes": round(held_min, 2),
    }


def _metric(data: dict, name: str) -> list[dict]:
    return [m for m in data["metrics"] if m.get("name") == name]


def amplification(data: dict, obs: dict) -> dict | None:
    total_m, retry_m = _metric(data, "envoy_cluster_upstream_rq_total"), _metric(data, "envoy_cluster_upstream_rq_retry")
    retries = sum(r.attempt_number > 1 for r in data["requests"])
    if not retries and not retry_m:
        return None
    attempts = total_m[0]["value"] if total_m else obs["raw"]["total"]
    retry = retry_m[0]["value"] if retry_m else retries
    failed_attempts, user_failed = obs["raw"]["errors"], obs["user_visible"]["errors"]
    users = attempts - retry
    return {
        "counters": {"upstream_rq_total": attempts, "upstream_rq_retry": retry,
                     "metric_ids": [m["id"] for m in total_m + retry_m]},
        "corrected": {"failed_attempt_rate": failed_attempts / attempts if attempts else 0,
                      "attempts_per_failed_request": failed_attempts / user_failed if user_failed else 0,
                      "load_amplification": attempts / users if users else 0},
        "part1": {"internal_error_rate": failed_attempts / users if users else 0,
                  "amplification_factor": failed_attempts / user_failed if user_failed else 0},
        "charged_on": "user-visible rate",
    }


def correlate(data: dict, classify_log: Callable[[str], dict]) -> dict:
    """Failure mode and evidence from metrics, logs and spans; the failing upstream by normalised labels."""
    flags, upstream = Counter(), Counter()
    ev = {"metrics": [], "logs": [], "spans": []}
    log_reads = []
    for m in data["metrics"]:
        lab = m.get("labels") or {}
        f = lab.get("response_flags")
        if f and f != "-" and m.get("value"):
            flags[f] += 3
            ev["metrics"].append(m["id"])
        elif "errors_total" in m.get("name", "") and m.get("value"):
            ev["metrics"].append(m["id"])  # the symptom series at the edge
        for k in ("cluster", "destination_service"):
            if lab.get(k):
                upstream[svc_name(lab[k])] += 1
    for line in data["logs"]:
        text = line.get("message", "")
        read = classify_log(text)
        if line.get("response_flags") not in (None, "", "-") and read.get("flag") in (None, "", "-"):
            read = {**read, "flag": line["response_flags"], "mode": read.get("mode") if read.get("mode") not in
                    (None, "unknown", "none") else f"flag:{line['response_flags']}"}
        log_reads.append({"id": line["id"], "service": line.get("service"), **read})
        if read.get("flag") not in (None, "", "-"):
            flags[read["flag"]] += 1
        if read.get("mode") not in (None, "none", "unknown"):
            ev["logs"].append(line["id"])
        if m := re.search(r'"upstream"\s*:\s*"([^"]+)"', text):
            upstream[svc_name(m.group(1))] += 1
        if line.get("upstream_cluster"):
            upstream[svc_name(line["upstream_cluster"])] += 1
    span_ids = {s.get("span_id") for s in data["spans"]}
    orphans = []
    for s in data["spans"]:
        a = s.get("attributes") or {}
        f = a.get("response_flags")
        if f and f != "-":
            flags[f] += 1
        if s.get("status_code") == "ERROR" or (f and f != "-"):
            ev["spans"].append(s["id"])
        for k in ("server.address", "upstream_cluster"):
            if a.get(k):
                upstream[svc_name(a[k])] += 1
        if s.get("span_kind") == "CLIENT" and s.get("status_code") == "ERROR":
            callee = svc_name(a.get("server.address") or a.get("upstream_cluster"))
            served = any(x.get("service") == callee and x.get("parent_span_id") == s.get("span_id")
                         for x in data["spans"])
            if callee and not served:
                orphans.append({"span": s["id"], "caller": s.get("service"), "callee": callee,
                                "note": f"no {callee} SERVER span under this CLIENT span: the request never reached it"})
    del span_ids
    crash = [m for m in data["metrics"] if m.get("name") == "kube_pod_status_ready" and m.get("value") == 0]
    crash += [m for m in data["metrics"] if m.get("name") == "kube_pod_container_status_restarts_total"
              and (m.get("value") or 0) > 0]
    pods = sorted({(m.get("labels") or {}).get("pod") for m in crash if (m.get("labels") or {}).get("pod")})
    for r in log_reads:
        if r.get("mode") == "pod_crash" and r["id"] not in ev["logs"]:
            ev["logs"].append(r["id"])
    return {"flags": dict(flags), "primary_flag": flags.most_common(1)[0][0] if flags else None,
            "upstream": upstream.most_common(1)[0][0] if upstream else None, "evidence": ev,
            "log_reads": log_reads, "orphan_client_spans": orphans, "crashed_pods": pods,
            "crash_metrics": [m["id"] for m in crash]}


def _mechanism(cor: dict, obs: dict, cfg: dict, policy: dict) -> tuple[str | None, dict]:
    mech = cfg.get("mechanisms", {})
    c = obs["canary"]
    confined = policy.get("severity", {}).get("confined_failure_rate", 0.5)
    if c["total"] and c["rate"] >= confined and c["errors"] > obs["user_visible"]["errors"]:
        return "canary", mech.get("canary", {})
    if cor["crashed_pods"] and obs["user_visible"]["burn_rate"] < 1:
        return "pod_crash", {"mode": "pod_crash", "fields": [], "metrics": ["kube_pod_status_ready"]}
    f = cor["primary_flag"]
    if f and f in mech:
        return f, mech[f]
    if obs["shed"]["rate"] > 0 and "RL" in mech:
        return "RL", mech["RL"]
    return f, mech.get(f or "", {})


def _changes(data: dict) -> list[ConfigRevision]:
    revs = list(data["revisions"])
    ra = data["context"].get("remediation_attempt")
    if ra:  # an earlier remediation is a change too (it can be the cause, scenario H)
        obj = ra.get("target", "")
        base = next((r for r in revs if r.object == obj), None)
        at = datetime.fromisoformat(ra["at"])
        revs.append(ConfigRevision(
            "REMEDIATION-1", base.repository if base else "", base.path if base else "", obj.split("/")[0],
            obj.split("/")[-1], base.field if base else "", base.current_value if base else "",
            str(ra.get("applied_value")), "(live)", "twoleaf-remediation", at, f"{ra.get('action')}: {ra.get('note', '')}",
            False, at, at))
    return revs


def attribute(data: dict, obs: dict, cor: dict, cfg: dict, policy: dict,
              judge_commit: Callable[[dict], dict] | None = None) -> dict:
    key, mech = _mechanism(cor, obs, cfg, policy)
    decision = _decision_time(data)
    w = data["meta"].get("window") or {}
    onset = datetime.fromisoformat(w["start"]) if w.get("start") else decision - timedelta(minutes=5)
    errs = [r.timestamp for r in data["requests"] if r.outcome != "success"]
    if errs:
        onset = min(errs)
    lookback = timedelta(minutes=policy.get("attribution_lookback_minutes", 60))
    mech_lookback = timedelta(hours=policy.get("mechanism_lookback_hours", 24))
    target = cor["upstream"] or ""
    gaps = [f"no {k[:-1]} evidence" for k, v in cor["evidence"].items() if not v]

    if key == "pod_crash":
        pod = cor["crashed_pods"][0] if cor["crashed_pods"] else "unknown pod"
        pod_ev = {**cor["evidence"], "metrics": sorted(set(cor["evidence"]["metrics"] + cor["crash_metrics"]))}
        return {"status": "ATTRIBUTED", "mechanism": "pod_crash", "kind": "pod",
                "cause": {"object": f"Pod/{pod}", "summary": f"pod {pod} is crash-looping; the other replicas serve"},
                "confidence": "high" if cor["crash_metrics"] and cor["evidence"]["logs"] else "medium",
                "evidence": pod_ev,
                "ruled_out": [{"change": None, "object": "service " + (cor["upstream"] or "payments-api"),
                               "why_not": "the other replicas are Ready and the edge indicator is "
                               f"{obs['user_visible']['rate']:.2%} (no budget burn)"}],
                "candidates": [], "gaps": [f"no {k[:-1]} evidence" for k, v in pod_ev.items() if not v],
                "role": "cause"}

    scored, ruled = [], []
    for rev in _changes(data):
        eff = rev.synced_at or rev.merged_at or rev.committed_at
        fields = mech.get("fields", [])
        field_match = any(f.lower() in rev.field.lower() for f in fields)
        obj = rev.object_name.lower()
        target_match = bool(target) and (obj.startswith(target.lower()) or target.lower().startswith(obj))
        prev, cur = _num(rev.previous_value), _num(rev.current_value)
        direction = ("lower" if prev is not None and cur is not None and cur < prev else
                     "raise" if prev is not None and cur is not None and cur > prev else "any")
        dir_ok = mech.get("direction", "any") in ("any", direction)
        after_onset = eff > decision
        age = onset - eff
        in_window = timedelta(0) - timedelta(minutes=10) <= age <= lookback
        in_mech_window = age <= mech_lookback
        is_remediation = rev.id.startswith("REMEDIATION")
        reason = None
        if after_onset:
            reason = f"took effect at {eff:%H:%M}, after the decision time"
        elif not field_match and not is_remediation:
            reason = f"field {rev.field} cannot produce {mech.get('mode') or key or 'this failure'}"
        elif not dir_ok:
            reason = f"it {direction}s {rev.field.split('.')[-1]} ({rev.previous_value} -> {rev.current_value}); " \
                     f"{key} needs a {mech.get('direction')}"
        elif not (in_window or in_mech_window):
            reason = f"took effect {age.total_seconds() / 3600:.1f} h before onset, outside every lookback"
        if reason:
            ruled.append({"change": rev.id, "commit": rev.commit_sha, "object": rev.object, "field": rev.field,
                          "why_not": reason})
            continue
        score = 4 * field_match + 3 * target_match + 2 * (direction == mech.get("direction")) + \
            (2 if in_window else 0) + (5 if is_remediation and cor["primary_flag"] in ("UH", "UC") else 0)
        scored.append((score, eff, rev, {"field_match": field_match, "target_match": target_match,
                                         "direction": direction, "in_lookback": in_window, "age_min": round(
                                             age.total_seconds() / 60, 1)}))
    scored.sort(key=lambda x: (x[0], x[1]), reverse=True)
    if not scored:
        return {"status": "NEEDS_REVIEW", "finding": "INSUFFICIENT_EVIDENCE", "mechanism": key, "kind": "config", "cause": None,
                "confidence": "insufficient", "evidence": cor["evidence"], "ruled_out": ruled, "candidates": [],
                "gaps": gaps + ["no change whose field can produce this failure"], "role": "cause",
                "summary": "insufficient evidence: no recorded change explains the failure; unknown, not a cause"}
    best = scored[0][2]
    same_commit = [r for r in _changes(data) if r.commit_sha == best.commit_sha and r.id != best.id]
    for s_, _, rev, why in scored[1:]:
        if rev.commit_sha != best.commit_sha:
            ruled.append({"change": rev.id, "commit": rev.commit_sha, "object": rev.object, "field": rev.field,
                          "why_not": f"ranked lower (score {s_} vs {scored[0][0]}): " +
                          ("older revision on the same object, superseded" if rev.object == best.object
                           else "weaker mechanism or target match")})
    present = [m["id"] for m in data["metrics"] if m.get("name") in mech.get("metrics", [])]
    evidence = {**cor["evidence"], "metrics": sorted(set(cor["evidence"]["metrics"] + present))}
    gaps = [f"no {k[:-1]} evidence" for k, v in evidence.items() if not v]
    have = sum(bool(v) for v in evidence.values())
    conf = "high" if have == 3 and scored[0][3]["field_match"] and scored[0][3]["target_match"] else \
        "medium" if have >= 2 else "low"
    intent = judge_commit({"message": best.message, "author": best.author, "object": best.object,
                           "field": best.field, "previous_value": best.previous_value,
                           "current_value": best.current_value,
                           "emergency_pattern": policy.get("emergency_pattern")}) if judge_commit else None
    readings = mech.get("readings") or {}
    return {
        "status": "ATTRIBUTED" if conf in ("high", "medium") else "NEEDS_REVIEW",
        "mechanism": key, "mode": mech.get("mode"), "kind": "config", "role": mech.get("role", "cause"),
        "cause": {"change": best.id, "object": best.object, "field": best.field,
                  "previous_value": best.previous_value, "current_value": best.current_value,
                  "commit": best.commit_sha, "author": best.author, "message": best.message,
                  "committed_at": best.committed_at.isoformat(),
                  "merged_at": best.merged_at.isoformat() if best.merged_at else None,
                  "synced_at": best.synced_at.isoformat() if best.synced_at else None,
                  "same_commit_fields": [{"change": r.id, "field": r.field, "previous_value": r.previous_value,
                                          "current_value": r.current_value} for r in same_commit],
                  "why": scored[0][3], "intent": intent},
        "confidence": conf,
        "evidence": evidence,
        "distinguishing": {"metrics_present": present, "readings": readings, "not_this": mech.get("not_this")},
        "ruled_out": ruled, "gaps": gaps,
        "candidates": [{"change": r.id, "score": s_, **w} for s_, _, r, w in scored],
    }


def blast_and_severity(data: dict, obs: dict, cor: dict, att: dict, cfg: dict, policy: dict) -> tuple[dict, dict]:
    reqs = data["requests"]
    excl = obs["exclusions_enabled"]
    kept = [r for r in reqs if not any(EXCLUSIONS[e][1](r) for e in excl)]
    routes = Counter(r.route for r in kept if r.outcome != "success")
    ctx = data["context"]
    owners = {s["id"]: s.get("owner") for s in ctx.get("services", [])}
    sev_cfg = policy.get("severity", {})
    t1 = cfg["page_ladder"][0]
    active = [t for t in obs["tiers"][obs["active_assumption"]]]
    firing = [t for t in active if t["fires"]]
    imminent = [t for t in active if t.get("minutes_to_fire")]
    short_burn = obs["user_visible"]["burn_rate"]
    if att.get("mechanism") == "pod_crash":
        blast = {"scope": "replica", "pods": cor["crashed_pods"], "services": [], "routes": [],
                 "user_visible_failed": obs["user_visible"]["errors"]}
    elif att.get("mechanism") == "canary":
        blast = {"scope": "canary route", "services": [cor["upstream"]] if cor["upstream"] else [],
                 "routes": [c["route"] + " (subset " + c.get("subset", "canary") + ")"
                            for c in ctx.get("active_canary_routes", [])],
                 "user_visible_failed": obs["user_visible"]["errors"], "canary_failed": obs["canary"]["errors"]}
    else:
        path = [p for p in ctx.get("edge_path", []) if isinstance(p, str)]
        up = cor["upstream"]
        blast = {"scope": "edge path" if short_burn >= 1 else "internal", "services": [*path, *([up] if up else [])],
                 "routes": [{"route": k, "failed": v} for k, v in routes.most_common()],
                 "user_visible_failed": obs["user_visible"]["errors"]}
    blast["owners"] = {s: owners.get(s) for s in blast.get("services", []) + blast.get("pods", [])[:0] if s}
    if firing:
        sev = {"level": "SEV-1", "reason": f"tier {firing[0]['tier']} fires: burn {firing[0]['burn_short']:.1f}x short "
               f"and {firing[0]['burn_long']:.1f}x long, both above {firing[0]['threshold']}x"}
    elif short_burn >= t1["burn"]:
        eta = imminent[0]["minutes_to_fire"] if imminent else None
        sev = {"level": "SEV-1", "reason": f"user-visible burn {short_burn:.1f}x on the short window is above the "
               f"tier 1 factor {t1['burn']}x" + (f"; the long window pages in {eta:.1f} min if this holds" if eta else
                                                 "; the long window has not caught up yet")}
    elif att.get("mechanism") in ("pod_crash", "canary"):
        sev = {"level": "SEV-2", "reason": f"failure confined to the {blast['scope']}: no user-visible budget burn "
               f"({short_burn:.1f}x)"}
    elif obs["shed"]["rate"] >= sev_cfg.get("shed_rate_alert", 0.1):
        sev = {"level": "SEV-2", "reason": f"the mesh is shedding {obs['shed']['rate']:.0%} of requests; excluded from "
               f"the indicator by rule, but real users were refused"}
    elif obs["user_visible"]["errors"]:
        sev = {"level": "SEV-3", "reason": f"user-visible burn {short_burn:.1f}x is below every page tier"}
    else:
        sev = {"level": "none", "reason": "no user-visible failure"}
    return blast, sev


def _valid_value(field: str, value: str) -> bool:
    v = _num(value)
    return not (v is not None and v <= 0 and any(w in field.lower() for w in LIMIT_WORDS))


def plan(data: dict, att: dict, cfg: dict, policy: dict, autonomy: str = "L2",
         approved_by: str | None = None) -> list[dict]:
    """The recovery plan for any incident: Part II counter incidents go through core/series.py's planner."""
    if data.get("series"):
        from twoleaf.core.series import plan_series  # late import: series imports helpers from this module
        return plan_series(data, att, cfg, policy, autonomy, approved_by)
    return ladder_plan(data, att, cfg, policy, autonomy, approved_by)


def ladder_plan(data: dict, att: dict, cfg: dict, policy: dict, autonomy: str = "L2",
                approved_by: str | None = None) -> list[dict]:
    """Recovery ladder, least to most invasive, each step checked by the safety chain now."""
    ctx = data["context"]
    controllers = ctx.get("controllers", [])
    revs = {r.id: r for r in _changes(data)}
    steps: list[tuple[Action, str]] = []
    cause = att.get("cause") or {}
    if att.get("mechanism") == "pod_crash" and cause:
        steps.append((Action("ACT-1", "refresh", None, f"refresh:{cause['object']}", blast_radius="replica",
                             params={"target": cause["object"], "do": "delete the pod; its ReplicaSet replaces it"}),
                      "refresh"))
    elif att.get("kind") == "config" and cause.get("change") in revs:
        rev = revs[cause["change"]]
        fields = [{"field": rev.field, "to": rev.previous_value, "from": rev.current_value}] + [
            {"field": f["field"], "to": f["previous_value"], "from": f["current_value"]}
            for f in cause.get("same_commit_fields", [])]
        bad = [f for f in fields if not _valid_value(f["field"], f["to"])]
        unrecorded = not rev.field  # the change names the object but not the values, so there is nothing to put back
        if rev.id.startswith("REMEDIATION") or bad or unrecorded:
            why = ("the change log records who changed the object but not the values before it, so there is no known "
                   "value to put back" if unrecorded else
                   "the previous value is not a safe target" + (f": {bad[0]['field']}={bad[0]['to']} is invalid"
                                                                if bad else ""))
            steps.append((Action("ACT-1", "escalate", rev, "", params={
                "why": why, "do": "a human restores a last-known-good version" if unrecorded else
                "a human picks a last-known-good value"}), "escalate"))
        else:
            gitops = any(c.get("path") and rev.repository.startswith(c["path"]) for c in controllers)
            key = "revert:" + rev.object + ":" + ",".join(f"{f['field']}={f['to']}" for f in fields)
            if gitops and any(c.get("self_heal") for c in controllers):
                steps.append((Action("ACT-1", "roll_back", rev, key + ":live", "idempotent", True, "object",
                                     {"fields": fields, "via": "live patch (out-of-band)"}), "roll_back"))
            kind = "open_revert_pr" if gitops else "roll_back"
            steps.append((Action(f"ACT-{len(steps) + 1}", kind, rev, key, "idempotent", True,
                                 "route" if att.get("mechanism") == "canary" else "object",
                                 {"fields": fields, "commit": rev.commit_sha,
                                  "via": "field-level revert PR in Git" if gitops else "apply the previous value"}),
                          "roll_back"))
    if not steps or steps[-1][0].kind != "escalate":
        steps.append((Action(f"ACT-{len(steps) + 1}", "escalate", None, "", params={
            "to": [s.get("owner") for s in ctx.get("services", []) if s["id"] == (att.get("cause") or {}).get(
                "object", "").split("/")[-1].replace("-canary", "")] or ["on-call"]}), "escalate"))
    gctx = Context(now=_decision_time(data), policy=_policy(data, policy), approved_by=approved_by,
                   autonomy=autonomy, controllers=controllers)
    out = []
    for a, level in steps:
        ok, decisions = run_chain(a, gctx)
        out.append({"id": a.id, "ladder_level": level, "kind": a.kind,
                    "target": a.target.object if a.target else a.params.get("target"),
                    "change": a.target.id if a.target else None, "idempotency_key": a.idempotency_key,
                    "idempotency_class": a.idempotency_class, "reversible": a.reversible,
                    "blast_radius": a.blast_radius, "params": a.params,
                    "autonomy_needed": policy.get("autonomy", {}).get(a.kind, "L2"),
                    "may_execute": ok, "guards": [d.__dict__ for d in decisions]})
    return out


def _policy(data: dict, policy: dict) -> dict:
    ctx = data["context"]
    p = dict(policy)
    if ctx.get("declared_emergency_pattern"):
        p["emergency_pattern"] = ctx["declared_emergency_pattern"]
    if ctx.get("human_principals"):
        p["human_principals"] = [h if isinstance(h, str) else h.get("id") or h.get("email")
                                 for h in ctx["human_principals"]]
    return p


def controller_fight(data: dict, cor: dict) -> dict | None:
    ctrl = [c for c in data["context"].get("controllers", []) if c.get("self_heal")]
    heal_logs = [r["id"] for r, raw in zip(cor["log_reads"], data["logs"], strict=True)
                 if "self-heal" in raw.get("message", "") or "out-of-band" in raw.get("message", "")]
    syncs = [m for m in data["metrics"] if "sync_total" in m.get("name", "") and (m.get("value") or 0) > 1]
    if ctrl and (heal_logs or syncs):
        return {"controller": ctrl[0]["name"], "path": ctrl[0].get("path"),
                "revert_within_seconds": ctrl[0].get("revert_within_seconds"),
                "backoff_seconds": ctrl[0].get("self_heal_backoff_seconds"),
                "evidence": heal_logs + [m["id"] for m in syncs],
                "summary": f"{ctrl[0]['name']} self-heal and an out-of-band edit are fighting over the same object; "
                           f"{syncs[0]['value'] if syncs else 'repeated'} syncs in the window"}
    return None


def failed_remediation(data: dict, obs: dict, policy: dict) -> dict | None:
    ra = data["context"].get("remediation_attempt")
    if not ra:
        return None
    at = datetime.fromisoformat(ra["at"])
    after = [r for r in data["requests"] if r.timestamp >= at]
    before = [r for r in data["requests"] if r.timestamp < at]
    rate = (lambda xs: sum(r.outcome != "success" for r in xs) / len(xs) if xs else 0.0)
    return {"attempt": ra, "error_rate_before": rate(before), "error_rate_after": rate(after),
            "recovered": rate(after) <= (1 - obs["objective"]),
            "attempts_used": 1, "max_attempts": policy.get("max_remediation_attempts", 1)}


def analyze(data: dict, cfg: dict, policy: dict, classify_log: Callable[[str], dict],
            judge_commit: Callable[[dict], dict] | None = None, autonomy: str | None = None) -> dict:
    if data.get("series"):  # Part II: 72 h of counters (core/series.py), same result shape
        from twoleaf.core.series import analyze_series  # late import: series imports helpers from this module
        return analyze_series(data, cfg, policy, classify_log, judge_commit, autonomy)
    obs = observe(data, cfg)
    cor = correlate(data, classify_log)
    att = attribute(data, obs, cor, cfg, policy, judge_commit)
    blast, sev = blast_and_severity(data, obs, cor, att, cfg, policy)
    fight = controller_fight(data, cor)
    failed = failed_remediation(data, obs, policy)
    steps = plan(data, att, cfg, policy, autonomy or policy.get("autonomy_default", "L2")) if sev["level"] != "none" else []
    escalate = None
    if failed and not failed["recovered"] and failed["attempts_used"] >= failed["max_attempts"]:
        escalate = f"remediation at {failed['attempt']['at'][11:16]} did not recover the indicator " \
                   f"({failed['error_rate_after']:.1%} failing after it); max attempts reached, no retry loop"
    elif fight:
        escalate = f"{fight['controller']} self-heal owns the object; acting outside Git would fight it"
    return {
        "scenario": data["meta"].get("scenario"), "title": data["meta"].get("title"),
        "reading": data["meta"].get("reading") or "part1", "decision_time": _decision_time(data).isoformat(),
        "observe": obs, "amplification": amplification(data, obs), "correlate": {
            k: cor[k] for k in ("flags", "primary_flag", "upstream", "log_reads", "orphan_client_spans", "crashed_pods")},
        "attribution": att, "blast_radius": blast, "severity": sev, "plan": steps,
        "controller_fight": fight, "failed_remediation": failed, "escalate": escalate,
        "evidence_index": {
            "metrics": {m["id"]: m for m in data["metrics"]},
            "logs": {x["id"]: x for x in data["logs"]},
            "spans": {s["id"]: s for s in data["spans"]},
            "changes": {r.id: {"object": r.object, "field": r.field, "previous_value": r.previous_value,
                               "current_value": r.current_value, "commit": r.commit_sha, "author": r.author,
                               "committed_at": r.committed_at.isoformat(), "message": r.message}
                        for r in _changes(data)}},
    }
