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
      ? 'border-[#fecaca]'
      : tone === 'warn'
        ? 'border-[#fde68a]'
        : tone === 'good'
          ? 'border-[#bbf7d0]'
          : 'border-[#e3e9e5]'

  return (
    <section className={`rounded-2xl border bg-white shadow-[0_1px_2px_rgba(16,24,20,0.04)] ${border} ${className}`}>
      {title && (
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[#eef2ef] px-6 py-4">
          <div>
            <h2 className="text-sm font-semibold text-[#101814]">{title}</h2>
            {subtitle && <p className="mt-0.5 text-xs text-[#66736b]">{subtitle}</p>}
          </div>
          {right && <div className="flex items-center gap-2">{right}</div>}
        </header>
      )}
      <div className="p-6">{children}</div>
    </section>
  )
}

export function SeverityBadge({ level }: { level: string }) {
  if (level === 'SEV-1') {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-[#dc2626]/15 px-2 py-0.5 font-mono text-xs font-semibold text-[#b91c1c] ring-1 ring-[#dc2626]/35">
        <AlertIcon className="h-3.5 w-3.5" />
        SEV-1
      </span>
    )
  }
  if (level === 'SEV-2') {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-[#d97706]/15 px-2 py-0.5 font-mono text-xs font-semibold text-[#b45309] ring-1 ring-[#d97706]/35">
        <AlertIcon className="h-3.5 w-3.5" />
        SEV-2
      </span>
    )
  }
  if (level === 'SEV-3') {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-[#d5e2da] px-2 py-0.5 font-mono text-xs font-semibold text-[#1f2a24] ring-1 ring-[#b7c7bd]">
        <InfoIcon className="h-3.5 w-3.5" />
        SEV-3
      </span>
    )
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-md bg-[#16a34a]/12 px-2 py-0.5 font-mono text-xs font-semibold text-[#15803d] ring-1 ring-[#16a34a]/30">
      <CheckIcon className="h-3.5 w-3.5" />
      {level || 'OK'}
    </span>
  )
}

const STATE_STYLES: Record<string, { cls: string; bud: 'open' | 'closed' | 'alert'; label: string }> = {
  RESOLVED: {
    cls: 'bg-[#16a34a]/14 text-[#15803d] ring-[#16a34a]/35',
    bud: 'open',
    label: 'RESOLVED',
  },
  ESCALATED: {
    cls: 'bg-[#dc2626]/15 text-[#b91c1c] ring-[#dc2626]/35',
    bud: 'alert',
    label: 'ESCALATED',
  },
  AWAITING_APPROVAL: {
    cls: 'bg-[#d97706]/15 text-[#b45309] ring-[#d97706]/35',
    bud: 'closed',
    label: 'AWAITING APPROVAL',
  },
  NEEDS_REVIEW: {
    cls: 'bg-[#d97706]/15 text-[#b45309] ring-[#d97706]/35',
    bud: 'closed',
    label: 'NEEDS REVIEW',
  },
  UNATTRIBUTED: {
    cls: 'bg-[#d97706]/15 text-[#b45309] ring-[#d97706]/35',
    bud: 'closed',
    label: 'UNATTRIBUTED',
  },
  EXECUTING: {
    cls: 'bg-[#16a34a]/12 text-[#15803d] ring-[#16a34a]/30',
    bud: 'open',
    label: 'EXECUTING',
  },
  VERIFYING: {
    cls: 'bg-[#16a34a]/12 text-[#15803d] ring-[#16a34a]/30',
    bud: 'open',
    label: 'VERIFYING',
  },
}

export function StateBadge({ state }: { state: string }) {
  const cfg = STATE_STYLES[state] ?? {
    cls: 'bg-[#e8efeb] text-[#3f4a44] ring-[#d3ddd7]',
    bud: 'closed' as const,
    label: state.replace(/_/g, ' '),
  }
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-mono text-xs font-medium ring-1 ${cfg.cls}`}>
      <BudIndicator state={cfg.bud} className="h-3.5 w-3.5" />
      {cfg.label}
    </span>
  )
}

export function ConfidenceBadge({ level }: { level: string }) {
  const normalized = (level || 'insufficient').toLowerCase()
  const styles: Record<string, string> = {
    high: 'bg-[#16a34a]/14 text-[#15803d] ring-[#16a34a]/35',
    medium: 'bg-[#d97706]/14 text-[#b45309] ring-[#d97706]/35',
    low: 'bg-[#dc2626]/12 text-[#c2410c] ring-[#dc2626]/30',
    insufficient: 'bg-[#e8efeb] text-[#1f2a24] ring-[#b7c7bd]',
  }
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-mono text-xs font-semibold uppercase tracking-wide ring-1 ${styles[normalized] ?? styles.insufficient}`}
      title="Categorical confidence based on linked telemetry evidence (never an invented percentage)"
    >
      {normalized}
    </span>
  )
}

