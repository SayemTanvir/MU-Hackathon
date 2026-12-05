<div align="center">

<img src="docs/assets/hero.svg" alt="TWOLEAF: the incident commander that knows when not to act. Measures what users feel, finds the change that broke it, plans the least invasive fix. The model proposes, code decides." width="100%">

<p>
<a href="https://github.com/SayemTanvir/MU-Hackathon/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/SayemTanvir/MU-Hackathon/actions/workflows/ci.yml/badge.svg"></a>
<img alt="Python 3.12" src="https://img.shields.io/badge/Python-3.12-3776AB?style=flat-square&logo=python&logoColor=white">
<img alt="FastAPI" src="https://img.shields.io/badge/FastAPI-hexagonal_core-009688?style=flat-square&logo=fastapi&logoColor=white">
<img alt="React 19" src="https://img.shields.io/badge/React-19-149ECA?style=flat-square&logo=react&logoColor=white">
<img alt="Tailwind CSS 4" src="https://img.shields.io/badge/Tailwind_CSS-4-06B6D4?style=flat-square&logo=tailwindcss&logoColor=white">
<img alt="SQLite WAL" src="https://img.shields.io/badge/SQLite-WAL_·_outbox-003B57?style=flat-square&logo=sqlite&logoColor=white">
<img alt="HAProxy" src="https://img.shields.io/badge/HAProxy-2_instances_+_worker-245A4A?style=flat-square">
<img alt="TWOLEAF-LM" src="https://img.shields.io/badge/TWOLEAF--LM-Qwen3.5--9B_+_LoRA-38724f?style=flat-square">
<img alt="vLLM" src="https://img.shields.io/badge/served_by-vLLM-5a9671?style=flat-square">
</p>

<p>
<a href="#see-it-run"><b>See it run</b></a> ·
<a href="#how-an-incident-flows"><b>How it works</b></a> ·
<a href="#architecture"><b>Architecture</b></a> ·
<a href="#the-ai-and-its-guardrails"><b>AI and guardrails</b></a> ·
<a href="#run-it"><b>Run it</b></a> ·
<a href="docs/API.md"><b>API reference</b></a> ·
<a href="#demo-script-8-minutes"><b>Demo script</b></a>
</p>

</div>

> [!NOTE]
> **Two leaves and a bud.** A tea plucker picks only what is ready and leaves the rest. TWOLEAF does the same with
> production changes: it measures what users actually feel, finds the change that broke it, plans the least invasive fix,
> and lets a chain of code guards decide whether that fix may run. **The model only proposes.**
> Our build of the CHA-BAGAN OPS AI challenge, MU AI Builders Hackathon 2026.

<table>
<tr>
<td align="center" width="25%"><h3>38</h3><sub>scenarios replayed end to end, from first alert to postmortem in Git</sub></td>
<td align="center" width="25%"><h3>8</h3><sub>safety guards in code between a proposed fix and the mesh</sub></td>
<td align="center" width="25%"><h3>95.6%</h3><sub>log lines read correctly by TWOLEAF-LM on a hand-written held-out set</sub></td>
<td align="center" width="25%"><h3>0</h3><sub>numeric probabilities: confidence is high, medium, low or insufficient</sub></td>
</tr>
</table>

## See it run

<p align="center">
<img src="docs/assets/demo.gif" alt="Screen recording: the landing page, Garden health, incident INC-0001, then the evidence graph lighting up one chain of proof per hover and opening the culprit commit's stored record" width="100%">
</p>

<p align="center"><sub>Landing page → Garden health → incident INC-0001 → the <b>evidence graph</b>: hover a node and its chain of proof lights up, click it and the stored record opens.</sub></p>

## How an incident flows

<p align="center">
<img src="docs/assets/flow.svg" alt="Nine stages: observe, correlate, attribute, blast radius, plan, safety chain, approve, execute, verify" width="100%">
</p>

1. **Observe.** The user-visible indicator is computed at the edge, with exclusions that report what they removed, and a
   multi-window burn ladder in both readings of a short window.
2. **Correlate and attribute.** Envoy response flags point to the fields that can cause them; the change that moved that
   field in the right direction is the cause. Ruled-out changes stay on record with the reason.
