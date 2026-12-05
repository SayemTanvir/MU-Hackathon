import { useEffect, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { IncidentDetail, Outcome } from '../types'
import { CheckIcon, ChevronIcon, PauseIcon, ServerIcon, SparkIcon, UsersIcon, XIcon } from '../Icons'
import { ConfidenceBadge, SourceBadge } from '../ui'

const SCENE_MS = 5200

const OUTCOME: Record<Outcome, { label: string; tone: string }> = {
  users_recover: { label: 'Users recover', tone: 'bg-leaf-50 text-leaf-700 ring-leaf-200' },
  symptom_persists: { label: 'Cause removed, users still fail', tone: 'bg-sun-50 text-sun-700 ring-sun-200' },
  fix_fails: { label: 'The fix will not remove the cause', tone: 'bg-clay-50 text-clay-700 ring-clay-200' },
}

/** The AI's story of the incident, played scene by scene over the request path, and its forecast for the fix.
 *  Every scene was checked in code: evidence that does not exist or a service no trace shows drops the scene. */
export function AiBriefing({ inc }: { inc: IncidentDetail }) {
  const acc = inc.agent?.accepted
  const scenes = acc?.briefing ?? []
  const [i, setI] = useState(0)
  const [playing, setPlaying] = useState(true)
  const n = scenes.length
  const at = Math.min(i, Math.max(n - 1, 0))

  useEffect(() => {
    if (!playing || n === 0) return
    const t = setTimeout(() => (at < n - 1 ? setI(at + 1) : setPlaying(false)), SCENE_MS)
    return () => clearTimeout(t)
  }, [at, playing, n])

  if (!n) return null
  const s = scenes[at]
  const path = inc.analysis.blast_radius?.services ?? []
  const extra = [...new Set(scenes.flatMap((x) => x.focus))].filter((f) => !path.includes(f))
  const nodes = ['Users', ...path, ...extra]
  const lit = new Set(s.focus)
  const go = (k: number) => {
    setI(Math.max(0, Math.min(n - 1, k)))
    setPlaying(false)
  }
  const keys = (e: KeyboardEvent) => {
    if (e.key === 'ArrowRight') go(at + 1)
    if (e.key === 'ArrowLeft') go(at - 1)
  }
  const dropped = acc?.dropped ?? []

  return (
    <section
      tabIndex={0}
      onKeyDown={keys}
      aria-label="AI briefing"
      aria-roledescription="slideshow"
      className="rounded-2xl border border-line bg-white px-5 py-4 shadow-card outline-none focus-visible:ring-2 focus-visible:ring-mist-200"
    >
      <div className="flex flex-wrap items-center gap-2">
        <SparkIcon className="h-4 w-4 text-mist-700" />
        <h2 className="text-sm font-semibold text-ink">AI briefing</h2>
        <SourceBadge source={inc.agent?.source} />
        <span className="text-xs text-muted">
          scene {at + 1} of {n}
        </span>
        <div className="ml-auto flex items-center gap-1">
          <IconButton label="Previous scene" onClick={() => go(at - 1)} disabled={at === 0}>
            <ChevronIcon className="h-4 w-4 rotate-180" />
          </IconButton>
          <IconButton
            label={playing ? 'Pause' : at === n - 1 ? 'Play from the start' : 'Play'}
            onClick={() => {
              if (!playing && at === n - 1) setI(0)
              setPlaying(!playing)
            }}
          >
            {playing ? <PauseIcon className="h-4 w-4" /> : <PlayIcon />}
          </IconButton>
          <IconButton label="Next scene" onClick={() => go(at + 1)} disabled={at === n - 1}>
            <ChevronIcon className="h-4 w-4" />
          </IconButton>
        </div>
      </div>

      {/* one bar per scene: the current one fills while it plays; a click jumps to that scene */}
      <div className="mt-3 flex gap-1" role="tablist" aria-label="Scenes">
        {scenes.map((x, k) => (
          <button
            key={k}
            role="tab"
            aria-selected={k === at}
            aria-label={`Scene ${k + 1}: ${x.title}`}
            onClick={() => go(k)}
            className="group h-6 flex-1 cursor-pointer py-2.5"
          >
            <span className="block h-1 overflow-hidden rounded-full bg-line group-hover:bg-line-strong">
              <span
                key={`${k}-${at}-${playing}`}
                className={`block h-full origin-left rounded-full bg-mist-600 ${k > at ? 'scale-x-0' : ''}`}
                style={k === at && playing ? { animation: `grow-x ${SCENE_MS}ms linear both` } : undefined}
              />
            </span>
          </button>
        ))}
      </div>

      {/* the request path, lit where this scene looks */}
      <div className="mt-2 flex flex-wrap items-center gap-y-2">
        {nodes.map((name, k) => {
          const on = lit.has(name) || (name === 'Users' && at === 0 && !s.focus.length)
          const Icon = name === 'Users' ? UsersIcon : ServerIcon
          return (
            <span key={name} className="inline-flex min-w-0 items-center">
              {k > 0 && (
                <span
                  aria-hidden="true"
                  className={`mx-1 h-0.5 w-4 rounded-full transition-colors duration-500 sm:w-6 ${on ? 'bg-mist-600/50' : 'bg-line'}`}
                />
              )}
              <span
                className={`inline-flex min-w-0 items-center gap-1.5 rounded-lg px-2 py-1 text-xs ring-1 transition-all duration-500 ${
                  on
                    ? 'scale-105 bg-mist-50 font-semibold text-ink shadow-sm ring-mist-200'
                    : 'bg-white text-muted opacity-60 ring-line'
                }`}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{name}</span>
              </span>
            </span>
          )
        })}
      </div>

      {/* the scene itself; it re-enters on every change */}
      <div key={at} className="animate-rise-in mt-4 min-h-[5.5rem]" aria-live="polite">
        <p className="text-base font-semibold text-ink sm:text-lg">{s.title}</p>
        <p className="mt-1 text-sm leading-relaxed text-body">{s.text}</p>
        {s.evidence.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {s.evidence.map((e) => (
              <span key={e} className="rounded bg-wash px-1.5 py-0.5 font-mono text-[11px] text-soft ring-1 ring-line">
                {e}
              </span>
            ))}
          </div>
        )}
      </div>

      {dropped.length > 0 && (
        <p className="mt-3 text-xs text-sun-700">
          A check in code removed {dropped.length} part{dropped.length > 1 ? 's' : ''} of the AI's answer:{' '}
          {dropped.join('; ')}.
        </p>
      )}

      <ForecastPanel inc={inc} />
    </section>
  )
}

