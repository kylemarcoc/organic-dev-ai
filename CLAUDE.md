# Organic Dev AI

This repository is a reusable Claude Code guardrails kit targeting **React + Vite + TypeScript + Tailwind CSS + Vitest/Playwright**.

## How Guardrails Load

- `CLAUDE.md` and unscoped `.claude/rules/*.md` files load at the start of every session.
- Scoped `.claude/rules/*.md` files declare a `paths:` YAML frontmatter list and load automatically when working on matching files.
- `.claude/skills/<name>/SKILL.md` files load on demand (or via `/<name>`) for multi-step workflows.
- `.claude/agents/*.md` defines read-only specialized review subagents for fresh-context audits.
- `.claude/settings.json` wires deterministic Node.js hooks (`.claude/hooks/*.mjs`) across `SessionStart`, `PreToolUse`, `PostToolUse`, and `Stop` boundaries, plus native `permissions.deny` rules blocking built-in file tools from real `.env` reads/edits and lockfile edits.

## Guardrail Index

| Rule File | Scope | Covers |
| --- | --- | --- |
| `.claude/rules/core-workflow.md` | Always loaded | Reading before editing, planning, minimal diffs, verification, git hygiene |
| `.claude/rules/architecture.md` | `app/`, `features/`, `shared/` | Feature-first vertical slices, `shared -> features -> app` flow, isolation, intra-slice file roles, no barrels |
| `.claude/rules/typescript-javascript.md` | JS/TS & `tsconfig` | Strict typing, `erasableSyntaxOnly`, runtime validation, `Intl`/dates, circular deps & immutability, async & error handling |
| `.claude/rules/react-vite.md` | React, hooks, Vite | React 19 idioms, pure render, module-scope lazy/components, effect cleanup, Context values, Vite env & `vite:preloadError` |
| `.claude/rules/react-router.md` | Router, routes, pages, `app/`, layouts & nav | React Router v7 `"react-router"` imports, `<Link>` SPA navigation, Zod params/URL state, lazy routes & 404 |
| `.claude/rules/accessibility.md` | JSX/TSX, HTML, CSS | Semantic controls, route `<title>`, keyboard/focus, dialogs/overlays, ARIA state, WCAG 2.2 AA & `axe` |
| `.claude/rules/error-handling.md` | JSX/TSX, API, hooks, bootstrap, storage & logging modules | Layered Error Boundaries, 4-state async UI, resilient `http.ts` (`204`/4xx/5xx), safe storage, object URLs, global errors & logging |
| `.claude/rules/auth.md` | Auth, router, API, stores | Logout `queryClient.clear()` & store reset, deduplicated 401 refresh, flicker-free route guards, `?redirect=` validation, CSRF & server RBAC |
| `.claude/rules/tanstack-query.md` | React, hooks, query/API modules | Server state, `queryOptions` factories, v5 signatures/`skipToken`, cancellation, invalidation |
| `.claude/rules/zustand.md` | Store & slice files | Shared client UI state, Zustand v5 curried TS & `useShallow`, atomic selectors, `persist` `partialize`, `reset()` helpers |
| `.claude/rules/react-hook-form.md` | Form components, hooks & modules | Zod resolver validation, typed defaults, v7 registration, `useFieldArray`, `useWatch`, form a11y |
| `.claude/rules/zod.md` | Schema, API, config, form, routes | Zod v4 APIs, `z.infer`/`z.input`/`z.output`, `.safeParse()`, safe coercion, discriminated unions |
| `.claude/rules/tailwind-css.md` | CSS & JSX/TSX | Tailwind v4 `@theme`/`@utility`/CSS-first setup, semantic tokens, `cn()`, static classes, logical props, layout resilience |
| `.claude/rules/security.md` | App code, HTML, config, deps | Client secret & `VITE_*` safety, XSS prevention, URL validation, token storage, CSP/SRI, supply chain |
| `.claude/rules/performance.md` | JSX/TSX, API, hooks, CSS, HTML, Vite config | Async waterfalls, bundle splitting & tree-shaking, Core Web Vitals (LCP/CLS/INP), list virtualization |
| `.claude/rules/testing.md` | Unit & E2E tests | Behavior-first assertions, accessible locators, `axe` checks, determinism & isolation (fresh `QueryClient`, store resets), no `.only`, test layering |

## Reusable Skills

| Skill File | Slash Command | Purpose |
| --- | --- | --- |
| `.claude/skills/scaffold-react-app/SKILL.md` | `/scaffold-react-app` | User-only (`disable-model-invocation: true`) React + Vite + TS + Tailwind v4 + TanStack Query v5 + Zod scaffold backed by `scripts/scaffold.mjs` |
| `.claude/skills/add-feature/SKILL.md` | `/add-feature` | Plans, generates (`scripts/create-slice.mjs`), wires, and tests a vertical-slice feature matching host repo conventions |
| `.claude/skills/audit-diff/SKILL.md` | `/audit-diff` | Runs `react-reviewer`, `security-a11y-auditor`, and `test-reviewer` in parallel with local verification on git-changed files |

## Specialized Subagents

