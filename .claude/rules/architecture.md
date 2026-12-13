---
paths:
  - "**/features/**/*.{ts,tsx,js,jsx}"
  - "**/shared/**/*.{ts,tsx,js,jsx}"
  - "**/app/**/*.{ts,tsx,js,jsx}"
---

# Feature-Based Architecture

## Scope & Brownfield Compatibility
- Apply these boundaries in repositories using a feature-first layout (`src/app/`, `src/features/`, `src/shared/`).
- In existing repositories with another established layout, match the host repository's structure unless asked to migrate.

## Unidirectional Dependency Flow
- Enforce strict one-way dependencies: `shared` -> `features` -> `app`.
- `src/shared/` may import only from `src/shared/` and external packages—never from `src/features/` or `src/app/`.
- `src/features/<name>/` may import from within its own slice, `src/shared/`, and external packages—never from `src/app/`.
- `src/app/` is the composition layer for root layouts, providers, routing, and wiring features together.

## Feature Isolation & Composition
- Do not import directly across sibling features (`src/features/<A>/` -> `src/features/<B>/`).
- Compose cooperating features at the `src/app/` level via props, callbacks, or route state rather than coupling their internals.
- Promote a component, hook, schema, or helper from a feature into `src/shared/` only when genuinely reused by 2+ features (avoid speculative premature sharing).

## Intra-Slice File Roles & Internal Flow
- Inside `src/features/<name>/`, keep dependencies one-way: `components/` -> `hooks/` -> `store/` -> `api/` -> `lib/` & `*.schemas.ts`.
- **`api/`**: Place Zod boundary schemas (`*.schemas.ts`), `queryOptions()` factories (`*.queries.ts`), and typed mutations (`*.mutations.ts`). Never import from `components/`.
- **`components/`**: Keep UI pure and accessible. Route data fetching through `api/` + TanStack Query instead of calling raw `fetch()` inside components.
- **`hooks/` & `store/` (optional)**: Add only for non-trivial reusable `use*` logic or feature-scoped client UI state; keep JSX out of hooks and stores.
- **`lib/` (optional) & `*.schemas.ts`**: Keep pure domain helpers and schemas free of `react` / `react-dom` imports so they stay framework-independent and fast to test.
- Keep small slices minimal—do not scaffold empty `hooks/` or `lib/` folders or catch-all `types.ts` files.

## Shared & App Folder Discipline
- **`src/shared/`**: Limit to domain-agnostic infrastructure (`api/http`, `config/env`), reusable accessible primitives (`ui/`—no TanStack Query or domain concepts), and pure generic utilities (`lib/`—no `react`).
- **`src/app/`**: Keep `App.tsx`, `providers.tsx`, `router.tsx`, and optional `routes/` shells thin—compose features without embedding domain logic or API definitions.
- Avoid creating parallel top-level `src/components/`, `src/hooks/`, or `src/utils/` dumping grounds alongside `src/features/`.

## Module Boundaries Without Barrels
- Enforce isolation through directory boundaries and import rules rather than broad `index.ts` wildcard re-exports (`export * from ...`).
- Use direct named imports within a slice and from `src/shared/` or `src/app/` so tree-shaking stays effective and circular dependencies are avoided.
