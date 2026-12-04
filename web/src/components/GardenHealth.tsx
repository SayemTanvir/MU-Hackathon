// Live 14B dashboard: every service's user-visible SLO, the burn ladder, the AI engines, alerts and the platform's
// own resilience controls, on the page an operator (or a judge) sees first.
import { useCallback, useEffect, useState } from 'react'
import { api, canRole, fmtShortTime, num, rolesFor } from '../api'
import { AlertIcon, BudIndicator, ChevronIcon, TwoleafLogo } from '../Icons'
import type { Operator, ScenarioItem, SystemStatus } from '../types'
import { Button, SeverityBadge, StateBadge } from '../ui'

type BurnWindow = { tier: number; short_min: number | null; long_min: number | null; burn_short: number; burn_long: number; threshold: number; fires: boolean }
type ServiceRow = {
  incident: string; state: string; severity: string; service: string; requests_per_min: number
  user_visible_error_rate: number; burn_rate: number; burn_windows: BurnWindow[]
  budget_remaining_fraction: number | null; excluded_by_rule: Record<string, number>
}
type Alert = { alert: string; incident?: string; severity?: string; state: string; summary: string; minutes_to_page?: number | null; rule: { condition: string; window: string; recovery: string } }
type AlertEvent = { seq: number; kind: string; at: string; incident_id?: string | null; data: { alert?: string; summary?: string } }
type Dashboard = {
  services: ServiceRow[]
  platform: {
    mode: string; telemetry_paths: Record<string, string>; worker_heartbeat_age_s: number | null
    queue: { depth: number; oldest_age_seconds: number; failed: number }
    actions: { executed: number; refused: number; replayed: number; failed: number }
    traffic: { requests_per_s: number; latency_ms: { p50: number | null; p95: number | null; p99: number | null }; method: string; instance: string }
  }
}

const ENGINE: Record<string, { name: string; where: string }> = {
  twoleaf_lm: { name: 'TWOLEAF-LM', where: 'our LoRA · GPU · vLLM' },
  ollama: { name: 'Ollama qwen3.5:4b', where: 'offline, on the laptop' },
  claude: { name: 'Claude', where: 'Anthropic API' },
  base_lm: { name: 'Qwen3.5-9B base', where: 'GPU · vLLM' },
  rules: { name: 'Rules', where: 'deterministic floor' },
}
const LANES: { task: string; label: string; chain: string[] }[] = [
  { task: 'log', label: 'Read proxy log lines', chain: ['twoleaf_lm', 'ollama', 'rules'] },
  { task: 'commit', label: 'Read commit intent', chain: ['twoleaf_lm', 'ollama', 'rules'] },
  { task: 'analyst', label: 'Analyse the incident', chain: ['claude', 'base_lm', 'rules'] },
]

const rateText = (x: number) => (x >= 0.1 ? `${(x * 100).toFixed(1)}%` : x >= 0.001 ? `${(x * 100).toFixed(2)}%` : `${(x * 100).toFixed(3)}%`)
const burnTone = (b: number) => (b >= 14.4 ? 'text-[#f48787]' : b >= 1 ? 'text-[#f2be6b]' : 'text-[#74e5a2]')
const minutes = (m: number | null) => (m == null ? '?' : m >= 1440 ? `${m / 1440}d` : m >= 60 ? `${m / 60}h` : `${m}m`)
const ago = (epoch?: number) => {
  if (!epoch) return ''
  const s = Math.max(0, Date.now() / 1000 - epoch)
  return s < 60 ? `${Math.round(s)}s ago` : s < 3600 ? `${Math.round(s / 60)}m ago` : `${Math.round(s / 3600)}h ago`
}

