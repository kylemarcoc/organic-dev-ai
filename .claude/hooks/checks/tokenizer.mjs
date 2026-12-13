/**
 * Shared zero-dependency JS/TS tokenization and syntax helpers for guardrail hooks.
 */

/**
 * Escapes regex metacharacters in a literal string.
 * @param {string} value
 * @returns {string}
 */
export function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const NON_SUPPRESSIBLE_RULES = new Set(["no-hardcoded-secrets"]);

/**
 * Checks whether a line or its preceding line carries a valid reason-bearing ignore directive.
 * Security-critical secret rules cannot be suppressed inline.
 * @param {string[]} lines
 * @param {number} index
 * @param {string} ruleId
 * @returns {boolean}
 */
export function hasValidIgnore(lines, index, ruleId) {
  if (NON_SUPPRESSIBLE_RULES.has(ruleId)) {
    return false;
  }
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
export function stripInlineLineComment(line) {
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
export function maskBlockComments(lines, isHtml) {
  if (isHtml) {
    let inBlock = false;
    return lines.map((line) => {
      let result = "";
      let i = 0;
      while (i < line.length) {
        if (inBlock) {
          const closeIdx = line.indexOf("-->", i);
          if (closeIdx === -1) break;
          i = closeIdx + 3;
          inBlock = false;
          continue;
        }
        const openIdx = line.indexOf("<!--", i);
        if (openIdx === -1) {
          result += line.slice(i);
          break;
        }
        result += line.slice(i, openIdx);
        i = openIdx + 4;
        inBlock = true;
      }
      return result;
    });
  }

  let inBlock = false;
  let inTemplate = false;
  return lines.map((line) => {
    let result = "";
    let quote = null;
    let i = 0;
    while (i < line.length) {
      const ch = line[i];
      const next = line[i + 1];

      if (inBlock) {
        const closeIdx = line.indexOf("*/", i);
        if (closeIdx === -1) break;
        i = closeIdx + 2;
        inBlock = false;
        continue;
      }

      if (inTemplate) {
        result += ch;
        if (ch === "\\" && i + 1 < line.length) {
          result += next;
          i += 2;
          continue;
        }
        if (ch === "`") {
          inTemplate = false;
        }
        i += 1;
        continue;
      }

      if (quote) {
        result += ch;
        if (ch === "\\" && i + 1 < line.length) {
          result += next;
          i += 2;
          continue;
        }
        if (ch === quote) {
          quote = null;
        }
        i += 1;
        continue;
      }

      if (ch === "/" && next === "/") {
        result += line.slice(i);
        break;
      }

      if (ch === "/" && next === "*") {
        inBlock = true;
        i += 2;
        continue;
      }

      if (ch === '"' || ch === "'") {
        quote = ch;
        result += ch;
        i += 1;
        continue;
      }

      if (ch === "`") {
        inTemplate = true;
        result += ch;
        i += 1;
        continue;
      }

      result += ch;
      i += 1;
    }
    return result;
  });
}

const REGEX_PREFIX_KEYWORDS = new Set([
  "return",
  "throw",
  "case",
  "in",
  "of",
  "typeof",
  "void",
  "delete",
  "await",
  "yield",
  "new",
  "else",
  "do",
]);

const REGEX_PREFIX_PUNCT = new Set(["(", "[", "{", ",", ";"]);
const REGEX_PREFIX_OTHER = new Set(["=", ":", "!", "?", "&", "|", "^", "~", "+", "-", "%"]);

function canStartRegexLiteral(prevToken) {
  if (!prevToken) return true;
  if (prevToken.type === "ident") return REGEX_PREFIX_KEYWORDS.has(prevToken.value);
  if (prevToken.type === "punct") return REGEX_PREFIX_PUNCT.has(prevToken.value);
  if (prevToken.type === "other") return REGEX_PREFIX_OTHER.has(prevToken.value);
  return false;
}

function scanRegexLiteral(src, slashIdx) {
  let i = slashIdx + 1;
  let inCharClass = false;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "\n" || ch === "\r") return -1;
    if (ch === "\\" && i + 1 < src.length) {
      i += 2;
      continue;
    }
    if (ch === "[") {
      inCharClass = true;
      i += 1;
      continue;
    }
    if (ch === "]") {
      inCharClass = false;
      i += 1;
      continue;
    }
    if (ch === "/" && !inCharClass) {
      i += 1;
      while (i < src.length && /[a-z]/i.test(src[i])) {
        i += 1;
      }
      return i;
    }
    i += 1;
  }
  return -1;
}

