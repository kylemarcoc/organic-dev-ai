# Organic Dev AI

A clean, adoptable **Claude Code** guardrails kit targeting **React + Vite + TypeScript + Tailwind CSS + Vitest/Playwright**.

## Repository Layout

```text
organic-dev-ai/
├── CLAUDE.md                                # Concise session entry point & guardrail index
├── README.md                                # Adoption and customization guide
├── package.json                             # Zero-dependency scripts (validate, test, check)
├── .github/workflows/ci.yml                 # Kit CI: npm run validate + npm test on Ubuntu and Windows
├── .claude/
│   ├── settings.json                        # Cross-platform Claude Code hook wiring (SessionStart, PreToolUse, PostToolUse, Stop)
│   ├── hooks/
│   │   ├── session-context.mjs              # SessionStart workspace stack, scripts & tsconfig snapshot hook
│   │   ├── pre-tool-guard.mjs               # PreToolUse hard-block hook (git safety, .env, lockfiles, publish/delete)
│   │   ├── post-edit-guard.mjs              # PostToolUse tiered static code guardrail hook
│   │   ├── post-edit-typecheck-lint.mjs     # PostToolUse auto-detecting local ESLint + tsc (incl. Vite solution tsconfig) hook
│   │   ├── stop-verify.mjs                  # Stop loop-safe final verification hook (changed files + ESLint + full tsc)
│   │   └── checks/
│   │       ├── tokenizer.mjs                # Shared zero-dep JS/TS tokenizer (regex/template-aware) & JSX helpers
│   │       ├── react-extended-checks.mjs    # React 19, TanStack v5, Router v8, A11y, Zod v4 & package.json checks
│   │       ├── react-modern-checks.mjs      # React 19 use()/Actions, security, a11y, layout, erasableSyntaxOnly & test checks
│   │       ├── base-ui-checks.mjs           # Base UI checks: legacy package, mixed headless libraries, hand-rolled widgets, Radix selectors
│   │       ├── ui-copy-checks.mjs           # UI copy checks: placeholder copy, emoji, stock phrases, hardcoded strings in i18n hosts
│   │       ├── color-slop-checks.mjs        # AI-slop color checks: purple gradients, gradient text, neon on near-black, glows, indigo accents
│   │       ├── prose-checks.mjs             # Prose AI-slop checks for Markdown, commit/PR text, and Claude's replies
│   │       ├── stack-hygiene-checks.mjs     # Test fetch stubs, raw dark: shades, React.FC, param casts, focus refetch, framer-motion, sockets, preloadError
│   │       └── host-versions.mjs            # Host package.json/node_modules lookup: skips target-major checks on older majors
│   ├── rules/
│   │   ├── core-workflow.md                 # Always loaded (no paths frontmatter)
│   │   ├── architecture.md                  # Scoped to feature-first app/, features/, shared/ modules
│   │   ├── typescript-javascript.md         # Scoped to JS/TS and tsconfig files
│   │   ├── react-vite.md                    # Scoped to React 19 components & hooks
│   │   ├── react-router.md                  # Scoped to router, routes, pages, app/, layouts & nav
│   │   ├── accessibility.md                 # Scoped to JSX/TSX, HTML, and CSS SPA accessibility
│   │   ├── error-handling.md                # Scoped to Error Boundaries, async UI, HTTP client, logging
│   │   ├── auth.md                          # Scoped to auth, session cache isolation, route guards, CSRF & RBAC
│   │   ├── tanstack-query.md                # Scoped to React components, hooks, query/API modules
│   │   ├── zustand.md                       # Scoped to store & slice modules
│   │   ├── react-hook-form.md               # Scoped to form components, hooks & modules
│   │   ├── zod.md                           # Scoped to schema, API, config, form, and route modules
│   │   ├── tailwind-css.md                  # Scoped to CSS and JSX/TSX files
│   │   ├── ui-ux.md                         # Scoped to JSX/TSX UI design quality (reuse, hierarchy, restraint, states, feedback)
│   │   ├── responsive-design.md             # Scoped to JSX/TSX, CSS & index.html: zoom/landscape, container queries, safe areas, pointer type, mobile keyboards
│   │   ├── motion-interaction.md            # Scoped to JSX/TSX and CSS motion, scroll effects, 3D & 3D on scroll, hover, tooltips, popovers & menus
│   │   ├── base-ui.md                       # Scoped to shared/ui & components/ui wrappers: Base UI primitives (default headless library)
│   │   ├── ui-copy.md                       # Scoped to JSX/TSX, HTML & i18n catalogs: specific, honest UI copy (no AI slop)
│   │   ├── prose-writing.md                 # Scoped to Markdown (hooks also check commits, PRs & replies): plain prose, no stock LLM phrasing
│   │   ├── i18n.md                          # Scoped to JSX/TSX, i18n catalogs & index.html: catalog keys, plurals, active-locale formatting, lang/dir
│   │   ├── security.md                      # Scoped to app code, HTML, config, deps, env
│   │   ├── legal-compliance.md              # Scoped to package.json, index.html, app code, CSS & public/: licenses, assets, trademarks, consent
│   │   ├── seo.md                           # Scoped to index.html, robots.txt, router, routes, pages, layouts
│   │   ├── release-deployment.md            # Scoped to index.html, Vite config, hosting configs, service workers, env config, CI
│   │   ├── performance.md                   # Scoped to app code, CSS, HTML, Vite config
│   │   ├── browser-support.md               # Scoped to Vite/tsconfig/CSS, package.json & Playwright: declared target, fallbacks, WebKit E2E
│   │   └── testing.md                       # Scoped to Vitest & Playwright test files
│   ├── skills/
│   │   ├── scaffold-react-app/
│   │   │   ├── SKILL.md                     # /scaffold-react-app user-only greenfield setup workflow
│   │   │   └── scripts/scaffold.mjs         # Deterministic zero-dep React + Vite project generator
│   │   ├── adopt-kit/
│   │   │   ├── SKILL.md                     # /adopt-kit user-only install/update into an existing repo
│   │   │   └── scripts/adopt.mjs            # Deterministic dry run, backup, replace & settings merge
│   │   ├── align-codebase/
│   │   │   ├── SKILL.md                     # /align-codebase ranked guardrail backlog, one batch fixed per run
│   │   │   └── scripts/inventory.mjs        # Whole-repo post-edit-guard scan grouped by rule and folder
│   │   ├── add-feature/
│   │   │   ├── SKILL.md                     # /add-feature vertical-slice feature workflow
│   │   │   └── scripts/create-slice.mjs     # Deterministic vertical-slice file generator
│   │   ├── debug-and-fix/
│   │   │   └── SKILL.md                     # /debug-and-fix reproduce-first bug & flaky-test workflow
│   │   ├── audit-diff/
│   │   │   ├── SKILL.md                     # /audit-diff parallel multi-agent pre-PR audit workflow
│   │   │   └── scripts/static-scan.mjs      # Deterministic post-edit-guard scan over a git diff
│   │   ├── check-responsive/
│   │   │   ├── SKILL.md                     # /check-responsive rendered mobile + desktop layout check
│   │   │   └── scripts/viewport-scan.mjs    # Viewport scan via the target repo's local Playwright (skips without it)
│   │   ├── prepare-release/
│   │   │   ├── SKILL.md                     # /prepare-release pre-deploy GO/NO-GO gate
│   │   │   └── scripts/
│   │   │       ├── release-preflight.mjs    # Release scope, high-risk surfaces, lockfiles, source maps & release ID
│   │   │       └── license-scan.mjs         # Offline production-dependency license scan & third-party notices
│   │   ├── upgrade-dependencies/
│   │   │   └── SKILL.md                     # /upgrade-dependencies vetted adds & one-major-at-a-time upgrades
│   │   └── refine-prompt/
│   │       └── SKILL.md                     # /refine-prompt user-only rough request -> clear agent prompt
│   └── agents/
│       ├── react-reviewer.md                # Read-only React 19, state-boundary, and architecture reviewer
│       ├── security-a11y-auditor.md         # Read-only frontend security, auth, and WCAG 2.2 AA auditor
│       ├── ui-ux-reviewer.md                # Read-only UI/UX design quality reviewer
│       ├── test-reviewer.md                 # Read-only Vitest/RTL & Playwright test quality & QA-scenario reviewer
│       ├── product-analyst.md               # Read-only pre-plan requirements & acceptance-criteria analyst
│       └── software-architect.md            # Read-only pre-code plan reviewer (boundaries, state ownership, contracts)
├── templates/
│   ├── eslint.config.mjs                    # Drop-in ESLint 10 flat config (TS strict, react-hooks, jsx-a11y-x incl. ambiguous link text, layer boundaries)
│   ├── tsconfig.strict.json                 # Strict TypeScript 6.0+ compiler baseline (ES2023 `lib`, `erasableSyntaxOnly`, `noImplicitReturns`)
│   ├── ci.github-actions.yml                # GitHub Actions CI workflow (typecheck, lint, test, build, audit, optional knip/E2E)
│   ├── playwright.config.ts                 # Playwright config with mobile-320, mobile & desktop Chromium projects
│   ├── responsive.spec.ts                   # Starter E2E spec: no horizontal overflow on main routes per project viewport
│   ├── prettierrc.json                      # Prettier baseline for consistent formatting
│   ├── lefthook.yml                         # Pre-commit & pre-push git hooks (ESLint, tsc, Prettier, tests)
│   └── security-headers.json                # Starter strict CSP & security response headers
└── scripts/
    ├── validate-rules.mjs                   # Deterministic validator for this rule kit
    └── test-guardrails.mjs                  # node:test suite for hooks and validator
```

