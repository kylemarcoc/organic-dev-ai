# Organic Dev AI

This repository is a reusable Claude Code guardrails kit targeting **React + Vite + TypeScript + Tailwind CSS + Vitest/Playwright**.

## How Guardrails Load

- `CLAUDE.md` and unscoped `.claude/rules/*.md` files load at the start of every session.
- Scoped `.claude/rules/*.md` files declare a `paths:` YAML frontmatter list and load automatically when working on matching files.
- `.claude/skills/<name>/SKILL.md` files load on demand (or via `/<name>`) for multi-step workflows.
- `.claude/agents/*.md` defines read-only specialized review subagents for fresh-context audits.
- `.claude/settings.json` wires deterministic Node.js hooks (`.claude/hooks/*.mjs`) across `PreToolUse`, `PostToolUse`, and `Stop` boundaries.

## Guardrail Index

| Rule File | Scope | Covers |
| --- | --- | --- |
| `.claude/rules/core-workflow.md` | Always loaded | Reading before editing, planning, minimal diffs, verification, git hygiene |
| `.claude/rules/architecture.md` | `app/`, `features/`, `shared/` | Feature-first vertical slices, `shared -> features -> app` flow, isolation, intra-slice file roles |
| `.claude/rules/typescript-javascript.md` | JS/TS & `tsconfig` | Strict typing, `erasableSyntaxOnly`, runtime validation, `Intl`/dates, ESM/immutability, async & error handling |
| `.claude/rules/react-vite.md` | React, hooks, Vite | React 19 idioms, pure render, module-scope lazy/components, effect discipline, Vite env & bundles |
| `.claude/rules/react-router.md` | Router, routes, JSX/TSX | React Router v7 `"react-router"` imports, `<Link>` SPA navigation, Zod params/URL state, route resilience |
| `.claude/rules/accessibility.md` | JSX/TSX, HTML, CSS | Semantic controls, route `<title>`, keyboard/focus, dialogs/overlays, ARIA state, WCAG 2.2 AA & `axe` |
| `.claude/rules/error-handling.md` | JS/TS & JSX/TSX | Layered Error Boundaries, 4-state async UI, resilient `http.ts` (`204`/4xx/5xx), safe storage, global errors & logging |
| `.claude/rules/auth.md` | Auth, router, API, stores | Logout `queryClient.clear()` & store reset, deduplicated 401 refresh, flicker-free route guards, CSRF & server RBAC |
| `.claude/rules/tanstack-query.md` | React, hooks, query/API modules | Server state, `queryOptions` factories, v5 signatures/`skipToken`, cancellation, invalidation |
| `.claude/rules/zustand.md` | Store, slice & JSX/TSX files | Shared client UI state, Zustand v5 curried TS & `useShallow`, atomic selectors, `persist` `partialize`, test resets |
| `.claude/rules/react-hook-form.md` | React, hooks, form/schema modules | Zod resolver validation, typed defaults, v7 registration, `useFieldArray`, `useWatch`, form a11y |
| `.claude/rules/zod.md` | Schema, API, config, form, routes | Zod v4 APIs, `z.infer`/`z.input`/`z.output`, `.safeParse()`, safe coercion, discriminated unions |
| `.claude/rules/tailwind-css.md` | CSS & JSX/TSX | Tailwind v4 `@theme`/`@utility`/CSS-first setup, semantic tokens, `cn()`, static classes, logical props, focus & motion |
| `.claude/rules/security.md` | App code, HTML, config, deps | Client secret & `VITE_*` safety, XSS prevention, URL validation, auth storage, CSP/SRI, supply chain |
| `.claude/rules/performance.md` | App code, CSS, HTML, Vite config | Async waterfalls, bundle splitting & tree-shaking, Core Web Vitals (LCP/CLS/INP), rendering & virtualization |
| `.claude/rules/testing.md` | Unit & E2E tests | Behavior-first assertions, accessible locators, `axe` checks, determinism, no `.only`, test layering |

## Reusable Skills

| Skill File | Slash Command | Purpose |
| --- | --- | --- |
| `.claude/skills/scaffold-react-app/SKILL.md` | `/scaffold-react-app` | User-only (`disable-model-invocation: true`) React + Vite + TS + Tailwind v4 + TanStack Query v5 + Zod scaffold backed by `scripts/scaffold.mjs` |
| `.claude/skills/add-feature/SKILL.md` | `/add-feature` | Plans, generates (`scripts/create-slice.mjs`), wires, and tests a vertical-slice feature matching host repo conventions |

## Specialized Subagents

