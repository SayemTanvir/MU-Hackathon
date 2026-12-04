"""R1: honest SLI, named exclusions, multi-window burn rates. Pure stdlib.

Every exclusion is a named rule that reports what it removed, so the UI can say
"removed 4,080 requests: canary route" instead of silently filtering.
"""

from collections.abc import Callable, Iterable
from dataclasses import dataclass
from datetime import timedelta

from twoleaf.core.model import RequestObs

EXCLUSIONS: dict[str, tuple[str, Callable[[RequestObs], bool]]] = {  # ids follow statement §13
    "canary-route": ("canary route (rollout traffic, judged separately)", lambda r: r.is_canary),
    "mesh-local-rate-limit": ("shed by the mesh rate limiter before the app saw it", lambda r: r.mesh_rejected),
    "retried-attempt": ("retry attempt, not a new user request", lambda r: r.attempt_number > 1),
}


@dataclass(frozen=True)
class SliResult:
    total_raw: int
    errors_raw: int
    removed: dict[str, int]  # exclusion name -> requests removed (first matching rule wins)
    total: int
    errors: int

    @property
    def raw_rate(self) -> float:
        return self.errors_raw / self.total_raw if self.total_raw else 0.0

    @property
    def rate(self) -> float:
        return self.errors / self.total if self.total else 0.0


def is_error(r: RequestObs) -> bool:
    return r.outcome != "success"


def compute_sli(obs: Iterable[RequestObs], exclusions: list[str]) -> SliResult:
    obs = list(obs)
    removed = {name: 0 for name in exclusions}
    kept = []
    for r in obs:
        hit = next((n for n in exclusions if EXCLUSIONS[n][1](r)), None)
        if hit:
            removed[hit] += 1
        else:
            kept.append(r)
    return SliResult(
        total_raw=len(obs),
        errors_raw=sum(map(is_error, obs)),
        removed=removed,
        total=len(kept),
        errors=sum(map(is_error, kept)),
    )


@dataclass(frozen=True)
class TierResult:
    tier: int
    threshold: float
    action: str
    burn_short: float
    burn_long: float
    fires: bool
    minutes_to_fire: float | None  # if the current rate holds; None = will not fire / already fired
    note: str


def burn_ladder(
    obs: list[RequestObs], exclusions: list[str], objective: float, ladder: list[dict], assumption: str
) -> list[TierResult]:
    """Burn rate per tier on both windows. Windows longer than the data are filled per `assumption`."""
    if not obs:
        return []
    start = min(r.timestamp for r in obs)
    end = max(r.timestamp for r in obs) + timedelta(seconds=1)
    held_min = (end - start).total_seconds() / 60
    budget = 1 - objective
    whole = compute_sli(obs, exclusions)
    req_per_min = whole.total / held_min
    err_per_min = whole.errors / held_min

    def burn(window_min: float) -> tuple[float, str]:
        if window_min <= held_min:
            cut = end - timedelta(minutes=window_min)
            s = compute_sli([r for r in obs if r.timestamp >= cut], exclusions)
            return s.rate / budget, "measured"
        if assumption == "data_only":
            return whole.rate / budget, f"window {window_min:g} min > data {held_min:g} min: data treated as whole window"
        unseen = req_per_min * (window_min - held_min)
        return whole.errors / (whole.total + unseen) / budget, (
            f"window {window_min:g} min > data {held_min:g} min: unseen {window_min - held_min:g} min assumed healthy"
        )

    out = []
    for t in ladder:
        bs, ns = burn(t["short_min"])
        bl, nl = burn(t["long_min"])
        fires = bs >= t["burn"] and bl >= t["burn"]
        eta = None
        if not fires and bs >= t["burn"] and assumption == "clean_prior" and t["long_min"] > held_min and err_per_min:
            long_total = req_per_min * t["long_min"]
            need = t["burn"] * budget * long_total - whole.errors
            mins = need / err_per_min
            eta = mins if held_min + mins <= t["long_min"] else None
        note = "; ".join(sorted({ns, nl} - {"measured"})) or "both windows measured"
        out.append(TierResult(t["tier"], t["burn"], t["action"], bs, bl, fires, eta, note))
    return out
