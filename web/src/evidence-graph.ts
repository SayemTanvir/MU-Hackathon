import type { IncidentDetail } from './types'

/** The chain of proof behind an incident, as nodes in eight columns and the links between them:
 *  users fail (metrics) → log lines → trace spans → the change → its field → the fix → its Git commit → the check.
 *  Every node carries the stored record it stands for; ruled-out changes sit beside the culprit, unlinked. */

export const COLUMNS = ['Users fail', 'Log lines', 'Trace spans', 'Change', 'Field', 'Fix', 'Git commit', 'Verified'] as const

export type Tone = 'bad' | 'good' | 'pending' | 'ruled' | 'plain'
export type GraphNode = {
  id: string
  col: number
  title: string
  sub?: string
  tone: Tone
  why?: string // why this node matters (or, for a ruled-out change, why it was ruled out)
  data: Record<string, unknown> // the stored record(s), shown on click
}
export type GraphEdge = { from: string; to: string }

const pct = (x?: number) => (typeof x === 'number' ? `${(x * 100).toFixed(x < 0.001 && x > 0 ? 3 : 2)}%` : '?')
const short = (f?: string | null) => f?.split('.').pop() ?? ''
const who = (a?: string) => a?.split('@')[0] ?? 'unknown'
const clip = (t: string, n = 70) => (t.length > n ? `${t.slice(0, n - 1)}…` : t)

function logText(message?: string): string {
  if (!message) return ''
  try {
    const j = JSON.parse(message) as Record<string, unknown>
    return String(j.msg ?? j.message ?? message)
  } catch {
    return message
  }
}

