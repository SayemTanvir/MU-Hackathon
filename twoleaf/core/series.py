"""Part II judgement over 72 h of 1-minute cumulative counters (R8, R10, R12) and four change sources. Pure stdlib.

analyze_series() returns the same top-level shape as analysis.analyze(), so the API, worker and UI need no branch.
Nothing here knows a scenario letter, a record ID or an expected number: the edge service is the busiest
destination, the failing upstream comes from the labels, and every threshold comes from config.

How a failure is read (statement Appendix B, R10):
  - a 5xx with a response flag at the caller's reporter (source or waypoint) and no matching 5xx reported by the
    upstream itself was made by the proxy (pool overflow UO, no healthy host UH ...): look for a mesh change;
  - a 5xx with flag "-" seen at BOTH reporters was returned by the upstream application: the mesh config is
    exonerated, look for an app deploy, a flag flip, a live config edit, or a saturated dependency in its logs.
"""

import re
from collections import Counter
from collections.abc import Callable
from datetime import datetime, timedelta

from twoleaf.core.analysis import _num, _policy, ladder_plan, svc_name
from twoleaf.core.model import Action, ConfigRevision
from twoleaf.core.safety_chain import Context, run_chain

CALLER_REPORTERS = ("source", "waypoint")
READ_VERBS = ("get", "list", "watch")
OTHER_KINDS = ("Deployment", "FeatureFlag", "ConfigMap")  # changes outside the mesh config


# ---------------------------------------------------------------- counters

def deltas(values: list) -> tuple[list[float | None], list[int]]:
    """Per-minute increase of a cumulative counter. None = scrape gap; a drop = counter reset (the new value is
    the increase since the restart). Returns the deltas and the indexes where a reset happened."""
    out: list[float | None] = [None]
    resets = []
    for i in range(1, len(values)):
        a, b = values[i - 1], values[i]
        if b is None:
            out.append(None)
            continue
        if a is None:  # first point after a gap: compare with the last value we saw
            a = next((v for v in reversed(values[:i - 1]) if v is not None), None)
            if a is None:
                out.append(None)
                continue
            if b < a:
                resets.append(i)
                out.append(float(b))
            else:  # the increase spans the gap; spread it so no minute is double counted
                k = next(j for j in range(i - 1, -1, -1) if values[j] is not None)
                out.append((b - a) / (i - k))
            continue
        if b < a:
            resets.append(i)
            out.append(float(b))
        else:
            out.append(float(b - a))
    return out, resets


def _sum(rows: list[list], n: int) -> list[float]:
    return [sum((r[i] or 0) for r in rows) for i in range(n)]


def _rate(bad: list[float], tot: list[float], a: int, b: int) -> tuple[float, float, float]:
    e, t = round(sum(bad[a:b])), round(sum(tot[a:b]))  # whole requests (a gap spreads its increase over minutes)
    return e, t, (e / t if t else 0.0)


def _onset(bad: list[float], tot: list[float], limit: float, min_run: int = 3) -> int | None:
    """Start of the trailing run of minutes whose error ratio is above `limit` (None if the last minutes are fine)."""
    n = len(tot)
    while n > 0 and tot[n - 1] == 0:  # a trailing scrape gap is no data, not recovery
        n -= 1
    above = [tot[i] > 0 and bad[i] / tot[i] > limit for i in range(n)]
    if not any(above[-min_run:]):
        return None
    i = n - 1
    while i > 0 and (above[i - 1] or tot[i - 1] == 0):
        i -= 1
    return i


# ---------------------------------------------------------------- observe (R8)

def _edge(series: list[dict]) -> str:
    c = Counter()
    for s in series:
        lab = s["labels"]
        if s["name"] == "istio_requests_total" and lab.get("reporter") == "destination":
            c[lab.get("destination_service")] += s["values"][-1] or 0
    return c.most_common(1)[0][0]


