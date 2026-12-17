---
paths:
  - "**/*.tsx"
  - "**/*.jsx"
  - "**/*.css"
---

# Motion & Interactive Elements

## Motion Tokens & Consistency
- Define easings in the Tailwind v4 `--ease-*` theme namespace and keyframes in `--animate-*`; never scatter ad-hoc `cubic-bezier(...)` or `ease-[...]` values.
- Use a small fixed set of durations: ~100–150ms for hover/press feedback, ~200–300ms for entrances, and exits shorter than entrances.
- Put motion in shared primitives (button, dialog, popover, tooltip, menu); features compose them instead of setting their own timing.

## What to Animate
- Animate `transform` and `opacity`, not layout properties (`width`, `height`, `top`, `left`, `padding`, `margin`).
- Name transitioned properties (`transition-colors`, `transition-opacity`, `transition-transform`, `transition-[opacity,transform]`); never `transition-all` or `transition: all`.
- Add `will-change` only to an element about to animate, and remove it afterward.

## Enter, Exit & Interruptibility
- A conditionally rendered element (`{open && <Panel />}`) unmounts before its exit transition can run; keep it mounted through the exit or use a presence-aware primitive or library.
- For native `<dialog>` and `popover`, animate entry with `@starting-style` (Tailwind `starting:`) and keep the exit visible with `transition-discrete` (`transition-behavior: allow-discrete`) on `display`/`overlay`.
- Use CSS transitions, not keyframe animations, for toggled state (open/closed, expanded/collapsed) so a mid-animation reversal continues from the current position.
- Clean up timers that delay an unmount or a hover open/close (cleanup rules: `react-vite.md`).

## JS Animation Library (`motion`)
- Use `motion` only for what CSS can't do well: layout and shared-element transitions (`layout`/`layoutId`), exit on unmount (`AnimatePresence`), gestures, and scroll-linked motion. Toggled UI state stays on CSS transitions.
- Import from `motion/react` (and `m` from `motion/react-m`), never the legacy `framer-motion` package.
- Mount one shared `LazyMotion` (lazy-loaded features, `strict`) inside `MotionConfig reducedMotion="user"` near the app root, and animate with `m.*`, not the full-bundle `motion.*`.
- Read durations and easings from the same theme tokens as CSS instead of hard-coding `transition={{ duration: ... }}` per component.

## Scroll-Driven Effects
- Prefer CSS scroll-driven animations (`animation-timeline: scroll()`/`view()`) inside `@supports (animation-timeline: view())`; use `motion`'s `useScroll` only where CSS can't express the effect.
- Make the resting state the visible one: reveal-on-scroll content is fully shown when JS, `IntersectionObserver`, or the CSS feature is missing, never `opacity-0` until a script runs.
- Drive parallax and scroll-linked movement with `transform`/`opacity` only; never write layout from `scroll` handlers (INP: `performance.md`).
- Gate `scroll-behavior: smooth` (`motion-safe:scroll-smooth`), parallax, and scroll-linked movement behind `prefers-reduced-motion: no-preference`; reduced motion gets the static layout.
- Use `scroll-snap` with `proximity` or short sections so keyboard, find-in-page, and 200% zoom users can reach all content (`responsive-design.md`).

## 3D Transforms & WebGL
- Set `perspective` on the parent and `transform-style: preserve-3d` (`transform-3d`) only where children must share the 3D space; hide back faces (`backface-hidden`) on flip cards.
- A flipped face is real UI: keep its controls keyboard-reachable only when visible (`inert` on the hidden face) and announce the swap like any toggled state.
- Gate pointer-driven tilt on `pointer-fine:` / `(hover: hover)`, update it once per `requestAnimationFrame`, reset to flat on pointer leave, remove listeners on unmount, and keep it off under reduced motion (`motion-safe:` on `hover:rotate-x-*`/`rotate-y-*`).
- Load WebGL/three.js scenes lazily at module scope (`react-vite.md`) with a static poster as the LCP and the no-WebGL fallback; dispose of renderer, geometries, materials, and textures on unmount, and pause rendering offscreen or when `document.hidden`.
- Never put essential content or controls only inside a `<canvas>`; mirror them in the DOM.

## 3D on Scroll
- Build scroll-linked 3D (sections tilting, rotating, or zooming in depth) by combining the two sections above: a `view()` timeline driving `transform` keyframes, with `perspective` on a non-scrolling ancestor so the vanishing point stays fixed while content moves.
- End every section flat and at full size in its readable range (`animation-range: entry`/`cover`): text is never left rotated, scaled, or pushed back while the user is meant to read it.
- Pinned (`sticky`) 3D stages must release after a bounded scroll distance, keep page scrolling, keyboard scrolling, and focus order intact, and never hijack wheel or touch input.
- For a scroll-driven three.js camera, read scroll progress once per `requestAnimationFrame` (or from `useScroll`), never render from `scroll` events, and stop rendering when the scene leaves the viewport.
- Under reduced motion, or without scroll-timeline or WebGL support, render the sections as a normal flat stack with the same content and order.

## Hover Feedback
- Show hover with color, shadow, `ring-*`, `outline-*`, or `transform`; never change border width, font weight, padding, or font size on hover (the layout jumps). Hover only enhances focus- and tap-reachable UI (`tailwind-css.md`).
- When hover adds a border, reserve its space in the base state (`border-2 border-transparent hover:border-accent`).

## Tooltips, Popovers & Menus
- Open tooltips on hover and keyboard focus after ~300–500ms; close on `Escape`, blur, or pointer leave; stay open while the pointer is over the tooltip (WCAG 1.4.13: dismissible, hoverable, persistent).
- Use tooltips only for supplementary labels; never put essential information, errors, or controls only in a tooltip.
- Build menus, popovers, and comboboxes on the native Popover API or the repo's headless library (default Base UI, `base-ui.md`), not hand-positioned `absolute` boxes.
- Anchor floating elements with collision handling (flip/shift via CSS anchor positioning or a positioning library) so they stay fully on-screen at 320px and near viewport edges.
- Light-dismiss non-modal overlays on outside click and `Escape`, return focus to the trigger, and keep at most one menu or popover open per group.

## Deterministic Interaction State
- Keep one source of truth per overlay's open state; drive styles from the primitive's state attributes (`data-open`, or `data-state` in Radix) and `aria-expanded`, not parallel booleans or class toggles that can drift.
- Rapid repeated input (double-click, hover in/out, toggle spam) must settle in the final requested state without stacked animations or stuck half-open overlays.
- Under `prefers-reduced-motion` (requirement: `accessibility.md`), replace movement (slide, scale, bounce) with a short fade or instant change instead of dropping the feedback, and gate decorative or looping motion behind `motion-safe:`. Spinners loop: use `motion-safe:animate-spin` with a visible or accessible "Loading…" label so a stopped spinner still communicates progress.