export default function GardenHealth({
  op, status, scenarios, onOpen, onQuickReplay,
}: {
  op: Operator; status: SystemStatus | null; scenarios: ScenarioItem[]
  onOpen: (id: string) => void; onQuickReplay: (scenario: string, reading: string) => void
}) {
  const [dash, setDash] = useState<Dashboard | null>(null)
  const [alerts, setAlerts] = useState<{ alerts: Alert[]; history: AlertEvent[] } | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const [d, a] = await Promise.all([
      api<Dashboard>('/dashboard', 'GET', undefined, true),
      api<{ alerts: Alert[]; history: AlertEvent[] }>('/alerts', 'GET', undefined, true),
    ])
    if (d.ok && d.body) setDash(d.body)
    if (a.ok && a.body) setAlerts(a.body)
  }, [])
  useEffect(() => {
    const first = setTimeout(() => void load(), 0)
    const t = setInterval(() => void load(), 3000)
    return () => { clearTimeout(first); clearInterval(t) }
  }, [load])

  const services = [...(dash?.services ?? [])].sort((a, b) => b.burn_rate - a.burn_rate)
  const open = services.filter((s) => s.state !== 'RESOLVED')
  const worst = open[0]
  const p = dash?.platform
  const sev1 = open.filter((s) => s.severity === 'SEV-1').length
  const down = Object.entries(p?.telemetry_paths ?? {}).filter(([, v]) => v !== 'up').map(([k]) => k)
  const canChaos = canRole(op.role, 'kill_switch')

  const toggleTelemetry = async (path: string) => {
    const next = down.includes(path) ? down.filter((x) => x !== path) : [...down, path]
    setBusy(true)
    await api('/chaos', 'POST', { ...op, telemetry_down: next })
    setBusy(false)
    void load()
  }

  const firstOf = (reading: string) => scenarios.find((s) => s.reading === reading)
  const quick = [firstOf('corrected'), firstOf('advanced')].filter(Boolean) as ScenarioItem[]

  return (
    <div className="mx-auto max-w-[1240px] space-y-5 px-4 py-6 sm:px-6">
      {/* Headline: the one finding, then the four numbers that matter */}
      <section className="overflow-hidden rounded-2xl border border-[#1f3a2a] bg-[linear-gradient(120deg,#0f2418_0%,#0b1610_55%,#13200f_100%)]">
        <div className="grid gap-6 p-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
          <div>
            <div className="flex items-center gap-3">
              <TwoleafLogo className="h-11 w-11" />
              <div>
                <h1 className="text-[28px] font-semibold leading-tight tracking-tight text-[#eef5f0]">Garden health</h1>
                <p className="text-sm text-[#9ec0aa]">The incident commander that knows when not to act, and proves it.</p>
              </div>
            </div>
            <p className="mt-5 max-w-[60ch] text-[15px] leading-relaxed text-[#cfe3d6]">
              {worst ? (
                <>
                  <span className="font-semibold text-[#eef5f0]">{worst.service}</span> users see{' '}
                  <span className={`font-semibold ${burnTone(worst.burn_rate)}`}>{rateText(worst.user_visible_error_rate)}</span> failures,
                  burning the error budget <span className={`font-semibold ${burnTone(worst.burn_rate)}`}>{num(worst.burn_rate, 1)}×</span> too fast.
                  TWOLEAF has a cause and a plan; the 8 code guards decide what may run.
                </>
              ) : (
                <>No open incident. Replay a fixture or upload telemetry: TWOLEAF measures what users feel, finds the change behind it and lets code guards decide whether the fix may run.</>
              )}
            </p>
            <div className="mt-5 flex flex-wrap gap-2.5">
              {worst && <Button kind="primary" onClick={() => onOpen(worst.incident)}>Open {worst.incident}</Button>}
              {quick.map((s) => (
                <Button key={s.reading} kind="secondary" onClick={() => onQuickReplay(s.scenario, s.reading)}>
                  Replay {s.reading === 'advanced' ? 'Part II' : 'Part I'} · {s.scenario}
                </Button>
              ))}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Kpi label="Open incidents" value={String(open.length)} sub={`${sev1} SEV-1 · ${services.length - open.length} resolved`} tone={sev1 ? 'bad' : 'good'} />
            <Kpi label="Worst burn" value={worst ? `${num(worst.burn_rate, 1)}×` : '0×'} sub={worst ? `${worst.service} · page at 14.4×` : 'within budget'} tone={worst && worst.burn_rate >= 14.4 ? 'bad' : worst && worst.burn_rate >= 1 ? 'warn' : 'good'} />
            <Kpi label="Guards at work" value={String(p?.actions.refused ?? 0)} sub={`refused · ${p?.actions.executed ?? 0} executed · ${p?.actions.replayed ?? 0} replayed`} tone="warn" />
            <Kpi label="API p95" value={p?.traffic.latency_ms.p95 != null ? `${num(p.traffic.latency_ms.p95, 0)} ms` : '–'} sub={p ? `${num(p.traffic.requests_per_s, 1)} req/s · p99 ${num(p.traffic.latency_ms.p99 ?? undefined, 0)} ms · ${p.traffic.instance}` : ''} tone="good" title={p?.traffic.method} />
          </div>
        </div>
      </section>

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
        {/* Per-service SLO board */}
        <section className="rounded-xl border border-[#1d3225] bg-[#0f1d15]">
          <header className="flex flex-wrap items-end justify-between gap-2 border-b border-[#1b2e22] px-5 py-3.5">
            <div>
              <h2 className="text-sm font-semibold text-[#eef5f0]">User-visible SLO by service</h2>
              <p className="mt-0.5 text-xs text-[#82a18d]">Objective 99.9% at the edge · a tier pages only when its short and long windows both cross the line</p>
            </div>
            <Legend />
          </header>
          {services.length === 0 ? (
            <div className="flex items-center gap-3 p-6 text-sm text-[#9ec0aa]">
              <BudIndicator state="open" className="h-7 w-7" /> Every service is inside its budget.
            </div>
          ) : (
            <div className="divide-y divide-[#16261d]">
              {services.map((s) => <ServiceLine key={s.incident} s={s} onOpen={onOpen} />)}
            </div>
          )}
        </section>

        <div className="space-y-5">
          <Engines status={status} />
          {/* Resilience: fail-closed mode, telemetry failover, worker */}
          <section className="rounded-xl border border-[#1d3225] bg-[#0f1d15] p-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#eef5f0]">Resilience</h2>
              <span className={`rounded-full px-2.5 py-0.5 font-mono text-[11px] font-semibold ring-1 ${p?.mode === 'read-only' ? 'bg-[#dc5252]/15 text-[#f48787] ring-[#dc5252]/40' : 'bg-[#38b86d]/12 text-[#74e5a2] ring-[#38b86d]/35'}`}>
                {p?.mode ?? '…'}
              </span>
            </div>
            <p className="mt-1 text-xs text-[#82a18d]">Fault injection: take a telemetry path down and watch TWOLEAF fail over, then fail closed.</p>
            <div className="mt-3 space-y-2">
              {Object.entries(p?.telemetry_paths ?? {}).map(([path, state]) => (
                <div key={path} className="flex items-center justify-between gap-2 rounded-lg bg-[#0b1610] px-3 py-2 ring-1 ring-[#1b2e22]">
                  <div className="flex items-center gap-2 text-xs">
                    <span className={`h-2.5 w-2.5 rounded-full ${state === 'up' ? 'bg-[#38b86d]' : 'animate-pulse bg-[#dc5252]'}`} />
                    <span className="font-medium text-[#eef5f0]">{path === 'database' ? 'Database copy' : 'File copy'}</span>
                    <span className="text-[#82a18d]">{path === 'database' ? 'preferred' : 'backup'}</span>
                  </div>
                  <Button size="sm" kind={state === 'up' ? 'ghost' : 'amber'} disabled={!canChaos || busy}
                    title={canChaos ? undefined : `Requires ${rolesFor('kill_switch')}`} onClick={() => toggleTelemetry(path)}>
                    {state === 'up' ? 'Take down' : 'Restore'}
                  </Button>
                </div>
              ))}
            </div>
            <dl className="mt-3 grid grid-cols-3 gap-2 text-center text-[11px] text-[#82a18d]">
              <div className="rounded-lg bg-[#0b1610] py-2 ring-1 ring-[#1b2e22]"><dt>worker</dt><dd className="font-mono text-sm text-[#eef5f0]">{p?.worker_heartbeat_age_s != null ? `${num(p.worker_heartbeat_age_s, 1)}s` : '–'}</dd></div>
              <div className="rounded-lg bg-[#0b1610] py-2 ring-1 ring-[#1b2e22]"><dt>queue</dt><dd className="font-mono text-sm text-[#eef5f0]">{p?.queue.depth ?? '–'}</dd></div>
              <div className="rounded-lg bg-[#0b1610] py-2 ring-1 ring-[#1b2e22]"><dt>failed jobs</dt><dd className="font-mono text-sm text-[#eef5f0]">{p?.queue.failed ?? '–'}</dd></div>
            </dl>
          </section>
          <Alerts data={alerts} onOpen={onOpen} />
        </div>
      </div>
    </div>
  )
}

