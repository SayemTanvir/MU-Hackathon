import { useState } from 'react'
import { fmtShortTime, fmtTime, intFmt, num, pct } from '../api'
import { AlertIcon, CheckIcon, ClockIcon, InfoIcon, ShieldIcon } from '../Icons'
import type { IncidentDetail } from '../types'
import { More, Surface } from '../ui'

export function buildWhatIsHappeningSentence(inc: IncidentDetail): string {
  const obs = inc.analysis.observe
  const uv = obs.user_visible
  const latFiring = (obs.latency ?? []).filter((l) => l.fires)
  const merchFiring = (obs.merchants ?? []).filter((m) => m.fires)
  const availFiring = (obs.tiers.data_only ?? []).some((t) => t.fires) || uv.burn_rate >= 1

  if (obs.kind === 'series') {
    if (!availFiring && latFiring.length > 0) {
      const top = latFiring[0]
      return `Requests succeed, but slowly (gray failure): ${pct(top.slow_share_now, 1)} of ${top.route} requests exceeded ${top.threshold_ms} ms while availability stays healthy.`
    }
    if (!availFiring && merchFiring.length > 0) {
      const m = merchFiring[0]
      return `Overall traffic looks healthy (${pct(uv.rate)} errors), but merchant ${m.merchant} is failing ${pct(m.rate, 0)} of its requests inside the aggregate.`
    }
    if (!availFiring) {
      return `Users see ${pct(uv.rate)} failures (${intFmt(uv.errors)} of ${intFmt(uv.total)} requests in the last ${uv.window_minutes ?? 5} min) — within the error budget.`
    }
    return `Users see ${pct(uv.rate, 1)} failures (${intFmt(uv.errors)} of ${intFmt(uv.total)} requests), burning the monthly error budget ${num(uv.burn_rate, 1)}× too fast.`
  }

  // Part I per-request reading
  if (obs.canary.errors > uv.errors && uv.burn_rate < 1) {
    return `${intFmt(obs.canary.errors)} canary requests failed (${pct(obs.canary.rate, 0)}), while stable users see only ${pct(uv.rate)} errors (${num(uv.burn_rate, 1)}× burn — within budget).`
  }
  if (obs.shed.requests > 0 && uv.burn_rate < 1) {
    return `The mesh rate limiter shed ${intFmt(obs.shed.requests)} requests (${pct(obs.shed.rate, 1)}) before they reached the app; un-shed user traffic sees ${pct(uv.rate)} errors.`
  }
  if (uv.burn_rate >= 1) {
    return `Users see ${pct(uv.rate, 1)} failures (${intFmt(uv.errors)} of ${intFmt(uv.total)} requests), burning the monthly error budget ${num(uv.burn_rate, 1)}× too fast.`
  }
  return `Users see ${pct(uv.rate)} failures (${intFmt(uv.errors)} of ${intFmt(uv.total)} requests), within the error budget.`
}

