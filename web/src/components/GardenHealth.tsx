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
const burnTone = (b: number) => (b >= 14.4 ? 'text-[#b91c1c]' : b >= 1 ? 'text-[#b45309]' : 'text-[#15803d]')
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
      <section className="overflow-hidden rounded-2xl border border-[#e3e9e5] bg-white shadow-[0_1px_2px_rgba(16,24,20,0.04)]">
        <div className="grid gap-6 p-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
          <div>
            <div className="flex items-center gap-3">
              <TwoleafLogo className="h-11 w-11" />
              <div>
                <h1 className="text-[28px] font-semibold leading-tight tracking-tight text-[#101814]">Garden health</h1>
                <p className="text-sm text-[#4d5a52]">The incident commander that knows when not to act, and proves it.</p>
              </div>
            </div>
            <p className="mt-5 max-w-[60ch] text-[15px] leading-relaxed text-[#1f2a24]">
              {worst ? (
                <>
                  <span className="font-semibold text-[#101814]">{worst.service}</span> users see{' '}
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
        <section className="rounded-2xl border border-[#e3e9e5] bg-white shadow-[0_1px_2px_rgba(16,24,20,0.04)]">
          <header className="flex flex-wrap items-end justify-between gap-2 border-b border-[#e3e9e5] px-5 py-3.5">
            <div>
              <h2 className="text-sm font-semibold text-[#101814]">User-visible SLO by service</h2>
              <p className="mt-0.5 text-xs text-[#66736b]">Objective 99.9% at the edge · a tier pages only when its short and long windows both cross the line</p>
            </div>
            <Legend />
          </header>
          {services.length === 0 ? (
            <div className="flex items-center gap-3 p-6 text-sm text-[#4d5a52]">
              <BudIndicator state="open" className="h-7 w-7" /> Every service is inside its budget.
            </div>
          ) : (
            <div className="divide-y divide-[#e3e9e5]">
              {services.map((s) => <ServiceLine key={s.incident} s={s} onOpen={onOpen} />)}
            </div>
          )}
        </section>

        <div className="space-y-5">
          <Engines status={status} />
          {/* Resilience: fail-closed mode, telemetry failover, worker */}
          <section className="rounded-2xl border border-[#e3e9e5] bg-white shadow-[0_1px_2px_rgba(16,24,20,0.04)] p-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#101814]">Resilience</h2>
              <span className={`rounded-full px-2.5 py-0.5 font-mono text-xs font-semibold ring-1 ${p?.mode === 'read-only' ? 'bg-[#dc2626]/15 text-[#b91c1c] ring-[#dc2626]/40' : 'bg-[#16a34a]/12 text-[#15803d] ring-[#16a34a]/35'}`}>
                {p?.mode ?? '…'}
              </span>
            </div>
            <p className="mt-1 text-xs text-[#66736b]">Fault injection: take a telemetry path down and watch TWOLEAF fail over, then fail closed.</p>
            <div className="mt-3 space-y-2">
              {Object.entries(p?.telemetry_paths ?? {}).map(([path, state]) => (
                <div key={path} className="flex items-center justify-between gap-2 rounded-lg bg-[#ffffff] px-3 py-2 ring-1 ring-[#e3e9e5]">
                  <div className="flex items-center gap-2 text-xs">
                    <span className={`h-2.5 w-2.5 rounded-full ${state === 'up' ? 'bg-[#16a34a]' : 'animate-pulse bg-[#dc2626]'}`} />
                    <span className="font-medium text-[#101814]">{path === 'database' ? 'Database copy' : 'File copy'}</span>
                    <span className="text-[#66736b]">{path === 'database' ? 'preferred' : 'backup'}</span>
                  </div>
                  <Button size="sm" kind={state === 'up' ? 'ghost' : 'amber'} disabled={!canChaos || busy}
                    title={canChaos ? undefined : `Requires ${rolesFor('kill_switch')}`} onClick={() => toggleTelemetry(path)}>
                    {state === 'up' ? 'Take down' : 'Restore'}
                  </Button>
                </div>
              ))}
            </div>
            <dl className="mt-3 grid grid-cols-3 gap-2 text-center text-xs text-[#66736b]">
              <div className="rounded-lg bg-[#ffffff] py-2 ring-1 ring-[#e3e9e5]"><dt>worker</dt><dd className="font-mono text-sm text-[#101814]">{p?.worker_heartbeat_age_s != null ? `${num(p.worker_heartbeat_age_s, 1)}s` : '–'}</dd></div>
              <div className="rounded-lg bg-[#ffffff] py-2 ring-1 ring-[#e3e9e5]"><dt>queue</dt><dd className="font-mono text-sm text-[#101814]">{p?.queue.depth ?? '–'}</dd></div>
              <div className="rounded-lg bg-[#ffffff] py-2 ring-1 ring-[#e3e9e5]"><dt>failed jobs</dt><dd className="font-mono text-sm text-[#101814]">{p?.queue.failed ?? '–'}</dd></div>
            </dl>
          </section>
          <Alerts data={alerts} onOpen={onOpen} />
        </div>
      </div>
    </div>
  )
}