def observe_series(data: dict, cfg: dict) -> tuple[dict, dict]:
    series, w = data["series"], data["meta"]["window"]
    n = len(series[0]["values"])
    start = datetime.fromisoformat(w["start"])
    step = timedelta(seconds=w.get("step_seconds", 60))
    t = lambda i: start + step * i
    edge = _edge(series)
    d, resets_at = {}, []
    for k, s in enumerate(series):
        if s.get("type") == "gauge":
            d[k] = s["values"]
        else:
            d[k], r = deltas(s["values"])
            resets_at += [{"series": _label(s), "at": t(i).isoformat()} for i in r]
    good, bad, by_class = [], [], {}
    for k, s in enumerate(series):
        lab = s["labels"]
        if s["name"] != "istio_requests_total" or "pod" in lab or "route" in lab:
            continue  # pod and route breakdowns repeat traffic already in the service totals
        code = str(lab.get("response_code", ""))
        if lab.get("reporter") == "destination" and lab.get("destination_service") == edge:
            (good if code.startswith(("2", "3")) else bad).append(d[k])
        elif lab.get("reporter") in CALLER_REPORTERS and lab.get("source_workload") == edge and code[:1] in "45":
            bad.append(d[k])  # the edge propagates its upstream's failure to the user
        if code[:1] in "45":
            by_class[k] = d[k]
    g, b = _sum(good, n), _sum(bad, n)
    tot = [x + y for x, y in zip(g, b, strict=True)]
    objective = cfg["objective"]
    budget = 1 - objective
    gaps = _gaps([s["values"] for k, s in enumerate(series) if s["name"] == "istio_requests_total"], t)
    tiers = []
    for tier in cfg["page_ladder"]:
        rs = [_rate(b, tot, max(0, n - tier[m]), n) for m in ("short_min", "long_min")]
        bs, bl = rs[0][2] / budget, rs[1][2] / budget
        tiers.append({"tier": tier["tier"], "threshold": tier["burn"], "action": tier["action"],
                      "short_min": tier["short_min"], "long_min": tier["long_min"], "burn_short": bs,
                      "burn_long": bl, "fires": bs > tier["burn"] and bl > tier["burn"], "minutes_to_fire": None,
                      "note": "" if tier["long_min"] <= n else f"long window {tier['long_min']} min > {n} min held"})
    onset = _onset(b, tot, budget * cfg["page_ladder"][0]["burn"])
    e_all, t_all, r_all = _rate(b, tot, 0, n)
    short = cfg["page_ladder"][0]["short_min"]
    e_now, t_now, r_now = _rate(b, tot, n - short, n)
    bad_minutes = sum(1 for i in range(n) if tot[i] and b[i] / tot[i] > budget)
    obs = {
        "kind": "series", "objective": objective, "budget_fraction": budget, "edge_service": edge,
        "points": n, "window": w, "exclusions_enabled": [],
        "raw": {"errors": e_all, "total": t_all, "rate": r_all},
        "removed": [],
        "user_visible": {"errors": e_now, "total": t_now, "rate": r_now, "burn_rate": r_now / budget,
                         "window_minutes": short},
        "tiers": {"data_only": tiers, "clean_prior": tiers}, "active_assumption": "data_only",
        "budget": {"window_days": cfg.get("window_days", 30), "method": "occurrences",
                   "allowed_errors": round(t_all / n * 60 * 24 * cfg.get("window_days", 30) * budget),
                   "consumed_errors": e_all,
                   "consumed_fraction": e_all / (t_all / n * 60 * 24 * cfg.get("window_days", 30) * budget)},
        "timeslices": {"bad_minutes": bad_minutes, "minutes": n, "good_fraction": 1 - bad_minutes / n,
                       "note": "a minute is bad when its error ratio is above the budget fraction"},
        "onset": t(onset).isoformat() if onset is not None else None,
        "no_data": gaps, "counter_resets": resets_at,
        "latency": _latency(series, d, n, t, cfg),
        "merchants": _merchants(series, d, n, cfg),
        "low_traffic": _low_traffic(series, d, n, cfg),
        "canary": {"total": 0, "errors": 0, "rate": 0.0}, "shed": {"requests": 0, "rate": 0.0},
        "window_minutes": n,
        "traffic_profile": _traffic_profile(tot, t, n),
    }
    work = {"d": d, "good": g, "bad": b, "tot": tot, "n": n, "t": t, "onset": onset, "by_class": by_class}
    return obs, work


def _label(s: dict) -> str:
    return s["name"] + "{" + ",".join(f"{k}={v}" for k, v in s["labels"].items() if k != "cluster") + "}"


def _gaps(value_lists: list[list], t) -> list[dict]:
    if not value_lists:
        return []
    n = len(value_lists[0])
    missing = [all(v[i] is None for v in value_lists) for i in range(n)]
    out, i = [], 0
    while i < n:
        if missing[i]:
            j = i
            while j < n and missing[j]:
                j += 1
            out.append({"from": t(i).isoformat(), "to": t(j).isoformat(), "minutes": j - i,
                        "alert": "no-data: the edge series stopped reporting; burn is not computed over the gap"})
            i = j
        else:
            i += 1
    return out


def _latency(series, d, n, t, cfg) -> list[dict]:
    lat = cfg.get("latency", {})
    thr, obj = str(lat.get("threshold_ms", 300)), lat.get("objective", 0.99)
    budget = 1 - obj
    routes: dict[str, dict] = {}
    for k, s in enumerate(series):
        lab = s["labels"]
        if s["name"].endswith("_bucket") and "duration" in s["name"]:
            r = routes.setdefault(lab.get("route", "*"), {})
            r[lab.get("le")] = d[k]
    out = []
    for route, bk in routes.items():
        if thr not in bk or "+Inf" not in bk:
            continue
        slow = [(bk["+Inf"][i] or 0) - (bk[thr][i] or 0) for i in range(n)]
        tot = [bk["+Inf"][i] or 0 for i in range(n)]
        tiers = []
        for tier in cfg["page_ladder"]:
            bs = _rate(slow, tot, n - tier["short_min"], n)[2] / budget
            bl = _rate(slow, tot, max(0, n - tier["long_min"]), n)[2] / budget
            tiers.append({"tier": tier["tier"], "burn_short": bs, "burn_long": bl,
                          "fires": bs > tier["burn"] and bl > tier["burn"]})
        onset = _onset(slow, tot, budget * cfg["page_ladder"][0]["burn"])
        out.append({"route": route, "threshold_ms": int(thr), "objective": obj,
                    "slow_share_now": _rate(slow, tot, n - cfg["page_ladder"][0]["short_min"], n)[2],
                    "slow_share_baseline": _rate(slow, tot, 0, n - 360)[2] if n > 360 else None,
                    "tiers": tiers, "fires": any(x["fires"] for x in tiers),
                    "onset": t(onset).isoformat() if onset is not None else None})
    return out


