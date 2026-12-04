"""Domain records (statement §10 field names). Pure stdlib."""

from dataclasses import dataclass, field
from datetime import datetime
from typing import Literal


@dataclass(frozen=True)
class RequestObs:
    id: str
    timestamp: datetime
    route: str
    service: str
    outcome: str
    attempt_number: int
    is_canary: bool
    mesh_rejected: bool
    latency_ms: int


@dataclass(frozen=True)
class ConfigRevision:
    id: str
    repository: str
    path: str
    object_kind: str
    object_name: str
    field: str
    previous_value: str
    current_value: str
    commit_sha: str
    author: str
    committed_at: datetime
    message: str
    is_emergency: bool = False
    merged_at: datetime | None = None
    synced_at: datetime | None = None

    @property
    def object(self) -> str:
        return f"{self.object_kind}/{self.object_name}"


@dataclass(frozen=True)
class Action:
    id: str
    kind: str  # a recovery-ladder action: retry_with_backoff, refresh, roll_back, open_revert_pr, escalate ...
    target: ConfigRevision | None = None
    idempotency_key: str = ""
    idempotency_class: Literal["idempotent", "non-idempotent", "irreversible"] = "idempotent"
    reversible: bool = True
    blast_radius: str = "object"  # replica | route | object | service | platform
    params: dict = field(default_factory=dict)


@dataclass(frozen=True)
class GuardDecision:
    guard: str
    verdict: Literal["pass", "hold", "refuse"]
    reason: str
    evidence: dict = field(default_factory=dict)
