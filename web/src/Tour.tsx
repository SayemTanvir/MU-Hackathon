import { useEffect, useRef, useState, type CSSProperties, type MouseEvent, type RefObject } from 'react'
import { GuideIcon, XIcon } from './Icons'

type Step = { target: string; title: string; body: string }

// One step per part of the incident page, in reading order. Steps whose part is not on the page are skipped.
const STEPS: Step[] = [
  {
    target: 'lifecycle',
    title: 'Where the incident is',
    body: 'Every incident walks this path from left to right, from Detected to Resolved. The highlighted step is where it is now, and the line underneath says what that step means. Hover any step to read about it.',
  },
  {
    target: 'summary',
    title: 'What to do now',
    body: 'Where the incident stands, in one sentence, and the one button to press next. Before approving a fix you can preview it: a dry run measures what it would do without changing anything.',
  },
  {
    target: 'observe',
    title: '1 · The issue',
    body: 'How many users are failing right now, counted from the stored traffic and compared with the goal. Each box opens into its proof with a click.',
  },
  {
    target: 'why',
    title: '2 · The cause',
    body: 'TWOLEAF matches the failure against recorded changes (Git commits, GitOps, Kubernetes and feature flags) and names the one that explains it, with who made it and when. Changes that do not fit are listed as ruled out. When the evidence is not clear, it asks you instead of guessing.',
  },
  {
    target: 'ai',
    title: '3 · What the AI did',
    body: 'Models read the error logs and commit messages, and an agent cross-checks the cause against the evidence. Open the box to see what they read, what they concluded and which model answered. They only propose.',
  },
  {
    target: 'plan',
    title: '4 · The fix',
    body: 'The smallest safe step comes first. The AI only proposes it: 8 safety checks in code decide whether it may run, for example "a person changed this a minute ago", "a controller is already fixing it" or "too many users would be affected".',
  },
  {
    target: 'verify',
    title: '5 · Did the fix work?',
    body: 'After a fix, TWOLEAF checks two things separately: the cause is gone, and users have recovered. The incident can only close when both are true.',
  },
  {
    target: 'details',
    title: 'The evidence',
    body: 'Open these when you want proof: the exact data and queries behind each claim, the AI’s reasoning step by step, and a timeline of everything that happened and who did it.',
  },
  {
    target: 'controls',
    title: 'You stay in charge',
    body: 'Your role decides which buttons you can press. Autonomy sets how much TWOLEAF may do alone: L0 only watches, L1 suggests, L2 acts after your approval, L3 acts within the safety checks. The kill switch stops every automatic action at once.',
  },
]

const find = (s: Step) => document.querySelector<HTMLElement>(`[data-tour="${s.target}"]`)
// the app's top bar is the first header; on wider screens it is sticky, so parts must stay below it
const topBarBottom = () => {
  const bar = document.querySelector('header')
  return bar && getComputedStyle(bar).position === 'sticky' ? Math.max(bar.getBoundingClientRect().bottom, 0) : 0
}

