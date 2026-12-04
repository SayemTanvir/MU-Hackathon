---
name: twoleaf-verify-all-cases
description: Replay and verify every scenario dynamically exposed by GET /api/scenarios end-to-end (replay -> job progress -> approve -> execute -> Git commit/PR -> verify -> confirm -> close -> postmortem in Git). Use before releases or demos to prove zero regressions across Part I, Part II, and variants.
---

# TWOLEAF Verify All Cases Skill

Use `scripts/run_all_cases.py` to exercise every scenario served by a running TWOLEAF API end-to-end without hard-coding scenario names.

## What It Verifies
1. Queries `GET /scenarios` (never hard-codes scenario letters or variant names).
2. Replays each scenario via `POST /replay/{scenario}?reading={reading}` and polls `GET /jobs/{id}` until the worker finishes all analysis stages.
3. For incidents in `AWAITING_APPROVAL`, selects the primary actionable step (skipping live patches refused by `SelfHealOwnershipGuard` when a Git revert PR step follows), approves as `sre-oncall`, executes with a deterministic idempotency key, and waits for worker verification.
4. If `verification.symptom_resolved` is `True`, confirms recovery (`POST /verification`) and closes (`POST /closure`); if symptoms persist (e.g. metastable or amplifier cases), verifies the incident escalates or records `not_recovered` without looping.
5. For `RESOLVED` or `ESCALATED` incidents, publishes the deterministic postmortem to Git (`POST /postmortem`) and checks `GET /git` for the resulting commit/PR history.
6. Prints a summary table (`set · scenario · incident · state · git · verdict`) and exits non-zero on any unexpected HTTP or worker failure.

## Usage
Against a test or local stack (defaults to `http://127.0.0.1:8019/api`):
```bash
# Run all fixture sets against an API instance
uv run python scripts/run_all_cases.py --api http://127.0.0.1:8019/api

# Run a single fixture set quickly
uv run python scripts/run_all_cases.py --api http://127.0.0.1:8019/api --reading corrected
```

## Automated Test
```bash
uv run pytest tests/test_run_all_cases.py -q
```
