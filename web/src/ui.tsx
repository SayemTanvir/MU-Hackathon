import { useState, type ReactNode } from 'react'
import {
  AlertIcon,
  BudIndicator,
  CheckIcon,
  ChevronIcon,
  CopyIcon,
  InfoIcon,
  PauseIcon,
  XIcon,
} from './Icons'

export function Surface({
  title,
  subtitle,
  right,
  children,
  tone = 'default',
  className = '',
}: {
  title?: ReactNode
  subtitle?: ReactNode
  right?: ReactNode
  children: ReactNode
  tone?: 'default' | 'good' | 'warn' | 'bad'
  className?: string
}) {
  const border =
    tone === 'bad'
      ? 'border-[#5a2828] bg-[#161212]'
      : tone === 'warn'
        ? 'border-[#523d1c] bg-[#151811]'
        : tone === 'good'
          ? 'border-[#255237] bg-[#0e1d14]'
          : 'border-[#1d3225] bg-[#0f1d15]'

  return (
    <section className={`rounded-xl border ${border} ${className}`}>
      {title && (
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[#1b2e22] px-5 py-3.5">
          <div>
            <h2 className="text-sm font-semibold text-[#eef5f0]">{title}</h2>
            {subtitle && <p className="mt-0.5 text-xs text-[#82a18d]">{subtitle}</p>}
          </div>
          {right && <div className="flex items-center gap-2">{right}</div>}
        </header>
      )}
      <div className="p-5">{children}</div>
    </section>
  )
}

export function SeverityBadge({ level }: { level: string }) {
  if (level === 'SEV-1') {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-[#dc5252]/15 px-2 py-0.5 font-mono text-xs font-semibold text-[#f48787] ring-1 ring-[#dc5252]/35">
        <AlertIcon className="h-3.5 w-3.5" />
        SEV-1
      </span>
    )
  }
  if (level === 'SEV-2') {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-[#d9932c]/15 px-2 py-0.5 font-mono text-xs font-semibold text-[#f2be6b] ring-1 ring-[#d9932c]/35">
        <AlertIcon className="h-3.5 w-3.5" />
        SEV-2
      </span>
    )
  }
  if (level === 'SEV-3') {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-[#2a4235] px-2 py-0.5 font-mono text-xs font-semibold text-[#c9dfd0] ring-1 ring-[#3d5e4b]">
        <InfoIcon className="h-3.5 w-3.5" />
        SEV-3
      </span>
    )
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-md bg-[#38b86d]/12 px-2 py-0.5 font-mono text-xs font-semibold text-[#6be09a] ring-1 ring-[#38b86d]/30">
      <CheckIcon className="h-3.5 w-3.5" />
      {level || 'OK'}
    </span>
  )
}

const STATE_STYLES: Record<string, { cls: string; bud: 'open' | 'closed' | 'alert'; label: string }> = {
  RESOLVED: {
    cls: 'bg-[#38b86d]/14 text-[#74e5a2] ring-[#38b86d]/35',
    bud: 'open',
    label: 'RESOLVED',
  },
  ESCALATED: {
    cls: 'bg-[#dc5252]/15 text-[#f48787] ring-[#dc5252]/35',
    bud: 'alert',
    label: 'ESCALATED',
  },
  AWAITING_APPROVAL: {
    cls: 'bg-[#d9932c]/15 text-[#f2be6b] ring-[#d9932c]/35',
    bud: 'closed',
    label: 'AWAITING APPROVAL',
  },
  NEEDS_REVIEW: {
    cls: 'bg-[#d9932c]/15 text-[#f2be6b] ring-[#d9932c]/35',
    bud: 'closed',
    label: 'NEEDS REVIEW',
  },
  UNATTRIBUTED: {
    cls: 'bg-[#d9932c]/15 text-[#f2be6b] ring-[#d9932c]/35',
    bud: 'closed',
    label: 'UNATTRIBUTED',
  },
  EXECUTING: {
    cls: 'bg-[#38b86d]/12 text-[#9be8ba] ring-[#38b86d]/30',
    bud: 'open',
    label: 'EXECUTING',
  },
  VERIFYING: {
    cls: 'bg-[#38b86d]/12 text-[#9be8ba] ring-[#38b86d]/30',
    bud: 'open',
    label: 'VERIFYING',
  },
}

export function StateBadge({ state }: { state: string }) {
  const cfg = STATE_STYLES[state] ?? {
    cls: 'bg-[#1a2e22] text-[#bfd6c6] ring-[#2c4737]',
    bud: 'closed' as const,
    label: state.replace(/_/g, ' '),
  }
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-mono text-[11px] font-medium ring-1 ${cfg.cls}`}>
      <BudIndicator state={cfg.bud} className="h-3.5 w-3.5" />
      {cfg.label}
    </span>
  )
}

export function ConfidenceBadge({ level }: { level: string }) {
  const normalized = (level || 'insufficient').toLowerCase()
  const styles: Record<string, string> = {
    high: 'bg-[#38b86d]/14 text-[#74e5a2] ring-[#38b86d]/35',
    medium: 'bg-[#d9932c]/14 text-[#f2be6b] ring-[#d9932c]/35',
    low: 'bg-[#dc5252]/12 text-[#f2a080] ring-[#dc5252]/30',
    insufficient: 'bg-[#2a3b31] text-[#d3e2d8] ring-[#425c4c]',
  }
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-mono text-[11px] font-semibold uppercase tracking-wide ring-1 ${styles[normalized] ?? styles.insufficient}`}
      title="Categorical confidence based on linked telemetry evidence (never an invented percentage)"
    >
      {normalized}
    </span>
  )
}

