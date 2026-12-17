/**
 * UI copy deterministic guardrail checks (`ui-copy.md`), all Tier 1 blocks; `guardrail-ignore`
 * still exempts intentional brand voice:
 * - `no-placeholder-copy`: lorem ipsum, "John Doe", "Feature 1", "Your text here".
 * - `no-emoji-in-ui-copy`: emoji in UI text.
 * - `no-ai-slop-copy`: stock phrases, buzzwords, fragment slogans, stacked `!!`, em-dash chains,
 *   hardcoded social-proof counts, a bare "Something went wrong", and "Welcome to" hero headlines.
 * - `no-vague-ui-label`: `Submit`/`OK`/`Go` buttons and "click here"/"learn more" links.
 *
 * `no-hardcoded-ui-string` (`i18n.md`, Tier 2 warning) applies only in hosts whose `package.json` lists
 * an i18n library: JSX text and visible attributes there must come from the catalog.
 *
 * Only user-visible strings are scanned (JSX/HTML text, visible attributes, copy-shaped object
 * properties, toast messages), never class lists, identifiers, or the `placeholder` attribute,
 * where a sample value like "Jane Doe" is a legitimate input hint.
 */

// Text between tags on one line, or after an opening tag up to the end of the line.
const TAG_TEXT_RE = />([^<>]*)(?=<|$)/g;
// A text-only line continuing JSX/HTML content (`<p>` on the line above).
const BARE_TEXT_LINE_RE = /^\s*([^{}<>=;`]*\p{L}[^{}<>=;`]*)$/u;
const ENDS_WITH_TAG_RE = /(?<!=)>\s*$/;
const VISIBLE_ATTR_RE = /\b(?:title|aria-label|alt|label)\s*=\s*(?:"([^"]*)"|'([^']*)'|\{\s*(["'`])((?:(?!\3)[^\\]|\\.)*)\3\s*\})/g;
const COPY_PROP_RE =
  /\b(?:title|label|description|heading|headline|subtitle|tagline|message|cta)\s*:\s*(["'`])((?:(?!\1)[^\\]|\\.)*)\1/g;
const TOAST_CALL_RE = /\btoast(?:\.\w+)?\s*\(\s*(["'`])((?:(?!\1)[^\\]|\\.)*)\1/g;

const PLACEHOLDER_COPY_RE =
  /\blorem ipsum\b|\b(?:john|jane) doe\b|\bacme (?:inc|corp(?:oration)?)\b|\bfeature [1-9]\b|\b(?:your|insert) (?:text|title|content|description|heading) here\b/i;
// Emoji that render as pictures by default, or text-default pictographs forced to emoji with U+FE0F.
// Text-default symbols such as ©, ®, ™, ✓, and ★ are not matched.
const EMOJI_RE = /\p{Emoji_Presentation}|\p{Extended_Pictographic}️/u;
// Social-proof counts match literal numbers only: `Trusted by {teamCount} teams` renders real data.
const PROOF_NOUNS = "(?:teams|users|customers|companies|businesses|developers|people|brands|creators)";
const PROOF_COUNT = String.raw`(?:over |more than )?\d[\d,.]*\s*[km]?\+?\s+${PROOF_NOUNS}\b`;
const STOCK_PHRASE_RE = new RegExp(
  [
    String.raw`\bunlock (?:the|your) (?:full )?(?:power|potential)\b`,
    String.raw`\belevate your\b`,
    String.raw`\btake [^.!?]{1,30}? to the next level\b`,
    String.raw`\blook no further\b`,
    String.raw`\bin today['’]s (?:fast[- ]paced|digital)\b`,
    String.raw`\bharness the power\b`,
    String.raw`\bdon['’]t take our word for it\b`,
    String.raw`\bit['’]s not just\b[^.!?]{1,60}?[,;:—–-]\s*it['’]s\b`,
    String.raw`\bwhether you['’]re\b[^.!?]{1,60}?\bor\b`,
    String.raw`\b(?:trusted|loved|used) by ${PROOF_COUNT}`,
    String.raw`\bjoin ${PROOF_COUNT}`,
    String.raw`\bit['’]s not you,? it['’]s us\b`,
    String.raw`\b(?:oops|whoops|uh[- ]oh)\b`,
    String.raw`\b(?:successfully|awesome|yay)!`,
  ].join("|"),
  "i",
);
// Buzzwords claim a quality instead of stating a fact; where the word is the fact, use `guardrail-ignore`.
const BUZZWORD_RE =
  /\b(?:seamless(?:ly)?|effortless(?:ly)?|cutting[- ]edge|next-level|world[- ]class|all-in-one|revolutionar(?:y|ies)|revolutioni[sz](?:e|es|ed|ing)|supercharg(?:e|es|ed|ing)|empower(?:s|ed|ing|ment)?|leverag(?:e|es|ed|ing))\b/i;
// Three or more one-word sentences in a row ("Fast. Simple. Secure.").
const FRAGMENT_SLOGAN_RE = /(?<![\p{L}\p{N}])\p{Lu}\p{L}+\.\s+\p{Lu}\p{L}+\.\s+\p{Lu}\p{L}+\.(?![\p{L}\p{N}])/u;
const STACKED_EXCLAMATION_RE = /!{2,}/;
// Three or more em-dashes in one string; a single parenthetical pair is fine.
const EM_DASH_CHAIN_RE = /—[^—]*—[^—]*—/;
// The whole message, with nothing telling the user what to do next.
const BARE_ERROR_RE = /^something went wrong[.!]?$/i;
// `(?:=>|[^>])*` steps over arrow functions inside attributes (`onClick={() => save()}`).
// A product name (capitalized or `{appName}`) after "Welcome to"; "Welcome to your workspace" is onboarding.
const WELCOME_HERO_RE = /<h1\b(?:=>|[^>])*>\s*[Ww]elcome to (?!(?:[Yy]our|[Tt]he|[Oo]ur|[Mm]y)\b)(?:\p{Lu}|\{)/u;
const VAGUE_BUTTON_RE = /<(button|Button)\b(?:=>|[^>])*>\s*(submit|ok|okay|go)\s*<\/\1>/i;
const VAGUE_LINK_RE = /<(a|Link|NavLink)\b(?:=>|[^>])*>\s*(here|more|learn more|read more)\s*[.!]?\s*<\/\1>/i;
const CLICK_HERE_RE = /\bclick here\b/i;
// `{expressions}` and `${interpolations}` render runtime data, so slop checks skip them.
const EXPRESSION_RE = /\$?\{[^{}]*\}/g;

/**
 * Literal user-visible text on one JSX line, with `{expressions}` removed: what an i18n catalog should own.
 * @param {string} line
 * @param {boolean} inTextRun
 * @returns {string | null}
 */
function literalJsxText(line, inTextRun) {
  const candidates = [];
  for (const m of line.matchAll(TAG_TEXT_RE)) candidates.push(m[1]);
  if (inTextRun) {
    const bare = BARE_TEXT_LINE_RE.exec(line);
    if (bare) candidates.push(bare[1]);
  }
  for (const m of line.matchAll(VISIBLE_ATTR_RE)) {
    if (m[1] !== undefined || m[2] !== undefined || (m[3] && m[3] !== "`")) candidates.push(m[1] ?? m[2] ?? m[4] ?? "");
  }
  for (const text of candidates) {
    const literal = text.replace(/\{[^{}]*\}/g, " ").trim();
    if (/\p{L}{2,}/u.test(literal)) return literal;
  }
  return null;
}

/**
 * Collects the user-visible strings on one line.
 * @param {string[]} codeLines comment-masked source lines
 * @param {number} i line index
 * @param {{ isJsxTsx: boolean, inTextRun: boolean }} opts
 * @returns {string[]}
 */
function visibleTextOnLine(codeLines, i, { isJsxTsx, inTextRun }) {
  const line = codeLines[i];
  const texts = [];
  for (const m of line.matchAll(TAG_TEXT_RE)) {
    if (/\p{L}|\p{Extended_Pictographic}/u.test(m[1])) texts.push(m[1]);
  }
  if (inTextRun) {
    const bare = BARE_TEXT_LINE_RE.exec(line);
    if (bare) texts.push(bare[1]);
  }
  for (const m of line.matchAll(VISIBLE_ATTR_RE)) texts.push(m[1] ?? m[2] ?? m[4] ?? "");
  if (isJsxTsx) {
    for (const m of line.matchAll(COPY_PROP_RE)) texts.push(m[2]);
    for (const m of line.matchAll(TOAST_CALL_RE)) texts.push(m[2]);
  }
  return texts;
}

const IGNORE_HINT = "or document intentional brand voice with `guardrail-ignore no-ai-slop-copy: <reason>`";

/**
 * @param {string} phrase
 * @returns {string}
 */
function stockPhraseRemediation(phrase) {
  if (/^(?:oops|whoops|uh|it['’]s not you)/i.test(phrase)) {
    return "Say what happened and how to fix it (\"Couldn't save the invoice. Check your connection and try again.\").";
  }
  if (/^(?:successfully|awesome|yay)/i.test(phrase)) {
    return "State the result plainly (\"Invoice sent\").";
  }
  if (/^(?:trusted|loved|used|join)\b/i.test(phrase)) {
    return "Render the real count from data (`Trusted by {teamCount} teams`) or drop the claim; never hardcode an unverified number.";
  }
  return `Name the real object, outcome, or number for this product ("Sync 3 calendars in one view"), ${IGNORE_HINT}.`;
}

/** Checks run on each visible string, in order; the first hit on a line is reported. */
const SLOP_TEXT_CHECKS = [
  {
    re: STOCK_PHRASE_RE,
    message: (m) => `"${m}" is stock phrasing that says nothing specific to this product or situation.`,
    remediation: stockPhraseRemediation,
  },
  {
    re: BUZZWORD_RE,
    message: (m) => `"${m}" is a buzzword that claims a quality instead of stating a checkable fact.`,
    remediation: () =>
      "Replace it with the fact it stands for (\"Syncs in under 2 seconds\"); if the word is itself the fact (financial leverage), mark it with `guardrail-ignore no-ai-slop-copy: <reason>`.",
  },
  {
    re: FRAGMENT_SLOGAN_RE,
    message: (m) => `"${m}" is a fragment slogan that would fit any product.`,
    remediation: () => `Write one sentence that says what the product does ("Encrypts every invoice at rest"), ${IGNORE_HINT}.`,
  },
  {
    re: STACKED_EXCLAMATION_RE,
    message: () => "Stacked exclamation marks read as hype.",
    remediation: () => "Use one exclamation mark at most, or none, and state the result plainly.",
  },
  {
    re: EM_DASH_CHAIN_RE,
    message: () => "A chain of three or more em-dashes reads as generated text.",
    remediation: () => "Split it into sentences, or use commas or parentheses; keep at most one em-dash pair per string.",
  },
];

/**
 * First AI-slop finding on one line.
 * @param {string[]} texts visible strings with runtime expressions removed
 * @param {string} line comment-masked source line
 * @returns {{ message: string, remediation: string } | null}
 */
function findSlopOnLine(texts, line) {
  for (const check of SLOP_TEXT_CHECKS) {
    for (const t of texts) {
      const m = check.re.exec(t);
      if (m) return { message: check.message(m[0]), remediation: check.remediation(m[0]) };
    }
  }
  const nonEmpty = texts.map((t) => t.trim()).filter(Boolean);
  if (nonEmpty.length === 1 && BARE_ERROR_RE.test(nonEmpty[0])) {
    return {
      message: `"${nonEmpty[0]}" with no next step leaves the user stuck.`,
      remediation: "Add what to do next in the same message (\"Something went wrong. Refresh the page or try again in a minute.\").",
    };
  }
  if (WELCOME_HERO_RE.test(line)) {
    return {
      message: "A \"Welcome to …\" hero headline restates the logo instead of saying what the product does.",
      remediation: `Lead with what the product does for this user ("Send invoices and get paid in one place"), ${IGNORE_HINT}.`,
    };
  }
  return null;
}

/**
 * Vague button or link label on one line.
 * @param {string[]} texts visible strings with runtime expressions removed
 * @param {string} line comment-masked source line
 * @returns {{ message: string, remediation: string } | null}
 */
function findVagueLabelOnLine(texts, line) {
  const button = VAGUE_BUTTON_RE.exec(line);
  if (button) {
    return {
      message: `"${button[2]}" doesn't say what the button does.`,
      remediation: "Use a verb + object label (\"Create invoice\", \"Save draft\").",
    };
  }
  const link = VAGUE_LINK_RE.exec(line) ?? texts.map((t) => CLICK_HERE_RE.exec(t)).find(Boolean);
  if (link) {
    return {
      message: `"${link[2] ?? link[0]}" makes no sense as link text out of context (WCAG 2.4.4).`,
      remediation: "Name the destination or action (\"Read the pricing guide\", \"Export invoices\").",
    };
  }
  return null;
}

/**
 * Finds placeholder copy, emoji in UI text, AI-slop phrasing, and vague labels.
 * @param {string[]} codeLines comment-masked source lines
 * @param {{ isJsxTsx: boolean, isHtml: boolean, isI18nHost?: () => boolean }} ctx
 * @returns {Array<{ severity: "block" | "warn", ruleId: string, sourceRule: string, lineIndex: number, message: string, remediation: string }>}
 */
export function findUiCopyIssues(codeLines, { isJsxTsx, isHtml, isI18nHost = () => false }) {
  const findings = [];
  if (!isJsxTsx && !isHtml) return findings;
  // Resolved lazily: the package.json lookup runs only when a JSX file has literal text.
  let i18nHost = null;

  let inTextRun = false;
  for (let i = 0; i < codeLines.length; i += 1) {
    const line = codeLines[i];
    const texts = visibleTextOnLine(codeLines, i, { isJsxTsx, inTextRun });
    if (isJsxTsx) {
      const literal = literalJsxText(line, inTextRun);
      if (literal !== null && (i18nHost ??= isI18nHost())) {
        findings.push({
          severity: "warn",
          ruleId: "no-hardcoded-ui-string",
          sourceRule: "i18n.md",
          lineIndex: i,
          message: `"${literal.slice(0, 60)}" is hardcoded UI text in an app that uses an i18n library, so it never gets translated.`,
          remediation: "Add a catalog key in every shipped locale and render it with the repo's translation API (`t(\"key\")`, `<Trans>`, `<FormattedMessage>`).",
        });
      }
    }
    // The next line continues text content after an opening tag or another bare text line.
    inTextRun = ENDS_WITH_TAG_RE.test(line) || (inTextRun && BARE_TEXT_LINE_RE.test(line));
    if (texts.length === 0) continue;

    const placeholder = texts.map((t) => PLACEHOLDER_COPY_RE.exec(t)).find(Boolean);
    if (placeholder) {
      findings.push({
        severity: "block",
        ruleId: "no-placeholder-copy",
        sourceRule: "ui-copy.md",
        lineIndex: i,
        message: `"${placeholder[0]}" is placeholder copy that would ship to users.`,
        remediation: "Use real content the user supplied, or a clearly marked TODO named in your summary; keep fixtures in tests, mocks, and stories.",
      });
    }

    const emoji = texts.map((t) => EMOJI_RE.exec(t)).find(Boolean);
    if (emoji) {
      findings.push({
        severity: "block",
        ruleId: "no-emoji-in-ui-copy",
        sourceRule: "ui-copy.md",
        lineIndex: i,
        message: `Emoji ${emoji[0]} in UI text reads as decoration, and screen readers announce it by name.`,
        remediation: "Remove it, or place the shared icon primitive with `aria-hidden` next to the text; document intentional use with `guardrail-ignore no-emoji-in-ui-copy: <reason>`.",
      });
    }

    const plainTexts = texts.map((t) => t.replace(EXPRESSION_RE, " "));
    const slop = findSlopOnLine(plainTexts, line);
    if (slop) {
      findings.push({ severity: "block", ruleId: "no-ai-slop-copy", sourceRule: "ui-copy.md", lineIndex: i, ...slop });
    }

    const vague = findVagueLabelOnLine(plainTexts, line);
    if (vague) {
      findings.push({ severity: "block", ruleId: "no-vague-ui-label", sourceRule: "ui-copy.md", lineIndex: i, ...vague });
    }
  }
  return findings;
}
