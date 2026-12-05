# TWOLEAF REST API

Every route is served twice by each API instance: at the root (`/incidents`) and under `/api` (`/api/incidents`), which is
the path the web UI and HAProxy (`http://localhost:8080/api`) use. FastAPI's interactive docs are at `/docs` on any
instance (for example http://localhost:8001/docs).

**Who is asking.** Every write takes `actor` (a name or e-mail) and `role` in the JSON body. Roles and their
permissions live in `config/policy.yaml`:

| Role | May |
|---|---|
| `sre-oncall` | confirm attribution, approve, execute, verify, close, set autonomy, change the SLO, kill switch |
| `service-owner` | confirm attribution, approve, verify |
| `viewer` | read only |
| `automation` (default when no role is sent) | request execution only, still bounded by the safety chain |

**Errors** use one shape, `{"error": CODE, "message": "...", "detail": {...}}`:

| Status | Code | When |
|---|---|---|
| 403 | `FORBIDDEN` | the role may not do this; `detail` names the roles that may |
| 404 | `NOT_FOUND` | unknown incident, action, job or history entity |
| 409 | `HUMAN_RECENT_CHANGE` | a human changed the target recently; names the author, the time and the state left in |
| 409 | `APPROVAL_REQUIRED` | the step waits for a named approval at this autonomy level |
| 409 | `INVALID_TRANSITION` | the lifecycle does not allow this from the current state |
| 409 | `NOT_VERIFIED` | closing before a verification is recorded |
| 409 | `ACTION_REFUSED` | a safety-chain guard refused the step, and says which and why |
| 422 | `VALIDATION_FAILED` | a required field is missing or has a value outside the allowed set |
| 503 | `FAIL_CLOSED` | the store or audit trail cannot take a write, so no remediation runs |
| 503 | `TELEMETRY_UNAVAILABLE` | every telemetry path is down |

## Incidents

| Method | Path | What it does | Body |
|---|---|---|---|
| GET | `/incidents` | Every incident as a summary; filter with `?severity=`, `?status=`, `?service=` | |
| GET | `/incidents/{incident_id}` | One incident: analysis, plan, actions, verification, effective autonomy and its event history | |
| POST | `/incidents/{incident_id}/attribution` | A human confirms (or rejects) the attributed cause | `actor`, `role`, `decision` |
| PATCH | `/incidents/{incident_id}` | Change severity or state by hand, with a reason | `actor`, `role`, `reason`, `severity` or `state` |
| POST | `/incidents/{incident_id}/plans` | Re-plan with operator edits; earlier approvals of the old plan no longer count | `actor`, `role` |
| POST | `/incidents/{incident_id}/approvals` | Approve or reject one step of the current plan | `actor`, `role`, `action_id`, `decision` |
| POST | `/incidents/{incident_id}/actions` | Request execution of a step: **202** queued for the worker, **200** when the same `idempotency_key` is replayed (nothing runs twice) | `actor`, `role`, `action_id`, `idempotency_key` |
| GET | `/incidents/{incident_id}/actions/{action_id}/preview` | Dry run: the step applied to a copy of the live state and measured on the stored traffic; nothing changes | |
| POST | `/incidents/{incident_id}/verification` | Record the verification outcome after the measured check | `actor`, `role`, `outcome` (`recovered` / `not_recovered`) |
| POST | `/incidents/{incident_id}/closure` | Close the incident; refused with `NOT_VERIFIED` until a verification is recorded | `actor`, `role` |
| GET | `/incidents/{incident_id}/git` | The incident's local Git repository: commits on every branch, newest first | |
| GET | `/incidents/{incident_id}/postmortem` | The blameless postmortem, written only from recorded events | |
| POST | `/incidents/{incident_id}/postmortem` | Commit the postmortem to Git as `postmortems/<INC>.md` (resolved or escalated incidents) | `actor`, `role` |
| POST | `/incidents/{incident_id}/agent` | Run the bounded agent again on this incident (`?adapter=fault` runs the LLM fault file) | |
| GET | `/incidents/{incident_id}/trajectory` | Every agent step with the guardrail that accepted or rejected it | |

## Telemetry and scenarios

| Method | Path | What it does | Body |
|---|---|---|---|
| GET | `/scenarios` | Every fixture that can be replayed, by set, with the statement's titles | |
| POST | `/replay/{scenario}` | Store a fixture as observations; the worker analyses it. `?reading=corrected` (default), `part1`, `variants`, `advanced`, `advanced-variants`; `&agent=fault` runs the LLM fault file | |
| POST | `/observations` | Upload a telemetry file in the statement's format (**202**, returns a job id); `?key=` names it | the telemetry file |
| GET | `/observations` | The stored observation keys, or one stored file with `?key=` (`&limit=` caps rows) | |
| GET | `/jobs/{job_id}` | Where a queued job is: pending, claimed, done or failed; a finished analysis names its incident | |
| GET | `/services` | The services seen in stored telemetry and whether each sits on the edge path | |
| GET | `/revisions` | Every recorded change (Git, GitOps, k8s audit, flags), filtered by `?path=` | |
| GET | `/history/{entity_id}` | The append-only event history of an incident, action or other entity | |

## Policy and controls

| Method | Path | What it does | Body |
|---|---|---|---|
| GET | `/slo` | The objective, window, exclusions and page ladder in force | |
| PUT | `/slo` | Change the objective (or an exclusion) and recompute every stored incident from stored data | `actor`, `role`, `objective` (0.5–1) and/or `exclusions` (`[{id, enabled}]`) |
| POST | `/autonomy` | Set the platform autonomy, or one incident's with `incident` | `actor`, `role`, `level` (`L0`–`L3`) |
| POST | `/killswitch` | Stop everything: every incident drops to L0 and nothing runs | `actor`, `role` |
| POST | `/chaos` | Fault injection for the demo: take telemetry paths down live | `actor`, `role`, `telemetry_down` (`database`, `file`) |
| GET | `/ai/status` | Each AI backend's circuit state and failures, which backend answered last, and any disabled backend | |

## Operations

| Method | Path | What it does |
|---|---|---|
| GET | `/healthz` | Liveness: the process answers, with its instance name |
| GET | `/readyz` | Readiness for HAProxy: depends only on the shared store; a stale worker is a warning, not a failure |
| GET | `/status` | Mode (normal or read-only), telemetry paths, queue, worker heartbeats, kill switch, autonomy, AI status |
| GET | `/dashboard` | Everything the live dashboard shows in one read: per service, then the platform itself |
| GET | `/alerts` | The three alert rules, their current state, and the last 50 fire / pending / clear events |
| GET | `/metrics` | Prometheus text format: request counts by route and code, latency quantiles |

## A full run with curl

```bash
API=http://localhost:8080/api
curl -s -X POST "$API/replay/A"                                   # returns a job id; the worker analyses it
curl -s "$API/incidents" | jq '.incidents[0] | {id, state, severity}'
INC=INC-0001
curl -s "$API/incidents/$INC" | jq '.plan[] | {id, kind, target}'
curl -s -X POST "$API/incidents/$INC/approvals" -H 'content-type: application/json' \
  -d '{"actor":"nadia@kolapata.example","role":"sre-oncall","action_id":"ACT-1","decision":"approve"}'
curl -s -X POST "$API/incidents/$INC/actions" -H 'content-type: application/json' \
  -d '{"actor":"nadia@kolapata.example","role":"sre-oncall","action_id":"ACT-1","idempotency_key":"demo-1"}'
curl -s -X POST "$API/incidents/$INC/verification" -H 'content-type: application/json' \
  -d '{"actor":"nadia@kolapata.example","role":"sre-oncall","outcome":"recovered"}'
curl -s -X POST "$API/incidents/$INC/closure" -H 'content-type: application/json' \
  -d '{"actor":"nadia@kolapata.example","role":"sre-oncall"}'
```

`tests/test_api_docs.py` fails when a route is added to `twoleaf/app/api.py` without a line in this file.
