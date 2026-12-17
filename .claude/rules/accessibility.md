---
paths:
  - "**/*.tsx"
  - "**/*.jsx"
  - "**/*.html"
  - "**/*.css"
---

# SPA Accessibility

## Semantics & Landmarks
- Use native elements (`<button>`, `<a>`, `<label>`, `<main>`, `<nav>`, `<header>`, `<footer>`, `<dialog>`), not clickable `<div>`/`<span>`.
- Give non-submit `<button>`s inside a `<form>` `type="button"` so they cannot submit it.
- Keep one `<main>`, a logical heading order (`<h1>` -> `<h2>` -> `<h3>`), a visible-on-focus skip link, and a unique `<title>` per route (rendering mechanics: `seo.md`) so screen readers announce page changes.
- Set `<html lang>` in `index.html` and keep `lang`/`dir` in sync with the active locale (WCAG 3.1.1, `i18n.md`); mark inline passages in another language with their own `lang`.

## Keyboard & Focus
- Make every control keyboard-operable (`Tab`, `Enter`, `Space`, `Escape`, arrows in composite widgets) with a visible `focus-visible` indicator.
- Never use `outline-none` without a `focus-visible:outline-*` or `focus-visible:ring-*` replacement.
- Never use positive `tabIndex`; use DOM order (`0`) or programmatic focus (`-1`).
- Avoid `autoFocus` outside managed dialogs or search overlays; on route transitions, move focus to the main landmark or heading.

## Dialogs, Drawers & Overlays
- Use native `<dialog>` (`showModal()`) or the repo's single headless library (default Base UI; library choice: `base-ui.md`), not hand-rolled `<div>` modals.
- Modals trap focus, close on `Escape`, make background content `inert`/`aria-hidden`, and restore focus to the trigger on close.

## Names, State & Announcements
- Give icon-only buttons an accessible name (`aria-label` or visually hidden text), every input an associated `<label>`, and every non-decorative image meaningful `alt` (`alt=""` if decorative).
- Keep ARIA state in sync: `aria-current="page"` on active nav links, `aria-expanded` + `aria-controls` on disclosures/menus, `aria-selected` on tabs.
- Announce async status (toasts, saves, live filter counts) with `role="status"`/`aria-live="polite"`, and urgent errors with `role="alert"`.

## WCAG 2.2 AA Baseline
- Meet AA color contrast, `24x24px` minimum touch targets, and `prefers-reduced-motion` (`motion-reduce:`) support.
- Never disable pinch-zoom: no `user-scalable=no`/`0` or `maximum-scale` below 2 in `<meta name="viewport">` (WCAG 1.4.4 Resize Text, 1.4.10 Reflow). Prevent iOS input auto-zoom with a 16px minimum input font size instead.
- Verify core views and dialogs with automated axe checks (tooling in `testing.md`).
