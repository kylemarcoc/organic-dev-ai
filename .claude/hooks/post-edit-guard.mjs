#!/usr/bin/env node
/**
 * Claude Code PostToolUse Static Code Guardrail Hook
 *
 * Runs fast, zero-dependency static checks on edited/written files mapped to `.claude/rules/*.md`.
 *
 * Tiered enforcement:
 * - Tier 1 (block): High-confidence security/correctness violations -> exits 2 with feedback on stderr
 * - Tier 2 (warn):  Softer heuristics -> exits 0 with structured JSON `hookSpecificOutput.additionalContext`
 *
 * Inline escape hatch (same or preceding line, non-empty reason required):
 *   // guardrail-ignore <rule-id>: <reason>
 *   /* guardrail-ignore <rule-id>: <reason> *\/
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MAX_FILE_BYTES = 512 * 1024;

const SKIPPED_PATH_SEGMENTS = [
  /(?:^|\/)node_modules\//i,
  /(?:^|\/)dist\//i,
  /(?:^|\/)build\//i,
  /(?:^|\/)\.git\//i,
  /(?:^|\/)\.claude\/hooks\//i,
];

const JS_TS_RE = /\.(?:ts|tsx|js|jsx|mjs|cjs)$/i;
const TS_ONLY_RE = /\.(?:ts|tsx)$/i;
const JSX_TSX_RE = /\.(?:tsx|jsx)$/i;
const HTML_RE = /\.html$/i;
const CSS_RE = /\.css$/i;
const ENV_TEMPLATE_RE = /(?:^|\/)\.env\.(?:example|sample|template)$/i;
const TEST_FILE_RE = /(?:\.(?:test|spec)\.[^./]+$|(?:^|\/)(?:tests|e2e)\/)/i;

const SECRET_PATTERNS = [
  /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b/,
  /\bghp_[A-Za-z0-9]{30,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{35}\b/,
  /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/,
];

const DYNAMIC_TAILWIND_RE =
  /`[^`]*\b(?:text|bg|border|p|px|py|pt|pr|pb|pl|m|mx|my|mt|mr|mb|ml|w|h|gap|grid-cols|col-span|ring|outline|from|via|to)-\$\{/;

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Checks whether a line or its preceding line carries a valid reason-bearing ignore directive.
 * @param {string[]} lines
 * @param {number} index
 * @param {string} ruleId
 * @returns {boolean}
 */
function hasValidIgnore(lines, index, ruleId) {
  const directiveRe = new RegExp(`guardrail-ignore\\s+${escapeRegex(ruleId)}\\s*:(.*)$`);
  for (const candidateIdx of [index, index - 1]) {
    if (candidateIdx < 0 || candidateIdx >= lines.length) continue;
    const match = lines[candidateIdx].match(directiveRe);
    if (!match) continue;
    const reason = match[1].replace(/\*\/\s*$/, "").replace(/-->\s*$/, "").trim();
    if (reason.length > 0) {
      return true;
    }
  }
  return false;
}

/**
 * Strips a trailing `// ...` comment outside quotes so comment prose does not trigger code checks.
 * @param {string} line
 * @returns {string}
 */
function stripInlineLineComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote) {
      if (ch === "\\" && i + 1 < line.length) {
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "/" && line[i + 1] === "/") {
      return line.slice(0, i);
    }
  }
  return line;
}

/**
 * Computes per-line block-comment state for C-style `/* ... *\/` and HTML `<!-- ... -->` comments.
 * Returns lines with block comments masked out so code patterns skip commented blocks cleanly.
 * @param {string[]} lines
 * @param {boolean} isHtml
 * @returns {string[]}
 */
function maskBlockComments(lines, isHtml) {
  const openToken = isHtml ? "<!--" : "/*";
  const closeToken = isHtml ? "-->" : "*/";
  let inBlock = false;

  return lines.map((line) => {
    let result = "";
    let i = 0;
    while (i < line.length) {
      if (inBlock) {
        const closeIdx = line.indexOf(closeToken, i);
        if (closeIdx === -1) {
          break;
        }
        i = closeIdx + closeToken.length;
        inBlock = false;
        continue;
      }
      const openIdx = line.indexOf(openToken, i);
      if (openIdx === -1) {
        result += line.slice(i);
        break;
      }
      result += line.slice(i, openIdx);
      i = openIdx + openToken.length;
      inBlock = true;
    }
    return result;
  });
}

/**
 * Checks whether a `target="_blank"` attribute on `lines[index]` is paired with `noopener`
 * within the same HTML/JSX opening tag window.
 * @param {string[]} maskedLines
 * @param {number} index
 * @returns {boolean}
 */
