import { fmtDateTime, fmtTime, modelFallbackLabel } from '../api'
import { AlertIcon, CheckIcon, XIcon } from '../Icons'
import type { HistoryEvent, IncidentDetail } from '../types'
import { Button, ConfidenceBadge, CopyButton, Disclosure, Mono, SourceBadge } from '../ui'

function formatEventKind(kind: string): string {
  return kind.replace(/_/g, ' ')
}

function summarizeHistoryEvent(e: HistoryEvent): string {
  const d = e.data ?? {}
  if (e.kind === 'state_changed') {
    return `${d.from} → ${d.to}${d.reason ? `: ${d.reason}` : ''}`
  }
  if (e.kind === 'action_replayed') {
    return `Idempotent replay for key ${d.key ?? ''}: returned original outcome without applying twice`
  }
  if (e.kind === 'action_held' || e.kind === 'action_refused') {
    return `${d.guard ?? 'Guard'}: ${d.reason ?? ''}`
  }
  if (e.kind === 'approval_granted') {
    return `Approved ${d.action ?? 'step'} on ${d.target ?? 'target'}${d.comment ? ` (${d.comment})` : ''}`
  }
  if (e.kind === 'incident_closed') {
    return d.summary || `Closed after verified recovery (${d.budget_consumed_errors ?? 0} errors consumed)`
  }
  if (e.kind === 'incident_detected') {
    return d.severity?.reason || `Detected (${d.severity?.level ?? ''})`
  }
  if (e.kind === 'cause_attributed' && d.cause?.object) {
    return `${d.cause.object}${d.cause.field ? ` · ${d.cause.field}` : ''}`
  }
  if (e.kind === 'injection_flagged') {
    return `Quarantined untrusted text from ${d.source ?? 'input'}`
  }
  if (d.reason) return String(d.reason)
  if (d.summary) return String(d.summary)
  if (d.note) return String(d.note)
  if (d.comment) return String(d.comment)
  return ''
}

function buildMetricQuery(m: { name?: string; labels?: Record<string, string>; query?: string }): string {
  if (m.query) return m.query
  if (!m.name) return ''
  const sel = Object.entries(m.labels ?? {})
    .map(([k, v]) => `${k}="${v}"`)
    .join(',')
  return sel ? `${m.name}{${sel}}` : m.name
}

