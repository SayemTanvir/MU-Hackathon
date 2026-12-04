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
      step={1}
      tour="observe"
      title="What is happening"
      subtitle={`How many users fail, measured from ${
        isSeries
          ? `72 hours of stored traffic (${obs.points ? `${intFmt(obs.points)} one-minute points` : 'one-minute points'})`
          : `the last ${obs.window_minutes ?? 5} minutes of stored traffic`
      }. The goal is ${pct(obs.objective, 1)} of requests succeeding.`}
      right={
        obs.onset ? (
          <span className="inline-flex items-center gap-1.5 rounded-md bg-wash px-2.5 py-1 font-mono text-xs text-body ring-1 ring-line-strong">
            <ClockIcon className="h-3.5 w-3.5 text-muted" />
            onset {fmtTime(obs.onset)}
          </span>
        ) : undefined
      }
    >
      {/* Plain-language lead */}
      <p className="max-w-[74ch] text-base leading-relaxed text-ink">{headline}</p>

      {/* Gray failure callout when latency fires without availability */}
      {isGrayFailure && (
        <div className="mt-4 flex items-start gap-3 rounded-lg border border-sun-200 bg-sun-50 px-4 py-3 text-sm text-sun-800">
          <AlertIcon className="mt-0.5 h-4 w-4 shrink-0 text-sun-600" />
          <div>
            <span className="font-semibold text-sun-800">Requests succeed, but slowly: gray failure.</span>{' '}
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
        <div className="mt-6 border-t border-line pt-5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-muted">
              Truth waterfall · from raw dashboard to user-visible SLI
            </h3>
            <span className="text-xs text-muted">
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
                    activeImpact ? 'bg-wash ring-1 ring-line-strong' : 'bg-white'
                  }`}
                >
                  <div className="min-w-0">
                    <span className="font-mono font-medium text-body">{r.rule}</span>
                    <span className="ml-2 text-muted">{r.why}</span>
                  </div>
                  <div className="flex items-center gap-4 font-mono tabular-nums">
                    <span className={activeImpact ? 'font-semibold text-sun-600' : 'text-muted'}>
                      −{intFmt(r.requests)} req
                    </span>
                    <span className="text-muted" title="SLI error rate if this exclusion were turned off">
                      without rule: <strong className="text-body">{pct(without)}</strong>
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
                <div className="rounded-lg bg-wash px-3.5 py-2.5 text-xs ring-1 ring-line-strong">
                  <div className="font-semibold text-sun-600">Canary traffic (judged separately)</div>
                  <div className="mt-1 font-mono tabular-nums text-ink">
                    {intFmt(obs.canary.errors)} / {intFmt(obs.canary.total)} failing ({pct(obs.canary.rate, 1)})
                  </div>
                </div>
              )}
              {obs.shed.requests > 0 && (
                <div className="rounded-lg bg-wash px-3.5 py-2.5 text-xs ring-1 ring-line-strong">
                  <div className="font-semibold text-sun-600">Mesh rate-limit shedding</div>
                  <div className="mt-1 font-mono tabular-nums text-ink">
                    {intFmt(obs.shed.requests)} requests shed ({pct(obs.shed.rate, 1)}) — 429 RL, not app 503
                  </div>
                </div>
              )}
              {amp && (
                <div className="rounded-lg bg-wash px-3.5 py-2.5 text-xs ring-1 ring-line-strong sm:col-span-2">
                  <div className="font-semibold text-body">Retry amplification (charged on user-visible rate)</div>
                  <div className="mt-1 flex flex-wrap gap-x-5 gap-y-1 font-mono tabular-nums text-soft">
                    <span>
                      load amplification <strong className="text-ink">{num(amp.corrected.load_amplification, 2)}×</strong>
                    </span>
                    <span>
                      attempts/failed req <strong className="text-ink">{num(amp.corrected.attempts_per_failed_request, 1)}</strong>
                    </span>
                    <span>
                      failed attempt rate <strong className="text-ink">{pct(amp.corrected.failed_attempt_rate, 1)}</strong>
                    </span>
                    {amp.counters && (
                      <span className="text-muted">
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
        <div className="mt-5 border-t border-line pt-4">
          <div className="flex items-center justify-between text-xs text-muted">
            <span>72-hour minute quality ({intFmt(obs.timeslices.minutes - obs.timeslices.bad_minutes)} good · {intFmt(obs.timeslices.bad_minutes)} bad)</span>
            <span className="font-mono tabular-nums text-body">{pct(obs.timeslices.good_fraction, 2)} good</span>
          </div>
          <div className="mt-2 flex h-2 w-full overflow-hidden rounded-full bg-wash">
            <div
              className="bg-leaf-500"
              style={{ width: `${Math.max(0, Math.min(100, obs.timeslices.good_fraction * 100))}%` }}
            />
            <div
              className="bg-clay-500"
              style={{ width: `${Math.max(0, Math.min(100, (1 - obs.timeslices.good_fraction) * 100))}%` }}
            />
          </div>
        </div>
      )}

      {/* Multi-window Burn Ladder */}
      <div className="mt-6 border-t border-line pt-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-muted">
            Multi-window burn ladder (both short and long windows must exceed factor)
          </h3>
          {!isSeries && (
            <div className="flex items-center gap-1 rounded-lg bg-canvas p-0.5 text-xs ring-1 ring-line">
              <button
                type="button"
                onClick={() => setAssumptionView('active')}
                className={`rounded-md px-2.5 py-1 transition-colors ${
                  assumptionView === 'active' ? 'bg-wash-strong text-ink' : 'text-muted hover:text-body'
                }`}
              >
                Active ({obs.active_assumption})
              </button>
              <button
                type="button"
                onClick={() => setAssumptionView('compare')}
                className={`rounded-md px-2.5 py-1 transition-colors ${
                  assumptionView === 'compare' ? 'bg-wash-strong text-ink' : 'text-muted hover:text-body'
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
        <div className="mt-6 flex flex-wrap gap-2.5 border-t border-line pt-5">
          {obs.no_data?.map((g, i) => (
            <div
              key={`gap-${i}`}
              className="inline-flex items-center gap-2 rounded-lg border border-sun-200 bg-sun-50 px-3 py-2 text-xs text-sun-600"
              title={g.alert}
            >
              <AlertIcon className="h-3.5 w-3.5 shrink-0" />
              <span>
                <strong>No-data alert</strong>{' '}
                <span className="font-mono tabular-nums">
                  {fmtShortTime(g.from)}–{fmtShortTime(g.to)} ({g.minutes} min)
                </span>
                <span className="ml-1.5 text-sun-700">· scrape gap is not recovery</span>
              </span>
            </div>
          ))}
          {obs.counter_resets?.map((r, i) => (
            <div
              key={`reset-${i}`}
              className="inline-flex items-center gap-2 rounded-lg bg-wash px-3 py-2 text-xs text-soft ring-1 ring-line"
              title={r.series}
            >
              <InfoIcon className="h-3.5 w-3.5 shrink-0 text-leaf-600" />
              <span>
                Counter reset at <span className="font-mono tabular-nums text-ink">{fmtShortTime(r.at)}</span>
                <span className="ml-1.5 text-muted">· pod restarted; counted correctly</span>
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
          <div className="mt-6 grid gap-5 border-t border-line pt-5 lg:grid-cols-3">
            {/* Latency SLI */}
            {obs.latency && obs.latency.length > 0 && (
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-muted">
                  Latency SLI by route
                </h3>
                <div className="mt-2.5 space-y-2">
                  {obs.latency.map((l) => (
                    <div
                      key={l.route}
                      className={`rounded-lg px-3 py-2.5 text-xs ${
                        l.fires
                          ? 'bg-sun-50 ring-1 ring-sun-200'
                          : 'bg-white ring-1 ring-line'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-medium text-ink">{l.route}</span>
                        {l.fires ? (
                          <span className="inline-flex items-center gap-1 font-mono text-xs font-semibold text-sun-600">
                            <AlertIcon className="h-3 w-3" /> FIRES
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 font-mono text-xs text-leaf-600">
                            <CheckIcon className="h-3 w-3" /> ok
                          </span>
                        )}
                      </div>
                      <div className="mt-1.5 flex items-center justify-between font-mono tabular-nums text-soft">
                        <span>slow (&gt;{l.threshold_ms} ms): <strong className="text-ink">{pct(l.slow_share_now, 1)}</strong></span>
                        {l.slow_share_baseline != null && (
                          <span className="text-muted">base {pct(l.slow_share_baseline, 1)}</span>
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
                <h3 className="text-xs font-semibold uppercase tracking-wider text-muted">
                  Per-merchant SLI
                </h3>
                <div className="mt-2.5 space-y-2">
                  {obs.merchants.map((m) => (
                    <div
                      key={m.merchant}
                      className={`rounded-lg px-3 py-2.5 text-xs ${
                        m.fires
                          ? 'bg-clay-50 ring-1 ring-clay-200'
                          : 'bg-white ring-1 ring-line'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-semibold text-ink">{m.merchant}</span>
                        <span
                          className={`font-mono font-semibold tabular-nums ${
                            m.fires ? 'text-clay-600' : 'text-leaf-600'
                          }`}
                        >
                          {pct(m.rate, 0)} fail
                        </span>
                      </div>
                      <div className="mt-1 font-mono text-xs tabular-nums text-soft">
                        {intFmt(m.errors)} / {intFmt(m.total)} req ({m.window_min} min)
                      </div>
                      {m.note && (
                        <div className="mt-1 text-xs text-sun-600">{m.note}</div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Low-Traffic Guard */}
            {obs.low_traffic && obs.low_traffic.length > 0 && (
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-muted">
                  Low-traffic guard
                </h3>
                <div className="mt-2.5 space-y-2">
                  {obs.low_traffic.map((lt) => (
                    <div
                      key={lt.route}
                      className="rounded-lg bg-white px-3 py-2.5 text-xs ring-1 ring-line"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-medium text-ink">{lt.route}</span>
                        {lt.guarded && (
                          <span className="inline-flex items-center gap-1 rounded bg-wash-strong px-1.5 py-0.5 font-mono text-xs font-semibold uppercase text-leaf-600">
                            <ShieldIcon className="h-3 w-3" /> guarded
                          </span>
                        )}
                      </div>
                      <div className="mt-1 text-xs text-muted">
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
      ? 'text-clay-600'
      : tone === 'warn'
        ? 'text-sun-600'
        : tone === 'good'
          ? 'text-leaf-600'
          : 'text-ink'
  return (
    <div className="rounded-lg bg-white px-4 py-3 ring-1 ring-line">
      <div className="text-xs text-muted">{label}</div>
      <div className={`mt-1 font-mono text-2xl font-semibold tabular-nums tracking-tight ${valueCls}`}>{value}</div>
      <div className="mt-1 font-mono text-xs tabular-nums text-muted">{detail}</div>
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
      ? 'bg-clay-500'
      : tone === 'good'
        ? 'bg-leaf-500'
        : 'bg-faint'
  return (
    <div className="rounded-lg bg-white px-3 py-2.5 ring-1 ring-line">
      <div className="flex items-center justify-between gap-3 text-xs">
        <span className={muted ? 'text-soft' : 'font-semibold text-ink'}>{label}</span>
        <span className="font-mono tabular-nums">
          <strong className={tone === 'bad' ? 'text-clay-600' : tone === 'good' ? 'text-leaf-600' : 'text-ink'}>
            {pct(rate)}
          </strong>{' '}
          <span className="text-muted">({sub})</span>
        </span>
      </div>
      <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-wash">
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
    <div className={`mt-2.5 overflow-x-auto rounded-lg bg-white p-3 ring-1 ${highlighted ? 'ring-leaf-500/45' : 'ring-line'}`}>
      {caption && <div className="mb-2 text-xs text-soft">{caption}</div>}
      <table className="w-full text-left text-xs">
        <thead>
          <tr className="border-b border-line text-muted">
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
            <tr key={t.tier} className="border-t border-line">
              <td className="py-2 pr-3 text-body">
                T{t.tier} <span className="text-muted">({t.action})</span>
              </td>
              {showWindows && (
                <td className="py-2 pr-3 text-muted">
                  {t.short_min ?? '–'}m / {t.long_min ?? '–'}m
                </td>
              )}
              <td className="py-2 pr-3 text-right text-soft">{num(t.threshold, 1)}×</td>
              <td className={`py-2 pr-3 text-right ${t.burn_short > t.threshold ? 'text-sun-600' : 'text-soft'}`}>
                {num(t.burn_short, 1)}×
              </td>
              <td className={`py-2 pr-3 text-right ${t.burn_long > t.threshold ? 'text-sun-600' : 'text-soft'}`}>
                {num(t.burn_long, 1)}×
              </td>
              <td className="py-2 pr-3 text-right">
                {t.fires ? (
                  <span className="inline-flex items-center gap-1 rounded bg-clay-500/15 px-1.5 py-0.5 text-xs font-semibold text-clay-600">
                    <AlertIcon className="h-3 w-3" /> FIRES
                  </span>
                ) : (
                  <span className="text-muted">clear</span>
                )}
              </td>
              {!showWindows && (
                <td className="py-2 text-right text-soft">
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
