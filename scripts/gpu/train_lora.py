"""Runs ON the GPU box with /workspace/train/bin/python.

    python train_lora.py data/train.jsonl adapters/twoleaf [--max-steps N]

Each JSONL line: {"messages": [{"role": "system"|"user"|"assistant", "content": "..."}]}.
QLoRA rank 16 by default (--bf16 loads the base in full precision to use a 32 GB card; --rank, --batch), loss on the assistant answer only. Output is a PEFT adapter that serve.sh loads as "twoleaf".
"""

import argparse  # noqa: I001  (unsloth must load before trl)
import os

from unsloth import FastModel  # must be imported before transformers/trl
from unsloth.chat_templates import train_on_responses_only
from datasets import load_dataset
from trl import SFTConfig, SFTTrainer

p = argparse.ArgumentParser()
p.add_argument("data")
p.add_argument("out")
p.add_argument("--max-steps", type=int, default=-1)
p.add_argument("--epochs", type=float, default=2)
p.add_argument("--bf16", action="store_true", help="LoRA on the bf16 base instead of 4-bit QLoRA")
p.add_argument("--rank", type=int, default=16)
p.add_argument("--batch", type=int, default=4, help="per-device batch; accumulation keeps the effective batch at 16")
a = p.parse_args()

base = os.environ.get("MODEL_DIR", "/workspace/models/Qwen3.5-9B")
model, tok = FastModel.from_pretrained(base, max_seq_length=4096, load_in_4bit=not a.bf16)
model = FastModel.get_peft_model(
    model, r=a.rank, lora_alpha=a.rank, lora_dropout=0, finetune_vision_layers=False,
    use_gradient_checkpointing="unsloth", random_state=7,
)
text_tok = getattr(tok, "tokenizer", tok)  # vision models return a processor
ds = load_dataset("json", data_files=a.data, split="train").map(
    lambda r: {"text": text_tok.apply_chat_template(r["messages"], tokenize=False)}
)
trainer = SFTTrainer(
    model=model, tokenizer=text_tok, train_dataset=ds,
    args=SFTConfig(
        dataset_text_field="text", per_device_train_batch_size=a.batch, gradient_accumulation_steps=max(1, 16 // a.batch),
        num_train_epochs=a.epochs, max_steps=a.max_steps, learning_rate=2e-4, warmup_ratio=0.05,
        logging_steps=5, save_strategy="no", bf16=True, report_to="none", output_dir=a.out + "-run",
    ),
)
trainer = train_on_responses_only(  # loss on the JSON answer only (the empty think block is template text)
    trainer, instruction_part="<|im_start|>user\n", response_part="<|im_start|>assistant\n<think>\n\n</think>\n\n"
)
trainer.train()
model.save_pretrained(a.out)
text_tok.save_pretrained(a.out)
print("saved adapter to", a.out)