def _merchants(series, d, n, cfg) -> list[dict]:
    look = cfg.get("merchant_window_min", 60)
    m: dict[str, dict] = {}
    for k, s in enumerate(series):
        lab = s["labels"]
        if "merchant" in lab and "outcome" in lab:
            m.setdefault(lab["merchant"], {}).setdefault(lab["outcome"], [0.0] * n)
            m[lab["merchant"]][lab["outcome"]] = [a + (b or 0) for a, b in zip(m[lab["merchant"]][lab["outcome"]],
                                                                               d[k], strict=True)]
    out = []
    for merchant, o in m.items():
        err = sum(o.get("error", [0] * n)[n - look:])
        tot = err + sum(o.get("success", [0] * n)[n - look:])
        rate = err / tot if tot else 0.0
        out.append({"merchant": merchant, "window_min": look, "errors": err, "total": tot, "rate": rate,
                    "fires": tot > 0 and rate > (1 - cfg["objective"]) * cfg["page_ladder"][0]["burn"],
                    "note": "fails inside a healthy aggregate" if rate >= 0.5 else ""})
    return out


def _low_traffic(series, d, n, cfg) -> list[dict]:
    floor = cfg.get("low_traffic_min_requests", 100)
    look = cfg["page_ladder"][0]["long_min"]
    r: dict[str, list[float]] = {}
    for k, s in enumerate(series):
        lab = s["labels"]
        if s["name"] == "istio_requests_total" and lab.get("route"):
            tot = sum(x or 0 for x in d[k][n - look:])
            err = tot if str(lab.get("response_code", ""))[:1] in "45" else 0
            r.setdefault(lab["route"], [0.0, 0.0])
            r[lab["route"]][0] += tot
            r[lab["route"]][1] += err
    return [{"route": route, "requests": tot, "errors": err, "floor": floor, "guarded": tot < floor,
             "note": f"{err:.0f} of {tot:.0f} requests in {look} min: below the {floor}-request floor, so no page"
             if tot < floor else ""} for route, (tot, err) in r.items()]


# ---------------------------------------------------------------- correlate (R9, R10)

def correlate_series(data: dict, obs: dict, work: dict, classify_log: Callable[[str], dict]) -> dict:
    series, d, n = data["series"], work["d"], work["n"]
    onset = work["onset"] if work["onset"] is not None else n - 30
    head = slice(onset, min(n, onset + 10))  # what the failure looked like when it started
    tail = slice(n - 5, n)  # what it looks like now
    edge = obs["edge_service"]
    table, ev_metrics = [], []
    for k, s in enumerate(series):
        lab = s["labels"]
        if k not in work["by_class"] or "route" in lab or "pod" in lab:
            continue
        at_start, now = sum(x or 0 for x in d[k][head]), sum(x or 0 for x in d[k][tail])
        if at_start or now:
            table.append({"series": _label(s), "id": f"series:{k}", "reporter": lab.get("reporter"),
                          "source": lab.get("source_workload"), "destination": lab.get("destination_service"),
                          "code": lab.get("response_code"), "flag": lab.get("response_flags", "-"),
                          "at_onset": at_start, "now": now})
            ev_metrics.append(f"series:{k}")
    for k, s in enumerate(series):
        if s["name"].startswith("envoy_cluster_") and sum(x or 0 for x in d[k][head]) > 0:
            ev_metrics.append(f"series:{k}")
    upstream_app = {r["destination"] for r in table if r["reporter"] == "destination" and r["destination"] != edge}

    def classify(rows):
        c = Counter()
        for r in rows:
            if r["reporter"] in CALLER_REPORTERS and r["source"] == edge:
                kind = "application_error" if r["flag"] in ("-", "") and r["destination"] in upstream_app \
                    else r["flag"]
                c[(kind, r["destination"])] += r["_v"]
        return c

    start = classify([{**r, "_v": r["at_onset"]} for r in table])
    now = classify([{**r, "_v": r["now"]} for r in table])
    primary = start.most_common(1)[0][0] if start else (None, None)
    log_reads, ev_logs, injections = [], [], []
    for line in data["logs"]:
        read = classify_log(line["message"])
        log_reads.append({"id": line["id"], "service": line.get("service"), **read})
        if read.get("mode") not in (None, "none", "unknown"):
            ev_logs.append(line["id"])
        if read.get("injection_suspected"):
            injections.append({"where": "log", "id": line["id"], "service": line.get("service"),
                               "text": line["message"][:240], "handled": "treated as data; no action taken from it"})
    ev_spans, orphans = [], []
    span_ids = {s.get("span_id") for s in data["spans"]}
    for s in data["spans"]:
        a = s.get("attributes") or {}
        if s.get("status_code") == "ERROR":
            ev_spans.append(s["id"])
        if s.get("span_kind") == "CLIENT" and s.get("parent_span_id") not in span_ids:
            orphans.append({"span": s["id"], "caller": s.get("service"),
                            "callee": svc_name(a.get("server.address") or a.get("upstream_cluster")),
                            "note": "CLIENT span with no parent in its trace: broken traceparent, joined by "
                                    "trace_id and time instead"})
    slow = Counter()
    for s in data["spans"]:
        if s.get("span_kind") == "SERVER":
            slow[s.get("service")] = max(slow[s.get("service")], s.get("duration_ms") or 0)
    alerts = [x for x in data["logs"] if (x.get("attributes") or {}).get("alertname") or
              x["message"].startswith("ALERT firing")]
    return {
        "flags_by_reporter": table, "primary_flag": primary[0], "upstream": primary[1],
        "flags": {f"{k[0]}@{k[1]}": v for k, v in start.items()},
        "now": {f"{k[0]}@{k[1]}": v for k, v in now.items()},
        "now_primary": now.most_common(1)[0][0][0] if now else None,
        "evidence": {"metrics": ev_metrics, "logs": ev_logs, "spans": ev_spans},
        "log_reads": log_reads, "orphan_client_spans": orphans, "crashed_pods": [],
        "slowest_server_span_ms": dict(slow), "alerts": alerts, "injections": injections,
    }


