---
name: twoleaf-frontend
description: Build, refine, and verify the TWOLEAF React 19 + Vite + Tailwind CSS v4 operator console in web/. Use whenever editing UI components, styling tokens, motion choreography, polling, toasts, or guided-tour anchors.
---

# TWOLEAF Frontend Skill

Follow these conventions whenever modifying files under `web/`.

## 1. Visual & Semantic Token System (`web/src/index.css`)
Never introduce raw hex colours or arbitrary saturated hues in components. Every hue has one operational meaning and passes WCAG AA (4.5:1+):
- **Surface neutrals:** `bg-white` (cards), `bg-canvas` (page ground), `bg-wash` / `bg-wash-strong` (subtle fills), `border-line` / `border-line-strong` / `border-divider`, text hierarchy `text-ink` → `text-body` → `text-soft` → `text-muted`.
- **`leaf-*`:** safe, healthy, verified recovery, cleared guards, merged Git fixes.
- **`sun-*`:** held by a safety guard, awaiting human approval, `NEEDS_REVIEW`, latent capacity risks.
- **`clay-*`:** user-visible SLO burn, refused actions, `ESCALATED`, failed jobs.
- **`mist-*`:** AI provenance chips, guided tour, neutral explanatory chrome.

## 2. Motion Choreography
- Motion tokens live in `:root` (`--ease-out`, `--dur-fast: 160ms`, `--dur-base: 280ms`, `--dur-slow: 520ms`, `--stagger: 70ms`).
- Animate `transform` and `opacity` only; exits (`--dur-fast`) run shorter than entries (`--dur-base`).
- Stagger lists with `.animate-rise-in` + `style={stagger(i)}` imported from `web/src/story-helpers.ts`.
- Avoid `display: contents` wrappers around animated flex/grid items (use React `<Fragment>` instead so mobile WebKit/Blink repaints reliably).
- Always keep `@media (prefers-reduced-motion: reduce)` intact so every element renders immediately at full opacity when reduced motion is enabled.

## 3. Architecture & UX Rules
- **Progressive disclosure:** keep the incident top-level crisp (`LifecycleTrack` → `NextActionBar` → `FixProgress` → `BlastMap` → 2×2 `StoryTiles` → `GitTimeline` → `PostmortemCard` → `DetailsSection`). Heavy tables, diffs, and PromQL queries open on click.
- **No non-component exports in `.tsx` files:** place pure helpers (`stagger`, `primaryStep`, `ranStep`, `fixHeadline`, `firstBlockingGuard`) in `web/src/story-helpers.ts` so `oxlint` (`react/only-export-components`) stays at 0 warnings.
- **Single-flight polling:** use `usePoll(fn, ms)` from `web/src/api.ts` and sequence refs so stale responses never overwrite newer state.
- **Toasts:** render transient notifications into `#toast-host` (centered on mobile, bottom-right on `lg`). Errors stay until dismissed; success notices auto-clear.
- **Tour anchors:** preserve `data-tour` / `Surface tour="..."` attributes (`controls`, `observe`, `why`, `ai`, `plan`, `verify`, `details`) enforced by `tests/test_web.py`.
- **Zero hard-coding:** never hard-code scenario letters, record IDs, commit SHAs, or expected numbers; render whatever the API returns.

## 4. Verification Checklist
Run all four checks before committing any frontend change:
```bash
cd web && npx tsc -b && npm run lint && npm run build
cd .. && uv run pytest tests/test_web.py -q
```
Then inspect in the browser at both **1280×820** (desktop) and **375×812** (mobile) with zero console errors and zero horizontal overflow.