| Agent File | Role | Focus |
| --- | --- | --- |
| `.claude/agents/react-reviewer.md` | `react-reviewer` | Read-only React 19 purity/effects, TanStack Query v5, Zustand v5, Router v7, and feature-architecture review |
| `.claude/agents/security-a11y-auditor.md` | `security-a11y-auditor` | Read-only frontend XSS/auth/CSRF/CSP security and WCAG 2.2 AA accessibility audit |
| `.claude/agents/test-reviewer.md` | `test-reviewer` | Read-only Vitest/RTL & Playwright contract, locator, 4-state coverage, MSW isolation, and flake review |

## Deterministic Hooks

| Hook Script | Event | Enforces |
| --- | --- | --- |
| `.claude/hooks/pre-tool-guard.mjs` | `PreToolUse` | Hard-blocks (`exit 2`) destructive git commands (incl. `--no-verify`), real `.env` reads/greps/edits/staging/dumps, lockfile hand-edits, unapproved package publishes, and catastrophic recursive deletes |
| `.claude/hooks/post-edit-guard.mjs` | `PostToolUse` | Tiered static checks (backed by `.claude/hooks/checks/`): hard-blocks XSS sinks, secrets & `VITE_*` secret env names, `@ts-ignore`, `react-hooks/*` & `@tanstack/query/*` disables, `async` `useEffect`, removed React 19 APIs (`ReactDOM.render`/`hydrate`/`findDOMNode`, `.defaultProps`/`.propTypes`), `React.lazy()` & `new QueryClient()` in components, TanStack v4 positional args & `useQuery` callbacks/`keepPreviousData`, Zustand v4 equality args/unwrapped selectors/`create()` in components, RHF v6 `ref={register}` & field-array index keys, Zod `z.any()`, `z.coerce.boolean()`, & removed `.error.errors`, Playwright `waitForTimeout` & focused tests, circular runtime dependencies, and architecture layer/sibling/UI-in-data violations; warns on `any`, empty `catch`, `process.env`/`console.log` in `src/`, nested components, `forwardRef`, `useEffect` missing deps or uncleaned listeners/timers/observers, leaked numeric `&&` renders, unstable Context `value={{ ... }}`, general `.map` array-index keys, native `<button>` missing `type`, internal `<a href="/...">`/`location.href`, legacy `react-router-dom`/v5 imports, Tailwind v3 `@tailwind`, `outline-none` without focus, positive `tabIndex`, auth tokens in web storage, dynamic Tailwind classes, unsafe `_blank`, CSS `!important`, unscoped `invalidateQueries()`/Zustand/RHF `watch()`, Zustand `persist()` without `partialize`, RHF defaults/inline rules, deprecated Zod v3 APIs/`.format()`/`.flatten()`/`z.coerce.number()`, `react` in pure modules, wildcard barrels, raw `fetch()` in feature UI, unshaken `lodash`/icon namespaces, render-blocking scripts, and legacy/incompatible `package.json` deps |
| `.claude/hooks/post-edit-typecheck-lint.mjs` | `PostToolUse` | Auto-detects local ESLint & `tsc --noEmit` (skips silently if uninstalled); hard-blocks (`exit 2`) on ESLint errors and edited-file TS errors, while surfacing cross-file TS errors mid-refactor as warnings (enforced at `Stop`) |
| `.claude/hooks/stop-verify.mjs` | `Stop` | Loop-safe (`stop_hook_active`) final gate across git-modified files: hard-blocks (`exit 2`) if any modified file retains Tier 1 blocking violations or project-wide `tsc --noEmit` errors |

Starter static-analysis configs for target repos live in `templates/` (`eslint.config.mjs`, `tsconfig.strict.json`) while keeping this kit zero-dependency.

## Maintaining This Repository

- Keep `CLAUDE.md` concise (< 150 lines); put domain rules in `.claude/rules/`.
- Keep each `.claude/rules/*.md` file focused, imperative, and scannable (~40–100 lines).
- Keep each `.claude/skills/<name>/SKILL.md` (15–250 lines) and `.claude/agents/<name>.md` (10–150 lines) valid with kebab-case `name:` and `description:`.
- Always use `paths:` (never `globs:`) in YAML frontmatter for scoped rules, with quoted glob strings.
- Do not duplicate the same rule across multiple files; keep one canonical home.
- Run verification before committing changes:
  - `npm run validate` (`node scripts/validate-rules.mjs`) — validates rules, skills, subagents, index sync, templates, and hook config.
  - `npm test` (`node --test scripts/test-guardrails.mjs`) — runs unit and CLI tests for hooks and the validator.
  - `npm run check` — runs both validation and tests.