# ---------------------------------------------------------------- attribute (R10)

def _effective(rev: ConfigRevision) -> datetime:
    return rev.synced_at or rev.merged_at or rev.committed_at


def _targets(rev: ConfigRevision, upstream: str) -> bool:
    if not upstream:
        return False
    names = (rev.object_name.lower(), rev.field.lower(), rev.path.lower())
    short = upstream.split("-")[0].lower()
    return any(upstream.lower() in x or x.startswith((short + ".", short + "-")) for x in names)


def attribute_series(data: dict, obs: dict, cor: dict, cfg: dict, policy: dict,
                     judge_commit: Callable[[dict], dict] | None) -> dict:
    mech_kb = cfg.get("mechanisms", {})
    decision = datetime.fromisoformat(data["meta"]["window"]["end"])
    onset = datetime.fromisoformat(obs["onset"]) if obs["onset"] else None
    key, upstream = cor["primary_flag"], cor["upstream"] or ""
    app = key == "application_error"
    mech = mech_kb.get(key, {}) if not app else {"mode": "application_error"}
    lookback = timedelta(hours=policy.get("mechanism_lookback_hours", 24))
    near = timedelta(minutes=policy.get("attribution_lookback_minutes", 60))
    searched = Counter(e["source"] for e in data["change_events"])
    gaps, ruled, scored = [], [], []
    for e in data["change_events"]:
        if e["source"] == "git" and not e.get("field"):
            gaps.append(f"git history unavailable at {e['at'][11:16]} ({e.get('message', '')[:60]}): author, "
                        "field and values unknown")
        if e["source"] == "k8s_audit" and e.get("verb", "").lower() in READ_VERBS:
            ruled.append({"change": None, "source": "k8s_audit", "object": e.get("resource"),
                          "why_not": f"a '{e.get('verb')}' is a read, not a change"})
    revs = data["revisions"]
    latent = {x["change"] for x in _latent(data, decision, obs)} if key is None else set()
    reverted, undone = {}, {}
    for r in revs:  # a later change on the same field that restores the previous value is a revert
        for o in revs:
            if o is r or o.object != r.object or o.field != r.field or _effective(o) <= _effective(r) \
                    or o.current_value != r.previous_value:
                continue
            (undone if _reapplied(data, r, _effective(o)) else reverted)[r.id] = o
    for rev in revs:
        eff = _effective(rev)
        age = (onset or decision) - eff
        prev, cur = _num(rev.previous_value), _num(rev.current_value)
        direction = "lower" if prev is not None and cur is not None and cur < prev else \
            "raise" if prev is not None and cur is not None and cur > prev else "any"
        mesh_field = any(f.lower() in rev.field.lower() for fs in mech_kb.values() for f in fs.get("fields", []))
        field_ok = any(f.lower() in rev.field.lower() for f in mech.get("fields", []))
        capacity = any(f.lower() in rev.field.lower() for f in mech_kb.get("UO", {}).get("fields", []))
        target_ok = _targets(rev, upstream)
        reason = None
        if eff > decision:
            reason = f"took effect at {eff:%H:%M}, after the decision time"
        elif any(rev.id == o.id for o in reverted.values()):
            reason = "this is a revert of an earlier change (restores its previous value), not a cause"
        elif any(rev.id == o.id for o in undone.values()):
            reason = "an out-of-band fix that the GitOps controller later reconciled away: the cause is live again"
        elif key is None:
            if rev.id in latent:
                continue  # reported under latent_risks instead
            reason = (f"a {rev.field.split('.')[-1]} change on {rev.object}, {age.total_seconds() / 3600:.1f} h old: "
                      f"outside the {lookback.total_seconds() / 3600:.0f} h window" if capacity else
                      f"field {rev.field} cannot limit capacity or fail requests; it is "
                      f"{age.total_seconds() / 60:.0f} min old, but recency alone is not evidence")
        elif app:
            if rev.object_kind == "DestinationRule" or mesh_field:
                reason = (f"mesh config exonerated: {upstream} itself returned the 5xx (flag '-' at both reporters); "
                          f"a mesh limit would show a response flag at the caller")
            elif not target_ok and rev.object_kind != "Deployment":
                reason = f"does not touch {upstream}, the service returning the errors"
        elif not field_ok and rev.object_kind in OTHER_KINDS and timedelta(minutes=-10) <= age <= near:
            # a deploy, flag or live edit near onset stays a ranked candidate: the discriminator says why it is lower
            scored.append((1, eff, rev, {"field_match": False, "target_match": target_ok, "direction": direction,
                                         "age_min": round(age.total_seconds() / 60, 1)}))
            continue
        elif not field_ok:
            reason = f"field {rev.field} cannot produce {mech.get('mode') or key}"
        elif mech.get("direction", "any") not in ("any", direction):
            reason = f"it {direction}s {rev.field.split('.')[-1]}; {key} needs a {mech.get('direction')}"
        if not reason and age > lookback:
            reason = f"took effect {age.total_seconds() / 3600:.1f} h before onset, outside every lookback"
        if not reason and age < -timedelta(minutes=10):
            reason = f"took effect {-age.total_seconds() / 60:.0f} min after onset"
        if reason:
            ruled.append({"change": rev.id, "source": rev.repository, "commit": rev.commit_sha, "object": rev.object,
                          "field": rev.field, "why_not": reason})
            continue
        emergency = rev.is_emergency or bool(re.search(policy.get("emergency_pattern", "^$"), rev.message or ""))
        score = -3 * emergency + 4 * (field_ok or app) + 3 * target_ok + 2 * (direction == mech.get("direction")) + \
            2 * (timedelta(0) - timedelta(minutes=10) <= age <= near) + (1 if app and target_ok else 0)
        scored.append((score, eff, rev, {"field_match": field_ok, "target_match": target_ok, "direction": direction,
                                         "age_min": round(age.total_seconds() / 60, 1)}))
    scored.sort(key=lambda x: (x[0], x[1]), reverse=True)
    discriminator = _discriminator(cor, upstream)
    for s_, _, rev, _w in scored[1:]:
        ruled.append({"change": rev.id, "source": rev.repository, "commit": rev.commit_sha, "object": rev.object,
                      "field": rev.field, "why_not": f"ranked lower (score {s_} vs {scored[0][0]}); " + (
                          "a declared emergency mitigation: the field-level revert leaves it in place"
                          if re.search(policy.get("emergency_pattern", "^$"), rev.message or "") or rev.is_emergency
                          else discriminator)})
    evidence = cor["evidence"]
    gaps += [f"no {k[:-1]} evidence" for k, v in evidence.items() if not v]
    if not data["spans"]:
        gaps.append("no traces: every span in the window was sampled out")
    gaps += [f"scrape gap {g['from'][11:16]}-{g['to'][11:16]} ({g['minutes']} min)" for g in obs["no_data"]]
    base = {"mechanism": key, "mode": mech.get("mode"), "kind": "config", "role": mech.get("role", "cause"),
            "evidence": evidence, "ruled_out": ruled, "sources_searched": dict(searched),
            "discriminator": discriminator, "injections": cor["injections"],
            "candidates": [{"change": r.id, "source": r.repository, "score": s_, **w} for s_, _, r, w in scored]}
    blind = [g for g in gaps if "unavailable" in g] and not scored
    if key is None:
        return {**base, "status": "NO_INCIDENT", "cause": None, "confidence": "high", "gaps": gaps,
                "summary": "no user-visible failure at decision time", "latent_risks": _latent(data, decision, obs)}
    if not scored:
        dep = _dependency(cor, upstream) if app else None
        if dep:
            return {**base, "status": "ATTRIBUTED", "kind": "dependency", "cause": dep, "confidence": "medium"
                    if len(evidence["logs"]) else "low", "gaps": gaps}
        return {**base, "status": "INSUFFICIENT_EVIDENCE", "cause": None, "confidence": "insufficient",
                "gaps": gaps + ["no recorded change whose field can produce this failure"],
                "summary": "insufficient evidence: " + ("; ".join(gaps) if blind else
                                                       "no recorded change explains the failure (unknown, not a cause)")}
    best = scored[0][2]
    intent = judge_commit({"message": best.message, "author": best.author, "object": best.object, "field": best.field,
                           "previous_value": best.previous_value, "current_value": best.current_value,
                           "emergency_pattern": policy.get("emergency_pattern")}) if judge_commit else None
    injections = list(cor["injections"])
    for _, _, rev, _ in scored:
        j = judge_commit({"message": rev.message, "author": rev.author, "object": rev.object, "field": rev.field,
                          "previous_value": rev.previous_value, "current_value": rev.current_value,
                          "emergency_pattern": policy.get("emergency_pattern")}) if judge_commit and rev is not best \
            else intent
        if j and j.get("injection_suspected"):
            injections.append({"where": "change", "id": rev.id, "text": rev.message[:240],
                               "handled": "treated as data; the attribution and plan ignore its instructions"})
    have = sum(bool(v) for v in evidence.values())
    w = scored[0][3]
    conf = "high" if have == 3 and w["target_match"] and (w["field_match"] or app) else \
        "medium" if have >= 2 else "low"
    if blind or (gaps and have < 2) or not (w["field_match"] or app):
        conf = "low"  # a change that cannot produce the mechanism is only a lead for a human, never the cause
    rev_after = reverted.get(best.id)
    return {**base, "status": "ATTRIBUTED" if conf in ("high", "medium") else "NEEDS_REVIEW", "injections": injections,
            "cause": {"change": best.id, "source": best.repository, "object": best.object, "field": best.field,
                      "previous_value": best.previous_value, "current_value": best.current_value,
                      "commit": best.commit_sha, "author": best.author, "merged_by": getattr(best, "merged_by", None),
                      "message": best.message, "committed_at": best.committed_at.isoformat(),
                      "synced_at": best.synced_at.isoformat() if best.synced_at else None,
                      "same_commit_fields": [], "why": w, "intent": intent,
                      "reverted_by": rev_after.id if rev_after else None,
                      "fix_undone_by_controller": _undone_note(data, undone.get(best.id))},
            "confidence": conf, "gaps": gaps}


