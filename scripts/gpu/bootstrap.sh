#!/usr/bin/env bash
# Runs ON the GPU box (idempotent). Two envs so vLLM and Unsloth never fight over torch versions.
set -euo pipefail
MODEL=${MODEL:-Qwen/Qwen3.5-9B}
W=${W:-/workspace}
mkdir -p "$W"/{models,adapters,data,logs}
command -v uv >/dev/null || curl -LsSf https://astral.sh/uv/install.sh | sh
export PATH="$HOME/.local/bin:$PATH" UV_LINK_MODE=copy

[ -x "$W/serve/bin/vllm" ] || { uv venv -q -p 3.12 "$W/serve" && VIRTUAL_ENV="$W/serve" uv pip install vllm "huggingface_hub[hf_xet]"; }
[ -d "$W/train/lib" ] && "$W/train/bin/python" -c "import unsloth" 2>/dev/null \
  || { uv venv -q -p 3.12 "$W/train" && VIRTUAL_ENV="$W/train" uv pip install unsloth; }

"$W/serve/bin/hf" download "$MODEL" --local-dir "$W/models/$(basename "$MODEL")"
uv cache clean -q || true
nvidia-smi --query-gpu=name,memory.total,driver_version --format=csv,noheader
df -h "$W" | tail -1