3. **Plan.** The recovery ladder offers the least invasive step first: flag flip, rollback, revert PR, shed load, escalate.
4. **Safety chain.** Eight guards run in order: human recency → emergency → GitOps self-heal → sync window → idempotency →
   blast radius → autonomy → approval. Any guard can hold or refuse the step, and says why.
5. **Execute and verify.** The fix is a real Git commit or a revert PR with a CI check and a merge. Verification replays
   the traffic and records two separate facts: *cause removed* and *users recovered*. An incident closes only after both.

## Architecture

<p align="center">
<img src="docs/assets/architecture.svg" alt="Animated architecture: console, automation and telemetry reach HAProxy, which balances two FastAPI instances; they commit commands, events and outbox jobs to SQLite in one transaction; a worker claims jobs, consults the reasoning chain, passes the safety chain, then commits the fix in Git and verifies it on the simulated mesh" width="100%">
</p>

A hexagonal modular monolith. `twoleaf/core` holds the SLO arithmetic, attribution, safety chain, agent guardrails,
lifecycle and the `IncidentService`, and imports nothing but the standard library (`tests/test_architecture.py` fails
the build otherwise). Adapters implement the ports; `twoleaf/app` wires them into FastAPI and the worker.
The full write-up is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

### C4 level 1: context

```mermaid
flowchart LR
  oncall["On-call engineer<br/>(sre-oncall, service-owner, viewer)"]:::person
  agent["Automation / scripts<br/>(role: automation)"]:::person
  tw["TWOLEAF<br/>SLO-aware incident commander"]:::core
  tel["Mesh telemetry<br/>(statement fixtures or uploaded files:<br/>requests, metrics, logs, spans, config revisions)"]:::ext
  lm["TWOLEAF-LM<br/>(our LoRA served by vLLM)"]:::ai
  analyst_api["Analysis API"]:::ai
  ollama["Ollama on the laptop<br/>(offline fallback)"]:::ai
  mesh["Mesh (simulated live copy:<br/>apply + replayed-traffic verify)"]:::ext
  git["Git remediation<br/>(real local repos: rollback commits,<br/>revert PR branch → CI check → merge)"]:::ext
  obs["Prometheus / Grafana<br/>(scrape /metrics)"]:::ext

  oncall -- "UI + REST: approve, execute, verify, close" --> tw
  agent -- "REST: request execution" --> tw
  tel -- "replay / upload" --> tw
  tw -- "read log lines, commits" --> lm
  tw -- "incident analysis, next action" --> analyst_api
  tw -. "when the GPU is unreachable" .-> ollama
  tw -- "apply / verify (simulated)" --> mesh
  tw -- "commit / PR + CI + merge (real Git)" --> git
  obs -- "scrape" --> tw

  classDef core fill:#2f6345,stroke:#7db08f,stroke-width:2px,color:#ffffff
  classDef person fill:#dbe6ec,stroke:#3e6682,color:#1f2a24
  classDef ai fill:#f2ddd6,stroke:#b96553,color:#1f2a24
  classDef ext fill:#edf0ea,stroke:#939d96,color:#1f2a24
```

### C4 level 2: containers

```mermaid
flowchart TB
  ui["Web UI<br/>React + Vite (served by the API)"]:::edge
  lb["HAProxy :8080<br/>active /readyz checks, retries + redispatch"]:::edge
  api1["API instance 1 :8001<br/>FastAPI"]:::app
  api2["API instance 2 :8002<br/>FastAPI"]:::app
  worker["Worker (one)<br/>claims outbox jobs: analyze, execute, verify<br/>heartbeat thread"]:::app
  db[("SQLite (WAL) var/twoleaf.db<br/>events · incident projection · outbox<br/>idempotency keys · settings · observations")]:::data
  ai["Reasoning chain<br/>TWOLEAF-LM → Ollama → rules<br/>API → base → rules"]:::ai
  prom["Prometheus · Grafana · Loki · Tempo · OTel Collector<br/>(Docker)"]:::ext

  ui --> lb --> api1 & api2
  api1 & api2 -- "commands + events in one transaction<br/>(job written to the outbox)" --> db
  worker -- "claim / finish jobs, write events" --> db
  worker --> ai
  prom -- "GET /metrics" --> api1 & api2

  classDef edge fill:#dbe6ec,stroke:#3e6682,color:#1f2a24
  classDef app fill:#2f6345,stroke:#7db08f,stroke-width:2px,color:#ffffff
  classDef data fill:#f3e7c9,stroke:#bb8b3a,color:#1f2a24
  classDef ai fill:#f2ddd6,stroke:#b96553,color:#1f2a24
  classDef ext fill:#edf0ea,stroke:#939d96,color:#1f2a24
```

