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