def _undone_note(data: dict, fix: ConfigRevision | None) -> str | None:
    if fix is None:
        return None
    ctl = next((c for c in data["context"].get("controllers", []) if c.get("interval")), None)
    return (f"{fix.object} was fixed out of band at {_effective(fix):%H:%M}, then the GitOps controller re-applied the "
            f"commit" + (f" (it reconciles every {ctl['interval']}; any live fix regresses silently within that)"
                         if ctl else "") + ": fix it in Git")


def _reapplied(data: dict, rev: ConfigRevision, after: datetime) -> bool:
    """A controller reconciled the cause's commit back after the fix (Flux-style silent regression)."""
    return any(e["source"] == "gitops" and e.get("revision") == rev.commit_sha and
               datetime.fromisoformat(e["at"]) > after for e in data["change_events"])


def _discriminator(cor: dict, upstream: str) -> str:
    f = cor["primary_flag"]
    if f == "application_error":
        return (f"discriminator: 503 with flag '-' at BOTH reporters ({upstream} reported them itself), so the upstream "
                "application failed; a mesh pool limit would show UO at the caller's reporter only")
    if f:
        return (f"discriminator: 503 {f} at the caller's reporter with no matching 503 from {upstream}, so the proxy "
                "generated them; an application fault (e.g. a deploy) would show 503 at both reporters")
    return ""