export function evidenceGraph(inc: IncidentDetail): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const an = inc.analysis
  const att = an.attribution
  const idx = an.evidence_index
  const ev = att.evidence ?? {}
  const cause = att.cause
  const nodes: GraphNode[] = []
  const edges: GraphEdge[] = []
  const link = (from: string[], to: string) => from.forEach((f) => edges.push({ from: f, to }))

  // 0 · what users feel
  const uv = an.observe.user_visible
  const metrics = (ev.metrics ?? []).map((id) => idx.metrics[id]).filter(Boolean)
  nodes.push({
    id: 'users', col: 0, tone: 'bad', title: `${pct(uv.rate)} of requests fail`,
    sub: `${uv.errors.toLocaleString()} of ${uv.total.toLocaleString()} · ${metrics.length} metric${metrics.length === 1 ? '' : 's'}`,
    why: `The user-visible indicator burns the error budget ${uv.burn_rate.toFixed(1)}x too fast.`,
    data: { indicator: uv, metrics },
  })

  // 1 · log lines, each with how the model read it
  const reads = new Map((an.correlate?.log_reads ?? []).map((r) => [r.id, r]))
  const logs = (ev.logs ?? []).map((id) => idx.logs[id]).filter(Boolean).slice(0, 3)
  for (const l of logs) {
    const r = reads.get(l.id)
    nodes.push({
      id: l.id, col: 1, tone: 'bad', title: `${l.response_flags ?? r?.flag ?? l.level ?? 'log'} · ${l.service ?? ''}`,
      sub: clip(r?.cited_text || logText(l.message), 44),
      why: r?.mode ? `Read as ${r.mode.replace(/_/g, ' ')} (${r.confidence} confidence, by ${r.source}).` : undefined,
      data: { log: l, ai_reading: r ?? null },
    })
  }
  logs.forEach((l) => link(['users'], l.id))

  // 2 · trace spans, failing ones first; a log joins the span of its own trace
  const spans = (ev.spans ?? []).map((id) => idx.spans[id]).filter(Boolean)
    .sort((a, b) => Number(b.status_code === 'ERROR') - Number(a.status_code === 'ERROR')).slice(0, 3)
  for (const s of spans) {
    const calls = (s.attributes?.['server.address'] as string | undefined) ?? (s.attributes?.['http.route'] as string | undefined)
    nodes.push({
      id: s.id, col: 2, tone: s.status_code === 'ERROR' ? 'bad' : 'plain',
      title: `${s.service ?? '?'} · ${(s.span_kind ?? '').toLowerCase()}`,
      sub: `${s.status_code ?? ''}${calls ? ` → ${calls}` : ''}`,
      data: { span: s },
    })
  }
  for (const l of logs) {
    const same = spans.filter((s) => s.trace_id && s.trace_id === l.trace_id)
    ;(same.length ? same : spans.slice(0, 1)).forEach((s) => link([l.id], s.id))
  }
  if (!logs.length) spans.forEach((s) => link(['users'], s.id))

  // 3 · the change: the culprit, and beside it the changes ruled out (unlinked, with the reason)
  const upstream = spans.length ? spans.filter((s) => s.status_code === 'ERROR').map((s) => s.id) : logs.map((l) => l.id)
  const feeders = upstream.length ? upstream : spans.length ? [spans[0].id] : logs.length ? [logs[0].id] : ['users']
  let last: string | null = null
  if (cause?.object) {
    const id = `change:${cause.change ?? cause.commit}`
    nodes.push({
      id, col: 3, tone: 'bad', title: cause.commit ? `commit ${cause.commit}` : (cause.change ?? 'change'),
      sub: `${who(cause.author)} · “${clip(cause.message ?? '', 36)}”`,
      why: `The cause (${att.confidence} confidence): ${feeders.length} piece${feeders.length === 1 ? '' : 's'} of evidence lead here.`,
      data: { change: (cause.change && idx.changes[cause.change]) || cause, intent: cause.intent ?? null },
    })
    link(feeders, id)
    // 4 · the field it changed
    nodes.push({
      id: 'field', col: 4, tone: 'bad', title: `${short(cause.field)} ${cause.previous_value} → ${cause.current_value}`,
      sub: `${cause.object}${cause.same_commit_fields?.length ? ` · +${cause.same_commit_fields.length} in the same commit` : ''}`,
      data: { object: cause.object, field: cause.field, from: cause.previous_value, to: cause.current_value,
        same_commit: cause.same_commit_fields ?? [] },
    })
    link([id], 'field')
    last = 'field'
  }
  ;(att.ruled_out ?? []).slice(0, 3).forEach((r, i) => {
    const c = r.change ? idx.changes[r.change] : undefined
    nodes.push({
      id: `ruled:${r.change ?? i}`, col: 3, tone: 'ruled', title: r.commit ? `commit ${r.commit}` : (r.change ?? 'change'),
      sub: `ruled out · ${short(r.field ?? c?.field)}`, why: r.why_not, data: { ruled_out: r, change: c ?? null },
    })
  })
  if (!last) return { nodes, edges }

  // 5 · the fix: the step that ran, else the one the page offers
  const step = [...inc.plan].reverse().find((s) => inc.actions[s.id]) ??
    inc.plan.find((s) => s.kind !== 'escalate' && !s.rejected) ?? null
  if (!step) return { nodes, edges }
  const act = inc.actions[step.id]
  nodes.push({
    id: 'fix', col: 5, tone: act?.status === 'applied' ? 'good' : 'pending',
    title: step.kind.replace(/_/g, ' '), sub: act ? `${act.status}${act.by ? ` · approved by ${who(act.by)}` : ''}` : 'waiting for approval',
    data: { step: { id: step.id, kind: step.kind, target: step.target, params: step.params ?? null }, action: act ?? null },
  })
  link([last], 'fix')

  // 6 · the Git commit that carries the fix
  const git = act?.git
  nodes.push({
    id: 'git', col: 6, tone: git ? 'good' : act?.status === 'applied' ? 'plain' : 'pending',
    title: git ? `commit ${git.commit.slice(0, 7)}` : act?.status === 'applied' ? 'not in Git' : 'not committed yet',
    sub: git ? (git.pr ? `PR #${git.pr} · CI ${git.ci ?? '?'} · merged` : `on ${git.branch}`) : act?.status === 'applied' ? clip(act.note ?? '', 48) : undefined,
    data: { git: git ?? null },
  })
  link(['fix'], 'git')

  // 7 · the check: cause removed and users recovered are recorded apart
  const v = inc.verification
  nodes.push({
    id: 'verify', col: 7,
    tone: !v ? 'pending' : v.symptom_resolved ? 'good' : 'bad',
    title: !v ? 'not verified yet' : v.symptom_resolved ? 'users recovered' : v.cause_removed ? 'cause gone, users still fail' : 'fix did not hold',
    sub: v?.before && v.after ? `${pct(v.before.rate)} → ${pct(v.after.rate)}` : undefined,
    data: { verification: v ?? null },
  })
  link(['git'], 'verify')
  return { nodes, edges }
}

/** Every node on a proof path through `id`: what leads to it and what follows from it. */
export function pathThrough(id: string, edges: GraphEdge[]): Set<string> {
  const seen = new Set([id])
  const walk = (from: string, dir: 'up' | 'down') => {
    for (const e of edges) {
      const [a, b] = dir === 'down' ? [e.from, e.to] : [e.to, e.from]
      if (a === from && !seen.has(b)) {
        seen.add(b)
        walk(b, dir)
      }
    }
  }
  walk(id, 'down')
  walk(id, 'up')
  return seen
}
