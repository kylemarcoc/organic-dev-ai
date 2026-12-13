---
name: audit-diff
description: Run a parallel pre-PR React, security/accessibility, and test audit over git-changed files using the read-only review subagents plus local verification checks.
argument-hint: "[base-branch | --staged]"
---

# Audit Diff (Parallel Guardrail Review)

Orchestrates the three read-only review subagents (`react-reviewer`, `security-a11y-auditor`, `test-reviewer`) alongside local static verification on the current diff before merging or opening a PR.

## Workflow

### 1. Collect the Changed File Scope
- Determine the diff target from `$ARGUMENTS`:
  - `--staged`: inspect staged changes (`git diff --cached --name-status` and `git diff --cached`).
  - `<base-branch>` (e.g. `main`): inspect `git diff <base-branch>...HEAD --name-status` and `git diff <base-branch>...HEAD`.
  - No arguments: inspect working-tree + untracked files (`git status --short` and `git diff`).
- If no code/config/test files changed, report that cleanly and stop.

### 2. Fan Out Read-Only Review Subagents in Parallel
Launch the applicable read-only subagents in parallel with the exact list of changed files and diff context:
- **`react-reviewer`**: Always run when `src/` React, hook, store, query, router, or TypeScript files changed.
- **`security-a11y-auditor`**: Always run when UI (`*.tsx`/`*.jsx`/`*.html`/`*.css`), auth, API, `vite.config.*`, `.env.example`, or `package.json` files changed.
- **`test-reviewer`**: Always run when test/E2E files changed—or when `src/` behavior changed without matching test updates (to identify missing coverage).

### 3. Run Local Verification Checks
Inspect `package.json` and run available verification scripts without modifying files:
- Typecheck (`typecheck` or `tsc --noEmit` / `tsc -b --noEmit` for solution-style Vite configs).
- Lint (`lint` or `eslint` on changed files).
- Unit/component tests (`test`) and production build (`build`) when applicable.
- Report exact commands and pass/fail status; explicitly note any check that was unavailable or skipped.

### 4. Synthesize One Release Checklist
Merge and deduplicate all subagent and command outputs into a single report with exact `path:line` citations:
- **Blocking (Must Fix Before Merge)**: Tier-1 security/XSS/auth issues, React purity/runtime bugs, failing typecheck/lint/tests, or broken test determinism.
- **Warnings & Missing Coverage (Should Address)**: Accessibility gaps, performance/layout warnings, missing 4-state or regression tests.
- **Verified Clean**: Areas and commands confirmed passing.
- Do **not** edit files during `/audit-diff` unless the user explicitly asks to fix the findings afterward.
