---
paths:
  - "**/features/**/*.{ts,tsx,js,jsx}"
  - "**/shared/**/*.{ts,tsx,js,jsx}"
  - "**/app/**/*.{ts,tsx,js,jsx}"
---

# Feature-Based Architecture

## Scope
- Apply these boundaries in feature-first repos (`src/app/`, `src/features/`, `src/shared/`). In repos with another established layout, match it unless asked to migrate.

## Dependency Direction
- Dependencies flow one way: `shared` -> `features` -> `app`.
- `src/shared/` imports only `src/shared/` and external packages, never `src/features/` or `src/app/`.
- `src/features/<name>/` imports its own slice, `src/shared/`, and external packages, never `src/app/`.
- `src/app/` is the composition layer: root layouts, providers, routing, and wiring features together.

## Feature Isolation
- Never import across sibling features (`src/features/<A>/` -> `src/features/<B>/`); compose cooperating features in `src/app/` via props, callbacks, or route state.
- Promote a component, hook, schema, or helper to `src/shared/` only when 2+ features genuinely use it (no speculative sharing).

## Intra-Slice Roles
- Inside `src/features/<name>/`, dependencies flow `components/` -> `hooks/` -> `store/` -> `api/` -> `lib/` & `*.schemas.ts`.
- **`api/`**: Zod boundary schemas (`*.schemas.ts`), `queryOptions()` factories (`*.queries.ts`), typed mutations (`*.mutations.ts`); never imports `components/`.
- **`components/`**: pure, accessible UI; fetch via `api/` + TanStack Query, never raw `fetch()`.
- **`hooks/` & `store/` (optional)**: only for non-trivial reusable `use*` logic or feature-scoped client UI state; no JSX.
- **`lib/` (optional) & `*.schemas.ts`**: pure domain helpers and schemas with no `react`/`react-dom` imports.
- Keep small slices minimal: no empty `hooks/` or `lib/` folders, no catch-all `types.ts`.

## Shared & App Discipline
- **`src/shared/`**: domain-agnostic infrastructure (`api/http`, `config/env`), accessible primitives (`ui/`, no TanStack Query or domain concepts), and pure utilities (`lib/`, no `react`).
- **`src/app/`**: keep `App.tsx`, `providers.tsx`, `router.tsx`, and optional `routes/` shells thin; no domain logic or API definitions.
- No parallel top-level `src/components/`, `src/hooks/`, or `src/utils/` dumping grounds beside `src/features/`.

## No Barrels
- Enforce isolation with directory boundaries and import rules, not `index.ts` wildcard re-exports (`export * from ...`).
- Use direct named imports within a slice and from `src/shared/` or `src/app/` so tree-shaking works and cycles are avoided.
