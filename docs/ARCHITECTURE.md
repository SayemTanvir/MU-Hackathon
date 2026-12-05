# TWOLEAF architecture

## C4 level 1: context

```mermaid
flowchart LR
  oncall["On-call engineer<br/>(sre-oncall, service-owner, viewer)"]
  agent["Automation / scripts<br/>(role: automation)"]
  tw["TWOLEAF<br/>SLO-aware incident commander"]
  tel["Mesh telemetry<br/>(statement fixtures or uploaded files:<br/>requests, metrics, logs, spans, config revisions)"]
  lm["TWOLEAF-LM<br/>(our LoRA served by vLLM)"]
  analyst_api["API"]
  ollama["Ollama on the laptop<br/>(offline fallback)"]
  mesh["Mesh (simulated live copy:<br/>apply + replayed-traffic verify)"]
  git["Git remediation<br/>(real local repos: rollback commits,<br/>revert PR branch → CI check → merge)"]
  obs["Prometheus / Grafana<br/>(scrape /metrics)"]

  oncall -- "UI + REST: approve, execute, verify, close" --> tw
  agent -- "REST: request execution" --> tw
  tel -- "replay / upload" --> tw
  tw -- "read log lines, commits" --> lm
  tw -- "incident analysis, next action" --> analyst_api
  tw -. "when the GPU is unreachable" .-> ollama
  tw -- "apply / verify (simulated)" --> mesh
  tw -- "commit / PR + CI + merge (real Git)" --> git
  obs -- "scrape" --> tw
```

## C4 level 2: containers

```mermaid
flowchart TB
  ui["Web UI<br/>React + Vite (served by the API)"]
  lb["HAProxy :8080<br/>active /readyz checks, retries + redispatch"]
  api1["API instance 1 :8001<br/>FastAPI"]
  api2["API instance 2 :8002<br/>FastAPI"]
  worker["Worker (one)<br/>claims outbox jobs: analyze, execute, verify<br/>heartbeat thread"]
  db[("SQLite (WAL) var/twoleaf.db<br/>events · incident projection · outbox<br/>idempotency keys · settings · observations")]
  ai["Reasoning chain<br/>TWOLEAF-LM → Ollama → rules<br/>API → base → rules"]
  prom["Prometheus · Grafana · Loki · Tempo · OTel Collector<br/>(Docker)"]

  ui --> lb --> api1 & api2
  api1 & api2 -- "commands + events in one transaction<br/>(job written to the outbox)" --> db
  worker -- "claim / finish jobs, write events" --> db
  worker --> ai
  prom -- "GET /metrics" --> api1 & api2
```

Inside every process the code is hexagonal:

```
twoleaf/core      stdlib only (tests/test_architecture.py fails the build otherwise)
  sli.py            SLI with exclusions, multi-window burn ladder (both readings)
  analysis.py       observe → correlate → attribute → blast/severity → plan
  safety_chain.py   eight guards, Chain of Responsibility
  lifecycle.py      state machine (statement §9)
  agent.py          bounded agent loop + five guardrails
  service.py        IncidentService: the driving port used by the API and the worker
  ports.py          Clock, Telemetry, Reasoning, Remediation, AuditStore
twoleaf/adapters  fixtures/loader (Telemetry) · store/sqlite (AuditStore) · reasoning/chain (Reasoning)
                  · remediation/git (Remediation: real local Git commits and revert PRs,
                    on top of remediation/simulated, which still applies and verifies on the mesh)
twoleaf/app       config (composition root) · api (FastAPI) · worker
```

## Architecture decisions

### ADR-001 · A modular monolith with ports and adapters, not microservices