export function ObserveSection({ inc }: { inc: IncidentDetail }) {
  const obs = inc.analysis.observe
  const amp = inc.analysis.amplification
  const isSeries = obs.kind === 'series'
  const [assumptionView, setAssumptionView] = useState<'active' | 'compare'>('active')

  const uv = obs.user_visible
  const burnTone: 'bad' | 'warn' | 'good' =
    uv.burn_rate >= 14.4 ? 'bad' : uv.burn_rate >= 1 ? 'warn' : 'good'

  const latFiring = (obs.latency ?? []).filter((l) => l.fires)
  const availFiring = (obs.tiers.data_only ?? []).some((t) => t.fires)
  const isGrayFailure = isSeries && latFiring.length > 0 && !availFiring

  const headline = buildWhatIsHappeningSentence(inc)

  return (
    <Surface
      title="What is happening"
      subtitle={
        isSeries
          ? `72-hour counter view · ${obs.points ? `${intFmt(obs.points)} one-minute points` : '1-minute resolution'} · objective ${pct(obs.objective, 1)}`
          : `Edge user-visible SLI · ${obs.window_minutes ?? 5}-minute window · objective ${pct(obs.objective, 1)}`
      }
      right={
        obs.onset ? (
          <span className="inline-flex items-center gap-1.5 rounded-md bg-[#f1f5f3] px-2.5 py-1 font-mono text-xs text-[#1f2a24] ring-1 ring-[#d3ddd7]">
            <ClockIcon className="h-3.5 w-3.5 text-[#66736b]" />
            onset {fmtTime(obs.onset)}
          </span>
        ) : undefined
      }
    >
      {/* Plain-language lead */}
      <p className="max-w-[74ch] text-base leading-relaxed text-[#101814]">{headline}</p>

      {/* Gray failure callout when latency fires without availability */}
      {isGrayFailure && (
        <div className="mt-4 flex items-start gap-3 rounded-lg border border-[#fde68a] bg-[#fffbeb] px-4 py-3 text-sm text-[#78350f]">
          <AlertIcon className="mt-0.5 h-4 w-4 shrink-0 text-[#b45309]" />
          <div>
            <span className="font-semibold text-[#78350f]">Requests succeed, but slowly: gray failure.</span>{' '}
            Availability stays green while user latency crosses the SLO threshold on{' '}
            <span className="font-mono">{latFiring.map((l) => l.route).join(', ')}</span>.
          </div>
        </div>
      )}

      {/* Key numbers strip */}
      <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <MetricCell
          label="User-visible error rate"
          value={pct(uv.rate)}
          detail={`${intFmt(uv.errors)} of ${intFmt(uv.total)} requests`}
          tone={uv.rate > obs.budget_fraction ? 'bad' : 'good'}
        />
        <MetricCell
          label="Error budget burn"
          value={`${num(uv.burn_rate, 1)}×`}
          detail={`vs ${pct(obs.objective, 1)} SLO (${pct(obs.budget_fraction, 2)} allowed)`}
          tone={burnTone}
        />
        <MetricCell
          label={`${obs.budget.window_days}-day budget used`}
          value={pct(obs.budget.consumed_fraction, 2)}
          detail={`${intFmt(obs.budget.consumed_errors)} / ${intFmt(obs.budget.allowed_errors)} errors`}
          tone={obs.budget.consumed_fraction >= 0.05 ? 'warn' : 'default'}
        />
        {isSeries && obs.timeslices ? (
          <MetricCell
            label="Bad minutes (timeslices)"
            value={`${intFmt(obs.timeslices.bad_minutes)} / ${intFmt(obs.timeslices.minutes)}`}
            detail={`${pct(obs.timeslices.good_fraction, 1)} good minutes`}
            tone={obs.timeslices.bad_minutes > 0 ? 'warn' : 'good'}
          />
        ) : (
          <MetricCell
            label="Raw dashboard rate"
            value={pct(obs.raw.rate)}
            detail={`${intFmt(obs.raw.errors)} of ${intFmt(obs.raw.total)} attempts`}
            tone={Math.abs(obs.raw.rate - uv.rate) > 0.005 ? 'warn' : 'default'}
          />
        )}
      </div>

      <More label="how it was measured (burn rate, exclusions, per-route and per-merchant checks)">
      {/* Part I: Truth Waterfall + Exclusions */}
      {!isSeries && obs.removed && obs.removed.length > 0 && (
        <div className="mt-6 border-t border-[#e3e9e5] pt-5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[#66736b]">
              Truth waterfall · from raw dashboard to user-visible SLI
            </h3>
            <span className="text-xs text-[#66736b]">
              Each exclusion removes non-user noise and shows the rate without it
            </span>
          </div>

          <div className="mt-3 space-y-2">
            <WaterfallBar label="Raw (all attempts)" rate={obs.raw.rate} sub={`${intFmt(obs.raw.errors)} / ${intFmt(obs.raw.total)}`} muted />
            {obs.removed.map((r) => {
              const without = obs.without_rule?.[r.rule]
              const activeImpact = r.requests > 0
              return (
                <div
                  key={r.rule}
                  className={`flex flex-wrap items-center justify-between gap-3 rounded-lg px-3 py-2 text-xs ${
                    activeImpact ? 'bg-[#f1f5f3] ring-1 ring-[#d3ddd7]' : 'bg-[#ffffff]'
                  }`}
                >
                  <div className="min-w-0">
                    <span className="font-mono font-medium text-[#1f2a24]">{r.rule}</span>
                    <span className="ml-2 text-[#66736b]">{r.why}</span>
                  </div>
                  <div className="flex items-center gap-4 font-mono tabular-nums">
                    <span className={activeImpact ? 'font-semibold text-[#b45309]' : 'text-[#7c8a82]'}>
                      −{intFmt(r.requests)} req
                    </span>
                    <span className="text-[#66736b]" title="SLI error rate if this exclusion were turned off">
                      without rule: <strong className="text-[#1f2a24]">{pct(without)}</strong>
                    </span>
                  </div>
                </div>
              )
            })}
            <WaterfallBar
              label="User-visible SLI (final)"
              rate={uv.rate}
              sub={`${intFmt(uv.errors)} / ${intFmt(uv.total)}`}
              tone={uv.burn_rate >= 1 ? 'bad' : 'good'}
            />
          </div>

          {/* Canary, Mesh Shed, and Retry Amplification highlights */}
          {(obs.canary.total > 0 || obs.shed.requests > 0 || amp) && (
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              {obs.canary.total > 0 && (
                <div className="rounded-lg bg-[#f1f5f3] px-3.5 py-2.5 text-xs ring-1 ring-[#d3ddd7]">
                  <div className="font-semibold text-[#b45309]">Canary traffic (judged separately)</div>
                  <div className="mt-1 font-mono tabular-nums text-[#101814]">
                    {intFmt(obs.canary.errors)} / {intFmt(obs.canary.total)} failing ({pct(obs.canary.rate, 1)})
                  </div>
                </div>
              )}
              {obs.shed.requests > 0 && (
                <div className="rounded-lg bg-[#f1f5f3] px-3.5 py-2.5 text-xs ring-1 ring-[#d3ddd7]">
                  <div className="font-semibold text-[#b45309]">Mesh rate-limit shedding</div>
                  <div className="mt-1 font-mono tabular-nums text-[#101814]">
                    {intFmt(obs.shed.requests)} requests shed ({pct(obs.shed.rate, 1)}) — 429 RL, not app 503
                  </div>
                </div>
              )}
              {amp && (
                <div className="rounded-lg bg-[#f1f5f3] px-3.5 py-2.5 text-xs ring-1 ring-[#d3ddd7] sm:col-span-2">
                  <div className="font-semibold text-[#1f2a24]">Retry amplification (charged on user-visible rate)</div>
                  <div className="mt-1 flex flex-wrap gap-x-5 gap-y-1 font-mono tabular-nums text-[#3f4a44]">
                    <span>
                      load amplification <strong className="text-[#101814]">{num(amp.corrected.load_amplification, 2)}×</strong>
                    </span>
                    <span>
                      attempts/failed req <strong className="text-[#101814]">{num(amp.corrected.attempts_per_failed_request, 1)}</strong>
                    </span>
                    <span>
                      failed attempt rate <strong className="text-[#101814]">{pct(amp.corrected.failed_attempt_rate, 1)}</strong>
                    </span>
                    {amp.counters && (
                      <span className="text-[#66736b]">
                        ({intFmt(amp.counters.upstream_rq_retry)} retries / {intFmt(amp.counters.upstream_rq_total)} total)
                      </span>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Part II: Timeslices visual bar */}
      {isSeries && obs.timeslices && obs.timeslices.minutes > 0 && (
        <div className="mt-5 border-t border-[#e3e9e5] pt-4">
          <div className="flex items-center justify-between text-xs text-[#66736b]">
            <span>72-hour minute quality ({intFmt(obs.timeslices.minutes - obs.timeslices.bad_minutes)} good · {intFmt(obs.timeslices.bad_minutes)} bad)</span>
            <span className="font-mono tabular-nums text-[#1f2a24]">{pct(obs.timeslices.good_fraction, 2)} good</span>
          </div>
          <div className="mt-2 flex h-2 w-full overflow-hidden rounded-full bg-[#f1f5f3]">
            <div
              className="bg-[#16a34a]"
              style={{ width: `${Math.max(0, Math.min(100, obs.timeslices.good_fraction * 100))}%` }}
            />
            <div
              className="bg-[#dc2626]"
              style={{ width: `${Math.max(0, Math.min(100, (1 - obs.timeslices.good_fraction) * 100))}%` }}
            />
          </div>
        </div>
      )}

      {/* Multi-window Burn Ladder */}
      <div className="mt-6 border-t border-[#e3e9e5] pt-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[#66736b]">
            Multi-window burn ladder (both short and long windows must exceed factor)
          </h3>
          {!isSeries && (
            <div className="flex items-center gap-1 rounded-lg bg-[#f6f8f7] p-0.5 text-xs ring-1 ring-[#e3e9e5]">
              <button
                type="button"
                onClick={() => setAssumptionView('active')}
                className={`rounded-md px-2.5 py-1 transition-colors ${
                  assumptionView === 'active' ? 'bg-[#e8efeb] text-[#101814]' : 'text-[#66736b] hover:text-[#1f2a24]'
                }`}
              >
                Active ({obs.active_assumption})
              </button>
              <button
                type="button"
                onClick={() => setAssumptionView('compare')}
                className={`rounded-md px-2.5 py-1 transition-colors ${
                  assumptionView === 'compare' ? 'bg-[#e8efeb] text-[#101814]' : 'text-[#66736b] hover:text-[#1f2a24]'
                }`}
              >
                Compare both readings
              </button>
            </div>
          )}
        </div>

        {isSeries ? (
          <TierTable tiers={obs.tiers.data_only} showWindows />
        ) : assumptionView === 'active' ? (
          <TierTable
            tiers={obs.active_assumption === 'clean_prior' ? obs.tiers.clean_prior : obs.tiers.data_only}
            caption={
              obs.active_assumption === 'clean_prior'
                ? 'clean_prior: unseen part of long window assumed healthy (corrected reading)'
                : 'data_only: held 5-minute window treated as full window (Part I reading)'
            }
          />
        ) : (
          <div className="mt-3 grid gap-4 lg:grid-cols-2">
            <TierTable
              tiers={obs.tiers.clean_prior}
              caption="clean_prior · unseen prior window assumed healthy"
              highlighted={obs.active_assumption === 'clean_prior'}
            />
            <TierTable
              tiers={obs.tiers.data_only}
              caption="data_only · held 5 min treated as whole window"
              highlighted={obs.active_assumption === 'data_only'}
            />
          </div>
        )}
      </div>

      {/* Part II Signal Health: No-Data Gaps & Counter Resets */}
      {isSeries && ((obs.no_data && obs.no_data.length > 0) || (obs.counter_resets && obs.counter_resets.length > 0)) && (
        <div className="mt-6 flex flex-wrap gap-2.5 border-t border-[#e3e9e5] pt-5">
          {obs.no_data?.map((g, i) => (
            <div
              key={`gap-${i}`}
              className="inline-flex items-center gap-2 rounded-lg border border-[#fde68a] bg-[#fffbeb] px-3 py-2 text-xs text-[#b45309]"
              title={g.alert}
            >
              <AlertIcon className="h-3.5 w-3.5 shrink-0" />
              <span>
                <strong>No-data alert</strong>{' '}
                <span className="font-mono tabular-nums">
                  {fmtShortTime(g.from)}–{fmtShortTime(g.to)} ({g.minutes} min)
                </span>
                <span className="ml-1.5 text-[#854d0e]">· scrape gap is not recovery</span>
              </span>
            </div>
          ))}
          {obs.counter_resets?.map((r, i) => (
            <div
              key={`reset-${i}`}
              className="inline-flex items-center gap-2 rounded-lg bg-[#f1f5f3] px-3 py-2 text-xs text-[#3f4a44] ring-1 ring-[#e3e9e5]"
              title={r.series}
            >
              <InfoIcon className="h-3.5 w-3.5 shrink-0 text-[#15803d]" />
              <span>
                Counter reset at <span className="font-mono tabular-nums text-[#101814]">{fmtShortTime(r.at)}</span>
                <span className="ml-1.5 text-[#66736b]">· pod restarted; counted correctly</span>
              </span>
            </div>
          ))}
        </div>
      )}

      {/* Part II: Latency SLI, Per-Merchant SLI, and Low-Traffic Guards */}
      {isSeries &&
        ((obs.latency && obs.latency.length > 0) ||
          (obs.merchants && obs.merchants.length > 0) ||
          (obs.low_traffic && obs.low_traffic.length > 0)) && (
          <div className="mt-6 grid gap-5 border-t border-[#e3e9e5] pt-5 lg:grid-cols-3">
            {/* Latency SLI */}
            {obs.latency && obs.latency.length > 0 && (
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[#66736b]">
                  Latency SLI by route
                </h3>
                <div className="mt-2.5 space-y-2">
                  {obs.latency.map((l) => (
                    <div
                      key={l.route}
                      className={`rounded-lg px-3 py-2.5 text-xs ${
                        l.fires
                          ? 'bg-[#fffbeb] ring-1 ring-[#fde68a]'
                          : 'bg-[#ffffff] ring-1 ring-[#e3e9e5]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-medium text-[#101814]">{l.route}</span>
                        {l.fires ? (
                          <span className="inline-flex items-center gap-1 font-mono text-xs font-semibold text-[#b45309]">
                            <AlertIcon className="h-3 w-3" /> FIRES
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 font-mono text-xs text-[#15803d]">
                            <CheckIcon className="h-3 w-3" /> ok
                          </span>
                        )}
                      </div>
                      <div className="mt-1.5 flex items-center justify-between font-mono tabular-nums text-[#3f4a44]">
                        <span>slow (&gt;{l.threshold_ms} ms): <strong className="text-[#101814]">{pct(l.slow_share_now, 1)}</strong></span>
                        {l.slow_share_baseline != null && (
                          <span className="text-[#66736b]">base {pct(l.slow_share_baseline, 1)}</span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Per-Merchant SLI */}
            {obs.merchants && obs.merchants.length > 0 && (
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[#66736b]">
                  Per-merchant SLI
                </h3>
                <div className="mt-2.5 space-y-2">
                  {obs.merchants.map((m) => (
                    <div
                      key={m.merchant}
                      className={`rounded-lg px-3 py-2.5 text-xs ${
                        m.fires
                          ? 'bg-[#fef2f2] ring-1 ring-[#fecaca]'
                          : 'bg-[#ffffff] ring-1 ring-[#e3e9e5]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-semibold text-[#101814]">{m.merchant}</span>
                        <span
                          className={`font-mono font-semibold tabular-nums ${
                            m.fires ? 'text-[#b91c1c]' : 'text-[#15803d]'
                          }`}
                        >
                          {pct(m.rate, 0)} fail
                        </span>
                      </div>
                      <div className="mt-1 font-mono text-xs tabular-nums text-[#3f4a44]">
                        {intFmt(m.errors)} / {intFmt(m.total)} req ({m.window_min} min)
                      </div>
                      {m.note && (
                        <div className="mt-1 text-xs text-[#b45309]">{m.note}</div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Low-Traffic Guard */}
            {obs.low_traffic && obs.low_traffic.length > 0 && (
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[#66736b]">
                  Low-traffic guard
                </h3>
                <div className="mt-2.5 space-y-2">
                  {obs.low_traffic.map((lt) => (
                    <div
                      key={lt.route}
                      className="rounded-lg bg-[#ffffff] px-3 py-2.5 text-xs ring-1 ring-[#e3e9e5]"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-medium text-[#101814]">{lt.route}</span>
                        {lt.guarded && (
                          <span className="inline-flex items-center gap-1 rounded bg-[#e8efeb] px-1.5 py-0.5 font-mono text-xs font-semibold uppercase text-[#15803d]">
                            <ShieldIcon className="h-3 w-3" /> guarded
                          </span>
                        )}
                      </div>
                      <div className="mt-1 text-xs text-[#66736b]">
                        {lt.note || `${intFmt(lt.errors)} of ${intFmt(lt.requests)} requests (floor ${lt.floor})`}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </More>
    </Surface>
  )
}

function MetricCell({
  label,
  value,
  detail,
  tone = 'default',
}: {
  label: string
  value: string
  detail: string
  tone?: 'default' | 'good' | 'warn' | 'bad'
}) {
  const valueCls =
    tone === 'bad'
      ? 'text-[#b91c1c]'
      : tone === 'warn'
        ? 'text-[#b45309]'
        : tone === 'good'
          ? 'text-[#15803d]'
          : 'text-[#101814]'
  return (
    <div className="rounded-lg bg-[#ffffff] px-4 py-3 ring-1 ring-[#e3e9e5]">
      <div className="text-xs text-[#66736b]">{label}</div>
      <div className={`mt-1 font-mono text-2xl font-semibold tabular-nums tracking-tight ${valueCls}`}>{value}</div>
      <div className="mt-1 font-mono text-xs tabular-nums text-[#66736b]">{detail}</div>
    </div>
  )
}

function WaterfallBar({
  label,
  rate,
  sub,
  muted,
  tone,
}: {
  label: string
  rate: number
  sub: string
  muted?: boolean
  tone?: 'bad' | 'good'
}) {
  const widthPct = Math.min(100, Math.max(rate > 0 ? 1.5 : 0, rate * 100 * 3.5))
  const barCls =
    tone === 'bad'
      ? 'bg-[#dc2626]'
      : tone === 'good'
        ? 'bg-[#16a34a]'
        : 'bg-[#9aa8a0]'
  return (
    <div className="rounded-lg bg-[#ffffff] px-3 py-2.5 ring-1 ring-[#e3e9e5]">
      <div className="flex items-center justify-between gap-3 text-xs">
        <span className={muted ? 'text-[#3f4a44]' : 'font-semibold text-[#101814]'}>{label}</span>
        <span className="font-mono tabular-nums">
          <strong className={tone === 'bad' ? 'text-[#b91c1c]' : tone === 'good' ? 'text-[#15803d]' : 'text-[#101814]'}>
            {pct(rate)}
          </strong>{' '}
          <span className="text-[#66736b]">({sub})</span>
        </span>
      </div>
      <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[#f1f5f3]">
        <div className={`h-full rounded-full ${barCls}`} style={{ width: `${widthPct}%` }} />
      </div>
    </div>
  )
}

function TierTable({
  tiers,
  caption,
  showWindows,
  highlighted,
}: {
  tiers: IncidentDetail['analysis']['observe']['tiers']['data_only']
  caption?: string
  showWindows?: boolean
  highlighted?: boolean
}) {
  return (
    <div className={`mt-2.5 overflow-x-auto rounded-lg bg-[#ffffff] p-3 ring-1 ${highlighted ? 'ring-[#16a34a]/45' : 'ring-[#e3e9e5]'}`}>
      {caption && <div className="mb-2 text-xs text-[#4d5a52]">{caption}</div>}
      <table className="w-full text-left text-xs">
        <thead>
          <tr className="border-b border-[#e3e9e5] text-[#66736b]">
            <th className="py-1.5 pr-3 font-medium">Tier</th>
            {showWindows && <th className="py-1.5 pr-3 font-medium">Windows</th>}
            <th className="py-1.5 pr-3 text-right font-medium">Threshold</th>
            <th className="py-1.5 pr-3 text-right font-medium">Short burn</th>
            <th className="py-1.5 pr-3 text-right font-medium">Long burn</th>
            <th className="py-1.5 pr-3 text-right font-medium">Status</th>
            {!showWindows && <th className="py-1.5 text-right font-medium">Pages in</th>}
          </tr>
        </thead>
        <tbody className="font-mono tabular-nums">
          {tiers.map((t) => (
            <tr key={t.tier} className="border-t border-[#e3e9e5]">
              <td className="py-2 pr-3 text-[#1f2a24]">
                T{t.tier} <span className="text-[#66736b]">({t.action})</span>
              </td>
              {showWindows && (
                <td className="py-2 pr-3 text-[#66736b]">
                  {t.short_min ?? '–'}m / {t.long_min ?? '–'}m
                </td>
              )}
              <td className="py-2 pr-3 text-right text-[#3f4a44]">{num(t.threshold, 1)}×</td>
              <td className={`py-2 pr-3 text-right ${t.burn_short > t.threshold ? 'text-[#b45309]' : 'text-[#3f4a44]'}`}>
                {num(t.burn_short, 1)}×
              </td>
              <td className={`py-2 pr-3 text-right ${t.burn_long > t.threshold ? 'text-[#b45309]' : 'text-[#3f4a44]'}`}>
                {num(t.burn_long, 1)}×
              </td>
              <td className="py-2 pr-3 text-right">
                {t.fires ? (
                  <span className="inline-flex items-center gap-1 rounded bg-[#dc2626]/15 px-1.5 py-0.5 text-xs font-semibold text-[#b91c1c]">
                    <AlertIcon className="h-3 w-3" /> FIRES
                  </span>
                ) : (
                  <span className="text-[#7c8a82]">clear</span>
                )}
              </td>
              {!showWindows && (
                <td className="py-2 text-right text-[#3f4a44]">
                  {t.minutes_to_fire != null ? `${num(t.minutes_to_fire, 1)} min` : '–'}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
