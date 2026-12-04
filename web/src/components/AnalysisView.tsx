import { useEffect, useMemo, useRef, useState, type ComponentType } from 'react'
import { AlertIcon, CheckIcon, GitIcon, ServerIcon, ShieldIcon, SparkIcon, UsersIcon } from '../Icons'
import { stagger } from '../story-helpers'
import type { JobStage } from '../types'
import { Button, SourceBadge, Spinner } from '../ui'

/** A replay or upload being analysed, as the worker reports it (App follows the job). */
export type Analysis = {
  key: string // scenario.reading, or the uploaded file name
  scenario: string
  title?: string | null
  readingLabel: string
  status: 'sending' | 'pending' | 'claimed' | 'done' | 'failed' | 'stalled'
  ahead: number
  attempts: number
  stages: JobStage[]
  incident: string | null
  note: string | null
  t0: number
}

type Meta = { title: string; ai?: boolean; Icon: ComponentType<{ className?: string }> }
const META: Record<string, Meta> = {
  telemetry: { title: 'Read the stored telemetry', Icon: ServerIcon },
  logs: { title: 'The AI read the error logs', ai: true, Icon: SparkIcon },
  commits: { title: 'The AI judged the commit messages', ai: true, Icon: SparkIcon },
  measure: { title: 'Measured what users feel', Icon: UsersIcon },
  updated: { title: 'Same incident, refreshed', Icon: CheckIcon },
  cause: { title: 'Named the change behind it', Icon: GitIcon },
  agent: { title: 'The AI agent cross-checked the evidence', ai: true, Icon: SparkIcon },
  plan: { title: 'Planned the fix and ran the 8 safety checks', Icon: ShieldIcon },
}
const EXPECTED = 7 // telemetry, logs, commits, measure, cause, agent, plan
const REVEAL_MS = 480 // each stage stays on screen long enough to be read, however fast the worker was
const OPEN_MS = 1800

/** The latest attempt's stages, one row per stage (a stage reported twice keeps its newest words). */
function collapse(stages: JobStage[]): JobStage[] {
  const last = Math.max(0, ...stages.map((s) => s.attempt ?? 0))
  const rows: JobStage[] = []
  for (const s of stages.filter((x) => (x.attempt ?? 0) === last)) {
    const i = rows.findIndex((r) => r.stage === s.stage)
    if (i >= 0) rows[i] = s
    else rows.push(s)
  }
  return rows
}

const arrows = (t: string) => t.replace(/ -> /g, ' → ')

