---
name: audit-diff
description: Parallel audit of git-changed files with the React, security/a11y, UI/UX, and test review subagents plus local checks. Use before opening a PR or merging.
argument-hint: "[base-branch | --staged] [--url <app-url>]"
---

# Audit Diff (Parallel Guardrail Review)

Run the four read-only review subagents (`react-reviewer`, `security-a11y-auditor`, `ui-ux-reviewer`, `test-reviewer`) plus local static verification on the current diff before merging or opening a PR.

## Workflow

### 1. Collect the Changed Files
- Pick the diff target from `$ARGUMENTS` (`--url <app-url>` is for the viewport scan in step 2, not a diff target):
  - `--staged`: `git diff --cached --name-status` and `git diff --cached`.
  - `<base-branch>` (e.g. `main`): `git diff <base-branch>...HEAD --name-status` and `git diff <base-branch>...HEAD`.
  - No arguments: working tree + untracked files (`git status --short` and `git diff`).
- If no code, config, or test files changed, report that and stop.

### 2. Run the Deterministic Static Scan
- Run `node .claude/skills/audit-diff/scripts/static-scan.mjs [base-branch | --staged]` with step 1's diff target only. It applies the `post-edit-guard` Tier 1/Tier 2 checks to every changed file and prints `[BLOCK]`/`[WARN]` lines with `path:line`, rule id, and source rule.
- Exit `1` means blocking findings; `2` means a usage or git error: report it and continue with the remaining steps.
- These findings are authoritative for mechanical patterns; do not ask subagents to re-derive them.
- **Rendered viewport scan (optional)**: if user-facing UI (`*.tsx`/`*.jsx`/`*.css`/`*.html`) changed and the user supplied a running app URL (`--url` or in the request), also run `node .claude/skills/check-responsive/scripts/viewport-scan.mjs --url <url> --axe <routes of the changed views>`. It uses the repo's local Playwright and prints `[SKIPPED]` (exit `0`) when Playwright is missing. Merge its `[BLOCK]`/`[WARN]` lines like the static scan's and keep its `[SCREENSHOT]` paths for step 3. Without a URL, skip it and note it under Verified Clean as not run.

### 3. Fan Out Read-Only Subagents in Parallel
Launch each applicable subagent in parallel with the exact changed-file list, diff context, and step 2's scan output (so they skip what it already found):
- **`react-reviewer`**: run whenever `src/` React, hook, store, query, router, or TypeScript files changed.
- **`security-a11y-auditor`**: run whenever UI (`*.tsx`/`*.jsx`/`*.html`/`*.css`), auth, API, `vite.config.*`, `.env.example`, or `package.json` files changed.
- **`ui-ux-reviewer`**: run whenever user-facing UI (`*.tsx`/`*.jsx`/`*.css`) changed. Pass the viewport scan's `[SCREENSHOT]` paths and findings, plus any screenshot paths the user supplied.
- **`test-reviewer`**: run whenever test/E2E files changed, or `src/` behavior changed without matching test updates (to find missing coverage and untested QA scenarios).

### 4. Run Local Verification
Run the available `package.json` verification scripts without modifying files:
- Typecheck (`typecheck`, or `tsc --noEmit` / `tsc -b --noEmit` for solution-style Vite configs).
- Lint (`lint`, or `eslint` on changed files).
- Unit/component tests (`test`) and production build (`build`) when applicable.
- Report exact commands and pass/fail status; note any check that was unavailable or skipped.

### 5. Synthesize One Release Checklist
Subagents report **Blocking**, **Warning**, and **Verified Clean** sections with `path:line` — rule file — problem — fix bullets. Merge those, the scans, and the command outputs into one report, deduplicating findings that share a `path:line` (or route and width) and rule; scan `[BLOCK]` lines count as Blocking and `[WARN]` lines as Warnings:
- **Blocking (Must Fix Before Merge)**: Tier-1 security/XSS/auth issues, React purity/runtime bugs, failing typecheck/lint/tests, or broken test determinism.
- **Warnings & Missing Coverage (Should Address)**: accessibility gaps, UI/UX consistency/state/copy issues, performance/layout warnings, missing 4-state, regression, or QA-scenario tests.
- **Verified Clean**: areas and commands confirmed passing.
- Do **not** edit files during `/audit-diff` unless the user explicitly asks to fix the findings afterward.
