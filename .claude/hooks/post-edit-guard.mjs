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
const MAX_CYCLE_DEPTH = 20;
const MAX_CYCLE_FILES = 250;

const MODULE_RESOLVE_EXTS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
const JS_TO_TS_EXT_MAP = {
  ".js": [".ts", ".tsx", ".mts"],
  ".jsx": [".tsx"],
  ".mjs": [".mts"],
  ".cjs": [".cts"],
};
const NON_MODULE_EXTS = new Set([
  ".css",
  ".scss",
  ".sass",
  ".less",
  ".json",
  ".svg",
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".woff",
  ".woff2",
  ".ttf",
  ".eot",
  ".mp4",
  ".webm",
  ".mp3",
  ".wav",
  ".pdf",
  ".md",
  ".mdx",
  ".txt",
  ".html",
  ".xml",
  ".yaml",
  ".yml",
  ".wasm",
]);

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

const HEAVY_ICON_NAMESPACE_PKG_RE =
  /^(?:lucide-react|@mui\/icons-material|@tabler\/icons-react|@heroicons\/react(?:\/.+)?|react-icons(?:\/.+)?)$/;
const CLASSIC_JS_SCRIPT_TYPE_RE =
  /^(?:text|application)\/(?:javascript|ecmascript|x-javascript)$/i;
const ZUSTAND_FAST_HINT_RE =
  /(?:["']zustand(?:\/[^"']*)?["']|\buse[A-Z]\w*Store\b|\buseStore\b)/;
const ZUSTAND_STORE_HOOK_RE = /^use(?:[A-Z]\w*Store|Store)$/;
const ZUSTAND_STORE_SPECIFIER_RE =
  /(?:^|\/)(?:stores?\/|[^/]*[.-]store(?:$|\.)|[^/]*Store(?:$|\.))/;
const NON_ZUSTAND_STATE_PKGS = new Set([
  "react-redux",
  "mobx",
  "mobx-react",
  "mobx-react-lite",
  "jotai",
]);
const VITE_SECRET_ENV_RE =
  /\bVITE_(?:[A-Z0-9_]*_)?(?:SECRET|PRIVATE_KEY|PRIVATE_TOKEN|PASSWORD|PASSWD|SIGNING_KEY|ENCRYPTION_KEY)(?:_[A-Z0-9_]*)?\b/;
const SENSITIVE_STORAGE_KEY_RE =
  /(?:(?:access|refresh|id|auth|session|bearer|csrf|oauth|user)[_-]?token|^(?:token|jwt|auth|auth_?token|authToken|session_?id|sessionId)$|\bjwt\b|secret|password|passwd|credential|api[_-]?key)/i;
const REMOVED_ROUTER_V5_EXPORTS = new Set(["Switch", "Redirect", "useHistory", "withRouter"]);
const FOCUSED_TEST_ROOTS = new Set(["test", "it", "describe", "suite", "context", "specify"]);
const REMOVED_REACT_DOM_EXPORTS = new Set(["render", "hydrate", "findDOMNode"]);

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

/**
 * Finds external `<script src="...">` opening tags in comment-masked HTML lines that lack
 * `defer`, `async`, or a non-blocking `type` (such as `type="module"`).
 * @param {string[]} maskedLines
 * @returns {Array<{ lineIndex: number }>}
 */
function findRenderBlockingScripts(maskedLines) {
  const joined = maskedLines.join("\n");
  const lineOffsets = [0];
  for (let idx = 0; idx < joined.length; idx += 1) {
    if (joined[idx] === "\n") {
      lineOffsets.push(idx + 1);
    }
  }

  const offsetToLine = (offset) => {
    let lo = 0;
    let hi = lineOffsets.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lineOffsets[mid] <= offset) {
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return Math.max(0, hi);
  };

  const hits = [];
  const openRe = /<script(?=[\s/>])/gi;
  let match;
  while ((match = openRe.exec(joined)) !== null) {
    const start = match.index;
    let end = start + match[0].length;
    let quote = null;
    while (end < joined.length) {
      const ch = joined[end];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ">") {
        end += 1;
        break;
      }
      end += 1;
    }

    const openTag = joined.slice(start, end);
    if (!/\bsrc\s*=\s*(?:"[^"]+"|'[^']+'|[^\s>]+)/i.test(openTag)) {
      continue;
    }
    if (/\b(?:defer|async)\b/i.test(openTag)) {
      continue;
    }
    const typeMatch = openTag.match(/\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    if (typeMatch) {
      const scriptType = (typeMatch[1] ?? typeMatch[2] ?? typeMatch[3] ?? "").trim();
      if (scriptType && !CLASSIC_JS_SCRIPT_TYPE_RE.test(scriptType)) {
        continue;
      }
    }
    hits.push({ lineIndex: offsetToLine(start) });
  }

  return hits;
}

/**
 * Finds runtime imports that pull full non-tree-shakable packages (`lodash` root or
 * `import * as ...` from large icon libraries), skipping `import type` and type-only specifiers.
 * @param {string} src
 * @returns {Array<{ kind: "lodash-root" | "icon-namespace", specifier: string, lineIndex: number, startLineIndex: number }>}
 */
function findUnshakenLibraryImports(src) {
  const tokens = tokenizeJsTs(src);
  const hits = [];
  let braceDepth = 0;
  let parenDepth = 0;
  let bracketDepth = 0;

  const updateDepth = (tok) => {
    if (tok.type !== "punct") return;
    if (tok.value === "{") braceDepth += 1;
    else if (tok.value === "}") braceDepth = Math.max(0, braceDepth - 1);
    else if (tok.value === "(") parenDepth += 1;
    else if (tok.value === ")") parenDepth = Math.max(0, parenDepth - 1);
    else if (tok.value === "[") bracketDepth += 1;
    else if (tok.value === "]") bracketDepth = Math.max(0, bracketDepth - 1);
  };

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    const prev = i > 0 ? tokens[i - 1] : null;
    const atTopLevel = braceDepth === 0 && parenDepth === 0 && bracketDepth === 0;

    if (atTopLevel && tok.type === "ident" && tok.value === "import" && prev?.value !== ".") {
      const next = tokens[i + 1];
      if (!next) break;

      if (next.type === "string") {
        if (next.value === "lodash") {
          hits.push({
            kind: "lodash-root",
            specifier: next.value,
            lineIndex: next.lineIdx,
            startLineIndex: tok.lineIdx,
          });
        }
        i += 1;
        continue;
      }

      if (next.type === "punct" && (next.value === "(" || next.value === ".")) {
        continue;
      }

      const clause = [];
      let j = i + 1;
      let innerBrace = 0;
      let foundFrom = -1;
      while (j < tokens.length) {
        const t = tokens[j];
        if (innerBrace === 0 && t.type === "punct" && t.value === ";") {
          break;
        }
        if (
          innerBrace === 0 &&
          t.type === "ident" &&
          t.value === "from" &&
          tokens[j + 1]?.type === "string"
        ) {
          foundFrom = j;
          break;
        }
        if (t.type === "punct" && t.value === "{") innerBrace += 1;
        else if (t.type === "punct" && t.value === "}") innerBrace = Math.max(0, innerBrace - 1);
        clause.push(t);
        j += 1;
      }

      if (foundFrom !== -1) {
        const specTok = tokens[foundFrom + 1];
        const isWholeTypeImport =
          clause.length > 1 &&
          clause[0].type === "ident" &&
          clause[0].value === "type" &&
          !(clause[1].type === "punct" && clause[1].value === ",");
        const isOnlyTypeNamed =
          !isWholeTypeImport &&
          clause.length >= 2 &&
          clause[0].type === "punct" &&
          clause[0].value === "{" &&
          clause[clause.length - 1].type === "punct" &&
          clause[clause.length - 1].value === "}" &&
          isAllInlineTypeSpecifiers(clause.slice(1, -1));

        if (!isWholeTypeImport && !isOnlyTypeNamed) {
          const specifier = specTok.value;
          const hasNamespaceImport = clause.some((t) => t.type === "punct" && t.value === "*");
          if (specifier === "lodash") {
            hits.push({
              kind: "lodash-root",
              specifier,
              lineIndex: specTok.lineIdx,
              startLineIndex: tok.lineIdx,
            });
          } else if (hasNamespaceImport && HEAVY_ICON_NAMESPACE_PKG_RE.test(specifier)) {
            hits.push({
              kind: "icon-namespace",
              specifier,
              lineIndex: specTok.lineIdx,
              startLineIndex: tok.lineIdx,
            });
          }
        }
        i = foundFrom + 1;
        continue;
      }
    }

    updateDepth(tok);
  }

  return hits;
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
 * Normalizes a filesystem path into a canonical lookup key (case-insensitive on Windows).
 * @param {string} absPath
 * @returns {string}
 */
function canonicalPathKey(absPath) {
  const normalized = path.resolve(absPath).replace(/\\/g, "/");
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

/**
 * Strips JSONC comments (`//`, `/* ... *\/`) and trailing commas outside string literals.
 * @param {string} raw
 * @returns {string}
 */
function stripJsonc(raw) {
  let out = "";
  let i = 0;
  let inString = false;

  while (i < raw.length) {
    const ch = raw[i];
    const next = raw[i + 1];

    if (inString) {
      out += ch;
      if (ch === "\\" && i + 1 < raw.length) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === '"') {
        inString = false;
      }
      i += 1;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      i += 1;
      continue;
    }

    if (ch === "/" && next === "/") {
      i += 2;
      while (i < raw.length && raw[i] !== "\n") {
        i += 1;
      }
      continue;
    }

    if (ch === "/" && next === "*") {
      i += 2;
      while (i < raw.length && !(raw[i] === "*" && raw[i + 1] === "/")) {
        i += 1;
      }
      i = Math.min(raw.length, i + 2);
      continue;
    }

    out += ch;
    i += 1;
  }

  return out.replace(/,\s*([}\]])/g, "$1");
}

/**
 * Parses `compilerOptions.paths` entries from a `tsconfig*.json` file if present.
 * @param {string} configPath
 * @returns {Array<{ prefix: string, suffix: string, targets: string[] }>}
 */
function readTsconfigPathAliases(configPath) {
  let parsed;
  try {
    parsed = JSON.parse(stripJsonc(fs.readFileSync(configPath, "utf8")));
  } catch {
    return [];
  }

  const pathsObj = parsed?.compilerOptions?.paths;
  if (!pathsObj || typeof pathsObj !== "object") {
    return [];
  }

  const configDir = path.dirname(configPath);
  const baseUrl =
    typeof parsed?.compilerOptions?.baseUrl === "string"
      ? path.resolve(configDir, parsed.compilerOptions.baseUrl)
      : configDir;

  const aliases = [];
  for (const [pattern, targetList] of Object.entries(pathsObj)) {
    if (!Array.isArray(targetList) || targetList.length === 0) continue;
    const starIdx = pattern.indexOf("*");
    const prefix = starIdx === -1 ? pattern : pattern.slice(0, starIdx);
    const suffix = starIdx === -1 ? "" : pattern.slice(starIdx + 1);
    const targets = targetList
      .filter((t) => typeof t === "string" && t.trim().length > 0)
      .map((t) => path.resolve(baseUrl, t));
    if (targets.length > 0) {
      aliases.push({ prefix, suffix, hasWildcard: starIdx !== -1, targets });
    }
  }
  return aliases;
}

/**
 * Discovers path aliases (`tsconfig.json` `paths` plus `@/` -> `<src>/` fallback) and display root.
 * @param {string} startFileAbs
 * @returns {{ aliases: Array<{ prefix: string, suffix: string, hasWildcard: boolean, targets: string[] }>, displayRoot: string }}
 */
