---
name: scaffold-react-app
description: Scaffold a React + Vite + TypeScript + Tailwind CSS v4 + TanStack Query v5 + Zod + Base UI app with feature-first architecture, Vitest/Playwright + axe tests, and organic-dev-ai guardrails. Invoke explicitly via /scaffold-react-app when creating a new React web app.
argument-hint: "<app-name> [--starter <feature>] [--with-router] [--with-motion]"
disable-model-invocation: true
---

# Scaffold React App

Create a strict, accessible, test-ready React + Vite app with the bundled deterministic generator and `organic-dev-ai` guardrails.

## 1. Pre-Flight & Plan

1. Parse `$ARGUMENTS` for:
   - Target app directory / kebab-case name (ask if omitted).
   - Optional `--starter <feature>` slice name (default `home`).
   - Optional `--with-router` for multi-page routing (`react-router` + lazy `src/app/router.tsx`).
   - Optional `--with-motion` for JS-driven animation (`motion` + `src/shared/ui/MotionProvider.tsx`). Use it only when the app needs layout, shared-element, gesture, or scroll-linked animation; CSS transitions cover toggled UI state.
   - Package manager preference (default `npm`; honor `pnpm` or `bun` if requested).
2. Confirm Node.js `^22.22`, `^24.15`, or `>= 26` is available (required by Vitest 5, jsdom 31, and `@axe-core/playwright`) and the target directory is empty or absent.
3. State a concise plan (target path, flags, package manager, verification commands) before running commands.

## 2. Generate the Baseline

Run the bundled script instead of hand-writing boilerplate configs:

```bash
node .claude/skills/scaffold-react-app/scripts/scaffold.mjs <target-dir> [--name <app-name>] [--starter <feature>] [--with-router] [--with-motion]
```

It creates:
- `package.json` (`dev`, `build`, `preview`, `typecheck`, `lint`, `test`, `test:watch`, `test:e2e`), strict `tsconfig.json`, `eslint.config.mjs` (with `@tanstack/eslint-plugin-query`), `vite.config.ts`, `vitest.config.ts`, and `playwright.config.ts` (mobile-320, mobile, and desktop projects).
- Feature-first layout (`src/app/`, `src/features/<starter>/`, `src/shared/`, `src/styles/index.css`), `src/shared/api/http.ts` (typed `ApiError`, timeouts, `204`/empty bodies, `FormData`), `src/shared/lib/report-error.ts` (one reporting seam fed by React root callbacks, `QueryCache`/`MutationCache`, and `window` errors), light/dark tokens, a `vite:preloadError` handler in `src/main.tsx`, `tests/` helpers (MSW server and handlers, `vitest-axe`, `renderWithProviders`), `e2e/smoke.spec.ts` (heading smoke test + `@axe-core/playwright` WCAG 2.2 AA scan), `e2e/responsive.spec.ts`, `.env.example`, `.gitignore`, project `CLAUDE.md`, and copied `.claude/` guardrails (rules, hooks, agents, and skills, except this scaffold skill and `adopt-kit`).
- With `--with-router`: `src/app/router.tsx` (route `ErrorBoundary`, `*` 404), `src/app/routes.tsx` (lazy views with per-route `<title>`), and `src/app/RootLayout.tsx` (skip link, `<Outlet />`, `<ScrollRestoration />`).
- With `--with-motion`: the `motion` dependency, `src/shared/ui/MotionProvider.tsx` (strict `LazyMotion` + `MotionConfig reducedMotion="user"`, wired in `providers.tsx`), and `src/shared/ui/motion-features.ts` (`domMax`, in its own chunk).

## 3. Install & Tailor the Starter

1. Install dependencies inside `<target-dir>` (`npm install`, or the requested package manager).
2. Customize the starter slice (`src/features/<starter>/`) and `CLAUDE.md` only for requirements the user specified, following the path-scoped `.claude/rules/*.md` enforced by the copied hooks and ESLint config.

## 4. Verify Before Finishing

Run inside `<target-dir>` and report exact commands and outcomes:
1. `npm run typecheck`
2. `npm run lint`
3. `npm test`
4. `npm run build`
5. `npm run test:e2e` (only if Playwright browsers are installed; otherwise say they are missing and note `npx playwright install`).
