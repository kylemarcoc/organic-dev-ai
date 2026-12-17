/**
 * Extended deterministic React 19, TanStack Query v5, React Router v8, A11y,
 * Zod v4, effect-cleanup, and package.json guardrail checks.
 */

import {
  findCallOpenParenAfterOptionalGenerics,
  findComponentBodyBraceIndices,
  findMatchingPunctToken,
  isPascalComponentName,
  parseImportClauseBindings,
  splitCallArgsTokens,
  tokenizeJsTs,
} from "./tokenizer.mjs";

const QUERY_HOOK_NAMES = new Set([
  "useQuery",
  "useSuspenseQuery",
  "useInfiniteQuery",
  "useSuspenseInfiniteQuery",
  "queryOptions",
  "infiniteQueryOptions",
]);

const REMOVED_QUERY_CALLBACK_KEYS = new Set(["onSuccess", "onError", "onSettled"]);

const EFFECT_RESOURCE_CONSTRUCTORS = new Set([
  "ResizeObserver",
  "IntersectionObserver",
  "MutationObserver",
  "WebSocket",
  "EventSource",
  "Worker",
  "BroadcastChannel",
]);

const EFFECT_CLEANUP_TIMERS = new Set(["setInterval", "setTimeout", "requestAnimationFrame"]);

const DOWNLOAD_EXT_RE = /\.(?:pdf|csv|zip|gz|tar|png|jpe?g|webp|svg|ico|mp4|mp3|xlsx?|docx?)$/i;

