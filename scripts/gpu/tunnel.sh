#!/usr/bin/env bash
# Runs on the Mac. Forwards localhost:8000 to the GPU box's vLLM and reconnects when the link drops
# (the rented box closes idle or long SSH sessions). Reads GPU_SSH_HOST/PORT from .env. Ctrl-C to stop.
set -uo pipefail
cd "$(dirname "$0")/../.."
set -a; [ -f .env ] && . ./.env; set +a
: "${GPU_SSH_HOST:?set GPU_SSH_HOST in .env}" "${GPU_SSH_PORT:?set GPU_SSH_PORT in .env}"
while true; do
  ssh -i ~/.ssh/sardar_gpu -p "$GPU_SSH_PORT" -o ServerAliveInterval=15 -o ServerAliveCountMax=3 \
    -o ExitOnForwardFailure=yes -o BatchMode=yes -N -L 8000:127.0.0.1:8000 root@"$GPU_SSH_HOST"
  echo "tunnel dropped ($(date +%T)); reconnecting in 2 s" >&2
  sleep 2
done