## How Claude Code Loads These Guardrails

1. **`CLAUDE.md`** at the repository root loads automatically at session start.
2. **Unscoped rules** (`.claude/rules/core-workflow.md`) have no `paths:` YAML frontmatter, so Claude Code loads them in every session.
3. **Path-scoped rules** declare a `paths:` YAML frontmatter array and load automatically whenever Claude Code works on matching files.
4. **Reusable skills** (`.claude/skills/<name>/SKILL.md`) use progressive disclosure—Claude Code loads only their `name` and `description` at startup and pulls in full workflow instructions on demand or when invoked via `/<name>`.
5. **Specialized subagents** (`.claude/agents/*.md`) provide fresh-context, read-only reviews—pre-plan (`product-analyst`, `software-architect`) and post-implementation (`react-reviewer`, `security-a11y-auditor`, `ui-ux-reviewer`, `test-reviewer`)—without polluting the main session.
6. **Deterministic hooks** (`.claude/settings.json` + `.claude/hooks/*.mjs`) run automatically via Node.js on `SessionStart`, `PreToolUse`, `PostToolUse`, and `Stop` events—no `npm install` required in target repos.

> **Important:** Claude Code matches scoped rules using the `paths:` frontmatter key (keys like `globs:` are ignored). All `paths:` patterns in this repo are directory-agnostic (`**/*.tsx`, `**/*.test.*`, etc.) so they work in both single-package repos and monorepos.