function buildAliasContext(startFileAbs) {
  const aliases = [];
  let displayRoot = null;
  let dir = path.dirname(startFileAbs);

  for (let depth = 0; depth < 12; depth += 1) {
    const tsconfigPath = path.join(dir, "tsconfig.json");
    if (fs.existsSync(tsconfigPath)) {
      displayRoot = dir;
      aliases.push(...readTsconfigPathAliases(tsconfigPath));
      if (aliases.length === 0) {
        const appTsconfigPath = path.join(dir, "tsconfig.app.json");
        if (fs.existsSync(appTsconfigPath)) {
          aliases.push(...readTsconfigPathAliases(appTsconfigPath));
        }
      }
      break;
    }

    const parent = path.dirname(dir);
    if (parent === dir) {
      break;
    }
    dir = parent;
  }

  const hasAtAlias = aliases.some((a) => a.prefix === "@/" && a.hasWildcard);
  const normalizedStart = startFileAbs.replace(/\\/g, "/");
  const srcMatch = normalizedStart.match(/^(.*)\/src\//i);

  if (!hasAtAlias) {
    if (srcMatch) {
      const srcDir = path.resolve(srcMatch[1], "src");
      aliases.push({
        prefix: "@/",
        suffix: "",
        hasWildcard: true,
        targets: [path.join(srcDir, "*")],
      });
    } else if (displayRoot && fs.existsSync(path.join(displayRoot, "src"))) {
      aliases.push({
        prefix: "@/",
        suffix: "",
        hasWildcard: true,
        targets: [path.join(displayRoot, "src", "*")],
      });
    }
  }

  if (!displayRoot) {
    displayRoot = srcMatch ? path.resolve(srcMatch[1]) : path.dirname(startFileAbs);
  }

  return { aliases, displayRoot };
}

/**
 * Skips a JS/TS template literal starting right after the opening backtick, respecting `${...}`.
 * @param {string} src
 * @param {number} idx
 * @param {{ lineIdx: number }} state
 * @returns {number}
 */
function skipTemplateLiteral(src, idx, state) {
  let i = idx;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "\\" && i + 1 < src.length) {
      if (src[i + 1] === "\n") state.lineIdx += 1;
      i += 2;
      continue;
    }
    if (ch === "\n") {
      state.lineIdx += 1;
      i += 1;
      continue;
    }
    if (ch === "`") {
      return i + 1;
    }
    if (ch === "$" && src[i + 1] === "{") {
      i = skipTemplateExpression(src, i + 2, state);
      continue;
    }
    i += 1;
  }
  return i;
}

/**
 * Skips a `${ ... }` expression inside a template literal until its matching `}`.
 * @param {string} src
 * @param {number} idx
 * @param {{ lineIdx: number }} state
 * @returns {number}
 */
function skipTemplateExpression(src, idx, state) {
  let i = idx;
  let depth = 1;
  while (i < src.length && depth > 0) {
    const ch = src[i];
    const next = src[i + 1];
    if (ch === "\n") {
      state.lineIdx += 1;
      i += 1;
      continue;
    }
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < src.length && src[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) {
        if (src[i] === "\n") state.lineIdx += 1;
        i += 1;
      }
      i = Math.min(src.length, i + 2);
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      while (i < src.length && src[i] !== quote && src[i] !== "\n") {
        if (src[i] === "\\" && i + 1 < src.length) {
          if (src[i + 1] === "\n") state.lineIdx += 1;
          i += 2;
          continue;
        }
        i += 1;
      }
      if (i < src.length && src[i] === quote) i += 1;
      continue;
    }
    if (ch === "`") {
      i = skipTemplateLiteral(src, i + 1, state);
      continue;
    }
    if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
    }
    i += 1;
  }
  return i;
}

/**
 * Tokenizes JS/TS source with comment, string, and template awareness while tracking 0-based lines.
 * @param {string} src
 * @returns {Array<{ type: "ident" | "string" | "punct" | "other", value: string, lineIdx: number }>}
 */
function tokenizeJsTs(src) {
  const tokens = [];
  const state = { lineIdx: 0 };
  let i = 0;

  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];

    if (ch === "\n") {
      state.lineIdx += 1;
      i += 1;
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\f" || ch === "\v") {
      i += 1;
      continue;
    }
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < src.length && src[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) {
        if (src[i] === "\n") state.lineIdx += 1;
        i += 1;
      }
      i = Math.min(src.length, i + 2);
      continue;
    }
    if (ch === "`") {
      const startLine = state.lineIdx;
      i = skipTemplateLiteral(src, i + 1, state);
      tokens.push({ type: "other", value: "`", lineIdx: startLine });
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const startLine = state.lineIdx;
      let val = "";
      i += 1;
      while (i < src.length && src[i] !== quote && src[i] !== "\n") {
        if (src[i] === "\\" && i + 1 < src.length) {
          if (src[i + 1] === "\n") {
            state.lineIdx += 1;
            i += 2;
            continue;
          }
          val += src[i + 1];
          i += 2;
          continue;
        }
        val += src[i];
        i += 1;
      }
      const closed = i < src.length && src[i] === quote;
      if (closed) {
        i += 1;
        tokens.push({ type: "string", value: val, lineIdx: startLine });
      }
      continue;
    }
    if (
      (ch >= "a" && ch <= "z") ||
      (ch >= "A" && ch <= "Z") ||
      ch === "_" ||
      ch === "$"
    ) {
      const start = i;
      i += 1;
      while (i < src.length && /[A-Za-z0-9_$]/.test(src[i])) {
        i += 1;
      }
      tokens.push({ type: "ident", value: src.slice(start, i), lineIdx: state.lineIdx });
      continue;
    }
    if (
      ch === "{" ||
      ch === "}" ||
      ch === "(" ||
      ch === ")" ||
      ch === "[" ||
      ch === "]" ||
      ch === ";" ||
      ch === "," ||
      ch === "*" ||
      ch === "."
    ) {
      tokens.push({ type: "punct", value: ch, lineIdx: state.lineIdx });
      i += 1;
      continue;
    }
    tokens.push({ type: "other", value: ch, lineIdx: state.lineIdx });
    i += 1;
  }

  return tokens;
}

/**
 * Checks whether every specifier inside a `{ ... }` named import/export list is marked `type`.
 * Empty `{}` returns `false` because `import {} from "./mod"` still evaluates module side effects.
 * @param {Array<{ type: string, value: string }>} innerTokens
 * @returns {boolean}
 */
function isAllInlineTypeSpecifiers(innerTokens) {
  const groups = [];
  let current = [];
  for (const tok of innerTokens) {
    if (tok.type === "punct" && tok.value === ",") {
      if (current.length > 0) {
        groups.push(current);
        current = [];
      }
      continue;
    }
    current.push(tok);
  }
  if (current.length > 0) {
    groups.push(current);
  }
  if (groups.length === 0) {
    return false;
  }
  return groups.every(
    (g) =>
      g.length >= 2 &&
      g[0].type === "ident" &&
      g[0].value === "type" &&
      !(g[1].type === "ident" && g[1].value === "as"),
  );
}

/**
 * Extracts static runtime module imports and re-exports from JS/TS source, skipping type-only
 * `import type`, `export type`, and inline-only `{ type ... }` declarations.
 * @param {string} src
 * @returns {Array<{ specifier: string, lineIndex: number, startLineIndex: number }>}
 */
function extractRuntimeImports(src) {
  const tokens = tokenizeJsTs(src);
  const imports = [];
  let braceDepth = 0;
  let parenDepth = 0;
  let bracketDepth = 0;

  const updateDepth = (tok) => {
    if (tok.type !== "punct") return;
    if (tok.value === "{") braceDepth += 1;
    else if (tok.value === "}") braceDepth = Math.max(0, braceDepth - 1);
    else if (tok.value === "(") parenDepth += 1;
    else if (tok.value === ")") parenDepth = Math.max(0, parenDepth - 1);
    else if (tok.value === "[") bracketDepth += 1;
    else if (tok.value === "]") bracketDepth = Math.max(0, bracketDepth - 1);
  };

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    const prev = i > 0 ? tokens[i - 1] : null;
    const atTopLevel = braceDepth === 0 && parenDepth === 0 && bracketDepth === 0;

    if (atTopLevel && tok.type === "ident" && tok.value === "import" && prev?.value !== ".") {
      const next = tokens[i + 1];
      if (!next) break;

      // Side-effect import: `import "./setup";`
      if (next.type === "string") {
        imports.push({
          specifier: next.value,
          lineIndex: next.lineIdx,
          startLineIndex: tok.lineIdx,
        });
        i += 1;
        continue;
      }

      // Skip dynamic `import(...)` and `import.meta`
      if (next.type === "punct" && (next.value === "(" || next.value === ".")) {
        continue;
      }

      // Static `import <clause> from "<spec>"`
      const clause = [];
      let j = i + 1;
      let innerBrace = 0;
      let foundFrom = -1;
      while (j < tokens.length) {
        const t = tokens[j];
        if (innerBrace === 0 && t.type === "punct" && t.value === ";") {
          break;
        }
        if (
          innerBrace === 0 &&
          t.type === "ident" &&
          t.value === "from" &&
          tokens[j + 1]?.type === "string"
        ) {
          foundFrom = j;
          break;
        }
        if (t.type === "punct" && t.value === "{") innerBrace += 1;
        else if (t.type === "punct" && t.value === "}") innerBrace = Math.max(0, innerBrace - 1);
        clause.push(t);
        j += 1;
      }

      if (foundFrom !== -1) {
        const specTok = tokens[foundFrom + 1];
        const isWholeTypeImport =
          clause.length > 1 &&
          clause[0].type === "ident" &&
          clause[0].value === "type" &&
          !(clause[1].type === "punct" && clause[1].value === ",");
        const isOnlyTypeNamed =
          !isWholeTypeImport &&
          clause.length >= 2 &&
          clause[0].type === "punct" &&
          clause[0].value === "{" &&
          clause[clause.length - 1].type === "punct" &&
          clause[clause.length - 1].value === "}" &&
          isAllInlineTypeSpecifiers(clause.slice(1, -1));

        if (!isWholeTypeImport && !isOnlyTypeNamed) {
          imports.push({
            specifier: specTok.value,
            lineIndex: specTok.lineIdx,
            startLineIndex: tok.lineIdx,
          });
        }
        i = foundFrom + 1;
        continue;
      }
    } else if (
      atTopLevel &&
      tok.type === "ident" &&
      tok.value === "export" &&
      prev?.value !== "."
    ) {
      const next = tokens[i + 1];
      if (!next) break;

      // Skip `export type * ...` and `export type { ... } from ...`
      if (
        next.type === "ident" &&
        next.value === "type" &&
        tokens[i + 2]?.type === "punct" &&
        (tokens[i + 2].value === "*" || tokens[i + 2].value === "{")
      ) {
        continue;
      }

      // `export * from "..."` or `export * as ns from "..."`
      if (next.type === "punct" && next.value === "*") {
        let j = i + 2;
        while (j < tokens.length && !(tokens[j].type === "punct" && tokens[j].value === ";")) {
          if (
            tokens[j].type === "ident" &&
            tokens[j].value === "from" &&
            tokens[j + 1]?.type === "string"
          ) {
            const specTok = tokens[j + 1];
            imports.push({
              specifier: specTok.value,
              lineIndex: specTok.lineIdx,
              startLineIndex: tok.lineIdx,
            });
            i = j + 1;
            break;
          }
          j += 1;
        }
        continue;
      }

      // `export { ... } from "..."`
      if (next.type === "punct" && next.value === "{") {
        let j = i + 2;
        const inner = [];
        while (j < tokens.length && !(tokens[j].type === "punct" && tokens[j].value === "}")) {
          inner.push(tokens[j]);
          j += 1;
        }
        if (
          j < tokens.length &&
          tokens[j + 1]?.type === "ident" &&
          tokens[j + 1].value === "from" &&
          tokens[j + 2]?.type === "string"
        ) {
          const specTok = tokens[j + 2];
          if (!isAllInlineTypeSpecifiers(inner)) {
            imports.push({
              specifier: specTok.value,
              lineIndex: specTok.lineIdx,
              startLineIndex: tok.lineIdx,
            });
          }
          i = j + 2;
          continue;
        }
      }
    }

    updateDepth(tok);
  }

  return imports;
}

/**
 * Checks whether a candidate path is an existing module file (or matches the edited start file).
 * @param {string} candidatePath
 * @param {string} startKey
 * @param {Map<string, boolean>} statCache
 * @returns {boolean}
 */
function isModuleFile(candidatePath, startKey, statCache) {
  const key = canonicalPathKey(candidatePath);
  if (key === startKey) {
    return true;
  }
  const normalized = candidatePath.replace(/\\/g, "/");
  if (SKIPPED_PATH_SEGMENTS.some((re) => re.test(normalized))) {
    return false;
  }
  if (statCache.has(key)) {
    return statCache.get(key) === true;
  }
  let exists = false;
  try {
    exists = fs.statSync(candidatePath).isFile();
  } catch {
    exists = false;
  }
  statCache.set(key, exists);
  return exists;
}

