import { actionLabel, canRole, guardLabel, num, pct, plainReason, rolesFor } from '../api'
import { BudIndicator, CheckIcon } from '../Icons'
import type { IncidentDetail, Operator, PlanStep } from '../types'
import { Button } from '../ui'
import { firstBlockingGuard } from './PlanAndVerifySection'

const MAIN_FLOW = [
  { id: 'DETECTED', label: 'Detected' },
  { id: 'ATTRIBUTING', label: 'Attributing' },
  { id: 'ATTRIBUTED', label: 'Attributed' },
  { id: 'PLANNING', label: 'Planning' },
  { id: 'AWAITING_APPROVAL', label: 'Awaiting approval' },
  { id: 'EXECUTING', label: 'Executing' },
  { id: 'VERIFYING', label: 'Verifying' },
  { id: 'RESOLVED', label: 'Resolved' },
]

const SIDE_BRANCHES = [
  { id: 'NEEDS_REVIEW', label: 'Needs review' },
  { id: 'UNATTRIBUTED', label: 'Unattributed' },
  { id: 'ESCALATED', label: 'Escalated' },
]

export function LifecycleTrack({ state }: { state: string }) {
  const mainIdx = MAIN_FLOW.findIndex((s) => s.id === state)
  const activeSide = SIDE_BRANCHES.find((s) => s.id === state)

  return (
    <div
      className="rounded-2xl border border-[#e3e9e5] bg-white shadow-[0_1px_2px_rgba(16,24,20,0.04)] px-4 py-3"
      aria-label={`Incident lifecycle: currently ${state}`}
    >
      <div className="flex flex-wrap items-center gap-y-2">
        <ol className="flex flex-wrap items-center gap-1">
          {MAIN_FLOW.map((step, idx) => {
            const isCurrent = step.id === state
            const isPast = mainIdx > idx
            const cls = isCurrent
              ? 'bg-[#15803d] text-[#ffffff] ring-1 ring-[#16a34a]/60 font-semibold'
              : isPast
                ? 'bg-[#e8efeb] text-[#15803d] ring-1 ring-[#d3ddd7]'
                : 'bg-[#ffffff] text-[#7c8a82] ring-1 ring-[#e3e9e5]'
            return (
              <li key={step.id} className="flex items-center gap-1">
                <span
                  aria-current={isCurrent ? 'step' : undefined}
                  className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs transition-colors duration-150 ${cls}`}
                >
                  {isPast && <CheckIcon className="h-3 w-3 text-[#15803d]" />}
                  {step.label}
                </span>
                {idx < MAIN_FLOW.length - 1 && (
                  <span className="px-0.5 text-xs text-[#a3b0a8]" aria-hidden="true">
                    →
                  </span>
                )}
              </li>
            )
          })}
        </ol>

        <div className="ml-auto flex flex-wrap items-center gap-1.5 pl-3">
          <span className="text-xs text-[#7c8a82]">Side branches:</span>
          {SIDE_BRANCHES.map((branch) => {
            const isCurrent = branch.id === state
            const cls = isCurrent
              ? branch.id === 'ESCALATED'
                ? 'bg-[#dc2626] text-[#ffffff] ring-1 ring-[#f87171]/60 font-semibold'
                : 'bg-[#b45309] text-[#ffffff] ring-1 ring-[#f59e0b]/60 font-semibold'
              : 'bg-[#ffffff] text-[#7c8a82] ring-1 ring-[#e3e9e5]'
            return (
              <span
                key={branch.id}
                aria-current={isCurrent ? 'step' : undefined}
                className={`rounded-md px-2 py-1 text-xs transition-colors duration-150 ${cls}`}
              >
                {branch.label}
              </span>
            )
          })}
        </div>
      </div>
      {activeSide && (
        <div className="mt-2 text-xs text-[#854d0e]">
          Currently on side branch <strong className="font-mono text-[#101814]">{activeSide.id}</strong> — waiting for human judgement.
        </div>
      )}
    </div>
  )
}

type Btn = {
  label: string
  kind: 'primary' | 'amber' | 'secondary' | 'ghost'
  disabled: boolean
  title: string
  onClick: () => void
}

export function NextActionBar({
  inc,
  op,
  keyFor,
  closeNote,
  onAct,
  busy,
  killSwitch,
}: {
  inc: IncidentDetail
  op: Operator
  keyFor: (s: PlanStep) => string
  closeNote: string
  onAct: (path: string, method: string, body?: object) => Promise<unknown>
  busy: boolean
  killSwitch: boolean
}) {
  const an = inc.analysis
  const cause = an.attribution.cause
  const workerVer = inc.verification
  const analysisVer = an.verification ?? an.attribution.verification ?? null

  // Pick the first live (non-escalate, not rejected) step, preferring one not refused by SelfHealOwnershipGuard
  const actionableSteps = inc.plan.filter((s) => s.kind !== 'escalate')
  const liveSteps = actionableSteps.filter((s) => !s.rejected)
  const rejectedStep = actionableSteps.find((s) => s.rejected) ?? null
  const primaryStep =
    liveSteps.find((s) => firstBlockingGuard(s)?.guard !== 'SelfHealOwnershipGuard') ?? liveSteps[0] ?? null
  const stop = firstBlockingGuard(primaryStep)
  const approved = primaryStep ? inc.approvals[primaryStep.id] : undefined

  const canApprove = canRole(op.role, 'approve')
  const canExecute = canRole(op.role, 'execute')
  const canVerify = canRole(op.role, 'verify')
  const canClose = canRole(op.role, 'close')
  const canConfirm = canRole(op.role, 'confirm_attribution')
  const canSetAutonomy = canRole(op.role, 'set_autonomy')

  // Determine bud state, proposal summary, stopping reason, and ONE primary action
  let bud: 'open' | 'closed' | 'alert' = 'closed'
  let proposalText = 'Review evidence and decide whether to intervene.'
  let stopText = ''
  let toneCls = 'border-[#e3e9e5] bg-[#ffffff]'
  let primaryBtn: Btn | null = null
  let secondaryBtns: Btn[] = []

  if (inc.state === 'RESOLVED') {
    bud = 'open'
    toneCls = 'border-[#bbf7d0] bg-[#ecfdf3]'
    proposalText = 'Incident resolved and verified.'
    stopText = inc.closure
      ? `Closed by ${inc.closure.by} · ${inc.closure.budget_consumed_errors.toLocaleString()} errors consumed (${pct(inc.closure.budget_consumed_fraction)} of monthly budget).`
      : 'Measured recovery was confirmed by an operator.'
  } else if (inc.state === 'EXECUTING') {
    bud = 'open'
    toneCls = 'border-[#bbf7d0] bg-[#ecfdf3]'
    proposalText = primaryStep
      ? `Worker is executing ${actionLabel(primaryStep.kind)} on ${primaryStep.target ?? 'target'}.`
      : 'Worker is applying the approved remediation.'
    stopText = 'Post-fix telemetry will be replayed and verified automatically.'
  } else if (inc.state === 'VERIFYING') {
    if (!workerVer) {
      bud = 'open'
      proposalText = 'Measuring post-fix telemetry to verify recovery.'
      stopText = 'Waiting for the verifier to report whether both the cause and user symptom cleared.'
    } else if (workerVer.symptom_resolved && !workerVer.confirmed_by) {
      bud = 'open'
      toneCls = 'border-[#bbf7d0] bg-[#ecfdf3]'
      proposalText = `Measured recovery: error rate fell from ${pct(workerVer.before?.rate)} to ${pct(workerVer.after?.rate, 3)} (burn ${num(workerVer.before?.burn_rate)}× → ${num(workerVer.after?.burn_rate)}×).`
      stopText = 'Ready for human sign-off before closing.'
      primaryBtn = {
        label: 'Confirm recovery',
        kind: 'primary',
        disabled: !canVerify || busy,
        title: canVerify ? 'Record verified recovery' : `Requires ${rolesFor('verify')} role`,
        onClick: () => onAct(`/incidents/${inc.id}/verification`, 'POST', { outcome: 'recovered' }),
      }
    } else if (workerVer.symptom_resolved && workerVer.confirmed_by) {
      bud = 'open'
      toneCls = 'border-[#bbf7d0] bg-[#ecfdf3]'
      proposalText = `Recovery confirmed by ${workerVer.confirmed_by}.`
      stopText = 'Close the incident to record final error budget consumption.'
      primaryBtn = {
        label: 'Close incident',
        kind: 'primary',
        disabled: !canClose || busy,
        title: canClose ? 'Close this incident and record budget consumed' : `Requires ${rolesFor('close')} role`,
        onClick: () => onAct(`/incidents/${inc.id}/closure`, 'POST', { summary: closeNote || undefined }),
      }
    } else {
      bud = 'alert'
      toneCls = 'border-[#fecaca] bg-[#fef2f2]'
      proposalText = workerVer.cause_removed
        ? 'Cause removed, but user-visible symptoms persist.'
        : 'Remediation did not restore the indicator.'
      stopText = workerVer.summary || 'Do not close an unverified incident; record not recovered to re-plan.'
      primaryBtn = {
        label: 'Record: not recovered',
        kind: 'amber',
        disabled: !canVerify || busy,
        title: canVerify ? 'Record that the fix did not resolve symptoms' : `Requires ${rolesFor('verify')} role`,
        onClick: () => onAct(`/incidents/${inc.id}/verification`, 'POST', { outcome: 'not_recovered' }),
      }
    }
  } else if (inc.state === 'AWAITING_APPROVAL' || inc.state === 'PLANNING') {
    const rejectBtn = (s: PlanStep): Btn => ({
      label: 'Reject',
      kind: 'ghost',
      disabled: !canApprove || busy,
      title: canApprove
        ? `Reject ${actionLabel(s.kind)}: nothing runs until it is approved again or re-planned`
        : `Requires ${rolesFor('approve')} role`,
      onClick: () => onAct(`/incidents/${inc.id}/approvals`, 'POST', { action_id: s.id, decision: 'reject' }),
    })
    if (!primaryStep && rejectedStep?.rejected) {
      const r = rejectedStep.rejected
      toneCls = 'border-[#fde68a] bg-[#fffbeb]'
      proposalText = `Plan rejected by ${r.by}.`
      stopText = `Nothing will run.${r.comment ? ` Reason: “${r.comment}”.` : ''} Build a new plan from the ladder, or hand the incident to a human engineer.`
      primaryBtn = {
        label: 'Re-plan',
        kind: 'amber',
        disabled: !canApprove || busy,
        title: canApprove ? 'Build a fresh plan from the remediation ladder' : `Requires ${rolesFor('approve')} role`,
        onClick: () => onAct(`/incidents/${inc.id}/plans`, 'POST', {}),
      }
      secondaryBtns = [
        {
          label: 'Escalate',
          kind: 'ghost',
          disabled: !canApprove || busy,
          title: canApprove ? 'Hand the incident to a human engineer with the evidence bundle' : `Requires ${rolesFor('approve')} role`,
          onClick: () =>
            onAct(`/incidents/${inc.id}/approvals`, 'POST', { action_id: rejectedStep.id, decision: 'escalate' }),
        },
      ]
    } else if (primaryStep) {
      const verb = actionLabel(primaryStep.kind)
      const targetLabel = primaryStep.target ? ` on ${primaryStep.target}` : ''
      proposalText = `TWOLEAF proposes a ${verb}${targetLabel}.`
      if (analysisVer?.metastable && primaryStep.kind === 'shed_load') {
        proposalText = `Cause was reverted, but retries sustain overload — TWOLEAF proposes shed load on ${primaryStep.target ?? 'upstream'} instead of reverting again.`
      }
      secondaryBtns = [rejectBtn(primaryStep)]
      // L0/L1 never run an action, whatever guard the chain happens to stop at first (human recency comes before
      // autonomy), so the level is the thing to change, not the approval
      const lowLevel = inc.autonomy_effective === 'L0' || inc.autonomy_effective === 'L1'
      const autonomyBlock = lowLevel || (stop?.guard === 'AutonomyGuard' && stop.verdict === 'refuse')
      if (primaryStep.may_execute) {
        bud = 'open'
        toneCls = 'border-[#bbf7d0] bg-[#ecfdf3]'
        stopText = approved
          ? `Approved by ${approved.by} — all 8 safety guards passed.`
          : 'All 8 safety guards cleared — ready to execute.'
        primaryBtn = {
          label: `Execute ${verb}`,
          kind: 'primary',
          disabled: !canExecute || busy,
          title: canExecute ? `Queue the ${verb} in the worker` : `Requires ${rolesFor('execute')} role`,
          onClick: () =>
            onAct(`/incidents/${inc.id}/actions`, 'POST', {
              action_id: primaryStep.id,
              action: primaryStep.kind,
              target: primaryStep.target,
              idempotency_key: keyFor(primaryStep),
            }),
        }
      } else if (killSwitch) {
        bud = 'alert'
        toneCls = 'border-[#fecaca] bg-[#fef2f2]'
        stopText = 'Kill switch is on: every incident is held at L0 and nothing runs. Release it in the top bar to continue.'
      } else if (autonomyBlock) {
        bud = 'alert'
        toneCls = 'border-[#fde68a] bg-[#fffbeb]'
        stopText = `${
          inc.autonomy_effective === 'L0'
            ? 'Autonomy L0 (observe only): TWOLEAF watches and proposes, nothing runs.'
            : inc.autonomy_effective === 'L1'
              ? `Autonomy L1 (suggest): a human performs ${verb}; TWOLEAF does not run it.`
              : `${guardLabel(stop?.guard)}: ${plainReason(stop?.reason)}.`
        }${approved ? ` Approved by ${approved.by}.` : ''}`
        primaryBtn = {
          label: 'Set this incident to L2',
          kind: 'amber',
          disabled: !canSetAutonomy || busy,
          title: canSetAutonomy
            ? `L2 lets ${verb} run after a named approval. A new plan is built, so it asks for approval again.`
            : `Requires ${rolesFor('set_autonomy')} role`,
          onClick: () => onAct('/autonomy', 'POST', { incident: inc.id, level: 'L2' }),
        }
      } else {
        bud = stop?.verdict === 'refuse' ? 'alert' : 'closed'
        toneCls =
          stop?.verdict === 'refuse'
            ? 'border-[#fde68a] bg-[#fffbeb]'
            : 'border-[#fde68a] bg-[#fffbeb]'
        stopText = stop ? `${guardLabel(stop.guard)}: ${plainReason(stop.reason)}` : 'Held by the safety chain until a human approves.'
        const isSelfHealRefusal = stop?.guard === 'SelfHealOwnershipGuard'
        primaryBtn = {
          label: approved ? `Approved · held by ${guardLabel(stop?.guard).toLowerCase()}` : `Approve ${verb}`,
          kind: 'amber',
          disabled: !canApprove || isSelfHealRefusal || !!approved || busy,
          title: !canApprove
            ? `Requires ${rolesFor('approve')} role`
            : isSelfHealRefusal
              ? 'Live action refused by SelfHealOwnershipGuard — use the Git revert PR step instead'
              : approved
                ? `Approved by ${approved.by}; ${guardLabel(stop?.guard).toLowerCase()} still holds it`
                : `Approve the ${verb} as ${op.actor}`,
          onClick: () =>
            onAct(`/incidents/${inc.id}/approvals`, 'POST', {
              action_id: primaryStep.id,
              decision: 'approve',
            }),
        }
      }
    } else {
      bud = 'closed'
      proposalText = 'No automated remediation step is available.'
      stopText = 'A human engineer needs to review and decide the next step.'
    }
  } else if (inc.state === 'ESCALATED') {
    bud = 'alert'
    toneCls = 'border-[#fecaca] bg-[#fef2f2]'
    proposalText = an.controller_fight
      ? 'GitOps controller fight detected — live rollback refused.'
      : 'Escalated to a human engineer with full evidence bundle.'
    stopText = an.escalate || an.controller_fight?.summary || 'TWOLEAF stopped automatically to prevent loops or controller fights.'
    primaryBtn = {
      label: 'Re-plan from ladder',
      kind: 'secondary',
      disabled: !canApprove || busy,
      title: canApprove ? 'Resume incident and rebuild plan from ladder' : `Requires ${rolesFor('approve')} role`,
      onClick: () => onAct(`/incidents/${inc.id}/plans`, 'POST', {}),
    }
  } else {
    // NEEDS_REVIEW / UNATTRIBUTED / ATTRIBUTED
    bud = 'closed'
    toneCls = 'border-[#fde68a] bg-[#fffbeb]'
    const finding = an.attribution.finding ?? an.attribution.status
    if (finding === 'NO_INCIDENT') {
      bud = 'open'
      toneCls = 'border-[#bbf7d0] bg-[#ffffff]'
      proposalText = 'No immediate rollback needed — edge traffic is healthy.'
      stopText = an.attribution.latent_risks?.length
        ? 'Review the latent capacity risk flagged below before the next traffic peak.'
        : 'Monitor the affected merchant or route.'
    } else if (finding === 'INSUFFICIENT_EVIDENCE' || (finding === 'UNATTRIBUTED' && !cause?.object)) {
      proposalText = 'TWOLEAF abstained rather than guessing a root cause.'
      stopText = 'Gather the missing telemetry listed below before taking any remediation action.'
    } else if (finding === 'SYMPTOM_ONLY') {
      proposalText = 'Symptom confirmed without a matching configuration change.'
      stopText = 'Inspect the slow upstream service directly; no config revert is proposed.'
    } else {
      proposalText = cause?.object
        ? `Candidate cause identified: ${cause.object}.`
        : 'Human review required before planning remediation.'
      stopText =
        inc.state === 'NEEDS_REVIEW'
          ? 'A human checks the cause. Confirm it to build a plan; until then nothing runs.'
          : 'Confirm or decline the proposed cause to continue.'
      if (cause?.commit) {
        primaryBtn = {
          label: 'Confirm cause',
          kind: 'amber',
          disabled: !canConfirm || busy,
          title: canConfirm ? 'Confirm this root cause and route to planning' : `Requires ${rolesFor('confirm_attribution')} role`,
          onClick: () =>
            onAct(`/incidents/${inc.id}/attribution`, 'POST', {
              decision: 'confirm',
              change_event: cause.commit,
              object_kind: cause.object?.split('/')[0],
              object_name: cause.object?.split('/')[1],
              field: cause.field,
              previous_value: cause.previous_value,
              current_value: cause.current_value,
              ruled_out: an.attribution.ruled_out?.map((r) => `${r.change ?? r.object}: ${r.why_not}`),
            }),
        }
      }
    }
  }

  return (
    <div
      key={`${inc.state}|${proposalText}|${stopText}|${primaryBtn?.label ?? ''}`}
      className={`animate-state-settle flex flex-col gap-4 rounded-xl border px-5 py-4 sm:flex-row sm:items-center sm:justify-between ${toneCls}`}
    >
      <div className="flex min-w-0 flex-1 items-start gap-3.5">
        <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#f6f8f7]/70 ring-1 ring-black/5">
          <BudIndicator state={bud} className="h-6 w-6" />
        </div>
        <div className="min-w-0">
          <div className="text-sm font-semibold text-[#101814]">{proposalText}</div>
          {stopText && (
            <p className="mt-1 max-w-[72ch] text-xs leading-relaxed text-[#1f2a24]">{stopText}</p>
          )}
        </div>
      </div>

      {(primaryBtn || secondaryBtns.length > 0) && (
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
          {[...secondaryBtns, ...(primaryBtn ? [primaryBtn] : [])].map((b) => (
            <Button
              key={b.label}
              kind={b.kind}
              disabled={b.disabled}
              loading={busy}
              title={b.title}
              onClick={b.onClick}
            >
              {b.label}
            </Button>
          ))}
        </div>
      )}
    </div>
  )
}