## Deterministic Hooks

Markdown rules guide engineering judgment, while hooks enforce mechanical invariants deterministically:

- **`SessionStart` (`.claude/hooks/session-context.mjs`)** — Injects a compact workspace snapshot (package manager, available scripts, detected React stack versions, `tsconfig.json` mode, and folder layout) at session start so Claude never guesses stack versions or scripts. Set `GUARDRAIL_SKIP_SESSION_CONTEXT=1` to opt out.
- **`PreToolUse` (`.claude/hooks/pre-tool-guard.mjs`)** — Applies the same shell checks to both the `Bash` and `PowerShell` tools, after unwrapping prefixes (`sudo`, `env`, `nohup`, `xargs`, full executable paths, `\rm`), nested interpreters (`bash -c`, `pwsh -Command`/`-EncodedCommand`, `cmd /c`, `eval`, `Invoke-Expression`), `$(...)`/backtick/`<(...)` substitutions, PowerShell script blocks, and heredocs fed to a shell (over-nested commands fail closed), and following indirect execution: variables, arrays, `for`/`foreach` loop values, aliases, and function bodies (`c="git reset --hard"; $c`, `set --`/`"$@"`, `"${cmd[@]}"`, `git @args`), runtime-only command words (`$x reset --hard`, `$(echo git)`), flags only known at runtime (`git reset $MODE`, `git clean $m`) and `rm -rf $UNSET/`, quote-split and escaped words (`g""it`, `gi\t`), line continuations, `Start-Process`/`[Process]::Start`/`start`, `find -exec`/`-delete`, `npx`/`npm exec`/`dlx`, inline interpreter code (`node -e`/`-p`, `python -c`, `perl -e`, `ruby -e`, `deno eval`, `bun -e`), script files (`bash x.sh`, `./x.sh`, `source`, `pwsh -File`, `node`/`python` scripts: shell scripts are checked line by line, JS/Python scripts for process-spawn calls, including commands built from string constants, templates, and f-strings — and literal recursive deletes, following local imports and `-r`/`--import` preloads), scripts written and run in the same command (heredoc, `echo >`, `Set-Content`/`Add-Content`, `Out-File`, `tee`, copies), and `package.json` scripts (`npm`/`pnpm`/`yarn`/`bun run`, `pre`/`post` hooks, workspace selectors `-w`/`-ws`/`--filter`/`-r`/`yarn workspace(s)`, `--prefix`/`-C`/`--cwd`, and root `install`/`ci`/`add`/`pack`/`version` lifecycle scripts), and hard-blocks (`exit 2`, fail-closed on malformed JSON) destructive git commands (`reset --hard`, `push --force`/`-f`/`--force-with-lease`/`+refspec`, remote ref deletes via `push --delete`/`:refspec`/`--mirror`/`--prune`, `checkout --`/`.`/`-f`/`-B`, `switch --discard-changes`/`-f`/`-C`, worktree `restore`, `clean -f`, `branch -D`/`-f`/`-M`/`-C`, `stash drop`/`clear`, `reflog expire`/`delete`, `gc --prune=now`, `prune`, `update-ref -d`, `filter-branch`/`filter-repo`, `commit`/`push --no-verify`), reading/grepping/editing/sourcing/shell-writing/staging real `.env` files or dumping secrets via `printenv`/`env`/`Get-ChildItem env:`/`$env:SECRET` (while allowing `.env.example`, `.env.sample`, and `.env.template`), hand-editing package lockfiles (including `>`/`tee`/`sed -i`/`Set-Content`/copy-onto writes), optional guardrail self-modification (`GUARDRAIL_PROTECT_SELF=1`), unapproved `publish` commands (without `--dry-run`), and catastrophic recursive deletes (including normalized `./src`, `./.git`, `src/*`, `$HOME`/`$env:USERPROFILE`, drive roots, and PowerShell abbreviated flags). It also checks `git commit` messages and `gh pr create`/`edit` titles and bodies (`-m`, `-F` files, heredocs, `$(cat <<EOF)`, PowerShell here-strings) against `prose-writing.md`: stock LLM phrases and overused words block the command.
- **`PostToolUse` (`.claude/hooks/post-edit-guard.mjs` + `.claude/hooks/checks/*.mjs`)** — Runs tiered static checks after `Edit`, `Write`, or `MultiEdit` across `.ts`/`.tsx`/`.mts`/`.cts`/`.js`/`.jsx`/`.mjs`/`.cjs`, `.css`/`.scss`/`.sass`/`.less`, `.html`, `.env.*`, and `package.json`, plus prose checks (`prose-writing.md`) on `.md`/`.mdx`, which skip code, quoted text, and HTML comments:
  - **Tier 1 (Hard Block, `exit 2`)**: Hardcoded secrets/private keys/DB credentials (non-suppressible), `VITE_*` secret-named env vars, `vite.config.*` `envPrefix: ""`, unsafe DOM/code sinks (`dangerouslySetInnerHTML` without `DOMPurify.sanitize`, `innerHTML`, `outerHTML`, `document.write`, `eval`, `new Function`), `javascript:` URLs, `@ts-ignore`/`@ts-nocheck`, `eslint-disable` comments targeting `react-hooks/*` or `@tanstack/query/*`, `async` `useEffect`/`useLayoutEffect` callbacks, React 19 `use(fetch(...))`/`use(new Promise(...))` in render, removed React 19 `ReactDOM.render`/`hydrate`/`findDOMNode` & function-component `.defaultProps`/`.propTypes`, `React.lazy()` & `new QueryClient()` inside components, TanStack Query v4 positional array args & removed `useQuery` `onSuccess`/`onError`/`onSettled`/`keepPreviousData`, Zustand v4 2nd-arg equality functions, unwrapped object/array selectors, & `create()` inside React components, React Hook Form v6 `ref={register}` & `useFieldArray` index keys, Zod `z.any()`, `z.coerce.boolean()`, & removed `.error.errors`, the deprecated `@base-ui-components/react` package (imports and `package.json`), Playwright `waitForTimeout(...)` & focused tests (`.only`/`fit`/`fdescribe`), in JSX/HTML UI text: placeholder copy (lorem ipsum, "John Doe", "Feature 1"), emoji, stock phrases and buzzwords ("unlock the power of", "Oops", "successfully!", "seamless"), fragment slogans, stacked `!!`, em-dash chains, hardcoded social-proof counts, a bare "Something went wrong", "Welcome to <Product>" `<h1>`s, and `Submit`/`OK`/`Go` buttons and "click here"/"learn more" links, AI-slop color combinations in JSX/TSX, HTML, and CSS (indigo/violet/purple gradients into blue, pink, or cyan, gradient text, neon accents on near-black, colored glow shadows, pure `#000` with `#fff`, and indigo/violet/purple accents; each block names a replacement combination), circular runtime dependencies, and architecture import-direction violations (`src/shared` -> `features`/`app`, `src/features` -> `app`, sibling cross-feature imports, and `api/`/`lib/` -> `components/`).
  - **Tier 2 (Structured Warning, `exit 0` + `additionalContext`)**: Explicit `any`, empty `catch` blocks, non-erasable TypeScript syntax (`enum`/`namespace`/parameter properties), UTC `.toISOString().slice(0, 10)` date slicing, `process.env` and stray `console.log` in client `src/`, nested component definitions, deprecated React 19 `forwardRef`, `useFormStatus()` inside a `<form>`-rendering component, `useEffect`/`useLayoutEffect` missing dependency arrays, uncleaned listeners/timers/observers/workers/channels/object URLs, or syncing TanStack Query `data` into local state, leaked numeric `&&` renders, unstable Context `value={{ ... }}`, general `.map(...)` array-index keys, clickable `<div onClick>`/`<span onClick>`, `<img>` missing `alt`, `<a onClick>` without `href`, dead controls (`onClick={() => {}}`, bare `href="#"`), native `<button>` missing explicit `type`, internal `<a href="/...">`/`location.href` SPA breaks, legacy `react-router-dom`/v5 router imports, hash routers (`createHashRouter`/`HashRouter`), `react-helmet`/`react-helmet-async` imports, Tailwind v3 `@tailwind` directives, `h-screen`/`min-h-screen`/`w-screen`/`z-[999+]`, unprefixed fixed pixel widths over 320px (`w-[1200px]`, `min-w-[800px]`) without `max-w-*` or a nearby scroll container, fixed `grid-cols-N` (N ≥ 3) grids with no breakpoint variants, `transition-all`/`transition: all`, looping `animate-*` without a `motion-safe:`/`motion-reduce:` guard, `hover:` utilities that change border width, font weight, padding/margin, or font size, `scroll-smooth`/scroll timelines (`animation-timeline`, `scroll-behavior: smooth`) without a reduced-motion guard, `hover:rotate-x-*`/`rotate-y-*` 3D tilts without `motion-safe:` or `pointer-fine:` (Tailwind v4 hosts), WebGL/WebGPU renderers never `.dispose()`d, arbitrary glass blur (`backdrop-blur-[...]`, `[backdrop-filter:...]`), transitioned `backdrop-filter`, `outline-none` without visible focus replacement, positive `tabIndex`, `postMessage` missing `event.origin` or `"*"` targetOrigin, `window.open` missing `noopener`, unvalidated open-redirect query params, secret `process.env` in `vite.config.*`, auth tokens/secrets written to `localStorage`/`sessionStorage`, `target="_blank"` missing `noopener`, dynamic Tailwind template class fragments, CSS `!important`, `setTimeout` test sleeps, `jest.*` in Vitest files, `container.querySelector` in tests, MSW `server.listen()` missing `onUnhandledRequest`, unscoped `invalidateQueries()`, unscoped Zustand `use*Store()` calls, Zustand `persist(...)` missing `partialize`, React Hook Form unscoped `watch()`, `useForm(...)` missing `defaultValues`/`values`, inline `register` validation rules alongside a schema `resolver`, deprecated Zod v3 APIs (`.format()`/`.flatten()`, `z.nativeEnum`, chained `z.string().email()/url()/uuid()/datetime()`, `.merge()`, `z.coerce.number()`, `.passthrough()`/`z.looseObject()`), `react` in `lib/`/`*.schemas.*`, wildcard `export *` barrels, raw `fetch()` in feature components, unshaken `lodash`/icon namespace imports, render-blocking external HTML `<script src>` tags, `index.html` missing `<meta name="viewport">` or its `width=device-width`, zoom-blocking viewport meta (`user-scalable=no`/`0`, `maximum-scale` below 2), Radix `data-[state=...]` selectors in files importing Base UI, competing headless-library imports/dependencies and hand-rolled `role="dialog"`/`menu`/`listbox`/`tooltip` widgets (only when the host `package.json` lists `@base-ui/react`), legacy/incompatible dependencies in `package.json` (including `framer-motion`), `fetch` stubs or a mocked TanStack Query in tests, `dark:` utilities with raw palette shades, `React.FC`, `useParams()`/`searchParams.get()` values cast with `as string` or `!`, global `refetchOnWindowFocus: false`, `framer-motion` imports, `new WebSocket`/`new EventSource` in JSX modules, a `src/main.*` entry without a `vite:preloadError` listener, inline executable `<script>` in HTML, `index.html` `<html>` without `lang`, and hardcoded JSX text when `package.json` lists an i18n library.
  - **Version gating**: target-major checks (Zustand v4 equality args, Zod v3/v4-removed APIs, Tailwind v3 directives, TanStack Query v4 signatures, `react-router-dom` below v7) are skipped when the nearest `package.json` (or its installed `node_modules` version) shows an older major, so brownfield repos are not pushed toward APIs they lack.
  - **Output**: one line per finding, `[BLOCK|WARN][rule-id | source-rule.md] path:line: problem Fix: fix`, with project-relative paths; identical findings merge (`path:9,15`). Every blocking finding is listed; at most 8 warning groups are shown per edit and the rest collapse into one `+N more: rule-id:line, ...` line.
