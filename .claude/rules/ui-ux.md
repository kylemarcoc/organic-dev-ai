---
paths:
  - "**/*.tsx"
  - "**/*.jsx"
---

# UI/UX Design Quality

## Consistency & Reuse
- Compose shared UI primitives and variants (`src/shared/ui/`) instead of restyling one-off buttons, inputs, cards, or dialogs in features; add a variant to the primitive when a new style is needed.
- Give each view or section one visually primary action; render secondary and tertiary actions with lower-emphasis variants.
- Take spacing, type sizes, radii, and elevation from the token scale; no near-duplicate values that break visual rhythm (token mechanics: `tailwind-css.md`).

## Visual Hierarchy & Layout
- Make reading order obvious: one page title, headings that mirror the content structure, and emphasis (weight, size, color) reserved for what the user must notice first.
- Group related controls and content by proximity and shared containers; separate unrelated groups with consistent spacing, not ad-hoc borders.
- Cap long-form text at a readable line length (`max-w-prose` or equivalent), and bound page content with a `max-w-*` container and consistent gutters so it does not stretch to the edges of wide or ultrawide screens.
- Use `text-balance` on headings, `text-pretty` on paragraphs, and `tabular-nums` with end alignment for numeric table columns and counters so figures align and do not jitter.

## Visual Restraint
- Build only what the request and data support: no unrequested KPI strips, sparklines, stat cards, decorative charts, tickers, or rows of icon-in-circle feature tiles (generated-UI clichés).
- Separate surfaces with tonal background steps, spacing, and thin low-contrast borders, not heavy resting shadows, glowing borders, or cards nested in cards. Keep control borders at 3:1 contrast or higher (`accessibility.md`).
- Keep chrome neutral or single-accent and save saturated color for status, data, and the primary action; no decorative 3D tilts or glass panels unless they reinforce brand or hierarchy (when they do: 3D in `motion-interaction.md`, glass in `tailwind-css.md`). Blocked gradient and accent combinations: `tailwind-css.md` (Color Combinations).

## Interaction-State Completeness
- Define every state a control can be in: default, hover, active/pressed, disabled, pending/loading, and selected/current where applicable (focus styles: `accessibility.md`).
- Show pending work in place (spinner or label change on the trigger, skeleton in the affected region), not a full-screen block; duplicate-submit guarding: `react-vite.md`.
- Explain why a control is disabled when it is not obvious (helper text or adjacent hint), or keep it enabled and validate on use.
- Wire every rendered control to real behavior; never ship dead controls (`onClick={() => {}}`, `href="#"`, filters or tabs that change nothing, badges with made-up counts). Leave a control out until it works.
- Reserve skeletons for the first load. On refetch, filter, sort, or page changes, keep loaded content visible with a subtle in-place pending cue (`placeholderData: keepPreviousData`) so the layout does not flash empty, and keep navigation interactive.
- Distinguish filtered-empty ("No invoices match these filters — Clear filters") from a truly empty collection (four async states: `error-handling.md`). Timing, hover, and overlay behavior: `motion-interaction.md`.

## Destructive & Irreversible Actions
- Require explicit confirmation, or offer an undo window, before deleting, overwriting, or sending anything the user cannot recover.
- Name the action and object in the confirming control ("Delete invoice #123", "Discard changes"), never a bare "OK"/"Yes", and give it a distinct danger variant.
- Default focus in confirmation dialogs to the safe choice.

## Feedback
- Give every user-initiated action visible feedback: success confirmation, inline result, or clear error. Wording: `ui-copy.md`.

## Responsive Behavior
- Keep every view usable at 320px CSS width without page-level horizontal scroll; wide tables (`responsive-design.md`), toolbars, and code blocks scroll or collapse in their own container.
- Keep `<meta name="viewport" content="width=device-width, initial-scale=1">` in `index.html` so phones lay out at device width, not as a zoomed-out desktop page.
- With a dev server running, verify changed views at 320, 375, 768, and 1280px with `/check-responsive` instead of judging layout from code alone.
- Adapt dense layouts at breakpoints (stack columns, move secondary actions into an overflow menu) instead of shrinking text or touch targets.
- Breakpoints, layout resilience, and the hover-only ban: `tailwind-css.md`; landscape/zoom, container queries, safe areas, pointer type, mobile keyboards, single-mount adaptation: `responsive-design.md`.
