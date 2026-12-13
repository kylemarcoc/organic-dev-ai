---
name: add-feature
description: >-
  Plan, implement, wire, and test a new vertical-slice feature in a React + Vite + TypeScript +
  Tailwind CSS + TanStack Query application. Use when adding a new user-facing capability, page,
  workflow, or domain slice to an existing React app.
argument-hint: "<feature-name> [brief-description]"
---

# Add Feature

Deliver a cohesive, strictly typed, accessible, and tested vertical-slice feature that matches the host repository's conventions and `organic-dev-ai` guardrails.

## 1. Inspect Repository & Clarify Scope

1. Parse `$ARGUMENTS` for the feature name and goal. If key acceptance criteria, API shapes, or UX trade-offs are ambiguous, ask focused clarifying questions before writing code.
2. Read the existing codebase before planning:
   - `package.json` (scripts, router, TanStack Query, Zod/validation library, Tailwind version, test stack).
   - `tsconfig.json`, `eslint.config.*`, and `vite.config.*` (aliases, strictness, lint plugins).
   - Existing folder structure (`src/features/` or existing convention), shared HTTP/API client, design tokens (`src/styles/`), and test utilities (`tests/`).
3. Always match the repository's existing naming, directory layout, router, and styling patterns. Default to `src/features/<feature-name>/` only when the repo uses feature-first folders or has no established pattern yet.

## 2. State a Concise Plan

Before editing files, outline:
- **Files to add/modify**: Keep diffs minimal and strictly scoped to the feature.
- **State boundaries**: Server state (TanStack Query) vs. local UI state (`useState`/URL params).
- **UI states**: Loading (`isPending`), error (with recovery/retry), empty, populated, and mutation pending/failure states.
- **Security & accessibility**: Boundary validation (Zod/guards), safe URLs, semantic controls, keyboard navigation.
- **Verification plan**: Exact targeted tests, typecheck, lint, build, and E2E checks to run.

## 3. Design the Feature Vertical Slice

When using the default feature-first layout, organize the slice cleanly without broad barrel `index.ts` re-exports:

```text
src/features/<feature-name>/
├── api/
│   ├── <feature>.schemas.ts     # Zod runtime boundary schemas & inferred TS types
│   ├── <feature>.queries.ts     # queryOptions(...) / infiniteQueryOptions(...) factories
│   └── <feature>.mutations.ts   # Typed mutations with targeted cache invalidation
├── components/
│   └── <FeatureView>.tsx        # Small, pure components with explicit prop types
├── hooks/                       # Optional custom hooks (extract only when reusable/non-trivial)
└── <FeatureView>.test.tsx       # Behavior-first Vitest + Testing Library tests
```

Prefer direct named imports across files so tree-shaking stays effective and circular dependencies are avoided.

## 4. Implementation Guardrails

### TypeScript & Runtime Boundaries
- Keep `strict: true` intact; use `import type` for type-only imports and `unknown` + Zod/type guards at all untrusted boundaries (API payloads, URL params, `localStorage`, `JSON.parse`).
- Model multi-state UI or domain results with discriminated unions rather than bags of optional booleans.
- Never use `any`, non-null assertions (`!`), `@ts-ignore`, empty `catch` blocks, or deprecated APIs. Throw `Error` instances preserving `{ cause }`.

### TanStack Query v5 & Async Safety
- Use v5 single-object signatures (`useQuery(featureQueries.list(params))`, `useMutation({ mutationFn })`, `invalidateQueries({ queryKey })`). Never use v4 positional args or `onSuccess`/`onError` callbacks on `useQuery`.
- Define keys and fetchers in `queryOptions(...)` factories; include every reactive parameter read inside `queryFn` in `queryKey`.
- Forward `({ signal })` to `fetch`/HTTP clients; never return `undefined` from `queryFn` (return `null` for intentional empty data or throw an `Error`).
- Never mirror server data into `useState` via `useEffect`; derive views via `select` or during render.
- Check `isPending` for missing-data and mutation pending states.
- After mutations, call targeted `queryClient.invalidateQueries({ queryKey })` (avoid unscoped `invalidateQueries()`). For optimistic updates, `cancelQueries` -> snapshot -> rollback in `onError` -> `invalidateQueries` in `onSettled`.

### React, Tailwind CSS & Security
- Keep render pure and effects limited to external synchronization with cleanups; never use `async` callbacks in `useEffect` or disable `react-hooks/*` / `@tanstack/query/*` lint rules.
- Use stable, unique IDs for list `key` props; avoid blind `{...props}` spreading on custom components.
- Use semantic design tokens and complete static Tailwind class strings (map dynamic variants via lookup objects—never template fragments like `` `bg-${color}-500` ``; avoid `!important`).
- Build with native semantic HTML (`<button>`, `<a>`, `<label>`, `<main>`, `<dialog>`), visible `focus-visible:` rings, proper labels/`alt` text, mobile-first layout, and `motion-reduce:` guards.
- Validate user/API URLs (`https:`, `http:`, `mailto:` only; internal redirects must start with a single `/`), add `rel="noopener noreferrer"` on `target="_blank"`, and avoid unsafe DOM sinks.

## 5. Wire Into the Application

1. Connect the feature to the existing router or parent view with minimal edits. Lazy-load route-level views with `React.lazy` + `Suspense` and an explicit error boundary when appropriate.
2. If the feature requires new client config (`VITE_*`), add safe placeholders to `.env.example` and validate them in the app's env schema (never store secrets in `VITE_*`).

## 6. Write Behavior-First Tests

1. **Vitest (unit & component)**:
   - Test schema validation, edge cases, and pure helpers directly.
   - Test user-visible flows (loading, empty, error, happy path, form submission/mutation failure) using `getByRole` / `getByLabelText`, `userEvent`, explicit request mocking, and a fresh `QueryClient` (`retry: false`) per test.
   - Assert observable behavior—never private internals, Tailwind class lists, or `setTimeout` sleeps.
2. **Playwright (E2E)**:
   - When the feature adds a critical multi-step journey, route, or form flow, add or update a spec in `e2e/` using accessible locators, explicit route mocking/fixtures, and web-first assertions (never `waitForTimeout`).

## 7. Verify & Report

1. Run narrow checks first: targeted Vitest spec -> `typecheck` -> `lint`.
2. Run broader verification when changes touch shared/routing code: full unit test suite, production `build`, and relevant Playwright E2E spec (if runnable in the environment).
3. Inspect `git status` and `git diff` to remove dead code, unused imports, or unrelated churn.
4. Report exact commands executed, observed results, and any checks that could not be run.