const LEAKED_CONDITIONAL_RE =
  /(?<![!&|><=\w$.])(?:[A-Za-z_$][\w$.]*\.length|(?:count|total|totalCount|itemCount|numItems|size))\s*&&\s*\(?\s*<[A-Za-z]/;

// Dead controls: `onClick={() => {}}` / `onClick={() => undefined}` and a bare `href="#"` (skip links like `href="#main"` are fine).
const EMPTY_ONCLICK_RE = /\bonClick=\{\s*(?:async\s*)?\(\s*\)\s*=>\s*(?:\{\s*\}|undefined|null)\s*\}/;
const HASH_ONLY_HREF_RE = /\bhref=(?:(["'])#\1|\{\s*(["'`])#\2\s*\})/;

const ZOD_V4_REMOVED_ERRORS_RE =
  /(?:\.error|\b(?:zodError|parseError|validationError|zErr))\.errors\b/;
const ZOD_V4_DEPRECATED_FORMAT_RE =
  /(?:\.error|\b(?:zodError|parseError|validationError|zErr))\.(?:format|flatten)\s*\(\s*\)/;

/**
 * Finds the end index of a JSX opening tag `<tag ...>` starting at `tagStartIdx` (`<`).
 * Tracks `{...}` expression depth so arrow functions (`=>`) inside JSX props do not close the tag.
 */
function findJsxOpeningTagEnd(tokens, tagStartIdx) {
  let braceDepth = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  for (let i = tagStartIdx + 2; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (t.type === "punct") {
      if (t.value === "{") braceDepth += 1;
      else if (t.value === "}") braceDepth = Math.max(0, braceDepth - 1);
      else if (t.value === "(") parenDepth += 1;
      else if (t.value === ")") parenDepth = Math.max(0, parenDepth - 1);
      else if (t.value === "[") bracketDepth += 1;
      else if (t.value === "]") bracketDepth = Math.max(0, bracketDepth - 1);
      else if (t.value === ";" && braceDepth === 0 && parenDepth === 0 && bracketDepth === 0) {
        return -1;
      }
    } else if (
      braceDepth === 0 &&
      parenDepth === 0 &&
      bracketDepth === 0 &&
      t.type === "other" &&
      t.value === ">" &&
      tokens[i - 1]?.value !== "="
    ) {
      return i;
    }
  }
  return -1;
}

/**
 * Finds top-level property keys inside an object literal token slice `{ ... }`.
 */
function findTopLevelObjectKeys(objTokens) {
  const keys = [];
  if (
    objTokens.length < 2 ||
    objTokens[0].type !== "punct" ||
    objTokens[0].value !== "{" ||
    objTokens[objTokens.length - 1].type !== "punct" ||
    objTokens[objTokens.length - 1].value !== "}"
  ) {
    return keys;
  }

  let braceDepth = 0;
  let parenDepth = 0;
  let bracketDepth = 0;

  for (let i = 1; i < objTokens.length - 1; i += 1) {
    const t = objTokens[i];
    const atObjectTop = braceDepth === 0 && parenDepth === 0 && bracketDepth === 0;

    if (atObjectTop && t.type === "ident") {
      const next = objTokens[i + 1];
      const prev = objTokens[i - 1];
      const afterBoundary =
        i === 1 || (prev?.type === "punct" && (prev.value === "," || prev.value === "{"));
      if (
        afterBoundary &&
        ((next?.type === "other" && next.value === ":") ||
          (next?.type === "punct" && next.value === "(") ||
          (next?.type === "punct" && (next.value === "," || next.value === "}")))
      ) {
        keys.push({ name: t.value, lineIdx: t.lineIdx });
      }
    }

    if (t.type === "punct") {
      if (t.value === "{") braceDepth += 1;
      else if (t.value === "}") braceDepth = Math.max(0, braceDepth - 1);
      else if (t.value === "(") parenDepth += 1;
      else if (t.value === ")") parenDepth = Math.max(0, parenDepth - 1);
      else if (t.value === "[") bracketDepth += 1;
      else if (t.value === "]") bracketDepth = Math.max(0, bracketDepth - 1);
    }
  }

  return keys;
}

/**
 * Inspects an effect callback token slice for persistent browser/resource registrations
 * without a top-level cleanup `return` statement.
 */
function findUncleanedEffectResource(callbackTokens) {
  if (!callbackTokens || callbackTokens.length < 4) return null;

  // Locate the callback block body `{ ... }`
  let bodyOpenIdx = -1;
  let parenDepth = 0;
  for (let i = 0; i < callbackTokens.length; i += 1) {
    const t = callbackTokens[i];
    if (t.type === "punct" && t.value === "(") parenDepth += 1;
    else if (t.type === "punct" && t.value === ")") parenDepth = Math.max(0, parenDepth - 1);
    else if (
      parenDepth === 0 &&
      t.type === "other" &&
      t.value === "=" &&
      callbackTokens[i + 1]?.type === "other" &&
      callbackTokens[i + 1]?.value === ">"
    ) {
      if (callbackTokens[i + 2]?.type === "punct" && callbackTokens[i + 2]?.value === "{") {
        bodyOpenIdx = i + 2;
      }
      break;
    } else if (parenDepth === 0 && t.type === "punct" && t.value === "{") {
      bodyOpenIdx = i;
      break;
    }
  }

  if (bodyOpenIdx === -1) return null;
  const bodyCloseIdx = findMatchingPunctToken(callbackTokens, bodyOpenIdx, "{", "}");
  if (bodyCloseIdx === -1) return null;

  let braceDepth = 0;
  let innerParenDepth = 0;
  let nestedFnDepth = 0;
  const fnBodyCloseStack = [];
  let hasCleanupReturn = false;
  let resourceHit = null;

  for (let i = bodyOpenIdx + 1; i < bodyCloseIdx; i += 1) {
    const t = callbackTokens[i];
    const prev = i > bodyOpenIdx + 1 ? callbackTokens[i - 1] : null;
    const next = i + 1 < bodyCloseIdx ? callbackTokens[i + 1] : null;

    if (t.type === "punct" && t.value === "}") {
      while (fnBodyCloseStack.length > 0 && fnBodyCloseStack[fnBodyCloseStack.length - 1] === i) {
        fnBodyCloseStack.pop();
        nestedFnDepth = Math.max(0, nestedFnDepth - 1);
      }
      braceDepth = Math.max(0, braceDepth - 1);
      continue;
    }
    if (t.type === "punct" && t.value === "{") {
      braceDepth += 1;
      continue;
    }
    if (t.type === "punct" && t.value === "(") {
      innerParenDepth += 1;
      continue;
    }
    if (t.type === "punct" && t.value === ")") {
      innerParenDepth = Math.max(0, innerParenDepth - 1);
      continue;
    }

    // Track nested arrow / function block scopes so their `return` does not count as effect cleanup
    if (t.type === "other" && t.value === "=" && next?.type === "other" && next.value === ">") {
      if (callbackTokens[i + 2]?.type === "punct" && callbackTokens[i + 2]?.value === "{") {
        const closeNested = findMatchingPunctToken(callbackTokens, i + 2, "{", "}");
        if (closeNested !== -1) {
          nestedFnDepth += 1;
          fnBodyCloseStack.push(closeNested);
        }
      }
      continue;
    }
    if (t.type === "ident" && t.value === "function") {
      let cursor = i + 1;
      if (callbackTokens[cursor]?.type === "ident") cursor += 1;
      const openP = findCallOpenParenAfterOptionalGenerics(callbackTokens, cursor);
      const closeP = openP !== -1 ? findMatchingPunctToken(callbackTokens, openP, "(", ")") : -1;
      if (closeP !== -1) {
        for (let j = closeP + 1; j < bodyCloseIdx; j += 1) {
          if (callbackTokens[j].type === "punct" && callbackTokens[j].value === "{") {
            const closeNested = findMatchingPunctToken(callbackTokens, j, "{", "}");
            if (closeNested !== -1) {
              nestedFnDepth += 1;
              fnBodyCloseStack.push(closeNested);
            }
            break;
          }
          if (callbackTokens[j].type === "punct" && callbackTokens[j].value === ";") break;
        }
      }
      continue;
    }

    // Detect non-empty top-level `return <cleanup>` at the effect callback's own function scope
    if (nestedFnDepth === 0 && t.type === "ident" && t.value === "return" && prev?.value !== ".") {
      const returnsSomething =
        next && !(next.type === "punct" && (next.value === ";" || next.value === "}"));
      if (returnsSomething) {
        hasCleanupReturn = true;
      }
      continue;
    }

    if (!resourceHit) {
      if (
        t.type === "ident" &&
        t.value === "addEventListener" &&
        prev?.type === "punct" &&
        prev.value === "." &&
        next?.type === "punct" &&
        next.value === "("
      ) {
        resourceHit = { name: "addEventListener", lineIdx: t.lineIdx };
      } else if (
        t.type === "ident" &&
        EFFECT_CLEANUP_TIMERS.has(t.value) &&
        next?.type === "punct" &&
        next.value === "(" &&
        (prev?.value !== "." ||
          callbackTokens[i - 2]?.value === "window" ||
          callbackTokens[i - 2]?.value === "globalThis")
      ) {
        resourceHit = { name: t.value, lineIdx: t.lineIdx };
      } else if (
        t.type === "ident" &&
        t.value === "new" &&
        next?.type === "ident" &&
        EFFECT_RESOURCE_CONSTRUCTORS.has(next.value)
      ) {
        resourceHit = { name: `new ${next.value}`, lineIdx: t.lineIdx };
      } else if (
        t.type === "ident" &&
        t.value === "createObjectURL" &&
        prev?.value === "." &&
        callbackTokens[i - 2]?.value === "URL" &&
        next?.type === "punct" &&
        next.value === "("
      ) {
        resourceHit = { name: "URL.createObjectURL", lineIdx: t.lineIdx };
      }
    }
  }

  return resourceHit && !hasCleanupReturn ? resourceHit : null;
}

/**
 * Runs extended deterministic checks over JS/TS/JSX/TSX source.
 * @param {string} content
 * @param {string[]} codeLines
 * @param {{
 *   isJsxTsx: boolean,
 *   isTestFile: boolean,
 *   isSrcClient: boolean,
 *   usesTanStackQuery: boolean,
 *   usesZod: boolean,
 * }} ctx
 * @returns {Array<{ severity: "block" | "warn", ruleId: string, sourceRule: string, lineIndex: number, message: string, remediation: string }>}
 */
export function findExtendedReactIssues(content, codeLines, ctx) {
  const { isJsxTsx, isTestFile, isSrcClient, usesTanStackQuery, usesZod } = ctx;
  const findings = [];
  const tokens = tokenizeJsTs(content);

  // Pass 1: Collect React imports (`forwardRef` / namespace)
  const reactNamespaces = new Set(["React"]);
  const reactForwardRefLocals = new Set();

  let topBrace = 0;
  let topParen = 0;
  let topBracket = 0;
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    const prev = i > 0 ? tokens[i - 1] : null;
    const atTopLevel = topBrace === 0 && topParen === 0 && topBracket === 0;

    if (atTopLevel && tok.type === "ident" && tok.value === "import" && prev?.value !== ".") {
      const next = tokens[i + 1];
      if (next && next.type !== "string" && !(next.type === "punct" && (next.value === "(" || next.value === "."))) {
        const clause = [];
        let j = i + 1;
        let innerBrace = 0;
        let foundFrom = -1;
        while (j < tokens.length) {
          const t = tokens[j];
          if (innerBrace === 0 && t.type === "punct" && t.value === ";") break;
          if (innerBrace === 0 && t.type === "ident" && t.value === "from" && tokens[j + 1]?.type === "string") {
            foundFrom = j;
            break;
          }
          if (t.type === "punct" && t.value === "{") innerBrace += 1;
          else if (t.type === "punct" && t.value === "}") innerBrace = Math.max(0, innerBrace - 1);
          clause.push(t);
          j += 1;
        }
        if (foundFrom !== -1 && tokens[foundFrom + 1].value === "react") {
          if (clause.length >= 3 && clause[0].value === "*" && clause[1].value === "as" && clause[2].type === "ident") {
            reactNamespaces.add(clause[2].value);
          } else {
            for (const b of parseImportClauseBindings(clause)) {
              if (b.imported === "default") reactNamespaces.add(b.local);
              else if (b.imported === "forwardRef") reactForwardRefLocals.add(b.local);
            }
          }
        }
        i = j;
        continue;
      }
    }

    if (tok.type === "punct") {
      if (tok.value === "{") topBrace += 1;
      else if (tok.value === "}") topBrace = Math.max(0, topBrace - 1);
      else if (tok.value === "(") topParen += 1;
      else if (tok.value === ")") topParen = Math.max(0, topParen - 1);
      else if (tok.value === "[") topBracket += 1;
      else if (tok.value === "]") topBracket = Math.max(0, topBracket - 1);
    }
  }

  // Compute React component body ranges and `useState(...)` lazy-init ranges
  const componentBodyBraces = findComponentBodyBraceIndices(tokens);
  const componentBodyRanges = [];
  for (const openIdx of componentBodyBraces) {
    const closeIdx = findMatchingPunctToken(tokens, openIdx, "{", "}");
    if (closeIdx !== -1) {
      componentBodyRanges.push([openIdx, closeIdx]);
    }
  }

  const useStateCallRanges = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (tok.type === "ident" && tok.value === "useState") {
      const openP = findCallOpenParenAfterOptionalGenerics(tokens, i + 1);
      if (openP !== -1) {
        const closeP = findMatchingPunctToken(tokens, openP, "(", ")");
        if (closeP !== -1) {
          useStateCallRanges.push([openP, closeP]);
        }
      }
    }
  }

  const isInsideComponentBody = (idx) =>
    componentBodyRanges.some(([start, end]) => idx > start && idx < end);
  const isInsideUseStateInit = (idx) =>
    useStateCallRanges.some(([start, end]) => idx > start && idx < end);

  // Pass 2: Token-level checks
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    const prev = i > 0 ? tokens[i - 1] : null;
    const next = i + 1 < tokens.length ? tokens[i + 1] : null;

    // 1. no-query-client-in-component (Tier 1: block)
    if (
      !isTestFile &&
      tok.type === "ident" &&
      tok.value === "new" &&
      next?.type === "ident" &&
      next.value === "QueryClient" &&
      isInsideComponentBody(i) &&
      !isInsideUseStateInit(i)
    ) {
      findings.push({
        severity: "block",
        ruleId: "no-query-client-in-component",
        sourceRule: "tanstack-query.md",
        lineIndex: tok.lineIdx,
        message: "Instantiating `new QueryClient()` inside a component body wipes the entire query cache on every render.",
        remediation: "Create `QueryClient` at module scope or lazily via `useState(() => new QueryClient(...))`.",
      });
      continue;
    }

    // 2. no-tanstack-v4-query-callbacks (Tier 1: block)
    if (
      usesTanStackQuery &&
      tok.type === "ident" &&
      QUERY_HOOK_NAMES.has(tok.value) &&
      prev?.value !== "function" &&
      prev?.value !== "const" &&
      prev?.value !== "let" &&
      prev?.value !== "var"
    ) {
      const openP = findCallOpenParenAfterOptionalGenerics(tokens, i + 1);
      if (openP !== -1) {
        const split = splitCallArgsTokens(tokens, openP);
        if (split && split.args.length >= 1) {
          const keys = findTopLevelObjectKeys(split.args[0]);
          for (const key of keys) {
            if (REMOVED_QUERY_CALLBACK_KEYS.has(key.name)) {
              findings.push({
                severity: "block",
                ruleId: "no-tanstack-v4-query-callbacks",
                sourceRule: "tanstack-query.md",
                lineIndex: key.lineIdx,
                message: `\`${key.name}\` on \`${tok.value}(...)\` was removed in TanStack Query v5 and will not run.`,
                remediation: "Handle query side effects declaratively via render state, Error Boundaries, or `QueryCache` callbacks.",
              });
            } else if (key.name === "keepPreviousData") {
              findings.push({
                severity: "block",
                ruleId: "no-tanstack-v4-query-callbacks",
                sourceRule: "tanstack-query.md",
                lineIndex: key.lineIdx,
                message: `\`keepPreviousData\` option on \`${tok.value}(...)\` was removed in TanStack Query v5.`,
                remediation: "Pass `placeholderData: keepPreviousData` (imported from `@tanstack/react-query`) instead.",
              });
            }
          }
        }
      }
      continue;
    }

    // 3a. no-react-19-deprecated-apis: `Component.defaultProps =` / `Component.propTypes =` (Tier 1: block)
    if (
      !isTestFile &&
      tok.type === "ident" &&
      isPascalComponentName(tok.value) &&
      prev?.value !== "." &&
      tokens[i + 1]?.type === "punct" &&
      tokens[i + 1]?.value === "." &&
      tokens[i + 2]?.type === "ident" &&
      (tokens[i + 2].value === "defaultProps" || tokens[i + 2].value === "propTypes") &&
      tokens[i + 3]?.type === "other" &&
      tokens[i + 3]?.value === "=" &&
      tokens[i + 4]?.value !== "="
    ) {
      const propName = tokens[i + 2].value;
      findings.push({
        severity: "block",
        ruleId: "no-react-19-deprecated-apis",
        sourceRule: "react-vite.md",
        lineIndex: tok.lineIdx,
        message: `\`${tok.value}.${propName}\` was removed for function components in React 19.`,
        remediation:
          propName === "defaultProps"
            ? "Use ES6 default parameter values in the component props destructuring instead."
            : "Use TypeScript prop interfaces (and Zod at runtime boundaries) instead of `propTypes`.",
      });
      continue;
    }

    // 3b. no-react-19-deprecated-apis: `forwardRef(...)` / `React.forwardRef(...)` (Tier 2: warn)
    if (!isTestFile && tok.type === "ident") {
      if (
        reactNamespaces.has(tok.value) &&
        tokens[i + 1]?.value === "." &&
        tokens[i + 2]?.type === "ident" &&
        tokens[i + 2].value === "forwardRef" &&
        findCallOpenParenAfterOptionalGenerics(tokens, i + 3) !== -1
      ) {
        findings.push({
          severity: "warn",
          ruleId: "no-react-19-deprecated-apis",
          sourceRule: "react-vite.md",
          lineIndex: tok.lineIdx,
          message: "`React.forwardRef(...)` is deprecated in React 19.",
          remediation: "Accept `ref` directly as a regular prop on the function component.",
        });
        continue;
      }
      if (
        reactForwardRefLocals.has(tok.value) &&
        prev?.value !== "." &&
        prev?.value !== "import" &&
        prev?.value !== "as" &&
        findCallOpenParenAfterOptionalGenerics(tokens, i + 1) !== -1
      ) {
        findings.push({
          severity: "warn",
          ruleId: "no-react-19-deprecated-apis",
          sourceRule: "react-vite.md",
          lineIndex: tok.lineIdx,
          message: "`forwardRef(...)` is deprecated in React 19.",
          remediation: "Accept `ref` directly as a regular prop on the function component.",
        });
        continue;
      }
    }

    // 4. no-uncleaned-effect-resource (Tier 2: warn)
    if (
      !isTestFile &&
      tok.type === "ident" &&
      (tok.value === "useEffect" || tok.value === "useLayoutEffect") &&
      (prev?.value !== "." || reactNamespaces.has(tokens[i - 2]?.value))
    ) {
      const openP = findCallOpenParenAfterOptionalGenerics(tokens, i + 1);
      if (openP !== -1) {
        const split = splitCallArgsTokens(tokens, openP);
        if (split && split.args.length >= 1) {
          const hit = findUncleanedEffectResource(split.args[0]);
          if (hit) {
            findings.push({
              severity: "warn",
              ruleId: "no-uncleaned-effect-resource",
              sourceRule: "react-vite.md",
              lineIndex: hit.lineIdx,
              message: `\`${tok.value}\` registers \`${hit.name}\` without returning a cleanup function, risking memory or listener leaks.`,
              remediation: "Return a cleanup function (`return () => { ... }`) to remove listeners, clear intervals, disconnect observers, or revoke object URLs.",
            });
          }
        }
      }
      continue;
    }

    // JSX-only token checks
    if (isJsxTsx && !isTestFile) {
      // 5. no-unstable-context-value: `<FooContext value={{ ... }}>` or `<Foo.Provider value={{ ... }}>`
      if (
        tok.type === "other" &&
        tok.value === "<" &&
        prev?.value !== "/" &&
        next?.type === "ident" &&
        isPascalComponentName(next.value)
      ) {
        const isContextTag =
          next.value.endsWith("Context") ||
          (tokens[i + 2]?.value === "." && tokens[i + 3]?.type === "ident" && tokens[i + 3].value === "Provider");
        if (isContextTag) {
          const tagEnd = findJsxOpeningTagEnd(tokens, i);
          if (tagEnd !== -1) {
            for (let k = i + 2; k < tagEnd - 3; k += 1) {
              if (
                tokens[k].type === "ident" &&
                tokens[k].value === "value" &&
                tokens[k + 1]?.type === "other" &&
                tokens[k + 1].value === "=" &&
                tokens[k + 2]?.type === "punct" &&
                tokens[k + 2].value === "{" &&
                tokens[k + 3]?.type === "punct" &&
                tokens[k + 3].value === "{"
              ) {
                findings.push({
                  severity: "warn",
                  ruleId: "no-unstable-context-value",
                  sourceRule: "react-vite.md",
                  lineIndex: tokens[k].lineIdx,
                  message: "Passing an inline object literal to a Context `value={{ ... }}` creates a new reference on every render and re-renders all consumers.",
                  remediation: "Memoize the context value with `useMemo` or split fast-changing state from stable action callbacks.",
                });
                break;
              }
            }
          }
        }
      }

      // 6. no-missing-button-type: `<button ...>` without explicit `type=` or `{...props}` spread
      if (
        tok.type === "other" &&
        tok.value === "<" &&
        prev?.value !== "/" &&
        prev?.type !== "ident" &&
        next?.type === "ident" &&
        next.value === "button"
      ) {
        const afterTag = tokens[i + 2];
        const looksLikeJsxTag =
          afterTag &&
          (afterTag.type === "ident" ||
            (afterTag.type === "punct" && afterTag.value === "{") ||
            (afterTag.type === "other" && (afterTag.value === ">" || afterTag.value === "/")));
        if (looksLikeJsxTag) {
          const tagEnd = findJsxOpeningTagEnd(tokens, i);
          if (tagEnd !== -1) {
            let hasTypeAttr = false;
            let hasSpread = false;
            let braceDepth = 0;
            for (let k = i + 2; k < tagEnd; k += 1) {
              const cur = tokens[k];
              if (cur.type === "punct" && cur.value === "{") {
                if (
                  braceDepth === 0 &&
                  tokens[k + 1]?.value === "." &&
                  tokens[k + 2]?.value === "." &&
                  tokens[k + 3]?.value === "."
                ) {
                  hasSpread = true;
                }
                braceDepth += 1;
              } else if (cur.type === "punct" && cur.value === "}") {
                braceDepth = Math.max(0, braceDepth - 1);
              } else if (
                braceDepth === 0 &&
                cur.type === "ident" &&
                cur.value === "type" &&
                tokens[k + 1]?.type === "other" &&
                tokens[k + 1].value === "="
              ) {
                hasTypeAttr = true;
              }
            }
            if (!hasTypeAttr && !hasSpread) {
              findings.push({
                severity: "warn",
                ruleId: "no-missing-button-type",
                sourceRule: "accessibility.md",
                lineIndex: tok.lineIdx,
                message: 'Native `<button>` is missing an explicit `type` attribute (defaults to `type="submit"` inside forms).',
                remediation: 'Specify `type="button"` for non-submit actions or `type="submit"` explicitly.',
              });
            }
          }
        }
      }

      // 7. no-internal-anchor-nav: `<a href="/...">` in JSX/TSX (excluding `download` / `_blank` / `/api/`)
      if (
        tok.type === "other" &&
        tok.value === "<" &&
        prev?.value !== "/" &&
        prev?.type !== "ident" &&
        next?.type === "ident" &&
        next.value === "a"
      ) {
        const afterTag = tokens[i + 2];
        if (afterTag && (afterTag.type === "ident" || (afterTag.type === "punct" && afterTag.value === "{"))) {
          const tagEnd = findJsxOpeningTagEnd(tokens, i);
          if (tagEnd !== -1) {
            let hasDownloadOrBlank = false;
            let internalHrefToken = null;
            let braceDepth = 0;
            for (let k = i + 2; k < tagEnd; k += 1) {
              const cur = tokens[k];
              if (cur.type === "punct" && cur.value === "{") braceDepth += 1;
              else if (cur.type === "punct" && cur.value === "}") braceDepth = Math.max(0, braceDepth - 1);
              else if (braceDepth === 0 && cur.type === "ident") {
                if (cur.value === "download") {
                  hasDownloadOrBlank = true;
                } else if (
                  cur.value === "target" &&
                  tokens[k + 1]?.value === "=" &&
                  tokens[k + 2]?.type === "string" &&
                  tokens[k + 2].value === "_blank"
                ) {
                  hasDownloadOrBlank = true;
                } else if (
                  cur.value === "href" &&
                  tokens[k + 1]?.value === "=" &&
                  tokens[k + 2]?.type === "string"
                ) {
                  const hrefVal = tokens[k + 2].value;
                  if (
                    hrefVal.startsWith("/") &&
                    !hrefVal.startsWith("//") &&
                    !hrefVal.startsWith("/api/") &&
                    !DOWNLOAD_EXT_RE.test(hrefVal)
                  ) {
                    internalHrefToken = tokens[k + 2];
                  }
                }
              }
            }
            if (internalHrefToken && !hasDownloadOrBlank) {
              findings.push({
                severity: "warn",
                ruleId: "no-internal-anchor-nav",
                sourceRule: "react-router.md",
                lineIndex: internalHrefToken.lineIdx,
                message: `Internal anchor \`<a href="${internalHrefToken.value}">\` triggers a full page reload and resets React/query state.`,
                remediation: 'Use `<Link to="...">` or `<NavLink to="...">` from `"react-router"` for internal SPA navigation.',
              });
            }
          }
        }
      }

      // 8. no-array-index-key: `.map((item, idx) => <Tag key={idx} />)`
      if (
        tok.type === "ident" &&
        tok.value === "map" &&
        prev?.type === "punct" &&
        prev.value === "."
      ) {
        const openP = findCallOpenParenAfterOptionalGenerics(tokens, i + 1);
        if (openP !== -1) {
          const split = splitCallArgsTokens(tokens, openP);
          if (split && split.args.length >= 1) {
            const cb = split.args[0];
            let paramOpen = -1;
            if (cb[0]?.type === "punct" && cb[0].value === "(") {
              paramOpen = 0;
            } else if (cb[0]?.type === "ident" && cb[0].value === "function") {
              paramOpen = cb[1]?.value === "(" ? 1 : cb[2]?.value === "(" ? 2 : -1;
            }
            if (paramOpen !== -1) {
              const paramSplit = splitCallArgsTokens(cb, paramOpen);
              if (paramSplit && paramSplit.args.length >= 2) {
                const secondParam = paramSplit.args[1];
                const indexIdent = secondParam[0]?.type === "ident" ? secondParam[0].value : null;
                if (indexIdent && !indexIdent.startsWith("_")) {
                  for (let k = paramSplit.closeParenIdx + 1; k < cb.length - 4; k += 1) {
                    if (
                      cb[k].type === "ident" &&
                      cb[k].value === "map" &&
                      cb[k - 1]?.type === "punct" &&
                      cb[k - 1]?.value === "."
                    ) {
                      const nestedOpen = findCallOpenParenAfterOptionalGenerics(cb, k + 1);
                      const nestedClose =
                        nestedOpen !== -1 ? findMatchingPunctToken(cb, nestedOpen, "(", ")") : -1;
                      if (nestedClose !== -1) {
                        k = nestedClose;
                        continue;
                      }
                    }
                    if (
                      cb[k].type === "ident" &&
                      cb[k].value === "key" &&
                      cb[k + 1]?.type === "other" &&
                      cb[k + 1].value === "=" &&
                      cb[k + 2]?.type === "punct" &&
                      cb[k + 2].value === "{" &&
                      cb[k + 3]?.type === "ident" &&
                      cb[k + 3].value === indexIdent &&
                      cb[k + 4]?.type === "punct" &&
                      cb[k + 4].value === "}"
                    ) {
                      findings.push({
                        severity: "warn",
                        ruleId: "no-array-index-key",
                        sourceRule: "react-vite.md",
                        lineIndex: cb[k].lineIdx,
                        message: `Using array index \`key={${indexIdent}}\` in \`.map(...)\` breaks component identity when items are reordered, filtered, or inserted.`,
                        remediation: "Use a stable unique entity ID (e.g., `key={item.id}`) instead of the array index.",
                      });
                      break;
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  }

  // Pass 3: Fast line-level checks
  for (let i = 0; i < codeLines.length; i += 1) {
    const codeLine = codeLines[i];
    if (!codeLine.trim()) continue;

    // 9. no-leaked-conditional-render (Tier 2: warn, JSX/TSX only)
    if (isJsxTsx && !isTestFile && LEAKED_CONDITIONAL_RE.test(codeLine)) {
      findings.push({
        severity: "warn",
        ruleId: "no-leaked-conditional-render",
        sourceRule: "react-vite.md",
        lineIndex: i,
        message: "Numeric conditional `count && <...>` / `.length && <...>` renders a literal `0` into the DOM when falsy.",
        remediation: "Use an explicit boolean guard (`items.length > 0 ? <... /> : null` or `Boolean(count)`).",
      });
    }

    // 10. no-internal-anchor-nav: `window.location.href = "/..."` (Tier 2: warn)
    if (
      !isTestFile &&
      isSrcClient &&
      /\b(?:window\.)?location\.href\s*=\s*["']\/(?!\/|api\/)[^"']*["']/.test(codeLine)
    ) {
      findings.push({
        severity: "warn",
        ruleId: "no-internal-anchor-nav",
        sourceRule: "react-router.md",
        lineIndex: i,
        message: "Assigning an internal path to `location.href` forces a full page reload instead of SPA navigation.",
        remediation: 'Use `useNavigate()` or `<Link to="...">` from `"react-router"` (or document intentional hard reload with `guardrail-ignore`).',
      });
    }

    // 10b. no-dead-control: `onClick={() => {}}` or `href="#"` in JSX/TSX (Tier 2: warn)
    if (isJsxTsx && !isTestFile && (EMPTY_ONCLICK_RE.test(codeLine) || HASH_ONLY_HREF_RE.test(codeLine))) {
      findings.push({
        severity: "warn",
        ruleId: "no-dead-control",
        sourceRule: "ui-ux.md",
        lineIndex: i,
        message: "Control does nothing when activated (`onClick={() => {}}` or `href=\"#\"`), so it looks interactive but is dead.",
        remediation: "Wire the control to real behavior, use `<Link to=\"...\">` for navigation, or leave it out until it works (document an intentional stub with `guardrail-ignore`).",
      });
    }

    // 11. no-zod-v4-removed-errors & z.coerce.number() (Zod files only)
    if (usesZod) {
      if (ZOD_V4_REMOVED_ERRORS_RE.test(codeLine)) {
        findings.push({
          severity: "block",
          ruleId: "no-zod-v4-removed-errors",
          sourceRule: "zod.md",
          lineIndex: i,
          message: "`ZodError.errors` was removed in Zod v4.",
          remediation: "Read validation failures from `error.issues` instead.",
        });
      } else if (ZOD_V4_DEPRECATED_FORMAT_RE.test(codeLine)) {
        findings.push({
          severity: "warn",
          ruleId: "no-zod-v4-removed-errors",
          sourceRule: "zod.md",
          lineIndex: i,
          message: "`error.format()` / `error.flatten()` are deprecated in Zod v4.",
          remediation: "Use top-level `z.flattenError(error)`, `z.treeifyError(error)`, or `z.prettifyError(error)`.",
        });
      }
      if (/\bz\.coerce\.number\s*\(/.test(codeLine)) {
        findings.push({
          severity: "warn",
          ruleId: "no-zod-v4-removed-errors",
          sourceRule: "zod.md",
          lineIndex: i,
          message: '`z.coerce.number()` coerces empty form strings `""` to `0` silently.',
          remediation: "Validate/preprocess blank strings explicitly before converting to number (or document intentional coercion with `guardrail-ignore`).",
        });
      }
    }
  }

  return findings;
}

/**
 * Parses major semver integer from a package.json version range string, or returns `null`.
 */
function parseMajorVersion(range) {
  if (typeof range !== "string") return null;
  const match = range.match(/(\d+)\./);
  return match ? Number.parseInt(match[1], 10) : null;
}

/**
 * Inspects `package.json` for legacy, unshaken, or incompatible React ecosystem packages.
 * @param {string} content
 * @param {string[]} lines
 * @returns {Array<{ severity: "block" | "warn", ruleId: string, sourceRule: string, lineIndex: number, message: string, remediation: string }>}
 */
export function findPackageJsonIssues(content, lines) {
  const findings = [];
  let pkg;
  try {
    pkg = JSON.parse(content);
  } catch {
    return findings;
  }
  if (!pkg || typeof pkg !== "object") return findings;

  const allDeps = {
    ...(pkg.dependencies && typeof pkg.dependencies === "object" ? pkg.dependencies : {}),
    ...(pkg.devDependencies && typeof pkg.devDependencies === "object" ? pkg.devDependencies : {}),
  };

  const findPkgLine = (pkgName) => {
    const escaped = pkgName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`"${escaped}"\\s*:`);
    const idx = lines.findIndex((l) => re.test(l));
    return idx === -1 ? 0 : idx;
  };

  const routerDomMajor = parseMajorVersion(allDeps["react-router-dom"]);
  // v6 apps need `react-router-dom` (core-workflow.md: follow the installed major); flag it from v7.
  if ("react-router-dom" in allDeps && !(routerDomMajor !== null && routerDomMajor < 7)) {
    findings.push({
      severity: "warn",
      ruleId: "no-legacy-package-in-pkg-json",
      sourceRule: "react-router.md",
      lineIndex: findPkgLine("react-router-dom"),
      message: '`"react-router-dom"` is legacy in React Router v7 and removed in v8.',
      remediation: 'Install `"react-router"` v8 and import router APIs from `"react-router"` (`RouterProvider` from `"react-router/dom"`).',
    });
  }

  if ("moment" in allDeps) {
    findings.push({
      severity: "warn",
      ruleId: "no-legacy-package-in-pkg-json",
      sourceRule: "typescript-javascript.md",
      lineIndex: findPkgLine("moment"),
      message: '`"moment"` is deprecated and adds significant bundle weight.',
      remediation: "Use `Intl.DateTimeFormat`, `date-fns`, or `dayjs` instead.",
    });
  }

  if ("framer-motion" in allDeps) {
    findings.push({
      severity: "warn",
      ruleId: "no-legacy-package-in-pkg-json",
      sourceRule: "motion-interaction.md",
      lineIndex: findPkgLine("framer-motion"),
      message: '`"framer-motion"` is the legacy name of Motion for React.',
      remediation: 'Install `"motion"` and import from `"motion/react"` (same API), then remove `"framer-motion"`.',
    });
  }

  if ("lodash" in allDeps) {
    findings.push({
      severity: "warn",
      ruleId: "no-legacy-package-in-pkg-json",
      sourceRule: "performance.md",
      lineIndex: findPkgLine("lodash"),
      message: 'Root `"lodash"` (CommonJS) hinders Vite tree-shaking.',
      remediation: 'Prefer native JS/TS utilities or `"lodash-es"` for tree-shakable imports.',
    });
  }

  if ("@hookform/resolvers" in allDeps && "zod" in allDeps) {
    const resolversMajor = parseMajorVersion(allDeps["@hookform/resolvers"]);
    const zodMajor = parseMajorVersion(allDeps.zod);
    if (resolversMajor !== null && resolversMajor < 5 && zodMajor !== null && zodMajor >= 4) {
      findings.push({
        severity: "warn",
        ruleId: "no-legacy-package-in-pkg-json",
        sourceRule: "react-hook-form.md",
        lineIndex: findPkgLine("@hookform/resolvers"),
        message: `\`@hookform/resolvers\` (${allDeps["@hookform/resolvers"]}) is incompatible with Zod v${zodMajor}.`,
        remediation: "Upgrade `@hookform/resolvers` to `^5.0.0` or newer for Zod v4 support.",
      });
    }
  }

  return findings;
}
