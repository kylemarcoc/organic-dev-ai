/**
 * Prose AI-slop checks (`prose-writing.md`) for Markdown, commit and PR messages, and Claude's replies.
 * Both rules are Tier 1 blocks:
 * - `no-ai-slop-prose`: phrases that are almost never anything but generated filler
 *   ("delve", "It's important to note", "Great question!", "I hope this helps", "As an AI language model").
 * - `prose-ai-tell`: overused words and shapes ("crucial", "moreover", "genuinely", "studies show",
 *   "not a X, but a Y", em-dash chains). Where one is the exact word, `guardrail-ignore prose-ai-tell` keeps it.
 *
 * Code fences, inline code, HTML comments, and double-quoted spans are masked first, so docs and
 * replies can quote a phrase as an example. Rule-of-three lists are left to review: a pattern cannot
 * tell them from an ordinary list.
 */

import { hasValidIgnore } from "./tokenizer.mjs";

const SOURCE_RULE = "prose-writing.md";
const APOS = "['’]";

/** Each entry: [pattern, what is wrong (or `null`), how to fix it]. Patterns run per masked line. */
const BLOCK_PATTERNS = [
  [/\bdelv(?:e|es|ed|ing)\b/i, "is a stock LLM verb", 'Say what you did or found ("This section covers", "We traced").'],
  [/\btapestr(?:y|ies)\b/i, "is a stock LLM metaphor", "Name the actual parts or relationship."],
  [
    new RegExp(String.raw`\bit(?:${APOS}s| is) (?:important|worth|crucial|essential) (?:to note|noting|mentioning|to mention)\b`, "i"),
    "is filler before the point",
    "Delete it and state the point.",
  ],
  [
    new RegExp(String.raw`\bin today${APOS}s (?:fast[- ]paced|digital|ever[- ]changing|rapidly[- ]evolving)\b`, "i"),
    "is a stock opener",
    "Start with the specific problem or fact.",
  ],
  [/\b(?:stands?|serves?) as a testament\b/i, "is inflated language", "State the concrete result it points to."],
  [/\bplays? an? (?:vital|pivotal|crucial|key|critical) role\b/i, "is inflated language", "Say what it does."],
  [
    /\bunderscor(?:es|ing) (?:its|the|their) (?:importance|significance)\b/i,
    "asserts importance without showing it",
    "Show the consequence instead.",
  ],
  [
    /\bemphasi[sz]ing the (?:significance|importance)\b|\breflecting the continued relevance\b/i,
    "is a tacked-on importance claim",
    "Delete it, or state the specific effect.",
  ],
  [/\bit could be argued\b/i, "is an empty hedge", "Make the argument, or attribute it to someone."],
  [new RegExp(String.raw`\bhere${APOS}s the kicker\b`, "i"), "is a hook cliché", "State the point directly."],
  [/\bI hope this (?:email|message|note) finds you well\b/i, "is a stock email opener", "Open with the reason you are writing."],
  [
    new RegExp(String.raw`(?:^|[.!?]\s+)(?:that${APOS}s an? |what an? )?(?:great|excellent|fantastic|good) question[!.,]`, "i"),
    "is a sycophantic opener",
    "Answer the question.",
  ],
  [/^\s*(?:[-*>]\s*)?(?:certainly|absolutely|of course)!/i, "is a chatbot opener", "Start with the answer."],
  [/\bI hope (?:this|that) helps\b/i, "is a chatbot closer", "End after the last useful sentence."],
  [
    /\blet me know if you have any (?:other |further |more )?questions\b/i,
    "is a chatbot closer",
    "End after the last useful sentence, or ask the specific question you need answered.",
  ],
  [/\bin conclusion\b/i, "is an essay-template closer", "Cut the recap, or give the decision or next step."],
  [
    new RegExp(String.raw`\bit${APOS}s not just\b[^.!?]{1,60}?[,;:—–-]\s*it${APOS}s\b`, "i"),
    'is the "not just X, it\'s Y" template',
    "Say what it is in one plain clause.",
  ],
  [/\bas an AI language model\b/i, "is leftover chatbot text", "Delete it."],
  [
    /\b(?:as of|up to) my (?:last|latest|most recent) (?:training|knowledge) (?:update|cutoff|cut-off|data)\b/i,
    "is leftover chatbot text",
    "Delete it, or give a dated source.",
  ],
];

