# Organic Dev AI

Reusable Claude Code guardrails kit for **React + Vite + TypeScript + Tailwind CSS + Vitest/Playwright**. Loading details, per-hook check lists, opt-out env vars, and adoption steps live in `README.md`.

## How Guardrails Load

- Every session: `CLAUDE.md` and `.claude/rules/core-workflow.md` (no `paths:`). Scoped rules load when a touched file matches their `paths:` globs.
- On demand: skills (`.claude/skills/<name>/SKILL.md`, or `/<name>`) and read-only review subagents (`.claude/agents/*.md`).
- `.claude/settings.json` wires Node hooks (`.claude/hooks/*.mjs`) on `SessionStart`, `PreToolUse`, `PostToolUse`, and `Stop`, plus `permissions.deny` rules blocking built-in file tools from real `.env` reads/edits and lockfile edits.

## Guardrail Index

| Rule File | Scope | Covers |
| --- | --- | --- |
| `.claude/rules/core-workflow.md` | Always | Read first, installed-major API, plan, minimal diffs, verify, git hygiene |
| `.claude/rules/architecture.md` | `app/`, `features/`, `shared/` | `shared -> features -> app`, slice isolation, intra-slice roles, no barrels |
| `.claude/rules/typescript-javascript.md` | JS/TS, `tsconfig` | Strict types, `erasableSyntaxOnly`, boundary validation, `Intl`/dates, cycles, async errors |
| `.claude/rules/react-vite.md` | JSX/TSX, hooks | React 19 APIs, pure render, module-scope lazy, effect cleanup, Context, Vite env, `vite:preloadError` |
| `.claude/rules/react-router.md` | Router, routes, pages, `app/`, layouts, nav | v8 `"react-router"` imports, `<Link>`, Zod params & URL state, loaders + `ensureQueryData`, lazy routes, 404 |
| `.claude/rules/accessibility.md` | JSX/TSX, HTML, CSS | Semantics, route `<title>`, keyboard/focus, dialogs, ARIA state, WCAG 2.2 AA |
| `.claude/rules/error-handling.md` | JSX/TSX, API, hooks, bootstrap, storage, logging | Error Boundaries, 4-state UI, `http.ts` (`204`/4xx/5xx), uploads, storage, root error callbacks, `QueryCache` reporting, consent |
| `.claude/rules/auth.md` | Auth, router, API, stores | Logout `queryClient.clear()`, 401 refresh dedupe, route guards, `?redirect=`, CSRF, server RBAC |
| `.claude/rules/tanstack-query.md` | JSX/TSX, hooks, query/API | Server state, `queryOptions`, v5 signatures, `skipToken`, cancellation, invalidation, WebSocket/SSE push, offline, `409` conflicts |
| `.claude/rules/zustand.md` | Stores, slices | Client UI state, v5 curried TS, atomic selectors, `useShallow`, `persist` `partialize`, `reset()` |
| `.claude/rules/react-hook-form.md` | Forms | Zod resolver, typed defaults, v7 registration, `useFieldArray`, `useWatch`, unsaved-changes guard, form a11y |
| `.claude/rules/zod.md` | Schemas, API, config, forms, routes | v4 APIs, `z.infer`/`z.input`/`z.output`, `.safeParse()`, coercion, discriminated unions |
| `.claude/rules/tailwind-css.md` | CSS, JSX/TSX | v4 CSS-first `@theme`/`@utility`, tokens, theming & dark mode, glass surfaces, blocked AI-slop color combinations, `cn()`, static classes, logical props, resilience |
| `.claude/rules/ui-ux.md` | JSX/TSX | Primitive reuse, hierarchy, restraint, states, no dead controls, refetch without flashes, destructive safety, 320px |
| `.claude/rules/responsive-design.md` | JSX/TSX, CSS, `index.html` | Landscape/zoom, container queries, safe areas, `svh`/`dvh`, pointer-type hover, mobile keyboards, single mount |
| `.claude/rules/motion-interaction.md` | JSX/TSX, CSS | Motion tokens, `transform`/`opacity`, enter/exit, scroll-driven effects, 3D/WebGL & 3D on scroll, stable hover, tooltips/menus (WCAG 1.4.13), one open state |
| `.claude/rules/base-ui.md` | `shared/ui`, `components/ui` | Base UI default, subpath imports, anatomy, `render`, `data-*` styling, `AlertDialog`, `CSPProvider` |
| `.claude/rules/i18n.md` | JSX/TSX, catalogs, `index.html` | Catalog keys, ICU plurals, active-locale `Intl`, locale in query keys, `lang`/`dir`, lazy catalogs |
| `.claude/rules/ui-copy.md` | JSX/TSX, HTML, i18n | No invented or placeholder copy, specific wording, verb + object labels, actionable status copy, no emoji |
| `.claude/rules/prose-writing.md` | Markdown (hooks also: commits, PRs, replies) | Plain words, no stock LLM phrasing, chatbot openers/closers, template structures, em-dash chains |
| `.claude/rules/security.md` | App code, HTML, config, deps | Secrets & `VITE_*`, XSS sinks, URL validation, token storage, CSP/SRI, supply chain |
| `.claude/rules/legal-compliance.md` | `package.json`, `index.html`, JS/TS, JSX/TSX, CSS, `public/`, `src/assets/` | Dependency license allowlist & `license-scan.mjs`, third-party notices, licensed and self-hosted fonts/assets, trademarks, consent (GDPR/ePrivacy, CCPA/CPRA, GPC), no drafted legal text |
| `.claude/rules/release-deployment.md` | `index.html`, Vite, hosting, SW, env config, CI | `Cache-Control`, SPA fallback & real 404s, runtime config, release ID, hidden source maps, SW updates, rollback |
| `.claude/rules/seo.md` | `index.html`, `robots.txt`, routing, Vite | Indexability/`noindex`, static vs. runtime meta, one `<title>`, no hash routing, soft-404s, canonical, prerender |
| `.claude/rules/performance.md` | JSX/TSX, API, hooks, CSS, HTML, Vite | Waterfalls, splitting & tree-shaking, LCP/CLS/INP, responsive images, virtualization |
| `.claude/rules/browser-support.md` | Vite/tsconfig/CSS, `package.json`, Playwright | Declared target, `lib` alignment, feature detection & fallbacks, WebKit E2E |
| `.claude/rules/testing.md` | Unit & E2E tests | Behavior-first, accessible locators, `axe`, MSW handlers & overrides, fresh `QueryClient`, memory router, store resets, layering |

