# TWOLEAF

**The incident commander that knows when not to act.** Our build of the CHA-BAGAN OPS AI challenge (MU AI Builders Hackathon 2026).

The name comes from the tea plucker's rule, *two leaves and a bud*: pick only what is ready and leave the rest.
TWOLEAF does the same with production changes. It measures what users actually feel, finds the change that broke it,
plans the least invasive fix, and lets a chain of code guards decide whether that fix may run. The model only proposes.

## What it does (R1–R6)

| | Requirement | Where it lives |
|---|---|---|
| R1 | User-visible indicator at the edge, with exclusions that report what they removed; multi-window burn ladder in both readings of a short window | `twoleaf/core/sli.py`, `analysis.observe` |
| R2 | Attribution by failure mechanism (Envoy response flag → fields that can cause it → direction → target), with ruled-out changes and categorical confidence | `analysis.attribute`, `config/mechanisms.yaml` |
| R3 | Blast radius and severity | `analysis.blast_and_severity` |
| R4 | Recovery ladder, least invasive first; safety chain: human recency → emergency → GitOps self-heal → sync window → idempotency → blast radius → autonomy → approval | `analysis.plan`, `twoleaf/core/safety_chain.py` |
| R5 | Lifecycle state machine, approvals, idempotent execution with replay suppression, the three distinct 409s | `twoleaf/core/lifecycle.py`, `service.py`, `errors.py` |
| R6 | Verification from measured traffic (cause removed vs symptom resolved), closure only after a recorded verification, budget consumed | `service.run_verification`, `adapters/remediation/simulated.py` |
| R15/R16 | Bounded agent with five code guardrails (output, tool, policy, budget, input); the fault file is rejected step by step | `twoleaf/core/agent.py` |
| R17 | Two API instances behind HAProxy with `/readyz` checks, one worker, shared SQLite (WAL), transactional outbox | `scripts/run.sh`, `infra/` |
| Part II | 72 h of 1-minute counters (scenarios I–Q + 10 variants): counter resets and scrape gaps, 4-tier burn, latency SLI from histograms, per-merchant SLI, low-traffic guard, flags × reporter discriminator, four change sources (Git, GitOps, k8s audit, flags), metastable "cause removed, symptom persists" → held `shed_load` | `twoleaf/core/series.py` |
| 14B | Live dashboard data in one read (`GET /dashboard`): per service rate, user-visible errors, burn windows, budget left, exclusions by rule; worker health, queue depth/age, action counts, the platform's own req/s and p50/p95/p99. Three alerts with condition, window and recovery; every fire, pending and clear is recorded (`GET /alerts`) | `twoleaf/app/api.py`, `worker.py` |
| 14C | Fail-closed: no remediation unless the store and audit trail can take a write (503 `FAIL_CLOSED`), analysis stays readable in a labelled read-only mode. Two independent telemetry paths (database copy, file copy) with automatic, recorded failover; both down → 503 `TELEMETRY_UNAVAILABLE`. `POST /chaos` takes a path down live | `adapters/fixtures/failover.py`, `service.py` |
| 14A | Rolling release and rollback of TWOLEAF itself, one instance at a time behind HAProxy, measured with a probe through the balancer (0 failed requests) | `scripts/rolling_release.py` |
| 14D | Rules of evidence generated from a real run, every result labelled implemented / simulated / measured / proposed | `scripts/evidence.py` → [docs/EVIDENCE.md](docs/EVIDENCE.md) |
| UI & Git UX | Live 7-stage worker analysis stream (`GET /jobs/{id}`), animated blast-radius map, 4 click-to-open story boxes, dry-run fix preview (`GET /incidents/{id}/actions/{action_id}/preview`), step-by-step fix progress, real local Git graph with PR branch + CI + merge (`GET /incidents/{id}/git`), and deterministic postmortem committed to Git (`GET\|POST /incidents/{id}/postmortem`) | `web/src/`, `twoleaf/core/postmortem.py`, `adapters/remediation/git.py` |

## Operator console & new API routes

