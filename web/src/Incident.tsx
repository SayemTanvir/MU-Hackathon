import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { api, canRole, describeApiError, fmtTime, rolesFor, usePoll } from './api'
import { AttributionSection } from './components/AttributionSection'
import { DetailsSection } from './components/DetailsSection'
import { GitTimeline, PostmortemCard } from './components/GitTimeline'
import { EvidenceGraph } from './components/EvidenceGraph'
import { LifecycleTrack, NextActionBar } from './components/LifecycleAndCommandBar'
import { ObserveSection } from './components/ObserveSection'
import { RecoveryPlanSection, VerificationSection } from './components/PlanAndVerifySection'
import { AiSection, BlastMap, FixPreviewCard, FixProgress, StoryTiles, type TileId } from './components/Story'
import { AlertIcon, CheckIcon, XIcon } from './Icons'
import { primaryStep, ranStep, stagger } from './story-helpers'
import type { ApiResult, IncidentDetail, Operator, PlanStep } from './types'
import { SeverityBadge, SkeletonBlock, StateBadge } from './ui'

export default function Incident({
  id,
  op,
  tick,
  killSwitch,
  platformAutonomy,
  onGardenHealth,
}: {
  id: string
  op: Operator
  tick: number
  killSwitch: boolean
  platformAutonomy: string
  onGardenHealth: () => void
}) {
  const [inc, setInc] = useState<IncidentDetail | null>(null)
  const [missing, setMissing] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [last, setLast] = useState<(ApiResult & { note?: string }) | null>(null)
  const [busy, setBusy] = useState(false)
  const [keys, setKeys] = useState<Record<string, string>>({})
  const [closeNote, setCloseNote] = useState('')
  const [tile, setTile] = useState<TileId | null>(null) // the box opened into its proof
  const [previewFor, setPreviewFor] = useState<string | null>(null) // "Preview" pressed: run that dry run once

  const seq = useRef(0) // only the newest load is shown: a late answer (or one for the last incident) is dropped
  const load = useCallback(async () => {
    const n = ++seq.current
    const r = await api<IncidentDetail>(`/incidents/${id}`, 'GET', undefined, true)
    if (n !== seq.current) return
    if (r.ok && r.body) {
      setInc(r.body)
      setMissing(false)
      setLoadError(null)
    } else if (r.status === 404) {
      setMissing(true)
      setLoadError(null)
    } else {
      setLoadError(describeApiError(r.body).headline)
    }
  }, [id])

  // while a fix runs, look more often: the steps (queued, applied, measured) appear as they happen
  const fast = inc?.state === 'EXECUTING' || (inc?.state === 'VERIFYING' && !inc?.verification)
  usePoll(load, fast ? 800 : 2000)

  // an opened box brings its proof into view (below the fold on a phone)
  useEffect(() => {
    if (!tile) return
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const t = requestAnimationFrame(() =>
      document.getElementById(`panel-${tile}`)?.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' }),
    )
    return () => cancelAnimationFrame(t)
  }, [tile])

  // a platform switch (autonomy, kill switch) changes what this plan allows: show it now, not on the next poll
  useEffect(() => {
    if (!tick) return
    const t = setTimeout(() => void load(), 0)
    return () => clearTimeout(t)
  }, [tick, load])

  // success messages clear themselves; an error stays until it is read and dismissed
  useEffect(() => {
    if (!last?.ok) return
    const t = setTimeout(() => setLast(null), 4000)
    return () => clearTimeout(t)
  }, [last])

  const act = async (path: string, method: string, body?: object) => {
    setBusy(true)
    try {
      const r = await api(path, method, body === undefined ? undefined : { ...op, ...body })
      setLast({ ...r, note: r.ok ? doneNote(path, body as Record<string, unknown> | undefined, (r.body as { state?: string } | undefined)?.state) : undefined })
      await load()
      return r
    } finally {
      setBusy(false)
    }
  }

  if (missing) {
    return (
      <div className="mx-auto max-w-3xl p-8">
        <div className="rounded-xl border border-clay-200 bg-clay-50 p-6 text-sm text-clay-800">
          <div className="font-semibold text-clay-600">Incident {id} was not found</div>
          <p className="mt-1 text-clay-800">Select another incident from the queue on the left or replay a telemetry fixture.</p>
        </div>
      </div>
    )
  }

  if (loadError && !inc) {
    return (
      <div className="mx-auto max-w-3xl p-8">
        <div className="rounded-xl border border-clay-200 bg-clay-50 p-6 text-sm text-clay-800">
          <div className="font-semibold text-clay-600">Could not load incident {id}</div>
          <p className="mt-1 text-clay-800">{loadError}</p>
        </div>
      </div>
    )
  }

  if (!inc) {
    return (
      <div className="mx-auto max-w-5xl space-y-4 p-6">
        <SkeletonBlock className="h-20 w-full" />
        <SkeletonBlock className="h-14 w-full" />
        <SkeletonBlock className="h-56 w-full" />
        <SkeletonBlock className="h-64 w-full" />
      </div>
    )
  }

  const an = inc.analysis
  const keyFor = (s: PlanStep) => keys[s.id] ?? `${inc.id}-${s.id}-v${inc.plan_version}`
  const canSetAutonomy = canRole(op.role, 'set_autonomy')

  const ran = ranStep(inc)
  const next = ['AWAITING_APPROVAL', 'PLANNING'].includes(inc.state) && !ran ? primaryStep(inc) : null
  const toggle = (id: TileId) => setTile((t) => (t === id ? null : id))
  const preview = (stepId: string) => {
    setPreviewFor(stepId)
    setTile('plan')
  }
  const panel =
    tile === 'observe' ? (
      <ObserveSection inc={inc} />
    ) : tile === 'why' ? (
      <AttributionSection inc={inc} op={op} onAct={act} busy={busy} />
    ) : tile === 'ai' ? (
      <AiSection inc={inc} />
    ) : tile === 'plan' ? (
      <div className="space-y-4">
        {next && <FixPreviewCard key={next.id} inc={inc} step={next} auto={previewFor === next.id} />}
        <RecoveryPlanSection inc={inc} op={op} keys={keys} setKeys={setKeys} onAct={act} busy={busy} />
        <VerificationSection inc={inc} op={op} closeNote={closeNote} setCloseNote={setCloseNote} onAct={act} busy={busy} />
      </div>
    ) : null

  return (
    <div className="mx-auto max-w-5xl space-y-4 p-4 sm:space-y-5 sm:p-6">
      {/* Incident Header */}
      <header style={stagger(0)} className="animate-rise-in flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span title={an.severity?.reason}>
              <SeverityBadge level={inc.severity} />
            </span>
            <StateBadge state={inc.state} />
            <span className="font-mono text-xs text-muted">
              {inc.id} · {inc.scenario_key}
              {an.decision_time ? ` · decision ${fmtTime(an.decision_time)} BDT` : ''}
            </span>
          </div>
          <h1 className="mt-2 text-2xl font-semibold tracking-tight text-ink">{inc.title}</h1>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <label
            className="flex items-center gap-2 rounded-lg bg-white px-3 py-1.5 text-soft ring-1 ring-line"
            title={
              killSwitch
                ? 'The kill switch holds every incident at L0. Release it in the top bar first.'
                : canSetAutonomy
                  ? 'Autonomy for this incident only. Changing it builds a new plan, so earlier approvals are asked again.'
                  : `Requires ${rolesFor('set_autonomy')} role to change autonomy`
            }
          >
            <span>This incident</span>
            {killSwitch ? (
              <span className="rounded bg-clay-50 px-2.5 py-1.5 font-mono text-xs text-clay-600 ring-1 ring-clay-200">
                L0 · kill switch
              </span>
            ) : (
              <select
                value={inc.autonomy ?? 'platform'}
                disabled={!canSetAutonomy || busy || inc.state === 'RESOLVED'}
                title={inc.state === 'RESOLVED' ? 'The incident is resolved: nothing left to run' : undefined}
                onChange={(e) => act('/autonomy', 'POST', { incident: inc.id, level: e.target.value })}
                className="h-8 appearance-none rounded bg-wash pl-2.5 pr-7 font-mono text-xs leading-normal text-ink ring-1 ring-line-strong disabled:opacity-50"
              >
                <option value="platform">Platform · {platformAutonomy}</option>
                <option value="L0">L0 · observe</option>
                <option value="L1">L1 · suggest</option>
                <option value="L2">L2 · approve</option>
                <option value="L3">L3 · guarded</option>
              </select>
            )}
          </label>
        </div>
      </header>

      <div style={stagger(1)} className="animate-rise-in">
        <LifecycleTrack state={inc.state} />
      </div>

      {/* the one thing to do now */}
      <div style={stagger(2)} className="animate-rise-in">
        <NextActionBar
          inc={inc}
          op={op}
          keyFor={keyFor}
          closeNote={closeNote}
          onAct={act}
          busy={busy}
          killSwitch={killSwitch}
          onPreview={next ? () => preview(next.id) : undefined}
        />
      </div>

      {/* a running fix, step by step */}
      <FixProgress inc={inc} onGit={() => document.getElementById('git-timeline')?.scrollIntoView({ behavior: 'smooth', block: 'start' })} />

      {/* action results join the replay notices at the bottom of the screen */}
      {last && document.getElementById('toast-host') && createPortal(<ActionFeedback r={last} onClose={() => setLast(null)} />, document.getElementById('toast-host')!)}

      <div style={stagger(3)} className="animate-rise-in">
        <BlastMap inc={inc} />
      </div>

      {/* the chain of proof: which evidence leads to the cause, the fix and its check; ruled-out changes beside it */}
      <div style={stagger(4)} className="animate-rise-in">
        <EvidenceGraph inc={inc} />
      </div>

      {/* four boxes with what matters; each opens into its proof */}
      <StoryTiles inc={inc} open={tile} onToggle={toggle} panel={panel} />

      <GitTimeline inc={inc} />
      <PostmortemCard inc={inc} op={op} onDone={() => void load()} />

      {/* Details on demand: evidence and queries, the AI trajectory, the readable timeline */}
      <div data-tour="details" className="space-y-4">
        <DetailsSection
          inc={inc}
          onRunFault={() => act(`/incidents/${inc.id}/agent?adapter=fault`, 'POST')}
          onGardenHealth={onGardenHealth}
          busy={busy}
        />
      </div>
    </div>
  )
}

