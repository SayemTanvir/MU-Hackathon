import { useId } from 'react'

// Signature tea-leaf motif and consistent 1.5px stroke icons (zero emoji).

export function TwoleafLogo({ className = 'h-7 w-7' }: { className?: string }) {
  const id = useId()
  // two leaves and a bud: what a tea plucker picks, and only when it is ready
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden="true">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="var(--color-leaf-500)" />
          <stop offset="1" stopColor="var(--color-leaf-700)" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="9" fill={`url(#${id})`} />
      <path d="M16 26V15.5" stroke="#ffffff" strokeOpacity="0.9" strokeWidth="1.7" strokeLinecap="round" />
      <path d="M15.7 18.6C10.6 19 7.1 15.9 6.7 10.9c4.9-.3 8.6 2.6 9 7.7z" fill="#ffffff" fillOpacity="0.95" />
      <path d="M15 17.9c-2.3-1.6-4.3-3.6-6-5.9" stroke="var(--color-leaf-600)" strokeOpacity="0.35" strokeWidth="0.8" strokeLinecap="round" />
      <path d="M16.3 18.6c5.1.4 8.6-2.7 9-7.7-4.9-.3-8.6 2.6-9 7.7z" fill="#ffffff" fillOpacity="0.78" />
      <path d="M17 17.9c2.3-1.6 4.3-3.6 6-5.9" stroke="var(--color-leaf-600)" strokeOpacity="0.3" strokeWidth="0.8" strokeLinecap="round" />
      <path d="M16 14.2c-1.8-2.5-1.8-5.3 0-7.8 1.8 2.5 1.8 5.3 0 7.8z" fill="var(--color-leaf-100)" />
    </svg>
  )
}

/**
 * Signature safety indicator:
 * - open   = two leaves spread open, fresh young-leaf green (cleared / safe to act / verified)
 * - closed = bud tightly closed, brewed-tea amber (held / waiting for a human)
 * - alert  = bud closed with warning ring, clear red (refused / escalated / user harm)
 */
export function BudIndicator({
  state,
  className = 'h-5 w-5',
}: {
  state: 'open' | 'closed' | 'alert'
  className?: string
}) {
  if (state === 'open') {
    return (
      <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
        <path d="M12 21V11" stroke="var(--color-leaf-500)" strokeWidth="1.6" strokeLinecap="round" />
        <path d="M12 14.5C7 14.5 3.5 11 3.5 6.5c4.5 0 8.5 3 8.5 8z" fill="var(--color-leaf-500)" />
        <path d="M12 14.5c5 0 8.5-3.5 8.5-8-4.5 0-8.5 3-8.5 8z" fill="var(--color-leaf-400)" />
        <path d="M12 10.5c-1.4-2.2-1.4-4.6 0-6.8 1.4 2.2 1.4 4.6 0 6.8z" fill="var(--color-leaf-200)" />
      </svg>
    )
  }
  const stroke = state === 'alert' ? 'var(--color-clay-500)' : 'var(--color-sun-500)'
  const fillOuter = state === 'alert' ? 'var(--color-clay-200)' : 'var(--color-sun-200)'
  const fillInner = state === 'alert' ? 'var(--color-clay-400)' : 'var(--color-sun-400)'
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <path d="M12 21v-5.5" stroke={stroke} strokeWidth="1.6" strokeLinecap="round" />
      <path
        d="M12 16c-3.4 0-5.2-3.4-3.8-7.4C9.5 6.2 11 4.2 12 3c1 1.2 2.5 3.2 3.8 5.6C17.2 12.6 15.4 16 12 16z"
        fill={fillOuter}
        stroke={stroke}
        strokeWidth="1.3"
      />
      <path d="M12 15c-1.4-2.4-1.4-5.4 0-8.2 1.4 2.8 1.4 5.8 0 8.2z" fill={fillInner} />
    </svg>
  )
}

type IconProps = { className?: string }

export const CheckIcon = ({ className = 'h-4 w-4' }: IconProps) => (
  <svg viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
    <path d="M3.2 8.4L6.4 11.6L12.8 4.8" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
)

