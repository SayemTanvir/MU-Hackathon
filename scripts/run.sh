#!/usr/bin/env bash
# One command for the whole demo:
#   docker stack (HAProxy :8080, Prometheus :9090, Grafana :3000, Loki, Tempo, OTel Collector)
#   two API instances (:8001, :8002) behind HAProxy, one worker, the UI served by the API.
# Open http://localhost:8080  (or http://localhost:8001 without Docker: NO_DOCKER=1 scripts/run.sh)
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p var/logs
uv sync -q
[ -d web/dist ] || (cd web && npm install --silent && npm run build)
[ -n "${NO_DOCKER:-}" ] || docker compose -f infra/docker-compose.yml up -d
pids=()
trap 'kill "${pids[@]}" 2>/dev/null' EXIT INT TERM
uv run python -m twoleaf.app.worker > var/logs/worker.log 2>&1 & pids+=($!)
for n in 1 2; do
  TWOLEAF_INSTANCE=api-$n uv run uvicorn twoleaf.app.api:app --host 0.0.0.0 --port 800$n \
    > var/logs/api-$n.log 2>&1 & pids+=($!)
done
sleep 3
curl -sf localhost:8001/readyz >/dev/null && echo "api-1 ready" || echo "api-1 not ready yet (see var/logs/api-1.log)"
echo "TWOLEAF is up:  http://localhost:8080 (HAProxy)   http://localhost:8001 / :8002 (direct)"
echo "Grafana http://localhost:3000   Prometheus http://localhost:9090   HAProxy stats http://localhost:8404"
echo "Logs in var/logs/. Ctrl-C stops the APIs and the worker (docker compose ... down stops the stack)."
wait
