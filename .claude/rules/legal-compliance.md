---
paths:
  - "package.json"
  - "index.html"
  - "**/*.tsx"
  - "**/*.jsx"
  - "**/*.ts"
  - "**/*.css"
  - "public/**"
  - "src/assets/**"
---

# Legal Risk: Licenses, Assets, Trademarks & Privacy

Default policy: the app ships as closed-source commercial software. These checks flag risk for a human to review. They are not legal advice: never tell the user a page or app "is compliant" or "is GDPR-ready". Name what was checked and what still needs their counsel.

## Dependency Licenses
- Production dependencies use an allowlisted license: MIT, ISC, BSD-2-Clause, BSD-3-Clause, Apache-2.0, 0BSD, Zlib, Unlicense, CC0-1.0, BlueOak-1.0.0.
- Copyleft (GPL, AGPL, LGPL, MPL, EPL), source-available (SSPL, BUSL), non-commercial or no-derivatives (CC-BY-NC, CC-BY-ND), Commons Clause, `UNLICENSED`, custom (`SEE LICENSE IN`), and missing licenses need human review before they ship. Do not pick such a package on your own; name it and its license to the user.
- Run `node .claude/skills/prepare-release/scripts/license-scan.mjs` after adding or upgrading a production dependency. It exits 1 on a `[BLOCK]`.
- Record an accepted exception in `.claude/license-exceptions.json` as `"<name>@<version>": "<who approved it and why>"`. Never add an entry yourself to silence the scan; an entry without a reason blocks.
- Ship the notices permissive licenses require: MIT/BSD/Apache-2.0 license text and Apache `NOTICE` files. Minified bundles strip license comments, so generate a notices file (`license-scan.mjs --notices <file>`) and serve or bundle it with the app.

## Fonts, Icons, Images & Media
- Use only assets whose license permits commercial web use, and record each one's source and license (e.g. `src/assets/CREDITS.md` or next to the file).
- Never copy images, icons, illustrations, video, or audio from search results or other sites, and never convert or embed commercial desktop font files without a web-font license.
- Self-host web fonts (`@font-face` with `woff2` files in the build) instead of loading them from `fonts.googleapis.com` or another CDN. A German court fined a site for passing visitor IPs to Google Fonts without consent (LG München I, 3 O 17493/20, 2022).
- Icon sets keep their license terms when copied as inline SVG; check attribution rules (CC-BY sets need visible credit).
- When the user supplies no licensed asset, use a neutral placeholder and list it as a TODO in your final summary.

## Trademarks
- Do not use third-party logos, product names, or brand colors in a way that implies endorsement, partnership, or customers the user has not confirmed (`ui-copy.md` covers invented logos and testimonials).
- Sign-in buttons, app-store badges, and payment marks follow the provider's published brand guidelines: official asset, unmodified, with the required clear space and wording.
- Never put another company's trademark in the app name, domain, favicon, or page `<title>`.

## Privacy & Consent
This section is the canonical home for consent; `error-handling.md` points here for analytics and session replay.
- EU/EEA/UK visitors (GDPR, ePrivacy): set no non-essential cookies, `localStorage`/`sessionStorage` keys, pixels, analytics, A/B testing, or session replay before opt-in consent. Strictly necessary storage (session, CSRF, cart, the consent choice itself) needs no opt-in.
- Make rejecting as easy as accepting: same layer, same prominence. No pre-ticked boxes, and no consent implied by scrolling or continued use.
- Let users change or withdraw consent later from a persistent link, and stop the affected scripts when they withdraw.
- Gate every third-party embed (video, maps, social widgets, chat) behind a click-to-load placeholder or prior consent; the embed's `<iframe>` or `<script>` is not in the DOM before that.
- US (CCPA/CPRA): when the app sells or shares personal data, including ad and cross-site tracking pixels, provide a visible "Do Not Sell or Share My Personal Information" path, and treat `navigator.globalPrivacyControl === true` as an opt-out without asking again.
- Forms that collect personal data link to the privacy notice next to the submit control and collect only the fields the feature needs; mark optional fields as optional.
- Keep personal data out of URLs, analytics events, and logs (`error-handling.md` covers redaction).
- Read consent state from one module (e.g. `shared/lib/consent.ts`) so every script loader checks the same source.

## Legal Pages & Copy
- The privacy notice, cookie notice, terms, and EU imprint (Impressum) come from the user or their counsel. Never draft, paraphrase, or invent legal text, company details, or cookie lists.
- When a page or link needs that text, render a visible `TODO: legal text from counsel` placeholder, keep the route and link, and name each missing document in your final summary.
- Do not add "GDPR compliant", "CCPA compliant", or certification badges unless the user supplied the claim.

## Accessibility
- Accessibility lawsuits (ADA, European Accessibility Act) are covered by `accessibility.md` (WCAG 2.2 AA); follow it, do not restate it here.
