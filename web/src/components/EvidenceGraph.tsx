import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { IncidentDetail } from '../types'
import { COLUMNS, evidenceGraph, pathThrough, type GraphNode, type Tone } from '../evidence-graph'
import { CopyButton } from '../ui'
import { XIcon } from '../Icons'

const TONE: Record<Tone, string> = {
  bad: 'border-clay-200 bg-clay-50 text-ink',
  good: 'border-leaf-200 bg-leaf-50 text-ink',
  pending: 'border-dashed border-line-strong bg-white text-muted',
  ruled: 'border-dashed border-line-strong bg-wash text-muted',
  plain: 'border-line bg-white text-ink',
}
const DOT: Record<Tone, string> = {
  bad: 'bg-clay-500', good: 'bg-leaf-500', pending: 'bg-line-strong', ruled: 'bg-line-strong', plain: 'bg-mist-600',
}

type Path = { key: string; d: string; from: string; to: string }

/** The chain of proof as a graph: hover or focus a node to light its path, click it to open the stored record. */
export function EvidenceGraph({ inc }: { inc: IncidentDetail }) {
  const g = useMemo(() => evidenceGraph(inc), [inc])
  const wrap = useRef<HTMLDivElement>(null)
  const [paths, setPaths] = useState<Path[]>([])
  const [hover, setHover] = useState<string | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const [shown, setShown] = useState(false)

  useEffect(() => {
    const t = requestAnimationFrame(() => setShown(true))
    return () => cancelAnimationFrame(t)
  }, [])

  // links are drawn from where the nodes really are, so they follow any layout (eight columns or one)
  useLayoutEffect(() => {
    const el = wrap.current
    if (!el) return
    const draw = () => {
      const box = el.getBoundingClientRect()
      const rect = (id: string) => el.querySelector(`[data-node="${CSS.escape(id)}"]`)?.getBoundingClientRect()
      setPaths(
        g.edges.flatMap((e) => {
          const a = rect(e.from)
          const b = rect(e.to)
          if (!a || !b) return []
          let d: string
          if (b.left >= a.right - 2) {
            const [x1, y1, x2, y2] = [a.right - box.left, a.top + a.height / 2 - box.top, b.left - box.left, b.top + b.height / 2 - box.top]
            const mx = (x1 + x2) / 2
            d = `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`
          } else {
            const [x1, y1, x2, y2] = [a.left + a.width / 2 - box.left, a.bottom - box.top, b.left + b.width / 2 - box.left, b.top - box.top]
            const my = (y1 + y2) / 2
            d = `M${x1},${y1} C${x1},${my} ${x2},${my} ${x2},${y2}`
          }
          return [{ key: `${e.from}>${e.to}`, d, from: e.from, to: e.to }]
        }),
      )
    }
    draw()
    const ro = new ResizeObserver(draw)
    ro.observe(el)
    return () => ro.disconnect()
  }, [g])

  const focus = hover ?? open
  const lit = focus ? pathThrough(focus, g.edges) : null
  const byId = new Map(g.nodes.map((n) => [n.id, n]))
  const selected = open ? byId.get(open) : undefined
  const cause = g.nodes.find((n) => n.col === 3 && n.tone !== 'ruled')
  const count = (col: number) => g.nodes.filter((n) => n.col === col).length
  const ruled = g.nodes.filter((n) => n.tone === 'ruled').length
  const leads = [
    count(1) && `${count(1)} log line${count(1) > 1 ? 's' : ''}`,
    count(2) && `${count(2)} trace span${count(2) > 1 ? 's' : ''}`,
  ].filter(Boolean)

  return (
    <section className="rounded-2xl border border-line bg-white px-5 py-4 shadow-card" aria-label="Evidence graph">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold text-ink">Evidence graph</h2>
        <span className="text-xs text-muted">tap or hover a node: its path lights up and its stored record opens</span>
      </div>
      <p className="mt-1.5 text-sm text-body">
        {cause ? (
          <>
            <strong className="font-semibold text-ink">{cause.title}</strong> is the cause
            {leads.length ? `: ${leads.join(' and ')} lead to it` : ''}.
            {ruled > 0 && ` ${ruled} other change${ruled > 1 ? 's' : ''} ruled out.`}
          </>
        ) : (
          'No change is attributed yet: this is the evidence collected so far.'
        )}
      </p>

      <div ref={wrap} className="relative mt-4" onMouseLeave={() => setHover(null)}>
        <svg className="pointer-events-none absolute inset-0 h-full w-full overflow-visible" aria-hidden="true">
          <style>{'@keyframes eg-flow{to{stroke-dashoffset:-16}}'}</style>
          {paths.map((p, i) => {
            const on = !!lit && lit.has(p.from) && lit.has(p.to)
            const good = byId.get(p.to)?.tone === 'good'
            const pending = byId.get(p.to)?.tone === 'pending'
            return (
              <path
                key={p.key}
                d={p.d}
                fill="none"
                strokeWidth={on ? 2 : 1.5}
                strokeLinecap="round"
                strokeDasharray={pending ? '3 5' : on ? '6 4' : undefined}
                className={`transition-[opacity,color] duration-500 ${
                  on ? (good ? 'text-leaf-500' : 'text-clay-500') : good ? 'text-leaf-200' : 'text-line-strong'
                } ${lit && !on ? 'opacity-25' : ''} ${shown ? '' : 'opacity-0'}`}
                stroke="currentColor"
                style={{
                  transitionDelay: shown && !lit ? `${300 + i * 40}ms` : '0ms',
                  animation: on && !pending ? 'eg-flow 0.9s linear infinite' : undefined,
                }}
              />
            )
          })}
        </svg>

        <div className="relative grid gap-y-6 lg:grid-cols-[1fr_1.1fr_1.15fr_1.15fr_1.35fr_1fr_1fr_1fr] lg:gap-x-3">
          {COLUMNS.map((label, col) => {
            const here = g.nodes.filter((n) => n.col === col)
            return (
              <div key={label} className="min-w-0">
                <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-muted">{label}</p>
                <div className="flex flex-wrap gap-2 lg:flex-col lg:gap-3">
                  {here.length ? (
                    here.map((n) => (
                      <NodeButton
                        key={n.id}
                        n={n}
                        delay={col * 70}
                        shown={shown}
                        dim={!!lit && !lit.has(n.id)}
                        active={open === n.id}
                        onHover={setHover}
                        onOpen={() => setOpen((o) => (o === n.id ? null : n.id))}
                      />
                    ))
                  ) : (
                    <span className="text-xs text-muted">—</span>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      </div>

      {selected && <NodeDetail key={selected.id} n={selected} onClose={() => setOpen(null)} />}

      <div className="mt-4 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted">
        <Legend tone="bad" label="failing evidence and the cause" />
        <Legend tone="good" label="the fix and its proof" />
        <Legend tone="ruled" label="ruled out (dashed)" />
        <Legend tone="pending" label="not happened yet" />
      </div>
    </section>
  )
}

function NodeButton({ n, delay, shown, dim, active, onHover, onOpen }: {
  n: GraphNode; delay: number; shown: boolean; dim: boolean; active: boolean
  onHover: (id: string | null) => void; onOpen: () => void
}) {
  return (
    <button
      type="button"
      data-node={n.id}
      aria-pressed={active}
      aria-label={`${n.title}${n.sub ? `, ${n.sub}` : ''}. Open the stored record.`}
      onClick={onOpen}
      onMouseEnter={() => onHover(n.id)}
      onFocus={() => onHover(n.id)}
      onBlur={() => onHover(null)}
      style={{ transitionDelay: shown ? `${delay}ms` : '0ms' }}
      className={`relative w-[calc(50%-0.25rem)] min-w-0 cursor-pointer rounded-xl border px-2 py-2 text-left shadow-sm transition-[opacity,box-shadow] duration-500 hover:shadow-md focus-visible:outline-2 focus-visible:outline-mist-600 sm:w-44 lg:w-full ${
        TONE[n.tone]
      } ${active ? 'ring-2 ring-mist-600 ring-offset-1' : ''} ${!shown ? 'opacity-0' : dim ? 'opacity-35' : 'opacity-100'}`}
    >
      <span className="flex items-start gap-1.5">
        <span className={`mt-1 h-2 w-2 shrink-0 rounded-full ${DOT[n.tone]} ${n.tone === 'bad' && !dim ? 'animate-pulse' : ''}`} />
        <span className="min-w-0 break-words text-xs font-semibold leading-snug lg:text-[11.5px]">{n.title}</span>
      </span>
      {n.sub && <span className="mt-0.5 line-clamp-2 break-words pl-3.5 text-[11px] leading-snug text-soft">{n.sub}</span>}
    </button>
  )
}

function NodeDetail({ n, onClose }: { n: GraphNode; onClose: () => void }) {
  const raw = JSON.stringify(n.data, null, 2)
  return (
    <div className="animate-rise-in mt-4 rounded-xl border border-line bg-wash/60 p-3.5" role="region" aria-label={`Stored record: ${n.title}`}>
      <div className="flex items-start gap-2">
        <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${DOT[n.tone]}`} />
        <div className="min-w-0 flex-1">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-muted">
            {COLUMNS[n.col]}
            {n.tone === 'ruled' ? ' · ruled out' : ''}
          </p>
          <p className="text-sm font-semibold text-ink">{n.title}</p>
          {n.why && <p className="mt-1 text-sm text-body">{n.why}</p>}
        </div>
        <CopyButton text={raw} label="Copy JSON" />
        <button
          type="button"
          onClick={onClose}
          aria-label="Close the record"
          className="grid h-7 w-7 shrink-0 place-items-center rounded-lg text-soft hover:bg-white hover:text-ink"
        >
          <XIcon className="h-3.5 w-3.5" />
        </button>
      </div>
      <pre className="mt-3 max-h-72 overflow-auto rounded-lg bg-white p-3 font-mono text-[11px] leading-relaxed text-body ring-1 ring-line">
        {raw}
      </pre>
    </div>
  )
}

function Legend({ tone, label }: { tone: Tone; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className={`h-2 w-2 rounded-full ${DOT[tone]}`} />
      {label}
    </span>
  )
}
