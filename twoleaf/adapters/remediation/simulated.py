"""Remediation adapter: a simulated mesh + GitOps target. Nothing here touches a real cluster.

apply() changes a "live" copy of the mesh objects (a revert sets the fields back; a revert PR is opened,
merged and synced; a refresh replaces the pod). verify() replays the stored traffic as it would look after
the fix and recomputes the user-visible indicator with the same exclusions, so the answer comes from data:
  - the failures the cause explains are cleared (canary route -> canary failures, rate limit -> shed requests,
    pod -> its crash errors, connection limits -> plain upstream errors);
  - an amplifier (retries) only loses its extra attempts: the first attempt still fails, so the cause can be
    removed while the symptom persists, which is exactly what verification must be able to say.
Every result is labelled "simulated".
"""

import copy
from collections.abc import Callable
from dataclasses import replace
from types import SimpleNamespace

from twoleaf.core.sli import compute_sli

AMPLIFIERS = {"URX"}


def initial_live(data: dict) -> dict:
    """What is live at decision time: the newest value of every changed field (or a remediation's value)."""
    objects: dict[str, dict] = {}
    for r in sorted(data["revisions"], key=lambda r: r.synced_at or r.merged_at or r.committed_at):
        objects.setdefault(r.object, {})[r.field] = r.current_value
    ra = data["context"].get("remediation_attempt")
    if ra and ra.get("target") in objects:
        for f in objects[ra["target"]]:
            if f.endswith("maxConnections"):
                objects[ra["target"]][f] = ra.get("applied_value")
    return {"objects": objects, "replaced_pods": [], "prs": [], "history": []}


# Failures confined to one slice of traffic: the slice the mechanism explains, named for the verification summary.
CONFINED = {"canary": ("canary failures", lambda r: r.is_canary),
            "RL": ("requests shed by the mesh", lambda r: r.mesh_rejected)}


def after_fix(data: dict, att: dict) -> list:
    """The stored requests as they would look once the attributed cause is gone."""
    mech = att.get("mechanism")
    out = []
    for r in data["requests"]:
        if mech in AMPLIFIERS:
            if r.attempt_number > 1:
                continue  # without retries the extra attempts are never sent
            out.append(r)
            continue
        failed = r.outcome != "success"
        cleared = failed and (
            (mech == "canary" and r.is_canary)
            or (mech == "RL" and r.mesh_rejected)
            or (mech not in ("canary", "RL") and not r.is_canary and not r.mesh_rejected and r.attempt_number == 1))
        out.append(replace(r, outcome="success", mesh_rejected=False) if cleared else r)
    return out


class SimulatedRemediation:
    def __init__(self, load_data: Callable[[str], dict]):
        self.load_data = load_data

    def apply(self, incident: dict, step: dict, live: dict) -> dict:
        data = self.load_data(incident["scenario_key"])
        live = live or initial_live(data)
        target = step.get("target")
        before = dict(live["objects"].get(target, {}))
        if step["kind"] == "refresh":
            live["replaced_pods"].append(target)
            note = f"simulated: deleted pod {target}; its ReplicaSet started a fresh replica"
        elif step["kind"] in ("roll_back", "open_revert_pr"):
            fields = step["params"].get("fields", [])
            for f in fields:
                live["objects"].setdefault(target, {})[f["field"]] = f["to"]
            changed = ", ".join(f"{f['field']} {f['from']} -> {f['to']}" for f in fields)
            if step["kind"] == "open_revert_pr":
                pr = {"number": 100 + len(live["prs"]) + 1, "reverts": step["params"].get("commit"),
                      "fields": fields, "status": "merged and synced"}
                live["prs"].append(pr)
                note = f"simulated: revert PR #{pr['number']} opened ({changed}), approved, merged; the GitOps " \
                       "controller synced it, so self-heal now keeps the good value"
            else:
                note = f"simulated: applied the previous value ({changed})"
        else:
            note = f"simulated: {step['kind']} recorded; nothing to change on the mesh"
        live["history"].append({"action": step["id"], "kind": step["kind"], "target": target})
        return {"before": before, "after": dict(live["objects"].get(target, {})), "live": live, "note": note}

    def preview(self, incident: dict, step: dict, live: dict) -> dict:
        """What the step would do, measured on the stored traffic with the fix applied to a copy of the live
        state: nothing is applied, stored or committed (the base apply, never a subclass that writes to Git)."""
        out = SimulatedRemediation.apply(self, incident, step, copy.deepcopy(live) if live else None)
        return {**self.verify(incident, out["live"]), "values_before": out["before"], "values_after": out["after"]}

    def history(self, key: str) -> dict | None:
        return None  # no Git here

    def publish(self, incident: dict, path: str, text: str, message: str, author: str) -> dict | None:
        return None

    def verify(self, incident: dict, live: dict) -> dict:
        data = self.load_data(incident["scenario_key"])
        an = incident["analysis"]
        att, obs = an["attribution"], an["observe"]
        cause = att.get("cause") or {}
        live = live or initial_live(data)
        if att.get("mechanism") == "pod_crash":
            removed = cause.get("object") in live["replaced_pods"]
            values = {"replaced_pods": live["replaced_pods"]}
        else:
            want = {cause.get("field"): cause.get("previous_value")}
            want.update({f["field"]: f["previous_value"] for f in cause.get("same_commit_fields", [])})
            have = live["objects"].get(cause.get("object"), {})
            removed = bool(cause) and all(have.get(k) == v for k, v in want.items())
            values = {cause.get("object"): have}
        budget = obs["budget_fraction"]
        pre = obs["user_visible"]
        if data.get("series"):  # counters: the error class the cause explains goes away, every other class stays
            cls = f"{att.get('mechanism')}@{an['correlate'].get('upstream')}"
            explained = an["correlate"].get("now", {}).get(cls, 0) if removed else 0
            errs = max(0.0, pre["errors"] - explained)
            post = SimpleNamespace(errors=errs, total=pre["total"], rate=errs / pre["total"] if pre["total"] else 0.0)
        else:
            post = compute_sli(after_fix(data, att) if removed else data["requests"], obs["exclusions_enabled"])
        confined = None
        if not data.get("series") and att.get("mechanism") in CONFINED:
            what, hit = CONFINED[att["mechanism"]]
            rows = after_fix(data, att) if removed else data["requests"]
            confined = {"what": what, "before": sum(1 for r in data["requests"] if r.outcome != "success" and hit(r)),
                        "after": sum(1 for r in rows if r.outcome != "success" and hit(r))}
        resolved = removed and post.rate <= budget
        if resolved:
            summary = f"indicator {pre['rate']:.2%} -> {post.rate:.3%} (budget {budget:.2%}): recovered"
        elif removed and confined and confined["after"] == 0:
            summary = (f"{confined['what']} {confined['before']:,} -> 0: this cause is gone, but {post.rate:.2%} of "
                       f"requests still fail for another reason (burn {post.rate / budget:.1f}x, budget {budget:.2%}); "
                       "that failure was there before and this change does not explain it")
        elif removed:
            summary = f"cause removed, but the indicator is still {post.rate:.2%} (budget {budget:.2%})"
        else:
            summary = "the cause is still live; the indicator has not moved"
        return {"simulated": True, "cause_removed": removed, "symptom_resolved": resolved, "live_values": values,
                "before": {"rate": pre["rate"], "burn_rate": pre["burn_rate"]},
                "after": {"rate": post.rate, "burn_rate": post.rate / budget, "errors": post.errors,
                          "total": post.total},
                "confined": confined,
                "method": "stored traffic replayed with the attributed cause removed, same exclusions",
                "summary": summary}
