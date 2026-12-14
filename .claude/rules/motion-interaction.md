---
paths:
  - "**/*.tsx"
  - "**/*.jsx"
  - "**/*.css"
---

# Motion & Interactive Elements

## Motion Tokens & Consistency
- Define easing curves in the Tailwind v4 `--ease-*` theme namespace and keyframes in `--animate-*`; never scatter ad-hoc `cubic-bezier(...)` or `ease-[...]` values across features.
- Keep durations to a small fixed set: fast (~100–150ms) for hover and press feedback, slightly longer (~200–300ms) for elements entering, and shorter exits than entrances.
- Put motion in shared primitives (button, dialog, popover, tooltip, menu) so every instance moves the same way; features compose them instead of setting their own timing.

## What to Animate
- Animate compositor-friendly `transform` and `opacity` rather than layout properties (`width`, `height`, `top`, `left`, `padding`, `margin`).
- Name the transitioned properties (`transition-colors`, `transition-opacity`, `transition-transform`, `transition-[opacity,transform]`); never use `transition-all` or `transition: all`.
- Do not apply `will-change` broadly; add it only to an element that is about to animate, and remove it afterward.

## Enter, Exit & Interruptibility
- A conditionally rendered element (`{open && <Panel />}`) unmounts before any exit transition can run. Keep it mounted through its exit, or use a presence-aware primitive or library.
- For native `<dialog>` and `popover` elements, animate entry with `@starting-style` (Tailwind `starting:` variant) and keep the exit visible with `transition-discrete` (`transition-behavior: allow-discrete`) on `display`/`overlay`.
- Prefer CSS transitions over keyframe animations for toggled state (open/closed, expanded/collapsed) so a reversal mid-animation continues smoothly from the current position.
- Clean up any timer that delays an unmount or a hover open/close (cleanup rules live in `react-vite.md`).

## JS Animation Library (`motion`)
- Reach for `motion` only for what CSS can't do well: layout and shared-element (`layout`/`layoutId`) transitions, exit animations on unmount (`AnimatePresence`), gestures, and scroll-linked motion. Toggled UI state stays on CSS transitions.
- Import from `motion/react` (and `m` from `motion/react-m`), never the legacy `framer-motion` package name.
- Mount one shared `LazyMotion` (lazy-loaded features, `strict`) inside `MotionConfig reducedMotion="user"` near the app root, and animate with `m.*` components rather than the full-bundle `motion.*`.
- Read motion durations and easings from the same theme tokens as CSS transitions instead of hard-coding `transition={{ duration: ... }}` values per component.

## Hover Feedback
- Show hover with color, shadow, `ring-*`, `outline-*`, or `transform`; never change border width, font weight, padding, or font size on hover, because the surrounding layout jumps.
- Reserve border space in the base state (`border-2 border-transparent hover:border-accent`) when hover adds a border.
- Never put information or actions behind hover alone (see `tailwind-css.md`); hover is an enhancement over focus- and tap-reachable UI.

## Tooltips, Popovers & Menus
- Open tooltips on both hover and keyboard focus, after a short delay (~300–500ms), and close them on `Escape`, blur, or pointer leave. Keep them open while the pointer is over the tooltip itself (WCAG 1.4.13: dismissible, hoverable, persistent).
- Use tooltips only for supplementary labels; never place essential information, errors, or controls only inside a tooltip.
- Build menus, popovers, and comboboxes on the native Popover API or the repo's headless primitive library (default: Base UI, see `base-ui.md`) rather than hand-positioned `absolute` boxes.
- Anchor floating elements with collision handling (flip/shift, via CSS anchor positioning or a positioning library) so they stay fully on-screen at 320px and near viewport edges.
- Light-dismiss non-modal overlays on outside click and `Escape`, return focus to the trigger, and keep at most one menu or popover open per group.

## Deterministic Interaction State
- Keep one source of truth for each overlay's open state, and drive its styles from the primitive's state data attributes (`data-open`, or `data-state` in Radix) and `aria-expanded` instead of parallel booleans or class toggles that can drift apart.
- Make rapid repeated input (double-click, hover in/out, toggle spam) settle in the final requested state without stacked animations or stuck half-open overlays.
- Under `prefers-reduced-motion`, replace movement (slide, scale, bounce) with a short opacity fade or an instant change instead of removing the feedback, and gate decorative or looping motion behind `motion-safe:`. Spinners count as looping motion: use `motion-safe:animate-spin` and pair the icon with a visible or accessible "Loading…" label so the stopped spinner still communicates progress. The reduced-motion requirement itself lives in `accessibility.md`.
