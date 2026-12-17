---
paths:
  - "**/*.tsx"
  - "**/*.jsx"
  - "**/*.html"
  - "**/locales/**/*.json"
  - "**/i18n/**/*.json"
---

# UI Copy & Content

## No Made-up or Placeholder Content
- Never invent statistics, testimonials, customer names or logos, ratings, prices, or "Trusted by N teams" claims. Use data the user supplied; otherwise leave a clearly marked TODO and name it in your final summary.
- Never ship lorem ipsum, "John Doe", "Acme Inc", "Feature 1", or "Your text here"; keep fixtures in tests, mocks, and stories.
- Write real copy for the actual product and audience; when the domain is unknown, ask instead of filling the gap with generic text.

## Be Specific
- Name the real object, outcome, or number ("Sync 3 calendars in one view"), not filler adjectives ("A seamless, powerful experience").
- Avoid stock marketing phrasing: "unlock the power of", "harness the power of", "unlock your potential", "elevate your workflow", "take X to the next level", "look no further", "in today's fast-paced world", "don't take our word for it", "it's not just X — it's Y", "whether you're X or Y", and "Welcome to <ProductName>" heroes that restate the logo.
- Use buzzwords (seamless, effortless, cutting-edge, next-level, world-class, all-in-one, revolutionary, revolutionize, supercharge, empower, leverage) only to state a checkable fact, and never stack them.
- Rewrite any headline that would read the same on another product's page.

## Labels & Links
- Use concise verb + object labels ("Create invoice", "Save draft"), not "Submit", "OK", or "Go".
- Use one term per concept across the app (not "project"/"workspace"/"space" for the same thing).
- Write link text that makes sense out of context (WCAG 2.4.4): "Read the pricing guide", not "Click here" or a bare "Learn more".
- Use sentence case for headings, buttons, and labels, consistently.

## Status, Error & Empty Copy
- Say what happened and how to fix it, in user language; never surface raw status codes, exception text, or stack traces in the UI.
- Never open with "Oops", "Whoops", "Uh oh", or "It's not you, it's us", and never show a bare "Something went wrong" without a next step (retry, contact, or what to check).
- State the result in success messages ("Invoice sent to ana@example.com"); drop "successfully!", "Awesome!", "Yay!", and celebratory emoji.
- Make empty states explain why the region is empty and offer the next action ("No invoices yet — Create invoice"); the four async states are defined in `error-handling.md`.

## Tone & Formatting
- No decorative emoji in headings, buttons, labels, titles, or nav items (screen readers announce their names); use the shared icon primitive with `aria-hidden`.
- Avoid fragment slogans ("Fast. Simple. Secure."), stacked exclamation marks, and chains of em-dashes.
- Size lists and feature grids to the real content; don't pad or trim to three items by default.
- Match the host app's voice, tense, and person ("you"/"your") instead of introducing a new tone.
- With an i18n catalog, add or edit keys there instead of hardcoding literals (keys, plurals, and interpolation: `i18n.md`).

## Enforcement
- `post-edit-guard` warns on placeholder copy, UI emoji, and stock phrases (`no-placeholder-copy`, `no-emoji-in-ui-copy`, `no-ai-slop-copy`); mark intentional brand voice with `guardrail-ignore <rule-id>: <reason>`. `jsx-a11y-x/anchor-ambiguous-text` (`templates/eslint.config.mjs`) flags ambiguous link text; `ui-ux-reviewer` judges the rest.
