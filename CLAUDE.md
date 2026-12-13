# Organic Dev AI

This repository is a reusable Claude Code guardrails kit targeting **React + Vite + TypeScript + Tailwind CSS + Vitest/Playwright**.

## How Guardrails Load

- `CLAUDE.md` and unscoped `.claude/rules/*.md` files load at the start of every session.
- Scoped `.claude/rules/*.md` files declare a `paths:` YAML frontmatter list and load automatically when working on matching files.
- `.claude/skills/<name>/SKILL.md` files load on demand (or via `/<name>`) for multi-step workflows.
- `.claude/settings.json` wires deterministic Node.js hooks (`.claude/hooks/*.mjs`) that enforce mechanical safety and code rules at tool boundaries.

## Guardrail Index

| Rule File | Scope | Covers |
| --- | --- | --- |
| `.claude/rules/core-workflow.md` | Always loaded | Reading before editing, planning, minimal diffs, verification, git hygiene |
| `.claude/rules/architecture.md` | `app/`, `features/`, `shared/` | Feature-first vertical slices, `shared -> features -> app` flow, isolation, intra-slice file roles |
| `.claude/rules/typescript-javascript.md` | JS/TS & `tsconfig` | Strict typing, runtime validation, ESM/immutability, async & error handling |
| `.claude/rules/react-vite.md` | React, hooks, Vite | React 19 idioms, pure render, module-scope lazy/components, effect discipline, Vite env & bundles |
| `.claude/rules/react-router.md` | Router, routes, JSX/TSX | React Router v7 `"react-router"` imports, `<Link>` SPA navigation, Zod params/URL state, route resilience |
| `.claude/rules/accessibility.md` | JSX/TSX, HTML, CSS | Semantic controls, keyboard/focus management, dialogs/overlays, live regions, `axe` verification |
| `.claude/rules/error-handling.md` | JS/TS & JSX/TSX | Layered Error Boundaries, 4-state async UI, resilient `http.ts` client, global errors & logging |
| `.claude/rules/tanstack-query.md` | React, hooks, query/API modules | Server state, `queryOptions` factories, v5 signatures, cancellation, invalidation |
| `.claude/rules/zustand.md` | Store & slice modules | Shared client UI state, Zustand v5 curried TS & `useShallow`, atomic selectors, `persist` `partialize`, test resets |
| `.claude/rules/react-hook-form.md` | React, hooks, form/schema modules | Zod resolver validation, typed defaults, v7 registration, `useFieldArray`, `useWatch`, form a11y |
| `.claude/rules/zod.md` | Schema, API, config, form modules | Zod v4 APIs, `z.infer`/`z.input`/`z.output`, `.safeParse()`, safe coercion, discriminated unions |
| `.claude/rules/tailwind-css.md` | CSS & JSX/TSX | Tailwind v4 `@theme`/CSS-first setup, semantic tokens, `cn()` composition, static classes, focus & motion |
| `.claude/rules/security.md` | App code, HTML, config, deps | Client secret & `VITE_*` safety, XSS prevention, URL validation, auth storage, CSP/SRI, supply chain |
| `.claude/rules/performance.md` | App code, CSS, HTML, Vite config | Async waterfalls, bundle splitting & tree-shaking, Core Web Vitals (LCP/CLS/INP), rendering & virtualization |
| `.claude/rules/testing.md` | Unit & E2E tests | Behavior-first assertions, accessible locators, `axe` checks, determinism, no `.only`, test layering |

## Reusable Skills

| Skill File | Slash Command | Purpose |
| --- | --- | --- |
| `.claude/skills/scaffold-react-app/SKILL.md` | `/scaffold-react-app` | User-only (`disable-model-invocation: true`) React + Vite + TS + Tailwind v4 + TanStack Query v5 + Zod scaffold backed by `scripts/scaffold.mjs` |
| `.claude/skills/add-feature/SKILL.md` | `/add-feature` | Plans, generates (`scripts/create-slice.mjs`), wires, and tests a vertical-slice feature matching host repo conventions |

## Deterministic Hooks

| Hook Script | Event | Enforces |
| --- | --- | --- |
| `.claude/hooks/pre-tool-guard.mjs` | `PreToolUse` | Hard-blocks (`exit 2`) destructive git commands and real `.env` access |
| `.claude/hooks/post-edit-guard.mjs` | `PostToolUse` | Tiered static checks: hard-blocks XSS sinks, secrets & `VITE_*` secret env names, `@ts-ignore`, `react-hooks/*` & `@tanstack/query/*` disable comments, `async` `useEffect`, removed React 19 `ReactDOM.render`/`hydrate`/`findDOMNode`, `React.lazy()` in components, TanStack Query v4 positional args, Zustand v4 equality args, unwrapped object/array selectors, & `create()` in components, React Hook Form v6 `ref={register}` & `useFieldArray` index keys, Zod `z.any()` & `z.coerce.boolean()`, Playwright `waitForTimeout` & focused tests (`.only`/`fit`/`fdescribe`), circular runtime dependencies, and architecture import direction (`shared -> features -> app`, sibling cross-feature imports, `api/`/`lib/` -> `components/`); warns on `any`, empty `catch`, `process.env` in `src/`, `console.log` in `src/`, nested component defs, `useEffect` missing deps, legacy `react-router-dom`/v5 router imports, Tailwind v3 `@tailwind` directives, `outline-none` without visible focus, positive `tabIndex`, auth tokens in `localStorage`/`sessionStorage`, dynamic Tailwind classes, unsafe `_blank`, CSS `!important`, unscoped `invalidateQueries()`, unscoped Zustand `use*Store()`, Zustand `persist()` missing `partialize`, unscoped RHF `watch()`, `useForm` missing `defaultValues`/`values`, inline RHF rules with `resolver`, deprecated Zod v3 APIs & passthrough/loose objects, `react` in `lib/`/`*.schemas.*`, wildcard `export *` barrels, raw `fetch()` in feature components, unshaken `lodash`/icon namespace imports, and render-blocking HTML `<script src>` tags |
| `.claude/hooks/post-edit-typecheck-lint.mjs` | `PostToolUse` | Auto-detects local ESLint & `tsc --noEmit` in target repos (skips silently if uninstalled); hard-blocks (`exit 2`) on lint/type errors |

Starter static-analysis configs for target repos live in `templates/` (`eslint.config.mjs`, `tsconfig.strict.json`) while keeping this kit zero-dependency.

## Maintaining This Repository

- Keep `CLAUDE.md` concise (< 150 lines); put domain rules in `.claude/rules/`.
- Keep each `.claude/rules/*.md` file focused, imperative, and scannable (~40–100 lines).
- Keep each `.claude/skills/<name>/SKILL.md` file focused (15–250 lines) with valid YAML frontmatter (`name` matching folder, `description`).
- Always use `paths:` (never `globs:`) in YAML frontmatter for scoped rules, with quoted glob strings.
- Do not duplicate the same rule across multiple files; keep one canonical home.
- Run verification before committing changes:
  - `npm run validate` (`node scripts/validate-rules.mjs`) — validates rule & skill frontmatter, budgets, index sync, and hook config.
  - `npm test` (`node --test scripts/test-guardrails.mjs`) — runs unit and CLI tests for hooks and the validator.
  - `npm run check` — runs both validation and tests.
