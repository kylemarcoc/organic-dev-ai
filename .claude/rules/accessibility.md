---
paths:
  - "**/*.tsx"
  - "**/*.jsx"
  - "**/*.html"
  - "**/*.css"
---

# SPA Accessibility

## Semantic Controls & Landmarks
- Prefer native semantic HTML (`<button>`, `<a>`, `<label>`, `<main>`, `<nav>`, `<header>`, `<footer>`, `<dialog>`) over clickable `<div>` or `<span>` elements.
- Always specify `type="button"` on non-submit `<button>` elements inside a `<form>` so they do not accidentally submit the form.
- Maintain a single `<main>` landmark, logical heading hierarchy (`<h1>` -> `<h2>` -> `<h3>`), a visible-on-focus skip link, and a unique route `<title>` (via React 19 `<title>` hoisting or router metadata) per view so screen readers announce page changes.

## Keyboard & Focus Management
- Every interactive control must be keyboard-operable (`Tab`, `Enter`, `Space`, `Escape`, arrow keys for composite widgets) with a visible `focus-visible` indicator.
- Never apply `outline-none` without a visible `focus-visible:outline-*` or `focus-visible:ring-*` replacement.
- Never use positive `tabIndex` values (`tabIndex > 0`); use natural DOM order (`0`) or programmatic focus (`-1`).
- Avoid `autoFocus` outside intentionally managed dialogs or search overlays; on SPA route transitions, manage focus to the main landmark or heading so keyboard and screen-reader users are not stranded.

## Dialogs, Drawers & Overlays
- Prefer native `<dialog>` (via `showModal()`) or the repo's headless primitive library (default: Base UI, see `base-ui.md`) over hand-rolled `<div>` modals; never mix two headless libraries.
- Ensure every modal traps keyboard focus while open, closes on `Escape`, marks background content `inert`/`aria-hidden`, and restores focus to the triggering control on close.

## Labels, Live Regions & Verification
- Every icon-only button must declare an accessible name (`aria-label` or visually hidden text); every form input needs an associated `<label>`; every non-decorative image needs meaningful `alt` text (`alt=""` for decorative images).
- Keep composite widget and navigation ARIA state synchronized (`aria-current="page"` on active nav links, `aria-expanded` + `aria-controls` on disclosures/menus, `aria-selected` on tabs).
- Announce asynchronous status updates (toasts, save confirmations, live filter counts) with `role="status"` / `aria-live="polite"`, and urgent errors with `role="alert"`.
- Maintain WCAG 2.2 AA standards: minimum AA color contrast, at least `24x24px` interactive touch targets, and `prefers-reduced-motion` (`motion-reduce:`) support.
- Never disable pinch-zoom: no `user-scalable=no`/`0` or `maximum-scale` below 2 in `<meta name="viewport">` (WCAG 1.4.4 Resize Text, 1.4.10 Reflow). Prevent iOS input auto-zoom with a 16px minimum input font size instead.
- Verify core views and interactive dialogs with automated accessibility checks (`vitest-axe` in component tests or `@axe-core/playwright` in E2E tests).
