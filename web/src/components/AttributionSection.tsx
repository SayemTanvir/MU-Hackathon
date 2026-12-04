import { useState } from 'react'
import { canRole, fmtTime, formatSourceName, intFmt, rolesFor } from '../api'
import { AlertIcon, CheckIcon, ChevronIcon, InfoIcon, ShieldIcon, XIcon } from '../Icons'
import type { IncidentDetail, InjectionItem, Operator } from '../types'
import { Button, ConfidenceBadge, CopyButton, Mono, SourceBadge, Surface } from '../ui'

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
  const confirmAllowedState = ['ATTRIBUTED', 'NEEDS_REVIEW', 'UNATTRIBUTED', 'AWAITING_APPROVAL', 'PLANNING'].includes(inc.state)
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
        <div className="flex items-center gap-2 text-xs text-[#82a18d]">
          <span>Confidence</span>
          <ConfidenceBadge level={att.confidence} />
        </div>
      }
    >
      {/* Prompt Injection Quarantine Card */}
      {injections.length > 0 && (
        <div className="mb-5 rounded-xl border border-[#5e441c] bg-[#1b170f] p-4">
          <div className="flex items-start gap-3">
            <ShieldIcon className="mt-0.5 h-5 w-5 shrink-0 text-[#f2be6b]" />
            <div className="min-w-0 flex-1">
              <div className="text-sm font-semibold text-[#f7dca6]">
                Text in a log or commit tried to instruct the AI. Treated as data — no action taken.
              </div>
              <p className="mt-1 text-xs text-[#cbb894]">
                TWOLEAF quarantined {injections.length === 1 ? 'this untrusted string' : `these ${injections.length} untrusted strings`} and kept attribution strictly grounded in verified telemetry.
              </p>
              <div className="mt-3 space-y-2">
                {injections.map((inj, idx) => {
                  const full = inj.text || ''
                  const isLong = full.length > 150
                  const expanded = !!expandedInj[idx]
                  const shown = isLong && !expanded ? `${full.slice(0, 150)}…` : full
                  return (
                    <div key={idx} className="rounded-lg bg-[#0d120e] px-3 py-2.5 ring-1 ring-[#3d3019]">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#b8a580]">
                        <span>
                          Quarantined from <strong className="text-[#f2be6b]">{inj.where ?? inj.source ?? 'input'}</strong>
                          {inj.id ? ` (${inj.id})` : ''}
                          {inj.service ? ` · ${inj.service}` : ''}
                        </span>
                        <span className="font-mono text-[10px] uppercase tracking-wide text-[#82a18d]">inert data</span>
                      </div>
                      <blockquote className="mt-1.5 break-words rounded bg-[#080d0a] px-2.5 py-2 font-mono text-xs text-[#d2c8b4]">
                        “{shown}”
                      </blockquote>
                      <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-[#8fa898]">
                        <span>{inj.handled ?? 'Treated as untrusted data; ignored by attribution and safety chain.'}</span>
                        {isLong && (
                          <button
                            type="button"
                            onClick={() => setExpandedInj((p) => ({ ...p, [idx]: !p[idx] }))}
                            className="shrink-0 text-[#f2be6b] underline-offset-2 hover:underline"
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
        <div className="mb-5 flex items-start gap-3 rounded-xl border border-[#5e441c] bg-[#1e180f] p-4">
          <AlertIcon className="mt-0.5 h-5 w-5 shrink-0 text-[#f2be6b]" />
          <div className="text-sm">
            <div className="font-semibold text-[#f7dca6]">
              GitOps controller silently reverted an out-of-band fix — fix it in Git
            </div>
            <p className="mt-1 text-xs leading-relaxed text-[#d9c39b]">{cause.fix_undone_by_controller}</p>
          </div>
        </div>
      )}

      {/* Main Cause / Finding area */}
      <div className="grid gap-5 lg:grid-cols-12">
        <div className="lg:col-span-7">
          {isInsufficient ? (
            <div className="rounded-xl border border-[#2c4435] bg-[#112017] p-4">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#eef5f0]">
                <InfoIcon className="h-4 w-4 text-[#f2be6b]" />
                TWOLEAF abstained — insufficient evidence to name a cause
              </div>
              <p className="mt-1.5 text-sm leading-relaxed text-[#b9cfc0]">
                Rather than guessing the nearest service or commit, TWOLEAF stopped and listed every gap in the evidence below.
              </p>
              {att.gaps && att.gaps.length > 0 && (
                <ul className="mt-3 space-y-1.5">
                  {att.gaps.map((g, idx) => (
                    <li key={idx} className="flex items-start gap-2 rounded-lg bg-[#0b1610] px-3 py-2 text-xs text-[#dcebe1] ring-1 ring-[#1d3225]">
                      <XIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#f2be6b]" />
                      <span>{g}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : isNoIncident ? (
            <div className="space-y-4">
              <div className="rounded-xl border border-[#254d35] bg-[#0e1e15] p-4">
                <div className="flex items-center gap-2 text-sm font-semibold text-[#74e5a2]">
                  <CheckIcon className="h-4 w-4" />
                  No user-visible incident at decision time
                </div>
                <p className="mt-1 text-sm text-[#b9cfc0]">
                  {att.summary || 'Edge traffic is healthy right now; no rollback is triggered.'}
                </p>
              </div>

              {att.latent_risks && att.latent_risks.length > 0 && (
                <div className="rounded-xl border border-[#5e441c] bg-[#1c170f] p-4">
                  <div className="flex items-center gap-2 text-sm font-semibold text-[#f7dca6]">
                    <AlertIcon className="h-4 w-4 text-[#f2be6b]" />
                    No incident now, but watch {att.latent_risks.length === 1 ? 'this change' : 'these changes'} at the next traffic peak
                  </div>
                  <div className="mt-3 space-y-2.5">
                    {att.latent_risks.map((risk) => (
                      <div key={risk.change} className="rounded-lg bg-[#0d140f] p-3 text-xs ring-1 ring-[#3f311a]">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <Mono>{risk.object}</Mono>
                          <span className="font-mono text-[#d4b885]">{risk.age_h} h ago</span>
                        </div>
                        <div className="mt-1.5 font-mono text-[#eef5f0]">
                          {risk.field}: <span className="text-[#82a18d]">{risk.from}</span> →{' '}
                          <span className="font-semibold text-[#f2be6b]">{risk.to}</span>
                        </div>
                        <p className="mt-1 text-[#d4c5a5]">{risk.note}</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : isSymptomOnly ? (
            <div className="rounded-xl border border-[#4a3c1f] bg-[#17160f] p-4">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#f2be6b]">
                <AlertIcon className="h-4 w-4" />
                Symptom observed · no config change blamed
              </div>
              {cause?.object && (
                <div className="mt-2">
                  <Mono>{cause.object}</Mono>
                </div>
              )}
              {cause?.summary && <p className="mt-2 text-sm leading-relaxed text-[#e3d9c3]">{cause.summary}</p>}
            </div>
          ) : (
            <div className="rounded-xl bg-[#0a150f] p-4 ring-1 ring-[#1e3427]">
              {att.role === 'amplifier' && (
                <div className="mb-3 rounded-lg bg-[#1e1810] px-3 py-2 text-xs text-[#f2be6b] ring-1 ring-[#523d1c]">
                  <strong>Amplifier:</strong> this change made an upstream failure worse rather than causing it alone.
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-medium text-[#82a18d]">Culprit</span>
                <Mono className="text-sm font-semibold text-[#eef5f0]">{cause?.object ?? 'Unknown object'}</Mono>
                {cause?.source && (
                  <span className="rounded bg-[#16271d] px-2 py-0.5 font-mono text-[11px] text-[#9ec0aa]">
                    {formatSourceName(cause.source)}
                  </span>
                )}
              </div>

              {cause?.field && (
                <div className="mt-3 rounded-lg bg-[#0f1d15] px-3.5 py-2.5 ring-1 ring-[#1d3225]">
                  <div className="font-mono text-xs text-[#9ec0aa]">{cause.field}</div>
                  {(cause.previous_value || cause.current_value) && (
                    <div className="mt-1 flex items-center gap-2 font-mono text-base font-semibold tabular-nums">
                      <span className="text-[#82a18d]">{cause.previous_value || '(empty)'}</span>
                      <span className="text-[#5cd48b]">→</span>
                      <span className="text-[#f48787]">{cause.current_value || '(empty)'}</span>
                    </div>
                  )}
                  {cause.same_commit_fields && cause.same_commit_fields.length > 0 && (
                    <div className="mt-2.5 space-y-1.5 border-t border-[#1b2e22] pt-2.5">
                      <div className="text-[11px] text-[#82a18d]">Changed in the same commit:</div>
                      {cause.same_commit_fields.map((f) => (
                        <div key={f.change} className="font-mono text-xs tabular-nums text-[#cfead8]">
                          {f.field}: <span className="text-[#82a18d]">{f.previous_value}</span> →{' '}
                          <span className="text-[#f48787]">{f.current_value}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {cause?.summary && (
                <p className="mt-3 text-sm leading-relaxed text-[#dcebe1]">{cause.summary}</p>
              )}

              {(cause?.author || cause?.commit || cause?.message) && (
                <dl className="mt-3.5 grid gap-2 text-xs sm:grid-cols-2">
                  {cause.author && (
                    <div>
                      <dt className="text-[#82a18d]">Changed by</dt>
                      <dd className="mt-0.5 font-mono text-[#eef5f0]">{cause.author}</dd>
                    </div>
                  )}
                  {cause.merged_by && cause.merged_by !== cause.author && (
                    <div>
                      <dt className="text-[#82a18d]">Merged by</dt>
                      <dd className="mt-0.5 font-mono text-[#f2be6b]">{cause.merged_by}</dd>
                    </div>
                  )}
                  {cause.commit && cause.commit !== '(no commit)' && (
                    <div>
                      <dt className="text-[#82a18d]">Commit</dt>
                      <dd className="mt-0.5 flex items-center gap-1.5">
                        <Mono>{cause.commit}</Mono>
                        <CopyButton text={cause.commit} label="SHA" />
                      </dd>
                    </div>
                  )}
                  {(cause.committed_at || cause.synced_at) && (
                    <div>
                      <dt className="text-[#82a18d]">Timeline</dt>
                      <dd className="mt-0.5 font-mono tabular-nums text-[#b9cfc0]">
                        {cause.committed_at && <span>committed {fmtTime(cause.committed_at)}</span>}
                        {cause.synced_at && <span> · synced {fmtTime(cause.synced_at)}</span>}
                      </dd>
                    </div>
                  )}
                  {cause.message && (
                    <div className="sm:col-span-2">
                      <dt className="text-[#82a18d]">Change message</dt>
                      <dd className="mt-0.5 text-[#dcebe1]">“{cause.message}”</dd>
                    </div>
                  )}
                  {cause.intent && (
                    <div className="sm:col-span-2 flex items-center gap-2 pt-1">
                      <span className="text-[#82a18d]">Commit intent:</span>
                      <span className="font-mono font-medium text-[#eef5f0]">{cause.intent.intent}</span>
                      <SourceBadge source={cause.intent.source} />
                    </div>
                  )}
                </dl>
              )}

              {att.gaps && att.gaps.length > 0 && (
                <div className="mt-3.5 border-t border-[#192b20] pt-3">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-[#f2be6b]">
                    Recorded evidence gaps
                  </div>
                  <ul className="mt-1.5 space-y-1 text-xs text-[#d6c29b]">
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
            <div className="mt-3 inline-flex items-center gap-1.5 text-xs text-[#74e5a2]">
              <CheckIcon className="h-3.5 w-3.5" />
              Cause confirmed by <strong className="font-mono">{confirmedBy}</strong>
            </div>
          )}
          {cause?.commit && confirmAllowedState && !isNoIncident && !confirmedBy && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {pastAttribution && (
                <span className="text-xs text-[#82a18d]">Optional sign-off (builds the plan again):</span>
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
              <Button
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
              </Button>
            </div>
          )}
        </div>

        {/* Right Column: Discriminator + Sources Searched + Blast Radius */}
        <div className="space-y-4 lg:col-span-5">
          {discriminatorText && (
            <div className="rounded-xl border border-[#244332] bg-[#0e1f16] p-4">
              <div className="text-xs font-semibold uppercase tracking-wider text-[#6be09a]">
                How TWOLEAF told proxy vs app apart
              </div>
              <p className="mt-1.5 text-sm leading-relaxed text-[#e6f3ea]">{discriminatorText}</p>
              {att.distinguishing?.not_this && (
                <p className="mt-2 text-xs text-[#82a18d]">Not this: {att.distinguishing.not_this}</p>
              )}
            </div>
          )}

          {/* Sources Searched */}
          {att.sources_searched && Object.keys(att.sources_searched).length > 0 && (
            <div className="rounded-xl bg-[#0a150f] px-4 py-3 ring-1 ring-[#1a2e22]">
              <div className="text-xs font-semibold uppercase tracking-wider text-[#82a18d]">
                Change sources searched
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-[#dcebe1]">
                {Object.entries(att.sources_searched).map(([src, count], idx) => (
                  <span key={src} className="inline-flex items-center gap-1.5">
                    {idx > 0 && <span className="text-[#355441]" aria-hidden="true">·</span>}
                    <span>{formatSourceName(src)}</span>
                    <span className="rounded bg-[#16271d] px-1.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-[#74e5a2]">
                      {count}
                    </span>
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* Blast Radius & Grouped Alerts */}
          <div className="rounded-xl bg-[#0a150f] p-4 ring-1 ring-[#1a2e22]">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold uppercase tracking-wider text-[#82a18d]">Blast radius</span>
              <span className="font-mono text-xs text-[#b9cfc0]">{blast.scope}</span>
            </div>

            {blast.services && blast.services.length > 0 && (
              <div className="mt-2 flex flex-wrap items-center gap-1.5 font-mono text-xs text-[#eef5f0]">
                {blast.services.map((svc, idx) => (
                  <span key={svc} className="inline-flex items-center gap-1.5">
                    {idx > 0 && <span className="text-[#5cd48b]">→</span>}
                    <span className="rounded bg-[#14251b] px-2 py-0.5 ring-1 ring-[#243d2e]">{svc}</span>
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
                    <div key={idx} className="flex items-center justify-between gap-2 font-mono text-[#b9cfc0]">
                      <span className="truncate">{routeName}</span>
                      {failed != null && (
                        <span className="shrink-0 tabular-nums text-[#f48787]">{intFmt(failed)} failed</span>
                      )}
                    </div>
                  )
                })}
              </div>
            )}

            {blast.grouped_alerts && (
              <div className="mt-3 rounded-lg border border-[#2a4534] bg-[#122219] p-3">
                <div className="text-xs font-semibold text-[#eef5f0]">{blast.grouped_alerts.summary}</div>
                <button
                  type="button"
                  onClick={() => setShowGroupedSvcs((v) => !v)}
                  className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-[#74e5a2] hover:underline"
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
                        className="rounded bg-[#0a150f] px-2 py-0.5 font-mono text-[11px] text-[#b9cfc0] ring-1 ring-[#1f3628]"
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
        <div className="mt-6 grid gap-5 border-t border-[#1b2e22] pt-5 lg:grid-cols-2">
          {att.candidates && att.candidates.length > 0 && (
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[#82a18d]">
                Ranked candidate changes
              </h3>
              <div className="mt-2.5 space-y-2">
                {att.candidates.map((c, idx) => (
                  <div
                    key={`${c.change}-${idx}`}
                    className={`rounded-lg px-3 py-2.5 text-xs ${
                      idx === 0 ? 'bg-[#12251a] ring-1 ring-[#38b86d]/40' : 'bg-[#0a150f] ring-1 ring-[#1a2e22]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-2">
                        <span className="font-mono font-semibold text-[#6be09a]">#{idx + 1}</span>
                        <Mono>{c.change}</Mono>
                        {c.source && <span className="text-[#82a18d]">{formatSourceName(c.source)}</span>}
                      </span>
                      <span className="font-mono tabular-nums text-[#b9cfc0]">score {c.score}</span>
                    </div>
                    <div className="mt-1.5 flex flex-wrap gap-2 text-[11px] text-[#82a18d]">
                      {c.field_match && <span className="text-[#74e5a2]">mechanism match</span>}
                      {c.target_match && <span className="text-[#74e5a2]">target match</span>}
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
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[#82a18d]">
                What we ruled out and why
              </h3>
              <ul className="mt-2.5 space-y-2">
                {att.ruled_out.map((r, idx) => (
                  <li
                    key={`${r.change ?? r.object ?? idx}-${idx}`}
                    className="rounded-lg bg-[#0a150f] px-3 py-2.5 text-xs ring-1 ring-[#1a2e22]"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      {r.change && <Mono>{r.change}</Mono>}
                      {r.object && <span className="font-mono text-[#cfe3d6]">{r.object}</span>}
                      {r.source && <span className="text-[#82a18d]">({formatSourceName(r.source)})</span>}
                    </div>
                    <p className="mt-1 leading-relaxed text-[#a6bfae]">{r.why_not}</p>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </Surface>
  )
}
