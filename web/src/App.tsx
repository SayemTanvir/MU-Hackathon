import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  api,
  canRole,
  describeApiError,
  loadOperator,
  num,
  onApi,
  relAge,
  rolesFor,
  saveOperator,
  severityRank,
} from './api'
import {
  AlertIcon,
  BudIndicator,
  ChevronIcon,
  MenuIcon,
  PowerIcon,
  TerminalIcon,
  TwoleafLogo,
  UploadIcon,
  XIcon,
} from './Icons'
import Incident from './Incident'
import type { ApiResult, IncidentSummary, Operator, ScenarioItem, SystemStatus } from './types'
import { Button, SeverityBadge, StateBadge } from './ui'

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
  const [replayingKey, setReplayingKey] = useState<string | null>(null)
  const [replayNotice, setReplayNotice] = useState<{ ok: boolean; text: string } | null>(null)
  const [replayOpen, setReplayOpen] = useState(true)
  const [filter, setFilter] = useState<QueueFilter>('all')
  const [log, setLog] = useState<ApiResult[]>([])
  const [showApiLog, setShowApiLog] = useState(false)
  const [mobileRailOpen, setMobileRailOpen] = useState(false)
  const [served, setServed] = useState<Record<string, number>>({})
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

  const refresh = useCallback(async () => {
    const [inc, st, rz] = await Promise.all([
      api<{ incidents: IncidentSummary[] }>('/incidents', 'GET', undefined, true),
      api<SystemStatus>('/status', 'GET', undefined, true),
      api<{ ready: boolean; problems?: string[] }>('/readyz', 'GET', undefined, true),
    ])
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

  useEffect(() => {
    const initial = setTimeout(() => {
      void refresh()
    }, 0)
    const t = setInterval(() => {
      void refresh()
    }, 2000)
    return () => {
      clearTimeout(initial)
      clearInterval(t)
    }
  }, [refresh])

  useEffect(() => {
    if (selected) location.hash = selected
  }, [selected])

  useEffect(() => {
    const onHash = () => {
      const id = location.hash.slice(1)
      if (id) setSelected(id)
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

  const scenarioIds = useMemo(
    () => [...new Set(scenarios.filter((s) => s.reading === reading).map((s) => s.scenario))],
    [scenarios, reading],
  )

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
      if (filter === 'action') return ['AWAITING_APPROVAL', 'NEEDS_REVIEW', 'UNATTRIBUTED', 'ESCALATED', 'VERIFYING'].includes(i.state)
      if (filter === 'resolved') return i.state === 'RESOLVED'
      return true
    })
  }, [incidents, filter])

  const replay = async (scenarioName: string, readingOverride?: string) => {
    const clean = scenarioName.trim()
    if (!clean) return
    const targetReading = readingOverride ?? reading
    const targetKey = `${clean}.${targetReading}`
    setReplayingKey(clean)
    setReplayNotice(null)
    const r = await api(`/replay/${encodeURIComponent(clean)}?reading=${encodeURIComponent(targetReading)}${fault ? '&agent=fault' : ''}`, 'POST')
    setReplayingKey(null)
    if (!r.ok) {
      setReplayNotice({ ok: false, text: describeApiError(r.body).headline })
      return
    }
    setReplayNotice({ ok: true, text: `Queued ${clean} (${targetReading}) for analysis…` })
    // Poll briefly and auto-select the newly analyzed incident once it appears
    setTimeout(async () => {
      await refresh()
      const list = await api<{ incidents: IncidentSummary[] }>('/incidents', 'GET', undefined, true)
      if (list.ok && Array.isArray(list.body?.incidents)) {
        const match = [...list.body.incidents].reverse().find((x) => x.scenario_key === targetKey)
        if (match) {
          setSelected(match.id)
          setMobileRailOpen(false)
          setReplayNotice(null)
        }
      }
    }, 900)
  }

  const uploadFixture = async (file: File) => {
    setReplayNotice(null)
    try {
      const text = await file.text()
      const parsed = JSON.parse(text)
      const r = await api('/observations', 'POST', parsed)
      if (!r.ok) {
        setReplayNotice({ ok: false, text: describeApiError(r.body).headline })
      } else {
        setReplayNotice({ ok: true, text: `Uploaded ${file.name} for analysis.` })
        setTimeout(refresh, 900)
      }
    } catch {
      setReplayNotice({ ok: false, text: 'Selected file is not valid JSON.' })
    }
  }

  const setAutonomy = async (level: string) => {
    await api('/autonomy', 'POST', { ...op, level })
    refresh()
  }

  const toggleKillSwitch = async (on: boolean) => {
    await api('/killswitch', 'POST', { ...op, on })
    refresh()
  }

  const canAutonomy = canRole(op.role, 'set_autonomy')
  const canKill = canRole(op.role, 'kill_switch')
  const errorCount = log.filter((r) => !r.ok).length

  return (
    <div className="flex min-h-screen flex-col bg-[#08110c] text-[#eef5f0]">
      {/* Kill Switch Global Banner */}
      {status?.kill_switch && (
        <div
          role="alert"
          className="sticky top-0 z-40 flex flex-wrap items-center justify-between gap-3 border-b border-[#6e2d2d] bg-[#2a1212] px-4 py-2 text-xs text-[#ffdada]"
        >
          <div className="flex items-center gap-2 font-medium">
            <AlertIcon className="h-4 w-4 text-[#f48787]" />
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

      {/* Top Command Bar */}
      <header className="sticky top-0 z-30 flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-[#1c3124] bg-[#0b1610]/95 px-4 py-2.5 backdrop-blur-sm">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setMobileRailOpen((v) => !v)}
            aria-label="Toggle incident queue"
            className="flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg bg-[#122219] text-[#cfe3d6] ring-1 ring-[#233b2d] lg:hidden"
          >
            <MenuIcon />
          </button>
          <button
            type="button"
            onClick={() => setSelected(null)}
            className="flex items-center gap-2.5 text-left focus-visible:rounded-lg"
          >
            <TwoleafLogo className="h-8 w-8 shrink-0" />
            <div>
              <div className="text-sm font-bold tracking-[0.16em] text-[#eef5f0]">TWOLEAF</div>
              <div className="text-[11px] text-[#82a18d]">pick only what is ready, leave the rest</div>
            </div>
          </button>
        </div>

        {/* Live readiness & instance badge */}
        <div
          className="flex items-center gap-2 rounded-lg bg-[#0f1d15] px-2.5 py-1.5 text-xs ring-1 ring-[#1d3225]"
          title={ready.ok ? 'API and worker heartbeat healthy' : ready.problems.join('; ')}
        >
          <span
            className={`h-2 w-2 rounded-full ${ready.ok ? 'bg-[#38b86d]' : 'bg-[#dc5252]'}`}
            aria-hidden="true"
          />
          <span className={ready.ok ? 'text-[#b9cfc0]' : 'font-medium text-[#f48787]'}>
            {ready.ok ? 'Ready' : 'Degraded'}
          </span>
          <span className="text-[#4a6654]">·</span>
          <span className="font-mono text-[11px] text-[#cfead8]">{ready.instance ?? 'offline'}</span>
        </div>

        {/* Controls: operator, role, autonomy, kill switch, API log */}
        <div className="ml-auto flex flex-wrap items-center gap-2 text-xs">
          <div className="flex items-center gap-1.5 rounded-lg bg-[#0f1d15] px-2 py-1 ring-1 ring-[#1d3225]">
            <label className="sr-only" htmlFor="op-actor">Operator email</label>
            <input
              id="op-actor"
              value={op.actor}
              onChange={(e) => setOp({ ...op, actor: e.target.value })}
              className="min-h-[32px] w-40 rounded bg-[#09130d] px-2 font-mono text-xs text-[#eef5f0] ring-1 ring-[#1e3326] sm:w-44"
            />
            <label className="sr-only" htmlFor="op-role">Operator role</label>
            <select
              id="op-role"
              value={op.role}
              onChange={(e) => setOp({ ...op, role: e.target.value })}
              className="h-8 appearance-none rounded bg-[#14251b] pl-2.5 pr-7 text-xs leading-normal text-[#eef5f0] ring-1 ring-[#284232]"
            >
              {ROLES.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label}
                </option>
              ))}
            </select>
          </div>

          <label
            className="flex items-center gap-1.5 rounded-lg bg-[#0f1d15] px-2.5 py-1 text-[#82a18d] ring-1 ring-[#1d3225]"
            title={
              canAutonomy
                ? 'Platform default autonomy level (individual incidents can override)'
                : `Requires ${rolesFor('set_autonomy')} role`
            }
          >
            <span className="hidden sm:inline">Autonomy</span>
            <select
              value={status?.autonomy ?? 'L2'}
              disabled={!canAutonomy || !!status?.kill_switch}
              onChange={(e) => setAutonomy(e.target.value)}
              className="h-8 appearance-none rounded bg-[#14251b] pl-2.5 pr-7 font-mono text-xs leading-normal text-[#eef5f0] ring-1 ring-[#284232] disabled:opacity-50"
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
              <span className="rounded-full bg-[#dc5252]/25 px-1.5 font-mono text-[10px] font-semibold text-[#f48787]">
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
            className="fixed inset-0 z-20 bg-black/60 lg:hidden"
            onClick={() => setMobileRailOpen(false)}
            aria-hidden="true"
          />
        )}

        {/* Left Triage Rail */}
        <aside
          className={`fixed inset-y-0 left-0 z-30 flex w-80 shrink-0 flex-col border-r border-[#1c3124] bg-[#0b1610] transition-transform duration-200 lg:sticky lg:top-[57px] lg:h-[calc(100vh-57px)] lg:translate-x-0 ${
            mobileRailOpen ? 'translate-x-0' : '-translate-x-full'
          }`}
        >
          {/* Replay Telemetry Panel */}
          <div className="border-b border-[#1c3124]">
            <button
              type="button"
              onClick={() => setReplayOpen((v) => !v)}
              aria-expanded={replayOpen}
              className="flex min-h-[44px] w-full items-center justify-between px-4 py-2.5 text-left hover:bg-[#102017]"
            >
              <span className="text-xs font-semibold uppercase tracking-wider text-[#9ec0aa]">
                Replay telemetry
              </span>
              <ChevronIcon open={replayOpen} className="h-4 w-4 text-[#82a18d]" />
            </button>

            {replayOpen && (
              <div className="space-y-3 border-t border-[#17291e] px-4 py-3">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="reading-select" className="text-xs text-[#82a18d]">
                    Fixture set
                  </label>
                  <select
                    id="reading-select"
                    value={reading}
                    onChange={(e) => setReading(e.target.value)}
                    className="h-8 appearance-none rounded-md bg-[#13241a] pl-2.5 pr-7 text-xs leading-normal text-[#eef5f0] ring-1 ring-[#274031]"
                  >
                    {readings.map((r) => (
                      <option key={r} value={r}>
                        {READING_LABELS[r] ?? r}
                      </option>
                    ))}
                  </select>
                </div>

                {scenarioIds.length > 0 ? (
                  <div className="grid grid-cols-4 gap-1.5">
                    {scenarioIds.map((s) => (
                      <button
                        key={s}
                        type="button"
                        disabled={replayingKey === s}
                        onClick={() => replay(s)}
                        className="min-h-[36px] rounded-lg bg-[#14251b] px-2 font-mono text-xs font-medium text-[#d9eee1] ring-1 ring-[#264030] transition-colors hover:bg-[#1d3426] hover:text-white disabled:opacity-50"
                      >
                        {replayingKey === s ? '…' : s}
                      </button>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-[#82a18d]">
                    Enter any fixture name in <span className="font-mono text-[#cfe3d6]">{reading}</span> below to replay it.
                  </p>
                )}

                {/* Run any named fixture (supports Part II variants & judge seeds without hardcoding) */}
                <form
                  onSubmit={(e) => {
                    e.preventDefault()
                    replay(customFixture)
                    setCustomFixture('')
                  }}
                  className="flex items-center gap-1.5"
                >
                  <input
                    value={customFixture}
                    onChange={(e) => setCustomFixture(e.target.value)}
                    placeholder="Enter fixture name"
                    aria-label="Fixture name to replay"
                    className="min-h-[36px] min-w-0 flex-1 rounded-lg bg-[#09130d] px-2.5 font-mono text-xs text-[#eef5f0] placeholder:text-[#607d6b] ring-1 ring-[#1f3628]"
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
                  <label className="flex cursor-pointer items-center gap-2 text-xs text-[#9ec0aa]">
                    <input
                      type="checkbox"
                      checked={fault}
                      onChange={(e) => setFault(e.target.checked)}
                      className="h-4 w-4 rounded accent-[#38b86d]"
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
                    className="inline-flex min-h-[32px] items-center gap-1 rounded-md px-2 text-xs text-[#9ec0aa] hover:bg-[#14251b] hover:text-[#eef5f0]"
                    title="Upload a judge telemetry JSON file to POST /api/observations"
                  >
                    <UploadIcon className="h-3.5 w-3.5" />
                    Upload JSON
                  </button>
                </div>

                {replayNotice && (
                  <div
                    className={`rounded-lg px-2.5 py-1.5 text-xs ${
                      replayNotice.ok
                        ? 'bg-[#12261a] text-[#8fe8b3] ring-1 ring-[#27573a]'
                        : 'bg-[#211313] text-[#f48787] ring-1 ring-[#5e2a2a]'
                    }`}
                  >
                    {replayNotice.text}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Triage Queue Header & Filters */}
          <div className="border-b border-[#1c3124] px-4 py-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-[#9ec0aa]">
                Incidents ({sortedIncidents.length})
              </span>
              <span className="text-[11px] text-[#6d8c78]">severity · newest</span>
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
                  className={`min-h-[28px] rounded-md px-2 text-[11px] font-medium transition-colors ${
                    filter === id
                      ? 'bg-[#1c3325] text-[#eef5f0] ring-1 ring-[#355a44]'
                      : 'text-[#82a18d] hover:bg-[#122219] hover:text-[#cfe3d6]'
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
                <div className="h-16 animate-pulse rounded-lg bg-[#112017]" />
                <div className="h-16 animate-pulse rounded-lg bg-[#112017]" />
              </div>
            ) : sortedIncidents.length === 0 ? (
              <div className="p-5 text-xs leading-relaxed text-[#82a18d]">
                {incidents.length === 0 ? (
                  <>
                    <div className="font-semibold text-[#cfe3d6]">Queue is clear</div>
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
                    onClick={() => {
                      setSelected(item.id)
                      setMobileRailOpen(false)
                    }}
                    className={`block w-full border-b border-[#16261d] px-4 py-3 text-left transition-colors ${
                      isSelected ? 'bg-[#15281d]' : 'hover:bg-[#101f16]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <SeverityBadge level={item.severity} />
                      <span className="font-mono text-[11px] text-[#82a18d]">
                        {item.id} · {relAge(item.updated_at)}
                      </span>
                    </div>
                    <div className="mt-1.5 truncate text-sm font-medium text-[#eef5f0]">{item.title}</div>
                    <div className="mt-1 truncate font-mono text-[11px] text-[#9ec0aa]" title={causeText}>
                      {causeText}
                    </div>
                    <div className="mt-2 flex items-center justify-between gap-2">
                      <StateBadge state={item.state} />
                      <span className="font-mono text-[11px] tabular-nums text-[#82a18d]">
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
          {selected ? <Incident key={selected} id={selected} op={op} /> : <Welcome onQuickReplay={replay} scenarios={scenarios} />}
        </main>

        {/* Slide-over API Log Drawer */}
        {showApiLog && (
          <aside className="fixed inset-y-0 right-0 z-40 flex w-96 max-w-full flex-col border-l border-[#1c3124] bg-[#0b1610] shadow-2xl">
            <div className="flex items-center justify-between border-b border-[#1c3124] px-4 py-3">
              <div>
                <h2 className="text-xs font-semibold uppercase tracking-wider text-[#9ec0aa]">API activity</h2>
                <p className="text-[11px] text-[#82a18d]">Live responses and HAProxy instance headers</p>
              </div>
              <button
                type="button"
                onClick={() => setShowApiLog(false)}
                aria-label="Close API log"
                className="flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg text-[#9ec0aa] hover:bg-[#14251b] hover:text-white"
              >
                <XIcon />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {log.length === 0 ? (
                <p className="p-4 text-xs text-[#82a18d]">No write calls recorded yet.</p>
              ) : (
                log.map((r, n) => {
                  const err = r.ok ? null : describeApiError(r.body)
                  return (
                    <div key={n} className="border-b border-[#16261d] px-4 py-3">
                      <div className="flex items-center gap-2 font-mono text-xs">
                        <span className={r.ok ? 'font-semibold text-[#6be09a]' : 'font-semibold text-[#f48787]'}>
                          {r.status || 'ERR'}
                        </span>
                        <span className="text-[#9ec0aa]">{r.method}</span>
                        <span className="truncate text-[#eef5f0]">{r.path}</span>
                      </div>
                      {err && (
                        <div className="mt-1.5 text-xs text-[#f2c6c6]">
                          <div className="font-medium text-[#f48787]">{err.headline}</div>
                          {err.details.slice(0, 2).map((d, idx) => (
                            <div key={idx} className="mt-0.5 text-[#cfa8a8]">
                              {d}
                            </div>
                          ))}
                        </div>
                      )}
                      <div className="mt-1 font-mono text-[10px] text-[#6d8c78]">
                        {r.at} · {r.instance ?? 'no instance'}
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
    <div className="border-t border-[#1c3124] bg-[#09120d] text-xs">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className="flex min-h-[40px] w-full items-center justify-between px-4 py-2 text-left hover:bg-[#0f1d15]"
      >
        <span className="font-medium text-[#9ec0aa]">
          Worker {workerAge != null ? `${workerAge}s` : '–'} · queue {status.queue.depth}
        </span>
        <ChevronIcon open={expanded} className="h-3.5 w-3.5 text-[#82a18d]" />
      </button>
      {expanded && (
        <div className="space-y-2 border-t border-[#16261d] px-4 py-3 text-[11px] text-[#82a18d]">
          <div className="font-mono tabular-nums">
            queue depth {status.queue.depth} · oldest {status.queue.oldest_age_seconds}s · failed {status.queue.failed}
          </div>
          <div>
            <div className="font-semibold text-[#9ec0aa]">AI backends</div>
            <div className="mt-1 space-y-0.5">
              {Object.entries(ai.backends).map(([name, b]) => (
                <div key={name} className="flex justify-between font-mono">
                  <span>
                    {name}
                    {ai.disabled.includes(name) ? ' (off)' : ''}
                  </span>
                  <span className={b.circuit === 'open' ? 'text-[#f48787]' : 'text-[#6be09a]'}>{b.circuit}</span>
                </div>
              ))}
            </div>
            {Object.keys(ai.last_used).length > 0 && (
              <div className="mt-1 font-mono text-[10px] text-[#9ec0aa]">
                last: {Object.entries(ai.last_used).map(([t, v]) => `${t}→${v.source}`).join(' · ')}
              </div>
            )}
          </div>
          {Object.keys(served).length > 0 && (
            <div>
              <div className="font-semibold text-[#9ec0aa]">Load balancer spread</div>
              <div className="mt-0.5 font-mono tabular-nums text-[#b9cfc0]">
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

function Welcome({
  onQuickReplay,
  scenarios,
}: {
  onQuickReplay: (scenario: string, reading: string) => void
  scenarios: ScenarioItem[]
}) {
  const firstCorrected = scenarios.find((s) => s.reading === 'corrected')
  const firstAdvanced = scenarios.find((s) => s.reading === 'advanced')

  return (
    <div className="mx-auto max-w-3xl px-6 py-12">
      <div className="flex items-center gap-3">
        <TwoleafLogo className="h-10 w-10" />
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#eef5f0]">Incident Command</h1>
          <p className="text-sm text-[#82a18d]">
            The incident commander that knows when not to act — and proves it.
          </p>
        </div>
      </div>

      <p className="mt-5 max-w-[68ch] text-sm leading-relaxed text-[#b9cfc0]">
        Named after the Sylhet tea plucker’s rule — <em>two leaves and a bud</em> — TWOLEAF measures what customers actually feel, traces the exact configuration change or dependency behind the failure, and passes every proposed fix through an 8-guard code safety chain before anything runs.
      </p>

      <div className="mt-7 grid gap-4 sm:grid-cols-3">
        <div className="rounded-xl border border-[#1d3225] bg-[#0f1d15] p-4">
          <BudIndicator state="open" className="h-6 w-6" />
          <div className="mt-2.5 text-sm font-semibold text-[#eef5f0]">Honest indicator</div>
          <p className="mt-1 text-xs leading-relaxed text-[#82a18d]">
            Separates user-visible errors from canary noise, mesh shedding, retries, scrape gaps, and gray latency failures.
          </p>
        </div>
        <div className="rounded-xl border border-[#1d3225] bg-[#0f1d15] p-4">
          <BudIndicator state="closed" className="h-6 w-6" />
          <div className="mt-2.5 text-sm font-semibold text-[#eef5f0]">Safety chain in code</div>
          <p className="mt-1 text-xs leading-relaxed text-[#82a18d]">
            Bud closed means held for a named human. Recent human changes, emergencies, and GitOps controllers are never overridden blindly.
          </p>
        </div>
        <div className="rounded-xl border border-[#1d3225] bg-[#0f1d15] p-4">
          <BudIndicator state="alert" className="h-6 w-6" />
          <div className="mt-2.5 text-sm font-semibold text-[#eef5f0]">Measured verification</div>
          <p className="mt-1 text-xs leading-relaxed text-[#82a18d]">
            Checks cause removed separately from symptom resolved, catching metastable storms without infinite rollback loops.
          </p>
        </div>
      </div>

      <div className="mt-7 flex flex-wrap items-center gap-3">
        {firstCorrected && (
          <Button
            kind="primary"
            onClick={() => onQuickReplay(firstCorrected.scenario, firstCorrected.reading)}
          >
            Replay first Part I fixture ({firstCorrected.scenario})
          </Button>
        )}
        {firstAdvanced && (
          <Button
            kind="secondary"
            onClick={() => onQuickReplay(firstAdvanced.scenario, firstAdvanced.reading)}
          >
            Replay first Part II 72h fixture ({firstAdvanced.scenario})
          </Button>
        )}
      </div>
    </div>
  )
}