- **`PostToolUse` (`.claude/hooks/post-edit-typecheck-lint.mjs`)** — Auto-detects the target project's local `eslint` and `tsc` binaries (including Vite solution-style `tsconfig.json` referencing `tsconfig.app.json`/`tsconfig.node.json`, walking upward for monorepo support):
  - Hard-blocks (`exit 2`) on ESLint errors and `tsc --noEmit` errors in the edited file, while surfacing cross-file downstream TS errors mid-refactor as non-blocking warnings (`exit 0` + `additionalContext`) so multi-file edits are never deadlocked.
  - Emits non-blocking warnings for lint warnings or broken local tool configs, and skips silently when ESLint/TypeScript are not installed. Diagnostics show project-relative paths and drop ESLint's `✖ N problems` tally; non-blocking output is capped at 10 lines and blocking output at 25, each followed by `+N more lines` when truncated.
  - Set `GUARDRAIL_SKIP_LINT=1` or `GUARDRAIL_SKIP_TYPECHECK=1` to opt out in large monorepos.
- **`Stop` (`.claude/hooks/stop-verify.mjs`)** — Loop-safe (`stop_hook_active` guard) final gate across git-modified files: hard-blocks (`exit 2`) before completion if any changed file still has Tier 1 blocking violations, ESLint errors, or project-wide `tsc --noEmit` errors (across all solution-style `tsconfig` references). When nothing changed since the previous Stop (same `HEAD`, same changed/deleted files, sizes, and mtimes), it skips `tsc` and ESLint and reuses their last pass/fail results from a cache in the OS temp directory (ESLint config errors and crashes are never cached). It also blocks once when Claude's last reply (`last_assistant_message`, or the current turn in the transcript) contains a phrase or word from `prose-writing.md`; the loop guard lets the corrected reply through. Set `GUARDRAIL_NO_STOP_CACHE=1` to always re-run both tools, `GUARDRAIL_SKIP_LINT=1` or `GUARDRAIL_SKIP_TYPECHECK=1` to skip either check, `GUARDRAIL_SKIP_PROSE=1` to turn off every prose check (replies, Markdown, commit/PR text), or `GUARDRAIL_SKIP_STOP=1` to opt out entirely.
- **Inline Escape Hatch**: For legitimate non-secret exceptions, add a reason-bearing comment on the same or preceding line (`no-hardcoded-secrets` cannot be suppressed inline):
  ```ts
  // guardrail-ignore no-unsafe-dom-sink: sanitized with DOMPurify allowlist
  ```

