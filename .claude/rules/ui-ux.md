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
- Use `text-balance` on headings, `text-pretty` on paragraphs, and `tabular-nums` with end alignment for numeric table columns and counters so figures line up and do not jitter as they change.

## Visual Restraint
- Build only what the request and the data support. Do not add unrequested KPI strips, sparklines, stat cards, decorative charts, tickers, or rows of icon-in-circle feature tiles to fill space; generated UIs default to these clichés.
- Separate surfaces with tonal background steps, spacing, and thin low-contrast borders rather than heavy resting shadows, glowing borders, or cards nested inside cards. Keep control borders at 3:1 contrast or higher (`accessibility.md`).
- Keep chrome neutral or single-accent and save saturated color for status, data, and the primary action; do not add neon gradients or decorative 3D tilts unless they reinforce the brand or hierarchy.

## Interaction-State Completeness
- Define every state an interactive control can be in: default, hover, active/pressed, disabled, pending/loading, and selected/current where applicable. Visible focus styles are specified in `accessibility.md`.
- Show pending work in place (spinner or label change on the triggering control, skeleton in the affected region) rather than blocking the whole screen; duplicate-submit guarding is specified in `react-vite.md`.
- Explain why a control is disabled when the reason is not obvious (helper text or an adjacent hint), or keep it enabled and validate on use.
- Wire every rendered control to real behavior. Never ship dead controls (`onClick={() => {}}`, `href="#"`, filters or tabs that change nothing, badges with made-up counts); leave a control out until it works.
- Reserve skeletons for the first load. On refetch, filter, sort, or page changes, keep the loaded content visible with a subtle in-place pending cue (`placeholderData: keepPreviousData` in TanStack Query) so the layout does not flash empty, and keep navigation interactive throughout.
- Distinguish a filtered-empty result ("No invoices match these filters — Clear filters") from a truly empty collection; the four required async states are specified in `error-handling.md`.
- Transition timing, hover feedback, and tooltip/popover/menu behavior are specified in `motion-interaction.md`.

## Destructive & Irreversible Actions
- Require explicit confirmation, or offer an undo window, before deleting, overwriting, or sending anything the user cannot recover.
- Name the action and its object in the confirming control ("Delete invoice #123", "Discard changes"), never a bare "OK"/"Yes"; give destructive actions a distinct danger variant.
- Default focus in confirmation dialogs to the safe choice.

## Feedback & Microcopy
- Give every user-initiated action visible feedback: success confirmation, inline result, or a clear error.
- Wording of labels, links, errors, empty states, and status messages is specified in `ui-copy.md`.

## Responsive Behavior
- Keep every view usable at 320px CSS width without page-level horizontal scrolling; wide tables, toolbars, and code blocks scroll or collapse inside their own container.
- Keep `<meta name="viewport" content="width=device-width, initial-scale=1">` in `index.html` so phones lay out at device width instead of a zoomed-out desktop page.
- When a dev server is running, verify changed views at 320, 375, 768, and 1280px with `/check-responsive` rather than judging layout from code alone.
- Adapt dense layouts at breakpoints (stack columns, move secondary actions into an overflow menu) rather than shrinking text or touch targets.
- Breakpoint, layout-resilience, and hover-only-control rules are specified in `tailwind-css.md`; landscape and zoom, container queries, safe areas, pointer type, mobile keyboards, and single-mount adaptation in `responsive-design.md`.
