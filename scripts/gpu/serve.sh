#!/usr/bin/env bash
# Runs ON the GPU box. OpenAI-compatible server. Model names: "base" always; "twoleaf" once adapters/twoleaf exists.
# Default: 127.0.0.1:8000, reached through tunnel.sh. Public mode (no tunnel, survives SSH drops):
#   HOST=0.0.0.0 PORT=10100 API_KEY=<secret> bash serve.sh   -> http://<public-host>:<public-port>/v1
set -euo pipefail
W=${W:-/workspace}
MODEL_DIR=${MODEL_DIR:-$W/models/Qwen3.5-9B}
pkill -f "vllm serve" 2>/dev/null && sleep 3 || true
HOST=${HOST:-127.0.0.1} PORT=${PORT:-8000}
args=(--host "$HOST" --port "$PORT" --served-model-name base
      --max-model-len "${MAX_LEN:-16384}" --gpu-memory-utilization 0.90)
# LORAS="twoleaf=<dir> twoleaf-v1=<dir>" serves several adapters at once (A/B evaluation)
if [ -n "${LORAS:-}" ]; then
  read -ra mods <<< "$LORAS"; args+=(--enable-lora --max-lora-rank "${MAX_LORA_RANK:-32}" --max-loras "${#mods[@]}" --lora-modules "${mods[@]}")
elif [ -f "$W/adapters/twoleaf/adapter_config.json" ]; then
  args+=(--enable-lora --max-lora-rank "${MAX_LORA_RANK:-32}" --lora-modules "twoleaf=$W/adapters/twoleaf")
fi
[ -n "${API_KEY:-}" ] && args+=(--api-key "$API_KEY")
nohup "$W/serve/bin/vllm" serve "$MODEL_DIR" "${args[@]}" > "$W/logs/vllm.log" 2>&1 &
echo "vLLM starting (log: $W/logs/vllm.log)"
for _ in $(seq 1 180); do curl -sf "127.0.0.1:$PORT/health" >/dev/null && { echo "vLLM up on $HOST:$PORT"; exit 0; }; sleep 2; done
echo "vLLM did not come up; tail of log:"; tail -40 "$W/logs/vllm.log"; exit 1