export function VerdictPill({ verdict }: { verdict: 'pass' | 'hold' | 'refuse' | 'skipped' | string }) {
  if (verdict === 'pass') {
    return (
      <span className="inline-flex items-center gap-1 rounded bg-[#16a34a]/15 px-1.5 py-0.5 font-mono text-xs font-semibold uppercase text-[#15803d]">
        <CheckIcon className="h-3 w-3" />
        pass
      </span>
    )
  }
  if (verdict === 'hold') {
    return (
      <span className="inline-flex items-center gap-1 rounded bg-[#d97706]/18 px-1.5 py-0.5 font-mono text-xs font-semibold uppercase text-[#b45309]">
        <PauseIcon className="h-3 w-3" />
        hold
      </span>
    )
  }
  if (verdict === 'refuse') {
    return (
      <span className="inline-flex items-center gap-1 rounded bg-[#dc2626]/18 px-1.5 py-0.5 font-mono text-xs font-semibold uppercase text-[#b91c1c]">
        <XIcon className="h-3 w-3" />
        refuse
      </span>
    )
  }
  return (
    <span className="inline-flex items-center gap-1 rounded bg-[#f1f5f3] px-1.5 py-0.5 font-mono text-xs uppercase text-[#7c8a82]">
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
      ? 'bg-[#16a34a]/14 text-[#15803d] ring-[#16a34a]/35'
      : source === 'claude'
        ? 'bg-[#d5e2da] text-[#1f2a24] ring-[#b7c7bd]'
        : source.startsWith('fault')
          ? 'bg-[#dc2626]/15 text-[#b91c1c] ring-[#dc2626]/35'
          : 'bg-[#e8efeb] text-[#3f4a44] ring-[#d3ddd7]'
  return (
    <span className={`inline-flex whitespace-nowrap rounded px-1.5 py-0.5 font-mono text-xs ring-1 ${cls}`}>
      {labels[source] ?? source}
    </span>
  )
}

export function Mono({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <code className={`rounded bg-[#f6f8f7] px-1.5 py-0.5 font-mono text-[12px] text-[#1f2a24] ring-1 ring-[#e3e9e5] ${className}`}>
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
    primary: 'bg-[#15803d] text-[#ffffff] hover:bg-[#166534] active:bg-[#14532d] ring-1 ring-[#16a34a]/40',
    amber: 'bg-[#b45309] text-[#ffffff] hover:bg-[#92400e] active:bg-[#78350f] ring-1 ring-[#f59e0b]/35',
    danger: 'bg-[#dc2626] text-[#ffffff] hover:bg-[#b91c1c] active:bg-[#991b1b] ring-1 ring-[#f87171]/35',
    secondary: 'bg-[#f1f5f3] text-[#1f2a24] hover:bg-[#dfe8e2] active:bg-[#e8efeb] ring-1 ring-[#d3ddd7]',
    ghost: 'text-[#4d5a52] hover:bg-[#e8efeb] hover:text-[#101814]',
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
      className="inline-flex min-h-[32px] items-center gap-1.5 rounded-md bg-[#f1f5f3] px-2.5 py-1 text-xs font-medium text-[#3f4a44] ring-1 ring-[#d3ddd7] transition-colors hover:bg-[#dfe8e2] hover:text-[#101814]"
    >
      {copied ? <CheckIcon className="h-3.5 w-3.5 text-[#15803d]" /> : <CopyIcon className="h-3.5 w-3.5" />}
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
    <div className="rounded-2xl border border-[#e3e9e5] bg-white shadow-[0_1px_2px_rgba(16,24,20,0.04)]">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex min-h-[48px] w-full items-center justify-between gap-3 px-5 py-3 text-left transition-colors hover:bg-[#e8efeb]"
      >
        <div className="flex items-center gap-2.5">
          <ChevronIcon open={open} className="h-4 w-4 text-[#66736b]" />
          <span className="text-sm font-semibold text-[#101814]">{title}</span>
        </div>
        {badge && <div className="flex items-center gap-2 text-xs text-[#66736b]">{badge}</div>}
      </button>
      {open && <div className="border-t border-[#e3e9e5] p-5">{children}</div>}
    </div>
  )
}

/** Detail a first-time reader can skip: closed until asked for, one click away. */
export function More({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="mt-5 border-t border-[#eef2ef] pt-2">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex min-h-[40px] items-center gap-2 rounded-lg pr-2 text-sm font-medium text-[#15803d] transition-colors hover:text-[#166534]"
      >
        <ChevronIcon open={open} className="h-4 w-4" />
        {open ? 'Hide' : 'Show'} {label}
      </button>
      {open && <div className="animate-state-settle pt-1">{children}</div>}
    </div>
  )
}

export function SkeletonBlock({ className = 'h-24 w-full' }: { className?: string }) {
  return <div className={`animate-pulse rounded-xl bg-[#f1f5f3] ${className}`} aria-hidden="true" />
}
