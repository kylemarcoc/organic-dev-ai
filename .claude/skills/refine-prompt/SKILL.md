---
name: refine-prompt
description: Rewrite a rough task request into a self-contained, repo-grounded prompt an AI agent can act on without guessing. Invoke explicitly via /refine-prompt before starting or delegating a task.
argument-hint: "<rough prompt>"
disable-model-invocation: true
---

# Refine Prompt

Turn the user's rough request into a precise prompt an AI agent can execute correctly on the first try. This skill only writes the prompt: do not edit files or start the task until the user approves it.

## 1. Capture the Request

1. Treat `$ARGUMENTS` as the raw prompt. If it is empty, ask the user for the request and stop.
2. Restate the core intent to yourself in one sentence: what should exist or change when done, and for whom.
3. If the request bundles unrelated tasks, plan one refined prompt per task, ordered by dependency.

## 2. Ground It in the Repository (Read-Only)

Replace vague references with real ones before asking the user anything:

- Resolve "the form", "that page", "the API", "it" to actual file paths, components, routes, or endpoints with `Glob`/`Grep`/`Read`.
- Check `package.json` scripts so verification commands are real (`npm run typecheck`, not a guessed name).
- Note the current behavior the task changes, in one or two lines.
- Note which `.claude/rules/*.md` files apply (e.g. `react-hook-form.md` for a form). Reference them by name without restating them; they load automatically for matching paths.

Read only what is needed to resolve the request; do not audit the codebase.

## 3. Find the Gaps

Mark each item **known** (stated or found in the repo), **assumable** (a sensible default exists), or **open** (the answer changes the outcome and only the user knows it):

- **Goal**: the user-visible result, not just the mechanism.
- **Scope**: what is in, and what is explicitly out.
- **Inputs & data**: API contract, data source, or sample payloads.
- **Behavior**: happy path plus loading, error, empty, and edge cases where UI or async work is involved.
- **Constraints**: libraries to use or avoid, files not to touch, compatibility, performance or accessibility targets.
- **Done means**: observable acceptance criteria.
- **Verification**: the commands or checks that prove it works.

Ask about **open** items only: at most three focused questions in one message (`AskUserQuestion` when choices are discrete). Fill **assumable** items with the default and list them as assumptions. Never invent requirements, numbers, or copy the user did not ask for.

## 4. Write the Refined Prompt

Use this structure, dropping empty sections. Scale length to the task: a one-line bug fix gets a short prompt, a new feature the full template.

```markdown
## Goal
<One or two sentences: the outcome and who benefits.>

## Context
- Relevant files: `<path>` — <role>
- Current behavior: <what happens today>
- Applicable guardrails: `.claude/rules/<file>.md`, ...

## Requirements
1. <Specific, imperative, testable requirement>
2. ...

## Out of Scope
- <Things the agent must not change or add>

## Constraints
- <Libraries, patterns, files, or limits that must be respected>

## Acceptance Criteria
- [ ] <Observable result a reviewer can check>

## Verification
- `<exact command>` — <what it proves>

## Suggested Workflow
<Optional: e.g. run `/add-feature <name>`, then `/audit-diff` before opening a PR.>
```

Writing rules:

- Preserve the user's intent and domain terms; sharpen, do not redirect.
- Use concrete nouns and real paths instead of pronouns and vague labels ("`src/features/profile/ProfileForm.tsx`", not "the form").
- Write requirements as imperative, one checkable behavior per line.
- State the reason behind non-obvious constraints in a short clause so the agent can handle unforeseen cases.
- When the prompt is for a subagent or fresh session, include every fact it needs; it cannot see this conversation.
- Keep the user's register; no generic padding like "write clean code" or "follow best practices".

## 5. Present and Hand Off

Reply with:

1. The refined prompt in a single fenced `markdown` block, ready to copy.
2. **Assumptions**: each default you filled in, so the user can correct it.
3. **Open questions**: anything still unresolved (empty if step 3 got answers).

Then ask whether to run the refined prompt now, adjust it, or keep it for later. Start only after the user confirms, and execute the refined prompt as written, not the original.