/**
 * Resolves a base filesystem path to a concrete JS/TS module file (supporting ESM `.js` -> `.ts`
 * mapping, extensionless imports, and `index.*` directory entrypoints).
 * @param {string} basePath
 * @param {string} startKey
 * @param {Map<string, boolean>} statCache
 * @returns {string | null}
 */
function resolveFileCandidate(basePath, startKey, statCache) {
  const ext = path.extname(basePath).toLowerCase();

  if (NON_MODULE_EXTS.has(ext) || basePath.toLowerCase().endsWith(".d.ts")) {
    return null;
  }

  if (MODULE_RESOLVE_EXTS.includes(ext)) {
    if (isModuleFile(basePath, startKey, statCache)) {
      return path.resolve(basePath);
    }
    const tsAlts = JS_TO_TS_EXT_MAP[ext];
    if (tsAlts) {
      const stem = basePath.slice(0, -ext.length);
      for (const altExt of tsAlts) {
        const altPath = `${stem}${altExt}`;
        if (isModuleFile(altPath, startKey, statCache)) {
          return path.resolve(altPath);
        }
      }
    }
    return null;
  }

  for (const candidateExt of MODULE_RESOLVE_EXTS) {
    const withExt = `${basePath}${candidateExt}`;
    if (isModuleFile(withExt, startKey, statCache)) {
      return path.resolve(withExt);
    }
  }

  for (const candidateExt of MODULE_RESOLVE_EXTS) {
    const indexPath = path.join(basePath, `index${candidateExt}`);
    if (isModuleFile(indexPath, startKey, statCache)) {
      return path.resolve(indexPath);
    }
  }

  return null;
}

/**
 * Resolves a local relative or tsconfig/alias import specifier from `fromFileAbs`.
 * @param {string} specifier
 * @param {string} fromFileAbs
 * @param {Array<{ prefix: string, suffix: string, hasWildcard: boolean, targets: string[] }>} aliases
 * @param {string} startKey
 * @param {Map<string, boolean>} statCache
 * @returns {string | null}
 */