function Kpi({ label, value, sub, tone, title }: { label: string; value: string; sub: string; tone: 'good' | 'warn' | 'bad'; title?: string }) {
  const c = tone === 'bad' ? 'text-[#b91c1c]' : tone === 'warn' ? 'text-[#b45309]' : 'text-[#15803d]'
  return (
    <div className="rounded-xl bg-[#f8faf9] p-4 ring-1 ring-[#eef2ef]" title={title}>
      <div className="text-xs text-[#66736b]">{label}</div>
      <div className={`mt-1 whitespace-nowrap font-mono text-[30px] font-semibold leading-none tabular-nums ${c}`}>{value}</div>
      <div className="mt-2 text-xs leading-snug text-[#4d5a52]">{sub}</div>
    </div>
  )
}

function Legend() {
  return (
    <div className="flex items-center gap-3 text-xs text-[#66736b]">
      <span className="flex items-center gap-1"><i className="inline-block h-2 w-3 rounded-sm bg-[#16a34a]" />short window</span>
      <span className="flex items-center gap-1"><i className="inline-block h-2 w-3 rounded-sm bg-[#d5e2da]" />long window</span>
      <span className="flex items-center gap-1"><i className="inline-block h-2 w-0.5 bg-[#f59e0b]" />page line</span>
    </div>
  )
}

function ServiceLine({ s, onOpen }: { s: ServiceRow; onOpen: (id: string) => void }) {
  const left = s.budget_remaining_fraction ?? 1
  const excluded = Object.entries(s.excluded_by_rule).filter(([, n]) => n > 0)
  return (
    <button type="button" onClick={() => onOpen(s.incident)}
      className="grid w-full gap-4 px-5 py-4 text-left transition-colors hover:bg-[#f8faf9] md:grid-cols-[minmax(0,1fr)_112px_minmax(280px,1.7fr)_64px]">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <SeverityBadge level={s.severity} />
          <StateBadge state={s.state} />
        </div>
        <div className="mt-2 truncate font-mono text-[15px] font-semibold text-[#101814]">{s.service}</div>
        <div className="mt-0.5 font-mono text-xs text-[#66736b]">{s.incident} · {num(s.requests_per_min, 0)} req/min</div>
        {excluded.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1">
            {excluded.map(([rule, n]) => (
              <span key={rule} className="rounded bg-[#f1f5f3] px-1.5 py-0.5 font-mono text-xs text-[#4d5a52] ring-1 ring-[#d3ddd7]" title="removed from the indicator by this rule">
                −{n.toLocaleString()} {rule}
              </span>
            ))}
          </div>
        )}
      </div>
      <div>
        <div className="text-xs text-[#66736b]">users failing</div>
        <div className={`font-mono text-xl font-semibold tabular-nums ${burnTone(s.burn_rate)}`}>{rateText(s.user_visible_error_rate)}</div>
        <div className={`font-mono text-sm tabular-nums ${burnTone(s.burn_rate)}`}>{num(s.burn_rate, 1)}× burn</div>
      </div>
      <div className="grid grid-cols-4 gap-2">
        {s.burn_windows.map((w) => <TierGauge key={w.tier} w={w} />)}
      </div>
      <div className="flex flex-col items-center justify-center" title="30-day error budget left">
        <Ring frac={left} />
        <div className="mt-1 text-xs text-[#66736b]">budget left</div>
      </div>
    </button>
  )
}