export function Tour({ onClose, homeButton, onGardenHealth }: {
  onClose: () => void
  homeButton: RefObject<HTMLButtonElement | null>
  onGardenHealth: () => void
}) {
  const [steps, setSteps] = useState<Step[] | null>(null)
  const [i, setI] = useState(0)
  const [box, setBox] = useState<{ top: number; left: number; width: number; height: number } | null>(null)
  const [vw, setVw] = useState(window.innerWidth)
  const [vh, setVh] = useState(window.innerHeight)
  const [ch, setCh] = useState(260)
  const [minTop, setMinTop] = useState(6)
  const card = useRef<HTMLDivElement>(null)
  const next = useRef<HTMLButtonElement>(null)

  // the incident page loads after the tour opens (a slow answer takes up to 10 s): wait for it, then keep only the
  // parts it shows
  useEffect(() => {
    let tries = 0
    const t = setInterval(() => {
      if (document.querySelector('[data-tour="lifecycle"]') || ++tries > 100) {
        clearInterval(t)
        const found = STEPS.filter(find)
        if (found.length) setSteps(found)
        else onClose()
      }
    }, 100)
    return () => clearInterval(t)
  }, [onClose])

  // on a phone the docked card hides the page bottom: give the last parts room to scroll above it
  useEffect(() => {
    if (window.innerWidth >= 640) return
    const body = document.body.style
    const before = body.paddingBottom
    body.paddingBottom = '360px'
    return () => {
      body.paddingBottom = before
    }
  }, [])

  const step = steps?.[i]

  // bring the part into view, then follow it while the page scrolls or re-renders
  useEffect(() => {
    if (!step) return
    const el = find(step)
    if (!el) return
    // centre the part in the room the sticky top bar leaves; a tall part starts just below the bar
    const inBar = !!el.closest('header')
    const bar = topBarBottom()
    const r = el.getBoundingClientRect()
    // on a phone the card docks at the bottom: the part goes in the space above it
    const dock = window.innerWidth < 640 ? (card.current?.offsetHeight ?? 300) + 24 : 0
    const room = window.innerHeight - bar - dock
    window.scrollBy({
      top: inBar ? -window.scrollY : r.top - bar - (r.height > room * 0.6 ? 16 : (room - r.height) / 2),
      behavior: 'smooth',
    })
    next.current?.focus({ preventScroll: true })
    let gone = 0
    const follow = () => {
      // the incident page was left (Back, another link): a tour of a page that is not there would trap the screen
      if (!document.querySelector('[data-tour="lifecycle"]')) {
        if (++gone > 3) onClose()
        return
      }
      gone = 0
      const target = find(step) ?? el
      const r = target.getBoundingClientRect()
      // keep the highlight below the sticky top bar, unless the part is in that bar
      setMinTop((target.closest('header') ? 0 : topBarBottom()) + 6)
      setBox((b) =>
        b && b.top === r.top && b.left === r.left && b.width === r.width && b.height === r.height
          ? b
          : { top: r.top, left: r.left, width: r.width, height: r.height },
      )
      setVw(window.innerWidth)
      setVh(window.innerHeight)
      if (card.current) setCh(card.current.offsetHeight)
    }
    follow()
    window.addEventListener('scroll', follow, { passive: true })
    window.addEventListener('resize', follow)
    const t = setInterval(follow, 250) // the incident re-renders every 2 s and can move its parts
    return () => {
      window.removeEventListener('scroll', follow)
      window.removeEventListener('resize', follow)
      clearInterval(t)
    }
  }, [step, onClose])

  useEffect(() => {
    if (!steps) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
      else if (e.key === 'ArrowRight') setI((n) => Math.min(n + 1, steps.length - 1))
      else if (e.key === 'ArrowLeft') setI((n) => Math.max(n - 1, 0))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [steps, onClose])

  if (!steps || !step) return null
  const last = i === steps.length - 1
  const pad = 8

  const closeFromBackdrop = (event: MouseEvent<HTMLDivElement>) => {
    // Let the visible logo navigate on the first click while the backdrop still blocks other controls.
    const button = homeButton.current
    const underneath = document.elementsFromPoint(event.clientX, event.clientY)
    if (button && underneath.includes(button)) onGardenHealth()
    else onClose()
  }

  // the highlight, clipped to the screen so a tall part still reads as one box
  const hl = box && {
    top: Math.max(box.top - pad, minTop),
    left: Math.max(box.left - pad, 6),
    bottom: Math.min(box.top + box.height + pad, vh - 6),
    right: Math.min(box.left + box.width + pad, vw - 6),
  }

  // the card goes below the part, else above it, else docks at the bottom (always on a phone)
  const cw = Math.min(380, vw - 24)
  const narrow = vw < 640
  let pos: CSSProperties = { left: 12, right: 12, bottom: 12 }
  if (hl && !narrow) {
    const left = Math.min(Math.max(hl.left, 12), vw - cw - 12)
    if (hl.bottom + 14 + ch < vh) pos = { top: hl.bottom + 14, left, width: cw }
    else if (hl.top - 14 - ch > 0) pos = { top: hl.top - 14 - ch, left, width: cw }
    else pos = { bottom: 16, right: 16, width: cw }
  }

  return (
    <div className="fixed inset-0 z-[60]" aria-live="polite">
      <div className="absolute inset-0" onClick={closeFromBackdrop} />
      {hl && hl.bottom > hl.top && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute rounded-2xl ring-2 ring-mist-600 transition-all duration-300 ease-out"
          style={{
            top: hl.top,
            left: hl.left,
            width: hl.right - hl.left,
            height: hl.bottom - hl.top,
            boxShadow: '0 0 0 9999px rgba(31, 42, 36, 0.4)',
          }}
        />
      )}
      <div
        ref={card}
        role="dialog"
        aria-modal="true"
        aria-labelledby="tour-title"
        aria-describedby="tour-body"
        className="animate-state-settle absolute rounded-2xl border border-line bg-white p-5 shadow-pop"
        style={pos}
      >
        <div className="flex items-center justify-between gap-3">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-mist-50 px-2.5 py-1 text-xs font-semibold text-mist-700 ring-1 ring-mist-100">
            <GuideIcon className="h-3.5 w-3.5" />
            Step {i + 1} of {steps.length}
          </span>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close the tour"
            className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg text-muted transition-colors duration-150 hover:bg-wash hover:text-ink"
          >
            <XIcon className="h-4 w-4" />
          </button>
        </div>
        <h2 id="tour-title" className="mt-3 text-base font-semibold text-ink">
          {step.title}
        </h2>
        <p id="tour-body" className="mt-1.5 text-sm leading-relaxed text-body">
          {step.body}
        </p>
        <div className="mt-4 flex items-center gap-1.5" aria-hidden="true">
          {steps.map((s, n) => (
            <span
              key={s.target}
              className={`h-1.5 rounded-full transition-all duration-200 ${n === i ? 'w-6 bg-leaf-600' : n < i ? 'w-1.5 bg-leaf-400' : 'w-1.5 bg-line-strong'}`}
            />
          ))}
        </div>
        <div className="mt-4 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[40px] cursor-pointer rounded-xl px-2 text-sm font-medium text-muted transition-colors duration-150 hover:text-ink"
          >
            Skip tour
          </button>
          <div className="flex gap-2">
            {i > 0 && (
              <button
                type="button"
                onClick={() => setI(i - 1)}
                className="min-h-[40px] cursor-pointer rounded-xl bg-white px-4 text-sm font-semibold text-body ring-1 ring-line-strong transition-colors duration-150 hover:bg-wash"
              >
                Back
              </button>
            )}
            <button
              ref={next}
              type="button"
              onClick={() => (last ? onClose() : setI(i + 1))}
              className="min-h-[40px] cursor-pointer rounded-xl bg-leaf-600 px-4 text-sm font-semibold text-white shadow-card transition-colors duration-150 hover:bg-leaf-700"
            >
              {last ? 'Finish' : 'Next'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