### Inside every process: ports and adapters

```text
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

### Architecture decisions

| ADR | Decision | Why it matters |
|---|---|---|
| [001](docs/ARCHITECTURE.md#adr-001--a-modular-monolith-with-ports-and-adapters-not-microservices) | A modular monolith with ports and adapters, not microservices | One codebase and one test suite; any instance serves any request because state lives in the shared store |
| [002](docs/ARCHITECTURE.md#adr-002--remediation-never-fights-the-gitops-controller) | Remediation never fights the GitOps controller | A self-healed path gets a revert PR, never a live patch that Argo CD would undo |
| [003](docs/ARCHITECTURE.md#adr-003--guardrails-are-code-outside-the-model) | Guardrails are code outside the model | A wrong or compromised model can, at worst, be ignored |
| [004](docs/ARCHITECTURE.md#adr-004--a-small-fine-tuned-model-for-reading-a-large-hosted-model-for-analysis-rules-underneath) | A small fine-tuned model for reading, a large hosted model for analysis, rules underneath | Fast, private log reading; every answer says which backend produced it |
| [005](docs/ARCHITECTURE.md#adr-005--event-sourcing-a-transactional-outbox-and-idempotency-keys) | Event sourcing, a transactional outbox and idempotency keys | A replayed key returns the original outcome; "closed without verification" is impossible |

<details>
<summary><b>Read the five ADRs in full</b></summary>

#### ADR-001 · A modular monolith with ports and adapters, not microservices

**Context.** The statement asks for R1–R6 with two API instances, one worker and no required broker or orchestrator.
The judges' check is behaviour (lifecycle, guards, idempotency), not service count.
**Decision.** One Python package with a stdlib-only core and adapters behind ports. Two identical API processes and one
worker share a SQLite database in WAL mode.
**Consequences.** One codebase to test (one pytest suite, including an architecture test). Any instance serves any request
because state, outbox and idempotency keys live in the shared store. Swapping an adapter is configuration
(`config/agent.yaml`, `TWOLEAF_DISABLE_BACKENDS`). SQLite allows one writer at a time; a bigger deployment would use Postgres
behind the same AuditStore port.

#### ADR-002 · Remediation never fights the GitOps controller

**Context.** In scenario G, Argo CD self-heals `infra/mesh` and reverts any out-of-band edit within 30 s. A live
`kubectl patch` would be undone, then retried: a controller fight that keeps the outage going.
**Decision.** The `SelfHealOwnershipGuard` refuses a live roll_back or patch on any object whose repository path a
self-healing controller owns. The plan then offers a field-level **revert pull request** in Git (`open_revert_pr`), held
for approval at L2, and the `SyncWindowGuard` holds it while a deny sync window is active. The analysis flags an observed
fight (`controller_fight`) and escalates with the evidence.
**Consequences.** The fix goes through the same path every human change takes, so the controller converges on the good
value instead of fighting it. The cost is latency (merge + sync), which is the right trade for a payment platform.

#### ADR-003 · Guardrails are code outside the model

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

#### ADR-004 · A small fine-tuned model for reading, a large hosted model for analysis, rules underneath

**Context.** Reading thousands of proxy log lines must be fast, cheap and private; explaining an incident benefits from a
stronger model. The base 9B model misread `UO` as a timeout before training.
**Decision.** TWOLEAF-LM (Qwen3.5-9B + QLoRA, trained on our own synthetic data) reads log lines and commits. The API
provides incident analysis and proposes the next action. Each task has an ordered chain with circuit breakers and a
deterministic rules floor; every answer says which backend produced it and why others were skipped.
**Consequences.** On held-out phrasings TWOLEAF-LM reads 97.0% of log lines correctly against 88.4% for the base model and
49.2% for the rules (MODEL_CARD.md). If the GPU or the API is down, TWOLEAF still works and says it is degraded.

#### ADR-005 · Event sourcing, a transactional outbox and idempotency keys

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

</details>

## What it covers

| | Requirement | Where it lives |
|---|---|---|
| R1 | User-visible indicator at the edge, with exclusions that report what they removed; multi-window burn ladder in both readings of a short window | `twoleaf/core/sli.py`, `analysis.observe` |
| R2 | Attribution by failure mechanism (Envoy response flag → fields that can cause it → direction → target), with ruled-out changes and categorical confidence | `analysis.attribute`, `config/mechanisms.yaml` |
| R3 | Blast radius and severity | `analysis.blast_and_severity` |
| R4 | Recovery ladder, least invasive first; the eight-guard safety chain | `analysis.plan`, `twoleaf/core/safety_chain.py` |
| R5 | Lifecycle state machine, approvals, idempotent execution with replay suppression, the three distinct 409s | `twoleaf/core/lifecycle.py`, `service.py`, `errors.py` |
| R6 | Verification from measured traffic (cause removed vs symptom resolved), closure only after a recorded verification, budget consumed | `service.run_verification`, `adapters/remediation/simulated.py` |
| R15/R16 | Bounded agent with five code guardrails (output, tool, policy, budget, input); the fault file is rejected step by step | `twoleaf/core/agent.py` |
| R17 | Two API instances behind HAProxy with `/readyz` checks, one worker, shared SQLite (WAL), transactional outbox | `scripts/run.sh`, `infra/` |
| Part II | 72 h of 1-minute counters (scenarios I–Q + 10 variants): counter resets and scrape gaps, 4-tier burn, latency SLI from histograms, per-merchant SLI, low-traffic guard, flags × reporter discriminator, four change sources (Git, GitOps, k8s audit, flags), metastable "cause removed, symptom persists" → held `shed_load` | `twoleaf/core/series.py` |
| 14A | Rolling release and rollback of TWOLEAF itself, one instance at a time behind HAProxy, measured with a probe through the balancer; every run is recorded in `docs/evidence/` | `scripts/rolling_release.py` |
| 14B | Live dashboard data in one read (`GET /dashboard`) and three alerts with condition, window and recovery; every fire, pending and clear is recorded (`GET /alerts`) | `twoleaf/app/api.py`, `worker.py` |
| 14C | Fail-closed: no remediation unless the store and audit trail can take a write (503 `FAIL_CLOSED`); two independent telemetry paths with automatic, recorded failover; `POST /chaos` takes a path down live | `adapters/fixtures/failover.py`, `service.py` |
| 14D | Rules of evidence generated from a real run, every result labelled implemented / simulated / measured / proposed | `scripts/evidence.py` → [docs/EVIDENCE.md](docs/EVIDENCE.md) |

<details>
<summary><b>The operator console and its API routes</b></summary>

- **Live analysis pipeline (`GET /api/jobs/{id}`):** replaying or uploading telemetry streams each worker stage
  (`telemetry`, `logs`, `commits`, `measure`, `cause`, `agent`, `plan`) with model provenance chips, refreshes open
  incidents in place, and opens the incident when finished.
- **Evidence graph:** users fail → log lines → trace spans → the change → its field → the fix → its Git commit → the
  check. Hover a node to light its path; click it to open the stored record. Ruled-out changes sit beside the culprit
  with the reason.
- **Focused story on one screen:** animated blast-radius map (`Users → edge → upstream`), four click-to-open story tiles
  and a guided tour.
- **Dry-run simulator (`GET /api/incidents/{id}/actions/{action_id}/preview`):** applies the proposed step to an isolated
  copy of live state and measures before/after error rates without changing the incident or the store.
- **Real Git timeline and PR workflow (`GET /api/incidents/{id}/git`):** rebuilds recorded change history into a real Git
  repository on disk, commits `roll_back` on `main` or opens a `twoleaf/<inc>-<step>` branch with a CI check and a
  `--no-ff` merge by the approver, and renders the branch graph with expandable diffs.
- **Deterministic postmortem in Git (`GET|POST /api/incidents/{id}/postmortem`):** a blameless postmortem built only from
  recorded events (no model text), committed as `postmortems/<INC>.md`.
- **Full-suite HTTP verifier (`scripts/run_all_cases.py`):** replays all 38 scenarios across every set and drives each
  through approval, Git commit or PR, verification, closure and postmortem; exits non-zero on any error.

</details>

## The AI and its guardrails

The model proposes; code decides. Every AI answer is checked before use and has a deterministic fallback.

| Task | Backends in order | Checked by |
|---|---|---|
| Read a proxy log line → failure mode | **TWOLEAF-LM** (our LoRA served by vLLM) → Ollama `qwen3.5:4b` → rules | cited text must be in the line, allowed values only, must not contradict a high-confidence flag, injected text is never evidence |
| Read a commit → intent (mitigation / routine / ambiguous) + injection flag | TWOLEAF-LM → Ollama → rules | same, plus the declared emergency pattern forces "mitigation" |
| Incident analysis and next-action proposal | **API** → Qwen base → rules | agent guardrails: JSON, evidence IDs must exist, tool allowlist, cannot change autonomy or approvals, no numeric probabilities, step/identical-plan/wall-clock budgets |

**TWOLEAF-LM** is `Qwen/Qwen3.5-9B` with a LoRA adapter (bf16, rank 32) trained on 6,968 synthetic examples for 2
epochs (about 16 minutes). This is version 4; versions 1–3 stay served beside it for comparison. The honest test
is a third held-out set written by hand after training, in log and commit formats no training template produces:

| Hand-written held-out set | TWOLEAF-LM v4 | v1 | base model | rules |
|---|---|---|---|---|
| log line → failure mode (45) | **95.6%** | 91.1% | 93.3% | 13.3% |
| commit → intent (21) | **100%** | 90.5% | 81.0% | 76.2% |

On the 802 generated held-out examples v4 scores 100% (v1: 96%), but those sets guided the v3/v4 data design, so the
table above is the number to trust. Details, data and limits: [MODEL_CARD.md](MODEL_CARD.md).
Reproduce: `scripts/train/make_dataset.py`, `scripts/gpu/train_lora.py`, `scripts/train/eval_lm.py`.

Confidence is always categorical (high / medium / low / insufficient). Text in logs, commits and spans is untrusted data:
injected instructions are flagged as evidence and never obeyed.

## Screens

<table>
<tr>
<td width="50%"><img src="docs/assets/console.jpg" alt="Garden health: open incidents, worst burn, guards at work, API latency, and how TWOLEAF works in six steps"></td>
<td width="50%"><img src="docs/assets/incident.jpg" alt="Incident INC-0001: lifecycle stepper, the fix worked banner, the fix step by step, and where it broke"></td>
</tr>
<tr>
<td align="center"><sub><b>Garden health.</b> Every service's burn, the guards at work and the platform's own latency.</sub></td>
<td align="center"><sub><b>An incident.</b> The lifecycle, the fix step by step, and verification from measured traffic.</sub></td>
</tr>
<tr>
<td colspan="2"><img src="docs/assets/evidence-graph.jpg" alt="The evidence graph for INC-0001: failing requests, log lines and trace spans lead to commit a41f9c2, which changed maxConnections from 200 to 20; the rollback, its Git record and the verification follow; a second commit is ruled out"></td>
</tr>
<tr>
<td colspan="2" align="center"><sub><b>The evidence graph.</b> Two log lines and three trace spans lead to the culprit commit; one other change is ruled out, unlinked.</sub></td>
</tr>
</table>

## Run it

Needs Python 3.12 with [uv](https://docs.astral.sh/uv/), Node 20+, and Docker (optional, for HAProxy, Prometheus and Grafana).

```bash
cp .env.example .env          # then fill in the AI settings (optional: without them TWOLEAF uses the rules)
scripts/run.sh                # Docker stack + api-1 :8001 + api-2 :8002 + worker; UI at http://localhost:8080
```

Without Docker: `NO_DOCKER=1 scripts/run.sh` and open http://localhost:8001.
A single process for a laptop: `TWOLEAF_INLINE_WORKER=1 uv run uvicorn twoleaf.app.api:app --port 8001`.

Every route, its body and its errors: [docs/API.md](docs/API.md) (with a full curl run from replay to closure).

Without the server, print the judgement for any fixture:

```bash
uv run python scripts/analyze.py                 # A–H, corrected reading
uv run python scripts/analyze.py A F --reading part1
uv run python scripts/analyze.py --file path/to/your-fixture.json
```

| Check | Command |
|---|---|
| Tests | `uv run pytest -q` |
| Lint | `uv run ruff check .` |
| Web | `cd web && npx tsc -b && npm run lint && npm run build` |
| Evidence pack (every scenario, idempotency, fail-closed, failover, worker stop, alerts, latency) | `uv run python scripts/evidence.py` → `docs/EVIDENCE.md` |
| End-to-end HTTP verification of every scenario | `uv run python scripts/run_all_cases.py --api http://127.0.0.1:8080/api` |
| Zero-downtime release of a commit | `uv run python scripts/rolling_release.py HEAD` |

