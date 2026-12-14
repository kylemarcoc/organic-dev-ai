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
- Do not ship lorem ipsum, "John Doe", "Acme Inc", "Feature 1", or "Your text here". Keep fixtures in tests, mocks, and stories.
- Write real copy for the actual product and audience; when the domain is unknown, ask instead of filling the gap with generic text.

## Say Something Specific
- Name the real object, outcome, or number ("Sync 3 calendars in one view") instead of filler adjectives ("A seamless, powerful experience").
- Avoid generic marketing phrasing: "unlock the power of", "take X to the next level", "look no further", "in today's fast-paced world", "it's not just X — it's Y", "whether you're X or Y", and "Welcome to <ProductName>" heroes that restate the logo.
- Use buzzwords (seamless, effortless, cutting-edge, next-level, world-class, all-in-one, revolutionary) only when they state a checkable fact, and never stack them.
- Test each headline: if it would read the same on any other product's page, rewrite it.

## Labels & Links
- Use concise verb + object labels ("Create invoice", "Save draft"), not "Submit", "OK", or "Go".
- Keep terminology consistent across the app: one word per concept (do not mix "project"/"workspace"/"space" for the same thing).
- Write link text that makes sense out of context (WCAG 2.4.4): "Read the pricing guide", not "Click here" or a bare "Learn more".
- Use sentence case for headings, buttons, and labels, and apply it consistently.

## Status, Error & Empty Copy
- Write error messages that say what happened and how to fix it, in user language; never surface raw status codes, exception text, or stack traces in the UI.
- Do not open with "Oops", "Whoops", or "Uh oh", and never show a bare "Something went wrong" without a next step (retry, contact, or what to check).
- State the result in success messages ("Invoice sent to ana@example.com"); drop "successfully!", "Awesome!", "Yay!", and celebratory emoji.
- Make empty states explain why the region is empty and offer the next action ("No invoices yet — Create invoice"); the four required async states are specified in `error-handling.md`.

## Tone & Formatting
- Do not put decorative emoji in headings, buttons, labels, titles, or nav items; screen readers announce their names. Use the shared icon primitive with `aria-hidden` instead.
- Avoid fragment slogans ("Fast. Simple. Secure."), stacked exclamation marks, and chains of em-dashes.
- Match the host app's existing voice, tense, and person ("you"/"your") rather than introducing a new tone.
- When the app has an i18n catalog, add or edit keys there instead of hardcoding literals, and never build sentences by concatenating translated fragments.

## Enforcement
- `post-edit-guard` warns on placeholder copy, emoji in UI text, and a short list of stock phrases (`no-placeholder-copy`, `no-emoji-in-ui-copy`, `no-ai-slop-copy`); document intentional brand voice with `guardrail-ignore <rule-id>: <reason>`.
- `jsx-a11y-x/anchor-ambiguous-text` (in `templates/eslint.config.mjs`) flags ambiguous link text; `ui-ux-reviewer` judges the rest.