## Reusable Skills

Project-local workflows live in `.claude/skills/<name>/SKILL.md` and pair slim prose steps with deterministic zero-dependency Node generator scripts (`scripts/*.mjs`):

- **`/scaffold-react-app <app-name> [--starter <feature>] [--with-router] [--with-motion]`** (`.claude/skills/scaffold-react-app/SKILL.md`, `disable-model-invocation: true`) — Explicit user-only workflow that runs `scripts/scaffold.mjs` to deterministically generate a feature-first (`src/features/`) React + Vite + strict TypeScript + Tailwind CSS v4 + TanStack Query v5 + Zod + Base UI app (with a styled `src/shared/ui/Dialog.tsx` wrapper, light/dark tokens, an `http.ts` with typed `ApiError`, timeouts, and `FormData` support, a non-retrying-on-4xx `QueryClient` with global error reporting, `vite:preloadError` and React root error callbacks, MSW + `vitest-axe` test setup, and Playwright mobile-320/mobile/desktop projects with axe and responsive specs) wired with `organic-dev-ai` guardrails. `--with-motion` adds `motion` with a lazy-loaded, reduced-motion-aware `src/shared/ui/MotionProvider.tsx`.
- **`/adopt-kit <target-repo-path> [--no-prune]`** (`.claude/skills/adopt-kit/SKILL.md`, `disable-model-invocation: true`) — Explicit user-only workflow, run from a session opened in this kit, that installs or updates the kit in an existing repository in replace mode via `scripts/adopt.mjs`. A dry run (the default) lists every `[DELETE]`, `[ADD]`, `[REPLACE]`, `[MERGE]`, `[PRUNE]`, and `[BACKUP]` action and flags deleted files that did not come from the kit; after explicit confirmation, `--apply`:
  - backs up every deleted or overwritten file to `~/.organic-dev-ai/backups/<target>-<timestamp>/`, outside the repo, before deleting anything;
  - replaces the target's `.claude/rules/`, `.claude/skills/`, `.claude/agents/`, and `CLAUDE.md` and deletes `AGENTS.md`, `.cursorrules`, `.windsurfrules`, `.cursor/rules/`, and `.github/copilot-instructions.md`;
  - copies the kit's rules, agents, hooks, and skills (minus `adopt-kit` and `scaffold-react-app`) and prunes rules for libraries the target does not depend on (`--no-prune` keeps them);
  - writes a `CLAUDE.md` with a Project Commands section from `package.json`;
  - merges `.claude/settings.json` (keeping target keys and hooks, adding kit hooks once) and `.gitignore`;
  - leaves `CLAUDE.local.md`, `.claude/settings.local.json`, `.claude/license-exceptions.json`, and target-only hook files untouched.

  It refuses (exit `2`, no changes) a target without `package.json`, one that overlaps the kit, a symlinked `.claude/`, invalid `settings.json`, or a backup folder inside the target. `--smoke` then runs the installed hooks against sample payloads, and the skill records the target's typecheck, lint, and test baseline. Re-running it updates an adopted repo without duplicating settings or `.gitignore` entries.
