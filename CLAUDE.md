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
| `.claude/rules/react-router.md` | Router, routes, pages, `app/`, layouts & nav | React Router v8 `"react-router"` imports, `<Link>` SPA navigation, Zod params/URL state, lazy routes & 404 |
| `.claude/rules/accessibility.md` | JSX/TSX, HTML, CSS | Semantic controls, route `<title>`, keyboard/focus, dialogs/overlays, ARIA state, WCAG 2.2 AA & `axe` |
| `.claude/rules/error-handling.md` | JSX/TSX, API, hooks, bootstrap, storage & logging modules | Layered Error Boundaries, 4-state async UI, resilient `http.ts` (`204`/4xx/5xx), safe storage, object URLs, global errors & logging |
| `.claude/rules/auth.md` | Auth, router, API, stores | Logout `queryClient.clear()` & store reset, deduplicated 401 refresh, flicker-free route guards, `?redirect=` validation, CSRF & server RBAC |
| `.claude/rules/tanstack-query.md` | React, hooks, query/API modules | Server state, `queryOptions` factories, v5 signatures/`skipToken`, cancellation, invalidation |
| `.claude/rules/zustand.md` | Store & slice files | Shared client UI state, Zustand v5 curried TS & `useShallow`, atomic selectors, `persist` `partialize`, `reset()` helpers |
| `.claude/rules/react-hook-form.md` | Form components, hooks & modules | Zod resolver validation, typed defaults, v7 registration, `useFieldArray`, `useWatch`, form a11y |
| `.claude/rules/zod.md` | Schema, API, config, form, routes | Zod v4 APIs, `z.infer`/`z.input`/`z.output`, `.safeParse()`, safe coercion, discriminated unions |
| `.claude/rules/tailwind-css.md` | CSS & JSX/TSX | Tailwind v4 `@theme`/`@utility`/CSS-first setup, semantic tokens, `cn()`, static classes, logical props, layout resilience |
| `.claude/rules/ui-ux.md` | JSX/TSX | Shared-primitive reuse, visual hierarchy & restraint (no generated-UI clichés), complete interaction states, no dead controls, refetch without skeleton flashes, destructive-action safety, actionable feedback, 320px responsive behavior |
| `.claude/rules/responsive-design.md` | JSX/TSX, CSS, `index.html` | Landscape & 200% zoom, container queries & intrinsic grids, safe areas & `svh`/`dvh`, pointer-type (not width) hover gating, mobile keyboard attributes, single-mount adaptation, wide tables |
| `.claude/rules/motion-interaction.md` | JSX/TSX, CSS | Motion tokens, `transform`/`opacity` only, enter/exit & interruptible transitions, layout-stable hover, tooltip/popover/menu behavior (WCAG 1.4.13), single open-state source |
| `.claude/rules/base-ui.md` | `shared/ui`, `components/ui` wrappers | Base UI as default headless library (one per app), subpath imports, part anatomy, `render` composition, `data-open`/`data-starting-style` styling, `Dialog.Title`/`AlertDialog`, portal stacking & `CSPProvider` |
| `.claude/rules/ui-copy.md` | JSX/TSX, HTML, i18n catalogs | No made-up stats/testimonials or placeholder copy, specific (non-generic) wording, verb + object labels & descriptive links, actionable status/error/empty copy, no decorative emoji |
| `.claude/rules/security.md` | App code, HTML, config, deps | Client secret & `VITE_*` safety, XSS prevention, URL validation, token storage, CSP/SRI, supply chain |
| `.claude/rules/release-deployment.md` | `index.html`, Vite config, hosting configs, service workers, env config, CI workflows | `Cache-Control` per file type, SPA fallback with real asset/API 404s, build-time vs. runtime config, release ID, hidden source maps, rolling chunks & SW updates, rollback |
| `.claude/rules/seo.md` | `index.html`, `robots.txt`, router, routes, pages, layouts, Vite config | Indexability gate/`noindex`, static vs. runtime metadata, single `<title>`, no hash routing, soft-404s, canonical, prerender escalation |
| `.claude/rules/performance.md` | JSX/TSX, API, hooks, CSS, HTML, Vite config | Async waterfalls, bundle splitting & tree-shaking, Core Web Vitals (LCP/CLS/INP), list virtualization |
| `.claude/rules/testing.md` | Unit & E2E tests | Behavior-first assertions, accessible locators, `axe` checks, determinism & isolation (fresh `QueryClient`, store resets), no `.only`, test layering |

## Reusable Skills

