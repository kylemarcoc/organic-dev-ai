---
name: scaffold-react-app
description: >-
  Scaffold a production-ready React + Vite + TypeScript + Tailwind CSS v4 + TanStack Query v5 +
  Zod + Base UI application with feature-first architecture, Vitest/Playwright + axe testing, and organic-dev-ai
  guardrails. Invoke explicitly via /scaffold-react-app when creating a new React web app.
argument-hint: "<app-name> [--starter <feature>] [--with-router] [--with-motion]"
disable-model-invocation: true
---

# Scaffold React App

Create a strict, accessible, test-ready React + Vite application using the bundled deterministic generator script and `organic-dev-ai` guardrails.

## 1. Pre-Flight & Plan

1. Parse `$ARGUMENTS` for:
   - Target app directory / kebab-case name (ask if omitted).
   - Optional `--starter <feature>` slice name (default: `home`).
   - Optional `--with-router` flag for multi-page routing (`react-router` + lazy `src/app/router.tsx`).
   - Optional `--with-motion` flag for JS-driven animation (`motion` + `src/shared/ui/MotionProvider.tsx`). Use it only when the app needs layout, shared-element, gesture, or scroll-linked animation; CSS transitions cover toggled UI state.
   - Package manager preference (default `npm`; honor `pnpm` or `bun` if requested).
2. Confirm Node.js `^22.22`, `^24.15`, or `>= 26` is available (required by Vitest 5, jsdom 31, and `@axe-core/playwright`) and the target directory is empty or does not exist.
3. State a concise plan (target path, flags, package manager, verification commands) before running commands.

## 2. Generate Baseline Deterministically

Run the bundled scaffold script rather than hand-writing boilerplate configs:

```bash
node .claude/skills/scaffold-react-app/scripts/scaffold.mjs <target-dir> [--name <app-name>] [--starter <feature>] [--with-router] [--with-motion]
```

This deterministically creates:
- `package.json` (`dev`, `build`, `preview`, `typecheck`, `lint`, `test`, `test:watch`, `test:e2e`), strict `tsconfig.json`, `eslint.config.mjs` (with `@tanstack/eslint-plugin-query` enabled), `vite.config.ts`, `vitest.config.ts`, and `playwright.config.ts`.
- Feature-first layout (`src/app/`, `src/features/<starter>/`, `src/shared/`, `src/styles/index.css`), `tests/` helpers, `e2e/smoke.spec.ts` (heading smoke test + `@axe-core/playwright` WCAG 2.2 AA scan), `.env.example`, `.gitignore`, project `CLAUDE.md`, and copied `.claude/` guardrails (rules, hooks, agents, and skills, except this scaffold skill itself).
- With `--with-motion`: the `motion` dependency, `src/shared/ui/MotionProvider.tsx` (strict `LazyMotion` + `MotionConfig reducedMotion="user"`, wired in `providers.tsx`), and `src/shared/ui/motion-features.ts` (`domMax`, loaded in its own chunk).

## 3. Install Dependencies & Tailor Starter Feature

1. Install dependencies inside `<target-dir>` (`npm install`, or requested package manager).
2. Customize the starter slice (`src/features/<starter>/`) and `CLAUDE.md` only for requirements specified by the user. Follow the path-scoped `.claude/rules/*.md` standards automatically enforced by the copied hooks and ESLint config.

## 4. Verify Before Finishing

Run inside `<target-dir>` and report exact commands and outcomes:
1. `npm run typecheck`
2. `npm run lint`
3. `npm test`
4. `npm run build`
5. `npm run test:e2e` (only if Playwright browsers are installed; otherwise state explicitly that browsers are missing and note `npx playwright install`).
