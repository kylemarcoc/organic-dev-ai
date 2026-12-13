---
name: scaffold-react-app
description: >-
  Scaffold a production-ready React + Vite + TypeScript + Tailwind CSS v4 + TanStack Query v5 +
  Zod application with feature-first architecture, Vitest/Playwright testing, and organic-dev-ai
  guardrails. Use when creating a new React web app or greenfield frontend workspace.
argument-hint: "[app-name] [--with-router]"
---

# Scaffold React App

Create a strict, accessible, test-ready React + Vite application using a feature-first layout (`src/features/`) and the `organic-dev-ai` guardrails baseline.

## 1. Pre-Flight & Plan

1. Parse `$ARGUMENTS` for:
   - Target app name / directory (if omitted, ask before creating files).
   - Whether multi-page routing (`--with-router` / `react-router`) is needed.
   - Package manager preference (default `npm`; honor `pnpm` or `bun` if requested).
2. Check that the target directory does not collide with an existing non-empty project and verify Node.js >= 20 is available.
3. State a concise scaffold plan (target directory, dependencies, folder structure, and verification commands) before running commands or writing files.

## 2. Initialize Project & Dependencies

1. Scaffold with Vite's official React + TypeScript template (non-interactive):
   ```bash
   npm create vite@latest <app-name> -- --template react-ts
   ```
2. Install runtime dependencies:
   ```bash
   npm install @tanstack/react-query zod
   ```
   - Add `react-router` only when multi-page routing is requested.
3. Install dev dependencies (Tailwind CSS v4, strict ESLint 9 flat config, TanStack Query lint plugin, Vitest + Testing Library, Playwright):
   ```bash
   npm install -D tailwindcss @tailwindcss/vite @tanstack/react-query-devtools \
     eslint @eslint/js globals typescript-eslint eslint-plugin-react-hooks \
     eslint-plugin-react-refresh eslint-plugin-jsx-a11y @tanstack/eslint-plugin-query \
     vitest jsdom @testing-library/react @testing-library/dom \
     @testing-library/user-event @testing-library/jest-dom @playwright/test
   ```

## 3. Configure Strict Tooling & Guardrails

1. **TypeScript (`tsconfig.json` / `tsconfig.app.json`)**: Enforce strict compiler flags matching `templates/tsconfig.strict.json` (`strict: true`, `noEmit: true`, `verbatimModuleSyntax: true`, `noUncheckedIndexedAccess: true`, `noImplicitOverride: true`, `noUnusedLocals: true`, `noUnusedParameters: true`) and configure the `@/*` -> `./src/*` path alias.
2. **ESLint (`eslint.config.mjs`)**: Start from `templates/eslint.config.mjs` (when available in the kit) and enable `@tanstack/eslint-plugin-query` (`...pluginQuery.configs["flat/recommended"]`).
3. **Vite (`vite.config.ts`) & Vitest (`vitest.config.ts`)**:
   - Register `@vitejs/plugin-react` and `@tailwindcss/vite`, plus the `@` alias resolving to `src`.
   - Configure Vitest with `environment: "jsdom"`, `setupFiles: ["./tests/setup.ts"]`, and `exclude` for `e2e/**`.
4. **Playwright (`playwright.config.ts`)**: Configure `testDir: "./e2e"`, `webServer` pointing to Vite dev/preview server, and trace-on-retry.
5. **Organic Dev AI Guardrails**:
   - If the source kit is present, copy `.claude/` (rules, hooks, settings, skills) and `CLAUDE.md` into the new project root.
   - Update the new project's `CLAUDE.md` with its exact scripts (`dev`, `build`, `typecheck`, `lint`, `test`, `test:e2e`) and architecture summary.
6. **Environment & Git Hygiene**:
   - Create `.env.example` documenting safe placeholder `VITE_*` keys (never secrets; never commit real `.env`).
   - Ensure `.gitignore` ignores `node_modules`, `dist`, `.env`, `.env.local`, `.env.*.local`, `coverage`, `playwright-report`, `test-results`, `CLAUDE.local.md`, and `.claude/settings.local.json`.

## 4. Create Feature-First Structure

```text
src/
├── app/
│   ├── App.tsx                  # Root layout (<header>, <main>) or router outlet
│   ├── providers.tsx            # Stable QueryClientProvider + ErrorBoundary
│   └── router.tsx               # Only when routing enabled (React.lazy + Suspense)
├── features/
│   └── <starter-feature>/       # Vertical slice: api/, components/, *.test.tsx
├── shared/
│   ├── api/http.ts              # Fetch wrapper forwarding AbortSignal & throwing Error({ cause })
│   ├── config/env.ts            # Zod schema validating import.meta.env.VITE_*
│   └── ui/ErrorFallback.tsx     # Accessible error boundary fallback
├── styles/
│   └── index.css                # `@import "tailwindcss";` + `@theme` semantic design tokens
└── main.tsx                     # StrictMode entry mounting <Providers><App /></Providers>
tests/
├── setup.ts                     # @testing-library/jest-dom + RTL cleanup
└── test-utils.tsx               # renderWithProviders() using fresh QueryClient (retry: false)
e2e/
└── smoke.spec.ts                # Accessible Playwright smoke test
```

## 5. Starter Implementation Standards

- **Design Tokens (`src/styles/index.css`)**: Use Tailwind v4 `@import "tailwindcss";` with semantic `@theme` tokens (`--color-surface`, `--color-ink`, `--color-muted`, `--color-accent`, `--color-border`). Write complete static utility classes only; preserve `focus-visible:` outlines and `motion-reduce:` guards.
- **QueryClient (`src/app/providers.tsx`)**: Initialize lazily via `useState(() => new QueryClient({ defaultOptions: { queries: { staleTime: 30_000 } } }))`—never instantiate `new QueryClient()` bare in render.
- **HTTP & Validation (`src/shared/api/http.ts`)**: Forward `signal?: AbortSignal` to `fetch`, parse JSON through a caller-supplied Zod schema, throw `new Error(..., { cause })` on non-2xx or invalid payloads, and never return `undefined`.
- **Module Hygiene**: Use `import type` for type-only imports and direct named imports instead of barrel `index.ts` re-exports.
- **Accessibility & Security**: Use native semantic landmarks and controls; validate external URLs (`https:`, `http:`, `mailto:` only); avoid unsafe DOM sinks and `any`.
- **Starter Scripts (`package.json`)**: Define `dev`, `build`, `typecheck` (`tsc --noEmit`), `lint` (`eslint .`), `test` (`vitest run`), `test:watch` (`vitest`), and `test:e2e` (`playwright test`).

## 6. Starter Tests

1. **`tests/test-utils.tsx`**: Export `createTestQueryClient()` (`defaultOptions: { queries: { retry: false } }`) and `renderWithProviders(ui)` so cache never leaks between tests.
2. **Unit/Component Test**: Add a behavior-first Vitest test for the starter view using `getByRole` / `getByText` and `userEvent` (no `setTimeout` sleeps).
3. **E2E Smoke Test (`e2e/smoke.spec.ts`)**: Verify the root heading renders and interactive navigation works using accessible locators and web-first assertions (`expect(locator).toBeVisible()`, never `waitForTimeout`).

## 7. Verify Before Finishing

Run and report exact outcomes for every check:
1. `npm run typecheck`
2. `npm run lint`
3. `npm test`
4. `npm run build`
5. `npm run test:e2e` (only if Playwright browsers are installed; otherwise state explicitly that browser binaries were not installed and provide `npx playwright install`).