function Kpi({ label, value, sub, tone, title }: { label: string; value: string; sub: string; tone: 'good' | 'warn' | 'bad'; title?: string }) {
  const c = tone === 'bad' ? 'text-[#f48787]' : tone === 'warn' ? 'text-[#f2be6b]' : 'text-[#74e5a2]'
  return (
    <div className="rounded-xl bg-[#0a140e]/80 p-4 ring-1 ring-[#1d3225]" title={title}>
      <div className="text-xs text-[#82a18d]">{label}</div>
      <div className={`mt-1 whitespace-nowrap font-mono text-[30px] font-semibold leading-none tabular-nums ${c}`}>{value}</div>
      <div className="mt-2 text-[11px] leading-snug text-[#9ec0aa]">{sub}</div>
    </div>
  )
}

function Legend() {
  return (
    <div className="flex items-center gap-3 text-[11px] text-[#82a18d]">
      <span className="flex items-center gap-1"><i className="inline-block h-2 w-3 rounded-sm bg-[#4fa36d]" />short window</span>
      <span className="flex items-center gap-1"><i className="inline-block h-2 w-3 rounded-sm bg-[#2c5a3e]" />long window</span>
      <span className="flex items-center gap-1"><i className="inline-block h-2 w-0.5 bg-[#f2be6b]" />page line</span>
    </div>
  )
}

