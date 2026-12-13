# Organic Dev AI

A clean, adoptable **Claude Code** guardrails kit targeting **React + Vite + TypeScript + Tailwind CSS + Vitest/Playwright**.

## Repository Layout

```text
organic-dev-ai/
├── CLAUDE.md                                # Concise session entry point & guardrail index
├── README.md                                # Adoption and customization guide
└── .claude/
    └── rules/
        ├── core-workflow.md                 # Always loaded (no paths frontmatter)
        ├── typescript-javascript.md         # Scoped to JS/TS and tsconfig files
        ├── react-vite.md                    # Scoped to React components, hooks, Vite config
        ├── tailwind-css.md                  # Scoped to CSS and JSX/TSX files
        ├── security.md                      # Scoped to app code, HTML, config, deps, env
        └── testing.md                       # Scoped to Vitest & Playwright test files
```

## How Claude Code Loads These Guardrails

1. **`CLAUDE.md`** at the repository root loads automatically at session start.
2. **Unscoped rules** (`.claude/rules/core-workflow.md`) have no `paths:` YAML frontmatter, so Claude Code loads them in every session.
3. **Path-scoped rules** declare a `paths:` YAML frontmatter array and load automatically whenever Claude Code works on matching files.

> **Important:** Claude Code matches scoped rules using the `paths:` frontmatter key (keys like `globs:` are ignored). All `paths:` patterns in this repo are directory-agnostic (`**/*.tsx`, `**/*.test.*`, etc.) so they work in both single-package repos and monorepos.

## Adopting Into a Project

1. Copy `.claude/rules/` into the root of your target repository.
2. Copy `CLAUDE.md` into the root of your target repository (or merge the Guardrail Index section into your existing `CLAUDE.md`).
3. Add project-specific commands (dev, build, lint, test) to your target repo's `CLAUDE.md`.
4. Keep personal, non-shared instructions in `CLAUDE.local.md` (gitignored).

## Customizing

- **Adjust scope:** Edit the `paths:` list in any `.claude/rules/*.md` file to narrow or widen where it triggers (for example, prefixing with `apps/web/` in a polyglot monorepo).
- **Keep rules sharp:** Aim for ~40–100 lines per rule file and < 150 lines in `CLAUDE.md` so Claude Code follows every constraint reliably.
- **Verify in Claude Code:** Open your repository in Claude Code and run `/memory` to confirm `CLAUDE.md` and `.claude/rules/*.md` are discovered.

## Roadmap

- **Milestone 1 (Current):** Core Markdown guardrails (`CLAUDE.md` + `.claude/rules/*.md`).
- **Next Milestones:** Optional `.claude/settings.json` hooks, reusable Claude Code skills, and specialized subagents.
