# TWOLEAF · Extra judge uploads

এই ১১টি JSON synthetic। Built-in scenario replay করার বদলে **Replay telemetry → Upload JSON** দিয়ে ফাইল বেছে নাও। একই ফল দেখতে rules-mode demo, `sre-oncall` role এবং `L2 · act with approval` ব্যবহার করো। Test-এ প্রত্যেক ফাইল আলাদা SQLite database-এ গেছে, আর approval-এর পর verification synthetic traffic দিয়ে হয়েছে। `RESOLVED` ও `ESCALATED` যেখানে workflow ফল, সেখানে approval-এর পরের ফল বোঝানো হয়েছে।

## কম সময়ে তিনটি দেখাও

1. [Two changes, one cause](conflicting-changes.json) upload করো। **The issue**-তে ১৬/২০০ user errors দেখাও। **The cause**-এ পুরনো `ledger-service` pool change `240 → 36` দেখাও। সাম্প্রতিক `fx-rates` change **Ruled out**-এ আছে। **Preview (dry run)**-এ simulated `8% → 0%` দেখাও। সময় থাকলে approve করো, recovery confirm করো এবং close করো।
2. [Mixed traffic](mixed-traffic.json) upload করো। **The issue → Details**-এ raw `125/625 = 20%` আর stable `0/500 = 0%` দেখাও। ৪০ canary, ৭০ mesh-shed এবং ১৫ retry row সরানোর হিসাব দেখাও। পাঁচটি row canary ও retry দুটোই ছিল, সেগুলো canary-তেই একবার গোনা হয়েছে।
3. [Missing evidence](missing-evidence.json) upload করো। প্রথম case-এর মতোই ৮% user error আছে। **The cause**-এ প্রমাণের gap এবং `NEEDS_REVIEW` দেখাও। কোনো plan বা action তৈরি হয়নি।

## ফলাফল

| ফাইল | কী যাচাই করা হয়েছে | ফল |
|---|---|---|
| [conflicting-changes.json](conflicting-changes.json) | `DestinationRule/ledger-service` এবং `maxConnections` সঠিক ধরা। নতুন decoy বাদ। Preview, approve, Git revert, simulated recovery, confirm, close। | পাস · `AWAITING_APPROVAL` → `RESOLVED`, 8% → 0% |
| [missing-evidence.json](missing-evidence.json) | একই ৮% error, logs/traces/change evidence ছাড়া কোনো কারণ নিশ্চিত করা যাবে না। | পাস · `NEEDS_REVIEW`, confidence `insufficient`, action নেই |
| [human-change-29m.json](human-change-29m.json) | ৩০ মিনিটের সীমার ভেতরে human change। Approval ছাড়া execute করে refusal response পরীক্ষা। | পাস · `HumanRecencyGuard`, HTTP `409 HUMAN_RECENT_CHANGE` |
| [human-change-30m.json](human-change-30m.json) | ঠিক ৩০ মিনিটে recent-change block সরে। L2-তে named approval এখনও দরকার। | পাস · `AutonomyGuard`, `AWAITING_APPROVAL` |
| [mixed-traffic.json](mixed-traffic.json) | Raw ২০%, stable ০%, তিন exclusion-এর count, একই row একবার বাদ, canary cause। | পাস · `SEV-2`, page হয়নি |
| [short-burst.json](short-burst.json) | শেষ ৫ মিনিটে ৪% error। ৫ মিনিটের burn 40×, ৬০ মিনিটের 3.33×। | পাস · page হয়নি, upload analysed, incident তৈরি হয়নি |
| [retry-amplifier.json](retry-amplifier.json) | ১২ failed attempt থেকে ৪ user failure। Retry config ফেরানোর পরও ৪% error; repeat execute-তে একটিই effect। | পাস · `ESCALATED`, close refused |
| [healthy-upload.json](healthy-upload.json) | ১০০ request, zero errors। | পাস · job `done`, incident তৈরি হয়নি |
| [missing-counter-window.json](missing-counter-window.json) | `window.end` নেই। Upload validator তা ধরবে। | পাস · HTTP `422 VALIDATION_FAILED`, কোনো incident বা stored upload নেই |
| [sustained-failure.json](sustained-failure.json) | ৪% error এক ঘণ্টা। Short ও long burn 40× করে। Page হবে, আর evidence না থাকলে cause confidence `insufficient` আশা করা হয়েছিল। | আংশিক · `SEV-1`, `SLOBurnRate` firing, `NEEDS_REVIEW`, action নেই। Attribution finding ভুলভাবে `NO_INCIDENT`, confidence `high`। |
| [verbose-format.json](verbose-format.json) | JSON-এ compact rows-এর বদলে দুটি row object। Parser ফাইল গ্রহণ করে। | ফেল · Upload API HTTP `500`, SQLite-এ upload লেখা হয়নি। |

সরাসরি demo-র জন্য প্রথম তিনটি case উপযুক্ত। ২৯/৩০ মিনিটের জোড়া দিয়ে judge-কে policy boundary দেখানো যায়। দুইটি mismatch উপরের ফাইল দিয়েই আবার দেখা যাবে।

## আবার পরীক্ষা

Repo root থেকে চালাও। Test দুটি জানা mismatch `XFAIL` হিসেবে দেখায় এবং কোনো নতুন mismatch হলে fail করে।

```sh
uv run --locked pytest -q -rx demo-json/test_judge_challenges.py
```