- **`/align-codebase [--inventory | --batch <id>] [--path <dir>]`** (`.claude/skills/align-codebase/SKILL.md`) — Brings an adopted repo's existing code into line with the guardrails, one reviewable batch per run. It requires a clean working tree and records a typecheck, lint, test, and build baseline, then runs `scripts/inventory.mjs`, which applies the `post-edit-guard` checks to every tracked and untracked-but-not-ignored file (no 200-file cap, `.claude/` left out) and groups findings by rule id and folder with counts, tier, and source rule (`--path` scopes it, `--json` for machine output; exit `0` no Tier 1, `1` Tier 1, `2` usage or git error). It adds library majors behind the kit's targets, proposed slice moves from `architecture.md`, and `react-reviewer`, `security-a11y-auditor`, `ui-ux-reviewer`, and `test-reviewer` findings from a sample of at most 15 files. It ranks the backlog (Tier 1, library majors, slice moves, Tier 2 one rule id per batch, reviewer-only issues) with ids, file counts, and risk, and stops for the user to pick one batch (`--inventory` stops there and writes nothing). It fixes only that batch, hands library majors to `/upgrade-dependencies`, rescans the batch's files, compares checks with the baseline, and suggests `/audit-diff`. It never commits, pushes, installs packages, or edits lockfiles.
- **`/add-feature <feature-name> [brief-description]`** (`.claude/skills/add-feature/SKILL.md`) — Inspects the host repo, stamps vertical-slice boilerplate via `scripts/create-slice.mjs`, implements and wires domain logic/tests against `.claude/rules/*.md`, and runs verification gates. It launches `product-analyst` when requirements are ambiguous or span several roles or flows, and `software-architect` when the plan crosses features or layers, adds a shared abstraction or dependency, or changes a contract; otherwise it records why each was skipped.
- **`/debug-and-fix <bug, error, or failing test>`** (`.claude/skills/debug-and-fix/SKILL.md`) — Reproduce-first fixing for bugs, flaky tests, and build or runtime errors. It records facts separately from hypotheses, requires a failing automated reproduction before any production edit (or stops as `BLOCKED` with a proposal for the evidence needed), names the root cause as `path:line` plus the violated invariant, keeps the reproduction as a permanent regression test, runs `test-reviewer` and `react-reviewer` when the fix touches shared, async, state, or error boundaries or several files, and ends with a fixed-format report (verdict, reproduction, root cause, fix, verification ledger, follow-ups).
- **`/audit-diff [base-branch | --staged] [--url <app-url>]`** (`.claude/skills/audit-diff/SKILL.md`) — Runs `scripts/static-scan.mjs` (the `post-edit-guard` checks over the diff) and, when UI changed and an app URL is given, the `/check-responsive` viewport scan, then fans out `react-reviewer`, `security-a11y-auditor`, `ui-ux-reviewer`, and `test-reviewer` in parallel against git-changed files alongside local verification commands, merging results into a single pre-PR release checklist; viewport-scan screenshots go to `ui-ux-reviewer`.
- **`/check-responsive <base-url> [route ...]`** (`.claude/skills/check-responsive/SKILL.md`) — Runs `scripts/viewport-scan.mjs` against a running dev server (loopback hosts only: `localhost`, `*.localhost`, `127.x`, `[::1]`, unless `--allow-remote` is passed) using the target repo's own Playwright (`@playwright/test`, `playwright`, or `playwright-core`, found by walking up to the git root; prints `[SKIPPED]` and exits `0` when Playwright or its Chromium browser is missing—this kit never installs it). At 320, 375, 768, and 1280px (override with `--viewports`; widths under 1024px emulate touch devices) it reports `[BLOCK]` page-level horizontal overflow or a layout viewport that ignores device width, and `[WARN]` outermost elements crossing the viewport edge (scroll/clip containers excluded) and interactive targets under 24×24px (WCAG 2.5.8 inline and spacing exceptions applied). With `--axe` and the repo's own `@axe-core/playwright`, it also reports WCAG 2.2 AA axe violations per route and width (critical/serious `[BLOCK]`, moderate/minor `[WARN]`), printing a `[NOTE]` when axe is not installed. Output matches `static-scan.mjs` (`[BLOCK]`/`[WARN]` lines, exit `0`/`1`/`2`) plus `[SCREENSHOT]` paths to full-page PNGs (`--out <dir>`, default a new OS temp directory) for `ui-ux-reviewer`.
- **`/prepare-release [--range <last-release-ref>[..HEAD]] [--dist <dir>] [--url <preview-url>]`** (`.claude/skills/prepare-release/SKILL.md`) — Pre-deploy GO/NO-GO gate. Runs the repo's typecheck, lint, tests, production build, and production dependency audit, then `scripts/release-preflight.mjs`, which inventories the release range (default: latest tag..HEAD) by high-risk surface (migrations, env/config, hosting/CI, service worker, auth/billing, headers/routing, dependencies) and reports `[BLOCK]` multiple lockfiles or built files referencing a `sourceMappingURL`, plus `[WARN]` uncommitted changes, missing or unchanged lockfiles, `VITE_*` keys read in code but missing from `.env.example`, leftover `.map` files, and a build without the HEAD SHA (exit `0`/`1`/`2`). The skill then reviews changed hosting, config, migration, and service-worker files against `.claude/rules/release-deployment.md`, optionally checks a preview URL's headers and 404s, runs `security-a11y-auditor` when auth, env, header, routing, or hosting files changed, and ends with a verdict, gate ledger, rollback plan, and post-deploy smoke checklist. It also runs `scripts/license-scan.mjs`, which walks the installed production dependency closure (npm, pnpm, Yarn node_modules linker, Bun) and reports `[BLOCK]` for GPL, AGPL, SSPL, BUSL, CC-BY-NC/ND, Commons Clause, `UNLICENSED`, missing licenses, and reason-less entries in `.claude/license-exceptions.json`, plus `[WARN]` for LGPL, MPL, EPL, CC-BY, `SEE LICENSE IN`, and unrecognized ids (`--notices <file>` writes a third-party notices file; `--json` for machine output; exit `0`/`1`/`2`). A license-scan `[BLOCK]` is a NO-GO. It never deploys, tags, or pushes.
- **`/upgrade-dependencies <package[@version] ...> | --outdated`** (`.claude/skills/upgrade-dependencies/SKILL.md`) — Adds or upgrades npm packages safely: inventories versions and package groups that move together, records baseline check results, vets new dependencies (need, maintenance, license against `legal-compliance.md`, bundle cost, install scripts, overlap), upgrades one major of one group at a time after reading the migration guide, runs official codemods, installs through the package manager so it regenerates the lockfile, then runs the static scan, typecheck, lint, tests, build, E2E, production audit, and `license-scan.mjs`, and reports a fixed-format ledger. It never hand-edits lockfiles, pushes, or publishes.
- **`/refine-prompt <rough prompt>`** (`.claude/skills/refine-prompt/SKILL.md`, `disable-model-invocation: true`) — Explicit user-only workflow that rewrites a rough request into a clear, self-contained prompt for Claude or another AI agent. It resolves vague references to real files, routes, and `package.json` scripts (read-only), sorts missing details into known, assumable, and open, asks at most three focused questions about the open ones, and returns a copy-ready prompt (goal, context, requirements, out of scope, constraints, acceptance criteria, verification, suggested workflow) with its assumptions listed. It does not edit files or start the task until the user approves.

