// The incident's real local Git repository, oldest commit first: the recorded history TWOLEAF rebuilt, the change
// that broke it, TWOLEAF's revert (on main, or a PR branch with its CI check and merge) and the postmortem.
import { useEffect, useState, type ReactNode } from 'react'
import { api, canRole, describeApiError, fmtDateTime, rolesFor } from '../api'
import { CheckIcon, ChevronIcon, FileIcon, GitIcon } from '../Icons'
import { stagger } from '../story-helpers'
import type { GitCommitInfo, GitHistory, IncidentDetail, Operator, Postmortem } from '../types'
import { Button, Spinner, Surface } from '../ui'

type Kind = 'seed' | 'culprit' | 'change' | 'fix' | 'merge' | 'postmortem'

const KIND: Record<Kind, { label: string; dot: string; chip: string }> = {
  seed: { label: 'History rebuilt', dot: 'bg-faint', chip: 'bg-wash text-soft ring-line' },
  change: { label: 'Recorded change', dot: 'bg-mist-600', chip: 'bg-mist-50 text-mist-700 ring-mist-200' },
  culprit: { label: 'The change behind the incident', dot: 'bg-clay-500', chip: 'bg-clay-50 text-clay-700 ring-clay-200' },
  fix: { label: "TWOLEAF's revert", dot: 'bg-leaf-600', chip: 'bg-leaf-50 text-leaf-700 ring-leaf-200' },
  merge: { label: 'Pull request merged', dot: 'bg-leaf-600', chip: 'bg-leaf-50 text-leaf-700 ring-leaf-200' },
  postmortem: { label: 'Postmortem', dot: 'bg-mist-600', chip: 'bg-mist-50 text-mist-700 ring-mist-200' },
}

/** Refetch whenever something that writes to Git happened: a fix applied, a PR merged, a postmortem committed. */
const gitSignature = (inc: IncidentDetail) =>
  `${inc.state}|${Object.values(inc.actions)
    .map((a) => a.git?.merge ?? a.git?.commit ?? a.status)
    .join(',')}|${inc.postmortem?.commit ?? ''}`

function orderOldestFirst(newestFirst: GitCommitInfo[]): GitCommitInfo[] {
  const list = [...newestFirst].reverse()
  // Ensure every merged PR branch commit sits immediately before the merge commit that brings it into main
  for (let i = 0; i < list.length; i++) {
    const m = list[i]
    if (m.parents.length > 1) {
      const pIdx = list.findIndex((x) => x.sha === m.parents[1])
      if (pIdx > i) {
        const [branchCommit] = list.splice(pIdx, 1)
        list.splice(i, 0, branchCommit)
        i++
      }
    }
  }
  return list
}

