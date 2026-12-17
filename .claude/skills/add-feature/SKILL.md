---
name: add-feature
description: >-
  Plan, implement, wire, and test a new vertical-slice feature in a React + Vite + TypeScript +
  Tailwind CSS + TanStack Query application. Use when adding a new user-facing capability, page,
  workflow, or domain slice to an existing React app.
argument-hint: "<feature-name> [brief-description]"
---

# Add Feature

Deliver a cohesive, strictly typed, accessible, and tested vertical-slice feature matching the host repository's conventions and `.claude/rules/*.md` guardrails.

## 1. Inspect Repository & Clarify Scope

1. Parse `$ARGUMENTS` for the kebab-case feature name and goal. Ask focused clarifying questions if acceptance criteria, API contracts, or UX trade-offs are ambiguous.
2. Read the existing repository before planning:
   - `package.json`, `tsconfig.json`, `eslint.config.*`, and `vite.config.*`.
   - Folder layout (`src/features/` vs. brownfield convention), shared HTTP/API client (`src/shared/api/`), design tokens (`src/styles/`), and test utilities (`tests/`).
3. Match the host repository's established conventions. Use `src/features/<feature-name>/` only in feature-first repos or repos without an existing convention.
4. **Requirements gate**: if acceptance criteria are still ambiguous after the user's answers, or the feature spans two or more user roles or flows, launch the read-only `product-analyst` subagent with the request and the files you read, and resolve its Blocking gaps with the user before planning. Otherwise record `product-analyst: skipped (<reason>)`.

## 2. State a Concise Plan

Before editing files, outline:
- **Files to add/modify**: Keep diffs minimal and strictly scoped to the feature.
- **State boundaries**: Server state (TanStack Query) vs. local/URL UI state.
- **UI states**: Loading (`isPending`), error (with recovery/retry), empty, populated, and mutation feedback.
- **Verification plan**: Exact targeted tests, `typecheck`, `lint`, `build`, and E2E checks to run.

**Architecture gate**: if the plan touches two or more features or layers, adds a shared abstraction, store, or dependency, or changes an API, schema, or route contract, launch the read-only `software-architect` subagent with the plan and the touched paths, and revise the plan until it has no Blocking findings. Otherwise record `software-architect: skipped (<reason>)`.

## 3. Stamp Slice Skeleton Deterministically

In feature-first repositories, generate the exact vertical-slice files with the bundled script instead of hand-creating boilerplate:

```bash
node .claude/skills/add-feature/scripts/create-slice.mjs <feature-name> [--with-hooks] [--with-lib]
```

Pass `--with-hooks` or `--with-lib` only when the feature genuinely needs non-trivial reusable hooks or pure domain helpers. Avoid creating wildcard `index.ts` barrel re-exports.

## 4. Implement, Wire & Test

1. **Implement the slice** using the path-scoped `.claude/rules/*.md` standards (architecture boundaries, strict TypeScript, Zod v4 boundaries, TanStack Query v5, React Hook Form, Tailwind CSS tokens, security, and accessibility), which are enforced deterministically by `.claude/hooks/` and ESLint.
2. **Wire into `src/app/`** (router or parent composition shell) with minimal edits; lazy-load route-level views with `React.lazy` + `Suspense` where appropriate. If new `VITE_*` client config is required, add safe placeholders to `.env.example` and validate in the env schema.
3. **Complete behavior-first tests**:
   - Expand `<Feature>View.test.tsx` (and unit tests for pure `lib/` helpers or schemas) to cover loading, empty, error, happy-path, and mutation states using accessible queries (`getByRole` / `getByLabelText`) and `userEvent`.
   - Add or update a Playwright spec in `e2e/` when the feature introduces a critical multi-step journey or route.

## 5. Verify & Report

1. Run narrow checks first: targeted Vitest spec -> `typecheck` -> `lint`.
2. Run broader checks when touching shared/routing code: full unit test suite, production `build`, and relevant Playwright E2E spec (if runnable).
3. Inspect `git status` and `git diff` to remove dead code, unused imports, or unrelated churn.
4. Report exact commands executed, observed results, and any checks that could not be run, plus the `product-analyst` and `software-architect` outcomes or their recorded skip reasons.
