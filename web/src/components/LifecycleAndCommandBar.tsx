import { Fragment, useState } from 'react'
import { actionLabel, canRole, guardLabel, num, pct, plainReason, rolesFor } from '../api'
import { BudIndicator, CheckIcon, InfoIcon } from '../Icons'
import type { GitReceipt, IncidentDetail, Operator, PlanStep } from '../types'
import { Button } from '../ui'
import { buildWhatIsHappeningSentence } from './ObserveSection'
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
  { id: 'ESCALATED', label: 'Escalated' },
]

// what each step means, for the tooltip and the line under the track
const STATE_HELP: Record<string, string> = {
  DETECTED: 'TWOLEAF saw users failing and opened this incident.',
  ATTRIBUTING: 'TWOLEAF is searching the recorded changes for the cause.',
  ATTRIBUTED: 'The cause is named. A plan comes next.',
  PLANNING: 'TWOLEAF lists the fixes, safest first, and runs the safety checks on each.',
  AWAITING_APPROVAL: 'A plan is ready. Nothing runs until a person approves it.',
  EXECUTING: 'The approved fix is running.',
  VERIFYING: 'TWOLEAF measures two things: the cause is gone, and users stopped failing.',
  RESOLVED: 'The fix was measured and a person closed the incident.',
  NEEDS_REVIEW: 'TWOLEAF is not sure, so it asks you one question before doing anything.',
  ESCALATED: 'Nothing safe is left to do automatically, so an engineer takes over.',
}

