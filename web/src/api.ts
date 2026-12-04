// Thin client for the TWOLEAF API. Every call reports which API instance answered (X-Twoleaf-Instance).

export type ApiResult<T = unknown> = {
  ok: boolean
  status: number
  body: T
  instance: string | null
  method: string
  path: string
  at: string
}

type Listener = (r: ApiResult) => void
const listeners = new Set<Listener>()
export const onApi = (l: Listener) => {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}

export async function api<T = any>(path: string, method = 'GET', body?: unknown, quiet = false): Promise<ApiResult<T>> {
  let res: Response
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch (e) {
    const r: ApiResult<any> = { ok: false, status: 0, body: { error: 'NETWORK', message: String(e) }, instance: null,
      method, path, at: new Date().toLocaleTimeString() }
    if (!quiet) listeners.forEach((l) => l(r))
    return r
  }
  let parsed: any = null
  try {
    parsed = await res.json()
  } catch {
    parsed = null
  }
  const r: ApiResult<T> = { ok: res.ok, status: res.status, body: parsed, instance: res.headers.get('x-twoleaf-instance'),
    method, path, at: new Date().toLocaleTimeString() }
  if (!quiet || !res.ok) listeners.forEach((l) => l(r as ApiResult))
  return r
}

export type Operator = { actor: string; role: string }
const KEY = 'twoleaf.operator'
export const loadOperator = (): Operator => {
  try {
    return JSON.parse(localStorage.getItem(KEY) || '') as Operator
  } catch {
    return { actor: 'nadia@kolapata.example', role: 'sre-oncall' }
  }
}
export const saveOperator = (o: Operator) => localStorage.setItem(KEY, JSON.stringify(o))

export const pct = (x: number | undefined | null, d = 2) => (x == null ? '–' : `${(x * 100).toFixed(d)}%`)
export const num = (x: number | undefined | null, d = 1) => (x == null ? '–' : x.toFixed(d))
