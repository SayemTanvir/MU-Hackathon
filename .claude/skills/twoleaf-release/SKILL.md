---
name: twoleaf-release
description: Perform a zero-downtime rolling release (or rollback) of the live TWOLEAF stack behind HAProxy (:8080 -> api-1 :8001, api-2 :8002, worker) and rebuild web/dist. Use when promoting committed backend and frontend changes to http://localhost:8080.
---

# TWOLEAF Rolling Release Skill

Promote a committed revision to the live HAProxy stack (`http://localhost:8080`) with zero dropped requests and recorded evidence (`statement §14A`).

## Preconditions
1. Working tree changes you want live are **committed** to Git (`rolling_release.py` checks out `<ref>` into a detached worktree under `var/releases/<sha>`).
2. `uv run pytest -q`, `uv run ruff check .`, and `cd web && npx tsc -b && npm run lint && npm run build` all pass.
3. HAProxy is reachable at `http://127.0.0.1:8080/api/healthz` (start with `scripts/run.sh` if not running).
4. Check `pgrep -fl "twoleaf[.]app[.]worker"` to ensure no stray test workers are attached to another database before rolling the live worker.

## Release Steps
1. Build the latest frontend assets (`var/releases/<sha>/web/dist` symlinks to `web/dist`):
   ```bash
   npm --prefix web run build
   ```
2. Roll `api-1` (`:8001`), `api-2` (`:8002`), and the outbox `worker` while probing `GET /api/incidents` every 50 ms through HAProxy:
   ```bash
   uv run python scripts/rolling_release.py HEAD
   ```
   Verify the output reports `0 failed` during the release and writes `docs/evidence/release-<ts>.json`.
3. Smoke-check the live endpoint:
   ```bash
   curl -sf http://127.0.0.1:8080/api/readyz
   curl -sf http://127.0.0.1:8080/api/scenarios | head -c 200
   ```
4. Commit the generated `docs/evidence/release-<ts>.json` as `sadmanqt` (no AI co-author trailer).

## Rollback
Run the exact same command pointed at the prior commit:
```bash
uv run python scripts/rolling_release.py HEAD~1
```
