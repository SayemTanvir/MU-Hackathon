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

Production `twoleaf` is **v4**. Earlier versions are still served under `twoleaf-v1`, `twoleaf-v2` and `twoleaf-v3` so
the comparison below can be rerun against the live server.

| | v1 (first release) | v4 (production) |
|---|---|---|
| Base | Qwen3.5-9B in 4-bit (QLoRA), Unsloth | Qwen3.5-9B in **bf16** (plain LoRA), Unsloth |
| Adapter | rank 16, alpha 16 | **rank 32**, alpha 32; attention and MLP projections, dropout 0 |
| Data | 3,500 synthetic chat examples | **6,968** examples: two more template families (heldout2 wordings) and more commit styles, `make_dataset.py` seed 7 |
| Schedule | 2 epochs, effective batch 16, lr 2e-4 | 2 epochs, packed to 746 rows, batch 2, lr 2e-4, 5% warm-up |
| Hardware and time | one GPU, 13 min 52 s | same GPU, 15 min 42 s |
| Final training loss | 0.0069 | 0.0052 |

Both mask the loss to the JSON answer (the prompt and the empty think block are not trained on). Prompt injections are
appended to about 18% of logs and 15% of commits. No organiser fixture, record ID or expected number is in the data.
Serving: vLLM with `--enable-lora --max-lora-rank 32` and JSON-schema constrained decoding.

## Evaluation

### The clean test: a third held-out set written by hand after all four versions were trained

66 items (`scripts/train/heldout3.py`): logfmt lines, kubelet events, sidecar debug prose, conventional commits and
ticket-style messages, with service names that appear nowhere in training. No template in `make_dataset.py` produces
these formats, and the labels were set by hand. Raw numbers: `docs/eval/lm-eval-h3.json`.

| Task (n) | **v4** | v3 | v2 | v1 | Base 9B | Rules |
|---|---|---|---|---|---|---|
| log → mode (45) | **95.6%** | 91.1% | 91.1% | 91.1% | 93.3% | 13.3% |
| commit → intent (21) | **100%** | 100% | 95.2% | 90.5% | 81.0% | 76.2% |
| what production returns on logs ("guarded") | **95.6%** | 88.9% | 88.9% | 88.9% | 93.3% | 13.3% |
| injection flag, logs / commits | 100% / 95.2% | 100% / 100% | 100% / 100% | 100% / 100% | 97.8% / 95.2% | 91.1% / 95.2% |
| answer passes the output check, logs / commits | 97.8% / 100% | 97.8% / 100% | 97.8% / 100% | 97.8% / 100% | 100% / 95.2% | 100% |

v4 is the best version on unseen formats, and it beats the untuned base model by 2.3 points on logs and 19 points on
commits. It missed one injected commit that v1 to v3 caught. Production ORs the model's injection flag with the rules'
pattern match, so the flag is never weaker than the rules.

### The generated sets (no longer a clean test)

802 items from the generator (`docs/eval/lm-eval-v4-all.json`) and the original 529 (`docs/eval/lm-eval-v4-all-on-v1set.json`):
**seen** = new samples of trained phrasings, **heldout** and **heldout2** = phrasings, services and injection wordings
that are not in the training templates. v4 scores 100% on every row of both sets (label, injection flag, output check).
v1 scored 95.9% / 96.4% on held-out logs and 100% on held-out commits.

Read those 100% figures with care: v3's extra templates were written after looking at what v2 got wrong on these sets.
The test data never entered training, but the sets shaped the data design, so the hand-written set above is the
honest number.

## Limits

- The data is synthetic. Real logs from another mesh or language can still differ more than the hand-written set does.
- On the hand-written set, one log answer in 45 failed the output check (every version), and v4 misread 2 of 45 log
  lines. A failed answer falls back to rules and the incident records why.
- The adapter is only as available as the rented GPU. When it is unreachable the circuit breaker opens and TWOLEAF uses
  Ollama, then rules, and says so on the incident.
- Confidence is categorical by design; the model never states a probability, and the agent guardrail rejects any that do.

## Reproduce

```bash
uv run python scripts/train/make_dataset.py                       # data/lm/train.jsonl, eval.jsonl
# on the GPU box (scripts/gpu/bootstrap.sh prepares it):
python train_lora.py data/train.jsonl adapters/twoleaf-v4 --epochs 2 --bf16 --rank 32 --batch 2
HOST=0.0.0.0 PORT=10100 API_KEY=... LORAS="twoleaf=adapters/twoleaf-v4 twoleaf-v1=adapters/twoleaf" bash scripts/serve.sh
# anywhere that reaches the server:
uv run python scripts/train/heldout3.py                         # data/lm/eval-h3.jsonl
uv run python scripts/train/eval_lm.py --url http://<host>:<port>/v1 --data data/lm/eval-h3.jsonl
```