export function AnalysisView({
  a,
  onOpen,
  onBack,
  onRetry,
}: {
  a: Analysis
  onOpen: (id: string) => void
  onBack: () => void
  onRetry: () => void
}) {
  const rows = useMemo(() => collapse(a.stages), [a.stages])
  const [shown, setShown] = useState(0)
  const [now, setNow] = useState(() => Date.now())
  const [stay, setStay] = useState(false)
  const running = a.status === 'sending' || a.status === 'pending' || a.status === 'claimed'

  // reveal one stage at a time: a two-second analysis still reads as the seven steps it took
  useEffect(() => {
    if (shown >= rows.length) return
    const t = setTimeout(() => setShown((n) => n + 1), shown === 0 ? 200 : REVEAL_MS)
    return () => clearTimeout(t)
  }, [shown, rows.length])

  useEffect(() => {
    if (!running) {
      const snap = setTimeout(() => setNow(Date.now()), 0)
      return () => clearTimeout(snap)
    }
    const t = setInterval(() => setNow(Date.now()), 250)
    return () => clearInterval(t)
  }, [running])

  const settled = !running && shown >= rows.length
  const opening = settled && a.status === 'done' && !!a.incident && !stay
  const openRef = useRef(onOpen)
  useEffect(() => {
    openRef.current = onOpen
  }, [onOpen])
  useEffect(() => {
    if (!opening || !a.incident) return
    const id = a.incident
    const t = setTimeout(() => openRef.current(id), OPEN_MS)
    return () => clearTimeout(t)
  }, [opening, a.incident])

  const elapsedMs = Math.max(0, now - a.t0)
  const secsLabel = elapsedMs < 1000 ? '< 1 s' : `${Math.round(elapsedMs / 1000)} s`
  const progress = a.status === 'done' && settled ? 1 : Math.min(0.95, shown / EXPECTED)
  const waiting =
    a.status === 'sending'
      ? 'Sending the telemetry…'
      : a.status === 'pending'
        ? a.attempts > 0
          ? `Retrying after an error (try ${a.attempts + 1} of 3)…`
          : a.ahead > 0
            ? `Queued behind ${a.ahead} other job${a.ahead === 1 ? '' : 's'}…`
            : 'Waiting for the worker…'
        : 'Starting the analysis…'
  const updated = rows.some((r) => r.stage === 'updated')
  const finalState = rows.find((r) => r.stage === 'plan')?.state ?? a.note?.split(' ')[2]

  return (
    <div className="mx-auto max-w-3xl px-4 py-8 sm:px-6">
      <div className="animate-rise-in overflow-hidden rounded-3xl border border-line bg-white shadow-lift">
        {/* progress along the top edge */}
        <div className="h-1 bg-wash">
          <div
            className={`h-full origin-left transition-transform duration-500 ease-out ${a.status === 'failed' || a.status === 'stalled' ? 'bg-clay-500' : 'bg-leaf-500'}`}
            style={{ transform: `scaleX(${progress})` }}
          />
        </div>

        <header className="flex items-start gap-4 border-b border-divider px-5 py-5 sm:px-7">
          <span className="flex h-12 min-w-12 shrink-0 items-center justify-center rounded-2xl bg-leaf-50 px-2 font-mono text-lg font-bold text-leaf-700 ring-1 ring-leaf-200">
            {a.scenario.length <= 3 ? a.scenario : <SparkIcon className="h-6 w-6" />}
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-xs font-semibold uppercase tracking-wider text-muted">
              {!settled ? 'Analysing now' : a.status === 'done' ? 'Analysis finished' : 'Analysis stopped'} · {a.readingLabel}
            </div>
            <h1 className="mt-0.5 text-xl font-semibold leading-snug tracking-tight text-ink sm:text-2xl">
              {a.title ?? a.scenario}
            </h1>
            <p className="mt-1.5 max-w-[60ch] text-sm leading-relaxed text-soft">
              TWOLEAF replays the stored telemetry, measures what users feel and names the change behind it. The AI reads
              logs and commits; code checks decide what may run.
            </p>
          </div>
          <span className="hidden shrink-0 rounded-full bg-wash px-2.5 py-1 font-mono text-xs tabular-nums text-soft ring-1 ring-line sm:inline">
            {secsLabel}
          </span>
        </header>

        <ol className="relative px-5 py-5 sm:px-7" aria-live="polite">
          {rows.slice(0, shown).map((r, i) => {
            const meta = META[r.stage] ?? { title: r.stage, Icon: CheckIcon }
            const active = running && i === rows.length - 1
            return (
              <li key={r.stage} className="animate-rise-in relative flex gap-3.5 pb-4 last:pb-0">
                {/* the line joining this step to the next */}
                {(i < shown - 1 || running) && (
                  <span className="absolute left-[15px] top-8 bottom-0 w-0.5 origin-top animate-grow-y bg-leaf-200" aria-hidden="true" />
                )}
                <span
                  className={`relative z-10 flex h-8 w-8 shrink-0 items-center justify-center rounded-full ring-1 ${
                    active ? 'bg-mist-50 text-mist-700 ring-mist-200' : 'animate-pop-in bg-leaf-600 text-white ring-leaf-500'
                  }`}
                >
                  {active ? <Spinner className="h-4 w-4" /> : <CheckIcon className="h-4 w-4" />}
                </span>
                <div className="min-w-0 flex-1 pt-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-ink">{meta.title}</span>
                    {meta.ai && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-mist-50 px-2 py-0.5 text-[11px] font-semibold text-mist-700 ring-1 ring-mist-200">
                        <SparkIcon className="h-3 w-3" /> AI
                      </span>
                    )}
                    {r.source && <SourceBadge source={r.source} />}
                  </div>
                  <p className="mt-0.5 text-sm leading-relaxed text-soft">{arrows(r.detail)}</p>
                </div>
              </li>
            )
          })}

          {running && shown >= rows.length && rows.length === 0 && (
            <li className="animate-rise-in flex items-center gap-3.5">
              <span className="flex h-8 w-8 items-center justify-center rounded-full bg-mist-50 text-mist-700 ring-1 ring-mist-200">
                <Spinner />
              </span>
              <span className="text-sm text-soft">{waiting}</span>
            </li>
          )}
          {running && shown >= rows.length && rows.length > 0 && (
            <li className="mt-1 pl-[46px] text-xs text-muted">Working on the next step…</li>
          )}
        </ol>

        {settled && (
          <div className="animate-rise-in border-t border-divider px-5 py-5 sm:px-7">
            {a.status === 'done' && a.incident ? (
              <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-start gap-3">
                  <span className="animate-pop-in flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-leaf-600 text-white">
                    <CheckIcon className="h-5 w-5" />
                  </span>
                  <div>
                    <div className="text-base font-semibold text-ink">
                      {updated ? `${a.incident} refreshed` : `${a.incident} opened`}
                      {finalState && (
                        <span className="ml-2 rounded-full bg-wash px-2 py-0.5 align-middle font-mono text-[11px] font-medium text-soft ring-1 ring-line">
                          {finalState.replace(/_/g, ' ')}
                        </span>
                      )}
                    </div>
                    <p className="text-sm text-soft">
                      {updated
                        ? 'This telemetry already had an open incident, so TWOLEAF updated it instead of opening a second one.'
                        : stay
                          ? 'It stays in the queue on the left.'
                          : 'Opening it now, so you can see the cause, the fix and what the AI did.'}
                    </p>
                  </div>
                </div>
                <div className="flex shrink-0 gap-2">
                  {!stay && (
                    <Button kind="ghost" size="sm" onClick={() => setStay(true)}>
                      Stay here
                    </Button>
                  )}
                  <Button kind="primary" onClick={() => onOpen(a.incident!)}>
                    Open {a.incident}
                  </Button>
                </div>
              </div>
            ) : a.status === 'done' ? (
              <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-start gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-leaf-50 text-leaf-700 ring-1 ring-leaf-200">
                    <UsersIcon className="h-5 w-5" />
                  </span>
                  <div>
                    <div className="text-base font-semibold text-ink">No incident: users are fine</div>
                    <p className="text-sm text-soft">The failures stay inside the error budget, so there is nothing to fix.</p>
                  </div>
                </div>
                <Button kind="secondary" onClick={onBack}>
                  Close
                </Button>
              </div>
            ) : (
              <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-start gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-clay-50 text-clay-600 ring-1 ring-clay-200">
                    <AlertIcon className="h-5 w-5" />
                  </span>
                  <div>
                    <div className="text-base font-semibold text-ink">
                      {a.status === 'stalled' ? 'Still waiting for the worker' : 'The analysis did not finish'}
                    </div>
                    <p className="text-sm text-soft">{a.note}</p>
                  </div>
                </div>
                <div className="flex shrink-0 gap-2">
                  <Button kind="ghost" size="sm" onClick={onBack}>
                    Close
                  </Button>
                  <Button kind="secondary" onClick={onRetry}>
                    Try again
                  </Button>
                </div>
              </div>
            )}
            {opening && (
              <div className="mt-4 h-1 overflow-hidden rounded-full bg-wash" aria-hidden="true">
                <div className="h-full animate-grow-x bg-leaf-400" style={{ animationDuration: `${OPEN_MS}ms`, animationTimingFunction: 'linear' }} />
              </div>
            )}
          </div>
        )}
      </div>

      {/* the steps every analysis takes, so the first run explains itself */}
      {rows.length === 0 && (
        <ul className="mt-5 grid gap-2 sm:grid-cols-2">
          {['telemetry', 'measure', 'cause', 'plan'].map((k, i) => {
            const m = META[k]
            return (
              <li key={k} style={stagger(i + 1)} className="animate-rise-in flex items-center gap-2.5 rounded-xl bg-white/70 px-3 py-2.5 text-sm text-soft ring-1 ring-line">
                <m.Icon className="h-4 w-4 text-leaf-600" />
                {m.title}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
