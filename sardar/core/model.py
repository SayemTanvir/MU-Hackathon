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


@dataclass(frozen=True)
class Action:
    id: str
    kind: str  # e.g. "rollback_revision"
    target: ConfigRevision
    idempotency_class: Literal["idempotent", "non-idempotent", "irreversible"] = "idempotent"
    reversible: bool = True


@dataclass(frozen=True)
class GuardDecision:
    guard: str
    verdict: Literal["pass", "hold", "refuse"]
    reason: str
    evidence: dict = field(default_factory=dict)
