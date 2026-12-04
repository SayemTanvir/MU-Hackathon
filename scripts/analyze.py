"""Print TWOLEAF's judgement for scenarios without starting the server (rules reasoning, no network).

    uv run python scripts/analyze.py              # A-H, corrected reading
    uv run python scripts/analyze.py A D --reading part1
    uv run python scripts/analyze.py --file my-fixture.json
"""

import argparse

from twoleaf.adapters.fixtures.loader import load
from twoleaf.adapters.reasoning.tasks import commit_rules, log_rules
from twoleaf.app.config import fixture_path, read_config
from twoleaf.core.analysis import analyze


def show(path) -> None:
    c = read_config()
    a = analyze(load(path), {**c["slo"], "mechanisms": c["mechanisms"]}, c["policy"], log_rules, commit_rules)
    o, at = a["observe"], a["attribution"]
    cause = at.get("cause") or {}
    uv = o["user_visible"]
    print(f"\n== {a['scenario']} {a['title']} ({a['reading']})")
    print(f"   indicator {uv['errors']}/{uv['total']} = {uv['rate']:.2%}, burn {uv['burn_rate']:.1f}x; "
          f"removed {[(r['rule'], r['requests']) for r in o['removed'] if r['requests']]}")
    print(f"   {a['severity']['level']}: {a['severity']['reason']}")
    print(f"   cause ({at['confidence']}): {cause.get('object')} {cause.get('field', '')} "
          f"{cause.get('previous_value', '')} -> {cause.get('current_value', '')} {cause.get('commit', '')}")
    for r in at["ruled_out"]:
        print(f"   ruled out {r['change']}: {r['why_not']}")
    for s in a["plan"]:
        stop = next((g for g in s["guards"] if g["verdict"] != "pass"), None)
        print(f"   plan {s['id']} {s['kind']} {s['target']}: " +
              (f"{stop['guard']} {stop['verdict']}: {stop['reason']}" if stop else "may run now"))
    if a["escalate"]:
        print(f"   ESCALATE: {a['escalate']}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("scenarios", nargs="*", default=list("ABCDEFGH"))
    ap.add_argument("--reading", default="corrected", choices=["corrected", "part1", "variants"])
    ap.add_argument("--file")
    a = ap.parse_args()
    for p in [a.file] if a.file else [fixture_path(s, a.reading) for s in a.scenarios]:
        show(p)


if __name__ == "__main__":
    main()
