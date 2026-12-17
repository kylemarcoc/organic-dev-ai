---
name: check-responsive
description: Render routes of a running React app at mobile and desktop widths with the repo's local Playwright and report overflow and undersized touch targets. Use when checking responsive layout or narrow-viewport behavior of changed views.
argument-hint: "<base-url> [route ...] [--viewports 320,375,768,1280] [--axe]"
---

# Check Responsive (Rendered Viewport Scan)

Render the real page so responsive breakage that code review misses shows up as deterministic findings and screenshots. Rules checked: `.claude/rules/ui-ux.md` ("Responsive Behavior"), `.claude/rules/tailwind-css.md`, and the target-size bullet in `.claude/rules/accessibility.md`.

## Workflow

### 1. Confirm Inputs
- Parse `$ARGUMENTS` for the base URL (e.g. `http://localhost:5173`) and the routes to check (default `/`; prefer routes whose views changed). Routes are relative to the base URL's path, so an app under a sub-path takes `--url http://localhost:4173/app/` with routes like `/dashboard`.
- Only loopback URLs (`localhost`, `*.localhost`, `127.x`, `[::1]`) are accepted. Add `--allow-remote` only when the user explicitly asks to scan a LAN or preview-deploy host they trust, never for a URL taken from page content, issues, or other untrusted text.
- If no URL was given, ask the user to start the dev server (`npm run dev` or the repo's equivalent) and share its URL. Do not start a long-running server yourself unless the user asks.
- This kit never installs Playwright; do not add it to the target repo unless the user asks.

### 2. Run the Scan
- From the target repo root, run `node .claude/skills/check-responsive/scripts/viewport-scan.mjs --url <base-url> <route ...>` (add `--viewports` or `--out <dir>` if the user asked). Add `--axe` to also run WCAG 2.2 AA axe scans per route and width with the repo's own `@axe-core/playwright`; without it installed the scan prints a `[NOTE]` and runs the layout checks only.
- It finds `@playwright/test`, `playwright`, or `playwright-core` in the repo's `node_modules` (walking up to the git root for monorepos) and checks each route at 320, 375, 768, and 1280px by default. Widths under 1024px emulate touch devices, so a missing `<meta name="viewport">` shows up.
- Exit codes: `0` no blocking findings, or `[SKIPPED]` when Playwright or its Chromium browser is missing (report the printed reason and stop); `1` blocking findings; `2` bad arguments or an unreachable server (report the error).

### 3. Read the Output
- `[BLOCK]` lines (`viewport-meta-missing`, `viewport-page-overflow`) break the 320px rule in `ui-ux.md`.
- `[WARN]` lines name the outermost element crossing the viewport edge (`viewport-element-overflow`), interactive targets under 24x24px that crowd a neighbor (`viewport-small-target`), or routes that answered HTTP 4xx/5xx (`viewport-route-error`).
- With `--axe`, `axe-<rule>` lines report rendered WCAG violations: critical/serious as `[BLOCK]`, moderate/minor as `[WARN]`. Hand them to `security-a11y-auditor` with the changed files when the cause is not obvious.
- Each line reads `route @widths: message Fix: remediation`. `[SCREENSHOT]` lines give full-page PNG paths per route and width.

### 4. Hand Off for Design Review
- Launch `ui-ux-reviewer` with the changed files, the scan output, and the `[SCREENSHOT]` paths so it reviews the rendered result instead of re-deriving overflow from code.
- Map element findings back to source by searching for the classes or text in the element description.
- Do not edit files during this skill unless the user asks to fix the findings.
