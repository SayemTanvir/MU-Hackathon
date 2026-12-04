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

export default function Incident({ id, op }: { id: string; op: Operator }) {
  const [inc, setInc] = useState<IncidentDetail | null>(null)
  const [missing, setMissing] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [last, setLast] = useState<ApiResult | null>(null)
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

  const act = async (path: string, method: string, body?: object) => {
    setBusy(true)
    try {
      const r = await api(path, method, body === undefined ? undefined : { ...op, ...body })
      setLast(r)
      await load()
      return r
    } finally {
      setBusy(false)
    }
  }

  if (missing) {
    return (
      <div className="mx-auto max-w-3xl p-8">
        <div className="rounded-xl border border-[#5a2828] bg-[#161212] p-6 text-sm text-[#f4c6c6]">
          <div className="font-semibold text-[#f48787]">Incident {id} was not found</div>
          <p className="mt-1 text-[#d4b0b0]">Select another incident from the queue on the left or replay a telemetry fixture.</p>
        </div>
      </div>
    )
  }

  if (loadError && !inc) {
    return (
      <div className="mx-auto max-w-3xl p-8">
        <div className="rounded-xl border border-[#5a2828] bg-[#161212] p-6 text-sm text-[#f4c6c6]">
          <div className="font-semibold text-[#f48787]">Could not load incident {id}</div>
          <p className="mt-1 text-[#d4b0b0]">{loadError}</p>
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
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <SeverityBadge level={inc.severity} />
            <StateBadge state={inc.state} />
            <span className="font-mono text-xs text-[#82a18d]">
              {inc.id} · {inc.scenario_key}
              {an.decision_time ? ` · decision ${fmtTime(an.decision_time)}` : ''}
            </span>
          </div>
          <h1 className="mt-2 text-2xl font-semibold tracking-tight text-[#eef5f0]">{inc.title}</h1>
          {an.severity?.reason && (
            <p className="mt-1 max-w-[74ch] text-sm text-[#a6bfae]">{an.severity.reason}</p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <label
            className="flex items-center gap-2 rounded-lg bg-[#0f1d15] px-3 py-1.5 text-[#9ec0aa] ring-1 ring-[#1e3326]"
            title={
              canSetAutonomy
                ? 'Override autonomy level for this incident'
                : `Requires ${rolesFor('set_autonomy')} role to change autonomy`
            }
          >
            <span>Incident autonomy</span>
            <select
              value={inc.autonomy_effective}
              disabled={!canSetAutonomy || busy}
              onChange={(e) => act('/autonomy', 'POST', { incident: inc.id, level: e.target.value })}
              className="h-8 appearance-none rounded bg-[#15271d] pl-2.5 pr-7 font-mono text-xs leading-normal text-[#eef5f0] ring-1 ring-[#2b4736] disabled:opacity-50"
            >
              <option value="L0">L0 · observe</option>
              <option value="L1">L1 · suggest</option>
              <option value="L2">L2 · approve</option>
              <option value="L3">L3 · guarded</option>
            </select>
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

function ActionFeedback({ r, onClose }: { r: ApiResult; onClose: () => void }) {
  const b: any = r.body ?? {}
  const err = r.ok ? null : describeApiError(b)

  return (
    <div
      role="status"
      className={`rounded-xl border px-4 py-3 text-sm ${
        r.ok
          ? 'border-[#27573a] bg-[#0e2015] text-[#d6f3e0]'
          : 'border-[#5e2a2a] bg-[#1c1212] text-[#f5d2d2]'
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          {r.ok ? (
            <CheckIcon className="mt-0.5 h-4 w-4 shrink-0 text-[#6be09a]" />
          ) : (
            <AlertIcon className="mt-0.5 h-4 w-4 shrink-0 text-[#f48787]" />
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
                  <span>
                    <strong>Done</strong> ({r.method} {r.path} · HTTP {r.status}
                    {r.instance ? ` · ${r.instance}` : ''}).
                  </span>
                )}
              </div>
            ) : (
              <div>
                <div className="font-semibold text-[#f48787]">
                  {err?.headline} <span className="ml-1 font-mono text-xs font-normal opacity-80">(HTTP {r.status || 'network'})</span>
                </div>
                {err && err.details.length > 0 && (
                  <ul className="mt-1 space-y-0.5 text-xs text-[#e3c1c1]">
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
          className="rounded p-1 text-[#9ec0aa] hover:bg-white/5 hover:text-white"
        >
          <XIcon className="h-4 w-4" />
        </button>
      </div>
    </div>
  )
}
