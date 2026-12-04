"""Incident lifecycle (statement §9) as an explicit State machine. Pure stdlib.

Only the listed transitions exist. A request for any other one raises InvalidTransition carrying the current
state, so the API can answer 409 with the prior state kept. RESOLVED is reachable only from VERIFYING.
"""

DETECTED, ATTRIBUTING, ATTRIBUTED, NEEDS_REVIEW = "DETECTED", "ATTRIBUTING", "ATTRIBUTED", "NEEDS_REVIEW"
PLANNING, AWAITING_APPROVAL, EXECUTING, VERIFYING, RESOLVED, ESCALATED = (
    "PLANNING", "AWAITING_APPROVAL", "EXECUTING", "VERIFYING", "RESOLVED", "ESCALATED")

TRANSITIONS: dict[str, set[str]] = {
    DETECTED: {ATTRIBUTING},
    ATTRIBUTING: {ATTRIBUTED, NEEDS_REVIEW},  # thin evidence asks a human; UNATTRIBUTED is a severity, not a state
    NEEDS_REVIEW: {ATTRIBUTING},  # only when a reviewer supplies input
    ATTRIBUTED: {PLANNING, NEEDS_REVIEW},
    PLANNING: {AWAITING_APPROVAL, EXECUTING, ESCALATED, NEEDS_REVIEW},
    AWAITING_APPROVAL: {EXECUTING, PLANNING, ESCALATED, NEEDS_REVIEW},  # a rejection goes to review
    EXECUTING: {VERIFYING, ESCALATED},
    VERIFYING: {RESOLVED, PLANNING, ESCALATED},
    ESCALATED: {PLANNING},
    RESOLVED: set(),
}
STATES = list(TRANSITIONS)


class InvalidTransition(Exception):
    def __init__(self, current: str, wanted: str):
        allowed = ", ".join(sorted(TRANSITIONS.get(current, ()))) or "none (terminal)"
        super().__init__(f"cannot move from {current} to {wanted}; allowed from {current}: {allowed}")
        self.current, self.wanted = current, wanted


def check(current: str, wanted: str) -> None:
    if wanted not in TRANSITIONS.get(current, set()):
        raise InvalidTransition(current, wanted)


def path(current: str, target: str) -> list[str]:
    """Shortest legal path (used by the worker to walk DETECTED -> PLANNING); [] if unreachable."""
    frontier, seen = [[current]], {current}
    while frontier:
        p = frontier.pop(0)
        if p[-1] == target:
            return p[1:]
        for nxt in sorted(TRANSITIONS[p[-1]]):
            if nxt not in seen:
                seen.add(nxt)
                frontier.append([*p, nxt])
    return []