export const XIcon = ({ className = 'h-4 w-4' }: IconProps) => (
  <svg viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
    <path d="M4.2 4.2L11.8 11.8M11.8 4.2L4.2 11.8" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
  </svg>
)

export const PauseIcon = ({ className = 'h-4 w-4' }: IconProps) => (
  <svg viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
    <path d="M5.5 3.8v8.4M10.5 3.8v8.4" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
  </svg>
)

export const AlertIcon = ({ className = 'h-4 w-4' }: IconProps) => (
  <svg viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
    <path
      d="M8 2.2L14.2 13.2H1.8L8 2.2Z"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinejoin="round"
    />
    <path d="M8 6.3v3.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    <circle cx="8" cy="11.4" r="0.8" fill="currentColor" />
  </svg>
)

export const ShieldIcon = ({ className = 'h-4 w-4' }: IconProps) => (
  <svg viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
    <path
      d="M8 1.8L13.2 4V7.8C13.2 11.1 10.9 13.5 8 14.4C5.1 13.5 2.8 11.1 2.8 7.8V4L8 1.8Z"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinejoin="round"
    />
  </svg>
)

export const CopyIcon = ({ className = 'h-3.5 w-3.5' }: IconProps) => (
  <svg viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
    <rect x="5.5" y="5.5" width="8" height="8" rx="1.4" stroke="currentColor" strokeWidth="1.4" />
    <path d="M10.5 5.5V3.9C10.5 3.1 9.9 2.5 9.1 2.5H3.9C3.1 2.5 2.5 3.1 2.5 3.9V9.1C2.5 9.9 3.1 10.5 3.9 10.5H5.5" stroke="currentColor" strokeWidth="1.4" />
  </svg>
)

export const ChevronIcon = ({ open, className = 'h-4 w-4' }: IconProps & { open?: boolean }) => (
  <svg
    viewBox="0 0 16 16"
    fill="none"
    className={`${className} transition-transform duration-150 ${open ? 'rotate-90' : ''}`}
    aria-hidden="true"
  >
    <path d="M6 3.8L10.5 8L6 12.2" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
)

export const TerminalIcon = ({ className = 'h-4 w-4' }: IconProps) => (
  <svg viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
    <rect x="1.8" y="2.6" width="12.4" height="10.8" rx="1.8" stroke="currentColor" strokeWidth="1.4" />
    <path d="M4.6 6.2L6.8 8L4.6 9.8M8.3 9.8h3.1" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
)

export const MenuIcon = ({ className = 'h-5 w-5' }: IconProps) => (
  <svg viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
    <path d="M3.5 5.5h13M3.5 10h13M3.5 14.5h13" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
)

export const UploadIcon = ({ className = 'h-4 w-4' }: IconProps) => (
  <svg viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
    <path d="M8 10.8V3.2M8 3.2L5.2 6M8 3.2L10.8 6M2.8 11.2v1.3c0 .7.5 1.2 1.2 1.2h8c.7 0 1.2-.5 1.2-1.2v-1.3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
)

export const PowerIcon = ({ className = 'h-4 w-4' }: IconProps) => (
  <svg viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
    <path d="M8 2.2v5.4M11.4 4.2a5.2 5.2 0 1 1-6.8 0" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
)

export const ClockIcon = ({ className = 'h-4 w-4' }: IconProps) => (
  <svg viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
    <circle cx="8" cy="8" r="5.8" stroke="currentColor" strokeWidth="1.4" />
    <path d="M8 4.8V8.2L10.3 9.6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
)

export const GuideIcon = ({ className = 'h-4 w-4' }: IconProps) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
    <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5z" />
    <path d="M4 20.5A2.5 2.5 0 0 0 6.5 23H20v-5" />
    <path d="M9 8h7M9 11.5h5" />
  </svg>
)

export const InfoIcon = ({ className = 'h-4 w-4' }: IconProps) => (
  <svg viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
    <circle cx="8" cy="8" r="5.8" stroke="currentColor" strokeWidth="1.4" />
    <path d="M8 7.2v3.6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    <circle cx="8" cy="5.1" r="0.8" fill="currentColor" />
  </svg>
)