<details>
<summary><b>Data: seed, reset, persistence</b></summary>

- Seed: click a scenario (A–H) in the UI, or `for s in A B C D E F G H; do curl -s -X POST localhost:8080/api/replay/$s; done`.
  Readings: `?reading=corrected` (default, Part II corrections), `part1`, `variants`. Add `&agent=fault` to run the LLM fault file.
- Upload your own telemetry file in the statement's format: `curl -X POST localhost:8080/api/observations -H 'content-type: application/json' -d @file.json`.
- Everything is stored in `var/twoleaf.db` (SQLite, WAL), so incidents, budgets and history survive refresh and restart.
- Reset: stop the app, delete `var/twoleaf.db*`, start again.

</details>

<details>
<summary><b>Configuration</b></summary>

| File | What it controls |
|---|---|
| `config/slo.yaml` | objective, window, exclusions (each on/off), page ladder, long-window assumption. `PUT /slo` changes the objective at runtime and recomputes every incident from stored data |
| `config/policy.yaml` | human-recency minutes, emergency pattern, roles and permissions, autonomy default and per-action caps, attempt limits |
| `config/mechanisms.yaml` | failure-mechanism knowledge base (flag → fields, direction, metrics, distinguishing readings) |
| `config/agent.yaml` | which AI backend answers each task and in what order, timeouts, circuit breaker, tool allowlist, agent budgets |
| `.env` | AI endpoints and keys (never committed; `.env.example` has placeholders) |