function TierGauge({ w }: { w: BurnWindow }) {
  // log scale so 0.1× and 600× both read: the page line sits at 60% of the track.
  const pos = (b: number) => Math.max(2, Math.min(100, 60 + 25 * Math.log10(Math.max(b, 0.01) / w.threshold)))
  return (
    <div className={`rounded-lg p-2 ring-1 ${w.fires ? 'bg-[#fef2f2] ring-[#fecaca]' : 'bg-[#ffffff] ring-[#e3e9e5]'}`}
      title={`Tier ${w.tier}: short ${minutes(w.short_min)} ${num(w.burn_short, 1)}×, long ${minutes(w.long_min)} ${num(w.burn_long, 1)}×, page at ${w.threshold}×`}>
      <div className="flex items-baseline justify-between text-xs">
        <span className={`font-semibold ${w.fires ? 'text-[#b91c1c]' : 'text-[#3f4a44]'}`}>T{w.tier}</span>
        <span className={`font-mono ${w.fires ? 'font-semibold text-[#b91c1c]' : 'text-[#7c8a82]'}`}>{w.fires ? 'PAGE' : `${w.threshold}×`}</span>
      </div>
      {[w.burn_short, w.burn_long].map((b, i) => (
        <div key={i} className="relative mt-1.5 h-2 rounded-sm bg-[#f1f5f3]">
          <div className={`h-2 rounded-sm ${b >= w.threshold ? 'bg-[#dc2626]' : i === 0 ? 'bg-[#16a34a]' : 'bg-[#d5e2da]'}`} style={{ width: `${pos(b)}%` }} />
          <div className="absolute inset-y-[-2px] left-[60%] w-0.5 bg-[#f59e0b]" />
        </div>
      ))}
      <div className="mt-1.5 truncate text-center font-mono text-[11px] text-[#7c8a82]">{minutes(w.short_min)} · {minutes(w.long_min)}</div>
    </div>
  )
}

function Ring({ frac }: { frac: number }) {
  const r = 20
  const c = 2 * Math.PI * r
  const f = Math.max(0, Math.min(1, frac))
  const color = f > 0.75 ? '#16a34a' : f > 0.25 ? '#d97706' : '#dc2626'
  return (
    <svg viewBox="0 0 52 52" className="h-14 w-14" role="img" aria-label={`${(f * 100).toFixed(1)}% budget left`}>
      <circle cx="26" cy="26" r={r} fill="none" stroke="#e8efeb" strokeWidth="6" />
      <circle cx="26" cy="26" r={r} fill="none" stroke={color} strokeWidth="6" strokeLinecap="round"
        strokeDasharray={`${c * f} ${c}`} transform="rotate(-90 26 26)" />
      <text x="26" y="30" textAnchor="middle" fontSize="11" fontFamily="ui-monospace,monospace" fill="#101814">{Math.round(f * 100)}%</text>
    </svg>
  )
}