export function VerdictPill({ verdict }: { verdict: 'pass' | 'hold' | 'refuse' | 'skipped' | string }) {
  if (verdict === 'pass') {
    return (
      <span className="inline-flex items-center gap-1 rounded bg-[#38b86d]/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase text-[#74e5a2]">
        <CheckIcon className="h-3 w-3" />
        pass
      </span>
    )
  }
  if (verdict === 'hold') {
    return (
      <span className="inline-flex items-center gap-1 rounded bg-[#d9932c]/18 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase text-[#f2be6b]">
        <PauseIcon className="h-3 w-3" />
        hold
      </span>
    )
  }
  if (verdict === 'refuse') {
    return (
      <span className="inline-flex items-center gap-1 rounded bg-[#dc5252]/18 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase text-[#f48787]">
        <XIcon className="h-3 w-3" />
        refuse
      </span>
    )
  }
  return (
    <span className="inline-flex items-center gap-1 rounded bg-[#16261d] px-1.5 py-0.5 font-mono text-[10px] uppercase text-[#6e8c79]">
      not reached
    </span>
  )
}

export function SourceBadge({ source }: { source?: string | null }) {
  if (!source) return null
  const labels: Record<string, string> = {
    twoleaf_lm: 'TWOLEAF-LM',
    claude: 'Claude API',
    base_lm: 'Qwen base',
    ollama: 'Ollama local',
    rules: 'Rules',
  }
  const cls =
    source === 'twoleaf_lm'
      ? 'bg-[#38b86d]/14 text-[#74e5a2] ring-[#38b86d]/35'
      : source === 'claude'
        ? 'bg-[#2a4738] text-[#d6efe0] ring-[#426e57]'
        : source.startsWith('fault')
          ? 'bg-[#dc5252]/15 text-[#f48787] ring-[#dc5252]/35'
          : 'bg-[#1a2b21] text-[#a7c2b0] ring-[#2c4335]'
  return (
    <span className={`inline-flex whitespace-nowrap rounded px-1.5 py-0.5 font-mono text-[11px] ring-1 ${cls}`}>
      {labels[source] ?? source}
    </span>
  )
}

