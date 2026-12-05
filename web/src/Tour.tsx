import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent, type PointerEvent, type RefObject } from 'react'
import { GuideIcon, XIcon } from './Icons'
import { keepTourInView, placeTourCard, type Point, type TourAnchor } from './tour-layout'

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
  const [anchor, setAnchor] = useState<TourAnchor | null>(null)
  const [pinned, setPinned] = useState<Point | null>(null)
  const [dragging, setDragging] = useState(false)
  const card = useRef<HTMLDivElement>(null)
  const next = useRef<HTMLButtonElement>(null)
  const drag = useRef<{ id: number; offset: Point } | null>(null)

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
    if (vw >= 640) return
    const body = document.body.style
    const before = body.paddingBottom
    body.paddingBottom = '360px'
    return () => {
      body.paddingBottom = before
    }
  }, [vw])

  const step = steps?.[i]

  // Place the card once for the destination of the scroll. The spotlight follows the real section each frame.
  useLayoutEffect(() => {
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
    const delta = inBar ? -window.scrollY : r.top - bar - (r.height > room * 0.6 ? 16 : (room - r.height) / 2)
    const maxScroll = (document.scrollingElement?.scrollHeight ?? window.innerHeight) - window.innerHeight
    const destination = Math.max(0, Math.min(window.scrollY + delta, maxScroll))
    const offset = inBar && bar > 0 ? 0 : window.scrollY - destination
    setAnchor({ left: r.left - 8, top: r.top + offset - 8, bottom: r.bottom + offset + 8 })
    window.scrollTo({ top: destination, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
    next.current?.focus({ preventScroll: true })
    let gone = 0
    let frame = 0
    const measure = () => {
      frame = 0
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
    const follow = () => {
      if (!frame) frame = requestAnimationFrame(measure)
    }
    const onResize = () => {
      const target = find(step)
      if (target) {
        const bounds = target.getBoundingClientRect()
        setAnchor({ left: bounds.left - 8, top: bounds.top - 8, bottom: bounds.bottom + 8 })
      }
      follow()
    }
    measure()
    const resizeCard = new ResizeObserver(follow)
    if (card.current) resizeCard.observe(card.current)
    window.addEventListener('scroll', follow, { passive: true })
    window.addEventListener('resize', onResize)
    const t = setInterval(follow, 250) // the incident re-renders every 2 s and can move its parts
    return () => {
      window.removeEventListener('scroll', follow)
      window.removeEventListener('resize', onResize)
      resizeCard.disconnect()
      cancelAnimationFrame(frame)
      clearInterval(t)
    }
  }, [step, onClose])

  useEffect(() => {
    if (!steps) return
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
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
  const spotlight = box && {
    top: Math.max(box.top - pad, minTop),
    left: Math.max(box.left - pad, 6),
    bottom: Math.min(box.top + box.height + pad, vh - 6),
    right: Math.min(box.left + box.width + pad, vw - 6),
  }
  const visible = spotlight && spotlight.bottom > spotlight.top && spotlight.right > spotlight.left
  const viewport = { width: vw, height: vh }
  const size = { width: Math.min(380, vw - 24), height: Math.min(ch, vh - 24) }
  const position = pinned ? keepTourInView(pinned, viewport, size) : placeTourCard(anchor, viewport, size)

  const startDrag = (event: PointerEvent<HTMLButtonElement>) => {
    const bounds = card.current?.getBoundingClientRect()
    if (!bounds || !event.isPrimary || event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { id: event.pointerId, offset: { x: event.clientX - bounds.left, y: event.clientY - bounds.top } }
    setPinned(keepTourInView({ x: bounds.left, y: bounds.top }, viewport, size))
    setDragging(true)
  }

  const moveDrag = (event: PointerEvent<HTMLButtonElement>) => {
    if (drag.current?.id !== event.pointerId) return
    const { x, y } = drag.current.offset
    setPinned(keepTourInView({ x: event.clientX - x, y: event.clientY - y }, viewport, size))
  }

  const stopDrag = (event: PointerEvent<HTMLButtonElement>) => {
    if (drag.current?.id !== event.pointerId) return
    drag.current = null
    setDragging(false)
  }

  const moveWithKeys = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    const offsets: Record<string, Point> = {
      ArrowLeft: { x: -24, y: 0 }, ArrowRight: { x: 24, y: 0 },
      ArrowUp: { x: 0, y: -24 }, ArrowDown: { x: 0, y: 24 },
    }
    const offset = offsets[event.key]
    if (!offset) return
    event.preventDefault()
    event.stopPropagation()
    setPinned(keepTourInView({ x: position.x + offset.x, y: position.y + offset.y }, viewport, size))
  }

  return (
    <div className="fixed inset-0 z-[60]" aria-live="polite">
      {/* a click outside the card ends the tour (the logo under it still goes home): it never silently swallows a click */}
      <div className={`absolute inset-0 ${visible ? '' : 'bg-ink/40'}`} onClick={closeFromBackdrop} />
      {visible && (
        <div
          aria-hidden="true"
          className="tour-spotlight pointer-events-none absolute rounded-2xl ring-2 ring-mist-600"
          style={{
            top: spotlight.top,
            left: spotlight.left,
            width: spotlight.right - spotlight.left,
            height: spotlight.bottom - spotlight.top,
          }}
        />
      )}
      <div
        ref={card}
        role="dialog"
        aria-modal="true"
        aria-labelledby="tour-title"
        aria-describedby="tour-body"
        className="tour-positioner absolute left-0 top-0 overflow-y-auto overscroll-contain rounded-2xl border border-line bg-white p-5 shadow-pop"
        data-dragging={dragging || undefined}
        style={{ width: size.width, transform: `translate3d(${position.x}px, ${position.y}px, 0)` }}
      >
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              aria-label="Move guide"
              title="Drag to move the guide, or use the arrow keys"
              onPointerDown={startDrag}
              onPointerMove={moveDrag}
              onPointerUp={stopDrag}
              onPointerCancel={stopDrag}
              onLostPointerCapture={stopDrag}
              onKeyDown={moveWithKeys}
              className="-ml-2 grid h-11 w-11 touch-none select-none place-items-center rounded-lg text-muted hover:bg-wash hover:text-ink focus-visible:ring-2 focus-visible:ring-mist-600"
              style={{ cursor: dragging ? 'grabbing' : 'grab' }}
            >
              <span className="tour-grip" aria-hidden="true" />
            </button>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-mist-50 px-2.5 py-1 text-xs font-semibold text-mist-700 ring-1 ring-mist-100">
              <GuideIcon className="h-3.5 w-3.5" />
              Step {i + 1} of {steps.length}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close the tour"
            className="flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted transition-colors duration-150 hover:bg-wash hover:text-ink"
          >
            <XIcon className="h-4 w-4" />
          </button>
        </div>
        <div key={step.target} className="animate-rise-in">
          <h2 id="tour-title" className="mt-3 text-base font-semibold text-ink">
            {step.title}
          </h2>
          <p id="tour-body" className="mt-1.5 text-sm leading-relaxed text-body">
            {step.body}
          </p>
        </div>
        <div className="mt-4 h-1.5 overflow-hidden rounded-full bg-line" aria-hidden="true">
          <div className="tour-progress h-full rounded-full bg-leaf-600" style={{ transform: `scaleX(${(i + 1) / steps.length})` }} />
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