export function GitTimeline({ inc }: { inc: IncidentDetail }) {
  const [h, setH] = useState<GitHistory | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const sig = gitSignature(inc)

  useEffect(() => {
    let live = true
    api<GitHistory>(`/incidents/${inc.id}/git`, 'GET', undefined, true).then((r) => {
      if (live && r.ok && r.body) setH(r.body)
    })
    return () => {
      live = false
    }
  }, [inc.id, sig])

  if (!h?.commits.length) return null
  const causeSha = inc.analysis.attribution.cause?.commit
  const receipts = Object.values(inc.actions).flatMap((a) => (a.git ? [a.git] : []))
  const branchTips = new Set(h.commits.flatMap((c) => (c.parents.length > 1 ? [c.parents[1]] : [])))
  const kindOf = (c: GitCommitInfo): Kind =>
    c.author === 'twoleaf-seed'
      ? 'seed'
      : receipts.some((g) => g.merge === c.sha)
        ? 'merge'
        : receipts.some((g) => g.commit === c.sha)
          ? 'fix'
          : c.files.some((f) => f.startsWith('postmortems/'))
            ? 'postmortem'
            : causeSha && c.body.includes(causeSha)
              ? 'culprit'
              : 'change'
  const commits = orderOldestFirst(h.commits) // oldest first, with PR branch commit right above its merge commit
  const repo = h.repo?.split('/').slice(-3).join('/')

  return (
    <div id="git-timeline" className="scroll-mt-20">
      <Surface
        title={
          <span className="flex items-center gap-2">
            <GitIcon className="h-4 w-4 text-leaf-600" /> In Git
          </span>
        }
        subtitle="A real repository on disk. TWOLEAF rebuilt the recorded history, then committed its fix after a person approved it. Click a commit to see its change."
        right={
          <span className="flex flex-wrap items-center gap-1.5">
            {h.branches.map((b) => (
              <span key={b} className="rounded-full bg-wash px-2 py-0.5 font-mono text-[11px] text-soft ring-1 ring-line">
                {b}
              </span>
            ))}
          </span>
        }
      >
        <ol className="relative">
          {commits.map((c, i) => {
            const k = kindOf(c)
            const meta = KIND[k]
            const onBranch = branchTips.has(c.sha)
            const mergedBelow = onBranch && commits.slice(i + 1).some((m) => m.parents[1] === c.sha)
            const receipt = receipts.find((g) => g.commit === c.sha || g.merge === c.sha)
            const isOpen = open === c.sha
            return (
              <li key={c.sha} style={stagger(i)} className={`animate-rise-in relative pb-3 last:pb-0 ${onBranch ? 'pl-16' : 'pl-9'}`}>
                {i < commits.length - 1 && (
                  <span style={stagger(i)} className="animate-grow-y absolute left-[10px] top-5 bottom-0 w-0.5 bg-line-strong" aria-hidden="true" />
                )}
                {onBranch && (
                  <>
                    {/* Fork out from main into the PR branch commit */}
                    <span
                      className="pointer-events-none absolute left-[10px] -top-1.5 h-[21px] w-[46px] rounded-tr-xl border-t-2 border-r-2 border-leaf-500"
                      aria-hidden="true"
                    />
                    {/* Merge elbow from the PR branch commit back into main's merge commit */}
                    {mergedBelow && (
                      <span
                        className="pointer-events-none absolute left-[10px] top-[19px] -bottom-[20px] w-[46px] rounded-br-xl border-r-2 border-b-2 border-leaf-500"
                        aria-hidden="true"
                      />
                    )}
                  </>
                )}
                <span
                  style={stagger(i)}
                  className={`animate-pop-in absolute top-2 z-10 h-[22px] w-[22px] rounded-full ring-4 ring-white ${onBranch ? 'left-[44px]' : 'left-0'} ${meta.dot} ${
                    k === 'culprit' ? 'animate-halo' : k === 'fix' || k === 'merge' ? 'animate-halo-leaf' : ''
                  }`}
                  aria-hidden="true"
                />
                <button
                  type="button"
                  onClick={() => setOpen(isOpen ? null : c.sha)}
                  aria-expanded={isOpen}
                  className={`w-full cursor-pointer rounded-xl px-3 py-2 text-left ring-1 transition-colors duration-150 hover:bg-wash ${
                    isOpen ? 'bg-wash ring-line-strong' : 'ring-transparent'
                  }`}
                >
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ${meta.chip}`}>{meta.label}</span>
                    {onBranch && receipt?.branch && (
                      <span className="rounded-full bg-white px-2 py-0.5 font-mono text-[11px] text-soft ring-1 ring-line">{receipt.branch}</span>
                    )}
                    {k === 'merge' && receipt?.ci && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-leaf-50 px-2 py-0.5 text-[11px] font-semibold text-leaf-700 ring-1 ring-leaf-200">
                        <CheckIcon className="h-3 w-3" /> CI {receipt.ci}
                      </span>
                    )}
                    <code className="font-mono text-[11px] text-muted">{c.sha.slice(0, 7)}</code>
                    <ChevronIcon open={isOpen} className="ml-auto h-3.5 w-3.5 text-muted" />
                  </span>
                  <span className="mt-1 block text-sm font-medium text-ink">{c.subject}</span>
                  <span className="mt-0.5 block truncate text-xs text-muted">
                    {c.author} · <time dateTime={c.at}>{fmtDateTime(c.at)} BDT</time>
                    {c.files.length > 0 && ` · ${c.files.join(', ')}`}
                  </span>
                </button>
                {isOpen && (
                  <div className="animate-rise-in mt-2 space-y-2 px-3">
                    {c.body && <pre className="whitespace-pre-wrap font-sans text-xs leading-relaxed text-soft">{c.body}</pre>}
                    {c.diff ? <Diff text={c.diff} /> : <p className="text-xs text-muted">No file change in this commit.</p>}
                  </div>
                )}
              </li>
            )
          })}
        </ol>
        {repo && (
          <p className="mt-4 border-t border-divider pt-3 font-mono text-[11px] text-muted">
            git -C …/{repo} log --all --graph
          </p>
        )}
      </Surface>
    </div>
  )
}

function Diff({ text }: { text: string }) {
  return (
    <pre className="max-h-72 overflow-auto rounded-lg bg-white p-2.5 font-mono text-[11px] leading-relaxed ring-1 ring-line">
      {text.split('\n').map((l, i) => (
        <div
          key={i}
          className={
            l.startsWith('+') && !l.startsWith('+++')
              ? 'bg-leaf-50 text-leaf-800'
              : l.startsWith('-') && !l.startsWith('---')
                ? 'bg-clay-50 text-clay-700'
                : l.startsWith('@@')
                  ? 'text-mist-700'
                  : 'text-soft'
          }
        >
          {l || ' '}
        </div>
      ))}
    </pre>
  )
}

/* ------------------------------------------------------------------------------------------------ postmortem */

/** A blameless postmortem written from the record (no model), committed to Git next to the fix on request. */
export function PostmortemCard({ inc, op, onDone }: { inc: IncidentDetail; op: Operator; onDone: () => void }) {
  const [pm, setPm] = useState<Postmortem | null>(null)
  const [all, setAll] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const ready = inc.state === 'RESOLVED' || inc.state === 'ESCALATED'
  const canPublish = canRole(op.role, 'verify')

  useEffect(() => {
    if (!ready) return
    let live = true
    api<Postmortem>(`/incidents/${inc.id}/postmortem`, 'GET', undefined, true).then((r) => {
      if (live && r.ok && r.body) setPm(r.body)
    })
    return () => {
      live = false
    }
  }, [inc.id, ready, inc.updated_at])

  if (!ready || !pm) return null
  const committed = pm.committed ?? inc.postmortem
  const publish = async () => {
    setBusy(true)
    setErr(null)
    const r = await api<Postmortem>(`/incidents/${inc.id}/postmortem`, 'POST', { ...op })
    setBusy(false)
    if (r.ok && r.body) {
      setPm(r.body)
      onDone()
    } else setErr(describeApiError(r.body).headline)
  }
  const lines = pm.markdown.split('\n')
  const cut = lines.findIndex((l) => l.startsWith('## What the AI'))

  return (
    <Surface
      title={
        <span className="flex items-center gap-2">
          <FileIcon className="h-4 w-4 text-mist-700" /> Postmortem
        </span>
      }
      subtitle="Written from the incident and its audit trail. No model writes it, so every line can be checked against the timeline."
      right={
        committed?.commit ? (
          <span className="animate-pop-in inline-flex items-center gap-1.5 rounded-full bg-leaf-50 px-2.5 py-1 text-xs font-semibold text-leaf-700 ring-1 ring-leaf-200">
            <CheckIcon className="h-3.5 w-3.5" /> In Git · {committed.commit.slice(0, 7)} by {committed.by}
          </span>
        ) : (
          <Button
            size="sm"
            kind="primary"
            disabled={!canPublish}
            loading={busy}
            title={canPublish ? 'Commit postmortems/<incident>.md to main, as you' : `Requires ${rolesFor('verify')} role`}
            onClick={publish}
          >
            {busy ? <Spinner className="h-3.5 w-3.5" /> : <GitIcon className="h-3.5 w-3.5" />}
            Commit to Git
          </Button>
        )
      }
    >
      {err && <p className="mb-3 text-sm text-clay-700">{err}</p>}
      <Md lines={all || cut < 0 ? lines : lines.slice(0, cut)} />
      {cut > 0 && (
        <button
          type="button"
          onClick={() => setAll((v) => !v)}
          aria-expanded={all}
          className="mt-3 inline-flex cursor-pointer items-center gap-1.5 text-sm font-semibold text-leaf-700 hover:text-leaf-800"
        >
          <ChevronIcon open={all} className="h-4 w-4" />
          {all ? 'Show less' : 'Read the rest: what the AI concluded, what was done, timeline'}
        </button>
      )}
    </Surface>
  )
}

/** Just enough Markdown for the postmortem: headings, bullets, a table and inline code. */
function Md({ lines }: { lines: string[] }) {
  const out: ReactNode[] = []
  let table: string[][] = []
  const flush = () => {
    if (!table.length) return
    const [head, ...rows] = table
    out.push(
      <div key={`t${out.length}`} className="my-2 overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead>
            <tr>{head.map((c) => <th key={c} className="border-b border-line py-1.5 pr-4 font-semibold text-muted">{c}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} className="border-b border-divider last:border-0">
                {r.map((c, j) => <td key={j} className="py-1.5 pr-4 text-body">{inline(c)}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>,
    )
    table = []
  }
  lines.forEach((l, i) => {
    if (l.startsWith('|')) {
      if (!/^\|[-| ]+\|$/.test(l)) table.push(l.split('|').slice(1, -1).map((c) => c.trim()))
      return
    }
    flush()
    if (l.startsWith('# ')) out.push(<h3 key={i} className="text-base font-semibold text-ink">{inline(l.slice(2))}</h3>)
    else if (l.startsWith('## ')) out.push(<h4 key={i} className="mt-4 text-sm font-semibold text-ink">{l.slice(3)}</h4>)
    else if (l.startsWith('- ')) out.push(<p key={i} className="flex gap-2 text-sm leading-relaxed text-body"><span className="text-faint">•</span><span>{inline(l.slice(2))}</span></p>)
    else if (l.trim()) out.push(<p key={i} className="mt-1 text-sm leading-relaxed text-body">{inline(l)}</p>)
  })
  flush()
  return <div className="space-y-0.5">{out}</div>
}

const inline = (t: string) =>
  t.split('`').map((part, i) =>
    i % 2 ? (
      <code key={i} className="rounded bg-wash px-1 py-0.5 font-mono text-[12px] text-ink">
        {part}
      </code>
    ) : (
      part
    ),
  )
