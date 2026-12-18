---
name: adopt-kit
description: Install or update the organic-dev-ai guardrails in an existing React + Vite + TypeScript repository in replace mode (backs up, then replaces its Claude rules, skills, agents, CLAUDE.md, and other AI-tool docs; merges settings.json). Invoke explicitly via /adopt-kit from a session opened in the kit repo.
argument-hint: "<target-repo-path> [--no-prune]"
disable-model-invocation: true
---

# Adopt Kit

Install this kit into an existing repository, or update a repository that already has it. Run it from a session opened in the organic-dev-ai kit repo; the target is another folder.

The bundled script does every file operation, so the deletes are deterministic and tested:

```bash
node .claude/skills/adopt-kit/scripts/adopt.mjs <target-dir> [--apply] [--backup <dir>] [--no-prune] [--smoke]
```

- Without `--apply` it is a dry run that writes nothing.
- With `--apply` it backs up every deleted or overwritten file to `~/.organic-dev-ai/backups/<target>-<timestamp>/` (outside the repo), then:
  - deletes the target's `.claude/rules/`, `.claude/skills/`, `.claude/agents/`, `CLAUDE.md`, `AGENTS.md`, `.cursorrules`, `.windsurfrules`, `.cursor/rules/`, and `.github/copilot-instructions.md`;
  - copies the kit's rules, agents, hooks, and skills (except `adopt-kit` and `scaffold-react-app`);
  - prunes rules for libraries the target does not depend on;
  - writes a new `CLAUDE.md` with a Project Commands section;
  - merges `.claude/settings.json` and `.gitignore`.
- It never touches `CLAUDE.local.md`, `.claude/settings.local.json`, or target hook files the kit does not ship.
- Exit codes: `0` done, `1` done with warnings, `2` refused or failed. On `2`, report the `[ERROR]` line and stop; nothing was deleted.

## 1. Pre-Flight

1. Parse `$ARGUMENTS` for the target path (ask if omitted) and `--no-prune`.
2. Read the target's `package.json`. If it is not a React project, say so and ask before continuing, because the rules and hooks assume React + Vite + TypeScript.
3. Run `git -C <target> status --short`. If the target has uncommitted changes, list them and recommend committing first, so the adoption is a reviewable diff on its own.

## 2. Dry Run and Confirmation

1. Run the script without `--apply` and show the user:
   - the `[DELETE]` lines;
   - the `[PRUNE]` lines with their reasons;
   - the `[MERGE]` lines;
   - the backup path.
2. Call out the "Not from the kit" list on its own: these are the team's own rules, skills, agents, and instruction files, plus the old `CLAUDE.md`, and they are the content the user stands to lose from the repo. Open the larger ones and summarize each in one line.
3. Stop and ask the user to confirm the deletion explicitly. Do not continue on silence or on approval of an earlier, different plan. If they want to keep a custom rule, skill, or agent, say it will be restored from the backup after the apply (step 3.3).

## 3. Apply

1. Run the script with `--apply --smoke` (plus `--no-prune` if requested). Report every `[SMOKE]` line:
   - `pre-tool-guard` must be `OK`.
   - A `post-edit-guard` `WARN` means a pre-existing Tier 1 finding in the target's code. Report it; do not fix it.
2. Open the new `<target>/CLAUDE.md` and replace the kit description paragraph under the heading with one or two sentences describing the target, taken from its `README` or `package.json` `description`. Keep the file under 150 lines and change nothing else in it.
3. Restore from the backup only the custom files the user asked to keep (step 2.3), by copying them back to their original paths. Add each restored file to the `CLAUDE.md` index tables in the same row format.
4. Read the old `CLAUDE.md` from the backup and list the project-specific facts it held (architecture notes, conventions, commands, gotchas) that the new file lacks. Do not add them yourself; the user decides.

## 4. Baseline Verification

Run the target's existing typecheck, lint, and test scripts once (names from its `package.json`; skip absent ones and say so). Record the outcomes as a baseline. Do not fix pre-existing failures: they belong to the target, not the adoption.

## 5. Report

Report in this order:

1. **Backup**: the absolute backup path.
2. **Deleted**: counts, plus the list of files that were not from the kit.
3. **Installed**: counts of added, replaced, and merged files; rules pruned, with reasons.
4. **Smoke tests**: each `[SMOKE]` result.
5. **Baseline**: each command run and its outcome.
6. **Follow-ups**: facts from the old `CLAUDE.md` to consider re-adding, and the optional tooling in the kit's `templates/` (ESLint, strict tsconfig, Playwright), which needs new devDependencies and is out of scope here.
7. **Next step**: run `/align-codebase --inventory` in the target to list its existing guardrail violations as a ranked backlog of batches.

Never commit, push, install packages, or touch the target's lockfiles or real `.env` files. Leave the changes in the target's working tree for the user to review.
