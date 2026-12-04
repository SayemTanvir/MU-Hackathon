// Thin client for the TWOLEAF API plus human-readable formatters.
import { useEffect } from 'react'
import type { ApiResult, Operator } from './types'

export type { ApiResult, Operator }

type Listener = (r: ApiResult) => void
const listeners = new Set<Listener>()

export const onApi = (l: Listener) => {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}

// a read gives up after 10 s, a write after 30 s (the load balancer's own limit): a button never spins forever
const TIMEOUT_MS = { read: 10_000, write: 30_000 }

export async function api<T = any>(
  path: string,
  method = 'GET',
  body?: unknown,
  quiet = false,
): Promise<ApiResult<T>> {
  const ms = method === 'GET' ? TIMEOUT_MS.read : TIMEOUT_MS.write
  let res: Response
  let parsed: any = null
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(ms),
    })
    try {
      parsed = await res.json()
    } catch (e) {
      if ((e as Error)?.name === 'TimeoutError') throw e
      parsed = null
    }
  } catch (e) {
    const timedOut = (e as Error)?.name === 'TimeoutError'
    const r: ApiResult<any> = {
      ok: false,
      status: 0,
      body: timedOut
        ? { error: 'TIMEOUT', message: `The server did not answer within ${ms / 1000} s. ${method === 'GET' ? 'The page keeps trying.' : 'The step may still finish: check the timeline before trying again.'}`, detail: {} }
        : { error: 'NETWORK', message: 'Cannot reach the TWOLEAF API server.', detail: { reason: String(e) } },
      instance: null,
      method,
      path,
      at: new Date().toLocaleTimeString(),
    }
    if (!quiet) listeners.forEach((l) => l(r))
    return r
  }
  const r: ApiResult<T> = {
    ok: res.ok,
    status: res.status,
    body: parsed,
    instance: res.headers.get('x-twoleaf-instance'),
    method,
    path,
    at: new Date().toLocaleTimeString(),
  }
  if (!quiet || !res.ok) listeners.forEach((l) => l(r as ApiResult))
  return r
}

/** Calls load now, then `ms` after each call has finished: slow answers never pile up in the browser. */
export function usePoll(load: () => Promise<unknown>, ms: number) {
  useEffect(() => {
    let stopped = false
    let t: ReturnType<typeof setTimeout>
    const tick = async () => {
      try {
        await load()
      } finally {
        if (!stopped) t = setTimeout(tick, ms)
      }
    }
    t = setTimeout(tick, 0)
    return () => {
      stopped = true
      clearTimeout(t)
    }
  }, [load, ms])
}

const KEY = 'twoleaf.operator'
export const loadOperator = (): Operator => {
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) || '')
    if (parsed && typeof parsed.actor === 'string' && typeof parsed.role === 'string') return parsed
  } catch {
    // default below
  }
  return { actor: 'nadia@kolapata.example', role: 'sre-oncall' }
}
export const saveOperator = (o: Operator) => localStorage.setItem(KEY, JSON.stringify(o))

export const pct = (x: number | undefined | null, d = 2) =>
  x == null || Number.isNaN(x) ? '–' : `${(x * 100).toFixed(d)}%`

export const num = (x: number | undefined | null, d = 1) =>
  x == null || Number.isNaN(x) ? '–' : x.toFixed(d)

export const intFmt = (x: number | undefined | null) =>
  x == null || Number.isNaN(x) ? '–' : Math.round(x).toLocaleString()

export function fmtTime(iso?: string | null): string {
  if (!iso) return '–'
  if (iso.length >= 19) return iso.slice(11, 19)
  return iso
}

export function fmtShortTime(iso?: string | null): string {
  if (!iso) return '–'
  if (iso.length >= 16) return iso.slice(11, 16)
  return iso
}

export function relAge(iso?: string | null): string {
  if (!iso) return ''
  const ms = Date.now() - new Date(iso).getTime()
  if (Number.isNaN(ms) || ms < 0) return 'just now'
  const sec = Math.floor(ms / 1000)
  if (sec < 45) return 'just now'
  const min = Math.floor(sec / 60)
  if (min < 60) return `${min}m ago`
  const hr = Math.floor(min / 60)
  if (hr < 24) return `${hr}h ago`
  return `${Math.floor(hr / 24)}d ago`
}

