---
paths:
  - "**/*.tsx"
  - "**/*.jsx"
  - "**/*.css"
  - "**/index.html"
---

# Responsive Design & Input Adaptation

Covers input type, device chrome, zoom, and component width. The 320px floor, viewport meta, wide-screen bounds, and `/check-responsive` widths live in `ui-ux.md`; breakpoints, `dvh` over `h-screen`, text resilience, and the hover-only ban in `tailwind-css.md`; touch-target and 16px input-font minimums in `accessibility.md`.

## Short, Zoomed & Rotated Viewports
- Keep layouts usable in phone landscape (~`844x390`) and at 200% zoom: let fixed headers collapse or scroll and never size content to exactly `100dvh` with no overflow path, so every action stays reachable (WCAG 1.3.4 Orientation, 1.4.10 Reflow).
- Never lock orientation or require one to use a feature.

## Sizing Components by Their Container
- Use container queries (`@container` on the slot, `@sm:`/`@md:` on children) for components rendered in slots of different widths (cards, sidebars, dashboard panels); viewport breakpoints describe the page shell, not the component's space.
- Prefer intrinsic grids (`grid-cols-[repeat(auto-fit,minmax(16rem,1fr))]`, `minmax()`, `clamp()`) over a fixed column count per breakpoint for uniform items.
- Set `min-h-0` on flex/grid children that scroll internally and `shrink-0` on icons and controls beside wrapping text, so panes scroll instead of overflowing.

## Device Chrome & Safe Areas
- With `viewport-fit=cover`, pad fixed and sticky chrome (headers, bottom bars, floating buttons) with `env(safe-area-inset-*)` on every edge it touches.
- Use `svh` for tall heroes that should not resize as the mobile address bar moves, and `dvh` for shells and overlays that must fit the visible area (`max-h-[90dvh] overflow-y-auto` on dialogs and sheets).
- Set `overscroll-behavior: contain` on scrollable overlays and drawers so they don't scroll or pull-to-refresh the page behind.

## Pointer Type, Not Screen Width
- Gate hover-only enhancements on pointer capability (`@media (hover: hover) and (pointer: fine)`, Tailwind `pointer-fine:`), not width: tablets are wide and touch-only, and narrow desktop windows have a mouse.
- Give every swipe, drag, or pinch gesture a single-pointer button alternative (WCAG 2.5.1 Pointer Gestures, 2.5.7 Dragging Movements), and set `touch-action` on draggable or carousel regions.

## Mobile Keyboards & Forms
- Give inputs the `type`, `inputMode`, `enterKeyHint`, and `autoComplete` their data needs (`type="email"`, `inputMode="numeric"` for codes, `autoComplete="one-time-code"`), plus `autoCapitalize="none"` and `spellCheck={false}` on emails, usernames, and codes.
- Keep the focused input and its submit button reachable with the on-screen keyboard open: no fixed forms pinned to the bottom of a `100dvh` shell; let the page scroll.

## Adapting Without Double-Mounting
- Adapt with CSS (stacking, wrapping, reordering, `hidden`/`block` on purely presentational elements) when both layouts share markup.
- Never render the same stateful component, form, or landmark twice and hide one per breakpoint (`hidden md:block` + `md:hidden`): both mount, run effects and queries, duplicate IDs and landmarks, and lose state on resize.
- When the component genuinely differs by device (desktop `Popover`, phone bottom `Sheet`), mount one, chosen by a single `matchMedia` subscription (`useSyncExternalStore` with a fixed server snapshot), never by reading `window.innerWidth` during render or an unthrottled `resize` listener.
- Put wide tables in a focusable `overflow-x-auto` region with an accessible name, or switch to stacked cards on narrow viewports; never let them widen the page.

## Verification
- Run `/check-responsive` when a dev server is available (widths under 1024px emulate touch, surfacing hover-only traps). It varies width only, so cover landscape (`844x390`) and 200% zoom in a Playwright spec or by hand.
