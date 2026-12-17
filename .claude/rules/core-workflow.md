# Core Engineering & AI Workflow

## Read Before Writing
- Inspect relevant source files, `package.json`, scripts, and existing patterns before planning or editing.
- Never guess module exports, prop signatures, CLI flags, or config structure; verify in the codebase or docs.
- Follow the installed major version's API (`package.json`, session snapshot). Version-specific guidance in scoped rules targets the kit's stack (React 19, Router v8, TanStack Query v5, Zustand v5, Zod v4, Tailwind v4); on an older major, treat it as the upgrade target and upgrade only when asked (`/upgrade-dependencies`).

## Plan Non-Trivial Changes
- For multi-file, architectural, or behavior-changing tasks, state a concise plan (affected files, edge cases, verification commands) before editing.
- Ask when requirements or trade-offs are ambiguous instead of silently assuming.

## Minimal, Cohesive Changes
- Scope edits to the task: no unrelated refactors, formatting churn, or speculative abstractions.
- Delete dead code and unused imports your change introduces or obsoletes.
- Match the repo's naming, folder structure, and conventions unless asked to change them.

## Verify Before Claiming Done
- Run the narrowest checks first (typecheck, lint, targeted tests), then broader ones (full suite, production build) when changes cross module boundaries.
- Report exact commands and observed outcomes; never claim a check passed without running it.
- State explicitly when a check cannot run (missing env, blocked tool, pre-existing failure).

## Git & Workspace Hygiene
- Never commit secrets, `.env` files, build artifacts, or unrelated working-tree changes.
- Avoid destructive git commands (`reset --hard`, `checkout --`, `push --force`, branch deletion) unless explicitly requested.
- Write concise commit messages explaining *why* the change was made.
- Write commit messages, PR text, and replies in plain prose (`prose-writing.md`); hooks block its stock LLM phrases.
