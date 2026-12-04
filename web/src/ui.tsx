import type { ReactNode } from 'react'

export function Card({ title, right, children, tone }: { title: ReactNode; right?: ReactNode; children: ReactNode;
  tone?: 'warn' | 'bad' | 'good' }) {
  const border = tone === 'bad' ? 'border-red-900/70' : tone === 'warn' ? 'border-amber-800/60'
    : tone === 'good' ? 'border-emerald-800/60' : 'border-[#1d2a21]'
  return (
    <section className={`rounded-lg border ${border} bg-[#101712]`}>
      <header className="flex items-center justify-between gap-3 border-b border-[#1d2a21] px-4 py-2.5">
        <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#8fb39a]">{title}</h3>
        {right}
      </header>
      <div className="p-4">{children}</div>
    </section>
  )
}

const SEV: Record<string, string> = {
  'SEV-1': 'bg-red-600/20 text-red-300 ring-red-500/40',
  'SEV-2': 'bg-amber-500/15 text-amber-300 ring-amber-500/40',
  'SEV-3': 'bg-sky-500/15 text-sky-300 ring-sky-500/40',
}
export const Sev = ({ level }: { level: string }) => (
  <span className={`rounded px-1.5 py-0.5 font-mono text-[11px] font-semibold ring-1 ${SEV[level] ?? 'bg-zinc-700/30 text-zinc-300 ring-zinc-600'}`}>
    {level}
  </span>
)

const STATE: Record<string, string> = {
  RESOLVED: 'text-emerald-300 bg-emerald-500/10 ring-emerald-500/30',
  ESCALATED: 'text-red-300 bg-red-500/10 ring-red-500/30',
  AWAITING_APPROVAL: 'text-amber-300 bg-amber-500/10 ring-amber-500/30',
  NEEDS_REVIEW: 'text-amber-300 bg-amber-500/10 ring-amber-500/30',
  EXECUTING: 'text-sky-300 bg-sky-500/10 ring-sky-500/30',
  VERIFYING: 'text-sky-300 bg-sky-500/10 ring-sky-500/30',
}
export const StatePill = ({ state }: { state: string }) => (
  <span className={`rounded-full px-2 py-0.5 font-mono text-[11px] ring-1 ${STATE[state] ?? 'text-[#b9d3c0] bg-[#1a261e] ring-[#2a3a2f]'}`}>
    {state}
  </span>
)

export const Verdict = ({ v }: { v: string }) => {
  const c = v === 'pass' ? 'text-emerald-300 bg-emerald-500/10' : v === 'hold' ? 'text-amber-300 bg-amber-500/10'
    : 'text-red-300 bg-red-500/10'
  return <span className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase ${c}`}>{v}</span>
}

export const Conf = ({ c }: { c: string }) => {
  const m: Record<string, string> = { high: 'text-emerald-300', medium: 'text-amber-300', low: 'text-orange-300',
    insufficient: 'text-red-300' }
  return <span className={`font-mono text-xs font-semibold uppercase ${m[c] ?? 'text-zinc-300'}`}>{c}</span>
}

export const Src = ({ s }: { s?: string | null }) => {
  if (!s) return null
  const m: Record<string, string> = { twoleaf_lm: 'TWOLEAF-LM · vLLM', claude: 'Claude API', base_lm: 'Qwen base',
    ollama: 'Ollama (local)', rules: 'rules' }
  const c = s === 'twoleaf_lm' ? 'bg-emerald-500/15 text-emerald-200 ring-emerald-500/40'
    : s === 'claude' ? 'bg-violet-500/15 text-violet-200 ring-violet-500/40'
      : s.startsWith('fault') ? 'bg-red-500/15 text-red-200 ring-red-500/40'
        : 'bg-zinc-600/20 text-zinc-300 ring-zinc-500/40'
  return <span className={`whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] ring-1 ${c}`}>{m[s] ?? s}</span>
}

export const KV = ({ k, children }: { k: string; children: ReactNode }) => (
  <div className="flex gap-3 py-1 text-sm">
    <dt className="w-32 shrink-0 text-[#7d9686]">{k}</dt>
    <dd className="min-w-0 break-words text-[#dbe7df]">{children}</dd>
  </div>
)

export const Mono = ({ children }: { children: ReactNode }) => (
  <code className="rounded bg-[#0b100c] px-1 py-0.5 font-mono text-[12px] text-[#c6e8cf]">{children}</code>
)

export function Btn({ children, onClick, kind = 'default', disabled, title }: { children: ReactNode; onClick: () => void;
  kind?: 'default' | 'primary' | 'danger' | 'ghost'; disabled?: boolean; title?: string }) {
  const c = kind === 'primary' ? 'bg-emerald-600 hover:bg-emerald-500 text-white'
    : kind === 'danger' ? 'bg-red-700/80 hover:bg-red-600 text-white'
      : kind === 'ghost' ? 'text-[#9fc2aa] hover:bg-[#18241c]'
        : 'bg-[#1a261e] hover:bg-[#223328] text-[#d4e6da] ring-1 ring-[#2a3a2f]'
  return (
    <button type="button" title={title} disabled={disabled} onClick={onClick}
      className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${c}`}>
      {children}
    </button>
  )
}

export function Logo() {
  return (
    <svg viewBox="0 0 32 32" className="h-7 w-7" aria-hidden>
      <path d="M16 29V14" stroke="#7fd18b" strokeWidth="2" strokeLinecap="round" />
      <path d="M16 17C9 17 5 12 5 6c6 0 11 4 11 11z" fill="#3fa65a" />
      <path d="M16 17c7 0 11-5 11-11-6 0-11 4-11 11z" fill="#5cc176" />
      <path d="M16 12c-2-3-2-6 0-9 2 3 2 6 0 9z" fill="#b8f0b8" />
    </svg>
  )
}