## Reusable Skills

| Skill File | Command | Purpose |
| --- | --- | --- |
| `.claude/skills/scaffold-react-app/SKILL.md` | `/scaffold-react-app` | User-only scaffold of the full stack via `scripts/scaffold.mjs` |
| `.claude/skills/adopt-kit/SKILL.md` | `/adopt-kit` | User-only install/update of the kit into an existing repo via `scripts/adopt.mjs`: dry run, backup, replace Claude and AI-tool docs, merge settings |
| `.claude/skills/align-codebase/SKILL.md` | `/align-codebase` | Whole-repo guardrail inventory (`scripts/inventory.mjs`), ranked backlog, then one user-picked batch fixed and verified per run |
| `.claude/skills/add-feature/SKILL.md` | `/add-feature` | Plan (analyst/architect gates), stamp (`scripts/create-slice.mjs`), wire, and test a vertical slice |
| `.claude/skills/debug-and-fix/SKILL.md` | `/debug-and-fix` | Reproduce-first fix with `path:line` root cause, regression test, fixed-format report |
| `.claude/skills/audit-diff/SKILL.md` | `/audit-diff` | Parallel review subagents + static scan + local checks on changed files (+ viewport scan given an app URL) |
| `.claude/skills/check-responsive/SKILL.md` | `/check-responsive` | Overflow and small-target scan at 320/375/768/1280px with local Playwright (`scripts/viewport-scan.mjs`; skips without it; `--axe` adds WCAG scans), screenshots to `ui-ux-reviewer` |
| `.claude/skills/prepare-release/SKILL.md` | `/prepare-release` | GO/NO-GO gate: checks, `scripts/release-preflight.mjs`, `scripts/license-scan.mjs`, config review, rollback plan |
| `.claude/skills/upgrade-dependencies/SKILL.md` | `/upgrade-dependencies` | Vet new packages; upgrade one major at a time with migration guides, codemods, and full verification |
| `.claude/skills/refine-prompt/SKILL.md` | `/refine-prompt` | User-only rewrite of a rough request into an approved, self-contained agent prompt |