## Specialized Subagents

Read-only agents live in `.claude/agents/*.md` and run in isolated context for unbiased verification. Hooks and ESLint own mechanical pattern checks; the four post-implementation reviewers cover only cross-file, intent, and behavior issues those checks cannot see, and report the same **Blocking** / **Warning** / **Verified Clean** format. The two pre-plan agents review requirements and plans before code exists:

- **`react-reviewer`** (`.claude/agents/react-reviewer.md`) — Audits React 19 render purity/effects, TanStack Query v5, Zustand v5, Router v8, and feature-first architecture boundaries.
- **`security-a11y-auditor`** (`.claude/agents/security-a11y-auditor.md`) — Audits XSS sinks, auth/session logout cache isolation, CSRF, CSP/SRI, and WCAG 2.2 AA semantics/keyboard/focus/ARIA.
- **`ui-ux-reviewer`** (`.claude/agents/ui-ux-reviewer.md`) — Audits UI changes against `.claude/rules/ui-ux.md`, `.claude/rules/motion-interaction.md`, `.claude/rules/ui-copy.md`, and `.claude/rules/base-ui.md` for shared-primitive reuse (Base UI wrappers by default), visual hierarchy, complete interaction states, motion and overlay behavior, destructive-action safety, specific and honest copy (no made-up stats or generic AI phrasing), and 320px responsive behavior; reviews screenshots when given their paths.
- **`test-reviewer`** (`.claude/agents/test-reviewer.md`) — Audits Vitest/RTL & Playwright suites for behavior-first contracts, accessible locators, 4-state UI coverage, untested adversarial QA scenarios (double-submit, failed/slow network, back/refresh, expired session, boundary input), MSW isolation, and flake risks.
- **`product-analyst`** (`.claude/agents/product-analyst.md`) — Before planning, grounds a feature request in the live routes, slices, and copy, then reports a readiness verdict, Blocking/Warning requirement gaps (ambiguity, conflicting rules, role boundaries, missing edge states), observable acceptance criteria, non-goals, and open questions for the user.
- **`software-architect`** (`.claude/agents/software-architect.md`, `model: inherit`) — Before coding, reviews an implementation plan for `shared -> features -> app` dependency direction and cycles, a single owner for every piece of state, Zod-validated and backward-compatible contracts, slice-by-slice rollback, and over- or under-engineering; reports a verdict, Blocking/Warning findings, an ownership map, and open trade-offs.

