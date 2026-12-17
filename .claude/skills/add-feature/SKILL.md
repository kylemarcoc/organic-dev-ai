---
name: add-feature
description: Plan, build, wire, and test a new vertical-slice feature in a React + Vite + TypeScript app. Use when adding a new user-facing capability, page, workflow, or domain slice to an existing React app.
argument-hint: "<feature-name> [brief-description]"
---

# Add Feature

Deliver a strictly typed, accessible, tested vertical slice that matches the host repo's conventions and `.claude/rules/*.md`.

## 1. Inspect & Clarify

1. Parse `$ARGUMENTS` for the kebab-case feature name and goal. Ask focused questions if acceptance criteria, API contracts, or UX trade-offs are ambiguous.
2. Before planning, read `package.json`, `tsconfig.json`, `eslint.config.*`, `vite.config.*`, the folder layout (`src/features/` vs. brownfield convention), the shared HTTP client (`src/shared/api/`), design tokens (`src/styles/`), and test utilities (`tests/`).
3. Match the host repo's conventions; use `src/features/<feature-name>/` only in feature-first repos or repos without a convention.
4. **Requirements gate**: if acceptance criteria are still ambiguous after the user's answers, or the feature spans two or more user roles or flows, launch the read-only `product-analyst` subagent with the request and the files you read, and resolve its Blocking gaps with the user before planning. Otherwise record `product-analyst: skipped (<reason>)`.

## 2. State a Concise Plan

Before editing, outline:
- **Files to add/modify**, scoped strictly to the feature.
- **State boundaries**: server state (TanStack Query) vs. local/URL UI state.
- **UI states**: loading (`isPending`), error with recovery/retry, empty, populated, and mutation feedback.
- **Verification plan**: exact targeted tests, `typecheck`, `lint`, `build`, and E2E checks.

**Architecture gate**: if the plan touches two or more features or layers, adds a shared abstraction, store, or dependency, or changes an API, schema, or route contract, launch the read-only `software-architect` subagent with the plan and touched paths, and revise until it has no Blocking findings. Otherwise record `software-architect: skipped (<reason>)`.

## 3. Stamp the Slice

In feature-first repos, generate the slice files with the bundled script instead of hand-writing boilerplate:

```bash
node .claude/skills/add-feature/scripts/create-slice.mjs <feature-name> [--with-hooks] [--with-lib]
```

Pass `--with-hooks` or `--with-lib` only when the feature genuinely needs non-trivial reusable hooks or pure domain helpers. Do not create wildcard `index.ts` barrels.

## 4. Implement, Wire & Test

1. **Implement** the slice under the path-scoped `.claude/rules/*.md`, which `.claude/hooks/` and ESLint enforce deterministically.
2. **Wire into `src/app/`** (router or composition shell) with minimal edits; lazy-load route views with `React.lazy` + `Suspense` where appropriate. For new `VITE_*` config, add safe placeholders to `.env.example` and validate it in the env schema.
3. **Write behavior-first tests**:
   - Expand `<Feature>View.test.tsx` (plus unit tests for `lib/` helpers or schemas) to cover loading, empty, error, happy-path, and mutation states with accessible queries (`getByRole`/`getByLabelText`) and `userEvent`. Drive each state with per-test MSW overrides (`server.use(...)`, "API Mocking" in `.claude/rules/testing.md`); add a shared `tests/msw/` setup first if the repo has none.
   - Add or update a Playwright spec in `e2e/` when the feature introduces a critical multi-step journey or route.

## 5. Verify & Report

1. Narrow checks first: targeted Vitest spec -> `typecheck` -> `lint`.
2. When touching shared/routing code: full unit suite, production `build`, and the relevant Playwright spec (if runnable).
3. Check `git status` and `git diff` for dead code, unused imports, or unrelated churn.
4. Report exact commands, observed results, checks that could not run, and the `product-analyst` and `software-architect` outcomes or recorded skip reasons.