export function DetailsSection({
  inc,
  onRunFault,
  onGardenHealth,
  busy,
}: {
  inc: IncidentDetail
  onRunFault: () => void
  onGardenHealth: () => void
  busy: boolean
}) {
  const an = inc.analysis
  const idx = an.evidence_index
  const attEv = an.attribution.evidence ?? {}
  const metricIds = attEv.metrics ?? []
  const logIds = attEv.logs ?? []
  const spanIds = attEv.spans ?? []
  const changeIds = Object.keys(idx.changes ?? {})
  const totalEvidence = metricIds.length + logIds.length + spanIds.length + changeIds.length

  const agentSteps = inc.history.filter((e) => e.kind === 'agent_step')
  const timelineEvents = inc.history.filter((e) => e.kind !== 'agent_step')
  const logReads = an.correlate.log_reads ?? []
  const orphans = an.correlate.orphan_client_spans ?? []

  return (
    <div className="space-y-3">
      {/* 1. Evidence & Queries */}
      <Disclosure
        title="Evidence & queries"
        badge={
          <span className="font-mono tabular-nums">
            {metricIds.length} metrics · {logIds.length} logs · {spanIds.length} spans · {changeIds.length} changes
          </span>
        }
      >
        <div className="space-y-5">
          {/* Metrics with Copyable Queries */}
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-muted">
              Linked metric series ({metricIds.length})
            </h3>
            {metricIds.length === 0 ? (
              <p className="mt-2 text-xs text-muted">No metric series linked for this incident.</p>
            ) : (
              <div className="mt-2.5 space-y-2">
                {metricIds.map((id) => {
                  const m = idx.metrics?.[id]
                  if (!m) return null
                  const query = buildMetricQuery(m)
                  return (
                    <div key={id} className="rounded-lg bg-white p-3 ring-1 ring-line">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Mono>{id}</Mono>
                          {m.value != null && (
                            <span className="font-mono text-xs tabular-nums text-leaf-600">
                              value: {m.value.toLocaleString()}
                            </span>
                          )}
                        </div>
                        {query && <CopyButton text={query} label="Copy query" />}
                      </div>
                      {query && (
                        <pre className="mt-2 whitespace-pre-wrap break-all rounded bg-canvas px-3 py-2 font-mono text-xs text-body">
                          {query}
                        </pre>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
          </div>

          {/* Logs read by the AI model */}
          {logReads.length > 0 && (
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-muted">
                Proxy & service logs read by the model ({logReads.length})
              </h3>
              <div className="mt-2.5 overflow-x-auto rounded-lg bg-white ring-1 ring-line">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-line text-muted">
                      <th className="px-3 py-2 font-medium">Log</th>
                      <th className="px-3 py-2 font-medium">Service</th>
                      <th className="px-3 py-2 font-medium">Mode / Flag</th>
                      <th className="px-3 py-2 font-medium">Cited text</th>
                      <th className="px-3 py-2 font-medium">Reader</th>
                    </tr>
                  </thead>
                  <tbody>
                    {logReads.map((l) => (
                      <tr key={l.id} className="border-t border-line align-top">
                        <td className="whitespace-nowrap px-3 py-2 font-mono text-body">{l.id}</td>
                        <td className="whitespace-nowrap px-3 py-2 font-mono text-soft">{l.service ?? '–'}</td>
                        <td className="px-3 py-2">
                          <span className="text-ink">{l.mode ?? '–'}</span>
                          {l.flag && l.flag !== '-' && (
                            <Mono className="ml-1.5 text-xs">{l.flag}</Mono>
                          )}
                          {l.injection_suspected && (
                            <span className="ml-1.5 rounded bg-sun-500/18 px-1.5 py-0.5 font-mono text-xs font-semibold uppercase text-sun-600">
                              injection
                            </span>
                          )}
                        </td>
                        <td className="max-w-xs break-words px-3 py-2 font-mono text-xs text-soft">
                          {l.cited_text || '–'}
                        </td>
                        <td className="px-3 py-2">
                          <SourceBadge source={l.source} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Spans & Orphan CLIENT spans */}
          {(spanIds.length > 0 || orphans.length > 0) && (
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-muted">
                Trace spans ({spanIds.length})
              </h3>
              {orphans.length > 0 && (
                <div className="mt-2 space-y-1.5">
                  {orphans.map((o) => (
                    <div
                      key={o.span}
                      className="flex items-start gap-2 rounded-lg bg-wash px-3 py-2 text-xs text-body ring-1 ring-line-strong"
                    >
                      <AlertIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sun-600" />
                      <span>
                        <Mono>{o.span}</Mono> ({o.caller} → {o.callee}): {o.note}
                      </span>
                    </div>
                  ))}
                </div>
              )}
              {spanIds.length > 0 && (
                <div className="mt-2.5 grid gap-2 sm:grid-cols-2">
                  {spanIds.map((id) => {
                    const sp = idx.spans?.[id]
                    if (!sp) return null
                    return (
                      <div key={id} className="rounded-lg bg-white px-3 py-2 text-xs ring-1 ring-line">
                        <div className="flex items-center justify-between gap-2">
                          <Mono>{id}</Mono>
                          <span className="font-mono text-xs text-muted">
                            {sp.span_kind} · {sp.status_code}
                          </span>
                        </div>
                        <div className="mt-1 font-mono text-body">
                          {sp.service}
                          {sp.duration_ms != null ? ` · ${sp.duration_ms} ms` : ''}
                        </div>
                        {sp.trace_id && (
                          <div className="mt-0.5 font-mono text-xs text-muted">trace {sp.trace_id}</div>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          )}

          {/* Recorded changes */}
          {changeIds.length > 0 && (
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-muted">
                Recorded changes inspected ({changeIds.length})
              </h3>
              <div className="mt-2.5 space-y-1.5">
                {changeIds.map((id) => {
                  const ch = idx.changes[id]
                  return (
                    <div key={id} className="flex flex-wrap items-baseline justify-between gap-2 rounded-lg bg-white px-3 py-2 text-xs ring-1 ring-line">
                      <div className="min-w-0">
                        <Mono>{id}</Mono>{' '}
                        <span className="font-mono text-ink">{ch.object}</span>
                        {ch.field && <span className="ml-1.5 font-mono text-soft">{ch.field}</span>}
                        {(ch.previous_value || ch.current_value) && (
                          <span className="ml-1.5 font-mono text-sun-600">
                            ({ch.previous_value} → {ch.current_value})
                          </span>
                        )}
                      </div>
                      <span className="font-mono text-xs text-muted">
                        {ch.author} {ch.committed_at ? `· ${fmtTime(ch.committed_at)}` : ''}
                      </span>
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {totalEvidence === 0 && (
            <p className="text-xs text-muted">No evidence records attached.</p>
          )}
        </div>
      </Disclosure>

      {/* 2. AI Analyst & Agent Trajectory */}
      <Disclosure
        title="AI analyst & guardrail trajectory"
        badge={
          <span className="font-mono">
            {agentSteps.length} {agentSteps.length === 1 ? 'step' : 'steps'}
            {inc.agent?.status ? ` · ${inc.agent.status}` : ''}
          </span>
        }
        defaultOpen={inc.agent?.adapter === 'fault' || inc.agent?.status === 'escalated'}
      >
        <div className="space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              {inc.agent?.accepted ? (
                <div className="space-y-1.5 text-sm">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                    <span>Accepted proposal from</span>
                    <SourceBadge
                      source={agentSteps.find((e) => e.data?.verdict === 'accepted')?.data?.source}
                    />
                    <ConfidenceBadge level={inc.agent.accepted.confidence ?? 'insufficient'} />
                  </div>
                  <p className="max-w-[70ch] leading-relaxed text-ink">{inc.agent.accepted.summary}</p>
                  {inc.agent.accepted.action && (
                    <div className="text-xs text-soft">
                      Proposed <Mono>{inc.agent.accepted.action}</Mono> on{' '}
                      <span className="font-mono text-ink">{inc.agent.accepted.target}</span>
                    </div>
                  )}
                </div>
              ) : (
                <p className="text-sm text-sun-600">
                  No accepted AI proposal{inc.agent?.stop_reason ? `: ${inc.agent.stop_reason}` : ''}.
                </p>
              )}
              {inc.ai?.degraded && inc.ai.degraded.length > 0 && (
                <div className="mt-2 inline-flex items-center gap-1.5 rounded bg-sun-50 px-2.5 py-1 text-xs text-sun-600 ring-1 ring-sun-200">
                  AI degraded fallback: {inc.ai.degraded.map(modelFallbackLabel).join(' · ')}
                </div>
              )}
            </div>

            <Button
              size="sm"
              kind="secondary"
              disabled={busy}
              title="Replay the LLM fault test file through the code guardrails"
              onClick={onRunFault}
            >
              Run fault adapter
            </Button>
          </div>

          {agentSteps.length > 0 && (
            <div className="space-y-2 border-t border-line pt-3">
              <div className="text-xs font-semibold uppercase tracking-wider text-muted">
                Step-by-step guardrail log
              </div>
              {agentSteps.map((e) => {
                const accepted = e.data?.verdict === 'accepted'
                return (
                  <div key={e.seq} className="rounded-lg bg-white px-3.5 py-2.5 text-xs ring-1 ring-line">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-muted">Step #{e.data?.step}</span>
                      <SourceBadge source={e.data?.source} />
                      <span
                        className={`inline-flex items-center gap-1 font-mono font-semibold uppercase ${
                          accepted ? 'text-leaf-600' : 'text-clay-600'
                        }`}
                      >
                        {accepted ? <CheckIcon className="h-3 w-3" /> : <XIcon className="h-3 w-3" />}
                        {e.data?.verdict}
                      </span>
                      <span className="font-mono text-soft">guardrail: {e.data?.guardrail}</span>
                    </div>
                    <p className="mt-1 leading-relaxed text-body">{e.data?.reason}</p>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </Disclosure>

      {/* 3. Readable Decision Timeline */}
      <Disclosure
        title="Decision timeline"
        badge={<span className="font-mono tabular-nums">{timelineEvents.length} events · BDT</span>}
      >
        <ol className="space-y-2">
          {timelineEvents.map((e) => {
            const isBad = /refused|rejected|escalated|persists|closure_refused/.test(e.kind)
            const isGood = /executed|granted|resolved|closed|attributed|removed/.test(e.kind)
            const dotCls = isBad ? 'bg-clay-500' : isGood ? 'bg-leaf-500' : 'bg-faint'
            return (
              <li
                key={e.seq}
                className="flex flex-wrap items-baseline gap-x-3 gap-y-1 rounded-lg bg-white px-3.5 py-2 text-xs ring-1 ring-line"
              >
                <span className={`h-2 w-2 shrink-0 rounded-full ${dotCls}`} aria-hidden="true" />
                <time
                  dateTime={e.at}
                  title={`${fmtDateTime(e.at)} BDT`}
                  className="w-16 shrink-0 font-mono tabular-nums text-muted"
                >
                  {fmtTime(e.at)}
                </time>
                <span
                  className={`w-36 shrink-0 font-mono font-medium ${
                    isBad ? 'text-clay-600' : isGood ? 'text-leaf-600' : 'text-ink'
                  }`}
                >
                  {formatEventKind(e.kind)}
                </span>
                <span className="w-40 shrink-0 truncate font-mono text-soft" title={e.actor}>
                  {e.actor === 'twoleaf' ? (
                    <button
                      type="button"
                      onClick={onGardenHealth}
                      aria-label="twoleaf — go to Garden Health"
                      title="Go to Garden Health"
                      className="cursor-pointer rounded-sm text-leaf-700 underline decoration-leaf-500/50 underline-offset-4 hover:decoration-current"
                    >
                      {e.actor}
                    </button>
                  ) : e.actor}
                </span>
                <span className="min-w-0 flex-1 text-soft">{summarizeHistoryEvent(e)}</span>
              </li>
            )
          })}
        </ol>
      </Disclosure>
    </div>
  )
}
