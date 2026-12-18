---
name: upgrade-dependencies
description: Add a new npm dependency or upgrade existing ones (including major versions) in a React + Vite + TypeScript app, one major at a time with migration guides, official codemods, and full verification. Use when the user asks to install, add, bump, upgrade, or migrate a package or framework version.
argument-hint: "<package[@version] ...> | --outdated"
---

# Upgrade Dependencies

Add or upgrade `$ARGUMENTS` safely. Rules applied: `.claude/rules/security.md` (supply chain), `.claude/rules/core-workflow.md` (installed-major API, verification), `.claude/rules/browser-support.md` (target), `.claude/rules/legal-compliance.md` (dependency licenses), and the domain rule of each upgraded library; this skill owns only the procedure. It never pushes, publishes, or edits lockfiles by hand.

## 1. Inventory

1. Read `package.json`, the lockfile type (`package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lock`), and the package manager the session snapshot reports; use only that manager.
2. For upgrades, list current and target versions (`npm outdated --json` or the manager's equivalent). Group packages that must move together (`react` + `react-dom` + `@types/react*`; `@tanstack/react-query` + its devtools and ESLint plugin; `vite` + `@vitejs/plugin-react` + `vitest`; `tailwindcss` + `@tailwindcss/vite`; `zod` + `@hookform/resolvers`).
3. Run the baseline checks first (typecheck, lint, test, build). Record pre-existing failures so they are not blamed on the upgrade.

## 2. Vet a New Dependency

Before adding a package, confirm and report:
- The need is real: no existing dependency, platform API, or a few lines of code already covers it (`software-architect` proportionality).
- It is maintained (recent releases, open-issue response), widely used, typed, and ESM and tree-shakable.
- Its `license` field (read it from the registry page or `npm view <pkg> license`) is on the allowlist in `.claude/rules/legal-compliance.md`. For any other license, name the package and license to the user and wait for their decision; never record an exception yourself.
- Its install footprint and bundle cost (production dependency vs. `-D`) are acceptable, and it has no `postinstall` scripts you have not reviewed.
- It does not duplicate a library the repo standardized on (a second headless UI kit, date library, or state manager).

Ask before adding a production dependency the request did not name.

## 3. Plan Each Major Step

1. Upgrade one major version of one package group at a time (v4 -> v5, then v5 -> v6), never several majors in one jump.
2. Read the official migration guide and changelog for each step, and list its breaking changes that apply to this codebase (`Grep` for the affected APIs).
3. Find the official codemod (`npx @tanstack/query-codemods`, `npx react-codemod`, `npx types-react-codemod`, `npx @tailwindcss/upgrade`) and note what it does not cover.
4. State the plan: steps, codemods, manual edits, verification. Wait for approval when it touches more than one major or more than one package group.

## 4. Execute

1. Install with the package manager (`npm install pkg@^X`, `pnpm add`, `yarn add`, `bun add`) so it regenerates the lockfile; never hand-edit a lockfile (the hooks block it).
2. Run the codemod on a clean working tree and review its diff before manual changes.
3. Fix remaining breaking changes by following the new major's API in its domain rule.
4. Update configs the release notes call out (`vite.config.*`, `tsconfig`, ESLint, Tailwind entry CSS, test setup), and `templates/`-derived configs if the repo copied them.

## 5. Verify

1. Run `node .claude/skills/audit-diff/scripts/static-scan.mjs` over the whole diff, then typecheck, lint, unit tests, production build, and E2E when configured.
2. Run the production dependency audit (`npm audit --omit=dev` or the manager's equivalent) and compare it with the baseline.
3. Run `node .claude/skills/prepare-release/scripts/license-scan.mjs` to check the licenses of the installed production closure, including new transitive packages. A `[BLOCK]` means `BLOCKED` until the user decides; report each `[WARN]` under Follow-ups.
4. Compare bundle size before and after when a runtime dependency changed (`vite build` output); flag growth above about 10%.
5. Smoke-test the changed surface in the running app (`/check-responsive` for UI libraries).

## 6. Report

```text
Verdict: DONE | PARTIAL | BLOCKED
Changes: <package> <from> -> <to> (per step)
Codemods: <tool> — <files changed>, <manual follow-ups>
Breaking changes handled: <list with path:line>
Verification: <command> — <pass/fail> (baseline vs. after)
Follow-ups: <deprecations left, next major available, risks>
```

Stop at the first failing step: report `PARTIAL` with the completed steps committed separately (only when the user asked for commits), or `BLOCKED` with the error and the migration-guide section it relates to.
