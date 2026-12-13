---
paths:
  - "**/*.tsx"
  - "**/*.jsx"
  - "**/use*.ts"
  - "vite.config.*"
  - "index.html"
---

# React 19 & Vite

## React 19 Modernization
- Pass `ref` directly as a regular prop in function components instead of wrapping with `forwardRef`.
- Never use APIs removed in React 19: `ReactDOM.render`, `ReactDOM.hydrate`, `findDOMNode`, string refs (`ref="name"`), or `defaultProps`/`propTypes` on function components.
- Type component props directly on the function signature instead of `React.FC`.
- Use React 19 Actions (`useActionState`, `useOptimistic`, `useFormStatus`) cleanly for simple async transitions while keeping complex validated forms on React Hook Form + Zod; remember `<form action={fn}>` auto-resets uncontrolled inputs and `useFormStatus()` only reads status from a parent `<form>` (never the component rendering `<form>`).
- Never pass an uncached promise created during render (`use(fetch(...))` or `use(new Promise(...))`) into React 19 `use()`—create/cache the promise outside render (loader, TanStack Query, event handler) and pair with `<Suspense>` + Error Boundary.

## Component Purity & Render Safety
- Keep render functions pure: never mutate props, hook arguments, values passed into JSX, or external state (use `.toSorted()`/`.toReversed()`/copies instead of in-place `.sort()`/`.push()`), trigger fetches, or read/write `ref.current` during render (preserves StrictMode & React Compiler safety).
- Declare components and `React.lazy(...)` exclusively at module scope—never inside another component body (causes full subtree unmount/remount on every render).
- Keep components focused and small. Extract reusable stateful logic into custom hooks (`use*`) and pure domain/formatting logic into plain `.ts` helpers.
- Derive values during render (or memoize only when measurably expensive) instead of duplicating state and syncing it via `useEffect`.

## Effects & Lifecycle
- Use `useEffect` strictly to synchronize with external systems (DOM APIs, subscriptions, timers, network requests), never for user-event responses or state derivation.
- Always supply an intentional dependency array (avoid bare `useEffect(() => { ... })` running on every render) and return a cleanup function for subscriptions, listeners, timers (`setTimeout`/`setInterval`/`requestAnimationFrame`), observers, `Worker`/`BroadcastChannel`/`WebSocket`, `URL.createObjectURL`, and `AbortController` requests.
- Keep hook dependency arrays honest; fix the underlying structure instead of disabling `react-hooks/*` rules.

## State, Keys, JSX & Context
- Keep state as local as possible; lift it only when multiple siblings must share it, and memoize or split Context values rather than passing fresh inline objects (`value={{ ... }}`) on every render.
- Use stable, unique IDs for list `key` props—never array indices for lists that can reorder, filter, or mutate.
- Guard numeric conditionals explicitly (`count > 0 ? <Badge /> : null`) instead of `{count && <Badge />}` which leaks `0` into the DOM.
- Guard standalone mutating action buttons (Pay, Delete, Create) against double-clicks with `isPending` / disabled state—not just form submit buttons.
- Define explicit prop types; avoid blind `{...props}` spreading on custom components unless building a thin DOM primitive wrapper. Follow `.claude/rules/accessibility.md` for semantic controls and focus discipline.

## Vite Hygiene
- Access client config exclusively via `import.meta.env.VITE_*` (never `process.env.*` in browser `src/` code), type keys in `src/vite-env.d.ts`, and validate required values at startup.
- Lazy-load heavy routes or infrequently used views with module-scope `React.lazy` + `<Suspense>` + an Error Boundary, and handle `vite:preloadError` for stale chunks after deployments.