function resolveLocalModule(specifier, fromFileAbs, aliases, startKey, statCache) {
  if (!specifier || typeof specifier !== "string") {
    return null;
  }

  // Skip Vite asset/raw/url query imports (e.g., `./shader.ts?raw`, `./logo.svg?url`)
  const queryIdx = specifier.search(/[?#]/);
  if (queryIdx !== -1) {
    const query = specifier.slice(queryIdx).toLowerCase();
    if (/\?(?:raw|url|inline|worker|sharedworker)\b/.test(query)) {
      return null;
    }
  }
  const cleanSpec = queryIdx === -1 ? specifier : specifier.slice(0, queryIdx);
  if (!cleanSpec) {
    return null;
  }

  if (cleanSpec.startsWith("./") || cleanSpec.startsWith("../")) {
    const basePath = path.resolve(path.dirname(fromFileAbs), cleanSpec);
    return resolveFileCandidate(basePath, startKey, statCache);
  }

  for (const alias of aliases) {
    if (alias.hasWildcard) {
      if (
        cleanSpec.startsWith(alias.prefix) &&
        cleanSpec.endsWith(alias.suffix) &&
        cleanSpec.length >= alias.prefix.length + alias.suffix.length
      ) {
        const matched = cleanSpec.slice(
          alias.prefix.length,
          alias.suffix.length > 0 ? -alias.suffix.length : undefined,
        );
        for (const targetPattern of alias.targets) {
          const basePath = targetPattern.replace("*", matched);
          const resolved = resolveFileCandidate(basePath, startKey, statCache);
          if (resolved) {
            return resolved;
          }
        }
      }
    } else if (cleanSpec === alias.prefix) {
      for (const targetPath of alias.targets) {
        const resolved = resolveFileCandidate(targetPath, startKey, statCache);
        if (resolved) {
          return resolved;
        }
      }
    }
  }

  return null;
}

/**
 * Finds circular runtime dependencies involving `filePath` (using in-memory `content` for the
 * edited file and reading referenced neighbor modules from disk via bounded BFS).
 * @param {string} filePath
 * @param {string} content
 * @returns {Array<{ lineIndex: number, startLineIndex: number, cycleDisplay: string }>}
 */
function findCircularDependencies(filePath, content) {
  const directImports = extractRuntimeImports(content);
  if (directImports.length === 0) {
    return [];
  }

  const startAbs = path.resolve(filePath);
  const startKey = canonicalPathKey(startAbs);
  const { aliases, displayRoot } = buildAliasContext(startAbs);
  const statCache = new Map();
  /** @type {Map<string, string[]>} */
  const adjacencyCache = new Map();
  let filesRead = 0;

  const formatRel = (absPath) => {
    const rel = path.relative(displayRoot, absPath).replace(/\\/g, "/");
    return rel && !rel.startsWith("../") ? rel : path.basename(absPath);
  };

  /**
   * Returns resolved local runtime imports for a file on disk (cached & size-bounded).
   * @param {string} absPath
   * @returns {string[]}
   */
  const getNeighbors = (absPath) => {
    const key = canonicalPathKey(absPath);
    if (adjacencyCache.has(key)) {
      return adjacencyCache.get(key) ?? [];
    }
    if (filesRead >= MAX_CYCLE_FILES) {
      adjacencyCache.set(key, []);
      return [];
    }
    filesRead += 1;

    let raw;
    try {
      const stat = fs.statSync(absPath);
      if (!stat.isFile() || stat.size > MAX_FILE_BYTES) {
        adjacencyCache.set(key, []);
        return [];
      }
      raw = fs.readFileSync(absPath, "utf8");
    } catch {
      adjacencyCache.set(key, []);
      return [];
    }

    const neighborSet = new Map();
    for (const imp of extractRuntimeImports(raw)) {
      const resolved = resolveLocalModule(imp.specifier, absPath, aliases, startKey, statCache);
      if (resolved) {
        neighborSet.set(canonicalPathKey(resolved), resolved);
      }
    }
    const list = [...neighborSet.values()];
    adjacencyCache.set(key, list);
    return list;
  };

  /**
   * Finds the shortest path from `targetAbs` back to `startKey` via bounded BFS.
   * @param {string} targetAbs
   * @returns {string[] | null}
   */
  const findPathBackToStart = (targetAbs) => {
    const targetKey = canonicalPathKey(targetAbs);
    if (targetKey === startKey) {
      return [startAbs, startAbs];
    }

    /** @type {Array<{ abs: string, key: string, depth: number }>} */
    const queue = [{ abs: targetAbs, key: targetKey, depth: 1 }];
    const visited = new Set([targetKey]);
    /** @type {Map<string, string>} */
    const parentOf = new Map();
    /** @type {Map<string, string>} */
    const absByKey = new Map([[targetKey, targetAbs]]);

    let head = 0;
    while (head < queue.length) {
      const current = queue[head];
      head += 1;

      if (current.depth >= MAX_CYCLE_DEPTH) {
        continue;
      }

      const neighbors = getNeighbors(current.abs);
      for (const nextAbs of neighbors) {
        const nextKey = canonicalPathKey(nextAbs);
        if (nextKey === startKey) {
          const chain = [startAbs];
          const middle = [];
          let cursor = current.key;
          while (cursor) {
            const cursorAbs = absByKey.get(cursor);
            if (cursorAbs) middle.push(cursorAbs);
            cursor = parentOf.get(cursor) ?? "";
          }
          middle.reverse();
          chain.push(...middle, startAbs);
          return chain;
        }
        if (!visited.has(nextKey)) {
          visited.add(nextKey);
          parentOf.set(nextKey, current.key);
          absByKey.set(nextKey, nextAbs);
          queue.push({ abs: nextAbs, key: nextKey, depth: current.depth + 1 });
        }
      }
    }

    return null;
  };

  const cycles = [];
  const reportedLineTargets = new Set();

  for (const imp of directImports) {
    const resolved = resolveLocalModule(imp.specifier, startAbs, aliases, startKey, statCache);
    if (!resolved) {
      continue;
    }

    const dedupeKey = `${imp.lineIndex}:${canonicalPathKey(resolved)}`;
    if (reportedLineTargets.has(dedupeKey)) {
      continue;
    }

    const cyclePath = findPathBackToStart(resolved);
    if (cyclePath) {
      reportedLineTargets.add(dedupeKey);
      cycles.push({
        lineIndex: imp.lineIndex,
        startLineIndex: imp.startLineIndex,
        cycleDisplay: cyclePath.map(formatRel).join(" -> "),
      });
    }
  }

  return cycles;
}

/**
 * Skips optional TypeScript generic type arguments `<...>` starting at `idx` when immediately
 * followed by `(`. Returns the index of `(` or `-1` if `idx` does not lead to a call.
 * @param {Array<{ type: string, value: string, lineIdx: number }>} tokens
 * @param {number} idx
 * @returns {number}
 */
function findCallOpenParenAfterOptionalGenerics(tokens, idx) {
  if (idx >= tokens.length) return -1;
  if (tokens[idx].type === "punct" && tokens[idx].value === "(") {
    return idx;
  }
  if (tokens[idx].type !== "other" || tokens[idx].value !== "<") {
    return -1;
  }
  let angleDepth = 0;
  let parenDepth = 0;
  let braceDepth = 0;
  let bracketDepth = 0;
  for (let i = idx; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (t.type === "punct") {
      if (t.value === "(") parenDepth += 1;
      else if (t.value === ")") parenDepth = Math.max(0, parenDepth - 1);
      else if (t.value === "{") braceDepth += 1;
      else if (t.value === "}") braceDepth = Math.max(0, braceDepth - 1);
      else if (t.value === "[") bracketDepth += 1;
      else if (t.value === "]") bracketDepth = Math.max(0, bracketDepth - 1);
      else if (t.value === ";" && parenDepth === 0 && braceDepth === 0 && bracketDepth === 0) {
        return -1;
      }
    } else if (t.type === "other" && parenDepth === 0 && braceDepth === 0 && bracketDepth === 0) {
      if (t.value === "<") {
        angleDepth += 1;
      } else if (t.value === ">" && tokens[i - 1]?.value !== "=") {
        angleDepth -= 1;
        if (angleDepth === 0) {
          return tokens[i + 1]?.type === "punct" && tokens[i + 1]?.value === "(" ? i + 1 : -1;
        }
      }
    }
  }
  return -1;
}

/**
 * Splits a call expression's argument list starting at `openParenIdx` (`(`) into top-level
 * argument token slices. Returns `null` if unbalanced.
 * @param {Array<{ type: string, value: string, lineIdx: number }>} tokens
 * @param {number} openParenIdx
 * @returns {{ args: Array<Array<{ type: string, value: string, lineIdx: number }>>, closeParenIdx: number } | null}
 */
function splitCallArgsTokens(tokens, openParenIdx) {
  if (tokens[openParenIdx]?.type !== "punct" || tokens[openParenIdx]?.value !== "(") {
    return null;
  }
  const args = [];
  let current = [];
  let parenDepth = 1;
  let braceDepth = 0;
  let bracketDepth = 0;

  for (let i = openParenIdx + 1; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (t.type === "punct") {
      if (t.value === "(") {
        parenDepth += 1;
      } else if (t.value === ")") {
        parenDepth -= 1;
        if (parenDepth === 0) {
          if (current.length > 0) {
            args.push(current);
          }
          return { args, closeParenIdx: i };
        }
      } else if (t.value === "{") {
        braceDepth += 1;
      } else if (t.value === "}") {
        braceDepth = Math.max(0, braceDepth - 1);
      } else if (t.value === "[") {
        bracketDepth += 1;
      } else if (t.value === "]") {
        bracketDepth = Math.max(0, bracketDepth - 1);
      } else if (t.value === "," && parenDepth === 1 && braceDepth === 0 && bracketDepth === 0) {
        args.push(current);
        current = [];
        continue;
      }
    }
    current.push(t);
  }
  return null;
}

/**
 * Finds the matching closing punctuation token index for `(`, `{`, or `[`.
 * @param {Array<{ type: string, value: string, lineIdx: number }>} tokens
 * @param {number} openIdx
 * @param {string} openChar
 * @param {string} closeChar
 * @returns {number}
 */
function findMatchingPunctToken(tokens, openIdx, openChar, closeChar) {
  if (tokens[openIdx]?.type !== "punct" || tokens[openIdx]?.value !== openChar) {
    return -1;
  }
  let depth = 0;
  for (let i = openIdx; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (t.type === "punct") {
      if (t.value === openChar) depth += 1;
      else if (t.value === closeChar) {
        depth -= 1;
        if (depth === 0) return i;
      }
    }
  }
  return -1;
}

/**
 * Parses non-type default and named bindings from an ES `import <clause> from "<spec>"` clause.
 * @param {Array<{ type: string, value: string }>} clause
 * @returns {Array<{ imported: string, local: string }>}
 */
function parseImportClauseBindings(clause) {
  const bindings = [];
  if (clause.length === 0) return bindings;

  let i = 0;
  // Default import: `import Foo from "..."` or `import Foo, { ... } from "..."`
  if (clause[i].type === "ident" && clause[i].value !== "type") {
    bindings.push({ imported: "default", local: clause[i].value });
    i += 1;
    if (clause[i]?.type === "punct" && clause[i]?.value === ",") {
      i += 1;
    }
  }

  // Named imports: `{ a, b as c, type T }`
  if (clause[i]?.type === "punct" && clause[i]?.value === "{") {
    const inner = [];
    i += 1;
    while (i < clause.length && !(clause[i].type === "punct" && clause[i].value === "}")) {
      inner.push(clause[i]);
      i += 1;
    }

    const groups = [];
    let current = [];
    for (const t of inner) {
      if (t.type === "punct" && t.value === ",") {
        if (current.length > 0) {
          groups.push(current);
          current = [];
        }
        continue;
      }
      current.push(t);
    }
    if (current.length > 0) groups.push(current);

    for (const g of groups) {
      if (
        g.length >= 2 &&
        g[0].type === "ident" &&
        g[0].value === "type" &&
        !(g[1].type === "ident" && g[1].value === "as")
      ) {
        continue;
      }
      if (g.length === 1 && g[0].type === "ident") {
        bindings.push({ imported: g[0].value, local: g[0].value });
      } else if (
        g.length >= 3 &&
        g[0].type === "ident" &&
        g[1].type === "ident" &&
        g[1].value === "as" &&
        g[2].type === "ident"
      ) {
        bindings.push({ imported: g[0].value, local: g[2].value });
      }
    }
  }

  return bindings;
}

/**
 * Checks whether a block body `{ ... }` directly returns a fresh object or array literal at its
 * own function level (ignoring nested functions/arrows).
 * @param {Array<{ type: string, value: string }>} blockTokens
 * @returns {boolean}
 */
function blockReturnsFreshLiteral(blockTokens) {
  let braceDepth = 0;
  let nestedFnDepth = 0;

  for (let i = 0; i < blockTokens.length; i += 1) {
    const t = blockTokens[i];
    if (t.type === "punct") {
      if (t.value === "{") {
        braceDepth += 1;
        continue;
      }
      if (t.value === "}") {
        if (nestedFnDepth > 0 && braceDepth === nestedFnDepth) {
          nestedFnDepth = 0;
        }
        braceDepth = Math.max(0, braceDepth - 1);
        continue;
      }
    }

    if (braceDepth === 1 && nestedFnDepth === 0) {
      if (
        (t.type === "ident" && t.value === "function") ||
        (t.type === "other" && t.value === "=" && blockTokens[i + 1]?.value === ">")
      ) {
        // Track nested function block if it opens a `{`
        for (let j = i + 1; j < blockTokens.length; j += 1) {
          if (blockTokens[j].type === "punct" && blockTokens[j].value === "{") {
            nestedFnDepth = braceDepth + 1;
            break;
          }
          if (blockTokens[j].type === "punct" && blockTokens[j].value === ";") {
            break;
          }
        }
        continue;
      }

      if (t.type === "ident" && t.value === "return") {
        const next = blockTokens[i + 1];
        const afterNext = blockTokens[i + 2];
        if (!next) continue;
        if (next.type === "punct" && (next.value === "{" || next.value === "[")) {
          return true;
        }
        if (
          next.type === "punct" &&
          next.value === "(" &&
          afterNext?.type === "punct" &&
          (afterNext.value === "{" || afterNext.value === "[")
        ) {
          return true;
        }
      }
    }
  }

  return false;
}

/**
 * Checks whether a Zustand selector argument is an inline function returning a fresh object or
 * array literal without `useShallow(...)` wrapping (causing infinite loops in Zustand v5).
 * @param {Array<{ type: string, value: string, lineIdx: number }>} argTokens
 * @param {Set<string>} useShallowNames
 * @returns {boolean}
 */
function isUnwrappedObjectOrArraySelector(argTokens, useShallowNames) {
  if (argTokens.length === 0) return false;
  if (
    argTokens[0].type === "ident" &&
    (useShallowNames.has(argTokens[0].value) || argTokens[0].value === "useShallow")
  ) {
    return false;
  }

  // `function(s) { return { ... }; }`
  if (argTokens[0].type === "ident" && argTokens[0].value === "function") {
    let parenDepth = 0;
    for (let i = 1; i < argTokens.length; i += 1) {
      const t = argTokens[i];
      if (t.type === "punct" && t.value === "(") parenDepth += 1;
      else if (t.type === "punct" && t.value === ")") parenDepth = Math.max(0, parenDepth - 1);
      else if (parenDepth === 0 && t.type === "punct" && t.value === "{") {
        const closeIdx = findMatchingPunctToken(argTokens, i, "{", "}");
        if (closeIdx !== -1) {
          return blockReturnsFreshLiteral(argTokens.slice(i, closeIdx + 1));
        }
        break;
      }
    }
    return false;
  }

  // Arrow selector: `(s) => ({ ... })`, `s => [s.a, s.b]`, or `(s) => { return { ... }; }`
  let parenDepth = 0;
  let braceDepth = 0;
  let bracketDepth = 0;
  let arrowIdx = -1;
  for (let i = 0; i < argTokens.length - 1; i += 1) {
    const t = argTokens[i];
    if (t.type === "punct") {
      if (t.value === "(") parenDepth += 1;
      else if (t.value === ")") parenDepth = Math.max(0, parenDepth - 1);
      else if (t.value === "{") braceDepth += 1;
      else if (t.value === "}") braceDepth = Math.max(0, braceDepth - 1);
      else if (t.value === "[") bracketDepth += 1;
      else if (t.value === "]") bracketDepth = Math.max(0, bracketDepth - 1);
      continue;
    }
    if (
      parenDepth === 0 &&
      braceDepth === 0 &&
      bracketDepth === 0 &&
      t.type === "other" &&
      t.value === "=" &&
      argTokens[i + 1]?.type === "other" &&
      argTokens[i + 1]?.value === ">"
    ) {
      arrowIdx = i;
      break;
    }
  }

  if (arrowIdx === -1) return false;
  const body = argTokens.slice(arrowIdx + 2);
  if (body.length === 0) return false;

  if (body[0].type === "punct" && body[0].value === "[") {
    return true;
  }
  if (
    body[0].type === "punct" &&
    body[0].value === "(" &&
    body[1]?.type === "punct" &&
    (body[1].value === "{" || body[1].value === "[")
  ) {
    return true;
  }
  if (body[0].type === "punct" && body[0].value === "{") {
    const closeIdx = findMatchingPunctToken(body, 0, "{", "}");
    if (closeIdx !== -1) {
      return blockReturnsFreshLiteral(body.slice(0, closeIdx + 1));
    }
  }

  return false;
}

/**
 * Checks whether a `persist(creator, options)` object literal omits `partialize` (and has no spread).
 * @param {Array<{ type: string, value: string }>} optionsTokens
 * @returns {boolean}
 */
function persistOptionsMissingPartialize(optionsTokens) {
  if (
    optionsTokens.length < 2 ||
    optionsTokens[0].type !== "punct" ||
    optionsTokens[0].value !== "{" ||
    optionsTokens[optionsTokens.length - 1].type !== "punct" ||
    optionsTokens[optionsTokens.length - 1].value !== "}"
  ) {
    return false;
  }

  let depth = 0;
  for (let i = 1; i < optionsTokens.length - 1; i += 1) {
    const t = optionsTokens[i];
    if (t.type === "punct") {
      if (t.value === "{" || t.value === "(" || t.value === "[") {
        depth += 1;
        continue;
      }
      if (t.value === "}" || t.value === ")" || t.value === "]") {
        depth = Math.max(0, depth - 1);
        continue;
      }
      if (
        depth === 0 &&
        t.value === "." &&
        optionsTokens[i + 1]?.value === "." &&
        optionsTokens[i + 2]?.value === "."
      ) {
        return false;
      }
    }

    if (depth === 0 && t.type === "ident" && t.value === "partialize") {
      const prev = optionsTokens[i - 1];
      const next = optionsTokens[i + 1];
      const afterStartOrComma =
        prev?.type === "punct" && (prev.value === "{" || prev.value === ",");
      const validPropNext =
        (next?.type === "other" && next.value === ":") ||
        (next?.type === "punct" && (next.value === "(" || next.value === "," || next.value === "}"));
      if (afterStartOrComma && validPropNext) {
        return false;
      }
    }
  }

  return true;
}

/**
 * Identifies opening `{` token indices that start a PascalCase React component body so `create(...)`
 * invoked inside component render bodies can be caught deterministically.
 * @param {Array<{ type: string, value: string, lineIdx: number }>} tokens
 * @returns {Set<number>}
 */
function findComponentBodyBraceIndices(tokens) {
  const componentBraces = new Set();

  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i];

    // `function ComponentName(...) { ... }`
    if (
      t.type === "ident" &&
      t.value === "function" &&
      tokens[i + 1]?.type === "ident" &&
      /^[A-Z]/.test(tokens[i + 1].value)
    ) {
      const openParen = findCallOpenParenAfterOptionalGenerics(tokens, i + 2);
      if (openParen !== -1) {
        const closeParen = findMatchingPunctToken(tokens, openParen, "(", ")");
        if (closeParen !== -1) {
          for (let j = closeParen + 1; j < tokens.length; j += 1) {
            if (tokens[j].type === "punct" && tokens[j].value === "{") {
              componentBraces.add(j);
              break;
            }
            if (tokens[j].type === "punct" && tokens[j].value === ";") {
              break;
            }
          }
        }
      }
      continue;
    }

    // `const ComponentName = (...) => { ... }` / `const ComponentName: FC = function(...) { ... }`
    if (
      t.type === "ident" &&
      (t.value === "const" || t.value === "let" || t.value === "var") &&
      tokens[i + 1]?.type === "ident" &&
      /^[A-Z]/.test(tokens[i + 1].value)
    ) {
      let eqIdx = -1;
      let braceDepth = 0;
      let parenDepth = 0;
      let bracketDepth = 0;
      for (let j = i + 2; j < tokens.length; j += 1) {
        const cur = tokens[j];
        if (cur.type === "punct") {
          if (cur.value === "{") braceDepth += 1;
          else if (cur.value === "}") braceDepth = Math.max(0, braceDepth - 1);
          else if (cur.value === "(") parenDepth += 1;
          else if (cur.value === ")") parenDepth = Math.max(0, parenDepth - 1);
          else if (cur.value === "[") bracketDepth += 1;
          else if (cur.value === "]") bracketDepth = Math.max(0, bracketDepth - 1);
          else if (cur.value === ";" && braceDepth === 0 && parenDepth === 0 && bracketDepth === 0) {
            break;
          }
        } else if (
          braceDepth === 0 &&
          parenDepth === 0 &&
          bracketDepth === 0 &&
          cur.type === "other" &&
          cur.value === "=" &&
          tokens[j + 1]?.value !== ">"
        ) {
          eqIdx = j;
          break;
        }
      }

      if (eqIdx === -1) continue;

      // Scan forward from `=` (allowing wrappers like `memo(...)` / `forwardRef(...)`) to arrow or function body
      let cursor = eqIdx + 1;
      for (let step = 0; step < 3; step += 1) {
        if (tokens[cursor]?.type === "ident" && tokens[cursor + 1]?.value === ".") {
          cursor += 2;
        }
        if (
          tokens[cursor]?.type === "ident" &&
          (tokens[cursor].value === "memo" || tokens[cursor].value === "forwardRef")
        ) {
          const openP = findCallOpenParenAfterOptionalGenerics(tokens, cursor + 1);
          if (openP !== -1) {
            cursor = openP + 1;
            continue;
          }
        }
        break;
      }

      if (tokens[cursor]?.type === "ident" && tokens[cursor].value === "function") {
        let fnIdx = cursor + 1;
        if (tokens[fnIdx]?.type === "ident") fnIdx += 1;
        const openP = findCallOpenParenAfterOptionalGenerics(tokens, fnIdx);
        const closeP = openP !== -1 ? findMatchingPunctToken(tokens, openP, "(", ")") : -1;
        if (closeP !== -1) {
          for (let j = closeP + 1; j < tokens.length; j += 1) {
            if (tokens[j].type === "punct" && tokens[j].value === "{") {
              componentBraces.add(j);
              break;
            }
            if (tokens[j].type === "punct" && tokens[j].value === ";") break;
          }
        }
        continue;
      }

      // Arrow component: `(...) => { ... }` or `props => { ... }`
      let pDepth = 0;
      let bDepth = 0;
      let brDepth = 0;
      for (let j = cursor; j < tokens.length - 1; j += 1) {
        const cur = tokens[j];
        if (cur.type === "punct") {
          if (cur.value === "(") pDepth += 1;
          else if (cur.value === ")") pDepth = Math.max(0, pDepth - 1);
          else if (cur.value === "{") bDepth += 1;
          else if (cur.value === "}") bDepth = Math.max(0, bDepth - 1);
          else if (cur.value === "[") brDepth += 1;
          else if (cur.value === "]") brDepth = Math.max(0, brDepth - 1);
          else if (cur.value === ";" && pDepth === 0 && bDepth === 0 && brDepth === 0) break;
        } else if (
          pDepth === 0 &&
          bDepth === 0 &&
          brDepth === 0 &&
          cur.type === "other" &&
          cur.value === "=" &&
          tokens[j + 1]?.type === "other" &&
          tokens[j + 1]?.value === ">"
        ) {
          if (tokens[j + 2]?.type === "punct" && tokens[j + 2]?.value === "{") {
            componentBraces.add(j + 2);
          }
          break;
        }
      }
    }
  }

  return componentBraces;
}

