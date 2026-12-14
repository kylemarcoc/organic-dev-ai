---
name: audit-diff
description: Run a parallel pre-PR React, security/accessibility, UI/UX, and test audit over git-changed files using the read-only review subagents plus local verification checks.
argument-hint: "[base-branch | --staged] [--url <app-url>]"
---

# Audit Diff (Parallel Guardrail Review)

Orchestrates the four read-only review subagents (`react-reviewer`, `security-a11y-auditor`, `ui-ux-reviewer`, `test-reviewer`) alongside local static verification on the current diff before merging or opening a PR.

## Workflow

### 1. Collect the Changed File Scope
- Determine the diff target from `$ARGUMENTS` (a `--url <app-url>` argument is for the viewport scan in step 2, not a diff target):
  - `--staged`: inspect staged changes (`git diff --cached --name-status` and `git diff --cached`).
  - `<base-branch>` (e.g. `main`): inspect `git diff <base-branch>...HEAD --name-status` and `git diff <base-branch>...HEAD`.
  - No arguments: inspect working-tree + untracked files (`git status --short` and `git diff`).
- If no code/config/test files changed, report that cleanly and stop.

### 2. Run the Deterministic Static Scan
- Run `node .claude/skills/audit-diff/scripts/static-scan.mjs [base-branch | --staged]` with the diff target from step 1 only. It applies the `post-edit-guard` hook's Tier 1/Tier 2 checks to every changed file and prints `[BLOCK]`/`[WARN]` lines with `path:line`, rule id, and source rule.
- Exit code `1` means blocking findings; `2` means a usage or git error. Report that error and continue with the remaining steps.
- These findings are authoritative for mechanical patterns. Do not ask subagents to re-derive them.
- **Rendered viewport scan (optional)**: If user-facing UI (`*.tsx`/`*.jsx`/`*.css`/`*.html`) changed and the user supplied a running app URL (`--url` or in the request), also run `node .claude/skills/check-responsive/scripts/viewport-scan.mjs --url <url> <routes of the changed views>`. It uses the repo's local Playwright and prints `[SKIPPED]` (exit `0`) when Playwright is missing. Its `[BLOCK]`/`[WARN]` lines merge like the static scan's; keep its `[SCREENSHOT]` paths for step 3. Without a URL, skip this and note it under Verified Clean as not run.

### 3. Fan Out Read-Only Review Subagents in Parallel
Launch the applicable read-only subagents in parallel with the exact list of changed files, diff context, and the static scan output from step 2 (so they skip what it already found):
- **`react-reviewer`**: Always run when `src/` React, hook, store, query, router, or TypeScript files changed.
- **`security-a11y-auditor`**: Always run when UI (`*.tsx`/`*.jsx`/`*.html`/`*.css`), auth, API, `vite.config.*`, `.env.example`, or `package.json` files changed.
- **`ui-ux-reviewer`**: Always run when user-facing UI (`*.tsx`/`*.jsx`/`*.css`) files changed. Pass the viewport scan's `[SCREENSHOT]` paths and findings from step 2, plus any screenshot paths the user supplied.
- **`test-reviewer`**: Always run when test/E2E files changed—or when `src/` behavior changed without matching test updates (to identify missing coverage and untested QA scenarios).

### 4. Run Local Verification Checks
Inspect `package.json` and run available verification scripts without modifying files:
- Typecheck (`typecheck` or `tsc --noEmit` / `tsc -b --noEmit` for solution-style Vite configs).
- Lint (`lint` or `eslint` on changed files).
- Unit/component tests (`test`) and production build (`build`) when applicable.
- Report exact commands and pass/fail status; explicitly note any check that was unavailable or skipped.

### 5. Synthesize One Release Checklist
Every subagent reports **Blocking**, **Warning**, and **Verified Clean** sections with `path:line` — rule file — problem — fix bullets. Merge those, the static and viewport scans, and the command outputs into a single report, deduplicating findings that share a `path:line` (or route and width) and rule (scan `[BLOCK]` lines count as Blocking, `[WARN]` lines as Warnings):
- **Blocking (Must Fix Before Merge)**: Tier-1 security/XSS/auth issues, React purity/runtime bugs, failing typecheck/lint/tests, or broken test determinism.
- **Warnings & Missing Coverage (Should Address)**: Accessibility gaps, UI/UX consistency/state/copy issues, performance/layout warnings, missing 4-state, regression, or QA-scenario tests.
- **Verified Clean**: Areas and commands confirmed passing.
- Do **not** edit files during `/audit-diff` unless the user explicitly asks to fix the findings afterward.