export function Mono({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <code className={`rounded bg-[#09130d] px-1.5 py-0.5 font-mono text-[12px] text-[#cfead8] ring-1 ring-[#1c3024] ${className}`}>
      {children}
    </code>
  )
}

export function Button({
  children,
  onClick,
  kind = 'secondary',
  disabled,
  loading,
  title,
  size = 'md',
  className = '',
  type = 'button',
}: {
  children: ReactNode
  onClick?: () => void
  kind?: 'primary' | 'secondary' | 'amber' | 'danger' | 'ghost'
  disabled?: boolean
  loading?: boolean
  title?: string
  size?: 'sm' | 'md'
  className?: string
  type?: 'button' | 'submit'
}) {
  const styles = {
    primary: 'bg-[#2b8a4e] text-[#f5fbf7] hover:bg-[#34a35d] active:bg-[#237440] ring-1 ring-[#44bd72]/40',
    amber: 'bg-[#b5731a] text-[#fffaf2] hover:bg-[#c98121] active:bg-[#9b6214] ring-1 ring-[#f2be6b]/35',
    danger: 'bg-[#a93333] text-[#fff6f6] hover:bg-[#c03d3d] active:bg-[#8d2828] ring-1 ring-[#f48787]/35',
    secondary: 'bg-[#16271d] text-[#dcece1] hover:bg-[#1e3427] active:bg-[#132219] ring-1 ring-[#2b4736]',
    ghost: 'text-[#9ec0aa] hover:bg-[#16271d] hover:text-[#eef5f0]',
  }
  const sz = size === 'sm' ? 'min-h-[36px] px-3 py-1.5 text-xs' : 'min-h-[44px] px-4 py-2 text-sm'
  return (
    <button
      type={type}
      title={title}
      disabled={disabled || loading}
      onClick={onClick}
      className={`inline-flex items-center justify-center gap-2 rounded-lg font-medium transition-[background-color,color,opacity,transform] duration-100 ease-out active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-45 disabled:active:scale-100 ${styles[kind]} ${sz} ${className}`}
    >
      {children}
    </button>
  )
}

export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      setTimeout(() => setCopied(false), 1600)
    } catch {
      // ignore clipboard errors in restricted contexts
    }
  }
  return (
    <button
      type="button"
      onClick={copy}
      title={`Copy ${label.toLowerCase()}`}
      className="inline-flex min-h-[32px] items-center gap-1.5 rounded-md bg-[#13241a] px-2.5 py-1 text-xs font-medium text-[#b9cfc0] ring-1 ring-[#274031] transition-colors hover:bg-[#1b3124] hover:text-[#eef5f0]"
    >
      {copied ? <CheckIcon className="h-3.5 w-3.5 text-[#6be09a]" /> : <CopyIcon className="h-3.5 w-3.5" />}
      {copied ? 'Copied' : label}
    </button>
  )
}

export function Disclosure({
  title,
  badge,
  defaultOpen = false,
  children,
}: {
  title: ReactNode
  badge?: ReactNode
  defaultOpen?: boolean
  children: ReactNode
}) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <div className="rounded-xl border border-[#1d3225] bg-[#0f1d15]">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex min-h-[48px] w-full items-center justify-between gap-3 px-5 py-3 text-left transition-colors hover:bg-[#13251b]"
      >
        <div className="flex items-center gap-2.5">
          <ChevronIcon open={open} className="h-4 w-4 text-[#82a18d]" />
          <span className="text-sm font-semibold text-[#eef5f0]">{title}</span>
        </div>
        {badge && <div className="flex items-center gap-2 text-xs text-[#82a18d]">{badge}</div>}
      </button>
      {open && <div className="border-t border-[#1b2e22] p-5">{children}</div>}
    </div>
  )
}

export function SkeletonBlock({ className = 'h-24 w-full' }: { className?: string }) {
  return <div className={`animate-pulse rounded-xl bg-[#13241a] ${className}`} aria-hidden="true" />
}