/**
 * Finds deterministic Zustand v5 guardrail violations and warnings across store and consumer files.
 * @param {string} filePath
 * @param {string} content
 * @param {boolean} isTestFile
 * @returns {Array<{ severity: "block" | "warn", ruleId: string, lineIndex: number, message: string, remediation: string }>}
 */
function findZustandIssues(filePath, content, isTestFile) {
  if (!ZUSTAND_FAST_HINT_RE.test(content)) {
    return [];
  }

  const tokens = tokenizeJsTs(content);
  const zustandCreateNames = new Set();
  const zustandTraditionalCreateNames = new Set();
  const zustandUseStoreNames = new Set();
  const zustandShallowNames = new Set();
  const zustandUseShallowNames = new Set();
  const zustandPersistNames = new Set();
  let usesZustandPackage = false;
  let usesOtherStateLib = false;
  /** @type {Array<{ localName: string, specifier: string }>} */
  const importedStoreCandidates = [];

  // Pass 1: Collect top-level import bindings
  let braceDepth = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    const prev = i > 0 ? tokens[i - 1] : null;
    const atTopLevel = braceDepth === 0 && parenDepth === 0 && bracketDepth === 0;

    if (atTopLevel && tok.type === "ident" && tok.value === "import" && prev?.value !== ".") {
      const next = tokens[i + 1];
      if (!next) break;
      if (next.type === "string") {
        i += 1;
        continue;
      }
      if (next.type === "punct" && (next.value === "(" || next.value === ".")) {
        continue;
      }

      const clause = [];
      let j = i + 1;
      let innerBrace = 0;
      let foundFrom = -1;
      while (j < tokens.length) {
        const t = tokens[j];
        if (innerBrace === 0 && t.type === "punct" && t.value === ";") break;
        if (
          innerBrace === 0 &&
          t.type === "ident" &&
          t.value === "from" &&
          tokens[j + 1]?.type === "string"
        ) {
          foundFrom = j;
          break;
        }
        if (t.type === "punct" && t.value === "{") innerBrace += 1;
        else if (t.type === "punct" && t.value === "}") innerBrace = Math.max(0, innerBrace - 1);
        clause.push(t);
        j += 1;
      }

      if (foundFrom !== -1) {
        const specifier = tokens[foundFrom + 1].value;
        const isWholeTypeImport =
          clause.length > 1 &&
          clause[0].type === "ident" &&
          clause[0].value === "type" &&
          !(clause[1].type === "punct" && clause[1].value === ",");

        if (!isWholeTypeImport) {
          const bindings = parseImportClauseBindings(clause);
          if (specifier === "zustand" || specifier.startsWith("zustand/")) {
            usesZustandPackage = true;
            if (specifier === "zustand" || specifier === "zustand/react") {
              for (const b of bindings) {
                if (b.imported === "create" || b.imported === "default") {
                  zustandCreateNames.add(b.local);
                } else if (b.imported === "useStore") {
                  zustandUseStoreNames.add(b.local);
                }
              }
            } else if (specifier === "zustand/traditional") {
              for (const b of bindings) {
                if (b.imported === "createWithEqualityFn") {
                  zustandTraditionalCreateNames.add(b.local);
                }
              }
            } else if (specifier === "zustand/shallow" || specifier === "zustand/vanilla/shallow") {
              for (const b of bindings) {
                if (b.imported === "shallow" || b.imported === "default") {
                  zustandShallowNames.add(b.local);
                }
              }
            } else if (specifier === "zustand/react/shallow") {
              for (const b of bindings) {
                if (b.imported === "useShallow" || b.imported === "default") {
                  zustandUseShallowNames.add(b.local);
                }
              }
            } else if (specifier === "zustand/middleware") {
              for (const b of bindings) {
                if (b.imported === "persist") {
                  zustandPersistNames.add(b.local);
                }
              }
            }
          } else if (NON_ZUSTAND_STATE_PKGS.has(specifier)) {
            usesOtherStateLib = true;
          } else if (
            specifier.startsWith("./") ||
            specifier.startsWith("../") ||
            specifier.startsWith("@/")
          ) {
            for (const b of bindings) {
              if (ZUSTAND_STORE_HOOK_RE.test(b.local)) {
                importedStoreCandidates.push({ localName: b.local, specifier });
              }
            }
          }
        }
        i = foundFrom + 1;
        continue;
      }
    }

    if (tok.type === "punct") {
      if (tok.value === "{") braceDepth += 1;
      else if (tok.value === "}") braceDepth = Math.max(0, braceDepth - 1);
      else if (tok.value === "(") parenDepth += 1;
      else if (tok.value === ")") parenDepth = Math.max(0, parenDepth - 1);
      else if (tok.value === "[") bracketDepth += 1;
      else if (tok.value === "]") bracketDepth = Math.max(0, bracketDepth - 1);
    }
  }

  /** @type {Map<string, { confirmedForUnscoped: boolean, isTraditional: boolean }>} */
  const boundStoreHooks = new Map();

  // Pass 2: Resolve imported store hooks (verify on disk when present to prevent false positives)
  if (importedStoreCandidates.length > 0) {
    const startAbs = path.resolve(filePath);
    const startKey = canonicalPathKey(startAbs);
    const { aliases } = buildAliasContext(startAbs);
    const statCache = new Map();

    for (const candidate of importedStoreCandidates) {
      const resolved = resolveLocalModule(candidate.specifier, startAbs, aliases, startKey, statCache);
      const isStorePath = ZUSTAND_STORE_SPECIFIER_RE.test(candidate.specifier);

      if (resolved && canonicalPathKey(resolved) !== startKey) {
        let targetSrc = null;
        try {
          const stat = fs.statSync(resolved);
          if (stat.isFile() && stat.size <= MAX_FILE_BYTES) {
            targetSrc = fs.readFileSync(resolved, "utf8");
          }
        } catch {
          targetSrc = null;
        }

        if (targetSrc !== null) {
          if (/["']zustand(?:\/[^"']*)?["']/.test(targetSrc)) {
            const isTraditional =
              /\bcreateWithEqualityFn\b/.test(targetSrc) && !/\bcreate\s*[<(]/.test(targetSrc);
            boundStoreHooks.set(candidate.localName, {
              confirmedForUnscoped: true,
              isTraditional,
            });
            continue;
          }
          // Existing non-barrel local file that does not import Zustand -> skip cleanly
          if (!/\bexport\b[\s\S]*\bfrom\s*["']/.test(targetSrc)) {
            continue;
          }
        }
      }

      if (usesOtherStateLib) {
        continue;
      }

      if (candidate.localName === "useStore") {
        if (isStorePath) {
          boundStoreHooks.set(candidate.localName, {
            confirmedForUnscoped: true,
            isTraditional: false,
          });
        }
      } else {
        boundStoreHooks.set(candidate.localName, {
          confirmedForUnscoped: isStorePath || usesZustandPackage,
          isTraditional: false,
        });
      }
    }
  }

  // Pass 3: Collect locally declared bound stores (`const useX = create(...)`)
  if (zustandCreateNames.size > 0 || zustandTraditionalCreateNames.size > 0) {
    let bDepth = 0;
    let pDepth = 0;
    let brDepth = 0;
    for (let i = 0; i < tokens.length; i += 1) {
      const tok = tokens[i];
      if (
        bDepth === 0 &&
        pDepth === 0 &&
        brDepth === 0 &&
        tok.type === "ident" &&
        (tok.value === "const" || tok.value === "let" || tok.value === "var") &&
        tokens[i + 1]?.type === "ident"
      ) {
        const varName = tokens[i + 1].value;
        let j = i + 2;
        let innerP = 0;
        let innerB = 0;
        let innerBr = 0;
        while (j < tokens.length) {
          const cur = tokens[j];
          if (cur.type === "punct") {
            if (cur.value === "(") innerP += 1;
            else if (cur.value === ")") innerP = Math.max(0, innerP - 1);
            else if (cur.value === "{") innerB += 1;
            else if (cur.value === "}") innerB = Math.max(0, innerB - 1);
            else if (cur.value === "[") innerBr += 1;
            else if (cur.value === "]") innerBr = Math.max(0, innerBr - 1);
            else if (cur.value === ";" && innerP === 0 && innerB === 0 && innerBr === 0) break;
          } else if (
            innerP === 0 &&
            innerB === 0 &&
            innerBr === 0 &&
            cur.type === "other" &&
            cur.value === "=" &&
            tokens[j + 1]?.value !== ">"
          ) {
            const rhs = tokens[j + 1];
            if (rhs?.type === "ident") {
              if (zustandCreateNames.has(rhs.value)) {
                boundStoreHooks.set(varName, { confirmedForUnscoped: true, isTraditional: false });
              } else if (zustandTraditionalCreateNames.has(rhs.value)) {
                boundStoreHooks.set(varName, { confirmedForUnscoped: true, isTraditional: true });
              }
            }
            break;
          }
          j += 1;
        }
      }

      if (tok.type === "punct") {
        if (tok.value === "{") bDepth += 1;
        else if (tok.value === "}") bDepth = Math.max(0, bDepth - 1);
        else if (tok.value === "(") pDepth += 1;
        else if (tok.value === ")") pDepth = Math.max(0, pDepth - 1);
        else if (tok.value === "[") brDepth += 1;
        else if (tok.value === "]") brDepth = Math.max(0, brDepth - 1);
      }
    }
  }

  if (
    boundStoreHooks.size === 0 &&
    zustandCreateNames.size === 0 &&
    zustandUseStoreNames.size === 0 &&
    zustandPersistNames.size === 0
  ) {
    return [];
  }

  const componentBraces =
    zustandCreateNames.size > 0 ? findComponentBodyBraceIndices(tokens) : new Set();
  const scopeStack = [];
  const findings = [];

  // Pass 4: Evaluate calls
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    const prev = i > 0 ? tokens[i - 1] : null;

    if (tok.type === "punct") {
      if (tok.value === "{") {
        scopeStack.push(componentBraces.has(i) ? "component" : "other");
      } else if (tok.value === "}") {
        scopeStack.pop();
      }
      continue;
    }

    if (tok.type !== "ident") continue;
    if (
      prev?.value === "." ||
      (prev?.type === "ident" &&
        (prev.value === "function" ||
          prev.value === "import" ||
          prev.value === "export" ||
          prev.value === "typeof" ||
          prev.value === "new"))
    ) {
      continue;
    }

    // 1. no-zustand-create-in-component (Tier 1: block)
    if (zustandCreateNames.has(tok.value) && scopeStack.includes("component")) {
      const openParen = findCallOpenParenAfterOptionalGenerics(tokens, i + 1);
      if (openParen !== -1) {
        findings.push({
          severity: "block",
          ruleId: "no-zustand-create-in-component",
          lineIndex: tok.lineIdx,
          message:
            "Calling Zustand `create(...)` inside a React component creates a brand-new store on every render and loses state.",
          remediation:
            "Define the store at module scope, or initialize a vanilla `createStore` once via `useState(() => createStore(...))` inside a Context provider.",
        });
      }
      continue;
    }

    // 2. no-zustand-persist-unfiltered (Tier 2: warn)
    if (zustandPersistNames.has(tok.value)) {
      const openParen = findCallOpenParenAfterOptionalGenerics(tokens, i + 1);
      const parsed = openParen !== -1 ? splitCallArgsTokens(tokens, openParen) : null;
      if (parsed && parsed.args.length >= 2 && persistOptionsMissingPartialize(parsed.args[1])) {
        findings.push({
          severity: "warn",
          ruleId: "no-zustand-persist-unfiltered",
          lineIndex: tok.lineIdx,
          message:
            "`persist(...)` without `partialize` serializes the entire store state, risking persisting ephemeral UI flags or breaking rehydration.",
          remediation:
            "Add `partialize: (state) => ({ ... })` to persist only explicit serializable fields (never functions, transient UI flags, or auth secrets).",
        });
      }
      continue;
    }

    // 3. Vanilla `useStore(store, selector, equalityFn?)` imported from `"zustand"`
    if (zustandUseStoreNames.has(tok.value)) {
      const openParen = findCallOpenParenAfterOptionalGenerics(tokens, i + 1);
      const parsed = openParen !== -1 ? splitCallArgsTokens(tokens, openParen) : null;
      if (!parsed) continue;
      if (parsed.args.length >= 3) {
        findings.push({
          severity: "block",
          ruleId: "no-zustand-v4-equality-arg",
          lineIndex: tok.lineIdx,
          message:
            "Passing a custom equality function as the third argument to `useStore(store, selector, equalityFn)` was removed in Zustand v5.",
          remediation:
            'Wrap the selector with `useShallow` from `"zustand/react/shallow"`, or use `useStoreWithEqualityFn` from `"zustand/traditional"`.',
        });
      } else if (
        parsed.args.length === 2 &&
        isUnwrappedObjectOrArraySelector(parsed.args[1], zustandUseShallowNames)
      ) {
        findings.push({
          severity: "block",
          ruleId: "no-zustand-unwrapped-object-selector",
          lineIndex: tok.lineIdx,
          message:
            "Returning a fresh object or array literal from a Zustand selector without `useShallow` triggers infinite render loops in Zustand v5.",
          remediation:
            'Select atomic values separately, or wrap the selector with `useShallow` from `"zustand/react/shallow"`.',
        });
      }
      continue;
    }

    // 4. Bound store hook calls (`useCartStore(...)`)
    const hookInfo = boundStoreHooks.get(tok.value);
    if (!hookInfo) continue;

    const openParen = findCallOpenParenAfterOptionalGenerics(tokens, i + 1);
    const parsed = openParen !== -1 ? splitCallArgsTokens(tokens, openParen) : null;
    if (!parsed) continue;

    if (parsed.args.length === 0) {
      if (!isTestFile && hookInfo.confirmedForUnscoped) {
        findings.push({
          severity: "warn",
          ruleId: "no-unscoped-zustand-store",
          lineIndex: tok.lineIdx,
          message: `Calling \`${tok.value}()\` with no selector subscribes the component to every state change in the store.`,
          remediation: `Pass an atomic selector (e.g., \`${tok.value}((s) => s.field)\`), wrap multi-field picks in \`useShallow\`, or call \`${tok.value}.getState()\` outside render.`,
        });
      }
      continue;
    }

    if (parsed.args.length >= 2 && !hookInfo.isTraditional) {
      const secondArg = parsed.args[1];
      const secondIsShallow =
        secondArg.length === 1 &&
        secondArg[0].type === "ident" &&
        (zustandShallowNames.has(secondArg[0].value) || secondArg[0].value === "shallow");

      if (secondIsShallow || zustandShallowNames.size > 0 || hookInfo.confirmedForUnscoped) {
        findings.push({
          severity: "block",
          ruleId: "no-zustand-v4-equality-arg",
          lineIndex: tok.lineIdx,
          message:
            "Passing a custom equality function as a second argument (`useStore(selector, shallow)`) was removed in Zustand v5.",
          remediation:
            'Wrap the selector with `useShallow` from `"zustand/react/shallow"`, or create the store with `createWithEqualityFn` from `"zustand/traditional"`.',
        });
      }
      continue;
    }

    if (
      parsed.args.length === 1 &&
      isUnwrappedObjectOrArraySelector(parsed.args[0], zustandUseShallowNames)
    ) {
      findings.push({
        severity: "block",
        ruleId: "no-zustand-unwrapped-object-selector",
        lineIndex: tok.lineIdx,
        message:
          "Returning a fresh object or array literal from a Zustand selector without `useShallow` triggers infinite render loops in Zustand v5.",
        remediation:
          'Select atomic values separately, or wrap the selector with `useShallow` from `"zustand/react/shallow"`.',
      });
    }
  }

  return findings;
}