## Adopting Into a Project

The primary path is `/adopt-kit <target-repo-path>`, run from a Claude Code session opened in this kit. It previews the changes, backs up what it replaces, installs or updates the kit, and verifies the hooks in the target (see [Reusable Skills](#reusable-skills)). Optional tooling (steps 3–4) stays manual. To adopt by hand instead:

1. Copy `.claude/` (includes `.claude/rules/`, `.claude/skills/`, `.claude/agents/`, and deterministic `.claude/hooks/` + `.claude/settings.json`) into the root of your target repository. *(If you only want Markdown rules without hooks, copy `.claude/rules/` only.)*
2. Copy `CLAUDE.md` into the root of your target repository (or merge the Guardrail Index, Subagents, and Deterministic Hooks sections into your existing `CLAUDE.md`).
3. *(Optional, recommended for full AST + type determinism)* Copy `templates/eslint.config.mjs` (and merge/copy `templates/tsconfig.strict.json` into `tsconfig.json`) into your target project, then install the ESLint devDependencies:
   ```bash
   npm i -D eslint @eslint/js globals typescript-eslint eslint-plugin-react-hooks eslint-plugin-react-refresh eslint-plugin-jsx-a11y-x @eslint-react/eslint-plugin @tanstack/eslint-plugin-query
   ```
   Once installed, `.claude/hooks/post-edit-typecheck-lint.mjs` automatically detects and enforces them after every edit.
4. *(Optional, for responsive E2E and `/check-responsive`)* Install `@playwright/test` (`npm i -D @playwright/test && npx playwright install --with-deps chromium`), copy `templates/playwright.config.ts` to the repo root and `templates/responsive.spec.ts` to `e2e/responsive.spec.ts`, list your main routes, add a `"test:e2e": "playwright test"` script, and uncomment the `e2e` job in `templates/ci.github-actions.yml`.
5. Add project-specific commands (dev, build, lint, test) to your target repo's `CLAUDE.md`.
6. Keep personal, non-shared instructions in `CLAUDE.local.md` and personal hook overrides in `.claude/settings.local.json` (both gitignored).

## Customizing & Validating This Kit

- **Adjust scope:** Edit the `paths:` list in any `.claude/rules/*.md` file to narrow or widen where it triggers (for example, prefixing with `apps/web/` in a polyglot monorepo).
- **Keep rules sharp:** Aim for ~40–100 lines per rule file and < 150 lines in `CLAUDE.md` so Claude Code follows every constraint reliably.
- **Validate locally:** Run `npm run check` (or `node scripts/validate-rules.mjs` and `node --test scripts/test-guardrails.mjs`) to deterministically verify rule/skill/subagent frontmatter, index sync, hook wiring, and hook behavior. `.github/workflows/ci.yml` runs the same checks on Ubuntu and Windows for pushes to `main` and pull requests.
- **Verify in Claude Code:** Open your repository in Claude Code and run `/memory` to confirm `CLAUDE.md` and `.claude/rules/*.md` are discovered.

## Roadmap

- **Milestone 1 (Complete):** Core Markdown guardrails (`CLAUDE.md` + `.claude/rules/*.md`).
- **Milestone 2 (Complete):** Deterministic `.claude/settings.json` hooks (`.claude/hooks/*.mjs`) and rule-kit validator (`scripts/validate-rules.mjs`).
- **Milestone 3 (Complete):** Reusable Claude Code skills (`.claude/skills/scaffold-react-app` and `.claude/skills/add-feature`).
- **Milestone 4 (Complete):** Specialized read-only review subagents (`.claude/agents/*.md`), `Stop` verification hook, and modular React 19 / Auth / WCAG 2.2 AA checks.
