import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  api,
  canRole,
  describeApiError,
  fmtDateTime,
  fmtTime,
  loadOperator,
  num,
  onApi,
  relAge,
  rolesFor,
  saveOperator,
  severityRank,
  usePoll,
} from './api'
import {
  AlertIcon,
  ChevronIcon,
  GuideIcon,
  MenuIcon,
  PowerIcon,
  TerminalIcon,
  TwoleafLogo,
  UploadIcon,
  XIcon,
} from './Icons'
import { AnalysisView, type Analysis } from './components/AnalysisView'
import GardenHealth from './components/GardenHealth'
import Incident from './Incident'
import { Tour } from './Tour'
import { stagger } from './story-helpers'
import type { ApiResult, IncidentSummary, Job, Operator, ScenarioItem, SystemStatus } from './types'
import { Button, SeverityBadge, Spinner, StateBadge } from './ui'

const ROLES = [
  { id: 'sre-oncall', label: 'sre-oncall (full control)' },
  { id: 'service-owner', label: 'service-owner (approve & verify)' },
  { id: 'viewer', label: 'viewer (read only)' },
  { id: 'automation', label: 'automation (execute only)' },
]

const LEVELS: { id: string; label: string }[] = [
  { id: 'L0', label: 'L0 · observe only' },
  { id: 'L1', label: 'L1 · suggest' },
  { id: 'L2', label: 'L2 · act with approval' },
  { id: 'L3', label: 'L3 · act within guardrails' },
]

const READING_LABELS: Record<string, string> = {
  corrected: 'Part I · corrected',
  part1: 'Part I · original',
  variants: 'Part I · variants',
  advanced: 'Part II · 72h series',
  'advanced-variants': 'Part II · variants',
}

type QueueFilter = 'all' | 'sev1' | 'action' | 'resolved'

const TOUR_DONE = 'twoleaf.tour.done'
const REPLAY_HEIGHT = 'twoleaf.replay.height' // the left rail's divider, in px; absent = natural height

type Notice = { tone: 'progress' | 'ok' | 'error'; text: string; open?: string }
const FOLLOW_LIMIT_S = 180 // a queued analysis still not finished after this long is reported, not waited on forever

const STATE_WORDS: Record<string, string> = {
  DETECTED: 'detected',
  ATTRIBUTING: 'finding the cause',
  ATTRIBUTED: 'cause named',
  PLANNING: 'planning',
  AWAITING_APPROVAL: 'awaiting approval',
  EXECUTING: 'fixing now',
  VERIFYING: 'checking the fix',
  RESOLVED: 'resolved',
  NEEDS_REVIEW: 'needs your answer',
  ESCALATED: 'with an engineer',
}
const stateDot = (state: string) =>
  state === 'RESOLVED'
    ? 'bg-leaf-500'
    : state === 'ESCALATED'
      ? 'bg-clay-500'
      : ['AWAITING_APPROVAL', 'NEEDS_REVIEW'].includes(state)
        ? 'bg-sun-500'
        : 'bg-mist-600'

