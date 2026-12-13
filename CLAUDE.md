# Organic Dev AI

This repository is a reusable Claude Code guardrails kit targeting **React + Vite + TypeScript + Tailwind CSS + Vitest/Playwright**.

## How Guardrails Load

- `CLAUDE.md` and unscoped `.claude/rules/*.md` files load at the start of every session.
- Scoped `.claude/rules/*.md` files declare a `paths:` YAML frontmatter list and load automatically when working on matching files.

## Guardrail Index

| Rule File | Scope | Covers |
| --- | --- | --- |
| `.claude/rules/core-workflow.md` | Always loaded | Reading before editing, planning, minimal diffs, verification, git hygiene |
| `.claude/rules/typescript-javascript.md` | JS/TS & `tsconfig` | Strict typing, runtime validation, ESM/immutability, async & error handling |
| `.claude/rules/react-vite.md` | React, hooks, Vite | Pure render, effect discipline, state flow, accessibility, Vite env & bundles |
| `.claude/rules/tailwind-css.md` | CSS & JSX/TSX | Design tokens, static class names, `@layer` discipline, responsive & motion |
| `.claude/rules/security.md` | App code, HTML, config, deps | Client secret safety, XSS prevention, URL validation, auth storage, supply chain |
| `.claude/rules/testing.md` | Unit & E2E tests | Behavior-first assertions, accessible locators, determinism, test layering |

## Maintaining This Repository

- Keep `CLAUDE.md` concise (< 150 lines); put domain rules in `.claude/rules/`.
- Keep each `.claude/rules/*.md` file focused, imperative, and scannable (~40–100 lines).
- Always use `paths:` (never `globs:`) in YAML frontmatter for scoped rules, with quoted glob strings.
- Do not duplicate the same rule across multiple files; keep one canonical home.