const SOURCE_LABELS: Record<string, string> = {
  git: 'Git',
  gitops: 'GitOps',
  k8s_audit: 'Kubernetes audit',
  feature_flag: 'Feature flags',
  feature_flags: 'Feature flags',
  flags: 'Feature flags',
}

export function formatSourceName(key: string): string {
  return SOURCE_LABELS[key] ?? key.replace(/_/g, ' ')
}

export function modelFallbackLabel(detail: string): string {
  return detail.replace(/\bclaude(?=:)/g, 'API')
}

const ACTION_LABELS: Record<string, string> = {
  open_revert_pr: 'revert PR',
  roll_back: 'rollback',
  patch_live: 'live patch',
  shed_load: 'load shedding',
  refresh: 'pod restart',
  escalate: 'hand-over to an engineer',
}

/** `open_revert_pr` -> `revert PR`: action kinds as people say them. */
export const actionLabel = (kind: string) => ACTION_LABELS[kind] ?? kind.replace(/_/g, ' ')

/** `HumanRecencyGuard` -> `Human recency guard`. */
export const guardLabel = (g?: string) =>
  g ? `${g.replace(/Guard$/, '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/ ([A-Z])/g, (_, c) => ` ${c.toLowerCase()}`)} guard` : 'The safety chain'

/** A guard's reason with action kinds spelled out. */
export const plainReason = (r = '') =>
  r
    .replace(/\b(open_revert_pr|roll_back|patch_live|shed_load)\b/g, (k) => actionLabel(k))
    // trafficPolicy.connectionPool.tcp.maxConnections -> maxConnections (emails and hosts have fewer dots)
    .replace(/(?<![@\w.])(?:[A-Za-z][\w-]*\.){2,}([A-Za-z]\w*)\b/g, '$1')

/** Turn API error `detail` into concise plain-English bullets instead of a raw JSON dump. */
export function describeApiError(body: any): { headline: string; details: string[] } {
  if (!body || typeof body !== 'object') {
    return { headline: 'Request did not complete.', details: [] }
  }
  const headline = typeof body.message === 'string' && body.message ? body.message : String(body.error ?? 'Action refused')
  const d = body.detail
  const details: string[] = []
  if (d && typeof d === 'object') {
    if (d.guard) details.push(`Guard: ${d.guard}`)
    if (d.author) details.push(`Changed by ${d.author}${d.age_min != null ? ` (${d.age_min} min ago)` : ''}`)
    if (d.controller) details.push(`Controller: ${d.controller}${d.app ? ` (${d.app})` : ''}`)
    if (Array.isArray(d.held_by_roles) && d.held_by_roles.length) {
      details.push(`Allowed roles: ${d.held_by_roles.join(', ')}`)
    }
    if (d.approver_role) details.push(`Needs approval from role: ${d.approver_role}`)
    if (d.current_state) details.push(`Current incident state: ${d.current_state}`)
    if (d.offer) details.push(`Next step: ${d.offer}`)
    if (Array.isArray(d.fields) && d.fields.length) details.push(`Missing or invalid fields: ${d.fields.join(', ')}`)
    if (Array.isArray(d.failed) && d.failed.length) details.push(`Telemetry paths: ${d.failed.join('; ')}`)
    if (d.mode === 'read-only') details.push('Platform is read-only: nothing was executed')
    if (d.reason && details.length === 0) details.push(String(d.reason))
  }
  return { headline, details }
}

/** Role permissions mirrored from config/policy.yaml for proactive UI disabling & helpful tooltips. */
const ROLE_PERMISSIONS: Record<string, Set<string>> = {
  'sre-oncall': new Set(['confirm_attribution', 'approve', 'execute', 'verify', 'close', 'set_autonomy', 'set_slo', 'kill_switch']),
  'service-owner': new Set(['confirm_attribution', 'approve', 'verify']),
  automation: new Set(['execute']),
  viewer: new Set([]),
}

export function canRole(role: string, permission: string): boolean {
  return ROLE_PERMISSIONS[role]?.has(permission) ?? false
}

export function rolesFor(permission: string): string {
  return Object.entries(ROLE_PERMISSIONS)
    .filter(([, perms]) => perms.has(permission))
    .map(([r]) => r)
    .join(' or ')
}

export function severityRank(level: string): number {
  if (level === 'SEV-1') return 0
  if (level === 'SEV-2') return 1
  if (level === 'SEV-3') return 2
  return 3
}