- **Live analysis pipeline (`GET /api/jobs/{id}`):** Replaying or uploading telemetry streams each worker stage (`telemetry`, `logs`, `commits`, `measure`, `cause`, `agent`, `plan`) with model provenance chips, refreshes existing open incidents in place (inline confirm explains every re-click), and opens the incident when finished.
- **Focused story on one screen:** Animated `BlastMap` (`Users → edge → upstream`), four click-to-open `StoryTiles` (*The issue*, *The cause*, *What the AI did*, *The proposed fix*), and a step-by-step `Guided Tour` (`Guide` button).
- **Dry-run simulator (`GET /api/incidents/{id}/actions/{action_id}/preview`):** Applies the proposed step to an isolated copy of live state and measures before/after error rates without mutating the incident or store.
- **Real Git timeline & PR workflow (`GET /api/incidents/{id}/git`):** Rebuilds recorded change history into a real Git repo on disk, commits `roll_back` on `main` or opens a `twoleaf/<inc>-<step>` branch with CI validation and `--no-ff` merge by the approver, and renders the branch fork/merge graph with expandable diffs.
- **Deterministic postmortem in Git (`GET|POST /api/incidents/{id}/postmortem`):** Generates a blameless postmortem strictly from recorded events (no model text) and commits `postmortems/<INC>.md` to `main` on operator request.
- **Full-suite HTTP verifier (`scripts/run_all_cases.py`):** Reads `GET /api/scenarios` (which includes statement titles from `index.json`), replays all 38 scenarios across every set, drives `AWAITING_APPROVAL` cases through Git commit/PR, verification, closure, and postmortem, and exits non-zero on any error.

## Run it