Swap an adapter by configuration only: reorder `config/agent.yaml` (e.g. `log_task: [rules]`) or set
`TWOLEAF_DISABLE_BACKENDS=twoleaf_lm,claude` and replay the same scenario; the result says which backend answered.

</details>

<details>
<summary><b>Demo roles</b></summary>

Pick the operator and role in the top bar of the UI (or send `actor` and `role` in the request body).

| Role | May |
|---|---|
| `sre-oncall` | confirm attribution, approve, execute, verify, close, set autonomy, change the SLO (`PUT /slo`), kill switch, fault injection |
| `service-owner` | confirm attribution, approve, verify |
| `viewer` | read only (any write returns 403 naming the roles that may) |
| `automation` (default when no role is sent) | request execution only; still bounded by the safety chain and approvals |

</details>

## Demo script (8 minutes)

1. **A, connection pool.** Replay A. Indicator 14.20%, burn 142x; the burn ladder in both readings (clean_prior pages in 1.1 min, data_only fires now). Cause: `DestinationRule/ledger-service` `maxConnections` 200 → 20, commit `a41f9c2`; CFG-009 ruled out because it *raised* the limit.
2. **The statement's failing request.** Execute ACT-1 as `automation`: **409 HUMAN_RECENT_CHANGE**, naming the author, the time and the state left in. Approve as `sre-oncall`, execute: **202**, the worker applies it, verification replays the traffic: 14.2% → 0%. Execute again with the same key: **200, replayed**, not applied twice. Close before recording verification: **409 NOT_VERIFIED**. Record, close: budget consumed is stated.
3. **G, GitOps self-heal.** The live roll_back is refused (Argo CD would revert it); TWOLEAF opens a revert PR instead and escalates.
4. **D, retries amplify.** Revert the retry change: the cause is removed but the symptom persists (the upstream still fails), so TWOLEAF escalates after one attempt: no retry loop.
5. **Scenario R, LLM faults.** Tick "use the LLM fault adapter" and replay: each fault is stopped by its named guardrail (output, tool, policy, budget) in the agent trajectory.
6. **Kill switch.** Every incident drops to L0: nothing runs.
7. **Part II, O and M.** `POST /replay/O?reading=advanced`: 72 h of counters, ten alerts from three services grouped into one incident, the pool cut named by mechanism. M: the revert removed the cause but the symptom persists (metastable), so TWOLEAF holds a `shed_load` step for a human instead of reverting again.
8. **14C.** `POST /chaos {"telemetry_down": ["database"]}`: the next action is served from the file path and the switch is in the history; take both down → 503 `TELEMETRY_UNAVAILABLE`, `/status` says read-only, the incident is still readable.
9. **R17.** Stop one API instance: HAProxy's stats page (:8404) marks it down within ~4 s and the UI keeps working through the other ("served by" changes).