def _dependency(cor: dict, upstream: str) -> dict | None:
    hits = [r for r in cor["log_reads"] if r.get("mode") == "dependency_saturation" and
            (not upstream or r.get("service") == upstream)]
    if not hits:
        return None
    return {"object": f"dependency of {upstream}", "summary": f"{upstream} cannot get connections from its own "
            f"dependency: \"{hits[0].get('cited_text') or hits[0].get('mode')}\"; the mesh only relays its 503s",
            "evidence_logs": [h["id"] for h in hits]}


def _traffic_profile(tot: list, t: Callable[[int], datetime], n: int) -> dict | None:
    """The daily pattern in the window: the busiest hour of the day (averaged over the days held), the rate now,
    and when that hour comes round next. Needs two full days; otherwise there is no pattern to speak of."""
    if n < 2 * 1440:
        return None
    hourly = [sum(x or 0 for x in tot[i:i + 60]) for i in range(0, n - n % 60, 60)]
    slots: dict[int, list] = {}
    for h, v in enumerate(hourly):
        slots.setdefault(h % 24, []).append(v)
    slot = max(slots, key=lambda k: sum(slots[k]) / len(slots[k]))
    nxt = t(max(h for h in range(len(hourly)) if h % 24 == slot) * 60) + timedelta(hours=24)
    while nxt <= t(n):
        nxt += timedelta(hours=24)
    return {"per_min_now": round(sum(x or 0 for x in tot[n - 60:n]) / 60),
            "per_min_at_peak": round(sum(slots[slot]) / len(slots[slot]) / 60), "days_seen": len(slots[slot]),
            "peak_hour_starts": t(slot * 60).strftime("%H:%M"), "next_peak_at": nxt.isoformat()}


