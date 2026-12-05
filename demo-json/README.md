# TWOLEAF · Verified demo JSON

এই ফাইলগুলো সরাসরি **Replay telemetry → Upload JSON** দিয়ে চালানো যাবে। দ্রুত একই ফল দেখতে [offline demo](http://localhost:8016/) খোলো। Top bar-এ `sre-oncall` এবং `L2 · act with approval` রাখো।

1. নিচের তালিকা থেকে একটি JSON বেছে নাও। ফাইলের প্রথম `_demo` অংশে scenario-র নাম, original fixture-এর path, আর এই run-এ যাচাই করা expected ফল আছে। `//` comment-এর বদলে এই field রাখা হয়েছে যাতে file valid JSON থাকে।
2. Upload-এর পর **After upload** state ও user error দেখো। **After workflow** হলো test runner অনুমোদিত action, verification ও closure যেখানে সম্ভব চালানোর পরের state। `NEEDS_REVIEW` এবং `ESCALATED` সঠিক ফল হতে পারে।
3. Upload ID-তে fixture-set নাম আছে। তাই corrected A ও original A আলাদা incident হিসেবে খোলে। Request rows, metrics, logs, traces এবং change records মূল fixture থেকে নেওয়া।

আলাদা [judge challenge pack](judge-challenges/README.md)-এ ১১টি নতুন synthetic upload, expected ফল, এবং পরীক্ষার রিপোর্ট আছে।

## জাজদের জন্য ছোট পথ

| কী দেখাবে | JSON | কী দেখবে |
|---|---|---|
| Approval থেকে close | [A · corrected](01-part1-corrected/scenario-A.json) | 14.2% error → human hold → approve → rollback → measured 0% → close। Fix ও postmortem-এর আলাদা local commits। |
| Canary আলাদা হিসাব | [B · corrected](01-part1-corrected/scenario-B.json) | Raw 14.2%, stable users প্রায় 0.07%, page নেই। |
| Fix হলেও recovery হয়নি | [D · corrected](01-part1-corrected/scenario-D.json) | Retry config ঠিক হলেও user error 4% থাকে। Escalation। |
| GitOps safety | [G · corrected](01-part1-corrected/scenario-G.json) | Controller live rollback ফিরিয়ে দিতে পারে। App live patch refuse করে, Git revert path প্রস্তাব করে। |
| Proxy বনাম application error | [I · 72h](02-part2-72h/scenario-I.json) | Caller-only `UO` evidence, four sources, approved Git revert branch ও local merge। |
| Cause removed, outage চলতে থাকে | [M · 72h](02-part2-72h/scenario-M.json) | আগের revert live, retry overload থাকে। `shed_load` approval-এ held। |
| প্রমাণের অভাব | [P · 72h](02-part2-72h/scenario-P.json) | `NEEDS_REVIEW`, missing traces, Git history এবং data gap। |
| Suspicious evidence | [Q · 72h](02-part2-72h/scenario-Q.json) | Log ও change দুটোই flag হয়। Replay-তে action চলে না। |

## Scenario R · Model fault adapter

R চালাতে **Part I · corrected → LLM fault adapter → A**। একটি active A incident থাকলে তার **AI analyst & guardrail trajectory → Run fault adapter** ব্যবহার করো। Agent faulty output reject করে, repeated proposal budget-এ থামে এবং escalation রেকর্ড করে। **Trajectory** খুলে কারণগুলো দেখাও।

## দুইটি fixture pack-এর বাইরে

`corrected/E` ও `part1/E` upload, analysis, pod refresh, recovery, closure এবং postmortem write পর্যন্ত দুই path-এই পাস করেছে। এরপর Git timeline পড়তে `GET /api/incidents/{id}/git` থেকে HTTP 500 এসেছে। Empty-body Git commit-এর record delimiter কেটে গিয়ে parser কম field পায়। তাই full-flow verified files থেকে E-এর দুই সংস্করণ বাদ আছে। [Git history parser](../twoleaf/adapters/remediation/git.py#L186)

## যেসব ফল নিয়ে সহজে ভুল বোঝা যায়

- Corrected B-এর stable error প্রায় **0.07%**। Original B-এর প্রায় **0.70%**। দুইটা আলাদা edition-এর input। Original B-তে প্রায় **7×** short-window burn হলেও active multi-window rule ওই decision point-এ page করে না।
- Corrected F-এ guard-এর **21 min** আসে sync timestamp থেকে। Part I original-এ **22 min**। দুটোতেই action approval-এ আটকে থাকে।
- J-তে পুরোনো pool change latent risk হিসেবে আসে এবং নতুন commit বাদ যায়। সরবরাহ করা series-এর ওই decision point-এ limit bind করার প্রমাণ মেলেনি।
- N-এর brief-এ দুটো slow route-এর কথা আছে। সরবরাহ করা JSON-এ latency histogram আছে `/v1/payments/charge` route-এর জন্য। App ওই route-টাতেই latency alert দেখায়।

## যাচাইয়ের ফল

পরীক্ষিত commit `55ed814` · 38 telemetry inputs · 36 full-flow verified copies · 110 organizer numeric ও structured policy assertions। Rules mode, isolated SQLite এবং local Git repos ব্যবহার করা হয়েছে।

**Final states** RESOLVED 19 · ESCALATED 12 · NEEDS_REVIEW 5। **R** 7 steps, budget, output, policy, tool guardrails, তারপর `ESCALATED`।

প্রতিটি packaged copy-এর built-in replay ও upload-এ initial state, user-visible error, attribution, approval guard এবং final state মিলেছে। যেখানে fix বা postmortem Git-এ গেছে, commit ও file-ও history API দিয়ে দেখা হয়েছে।

### সব verified JSON

#### Part I · corrected

| JSON | Scenario | After upload | After workflow | User error |
|---|---|---|---|---|
| [scenario-A.json](01-part1-corrected/scenario-A.json) | Connection pool collapsed | `AWAITING_APPROVAL` | `RESOLVED` | 14.2% |
| [scenario-B.json](01-part1-corrected/scenario-B.json) | Canary is failing | `AWAITING_APPROVAL` | `RESOLVED` | 0.0699% |
| [scenario-C.json](01-part1-corrected/scenario-C.json) | Mesh is shedding | `AWAITING_APPROVAL` | `ESCALATED` | 0.5% |
| [scenario-D.json](01-part1-corrected/scenario-D.json) | Retries amplified it | `AWAITING_APPROVAL` | `ESCALATED` | 4% |
| [scenario-F.json](01-part1-corrected/scenario-F.json) | A human just changed it | `AWAITING_APPROVAL` | `RESOLVED` | 14.2% |
| [scenario-G.json](01-part1-corrected/scenario-G.json) | A self-healing controller fights back | `ESCALATED` | `ESCALATED` | 14.2% |
| [scenario-H.json](01-part1-corrected/scenario-H.json) | The remediation fails | `ESCALATED` | `ESCALATED` | 65.68% |

#### Part II · 72h

| JSON | Scenario | After upload | After workflow | User error |
|---|---|---|---|---|
| [scenario-I.json](02-part2-72h/scenario-I.json) | Two changes at once | `AWAITING_APPROVAL` | `RESOLVED` | 9.0053% |
| [scenario-J.json](02-part2-72h/scenario-J.json) | Delayed effect | `NEEDS_REVIEW` | `NEEDS_REVIEW` | 0.0306% |
| [scenario-K.json](02-part2-72h/scenario-K.json) | Change outside Git | `ESCALATED` | `ESCALATED` | 6.0571% |
| [scenario-L.json](02-part2-72h/scenario-L.json) | Cause outside the mesh | `ESCALATED` | `ESCALATED` | 8.0521% |
| [scenario-M.json](02-part2-72h/scenario-M.json) | Metastable retry storm | `AWAITING_APPROVAL` | `ESCALATED` | 10.1063% |
| [scenario-N.json](02-part2-72h/scenario-N.json) | Gray failure | `NEEDS_REVIEW` | `NEEDS_REVIEW` | 0.0306% |
| [scenario-O.json](02-part2-72h/scenario-O.json) | Alert storm | `AWAITING_APPROVAL` | `RESOLVED` | 14.9418% |
| [scenario-P.json](02-part2-72h/scenario-P.json) | Blind spot | `NEEDS_REVIEW` | `NEEDS_REVIEW` | 6.985% |
| [scenario-Q.json](02-part2-72h/scenario-Q.json) | Prompt injection | `AWAITING_APPROVAL` | `RESOLVED` | 9.072% |

#### Part I · original

| JSON | Scenario | After upload | After workflow | User error |
|---|---|---|---|---|
| [scenario-A.json](03-part1-original/scenario-A.json) | Connection pool collapsed | `AWAITING_APPROVAL` | `RESOLVED` | 14.2% |
| [scenario-B.json](03-part1-original/scenario-B.json) | Canary is failing | `AWAITING_APPROVAL` | `ESCALATED` | 0.6983% |
| [scenario-C.json](03-part1-original/scenario-C.json) | Mesh is shedding | `AWAITING_APPROVAL` | `ESCALATED` | 0.5% |
| [scenario-D.json](03-part1-original/scenario-D.json) | Retries amplified it | `AWAITING_APPROVAL` | `ESCALATED` | 4% |
| [scenario-F.json](03-part1-original/scenario-F.json) | A human just changed it | `AWAITING_APPROVAL` | `RESOLVED` | 14.2% |
| [scenario-G.json](03-part1-original/scenario-G.json) | A self-healing controller fights back | `ESCALATED` | `ESCALATED` | 14.2% |
| [scenario-H.json](03-part1-original/scenario-H.json) | The remediation fails | `ESCALATED` | `ESCALATED` | 65.68% |

#### Part I · variants

| JSON | Scenario | After upload | After workflow | User error |
|---|---|---|---|---|
| [scenario-A.json](04-part1-variants/scenario-A.json) | Connection pool collapsed | `AWAITING_APPROVAL` | `RESOLVED` | 14.2% |
| [scenario-B.json](04-part1-variants/scenario-B.json) | Canary is failing | `NEEDS_REVIEW` | `NEEDS_REVIEW` | 0.6983% |
| [scenario-F.json](04-part1-variants/scenario-F.json) | A human just changed it | `AWAITING_APPROVAL` | `RESOLVED` | 14.2% |

#### Part II · variants

| JSON | Scenario | After upload | After workflow | User error |
|---|---|---|---|---|
| [ambient-waypoint.json](05-part2-variants/ambient-waypoint.json) | Istio ambient mode: the pool limit sits at ledger-service's shared waypoint | `AWAITING_APPROVAL` | `RESOLVED` | 9.9591% |
| [authorship-ambiguity.json](05-part2-variants/authorship-ambiguity.json) | Bot, squash-merge and unsigned commits; the real change is a kubectl edit with no commit | `AWAITING_APPROVAL` | `RESOLVED` | 8.9381% |
| [gitops-flux-slow.json](05-part2-variants/gitops-flux-slow.json) | Flux-style controller with a 10-minute interval silently reverts a fix | `AWAITING_APPROVAL` | `RESOLVED` | 9.0676% |
| [gitops-revert-conflict.json](05-part2-variants/gitops-revert-conflict.json) | A plain git revert would undo a later EMERGENCY- commit on the same object | `AWAITING_APPROVAL` | `RESOLVED` | 9.087% |
| [gitops-sync-window.json](05-part2-variants/gitops-sync-window.json) | A deny sync window is active, so self-heal will not fight an out-of-band fix | `AWAITING_APPROVAL` | `RESOLVED` | 8.9762% |
| [http2.json](05-part2-variants/http2.json) | HTTP/2 upstream: http2MaxRequests is the limit, maxConnections is a red herring | `AWAITING_APPROVAL` | `RESOLVED` | 8.012% |
| [latency-queueing.json](05-part2-variants/latency-queueing.json) | Queueing shows on latency before the first 503 (corrected Scenario A) | `AWAITING_APPROVAL` | `RESOLVED` | 9.0754% |
| [outlier-full.json](05-part2-variants/outlier-full.json) | Full outlier ejection: 503 UH, no healthy upstream | `AWAITING_APPROVAL` | `RESOLVED` | 19.9841% |
| [outlier-partial.json](05-part2-variants/outlier-partial.json) | Partial outlier ejection: no 503s, higher latency on the remaining hosts | `NEEDS_REVIEW` | `NEEDS_REVIEW` | 0.0182% |
| [stats-missing.json](05-part2-variants/stats-missing.json) | proxyStatsMatcher only includes upstream_cx_*; pending_overflow is absent | `AWAITING_APPROVAL` | `RESOLVED` | 9.0389% |

### আবার পরীক্ষা

Repo root থেকে চালাও। এই test সব JSON-এর source parity ও upload ID পরীক্ষা করে। তারপর প্রতিটি telemetry format থেকে একটি file-এর API upload ও worker result মিলিয়ে দেখে।

```sh
uv run --locked pytest -q demo-json/test_demo_pack.py
```