## Engineering playbooks

Our architecture, UI craft, verification and release procedures are written down as runnable playbooks in `.claude/skills/`:

| Playbook | Purpose |
|---|---|
| [`twoleaf-backend`](.claude/skills/twoleaf-backend/SKILL.md) | Hexagonal stdlib-only core rules, endpoint and worker `job_progress` workflow, isolated field-level Git remediation, pytest and ruff checks |
| [`twoleaf-frontend`](.claude/skills/twoleaf-frontend/SKILL.md) | React 19 + Vite + Tailwind v4 semantic tokens (`leaf`/`sun`/`clay`/`mist`), motion system, progressive disclosure, polling, toasts, tour anchors, 1280 px / 375 px verification |
| [`twoleaf-verify-all-cases`](.claude/skills/twoleaf-verify-all-cases/SKILL.md) | End-to-end verification of all 38 scenarios via `scripts/run_all_cases.py` (replay → approve → Git commit/PR → verify → close → postmortem) |
| [`twoleaf-release`](.claude/skills/twoleaf-release/SKILL.md) | Zero-downtime rolling release and rollback of `api-1`, `api-2` and `worker` behind HAProxy (`scripts/rolling_release.py`) |

## External dependencies

- Python: FastAPI, Uvicorn, Pydantic, httpx, PyYAML, the API client SDK and the OpenTelemetry SDK. See `pyproject.toml` and `uv.lock`.
- Web: React 19, Vite, Tailwind CSS 4 (see `web/package.json`).
- Optional services: vLLM serving TWOLEAF-LM, Ollama on the laptop, an API for incident analysis, and Docker images for
  HAProxy, Prometheus, Grafana, Loki, Tempo and the OpenTelemetry Collector. None is required: with no AI configured
  TWOLEAF runs on the rules and labels every answer as such.