// what a successful click did, in the operator's words (the raw call stays in the API log)
function doneNote(path: string, body?: Record<string, unknown>, state?: string): string | undefined {
  const level = body?.level as string | undefined
  if (path.endsWith('/approvals')) {
    return {
      approve: 'Approved. The safety chain now decides whether it may run.',
      reject: 'Rejected. The incident waits for review; nothing runs until a reviewer plans again.',
      escalate: 'Escalated to a human engineer with the evidence bundle.',
    }[body?.decision as string]
  }
  if (path === '/autonomy') {
    return level === 'platform'
      ? 'This incident follows the platform level again. A new plan was built.'
      : `This incident is now ${level}. A new plan was built, so it asks for approval again.`
  }
  if (path.endsWith('/plans')) {
    return state === 'ESCALATED'
      ? 'Planned again, and the safety rules still hand it to a human: nothing automatic is left to try.'
      : 'New plan built from the remediation ladder.'
  }
  if (path.endsWith('/verification')) {
    return body?.outcome === 'recovered' ? 'Recovery confirmed. You can close the incident.' : 'Recorded as not recovered: back to planning.'
  }
  if (path.endsWith('/closure')) return 'Incident closed and the error budget used is recorded.'
  if (path.endsWith('/attribution')) {
    if (body?.decision === 'decline') return 'Declined. The incident waits for review; nothing runs.'
    return state === 'ESCALATED'
      ? 'Recorded. It is now with an engineer, with the evidence bundle.'
      : 'Recorded. A plan was built from your answer.'
  }
  return undefined
}

