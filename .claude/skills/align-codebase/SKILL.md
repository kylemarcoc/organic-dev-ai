---
name: align-codebase
description: Bring an existing React + Vite + TypeScript repo that already has the organic-dev-ai guardrails into line with them, one reviewable batch per run. Inventories every guardrail violation across the whole repo, ranks the backlog, fixes the one batch the user picks, and verifies it. Use after /adopt-kit, or when old violations keep surfacing in unrelated edits.
argument-hint: "[--inventory | --batch <id>] [--path <dir>]"
---

# Align Codebase

The hooks check only the files Claude edits, so an adopted repo's old violations surface one file at a time during unrelated work. This skill lists all of them, ranks them into batches, and fixes one batch per run. Rerun it until the backlog is empty.

Rules applied: `.claude/rules/core-workflow.md` (baseline, minimal diffs, verification), `.claude/rules/architecture.md` (slice moves), and the rule file each batch enforces. It hands work to `/upgrade-dependencies` (library majors), `/audit-diff` (review before commit), and `/debug-and-fix` (regressions found while fixing).

Modes from `$ARGUMENTS`:
- No mode: steps 1 to 6, wait for the user's pick, then steps 7 to 9.
- `--inventory`: steps 2 to 6 without the clean-tree gate or the baseline. It writes nothing.
- `--batch <id>`: step 1, rebuild the backlog (steps 2 and 5, plus step 3 for an `arch:` id), confirm the id is in it, then steps 7 to 9. If the id is missing, show the backlog and stop.
- `--path <dir>`: limits the inventory, the survey, and the reviewer sample to that directory.

The inventory script runs the `post-edit-guard` checks over every tracked and untracked-but-not-ignored file, with no file cap. It leaves out `.claude/`, which the kit owns and `/adopt-kit` updates:

```bash
node .claude/skills/align-codebase/scripts/inventory.mjs [--path <dir-or-file>]... [--json]
```

Exit codes: `0` no Tier 1 findings, `1` Tier 1 findings, `2` usage or git error (report stderr and stop).

## 1. Pre-Flight

1. Run `git status --porcelain`. If it prints anything, list the files and stop: ask the user to commit or stash first, because each batch must be a diff that can be reviewed on its own.
2. Read `package.json` and the package manager from the session snapshot. Run the typecheck, lint, test, and build scripts once each, and record pass or fail plus the error or failure count as the baseline. Skip absent scripts and say so.
3. If a baseline run leaves files behind (coverage, snapshots, build output that is not ignored), list them and keep them out of the batch.

## 2. Inventory

1. Run the script with `--json` (and `--path` when given). Keep the result: step 8 compares against it.
2. List library majors behind the kit's targets from `package.json`, skipping absent packages:

| Package | Target major |
| --- | --- |
| `react`, `react-dom` | 19 |
| `react-router` (`react-router-dom` moves to `react-router`) | 8 |
| `@tanstack/react-query` | 5 |
| `zustand` | 5 |
| `zod` | 4 |
| `tailwindcss` | 4 |

Each package behind its target is one `major:<package>` item with its current and target major. Checks for a newer major stay off while the host is on an older one, so the inventory under-reports for that library until the upgrade lands.

## 3. Architecture Survey

Compare the layout under `src/` (or `--path`) with `architecture.md`:
- type-grouped folders beside or instead of `src/features/` (`src/components/`, `src/hooks/`, `src/utils/`, `src/pages/`) whose files belong to one domain;
- `src/shared/` files that import a feature or `src/app/`, and sibling features that import each other;
- `index.ts` barrels that re-export with `export *`.

List each proposed move as its own item: `arch:<slice>` moves one domain's files into `src/features/<slice>/` (or into `src/shared/` when two or more features use them), and `arch:barrels-<folder>` replaces one folder's barrel with direct imports. Give each item its file list and the number of import sites to rewrite (`Grep` for the moved paths). `architecture.md` says to keep an established layout unless asked to migrate: present these items as proposals, and treat the user's pick as that request. If the layout already matches, record "no moves".

## 4. Reviewer Sample

Pick at most 15 files:
- the 5 files with the most inventory findings;
- the entry (`src/main.*`) and the app root (`App.*`);
- the router (the file that calls `createBrowserRouter` or renders `<Routes>`);
- one representative feature: the slice with the most files, with its components, hooks, `api/`, and tests.

