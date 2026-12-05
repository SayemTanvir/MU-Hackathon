"""Run with uv run pytest web/tests/test_evidence_graph.py."""

import subprocess
from pathlib import Path

WEB = Path(__file__).resolve().parents[1]

CHECK = """
import assert from 'node:assert/strict';
const { evidenceGraph, pathThrough } = await import(process.argv[1]);
const inc = {
  plan: [{ id: 'ACT-1', kind: 'roll_back', target: 'DR/x' }, { id: 'ACT-2', kind: 'escalate', target: null }],
  actions: {}, verification: null,
  analysis: {
    observe: { user_visible: { errors: 42, total: 300, rate: 0.14, burn_rate: 140 } },
    correlate: { log_reads: [{ id: 'L1', mode: 'upstream_overflow', flag: 'UO', confidence: 'high', source: 'twoleaf_lm' }] },
    attribution: {
      confidence: 'high',
      evidence: { metrics: ['M1'], logs: ['L1', 'L2'], spans: ['S1', 'S2'] },
      cause: { change: 'C2', object: 'DR/x', field: 'a.b.max', previous_value: '200', current_value: '20', commit: 'abc1234', author: 'f@x' },
      ruled_out: [{ change: 'C1', commit: 'old0001', field: 'a.b.max', why_not: 'it raises the limit' }],
    },
    evidence_index: {
      metrics: { M1: { id: 'M1', value: 42 } },
      logs: { L1: { id: 'L1', trace_id: 't2', service: 'pay', response_flags: 'UO' }, L2: { id: 'L2', trace_id: 'none', service: 'pay' } },
      spans: { S1: { id: 'S1', trace_id: 't1', service: 'gw', status_code: 'OK' }, S2: { id: 'S2', trace_id: 't2', service: 'pay', status_code: 'ERROR' } },
      changes: { C1: { commit: 'old0001' }, C2: { commit: 'abc1234' } },
    },
  },
};
let g = evidenceGraph(inc);
const has = (a, b) => g.edges.some((e) => e.from === a && e.to === b);
assert.deepEqual(g.nodes.map((n) => n.col), [0, 1, 1, 2, 2, 3, 4, 3, 5, 6, 7]);
assert.equal(g.nodes.filter((n) => n.col === 2)[0].id, 'S2');           // failing span first
assert.ok(has('L1', 'S2') && !has('L1', 'S1'));                          // a log joins the span of its own trace
assert.ok(has('S2', 'change:C2') && !has('S1', 'change:C2'));            // only failing spans lead to the cause
const ruled = g.nodes.find((n) => n.id === 'ruled:C1');
assert.equal(ruled.tone, 'ruled'); assert.equal(ruled.why, 'it raises the limit');
assert.ok(!g.edges.some((e) => e.from === 'ruled:C1' || e.to === 'ruled:C1'));  // ruled out: beside, never linked
assert.ok(['fix', 'git', 'verify'].every((id) => g.nodes.find((n) => n.id === id).tone === 'pending'));
const path = pathThrough('L2', g.edges);
assert.ok(path.has('users') && path.has('verify') && !path.has('L1') && !path.has('ruled:C1'));

inc.actions = { 'ACT-1': { status: 'applied', by: 'n@x', git: { commit: 'fff0000aaaa', branch: 'main', repo: 'r', files: [] } } };
inc.verification = { cause_removed: true, symptom_resolved: false, before: { rate: 0.14 }, after: { rate: 0.1 } };
g = evidenceGraph(inc);
const node = (id) => g.nodes.find((n) => n.id === id);
assert.equal(node('git').title, 'commit fff0000'); assert.equal(node('fix').tone, 'good');
assert.equal(node('verify').title, 'cause gone, users still fail'); assert.equal(node('verify').tone, 'bad');

delete inc.analysis.attribution.cause;
g = evidenceGraph(inc);
assert.ok(!g.nodes.some((n) => n.col >= 4));                             // nothing attributed: no fix chain
"""


def test_the_evidence_graph_links_proof_by_trace_and_keeps_ruled_out_changes_unlinked(tmp_path):
    subprocess.run([str(WEB / "node_modules" / ".bin" / "tsc"), "--ignoreConfig", "--target", "es2023", "--module",
                    "esnext", "--outDir", str(tmp_path), str(WEB / "src" / "evidence-graph.ts")], cwd=WEB, check=True)
    js = (tmp_path / "evidence-graph.js").rename(tmp_path / "evidence-graph.mjs")
    subprocess.run(["node", "--input-type=module", "-e", CHECK, str(js)], check=True)