function ActionFeedback({ r, onClose }: { r: ApiResult & { note?: string }; onClose: () => void }) {
  const b: any = r.body ?? {}
  const err = r.ok ? null : describeApiError(b)

  return (
    <div
      role={r.ok ? 'status' : 'alert'}
      className={`pointer-events-auto animate-rise-in w-[min(26rem,calc(100vw-2rem))] rounded-xl px-4 py-3 text-sm shadow-pop ring-1 ${
        r.ok ? 'bg-white text-leaf-800 ring-leaf-200' : 'bg-clay-50 text-clay-800 ring-clay-200'
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          {r.ok ? (
            <CheckIcon className="mt-0.5 h-4 w-4 shrink-0 text-leaf-600" />
          ) : (
            <AlertIcon className="mt-0.5 h-4 w-4 shrink-0 text-clay-600" />
          )}
          <div>
            {r.ok ? (
              <div>
                {b.replayed ? (
                  <span>
                    <strong>Idempotent replay confirmed (200):</strong> original outcome returned — this action was not applied twice.
                  </span>
                ) : b.status === 'queued' ? (
                  <span>
                    <strong>Fix queued</strong> (job #{b.job}). Follow it on the page: applied, committed to Git where the change was made in Git, then measured on the stored traffic.
                  </span>
                ) : (
                  <span>{r.note ?? <><strong>Done.</strong> {r.method} {r.path}</>}</span>
                )}
              </div>
            ) : (
              <div>
                <div className="font-semibold text-clay-600">
                  {err?.headline} <span className="ml-1 font-mono text-xs font-normal opacity-80">(HTTP {r.status || 'network'})</span>
                </div>
                {err && err.details.length > 0 && (
                  <ul className="mt-1 space-y-0.5 text-xs text-clay-800">
                    {err.details.map((line, i) => (
                      <li key={i}>• {line}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Dismiss notification"
          className="rounded p-1 text-soft hover:bg-ink/5 hover:text-ink"
        >
          <XIcon className="h-4 w-4" />
        </button>
      </div>
    </div>
  )
}
