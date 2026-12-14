---
paths:
  - "**/*.tsx"
  - "**/*.jsx"
---

# UI/UX Design Quality

## Consistency & Reuse
- Compose existing shared UI primitives and their variants (`src/shared/ui/`) instead of re-styling one-off buttons, inputs, cards, or dialogs inside features; add a new variant to the primitive when a genuinely new style is needed.
- Give each view or section one visually primary action; render secondary and tertiary actions with lower-emphasis variants.
- Take spacing, type sizes, radii, and elevation from the design tokens' scale; do not introduce near-duplicate values that break visual rhythm (token mechanics live in `tailwind-css.md`).

## Visual Hierarchy & Layout
- Make the reading order obvious: one clear page title, section headings that reflect the content structure, and emphasis (weight, size, color) reserved for what the user must notice first.
- Group related controls and content by proximity and shared containers; separate unrelated groups with consistent spacing rather than ad-hoc borders.
- Cap long-form text at a readable line length (`max-w-prose` or equivalent) and constrain page content width so layouts do not stretch edge-to-edge on wide screens.

## Interaction-State Completeness
- Define every state an interactive control can be in: default, hover, active/pressed, disabled, pending/loading, and selected/current where applicable. Visible focus styles are specified in `accessibility.md`.
- Show pending work in place (spinner or label change on the triggering control, skeleton in the affected region) rather than blocking the whole screen; duplicate-submit guarding is specified in `react-vite.md`.
- Explain why a control is disabled when the reason is not obvious (helper text or an adjacent hint), or keep it enabled and validate on use.
- Transition timing, hover feedback, and tooltip/popover/menu behavior are specified in `motion-interaction.md`.

## Destructive & Irreversible Actions
- Require explicit confirmation, or offer an undo window, before deleting, overwriting, or sending anything the user cannot recover.
- Name the action and its object in the confirming control ("Delete invoice #123", "Discard changes"), never a bare "OK"/"Yes"; give destructive actions a distinct danger variant.
- Default focus in confirmation dialogs to the safe choice.

## Feedback & Microcopy
- Give every user-initiated action visible feedback: success confirmation, inline result, or a clear error.
- Write error messages that say what happened and how to fix it, in user language; never surface raw status codes, exception text, or stack traces in the UI.
- Make empty states explain why the region is empty and offer the next action ("No invoices yet — Create invoice"); the four required async states are specified in `error-handling.md`.
- Use concise, verb-first button labels and keep terminology consistent across the app (one word per concept).

## Responsive Behavior
- Keep every view usable at 320px CSS width without page-level horizontal scrolling; wide tables, toolbars, and code blocks scroll or collapse inside their own container.
- Keep `<meta name="viewport" content="width=device-width, initial-scale=1">` in `index.html` so phones lay out at device width instead of a zoomed-out desktop page.
- When a dev server is running, verify changed views at 320, 375, 768, and 1280px with `/check-responsive` rather than judging layout from code alone.
- Adapt dense layouts at breakpoints (stack columns, move secondary actions into an overflow menu) rather than shrinking text or touch targets.
- Breakpoint, layout-resilience, and hover-only-control rules are specified in `tailwind-css.md`.
