/**
 * UI copy deterministic guardrail checks (`ui-copy.md`): placeholder copy, emoji in UI text,
 * and a short list of stock generated phrases. All findings are Tier 2 warnings.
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
// Multi-word stock phrases only: single buzzwords ("seamless") have legitimate uses and are left to review.
const AI_SLOP_COPY_RE =
  /\bunlock the (?:full )?(?:power|potential)\b|\btake [^.!?]{1,30}? to the next level\b|\blook no further\b|\bin today['’]s (?:fast[- ]paced|digital)\b|\bharness the power\b|\b(?:oops|whoops|uh[- ]oh)\b|\bsuccessfully!/i;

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

/**
 * @param {string} phrase
 * @returns {string}
 */
function slopRemediation(phrase) {
  if (/^(?:oops|whoops|uh)/i.test(phrase)) {
    return "Say what happened and how to fix it (\"Couldn't save the invoice. Check your connection and try again.\").";
  }
  if (/successfully/i.test(phrase)) {
    return "State the result plainly (\"Invoice sent\").";
  }
  return "Name the real object, outcome, or number for this product (\"Sync 3 calendars in one view\"), or document intentional brand voice with `guardrail-ignore no-ai-slop-copy: <reason>`.";
}

/**
 * Finds placeholder copy, emoji in UI text, and stock generated phrases.
 * @param {string[]} codeLines comment-masked source lines
 * @param {{ isJsxTsx: boolean, isHtml: boolean }} ctx
 * @returns {Array<{ severity: "warn", ruleId: string, sourceRule: string, lineIndex: number, message: string, remediation: string }>}
 */
export function findUiCopyIssues(codeLines, { isJsxTsx, isHtml }) {
  const findings = [];
  if (!isJsxTsx && !isHtml) return findings;

  let inTextRun = false;
  for (let i = 0; i < codeLines.length; i += 1) {
    const line = codeLines[i];
    const texts = visibleTextOnLine(codeLines, i, { isJsxTsx, inTextRun });
    // The next line continues text content after an opening tag or another bare text line.
    inTextRun = ENDS_WITH_TAG_RE.test(line) || (inTextRun && BARE_TEXT_LINE_RE.test(line));
    if (texts.length === 0) continue;

    const placeholder = texts.map((t) => PLACEHOLDER_COPY_RE.exec(t)).find(Boolean);
    if (placeholder) {
      findings.push({
        severity: "warn",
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
        severity: "warn",
        ruleId: "no-emoji-in-ui-copy",
        sourceRule: "ui-copy.md",
        lineIndex: i,
        message: `Emoji ${emoji[0]} in UI text reads as decoration, and screen readers announce it by name.`,
        remediation: "Remove it, or place the shared icon primitive with `aria-hidden` next to the text; document intentional use with `guardrail-ignore no-emoji-in-ui-copy: <reason>`.",
      });
    }

    const slop = texts.map((t) => AI_SLOP_COPY_RE.exec(t)).find(Boolean);
    if (slop) {
      findings.push({
        severity: "warn",
        ruleId: "no-ai-slop-copy",
        sourceRule: "ui-copy.md",
        lineIndex: i,
        message: `"${slop[0]}" is stock phrasing that says nothing specific to this product or situation.`,
        remediation: slopRemediation(slop[0]),
      });
    }
  }
  return findings;
}