## Attribution

- Problem statement, fixtures and the LLM fault file: MU AI Builders Hackathon 2026 organisers.
- Base model: Qwen3.5-9B (Apache-2.0, Alibaba Qwen team). Training: Unsloth, TRL. Serving: vLLM.
- Concepts: Google SRE workbook (multi-window burn rates), Envoy response flags, Argo CD self-heal semantics.
- All code in this repository was written during the competition; no code was copied from earlier projects.

## Known limitations

- The mesh is simulated (`adapters/remediation/simulated.py`); no real cluster is changed. A fix of a change made in Git is a real commit in a local repository rebuilt from the recorded history (`adapters/remediation/git.py`, `var/infra-mesh/<database>/<scenario>/`): a rollback commits on main, a revert PR is a branch, a CI check and a merge by the approver. Nothing is pushed to GitHub, and the GitOps sync to a cluster is simulated.
- Telemetry comes from the statement's fixture files or an uploaded file, read through two independent copies (database and disk); there is no live Prometheus/Loki path for incident analysis yet.
- The verification hold is 3 seconds in the demo (`TWOLEAF_VERIFY_DELAY`) instead of the policy's 5 minutes, because the post-fix traffic is a replay.
- TWOLEAF-LM was trained on synthetic data generated from templates; the hand-written held-out set uses formats the templates never produce, but real proxy logs may differ more.
- The analysis API adds about 2,000 input tokens per call. Analysis takes 5–15 seconds and runs in the worker.
- The Notification port is not built. TWOLEAF's own rolling release (`scripts/rolling_release.py`) is a script run by an operator, not an action the R5 safety chain proposes.
- SQLite with one writer at a time is enough for two API instances and one worker; a larger deployment would move the store to Postgres.

<p align="center"><sub>TWOLEAF · pick only what is ready, leave the rest.</sub></p>