function hasNoopenerInTagWindow(maskedLines, index) {
  const start = Math.max(0, index - 3);
  const end = Math.min(maskedLines.length - 1, index + 3);
  const windowText = maskedLines.slice(start, end + 1).join(" ");
  const blankIdx = windowText.search(/target\s*=\s*["']_blank["']/);
  if (blankIdx === -1) return true;

  const tagStart = windowText.lastIndexOf("<", blankIdx);
  const tagEnd = windowText.indexOf(">", blankIdx);
  const tagSlice = windowText.slice(
    tagStart === -1 ? 0 : tagStart,
    tagEnd === -1 ? windowText.length : tagEnd + 1,
  );
  return /\bnoopener\b/i.test(tagSlice);
}

const FEATURE_LAYER_PATH_RE = /^(.*(?:^|\/)src)\/(shared|features)\/(.+)$/;
const SCHEMA_FILE_RE = /\.schemas?\.(?:ts|js|mts|cts|mjs|cjs)$/i;
const BARREL_INDEX_RE = /(?:^|\/)index\.(?:ts|tsx|js|jsx|mts|cts|mjs|cjs)$/i;
const REACT_IMPORT_RE = /^react(?:-dom)?(?:\/|$)/;
const WILDCARD_BARREL_RE = /\bexport\s+\*\s+from\s*["'][^"']+["']/;
const RAW_FETCH_CALL_RE = /(?:^|[^\w$.])fetch\s*\(|\b(?:window|globalThis)\.fetch\s*\(/;
const RHF_INLINE_VALIDATION_RULE_RE =
  /\b(?:required|min|max|minLength|maxLength|pattern|validate)\s*:/;

/**
 * Scans forward from `openIdx` (which must point at `(`, `{`, or `[`) to find the matching
 * closing delimiter while respecting quoted string literals. Returns `-1` if unbalanced.
 * @param {string} text
 * @param {number} openIdx
 * @param {string} openChar
 * @param {string} closeChar
 * @returns {number}
 */
function findMatchingDelimiter(text, openIdx, openChar, closeChar) {
  let depth = 0;
  let quote = null;
  for (let i = openIdx; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === "\\" && i + 1 < text.length) {
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === openChar) {
      depth += 1;
    } else if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
    }
  }
  return -1;
}

/**
 * Checks whether a `useFieldArray` `fields.map((field, index) => ...)` block uses its array
 * `index` parameter as the root JSX `key={index}` prop. Returns the offending line index or `-1`.
 * @param {string[]} codeLines
 * @param {number} startIdx
 * @returns {number}
 */
function findRhfFieldArrayIndexKeyLine(codeLines, startIdx) {
  const mapMatch = codeLines[startIdx].match(/\bfields\.map\s*\(\s*\(\s*[^,)]+,\s*(\w+)\s*\)/);
  if (!mapMatch) return -1;

  const indexIdent = mapMatch[1];
  const mapEndCol = (mapMatch.index ?? 0) + mapMatch[0].length;
  const maxLine = Math.min(codeLines.length - 1, startIdx + 5);

  for (let idx = startIdx; idx <= maxLine; idx += 1) {
    const slice = idx === startIdx ? codeLines[idx].slice(mapEndCol) : codeLines[idx];
    const keyMatch = slice.match(/\bkey\s*=\s*\{([^}]+)\}/);
    if (!keyMatch) continue;
    return keyMatch[1].trim() === indexIdent ? idx : -1;
  }
  return -1;
}

/**
 * Checks whether a `useForm(...)` invocation starting on `startIdx` omits both `defaultValues`
 * and `values` (skipping non-call references, variable configs, and object spreads).
 * @param {string[]} codeLines
 * @param {number} startIdx
 * @returns {boolean}
 */
function isUseFormMissingDefaults(codeLines, startIdx) {
  const line = codeLines[startIdx];
  const callRe = /(?<![.\w$])useForm\b/g;

  for (const match of line.matchAll(callRe)) {
    const pos = match.index ?? 0;
    const before = line.slice(0, pos);
    if (/\bfunction\s+$/.test(before) || /\b(?:import|export)\b/.test(before)) {
      continue;
    }

    const windowText = [
      line.slice(pos + "useForm".length),
      ...codeLines.slice(startIdx + 1, Math.min(codeLines.length, startIdx + 20)),
    ].join("\n");

    let cursor = 0;
    while (cursor < windowText.length && /\s/.test(windowText[cursor])) cursor += 1;

    // Skip optional TypeScript generic type arguments: useForm<FormInput, ...>(...)
    if (windowText[cursor] === "<") {
      let angleDepth = 0;
      let quote = null;
      while (cursor < windowText.length) {
        const ch = windowText[cursor];
        if (quote) {
          if (ch === "\\" && cursor + 1 < windowText.length) {
            cursor += 2;
            continue;
          }
          if (ch === quote) quote = null;
        } else if (ch === '"' || ch === "'" || ch === "`") {
          quote = ch;
        } else if (ch === "<") {
          angleDepth += 1;
        } else if (ch === ">" && windowText[cursor - 1] !== "=") {
          angleDepth -= 1;
          if (angleDepth === 0) {
            cursor += 1;
            break;
          }
        }
        cursor += 1;
      }
      while (cursor < windowText.length && /\s/.test(windowText[cursor])) cursor += 1;
    }

    if (windowText[cursor] !== "(") {
      continue;
    }

    const closeParen = findMatchingDelimiter(windowText, cursor, "(", ")");
    if (closeParen === -1) {
      continue;
    }

    const args = windowText.slice(cursor + 1, closeParen).trim();
    if (!args) {
      return true;
    }

    if (args.startsWith("{") && args.endsWith("}")) {
      if (/(?:^|[{,\s])\.\.\./.test(args)) {
        continue;
      }
      if (!/(?:^|[{,\s])(?:defaultValues|values)(?:\s*[:,}]|\s*$)/.test(args)) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Checks whether a `register(name, { ... })` call on `startIdx` passes inline validation rules
 * (`required`, `min`, `max`, `minLength`, `maxLength`, `pattern`, `validate`).
 * @param {string[]} codeLines
 * @param {number} startIdx
 * @returns {boolean}
 */
function hasRhfInlineValidationRules(codeLines, startIdx) {
  const line = codeLines[startIdx];
  const regRe =
    /(?:(?:^|\.\.\.|[^\w$.])register|\b(?:form|methods)\.register)\s*\(\s*[^,)]+,\s*\{/g;

  for (const match of line.matchAll(regRe)) {
    const braceStartInLine = (match.index ?? 0) + match[0].length - 1;
    const windowText = [
      line.slice(braceStartInLine),
      ...codeLines.slice(startIdx + 1, Math.min(codeLines.length, startIdx + 12)),
    ].join("\n");
    const closeBrace = findMatchingDelimiter(windowText, 0, "{", "}");
    const optionsSlice = closeBrace === -1 ? windowText : windowText.slice(0, closeBrace + 1);
    if (RHF_INLINE_VALIDATION_RULE_RE.test(optionsSlice)) {
      return true;
    }
  }

  return false;
}

/**
 * Detects whether a normalized file path lives inside a feature-first `src/shared/` or
 * `src/features/<name>/` layer. Returns `null` for `src/app/` or non-feature-based layouts.
 * @param {string} normalizedPath
 * @returns {{
 *   layer: "shared" | "features",
 *   featureName: string | null,
 *   subLayer: string | null,
 *   relFromSrc: string,
 *   isSchemaFile: boolean,
 *   isBarrelIndex: boolean,
 * } | null}
 */
function detectFeatureLayer(normalizedPath) {
  const match = normalizedPath.match(FEATURE_LAYER_PATH_RE);
  if (!match) return null;
  const layer = /** @type {"shared" | "features"} */ (match[2]);
  const rest = match[3];
  const relFromSrc = `${layer}/${rest}`;
  const parts = rest.split("/");
  const isSchemaFile = SCHEMA_FILE_RE.test(normalizedPath);
  const isBarrelIndex = BARREL_INDEX_RE.test(normalizedPath);

  if (layer === "shared") {
    const subLayer = parts.length >= 2 && parts[0] ? parts[0] : null;
    return { layer, featureName: null, subLayer, relFromSrc, isSchemaFile, isBarrelIndex };
  }
  const featureName = parts.length >= 2 && parts[0] ? parts[0] : null;
  const subLayer = parts.length >= 3 && parts[1] ? parts[1] : null;
  return { layer, featureName, subLayer, relFromSrc, isSchemaFile, isBarrelIndex };
}

/**
 * Extracts static and dynamic module import specifiers from a comment-stripped JS/TS line.
 * @param {string} codeLine
 * @returns {string[]}
 */
function extractImportSpecifiers(codeLine) {
  const specifiers = new Set();
  const patterns = [
    /(?:^\s*|[;{}]\s*|\b(?:import|export)\b[^"']*?)\bfrom\s*["']([^"']+)["']/g,
    /(?:^\s*|;\s*)import\s+["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];
  for (const re of patterns) {
    for (const match of codeLine.matchAll(re)) {
      if (match[1]) {
        specifiers.add(match[1]);
      }
    }
  }
  return [...specifiers];
}

/**
 * Resolves a relative (`./`, `../`) or `@/` import specifier to a feature-first target layer.
 * @param {string} specifier
 * @param {{ layer: "shared" | "features", featureName: string | null, relFromSrc: string }} fileLayer
 * @returns {{ layer: "app" | "features" | "shared", featureName: string | null } | null}
 */
function resolveImportTarget(specifier, fileLayer) {
  const cleanSpec = specifier.replace(/[?#].*$/, "");
  let targetRel = null;

  if (cleanSpec.startsWith("@/")) {
    targetRel = path.posix.normalize(cleanSpec.slice(2));
  } else if (cleanSpec.startsWith("./") || cleanSpec.startsWith("../")) {
    const fileDir = path.posix.dirname(fileLayer.relFromSrc);
    targetRel = path.posix.join(fileDir, cleanSpec);
  } else {
    return null;
  }

  if (!targetRel || targetRel === ".." || targetRel.startsWith("../")) {
    return null;
  }

  if (targetRel === "app" || targetRel.startsWith("app/")) {
    return { layer: "app", featureName: null, subLayer: null };
  }
  if (targetRel === "shared" || targetRel.startsWith("shared/")) {
    const rest = targetRel.slice("shared/".length);
    const subLayer = rest ? rest.split("/")[0] || null : null;
    return { layer: "shared", featureName: null, subLayer };
  }
  if (targetRel === "features" || targetRel.startsWith("features/")) {
    const rest = targetRel.slice("features/".length);
    const parts = rest ? rest.split("/") : [];
    const featureName = parts[0] || null;
    const subLayer = parts.length >= 2 ? parts[1] || null : null;
    return { layer: "features", featureName, subLayer };
  }
  return null;
}

/**
 * Evaluates a file's contents against tiered deterministic guardrails.
 * @param {string} filePath
 * @param {string} content
 * @returns {{
 *   skipped: boolean,
 *   skipReason?: string,
 *   blocking: Array<{ruleId: string, severity: "block", sourceRule: string, line: number, message: string, remediation: string}>,
 *   warnings: Array<{ruleId: string, severity: "warn", sourceRule: string, line: number, message: string, remediation: string}>
 * }}
 */
export function evaluatePostEdit(filePath, content) {
  if (!filePath || typeof filePath !== "string" || typeof content !== "string") {
    return { skipped: true, skipReason: "invalid-input", blocking: [], warnings: [] };
  }

  const normalized = filePath.replace(/\\/g, "/");
  if (SKIPPED_PATH_SEGMENTS.some((re) => re.test(normalized))) {
    return { skipped: true, skipReason: "excluded-path", blocking: [], warnings: [] };
  }

  const isJsTs = JS_TS_RE.test(normalized);
  const isTsOnly = TS_ONLY_RE.test(normalized);
  const isJsxTsx = JSX_TSX_RE.test(normalized);
  const isHtml = HTML_RE.test(normalized);
  const isCss = CSS_RE.test(normalized);
  const isEnvTemplate = ENV_TEMPLATE_RE.test(normalized);
  const isTestFile = isJsTs && TEST_FILE_RE.test(normalized);
  const usesTanStackQuery = isJsTs && /@tanstack\/(?:react-)?query\b/.test(content);
  const usesReactHookForm = isJsTs && /["']react-hook-form["']/.test(content);
  const usesRhfFieldArray = usesReactHookForm && /\buseFieldArray\b/.test(content);
  const usesZod = isJsTs && /["']zod(?:\/[^"']*)?["']/.test(content);
  const featureLayer = isJsTs && !isTestFile ? detectFeatureLayer(normalized) : null;

  if (!isJsTs && !isHtml && !isCss && !isEnvTemplate) {
    return { skipped: true, skipReason: "unsupported-extension", blocking: [], warnings: [] };
  }

  const lines = content.split(/\r?\n/);
  const maskedLines = maskBlockComments(lines, isHtml);
  const codeLines = isJsTs ? maskedLines.map((line) => stripInlineLineComment(line)) : maskedLines;
  const usesRhfResolver =
    usesReactHookForm && codeLines.some((line) => /\bresolver\s*:/.test(line));

  const blocking = [];
  const warnings = [];

  const record = (severity, ruleId, sourceRule, lineIndex, message, remediation) => {
    if (hasValidIgnore(lines, lineIndex, ruleId)) {
      return;
    }
    const finding = {
      ruleId,
      severity,
      sourceRule,
      line: lineIndex + 1,
      message,
      remediation,
    };
    if (severity === "block") {
      blocking.push(finding);
    } else {
      warnings.push(finding);
    }
  };

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i];
    const codeLine = codeLines[i];

    // --- Tier 1: Blocking ---

    // 1. no-hardcoded-secrets (applies to raw lines including comments & .env.example)
    if (SECRET_PATTERNS.some((re) => re.test(rawLine))) {
      record(
        "block",
        "no-hardcoded-secrets",
        "security.md",
        i,
        "Potential hardcoded secret or private key detected.",
        "Move the secret to an untracked `.env` file and use a safe placeholder in `.env.example` or fixtures.",
      );
    }

    // 2. no-ts-ignore (checks raw line because directives live in comments)
    if (isJsTs && /@ts-ignore\b/.test(rawLine)) {
      record(
        "block",
        "no-ts-ignore",
        "typescript-javascript.md",
        i,
        "`@ts-ignore` suppresses type errors silently.",
        "Fix the underlying type error, or use `@ts-expect-error` with an explanation of the invariant.",
      );
    }

    // 3. no-disable-react-hooks (checks raw line because ESLint disable directives live in comments)
    if (
      isJsTs &&
      /(?:\/\/|\/\*)\s*eslint-disable(?:-(?:next-)?line)?\b[^\r\n]*\breact-hooks\/(?:exhaustive-deps|rules-of-hooks)\b/.test(
        rawLine,
      )
    ) {
      record(
        "block",
        "no-disable-react-hooks",
        "react-vite.md",
        i,
        "Disabling `react-hooks` ESLint rules hides stale-closure or hook-order bugs.",
        "Fix the underlying hook structure or dependency array instead of disabling `react-hooks/*`.",
      );
    }

    // 3b. no-disable-tanstack-query (checks raw line because ESLint disable directives live in comments)
    if (
      isJsTs &&
      /(?:\/\/|\/\*)\s*eslint-disable(?:-(?:next-)?line)?\b[^\r\n]*@tanstack\/query\//.test(rawLine)
    ) {
      record(
        "block",
        "no-disable-tanstack-query",
        "tanstack-query.md",
        i,
        "Disabling `@tanstack/query/*` ESLint rules hides stale query keys or unstable client bugs.",
        "Fix the query key dependencies or QueryClient initialization instead of disabling `@tanstack/query/*`.",
      );
    }

    if (!codeLine.trim()) {
      continue;
    }

    // 4. no-async-use-effect
    if (isJsTs && /\buse(?:Layout)?Effect\s*\(\s*async\b/.test(codeLine)) {
      record(
        "block",
        "no-async-use-effect",
        "react-vite.md",
        i,
        "Passing an `async` callback directly to `useEffect`/`useLayoutEffect` returns a Promise instead of a cleanup function.",
        "Define and invoke an async helper inside the effect body, and cancel in-flight work in the cleanup function.",
      );
    }

    // 4b. no-tanstack-v4-positional-args
    if (
      usesTanStackQuery &&
      /(?:\buse(?:Suspense)?(?:Infinite)?Query\s*\(\s*\[|\binvalidateQueries\s*\(\s*\[)/.test(codeLine)
    ) {
      record(
        "block",
        "no-tanstack-v4-positional-args",
        "tanstack-query.md",
        i,
        "Positional array arguments were removed in TanStack Query v5.",
        "Use the single-object v5 signature (e.g., `useQuery({ queryKey: [...], queryFn })` or `invalidateQueries({ queryKey: [...] })`).",
      );
    }

    // 4c. no-rhf-v6-ref-register
    if (
      usesReactHookForm &&
      /\bref\s*=\s*\{\s*(?:(?:form|methods)\.)?register(?:\s*\([^)]*\))?\s*\}/.test(codeLine)
    ) {
      record(
        "block",
        "no-rhf-v6-ref-register",
        "react-hook-form.md",
        i,
        "Passing `ref={register}` was removed in React Hook Form v7.",
        'Spread `{...register("fieldName")}` on native inputs, or use `<Controller>` for custom controlled components.',
      );
    }

    // 4d. no-rhf-field-array-index-key
    if (usesRhfFieldArray) {
      const indexKeyLine = findRhfFieldArrayIndexKeyLine(codeLines, i);
      if (indexKeyLine !== -1) {
        record(
          "block",
          "no-rhf-field-array-index-key",
          "react-hook-form.md",
          indexKeyLine,
          "Using the array `index` as `key` in a `useFieldArray` list corrupts field state on insert, remove, or reorder.",
          "Use React Hook Form's generated `key={field.id}` on each rendered field-array item.",
        );
      }
    }

    // 4e. no-zod-any
    if (usesZod && /\bz\.any\s*\(/.test(codeLine)) {
      record(
        "block",
        "no-zod-any",
        "zod.md",
        i,
        "`z.any()` disables runtime boundary validation.",
        "Use `z.unknown()` with explicit narrowing or define a concrete Zod schema.",
      );
    }

    // 4f. no-zod-coerce-boolean
    if (usesZod && /\bz\.coerce\.boolean\s*\(/.test(codeLine)) {
      record(
        "block",
        "no-zod-coerce-boolean",
        "zod.md",
        i,
        '`z.coerce.boolean()` coerces non-empty strings like `"false"` and `"0"` to `true`.',
        "Use Zod v4 `z.stringbool()` for string/env flags or explicit boolean parsing.",
      );
    }

    // 5. no-unsafe-dom-sink
    if (isJsTs || isHtml) {
      if (/\bdangerouslySetInnerHTML\b/.test(codeLine)) {
        const nearby = lines.slice(Math.max(0, i - 2), i + 1).join("\n");
        if (!/DOMPurify\.sanitize\s*\(/.test(nearby)) {
          record(
            "block",
            "no-unsafe-dom-sink",
            "security.md",
            i,
            "`dangerouslySetInnerHTML` used without visible `DOMPurify.sanitize(...)`.",
            "Render plain text/JSX instead, or sanitize immediately before the sink with DOMPurify.",
          );
        }
      } else if (
        /\.(?:innerHTML|outerHTML)\s*=/.test(codeLine) ||
        /\bdocument\.write\s*\(/.test(codeLine) ||
        /(?<![.\w$])eval\s*\(/.test(codeLine) ||
        /\b(?:window|globalThis)\.eval\s*\(/.test(codeLine) ||
        /\bnew\s+Function\s*\(/.test(codeLine)
      ) {
        record(
          "block",
          "no-unsafe-dom-sink",
          "security.md",
          i,
          "Unsafe DOM/code execution sink detected (`innerHTML`, `outerHTML`, `document.write`, `eval`, or `new Function`).",
          "Replace with safe DOM APIs (`textContent`, JSX) or structured parsing instead of dynamic code execution.",
        );
      }
    }

    // 4. no-javascript-url
    if (
      (isJsTs || isHtml) &&
      (/\bhref\s*=\s*["'`]\s*javascript:/i.test(codeLine) ||
        /\b(?:window\.)?location(?:\.href)?\s*=\s*["'`]\s*javascript:/i.test(codeLine))
    ) {
      record(
        "block",
        "no-javascript-url",
        "security.md",
        i,
        "`javascript:` URL scheme is forbidden.",
        "Use a `<button>` click handler or validate URLs against safe protocols (`https:`, `http:`, `mailto:`).",
      );
    }

    // 5. no-wait-for-timeout
    if (isTestFile && /\.waitForTimeout\s*\(/.test(codeLine)) {
      record(
        "block",
        "no-wait-for-timeout",
        "testing.md",
        i,
        "Arbitrary sleep `waitForTimeout(...)` causes flaky tests.",
        "Use Playwright web-first auto-waiting assertions (`expect(locator).toBeVisible()`) or explicit network/event waits.",
      );
    }

    // --- Tier 2: Warnings ---

    // 6. no-explicit-any
    if (isTsOnly && /(?::\s*any\b|\bas\s+any\b|<any>)/.test(codeLine)) {
      record(
        "warn",
        "no-explicit-any",
        "typescript-javascript.md",
        i,
        "Explicit `any` weakens type safety.",
        "Use `unknown` and narrow with type guards, discriminated unions, or schema validation.",
      );
    }

    // 7. no-empty-catch
    if (isJsTs) {
      const sameLineEmptyCatch = /\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(codeLine);
      let multiLineEmptyCatch = false;
      if (!sameLineEmptyCatch && /\bcatch\s*(?:\([^)]*\))?\s*\{\s*$/.test(codeLine)) {
        for (let next = i + 1; next < lines.length; next += 1) {
          const nextCode = stripInlineLineComment(maskedLines[next]).trim();
          if (!nextCode) continue;
          if (nextCode === "}") {
            multiLineEmptyCatch = true;
          }
          break;
        }
      }
      if (sameLineEmptyCatch || multiLineEmptyCatch) {
        record(
          "warn",
          "no-empty-catch",
          "typescript-javascript.md",
          i,
          "Empty `catch` block silently swallows errors.",
          "Recover intentionally, log/surface the error, or rethrow with context.",
        );
      }
    }

    // 8. no-unsafe-target-blank
    if (
      (isJsxTsx || isHtml) &&
      /\btarget\s*=\s*["']_blank["']/.test(codeLine) &&
      !hasNoopenerInTagWindow(maskedLines, i)
    ) {
      record(
        "warn",
        "no-unsafe-target-blank",
        "security.md",
        i,
        '`target="_blank"` used without `rel="noopener noreferrer"`.',
        'Add `rel="noopener noreferrer"` to external `_blank` links.',
      );
    }

    // 9. no-dynamic-tailwind-class
    if (isJsxTsx && DYNAMIC_TAILWIND_RE.test(codeLine)) {
      record(
        "warn",
        "no-dynamic-tailwind-class",
        "tailwind-css.md",
        i,
        "Dynamic Tailwind class construction via template literal may be purged in production builds.",
        "Use an explicit lookup object mapping variants to complete, static Tailwind class strings.",
      );
    }

    // 10. no-css-important
    if (isCss && /!important\b/i.test(codeLine)) {
      record(
        "warn",
        "no-css-important",
        "tailwind-css.md",
        i,
        "`!important` override breaks cascade predictability.",
        "Place styles inside an explicit `@layer` block or adjust selector specificity instead.",
      );
    }

    // 11. no-test-sleep
    if (isTestFile && /\bnew\s+Promise\s*\([^;]*\bsetTimeout\s*\(/.test(codeLine)) {
      record(
        "warn",
        "no-test-sleep",
        "testing.md",
        i,
        "Arbitrary `setTimeout` sleep detected in test file.",
        "Use fake timers or deterministic async assertions (`findBy*`, `waitFor`) instead.",
      );
    }

    // 12. no-unscoped-invalidate-queries
    if (usesTanStackQuery && /\.invalidateQueries\s*\(\s*\)/.test(codeLine)) {
      record(
        "warn",
        "no-unscoped-invalidate-queries",
        "tanstack-query.md",
        i,
        "Calling `invalidateQueries()` with no filter invalidates and refetches the entire query cache.",
        "Pass a targeted `{ queryKey: [...] }` filter, or document intentional full-cache invalidation with `guardrail-ignore`.",
      );
    }

    // 12b. no-unscoped-rhf-watch
    if (
      usesReactHookForm &&
      /(?:(?:^|\.\.\.|[^\w$.])watch\s*\(\s*\)|\b(?:form|methods)\.watch\s*\(\s*\))/.test(
        codeLine,
      ) &&
      !/\bfunction\s+watch\s*\(/.test(codeLine)
    ) {
      record(
        "warn",
        "no-unscoped-rhf-watch",
        "react-hook-form.md",
        i,
        "Calling `watch()` with no arguments subscribes the entire component to every field change.",
        "Use `useWatch({ control, name })` in an isolated child component, or `getValues()` for one-off reads.",
      );
    }

    // 12c. no-rhf-missing-default-values
    if (usesReactHookForm && isUseFormMissingDefaults(codeLines, i)) {
      record(
        "warn",
        "no-rhf-missing-default-values",
        "react-hook-form.md",
        i,
        "`useForm(...)` called without `defaultValues` (or reactive `values`).",
        "Provide typed `defaultValues` (or `values` for server-backed forms) to avoid uncontrolled-to-controlled warnings and broken `isDirty`/`reset()`.",
      );
    }

    // 12d. no-rhf-inline-rules-with-resolver
    if (usesRhfResolver && hasRhfInlineValidationRules(codeLines, i)) {
      record(
        "warn",
        "no-rhf-inline-rules-with-resolver",
        "react-hook-form.md",
        i,
        "Inline validation rules on `register(...)` are ignored by React Hook Form when a schema `resolver` is configured.",
        "Define validation constraints in the Zod schema passed to `zodResolver(...)`; keep only non-validation options like `valueAsNumber` or `disabled` in `register()`.",
      );
    }

    // 12e. no-zod-v3-deprecated-api
    if (
      usesZod &&
      (/\bz\.nativeEnum\s*\(/.test(codeLine) ||
        /\bz\.string\s*\(\s*\)\s*\.(?:email|url|uuid|cuid|cuid2|ulid|datetime|ip|cidr)\s*\(/.test(
          codeLine,
        ) ||
        /\.merge\s*\(\s*(?:z\.object\s*\(|[A-Za-z_$][\w$]*Schema\b)/.test(codeLine))
    ) {
      record(
        "warn",
        "no-zod-v3-deprecated-api",
        "zod.md",
        i,
        "Deprecated Zod v3 API detected (`z.nativeEnum`, chained `z.string().email()/url()/uuid()/datetime()`, or `.merge()`).",
        "Use Zod v4 equivalents: `z.enum(...)`, top-level `z.email()`/`z.url()`/`z.uuid()`/`z.iso.datetime()`, and `.extend(...)`.",
      );
    }

    // 12f. no-zod-passthrough
    if (
      usesZod &&
      (/\bz\.looseObject\s*\(/.test(codeLine) || /\.passthrough\s*\(\s*\)/.test(codeLine))
    ) {
      record(
        "warn",
        "no-zod-passthrough",
        "zod.md",
        i,
        "Passthrough / loose object schema forwards unvalidated unknown keys through the boundary.",
        "Prefer default stripped `z.object(...)` or `z.strictObject(...)`, or document intentional passthrough with `guardrail-ignore`.",
      );
    }

    // 13–18. Feature-based architecture layer, cross-feature & intra-slice boundaries
    if (featureLayer) {
      const specifiers = extractImportSpecifiers(codeLine);

      for (const specifier of specifiers) {
        // 16. no-react-in-pure-module
        if (
          (featureLayer.subLayer === "lib" || featureLayer.isSchemaFile) &&
          REACT_IMPORT_RE.test(specifier)
        ) {
          record(
            "warn",
            "no-react-in-pure-module",
            "architecture.md",
            i,
            `Pure ${featureLayer.isSchemaFile ? "schema" : "`lib/`"} module should not import React (\`${specifier}\`).`,
            "Keep schemas and `lib/` helpers framework-free; move React bindings into `hooks/` or `components/`.",
          );
          continue;
        }

        const target = resolveImportTarget(specifier, featureLayer);
        if (!target) continue;

        if (
          (featureLayer.layer === "shared" &&
            (target.layer === "features" || target.layer === "app")) ||
          (featureLayer.layer === "features" && target.layer === "app")
        ) {
          // 13. no-upward-layer-import (Tier 1: block)
          record(
            "block",
            "no-upward-layer-import",
            "architecture.md",
            i,
            `\`src/${featureLayer.layer}/\` must not import from \`src/${target.layer}/\` (\`${specifier}\`).`,
            "Keep dependencies unidirectional (`shared -> features -> app`); move shared primitives to `src/shared/` or compose in `src/app/`.",
          );
        } else if (
          featureLayer.layer === "features" &&
          featureLayer.featureName &&
          target.layer === "features" &&
          target.featureName &&
          target.featureName !== featureLayer.featureName
        ) {
          // 14. no-cross-feature-import (Tier 1: block)
          record(
            "block",
            "no-cross-feature-import",
            "architecture.md",
            i,
            `Feature \`${featureLayer.featureName}\` imports directly from sibling feature \`${target.featureName}\` (\`${specifier}\`).`,
            "Keep features isolated: compose sibling features in `src/app/` or promote reusable primitives to `src/shared/`.",
          );
        } else if (
          featureLayer.layer === "features" &&
          featureLayer.featureName &&
          (featureLayer.subLayer === "api" || featureLayer.subLayer === "lib") &&
          target.layer === "features" &&
          target.featureName === featureLayer.featureName &&
          target.subLayer === "components"
        ) {
          // 15. no-ui-import-in-data-layer (Tier 1: block)
          record(
            "block",
            "no-ui-import-in-data-layer",
            "architecture.md",
            i,
            `\`src/features/${featureLayer.featureName}/${featureLayer.subLayer}/\` must not import from \`components/\` (\`${specifier}\`).`,
            "Keep data and pure domain modules decoupled from React UI components (`components/ -> hooks/ -> api/ -> lib/`).",
          );
        }
      }

      // 17. no-barrel-reexport
      if (featureLayer.isBarrelIndex && WILDCARD_BARREL_RE.test(codeLine)) {
        record(
          "warn",
          "no-barrel-reexport",
          "architecture.md",
          i,
          "Wildcard barrel re-export (`export * from ...`) in `index` file hinders tree-shaking and invites circular dependencies.",
          "Import symbols directly via named imports instead of broad barrel `index.ts` re-exports.",
        );
      }

      // 18. no-fetch-in-feature-component
      if (
        featureLayer.layer === "features" &&
        featureLayer.subLayer === "components" &&
        RAW_FETCH_CALL_RE.test(codeLine) &&
        !/\bfunction\s+fetch\s*\(/.test(codeLine)
      ) {
        record(
          "warn",
          "no-fetch-in-feature-component",
          "architecture.md",
          i,
          "Raw `fetch()` call inside a feature UI component bypasses the feature `api/` boundary.",
          "Move data fetching into `api/<feature>.queries.ts` or `api/<feature>.mutations.ts` using `shared/api/http` and TanStack Query.",
        );
      }
    }
  }

  return { skipped: false, blocking, warnings };
}

function formatFindings(filePath, blocking, warnings) {
  const sections = [];
  if (blocking.length > 0) {
    sections.push(
      `Blocking guardrail violations in ${filePath} (fix required):`,
      ...blocking.map(
        (f) =>
          `- [BLOCK][${f.ruleId} | ${f.sourceRule}] line ${f.line}: ${f.message} Fix: ${f.remediation}`,
      ),
    );
  }
  if (warnings.length > 0) {
    sections.push(
      `Guardrail warnings in ${filePath} (review & address):`,
      ...warnings.map(
        (f) =>
          `- [WARN][${f.ruleId} | ${f.sourceRule}] line ${f.line}: ${f.message} Fix: ${f.remediation}`,
      ),
    );
  }
  return sections.join("\n");
}

async function readStdin() {
  let raw = "";
  for await (const chunk of process.stdin) {
    raw += chunk;
  }
  return raw;
}

function isDirectExecution() {
  if (!process.argv[1]) return false;
  const selfPath = path.resolve(fileURLToPath(import.meta.url));
  const entryPath = path.resolve(process.argv[1]);
  if (process.platform === "win32") {
    return selfPath.toLowerCase() === entryPath.toLowerCase();
  }
  return selfPath === entryPath;
}

async function main() {
  const raw = await readStdin();
  if (!raw.trim()) {
    process.exit(0);
  }

  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    process.exit(0);
  }

  const toolInput = payload?.tool_input ?? payload?.toolInput ?? {};
  const filePath = toolInput.file_path ?? toolInput.path;
  if (!filePath || typeof filePath !== "string") {
    process.exit(0);
  }

  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    process.exit(0);
  }

  if (!stat.isFile() || stat.size > MAX_FILE_BYTES) {
    process.exit(0);
  }

  let content;
  try {
    content = fs.readFileSync(filePath, "utf8");
  } catch {
    process.exit(0);
  }

  const result = evaluatePostEdit(filePath, content);
  if (result.skipped) {
    process.exit(0);
  }

  if (result.blocking.length > 0) {
    process.stderr.write(`${formatFindings(filePath, result.blocking, result.warnings)}\n`);
    process.exit(2);
  }

  if (result.warnings.length > 0) {
    const response = {
      hookSpecificOutput: {
        hookEventName: "PostToolUse",
        additionalContext: formatFindings(filePath, [], result.warnings),
      },
    };
    process.stdout.write(`${JSON.stringify(response)}\n`);
    process.exit(0);
  }

  process.exit(0);
}

if (isDirectExecution()) {
  main().catch(() => process.exit(0));
}