/** Before the fix: what the AI expects the verifier to measure. After: the measurement says if it was right. */
function ForecastPanel({ inc }: { inc: IncidentDetail }) {
  const pred = inc.agent?.accepted?.prediction
  const check = inc.forecast
  if (!pred) {
    return inc.agent?.accepted ? (
      <p className="mt-4 border-t border-line pt-3 text-xs text-muted">
        No forecast for the fix: {inc.agent?.source === 'rules' ? 'the rules fallback does not forecast' : 'the model gave none that passed the checks'}.
      </p>
    ) : null
  }
  const o = OUTCOME[pred.outcome]
  return (
    <div className="mt-4 border-t border-line pt-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-semibold uppercase tracking-wide text-muted">AI forecast for the fix</span>
        <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ${o.tone}`}>{o.label}</span>
        <ConfidenceBadge level={pred.confidence} />
      </div>
      {pred.why && <p className="mt-1.5 text-sm text-body">{pred.why}</p>}
      {pred.watch && (
        <p className="mt-1 text-xs text-soft">
          <span className="font-semibold">It would be wrong if:</span> {pred.watch}
        </p>
      )}
      {check ? (
        <p
          className={`animate-pop-in mt-2 inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold ring-1 ${
            check.matched === true
              ? 'bg-leaf-50 text-leaf-700 ring-leaf-200'
              : check.matched === false
                ? 'bg-clay-50 text-clay-700 ring-clay-200'
                : 'bg-wash text-soft ring-line'
          }`}
        >
          {check.matched === true ? <CheckIcon className="h-3.5 w-3.5" /> : check.matched === false ? <XIcon className="h-3.5 w-3.5" /> : null}
          {check.matched === null
            ? `Not scored: ${check.note}`
            : `${check.matched ? 'Forecast held' : 'Forecast missed'}: the verifier measured "${OUTCOME[check.actual].label.toLowerCase()}"`}
        </p>
      ) : (
        <p className="mt-2 inline-flex items-center gap-1.5 text-xs text-muted">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-mist-600" />
          Scored against the verifier's measurement once the fix runs.
        </p>
      )}
    </div>
  )
}

function IconButton({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
      className="grid h-8 w-8 place-items-center rounded-lg text-soft ring-1 ring-line transition-colors hover:bg-wash hover:text-ink disabled:opacity-40 disabled:hover:bg-transparent"
    >
      {children}
    </button>
  )
}

const PlayIcon = () => (
  <svg viewBox="0 0 16 16" className="h-4 w-4" fill="currentColor" aria-hidden="true">
    <path d="M5 3.5v9l7-4.5-7-4.5Z" />
  </svg>
)