function ServiceLine({ s, onOpen }: { s: ServiceRow; onOpen: (id: string) => void }) {
  const left = s.budget_remaining_fraction ?? 1
  const excluded = Object.entries(s.excluded_by_rule).filter(([, n]) => n > 0)
  return (
    <button type="button" onClick={() => onOpen(s.incident)}
      className="grid w-full gap-4 px-5 py-4 text-left transition-colors hover:bg-[#122219] md:grid-cols-[minmax(0,1.1fr)_120px_minmax(0,1.4fr)_64px]">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <SeverityBadge level={s.severity} />
          <StateBadge state={s.state} />
        </div>
        <div className="mt-2 truncate font-mono text-[15px] font-semibold text-[#eef5f0]">{s.service}</div>
        <div className="mt-0.5 font-mono text-[11px] text-[#82a18d]">{s.incident} · {num(s.requests_per_min, 0)} req/min</div>
        {excluded.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1">
            {excluded.map(([rule, n]) => (
              <span key={rule} className="rounded bg-[#14251b] px-1.5 py-0.5 font-mono text-[10px] text-[#9ec0aa] ring-1 ring-[#264030]" title="removed from the indicator by this rule">
                −{n.toLocaleString()} {rule}
              </span>
            ))}
          </div>
        )}
      </div>
      <div>
        <div className="text-[11px] text-[#82a18d]">users failing</div>
        <div className={`font-mono text-xl font-semibold tabular-nums ${burnTone(s.burn_rate)}`}>{rateText(s.user_visible_error_rate)}</div>
        <div className={`font-mono text-sm tabular-nums ${burnTone(s.burn_rate)}`}>{num(s.burn_rate, 1)}× burn</div>
      </div>
      <div className="grid grid-cols-4 gap-2">
        {s.burn_windows.map((w) => <TierGauge key={w.tier} w={w} />)}
      </div>
      <div className="flex flex-col items-center justify-center" title="30-day error budget left">
        <Ring frac={left} />
        <div className="mt-1 text-[10px] text-[#82a18d]">budget left</div>
      </div>
    </button>
  )
}