**Context.** The statement asks for R1–R6 with two API instances, one worker and no required broker or orchestrator.
The judges' check is behaviour (lifecycle, guards, idempotency), not service count.
**Decision.** One Python package with a stdlib-only core and adapters behind ports. Two identical API processes and one
worker share a SQLite database in WAL mode.
**Consequences.** One codebase to test (one pytest suite, including an architecture test). Any instance serves any request
because state, outbox and idempotency keys live in the shared store. Swapping an adapter is configuration
(`config/agent.yaml`, `TWOLEAF_DISABLE_BACKENDS`). SQLite allows one writer at a time; a bigger deployment would use Postgres
behind the same AuditStore port.

### ADR-002 · Remediation never fights the GitOps controller

**Context.** In scenario G, Argo CD self-heals `infra/mesh` and reverts any out-of-band edit within 30 s. A live
`kubectl patch` would be undone, then retried: a controller fight that keeps the outage going.
**Decision.** The `SelfHealOwnershipGuard` refuses a live roll_back or patch on any object whose repository path a
self-healing controller owns. The plan then offers a field-level **revert pull request** in Git (`open_revert_pr`), held
for approval at L2, and the `SyncWindowGuard` holds it while a deny sync window is active. The analysis flags an observed
fight (`controller_fight`) and escalates with the evidence.
**Consequences.** The fix goes through the same path every human change takes, so the controller converges on the good
value instead of fighting it. The cost is latency (merge + sync), which is the right trade for a payment platform.

### ADR-003 · Guardrails are code outside the model

**Context.** A model can return malformed JSON, invent evidence IDs, call a tool it should not, raise its own autonomy,
or loop. Prompt instructions cannot prevent any of that.
**Decision.** The model only proposes. `twoleaf/core/agent.py` checks every output, in order: **output** (valid JSON,
required fields, every cited evidence ID exists in the store, no numeric probability), **tool** (allowlist from
`config/agent.yaml`), **policy** (it cannot set autonomy, approvals or overrides), **budget** (steps, wall clock,
identical plans; a breach stops the loop and escalates), **input** (instructions found in logs or commits are flagged as
evidence, never obeyed). The task readers have their own checks (`tasks.py`). Even an accepted proposal does not act: the
plan comes from the recovery ladder and every step passes the safety chain.
**Consequences.** `fixtures/agentic/llm-faults.json` is rejected step by step with the named guardrail
(`tests/test_core.py`, `tests/test_api.py`). A compromised or wrong model can, at worst, be ignored.

### ADR-004 · A small fine-tuned model for reading, a large hosted model for analysis, rules underneath

**Context.** Reading thousands of proxy log lines must be fast, cheap and private; explaining an incident benefits from a
stronger model. The base 9B model misread `UO` as a timeout before training.
**Decision.** TWOLEAF-LM (Qwen3.5-9B + QLoRA, trained on our own synthetic data) reads log lines and commits. The API
provides incident analysis and proposes the next action. Each task has an ordered chain with circuit breakers and a
deterministic rules floor; every answer says which backend produced it and why others were skipped.
**Consequences.** On held-out phrasings TWOLEAF-LM reads 97.0% of log lines correctly against 88.4% for the base model and
49.2% for the rules (MODEL_CARD.md). If the GPU or the API is down, TWOLEAF still works and says it is degraded.

### ADR-005 · Event sourcing, a transactional outbox and idempotency keys

**Context.** The statement requires an audit trail, replay suppression ("a replay returns the original outcome and does
not apply the side effect twice"), and no lost actions when a process dies mid-incident.
**Decision.** Every state change is an append-only event; the incident document is a projection updated in the same
transaction. Remediation never runs in a request: the API writes an `execute` job to the outbox in the same transaction
as the `action_queued` event and the state change, and the worker applies it. Idempotency keys are stored with the
outcome and checked before authorisation and state (statement §12 order). A job claimed by a worker that died is
handed out again after 60 s; the idempotency key stops a double apply.
**Consequences.** `GET /history/{id}` is the full decision record. A replayed key returns 200 with the original outcome
and an `action_replayed` event. Verification and closure are separate events, so "closed without verification" is
impossible.
