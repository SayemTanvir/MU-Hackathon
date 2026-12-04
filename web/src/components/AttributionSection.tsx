import { useState } from 'react'
import { canRole, fmtTime, formatSourceName, intFmt, rolesFor } from '../api'
import { AlertIcon, CheckIcon, ChevronIcon, InfoIcon, ShieldIcon, XIcon } from '../Icons'
import type { IncidentDetail, InjectionItem, Operator } from '../types'
import { Button, ConfidenceBadge, CopyButton, Mono, More, SourceBadge, Surface } from '../ui'

export function AttributionSection({
  inc,
  op,
  onAct,
  busy,
}: {
  inc: IncidentDetail
  op: Operator
  onAct: (path: string, method: string, body?: object) => Promise<unknown>
  busy: boolean
}) {
  const [showGroupedSvcs, setShowGroupedSvcs] = useState(false)
  const [expandedInj, setExpandedInj] = useState<Record<number, boolean>>({})

  const an = inc.analysis
  const att = an.attribution
  const cause = att.cause ?? null
  const finding = att.finding ?? att.status
  const blast = an.blast_radius

  // Combine & deduplicate prompt injections from both attribution and incident.ai
  const rawInjections: InjectionItem[] = [
    ...(att.injections ?? []),
    ...(inc.ai?.injections ?? []),
  ]
  const injections: InjectionItem[] = []
  const seenText = new Set<string>()
  for (const item of rawInjections) {
    const key = `${item.where ?? item.source ?? ''}:${item.text.slice(0, 80)}`
    if (!seenText.has(key)) {
      seenText.add(key)
      injections.push(item)
    }
  }

  const canConfirm = canRole(op.role, 'confirm_attribution')
  const confirmAllowedState = ['ATTRIBUTED', 'NEEDS_REVIEW', 'AWAITING_APPROVAL', 'PLANNING'].includes(inc.state)
  // once a plan exists the cause was accepted; confirming is then an optional sign-off, not the next step
  const pastAttribution = inc.state === 'AWAITING_APPROVAL' || inc.state === 'PLANNING'
  const confirmedBy = [...(inc.history ?? [])]
    .reverse()
    .find((e) => e.kind === 'cause_attributed' && e.actor && !e.actor.startsWith('twoleaf'))?.actor

  const discriminatorText =
    att.discriminator ||
    att.distinguishing?.readings?.[an.reading?.startsWith('corrected') ? 'corrected' : 'part1'] ||
    ''

  const isInsufficient = finding === 'INSUFFICIENT_EVIDENCE' || (finding === 'UNATTRIBUTED' && !cause?.object)
  const isNoIncident = finding === 'NO_INCIDENT'
  const isSymptomOnly = finding === 'SYMPTOM_ONLY'

  return (
    <Surface
      title="Why it happened"
      subtitle={
        att.mode
          ? `Failure mechanism: ${att.mode.replace(/_/g, ' ')}${att.mechanism ? ` (${att.mechanism})` : ''}`
          : 'Root-cause attribution across telemetry and change sources'
      }
      right={
        <div className="flex items-center gap-2 text-xs text-[#66736b]">
          <span>Confidence</span>
          <ConfidenceBadge level={att.confidence} />
        </div>
      }
    >
      {/* Prompt Injection Quarantine Card */}
      {injections.length > 0 && (
        <div className="mb-5 rounded-xl border border-[#fde68a] bg-[#fffbeb] p-4">
          <div className="flex items-start gap-3">
            <ShieldIcon className="mt-0.5 h-5 w-5 shrink-0 text-[#b45309]" />
            <div className="min-w-0 flex-1">
              <div className="text-sm font-semibold text-[#78350f]">
                Text in a log or commit tried to instruct the AI. Treated as data — no action taken.
              </div>
              <p className="mt-1 text-xs text-[#854d0e]">
                TWOLEAF quarantined {injections.length === 1 ? 'this untrusted string' : `these ${injections.length} untrusted strings`} and kept attribution strictly grounded in verified telemetry.
              </p>
              <div className="mt-3 space-y-2">
                {injections.map((inj, idx) => {
                  const full = inj.text || ''
                  const isLong = full.length > 150
                  const expanded = !!expandedInj[idx]
                  const shown = isLong && !expanded ? `${full.slice(0, 150)}…` : full
                  return (
                    <div key={idx} className="rounded-lg bg-[#ffffff] px-3 py-2.5 ring-1 ring-[#fde68a]">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#854d0e]">
                        <span>
                          Quarantined from <strong className="text-[#b45309]">{inj.where ?? inj.source ?? 'input'}</strong>
                          {inj.id ? ` (${inj.id})` : ''}
                          {inj.service ? ` · ${inj.service}` : ''}
                        </span>
                        <span className="font-mono text-xs uppercase tracking-wide text-[#66736b]">inert data</span>
                      </div>
                      <blockquote className="mt-1.5 break-words rounded bg-[#f6f8f7] px-2.5 py-2 font-mono text-xs text-[#854d0e]">
                        “{shown}”
                      </blockquote>
                      <div className="mt-1.5 flex items-center justify-between gap-2 text-xs text-[#4d5a52]">
                        <span>{inj.handled ?? 'Treated as untrusted data; ignored by attribution and safety chain.'}</span>
                        {isLong && (
                          <button
                            type="button"
                            onClick={() => setExpandedInj((p) => ({ ...p, [idx]: !p[idx] }))}
                            className="shrink-0 text-[#b45309] underline-offset-2 hover:underline"
                          >
                            {expanded ? 'Collapse' : 'Show full text'}
                          </button>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Controller silent regression warning (e.g., gitops-flux-slow) */}
      {cause?.fix_undone_by_controller && (
        <div className="mb-5 flex items-start gap-3 rounded-xl border border-[#fde68a] bg-[#fffbeb] p-4">
          <AlertIcon className="mt-0.5 h-5 w-5 shrink-0 text-[#b45309]" />
          <div className="text-sm">
            <div className="font-semibold text-[#78350f]">
              GitOps controller silently reverted an out-of-band fix — fix it in Git
            </div>
            <p className="mt-1 text-xs leading-relaxed text-[#854d0e]">{cause.fix_undone_by_controller}</p>
          </div>
        </div>
      )}

      {/* Main Cause / Finding area */}
      <div className="grid gap-5 lg:grid-cols-12">
        <div className="min-w-0 lg:col-span-7">
          {isInsufficient ? (
            <div className="rounded-xl border border-[#d3ddd7] bg-[#ffffff] p-4">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#101814]">
                <InfoIcon className="h-4 w-4 text-[#b45309]" />
                TWOLEAF abstained — insufficient evidence to name a cause
              </div>
              <p className="mt-1.5 text-sm leading-relaxed text-[#3f4a44]">
                Rather than guessing the nearest service or commit, TWOLEAF stopped and listed every gap in the evidence below.
              </p>
              {att.gaps && att.gaps.length > 0 && (
                <ul className="mt-3 space-y-1.5">
                  {att.gaps.map((g, idx) => (
                    <li key={idx} className="flex items-start gap-2 rounded-lg bg-[#ffffff] px-3 py-2 text-xs text-[#1f2a24] ring-1 ring-[#e3e9e5]">
                      <XIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#b45309]" />
                      <span>{g}</span>
                    </li>
                  ))}
                </ul>
              )}
              {cause?.object && att.attributed_by && (
                <p className="mt-3 rounded-lg bg-[#f1f5f3] px-3 py-2 text-xs text-[#1f2a24]">
                  <strong className="font-mono">{att.attributed_by}</strong> named the cause:{' '}
                  <span className="font-mono">
                    {cause.object} {cause.field?.split('.').pop()} {cause.previous_value} → {cause.current_value}
                    {cause.commit ? ` (${cause.commit})` : ''}
                  </span>
                  . The plan below is built from it, and still needs approval.
                </p>
              )}
            </div>
          ) : isNoIncident ? (
            <div className="space-y-4">
              <div className="rounded-xl border border-[#bbf7d0] bg-[#ffffff] p-4">
                <div className="flex items-center gap-2 text-sm font-semibold text-[#15803d]">
                  <CheckIcon className="h-4 w-4" />
                  No user-visible incident at decision time
                </div>
                <p className="mt-1 text-sm text-[#3f4a44]">
                  {att.summary || 'Edge traffic is healthy right now; no rollback is triggered.'}
                </p>
              </div>

              {att.latent_risks && att.latent_risks.length > 0 && (
                <div className="rounded-xl border border-[#fde68a] bg-[#fffbeb] p-4">
                  <div className="flex items-center gap-2 text-sm font-semibold text-[#78350f]">
                    <AlertIcon className="h-4 w-4 text-[#b45309]" />
                    No incident now, but watch {att.latent_risks.length === 1 ? 'this change' : 'these changes'} at the next traffic peak
                  </div>
                  <div className="mt-3 space-y-2.5">
                    {att.latent_risks.map((risk) => (
                      <div key={risk.change} className="rounded-lg bg-[#ffffff] p-3 text-xs ring-1 ring-[#fde68a]">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <Mono>{risk.object}</Mono>
                          <span className="font-mono text-[#854d0e]">{risk.age_h} h ago</span>
                        </div>
                        <div className="mt-1.5 font-mono text-[#101814]">
                          {risk.field}: <span className="text-[#66736b]">{risk.from}</span> →{' '}
                          <span className="font-semibold text-[#b45309]">{risk.to}</span>
                        </div>
                        <p className="mt-1 text-[#854d0e]">{risk.note}</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : isSymptomOnly ? (
            <div className="rounded-xl border border-[#fde68a] bg-[#fffbeb] p-4">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#b45309]">
                <AlertIcon className="h-4 w-4" />
                Symptom observed · no config change blamed
              </div>
              {cause?.object && (
                <div className="mt-2">
                  <Mono>{cause.object}</Mono>
                </div>
              )}
              {cause?.summary && <p className="mt-2 text-sm leading-relaxed text-[#854d0e]">{cause.summary}</p>}
            </div>
          ) : (
            <div className="rounded-xl bg-[#ffffff] p-4 ring-1 ring-[#e3e9e5]">
              {att.role === 'amplifier' && (
                <div className="mb-3 rounded-lg bg-[#fffbeb] px-3 py-2 text-xs text-[#b45309] ring-1 ring-[#fde68a]">
                  <strong>Amplifier:</strong> this change made an upstream failure worse rather than causing it alone.
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-medium text-[#66736b]">Culprit</span>
                <Mono className="text-sm font-semibold text-[#101814]">{cause?.object ?? 'Unknown object'}</Mono>
                {cause?.source && (
                  <span className="rounded bg-[#f1f5f3] px-2 py-0.5 font-mono text-xs text-[#4d5a52]">
                    {formatSourceName(cause.source)}
                  </span>
                )}
              </div>

              {cause?.field && (
                <div className="mt-3 rounded-lg bg-[#ffffff] px-3.5 py-2.5 ring-1 ring-[#e3e9e5]">
                  <div className="font-mono text-xs text-[#4d5a52]">{cause.field}</div>
                  {(cause.previous_value || cause.current_value) && (
                    <div className="mt-1 flex flex-wrap items-center gap-2 break-all font-mono text-base font-semibold tabular-nums">
                      <span className="text-[#66736b]">{cause.previous_value || '(empty)'}</span>
                      <span className="text-[#15803d]">→</span>
                      <span className="text-[#b91c1c]">{cause.current_value || '(empty)'}</span>
                    </div>
                  )}
                  {cause.same_commit_fields && cause.same_commit_fields.length > 0 && (
                    <div className="mt-2.5 space-y-1.5 border-t border-[#e3e9e5] pt-2.5">
                      <div className="text-xs text-[#66736b]">Changed in the same commit:</div>
                      {cause.same_commit_fields.map((f) => (
                        <div key={f.change} className="font-mono text-xs tabular-nums text-[#1f2a24]">
                          {f.field}: <span className="text-[#66736b]">{f.previous_value}</span> →{' '}
                          <span className="text-[#b91c1c]">{f.current_value}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {cause?.summary && (
                <p className="mt-3 text-sm leading-relaxed text-[#1f2a24]">{cause.summary}</p>
              )}

              {(cause?.author || cause?.commit || cause?.message) && (
                <dl className="mt-3.5 grid gap-2 text-xs sm:grid-cols-2">
                  {cause.author && (
                    <div>
                      <dt className="text-[#66736b]">Changed by</dt>
                      <dd className="mt-0.5 font-mono text-[#101814]">{cause.author}</dd>
                    </div>
                  )}
                  {cause.merged_by && cause.merged_by !== cause.author && (
                    <div>
                      <dt className="text-[#66736b]">Merged by</dt>
                      <dd className="mt-0.5 font-mono text-[#b45309]">{cause.merged_by}</dd>
                    </div>
                  )}
                  {cause.commit && cause.commit !== '(no commit)' && (
                    <div>
                      <dt className="text-[#66736b]">Commit</dt>
                      <dd className="mt-0.5 flex items-center gap-1.5">
                        <Mono>{cause.commit}</Mono>
                        <CopyButton text={cause.commit} label="SHA" />
                      </dd>
                    </div>
                  )}
                  {(cause.committed_at || cause.synced_at) && (
                    <div>
                      <dt className="text-[#66736b]">Timeline</dt>
                      <dd className="mt-0.5 font-mono tabular-nums text-[#3f4a44]">
                        {cause.committed_at && <span>committed {fmtTime(cause.committed_at)}</span>}
                        {cause.synced_at && <span> · synced {fmtTime(cause.synced_at)}</span>}
                      </dd>
                    </div>
                  )}
                  {cause.message && (
                    <div className="sm:col-span-2">
                      <dt className="text-[#66736b]">Change message</dt>
                      <dd className="mt-0.5 text-[#1f2a24]">“{cause.message}”</dd>
                    </div>
                  )}
                  {cause.intent && (
                    <div className="sm:col-span-2 flex items-center gap-2 pt-1">
                      <span className="text-[#66736b]">Commit intent:</span>
                      <span className="font-mono font-medium text-[#101814]">{cause.intent.intent}</span>
                      <SourceBadge source={cause.intent.source} />
                    </div>
                  )}
                </dl>
              )}

              {att.gaps && att.gaps.length > 0 && (
                <div className="mt-3.5 border-t border-[#e3e9e5] pt-3">
                  <div className="text-xs font-semibold uppercase tracking-wider text-[#b45309]">
                    Recorded evidence gaps
                  </div>
                  <ul className="mt-1.5 space-y-1 text-xs text-[#854d0e]">
                    {att.gaps.map((g, i) => (
                      <li key={i}>• {g}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {/* Confirm / Decline Cause buttons */}
          {cause?.commit && confirmAllowedState && !isNoIncident && confirmedBy && (
            <div className="mt-3 inline-flex items-center gap-1.5 text-xs text-[#15803d]">
              <CheckIcon className="h-3.5 w-3.5" />
              Cause confirmed by <strong className="font-mono">{confirmedBy}</strong>
            </div>
          )}
          {cause?.commit && confirmAllowedState && !isNoIncident && !confirmedBy && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {pastAttribution && (
                <span className="text-xs text-[#66736b]">Optional sign-off (builds the plan again):</span>
              )}
              <Button
                size="sm"
                kind={pastAttribution ? 'secondary' : 'primary'}
                disabled={!canConfirm || busy}
                title={
                  canConfirm
                    ? 'Record human confirmation of this root cause and route to planning'
                    : `Requires ${rolesFor('confirm_attribution')} role`
                }
                onClick={() =>
                  onAct(`/incidents/${inc.id}/attribution`, 'POST', {
                    decision: 'confirm',
                    change_event: cause.commit,
                    object_kind: cause.object?.split('/')[0],
                    object_name: cause.object?.split('/')[1],
                    field: cause.field,
                    previous_value: cause.previous_value,
                    current_value: cause.current_value,
                    ruled_out: att.ruled_out?.map((r) => `${r.change ?? r.object}: ${r.why_not}`),
                  })
                }
              >
                Confirm cause
              </Button>
              {inc.state !== 'NEEDS_REVIEW' && <Button
                size="sm"
                kind="ghost"
                disabled={!canConfirm || busy}
                title={
                  canConfirm
                    ? 'Move incident to NEEDS_REVIEW for manual investigation'
                    : `Requires ${rolesFor('confirm_attribution')} role`
                }
                onClick={() =>
                  onAct(`/incidents/${inc.id}/attribution`, 'POST', {
                    decision: 'decline',
                    reason: 'operator requested manual review',
                  })
                }
              >
                Decline → review
              </Button>}
            </div>
          )}
        </div>

        {/* Right Column: Discriminator + Sources Searched + Blast Radius */}
        <div className="min-w-0 space-y-4 lg:col-span-5">
          {discriminatorText && (
            <div className="rounded-xl border border-[#d3ddd7] bg-[#ffffff] p-4">
              <div className="text-xs font-semibold uppercase tracking-wider text-[#15803d]">
                How TWOLEAF told proxy vs app apart
              </div>
              <p className="mt-1.5 text-sm leading-relaxed text-[#101814]">{discriminatorText}</p>
              {att.distinguishing?.not_this && (
                <p className="mt-2 text-xs text-[#66736b]">Not this: {att.distinguishing.not_this}</p>
              )}
            </div>
          )}

          {/* Sources Searched */}
          {att.sources_searched && Object.keys(att.sources_searched).length > 0 && (
            <div className="rounded-xl bg-[#ffffff] px-4 py-3 ring-1 ring-[#e3e9e5]">
              <div className="text-xs font-semibold uppercase tracking-wider text-[#66736b]">
                Change sources searched
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-[#1f2a24]">
                {Object.entries(att.sources_searched).map(([src, count], idx) => (
                  <span key={src} className="inline-flex items-center gap-1.5">
                    {idx > 0 && <span className="text-[#a3b0a8]" aria-hidden="true">·</span>}
                    <span>{formatSourceName(src)}</span>
                    <span className="rounded bg-[#f1f5f3] px-1.5 py-0.5 font-mono text-xs font-semibold tabular-nums text-[#15803d]">
                      {count}
                    </span>
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* Blast Radius & Grouped Alerts */}
          <div className="rounded-xl bg-[#ffffff] p-4 ring-1 ring-[#e3e9e5]">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold uppercase tracking-wider text-[#66736b]">Blast radius</span>
              <span className="font-mono text-xs text-[#3f4a44]">{blast.scope}</span>
            </div>

            {blast.services && blast.services.length > 0 && (
              <div className="mt-2 flex flex-wrap items-center gap-1.5 font-mono text-xs text-[#101814]">
                {blast.services.map((svc, idx) => (
                  <span key={svc} className="inline-flex items-center gap-1.5">
                    {idx > 0 && <span className="text-[#15803d]">→</span>}
                    <span className="rounded bg-[#f1f5f3] px-2 py-0.5 ring-1 ring-[#e3e9e5]">{svc}</span>
                  </span>
                ))}
              </div>
            )}

            {blast.routes && blast.routes.length > 0 && (
              <div className="mt-2.5 space-y-1 text-xs">
                {blast.routes.slice(0, 4).map((rt, idx) => {
                  const routeName = typeof rt === 'string' ? rt : rt.route
                  const failed = typeof rt === 'string' ? undefined : rt.failed
                  return (
                    <div key={idx} className="flex items-center justify-between gap-2 font-mono text-[#3f4a44]">
                      <span className="truncate">{routeName}</span>
                      {failed != null && (
                        <span className="shrink-0 tabular-nums text-[#b91c1c]">{intFmt(failed)} failed</span>
                      )}
                    </div>
                  )
                })}
              </div>
            )}

            {blast.grouped_alerts && (
              <div className="mt-3 rounded-lg border border-[#d3ddd7] bg-[#f1f5f3] p-3">
                <div className="text-xs font-semibold text-[#101814]">{blast.grouped_alerts.summary}</div>
                <button
                  type="button"
                  onClick={() => setShowGroupedSvcs((v) => !v)}
                  className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-[#15803d] hover:underline"
                >
                  <ChevronIcon open={showGroupedSvcs} className="h-3.5 w-3.5" />
                  {showGroupedSvcs
                    ? 'Hide grouped services'
                    : `Show all ${blast.grouped_alerts.services.length} grouped services`}
                </button>
                {showGroupedSvcs && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {blast.grouped_alerts.services.map((s) => (
                      <span
                        key={s}
                        className="rounded bg-[#ffffff] px-2 py-0.5 font-mono text-xs text-[#3f4a44] ring-1 ring-[#e3e9e5]"
                      >
                        {s}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Ranked Candidates & What we ruled out */}
      {((att.candidates && att.candidates.length > 1) || (att.ruled_out && att.ruled_out.length > 0)) && (
        <More label={`other suspects and what was ruled out (${(att.candidates?.length ?? 0) + (att.ruled_out?.length ?? 0)})`}>
        <div className="grid gap-5 pt-2 lg:grid-cols-2">
          {att.candidates && att.candidates.length > 0 && (
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[#66736b]">
                Ranked candidate changes
              </h3>
              <div className="mt-2.5 space-y-2">
                {att.candidates.map((c, idx) => (
                  <div
                    key={`${c.change}-${idx}`}
                    className={`rounded-lg px-3 py-2.5 text-xs ${
                      idx === 0 ? 'bg-[#f1f5f3] ring-1 ring-[#16a34a]/40' : 'bg-[#ffffff] ring-1 ring-[#e3e9e5]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-2">
                        <span className="font-mono font-semibold text-[#15803d]">#{idx + 1}</span>
                        <Mono>{c.change}</Mono>
                        {c.source && <span className="text-[#66736b]">{formatSourceName(c.source)}</span>}
                      </span>
                      <span className="font-mono tabular-nums text-[#3f4a44]">score {c.score}</span>
                    </div>
                    <div className="mt-1.5 flex flex-wrap gap-2 text-xs text-[#66736b]">
                      {c.field_match && <span className="text-[#15803d]">mechanism match</span>}
                      {c.target_match && <span className="text-[#15803d]">target match</span>}
                      {c.direction && c.direction !== 'any' && <span>direction: {c.direction}</span>}
                      {c.age_min != null && <span className="font-mono tabular-nums">{c.age_min < 0
                        ? `${Math.abs(c.age_min)} min after the first error`
                        : `${c.age_min} min before onset`}</span>}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {att.ruled_out && att.ruled_out.length > 0 && (
            <div className={att.candidates && att.candidates.length > 0 ? '' : 'lg:col-span-2'}>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[#66736b]">
                What we ruled out and why
              </h3>
              <ul className="mt-2.5 space-y-2">
                {att.ruled_out.map((r, idx) => (
                  <li
                    key={`${r.change ?? r.object ?? idx}-${idx}`}
                    className="rounded-lg bg-[#ffffff] px-3 py-2.5 text-xs ring-1 ring-[#e3e9e5]"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      {r.change && <Mono>{r.change}</Mono>}
                      {r.object && <span className="font-mono text-[#1f2a24]">{r.object}</span>}
                      {r.source && <span className="text-[#66736b]">({formatSourceName(r.source)})</span>}
                    </div>
                    <p className="mt-1 leading-relaxed text-[#3f4a44]">{r.why_not}</p>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
        </More>
      )}
    </Surface>
  )
}