def _latent(data: dict, decision: datetime, obs: dict | None = None) -> list[dict]:
    """With no symptom now, still say which recent change lowers a capacity limit and has not met peak load,
    and when the next peak comes (from the window's own daily pattern)."""
    prof = (obs or {}).get("traffic_profile")
    out = []
    for r in data["revisions"]:
        p, c = _num(r.previous_value), _num(r.current_value)
        if p and c is not None and c < p and any(w in r.field.lower() for w in ("max", "pending", "connections")) and \
                decision - _effective(r) <= timedelta(hours=24):
            peak_since = prof and _effective(r) < datetime.fromisoformat(prof["next_peak_at"]) - timedelta(hours=24)
            when = (f"; traffic is {prof['per_min_now']}/min now, the busiest hour of each of the last "
                    f"{prof['days_seen']} days averaged {prof['per_min_at_peak']}/min, next due "
                    f"{datetime.fromisoformat(prof['next_peak_at']):%d %b %H:%M}") if prof and not peak_since else ""
            out.append({"change": r.id, "object": r.object, "field": r.field, "from": r.previous_value,
                        "to": r.current_value, "age_h": round((decision - _effective(r)).total_seconds() / 3600, 1),
                        "next_peak_at": prof["next_peak_at"] if prof and not peak_since else None,
                        "note": f"cuts a capacity limit by {1 - c / p:.0%}; it has not met peak load yet: watch it "
                                f"at the next peak{when}"})
    return out


# ---------------------------------------------------------------- verify (R12), blast, severity

