---
name: prepare-release
description: Pre-deploy GO/NO-GO gate for a release candidate (verification, release preflight, cache/config review, conditional security audit, rollback plan). Use before deploying a React app to production or cutting a release tag.
argument-hint: "[--range <last-release-ref>[..HEAD]] [--dist <dir>] [--url <preview-url>]"
---

# Prepare Release (GO / NO-GO Gate)

Check that a release candidate is safe to deploy, trace, and roll back. Rules checked: `.claude/rules/release-deployment.md`, `.claude/rules/security.md`, `.claude/rules/error-handling.md`, and `.claude/rules/legal-compliance.md` (dependency licenses). This skill never deploys, tags, or pushes.

## Workflow

### 1. Verify the Candidate
- From `package.json` scripts, run in order: typecheck, lint, unit tests, and the production build (step 2 scans its output). Run `test:e2e` too when it exists and the user confirms a server or preview is available.
- Run the package manager's production dependency audit (`npm audit --omit=dev`, `pnpm audit --prod`, or the yarn/bun equivalent) and note high and critical advisories.
- When a last-release ref is known, run `node .claude/skills/audit-diff/scripts/static-scan.mjs <last-release-ref>` for Tier 1/Tier 2 hook violations across the whole release.
- Record every check as `command — PASS | FAIL | SKIPPED (reason)`; keep going after a failure so the report is complete.

### 2. Run the Release Preflight
- Run `node .claude/skills/prepare-release/scripts/release-preflight.mjs [--range <ref>[..<ref>]] [--dist <dir>]`. A bare ref means `<ref>..HEAD`; without `--range` it uses the latest tag, and with no tags it inventories every tracked file and warns. It also warns on `VITE_*` keys read in code but missing from `.env.example`; each must be documented and set for the deploy target.
- It prints the branch, HEAD, range, commit and file counts, then:
  - `[BLOCK]`: more than one lockfile, or built JS/CSS that references a `sourceMappingURL` (public source maps).
  - `[WARN]`: uncommitted changes, no lockfile, `package.json` changed without a lockfile change, `.map` files left in the build output, HEAD SHA missing from the build (no release ID), or no build output.
  - High-risk surfaces: migrations, env and runtime config, hosting and CI, service worker, auth and billing, headers and routing, dependencies.
  - Whether `security-a11y-auditor` is required.
- Exit codes: `0` no blocking findings, `1` blocking findings, `2` bad arguments or a git error (report it and continue with the remaining steps).

### 2b. Scan Dependency Licenses
- Run `node .claude/skills/prepare-release/scripts/license-scan.mjs --notices <file>` against the installed production dependencies (policy: `.claude/rules/legal-compliance.md`). Pick the notices path with the user (e.g. `public/third-party-notices.txt`) so the file ships with the build.
- `[BLOCK]`: GPL, AGPL, SSPL, BUSL, non-commercial or no-derivatives Creative Commons, Commons Clause, `UNLICENSED`, a missing license, or an exception in `.claude/license-exceptions.json` with no reason.
- `[WARN]`: LGPL, MPL, EPL, CC-BY, `SEE LICENSE IN`, unrecognized ids, uninstalled dependencies, packages with no license file for the notices, and stale exceptions. Under Yarn Plug'n'Play or without `node_modules` it warns and scans nothing; record the step as `SKIPPED`.
- Never add an exception entry to clear a block; only the user can accept a license. The scan flags risk for review and is not legal advice.

### 3. Review the High-Risk Surfaces
Read the changed files of each non-empty surface and check them against `release-deployment.md`:
- **Hosting & CI / headers & routing**: `Cache-Control` per file type, an SPA fallback that leaves `/assets/*` and `/api/*` misses as real `404`s, and Vite `base` matching the router `basename` and deploy path. Check CSP changes against `templates/security-headers.json`.
- **Env & runtime config**: new keys are in `.env.example` and no stage-specific URLs are hardcoded. You cannot see host settings, so ask the user to confirm each new key exists in every deploy environment.
- **Migrations**: expand-and-contract only. A drop, rename, or type change that the previous release still reads is a NO-GO.
- **Service worker**: update prompt instead of a forced reload, and caches versioned by release.
- **Release identity**: a release ID is stamped and sent to error tracking.
- If the user gave a preview URL, check it with `curl -sI`: `/` and `/sw.js` are `no-cache`, a real hashed asset is `immutable`, `/assets/missing-<random>.js` returns `404` (not `text/html`), a deep route returns `200` HTML, and `.map` files are not served. Only request URLs the user supplied.

### 4. Run the Conditional Security Audit
- If the preflight says `security-a11y-auditor: required`, launch `security-a11y-auditor` with the release range, the triggering files, and the preflight output. Otherwise record `security-a11y-auditor: skipped (<reason from preflight>)`.
- For a full code review of a large release, suggest `/audit-diff <last-release-ref>` to the user; it is not required for this gate.

### 5. Decide
- **NO-GO** when any of these hold: a failing typecheck, lint, test, or build; a preflight or license-scan `[BLOCK]`; an unresolved Blocking finding from the auditor; a high or critical production advisory with no accepted mitigation; a destructive non-expand-and-contract migration; or no workable rollback path.
- Warnings do not block on their own; list each with the action the user must take.
- Do not fix findings during this skill unless the user asks. After a fix, rerun the affected checks and the preflight before changing the verdict.

### 6. Report
The final report must contain every section:
- **Verdict**: `GO` or `NO-GO`, with the blocking reasons.
- **Release scope**: range, commit count, migrations, env/config changes, and feature flags.
- **Gate ledger**: each check from steps 1–3 (including the license scan) with its command and `PASS`, `FAIL`, or `SKIPPED (reason)`.
- **Security audit**: the `security-a11y-auditor` outcome or its skip reason.
- **Rollback plan**: the trigger, the exact steps (previous artifact or host rollback), and whether migrations and runtime config stay compatible.
- **Post-deploy smoke checklist**: concrete live checks (release ID visible, cache headers, asset `404`, critical user journeys, error-tracking events tagged with the new release).
