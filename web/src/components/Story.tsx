// The incident told in a few boxes: where it breaks (map), four tiles that open into the proof, what the AI did,
// a dry run of the fix and the fix's progress. Every number comes from the incident record or the API.
import { useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { actionLabel, api, describeApiError, guardLabel, num, pct, plainReason } from '../api'
import { AlertIcon, CheckIcon, ChevronIcon, EyeIcon, GitIcon, ServerIcon, ShieldIcon, SparkIcon, UsersIcon, WrenchIcon, XIcon } from '../Icons'
import type { FixPreview, IncidentDetail, PlanStep } from '../types'
import { Button, Clamp, ConfidenceBadge, SourceBadge, Spinner, Surface, stagger } from '../ui'
import { firstBlockingGuard } from './PlanAndVerifySection'

const short = (field?: string | null) => field?.split('.').pop() ?? ''
const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1)
const shortSha = (s?: string | null) => (s && /^[0-9a-f]{7,40}$/.test(s) ? s.slice(0, 7) : null)

/** The step the page offers first: the first live fix, preferring one a GitOps controller would not undo. */
export function primaryStep(inc: IncidentDetail): PlanStep | null {
  const live = inc.plan.filter((s) => s.kind !== 'escalate' && !s.rejected)
  return live.find((s) => firstBlockingGuard(s)?.guard !== 'SelfHealOwnershipGuard') ?? live[0] ?? null
}

/** The step that ran (or is running), if any. */
export function ranStep(inc: IncidentDetail): PlanStep | null {
  return [...inc.plan].reverse().find((s) => inc.actions[s.id]) ?? null
}

export function fixHeadline(s: PlanStep): string {
  const f = s.params?.fields?.[0]
  if (f) return `${cap(actionLabel(s.kind))}: ${short(f.field)} → ${f.to}`
  return `${cap(actionLabel(s.kind))}${s.target ? ` on ${s.target}` : ''}`
}

const healed = (inc: IncidentDetail) => inc.state === 'RESOLVED' || !!inc.verification?.symptom_resolved

/* ------------------------------------------------------------------------------------------------ map */