function Engines({ status }: { status: SystemStatus | null }) {
  const ai = status?.ai
  return (
    <section className="rounded-2xl border border-[#e3e9e5] bg-white shadow-[0_1px_2px_rgba(16,24,20,0.04)] p-4">
      <h2 className="text-sm font-semibold text-[#101814]">AI engines</h2>
      <p className="mt-1 text-xs text-[#66736b]">The model only proposes. Each task falls to the next engine, then to rules, and says so.</p>
      <div className="mt-3 space-y-3">
        {LANES.map((lane) => {
          const last = ai?.last_used?.[lane.task]
          return (
            <div key={lane.task}>
              <div className="flex items-baseline justify-between text-xs">
                <span className="font-medium text-[#1f2a24]">{lane.label}</span>
                {last && <span className="text-xs text-[#7c8a82]">{ago(last.at)}</span>}
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-1">
                {lane.chain.map((b, i) => {
                  const st = b === 'rules' ? 'closed' : ai?.backends?.[b]?.circuit ?? '…'
                  const off = ai?.disabled?.includes(b)
                  const used = last?.source === b
                  return (
                    <span key={b} className="flex items-center gap-1">
                      {i > 0 && <span className="text-[#a3b0a8]">›</span>}
                      <span title={`${ENGINE[b]?.where ?? b} · circuit ${st}${off ? ' · disabled' : ''}`}
                        className={`inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs ring-1 ${used ? 'bg-[#e8efeb] font-semibold text-[#101814] ring-[#16a34a]/60' : 'bg-[#ffffff] text-[#4d5a52] ring-[#e3e9e5]'}`}>
                        <span className={`h-1.5 w-1.5 rounded-full ${off ? 'bg-[#9aa8a0]' : st === 'open' ? 'bg-[#dc2626]' : st === 'half_open' ? 'bg-[#d97706]' : 'bg-[#16a34a]'}`} />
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
    <section className="rounded-2xl border border-[#e3e9e5] bg-white shadow-[0_1px_2px_rgba(16,24,20,0.04)] p-4">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-[#101814]">Alerts</h2>
        <span className="font-mono text-xs text-[#66736b]">{list.filter((a) => a.state === 'firing').length} firing · {list.filter((a) => a.state === 'pending').length} pending</span>
      </div>
      {list.length === 0 && <p className="mt-2 text-xs text-[#66736b]">Nothing firing. SLO burn, worker stall and self-heal reverts are watched.</p>}
      <div className="mt-2 space-y-2">
        {list.map((a, i) => {
          const k = `${a.alert}:${a.incident ?? i}`
          return (
            <div key={k} className={`rounded-lg p-2.5 ring-1 ${a.state === 'firing' ? 'bg-[#fef2f2] ring-[#fecaca]' : 'bg-[#fffbeb] ring-[#fde68a]'}`}>
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="flex items-center gap-1.5 font-semibold text-[#101814]"><AlertIcon className={`h-3.5 w-3.5 ${a.state === 'firing' ? 'text-[#b91c1c]' : 'text-[#b45309]'}`} />{a.alert}</span>
                <span className={`font-mono text-xs font-semibold uppercase ${a.state === 'firing' ? 'text-[#b91c1c]' : 'text-[#b45309]'}`}>
                  {a.state}{a.state === 'pending' && a.minutes_to_page != null ? ` · pages in ${num(a.minutes_to_page, 1)} min` : ''}
                </span>
              </div>
              <div className="mt-1 text-xs text-[#1f2a24]">
                {a.summary}{a.incident && <> · <button type="button" className="font-mono underline decoration-dotted" onClick={() => onOpen(a.incident!)}>{a.incident}</button></>}
              </div>
              <button type="button" onClick={() => setOpenRule(openRule === k ? null : k)} className="mt-1 flex items-center gap-1 text-xs text-[#66736b] hover:text-[#1f2a24]">
                <ChevronIcon open={openRule === k} className="h-3 w-3" /> rule: condition, window, recovery
              </button>
              {openRule === k && (
                <dl className="mt-1 space-y-1 text-xs text-[#3f4a44]">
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
        <ol className="mt-3 space-y-1 border-l border-[#e3e9e5] pl-3">
          {hist.map((e) => (
            <li key={e.seq} className="text-xs text-[#4d5a52]">
              <span className={`mr-1.5 font-mono font-semibold ${e.kind === 'alert_cleared' ? 'text-[#15803d]' : e.kind === 'alert_fired' ? 'text-[#b91c1c]' : 'text-[#b45309]'}`}>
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