function TierGauge({ w }: { w: BurnWindow }) {
  // log scale so 0.1× and 600× both read: the page line sits at 60% of the track.
  const pos = (b: number) => Math.max(2, Math.min(100, 60 + 25 * Math.log10(Math.max(b, 0.01) / w.threshold)))
  return (
    <div className={`rounded-lg p-2 ring-1 ${w.fires ? 'bg-[#2a1212] ring-[#6e2d2d]' : 'bg-[#0b1610] ring-[#1b2e22]'}`}
      title={`Tier ${w.tier}: short ${minutes(w.short_min)} ${num(w.burn_short, 1)}×, long ${minutes(w.long_min)} ${num(w.burn_long, 1)}×, page at ${w.threshold}×`}>
      <div className="flex items-baseline justify-between text-[10px]">
        <span className={w.fires ? 'font-semibold text-[#f48787]' : 'text-[#9ec0aa]'}>T{w.tier}</span>
        <span className="font-mono text-[#6d8c78]">{minutes(w.short_min)}/{minutes(w.long_min)}</span>
      </div>
      {[w.burn_short, w.burn_long].map((b, i) => (
        <div key={i} className="relative mt-1.5 h-2 rounded-sm bg-[#16261d]">
          <div className={`h-2 rounded-sm ${b >= w.threshold ? 'bg-[#dc5252]' : i === 0 ? 'bg-[#4fa36d]' : 'bg-[#2c5a3e]'}`} style={{ width: `${pos(b)}%` }} />
          <div className="absolute inset-y-[-2px] left-[60%] w-0.5 bg-[#f2be6b]" />
        </div>
      ))}
      <div className={`mt-1.5 text-center text-[10px] font-semibold ${w.fires ? 'text-[#f48787]' : 'text-[#6d8c78]'}`}>{w.fires ? 'PAGE' : `${w.threshold}×`}</div>
    </div>
  )
}

function Ring({ frac }: { frac: number }) {
  const r = 20
  const c = 2 * Math.PI * r
  const f = Math.max(0, Math.min(1, frac))
  const color = f > 0.75 ? '#38b86d' : f > 0.25 ? '#e09b32' : '#dc5252'
  return (
    <svg viewBox="0 0 52 52" className="h-14 w-14" role="img" aria-label={`${(f * 100).toFixed(1)}% budget left`}>
      <circle cx="26" cy="26" r={r} fill="none" stroke="#16261d" strokeWidth="6" />
      <circle cx="26" cy="26" r={r} fill="none" stroke={color} strokeWidth="6" strokeLinecap="round"
        strokeDasharray={`${c * f} ${c}`} transform="rotate(-90 26 26)" />
      <text x="26" y="30" textAnchor="middle" fontSize="11" fontFamily="ui-monospace,monospace" fill="#eef5f0">{Math.round(f * 100)}%</text>
    </svg>
  )
}

function Engines({ status }: { status: SystemStatus | null }) {
  const ai = status?.ai
  return (
    <section className="rounded-xl border border-[#1d3225] bg-[#0f1d15] p-4">
      <h2 className="text-sm font-semibold text-[#eef5f0]">AI engines</h2>
      <p className="mt-1 text-xs text-[#82a18d]">The model only proposes. Each task falls to the next engine, then to rules, and says so.</p>
      <div className="mt-3 space-y-3">
        {LANES.map((lane) => {
          const last = ai?.last_used?.[lane.task]
          return (
            <div key={lane.task}>
              <div className="flex items-baseline justify-between text-xs">
                <span className="font-medium text-[#cfe3d6]">{lane.label}</span>
                {last && <span className="text-[11px] text-[#6d8c78]">{ago(last.at)}</span>}
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-1">
                {lane.chain.map((b, i) => {
                  const st = b === 'rules' ? 'closed' : ai?.backends?.[b]?.circuit ?? '…'
                  const off = ai?.disabled?.includes(b)
                  const used = last?.source === b
                  return (
                    <span key={b} className="flex items-center gap-1">
                      {i > 0 && <span className="text-[#4a6654]">›</span>}
                      <span title={`${ENGINE[b]?.where ?? b} · circuit ${st}${off ? ' · disabled' : ''}`}
                        className={`inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px] ring-1 ${used ? 'bg-[#1d3a28] font-semibold text-[#eef5f0] ring-[#44bd72]/60' : 'bg-[#0b1610] text-[#9ec0aa] ring-[#1b2e22]'}`}>
                        <span className={`h-1.5 w-1.5 rounded-full ${off ? 'bg-[#4a6654]' : st === 'open' ? 'bg-[#dc5252]' : st === 'half_open' ? 'bg-[#e09b32]' : 'bg-[#38b86d]'}`} />
                        {ENGINE[b]?.name ?? b}
                      </span>
                    </span>
                  )
                })}
              </div>
            </div>
          )
        })}
      </div>
    </section>
  )
}

