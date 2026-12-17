---
paths:
  - "**/*.tsx"
  - "**/*.jsx"
  - "**/use*.ts"
---

# React 19 & Vite

## React 19 APIs
- Pass `ref` as a regular prop in function components; do not wrap with `forwardRef`.
- Never use APIs removed in React 19: `ReactDOM.render`, `ReactDOM.hydrate`, `findDOMNode`, string refs (`ref="name"`), or `defaultProps`/`propTypes` on function components.
- Type props on the function signature, not with `React.FC`.
- Use Actions (`useActionState`, `useOptimistic`, `useFormStatus`) for simple async transitions; keep complex validated forms on React Hook Form + Zod. `<form action={fn}>` auto-resets uncontrolled inputs, and `useFormStatus()` reads only a parent `<form>` (never one the same component renders).
- Never pass a promise created during render (`use(fetch(...))`, `use(new Promise(...))`) to `use()`; create or cache it outside render (loader, TanStack Query, event handler) and pair it with `<Suspense>` + an Error Boundary.

## Pure Render
- Keep render pure: never mutate props, hook arguments, values passed to JSX, or external state (use copies such as `[...items].sort()`, or `.toSorted()`/`.toReversed()` when `tsconfig` `lib` and the build target include ES2023 (`browser-support.md`), not in-place `.sort()`/`.push()`), start fetches, or read/write `ref.current` during render (StrictMode and React Compiler safety).
- Declare components and `React.lazy(...)` only at module scope, never inside a component body (it remounts the subtree every render).
- Keep components small; extract reusable stateful logic into `use*` hooks and pure domain/formatting logic into plain `.ts` helpers.
- Derive values during render (memoization policy: `performance.md`) instead of duplicating state and syncing it in `useEffect`.

## Effects & Lifecycle
- Use `useEffect` only to sync with external systems (DOM APIs, subscriptions, timers, network), never to respond to user events or derive state.
- Always pass an intentional dependency array, and return cleanup for subscriptions, listeners, timers (`setTimeout`/`setInterval`/`requestAnimationFrame`), observers, `Worker`/`BroadcastChannel`/`WebSocket`, and `AbortController` requests.
- Keep dependency arrays honest; fix the structure instead of disabling `react-hooks/*` rules.

## State, Keys, JSX & Context
- Keep state local; lift it only when siblings must share it. Memoize or split Context values instead of inline `value={{ ... }}`, scope providers narrowly, and separate fast-changing values from stable callbacks.
- Use stable unique IDs for `key`, never array indices for lists that can reorder, filter, or mutate.
- Guard numeric conditionals (`count > 0 ? <Badge /> : null`); `{count && <Badge />}` renders `0`.
- Guard standalone mutating buttons (Pay, Delete, Create) against double-clicks with `isPending`/disabled state, not just form submit buttons.
- Declare explicit prop types; avoid blind `{...props}` spreading except in thin DOM primitive wrappers. Semantic controls and focus: `accessibility.md`.

## Vite Hygiene
- Read client config only via `import.meta.env.VITE_*` (never `process.env.*` in browser `src/`), type keys in `src/vite-env.d.ts`, and validate required values at startup.
- Handle `vite:preloadError` in the entry module so stale tabs recover from redeployed lazy chunks: reload once, with a time-stamped guard in `sessionStorage` so a chunk still missing after the reload reaches the Error Boundary instead of looping.
