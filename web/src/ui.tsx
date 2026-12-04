import { useState, type CSSProperties, type ReactNode } from 'react'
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
  step,
  tour,
}: {
  title?: ReactNode
  subtitle?: ReactNode
  right?: ReactNode
  children: ReactNode
  tone?: 'default' | 'good' | 'warn' | 'bad'
  className?: string
  step?: number // the card's place in the flow (1 what is happening, 2 why, ...): the page reads as steps
  tour?: string // anchor for the guided tour
}) {
  const border =
    tone === 'bad'
      ? 'border-clay-200'
      : tone === 'warn'
        ? 'border-sun-200'
        : tone === 'good'
          ? 'border-leaf-200'
          : 'border-line'

  return (
    <section data-tour={tour} className={`rounded-2xl border bg-white shadow-card transition-shadow duration-200 ${border} ${className}`}>
      {title && (
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-divider px-6 py-4">
          <div className="flex min-w-0 items-start gap-3">
            {step !== undefined && (
              <span
                className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-leaf-50 text-xs font-semibold text-leaf-700 ring-1 ring-leaf-200"
                aria-label={`Step ${step}`}
              >
                {step}
              </span>
            )}
            <div className="min-w-0">
              <h2 className="text-[15px] font-semibold leading-6 text-ink">{title}</h2>
              {subtitle && <p className="mt-0.5 max-w-[72ch] text-sm leading-relaxed text-muted">{subtitle}</p>}
            </div>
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
      <span className="inline-flex items-center gap-1 rounded-md bg-clay-500/15 px-2 py-0.5 font-mono text-xs font-semibold text-clay-600 ring-1 ring-clay-500/35">
        <AlertIcon className="h-3.5 w-3.5" />
        SEV-1
      </span>
    )
  }
  if (level === 'SEV-2') {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-sun-500/15 px-2 py-0.5 font-mono text-xs font-semibold text-sun-600 ring-1 ring-sun-500/35">
        <AlertIcon className="h-3.5 w-3.5" />
        SEV-2
      </span>
    )
  }
  if (level === 'SEV-3') {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-line px-2 py-0.5 font-mono text-xs font-semibold text-body ring-1 ring-line-strong">
        <InfoIcon className="h-3.5 w-3.5" />
        SEV-3
      </span>
    )
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-md bg-leaf-500/12 px-2 py-0.5 font-mono text-xs font-semibold text-leaf-600 ring-1 ring-leaf-500/30">
      <CheckIcon className="h-3.5 w-3.5" />
      {level || 'OK'}
    </span>
  )
}

const STATE_STYLES: Record<string, { cls: string; bud: 'open' | 'closed' | 'alert'; label: string }> = {
  RESOLVED: {
    cls: 'bg-leaf-500/14 text-leaf-600 ring-leaf-500/35',
    bud: 'open',
    label: 'RESOLVED',
  },
  ESCALATED: {
    cls: 'bg-clay-500/15 text-clay-600 ring-clay-500/35',
    bud: 'alert',
    label: 'ESCALATED',
  },
  AWAITING_APPROVAL: {
    cls: 'bg-sun-500/15 text-sun-600 ring-sun-500/35',
    bud: 'closed',
    label: 'AWAITING APPROVAL',
  },
  NEEDS_REVIEW: {
    cls: 'bg-sun-500/15 text-sun-600 ring-sun-500/35',
    bud: 'closed',
    label: 'NEEDS REVIEW',
  },
  UNATTRIBUTED: {
    cls: 'bg-sun-500/15 text-sun-600 ring-sun-500/35',
    bud: 'closed',
    label: 'UNATTRIBUTED',
  },
  EXECUTING: {
    cls: 'bg-leaf-500/12 text-leaf-600 ring-leaf-500/30',
    bud: 'open',
    label: 'EXECUTING',
  },
  VERIFYING: {
    cls: 'bg-leaf-500/12 text-leaf-600 ring-leaf-500/30',
    bud: 'open',
    label: 'VERIFYING',
  },
}

export function StateBadge({ state }: { state: string }) {
  const cfg = STATE_STYLES[state] ?? {
    cls: 'bg-wash-strong text-soft ring-line-strong',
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
    high: 'bg-leaf-500/14 text-leaf-600 ring-leaf-500/35',
    medium: 'bg-sun-500/14 text-sun-600 ring-sun-500/35',
    low: 'bg-clay-500/12 text-clay-600 ring-clay-500/30',
    insufficient: 'bg-wash-strong text-body ring-line-strong',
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
      <span className="inline-flex items-center gap-1 rounded bg-leaf-500/15 px-1.5 py-0.5 font-mono text-xs font-semibold uppercase text-leaf-600">
        <CheckIcon className="h-3 w-3" />
        pass
      </span>
    )
  }
  if (verdict === 'hold') {
    return (
      <span className="inline-flex items-center gap-1 rounded bg-sun-500/18 px-1.5 py-0.5 font-mono text-xs font-semibold uppercase text-sun-600">
        <PauseIcon className="h-3 w-3" />
        hold
      </span>
    )
  }
  if (verdict === 'refuse') {
    return (
      <span className="inline-flex items-center gap-1 rounded bg-clay-500/18 px-1.5 py-0.5 font-mono text-xs font-semibold uppercase text-clay-600">
        <XIcon className="h-3 w-3" />
        refuse
      </span>
    )
  }
  return (
    <span className="inline-flex items-center gap-1 rounded bg-wash px-1.5 py-0.5 font-mono text-xs uppercase text-muted">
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
      ? 'bg-leaf-500/14 text-leaf-600 ring-leaf-500/35'
      : source === 'claude'
        ? 'bg-line text-body ring-line-strong'
        : source.startsWith('fault')
          ? 'bg-clay-500/15 text-clay-600 ring-clay-500/35'
          : 'bg-wash-strong text-soft ring-line-strong'
  return (
    <span className={`inline-flex whitespace-nowrap rounded px-1.5 py-0.5 font-mono text-xs ring-1 ${cls}`}>
      {labels[source] ?? source}
    </span>
  )
}

