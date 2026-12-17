---
paths:
  - "**/*.tsx"
  - "**/*.jsx"
  - "**/*.css"
  - "**/index.html"
---

# Responsive Design & Input Adaptation

The 320px floor, viewport meta, and `/check-responsive` widths are specified in `ui-ux.md`; breakpoint mechanics, `dvh` over `h-screen`, and text-overflow resilience in `tailwind-css.md`. This file covers adapting to input type, device chrome, zoom, and component width.

## Viewports Beyond Phone and Desktop
- Keep layouts usable in phone landscape (about `844x390`) and at 200% browser zoom: short viewports must still reach every action, so let fixed headers collapse or scroll and never size content to exactly `100dvh` with no overflow path (WCAG 1.3.4 Orientation, 1.4.10 Reflow).
- Bound wide-screen shells with a `max-w-*` container and consistent gutters so content and controls do not drift to the far edges of ultrawide monitors.
- Never lock orientation or require one to use a feature.

## Sizing Components by Their Container
- Use container queries (`@container` on the slot, `@sm:`/`@md:` variants on children) for components that render in slots of different widths (cards, sidebars, dashboard panels); viewport breakpoints describe the page shell, not the space a component actually gets.
- Prefer intrinsic grids (`grid-cols-[repeat(auto-fit,minmax(16rem,1fr))]`, `minmax()`, `clamp()`) over a fixed column count per breakpoint when items are uniform.
- Set `min-h-0` on flex/grid children that scroll internally, and `shrink-0` on icons and controls beside wrapping text, so panes scroll instead of overflowing their parent.

## Device Chrome & Safe Areas
- When `viewport-fit=cover` is set, pad fixed and sticky chrome (headers, bottom bars, floating buttons) with `env(safe-area-inset-*)` on every edge it touches so notches and home indicators do not cover controls.
- Use `svh` for tall hero sections that should not resize while the mobile address bar moves, and `dvh` for shells and overlays that must always fit the visible area (`max-h-[90dvh] overflow-y-auto` on dialogs and sheets).
- Set `overscroll-behavior: contain` on scrollable overlays and drawers so scrolling them does not scroll or pull-to-refresh the page behind.

## Pointer Type, Not Screen Width
- Gate hover-only enhancements on pointer capability (`@media (hover: hover) and (pointer: fine)`, Tailwind `pointer-fine:`), not on a width breakpoint: tablets are wide and touch-only, and narrow desktop windows still have a mouse.
- Give every swipe, drag, or pinch gesture a single-pointer button alternative (WCAG 2.5.1 Pointer Gestures, 2.5.7 Dragging Movements), and set `touch-action` on draggable or carousel regions so the browser does not fight the gesture.
- Touch-target minimums are specified in `accessibility.md`; hover-only controls are banned in `tailwind-css.md` and `motion-interaction.md`.

## Mobile Keyboards & Forms
- Give inputs the `type`, `inputMode`, `enterKeyHint`, and `autoComplete` that match their data (`type="email"`, `inputMode="numeric"` for codes, `autoComplete="one-time-code"`), and `autoCapitalize="none"` plus `spellCheck={false}` on emails, usernames, and codes, so phones show the right keyboard and autofill works.
- Keep the focused input and its submit button reachable when the on-screen keyboard opens: avoid fixed-position forms pinned to the bottom of a `100dvh` shell, and let the page scroll. The 16px minimum input font size is specified in `accessibility.md`.

## Adapting Structure Without Double-Mounting
- Adapt with CSS (stacking, wrapping, reordering, `hidden`/`block` on purely presentational elements) whenever both layouts share the same markup.
- Never render the same stateful component, form, or landmark twice and hide one copy per breakpoint (`hidden md:block` + `md:hidden`): both copies mount, run effects and queries, duplicate IDs and landmarks, and lose state when the window resizes.
- When the component genuinely differs by device (a `Popover` on desktop, a bottom `Sheet` on phones), mount one of them chosen by a single `matchMedia` subscription (`useSyncExternalStore` with a fixed server snapshot), never by reading `window.innerWidth` during render or attaching an unthrottled `resize` listener.
- Move wide tables into a focusable `overflow-x-auto` region with an accessible name, or switch them to stacked cards on narrow viewports; never let them widen the page.

## Verification
- Run `/check-responsive` when a dev server is available (its widths under 1024px emulate touch, which surfaces hover-only traps). It varies width only, so cover phone landscape (`844x390`) and 200% zoom in a Playwright spec or by hand.