/**
 * Tokenizes JS/TS source with comment, string, regex, and template-interpolation awareness
 * while tracking 0-based line indices.
 * @param {string} src
 * @returns {Array<{ type: "ident" | "string" | "punct" | "other", value: string, lineIdx: number }>}
 */
export function tokenizeJsTs(src) {
  const tokens = [];
  let lineIdx = 0;
  let i = 0;
  /** Stack of brace-depth counters for active `${...}` template interpolations. */
  const templateBraceStack = [];

  const scanTemplateChunk = () => {
    while (i < src.length) {
      const ch = src[i];
      if (ch === "\\" && i + 1 < src.length) {
        if (src[i + 1] === "\n") lineIdx += 1;
        i += 2;
        continue;
      }
      if (ch === "\n") {
        lineIdx += 1;
        i += 1;
        continue;
      }
      if (ch === "`") {
        i += 1;
        return;
      }
      if (ch === "$" && src[i + 1] === "{") {
        i += 2;
        templateBraceStack.push(1);
        return;
      }
      i += 1;
    }
  };

  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];

    if (ch === "\n") {
      lineIdx += 1;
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
        if (src[i] === "\n") lineIdx += 1;
        i += 1;
      }
      i = Math.min(src.length, i + 2);
      continue;
    }
    if (
      ch === "/" &&
      next !== "/" &&
      next !== "*" &&
      next !== ">" &&
      canStartRegexLiteral(tokens[tokens.length - 1])
    ) {
      const regexEnd = scanRegexLiteral(src, i);
      if (regexEnd !== -1) {
        tokens.push({ type: "other", value: "regex", lineIdx });
        i = regexEnd;
        continue;
      }
    }
    if (ch === "`") {
      const startLine = lineIdx;
      i += 1;
      tokens.push({ type: "other", value: "`", lineIdx: startLine });
      scanTemplateChunk();
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const startLine = lineIdx;
      let val = "";
      i += 1;
      while (i < src.length && src[i] !== quote && src[i] !== "\n") {
        if (src[i] === "\\" && i + 1 < src.length) {
          if (src[i + 1] === "\n") {
            lineIdx += 1;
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
      tokens.push({ type: "ident", value: src.slice(start, i), lineIdx });
      continue;
    }
    if (ch === "{" && templateBraceStack.length > 0) {
      templateBraceStack[templateBraceStack.length - 1] += 1;
      tokens.push({ type: "punct", value: ch, lineIdx });
      i += 1;
      continue;
    }
    if (ch === "}" && templateBraceStack.length > 0) {
      templateBraceStack[templateBraceStack.length - 1] -= 1;
      if (templateBraceStack[templateBraceStack.length - 1] === 0) {
        templateBraceStack.pop();
        i += 1;
        scanTemplateChunk();
        continue;
      }
      tokens.push({ type: "punct", value: ch, lineIdx });
      i += 1;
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
      tokens.push({ type: "punct", value: ch, lineIdx });
      i += 1;
      continue;
    }
    tokens.push({ type: "other", value: ch, lineIdx });
    i += 1;
  }

  return tokens;
}

/**
 * Checks whether `tokens[idx]` starts an optional TypeScript generic type argument list `<...>`
 * followed by `(`. Returns the index of `(` or `-1` if `idx` does not lead to a call.
 */
export function findCallOpenParenAfterOptionalGenerics(tokens, idx) {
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
 */
export function splitCallArgsTokens(tokens, openParenIdx) {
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
 */
export function findMatchingPunctToken(tokens, openIdx, openChar, closeChar) {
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
 */
export function parseImportClauseBindings(clause) {
  const bindings = [];
  if (clause.length === 0) return bindings;

  let i = 0;
  if (clause[i].type === "ident" && clause[i].value !== "type") {
    bindings.push({ imported: "default", local: clause[i].value });
    i += 1;
    if (clause[i]?.type === "punct" && clause[i]?.value === ",") {
      i += 1;
    }
  }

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
 * Finds opening `{` token indices corresponding to PascalCase React component bodies.
 * @returns {Set<number>}
 */
export function findComponentBodyBraceIndices(tokens) {
  const componentBraces = new Set();

  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i];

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
 * Checks whether an identifier is a PascalCase React component name (excluding ALL_CAPS constants).
 */
export function isPascalComponentName(name) {
  return typeof name === "string" && /^[A-Z][A-Za-z0-9]*$/.test(name) && /[a-z]/.test(name);
}

/**
 * Checks whether a token range contains JSX closing/self-closing syntax (`</` or `/>`).
 */
export function containsJsxTokens(tokens, startIdx, endIdx) {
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