function Alerts({ data, onOpen }: { data: { alerts: Alert[]; history: AlertEvent[] } | null; onOpen: (id: string) => void }) {
  const [openRule, setOpenRule] = useState<string | null>(null)
  const list = data?.alerts ?? []
  const hist = [...(data?.history ?? [])].reverse().slice(0, 6)
  return (
    <section className="rounded-xl border border-[#1d3225] bg-[#0f1d15] p-4">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-[#eef5f0]">Alerts</h2>
        <span className="font-mono text-[11px] text-[#82a18d]">{list.filter((a) => a.state === 'firing').length} firing · {list.filter((a) => a.state === 'pending').length} pending</span>
      </div>
      {list.length === 0 && <p className="mt-2 text-xs text-[#82a18d]">Nothing firing. SLO burn, worker stall and self-heal reverts are watched.</p>}
      <div className="mt-2 space-y-2">
        {list.map((a, i) => {
          const k = `${a.alert}:${a.incident ?? i}`
          return (
            <div key={k} className={`rounded-lg p-2.5 ring-1 ${a.state === 'firing' ? 'bg-[#2a1212] ring-[#6e2d2d]' : 'bg-[#1d180d] ring-[#523d1c]'}`}>
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="flex items-center gap-1.5 font-semibold text-[#eef5f0]"><AlertIcon className={`h-3.5 w-3.5 ${a.state === 'firing' ? 'text-[#f48787]' : 'text-[#f2be6b]'}`} />{a.alert}</span>
                <span className={`font-mono text-[10px] font-semibold uppercase ${a.state === 'firing' ? 'text-[#f48787]' : 'text-[#f2be6b]'}`}>
                  {a.state}{a.state === 'pending' && a.minutes_to_page != null ? ` · pages in ${num(a.minutes_to_page, 1)} min` : ''}
                </span>
              </div>
              <div className="mt-1 text-xs text-[#cfe3d6]">
                {a.summary}{a.incident && <> · <button type="button" className="font-mono underline decoration-dotted" onClick={() => onOpen(a.incident!)}>{a.incident}</button></>}
              </div>
              <button type="button" onClick={() => setOpenRule(openRule === k ? null : k)} className="mt-1 flex items-center gap-1 text-[11px] text-[#82a18d] hover:text-[#cfe3d6]">
                <ChevronIcon open={openRule === k} className="h-3 w-3" /> rule: condition, window, recovery
              </button>
              {openRule === k && (
                <dl className="mt-1 space-y-1 text-[11px] text-[#b9cfc0]">
                  <div><dt className="inline font-semibold">Condition: </dt><dd className="inline">{a.rule.condition}</dd></div>
                  <div><dt className="inline font-semibold">Window: </dt><dd className="inline">{a.rule.window}</dd></div>
                  <div><dt className="inline font-semibold">Recovery: </dt><dd className="inline">{a.rule.recovery}</dd></div>
                </dl>
              )}
            </div>
          )
        })}
      </div>
      {hist.length > 0 && (
        <ol className="mt-3 space-y-1 border-l border-[#1f3628] pl-3">
          {hist.map((e) => (
            <li key={e.seq} className="text-[11px] text-[#9ec0aa]">
              <span className={`mr-1.5 font-mono font-semibold ${e.kind === 'alert_cleared' ? 'text-[#74e5a2]' : e.kind === 'alert_fired' ? 'text-[#f48787]' : 'text-[#f2be6b]'}`}>
                {e.kind.replace('alert_', '')}
              </span>
              {e.data.alert} · {e.incident_id ?? ''} · {fmtShortTime(e.at)}
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}
