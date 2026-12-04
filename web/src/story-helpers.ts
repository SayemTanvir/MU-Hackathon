import type { CSSProperties } from 'react'
import { actionLabel } from './api'
import type { GuardDecision, IncidentDetail, PlanStep } from './types'

const shortField = (field?: string | null) => field?.split('.').pop() ?? ''
const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1)

/** style={stagger(n)}: the n-th item of a list enters n steps after the first (see .animate-rise-in). */
export const stagger = (i: number) => ({ '--i': i }) as CSSProperties

export function firstBlockingGuard(step?: PlanStep | null): GuardDecision | null {
  if (!step) return null
  return step.guards.find((g) => g.verdict !== 'pass') ?? null
}

/** The step the page offers first: the first live fix, preferring one a GitOps controller would not undo. */
export function primaryStep(inc: IncidentDetail): PlanStep | null {
  const live = inc.plan.filter((s) => s.kind !== 'escalate' && !s.rejected)
  return live.find((s) => firstBlockingGuard(s)?.guard !== 'SelfHealOwnershipGuard') ?? live[0] ?? null
}

/** The step that ran (or is running), if any. */
export function ranStep(inc: IncidentDetail): PlanStep | null {
  return [...inc.plan].reverse().find((s) => inc.actions[s.id]) ?? null
}

export function fixHeadline(s: PlanStep): string {
  const f = s.params?.fields?.[0]
  if (f) return `${cap(actionLabel(s.kind))}: ${shortField(f.field)} → ${f.to}`
  return `${cap(actionLabel(s.kind))}${s.target ? ` on ${s.target}` : ''}`
}
