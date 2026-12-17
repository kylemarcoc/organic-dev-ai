---
paths:
  - "**/*.md"
  - "**/*.mdx"
---

# Prose & AI Tells

Applies to Markdown docs, commit messages, PR titles and bodies, and Claude's replies. UI copy has its own rule: `ui-copy.md`.

## Say It Plainly
- Lead with the point: the answer, the change, or the decision. Cut openers that restate the question or announce what comes next.
- Prefer the plain word: "use" over "leverage", "shows" over "underscores", "also" over "moreover", "about" over "roughly" when precision does not matter.
- Show why something matters with its consequence ("the cache serves stale prices for 10 minutes"), never with "plays a vital role", "stands as a testament", or "underscores its importance".
- Attribute claims to a source you can name or link; drop "experts say" and "studies show".

## Never Write
- Stock LLM vocabulary and phrasing: "delve", "tapestry", "It's important to note", "It's worth noting", "In today's fast-paced world", "it could be argued", "Here's the kicker".
- Chatbot openers and closers: "Great question!", "Certainly!", "Absolutely!", "I hope this helps", "Let me know if you have any questions", "I hope this email finds you well", "In conclusion".
- Template structures: "It's not just X, it's Y" and "not X, but Y" corrections; state what the thing is.
- Leftover model text: "As an AI language model", "As of my last training update".

## Shape
- Use em-dashes sparingly; never chain three or more in one line.
- Size lists to the real content; don't pad or trim to three items by default.
- End when the content ends: no recap paragraph, no offer to help further unless a specific question needs an answer.

## Quoting & Exceptions
- Quote a phrase (`"..."`) or put it in code (`` `...` ``) to discuss it; quoted and code text is never flagged.
- Mark a deliberate use with `<!-- guardrail-ignore <rule-id>: <reason> -->` on the same or the preceding line.

## Enforcement
- Two rules block, everywhere prose is checked: `post-edit-guard` and the Stop gate in `.md`/`.mdx` files, `pre-tool-guard` in `git commit` messages and `gh pr create`/`edit` titles and bodies, and the Stop hook in Claude's last reply (once per turn; send the corrected reply in full).
- `no-ai-slop-prose`: the phrases under "Never Write" and the opener, closer, and leftover-text patterns.
- `prose-ai-tell`: the overused words ("crucial", "pivotal", "moreover", "furthermore", "genuinely", "honestly", "roughly", "foster", "multifaceted", "universally", "leverage", "underscore"), "experts say"/"studies show", "not a X, but a Y", em-dash chains, and "In summary,". When one is the exact word, keep it with `guardrail-ignore prose-ai-tell: <reason>`.
- `GUARDRAIL_SKIP_PROSE=1` turns every prose check off. Rule-of-three lists and recap paragraphs are left to review.
