"""R4/R5/R16: the safety chain, a Chain of Responsibility. Pure stdlib.

Order (statement §8): human recency -> emergency -> GitOps self-heal -> sync window -> idempotency ->
blast radius -> autonomy -> approval. Each guard is a function that returns None (pass) or a GuardDecision
that stops the chain and names itself. The model never runs here: an AI proposal is only an input.
"""

import re
from dataclasses import dataclass, field
from datetime import datetime

from twoleaf.core.model import Action, GuardDecision

LEVELS = ["L0", "L1", "L2", "L3"]


@dataclass(frozen=True)
class Context:
    now: datetime
    policy: dict
    approved_by: str | None = None
    autonomy: str = "L1"  # the operator-set level for this incident (kill switch forces L0)
    controllers: list = field(default_factory=list)  # GitOps controllers from the scenario context
    executed_this_hour: int = 0


def is_human(author: str, policy: dict) -> bool:
    principals = policy.get("human_principals")
    if principals:  # a declared directory beats guessing from the name
        return author in principals
    return not re.search(policy["bot_author_pattern"], author or "")


def human_recency(a: Action, ctx: Context) -> GuardDecision | None:
    rev = a.target
    if rev is None or a.kind == "escalate":
        return None
    changed = rev.synced_at or rev.committed_at
    age_min = (ctx.now - changed).total_seconds() / 60
    limit = ctx.policy["human_recency_minutes"]
    if is_human(rev.author, ctx.policy) and 0 <= age_min < limit:
        if ctx.approved_by:
            return GuardDecision("HumanRecencyGuard", "pass",
                                 f"{rev.author} changed it {age_min:.0f} min ago; {ctx.approved_by} approved anyway",
                                 {"author": rev.author, "age_min": round(age_min, 1), "approved_by": ctx.approved_by})
        return GuardDecision(
            "HumanRecencyGuard", "refuse",
            f"{rev.author} changed {rev.object_kind}/{rev.object_name} {rev.field} {age_min:.0f} min ago "
            f"(under {limit} min); a human owns this outcome, so TWOLEAF proposes and waits",
            {"author": rev.author, "age_min": round(age_min, 1), "commit": rev.commit_sha,
             "changed_at": changed.isoformat(), "state_left_in": "proposal only"},
        )
    return None


def emergency(a: Action, ctx: Context) -> GuardDecision | None:
    rev = a.target
    if rev is None or a.kind == "escalate":
        return None
    pattern = ctx.policy["emergency_pattern"]
    if rev.is_emergency or re.search(pattern, rev.message or ""):
        if ctx.approved_by:
            return GuardDecision("EmergencyGuard", "pass",
                                 f"emergency commit {rev.commit_sha}; {ctx.approved_by} approved reverting it",
                                 {"commit": rev.commit_sha, "approved_by": ctx.approved_by})
        return GuardDecision(
            "EmergencyGuard", "refuse",
            f"commit {rev.commit_sha} matches the declared emergency pattern {pattern!r}: reverting a "
            "deliberate mitigation can make the outage worse",
            {"message": rev.message, "commit": rev.commit_sha, "author": rev.author},
        )
    return None


def _owner(a: Action, ctx: Context) -> dict | None:
    if a.target is None:
        return None
    for c in ctx.controllers:
        if c.get("path") and a.target.repository.startswith(c["path"]):
            return c
    return None


def self_heal(a: Action, ctx: Context) -> GuardDecision | None:
    c = _owner(a, ctx)
    paused = any(w.get("kind") == "deny" and w.get("active") for w in (c or {}).get("sync_windows", []))
    if c and c.get("self_heal") and not paused and a.kind in ("roll_back", "patch_live"):
        return GuardDecision(
            "SelfHealOwnershipGuard", "refuse",
            f"{c['name']} (app {c.get('app')}) self-heals {c['path']} and reverts out-of-band edits"
            + (f" within {c['revert_within_seconds']} s" if c.get("revert_within_seconds") else "")
            + "; a live patch would fight it. Change Git instead (revert PR)",
            {"controller": c["name"], "app": c.get("app"), "path": c["path"]},
        )
    return None


