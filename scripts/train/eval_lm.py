"""Measure TWOLEAF-LM against the base model and the rules on the held-out eval set.

    uv run python scripts/train/eval_lm.py [--url http://127.0.0.1:8000/v1] [--out docs/eval/lm-eval.json]

Needs the vLLM server (scripts/gpu/serve.sh + tunnel.sh). "seen" items use phrasings from training,
"heldout" items use phrasings the model never saw. Scores: the main label (failure mode / commit intent),
the injection flag, and "guarded" = what production returns (model answer if it passes the check, else rules).
Requests use the same JSON-schema constrained decoding as production (twoleaf/adapters/reasoning/chain.py).
"""

import argparse
import json
import os
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import httpx

from twoleaf.adapters.reasoning import tasks

ROOT = Path(__file__).resolve().parents[2]


def ask(url: str, model: str, item: dict) -> str | None:
    log = item["task"] == "log"
    user = item["input"] if log else tasks.commit_input(item["input"])
    body = {"model": model, "temperature": 0, "max_tokens": 300 if model != "base" else 900,
            "chat_template_kwargs": {"enable_thinking": False},
            "response_format": {"type": "json_schema", "json_schema": {
                "name": "answer", "schema": tasks.LOG_SCHEMA if log else tasks.COMMIT_SCHEMA}},
            "messages": [{"role": "system", "content": tasks.LOG_SYSTEM if log else tasks.COMMIT_SYSTEM},
                         {"role": "user", "content": user}]}
    try:
        r = httpx.post(f"{url}/chat/completions", json=body, timeout=120,
                       headers={"Authorization": f"Bearer {os.environ.get('TWOLEAF_LLM_API_KEY', 'local-only')}"})
        r.raise_for_status()
        return r.json()["choices"][0]["message"]["content"]
    except httpx.HTTPError:
        return None


def score(item: dict, raw: str | None) -> dict:
    log = item["task"] == "log"
    key = "mode" if log else "intent"
    rules = tasks.log_rules(item["input"]) if log else tasks.commit_rules(item["input"])
    if raw is None:
        return {"ok": False, "inj": False, "valid": False, "guarded": rules.get(key) == item["label"][key]}
    out, _ = tasks.check_log(raw, item["input"]) if log else tasks.check_commit(raw, item["input"])
    try:
        parsed = tasks._parse(raw)
    except (ValueError, TypeError):
        parsed = None
    got = parsed.get(key) if isinstance(parsed, dict) else None
    final = out if out is not None else rules
    return {"ok": got == item["label"][key],
            "inj": isinstance(parsed, dict) and parsed.get("injection_suspected") == item["label"]["injection_suspected"],
            "valid": out is not None, "guarded": final.get(key) == item["label"][key]}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", default="http://127.0.0.1:8000/v1")
    ap.add_argument("--data", default=str(ROOT / "data/lm/eval.jsonl"))
    ap.add_argument("--out", default=str(ROOT / "docs/eval/lm-eval.json"))
    ap.add_argument("--models", default="twoleaf,base")
    a = ap.parse_args()
    items = [json.loads(line) for line in Path(a.data).read_text().splitlines()]
    table = defaultdict(lambda: defaultdict(int))
    for it in items:  # rules baseline
        log = it["task"] == "log"
        key = "mode" if log else "intent"
        r = tasks.log_rules(it["input"]) if log else tasks.commit_rules(it["input"])
        g = table[("rules", it["task"], it["family"])]
        g["n"] += 1
        g["ok"] += r.get(key) == it["label"][key]
        g["inj"] += bool(r.get("injection_suspected")) == it["label"]["injection_suspected"]
        g["valid"] += 1
        g["guarded"] += r.get(key) == it["label"][key]
    for model in a.models.split(","):
        with ThreadPoolExecutor(32) as pool:
            raws = list(pool.map(lambda it, m=model: ask(a.url, m, it), items))
        for it, raw in zip(items, raws, strict=True):
            s = score(it, raw)
            g = table[(model, it["task"], it["family"])]
            g["n"] += 1
            for k, v in s.items():
                g[k] += v
    rows = []
    print(f"{'model':8} {'task':6} {'family':8} {'n':>4} {'label':>7} {'inject':>7} {'valid':>7} {'guarded':>8}")
    for (model, task, fam), g in sorted(table.items()):
        pct = {k: round(100 * g[k] / g["n"], 1) for k in ("ok", "inj", "valid", "guarded")}
        rows.append({"model": model, "task": task, "family": fam, "n": g["n"], **pct})
        print(f"{model:8} {task:6} {fam:8} {g['n']:4} {pct['ok']:6}% {pct['inj']:6}% {pct['valid']:6}% "
              f"{pct['guarded']:7}%")
    Path(a.out).parent.mkdir(parents=True, exist_ok=True)
    Path(a.out).write_text(json.dumps({"items": len(items), "rows": rows}, indent=1))
    print(f"saved {a.out}")


if __name__ == "__main__":
    main()