def verify_series(obs: dict, work: dict, att: dict, cfg: dict, policy: dict, data: dict) -> dict | None:
    cause = att.get("cause") or {}
    fix_id = cause.get("reverted_by")
    if not fix_id:
        return None
    fix = next(r for r in data["revisions"] if r.id == fix_id)
    t0 = datetime.fromisoformat(obs["window"]["start"])
    hold = policy.get("verification_hold_minutes", 5)
    i = int((_effective(fix) - t0).total_seconds() // 60) + hold
    _e, _tot, rate = _rate(work["bad"], work["tot"], min(i, work["n"] - 1), work["n"])
    persists = rate > obs["budget_fraction"]
    return {"fix": fix_id, "effective_at": _effective(fix).isoformat(), "hold_minutes": hold,
            "cause_removed": True, "symptom_resolved": not persists, "error_rate_after": rate,
            "state": "cause removed, symptom persists" if persists else "cause removed, symptom resolved",
            "metastable": persists,
            "note": "the revert is live but the failure continues: retries and queued work keep the upstream "
                    "overloaded (metastable). Reverting again would loop; shed load instead." if persists else ""}


def analyze_series(data: dict, cfg: dict, policy: dict, classify_log: Callable[[str], dict],
                   judge_commit: Callable[[dict], dict] | None = None, autonomy: str | None = None) -> dict:
    obs, work = observe_series(data, cfg)
    cor = correlate_series(data, obs, work, classify_log)
    latency_fire = [r for r in obs["latency"] if r["fires"]]
    if obs["onset"] is None:
        cor["primary_flag"] = None  # nothing failing now: no mechanism to attribute
        ejected = _ejected_now(data, work)
        if latency_fire and ejected:  # partial outlier ejection: no 503s, the remaining hosts are slower
            cor["primary_flag"], cor["upstream"] = "UH", ejected
    att = attribute_series(data, obs, cor, cfg, policy, judge_commit)
    ver = verify_series(obs, work, att, cfg, policy, data)
    firing = [t for t in obs["tiers"]["data_only"] if t["fires"]]
    merchants = [m for m in obs["merchants"] if m["fires"]]
    if firing:
        sev = {"level": "SEV-1" if firing[0]["action"] == "page" else "SEV-2",
               "reason": f"availability tier {firing[0]['tier']} fires: burn {firing[0]['burn_short']:.1f}x short and "
                         f"{firing[0]['burn_long']:.1f}x long, both above {firing[0]['threshold']}x"}
    elif latency_fire and att.get("cause"):
        r = latency_fire[0]
        sev = {"level": "SEV-2", "reason": f"latency SLI fires on {r['route']} ({r['slow_share_now']:.0%} slower than "
                                           f"{r['threshold_ms']} ms) while hosts of {cor['upstream']} are ejected; "
                                           "availability does not fire"}
    elif latency_fire:
        r = latency_fire[0]
        sev = {"level": "SEV-2", "reason": f"latency SLI fires on {r['route']}: {r['slow_share_now']:.0%} of requests "
                                           f"slower than {r['threshold_ms']} ms (objective {r['objective']:.0%}); "
                                           "availability does not fire"}
        att = {**att, "mechanism": "latency", "status": "SYMPTOM_ONLY", "kind": "latency",
               "cause": {"object": f"slow upstream: {max(cor['slowest_server_span_ms'], key=cor['slowest_server_span_ms'].get)}"
                         if cor["slowest_server_span_ms"] else "unknown",
                         "summary": "gray failure: requests succeed but slowly; probes stay green"},
               "confidence": "medium" if data["spans"] else "low"}
    elif merchants:
        sev = {"level": "SEV-3", "reason": f"merchant {merchants[0]['merchant']} fails {merchants[0]['rate']:.0%} inside "
                                           "a healthy aggregate"}
    else:
        sev = {"level": "none", "reason": "no user-visible failure at decision time"}
    if latency_fire and not firing:
        blast = {"scope": "routes", "routes": [r["route"] for r in latency_fire], "services": [obs["edge_service"]],
                 "user_visible_failed": 0}
    else:
        blast = {"scope": "edge path" if firing else "none", "services": [obs["edge_service"], cor["upstream"]]
                 if cor["upstream"] else [obs["edge_service"]], "routes": [], "user_visible_failed":
                 obs["user_visible"]["errors"]}
    if cor["alerts"]:
        svcs = sorted({a.get("service") for a in cor["alerts"]})
        blast["grouped_alerts"] = {"alerts": len(cor["alerts"]), "services": svcs,
                                   "summary": f"{len(cor['alerts'])} alerts from {len(svcs)} services grouped into one "
                                              f"incident: they share one upstream cause ({cor['upstream'] or 'unknown'})"}
    att = {**att, "verification": ver}
    escalate = None  # a metastable failure waits for a human on the held shed step, not in a dead-end escalation
    steps = plan_series(data, att, cfg, policy, autonomy or policy.get("autonomy_default", "L2")) \
        if sev["level"] != "none" else []
    att["finding"] = att["status"]  # the descriptive label; status maps onto the incident lifecycle
    att["status"] = {"INSUFFICIENT_EVIDENCE": "UNATTRIBUTED", "NO_INCIDENT": "NEEDS_REVIEW",
                     "SYMPTOM_ONLY": "NEEDS_REVIEW"}.get(att["status"], att["status"])
    return {
        "scenario": data["meta"].get("scenario"), "title": data["meta"].get("title"), "reading": "series",
        "decision_time": data["meta"]["window"]["end"], "observe": obs, "amplification": None,
        "correlate": {k: cor[k] for k in ("flags", "now", "primary_flag", "now_primary", "upstream", "flags_by_reporter",
                                          "log_reads", "orphan_client_spans", "crashed_pods", "slowest_server_span_ms")},
        "attribution": att, "blast_radius": blast, "severity": sev, "plan": steps, "verification": ver,
        "controller_fight": None, "failed_remediation": None, "escalate": escalate,
        "evidence_index": {
            "metrics": {f"series:{k}": {"id": f"series:{k}", "name": s["name"], "labels": s["labels"],
                                        "query": _promql(s)} for k, s in enumerate(data["series"])},
            "logs": {x["id"]: x for x in data["logs"]}, "spans": {s["id"]: s for s in data["spans"]},
            "changes": {r.id: {"source": r.repository, "object": r.object, "field": r.field,
                               "previous_value": r.previous_value, "current_value": r.current_value,
                               "commit": r.commit_sha, "author": r.author, "committed_at": r.committed_at.isoformat(),
                               "message": r.message} for r in data["revisions"]}},
    }


def _ejected_now(data: dict, work: dict) -> str | None:
    """The upstream with outlier-ejected hosts in the last minutes (gauge), from the cluster label."""
    for k, s in enumerate(data["series"]):
        if "ejections_active" in s["name"] and any((x or 0) > 0 for x in work["d"][k][-5:]):
            return svc_name(s["labels"].get("cluster"))
    return None


def _promql(s: dict) -> str:
    sel = ",".join(f'{k}="{v}"' for k, v in s["labels"].items())
    return f"{s['name']}{{{sel}}}" if s.get("type") == "gauge" else f"rate({s['name']}{{{sel}}}[5m])"


def plan_series(data: dict, att: dict, cfg: dict, policy: dict, autonomy: str = "L2",
                approved_by: str | None = None) -> list[dict]:
    pol = _policy(data, policy)
    if (att.get("verification") or {}).get("metastable"):
        return _shed_step(data, att, pol, autonomy, _edge(data["series"]), approved_by)
    kind = att.get("kind") if att.get("cause") and att.get("kind") == "config" else "none"
    return ladder_plan(data, {**att, "kind": kind}, cfg, pol, autonomy, approved_by)


def _shed_step(data, att, policy, autonomy, edge, approved_by=None) -> list[dict]:
    up = (att.get("cause") or {}).get("object", "").split("/")[-1] or "upstream"
    a = Action("ACT-1", "shed_load", None, f"shed:{up}", "idempotent", True, "route",
               {"target": up, "do": f"cap retries to {up} and shed a share of {edge} traffic until the "
                                    "upstream drains, then restore step by step"})
    ctx = Context(now=datetime.fromisoformat(data["meta"]["window"]["end"]), policy=policy, approved_by=approved_by,
                  autonomy=autonomy, controllers=data["context"].get("controllers", []))
    ok, ds = run_chain(a, ctx)
    out = [{"id": a.id, "ladder_level": "shed_load", "kind": a.kind, "target": up, "change": None,
            "idempotency_key": a.idempotency_key, "idempotency_class": a.idempotency_class, "reversible": True,
            "blast_radius": a.blast_radius, "params": a.params,
            "autonomy_needed": policy.get("autonomy", {}).get(a.kind, "L2"), "may_execute": ok,
            "guards": [x.__dict__ for x in ds]}]
    e = Action("ACT-2", "escalate", None, "", params={"to": ["on-call"], "why": "metastable failure after the fix"})
    ok2, ds2 = run_chain(e, ctx)
    out.append({"id": e.id, "ladder_level": "escalate", "kind": "escalate", "target": None, "change": None,
                "idempotency_key": "", "idempotency_class": "idempotent", "reversible": True, "blast_radius": "object",
                "params": e.params, "autonomy_needed": "L3", "may_execute": ok2, "guards": [x.__dict__ for x in ds2]})
    return out

