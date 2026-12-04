import { useState } from 'react'
import { actionLabel, canRole, fmtTime, guardLabel, num, pct, plainReason, rolesFor } from '../api'
import { AlertIcon, BudIndicator, CheckIcon, PauseIcon, XIcon } from '../Icons'
import type { GitReceipt, GuardDecision, IncidentDetail, Operator, PlanStep } from '../types'
import { Button, Surface } from '../ui'

const CANONICAL_GUARDS: { id: string; short: string }[] = [
  { id: 'HumanRecencyGuard', short: 'Human recency' },
  { id: 'EmergencyGuard', short: 'Emergency' },
  { id: 'SelfHealOwnershipGuard', short: 'Self-heal' },
  { id: 'SyncWindowGuard', short: 'Sync window' },
  { id: 'IdempotencyGuard', short: 'Idempotency' },
  { id: 'BlastRadiusGuard', short: 'Blast radius' },
  { id: 'AutonomyGuard', short: 'Autonomy' },
  { id: 'ApprovalGuard', short: 'Approval' },
]

export function firstBlockingGuard(step?: PlanStep | null): GuardDecision | null {
  if (!step) return null
  return step.guards.find((g) => g.verdict !== 'pass') ?? null
}

const BLAST: Record<string, string> = { object: 'one object', route: 'one route', replica: 'one pod' }

