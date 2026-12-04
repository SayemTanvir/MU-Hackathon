#!/usr/bin/env bash
# Runs on the Mac. Forwards localhost:8000 to the GPU box's vLLM. Reads GPU_SSH_HOST/PORT from .env.
set -euo pipefail
cd "$(dirname "$0")/../.."
set -a; [ -f .env ] && . ./.env; set +a
: "${GPU_SSH_HOST:?set GPU_SSH_HOST in .env}" "${GPU_SSH_PORT:?set GPU_SSH_PORT in .env}"
exec ssh -i ~/.ssh/sardar_gpu -p "$GPU_SSH_PORT" -o ServerAliveInterval=30 -o ExitOnForwardFailure=yes \
  -N -L 8000:127.0.0.1:8000 root@"$GPU_SSH_HOST"