export function Mono({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <code className={`rounded bg-canvas px-1.5 py-0.5 font-mono text-[12px] text-body ring-1 ring-line ${className}`}>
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
    primary: 'bg-leaf-600 text-white shadow-card hover:bg-leaf-700 hover:shadow-lift active:bg-leaf-800',
    amber: 'bg-sun-600 text-white shadow-card hover:bg-sun-700 hover:shadow-lift active:bg-sun-800',
    danger: 'bg-clay-600 text-white shadow-card hover:bg-clay-700 hover:shadow-lift active:bg-clay-800',
    secondary: 'bg-white text-body ring-1 ring-line-strong hover:bg-wash hover:text-ink active:bg-wash-strong',
    ghost: 'text-soft hover:bg-wash-strong hover:text-ink',
  }
  const sz = size === 'sm' ? 'min-h-[36px] px-3.5 py-1.5 text-xs' : 'min-h-[44px] px-4.5 py-2 text-sm'
  return (
    <button
      type={type}
      title={title}
      disabled={disabled || loading}
      onClick={onClick}
      className={`inline-flex cursor-pointer items-center justify-center gap-2 rounded-xl font-semibold transition-[background-color,color,box-shadow,opacity,transform] duration-150 ease-out active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-45 disabled:active:scale-100 ${styles[kind]} ${sz} ${className}`}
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
      className="inline-flex min-h-[32px] items-center gap-1.5 rounded-md bg-wash px-2.5 py-1 text-xs font-medium text-soft ring-1 ring-line-strong transition-colors hover:bg-line hover:text-ink"
    >
      {copied ? <CheckIcon className="h-3.5 w-3.5 text-leaf-600" /> : <CopyIcon className="h-3.5 w-3.5" />}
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
    <div className="rounded-2xl border border-line bg-white shadow-card">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex min-h-[48px] w-full items-center justify-between gap-3 px-5 py-3 text-left transition-colors hover:bg-wash-strong"
      >
        <div className="flex items-center gap-2.5">
          <ChevronIcon open={open} className="h-4 w-4 text-muted" />
          <span className="text-sm font-semibold text-ink">{title}</span>
        </div>
        {badge && <div className="flex items-center gap-2 text-xs text-muted">{badge}</div>}
      </button>
      {open && <div className="border-t border-line p-5">{children}</div>}
    </div>
  )
}

/** Detail a first-time reader can skip: closed until asked for, one click away. */
export function More({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="mt-5 border-t border-divider pt-2">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex min-h-[40px] items-center gap-2 rounded-lg pr-2 text-sm font-medium text-leaf-600 transition-colors hover:text-leaf-700"
      >
        <ChevronIcon open={open} className="h-4 w-4" />
        {open ? 'Hide' : 'Show'} {label}
      </button>
      {open && <div className="animate-state-settle pt-1">{children}</div>}
    </div>
  )
}

export function SkeletonBlock({ className = 'h-24 w-full' }: { className?: string }) {
  return <div className={`animate-pulse rounded-xl bg-wash ${className}`} aria-hidden="true" />
}

/** style={stagger(n)}: the n-th item of a list enters n steps after the first (see .animate-rise-in). */
export const stagger = (i: number) => ({ '--i': i }) as CSSProperties

/** Long text cut to a few lines, with "more" to read the rest. */
export function Clamp({ text, lines = 2, className = '' }: { text: string; lines?: 2 | 3 | 4; className?: string }) {
  const [open, setOpen] = useState(false)
  const long = text.length > lines * 90
  const cut = { 2: 'line-clamp-2', 3: 'line-clamp-3', 4: 'line-clamp-4' }[lines]
  return (
    <div className={className}>
      <p className={open || !long ? '' : cut}>{text}</p>
      {long && (
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="mt-0.5 cursor-pointer text-xs font-semibold text-leaf-700 hover:text-leaf-800"
        >
          {open ? 'Less' : 'More'}
        </button>
      )}
    </div>
  )
}

/** A small spinning ring for work in progress. */
export function Spinner({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={`inline-block animate-spin-slow rounded-full border-2 border-current border-t-transparent ${className}`}
    />
  )
}
