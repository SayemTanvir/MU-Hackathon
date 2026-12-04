"""Domain errors with the statement §12 shape: {"error": CODE, "message": ..., "detail": ...}. Pure stdlib.

The three 409s are different failures with different codes: APPROVAL_REQUIRED, INVALID_TRANSITION and
HUMAN_RECENT_CHANGE (plus NOT_VERIFIED for closure).
"""


class DomainError(Exception):
    status = 400
    code = "BAD_REQUEST"

    def __init__(self, message: str, detail: dict | str | None = None):
        super().__init__(message)
        self.message, self.detail = message, detail or {}

    def body(self) -> dict:
        return {"error": self.code, "message": self.message, "detail": self.detail}


class Invalid(DomainError):
    status, code = 422, "VALIDATION_FAILED"


class NotFound(DomainError):
    status, code = 404, "NOT_FOUND"


class Forbidden(DomainError):
    status, code = 403, "FORBIDDEN"


class ApprovalRequired(DomainError):
    status, code = 409, "APPROVAL_REQUIRED"


class InvalidTransitionError(DomainError):
    status, code = 409, "INVALID_TRANSITION"


class HumanRecentChange(DomainError):
    status, code = 409, "HUMAN_RECENT_CHANGE"


class NotVerified(DomainError):
    status, code = 409, "NOT_VERIFIED"


class Refused(DomainError):
    status, code = 409, "ACTION_REFUSED"


class Unavailable(DomainError):
    status, code = 503, "DEPENDENCY_UNAVAILABLE"


class FailClosed(DomainError):
    """The state store or audit trail cannot be written: remediation is refused, analysis stays readable."""
    status, code = 503, "FAIL_CLOSED"


class TelemetryUnavailable(DomainError):
    """Every telemetry path failed: no analysis and no remediation on a guess."""
    status, code = 503, "TELEMETRY_UNAVAILABLE"
