# Core Engineering & AI Workflow

## Read Before Writing
- Inspect relevant source files, `package.json`, scripts, and existing patterns before planning or editing.
- Never guess module exports, prop signatures, CLI flags, or config structure—verify from the codebase or docs first.

## Plan Non-Trivial Changes
- For multi-file, architectural, or behavior-changing tasks, state a concise plan (affected files, edge cases, and verification commands) before editing.
- Ask clarifying questions when requirements or trade-offs are ambiguous rather than silently assuming.

## Keep Changes Minimal & Cohesive
- Scope edits strictly to the task. Avoid unrelated refactors, formatting churn, or speculative abstractions.
- Delete dead code and unused imports introduced or obsoleted by your change.
- Match the repository's existing naming, folder structure, and conventions unless explicitly asked to change them.

## Verify Before Claiming Done
- Run the narrowest relevant verification first (typecheck, lint, targeted tests), then broader checks (full test suite / production build) when changes cross module boundaries.
- Report exact commands run and observed outcomes. Never claim a check passed without executing it.
- If a check cannot be run (missing env, blocked tool, failing pre-existing test), state that explicitly.

## Git & Workspace Hygiene
- Never commit secrets, `.env` files, build artifacts, or unrelated working-tree changes.
- Avoid destructive git commands (`reset --hard`, `checkout --`, `push --force`, branch deletion) unless explicitly requested.
- Write concise, intent-focused commit messages explaining *why* the change was made.