Launch `react-reviewer`, `security-a11y-auditor`, `ui-ux-reviewer` (`.tsx` files only), and `test-reviewer` (the sample's test files) in parallel. Tell each one that it is auditing existing code, give it the file list, and ask for Blocking and Warning findings with `path:line` that the hooks cannot detect. Never send the whole repo.

Drop findings that repeat an inventory finding. Record the rest as `review:<agent>:<path>` items, one per agent and file.

## 5. Rank the Backlog

Order the groups like this:
1. `t1:<rule-id>`: Tier 1 rules, `security.md` and `auth.md` first.
2. `major:<package>`: one per library, delegated to `/upgrade-dependencies`.
3. `arch:<slice>`: one slice or barrel folder per batch.
4. `t2:<rule-id>`: Tier 2 rules, one rule id per batch.
5. `review:<agent>:<path>`: reviewer-only issues.

Split a `t1:` or `t2:` batch over 20 files by the inventory's folders: `t2:<rule-id>@<folder>`. Within a group, put lower risk first, then the batch that resolves more findings per file.

Risk levels:
- **low**: the fix cannot change runtime behavior (types, comments, import style, attributes without runtime effect);
- **medium**: the fix changes runtime behavior inside the batch's files, and tests cover them;
- **high**: the fix touches auth, security, data fetching, routing, or cross-feature state, or the files have no tests. A `major:` or `arch:` item is at least medium.

Tier 1 goes first because the edit hooks block any edit that leaves a Tier 1 finding, an ESLint error, or a `tsc` error in the edited file, including ones that predate the batch. Mark a later batch whose files still hold another rule's Tier 1 findings as `after t1:<rule-id>`.

The ids come from the inventory, so `--batch <id>` finds the same batch in a later session. A `review:` id needs its one agent rerun on its one file.

## 6. Choose

Show the backlog and stop:

```text
Backlog: <n> batches (<t1> Tier 1, <t2> Tier 2 findings in <files> files)
#  id                          files  findings  risk    rule file          notes
1  t1:no-unsafe-dom-sink       2      3         high    security.md
2  major:zod                   -      -         medium  zod.md             -> /upgrade-dependencies
3  t2:no-explicit-any@src/lib  6      11        low     typescript-javascript.md  after t1:...
Suggested next: <id> (<reason>)
```

The user picks exactly one batch. Never pick for them and never start a second batch in the same run; if they name several, ask which goes first. `--inventory` ends here.

## 7. Fix the Batch

1. Edit only the batch's files. An `arch:` batch includes its import sites. If a fix needs a change outside the batch, stop and say what and why instead of widening it.
2. `t1:` and `t2:` batches: fix each finding the way its rule file and the inventory's `Fix:` line say. Keep the diff to the findings: no reformatting, renames, or fixes for other rules.
3. A finding that is intentional keeps its code. Add `guardrail-ignore <rule-id>: <reason>` in a comment on the same or the preceding line (`//` in JS/TS, `/* */` in CSS, `<!-- -->` in HTML and Markdown) with a reason a reviewer can check, and list it in the report. `no-hardcoded-secrets` cannot be ignored: remove the secret, and tell the user to rotate it.
4. `major:` batches: do not edit code here. Hand off to `/upgrade-dependencies <package>@<target-major>`, which installs through the package manager, runs codemods, and verifies. Afterwards rerun the inventory, because that library's target-major checks now apply.
5. `arch:` batches: move one slice with `git mv` so the rename shows in review, then rewrite every import of the moved files: tests, `vi.mock` paths, lazy `import()` calls, and alias paths too. Change no behavior, export names, or logic.
6. `review:` batches: fix only the recorded finding. If it needs a product or design decision, ask.
7. If a hook blocks on a finding or error that predates the batch, do not fold it into this batch. Stop, report it, and name the batch that owns it.
8. If a test that passed at baseline fails and the cause is not clear from the diff, switch to `/debug-and-fix`.

## 8. Verify

1. Rerun the script scoped to the batch (`--path` once per changed file, or the new slice folder for an `arch:` batch). The batch's rule id must have no findings left besides the ignored ones, and no rule may have more findings in these files than in the step 2 inventory.
2. Run the baseline commands again. A check that failed at baseline and fails the same way now is pre-existing; report it as such. A new failure, or a higher error or failure count, comes from the batch: fix it, or report `PARTIAL`.
3. Suggest `/audit-diff` before the user commits.

## 9. Report

```text
Batch: <id> (<rule file>) Verdict: DONE | PARTIAL | BLOCKED
Files changed: <count>: <paths>
Findings resolved: <rule-id> <before> -> <after>
guardrail-ignore added: <path:line rule-id: reason> | none
Verification: <command>: <outcome> (baseline: <outcome>)
Next batch: <id> (<reason>); <n> batches left
```

Never commit, push, install packages, or edit lockfiles or real `.env` files. Library upgrades install only through `/upgrade-dependencies`. Leave the batch in the working tree for the user to review.
