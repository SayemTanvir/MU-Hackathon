import { useCallback, useEffect, useRef, useState } from 'react'
import { api, loadOperator, num, onApi, saveOperator, type ApiResult, type Operator } from './api'
import Incident from './Incident'
import { Btn, Logo, Sev, StatePill } from './ui'

type Summary = { id: string; title: string; state: string; severity: string; scenario_key: string;
  indicator: { rate: number; burn_rate: number }; cause: string | null; confidence: string; autonomy: string }
type Scenario = { scenario: string; reading: string; file: string }

const ROLES = ['sre-oncall', 'service-owner', 'viewer', 'automation']
const LEVELS = ['L0', 'L1', 'L2', 'L3']
const LEVEL_HELP: Record<string, string> = { L0: 'observe only', L1: 'suggest', L2: 'act with approval',
  L3: 'act within guardrails' }

export default function App() {
  const [op, setOp] = useState<Operator>(loadOperator)
  const [incidents, setIncidents] = useState<Summary[]>([])
  const [selected, setSelected] = useState<string | null>(() => location.hash.slice(1) || null)
  const [status, setStatus] = useState<any>(null)
  const [ready, setReady] = useState<{ ok: boolean; instance: string | null; problems: string[] }>({ ok: false,
    instance: null, problems: [] })
  const [scenarios, setScenarios] = useState<Scenario[]>([])
  const [reading, setReading] = useState('corrected')
  const [fault, setFault] = useState(false)
  const [log, setLog] = useState<ApiResult[]>([])
  const [served, setServed] = useState<Record<string, number>>({})
  const tick = useRef(0)

  useEffect(() => onApi((r) => setLog((l) => [r, ...l].slice(0, 40))), [])
  useEffect(() => saveOperator(op), [op])
  useEffect(() => {
    api('/scenarios', 'GET', undefined, true).then((r) => r.ok && setScenarios((r.body as any).scenarios))
  }, [])

  const refresh = useCallback(async () => {
    tick.current++
    const [inc, st, rz] = await Promise.all([api('/incidents', 'GET', undefined, true), api('/status', 'GET', undefined, true),
      api('/readyz', 'GET', undefined, true)])
    if (inc.ok) setIncidents((inc.body as any).incidents)
    if (st.ok) setStatus(st.body)
    setReady({ ok: rz.ok, instance: rz.instance, problems: (rz.body as any)?.problems ?? ['API unreachable'] })
    for (const r of [inc, st, rz]) if (r.instance) setServed((s) => ({ ...s, [r.instance!]: (s[r.instance!] ?? 0) + 1 }))
  }, [])
  useEffect(() => {
    refresh()
    const t = setInterval(refresh, 2000)
    return () => clearInterval(t)
  }, [refresh])
  useEffect(() => {
    if (selected) location.hash = selected
  }, [selected])

  const replay = async (s: string) => {
    await api(`/replay/${s}?reading=${reading}${fault ? '&agent=fault' : ''}`, 'POST')
    setTimeout(refresh, 600)
  }
  const setAutonomy = (level: string) => api('/autonomy', 'POST', { ...op, level })
  const kill = (on: boolean) => api('/killswitch', 'POST', { ...op, on })
  const ids = [...new Set(scenarios.filter((s) => s.reading === reading).map((s) => s.scenario))]

  return (
    <div className="flex h-full flex-col">
      {/* top bar */}
      <header className="flex flex-wrap items-center gap-x-5 gap-y-2 border-b border-[#1d2a21] bg-[#0d130f] px-4 py-2">
        <div className="flex items-center gap-2">
          <Logo />
          <div>
            <div className="text-sm font-bold tracking-[0.2em] text-[#e6f4ea]">TWOLEAF</div>
            <div className="text-[10px] text-[#6f8a77]">pick only what is ready, leave the rest</div>
          </div>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <span className={`h-2 w-2 rounded-full ${ready.ok ? 'bg-emerald-400' : 'bg-red-500 animate-pulse'}`} />
          <span className="text-[#9db8a5]">{ready.ok ? 'ready' : `not ready: ${ready.problems.join('; ')}`}</span>
          <span className="text-[#5d7865]">served by</span>
          <span className="font-mono text-[#cfe6d6]">{ready.instance ?? '–'}</span>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-3 text-xs">
          <label className="flex items-center gap-1.5 text-[#86a390]">
            operator
            <input value={op.actor} onChange={(e) => setOp({ ...op, actor: e.target.value })}
              className="w-48 rounded bg-[#141e17] px-2 py-1 font-mono text-[#dceee2] ring-1 ring-[#2a3a2f]" />
            <select value={op.role} onChange={(e) => setOp({ ...op, role: e.target.value })}
              className="rounded bg-[#141e17] px-1.5 py-1 text-[#dceee2] ring-1 ring-[#2a3a2f]">
              {ROLES.map((r) => <option key={r}>{r}</option>)}
            </select>
          </label>
          <label className="flex items-center gap-1.5 text-[#86a390]" title="Platform default; an incident can override it">
            autonomy
            <select value={status?.autonomy ?? 'L2'} onChange={(e) => setAutonomy(e.target.value)}
              className="rounded bg-[#141e17] px-1.5 py-1 text-[#dceee2] ring-1 ring-[#2a3a2f]">
              {LEVELS.map((l) => <option key={l} value={l}>{l} · {LEVEL_HELP[l]}</option>)}
            </select>
          </label>
          {status?.kill_switch
            ? <Btn kind="primary" onClick={() => kill(false)}>Kill switch ON · release</Btn>
            : <Btn kind="danger" onClick={() => kill(true)}>Kill switch</Btn>}
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        {/* sidebar */}
        <aside className="flex w-72 shrink-0 flex-col border-r border-[#1d2a21] bg-[#0d130f]">
          <div className="border-b border-[#1d2a21] p-3">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#8fb39a]">Replay telemetry</span>
              <select value={reading} onChange={(e) => setReading(e.target.value)}
                className="rounded bg-[#141e17] px-1.5 py-0.5 text-xs text-[#dceee2] ring-1 ring-[#2a3a2f]">
                <option value="corrected">corrected</option>
                <option value="part1">part1</option>
                <option value="variants">variants</option>
              </select>
            </div>
            <div className="grid grid-cols-4 gap-1.5">
              {ids.map((s) => (
                <button key={s} type="button" onClick={() => replay(s)}
                  className="rounded bg-[#16211a] py-1.5 font-mono text-sm text-[#cfe6d6] ring-1 ring-[#2a3a2f] hover:bg-[#1f3026]">
                  {s}
                </button>
              ))}
            </div>
            <label className="mt-2 flex items-center gap-2 text-xs text-[#86a390]">
              <input type="checkbox" checked={fault} onChange={(e) => setFault(e.target.checked)} />
              use the LLM fault adapter (scenario R)
            </label>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {incidents.length === 0 && (
              <p className="p-4 text-xs text-[#6f8a77]">No incidents yet. Replay a scenario above; the worker analyses it
                in the background.</p>
            )}
            {[...incidents].reverse().map((i) => (
              <button key={i.id} type="button" onClick={() => setSelected(i.id)}
                className={`block w-full border-b border-[#16211a] px-3 py-2.5 text-left hover:bg-[#121b15] ${selected === i.id ? 'bg-[#15211a]' : ''}`}>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs text-[#9fc2aa]">{i.id} · {i.scenario_key}</span>
                  <Sev level={i.severity} />
                </div>
                <div className="mt-1 truncate text-sm text-[#e2efe6]">{i.title}</div>
                <div className="mt-1 flex items-center justify-between gap-2">
                  <StatePill state={i.state} />
                  <span className="font-mono text-[11px] text-[#7d9686]">burn {num(i.indicator.burn_rate)}x</span>
                </div>
              </button>
            ))}
          </div>
          <SystemPanel status={status} served={served} />
        </aside>

        {/* main */}
        <main className="min-w-0 flex-1 overflow-y-auto">
          {selected ? <Incident id={selected} op={op} /> : <Welcome />}
        </main>

        {/* API console */}
        <aside className="hidden w-80 shrink-0 flex-col border-l border-[#1d2a21] bg-[#0d130f] xl:flex">
          <div className="border-b border-[#1d2a21] px-3 py-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-[#8fb39a]">
            API responses
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {log.map((r, n) => (
              <div key={n} className="border-b border-[#16211a] px-3 py-2">
                <div className="flex items-center gap-2 font-mono text-[11px]">
                  <span className={r.ok ? 'text-emerald-300' : 'text-red-300'}>{r.status || 'ERR'}</span>
                  <span className="text-[#9fc2aa]">{r.method}</span>
                  <span className="truncate text-[#cfe6d6]">{r.path}</span>
                </div>
                {!r.ok && r.body != null && (
                  <div className="mt-1 text-xs">
                    <div className="font-mono font-semibold text-red-200">{(r.body as any).error}</div>
                    <div className="text-[#d7c4c4]">{(r.body as any).message}</div>
                  </div>
                )}
                <div className="mt-0.5 font-mono text-[10px] text-[#5d7865]">{r.at} · {r.instance ?? 'no instance'}</div>
              </div>
            ))}
          </div>
        </aside>
      </div>
    </div>
  )
}

function SystemPanel({ status, served }: { status: any; served: Record<string, number> }) {
  if (!status) return null
  const ai = status.ai
  return (
    <div className="border-t border-[#1d2a21] p-3 text-[11px] text-[#86a390]">
      <div className="mb-1 font-semibold uppercase tracking-[0.14em] text-[#8fb39a]">System</div>
      <div>queue {status.queue.depth} · oldest {status.queue.oldest_age_seconds}s · failed {status.queue.failed}</div>
      <div>worker heartbeat {status.heartbeats.worker ?? '–'}s ago</div>
      <div className="mt-1.5 font-semibold text-[#8fb39a]">AI backends</div>
      {Object.entries(ai.backends).map(([n, b]: [string, any]) => (
        <div key={n} className="flex justify-between">
          <span>{n}{ai.disabled.includes(n) ? ' (off)' : ''}</span>
          <span className={b.circuit === 'open' ? 'text-red-300' : 'text-emerald-300'}>{b.circuit}</span>
        </div>
      ))}
      <div className="mt-1">last: {Object.entries(ai.last_used).map(([t, v]: [string, any]) => `${t}→${v.source}`).join(' · ')}</div>
      <div className="mt-1.5 font-semibold text-[#8fb39a]">Load balancer spread</div>
      {Object.entries(served).map(([i, n]) => <div key={i} className="font-mono">{i}: {n}</div>)}
    </div>
  )
}

function Welcome() {
  return (
    <div className="mx-auto max-w-2xl p-10 text-[#b9d0c0]">
      <h1 className="text-2xl font-semibold text-[#e6f4ea]">Incident Command</h1>
      <p className="mt-3 leading-relaxed">TWOLEAF reads mesh telemetry, measures what users actually feel (the SLI with its
        exclusions), finds the change that broke it, plans the least invasive fix and lets a chain of code guards decide
        whether that fix may run. The model only proposes.</p>
      <ol className="mt-5 list-decimal space-y-1.5 pl-5 text-sm">
        <li>Pick a scenario on the left (A–H). The worker stores the telemetry and analyses it.</li>
        <li>Open the incident: indicator, burn ladder, cause with evidence, the plan and each guard's verdict.</li>
        <li>Approve, execute (try replaying the same idempotency key), verify, then close.</li>
      </ol>
    </div>
  )
}
