---
name: refine-prompt
description: >-
  Rewrite a rough task request into a clear, self-contained prompt that Claude or another AI agent
  can act on without guessing: goal, grounded context, scope, constraints, acceptance criteria, and
  verification. Invoke explicitly via /refine-prompt before starting or delegating a task.
argument-hint: "<rough prompt>"
disable-model-invocation: true
---

# Refine Prompt

Turn the user's rough request into a precise prompt an AI agent can execute correctly on the first try. This skill only writes the prompt: do not edit files or start the task until the user approves the refined prompt.

## 1. Capture the Request

1. Treat `$ARGUMENTS` as the raw prompt. If it is empty, ask the user for the request and stop.
2. Restate the core intent to yourself in one sentence: what should exist or change when the task is done, and for whom.
3. If the request bundles unrelated tasks, plan one refined prompt per task, ordered by dependency.

## 2. Ground It in the Repository (Read-Only)

Replace vague references with real ones before asking the user anything:

- Resolve "the form", "that page", "the API", "it" to actual file paths, components, routes, or endpoints with `Glob`/`Grep`/`Read`.
- Check `package.json` scripts so verification commands are real (`npm run typecheck`, not a guessed name).
- Note the current behavior the task changes, in one or two lines.
- Note which `.claude/rules/*.md` files apply (for example `react-hook-form.md` for a form). Reference them by name; do not restate their contents, because they load automatically for matching paths.

Read only what is needed to resolve the request. Do not audit the codebase.

## 3. Find the Gaps

Check the request against this list and mark each item as **known** (stated or found in the repo), **assumable** (a sensible default exists), or **open** (the answer changes the outcome and only the user knows it):

- **Goal**: the user-visible result, not just the mechanism.
- **Scope**: what is in, and what is explicitly out.
- **Inputs & data**: API contract, data source, or sample payloads.
- **Behavior**: happy path plus loading, error, empty, and edge cases where UI or async work is involved.
- **Constraints**: libraries to use or avoid, files not to touch, compatibility, performance or accessibility targets.
- **Done means**: observable acceptance criteria.
- **Verification**: the commands or checks that prove it works.

Ask the user about **open** items only, at most three focused questions in one message (use `AskUserQuestion` when the choices are discrete). Fill **assumable** items with the default and list them as assumptions. Never invent requirements, numbers, or copy the user did not ask for.

## 4. Write the Refined Prompt

Use this structure, dropping any section that would be empty. Scale length to the task: a one-line bug fix gets a short prompt, a new feature gets the full template.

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

- Preserve the user's intent and wording for domain terms; sharpen, do not redirect.
- Use concrete nouns and real paths instead of pronouns and vague labels ("`src/features/profile/ProfileForm.tsx`", not "the form").
- Write requirements as imperative, one behavior per line, each one checkable.
- State the reason behind non-obvious constraints in a short clause so the agent can handle cases the prompt did not foresee.
- When the prompt is for a subagent or a fresh session, include every fact it needs; it cannot see this conversation.
- Keep the user's language register; do not pad with generic advice like "write clean code" or "follow best practices".

## 5. Present and Hand Off

Reply with:

1. The refined prompt in a single fenced `markdown` block, ready to copy.
2. **Assumptions** — each default you filled in, so the user can correct it.
3. **Open questions** — anything still unresolved (should be empty if step 3 got answers).

Then ask whether to run the refined prompt now, adjust it, or keep it for later. Start the task only after the user confirms, and execute the refined prompt as written, not the original.
