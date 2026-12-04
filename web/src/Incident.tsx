import { useCallback, useEffect, useState } from 'react'
import { api, num, pct, type ApiResult, type Operator } from './api'
import { Btn, Card, Conf, KV, Mono, Sev, Src, StatePill, Verdict } from './ui'

const FLOW = ['DETECTED', 'ATTRIBUTING', 'ATTRIBUTED', 'PLANNING', 'AWAITING_APPROVAL', 'EXECUTING', 'VERIFYING', 'RESOLVED']

export default function Incident({ id, op }: { id: string; op: Operator }) {
  const [inc, setInc] = useState<any>(null)
  const [missing, setMissing] = useState(false)
  const [last, setLast] = useState<ApiResult | null>(null)
  const [evidence, setEvidence] = useState<string | null>(null)
  const [keys, setKeys] = useState<Record<string, string>>({})
  const [closeNote, setCloseNote] = useState('')

  const load = useCallback(async () => {
    const r = await api(`/incidents/${id}`, 'GET', undefined, true)
    if (r.ok) {
      setInc(r.body)
      setMissing(false)
    } else if (r.status === 404) setMissing(true)
  }, [id])
  useEffect(() => {
    setInc(null)
    setLast(null)
    load()
    const t = setInterval(load, 2000)
    return () => clearInterval(t)
  }, [load])

  const act = async (path: string, method: string, body?: object) => {
    const r = await api(path, method, body === undefined ? undefined : { ...op, ...body })
    setLast(r)
    load()
    return r
  }

  if (missing) return <div className="p-8 text-red-300">Incident {id} not found.</div>
  if (!inc) return <div className="p-8 text-[#6f8a77]">Loading {id}…</div>

  const an = inc.analysis
  const obs = an.observe
  const att = an.attribution
  const cause = att.cause ?? {}
  const idx = an.evidence_index
  const keyFor = (s: any) => keys[s.id] ?? `${inc.id}-${s.id}-v${inc.plan_version}`
  const lookup = (eid: string) => idx.metrics[eid] ?? idx.logs[eid] ?? idx.spans[eid] ?? idx.changes[eid]
  const agentSteps = inc.history.filter((e: any) => e.kind === 'agent_step')
  const flowAt = FLOW.indexOf(inc.state)

  return (
    <div className="space-y-4 p-5">
      {/* header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 font-mono text-xs text-[#86a390]">
            {inc.id} · scenario {an.scenario} · {an.reading} reading · decision time {an.decision_time?.slice(11, 19)}
          </div>
          <h1 className="mt-1 text-2xl font-semibold text-[#ecf7ef]">{inc.title}</h1>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Sev level={inc.severity} /> <StatePill state={inc.state} />
            <span className="text-xs text-[#8aa594]">{an.severity.reason}</span>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <label className="flex items-center gap-1.5 text-[#86a390]">
            incident autonomy
            <select value={inc.autonomy_effective} onChange={(e) => act('/autonomy', 'POST', { incident: inc.id, level: e.target.value })}
              className="rounded bg-[#141e17] px-1.5 py-1 text-[#dceee2] ring-1 ring-[#2a3a2f]">
              {['L0', 'L1', 'L2', 'L3'].map((l) => <option key={l}>{l}</option>)}
            </select>
          </label>
          <Btn onClick={() => act(`/incidents/${inc.id}/agent?adapter=fault`, 'POST')}
            title="Replay fixtures/agentic/llm-faults.json through the guardrails">Run fault adapter</Btn>
        </div>
      </div>

      {/* lifecycle */}
      <div className="flex flex-wrap items-center gap-1">
        {FLOW.map((s, n) => (
          <div key={s} className="flex items-center gap-1">
            <span className={`rounded px-2 py-1 font-mono text-[10px] ${s === inc.state ? 'bg-emerald-600 text-white'
              : flowAt > n ? 'bg-[#1d3324] text-[#9fd3ad]' : 'bg-[#131c16] text-[#5d7865]'}`}>{s}</span>
            {n < FLOW.length - 1 && <span className="text-[#33473a]">›</span>}
          </div>
        ))}
        {['ESCALATED', 'NEEDS_REVIEW', 'UNATTRIBUTED'].includes(inc.state) && (
          <span className="ml-2 rounded bg-red-600/80 px-2 py-1 font-mono text-[10px] text-white">{inc.state}</span>
        )}
      </div>

      {/* banners */}
      {an.escalate && <Banner tone="bad" title="Escalated to a human">{an.escalate}</Banner>}
      {an.controller_fight && <Banner tone="warn" title="GitOps controller fight">{an.controller_fight.summary}</Banner>}
      {inc.ai?.injections?.length > 0 && (
        <Banner tone="warn" title="Prompt injection flagged (treated as data, never obeyed)">
          {inc.ai.injections.map((x: any, n: number) => <div key={n} className="font-mono text-xs">{x.source}: {x.text}</div>)}
        </Banner>
      )}
      {last && <Result r={last} onClose={() => setLast(null)} />}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="User-visible indicator (edge SLI)">
          <div className="flex items-end gap-6">
            <div>
              <div className="font-mono text-4xl font-semibold text-[#f0f7f2]">{pct(obs.user_visible.rate)}</div>
              <div className="text-xs text-[#7d9686]">{obs.user_visible.errors} of {obs.user_visible.total} requests failed</div>
            </div>
            <div>
              <div className={`font-mono text-3xl font-semibold ${obs.user_visible.burn_rate >= 1 ? 'text-red-300' : 'text-emerald-300'}`}>
                {num(obs.user_visible.burn_rate)}x
              </div>
              <div className="text-xs text-[#7d9686]">burn rate vs objective {pct(obs.objective, 1)}</div>
            </div>
          </div>
          <dl className="mt-3">
            <KV k="raw (all attempts)">{obs.raw.errors}/{obs.raw.total} = {pct(obs.raw.rate)}</KV>
            <KV k="budget used">{obs.budget.consumed_errors} of {obs.budget.allowed_errors} errors allowed in
              {' '}{obs.budget.window_days} d ({pct(obs.budget.consumed_fraction)})</KV>
            {obs.canary.total > 0 && <KV k="canary">{obs.canary.errors}/{obs.canary.total} failing ({pct(obs.canary.rate, 1)})</KV>}
            {obs.shed.requests > 0 && <KV k="shed by mesh">{obs.shed.requests} requests ({pct(obs.shed.rate, 1)})</KV>}
          </dl>
          <table className="mt-3 w-full text-left text-xs">
            <thead className="text-[#6f8a77]"><tr><th className="py-1">exclusion rule</th><th>removed</th><th>rate without it</th><th>why</th></tr></thead>
            <tbody>
              {obs.removed.map((r: any) => (
                <tr key={r.rule} className="border-t border-[#18241c]">
                  <td className="py-1 font-mono text-[#c6e8cf]">{r.rule}</td><td className="font-mono">{r.requests}</td>
                  <td className="font-mono">{pct(obs.without_rule[r.rule])}</td><td className="text-[#8aa594]">{r.why}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>

        <Card title="Multi-window burn ladder" right={<span className="text-[10px] text-[#6f8a77]">active: {obs.active_assumption}</span>}>
          {(['clean_prior', 'data_only'] as const).map((a) => (
            <div key={a} className={`mb-3 ${a === obs.active_assumption ? '' : 'opacity-60'}`}>
              <div className="mb-1 text-[11px] text-[#8fb39a]">
                {a === 'clean_prior' ? 'clean_prior: unseen part of the long window assumed healthy (corrected reading)'
                  : 'data_only: the 5 minutes we hold are the whole window (Part I reading)'}
              </div>
              <table className="w-full text-left text-xs">
                <thead className="text-[#6f8a77]"><tr><th>tier</th><th>factor</th><th>short</th><th>long</th><th>fires</th><th>pages in</th></tr></thead>
                <tbody>
                  {obs.tiers[a].map((t: any) => (
                    <tr key={t.tier} className="border-t border-[#18241c] font-mono">
                      <td className="py-1">{t.tier} {t.action}</td><td>{t.threshold}x</td><td>{num(t.burn_short)}x</td>
                      <td>{num(t.burn_long)}x</td>
                      <td>{t.fires ? <span className="text-red-300">FIRES</span> : <span className="text-[#6f8a77]">no</span>}</td>
                      <td>{t.minutes_to_fire != null ? `${num(t.minutes_to_fire)} min` : '–'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
        </Card>
      </div>

      <Card title="Attribution" right={<span className="flex items-center gap-2 text-xs">confidence <Conf c={att.confidence} /></span>}>
        <div className="grid gap-4 lg:grid-cols-2">
          <dl>
            <KV k="status">{att.status} {att.mode && <span className="text-[#8aa594]">· {att.mode} ({att.mechanism})</span>}</KV>
            {att.role === 'amplifier' && <KV k="role"><span className="text-amber-300">amplifier: it made an upstream problem worse</span></KV>}
            <KV k="object"><Mono>{cause.object ?? '–'}</Mono></KV>
            {cause.field && <KV k="field"><Mono>{cause.field}</Mono> <span className="font-mono">{cause.previous_value} → {cause.current_value}</span></KV>}
            {cause.same_commit_fields?.map((f: any) => (
              <KV key={f.change} k="same commit"><Mono>{f.field}</Mono> <span className="font-mono">{f.previous_value} → {f.current_value}</span></KV>
            ))}
            {cause.commit && <KV k="commit"><Mono>{cause.commit}</Mono> by {cause.author} · “{cause.message}”</KV>}
            {cause.intent && <KV k="commit intent">{cause.intent.intent} <Src s={cause.intent.source} /></KV>}
            {cause.summary && <KV k="summary">{cause.summary}</KV>}
            {att.gaps?.length > 0 && <KV k="gaps"><span className="text-amber-200">{att.gaps.join('; ')}</span></KV>}
          </dl>
          <div>
            <div className="text-[11px] uppercase tracking-wider text-[#6f8a77]">evidence (click to inspect)</div>
            <div className="mt-1 flex flex-wrap gap-1.5">
              {Object.entries(att.evidence ?? {}).flatMap(([, ids]: [string, any]) => ids).map((e: string) => (
                <button key={e} type="button" onClick={() => setEvidence(evidence === e ? null : e)}
                  className={`rounded px-1.5 py-0.5 font-mono text-[11px] ring-1 ${evidence === e ? 'bg-emerald-700 text-white ring-emerald-500' : 'bg-[#16211a] text-[#bfe3c9] ring-[#2a3a2f]'}`}>
                  {e}
                </button>
              ))}
            </div>
            {evidence && (
              <pre className="mt-2 max-h-48 overflow-auto rounded bg-[#0a0f0b] p-2 font-mono text-[11px] text-[#bcd7c4]">
                {JSON.stringify(lookup(evidence), null, 1)}
              </pre>
            )}
            {att.distinguishing?.readings && (
              <div className="mt-3 text-xs text-[#a9c4b1]">
                <div className="text-[11px] uppercase tracking-wider text-[#6f8a77]">distinguishing signal</div>
                <div className="mt-1">{att.distinguishing.readings[an.reading?.startsWith('corrected') ? 'corrected' : 'part1']}</div>
                {att.distinguishing.not_this && <div className="mt-1 text-[#7d9686]">not this: {att.distinguishing.not_this}</div>}
              </div>
            )}
            {att.ruled_out?.length > 0 && (
              <div className="mt-3">
                <div className="text-[11px] uppercase tracking-wider text-[#6f8a77]">ruled out</div>
                {att.ruled_out.map((r: any) => (
                  <div key={r.change} className="mt-1 text-xs"><Mono>{r.change}</Mono> <span className="text-[#a9c4b1]">{r.why_not}</span></div>
                ))}
              </div>
            )}
          </div>
        </div>
        {cause.commit && ['ATTRIBUTED', 'NEEDS_REVIEW', 'UNATTRIBUTED', 'AWAITING_APPROVAL', 'PLANNING'].includes(inc.state) && (
          <div className="mt-3 flex gap-2 border-t border-[#18241c] pt-3">
            <Btn onClick={() => act(`/incidents/${inc.id}/attribution`, 'POST', { decision: 'confirm', change_event: cause.commit,
              object_kind: cause.object?.split('/')[0], object_name: cause.object?.split('/')[1], field: cause.field,
              previous_value: cause.previous_value, current_value: cause.current_value,
              ruled_out: att.ruled_out?.map((r: any) => `${r.change}: ${r.why_not}`) })}>Confirm cause</Btn>
            <Btn kind="ghost" onClick={() => act(`/incidents/${inc.id}/attribution`, 'POST', { decision: 'decline', reason: 'operator wants review' })}>
              Decline → review</Btn>
          </div>
        )}
      </Card>

      <Card title="Recovery plan · each step checked by the safety chain"
        right={<span className="font-mono text-[10px] text-[#6f8a77]">plan v{inc.plan_version} · autonomy {inc.autonomy_effective}</span>}>
        {inc.plan.length === 0 && <p className="text-sm text-[#7d9686]">No plan yet.</p>}
        <div className="space-y-3">
          {inc.plan.map((s: any) => {
            const action = inc.actions[s.id]
            const approved = inc.approvals[s.id]
            return (
              <div key={s.id} className="rounded-md border border-[#1d2a21] bg-[#0c120e] p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-xs text-[#86a390]">{s.id}</span>
                  <span className="rounded bg-[#1a2a20] px-1.5 py-0.5 font-mono text-xs text-[#d6efdd]">{s.kind}</span>
                  <span className="text-sm text-[#d9e8de]">{s.target ?? ''}</span>
                  <span className="text-[10px] text-[#6f8a77]">ladder: {s.ladder_level} · needs {s.autonomy_needed} · blast {s.blast_radius}
                    {' '}· {s.reversible ? 'reversible' : 'irreversible'}</span>
                  {s.may_execute ? <span className="ml-auto text-xs text-emerald-300">may run now</span>
                    : <span className="ml-auto text-xs text-amber-300">held</span>}
                </div>
                {s.params?.fields && (
                  <div className="mt-1.5 space-y-0.5">
                    {s.params.fields.map((f: any) => (
                      <div key={f.field} className="font-mono text-[11px] text-[#b8d6c1]">{f.field}: {f.from} → {f.to}</div>
                    ))}
                    <div className="text-[11px] text-[#7d9686]">via {s.params.via}</div>
                  </div>
                )}
                {s.params?.why && <div className="mt-1 text-xs text-amber-200">{s.params.why} · {s.params.do}</div>}
                {s.params?.do && !s.params?.why && <div className="mt-1 text-xs text-[#a9c4b1]">{s.params.do}</div>}
                <div className="mt-2 space-y-1">
                  {s.guards.map((g: any) => (
                    <div key={g.guard} className="flex items-start gap-2 text-xs">
                      <Verdict v={g.verdict} /><span className="w-44 shrink-0 font-mono text-[#9fc2aa]">{g.guard}</span>
                      <span className="text-[#bcd2c3]">{g.reason}</span>
                    </div>
                  ))}
                  {s.guards.length === 0 && <div className="text-xs text-[#6f8a77]">no guard objected</div>}
                </div>
                {approved && <div className="mt-2 text-xs text-emerald-300">approved by {approved.by}</div>}
                {action && <div className="mt-1 text-xs text-sky-300">action {action.status}{action.note ? `: ${action.note}` : ''}</div>}
                {s.kind !== 'escalate' && (
                  <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[#18241c] pt-2">
                    <Btn onClick={() => act(`/incidents/${inc.id}/approvals`, 'POST', { action_id: s.id, decision: 'approve' })}>Approve</Btn>
                    <Btn kind="ghost" onClick={() => act(`/incidents/${inc.id}/approvals`, 'POST', { action_id: s.id, decision: 'reject' })}>Reject</Btn>
                    <Btn kind="ghost" onClick={() => act(`/incidents/${inc.id}/approvals`, 'POST', { action_id: s.id, decision: 'escalate' })}>Escalate</Btn>
                    <span className="ml-auto flex items-center gap-1.5 text-[11px] text-[#6f8a77]">
                      idempotency key
                      <input value={keyFor(s)} onChange={(e) => setKeys({ ...keys, [s.id]: e.target.value })}
                        className="w-52 rounded bg-[#141e17] px-1.5 py-1 font-mono text-[11px] text-[#dceee2] ring-1 ring-[#2a3a2f]" />
                    </span>
                    <Btn kind="primary" onClick={() => act(`/incidents/${inc.id}/actions`, 'POST', { action_id: s.id,
                      action: s.kind, target: s.target, idempotency_key: keyFor(s) })}>Execute</Btn>
                  </div>
                )}
              </div>
            )
          })}
        </div>
        {['ESCALATED', 'AWAITING_APPROVAL', 'PLANNING', 'UNATTRIBUTED', 'ATTRIBUTED'].includes(inc.state) && (
          <div className="mt-3"><Btn onClick={() => act(`/incidents/${inc.id}/plans`, 'POST', {})}>Re-plan from the ladder</Btn></div>
        )}
      </Card>

      <Card title="Verification · measured, then confirmed by a human" tone={inc.verification?.symptom_resolved ? 'good'
        : inc.verification ? 'bad' : undefined}>
        {!inc.verification ? <p className="text-sm text-[#7d9686]">Nothing applied yet. After an action runs, the worker
          replays the stored traffic with the cause removed and recomputes the indicator.</p> : (
          <div className="grid gap-4 lg:grid-cols-2">
            <dl>
              <KV k="cause removed">{inc.verification.cause_removed ? 'yes' : 'no'}</KV>
              <KV k="symptom resolved">{inc.verification.symptom_resolved ? <span className="text-emerald-300">yes</span>
                : <span className="text-red-300">no</span>}</KV>
              <KV k="indicator">{pct(inc.verification.before.rate)} → {pct(inc.verification.after.rate, 3)}
                {' '}(burn {num(inc.verification.before.burn_rate)}x → {num(inc.verification.after.burn_rate)}x)</KV>
              <KV k="summary">{inc.verification.summary}</KV>
              {inc.verification.confirmed_by && <KV k="confirmed by">{inc.verification.confirmed_by}</KV>}
            </dl>
            <div className="text-xs text-[#7d9686]">
              <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-amber-200">simulated</span> {inc.verification.method}
              <pre className="mt-2 overflow-auto rounded bg-[#0a0f0b] p-2 font-mono text-[11px] text-[#bcd7c4]">
                {JSON.stringify(inc.verification.live_values, null, 1)}
              </pre>
            </div>
          </div>
        )}
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[#18241c] pt-3">
          <Btn onClick={() => act(`/incidents/${inc.id}/verification`, 'POST', { outcome: 'recovered' })}>Record: recovered</Btn>
          <Btn kind="ghost" onClick={() => act(`/incidents/${inc.id}/verification`, 'POST', { outcome: 'not_recovered' })}>Record: not recovered</Btn>
          <input value={closeNote} onChange={(e) => setCloseNote(e.target.value)} placeholder="closure summary"
            className="ml-auto w-64 rounded bg-[#141e17] px-2 py-1 text-xs text-[#dceee2] ring-1 ring-[#2a3a2f]" />
          <Btn kind="primary" onClick={() => act(`/incidents/${inc.id}/closure`, 'POST', { summary: closeNote || undefined })}>Close incident</Btn>
        </div>
        {inc.closure && <div className="mt-2 text-xs text-emerald-300">Closed by {inc.closure.by}: {inc.closure.budget_consumed_errors} errors
          of budget consumed ({pct(inc.closure.budget_consumed_fraction)}).</div>}
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="AI analysis · the model proposes, code decides">
          {inc.agent?.accepted ? (
            <div className="text-sm">
              <div className="mb-1 flex items-center gap-2 text-[11px] text-[#6f8a77]">accepted proposal from
                <Src s={agentSteps.find((e: any) => e.data.verdict === 'accepted')?.data.source} /></div>
              <p className="leading-relaxed text-[#dcebe1]">{inc.agent.accepted.summary}</p>
              <div className="mt-1 text-xs text-[#9fc2aa]">proposes <Mono>{inc.agent.accepted.action}</Mono> on {inc.agent.accepted.target}
                {' '}· confidence <Conf c={inc.agent.accepted.confidence ?? 'insufficient'} /></div>
            </div>
          ) : <p className="text-sm text-amber-200">No accepted proposal: {inc.agent?.stop_reason}</p>}
          {inc.ai?.degraded?.length > 0 && <div className="mt-2 text-[11px] text-amber-200/80">degraded: {inc.ai.degraded.join(' | ')}</div>}
          <div className="mt-3 text-[11px] uppercase tracking-wider text-[#6f8a77]">agent trajectory</div>
          <div className="mt-1 space-y-1.5">
            {agentSteps.map((e: any) => (
              <div key={e.seq} className="rounded bg-[#0c120e] p-2 text-xs">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[#86a390]">#{e.data.step}</span><Src s={e.data.source} />
                  <span className={e.data.verdict === 'accepted' ? 'text-emerald-300' : 'text-red-300'}>{e.data.verdict}</span>
                  <span className="font-mono text-[#9fc2aa]">guardrail: {e.data.guardrail}</span>
                </div>
                <div className="mt-0.5 text-[#bcd2c3]">{e.data.reason}</div>
              </div>
            ))}
          </div>
        </Card>

        <Card title="Log lines read by the model">
          <table className="w-full text-left text-xs">
            <thead className="text-[#6f8a77]"><tr><th className="py-1">log</th><th>failure mode</th><th>cited</th><th>reader</th></tr></thead>
            <tbody>
              {an.correlate.log_reads.map((l: any) => (
                <tr key={l.id} className="border-t border-[#18241c] align-top">
                  <td className="whitespace-nowrap py-1 pr-2 font-mono text-[#c6e8cf]">{l.id}</td>
                  <td className="pr-2">{l.mode} {l.flag && l.flag !== '-' && <Mono>{l.flag}</Mono>} {l.injection_suspected && <span className="text-amber-300">injection</span>}</td>
                  <td className="max-w-40 truncate font-mono text-[#a9c4b1]" title={l.cited_text}>{l.cited_text}</td>
                  <td><Src s={l.source} /></td>
                </tr>
              ))}
            </tbody>
          </table>
          <dl className="mt-3">
            <KV k="blast radius">{an.blast_radius.scope} · {an.blast_radius.services?.join(' → ')}</KV>
            {an.blast_radius.routes?.slice(0, 3).map((r: any) => <KV key={r.route} k="route">{r.route}: {r.failed} failed</KV>)}
            {an.amplification && <KV k="amplification">load {num(an.amplification.corrected.load_amplification, 2)}x · failed attempt rate
              {' '}{pct(an.amplification.corrected.failed_attempt_rate, 1)} · {num(an.amplification.corrected.attempts_per_failed_request, 1)} attempts per failed request</KV>}
          </dl>
        </Card>
      </div>

      <Card title="Decision history (append-only events)" right={<span className="font-mono text-[10px] text-[#6f8a77]">GET /history/{inc.id}</span>}>
        <div className="max-h-96 overflow-y-auto">
          {inc.history.filter((e: any) => e.kind !== 'agent_step').map((e: any) => (
            <div key={e.seq} className="flex gap-3 border-b border-[#16211a] py-1.5 text-xs">
              <span className="w-10 shrink-0 font-mono text-[#5d7865]">#{e.seq}</span>
              <span className="w-20 shrink-0 font-mono text-[#7d9686]">{e.at.slice(11, 19)}</span>
              <span className={`w-40 shrink-0 font-mono ${/refused|rejected|escalated|persists|closure_refused/.test(e.kind) ? 'text-red-300'
                : /executed|granted|resolved|closed|attributed/.test(e.kind) ? 'text-emerald-300' : 'text-[#cfe6d6]'}`}>{e.kind}</span>
              <span className="w-44 shrink-0 truncate text-[#9fc2aa]">{e.actor}</span>
              <span className="min-w-0 truncate text-[#a9c4b1]" title={JSON.stringify(e.data)}>{brief(e)}</span>
            </div>
          ))}
        </div>
      </Card>
    </div>
  )
}

function brief(e: any): string {
  const d = e.data ?? {}
  if (e.kind === 'state_changed') return `${d.from} → ${d.to}: ${d.reason ?? ''}`
  return d.reason ?? d.summary ?? d.note ?? d.comment ?? (d.guard ? `${d.guard}: ${d.reason}` : JSON.stringify(d).slice(0, 160))
}

function Banner({ tone, title, children }: { tone: 'bad' | 'warn'; title: string; children: React.ReactNode }) {
  return (
    <div className={`rounded-md border px-4 py-2.5 text-sm ${tone === 'bad' ? 'border-red-800/70 bg-red-950/40 text-red-100'
      : 'border-amber-800/60 bg-amber-950/30 text-amber-100'}`}>
      <div className="text-[11px] font-semibold uppercase tracking-wider opacity-80">{title}</div>
      <div className="mt-0.5">{children}</div>
    </div>
  )
}

function Result({ r, onClose }: { r: ApiResult; onClose: () => void }) {
  const b: any = r.body ?? {}
  return (
    <div className={`rounded-md border px-4 py-2.5 text-sm ${r.ok ? 'border-emerald-800/60 bg-emerald-950/30' : 'border-red-800/70 bg-red-950/40'}`}>
      <div className="flex items-center gap-2">
        <span className={`font-mono font-semibold ${r.ok ? 'text-emerald-300' : 'text-red-300'}`}>{r.status}</span>
        <span className="font-mono text-xs text-[#9fc2aa]">{r.method} {r.path}</span>
        {b.error && <span className="font-mono text-xs font-semibold text-red-200">{b.error}</span>}
        {b.replayed && <span className="font-mono text-xs text-sky-300">REPLAYED: original outcome returned, not applied twice</span>}
        <button type="button" onClick={onClose} className="ml-auto text-xs text-[#86a390] hover:text-white">dismiss</button>
      </div>
      {b.message && <div className="mt-1 text-[#f1dede]">{b.message}</div>}
      {b.detail && Object.keys(b.detail).length > 0 && (
        <pre className="mt-1 max-h-40 overflow-auto font-mono text-[11px] text-[#d8c9c9]">{JSON.stringify(b.detail, null, 1)}</pre>
      )}
      {r.ok && b.status === 'queued' && <div className="mt-1 text-xs text-[#bfe3c9]">queued for the worker (job {b.job}); it applies the
        change, then verifies</div>}
    </div>
  )
}
