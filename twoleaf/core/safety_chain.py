"""R5/R16: Chain of Responsibility. Each guard can stop the chain and names itself.

Order (PLAN §6.3): human-recency → emergency → (self-heal, sync window, idempotency,
blast radius, autonomy: next) → approval. Adding a guard needs no change to the others.
"""

import re
from dataclasses import dataclass
from datetime import datetime

from twoleaf.core.model import Action, GuardDecision


@dataclass(frozen=True)
class Context:
    now: datetime
    policy: dict
    approved_by: str | None = None


def _is_human(author: str, policy: dict) -> bool:
    principals = policy.get("human_principals")
    if principals:  # a declared directory beats guessing from the name
        return author in principals
    return not re.search(policy["bot_author_pattern"], author)


def human_recency(a: Action, ctx: Context) -> GuardDecision | None:
    rev = a.target
    age_min = (ctx.now - rev.committed_at).total_seconds() / 60
    limit = ctx.policy["human_recency_minutes"]
    if _is_human(rev.author, ctx.policy) and age_min < limit:
        return GuardDecision(
            "HumanRecencyGuard", "refuse",
            f"{rev.author} changed {rev.object_name} {rev.field} {age_min:.0f} min ago "
            f"(< {limit} min); a human owns this outcome",
            {"author": rev.author, "age_min": round(age_min, 1), "commit": rev.commit_sha},
        )
    return None


def emergency(a: Action, ctx: Context) -> GuardDecision | None:
    rev = a.target
    pattern = ctx.policy["emergency_pattern"]
    if rev.is_emergency or re.search(pattern, rev.message):
        return GuardDecision(
            "EmergencyGuard", "refuse",
            f"commit {rev.commit_sha} matches the declared emergency pattern {pattern!r}: "
            "reverting a deliberate mitigation can make the outage worse",
            {"message": rev.message, "commit": rev.commit_sha},
        )
    return None


def approval(a: Action, ctx: Context) -> GuardDecision | None:
    safe = a.idempotency_class == "idempotent" and a.reversible
    if not safe and not ctx.approved_by:
        return GuardDecision("ApprovalGuard", "hold", "not idempotent and reversible: needs a human approval")
    return None


CHAIN = [human_recency, emergency, approval]


def run_chain(a: Action, ctx: Context, chain=CHAIN) -> tuple[bool, list[GuardDecision]]:
    """Returns (may_execute, decisions). Stops at the first hold/refuse; refusals mean 'propose only'."""
    decisions = []
    for guard in chain:
        d = guard(a, ctx)
        if d:
            decisions.append(d)
            return False, decisions
        decisions.append(GuardDecision(guard.__name__, "pass", "ok"))
    return True, decisions