| Skill File | Slash Command | Purpose |
| --- | --- | --- |
| `.claude/skills/scaffold-react-app/SKILL.md` | `/scaffold-react-app` | User-only (`disable-model-invocation: true`) React + Vite + TS + Tailwind v4 + TanStack Query v5 + Zod scaffold backed by `scripts/scaffold.mjs` |
| `.claude/skills/add-feature/SKILL.md` | `/add-feature` | Plans (with conditional `product-analyst` / `software-architect` gates), generates (`scripts/create-slice.mjs`), wires, and tests a vertical-slice feature matching host repo conventions |
| `.claude/skills/debug-and-fix/SKILL.md` | `/debug-and-fix` | Reproduce-first bug and flaky-test fixing: hard reproduction gate before production edits, root cause as `path:line` + invariant, permanent regression test, conditional reviewers, fixed-format report |
| `.claude/skills/audit-diff/SKILL.md` | `/audit-diff` | Runs `react-reviewer`, `security-a11y-auditor`, `ui-ux-reviewer`, and `test-reviewer` in parallel with local verification on git-changed files (plus the viewport scan when given an app URL) |
| `.claude/skills/check-responsive/SKILL.md` | `/check-responsive` | Renders routes at 320/375/768/1280px with the target repo's local Playwright (`scripts/viewport-scan.mjs`; skips cleanly without it), reports overflow and small targets, and hands screenshots to `ui-ux-reviewer` |
| `.claude/skills/prepare-release/SKILL.md` | `/prepare-release` | Pre-deploy GO/NO-GO gate: verification and dependency audit, release preflight (`scripts/release-preflight.mjs`: scope, high-risk surfaces, lockfiles, public source maps, release ID), cache/rewrite/config review, conditional `security-a11y-auditor`, rollback plan |
| `.claude/skills/refine-prompt/SKILL.md` | `/refine-prompt` | User-only (`disable-model-invocation: true`) rewrite of a rough request into a grounded, self-contained agent prompt (goal, context, scope, constraints, acceptance criteria, verification); never starts the task without approval |

## Specialized Subagents

| Agent File | Role | Focus |
| --- | --- | --- |
| `.claude/agents/react-reviewer.md` | `react-reviewer` | Read-only React 19 purity/effects, TanStack Query v5, Zustand v5, Router v8, and feature-architecture review |
| `.claude/agents/security-a11y-auditor.md` | `security-a11y-auditor` | Read-only frontend XSS/auth/CSRF/CSP security and WCAG 2.2 AA accessibility audit |
| `.claude/agents/ui-ux-reviewer.md` | `ui-ux-reviewer` | Read-only UI/UX design review: primitive reuse, hierarchy, interaction states, motion & overlays, destructive actions, copy, and narrow viewports |
| `.claude/agents/test-reviewer.md` | `test-reviewer` | Read-only Vitest/RTL & Playwright contract, locator, 4-state coverage, adversarial QA scenarios, MSW isolation, and flake review |
| `.claude/agents/product-analyst.md` | `product-analyst` | Read-only pre-plan requirements review: ambiguity, journeys & edge states, observable acceptance criteria, non-goals, open questions |
| `.claude/agents/software-architect.md` | `software-architect` | Read-only pre-code plan review: dependency direction & cycles, single-owner state map, contract & rollback safety, proportionality |

## Deterministic Hooks

| Hook Script | Event | Enforces |
| --- | --- | --- |
| `.claude/hooks/session-context.mjs` | `SessionStart` | Injects a workspace snapshot (package manager, scripts, stack versions, tsconfig, layout) |
| `.claude/hooks/pre-tool-guard.mjs` | `PreToolUse` | Blocks destructive git, real `.env` access, lockfile hand-edits, unapproved publishes, and catastrophic deletes in `Bash`/`PowerShell`, including wrapped, nested, variable-built, and scripted commands |
| `.claude/hooks/post-edit-guard.mjs` | `PostToolUse` | Tiered static checks (`.claude/hooks/checks/`): blocks Tier 1 violations (XSS sinks, secrets, removed/legacy APIs, layer violations), warns on Tier 2 |
| `.claude/hooks/post-edit-typecheck-lint.mjs` | `PostToolUse` | Blocks on ESLint errors and edited-file `tsc` errors; cross-file TS errors warn |
| `.claude/hooks/stop-verify.mjs` | `Stop` | Final gate: blocks on Tier 1 violations, ESLint errors, or project-wide `tsc` errors in changed files |

Full per-hook check lists and opt-out env vars are in `README.md` under "Deterministic Hooks".

Starter static-analysis, CI, E2E, formatting, pre-commit, and CSP templates for target repos live in `templates/` (`eslint.config.mjs`, `tsconfig.strict.json`, `ci.github-actions.yml`, `playwright.config.ts`, `responsive.spec.ts`, `prettierrc.json`, `lefthook.yml`, `security-headers.json`) while keeping this kit zero-dependency.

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
- `.github/workflows/ci.yml` runs `npm run validate` and `npm test` on Ubuntu and Windows for every push to `main` and every pull request.
