#!/usr/bin/env bash
# Runs ON the GPU box. OpenAI-compatible server on 127.0.0.1:8000 (reach it only through tunnel.sh).
# Model names: "base" always; "twoleaf" once adapters/twoleaf exists.
set -euo pipefail
W=${W:-/workspace}
MODEL_DIR=${MODEL_DIR:-$W/models/Qwen3.5-9B}
pkill -f "vllm serve" 2>/dev/null && sleep 3 || true
args=(--host 127.0.0.1 --port 8000 --served-model-name base
      --max-model-len "${MAX_LEN:-16384}" --gpu-memory-utilization 0.90)
[ -f "$W/adapters/twoleaf/adapter_config.json" ] && \
  args+=(--enable-lora --max-lora-rank 16 --lora-modules "twoleaf=$W/adapters/twoleaf")
nohup "$W/serve/bin/vllm" serve "$MODEL_DIR" "${args[@]}" > "$W/logs/vllm.log" 2>&1 &
echo "vLLM starting (log: $W/logs/vllm.log)"
for _ in $(seq 1 180); do curl -sf 127.0.0.1:8000/v1/models >/dev/null && { curl -s 127.0.0.1:8000/v1/models; echo; exit 0; }; sleep 2; done
echo "vLLM did not come up; tail of log:"; tail -40 "$W/logs/vllm.log"; exit 1
