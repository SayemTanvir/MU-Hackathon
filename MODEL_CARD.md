# TWOLEAF-LM model card

## What it is

A LoRA adapter on **Qwen/Qwen3.5-9B** (Apache-2.0) that does two narrow reading tasks inside TWOLEAF:

1. **Log line → failure mode.** Given one proxy or application log line (Envoy text access log, Envoy JSON access log,
   library JSON message or plain text), return the failure mode, the Envoy response flag, the exact text it relied on,
   a categorical confidence, and whether the line contains an instruction aimed at an AI (prompt injection).
2. **Commit → intent.** Given a config change (message, author, object, field, old and new value, the declared emergency
   pattern), return mitigation / routine / ambiguous, the cited text, confidence and an injection flag.

It does **not** decide anything. TWOLEAF's attribution, safety chain and agent guardrails are code. Every answer is
checked (`twoleaf/adapters/reasoning/tasks.py`): the cited text must appear in the input, values must be in the allowed
set, a high-confidence flag in the line cannot be contradicted, and injected text can never be cited as evidence.
A rejected answer falls through to Ollama and then to deterministic rules, and the incident records why ("degraded").

## Training

| | |
|---|---|
| Base | Qwen3.5-9B, loaded in 4-bit (QLoRA) with Unsloth |
| Adapter | rank 16, alpha 16, dropout 0, attention and MLP projections |
| Data | 3,500 synthetic chat examples from `scripts/train/make_dataset.py` (seed 7): log lines in four formats across eight Envoy flags plus application errors, pod crashes and healthy lines; commits with mitigation, routine and ambiguous intent; prompt injections appended to about 18% of logs and 15% of commits |
| Loss | on the JSON answer only (the prompt and the empty think block are masked) |
| Schedule | 2 epochs, batch 4 × 4 accumulation, learning rate 2e-4, 5% warm-up, bf16 |
| Hardware | one rented GPU; 376 steps in 13 min 52 s; final training loss 0.0069 |
| Serving | vLLM 0.34 with `--enable-lora`; model names `twoleaf` (adapter) and `base`; JSON-schema constrained decoding |

No organiser fixture, record ID or expected number is in the training data.

## Evaluation

529 examples from the same generator but scored separately: **seen** = new samples of the trained phrasings,
**heldout** = phrasings, services and injection wordings that never appear in training. Same prompts and JSON-schema
decoding as production. Script: `scripts/train/eval_lm.py`; raw numbers: `docs/eval/lm-eval.json`.

| Task | Family | n | TWOLEAF-LM | Base 9B | Rules |
|---|---|---|---|---|---|
| log → mode | heldout | 199 | **97.0%** | 88.4% | 49.2% |
| log → mode | seen | 172 | **100%** | 88.4% | 77.3% |
| commit → intent | heldout | 80 | **100%** | 85.0% | 63.8% |
| commit → intent | seen | 78 | 97.4% | **98.7%** | 82.1% |
| injection flag | all | 529 | **100%** | 91–100% | 92.5–100% |
| answer passes the output check | all | 529 | **100%** | 75–91% | 100% |

What production returns ("guarded": the model answer if it passes the check, else rules) on held-out logs:
TWOLEAF-LM 97.0%, base 90.5%, rules alone 49.2%.

## Limits

- The data is synthetic. The held-out family tests new wording, not new log formats or new failure modes; real logs
  from another mesh or language could score lower.
- 2.6% of seen-family commits were misread as a different intent; the rules floor and the emergency-pattern policy
  still apply to every commit.
- The adapter is only as available as the rented GPU. When it is unreachable the circuit breaker opens and TWOLEAF uses
  Ollama, then rules, and says so on the incident.
- Confidence is categorical by design; the model never states a probability, and the agent guardrail rejects any that do.

## Reproduce

```bash
uv run python scripts/train/make_dataset.py                       # data/lm/train.jsonl, eval.jsonl
# on the GPU box (scripts/gpu/bootstrap.sh prepares it):
python train_lora.py data/train.jsonl adapters/twoleaf --epochs 2
HOST=0.0.0.0 PORT=10100 API_KEY=... bash scripts/serve.sh
# anywhere that reaches the server:
uv run python scripts/train/eval_lm.py --url http://<host>:<port>/v1
```
