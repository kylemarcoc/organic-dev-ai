---
paths:
  - "**/stores/**/*.{ts,tsx,js,jsx}"
  - "**/store/**/*.{ts,tsx,js,jsx}"
  - "**/*store*.{ts,tsx,js,jsx}"
  - "**/*Store*.{ts,tsx,js,jsx}"
  - "**/*slice*.{ts,tsx,js,jsx}"
  - "**/*Slice*.{ts,tsx,js,jsx}"
---

# Zustand (v5)

## When to Use Zustand
- Reserve Zustand for shared client-only UI/app state that distant components coordinate (workspace layout, multi-step drafts, cross-panel selections).
- Use local `useState` when one component needs the state; shareable UI state belongs in URL search params (`react-router.md`), server state in TanStack Query (`tanstack-query.md`).
- Keep stores feature-scoped (`src/features/<name>/store/` or `*.store.ts`); promote to `src/shared/store/` only for genuinely cross-cutting app UI state, and never import a sibling feature's store.

## Store Definition & TypeScript (v5)
- Create stores at module scope (or vanilla `createStore` + React Context for per-subtree/SSR isolation); never call `create(...)` inside a component render body.
- Use curried `create<State>()((set, get) => ...)` whenever composing middleware (`devtools`, `persist`, `immer`, `subscribeWithSelector`) so TypeScript inference holds.
- Keep `set((state) => ...)` updates immutable unless `immer` middleware is enabled; colocate actions with the state they mutate (or group them under a stable `actions` object).
- Split unrelated domains into focused stores or typed slices (`StateCreator<FullState, [], [], Slice>`), not one monolithic global store.

## Selectors & Subscriptions (v5)
- Subscribe with atomic selectors (`useCartStore((s) => s.itemCount)`); never call `use*Store()` with zero arguments in components (re-renders on every update).
- Never return a new object, array, or derived collection from a selector without `useShallow` (`zustand/react/shallow`); uncached snapshots cause infinite render loops in v5 (`useSyncExternalStore`).
- Never pass an equality function as a second argument (`useStore(selector, shallow)` was removed in v5); use `useShallow`, or `createWithEqualityFn` from `zustand/traditional` for custom equality.
- Read one-off non-reactive snapshots in event handlers or async helpers with `use*Store.getState()` instead of subscribing.

## Persistence & Testing
- With `persist(...)`, always define `partialize` to store only explicit serializable data (never functions or ephemeral loading/modal flags), and bump `version` with a `migrate` handler when the persisted shape changes.
- Validate untrusted rehydrated payloads when integrity matters; never persist tokens or secrets (`security.md`).
- Export an initial-state snapshot or `reset()` helper (or support per-test vanilla stores) so tests can reset module-level singletons.