export function LifecycleTrack({ state }: { state: string }) {
  const mainIdx = MAIN_FLOW.findIndex((s) => s.id === state)
  const current = [...MAIN_FLOW, ...SIDE_BRANCHES].find((s) => s.id === state)

  return (
    <div
      data-tour="lifecycle"
      className="rounded-2xl border border-line bg-white px-4 py-3 shadow-card"
      aria-label={`Incident lifecycle: currently ${state}`}
    >
      <div className="flex flex-wrap items-center gap-y-2">
        <ol className="flex flex-wrap items-center gap-1">
          {MAIN_FLOW.map((step, idx) => {
            const isCurrent = step.id === state
            const isPast = mainIdx > idx
            const cls = isCurrent
              ? 'bg-leaf-600 text-white ring-1 ring-leaf-500/60 font-semibold'
              : isPast
                ? 'bg-wash-strong text-leaf-600 ring-1 ring-line-strong'
                : 'bg-white text-muted ring-1 ring-line'
            return (
              <li key={step.id} className="flex items-center gap-1">
                <span
                  aria-current={isCurrent ? 'step' : undefined}
                  title={STATE_HELP[step.id]}
                  className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs transition-colors duration-200 ${cls}`}
                >
                  {isPast && <CheckIcon className="h-3 w-3 text-leaf-600" />}
                  {step.label}
                </span>
                {idx < MAIN_FLOW.length - 1 && (
                  <span className="px-0.5 text-xs text-faint" aria-hidden="true">
                    →
                  </span>
                )}
              </li>
            )
          })}
        </ol>

        <div className="ml-auto flex flex-wrap items-center gap-1.5 pl-3">
          <span className="text-xs text-muted">Side branches:</span>
          {SIDE_BRANCHES.map((branch) => {
            const isCurrent = branch.id === state
            const cls = isCurrent
              ? branch.id === 'ESCALATED'
                ? 'bg-clay-600 text-white ring-1 ring-clay-400/60 font-semibold'
                : 'bg-sun-600 text-white ring-1 ring-sun-400/60 font-semibold'
              : 'bg-white text-muted ring-1 ring-line'
            return (
              <span
                key={branch.id}
                aria-current={isCurrent ? 'step' : undefined}
                title={STATE_HELP[branch.id]}
                className={`rounded-md px-2 py-1 text-xs transition-colors duration-150 ${cls}`}
              >
                {branch.label}
              </span>
            )
          })}
        </div>
      </div>
      {current && STATE_HELP[state] && (
        <p className="mt-2.5 flex items-start gap-2 border-t border-divider pt-2.5 text-sm text-soft">
          <InfoIcon className="mt-0.5 h-4 w-4 shrink-0 text-mist-600" />
          <span>
            <strong className="font-semibold text-ink">{current.label}:</strong> {STATE_HELP[state]}
          </span>
        </p>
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
  const changes = an.evidence_index?.changes ?? {}
  const candidateIds = (an.attribution.candidates ?? []).map((c) => c.change).filter((id) => changes[id])
  const finding = an.attribution.finding ?? an.attribution.status
  // a picker only where the reviewer names the cause; no-incident and symptom-only have one fixed answer
  const choices =
    inc.state !== 'NEEDS_REVIEW' || inc.plan.some((p) => p.rejected) || finding === 'NO_INCIDENT' || finding === 'SYMPTOM_ONLY'
      ? []
      : cause?.object
        ? candidateIds.length > 1 ? candidateIds : []
        : Object.keys(changes)
  const [pick, setPick] = useState('')
  const pickedId = choices.includes(pick) ? pick : (choices[0] ?? '')
  const changeLabel = (id: string) => {
    const c = changes[id]
    return [c.object ?? id, c.field ? `${c.field.split('.').pop()} ${c.previous_value ?? '?'} → ${c.current_value ?? '?'}` : null, c.commit && c.commit !== '(no commit)' ? c.commit : c.source]
      .filter(Boolean)
      .join(' · ')
  }
  const canSetAutonomy = canRole(op.role, 'set_autonomy')

  // Determine bud state, proposal summary, stopping reason, and ONE primary action
  let bud: 'open' | 'closed' | 'alert' = 'closed'
  let status = 'Working on it' // the state in plain words, above the headline
  let proposalText = 'Review evidence and decide whether to intervene.'
  let stopText = ''
  let toneCls = 'border-line bg-white'
  let primaryBtn: Btn | null = null
  let secondaryBtns: Btn[] = []

  if (inc.state === 'RESOLVED') {
    bud = 'open'
    toneCls = 'border-leaf-200 bg-leaf-50'
    status = 'Resolved'
    proposalText = 'Fixed, measured and closed.'
    stopText = inc.closure
      ? `Closed by ${inc.closure.by}. The outage used ${budgetShare(inc.closure.budget_consumed_fraction)} of the monthly error budget (${inc.closure.budget_consumed_errors.toLocaleString()} errors).`
      : 'An operator confirmed the measured recovery.'
  } else if (inc.state === 'EXECUTING') {
    bud = 'open'
    toneCls = 'border-leaf-200 bg-leaf-50'
    status = 'Fixing now'
    proposalText = primaryStep
      ? `Running the ${actionLabel(primaryStep.kind)}${primaryStep.target ? ` on ${primaryStep.target}` : ''}.`
      : 'Running the approved fix.'
    stopText = 'When it finishes, TWOLEAF replays the traffic to check that users stopped failing.'
  } else if (inc.state === 'VERIFYING') {
    if (!workerVer) {
      bud = 'open'
      status = 'Checking the fix'
      proposalText = 'Checking whether users stopped failing.'
      stopText = 'TWOLEAF replays the traffic with the fix applied and checks two things: the cause is gone, and users stopped failing.'
    } else if (workerVer.symptom_resolved && !workerVer.confirmed_by) {
      bud = 'open'
      toneCls = 'border-leaf-200 bg-leaf-50'
      status = 'The fix worked'
      const conf = workerVer.confined // a confined failure (a canary) is measured on its own count, not the overall rate
      proposalText = conf
        ? `${cap(conf.what)} fell from ${conf.before.toLocaleString()} to ${conf.after.toLocaleString()}.`
        : `Errors fell from ${pct(workerVer.before?.rate)} to ${pct(workerVer.after?.rate, 3)}.`
      stopText = `Measured, not assumed${
        conf ? `: overall errors stay within budget (${pct(workerVer.after?.rate, 3)})` : ` (error budget burn ${num(workerVer.before?.burn_rate)}× → ${num(workerVer.after?.burn_rate)}×)`
      }. A human confirms before the incident can close.`
      primaryBtn = {
        label: 'Confirm recovery',
        kind: 'primary',
        disabled: !canVerify || busy,
        title: canVerify ? 'Record verified recovery' : `Requires ${rolesFor('verify')} role`,
        onClick: () => onAct(`/incidents/${inc.id}/verification`, 'POST', { outcome: 'recovered' }),
      }
    } else if (workerVer.symptom_resolved && workerVer.confirmed_by) {
      bud = 'open'
      toneCls = 'border-leaf-200 bg-leaf-50'
      status = 'Ready to close'
      proposalText = `Recovery confirmed by ${workerVer.confirmed_by}.`
      stopText = 'Close the incident to record how much error budget it used.'
      primaryBtn = {
        label: 'Close incident',
        kind: 'primary',
        disabled: !canClose || busy,
        title: canClose ? 'Close this incident and record budget consumed' : `Requires ${rolesFor('close')} role`,
        onClick: () => onAct(`/incidents/${inc.id}/closure`, 'POST', { summary: closeNote || undefined }),
      }
    } else {
      bud = 'alert'
      toneCls = 'border-clay-200 bg-clay-50'
      status = 'The fix did not work'
      proposalText = workerVer.cause_removed
        ? 'The cause is gone, but users still fail.'
        : 'The fix did not bring users back.'
      stopText = `${workerVer.summary ? `${workerVer.summary}. ` : ''}Record it, and TWOLEAF plans the next step.`
      primaryBtn = {
        label: 'Mark as not recovered',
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
        ? `Reject the ${actionLabel(s.kind)}: it goes to review and nothing runs until a reviewer plans again`
        : `Requires ${rolesFor('approve')} role`,
      onClick: () => onAct(`/incidents/${inc.id}/approvals`, 'POST', { action_id: s.id, decision: 'reject' }),
    })
    if (primaryStep) {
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
        toneCls = 'border-leaf-200 bg-leaf-50'
        status = 'Ready to run'
        stopText = approved
          ? `Approved by ${approved.by}. All 8 safety checks passed.`
          : 'All 8 safety checks passed.'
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
        toneCls = 'border-clay-200 bg-clay-50'
        status = 'Stopped by the kill switch'
        stopText = 'Nothing runs while the kill switch is on. Release it in the top bar to continue.'
      } else if (autonomyBlock) {
        bud = 'alert'
        toneCls = 'border-sun-200 bg-sun-50'
        status = 'On hold: autonomy level'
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
            ? 'border-sun-200 bg-sun-50'
            : 'border-sun-200 bg-sun-50'
        status = approved ? 'Approved: a safety check still holds it' : 'Needs your approval'
        stopText = stop ? sentence(`Why it waits: ${guardLabel(stop.guard)}: ${plainReason(stop.reason)}`) : 'It waits for a human to approve.'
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
      status = 'No automatic fix'
      proposalText = 'TWOLEAF has no safe automatic step for this.'
      stopText = 'A human engineer decides the next step.'
    }
  } else if (inc.state === 'ESCALATED') {
    bud = 'alert'
    toneCls = 'border-clay-200 bg-clay-50'
    status = 'With an engineer'
    proposalText = `TWOLEAF handed this to ${handoffTo(inc)}.`
    stopText = escalationText(inc)
    primaryBtn = {
      label: 'Plan again',
      kind: 'ghost',
      disabled: !canApprove || busy,
      title: canApprove
        ? 'Builds the plan again from the current evidence. Useful after something changed, such as the autonomy level.'
        : `Requires ${rolesFor('approve')} role`,
      onClick: () => onAct(`/incidents/${inc.id}/plans`, 'POST', {}),
    }
  } else {
    // NEEDS_REVIEW (statement 9): ask one specific question; the answer moves it to ATTRIBUTING. Nothing runs on a guess.
    bud = 'closed'
    toneCls = 'border-sun-200 bg-sun-50'
    status = rejectedStep?.rejected ? 'Rejected: plan again?' : 'Needs your answer'
    const risk = an.attribution.latent_risks?.[0]
    const confirm = (label: string, title: string, body: object = {}): Btn => ({
      label,
      kind: 'amber',
      disabled: !canConfirm || busy || (choices.length > 0 && !pickedId),
      title: canConfirm ? title : `Requires ${rolesFor('confirm_attribution')} role`,
      onClick: () => onAct(`/incidents/${inc.id}/attribution`, 'POST', { decision: 'confirm', ...body }),
    })
    if (rejectedStep?.rejected) {
      const r = rejectedStep.rejected
      proposalText = `${r.by} rejected the ${actionLabel(rejectedStep.kind)}${rejectedStep.target ? ` on ${rejectedStep.target}` : ''}.`
      stopText = `Nothing runs.${r.comment ? ` Reason: “${r.comment}”.` : ''} Is the cause still right? Plan again from it.`
      primaryBtn = confirm('Plan again', 'Keep the cause and build a fresh plan; every step asks for approval again')
    } else if (finding === 'NO_INCIDENT') {
      bud = 'open'
      toneCls = 'border-leaf-200 bg-white'
      proposalText = 'Overall traffic is healthy right now.'
      if (risk) {
        stopText = `But ${risk.object} ${risk.field.split('.').pop()} was cut ${risk.from} → ${risk.to} ${num(risk.age_h, 0)} h ago and has not met peak traffic yet. Should an engineer own this risk before the next peak?`
        primaryBtn = confirm('Hand the risk to an engineer', 'Records this change as the risk and hands it to a human; nothing runs automatically', { change_event: risk.change })
      } else {
        stopText = 'Nothing to do now; the record stays here for review.'
      }
    } else if (finding === 'SYMPTOM_ONLY') {
      proposalText = `${cause?.object?.replace(/^slow upstream: /, '') ?? 'An upstream service'} is slow, and no configuration change explains it.`
      stopText = 'TWOLEAF will not revert an unrelated change. Hand it to the team that owns it?'
      primaryBtn = confirm('Hand it to the owning team', 'Confirms the slow upstream as the cause and escalates to its owners; nothing runs automatically')
    } else if (!cause?.object) {
      proposalText = 'TWOLEAF will not guess the cause: the evidence is too thin.'
      stopText = choices.length
        ? 'Which recorded change do you think caused it? What is missing is listed below.'
        : 'Add the missing telemetry (listed under "Why it happened"), then replay this scenario from the left panel.'
      if (choices.length) primaryBtn = confirm('Use this change', 'Records your choice as the cause and plans from the ladder', { change_event: pickedId })
    } else {
      proposalText = `Is ${cause.object} the cause?`
      stopText = `${cause.field ? `${cause.field.split('.').pop()} ${cause.previous_value} → ${cause.current_value}` : 'The proposed change'}${
        cause.commit && cause.commit !== '(no commit)' ? ` (commit ${cause.commit}${cause.author ? ` by ${cause.author}` : ''})` : ''
      }. Confidence is ${an.attribution.confidence}, so TWOLEAF asks before planning; nothing runs until you answer.`
      primaryBtn = confirm(
        choices.length ? 'Use this change' : 'Yes, plan from it',
        'Confirms the cause and builds a plan; every step still asks for approval',
        choices.length ? { change_event: pickedId } : {},
      )
    }
  }

  const done = ['EXECUTING', 'VERIFYING', 'RESOLVED'].includes(inc.state)
  const fixStep = done ? (inc.plan.find((s) => inc.actions[s.id]?.status === 'applied') ?? primaryStep) : primaryStep
  const facts: [string, string][] = [
    [inc.state === 'RESOLVED' ? 'What was wrong' : 'What is wrong', buildWhatIsHappeningSentence(inc)],
    ['Cause', causeText(inc)],
  ]
  if (inc.state === 'ESCALATED') facts.push(['Changed so far', changedSoFar(inc)], ['Next', nextForEngineer(inc)])
  else if (fixStep && inc.state !== 'NEEDS_REVIEW') facts.push([done ? 'The fix' : 'Proposed fix', stepText(fixStep)])
  const statusCls = bud === 'open' ? 'text-leaf-600' : bud === 'alert' ? 'text-clay-600' : 'text-sun-600'

  return (
    <div
      key={`${inc.state}|${proposalText}|${stopText}|${primaryBtn?.label ?? ''}`}
      data-tour="summary"
      className={`animate-state-settle overflow-hidden rounded-2xl border shadow-card ${toneCls}`}
    >
      <div className="flex flex-col gap-4 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 flex-1 items-start gap-3.5">
        <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-white ring-1 ring-black/5">
          <BudIndicator state={bud} className="h-6 w-6" />
        </div>
        <div className="min-w-0">
          <div className={`text-xs font-semibold uppercase tracking-wide ${statusCls}`}>{status}</div>
          <div className="mt-0.5 text-[15px] font-semibold leading-snug text-ink">{proposalText}</div>
          {stopText && (
            <p className="mt-1 max-w-[72ch] text-sm leading-relaxed text-soft">{stopText}</p>
          )}
        </div>
      </div>

      {(primaryBtn || secondaryBtns.length > 0) && (
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
          {choices.length > 0 && (
            <select
              aria-label="Which change caused it"
              value={pickedId}
              onChange={(e) => setPick(e.target.value)}
              className="h-9 max-w-[20rem] appearance-none truncate rounded-lg bg-white pl-3 pr-8 text-xs text-ink ring-1 ring-line-strong"
            >
              {choices.map((id) => (
                <option key={id} value={id}>
                  {changeLabel(id)}
                </option>
              ))}
            </select>
          )}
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
      <dl className="grid gap-x-6 gap-y-1 border-t border-black/5 bg-white px-5 py-4 text-sm sm:grid-cols-[8.5rem_minmax(0,1fr)] sm:gap-y-2.5">
        {facts.map(([k, v]) => (
          <Fragment key={k}>
            <dt className="pt-1.5 text-xs font-medium text-muted first:pt-0 sm:pt-0.5">{k}</dt>
            <dd className="leading-relaxed text-body">{v}</dd>
          </Fragment>
        ))}
      </dl>
    </div>
  )
}

const short = (field?: string | null) => field?.split('.').pop() ?? ''
const sentence = (t: string) => (/[.!?]$/.test(t.trim()) ? t.trim() : `${t.trim()}.`)
const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1)
// a dozen errors is not "0.00%" of the budget
const budgetShare = (f: number) => (f > 0 && f < 0.00005 ? 'less than 0.01%' : pct(f))
// a sentence that opens on a plain word gets a capital; one that opens on a service name keeps it as written
const lead = (t: string) => (/^[a-z]+[ :]/.test(t) ? cap(t) : t)

/** The cause in one plain sentence, whoever named it. */
function causeText(inc: IncidentDetail): string {
  const att = inc.analysis.attribution
  const c = att.cause
  const tail = `${att.confidence ? ` Confidence: ${att.confidence}.` : ''}${att.attributed_by ? ` Named by ${att.attributed_by}.` : ''}`
  if (!c?.object) {
    const risk = att.latent_risks?.[0]
    if ((att.finding ?? att.status) !== 'NO_INCIDENT')
      return 'Not known: the evidence is too thin to name one, so TWOLEAF does not guess.'
    return `No recorded change explains a failure right now.${
      risk ? ` The risk to watch: ${short(risk.field)} on ${risk.object} was cut from ${risk.from} to ${risk.to}, ${num(risk.age_h, 0)} h ago.` : ''
    }`
  }
  if (!c.field && !c.summary && att.kind === 'config') {
    // a live patch seen only in the audit log: who and when are known, the values are not
    const via = c.commit && !c.commit.startsWith('(') ? `in commit ${c.commit}` : 'with no Git commit'
    return `${c.object} was changed${c.author ? ` by ${c.author}` : ''} ${via}; the values before the change were not recorded.${tail}`
  }
  if (!c.field) return sentence(lead(c.summary ?? c.object)) + tail
  const commit = c.commit && !c.commit.startsWith('(') ? `, commit ${c.commit}` : ''
  return `${short(c.field)} on ${c.object} was changed from ${c.previous_value ?? '?'} to ${c.current_value ?? '?'}${
    c.author ? ` by ${c.author}` : ''
  }${commit}.${tail}`
}

/** A plan step as an instruction: what it sets, where. */
function stepText(s: PlanStep): string {
  const f = s.params?.fields?.[0]
  const more = (s.params?.fields?.length ?? 0) > 1 ? ` (and ${(s.params?.fields?.length ?? 1) - 1} more field)` : ''
  if (f) return `${cap(actionLabel(s.kind))}: set ${short(f.field)} on ${s.target} back from ${f.from} to ${f.to}${more}.`
  if (s.params?.do) return `${cap(actionLabel(s.kind))}${s.target ? ` on ${s.target}` : ''}: ${sentence(s.params.do)}`
  return `${cap(actionLabel(s.kind))}${s.target ? ` on ${s.target}` : ''}.`
}

function handoffTo(inc: IncidentDetail): string {
  const to = inc.plan.find((s) => s.kind === 'escalate')?.params?.to ?? []
  return to.length && !(to.length === 1 && to[0] === 'on-call') ? to.join(', ') : 'the on-call engineer'
}

/** Why TWOLEAF stopped, from the recorded escalation, in words an on-call reads at 3am. */
function escalationText(inc: IncidentDetail): string {
  const att = inc.analysis.attribution
  const reason: string =
    [...inc.history].reverse().find((e) => e.kind === 'escalated')?.data?.reason ?? inc.analysis.escalate ?? ''
  const once = 'TWOLEAF tries a fix once and never loops.'
  if (/self-heal|fight/i.test(reason))
    return 'A GitOps controller owns this object and would undo a live fix at once, so the change has to go through Git.'
  if (/symptom persists/i.test(reason)) {
    const still = reason.match(/([\d.]+%) of requests still fail/)?.[1] ?? reason.match(/still ([\d.]+%)/)?.[1]
    const other = /another reason/i.test(reason) ? ' for another reason that was there before this change' : ''
    const v = inc.verification
    const same = !other && v?.before && v?.after && Math.abs(v.after.rate - v.before.rate) < 1e-6
    if (same) // nothing moved: the fix was right about the change but it is not what keeps requests failing
      return `The cause is gone, but users still fail at the same rate as before${still ? ` (${still})` : ''}, so something else keeps them failing. ${once}`
    return `The cause is gone, but users still fail${still ? ` (${still})` : ''}${other}. ${once}`
  }
  if (/did not recover/i.test(reason)) {
    const after = reason.match(/\(([^)]*)\)/)?.[1]
    return `The earlier fix did not bring users back${after ? ` (${after})` : ''}. ${once}`
  }
  if (/no safe automatic step/i.test(reason) || !reason) {
    const finding = att.finding ?? att.status
    if (finding === 'NO_INCIDENT')
      return 'There is nothing to undo yet. The risky change needs an owner before the next traffic peak.'
    if (finding === 'SYMPTOM_ONLY') return 'No recorded change explains the slowness, so there is nothing safe to undo.'
    if (att.kind === 'dependency') return 'The fault is inside a service\'s own dependency, not in a setting TWOLEAF can undo.'
    const why = inc.plan.find((s) => s.kind === 'escalate')?.params?.why
    if (why) return sentence(cap(why))
    return 'TWOLEAF has no safe automatic step for this cause, so a human decides.'
  }
  return sentence(plainReason(reason))
}

const gitText = (g?: GitReceipt) =>
  !g ? '' : g.merge ? ` (in Git: PR #${g.pr} merged as ${g.merge.slice(0, 7)})` : ` (Git commit ${g.commit.slice(0, 7)} on ${g.branch})`

function changedSoFar(inc: IncidentDetail): string {
  const ran = inc.plan.filter((s) => inc.actions[s.id]?.status === 'applied')
  return ran.length
    ? `${ran.map((s) => `${cap(actionLabel(s.kind))}${s.target ? ` on ${s.target}` : ''}${gitText(inc.actions[s.id]?.git)}`).join('; ')} ran.`
    : 'Nothing yet: TWOLEAF has changed nothing for this incident.'
}

function nextForEngineer(inc: IncidentDetail): string {
  const p = inc.plan.find((s) => s.kind === 'escalate')?.params
  return `${cap(handoffTo(inc))} takes it, with the full evidence under Details at the bottom of this page.${
    p?.do ? ` First: ${sentence(p.do)}` : ''
  }`
}