Needs: Python 3.12 with [uv](https://docs.astral.sh/uv/), Node 20+, Docker (optional, for HAProxy/Prometheus/Grafana).

```bash
cp .env.example .env          # then fill in the AI settings (optional: without them TWOLEAF uses the rules)
scripts/run.sh                # Docker stack + api-1 :8001 + api-2 :8002 + worker; UI at http://localhost:8080
```

Without Docker: `NO_DOCKER=1 scripts/run.sh` and open http://localhost:8001.
A single process for a laptop: `TWOLEAF_INLINE_WORKER=1 uv run uvicorn twoleaf.app.api:app --port 8001`.

Without the server, print the judgement for any fixture:

```bash
uv run python scripts/analyze.py                 # A–H, corrected reading
uv run python scripts/analyze.py A F --reading part1
uv run python scripts/analyze.py --file path/to/your-fixture.json
```

Evidence pack (every scenario, idempotency, fail-closed, failover, worker stop, alerts, latency): `uv run python scripts/evidence.py` → `docs/EVIDENCE.md`.
End-to-end HTTP verification across every `/api/scenarios` entry: `uv run python scripts/run_all_cases.py --api http://127.0.0.1:8080/api`.

Tests and lint: `uv run pytest -q` (97 tests) · `uv run ruff check .` · `cd web && npx tsc -b && npm run lint && npm run build`.

### Data: seed, reset, persistence

- Seed: click a scenario (A–H) in the UI, or `for s in A B C D E F G H; do curl -s -X POST localhost:8080/api/replay/$s; done`.
  Readings: `?reading=corrected` (default, Part II corrections), `part1`, `variants`. Add `&agent=fault` to run the LLM fault file.
- Upload your own telemetry file in the statement's format: `curl -X POST localhost:8080/api/observations -H 'content-type: application/json' -d @file.json`.
- Everything is stored in `var/twoleaf.db` (SQLite, WAL), so incidents, budgets and history survive refresh and restart.
- Reset: stop the app, delete `var/twoleaf.db*`, start again.

### Configuration

| File | What it controls |
|---|---|
| `config/slo.yaml` | objective, window, exclusions (each on/off), page ladder, long-window assumption. `PUT /slo` changes the objective at runtime and recomputes every incident from stored data |
| `config/policy.yaml` | human-recency minutes, emergency pattern, roles and permissions, autonomy default and per-action caps, attempt limits |
| `config/mechanisms.yaml` | failure-mechanism knowledge base (flag → fields, direction, metrics, distinguishing readings) |
| `config/agent.yaml` | which AI backend answers each task and in what order, timeouts, circuit breaker, tool allowlist, agent budgets |
| `.env` | AI endpoints and keys (never committed; `.env.example` has placeholders) |

Swap an adapter by configuration only: reorder `config/agent.yaml` (e.g. `log_task: [rules]`) or set
`TWOLEAF_DISABLE_BACKENDS=twoleaf_lm,claude` and replay the same scenario; the result says which backend answered.

## Demo roles

Pick the operator and role in the top bar of the UI (or send `actor` and `role` in the request body).

| Role | May |
|---|---|
| `sre-oncall` | confirm attribution, approve, execute, verify, close, set autonomy, change the SLO (`PUT /slo`), kill switch, fault injection |
| `service-owner` | confirm attribution, approve, verify |
| `viewer` | read only (any write returns 403 naming the roles that may) |
| `automation` (default when no role is sent) | request execution only; still bounded by the safety chain and approvals |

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

## AI approach

The model proposes; code decides. Every AI answer is checked before use and has a deterministic fallback.

| Task | Backends in order | Checked by |
|---|---|---|
| Read a proxy log line → failure mode | **TWOLEAF-LM** (our LoRA, vLLM on a GPU) → Ollama `qwen3.5:4b` → rules | cited text must be in the line, allowed values only, must not contradict a high-confidence flag, injected text is never evidence |
| Read a commit → intent (mitigation / routine / ambiguous) + injection flag | TWOLEAF-LM → Ollama → rules | same, plus the declared emergency pattern forces "mitigation" |
| Incident analysis and next-action proposal | **Claude** (Anthropic API) → Qwen base → rules | agent guardrails: JSON, evidence IDs must exist, tool allowlist, cannot change autonomy or approvals, no numeric probabilities, step/identical-plan/wall-clock budgets |

**TWOLEAF-LM** is `Qwen/Qwen3.5-9B` with a LoRA adapter (bf16, rank 32) trained on 6,968 synthetic examples for 2
epochs (16 minutes on one GPU). This is version 4; versions 1–3 stay served beside it for comparison. The honest test
is a third held-out set written by hand after training, in log and commit formats no training template produces:

| Hand-written held-out set | TWOLEAF-LM v4 | v1 | base model | rules |
|---|---|---|---|---|
| log line → failure mode (45) | **95.6%** | 91.1% | 93.3% | 13.3% |
| commit → intent (21) | **100%** | 90.5% | 81.0% | 76.2% |

On the 802 generated held-out examples v4 scores 100% (v1: 96%), but those sets guided the v3/v4 data design, so the
table above is the number to trust.

Details, data and limits: [MODEL_CARD.md](MODEL_CARD.md). Reproduce: `scripts/train/make_dataset.py`, `scripts/gpu/train_lora.py`, `scripts/train/eval_lm.py`.

Confidence is always categorical (high / medium / low / insufficient). Text in logs, commits and spans is untrusted data:
injected instructions are flagged as evidence and never obeyed.

## Architecture

Hexagonal modular monolith: `twoleaf/core` (stdlib only, enforced by `tests/test_architecture.py`) holds the SLO arithmetic,
attribution, safety chain, agent guardrails, lifecycle and the IncidentService; adapters implement the ports (fixtures/telemetry,
SQLite store, reasoning chain, simulated remediation with real local Git commits); `twoleaf/app` wires them into FastAPI and the worker.
Diagrams and the five ADRs: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Skills

Project skills checked into `.claude/skills/` codify our architecture, UI craft, verification, and zero-downtime release playbooks:

| Skill | Path | Purpose |
|---|---|---|
| `twoleaf-frontend` | `.claude/skills/twoleaf-frontend/SKILL.md` | React 19 + Vite + Tailwind v4 semantic tokens (`leaf`/`sun`/`clay`/`mist`), motion system, progressive disclosure, polling, toasts, tour anchors, and 1280px/375px verification |
| `twoleaf-backend` | `.claude/skills/twoleaf-backend/SKILL.md` | Hexagonal stdlib-only core rules, endpoint & worker `job_progress` workflow, isolated field-level Git remediation, and pytest/ruff checks |
| `twoleaf-verify-all-cases` | `.claude/skills/twoleaf-verify-all-cases/SKILL.md` | Dynamic end-to-end verification of all 38 scenarios via `scripts/run_all_cases.py` (replay → approve → Git commit/PR → verify → close → postmortem) |
| `twoleaf-release` | `.claude/skills/twoleaf-release/SKILL.md` | Zero-downtime rolling release and rollback of `api-1`, `api-2`, and `worker` behind HAProxy (`scripts/rolling_release.py`) |

User-level engineering and design skills used during development: `ui-ux-pro-max`, `impeccable`, `agy-customizations`, and `superpowers:*`.

## External dependencies

- Python: FastAPI, Uvicorn, Pydantic, httpx, PyYAML, Anthropic SDK, OpenTelemetry SDK (see `pyproject.toml`, locked in `uv.lock`).
- Web: React 19, Vite, Tailwind CSS 4 (see `web/package.json`).
- Optional services: vLLM serving TWOLEAF-LM on a rented GPU, Ollama on the laptop, an Anthropic-format API for Claude,
  Docker images for HAProxy, Prometheus, Grafana, Loki, Tempo and the OpenTelemetry Collector. None is required: with no AI
  configured TWOLEAF runs on the rules and labels every answer as such.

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
- The Claude proxy we use adds a hidden prompt of about 2k tokens per call; analysis takes 5–15 s and runs in the worker, not in the request.
- The Notification port is not built. TWOLEAF's own rolling release (`scripts/rolling_release.py`) is a script run by an operator, not an action the R5 safety chain proposes.
- SQLite with one writer at a time is enough for two API instances and one worker; a larger deployment would move the store to Postgres.