| Agent File | Role | Focus |
| --- | --- | --- |
| `.claude/agents/react-reviewer.md` | `react-reviewer` | Read-only React 19 purity/effects, TanStack Query v5, Zustand v5, Router v7, and feature-architecture review |
| `.claude/agents/security-a11y-auditor.md` | `security-a11y-auditor` | Read-only frontend XSS/auth/CSRF/CSP security and WCAG 2.2 AA accessibility audit |
| `.claude/agents/test-reviewer.md` | `test-reviewer` | Read-only Vitest/RTL & Playwright contract, locator, 4-state coverage, MSW isolation, and flake review |

## Deterministic Hooks

| Hook Script | Event | Enforces |
| --- | --- | --- |
| `.claude/hooks/session-context.mjs` | `SessionStart` | Injects compact workspace snapshot (package manager, scripts, detected React stack versions, tsconfig & folder layout) |
| `.claude/hooks/pre-tool-guard.mjs` | `PreToolUse` | Hard-blocks (`exit 2`) across `Bash` and `PowerShell` tools (after unwrapping `sudo`/`env`/full-path prefixes, `bash -c`/`pwsh -Command`/`cmd /c`/`eval`, `$(...)`/backtick substitutions, and shell-fed heredocs; over-nesting fails closed) destructive git commands (incl. `--force-with-lease`/`+refspec`, remote ref deletes, `checkout .`/`-f`, `switch --discard-changes`, `restore`, `stash drop`/`clear`, `--no-verify`), real `.env` reads/greps/edits/`source`/shell writes/staging/secret `printenv`, lockfile hand-edits (incl. `>`/`tee`/`sed -i`), optional self-guardrail protection (`GUARDRAIL_PROTECT_SELF=1`), unapproved package publishes, and catastrophic recursive deletes |
| `.claude/hooks/post-edit-guard.mjs` | `PostToolUse` | Tiered static checks (`.claude/hooks/checks/`): hard-blocks XSS sinks, secrets (non-suppressible) & `VITE_*` secret env names, Vite `envPrefix: ""`, `@ts-ignore`/`@ts-nocheck`, `react-hooks/*` & `@tanstack/query/*` disables, `async` `useEffect`, React 19 `use(fetch/Promise)` in render & removed APIs (`ReactDOM.render`/`hydrate`/`findDOMNode`, `.defaultProps`/`.propTypes`), `React.lazy()` & `new QueryClient()` in components, TanStack v4 positional args & `useQuery` callbacks/`keepPreviousData`, Zustand v4 equality args/unwrapped selectors/`create()` in components, RHF v6 `ref={register}` & field-array index keys, Zod `z.any()`, `z.coerce.boolean()`, & `.error.errors`, Playwright `waitForTimeout` & focused tests, circular runtime deps, and architecture layer/sibling/UI-in-data violations; warns on `any`, empty `catch`, `erasableSyntaxOnly` syntax, UTC `.toISOString().slice(0,10)`, `process.env`/`console.log` in `src/`, nested components, `forwardRef`, `useFormStatus` in `<form>` component, `useEffect` missing deps, uncleaned listeners/timers/observers/workers/channels, or query-to-state sync, leaked numeric `&&`, unstable Context `value={{ ... }}`, `.map` index keys, clickable `div`/`span`, `<img>` missing `alt`, `<a>` without `href`, `<button>` missing `type`, internal `<a href="/...">`/`location.href`, legacy router imports, Tailwind v3 `@tailwind`, `h-screen`/`w-screen`/`z-[999+]`, `outline-none` without focus, positive `tabIndex`, `postMessage`/`window.open`/open-redirect risks, auth tokens in storage, dynamic Tailwind classes, unsafe `_blank`, CSS `!important`, unscoped `invalidateQueries()`/Zustand/RHF `watch()`, Zustand `persist()` without `partialize`, RHF defaults/inline rules, deprecated Zod v3 APIs, Vitest `jest.*`/`container.querySelector`/MSW `server.listen()`, `react` in pure modules, wildcard barrels, raw `fetch()` in feature UI, unshaken `lodash`/icon namespaces, render-blocking scripts, and legacy `package.json` deps |
| `.claude/hooks/post-edit-typecheck-lint.mjs` | `PostToolUse` | Auto-detects local ESLint & `tsc --noEmit` (including Vite solution-style `tsconfig.json` -> `tsconfig.app.json`/`tsconfig.node.json`); hard-blocks (`exit 2`) on ESLint errors and edited-file TS errors while surfacing cross-file TS errors as warnings (enforced at `Stop`) |
| `.claude/hooks/stop-verify.mjs` | `Stop` | Loop-safe (`stop_hook_active`) final gate across git-modified files: hard-blocks (`exit 2`) if any modified file retains Tier 1 blocking violations, ESLint errors, or project-wide `tsc --noEmit` errors (across all solution references); skips `tsc` and reuses its last result when nothing changed since the previous Stop |

Starter static-analysis, CI, formatting, pre-commit, and CSP templates for target repos live in `templates/` (`eslint.config.mjs`, `tsconfig.strict.json`, `ci.github-actions.yml`, `prettierrc.json`, `lefthook.yml`, `security-headers.json`) while keeping this kit zero-dependency.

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
