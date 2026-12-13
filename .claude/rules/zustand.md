---
paths:
  - "**/stores/**/*.{ts,tsx,js,jsx}"
  - "**/store/**/*.{ts,tsx,js,jsx}"
  - "**/*store*.{ts,tsx,js,jsx}"
  - "**/*Store*.{ts,tsx,js,jsx}"
  - "**/*slice*.{ts,tsx,js,jsx}"
  - "**/*Slice*.{ts,tsx,js,jsx}"
  - "**/*.tsx"
  - "**/*.jsx"
---

# Zustand (v5)

## When to Use (and Not Use) Zustand
- Reserve Zustand for shared client-only UI/application state (e.g., workspace layout, multi-step drafts, cross-panel selections) that distant components must coordinate.
- Prefer local `useState`, URL search params for shareable UI state (filters, tabs, pagination), and TanStack Query for async server state—never mirror fetched server data into a Zustand store.
- Keep stores feature-scoped (`src/features/<name>/store/` or `*.store.ts`) and promote a store to `src/shared/store/` only for genuinely cross-cutting app UI state; never import a sibling feature's store directly.

## Store Definition & TypeScript (v5)
- Create stores at module scope (or via vanilla `createStore` + React Context for per-subtree/SSR isolation)—never invoke `create(...)` inside a React component render body.
- Use the curried `create<State>()((set, get) => ...)` syntax whenever composing middleware (`devtools`, `persist`, `immer`, `subscribeWithSelector`) so TypeScript inference stays intact.
- Keep updates immutable inside `set((state) => ...)` unless `immer` middleware is explicitly enabled; colocate actions with the state they mutate (or group them under a stable `actions` object).
- Split unrelated domains into separate focused stores or typed slices (`StateCreator<FullState, [], [], Slice>`) rather than building one monolithic global store.

## Selectors & Subscriptions (v5)
- Subscribe atomically with selectors (`useCartStore((s) => s.itemCount)`)—never call `use*Store()` with zero arguments inside components, which re-renders on every state update.
- Never return a new object, array, or freshly derived collection from a selector without wrapping it in `useShallow` from `zustand/react/shallow`; uncached snapshots trigger infinite render loops in Zustand v5 (`useSyncExternalStore`).
- Never pass a custom equality function as a second argument (`useStore(selector, shallow)` was removed in v5); use `useShallow`, or use `createWithEqualityFn` from `zustand/traditional` when custom equality is required.
- Read one-off non-reactive snapshots inside event handlers or async helpers via `use*Store.getState()` instead of subscribing the component.

## Persistence & Testing
- When using `persist(...)`, always define `partialize` to store only explicit serializable data fields (never functions or ephemeral loading/modal flags) and bump `version` with a `migrate` handler when changing persisted shapes.
- Never persist auth tokens, passwords, or secrets in `localStorage`/`sessionStorage`; validate untrusted rehydrated payloads at boundaries when integrity matters.
- Export an initial-state snapshot or `reset()` helper (or instantiate per-test vanilla stores) and reset store state in `beforeEach`/`afterEach` so module-level singletons never leak across Vitest tests.
