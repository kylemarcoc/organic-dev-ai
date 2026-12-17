---
name: debug-and-fix
description: >-
  Reproduce, isolate, fix, and regression-test a bug, flaky test, or runtime failure in a React +
  Vite + TypeScript app, with a hard reproduction gate before any production edit and a fixed-format
  closing report. Use when the user reports broken behavior, a failing or flaky test, a console or
  build error, or a regression.
argument-hint: "<bug description, error message, or failing test>"
---

# Debug and Fix

Fix the root cause of `$ARGUMENTS`, prove it with a test that failed before the fix and passes after, and report what was verified. The rules being applied live in `.claude/rules/testing.md`, `.claude/rules/error-handling.md`, and the domain rules for the touched files; this skill owns only the procedure.

## 1. Capture the Evidence

1. Record the observed facts before forming a theory: exact error text and stack trace, the failing command, route, or test, the steps that trigger it, and the runtime and package versions involved (`package.json`, lockfile).
2. Check what changed recently near the failure (`git log -n 20 --oneline -- <paths>`, `git diff`), and note any uncommitted work so the fix does not mix with it.
3. Keep facts and hypotheses in separate lists. A hypothesis becomes a fact only once a command or test demonstrates it.

## 2. Reproduce (Hard Gate)

**Do not edit production code until this gate is cleared.**

1. Write the smallest automated reproduction that fails for the reported reason:
   - Logic, hooks, or components: a focused Vitest / React Testing Library test next to the code, using accessible queries and the shared test setup (fresh `QueryClient`, store resets, MSW handlers).
   - Cross-route or browser-only behavior: a Playwright spec, or a short script run against the dev server.
   - Build, type, or lint failures: the exact `package.json` script that fails is the reproduction.
2. Run it and confirm it fails with the reported symptom, not an unrelated setup error. Record the command and the failing output as `REPRODUCED`.
3. For flaky tests, run the test repeatedly (Vitest's per-test `{ repeats: <n> }` option or a shell loop over `npx vitest run <file>`, or Playwright `--repeat-each=<n>`) and isolate the cause: shared state between tests, real timers, unawaited promises, unmocked network, or order dependence.
4. If reproduction is genuinely impossible locally (production-only data, external outage, missing telemetry), stop and report `BLOCKED`: explain why, and propose the narrowest instrumentation or evidence that would let it be reproduced. Continue only if the user explicitly approves fixing without a reproduction.

## 3. Isolate the Root Cause

1. Trace from the symptom back to the first place an invariant breaks, across files and layers: unvalidated data at a boundary, a stale closure or missing effect cleanup, a query key missing an input, a cancelled request surfacing as an error, state duplicated across owners, or a race between async steps.
2. Confirm the hypothesis with evidence before editing: a narrower assertion in the reproduction, a type error, or a logged value from a temporary probe that you remove afterward.
3. Name the root cause as `path:line` plus the invariant it violates. A guard that hides the symptom (an extra `?.`, an empty `catch`, a retry, a `setTimeout`) is not a root cause.

## 4. Fix Minimally and Lock In the Regression Test

1. Make the smallest change that restores the invariant, following the rules for the touched files. Do not refactor unrelated code in the same change.
2. Keep the reproduction as a permanent regression test with a behavior-first name, and confirm it now passes. If the fix is in a file the test does not import, confirm the test still fails when the fix is reverted.
3. Check the blast radius: search for other callers of anything whose signature or behavior changed, and run `typecheck` to catch type fallout.

## 5. Verify

1. Run the regression test, then the nearby test files, then the project's `typecheck`, `lint`, and unit test scripts (from `package.json`). Run `build` and the relevant Playwright spec when the fix touches routing, shared code, config, or bundling.
2. If the fix touches shared code (`src/shared/`, `src/app/`), async, state, or error-handling boundaries, or two or more files, run the read-only subagents in parallel on the changed files: `test-reviewer` on the regression test and `react-reviewer` on the fix. Resolve every Blocking finding. Otherwise record `review: skipped (isolated single-file fix)`.
3. Remove temporary probes, logs, and scratch scripts, and check `git status` for stray files.

## 6. Report

End with exactly these items:

- **Verdict**: `FIXED` or `BLOCKED`.
- **Reproduction**: `REPRODUCED` with the command that failed before and passes after, or `UNREPRODUCIBLE` with the reason and the user's approval.
- **Root cause**: `path:line` and the violated invariant, in one or two sentences.
- **Fix**: the files changed and why the change restores the invariant.
- **Verification**: each command as `command — PASS | FAIL | SKIPPED (reason)`, plus subagent verdicts or the skip reason.
- **Follow-ups**: related risks noticed but deliberately not changed.