/** The path a user's request takes, edge to the failing service, with the change that broke it. */
export function BlastMap({ inc }: { inc: IncidentDetail }) {
  const an = inc.analysis
  const br = an.blast_radius
  const services = br?.services ?? []
  if (!services.length) return null
  const ok = healed(inc)
  const reverted = !ok && !!inc.verification?.cause_removed
  const upstream = an.correlate?.upstream
  const failing = upstream && services.includes(upstream) ? services.indexOf(upstream) : services.length - 1
  const cause = an.attribution.cause
  const failed = br.user_visible_failed ?? an.observe.user_visible.errors
  const routes = (br.routes ?? []).map((r) => (typeof r === 'string' ? { route: r, failed: undefined } : r)).slice(0, 3)
  const nodes: { name: string; sub?: string; Icon: ComponentType<{ className?: string }>; bad?: boolean }[] = [
    { name: 'Users', sub: ok ? 'requests succeed again' : `${failed.toLocaleString()} requests failed`, Icon: UsersIcon },
    ...services.map((svc, i) => ({ name: svc, sub: br.owners?.[svc], Icon: ServerIcon, bad: i === failing })),
  ]

  const connector = (into: number) => {
    const bad = !ok && into === failing + 1
    return (
      <div key={`c${into}`} className={`flex shrink-0 items-center justify-center sm:min-w-6 sm:flex-1 ${bad ? 'text-clay-400' : ok ? 'text-leaf-400' : 'text-line-strong'}`} aria-hidden="true">
        <span className="flow-y h-6 w-0.5 sm:hidden" />
        <span className="flow-x hidden h-0.5 w-full sm:block" />
        {bad && <XIcon className="absolute h-3.5 w-3.5 rounded-full bg-white text-clay-600 ring-2 ring-white" />}
      </div>
    )
  }

  return (
    <section className="rounded-2xl border border-line bg-white px-5 py-4 shadow-card" aria-label="Where it breaks">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold text-ink">{ok ? 'Where it broke' : 'Where it breaks'}</h2>
        <span className="text-xs text-muted">the path a request takes · {br.scope}</span>
      </div>
      <div className="mt-3 flex flex-col items-stretch sm:flex-row sm:items-center">
        {nodes.map((n, i) => (
          <div key={n.name} className="contents">
            {i > 0 && <div className="relative flex justify-center sm:flex-1">{connector(i)}</div>}
            <div
              style={stagger(i)}
              className={`animate-rise-in flex min-w-0 items-center gap-2.5 rounded-xl px-3 py-2 ring-1 sm:max-w-[13rem] ${
                n.bad && !ok
                  ? 'animate-halo bg-clay-50 ring-clay-200'
                  : n.bad && ok
                    ? 'animate-halo-leaf bg-leaf-50 ring-leaf-200'
                    : 'bg-white ring-line'
              }`}
            >
              <span
                className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                  n.bad ? (ok ? 'bg-leaf-600 text-white' : 'bg-clay-600 text-white') : 'bg-wash text-soft'
                }`}
              >
                <n.Icon className="h-4 w-4" />
              </span>
              <span className="min-w-0">
                <span className="block truncate text-sm font-semibold text-ink">{n.name}</span>
                {n.sub && <span className="block truncate text-xs text-muted">{n.sub}</span>}
              </span>
            </div>
          </div>
        ))}
      </div>
      {(cause?.object || routes.length > 0) && (
        <div className="mt-3 flex flex-col gap-2 border-t border-divider pt-3 text-xs sm:flex-row sm:items-center sm:justify-between">
          {cause?.object && (
            <span className={`flex min-w-0 items-center gap-1.5 ${ok ? 'text-leaf-700' : 'text-clay-700'}`}>
              {ok ? <CheckIcon className="h-3.5 w-3.5 shrink-0" /> : <AlertIcon className="h-3.5 w-3.5 shrink-0" />}
              <span className="min-w-0">
                {ok ? 'Fixed: ' : reverted ? 'Reverted, but users still fail for another reason: ' : 'Broken by: '}
                <strong className="font-semibold">{cause.field ? `${short(cause.field)} ${cause.previous_value} → ${cause.current_value}` : 'a change'}</strong> on{' '}
                <span className="font-mono">{cause.object}</span>
                {shortSha(cause.commit) && <> · commit <span className="font-mono">{shortSha(cause.commit)}</span></>}
              </span>
            </span>
          )}
          {routes.length > 0 && !ok && (
            <span className="flex flex-wrap gap-1.5">
              {routes.map((r) => (
                <span key={r.route} className="rounded-full bg-wash px-2 py-0.5 font-mono text-[11px] text-soft ring-1 ring-line">
                  {r.route}
                  {r.failed != null && <span className="ml-1 text-clay-600">{r.failed.toLocaleString()}</span>}
                </span>
              ))}
            </span>
          )}
        </div>
      )}
    </section>
  )
}

/* ------------------------------------------------------------------------------------------------ tiles */

export type TileId = 'observe' | 'why' | 'ai' | 'plan'

type Tile = { id: TileId; label: string; Icon: ComponentType<{ className?: string }>; tone: string; big: ReactNode; sub: ReactNode; foot?: ReactNode }

function tilesFor(inc: IncidentDetail): Tile[] {
  const an = inc.analysis
  const uv = an.observe.user_visible
  const att = an.attribution
  const cause = att.cause
  const ok = healed(inc)
  const reads = an.correlate?.log_reads ?? []
  const modes = [...new Set(reads.map((r) => r.mode).filter((m) => m && m !== 'none' && m !== 'unknown'))]
  const acc = inc.agent?.accepted
  const ran = ranStep(inc)
  const step = ran ?? primaryStep(inc)
  const stop = step && !ran ? firstBlockingGuard(step) : null
  const v = inc.verification
  const git = ran ? inc.actions[ran.id]?.git : undefined

  return [
    {
      id: 'observe',
      label: 'The issue',
      Icon: UsersIcon,
      tone: ok ? 'text-leaf-600' : 'text-clay-600',
      big: ok ? `Users recovered` : `${pct(uv.rate)} of requests fail`,
      sub: ok
        ? `It was ${pct(uv.rate)} failing, ${num(uv.burn_rate, 1)}× the budget burn.`
        : `${uv.errors.toLocaleString()} of ${uv.total.toLocaleString()} requests · budget burning ${num(uv.burn_rate, 1)}× · ${inc.severity}`,
    },
    {
      id: 'why',
      label: 'The cause',
      Icon: GitIcon,
      tone: cause?.object ? 'text-sun-600' : 'text-muted',
      big: cause?.object
        ? cause.field
          ? `${short(cause.field)} ${cause.previous_value} → ${cause.current_value}`
          : cause.summary ?? cause.object
        : (att.finding ?? att.status) === 'NO_INCIDENT'
          ? 'No change explains a failure'
          : 'Not named: evidence too thin',
      sub: cause?.object
        ? `on ${cause.object}${shortSha(cause.commit) ? ` · commit ${shortSha(cause.commit)}` : ''}${cause.author ? ` · ${cause.author}` : ''}`
        : 'TWOLEAF does not guess: it asks a person.',
      foot: <ConfidenceBadge level={att.confidence} />,
    },
    {
      id: 'ai',
      label: 'What the AI did',
      Icon: SparkIcon,
      tone: 'text-mist-700',
      big: acc?.attribution_agrees ? 'Agrees with the cause' : inc.agent ? cap(inc.agent.status.replace(/_/g, ' ')) : 'Not run yet',
      sub: [
        reads.length ? `read ${reads.length} log line${reads.length === 1 ? '' : 's'}${modes.length ? `: ${modes.join(', ').replace(/_/g, ' ')}` : ''}` : null,
        cause?.intent ? `commit intent ${cause.intent.intent}` : null,
        acc?.evidence?.length ? `cites ${acc.evidence.length} evidence ids` : null,
      ]
        .filter(Boolean)
        .join(' · ') || 'The model only proposes; code checks decide.',
      foot: reads[0]?.source || inc.agent?.adapter ? <SourceBadge source={reads[0]?.source ?? inc.agent?.adapter} /> : undefined,
    },
    {
      id: 'plan',
      label: ran ? 'The fix' : 'The proposed fix',
      Icon: WrenchIcon,
      tone: ran ? 'text-leaf-600' : stop ? 'text-sun-600' : 'text-leaf-600',
      big: step ? fixHeadline(step) : inc.state === 'ESCALATED' ? 'Handed to an engineer' : 'No automatic fix',
      sub: (
        <span data-tour="verify">
          {!step
            ? 'Nothing safe to undo automatically.'
            : ran
              ? fixStatus()
              : stop
                ? `Waiting: ${guardLabel(stop.guard).toLowerCase()}`
                : step.may_execute
                  ? 'All 8 safety checks pass'
                  : 'Needs approval'}
        </span>
      ),
    },
  ]

  function fixStatus() {
    return (
      <>
          {v
            ? v.symptom_resolved
              ? `Measured: ${pct(v.before?.rate)} → ${pct(v.after?.rate, 3)} failing`
              : 'Measured: users still fail'
            : inc.actions[ran!.id]?.status === 'applied'
              ? 'Applied, now measuring'
              : 'Queued for the worker'}
          {git ? ` · Git ${git.merge ? `PR #${git.pr} merged` : git.commit.slice(0, 7)}` : ''}
      </>
    )
  }
}

/** Four boxes with what matters; a click opens the proof right under its row. */
export function StoryTiles({
  inc,
  open,
  onToggle,
  panel,
}: {
  inc: IncidentDetail
  open: TileId | null
  onToggle: (id: TileId) => void
  panel: ReactNode
}) {
  const tiles = tilesFor(inc)
  return (
    <div className="grid grid-flow-row-dense gap-3 sm:grid-cols-2">
      {tiles.map((t, i) => (
        <div key={t.id} className="contents">
          <button
            type="button"
            data-tour={t.id}
            onClick={() => onToggle(t.id)}
            aria-expanded={open === t.id}
            aria-controls={`panel-${t.id}`}
            style={stagger(i)}
            className={`animate-rise-in group flex h-full min-h-[7.5rem] cursor-pointer flex-col rounded-2xl border bg-white p-4 text-left shadow-card transition-[box-shadow,transform,border-color] duration-200 ease-out hover:-translate-y-0.5 hover:shadow-lift ${
              open === t.id ? 'border-leaf-400 ring-2 ring-leaf-100' : 'border-line hover:border-line-strong'
            }`}
          >
            <span className="flex w-full items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-muted">
                <t.Icon className={`h-4 w-4 ${t.tone}`} />
                {t.label}
              </span>
              <span className="flex items-center gap-1 text-xs font-medium text-leaf-700 opacity-80 transition-opacity group-hover:opacity-100">
                {open === t.id ? 'Close' : 'Details'}
                <ChevronIcon open={open === t.id} className="h-3.5 w-3.5" />
              </span>
            </span>
            <span className="mt-2 text-[15px] font-semibold leading-snug text-ink">{t.big}</span>
            <span className="mt-1 line-clamp-2 text-sm leading-relaxed text-soft">{t.sub}</span>
            {t.foot && <span className="mt-auto pt-3">{t.foot}</span>}
          </button>
          {open === t.id && (
            <div id={`panel-${t.id}`} className="animate-rise-in col-span-full scroll-mt-20">
              {panel}
            </div>
          )}
        </div>
      ))}
    </div>
  )
}

/* ------------------------------------------------------------------------------------------------ AI */

/** What the models read and concluded. They only propose: code decides what runs. */
export function AiSection({ inc }: { inc: IncidentDetail }) {
  const an = inc.analysis
  const reads = an.correlate?.log_reads ?? []
  const intent = an.attribution.cause?.intent
  const ag = inc.agent
  const acc = ag?.accepted
  const degraded = inc.ai?.degraded ?? []
  const injections = [...(inc.ai?.injections ?? []), ...(an.attribution.injections ?? [])]

  return (
    <Surface
      tour="ai"
      title="What the AI did"
      subtitle="Models read the logs and commit messages and an agent cross-checks the cause. They only propose: the safety checks in code decide what may run."
      right={ag?.adapter ? <SourceBadge source={ag.adapter} /> : undefined}
    >
      <div className="space-y-5">
        {/* the agent's conclusion, first: it is what the operator weighs */}
        <div className="rounded-xl bg-mist-50/60 p-4 ring-1 ring-mist-200">
          <div className="flex flex-wrap items-center gap-2">
            <SparkIcon className="h-4 w-4 text-mist-700" />
            <span className="text-sm font-semibold text-ink">The agent's conclusion</span>
            {acc && (
              <span
                className={`rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ${
                  acc.attribution_agrees ? 'bg-leaf-50 text-leaf-700 ring-leaf-200' : 'bg-sun-50 text-sun-700 ring-sun-200'
                }`}
              >
                {acc.attribution_agrees ? 'agrees with the cause' : 'does not confirm the cause'}
              </span>
            )}
            {acc?.confidence && <ConfidenceBadge level={acc.confidence} />}
          </div>
          {acc?.summary ? (
            <Clamp text={acc.summary.replace(/ -> /g, ' → ')} lines={3} className="mt-2 text-sm leading-relaxed text-body" />
          ) : (
            <p className="mt-2 text-sm text-soft">
              {ag ? `The agent stopped: ${ag.stop_reason ?? ag.status}.` : 'The agent has not run for this incident.'}
            </p>
          )}
          {acc?.evidence?.length ? (
            <div className="mt-3 flex flex-wrap gap-1.5">
              {acc.evidence.slice(0, 10).map((e) => (
                <span key={e} className="rounded bg-white px-1.5 py-0.5 font-mono text-[11px] text-soft ring-1 ring-line">
                  {e}
                </span>
              ))}
              {acc.evidence.length > 10 && <span className="text-xs text-muted">+{acc.evidence.length - 10} more</span>}
            </div>
          ) : null}
          {acc?.action && (
            <p className="mt-3 text-xs text-soft">
              It proposed: <strong className="font-semibold text-ink">{actionLabel(acc.action)}</strong>
              {acc.target ? ` on ${acc.target}` : ''}
              {acc.field ? ` (${short(acc.field)} → ${acc.to_value})` : ''}. The plan is built by code, not taken from it.
            </p>
          )}
        </div>

        {reads.length > 0 && (
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-muted">Log lines the model read ({reads.length})</h3>
            <ul className="mt-2 divide-y divide-divider rounded-xl ring-1 ring-line">
              {reads.slice(0, 8).map((r, i) => (
                <li key={`${r.id}-${i}`} style={stagger(i)} className="animate-rise-in flex flex-col gap-1 px-3 py-2.5 sm:flex-row sm:items-center sm:gap-3">
                  <span className="w-32 shrink-0 truncate font-mono text-xs text-soft">{r.service}</span>
                  <span className="shrink-0 text-sm font-medium text-ink">{(r.mode ?? 'unknown').replace(/_/g, ' ')}</span>
                  <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted" title={r.cited_text}>
                    {r.cited_text ? `“${r.cited_text}”` : ''}
                  </span>
                  <span className="flex shrink-0 items-center gap-1.5">
                    {r.injection_suspected && (
                      <span className="rounded bg-clay-50 px-1.5 py-0.5 text-[11px] font-semibold text-clay-700 ring-1 ring-clay-200">injection flagged</span>
                    )}
                    {r.confidence && <ConfidenceBadge level={r.confidence} />}
                    <SourceBadge source={r.source} />
                  </span>
                </li>
              ))}
            </ul>
            {reads.length > 8 && <p className="mt-1.5 text-xs text-muted">{reads.length - 8} more under Evidence at the bottom of the page.</p>}
          </div>
        )}

        {intent && (
          <div className="flex flex-col gap-1 rounded-xl px-3 py-2.5 ring-1 ring-line sm:flex-row sm:items-center sm:gap-3">
            <span className="text-xs font-semibold uppercase tracking-wider text-muted">Commit message</span>
            <span className="text-sm text-body">
              intent <strong className="font-semibold text-ink">{intent.intent}</strong>
              {intent.cited_text ? <span className="font-mono text-xs text-muted"> · “{intent.cited_text}”</span> : null}
            </span>
            <span className="flex items-center gap-1.5 sm:ml-auto">
              {intent.confidence && <ConfidenceBadge level={intent.confidence} />}
              <SourceBadge source={intent.source} />
            </span>
          </div>
        )}

        {(degraded.length > 0 || injections.length > 0) && (
          <div className="space-y-2">
            {degraded.length > 0 && (
              <p className="flex items-start gap-2 rounded-xl bg-sun-50 px-3 py-2 text-sm text-sun-800 ring-1 ring-sun-200">
                <AlertIcon className="mt-0.5 h-4 w-4 shrink-0" /> A model path was down, so TWOLEAF fell back: {degraded.join('; ')}.
              </p>
            )}
            {injections.length > 0 && (
              <p className="flex items-start gap-2 rounded-xl bg-clay-50 px-3 py-2 text-sm text-clay-800 ring-1 ring-clay-200">
                <ShieldIcon className="mt-0.5 h-4 w-4 shrink-0" /> {injections.length} instruction{injections.length === 1 ? '' : 's'} hidden in the
                telemetry {injections.length === 1 ? 'was' : 'were'} treated as data and ignored.
              </p>
            )}
          </div>
        )}
        <p className="text-xs text-muted">Every step of the agent's reasoning is under Evidence → AI trajectory at the bottom of the page.</p>
      </div>
    </Surface>
  )
}

/* ------------------------------------------------------------------------------------------------ dry run */

/** What a step would do, measured on the stored traffic with the step applied to a copy. Nothing changes. */
export function FixPreviewCard({ inc, step, auto = false }: { inc: IncidentDetail; step: PlanStep; auto?: boolean }) {
  const [p, setP] = useState<FixPreview | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const run = async () => {
    setBusy(true)
    setErr(null)
    const r = await api<FixPreview>(`/incidents/${inc.id}/actions/${step.id}/preview`, 'GET', undefined, true)
    setBusy(false)
    if (r.ok) setP(r.body)
    else setErr(describeApiError(r.body).headline)
  }
  const started = useRef(false) // "Preview" in the decision card opens this panel and runs it once
  useEffect(() => {
    if (auto && !started.current) {
      started.current = true
      void run()
    }
  })

  const budget = inc.analysis.observe.budget_fraction
  const scale = p ? Math.max(p.before.rate, p.after.rate, budget) * 1.1 || 1 : 1
  const budgetSeen = budget / scale > 0.02 // a line at 0.1% of a 14% bar would sit on the edge, unseen
  const bar = (rate: number) => `${Math.max(0.8, (rate / scale) * 100)}%`
  const changed = p
    ? Object.keys({ ...(p.values_after ?? {}) }).filter((k) => JSON.stringify(p.values_after?.[k]) !== JSON.stringify(p.values_before?.[k]))
    : []

  return (
    <div className="rounded-2xl border border-mist-200 bg-mist-50/50 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <EyeIcon className="mt-0.5 h-4 w-4 shrink-0 text-mist-700" />
          <div>
            <div className="text-sm font-semibold text-ink">Dry run: what {fixHeadline(step).toLowerCase()} would do</div>
            <p className="text-xs text-soft">The stored traffic replayed with this step applied to a copy. Nothing is changed: not the mesh, not Git.</p>
          </div>
        </div>
        <Button size="sm" kind="secondary" onClick={run} loading={busy}>
          {busy ? <Spinner className="h-3.5 w-3.5" /> : <EyeIcon className="h-3.5 w-3.5" />}
          {p ? 'Run again' : 'Run the dry run'}
        </Button>
      </div>

      {err && <p className="mt-3 text-sm text-clay-700">{err}</p>}

      {p && (
        <div key={JSON.stringify(p.after)} className="mt-4 space-y-3">
          {[
            { label: 'Now', rate: p.before.rate, burn: p.before.burn_rate, cls: 'bg-clay-400' },
            { label: 'With this fix', rate: p.after.rate, burn: p.after.burn_rate, cls: p.symptom_resolved ? 'bg-leaf-500' : 'bg-sun-500' },
          ].map((b, i) => (
            <div key={b.label} className="grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-3 sm:grid-cols-[7.5rem_minmax(0,1fr)_8rem]">
              <span className="text-xs font-medium text-soft">{b.label}</span>
              <span className="relative h-3 rounded-full bg-white ring-1 ring-line">
                <span style={{ ...stagger(i * 3), width: bar(b.rate) }} className={`animate-grow-x absolute inset-y-0 left-0 rounded-full ${b.cls}`} />
                {budgetSeen && (
                  <span
                    className="absolute -top-1 -bottom-1 w-px bg-ink/40"
                    style={{ left: `${(budget / scale) * 100}%` }}
                    title={`error budget ${pct(budget)}`}
                    aria-hidden="true"
                  />
                )}
              </span>
              <span className="col-start-2 font-mono text-xs tabular-nums text-body sm:col-start-auto sm:text-right">
                {pct(b.rate, 3)} · {num(b.burn, 1)}× burn
              </span>
            </div>
          ))}
          <p className="text-[11px] text-muted">
            {budgetSeen ? `The thin line is the error budget (${pct(budget)}).` : `The error budget is ${pct(budget)} of requests.`}
          </p>

          <div className="flex flex-wrap gap-2">
            {[
              ['Cause removed', p.cause_removed],
              ['Users recovered', p.symptom_resolved],
            ].map(([label, yes], i) => (
              <span
                key={String(label)}
                style={stagger(i + 4)}
                className={`animate-pop-in inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ${
                  yes ? 'bg-leaf-50 text-leaf-700 ring-leaf-200' : 'bg-clay-50 text-clay-700 ring-clay-200'
                }`}
              >
                {yes ? <CheckIcon className="h-3.5 w-3.5" /> : <XIcon className="h-3.5 w-3.5" />}
                {label}
              </span>
            ))}
            {p.confined && (
              <span className="inline-flex items-center rounded-full bg-white px-2.5 py-1 text-xs text-body ring-1 ring-line">
                {p.confined.what}: {p.confined.before.toLocaleString()} → {p.confined.after.toLocaleString()}
              </span>
            )}
          </div>
          {changed.length > 0 && (
            <p className="text-xs text-soft">
              Would set{' '}
              {changed.map((k, i) => (
                <span key={k}>
                  {i > 0 && ', '}
                  <span className="font-mono">{short(k)}</span> {String(p.values_before?.[k] ?? '–')} → <strong className="font-semibold text-ink">{String(p.values_after?.[k])}</strong>
                </span>
              ))}
              .
            </p>
          )}
          <Clamp text={cap(plainReason(p.summary)).replace(/ -> /g, ' → ')} className="text-xs text-muted" />
        </div>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------------------------------------ progress */

/** An approved fix on its way: queued, applied (and committed to Git), traffic replayed, measured. */
export function FixProgress({ inc, onGit }: { inc: IncidentDetail; onGit: () => void }) {
  const step = ranStep(inc)
  if (!step) return null // stays after the fix, as the record of what ran
  const a = inc.actions[step.id]
  const applied = a?.status === 'applied'
  const v = inc.verification
  const git = a?.git
  const stages: { title: string; detail: ReactNode; done: boolean; active: boolean }[] = [
    { title: 'Queued', detail: `approved fix sent to the worker${a?.by ? ` by ${a.by}` : ''}`, done: !!a && a.status !== 'queued', active: a?.status === 'queued' },
    {
      title: 'Fix applied',
      detail: git ? (
        <button type="button" onClick={onGit} className="cursor-pointer text-left font-medium text-leaf-700 underline decoration-leaf-200 underline-offset-2 hover:decoration-leaf-600">
          {git.merge ? `PR #${git.pr}: CI passed, merged as ${git.merge.slice(0, 7)}` : `committed ${git.commit.slice(0, 7)} on ${git.branch}`}
        </button>
      ) : applied ? (
        'changed on the mesh (this change was not made in Git)'
      ) : (
        fixHeadline(step)
      ),
      done: applied,
      active: !applied && a?.status !== 'queued',
    },
    { title: 'Replaying traffic', detail: 'the stored requests, with the fix in place', done: !!v, active: applied && !v },
    {
      title: 'Measured',
      detail: v ? (v.symptom_resolved ? `${pct(v.before?.rate)} → ${pct(v.after?.rate, 3)} failing` : 'users still fail') : 'cause gone? users back?',
      done: !!v,
      active: false,
    },
  ]
  return (
    <section className="animate-rise-in rounded-2xl border border-leaf-200 bg-white px-5 py-4 shadow-card" aria-label="Fix progress" aria-live="polite">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold text-ink">The fix, step by step</h2>
        {v && (
          <span className={`text-xs font-semibold ${v.symptom_resolved ? 'text-leaf-700' : 'text-clay-700'}`}>
            {v.symptom_resolved ? 'users recovered' : v.cause_removed ? 'cause gone, users still fail' : 'did not work'}
          </span>
        )}
      </div>
      <ol className="mt-3 grid gap-3 sm:grid-cols-4 sm:gap-2">
        {stages.map((s, i) => (
          <li key={s.title} className="relative flex gap-3 sm:flex-col sm:gap-2">
            <div className="flex items-center gap-2 sm:w-full">
              <span
                className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full ring-1 ${
                  s.done ? 'animate-pop-in bg-leaf-600 text-white ring-leaf-500' : s.active ? 'bg-mist-50 text-mist-700 ring-mist-200' : 'bg-white text-faint ring-line'
                }`}
              >
                {s.done ? <CheckIcon className="h-3.5 w-3.5" /> : s.active ? <Spinner className="h-3.5 w-3.5" /> : <span className="text-xs font-semibold">{i + 1}</span>}
              </span>
              {i < stages.length - 1 && (
                <span className="hidden h-0.5 flex-1 overflow-hidden rounded bg-line sm:block" aria-hidden="true">
                  {s.done && <span className="animate-grow-x block h-full bg-leaf-400" />}
                </span>
              )}
            </div>
            <div className="min-w-0">
              <div className={`text-sm font-semibold ${s.done || s.active ? 'text-ink' : 'text-muted'}`}>{s.title}</div>
              <div className="text-xs leading-relaxed text-soft">{s.detail}</div>
            </div>
          </li>
        ))}
      </ol>
    </section>
  )
}