## Specialized Subagents

All read-only. Post-implementation reviewers report **Blocking** / **Warning** / **Verified Clean**.

| Agent File | Use |
| --- | --- |
| `.claude/agents/react-reviewer.md` | React 19 effects/purity, TanStack Query v5, Zustand v5, Router v8, architecture |
| `.claude/agents/security-a11y-auditor.md` | XSS/auth/CSRF/CSP security and WCAG 2.2 AA |
| `.claude/agents/ui-ux-reviewer.md` | Primitives, hierarchy, states, motion & overlays, destructive actions, copy, narrow viewports |
| `.claude/agents/test-reviewer.md` | Vitest/RTL & Playwright contracts, locators, 4-state and QA-scenario coverage, MSW, flakes |
| `.claude/agents/product-analyst.md` | Pre-plan requirements: ambiguity, edge states, acceptance criteria, non-goals |
| `.claude/agents/software-architect.md` | Pre-code plan: dependency direction, state ownership, contracts, rollback, proportionality |

## Deterministic Hooks

| Hook Script | Event | Enforces |
| --- | --- | --- |
| `.claude/hooks/session-context.mjs` | `SessionStart` | Workspace snapshot: package manager, scripts, stack versions, tsconfig, layout |
| `.claude/hooks/pre-tool-guard.mjs` | `PreToolUse` | Blocks destructive git, real `.env` access, lockfile edits, unapproved publishes, catastrophic deletes in `Bash`/`PowerShell` (incl. wrapped and scripted commands), and AI-slop commit/PR text |
| `.claude/hooks/post-edit-guard.mjs` | `PostToolUse` | Tiered checks (`.claude/hooks/checks/`), incl. Markdown prose: blocks Tier 1, warns Tier 2; target-major checks skip hosts on older majors |
| `.claude/hooks/post-edit-typecheck-lint.mjs` | `PostToolUse` | Blocks ESLint errors and edited-file `tsc` errors; cross-file TS errors warn |
| `.claude/hooks/stop-verify.mjs` | `Stop` | Blocks on Tier 1, ESLint errors, or project `tsc` errors in changed files, and once on AI-slop in Claude's last reply |

Starter configs for target repos (ESLint, strict tsconfig, CI, Playwright, Prettier, lefthook, CSP headers) live in `templates/`; the kit stays zero-dependency.

## Maintaining This Repository

- Keep `CLAUDE.md` < 150 lines; put domain rules in `.claude/rules/`, one canonical home per rule (cross-reference, never duplicate).
- Rules: focused, imperative, scannable, ~40–100 lines. Skills 15–250 lines, agents 10–150, with kebab-case `name:` and `description:`.
- Scoped rules use `paths:` (never `globs:`) with quoted globs.
- Before committing: `npm run check` (`npm run validate` = rules, skills, agents, index sync, templates, hook config; `npm test` = hook and validator tests). `.github/workflows/ci.yml` runs both on Ubuntu and Windows for pushes to `main` and PRs.