export function GuardChainRow({ guards, escalation = false }: { guards: GuardDecision[]; escalation?: boolean }) {
  const byName = new Map(guards.map((g) => [g.guard, g]))
  const stop = guards.find((g) => g.verdict !== 'pass')

  return (
    <div className="mt-3">
      <div className="flex flex-wrap gap-1.5" role="list" aria-label="8-guard safety chain">
        {CANONICAL_GUARDS.map((cg) => {
          const d = byName.get(cg.id)
          const verdict = d?.verdict ?? 'skipped'
          const cls =
            verdict === 'pass'
              ? 'bg-leaf-500/12 text-leaf-600 ring-leaf-500/30'
              : verdict === 'hold'
                ? 'bg-sun-500/18 text-sun-600 ring-sun-500/45'
                : verdict === 'refuse'
                  ? 'bg-clay-500/18 text-clay-600 ring-clay-500/45'
                  : 'bg-white text-muted ring-line'
          return (
            <span
              key={cg.id}
              role="listitem"
              title={d ? `${cg.id}: ${d.verdict.toUpperCase()} — ${d.reason}` : `${cg.id}: not reached (chain stopped earlier)`}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium ring-1 ${cls}`}
            >
              {verdict === 'pass' && <CheckIcon className="h-3 w-3" />}
              {verdict === 'hold' && <PauseIcon className="h-3 w-3" />}
              {verdict === 'refuse' && <XIcon className="h-3 w-3" />}
              {verdict === 'skipped' && <span className="h-1.5 w-1.5 rounded-full bg-faint" />}
              <span>{cg.short}</span>
            </span>
          )
        })}
      </div>

      {stop ? (
        <div
          className={`mt-2.5 flex items-start gap-2.5 rounded-lg px-3 py-2.5 text-xs ${
            stop.verdict === 'refuse'
              ? 'bg-clay-50 text-clay-800 ring-1 ring-clay-200'
              : 'bg-sun-50 text-sun-800 ring-1 ring-sun-200'
          }`}
        >
          <BudIndicator state={stop.verdict === 'refuse' ? 'alert' : 'closed'} className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <span className="font-semibold">
              {guardLabel(stop.guard)} {stop.verdict === 'refuse' ? 'refuses' : 'holds'}:
            </span>{' '}
            {plainReason(stop.reason)}
          </div>
        </div>
      ) : (
        <div className="mt-2.5 flex items-center gap-2 text-xs text-leaf-600">
          <BudIndicator state="open" className="h-4 w-4 shrink-0" />
          <span>{escalation ? 'Handing over to a human is always allowed.' : 'All 8 safety guards cleared — safe to execute.'}</span>
        </div>
      )}
    </div>
  )
}

export function RecoveryPlanSection({
  inc,
  op,
  keys,
  setKeys,
  onAct,
  busy,
}: {
  inc: IncidentDetail
  op: Operator
  keys: Record<string, string>
  setKeys: (k: Record<string, string>) => void
  onAct: (path: string, method: string, body?: object) => Promise<unknown>
  busy: boolean
}) {
  const canApprove = canRole(op.role, 'approve')
  const canExecute = canRole(op.role, 'execute')
  const [editingKey, setEditingKey] = useState<string | null>(null)
  const keyFor = (s: PlanStep) => keys[s.id] ?? `${inc.id}-${s.id}-v${inc.plan_version}`

  const canApproveState = ['AWAITING_APPROVAL', 'PLANNING'].includes(inc.state)
  const canExecuteState = ['AWAITING_APPROVAL', 'PLANNING'].includes(inc.state)
  const canReplanState = ['ESCALATED', 'AWAITING_APPROVAL', 'PLANNING', 'ATTRIBUTED'].includes(inc.state)

  const showingProposedOnly = inc.plan.length === 0 && (inc.analysis.plan?.length ?? 0) > 0
  const steps = showingProposedOnly ? inc.analysis.plan : inc.plan

  return (
    <Surface
      step={3}
      tour="plan"
      title="The fix TWOLEAF proposes"
      subtitle={
        showingProposedOnly
          ? 'Proposed from the analysis: confirm the cause first, then approve'
          : 'Safest step first. Code checks every step against 8 safety rules before it may run.'
      }
      right={
        <span className="font-mono text-xs text-muted">
          {showingProposedOnly ? 'proposed · not active yet' : `plan v${inc.plan_version}`} · autonomy {inc.autonomy_effective}
        </span>
      }
    >
      {steps.length === 0 ? (
        <p className="text-sm text-muted">
          No remediation step is planned for this incident yet.
        </p>
      ) : (
        <div className="space-y-4">
          {showingProposedOnly && (
            <div className="rounded-lg border border-sun-200 bg-sun-50 px-3.5 py-2.5 text-xs text-sun-600">
              These steps are <strong>proposed</strong> based on initial analysis. Confirm the cause first so the plan is recorded before approving.
            </div>
          )}
          {steps.map((s) => {
            const approved = inc.approvals[s.id]
            const action = inc.actions[s.id]
            const stop = firstBlockingGuard(s)
            const isApplied = action?.status === 'applied' || action?.status === 'queued'
            const isRefusedByController = stop?.guard === 'SelfHealOwnershipGuard'
            const rejected = s.rejected
            // in review nothing runs: say what unblocks it, not the state name
            const reviewNote =
              inc.state === 'NEEDS_REVIEW'
                ? rejected
                  ? `Rejected by ${rejected.by}: plan again from the bar above`
                  : 'Waiting for review: answer the question in the bar above first'
                : ''

            const approveDisabledReason = showingProposedOnly
              ? 'Confirm the root cause first before approving a proposed step'
              : !canApprove
                ? `Requires ${rolesFor('approve')} role`
                : !canApproveState
                  ? reviewNote || `Approval is only available in AWAITING_APPROVAL or PLANNING (currently ${inc.state})`
                  : isRefusedByController
                    ? 'Refused by SelfHealOwnershipGuard — live patch cannot be approved; use Git revert PR'
                    : approved
                      ? `Already approved by ${approved.by}`
                      : ''

            const rejectDisabledReason = !canApprove
              ? `Requires ${rolesFor('approve')} role`
              : !canApproveState
                ? reviewNote || `Cannot reject in ${inc.state}`
                : rejected
                  ? `Already rejected by ${rejected.by}`
                  : ''

            const executeDisabledReason = showingProposedOnly
              ? 'Confirm the root cause and approve the plan first'
              : !canExecute
                ? `Requires ${rolesFor('execute')} role`
                : !canExecuteState
                  ? reviewNote || `Execution is only available in AWAITING_APPROVAL or PLANNING (currently ${inc.state})`
                  : rejected
                    ? `Rejected by ${rejected.by}: plan again from the bar above`
                  : !s.may_execute
                    ? stop
                      ? `${guardLabel(stop.guard)}: ${plainReason(stop.reason)}`
                      : 'Safety chain is holding this action'
                    : ''

            return (
              <div key={s.id} className="rounded-xl bg-white p-4 ring-1 ring-line">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs text-muted">{s.id}</span>
                    <span className="inline-block text-sm font-semibold text-ink first-letter:uppercase">{actionLabel(s.kind)}</span>
                    {s.target && <span className="text-sm font-medium text-body">{s.target}</span>}
                    {s.kind === 'escalate' && (
                      <span className="text-sm text-soft">
                        to {(s.params?.to ?? []).filter((t) => t !== 'on-call').join(', ') || 'the on-call engineer'}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2 text-xs">
                    {s.kind !== 'escalate' && (
                      <span className="text-muted">
                        {s.reversible ? 'can be undone' : 'cannot be undone'} · affects {BLAST[s.blast_radius] ?? s.blast_radius} · needs {s.autonomy_needed}
                      </span>
                    )}
                    <span
                      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-mono text-xs font-medium ring-1 ${
                        rejected
                          ? 'bg-clay-500/15 text-clay-600 ring-clay-500/35'
                          : s.may_execute
                          ? 'bg-leaf-500/14 text-leaf-600 ring-leaf-500/35'
                          : stop?.verdict === 'refuse'
                            ? 'bg-clay-500/15 text-clay-600 ring-clay-500/35'
                            : 'bg-sun-500/15 text-sun-600 ring-sun-500/35'
                      }`}
                    >
                      <BudIndicator
                        state={rejected ? 'alert' : s.may_execute ? 'open' : stop?.verdict === 'refuse' ? 'alert' : 'closed'}
                        className="h-3.5 w-3.5"
                      />
                      {rejected ? 'rejected' : s.kind === 'escalate' ? 'always allowed' : s.may_execute ? 'cleared' : stop?.verdict === 'refuse' ? 'refused' : 'held'}
                    </span>
                  </div>
                </div>

                {/* Action details */}
                {s.params?.fields && s.params.fields.length > 0 && (
                  <div className="mt-3 rounded-lg bg-white px-3.5 py-2.5 ring-1 ring-line">
                    <div className="space-y-1 font-mono text-xs tabular-nums">
                      {s.params.fields.map((f) => (
                        <div key={f.field} className="text-body">
                          {f.field}: <span className="text-clay-600">{f.from}</span>{' '}
                          <span className="text-leaf-600">→</span>{' '}
                          <span className="font-semibold text-leaf-600">{f.to}</span>
                        </div>
                      ))}
                    </div>
                    {s.params.via && (
                      <div className="mt-1.5 text-xs text-muted">Method: {s.params.via}</div>
                    )}
                  </div>
                )}

                {s.params?.do && (
                  <p className="mt-2.5 text-sm leading-relaxed text-body">
                    {s.params.why ? `${s.params.why} — ` : ''}
                    {s.params.do}
                  </p>
                )}
                {s.params?.why && !s.params?.do && (
                  <p className="mt-2 text-xs text-sun-600">{s.params.why}</p>
                )}

                {/* 8-Guard Safety Chain (a hand-over changes nothing, so it needs no chain) */}
                {s.kind === 'escalate' ? (
                  <p className="mt-2 text-xs text-muted">A hand-over changes nothing in production, so it is always allowed.</p>
                ) : (
                  <GuardChainRow guards={s.guards} />
                )}

                {/* Approval / Execution receipts */}
                {(approved || action || rejected) && (
                  <div className="mt-3 flex flex-wrap gap-3 text-xs">
                    {rejected && (
                      <span className="inline-flex items-center gap-1.5 text-clay-600">
                        <XIcon className="h-3.5 w-3.5" />
                        Rejected by <strong className="font-mono">{rejected.by}</strong> at {fmtTime(rejected.at)}
                        {rejected.comment ? ` — “${rejected.comment}”` : ''}
                      </span>
                    )}
                    {approved && (
                      <span className="inline-flex items-center gap-1.5 text-leaf-600">
                        <CheckIcon className="h-3.5 w-3.5" />
                        Approved by <strong className="font-mono">{approved.by}</strong> at {fmtTime(approved.at)}
                      </span>
                    )}
                    {action && (
                      <span className="basis-full text-soft">
                        Action status: <strong className="font-mono text-ink">{action.status}</strong>
                        {action.note ? ` — ${action.note}` : ''}
                      </span>
                    )}
                  </div>
                )}
                {action?.git && <GitCommit git={action.git} />}

                {/* Controls for non-escalate steps */}
                {s.kind !== 'escalate' && (
                  <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-3">
                    <Button
                      size="sm"
                      kind={!approved && !isRefusedByController ? 'amber' : 'secondary'}
                      disabled={!!approveDisabledReason || busy}
                      title={approveDisabledReason || `Approve ${s.kind} as ${op.actor}`}
                      onClick={() =>
                        onAct(`/incidents/${inc.id}/approvals`, 'POST', { action_id: s.id, decision: 'approve' })
                      }
                    >
                      {approved ? 'Approved' : 'Approve'}
                    </Button>
                    <Button
                      size="sm"
                      kind="ghost"
                      disabled={!!rejectDisabledReason || busy}
                      title={rejectDisabledReason || 'Reject this step: nothing runs until it is approved again or re-planned'}
                      onClick={() =>
                        onAct(`/incidents/${inc.id}/approvals`, 'POST', { action_id: s.id, decision: 'reject' })
                      }
                    >
                      Reject
                    </Button>
                    <Button
                      size="sm"
                      kind="ghost"
                      disabled={!canApprove || !canApproveState || busy}
                      title={
                        !canApprove
                          ? `Requires ${rolesFor('approve')} role`
                          : !canApproveState
                            ? `Cannot escalate from ${inc.state}`
                            : 'Escalate this incident to human on-call'
                      }
                      onClick={() =>
                        onAct(`/incidents/${inc.id}/approvals`, 'POST', { action_id: s.id, decision: 'escalate' })
                      }
                    >
                      Escalate
                    </Button>

                    <div className="ml-auto flex flex-wrap items-center gap-2">
                      {editingKey !== s.id ? (
                        <button
                          type="button"
                          onClick={() => setEditingKey(s.id)}
                          className="font-mono text-xs text-muted underline-offset-2 hover:text-ink hover:underline"
                          title="Idempotency key: the same key never applies the action twice. Click to edit."
                        >
                          key {keyFor(s)}
                        </button>
                      ) : (
                      <label className="flex items-center gap-1.5 text-xs text-muted">
                        <span>Key</span>
                        <input
                          autoFocus
                          onBlur={() => setEditingKey(null)}
                          value={keyFor(s)}
                          onChange={(e) => setKeys({ ...keys, [s.id]: e.target.value })}
                          aria-label={`Idempotency key for ${s.id}`}
                          className="min-h-[36px] w-44 rounded-lg bg-white px-2.5 font-mono text-xs text-ink ring-1 ring-line-strong sm:w-52"
                        />
                      </label>
                      )}
                      {isApplied ? (
                        <Button
                          size="sm"
                          kind="secondary"
                          disabled={!canExecute || busy}
                          title="Send the same idempotency key again to verify replay suppression (200 replayed, not applied twice)"
                          onClick={() =>
                            onAct(`/incidents/${inc.id}/actions`, 'POST', {
                              action_id: s.id,
                              action: s.kind,
                              target: s.target,
                              idempotency_key: keyFor(s),
                            })
                          }
                        >
                          Test idempotent replay
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          kind="primary"
                          disabled={!!executeDisabledReason || busy}
                          title={executeDisabledReason || `Queue ${s.kind} in the worker`}
                          onClick={() =>
                            onAct(`/incidents/${inc.id}/actions`, 'POST', {
                              action_id: s.id,
                              action: s.kind,
                              target: s.target,
                              idempotency_key: keyFor(s),
                            })
                          }
                        >
                          Execute
                        </Button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      {canReplanState && (
        <div className="mt-4 flex items-center justify-end border-t border-line pt-3">
          <Button
            size="sm"
            kind="secondary"
            disabled={!canApprove || busy}
            title={
              canApprove
                ? 'Builds the plan again from the current evidence and autonomy level; every step asks for approval again'
                : `Requires ${rolesFor('approve')} role`
            }
            onClick={() => onAct(`/incidents/${inc.id}/plans`, 'POST', {})}
          >
            Plan again
          </Button>
        </div>
      )}
    </Surface>
  )
}

export function VerificationSection({
  inc,
  op,
  closeNote,
  setCloseNote,
  onAct,
  busy,
}: {
  inc: IncidentDetail
  op: Operator
  closeNote: string
  setCloseNote: (s: string) => void
  onAct: (path: string, method: string, body?: object) => Promise<unknown>
  busy: boolean
}) {
  // Prefer post-execution worker verification; fall back to Part II analysis-level verification (e.g., Scenario M)
  const workerVer = inc.verification
  const analysisVer = inc.analysis.verification ?? inc.analysis.attribution.verification ?? null
  const activeVer = workerVer ?? analysisVer

  const isMetastable = !!(
    activeVer &&
    activeVer.cause_removed &&
    !activeVer.symptom_resolved
  )

  const canVerifyRole = canRole(op.role, 'verify')
  const canCloseRole = canRole(op.role, 'close')
  const inVerifying = inc.state === 'VERIFYING'

  const canRecordRecovered = inVerifying && !!workerVer?.symptom_resolved && canVerifyRole
  const recordRecoveredTooltip = !canVerifyRole
    ? `Requires ${rolesFor('verify')} role`
    : !inVerifying
      ? `Verification can only be recorded in VERIFYING state (currently ${inc.state})`
      : !workerVer?.symptom_resolved
        ? 'Measured indicator has not recovered yet — humans cannot overrule the numbers'
        : 'Confirm measured recovery'

  const canRecordNotRecovered = inVerifying && canVerifyRole
  const recordNotRecoveredTooltip = !canVerifyRole
    ? `Requires ${rolesFor('verify')} role`
    : !inVerifying
      ? `Only available in VERIFYING state (currently ${inc.state})`
      : 'Mark incident as not recovered and return to planning'

  const canClose = inVerifying && !!workerVer?.symptom_resolved && !!workerVer?.confirmed_by && canCloseRole
  const closeTooltip = !canCloseRole
    ? `Requires ${rolesFor('close')} role`
    : inc.state === 'RESOLVED'
      ? 'Incident is already resolved'
      : !workerVer?.symptom_resolved
        ? 'A measured recovery is required before closing'
        : !workerVer?.confirmed_by
          ? 'Confirm recovery first, then close'
          : 'Close incident and record error budget consumed'

  if (!activeVer) return null // nothing has run, so there is nothing to check yet

  const tone: 'default' | 'good' | 'warn' | 'bad' = activeVer
    ? activeVer.symptom_resolved
      ? 'good'
      : isMetastable
        ? 'warn'
        : 'bad'
    : 'default'

  return (
    <Surface
      step={4}
      tour="verify"
      title="Did the fix work?"
      subtitle="Two separate checks: the cause is gone, and users stopped failing. A human confirms before closing."
      tone={tone}
      right={
        workerVer?.method ? (
          <span className="rounded bg-sun-500/15 px-2 py-0.5 font-mono text-xs text-sun-600 ring-1 ring-sun-500/30">
            simulated · {workerVer.method}
          </span>
        ) : analysisVer?.hold_minutes ? (
          <span className="font-mono text-xs text-muted">hold window {analysisVer.hold_minutes} min</span>
        ) : undefined
      }
    >
      {(
        <div className="space-y-4">
          {/* Two unmistakable separate checks */}
          <div className="grid gap-3 sm:grid-cols-2">
            <div
              className={`flex items-center gap-3 rounded-xl px-4 py-3.5 ring-1 ${
                activeVer.cause_removed
                  ? 'bg-leaf-50 ring-leaf-500/40'
                  : 'bg-clay-50 ring-clay-500/40'
              }`}
            >
              <span
                className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${
                  activeVer.cause_removed ? 'bg-leaf-500/20 text-leaf-600' : 'bg-clay-500/20 text-clay-600'
                }`}
              >
                {activeVer.cause_removed ? <CheckIcon className="h-4 w-4" /> : <XIcon className="h-4 w-4" />}
              </span>
              <div>
                <div className="text-xs text-muted">Check 1 · Cause removed</div>
                <div className="text-sm font-semibold text-ink">
                  {activeVer.cause_removed ? 'Yes — desired value is live' : 'No — trigger still present'}
                </div>
                {analysisVer?.fix && !workerVer && (
                  <div className="mt-0.5 font-mono text-xs text-soft">
                    fix {analysisVer.fix} at {fmtTime(analysisVer.effective_at)}
                  </div>
                )}
              </div>
            </div>

            <div
              className={`flex items-center gap-3 rounded-xl px-4 py-3.5 ring-1 ${
                activeVer.symptom_resolved
                  ? 'bg-leaf-50 ring-leaf-500/40'
                  : 'bg-clay-50 ring-clay-500/40'
              }`}
            >
              <span
                className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${
                  activeVer.symptom_resolved ? 'bg-leaf-500/20 text-leaf-600' : 'bg-clay-500/20 text-clay-600'
                }`}
              >
                {activeVer.symptom_resolved ? <CheckIcon className="h-4 w-4" /> : <XIcon className="h-4 w-4" />}
              </span>
              <div>
                <div className="text-xs text-muted">Check 2 · Symptom resolved</div>
                <div className="text-sm font-semibold text-ink">
                  {activeVer.symptom_resolved ? 'Yes — user indicator recovered' : 'No — users still see failures'}
                </div>
                {workerVer?.before && workerVer?.after ? (
                  <div className="mt-0.5 font-mono text-xs tabular-nums text-soft">
                    {pct(workerVer.before.rate)} → {pct(workerVer.after.rate, 3)} (burn {num(workerVer.before.burn_rate)}× → {num(workerVer.after.burn_rate)}×)
                  </div>
                ) : analysisVer?.error_rate_after != null ? (
                  <div className="mt-0.5 font-mono text-xs tabular-nums text-clay-600">
                    error rate after revert: {pct(analysisVer.error_rate_after, 2)}
                  </div>
                ) : null}
              </div>
            </div>
          </div>

          {/* Unmistakable metastable callout (Scenario M / D) */}
          {isMetastable && (
            <div className="flex items-start gap-3 rounded-xl border border-sun-200 bg-sun-50 p-4">
              <AlertIcon className="mt-0.5 h-5 w-5 shrink-0 text-sun-600" />
              <div className="text-sm">
                <div className="font-semibold text-sun-800">
                  Cause removed, symptom persists
                </div>
                <p className="mt-1 leading-relaxed text-sun-700">
                  {analysisVer?.note || workerVer?.summary || 'The revert is live, but retries and queued work keep the upstream overloaded. Reverting again would loop; shed load instead — a human decides.'}
                </p>
              </div>
            </div>
          )}

          {!isMetastable && (workerVer?.summary || analysisVer?.note) && (
            <p className="text-sm leading-relaxed text-body">{workerVer?.summary || analysisVer?.note}</p>
          )}

          {workerVer?.confirmed_by && (
            <div className="inline-flex items-center gap-1.5 text-xs text-leaf-600">
              <CheckIcon className="h-3.5 w-3.5" />
              Recovery confirmed by <strong className="font-mono">{workerVer.confirmed_by}</strong>
            </div>
          )}
        </div>
      )}

      {/* Verification & Closure controls */}
      {inc.state === 'VERIFYING' ? (
        <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-line pt-4">
          <Button
            size="sm"
            kind={canRecordRecovered && !workerVer?.confirmed_by ? 'primary' : 'secondary'}
            disabled={!canRecordRecovered || !!workerVer?.confirmed_by || busy}
            title={workerVer?.confirmed_by ? `Already confirmed by ${workerVer.confirmed_by}` : recordRecoveredTooltip}
            onClick={() => onAct(`/incidents/${inc.id}/verification`, 'POST', { outcome: 'recovered' })}
          >
            {workerVer?.confirmed_by ? 'Recovery confirmed' : 'Confirm recovery'}
          </Button>
          <Button
            size="sm"
            kind="secondary"
            disabled={!canRecordNotRecovered || busy}
            title={recordNotRecoveredTooltip}
            onClick={() => onAct(`/incidents/${inc.id}/verification`, 'POST', { outcome: 'not_recovered' })}
          >
            Record: not recovered
          </Button>

          <div className="ml-auto flex flex-wrap items-center gap-2">
            <input
              value={closeNote}
              onChange={(e) => setCloseNote(e.target.value)}
              placeholder="Optional closure summary"
              aria-label="Closure summary"
              className="min-h-[36px] w-56 rounded-lg bg-white px-3 text-xs text-ink placeholder:text-muted ring-1 ring-line"
            />
            <Button
              size="sm"
              kind={canClose ? 'primary' : 'secondary'}
              disabled={!canClose || busy}
              title={closeTooltip}
              onClick={() => onAct(`/incidents/${inc.id}/closure`, 'POST', { summary: closeNote || undefined })}
            >
              Close incident
            </Button>
          </div>
        </div>
      ) : (
        inc.closure && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-leaf-50 px-4 py-3 text-xs text-leaf-600 ring-1 ring-leaf-200">
            <span>
              Closed by <strong className="font-mono">{inc.closure.by}</strong> at {fmtTime(inc.closure.at)}
              {inc.closure.summary ? ` — “${inc.closure.summary}”` : ''}
            </span>
            <span className="font-mono tabular-nums">
              budget consumed: {inc.closure.budget_consumed_errors.toLocaleString()} errors ({pct(inc.closure.budget_consumed_fraction)})
            </span>
          </div>
        )
      )}
    </Surface>
  )
}

/** The real commit an approved fix made in the local Git repository, with its diff one click away. */
function GitCommit({ git }: { git: GitReceipt }) {
  const repo = git.repo.split('/').slice(-2).join('/')
  return (
    <div className="mt-3 rounded-xl bg-wash px-3 py-2.5 text-xs text-body ring-1 ring-line">
      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
        <span className="font-semibold text-ink">{git.already ? 'Already in Git:' : 'Committed to Git:'}</span>
        <code className="rounded bg-white px-1.5 py-0.5 font-mono text-ink ring-1 ring-line">{git.commit.slice(0, 7)}</code>
        <span>
          on <span className="font-mono">{git.branch}</span>
          {git.merge && (
            <>
              {' '}· CI {git.ci} · PR #{git.pr} merged into <span className="font-mono">main</span> as{' '}
              <code className="font-mono">{git.merge.slice(0, 7)}</code>
            </>
          )}
        </span>
        <span className="text-muted">
          in <span className="font-mono">{repo}</span> · {git.files.join(', ')}
        </span>
      </div>
      {git.diff && (
        <details className="mt-2">
          <summary className="cursor-pointer font-medium text-mist-700 hover:text-ink">Show the change</summary>
          <pre className="mt-2 max-h-72 overflow-auto rounded-lg bg-white p-2.5 font-mono text-[11px] leading-relaxed ring-1 ring-line">
            {git.diff.split('\n').map((l, i) => (
              <div key={i} className={l.startsWith('+') && !l.startsWith('+++') ? 'text-leaf-700' : l.startsWith('-') && !l.startsWith('---') ? 'text-clay-600' : ''}>
                {l || ' '}
              </div>
            ))}
          </pre>
        </details>
      )}
    </div>
  )
}
