import { useCallback, useEffect, useState } from 'react'
import { api, canRole, describeApiError, fmtTime, rolesFor } from './api'
import { AttributionSection } from './components/AttributionSection'
import { DetailsSection } from './components/DetailsSection'
import { LifecycleTrack, NextActionBar } from './components/LifecycleAndCommandBar'
import { ObserveSection } from './components/ObserveSection'
import { RecoveryPlanSection, VerificationSection } from './components/PlanAndVerifySection'
import { AlertIcon, CheckIcon, XIcon } from './Icons'
import type { ApiResult, IncidentDetail, Operator, PlanStep } from './types'
import { SeverityBadge, SkeletonBlock, StateBadge } from './ui'

export default function Incident({
  id,
  op,
  tick,
  killSwitch,
  platformAutonomy,
}: {
  id: string
  op: Operator
  tick: number
  killSwitch: boolean
  platformAutonomy: string
}) {
  const [inc, setInc] = useState<IncidentDetail | null>(null)
  const [missing, setMissing] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [last, setLast] = useState<(ApiResult & { note?: string }) | null>(null)
  const [busy, setBusy] = useState(false)
  const [keys, setKeys] = useState<Record<string, string>>({})
  const [closeNote, setCloseNote] = useState('')

  const load = useCallback(async () => {
    const r = await api<IncidentDetail>(`/incidents/${id}`, 'GET', undefined, true)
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

  useEffect(() => {
    const initial = setTimeout(() => {
      void load()
    }, 0)
    const t = setInterval(() => {
      void load()
    }, 2000)
    return () => {
      clearTimeout(initial)
      clearInterval(t)
    }
  }, [load])

  // a platform switch (autonomy, kill switch) changes what this plan allows: show it now, not on the next poll
  useEffect(() => {
    if (tick) void load()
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
        <div className="rounded-xl border border-[#fecaca] bg-[#fef2f2] p-6 text-sm text-[#7f1d1d]">
          <div className="font-semibold text-[#b91c1c]">Incident {id} was not found</div>
          <p className="mt-1 text-[#7f1d1d]">Select another incident from the queue on the left or replay a telemetry fixture.</p>
        </div>
      </div>
    )
  }

  if (loadError && !inc) {
    return (
      <div className="mx-auto max-w-3xl p-8">
        <div className="rounded-xl border border-[#fecaca] bg-[#fef2f2] p-6 text-sm text-[#7f1d1d]">
          <div className="font-semibold text-[#b91c1c]">Could not load incident {id}</div>
          <p className="mt-1 text-[#7f1d1d]">{loadError}</p>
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

  return (
    <div className="mx-auto max-w-5xl space-y-5 p-5 sm:p-6">
      {/* Incident Header */}
      <header className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <SeverityBadge level={inc.severity} />
            <StateBadge state={inc.state} />
            <span className="font-mono text-xs text-[#66736b]">
              {inc.id} · {inc.scenario_key}
              {an.decision_time ? ` · decision ${fmtTime(an.decision_time)}` : ''}
            </span>
          </div>
          <h1 className="mt-2 text-2xl font-semibold tracking-tight text-[#101814]">{inc.title}</h1>
          {an.severity?.reason && (
            <p className="mt-1 max-w-[74ch] text-sm text-[#3f4a44]">{an.severity.reason}</p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <label
            className="flex items-center gap-2 rounded-lg bg-[#ffffff] px-3 py-1.5 text-[#4d5a52] ring-1 ring-[#e3e9e5]"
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
              <span className="rounded bg-[#fef2f2] px-2.5 py-1.5 font-mono text-xs text-[#b91c1c] ring-1 ring-[#fecaca]">
                L0 · kill switch
              </span>
            ) : (
              <select
                value={inc.autonomy ?? 'platform'}
                disabled={!canSetAutonomy || busy || inc.state === 'RESOLVED'}
                title={inc.state === 'RESOLVED' ? 'The incident is resolved: nothing left to run' : undefined}
                onChange={(e) => act('/autonomy', 'POST', { incident: inc.id, level: e.target.value })}
                className="h-8 appearance-none rounded bg-[#f1f5f3] pl-2.5 pr-7 font-mono text-xs leading-normal text-[#101814] ring-1 ring-[#d3ddd7] disabled:opacity-50"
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

      {/* Visible Lifecycle Path */}
      <LifecycleTrack state={inc.state} />

      {/* One Obvious Next Action Bar */}
      <NextActionBar
        inc={inc}
        op={op}
        keyFor={keyFor}
        closeNote={closeNote}
        onAct={act}
        busy={busy}
        killSwitch={killSwitch}
      />

      {/* Action feedback toast/banner (plain words, never raw JSON dump) */}
      {last && <ActionFeedback r={last} onClose={() => setLast(null)} />}

      {/* 1. What is happening */}
      <ObserveSection inc={inc} />

      {/* 2. Why it happened + Discriminator + Sources + Quarantine + Ruled Out + Blast Radius */}
      <AttributionSection inc={inc} op={op} onAct={act} busy={busy} />

      {/* 3. What TWOLEAF proposes & 8-Guard Safety Chain */}
      <RecoveryPlanSection
        inc={inc}
        op={op}
        keys={keys}
        setKeys={setKeys}
        onAct={act}
        busy={busy}
      />

      {/* 4. Verification (Cause removed vs Symptom resolved) & Closure */}
      <VerificationSection
        inc={inc}
        op={op}
        closeNote={closeNote}
        setCloseNote={setCloseNote}
        onAct={act}
        busy={busy}
      />

      {/* 5. Details on Demand: Evidence & Queries, AI Trajectory, Readable Timeline */}
      <DetailsSection
        inc={inc}
        onRunFault={() => act(`/incidents/${inc.id}/agent?adapter=fault`, 'POST')}
        busy={busy}
      />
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
      role="status"
      className={`animate-state-settle rounded-xl border px-4 py-3 text-sm ${
        r.ok
          ? 'border-[#bbf7d0] bg-[#ecfdf3] text-[#14532d]'
          : 'border-[#fecaca] bg-[#fef2f2] text-[#7f1d1d]'
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          {r.ok ? (
            <CheckIcon className="mt-0.5 h-4 w-4 shrink-0 text-[#15803d]" />
          ) : (
            <AlertIcon className="mt-0.5 h-4 w-4 shrink-0 text-[#b91c1c]" />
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
                    <strong>Action queued for the worker</strong> (job #{b.job}). TWOLEAF will apply the change and replay telemetry to verify recovery.
                  </span>
                ) : (
                  <span>{r.note ?? <><strong>Done.</strong> {r.method} {r.path}</>}</span>
                )}
              </div>
            ) : (
              <div>
                <div className="font-semibold text-[#b91c1c]">
                  {err?.headline} <span className="ml-1 font-mono text-xs font-normal opacity-80">(HTTP {r.status || 'network'})</span>
                </div>
                {err && err.details.length > 0 && (
                  <ul className="mt-1 space-y-0.5 text-xs text-[#7f1d1d]">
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
          className="rounded p-1 text-[#4d5a52] hover:bg-black/5 hover:text-[#101814]"
        >
          <XIcon className="h-4 w-4" />
        </button>
      </div>
    </div>
  )
}
