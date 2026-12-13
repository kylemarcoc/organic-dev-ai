---
paths:
  - "**/*.tsx"
  - "**/*.jsx"
  - "**/use*.ts"
  - "vite.config.*"
  - "index.html"
---

# React & Vite

## Component Purity & Structure
- Keep render functions pure: never mutate external state, trigger fetches, or fire side effects directly during render.
- Keep components focused and small. Extract reusable logic into custom hooks (`use*`) and pure formatting/domain logic into plain `.ts` helpers.
- Derive values during render (or memoize only when measurably expensive) instead of duplicating state and syncing it via `useEffect`.

## Effects & Lifecycle
- Use `useEffect` strictly to synchronize with external systems (DOM APIs, subscriptions, timers, network requests), never for user-event responses or state derivation.
- Always return a cleanup function for subscriptions, listeners, timers, and in-flight requests (`AbortController`).
- Keep hook dependency arrays honest; fix the underlying structure instead of disabling `exhaustive-deps`.

## State, Keys & Props
- Keep state as local as possible; lift it only when multiple siblings must share it.
- Use stable, unique IDs for list `key` props—never array indices for lists that can reorder, filter, or mutate.
- Define explicit prop types; avoid blind `{...props}` spreading on custom components unless building a thin DOM primitive wrapper.

## Accessibility Baseline
- Prefer native semantic HTML (`<button>`, `<a>`, `<label>`, `<main>`, `<nav>`, `<dialog>`) over clickable `<div>`/`<span>` elements.
- Every interactive control must be keyboard-operable with a visible focus indicator; every input must have an accessible label; every non-decorative image needs meaningful `alt` text.

## Vite Hygiene
- Access client config exclusively via `import.meta.env.VITE_*` and validate required values at startup.
- Lazy-load heavy routes or infrequently used views with `React.lazy` + `Suspense` and an explicit error/fallback boundary.
- Avoid importing entire icon or utility packages; use tree-shakable named or subpath imports.