export default function App() {
  const [op, setOp] = useState<Operator>(loadOperator)
  const [incidents, setIncidents] = useState<IncidentSummary[]>([])
  const [loadingList, setLoadingList] = useState(true)
  const [selected, setSelected] = useState<string | null>(() => location.hash.slice(1) || null)
  const [status, setStatus] = useState<SystemStatus | null>(null)
  const [ready, setReady] = useState<{ ok: boolean; instance: string | null; problems: string[] }>({
    ok: false,
    instance: null,
    problems: ['Connecting to API…'],
  })
  const [scenarios, setScenarios] = useState<ScenarioItem[]>([])
  const [reading, setReading] = useState('corrected')
  const [customFixture, setCustomFixture] = useState('')
  const [fault, setFault] = useState(false)
  const [replayingKey, setReplayingKey] = useState<string | null>(null) // the replay being sent right now
  const [replayNotice, setReplayNotice] = useState<Notice | null>(null)
  // the analysis being followed, shown in the main area while it runs, then its incident opens
  const [analysis, setAnalysis] = useState<Analysis | null>(null)
  const [analysisShown, setAnalysisShown] = useState(false)
  const shownRef = useRef(false)
  const showAnalysis = (v: boolean) => {
    shownRef.current = v
    setAnalysisShown(v)
  }
  const lastRun = useRef<(() => Promise<boolean>) | null>(null) // "Try again" repeats it
  const [confirmKey, setConfirmKey] = useState<string | null>(null) // the scenario whose incident is already there
  const following = useRef(0) // the job the notice follows; a newer replay takes over the notice
  const selectedRef = useRef(selected) // read by the job follower: did the user open something meanwhile?
  useEffect(() => {
    selectedRef.current = selected
  }, [selected])
  const [replayOpen, setReplayOpen] = useState(true)
  // the divider between Replay telemetry and Incidents: drag it up to give the incident list more room
  const [replayHeight, setReplayHeight] = useState<number | null>(() => {
    const v = Number(localStorage.getItem(REPLAY_HEIGHT))
    return v > 0 ? v : null
  })
  const railRef = useRef<HTMLElement | null>(null)
  const replayRef = useRef<HTMLDivElement | null>(null)
  const drag = useRef<{ y: number; h: number } | null>(null)
  const clampReplay = useCallback((h: number) => {
    const rail = railRef.current?.clientHeight ?? 800
    return Math.round(Math.max(96, Math.min(h, rail - 200))) // the Incidents header and a few rows always stay visible
  }, [])
  useEffect(() => {
    if (replayHeight) localStorage.setItem(REPLAY_HEIGHT, String(replayHeight))
    else localStorage.removeItem(REPLAY_HEIGHT)
  }, [replayHeight])
  const [filter, setFilter] = useState<QueueFilter>('all')
  const [log, setLog] = useState<ApiResult[]>([])
  const [showApiLog, setShowApiLog] = useState(false)
  const [mobileRailOpen, setMobileRailOpen] = useState(false)
  const [tour, setTour] = useState(false)
  const [tourDone, setTourDone] = useState(() => !!localStorage.getItem(TOUR_DONE))
  const showTour = tour || (!!selected && !tourDone) // the first incident ever opened shows the tour once
  const homeButton = useRef<HTMLButtonElement>(null)
  const [served, setServed] = useState<Record<string, number>>({})
  // bumped after a platform switch so the open incident reloads at once instead of on the next poll
  const [settingsTick, setSettingsTick] = useState(0)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => onApi((r) => setLog((l) => [r, ...l].slice(0, 50))), [])
  useEffect(() => saveOperator(op), [op])

  useEffect(() => {
    api<{ scenarios: ScenarioItem[] }>('/scenarios', 'GET', undefined, true).then((r) => {
      if (r.ok && Array.isArray(r.body?.scenarios)) {
        setScenarios(r.body.scenarios)
      }
    })
  }, [])

  const seq = useRef(0) // a late answer never replaces a newer one (an old poll after a kill-switch change)
  const refresh = useCallback(async () => {
    const n = ++seq.current
    const [inc, st, rz] = await Promise.all([
      api<{ incidents: IncidentSummary[] }>('/incidents', 'GET', undefined, true),
      api<SystemStatus>('/status', 'GET', undefined, true),
      api<{ ready: boolean; problems?: string[] }>('/readyz', 'GET', undefined, true),
    ])
    if (n !== seq.current) return
    if (inc.ok && Array.isArray(inc.body?.incidents)) {
      setIncidents(inc.body.incidents)
      setLoadingList(false)
    } else if (!inc.ok) {
      setLoadingList(false)
    }
    if (st.ok && st.body) setStatus(st.body)
    setReady({
      ok: rz.ok,
      instance: rz.instance,
      problems: rz.body?.problems ?? (rz.ok ? [] : ['API unreachable']),
    })
    for (const r of [inc, st, rz]) {
      if (r.instance) {
        setServed((s) => ({ ...s, [r.instance!]: (s[r.instance!] ?? 0) + 1 }))
      }
    }
  }, [])

  usePoll(refresh, 2000)

  // success notices clear themselves; progress stays while it lasts, an error until it is dismissed
  useEffect(() => {
    if (replayNotice?.tone !== 'ok') return
    const t = setTimeout(() => setReplayNotice(null), 8000)
    return () => clearTimeout(t)
  }, [replayNotice])

  // the URL hash and the open incident follow each other both ways, so Back returns to Garden health
  useEffect(() => {
    if ((location.hash.slice(1) || null) !== selected) location.hash = selected ?? ''
    window.scrollTo({ top: 0 }) // another incident opens at its summary, not where the last one was scrolled
  }, [selected])

  useEffect(() => {
    const onHash = () => {
      setSelected(location.hash.slice(1) || null)
      shownRef.current = false
      setAnalysisShown(false)
    }
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  // Available reading sets dynamically from API + advanced-variants (for Part II variant fixtures)
  const readings = useMemo(() => {
    const set = new Set(scenarios.map((s) => s.reading))
    set.add('advanced-variants')
    return Array.from(set)
  }, [scenarios])

  // Self-triaging queue: sorted by severity (SEV-1 -> SEV-2 -> SEV-3 -> none), then newest updated_at
  const sortedIncidents = useMemo(() => {
    const copy = [...incidents]
    copy.sort((a, b) => {
      const sevDiff = severityRank(a.severity) - severityRank(b.severity)
      if (sevDiff !== 0) return sevDiff
      const ta = a.updated_at ? new Date(a.updated_at).getTime() : 0
      const tb = b.updated_at ? new Date(b.updated_at).getTime() : 0
      if (tb !== ta) return tb - ta
      return b.id.localeCompare(a.id)
    })
    return copy.filter((i) => {
      if (filter === 'sev1') return i.severity === 'SEV-1'
      if (filter === 'action') return ['AWAITING_APPROVAL', 'PLANNING', 'NEEDS_REVIEW', 'ESCALATED', 'VERIFYING'].includes(i.state)
      if (filter === 'resolved') return i.state === 'RESOLVED'
      return true
    })
  }, [incidents, filter])

  // Analysis runs in the worker and takes from a second to half a minute (the AI is called). The job is followed
  // here: its stages feed the analysis view, which opens the incident when it is done. If the user went elsewhere
  // meanwhile, a notice says it is ready instead.
  const followJob = async (job: number, label: string) => {
    const me = ++following.current
    const t0 = Date.now()
    const track = (patch: Partial<Analysis>) => setAnalysis((a) => (a && me === following.current ? { ...a, ...patch } : a))
    while (me === following.current) {
      const r = await api<Job>(`/jobs/${job}`, 'GET', undefined, true)
      if (me !== following.current) return
      const secs = Math.round((Date.now() - t0) / 1000)
      const j = r.ok ? r.body : null
      if (j) track({ status: j.status, ahead: j.ahead, attempts: j.attempts, stages: j.progress ?? [], incident: j.incident, note: j.note })
      if (j?.status === 'done') {
        await refresh()
        if (shownRef.current) {
          setReplayNotice(null) // the analysis view shows the result and opens the incident
        } else if (!j.incident) {
          setReplayNotice({ tone: 'ok', text: `${label} analysed: users are not failing, so no incident was opened.` })
        } else {
          setReplayNotice({ tone: 'ok', text: `${label} analysed: ${j.incident} is ready.`, open: j.incident })
        }
        return
      }
      if (j?.status === 'failed') {
        const text = `${label} could not be analysed: ${j.note || 'the worker gave up'}.`
        track({ note: text })
        setReplayNotice({ tone: 'error', text })
        return
      }
      if (secs > FOLLOW_LIMIT_S) {
        const text = `${label} is still queued after ${FOLLOW_LIMIT_S / 60} min: the worker may be stopped. It will open in the list when it finishes.`
        track({ status: 'stalled', note: text })
        setReplayNotice({ tone: 'error', text })
        return
      }
      const where = !j
        ? 'checking'
        : j.status === 'claimed'
          ? 'analysing'
          : j.attempts > 0
            ? `retrying after an error (try ${j.attempts + 1} of 3)`
            : j.ahead > 0
              ? `queued behind ${j.ahead} other job${j.ahead === 1 ? '' : 's'}`
              : 'waiting for the worker'
      setReplayNotice({ tone: 'progress', text: `${label}: ${where}… ${secs} s` })
      await new Promise((done) => setTimeout(done, 700))
    }
  }

  // open an incident (or Garden health): the analysis view steps aside
  const go = (id: string | null) => {
    setSelected(id)
    showAnalysis(false)
    setMobileRailOpen(false)
    setConfirmKey(null)
  }

  const startAnalysis = (key: string, scenario: string, title: string | null | undefined, readingLabel: string) => {
    following.current++ // stop following an older replay: this one takes the view and the notice
    setAnalysis({ key, scenario, title, readingLabel, status: 'sending', ahead: 0, attempts: 0, stages: [], incident: null, note: null, t0: Date.now() })
    showAnalysis(true)
    setMobileRailOpen(false)
    setConfirmKey(null)
    window.scrollTo({ top: 0 })
  }

  const failAnalysis = (text: string) => {
    setAnalysis((a) => (a ? { ...a, status: 'failed', note: text } : a))
    setReplayNotice({ tone: 'error', text })
  }

  const replay = async (scenarioName: string, readingOverride?: string): Promise<boolean> => {
    const clean = scenarioName.trim()
    if (!clean || replayingKey) return false
    const targetReading = readingOverride ?? reading
    const readingLabel = READING_LABELS[targetReading] ?? targetReading
    const label = `${clean} (${readingLabel})`
    const title = scenarios.find((s) => s.scenario === clean && s.reading === targetReading)?.title
    lastRun.current = () => replay(clean, targetReading)
    setReplayingKey(clean)
    startAnalysis(`${clean}.${targetReading}`, clean, title, readingLabel)
    setReplayNotice({ tone: 'progress', text: `${label}: sending…` })
    const r = await api<{ job: number }>(`/replay/${encodeURIComponent(clean)}?reading=${encodeURIComponent(targetReading)}${fault ? '&agent=fault' : ''}`, 'POST')
    setReplayingKey(null)
    if (!r.ok) {
      failAnalysis(describeApiError(r.body).headline)
      return false
    }
    void followJob(r.body.job, label)
    return true
  }

  const uploadFixture = async (file: File) => {
    let parsed: unknown
    try {
      parsed = JSON.parse(await file.text())
    } catch {
      setReplayNotice({ tone: 'error', text: `${file.name} is not valid JSON.` })
      return
    }
    lastRun.current = async () => {
      await uploadFixture(file)
      return true
    }
    startAnalysis(file.name, file.name, file.name, 'uploaded telemetry')
    setReplayNotice({ tone: 'progress', text: `${file.name}: sending…` })
    const r = await api<{ job: number }>('/observations', 'POST', parsed)
    if (!r.ok) {
      failAnalysis(describeApiError(r.body).headline)
      return
    }
    void followJob(r.body.job, file.name)
  }

  // the incident a scenario already has: the open one, else the newest resolved one
  const incidentFor = (key: string) => {
    const mine = incidents.filter((i) => i.scenario_key === key)
    return (
      mine.find((i) => i.state !== 'RESOLVED') ??
      [...mine].sort((a, b) => (b.updated_at ?? '').localeCompare(a.updated_at ?? ''))[0] ??
      null
    )
  }
  const pickScenario = (s: ScenarioItem) => {
    const key = `${s.scenario}.${s.reading}`
    if (incidentFor(key)) setConfirmKey((k) => (k === key ? null : key)) // ask: open it, or analyse again?
    else void replay(s.scenario, s.reading)
  }
  const scenarioItems = useMemo(() => {
    const seen = new Set<string>()
    return scenarios.filter((s) => s.reading === reading && !seen.has(s.scenario) && !!seen.add(s.scenario))
  }, [scenarios, reading])
  const analysing = !!analysis && ['sending', 'pending', 'claimed'].includes(analysis.status)

  const setAutonomy = async (level: string) => {
    setStatus((s) => (s ? { ...s, autonomy: level } : s)) // show the choice now, the server confirms below
    await api('/autonomy', 'POST', { ...op, level })
    setSettingsTick((n) => n + 1)
    await refresh()
  }

  // the tour walks through an incident: on the home page it opens the first one still in progress
  const startTour = () => {
    if (!selected) {
      const pick = incidents.find((i) => i.state !== 'RESOLVED') ?? incidents[0]
      if (!pick) return
      go(pick.id)
    }
    setTour(true)
  }
  const endTour = useCallback(() => {
    setTour(false)
    setTourDone(true)
    localStorage.setItem(TOUR_DONE, '1')
  }, [])
  const goToGardenHealth = () => {
    if (showTour) endTour()
    go(null)
    setShowApiLog(false)
    window.scrollTo({ top: 0 })
  }

  const toggleKillSwitch = async (on: boolean) => {
    setStatus((s) => (s ? { ...s, kill_switch: on } : s))
    await api('/killswitch', 'POST', { ...op, on })
    setSettingsTick((n) => n + 1)
    await refresh()
  }

  const canAutonomy = canRole(op.role, 'set_autonomy')
  const canKill = canRole(op.role, 'kill_switch')
  const errorCount = log.filter((r) => !r.ok).length

  return (
    <div className="flex min-h-screen flex-col bg-canvas text-ink">
      {/* Read-only (fail-closed) banner */}
      {status?.mode === 'read-only' && (
        <div role="alert" className="flex items-center gap-2 border-b border-clay-200 bg-clay-50 px-4 py-2 text-xs font-medium text-clay-800">
          <AlertIcon className="h-4 w-4 text-clay-600" />
          Read-only: TWOLEAF cannot record actions or reach telemetry right now, so it will not change anything. Analysis stays readable.
        </div>
      )}

      {/* Kill Switch Global Banner */}
      {status?.kill_switch && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 border-b border-clay-200 bg-clay-50 px-4 py-2 text-xs text-clay-800"
        >
          <div className="flex items-center gap-2 font-medium">
            <AlertIcon className="h-4 w-4 text-clay-600" />
            <span>Kill switch is ACTIVE — all incidents are forced to L0 (observe only). No automated action can execute.</span>
          </div>
          <Button
            size="sm"
            kind="primary"
            disabled={!canKill}
            title={canKill ? 'Release kill switch and restore configured autonomy' : `Requires ${rolesFor('kill_switch')} role`}
            onClick={() => toggleKillSwitch(false)}
          >
            Release kill switch
          </Button>
        </div>
      )}

      {showTour && <Tour onClose={endTour} homeButton={homeButton} onGardenHealth={goToGardenHealth} />}
      {/* notices sit in one place at the bottom: centered on mobile, bottom-right on desktop so page content stays clear */}
      <div id="toast-host" className="pointer-events-none fixed inset-x-0 bottom-4 z-50 flex flex-col items-center gap-2 px-4 lg:inset-x-auto lg:right-5 lg:items-end lg:px-0">
        {replayNotice && !analysisShown && (
          <div
            role={replayNotice.tone === 'error' ? 'alert' : 'status'}
            className={`pointer-events-auto animate-rise-in flex w-[min(26rem,calc(100vw-2rem))] items-start gap-2.5 rounded-xl px-3.5 py-2.5 text-sm shadow-pop ring-1 ${
              replayNotice.tone === 'error' ? 'bg-clay-50 text-clay-800 ring-clay-200' : 'bg-white text-body ring-line'
            }`}
          >
            {replayNotice.tone === 'progress' ? (
              <Spinner className="mt-0.5 h-3.5 w-3.5 shrink-0 text-mist-600" />
            ) : replayNotice.tone === 'ok' ? (
              <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-leaf-600" aria-hidden="true" />
            ) : (
              <AlertIcon className="mt-0.5 h-4 w-4 shrink-0 text-clay-600" />
            )}
            <span className="min-w-0 flex-1">{replayNotice.text}</span>
            {replayNotice.tone === 'progress' && analysis && (
              <button
                type="button"
                onClick={() => showAnalysis(true)}
                className="shrink-0 cursor-pointer rounded-lg px-2 py-0.5 text-sm font-semibold text-leaf-700 hover:bg-wash"
              >
                Watch
              </button>
            )}
            {replayNotice.open && (
              <button
                type="button"
                onClick={() => {
                  go(replayNotice.open!)
                  setReplayNotice(null)
                }}
                className="shrink-0 cursor-pointer rounded-lg px-2 py-0.5 text-sm font-semibold text-leaf-700 hover:bg-wash"
              >
                Open
              </button>
            )}
            {replayNotice.tone !== 'progress' && (
              <button
                type="button"
                onClick={() => setReplayNotice(null)}
                aria-label="Dismiss"
                className="-mr-1 flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted hover:bg-wash hover:text-ink"
              >
                <XIcon className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        )}
      </div>

      {/* Top Command Bar */}
      <header className="z-30 sm:sticky sm:top-0 flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line bg-white/95 px-4 py-2.5 backdrop-blur-sm">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setMobileRailOpen((v) => !v)}
            aria-label="Toggle incident queue"
            className="flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg bg-wash text-body ring-1 ring-line lg:hidden"
          >
            <MenuIcon />
          </button>
          <button
            ref={homeButton}
            type="button"
            onClick={goToGardenHealth}
            aria-label="TWOLEAF — go to Garden Health"
            title="Go to Garden Health"
            className="flex cursor-pointer items-center gap-2.5 text-left focus-visible:rounded-lg"
          >
            <TwoleafLogo className="h-8 w-8 shrink-0" />
            <div>
              <div className="text-sm font-bold tracking-[0.16em] text-ink">TWOLEAF</div>
              <div className="text-xs text-muted">Finds the cause. Fixes only what is safe.</div>
            </div>
          </button>
        </div>

        {/* Live readiness & instance badge */}
        <div
          className="flex items-center gap-2 rounded-lg bg-white px-2.5 py-1.5 text-xs ring-1 ring-line"
          title={ready.ok ? 'API and worker heartbeat healthy' : ready.problems.join('; ')}
        >
          <span
            className={`h-2 w-2 rounded-full ${ready.ok ? 'bg-leaf-500' : 'bg-clay-500'}`}
            aria-hidden="true"
          />
          <span className={ready.ok ? 'text-soft' : 'font-medium text-clay-600'}>
            {ready.ok ? 'Ready' : 'Degraded'}
          </span>
          <span className="text-faint">·</span>
          <span className="font-mono text-xs text-body">{ready.instance ?? 'offline'}</span>
        </div>

        <button
          type="button"
          onClick={startTour}
          disabled={!selected && !incidents.length}
          title={selected || incidents.length ? 'A step-by-step tour of the incident page' : 'Replay a scenario first: the tour walks through an incident'}
          className="flex min-h-[36px] cursor-pointer items-center gap-1.5 rounded-lg bg-mist-50 px-3 text-xs font-semibold text-mist-700 ring-1 ring-mist-200 transition-colors duration-150 hover:bg-mist-100 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <GuideIcon className="h-4 w-4" />
          Guide
        </button>

        {/* Controls: operator, role, autonomy, kill switch, API log */}
        <div data-tour="controls" className="ml-auto flex flex-wrap items-center gap-2 text-xs">
          <div className="flex items-center gap-1.5 rounded-lg bg-white px-2 py-1 ring-1 ring-line">
            <label className="sr-only" htmlFor="op-actor">Operator email</label>
            <input
              id="op-actor"
              value={op.actor}
              onChange={(e) => setOp({ ...op, actor: e.target.value })}
              className="min-h-[32px] w-28 min-w-0 rounded bg-canvas px-2 font-mono text-xs text-ink ring-1 ring-line sm:w-44"
            />
            <label className="sr-only" htmlFor="op-role">Operator role</label>
            <select
              id="op-role"
              value={op.role}
              onChange={(e) => setOp({ ...op, role: e.target.value })}
              className="h-8 max-w-[11rem] appearance-none truncate rounded bg-wash pl-2.5 pr-7 text-xs leading-normal text-ink ring-1 ring-line-strong sm:max-w-none"
            >
              {ROLES.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label}
                </option>
              ))}
            </select>
          </div>

          <label
            className="flex items-center gap-1.5 rounded-lg bg-white px-2.5 py-1 text-muted ring-1 ring-line"
            title={
              canAutonomy
                ? 'Platform autonomy: every incident follows it unless the incident sets its own level'
                : `Requires ${rolesFor('set_autonomy')} role`
            }
          >
            <span className="hidden sm:inline">Platform autonomy</span>
            <select
              value={status?.autonomy ?? 'L2'}
              disabled={!canAutonomy || !!status?.kill_switch}
              onChange={(e) => setAutonomy(e.target.value)}
              className="h-8 appearance-none rounded bg-wash pl-2.5 pr-7 font-mono text-xs leading-normal text-ink ring-1 ring-line-strong disabled:opacity-50"
            >
              {LEVELS.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.label}
                </option>
              ))}
            </select>
          </label>

          <Button
            size="sm"
            kind={status?.kill_switch ? 'primary' : 'danger'}
            disabled={!canKill}
            title={
              canKill
                ? status?.kill_switch
                  ? 'Release kill switch'
                  : 'Force every incident to L0 (observe only) immediately'
                : `Requires ${rolesFor('kill_switch')} role`
            }
            onClick={() => toggleKillSwitch(!status?.kill_switch)}
          >
            <PowerIcon className="h-3.5 w-3.5" />
            <span>{status?.kill_switch ? 'Release' : 'Kill switch'}</span>
          </Button>

          <Button
            size="sm"
            kind="secondary"
            onClick={() => setShowApiLog((v) => !v)}
            title="Inspect live API calls and HAProxy instance headers"
          >
            <TerminalIcon className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">API log</span>
            {errorCount > 0 && (
              <span className="rounded-full bg-clay-500/25 px-1.5 font-mono text-xs font-semibold text-clay-600">
                {errorCount}
              </span>
            )}
          </Button>
        </div>
      </header>

      {/* Main Workspace */}
      <div className="relative flex min-h-0 flex-1">
        {/* Mobile Backdrop */}
        {mobileRailOpen && (
          <div
            className="fixed inset-0 z-20 bg-ink/25 lg:hidden"
            onClick={() => setMobileRailOpen(false)}
            aria-hidden="true"
          />
        )}

        {/* Left Triage Rail */}
        <aside
          ref={railRef}
          className={`fixed inset-y-0 left-0 z-30 flex w-80 shrink-0 flex-col border-r border-line bg-white transition-transform duration-150 ease-out lg:sticky lg:top-[57px] lg:h-[calc(100vh-57px)] lg:translate-x-0 ${
            mobileRailOpen ? 'translate-x-0' : '-translate-x-full'
          }`}
        >
          {/* Replay Telemetry Panel */}
          <div className="border-b border-line">
            <button
              type="button"
              onClick={() => setReplayOpen((v) => !v)}
              aria-expanded={replayOpen}
              className="flex min-h-[44px] w-full items-center justify-between px-4 py-2.5 text-left hover:bg-wash"
            >
              <span className="text-xs font-semibold uppercase tracking-wider text-soft">
                Replay telemetry
              </span>
              <ChevronIcon open={replayOpen} className="h-4 w-4 text-muted" />
            </button>

            {replayOpen && (
              <div
                ref={replayRef}
                style={replayHeight ? { maxHeight: replayHeight } : undefined}
                className={`space-y-3 border-t border-line px-4 py-3 ${replayHeight ? 'overflow-y-auto' : ''}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="reading-select" className="text-xs text-muted">
                    Fixture set
                  </label>
                  <select
                    id="reading-select"
                    value={reading}
                    onChange={(e) => setReading(e.target.value)}
                    className="h-8 appearance-none rounded-md bg-wash pl-2.5 pr-7 text-xs leading-normal text-ink ring-1 ring-line-strong"
                  >
                    {readings.map((r) => (
                      <option key={r} value={r}>
                        {READING_LABELS[r] ?? r}
                      </option>
                    ))}
                  </select>
                </div>

                {scenarioItems.length > 0 ? (
                  <ul
                    className={`-mx-1.5 space-y-0.5 px-1.5 py-0.5 ${replayHeight ? '' : 'max-h-[min(44vh,24rem)] overflow-y-auto'}`}
                    aria-label="Scenarios"
                  >
                    {scenarioItems.map((s, i) => {
                      const key = `${s.scenario}.${s.reading}`
                      const inc = incidentFor(key)
                      const here = analysing && analysis?.key === key
                      const short = s.scenario.length <= 3
                      const asking = confirmKey === key && !!inc
                      return (
                        <li key={key} style={stagger(Math.min(i, 12))} className="animate-rise-in">
                          <button
                            type="button"
                            disabled={!!replayingKey}
                            onClick={() => pickScenario(s)}
                            aria-expanded={inc ? asking : undefined}
                            title={inc ? `${inc.id} already exists for this scenario: choose to open it or analyse again` : 'Replay this scenario: TWOLEAF analyses it and opens an incident'}
                            className={`group flex min-h-[44px] w-full cursor-pointer items-center gap-2.5 rounded-xl px-2 py-1.5 text-left transition-colors duration-150 hover:bg-wash disabled:cursor-wait disabled:opacity-60 ${
                              asking || here ? 'bg-wash ring-1 ring-line-strong' : ''
                            }`}
                          >
                            <span
                              className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg font-mono text-xs font-bold ring-1 transition-colors duration-150 ${
                                here ? 'bg-mist-50 text-mist-700 ring-mist-200' : 'bg-white text-leaf-700 ring-line-strong group-hover:ring-leaf-400'
                              }`}
                            >
                              {here ? <Spinner className="h-3.5 w-3.5" /> : short ? s.scenario : i + 1}
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-[13px] font-medium leading-5 text-ink">{s.title ?? s.scenario}</span>
                              <span className="flex items-center gap-1.5 truncate text-xs text-muted">
                                {inc && <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${stateDot(inc.state)}`} aria-hidden="true" />}
                                <span className="truncate">
                                  {!short && `${s.scenario} · `}
                                  {here ? 'analysing now…' : inc ? `${inc.id} · ${STATE_WORDS[inc.state] ?? inc.state.toLowerCase()}` : 'not replayed yet'}
                                </span>
                              </span>
                            </span>
                          </button>
                          {asking && inc && (
                            <div className="animate-rise-in mx-1 mb-1.5 mt-1 rounded-xl bg-white p-3 text-xs leading-relaxed text-body shadow-card ring-1 ring-line-strong">
                              {inc.state !== 'RESOLVED' ? (
                                <p>
                                  <strong className="font-semibold text-ink">{inc.id}</strong> already handles this scenario ({STATE_WORDS[inc.state] ?? inc.state}).
                                  Analysing again re-reads the same telemetry and refreshes {inc.id}: it never opens a second incident.
                                </p>
                              ) : (
                                <p>
                                  This scenario was resolved as <strong className="font-semibold text-ink">{inc.id}</strong>. Replaying it opens a
                                  new incident from the same telemetry.
                                </p>
                              )}
                              <div className="mt-2.5 flex flex-wrap gap-1.5">
                                <Button size="sm" kind="primary" onClick={() => go(inc.id)}>
                                  Open {inc.id}
                                </Button>
                                <Button size="sm" kind="secondary" onClick={() => void replay(s.scenario, s.reading)}>
                                  {inc.state !== 'RESOLVED' ? 'Analyse again' : 'Replay as new'}
                                </Button>
                              </div>
                            </div>
                          )}
                        </li>
                      )
                    })}
                  </ul>
                ) : (
                  <p className="text-xs text-muted">
                    Enter any fixture name in <span className="font-mono text-body">{reading}</span> below to replay it.
                  </p>
                )}

                {/* Run any named fixture (supports Part II variants & judge seeds without hardcoding) */}
                <form
                  onSubmit={(e) => {
                    e.preventDefault()
                    void replay(customFixture).then((ok) => ok && setCustomFixture(''))
                  }}
                  className="flex items-center gap-1.5"
                >
                  <input
                    value={customFixture}
                    onChange={(e) => setCustomFixture(e.target.value)}
                    placeholder="Enter fixture name"
                    aria-label="Fixture name to replay"
                    className="min-h-[36px] min-w-0 flex-1 rounded-lg bg-canvas px-2.5 font-mono text-xs text-ink placeholder:text-muted ring-1 ring-line"
                  />
                  <Button
                    type="submit"
                    size="sm"
                    kind="secondary"
                    disabled={!customFixture.trim() || !!replayingKey}
                  >
                    Run
                  </Button>
                </form>

                <div className="flex items-center justify-between gap-2 pt-0.5">
                  <label className="flex cursor-pointer items-center gap-2 text-xs text-soft">
                    <input
                      type="checkbox"
                      checked={fault}
                      onChange={(e) => setFault(e.target.checked)}
                      className="h-4 w-4 rounded accent-leaf-500"
                    />
                    <span>LLM fault adapter</span>
                  </label>

                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="application/json,.json"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0]
                      if (f) uploadFixture(f)
                      e.target.value = ''
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex min-h-[32px] items-center gap-1 rounded-md px-2 text-xs text-soft hover:bg-wash-strong hover:text-ink"
                    title="Upload a judge telemetry JSON file to POST /api/observations"
                  >
                    <UploadIcon className="h-3.5 w-3.5" />
                    Upload JSON
                  </button>
                </div>

              </div>
            )}
          </div>

          {/* Divider: drag (or arrow keys) to move the Incidents section up or down; double-click resets */}
          {replayOpen && (
            <div
              role="separator"
              aria-orientation="horizontal"
              aria-label="Resize the replay panel: drag up to show more incidents"
              aria-valuenow={replayHeight ?? undefined}
              tabIndex={0}
              title="Drag to resize · double-click to reset"
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId)
                drag.current = { y: e.clientY, h: replayRef.current?.offsetHeight ?? 0 }
              }}
              onPointerMove={(e) => {
                if (drag.current) setReplayHeight(clampReplay(drag.current.h + e.clientY - drag.current.y))
              }}
              onPointerUp={() => {
                drag.current = null
              }}
              onPointerCancel={() => {
                drag.current = null
              }}
              onDoubleClick={() => setReplayHeight(null)}
              onKeyDown={(e) => {
                const step = e.key === 'ArrowUp' ? -24 : e.key === 'ArrowDown' ? 24 : 0
                if (!step) return
                e.preventDefault()
                setReplayHeight(clampReplay((replayHeight ?? replayRef.current?.offsetHeight ?? 0) + step))
              }}
              className="group -mt-px flex h-3 shrink-0 cursor-row-resize touch-none select-none items-center justify-center border-b border-line bg-white hover:bg-wash focus-visible:bg-wash focus-visible:outline-none"
            >
              <span className="h-1 w-10 rounded-full bg-line-strong group-hover:bg-muted group-focus-visible:bg-muted" />
            </div>
          )}

          {/* Triage Queue Header & Filters */}
          <div className="border-b border-line px-4 py-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-soft">
                Incidents ({sortedIncidents.length})
              </span>
              <span className="text-xs text-muted">severity · newest</span>
            </div>
            <div className="mt-2 flex gap-1">
              {(
                [
                  ['all', 'All'],
                  ['sev1', 'SEV-1'],
                  ['action', 'Needs action'],
                  ['resolved', 'Resolved'],
                ] as [QueueFilter, string][]
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setFilter(id)}
                  className={`min-h-[28px] rounded-md px-2 text-xs font-medium transition-colors ${
                    filter === id
                      ? 'bg-wash-strong text-ink ring-1 ring-line-strong'
                      : 'text-muted hover:bg-wash-strong hover:text-body'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* Incident Queue List */}
          <div className="min-h-0 flex-1 overflow-y-auto">
            {loadingList ? (
              <div className="space-y-2 p-4">
                <div className="h-16 animate-pulse rounded-lg bg-white" />
                <div className="h-16 animate-pulse rounded-lg bg-white" />
              </div>
            ) : sortedIncidents.length === 0 ? (
              <div className="p-5 text-xs leading-relaxed text-muted">
                {incidents.length === 0 ? (
                  <>
                    <div className="font-semibold text-body">Queue is clear</div>
                    <p className="mt-1">
                      Replay a fixture above or upload telemetry JSON. TWOLEAF analyses it in the background and triages it by severity.
                    </p>
                  </>
                ) : (
                  <p>No incidents match this filter.</p>
                )}
              </div>
            ) : (
              sortedIncidents.map((item) => {
                const isSelected = selected === item.id
                const causeText =
                  item.cause || (item.confidence === 'insufficient' ? 'Insufficient evidence' : 'Under review')
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => go(item.id)}
                    className={`block w-full border-b border-line px-4 py-3 text-left transition-colors ${
                      isSelected ? 'bg-wash' : 'hover:bg-wash'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <SeverityBadge level={item.severity} />
                      <span className="font-mono text-xs text-muted">
                        {item.id} · {relAge(item.updated_at)}
                      </span>
                    </div>
                    <div className="mt-1.5 truncate text-sm font-medium text-ink">{item.title}</div>
                    <div className="mt-1 truncate font-mono text-xs text-soft" title={causeText}>
                      {causeText}
                    </div>
                    <div className="mt-2 flex items-center justify-between gap-2">
                      <StateBadge state={item.state} />
                      <span className="font-mono text-xs tabular-nums text-muted">
                        {num(item.indicator?.burn_rate, 1)}× burn
                      </span>
                    </div>
                  </button>
                )
              })
            )}
          </div>

          {/* Compact System Health Footer */}
          <SystemPanel status={status} served={served} />
        </aside>

        {/* Main Incident Command Canvas */}
        <main className="min-w-0 flex-1 pb-12">
          {analysis && analysisShown ? (
            <AnalysisView
              key={analysis.t0}
              a={analysis}
              onOpen={(id) => go(id)}
              onBack={() => showAnalysis(false)}
              onRetry={() => void lastRun.current?.()}
            />
          ) : selected ? (
            <Incident
              key={selected}
              id={selected}
              op={op}
              tick={settingsTick}
              killSwitch={!!status?.kill_switch}
              platformAutonomy={status?.autonomy ?? 'L2'}
              onGardenHealth={goToGardenHealth}
            />
          ) : (
            <GardenHealth op={op} status={status} scenarios={scenarios} onOpen={(id) => go(id)} onQuickReplay={replay} onTour={startTour} />
          )}
        </main>

        {/* Slide-over API Log Drawer */}
        {showApiLog && (
          <aside className="fixed inset-y-0 right-0 z-40 flex w-96 max-w-full flex-col border-l border-line bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-line px-4 py-3">
              <div>
                <h2 className="text-xs font-semibold uppercase tracking-wider text-soft">API activity</h2>
                <p className="text-xs text-muted">Live responses and HAProxy instance headers</p>
              </div>
              <button
                type="button"
                onClick={() => setShowApiLog(false)}
                aria-label="Close API log"
                className="flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg text-soft hover:bg-wash-strong hover:text-ink"
              >
                <XIcon />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {log.length === 0 ? (
                <p className="p-4 text-xs text-muted">No write calls recorded yet.</p>
              ) : (
                log.map((r, n) => {
                  const err = r.ok ? null : describeApiError(r.body)
                  return (
                    <div key={n} className="border-b border-line px-4 py-3">
                      <div className="flex items-center gap-2 font-mono text-xs">
                        <span className={r.ok ? 'font-semibold text-leaf-600' : 'font-semibold text-clay-600'}>
                          {r.status || 'ERR'}
                        </span>
                        <span className="text-soft">{r.method}</span>
                        <span className="truncate text-ink">{r.path}</span>
                      </div>
                      {err && (
                        <div className="mt-1.5 text-xs text-clay-800">
                          <div className="font-medium text-clay-600">{err.headline}</div>
                          {err.details.slice(0, 2).map((d, idx) => (
                            <div key={idx} className="mt-0.5 text-clay-800">
                              {d}
                            </div>
                          ))}
                        </div>
                      )}
                      <div className="mt-1 font-mono text-xs text-muted">
                        <time dateTime={r.at} title={`${fmtDateTime(r.at)} BDT`}>{fmtTime(r.at)} BDT</time> · {r.instance ?? 'no instance'}
                      </div>
                    </div>
                  )
                })
              )}
            </div>
          </aside>
        )}
      </div>
    </div>
  )
}

function SystemPanel({ status, served }: { status: SystemStatus | null; served: Record<string, number> }) {
  const [expanded, setExpanded] = useState(false)
  if (!status) return null
  const ai = status.ai
  const workerAge = status.heartbeats?.worker

  return (
    <div className="border-t border-line bg-canvas text-xs">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className="flex min-h-[40px] w-full items-center justify-between px-4 py-2 text-left hover:bg-wash"
      >
        <span className="font-medium text-soft">
          Worker {workerAge != null ? `${workerAge}s` : '–'} · queue {status.queue.depth}
        </span>
        <ChevronIcon open={expanded} className="h-3.5 w-3.5 text-muted" />
      </button>
      {expanded && (
        <div className="space-y-2 border-t border-line px-4 py-3 text-xs text-muted">
          <div className="font-mono tabular-nums">
            queue depth {status.queue.depth} · oldest {status.queue.oldest_age_seconds}s · failed {status.queue.failed}
          </div>
          <div>
            <div className="font-semibold text-soft">AI backends</div>
            <div className="mt-1 space-y-0.5">
              {Object.entries(ai.backends).map(([name, b]) => (
                <div key={name} className="flex justify-between font-mono">
                  <span>
                    {name}
                    {ai.disabled.includes(name) ? ' (off)' : ''}
                  </span>
                  <span className={b.circuit === 'open' ? 'text-clay-600' : 'text-leaf-600'}>{b.circuit}</span>
                </div>
              ))}
            </div>
            {Object.keys(ai.last_used).length > 0 && (
              <div className="mt-1 font-mono text-xs text-soft">
                last: {Object.entries(ai.last_used).map(([t, v]) => `${t}→${v.source}`).join(' · ')}
              </div>
            )}
          </div>
          {Object.keys(served).length > 0 && (
            <div>
              <div className="font-semibold text-soft">Load balancer spread</div>
              <div className="mt-0.5 font-mono tabular-nums text-soft">
                {Object.entries(served).map(([inst, count]) => (
                  <div key={inst}>
                    {inst}: {count}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
