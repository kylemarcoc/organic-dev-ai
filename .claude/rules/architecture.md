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

## Vertical Slices & Colocation
- Keep each feature self-contained under `src/features/<name>/` with colocated `api/`, `components/`, optional `hooks/`, and tests (`*.test.tsx`).
- Keep `src/shared/` focused on domain-agnostic primitives and infrastructure (`api/http`, `config/env`, reusable `ui/` primitives).
- Avoid creating parallel top-level `src/components/`, `src/hooks/`, or `src/utils/` dumping grounds alongside `src/features/`.

## Module Boundaries Without Barrels
- Enforce isolation through directory boundaries and import rules rather than broad `index.ts` re-export barrels.
- Use direct named imports within a slice and from `src/shared/` or `src/app/` so tree-shaking stays effective and circular dependencies are avoided.