const TELL_PATTERNS = [
  [
    /\b(?:underscor(?:e|es|ed|ing)|pivotal|crucial(?:ly)?|moreover|furthermore|genuinely|honestly|roughly|foster(?:s|ed|ing)?|multifaceted|universally|leverag(?:e|es|ed|ing))\b/i,
    "is an overused LLM word here unless it is the precise one",
    'Use the plain word ("shows", "key", "also", "about", "use"), or keep it if nothing else is exact.',
  ],
  [
    /\b(?:experts|studies|research(?:ers)?) (?:say|says|show|shows|suggest|suggests|agree)\b/i,
    "is a vague attribution",
    "Cite the source, or drop the claim.",
  ],
  // The correction template, an article on both sides ("not a tool, but a partner");
  // "not ready, but it compiles" and "not finished, but the tests run" are ordinary English.
  [
    /\bnot (?:just |only |merely )?(?:an? |the )\w+(?: \w+)?, but (?:an? |the )/i,
    'is the "not X, but Y" correction template',
    "State what it is directly.",
  ],
  [/—[^—\n]*—[^—\n]*—/, null, "Split it into sentences, or use commas or parentheses."],
  [/^\s*in summary,/i, "is an essay-template closer", "Cut the recap, or give the decision or next step."],
];

/**
 * Blanks code fences, inline code, HTML comments, and double-quoted spans, keeping line count and columns.
 * @param {string[]} lines
 * @returns {string[]}
 */
export function maskProseLines(lines) {
  const out = [];
  let fence = null;
  let inComment = false;
  for (const raw of lines) {
    const fenceOpen = /^\s*(`{3,}|~{3,})/.exec(raw);
    if (fence) {
      if (fenceOpen && fenceOpen[1][0] === fence[0] && fenceOpen[1].length >= fence.length) fence = null;
      out.push("");
      continue;
    }
    if (fenceOpen) {
      fence = fenceOpen[1];
      out.push("");
      continue;
    }
    let line = raw;
    if (inComment) {
      const end = line.indexOf("-->");
      if (end === -1) {
        out.push("");
        continue;
      }
      line = " ".repeat(end + 3) + line.slice(end + 3);
      inComment = false;
    }
    const blank = (m) => " ".repeat(m.length);
    line = line.replace(/<!--[\s\S]*?-->/g, blank);
    const open = line.indexOf("<!--");
    if (open !== -1) {
      line = line.slice(0, open);
      inComment = true;
    }
    line = line.replace(/(`+)[^`]*?\1/g, blank).replace(/"[^"\n]*"|“[^”\n]*”/g, blank);
    out.push(line);
  }
  return out;
}

/**
 * Finds prose AI-slop in Markdown or plain message text; every finding blocks.
 * @param {string} text
 * @returns {Array<{ severity: "block", ruleId: string, sourceRule: string, lineIndex: number, message: string, remediation: string }>}
 */
export function findProseIssues(text) {
  const lines = text.split(/\r?\n/);
  const masked = maskProseLines(lines);
  const findings = [];
  const rules = [
    ["no-ai-slop-prose", BLOCK_PATTERNS],
    ["prose-ai-tell", TELL_PATTERNS],
  ];

  for (let i = 0; i < masked.length; i += 1) {
    if (!masked[i].trim()) continue;
    for (const [ruleId, patterns] of rules) {
      for (const [re, problem, fix] of patterns) {
        const m = re.exec(masked[i]);
        if (!m) continue;
        if (hasValidIgnore(lines, i, ruleId)) break;
        const phrase = m[0].replace(/^[\s.!?>*-]+/, "").trim();
        findings.push({
          severity: "block",
          ruleId,
          sourceRule: SOURCE_RULE,
          lineIndex: i,
          // A `null` problem marks a shape whose matched span is too long to quote usefully.
          message: problem === null ? "The line chains three or more em-dashes." : `"${phrase}" ${problem}.`,
          remediation: `${fix} Quote it or mark a deliberate use with \`guardrail-ignore ${ruleId}: <reason>\`.`,
        });
        break;
      }
    }
  }
  return findings;
}

/**
 * Formats prose findings for a non-file source (a commit message, a PR body, a reply).
 * @param {string} label
 * @param {ReturnType<typeof findProseIssues>} findings
 * @returns {string[]}
 */
export function describeProseIssues(label, findings) {
  return findings.map(
    (f) => `[BLOCK][${f.ruleId} | ${f.sourceRule}] ${label} line ${f.lineIndex + 1}: ${f.message} Fix: ${f.remediation}`,
  );
}