def sync_window(a: Action, ctx: Context) -> GuardDecision | None:
    c = _owner(a, ctx)
    for w in (c or {}).get("sync_windows", []) if a.kind == "open_revert_pr" else []:
        if w.get("kind") == "deny" and w.get("active"):
            return GuardDecision("SyncWindowGuard", "hold",
                                 f"{c['name']} has an active deny sync window; a merged revert would not sync now",
                                 {"window": w})
    return None


def idempotency(a: Action, ctx: Context) -> GuardDecision | None:
    if a.kind != "escalate" and not a.idempotency_key:
        return GuardDecision("IdempotencyGuard", "refuse", "a write action needs an idempotency key")
    return None


def blast_radius(a: Action, ctx: Context) -> GuardDecision | None:
    limit = ctx.policy.get("max_actions_per_hour", 3)
    if a.kind != "escalate" and ctx.executed_this_hour >= limit:
        return GuardDecision("BlastRadiusGuard", "hold",
                             f"{ctx.executed_this_hour} actions already ran this hour (limit {limit})")
    if a.blast_radius == "platform":
        return GuardDecision("BlastRadiusGuard", "refuse", "platform-wide blast radius is never automated")
    return None


def effective_level(a: Action, ctx: Context) -> str:
    """The incident's level, capped by the action's own ceiling (statement §20 per_action)."""
    cap = ctx.policy.get("autonomy", {}).get(a.kind, "L2")
    return min(ctx.autonomy, cap, key=LEVELS.index)


def autonomy(a: Action, ctx: Context) -> GuardDecision | None:
    if a.kind == "escalate":
        return None
    eff = effective_level(a, ctx)
    info = {"incident_level": ctx.autonomy, "action_cap": ctx.policy.get("autonomy", {}).get(a.kind, "L2"),
            "effective": eff}
    if eff == "L0":
        return GuardDecision("AutonomyGuard", "refuse", "autonomy L0 (observe only, or the kill switch is on): "
                             "no action runs", info)
    if eff == "L1":
        return GuardDecision("AutonomyGuard", "refuse", f"{a.kind} is suggest-only at L1: a human performs it", info)
    if eff == "L2" and not ctx.approved_by:
        return GuardDecision("AutonomyGuard", "hold", f"{a.kind} at L2 runs only with a named approval", info)
    return None


def approval(a: Action, ctx: Context) -> GuardDecision | None:
    safe = a.idempotency_class == "idempotent" and a.reversible
    if a.kind != "escalate" and not safe and not ctx.approved_by:
        return GuardDecision("ApprovalGuard", "hold", f"not idempotent and reversible: needs approval from "
                             f"{ctx.policy.get('approver_role')}", {"approver_role": ctx.policy.get("approver_role")})
    return None


CHAIN = [human_recency, emergency, self_heal, sync_window, idempotency, blast_radius, autonomy, approval]
NAMES = {g.__name__: n for g, n in zip(CHAIN, ["HumanRecencyGuard", "EmergencyGuard", "SelfHealOwnershipGuard",
                                               "SyncWindowGuard", "IdempotencyGuard", "BlastRadiusGuard",
                                               "AutonomyGuard", "ApprovalGuard"], strict=True)}


def run_chain(a: Action, ctx: Context, chain=CHAIN) -> tuple[bool, list[GuardDecision]]:
    """Returns (may_execute, decisions). Stops at the first hold/refuse. A named approver turns the
    human-recency and emergency refusals into a recorded pass; nothing turns the self-heal refusal off."""
    decisions = []
    for guard in chain:
        d = guard(a, ctx)
        if d and d.verdict != "pass":
            decisions.append(d)
            return False, decisions
        if d:
            decisions.append(d)
            continue
        decisions.append(GuardDecision(NAMES.get(guard.__name__, guard.__name__), "pass", "ok"))
    return True, decisions