/**
 * Returns true if `name` is a PascalCase identifier with at least one lowercase letter
 * (matching React component names like `Row`, `UIButton`, `Modal`, while excluding `API_URL`).
 * @param {string | undefined} name
 * @returns {boolean}
 */
function isPascalComponentName(name) {
  return typeof name === "string" && /^[A-Z][A-Za-z0-9]*$/.test(name) && /[a-z]/.test(name);
}

/**
 * Checks whether a token range contains JSX closing/self-closing syntax (`</` or `/>`),
 * which reliably distinguishes React component definitions from plain helper functions.
 * @param {Array<{ type: string, value: string }>} tokens
 * @param {number} startIdx
 * @param {number} endIdx
 * @returns {boolean}
 */
function containsJsxTokens(tokens, startIdx, endIdx) {
  const limit = Math.min(tokens.length - 1, endIdx);
  for (let i = Math.max(0, startIdx); i < limit; i += 1) {
    const cur = tokens[i];
    const next = tokens[i + 1];
    if (cur.type === "other" && next.type === "other") {
      if ((cur.value === "<" && next.value === "/") || (cur.value === "/" && next.value === ">")) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Checks whether an `outline-none` usage on `lineIndex` is paired with a visible focus replacement
 * (`focus-visible:*`, `focus:ring*`, or `focus:outline-*` other than `outline-none`) in the same
 * tag/class window.
 * @param {string[]} maskedLines
 * @param {number} lineIndex
 * @returns {boolean}
 */
function hasVisibleFocusReplacement(maskedLines, lineIndex) {
  const start = Math.max(0, lineIndex - 3);
  const end = Math.min(maskedLines.length - 1, lineIndex + 3);
  const windowLines = maskedLines.slice(start, end + 1);
  let lineOffset = 0;
  for (let idx = 0; idx < lineIndex - start; idx += 1) {
    lineOffset += windowLines[idx].length + 1;
  }
  const windowText = windowLines.join("\n");
  const curLine = maskedLines[lineIndex] ?? "";
  const localMatch = /(?:^|[\s"'`])(?:focus:)?outline-none(?=[\s"'`]|$)/.exec(curLine);
  if (!localMatch) return true;

  const matchPos = lineOffset + localMatch.index;
  let scopeSlice = curLine;

  // Prefer the exact enclosing JSX/HTML opening tag (`<...>`) when present
  const tagStart = windowText.lastIndexOf("<", matchPos);
  const prevTagClose = windowText.lastIndexOf(">", matchPos);
  if (tagStart !== -1 && tagStart > prevTagClose) {
    const tagEnd = windowText.indexOf(">", matchPos);
    scopeSlice = windowText.slice(tagStart, tagEnd === -1 ? windowText.length : tagEnd + 1);
  } else {
    // Fallback for multi-line class helpers like `cn("outline-none", "focus-visible:ring-2")`
    const parenStart = windowText.lastIndexOf("(", matchPos);
    const prevParenClose = windowText.lastIndexOf(")", matchPos);
    if (parenStart !== -1 && parenStart > prevParenClose) {
      const parenEnd = windowText.indexOf(")", matchPos);
      scopeSlice = windowText.slice(parenStart, parenEnd === -1 ? windowText.length : parenEnd + 1);
    }
  }

  return (
    /\bfocus-visible:(?:outline-|ring\b|ring-|border-)/.test(scopeSlice) ||
    /\bfocus:(?:ring\b|ring-|outline-(?!none\b))/.test(scopeSlice)
  );
}

/**
 * Finds token-accurate React 19, React Router v7, Vite client, storage security, test focus,
 * and logging guardrail findings in a single pass over JS/TS tokens.
 * @param {string} content
 * @param {{ isJsxTsx: boolean, isTestFile: boolean, isSrcClient: boolean }} ctx
 * @returns {Array<{ severity: "block" | "warn", ruleId: string, sourceRule: string, lineIndex: number, message: string, remediation: string }>}
 */
function findReactAppIssues(content, ctx) {
  const { isJsxTsx, isTestFile, isSrcClient } = ctx;
  const tokens = tokenizeJsTs(content);
  const findings = [];

  const reactNamespaces = new Set(["React"]);
  const reactLazyNames = new Set();
  const reactDomNamespaces = new Set(["ReactDOM"]);
  const removedReactDomLocals = new Set();

  // Pass 1: Top-level import analysis (react, react-dom, react-router-dom / v5 router APIs)
  let braceDepth = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    const prev = i > 0 ? tokens[i - 1] : null;
    const atTopLevel = braceDepth === 0 && parenDepth === 0 && bracketDepth === 0;

    if (atTopLevel && tok.type === "ident" && tok.value === "import" && prev?.value !== ".") {
      const next = tokens[i + 1];
      if (!next) break;
      if (next.type === "string") {
        i += 1;
        continue;
      }
      if (next.type === "punct" && (next.value === "(" || next.value === ".")) {
        continue;
      }

      const clause = [];
      let j = i + 1;
      let innerBrace = 0;
      let foundFrom = -1;
      while (j < tokens.length) {
        const t = tokens[j];
        if (innerBrace === 0 && t.type === "punct" && t.value === ";") break;
        if (
          innerBrace === 0 &&
          t.type === "ident" &&
          t.value === "from" &&
          tokens[j + 1]?.type === "string"
        ) {
          foundFrom = j;
          break;
        }
        if (t.type === "punct" && t.value === "{") innerBrace += 1;
        else if (t.type === "punct" && t.value === "}") innerBrace = Math.max(0, innerBrace - 1);
        clause.push(t);
        j += 1;
      }

      if (foundFrom !== -1) {
        const specifier = tokens[foundFrom + 1].value;
        const isWholeTypeImport =
          clause.length > 1 &&
          clause[0].type === "ident" &&
          clause[0].value === "type" &&
          !(clause[1].type === "punct" && clause[1].value === ",");

        // Namespace import: `import * as Foo from "..."`
        let nsLocal = null;
        if (
          clause.length >= 3 &&
          clause[0].type === "punct" &&
          clause[0].value === "*" &&
          clause[1].type === "ident" &&
          clause[1].value === "as" &&
          clause[2].type === "ident"
        ) {
          nsLocal = clause[2].value;
        }

        const bindings = isWholeTypeImport ? [] : parseImportClauseBindings(clause);

        if (specifier === "react") {
          if (nsLocal) reactNamespaces.add(nsLocal);
          for (const b of bindings) {
            if (b.imported === "default") reactNamespaces.add(b.local);
            else if (b.imported === "lazy") reactLazyNames.add(b.local);
          }
        } else if (specifier === "react-dom") {
          if (nsLocal) reactDomNamespaces.add(nsLocal);
          for (const b of bindings) {
            if (b.imported === "default") reactDomNamespaces.add(b.local);
            else if (REMOVED_REACT_DOM_EXPORTS.has(b.imported)) {
              removedReactDomLocals.add(b.local);
            }
          }
        } else if (
          specifier === "react-router-dom" ||
          specifier.startsWith("react-router-dom/")
        ) {
          findings.push({
            severity: "warn",
            ruleId: "no-react-router-dom-import",
            sourceRule: "react-router.md",
            lineIndex: tok.lineIdx,
            message: `Importing from \`"${specifier}"\` is legacy in React Router v7.`,
            remediation:
              'Import router APIs directly from `"react-router"` in React Router v7 apps.',
          });
        } else if (specifier === "react-router" && !isWholeTypeImport) {
          const removed = bindings
            .map((b) => b.imported)
            .filter((name) => REMOVED_ROUTER_V5_EXPORTS.has(name));
          if (removed.length > 0) {
            findings.push({
              severity: "warn",
              ruleId: "no-react-router-dom-import",
              sourceRule: "react-router.md",
              lineIndex: tok.lineIdx,
              message: `Removed legacy React Router v5 API imported from \`"react-router"\` (${removed.join(", ")}).`,
              remediation:
                "Replace legacy v5 APIs with React Router v7 equivalents (`createBrowserRouter`/`<Routes>`, `<Navigate replace />`, `useNavigate()`).",
            });
          }
        }

        i = foundFrom + 1;
        continue;
      }
    }

    if (tok.type === "punct") {
      if (tok.value === "{") braceDepth += 1;
      else if (tok.value === "}") braceDepth = Math.max(0, braceDepth - 1);
      else if (tok.value === "(") parenDepth += 1;
      else if (tok.value === ")") parenDepth = Math.max(0, parenDepth - 1);
      else if (tok.value === "[") bracketDepth += 1;
      else if (tok.value === "]") bracketDepth = Math.max(0, bracketDepth - 1);
    }
  }

  const componentBraces = findComponentBodyBraceIndices(tokens);
  const scopeStack = [];

  // Pass 2: Evaluate calls, declarations, and member expressions
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    const prev = i > 0 ? tokens[i - 1] : null;
    const prev2 = i > 1 ? tokens[i - 2] : null;

    if (tok.type === "punct") {
      if (tok.value === "{") {
        scopeStack.push(componentBraces.has(i) ? "component" : "other");
      } else if (tok.value === "}") {
        scopeStack.pop();
      }
      continue;
    }

    if (tok.type !== "ident") continue;

    const inComponent = scopeStack.includes("component");
    const isDeclOrMetaPrev =
      prev?.type === "ident" &&
      (prev.value === "function" ||
        prev.value === "import" ||
        prev.value === "export" ||
        prev.value === "typeof" ||
        prev.value === "new");

    // A. no-react-dom-render (Tier 1: block)
    if (
      reactDomNamespaces.has(tok.value) &&
      prev?.value !== "." &&
      !isDeclOrMetaPrev &&
      tokens[i + 1]?.type === "punct" &&
      tokens[i + 1]?.value === "." &&
      tokens[i + 2]?.type === "ident" &&
      REMOVED_REACT_DOM_EXPORTS.has(tokens[i + 2].value)
    ) {
      const openP = findCallOpenParenAfterOptionalGenerics(tokens, i + 3);
      if (openP !== -1) {
        findings.push({
          severity: "block",
          ruleId: "no-react-dom-render",
          sourceRule: "react-vite.md",
          lineIndex: tok.lineIdx,
          message: `\`${tok.value}.${tokens[i + 2].value}(...)\` was removed in React 19.`,
          remediation:
            'Use `createRoot` / `hydrateRoot` from `"react-dom/client"` and standard `ref` props instead of `findDOMNode`.',
        });
      }
      continue;
    }

    if (
      removedReactDomLocals.has(tok.value) &&
      prev?.value !== "." &&
      !isDeclOrMetaPrev
    ) {
      const openP = findCallOpenParenAfterOptionalGenerics(tokens, i + 1);
      if (openP !== -1) {
        findings.push({
          severity: "block",
          ruleId: "no-react-dom-render",
          sourceRule: "react-vite.md",
          lineIndex: tok.lineIdx,
          message: `Calling \`${tok.value}(...)\` imported from \`"react-dom"\` uses an API removed in React 19.`,
          remediation:
            'Use `createRoot` / `hydrateRoot` from `"react-dom/client"` and standard `ref` props instead of `findDOMNode`.',
        });
      }
      continue;
    }

    // B. no-lazy-in-component (Tier 1: block)
    if (inComponent && !isDeclOrMetaPrev) {
      if (
        reactNamespaces.has(tok.value) &&
        prev?.value !== "." &&
        tokens[i + 1]?.type === "punct" &&
        tokens[i + 1]?.value === "." &&
        tokens[i + 2]?.type === "ident" &&
        tokens[i + 2]?.value === "lazy"
      ) {
        const openP = findCallOpenParenAfterOptionalGenerics(tokens, i + 3);
        if (openP !== -1) {
          findings.push({
            severity: "block",
            ruleId: "no-lazy-in-component",
            sourceRule: "react-vite.md",
            lineIndex: tok.lineIdx,
            message: `Calling \`${tok.value}.lazy(...)\` inside a component re-creates the lazy wrapper on every render and causes remount/Suspense loops.`,
            remediation:
              "Declare `React.lazy(() => import(...))` at module scope outside any component body.",
          });
          continue;
        }
      } else if (reactLazyNames.has(tok.value) && prev?.value !== ".") {
        const openP = findCallOpenParenAfterOptionalGenerics(tokens, i + 1);
        if (openP !== -1) {
          findings.push({
            severity: "block",
            ruleId: "no-lazy-in-component",
            sourceRule: "react-vite.md",
            lineIndex: tok.lineIdx,
            message: `Calling \`${tok.value}(...)\` inside a component re-creates the lazy wrapper on every render and causes remount/Suspense loops.`,
            remediation:
              "Declare `lazy(() => import(...))` at module scope outside any component body.",
          });
          continue;
        }
      }
    }

    // C. no-nested-component-def (Tier 2: warn, non-test JSX/TSX inside component body)
    if (inComponent && isJsxTsx && !isTestFile) {
      if (tok.value === "function" && isPascalComponentName(tokens[i + 1]?.value)) {
        const openP = findCallOpenParenAfterOptionalGenerics(tokens, i + 2);
        const closeP = openP !== -1 ? findMatchingPunctToken(tokens, openP, "(", ")") : -1;
        if (closeP !== -1) {
          for (let j = closeP + 1; j < tokens.length; j += 1) {
            if (tokens[j].type === "punct" && tokens[j].value === "{") {
              const closeB = findMatchingPunctToken(tokens, j, "{", "}");
              if (closeB !== -1 && containsJsxTokens(tokens, j, closeB)) {
                findings.push({
                  severity: "warn",
                  ruleId: "no-nested-component-def",
                  sourceRule: "react-vite.md",
                  lineIndex: tok.lineIdx,
                  message: `React component \`${tokens[i + 1].value}\` is declared inside another component body, causing unmount/remount and lost state on every parent render.`,
                  remediation:
                    "Hoist the component declaration to module scope and pass needed values via props.",
                });
              }
              break;
            }
            if (tokens[j].type === "punct" && tokens[j].value === ";") break;
          }
        }
      } else if (
        (tok.value === "const" || tok.value === "let" || tok.value === "var") &&
        isPascalComponentName(tokens[i + 1]?.value)
      ) {
        let eqIdx = -1;
        let bD = 0;
        let pD = 0;
        let brD = 0;
        for (let j = i + 2; j < tokens.length; j += 1) {
          const cur = tokens[j];
          if (cur.type === "punct") {
            if (cur.value === "{") bD += 1;
            else if (cur.value === "}") bD = Math.max(0, bD - 1);
            else if (cur.value === "(") pD += 1;
            else if (cur.value === ")") pD = Math.max(0, pD - 1);
            else if (cur.value === "[") brD += 1;
            else if (cur.value === "]") brD = Math.max(0, brD - 1);
            else if (cur.value === ";" && bD === 0 && pD === 0 && brD === 0) break;
          } else if (
            bD === 0 &&
            pD === 0 &&
            brD === 0 &&
            cur.type === "other" &&
            cur.value === "=" &&
            tokens[j + 1]?.value !== ">"
          ) {
            eqIdx = j;
            break;
          }
        }

        if (eqIdx !== -1) {
          let cursor = eqIdx + 1;
          for (let step = 0; step < 3; step += 1) {
            if (tokens[cursor]?.type === "ident" && tokens[cursor + 1]?.value === ".") {
              cursor += 2;
            }
            if (
              tokens[cursor]?.type === "ident" &&
              (tokens[cursor].value === "memo" || tokens[cursor].value === "forwardRef")
            ) {
              const openP = findCallOpenParenAfterOptionalGenerics(tokens, cursor + 1);
              if (openP !== -1) {
                cursor = openP + 1;
                continue;
              }
            }
            break;
          }

          let hasNestedJsx = false;
          if (tokens[cursor]?.type === "ident" && tokens[cursor].value === "function") {
            let fnIdx = cursor + 1;
            if (tokens[fnIdx]?.type === "ident") fnIdx += 1;
            const openP = findCallOpenParenAfterOptionalGenerics(tokens, fnIdx);
            const closeP = openP !== -1 ? findMatchingPunctToken(tokens, openP, "(", ")") : -1;
            if (closeP !== -1) {
              for (let j = closeP + 1; j < tokens.length; j += 1) {
                if (tokens[j].type === "punct" && tokens[j].value === "{") {
                  const closeB = findMatchingPunctToken(tokens, j, "{", "}");
                  if (closeB !== -1 && containsJsxTokens(tokens, j, closeB)) {
                    hasNestedJsx = true;
                  }
                  break;
                }
                if (tokens[j].type === "punct" && tokens[j].value === ";") break;
              }
            }
          } else {
            let pD2 = 0;
            let bD2 = 0;
            let brD2 = 0;
            for (let j = cursor; j < tokens.length - 1; j += 1) {
              const cur = tokens[j];
              if (cur.type === "punct") {
                if (cur.value === "(") pD2 += 1;
                else if (cur.value === ")") {
                  if (pD2 === 0) break;
                  pD2 -= 1;
                } else if (cur.value === "{") bD2 += 1;
                else if (cur.value === "}") {
                  if (bD2 === 0) break;
                  bD2 -= 1;
                } else if (cur.value === "[") brD2 += 1;
                else if (cur.value === "]") {
                  if (brD2 === 0) break;
                  brD2 -= 1;
                } else if (cur.value === ";" && pD2 === 0 && bD2 === 0 && brD2 === 0) {
                  break;
                }
              } else if (
                pD2 === 0 &&
                bD2 === 0 &&
                brD2 === 0 &&
                cur.type === "other" &&
                cur.value === "=" &&
                tokens[j + 1]?.type === "other" &&
                tokens[j + 1]?.value === ">"
              ) {
                const bodyStart = j + 2;
                if (tokens[bodyStart]?.type === "punct" && tokens[bodyStart]?.value === "{") {
                  const closeB = findMatchingPunctToken(tokens, bodyStart, "{", "}");
                  if (closeB !== -1 && containsJsxTokens(tokens, bodyStart, closeB)) {
                    hasNestedJsx = true;
                  }
                } else if (tokens[bodyStart]?.type === "punct" && tokens[bodyStart]?.value === "(") {
                  const closeP = findMatchingPunctToken(tokens, bodyStart, "(", ")");
                  if (closeP !== -1 && containsJsxTokens(tokens, bodyStart, closeP)) {
                    hasNestedJsx = true;
                  }
                } else if (bodyStart < tokens.length) {
                  // Concise JSX arrow body: `const Row = () => <li />;`
                  let exprEnd = bodyStart;
                  let eP = 0;
                  let eB = 0;
                  let eBr = 0;
                  while (exprEnd < tokens.length) {
                    const eTok = tokens[exprEnd];
                    if (eTok.type === "punct") {
                      if (eTok.value === "(") eP += 1;
                      else if (eTok.value === ")") {
                        if (eP === 0) break;
                        eP -= 1;
                      } else if (eTok.value === "{") eB += 1;
                      else if (eTok.value === "}") {
                        if (eB === 0) break;
                        eB -= 1;
                      } else if (eTok.value === "[") eBr += 1;
                      else if (eTok.value === "]") {
                        if (eBr === 0) break;
                        eBr -= 1;
                      } else if (
                        (eTok.value === ";" || eTok.value === ",") &&
                        eP === 0 &&
                        eB === 0 &&
                        eBr === 0
                      ) {
                        break;
                      }
                    }
                    exprEnd += 1;
                  }
                  if (containsJsxTokens(tokens, bodyStart, exprEnd)) {
                    hasNestedJsx = true;
                  }
                }
                break;
              }
            }
          }

          if (hasNestedJsx) {
            findings.push({
              severity: "warn",
              ruleId: "no-nested-component-def",
              sourceRule: "react-vite.md",
              lineIndex: tok.lineIdx,
              message: `React component \`${tokens[i + 1].value}\` is declared inside another component body, causing unmount/remount and lost state on every parent render.`,
              remediation:
                "Hoist the component declaration to module scope and pass needed values via props.",
            });
          }
        }
      }
    }

    // D. no-focused-test (Tier 1: block, test files only)
    if (isTestFile && !isDeclOrMetaPrev) {
      if (
        FOCUSED_TEST_ROOTS.has(tok.value) &&
        tokens[i + 1]?.type === "punct" &&
        tokens[i + 1]?.value === "." &&
        tokens[i + 2]?.type === "ident" &&
        tokens[i + 2]?.value === "only" &&
        tokens[i + 3]?.type === "punct" &&
        tokens[i + 3]?.value === "("
      ) {
        findings.push({
          severity: "block",
          ruleId: "no-focused-test",
          sourceRule: "testing.md",
          lineIndex: tok.lineIdx,
          message: `Focused test \`${tok.value}.only(...)\` silently skips the rest of the test suite in CI.`,
          remediation: `Remove \`.only\` from \`${tok.value}.only(...)\` before committing.`,
        });
        continue;
      }

      if (
        (tok.value === "fit" || tok.value === "fdescribe") &&
        prev?.value !== "." &&
        tokens[i + 1]?.type === "punct" &&
        tokens[i + 1]?.value === "("
      ) {
        findings.push({
          severity: "block",
          ruleId: "no-focused-test",
          sourceRule: "testing.md",
          lineIndex: tok.lineIdx,
          message: `Focused test \`${tok.value}(...)\` silently skips the rest of the test suite in CI.`,
          remediation: `Replace \`${tok.value}(...)\` with \`${tok.value.slice(1)}(...)\` before committing.`,
        });
        continue;
      }
    }

    // E. no-process-env-in-client (Tier 2: warn, non-test src/ files)
    if (
      isSrcClient &&
      !isTestFile &&
      tok.value === "process" &&
      prev?.value !== "." &&
      tokens[i + 1]?.type === "punct" &&
      tokens[i + 1]?.value === "." &&
      tokens[i + 2]?.type === "ident" &&
      tokens[i + 2]?.value === "env"
    ) {
      findings.push({
        severity: "warn",
        ruleId: "no-process-env-in-client",
        sourceRule: "react-vite.md",
        lineIndex: tok.lineIdx,
        message:
          "`process.env` is unavailable in Vite browser bundles and can throw `ReferenceError: process is not defined`.",
        remediation:
          "Use `import.meta.env.VITE_*` (or `import.meta.env.DEV` / `import.meta.env.MODE`) instead.",
      });
      continue;
    }

    // F. no-storage-auth-token (Tier 2: warn, non-test files)
    if (
      !isTestFile &&
      (tok.value === "localStorage" || tok.value === "sessionStorage") &&
      (prev?.value !== "." || (prev2?.type === "ident" && (prev2.value === "window" || prev2.value === "globalThis"))) &&
      tokens[i + 1]?.type === "punct" &&
      tokens[i + 1]?.value === "." &&
      tokens[i + 2]?.type === "ident" &&
      tokens[i + 2]?.value === "setItem" &&
      tokens[i + 3]?.type === "punct" &&
      tokens[i + 3]?.value === "("
    ) {
      const parsed = splitCallArgsTokens(tokens, i + 3);
      const firstArg = parsed?.args?.[0];
      if (
        firstArg?.length === 1 &&
        firstArg[0].type === "string" &&
        SENSITIVE_STORAGE_KEY_RE.test(firstArg[0].value)
      ) {
        findings.push({
          severity: "warn",
          ruleId: "no-storage-auth-token",
          sourceRule: "security.md",
          lineIndex: tok.lineIdx,
          message: `Storing sensitive key \`"${firstArg[0].value}"\` in \`${tok.value}\` exposes credentials to XSS.`,
          remediation:
            "Prefer `HttpOnly`, `SameSite`, `Secure` cookies (or short-lived in-memory tokens) instead of Web Storage.",
        });
      }
      continue;
    }

    // G. no-console-log-in-src (Tier 2: warn, non-test src/ files)
    if (
      isSrcClient &&
      !isTestFile &&
      tok.value === "console" &&
      (prev?.value !== "." || (prev2?.type === "ident" && (prev2.value === "window" || prev2.value === "globalThis"))) &&
      tokens[i + 1]?.type === "punct" &&
      tokens[i + 1]?.value === "." &&
      tokens[i + 2]?.type === "ident" &&
      tokens[i + 2]?.value === "log" &&
      tokens[i + 3]?.type === "punct" &&
      tokens[i + 3]?.value === "("
    ) {
      findings.push({
        severity: "warn",
        ruleId: "no-console-log-in-src",
        sourceRule: "error-handling.md",
        lineIndex: tok.lineIdx,
        message: "Stray `console.log(...)` detected in client `src/` module.",
        remediation:
          "Remove debug logging or use a structured logger / `console.warn` / `console.error` for intentional diagnostics.",
      });
      continue;
    }

    // H. no-effect-missing-deps (Tier 2: warn)
    if (
      (tok.value === "useEffect" || tok.value === "useLayoutEffect") &&
      !isDeclOrMetaPrev &&
      (prev?.value !== "." || (prev2?.type === "ident" && reactNamespaces.has(prev2.value)))
    ) {
      const openP = findCallOpenParenAfterOptionalGenerics(tokens, i + 1);
      const parsed = openP !== -1 ? splitCallArgsTokens(tokens, openP) : null;
      if (parsed && parsed.args.length === 1) {
        findings.push({
          severity: "warn",
          ruleId: "no-effect-missing-deps",
          sourceRule: "react-vite.md",
          lineIndex: tok.lineIdx,
          message: `\`${tok.value}(...)\` called without a dependency array runs after every single render.`,
          remediation:
            "Pass an explicit dependency array (`[]` for mount-only or `[dep1, dep2]` for reactive external sync), or document intentional every-render execution with `guardrail-ignore`.",
        });
      }
    }
  }

  return findings;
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
  const isSrcClient = isJsTs && /(?:^|\/)src\//i.test(normalized);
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

    // 1b. no-vite-secret-env (Tier 1: block, JS/TS code & .env.* templates)
    if (
      (isJsTs && VITE_SECRET_ENV_RE.test(codeLine)) ||
      (isEnvTemplate && !/^\s*#/.test(rawLine) && VITE_SECRET_ENV_RE.test(rawLine))
    ) {
      record(
        "block",
        "no-vite-secret-env",
        "security.md",
        i,
        "`VITE_*` environment variable name suggests a secret or credential, which Vite bundles publicly into client JavaScript.",
        "Keep secrets server-side without the `VITE_` prefix; expose only public client configuration via `VITE_*`.",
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

    // 10b. no-tailwind-v3-directives
    if (isCss && /@tailwind\s+(?:base|components|utilities)\b/i.test(codeLine)) {
      record(
        "warn",
        "no-tailwind-v3-directives",
        "tailwind-css.md",
        i,
        "Legacy Tailwind CSS v3 `@tailwind` directive detected.",
        'Use Tailwind CSS v4 CSS-first `@import "tailwindcss";` and `@theme { ... }` instead.',
      );
    }

    // 10c. no-outline-none-without-focus
    if (
      (isJsxTsx || isHtml) &&
      /(?:^|[\s"'`])(?:focus:)?outline-none(?=[\s"'`]|$)/.test(codeLine) &&
      !hasVisibleFocusReplacement(maskedLines, i)
    ) {
      record(
        "warn",
        "no-outline-none-without-focus",
        "accessibility.md",
        i,
        "`outline-none` removes keyboard focus visibility without a replacement focus indicator.",
        "Pair `outline-none` with a visible `focus-visible:outline-*` or `focus-visible:ring-*` class.",
      );
    }

    // 10d. no-positive-tabindex
    if (
      (isJsxTsx || isHtml) &&
      /\btabIndex\s*=\s*(?:\{\s*\+?[1-9]\d*\s*\}|["']\s*\+?[1-9]\d*\s*["'])/i.test(codeLine)
    ) {
      record(
        "warn",
        "no-positive-tabindex",
        "accessibility.md",
        i,
        "Positive `tabIndex` overrides natural DOM tab order and disorients keyboard users.",
        "Use `tabIndex={0}` for focusable controls, `tabIndex={-1}` for programmatic focus, or reorder the DOM.",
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

  // 19. no-circular-dependency (Tier 1: block, applies across all non-test JS/TS files)
  if (isJsTs && !isTestFile) {
    for (const cycle of findCircularDependencies(filePath, content)) {
      if (
        cycle.startLineIndex !== cycle.lineIndex &&
        hasValidIgnore(lines, cycle.startLineIndex, "no-circular-dependency")
      ) {
        continue;
      }
      record(
        "block",
        "no-circular-dependency",
        "typescript-javascript.md",
        cycle.lineIndex,
        `Circular runtime dependency detected: \`${cycle.cycleDisplay}\`.`,
        "Break the cycle by extracting shared code into a lower-level module (e.g., `lib/` or `src/shared/`), using `import type` for type-only references, or inverting control via callbacks/parameters.",
      );
    }

    // 20. no-unshaken-library-import (Tier 2: warn, performance.md)
    for (const hit of findUnshakenLibraryImports(content)) {
      if (
        hit.startLineIndex !== hit.lineIndex &&
        hasValidIgnore(lines, hit.startLineIndex, "no-unshaken-library-import")
      ) {
        continue;
      }
      const message =
        hit.kind === "lodash-root"
          ? 'Root `"lodash"` import pulls the CommonJS bundle and hinders tree-shaking.'
          : `Namespace import (\`import * as ...\`) from \`"${hit.specifier}"\` disables tree-shaking and bundles the entire icon set.`;
      const remediation =
        hit.kind === "lodash-root"
          ? 'Prefer native JS/TS, named imports from `"lodash-es"`, or subpath imports (e.g., `"lodash/debounce"`).'
          : `Import only the specific icons you render by name from \`"${hit.specifier}"\`.`;
      record("warn", "no-unshaken-library-import", "performance.md", hit.lineIndex, message, remediation);
    }
  }

  // 20b. Zustand v5 static checks (Tier 1 blocks & Tier 2 warnings, zustand.md)
  if (isJsTs) {
    for (const hit of findZustandIssues(filePath, content, isTestFile)) {
      record(hit.severity, hit.ruleId, "zustand.md", hit.lineIndex, hit.message, hit.remediation);
    }

    // 20c. React 19, React Router v7, Vite, storage, test-focus & logging checks
    for (const hit of findReactAppIssues(content, { isJsxTsx, isTestFile, isSrcClient })) {
      record(hit.severity, hit.ruleId, hit.sourceRule, hit.lineIndex, hit.message, hit.remediation);
    }
  }

  // 21. no-render-blocking-script (Tier 2: warn, performance.md)
  if (isHtml) {
    for (const hit of findRenderBlockingScripts(maskedLines)) {
      record(
        "warn",
        "no-render-blocking-script",
        "performance.md",
        hit.lineIndex,
        'External `<script src="...">` without `type="module"`, `defer`, or `async` blocks HTML parsing and delays LCP.',
        'Add `type="module"`, `defer`, or `async` to external scripts in HTML.',
      );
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
