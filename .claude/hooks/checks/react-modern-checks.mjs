/**
 * Modern React 19, Security/Auth, Accessibility, Layout, Motion, TypeScript, and Testing
 * deterministic guardrail checks.
 */

import {
  findCallOpenParenAfterOptionalGenerics,
  findComponentBodyBraceIndices,
  findMatchingPunctToken,
  parseImportClauseBindings,
  splitCallArgsTokens,
  tokenizeJsTs,
} from "./tokenizer.mjs";

const REDIRECT_PARAM_NAMES = new Set([
  "redirect",
  "redirectto",
  "redirect_to",
  "next",
  "returnto",
  "return_to",
  "returnurl",
  "return_url",
  "callbackurl",
  "callback_url",
  "continue",
]);

const VITE_SECRET_DEFINE_RE =
  /\bprocess\.env\.[A-Z0-9_]*(?:SECRET|TOKEN|PRIVATE|PASSWORD|PASSWD|KEY|CREDENTIAL|DSN)[A-Z0-9_]*\b/;

const UNSTABLE_VIEWPORT_CLASS_RE =
  /(?:^|[\s"'`])(?:(?:[a-z0-9-]+:)*(?:h-screen|min-h-screen|w-screen|z-\[(?:9{3,}|[1-9]\d{3,})\]))(?=[\s"'`]|$)/;

// Class token with its variant chain: `w-[1200px]`, `md:min-w-[800px]`, `hover:grid-cols-4`.
const FIXED_PX_WIDTH_CLASS_RE = /(?:^|[\s"'`{])((?:[^\s"'`:{}]+:)*)!?(min-w|w)-\[(\d+(?:\.\d+)?)px\]!?(?=[\s"'`}]|$)/g;
const GRID_COLS_CLASS_RE = /(?:^|[\s"'`{])((?:[^\s"'`:{}]+:)*)!?grid-cols-(\d+)!?(?=[\s"'`}]|$)/g;
// `sm:`..`2xl:`, `min-[...]:`, and container-query `@md:` variants only apply at wider widths.
const WIDE_BREAKPOINT_VARIANT_RE = /^(?:sm|md|lg|xl|[2-9]xl|min-\[[^\]]+\]|@[^:]+)$/;
// `max-sm:`..`max-2xl:` and `max-[...]:` variants only apply below a breakpoint: desktop-first overrides.
const NARROW_BREAKPOINT_VARIANT_RE = /^max-(?:sm|md|lg|xl|[2-9]xl|\[[^\]]+\])$/;
const WIDTH_UTILITY_CLASS_RE = /(?:^|[\s"'`{])((?:[^\s"'`:{}]+:)*)!?(?:min-w|max-w|w)-[^\s"'`}]+/g;
const UNPREFIXED_MAX_WIDTH_RE = /(?:^|[\s"'`{])!?max-w-[^\s"'`}]+/;
const SCROLL_CONTAINER_RE = /(?:^|[\s"'`{])overflow-(?:x-)?(?:auto|scroll)(?=[\s"'`}]|$)/;
// Narrowest supported viewport per `ui-ux.md` ("Responsive Behavior").
const MIN_SUPPORTED_VIEWPORT_PX = 320;

// Motion & interaction checks (`motion-interaction.md`).
const TRANSITION_ALL_CLASS_RE = /(?:^|[\s"'`{])(?:[^\s"'`:{}]+:)*!?transition-all!?(?=[\s"'`}]|$)/;
const ANIMATE_CLASS_RE = /(?:^|[\s"'`{])((?:[^\s"'`:{}]+:)*)!?animate-([^\s"'`}]+?)!?(?=[\s"'`}]|$)/g;
// Opacity-only `pulse` skeletons and enter/exit `animate-in`/`-out` (tw-animate-css) are not flagged: the check
// targets looping movement, spinners included (`motion-safe:animate-spin`, as in Tailwind's docs).
const UNFLAGGED_ANIMATIONS = new Set(["none", "pulse", "in", "out"]);
const MOTION_VARIANT_RE = /(?:^|[\s"'`{:])motion-(?:safe|reduce):/;
// `hover:` changes to box size or text metrics reflow neighbors; color-only utilities (`hover:border-accent`) do not.
const HOVER_LAYOUT_CLASS_RE =
  /(?:^|[\s"'`{])((?:[^\s"'`:{}]+:)+)!?(-?(?:border(?:-[xytrblse])?(?:-\d+)?|font-(?:thin|extralight|light|normal|medium|semibold|bold|extrabold|black)|[pm][xytrblse]?-(?:\d+(?:\.\d+)?|px|\[[^\]\s]+\])|text-(?:xs|sm|base|lg|[2-9]?xl)(?:\/[^\s"'`}]+)?))!?(?=[\s"'`}]|$)/g;
const HOVER_VARIANT_RE = /^(?:group-|peer-)?hover(?:\/[\w-]+)?$/;
// Smooth scrolling and scroll timelines move content for reduced-motion users unless gated.
const SCROLL_MOTION_CLASS_RE =
  /(?:^|[\s"'`{])((?:[^\s"'`:{}]+:)*)!?(scroll-smooth|\[animation-timeline:[^\]\s]+\])!?(?=[\s"'`}]|$)/g;
const SCROLL_MOTION_RESET_RE = /motion-reduce:(?:[^\s"'`:{}]+:)*!?(?:scroll-auto|animate-none|\[animation(?:-timeline)?:[^\]\s]+\])/;
// Hover-triggered 3D rotation (tilt, flip cards); `motion-reduce:` resets count as a guard.
const HOVER_3D_CLASS_RE = /(?:^|[\s"'`{])((?:[^\s"'`:{}]+:)+)!?(-?rotate-[xy]-[^\s"'`}]+?)!?(?=[\s"'`}]|$)/g;
const HOVER_3D_RESET_RE = /motion-reduce:(?:[^\s"'`:{}]+:)*!?(?:rotate-[xy]-0|transform-none)(?=[\s"'`}]|$)/;
// `pointer-fine:` (or an arbitrary `[@media(pointer:fine)]:`) keeps hover tilt off touch and stylus input.
// The arbitrary form contains `:`, so it is matched on the raw variant chain, not per split variant.
const POINTER_FINE_CHAIN_RE = /(?:^|:)(?:any-)?pointer-fine:|\[@media[^\]]*\bpointer:\s*fine\b[^\]]*\]:/;
// A WebGL/WebGPU renderer, optionally assigned (`const renderer = new THREE.WebGLRenderer(`, `rendererRef.current = new WebGLRenderer(`).
const WEBGL_RENDERER_RE =
  /(?:(?:\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)(?:\s*:\s*[^=]+?)?|([A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)*))\s*=\s*)?\bnew\s+(?:[A-Za-z_$][\w$]*\.)?(WebGLRenderer|WebGPURenderer)\s*\(/;
// Glass surfaces (`tailwind-css.md`): blur comes from a token-driven `@utility`, and `backdrop-filter` is never animated.
const ARBITRARY_BACKDROP_CLASS_RE =
  /(?:^|[\s"'`{])((?:[^\s"'`:{}]+:)*)!?(backdrop-blur-\[[^\]\s]+\]|\[-?(?:webkit-)?backdrop-filter:[^\]\s]+\])!?(?=[\s"'`}]|$)/;
const ANIMATED_BACKDROP_CLASS_RE = /(?:^|[\s"'`{])(?:[^\s"'`:{}]+:)*!?transition-\[[^\]\s]*backdrop[^\]\s]*\]/;

/**
 * Returns true when a Tailwind variant chain (e.g. `md:hover:`) only applies at a wider breakpoint.
 * @param {string} chain
 */
function hasWideBreakpointVariant(chain) {
  return chain.split(":").some((variant) => WIDE_BREAKPOINT_VARIANT_RE.test(variant));
}

/**
 * Returns true when a Tailwind variant chain (e.g. `max-md:`) only applies below a breakpoint.
 * @param {string} chain
 */
function hasNarrowBreakpointVariant(chain) {
  return chain.split(":").some((variant) => NARROW_BREAKPOINT_VARIANT_RE.test(variant));
}

const UTC_DATE_SLICE_RE = /\.toISOString\s*\(\s*\)\s*(?:\.\s*slice\s*\(\s*0\s*,\s*10\s*\)|\.\s*split\s*\(\s*["']T["']\s*\)\s*\[\s*0\s*\])/;

const PARAM_PROPERTY_MODIFIERS = new Set(["public", "private", "protected", "readonly"]);

/**
 * Finds the end index of a JSX opening tag `<tag ...>` starting at `tagStartIdx` (`<`).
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
 * Extracts top-level JSX attribute names and spread presence from a JSX opening tag.
 */
function inspectJsxTagAttrs(tokens, tagStartIdx, tagEndIdx) {
  const attrs = new Set();
  let hasSpread = false;
  let braceDepth = 0;
  for (let k = tagStartIdx + 2; k < tagEndIdx; k += 1) {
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
    } else if (braceDepth === 0 && cur.type === "ident") {
      const next = tokens[k + 1];
      const prev = tokens[k - 1];
      if (prev?.value === "-") continue;
      if (
        next?.type === "other" &&
        next.value === "="
      ) {
        attrs.add(cur.value);
      } else if (
        next?.type === "other" &&
        next.value === "-" &&
        tokens[k + 2]?.type === "ident"
      ) {
        attrs.add(`${cur.value}-${tokens[k + 2].value}`);
      } else if (
        next &&
        (next.type === "ident" ||
          (next.type === "punct" && next.value === "{") ||
          (next.type === "other" && (next.value === ">" || next.value === "/")))
      ) {
        attrs.add(cur.value);
      }
    }
  }
  return { attrs, hasSpread };
}

/**
 * Checks if a token slice starts with an uncached promise expression (`fetch(...)`, `new Promise(...)`,
 * or `Promise.all/race/any/allSettled(...)`).
 */
function isUncachedPromiseArg(argTokens) {
  if (!argTokens || argTokens.length < 2) return false;
  const first = argTokens[0];
  const second = argTokens[1];
  if (first.type === "ident" && first.value === "fetch" && second.type === "punct" && second.value === "(") {
    return true;
  }
  if (first.type === "ident" && first.value === "new" && second.type === "ident" && second.value === "Promise") {
    return true;
  }
  if (
    first.type === "ident" &&
    first.value === "Promise" &&
    second.type === "punct" &&
    second.value === "." &&
    argTokens[2]?.type === "ident" &&
    (argTokens[2].value === "all" ||
      argTokens[2].value === "allSettled" ||
      argTokens[2].value === "race" ||
      argTokens[2].value === "any") &&
    argTokens[3]?.type === "punct" &&
    argTokens[3].value === "("
  ) {
    return true;
  }
  return false;
}

/**
 * Checks whether a token slice contains a `searchParams.get("<redirect-like>")` call.
 */
function containsRedirectParamRead(argTokens) {
  for (let i = 0; i < argTokens.length - 4; i += 1) {
    if (
      argTokens[i].type === "ident" &&
      argTokens[i].value === "get" &&
      argTokens[i - 1]?.value === "." &&
      argTokens[i + 1]?.value === "(" &&
      argTokens[i + 2]?.type === "string" &&
      REDIRECT_PARAM_NAMES.has(argTokens[i + 2].value.toLowerCase())
    ) {
      return argTokens[i + 2].value;
    }
  }
  return null;
}

/**
 * Checks whether a token slice contains a `<form` JSX opening tag.
 */
function containsJsxFormTag(tokens, startIdx, endIdx) {
  for (let i = startIdx; i < endIdx - 1; i += 1) {
    if (
      tokens[i].type === "other" &&
      tokens[i].value === "<" &&
      tokens[i - 1]?.value !== "/" &&
      tokens[i + 1]?.type === "ident" &&
      tokens[i + 1].value === "form"
    ) {
      const after = tokens[i + 2];
      if (
        after &&
        (after.type === "ident" ||
          (after.type === "punct" && after.value === "{") ||
          (after.type === "other" && (after.value === ">" || after.value === "/")))
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Runs modern React 19, security/auth, a11y, layout, TS erasableSyntaxOnly, and test checks.
 * @param {string} filePath
 * @param {string} content
 * @param {string[]} codeLines
 * @param {{
 *   isTsOnly: boolean,
 *   isJsxTsx: boolean,
 *   isTestFile: boolean,
 *   isSrcClient: boolean,
 *   usesTanStackQuery: boolean,
 * }} ctx
 */
export function findModernReactIssues(filePath, content, codeLines, ctx) {
  const { isTsOnly, isJsxTsx, isTestFile, usesTanStackQuery } = ctx;
  const findings = [];
  const normPath = filePath.replace(/\\/g, "/");
  const isViteConfig = /(?:^|\/)vite\.config\.[^/]+$/i.test(normPath);
  const isDts = /\.d\.[cm]?ts$/i.test(normPath);
  const tokens = tokenizeJsTs(content);

  // Pass 1: Collect relevant imports (`use` from react, `useFormStatus` from react-dom, `vitest`)
  const reactNamespaces = new Set(["React"]);
  const reactUseLocals = new Set();
  const useFormStatusLocals = new Set();
  let importsVitest = false;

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
        if (foundFrom !== -1) {
          const spec = tokens[foundFrom + 1].value;
          if (spec === "react") {
            if (clause.length >= 3 && clause[0].value === "*" && clause[1].value === "as" && clause[2].type === "ident") {
              reactNamespaces.add(clause[2].value);
            } else {
              for (const b of parseImportClauseBindings(clause)) {
                if (b.imported === "default") reactNamespaces.add(b.local);
                else if (b.imported === "use") reactUseLocals.add(b.local);
              }
            }
          } else if (spec === "react-dom") {
            for (const b of parseImportClauseBindings(clause)) {
              if (b.imported === "useFormStatus") useFormStatusLocals.add(b.local);
            }
          } else if (spec === "vitest") {
            importsVitest = true;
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

  // Compute component body ranges
  const componentBodyBraces = findComponentBodyBraceIndices(tokens);
  const componentBodyRanges = [];
  for (const openIdx of componentBodyBraces) {
    const closeIdx = findMatchingPunctToken(tokens, openIdx, "{", "}");
    if (closeIdx !== -1) {
      componentBodyRanges.push([openIdx, closeIdx]);
    }
  }

  const findEnclosingComponentRange = (idx) => {
    let best = null;
    for (const range of componentBodyRanges) {
      if (idx > range[0] && idx < range[1]) {
        if (!best || range[1] - range[0] < best[1] - best[0]) {
          best = range;
        }
      }
    }
    return best;
  };

  // Detect files calling TanStack useQuery* hooks for server-to-state sync detection
  const hasQueryHookCall =
    usesTanStackQuery &&
    /\buse(?:Suspense)?(?:Infinite)?Query\s*(?:<[^>]*>)?\s*\(/.test(content);

  // Pass 2: Token-based checks
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    const prev = i > 0 ? tokens[i - 1] : null;
    const next = i + 1 < tokens.length ? tokens[i + 1] : null;

    // 1. no-react-use-uncached-promise (Tier 1: block, react-vite.md)
    if (!isTestFile && tok.type === "ident") {
      let useCallOpen = -1;
      if (
        reactNamespaces.has(tok.value) &&
        tokens[i + 1]?.value === "." &&
        tokens[i + 2]?.type === "ident" &&
        tokens[i + 2].value === "use"
      ) {
        useCallOpen = findCallOpenParenAfterOptionalGenerics(tokens, i + 3);
      } else if (
        reactUseLocals.has(tok.value) &&
        prev?.value !== "." &&
        prev?.value !== "import" &&
        prev?.value !== "as" &&
        prev?.value !== "function"
      ) {
        useCallOpen = findCallOpenParenAfterOptionalGenerics(tokens, i + 1);
      }

      if (useCallOpen !== -1 && findEnclosingComponentRange(i)) {
        const split = splitCallArgsTokens(tokens, useCallOpen);
        if (split && split.args.length >= 1 && isUncachedPromiseArg(split.args[0])) {
          findings.push({
            severity: "block",
            ruleId: "no-react-use-uncached-promise",
            sourceRule: "react-vite.md",
            lineIndex: tok.lineIdx,
            message: "Calling React 19 `use()` with an uncached promise created during render (`fetch(...)` / `new Promise(...)`) causes an infinite Suspense loop.",
            remediation: "Create and cache the promise outside render (e.g., in a loader, TanStack Query, or event handler) and pass a stable promise reference to `use()`.",
          });
          continue;
        }
      }
    }

    // 2. no-use-form-status-same-component (Tier 2: warn, react-vite.md)
    if (
      !isTestFile &&
      isJsxTsx &&
      tok.type === "ident" &&
      useFormStatusLocals.has(tok.value) &&
      prev?.value !== "." &&
      prev?.value !== "import" &&
      prev?.value !== "as" &&
      findCallOpenParenAfterOptionalGenerics(tokens, i + 1) !== -1
    ) {
      const compRange = findEnclosingComponentRange(i);
      if (compRange && containsJsxFormTag(tokens, compRange[0], compRange[1])) {
        findings.push({
          severity: "warn",
          ruleId: "no-use-form-status-same-component",
          sourceRule: "react-vite.md",
          lineIndex: tok.lineIdx,
          message: "`useFormStatus()` only reads status from an ancestor `<form>`, never from a `<form>` rendered in the same component.",
          remediation: "Extract the submit button or status indicator into a child component rendered inside `<form>` and call `useFormStatus()` there.",
        });
        continue;
      }
    }

    // 3. no-non-erasable-ts-syntax (Tier 2: warn, typescript-javascript.md)
    if (isTsOnly && !isDts && tok.type === "ident") {
      if (
        tok.value === "enum" &&
        prev?.value !== "." &&
        prev?.value !== "declare" &&
        next?.type === "ident"
      ) {
        findings.push({
          severity: "warn",
          ruleId: "no-non-erasable-ts-syntax",
          sourceRule: "typescript-javascript.md",
          lineIndex: tok.lineIdx,
          message: `TypeScript \`enum ${next.value}\` is not erasable syntax and fails under \`erasableSyntaxOnly: true\`.`,
          remediation: "Replace `enum` with a `as const` object and derived union type (`type Foo = (typeof Foo)[keyof typeof Foo]`).",
        });
        continue;
      }
      if (
        tok.value === "namespace" &&
        prev?.value !== "." &&
        prev?.value !== "declare" &&
        next?.type === "ident"
      ) {
        findings.push({
          severity: "warn",
          ruleId: "no-non-erasable-ts-syntax",
          sourceRule: "typescript-javascript.md",
          lineIndex: tok.lineIdx,
          message: `TypeScript \`namespace ${next.value}\` is not erasable syntax and fails under \`erasableSyntaxOnly: true\`.`,
          remediation: "Use standard ES module exports instead of TypeScript `namespace` blocks.",
        });
        continue;
      }
      if (
        tok.value === "constructor" &&
        prev?.value !== "." &&
        next?.type === "punct" &&
        next.value === "("
      ) {
        const split = splitCallArgsTokens(tokens, i + 1);
        if (split) {
          for (const param of split.args) {
            if (param[0]?.type === "ident" && PARAM_PROPERTY_MODIFIERS.has(param[0].value)) {
              findings.push({
                severity: "warn",
                ruleId: "no-non-erasable-ts-syntax",
                sourceRule: "typescript-javascript.md",
                lineIndex: param[0].lineIdx,
                message: `Constructor parameter property (\`${param[0].value} ...\`) is not erasable syntax and fails under \`erasableSyntaxOnly: true\`.`,
                remediation: "Declare explicit class fields and assign them inside the constructor body.",
              });
              break;
            }
          }
        }
      }
    }

    // 4. no-unsafe-vite-config (Tier 1: block for empty envPrefix in vite.config.*)
    if (
      isViteConfig &&
      tok.type === "ident" &&
      tok.value === "envPrefix" &&
      next?.type === "other" &&
      next.value === ":"
    ) {
      const valTok = tokens[i + 2];
      let exposesAllEnv = false;
      if (valTok?.type === "string" && valTok.value.trim() === "") {
        exposesAllEnv = true;
      } else if (valTok?.type === "punct" && valTok.value === "[") {
        const closeBracket = findMatchingPunctToken(tokens, i + 2, "[", "]");
        if (closeBracket !== -1) {
          for (let k = i + 3; k < closeBracket; k += 1) {
            if (tokens[k].type === "string" && tokens[k].value.trim() === "") {
              exposesAllEnv = true;
              break;
            }
          }
        }
      }
      if (exposesAllEnv) {
        findings.push({
          severity: "block",
          ruleId: "no-unsafe-vite-config",
          sourceRule: "security.md",
          lineIndex: tok.lineIdx,
          message: 'Setting `envPrefix: ""` in Vite config leaks all host environment variables (including server secrets) into the client bundle.',
          remediation: 'Keep the default `"VITE_"` prefix or use an explicit non-empty public prefix.',
        });
        continue;
      }
    }

    // 5. no-unsafe-postmessage (Tier 2: warn, security.md)
    if (!isTestFile && tok.type === "ident") {
      // 5a. `addEventListener("message", handler)` missing `.origin` check
      if (
        tok.value === "addEventListener" &&
        prev?.value === "." &&
        next?.type === "punct" &&
        next.value === "("
      ) {
        const split = splitCallArgsTokens(tokens, i + 1);
        if (
          split &&
          split.args.length >= 2 &&
          split.args[0].length === 1 &&
          split.args[0][0].type === "string" &&
          split.args[0][0].value === "message"
        ) {
          const handler = split.args[1];
          const isInlineFn = handler.some(
            (t, idx) =>
              (t.type === "other" && t.value === "=" && handler[idx + 1]?.value === ">") ||
              (t.type === "ident" && t.value === "function"),
          );
          if (isInlineFn) {
            const checksOrigin = handler.some(
              (t, idx) => t.type === "ident" && t.value === "origin" && handler[idx - 1]?.value === ".",
            );
            if (!checksOrigin) {
              findings.push({
                severity: "warn",
                ruleId: "no-unsafe-postmessage",
                sourceRule: "security.md",
                lineIndex: tok.lineIdx,
                message: '`addEventListener("message", ...)` handler does not verify `event.origin`.',
                remediation: "Validate `event.origin` against an explicit allowlist and validate `event.data` with Zod before acting on messages.",
              });
            }
          }
        }
      }

      // 5b. `.postMessage(data, "*")`
      if (
        tok.value === "postMessage" &&
        prev?.value === "." &&
        next?.type === "punct" &&
        next.value === "("
      ) {
        const split = splitCallArgsTokens(tokens, i + 1);
        if (
          split &&
          split.args.length >= 2 &&
          split.args[1].length === 1 &&
          split.args[1][0].type === "string" &&
          split.args[1][0].value === "*"
        ) {
          findings.push({
            severity: "warn",
            ruleId: "no-unsafe-postmessage",
            sourceRule: "security.md",
            lineIndex: tok.lineIdx,
            message: '`postMessage(..., "*")` broadcasts messages to any origin.',
            remediation: "Specify the exact expected `targetOrigin` URL instead of `\"*\"`.",
          });
        }
      }
    }

    // 6. no-unsafe-window-open (Tier 2: warn, security.md)
    if (
      !isTestFile &&
      tok.type === "ident" &&
      tok.value === "open" &&
      prev?.value === "." &&
      (tokens[i - 2]?.value === "window" || tokens[i - 2]?.value === "globalThis") &&
      next?.type === "punct" &&
      next.value === "("
    ) {
      const split = splitCallArgsTokens(tokens, i + 1);
      if (split && split.args.length >= 1) {
        const targetIsBlank =
          split.args.length === 1 ||
          (split.args[1].length === 1 &&
            split.args[1][0].type === "string" &&
            split.args[1][0].value === "_blank");
        const featuresArg = split.args[2];
        const hasNoopener =
          featuresArg &&
          featuresArg.some((t) => t.type === "string" && /\bnoopener\b/i.test(t.value));
        if (targetIsBlank && !hasNoopener) {
          findings.push({
            severity: "warn",
            ruleId: "no-unsafe-window-open",
            sourceRule: "security.md",
            lineIndex: tok.lineIdx,
            message: '`window.open(...)` opens a new tab without `"noopener,noreferrer"` features.',
            remediation: 'Pass `"noopener,noreferrer"` as the third argument to `window.open(url, "_blank", "noopener,noreferrer")`.',
          });
        }
      }
    }

    // 7. no-open-redirect-sink (Tier 2: warn, auth.md)
    if (!isTestFile && tok.type === "ident") {
      if (
        (tok.value === "navigate" && prev?.value !== "." && prev?.value !== "function") ||
        ((tok.value === "assign" || tok.value === "replace") &&
          prev?.value === "." &&
          tokens[i - 2]?.value === "location")
      ) {
        const openP = findCallOpenParenAfterOptionalGenerics(tokens, i + 1);
        if (openP !== -1) {
          const split = splitCallArgsTokens(tokens, openP);
          const paramName = split?.args[0] ? containsRedirectParamRead(split.args[0]) : null;
          if (paramName) {
            findings.push({
              severity: "warn",
              ruleId: "no-open-redirect-sink",
              sourceRule: "auth.md",
              lineIndex: tok.lineIdx,
              message: `Passing URL query param \`"${paramName}"\` directly into \`${tok.value}(...)\` risks an open redirect.`,
              remediation: "Validate the redirect target as a single-leading-`/` relative path (reject `//`, protocol URLs, and fall back to a safe internal route).",
            });
          }
        }
      }
    }

    // 8. no-query-data-in-effect-state (Tier 2: warn, tanstack-query.md)
    if (
      !isTestFile &&
      hasQueryHookCall &&
      tok.type === "ident" &&
      (tok.value === "useEffect" || tok.value === "useLayoutEffect") &&
      (prev?.value !== "." || reactNamespaces.has(tokens[i - 2]?.value))
    ) {
      const openP = findCallOpenParenAfterOptionalGenerics(tokens, i + 1);
      if (openP !== -1) {
        const split = splitCallArgsTokens(tokens, openP);
        if (split && split.args.length >= 2) {
          const cb = split.args[0];
          const deps = split.args[1];
          const depsMentionsData = deps.some(
            (t) => t.type === "ident" && (t.value === "data" || /Data$/.test(t.value)),
          );
          if (depsMentionsData) {
            for (let k = 0; k < cb.length - 2; k += 1) {
              if (
                cb[k].type === "ident" &&
                /^set[A-Z]/.test(cb[k].value) &&
                cb[k + 1]?.type === "punct" &&
                cb[k + 1].value === "("
              ) {
                const setterCall = splitCallArgsTokens(cb, k + 1);
                const passesData = setterCall?.args.some((arg) =>
                  arg.some((t) => t.type === "ident" && (t.value === "data" || /Data$/.test(t.value))),
                );
                if (passesData) {
                  findings.push({
                    severity: "warn",
                    ruleId: "no-query-data-in-effect-state",
                    sourceRule: "tanstack-query.md",
                    lineIndex: cb[k].lineIdx,
                    message: `Syncing TanStack Query \`data\` into local state via \`${cb[k].value}(...)\` inside \`${tok.value}\` duplicates server state and causes stale renders.`,
                    remediation: "Read `data` directly from `useQuery`, transform via `select`, or derive values during render.",
                  });
                  break;
                }
              }
            }
          }
        }
      }
    }

    // 9. Accessibility JSX/TSX token checks (non-test JSX/TSX)
    if (isJsxTsx && !isTestFile && tok.type === "other" && tok.value === "<" && prev?.value !== "/" && prev?.type !== "ident") {
      if (next?.type === "ident" && (next.value === "div" || next.value === "span")) {
        const afterTag = tokens[i + 2];
        if (afterTag && (afterTag.type === "ident" || (afterTag.type === "punct" && afterTag.value === "{"))) {
          const tagEnd = findJsxOpeningTagEnd(tokens, i);
          if (tagEnd !== -1) {
            const { attrs, hasSpread } = inspectJsxTagAttrs(tokens, i, tagEnd);
            const hasKeyHandler =
              attrs.has("onKeyDown") || attrs.has("onKeyUp") || attrs.has("onKeyPress");
            if (attrs.has("onClick") && !hasSpread && !attrs.has("role") && !hasKeyHandler) {
              findings.push({
                severity: "warn",
                ruleId: "no-clickable-non-interactive",
                sourceRule: "accessibility.md",
                lineIndex: tok.lineIdx,
                message: `Clickable \`<${next.value} onClick={...}>\` is not keyboard-accessible or announced as an interactive control.`,
                remediation: 'Use a native `<button type="button">` or `<Link>` instead of attaching `onClick` to a non-interactive element.',
              });
            }
          }
        }
      } else if (next?.type === "ident" && next.value === "img") {
        const afterTag = tokens[i + 2];
        if (afterTag && (afterTag.type === "ident" || (afterTag.type === "punct" && afterTag.value === "{") || (afterTag.type === "other" && (afterTag.value === ">" || afterTag.value === "/")))) {
          const tagEnd = findJsxOpeningTagEnd(tokens, i);
          if (tagEnd !== -1) {
            const { attrs, hasSpread } = inspectJsxTagAttrs(tokens, i, tagEnd);
            if (!attrs.has("alt") && !hasSpread && !attrs.has("aria-hidden")) {
              findings.push({
                severity: "warn",
                ruleId: "no-missing-img-alt",
                sourceRule: "accessibility.md",
                lineIndex: tok.lineIdx,
                message: "`<img>` is missing an `alt` attribute.",
                remediation: 'Provide meaningful `alt` text describing the image, or `alt=""` for purely decorative images.',
              });
            }
          }
        }
      } else if (next?.type === "ident" && next.value === "a") {
        const afterTag = tokens[i + 2];
        if (afterTag && (afterTag.type === "ident" || (afterTag.type === "punct" && afterTag.value === "{"))) {
          const tagEnd = findJsxOpeningTagEnd(tokens, i);
          if (tagEnd !== -1) {
            const { attrs, hasSpread } = inspectJsxTagAttrs(tokens, i, tagEnd);
            if (attrs.has("onClick") && !attrs.has("href") && !hasSpread) {
              findings.push({
                severity: "warn",
                ruleId: "no-anchor-without-href",
                sourceRule: "accessibility.md",
                lineIndex: tok.lineIdx,
                message: "Anchor `<a>` with `onClick` but no `href` is not focusable or keyboard-activatable.",
                remediation: 'Use a native `<button type="button">` for actions or `<Link to="...">` for navigation.',
              });
            }
          }
        }
      }
    }

    // 10. Test-file checks
    if (isTestFile && tok.type === "ident") {
      // 10a. no-jest-api-in-vitest
      if (
        importsVitest &&
        tok.value === "jest" &&
        prev?.value !== "." &&
        tokens[i + 1]?.value === "." &&
        tokens[i + 2]?.type === "ident" &&
        /^(?:fn|mock|spyOn|useFakeTimers|useRealTimers|clearAllMocks|resetAllMocks|restoreAllMocks|advanceTimersByTime)$/.test(
          tokens[i + 2].value,
        )
      ) {
        findings.push({
          severity: "warn",
          ruleId: "no-jest-api-in-vitest",
          sourceRule: "testing.md",
          lineIndex: tok.lineIdx,
          message: `\`jest.${tokens[i + 2].value}(...)\` called in a Vitest file (will fail at runtime).`,
          remediation: `Use Vitest's \`vi.${tokens[i + 2].value}(...)\` imported from \`"vitest"\`.`,
        });
      }

      // 10b. no-fragile-test-selector
      if (
        (tok.value === "querySelector" || tok.value === "querySelectorAll") &&
        prev?.value === "." &&
        tokens[i - 2]?.type === "ident" &&
        (tokens[i - 2].value === "container" || tokens[i - 2].value === "document") &&
        next?.type === "punct" &&
        next.value === "("
      ) {
        findings.push({
          severity: "warn",
          ruleId: "no-fragile-test-selector",
          sourceRule: "testing.md",
          lineIndex: tok.lineIdx,
          message: `\`${tokens[i - 2].value}.${tok.value}(...)\` couples tests to DOM structure or CSS classes.`,
          remediation: "Prefer accessible Testing Library queries (`getByRole`, `getByLabelText`, `getByText`).",
        });
      }

      // 10c. no-msw-unhandled-default
      if (
        tok.value === "listen" &&
        prev?.value === "." &&
        tokens[i - 2]?.type === "ident" &&
        /(?:server|mswServer|mockServer)/i.test(tokens[i - 2].value) &&
        next?.type === "punct" &&
        next.value === "("
      ) {
        const split = splitCallArgsTokens(tokens, i + 1);
        if (split) {
          const hasOnUnhandled = split.args.some((arg) =>
            arg.some((t) => t.type === "ident" && t.value === "onUnhandledRequest"),
          );
          if (!hasOnUnhandled) {
            findings.push({
              severity: "warn",
              ruleId: "no-msw-unhandled-default",
              sourceRule: "testing.md",
              lineIndex: tok.lineIdx,
              message: "MSW `server.listen()` called without `onUnhandledRequest: \"error\"` allows unmocked live network requests to slip through.",
              remediation: 'Pass `{ onUnhandledRequest: "error" }` to `server.listen(...)` so unhandled requests fail tests deterministically.',
            });
          }
        }
      }
    }
  }

  // Pass 3: Fast line-level checks
  for (let i = 0; i < codeLines.length; i += 1) {
    const codeLine = codeLines[i];
    if (!codeLine.trim()) continue;

    // 11. no-unsafe-vite-config: secret process.env in vite.config.* `define`
    if (isViteConfig && VITE_SECRET_DEFINE_RE.test(codeLine)) {
      findings.push({
        severity: "warn",
        ruleId: "no-unsafe-vite-config",
        sourceRule: "security.md",
        lineIndex: i,
        message: "Referencing a secret-named `process.env.*` variable in Vite config risks inlining credentials into the client bundle.",
        remediation: "Keep secret env vars server-side only; never pass them through Vite `define`.",
      });
    }

    // 12. no-unstable-viewport-unit (Tier 2: warn, tailwind-css.md)
    if (isJsxTsx && !isTestFile && UNSTABLE_VIEWPORT_CLASS_RE.test(codeLine)) {
      findings.push({
        severity: "warn",
        ruleId: "no-unstable-viewport-unit",
        sourceRule: "tailwind-css.md",
        lineIndex: i,
        message: "Unstable viewport or arbitrary z-index utility (`h-screen`/`min-h-screen`/`w-screen`/`z-[999+]`) causes mobile chrome clipping, Windows horizontal scrollbars, or stacking collisions.",
        remediation: "Prefer `h-dvh`/`min-h-dvh`, `w-full`, and tokenized z-index layers (or native `<dialog>` Top Layer).",
      });
    }

    // 13. no-utc-date-slice (Tier 2: warn, typescript-javascript.md)
    if (!isTestFile && UTC_DATE_SLICE_RE.test(codeLine)) {
      findings.push({
        severity: "warn",
        ruleId: "no-utc-date-slice",
        sourceRule: "typescript-javascript.md",
        lineIndex: i,
        message: "`toISOString().slice(0, 10)` converts to UTC first, causing off-by-one local calendar date bugs in non-UTC timezones.",
        remediation: "Format local dates with `Intl.DateTimeFormat` or extract local year/month/day explicitly (or document intentional UTC with `guardrail-ignore`).",
      });
    }

    // 13b. no-undisposed-webgl-renderer (Tier 2: warn, motion-interaction.md 3D transforms & WebGL)
    // React Three Fiber's `<Canvas>` disposes its own renderer, so only hand-built renderers are checked.
    const renderer = !isTestFile && !isDts ? WEBGL_RENDERER_RE.exec(codeLine) : null;
    if (renderer) {
      const name = renderer[1] ?? renderer[2];
      const disposeRe = name
        ? new RegExp(
            `(?<![\\w$.])${name.replace(/\?\./g, ".").replace(/\$/g, "\\$").replace(/\./g, "\\??\\.")}\\s*\\??\\.\\s*dispose\\s*\\(`,
          )
        : /\.\s*dispose\s*\(/;
      if (!codeLines.some((line) => disposeRe.test(line))) {
        findings.push({
          severity: "warn",
          ruleId: "no-undisposed-webgl-renderer",
          sourceRule: "motion-interaction.md",
          lineIndex: i,
          message: `\`new ${renderer[3]}(...)\`${name ? ` (\`${name}\`)` : ""} is never disposed, so every remount leaks a GPU context until the browser drops the oldest one.`,
          remediation: `Call \`${name ?? "renderer"}.dispose()\` (with geometries, materials, and textures) in the unmount cleanup, or render through React Three Fiber's \`<Canvas>\`.`,
        });
      }
    }

    if (isJsxTsx && !isTestFile) {
      // Ancestors (scroll containers) open on this or earlier lines.
      const above = codeLines.slice(Math.max(0, i - 3), i + 1).join("\n");
      // A class list split across lines (`cn("grid-cols-3",\n "lg:grid-cols-6")`) continues until the next JSX tag.
      const classContext = [codeLine];
      for (let j = i + 1; j < Math.min(codeLines.length, i + 3) && !/^\s*<\/?[A-Za-z]/.test(codeLines[j]); j += 1) {
        classContext.push(codeLines[j]);
      }
      const continuationLinesBelow = classContext.slice(1);
      // When this line continues a class list, its earlier entries sit above, back to the element's opening tag.
      // A line ending in `>` closes a previous element, so its classes are not this element's.
      if (!/^\s*<[A-Za-z]/.test(codeLine)) {
        for (let j = i - 1; j >= Math.max(0, i - 2) && !/>\s*$/.test(codeLines[j]); j -= 1) {
          classContext.unshift(codeLines[j]);
          if (/^\s*<[A-Za-z]/.test(codeLines[j])) break;
        }
      }
      const classText = classContext.join("\n");

      // 14. no-fixed-pixel-width (Tier 2: warn, tailwind-css.md / ui-ux.md 320px floor)
      // Skipped when the element caps itself (`max-w-*`), overrides its width below a breakpoint
      // (desktop-first `max-md:w-full`), or sits in a scroll container opened just above,
      // the sanctioned pattern for wide tables and toolbars.
      for (const m of codeLine.matchAll(FIXED_PX_WIDTH_CLASS_RE)) {
        const px = Number(m[3]);
        if (px <= MIN_SUPPORTED_VIEWPORT_PX || hasWideBreakpointVariant(m[1])) continue;
        // The override must itself fit narrow screens: `max-md:w-[800px]` is the problem, not the fix.
        const hasNarrowWidthOverride = [...classText.matchAll(WIDTH_UTILITY_CLASS_RE)].some((n) => {
          if (!hasNarrowBreakpointVariant(n[1])) return false;
          const fixedPx = /-\[(\d+(?:\.\d+)?)px\]/.exec(n[0]);
          return !fixedPx || Number(fixedPx[1]) <= MIN_SUPPORTED_VIEWPORT_PX;
        });
        // Only this element's own tag counts: a `max-w-*` on a sibling earlier or later on the line does not cap it.
        // A tag split across lines (`cn("w-[480px]",\n "max-w-full")`) also counts its continuation lines.
        const tagStart = codeLine.lastIndexOf("<", m.index);
        const tagEnd = codeLine.indexOf(">", m.index);
        const ownTag = codeLine.slice(Math.max(0, tagStart), tagEnd === -1 ? undefined : tagEnd);
        const ownClasses =
          tagEnd !== -1 && tagStart !== -1
            ? ownTag
            : tagStart === -1
              ? classText
              : [ownTag, ...continuationLinesBelow].join("\n");
        if (hasNarrowWidthOverride || UNPREFIXED_MAX_WIDTH_RE.test(ownClasses) || SCROLL_CONTAINER_RE.test(above)) break;
        const scope = hasNarrowBreakpointVariant(m[1]) ? "applies on narrow screens" : "applies at every width";
        findings.push({
          severity: "warn",
          ruleId: "no-fixed-pixel-width",
          sourceRule: "tailwind-css.md",
          lineIndex: i,
          message: `\`${m[1]}${m[2]}-[${m[3]}px]\` ${scope}, so the element overflows viewports narrower than ${m[3]}px (the 320px floor in \`ui-ux.md\`).`,
          remediation: `Use fluid widths (\`w-full max-w-[${m[3]}px]\`), apply the fixed width from a breakpoint up (\`md:${m[2]}-[${m[3]}px]\`), or wrap wide content in an \`overflow-x-auto\` container.`,
        });
        break;
      }

      // 15. no-unresponsive-grid-cols (Tier 2: warn, tailwind-css.md mobile-first)
      // Only fully fixed grids: any breakpoint-prefixed `grid-cols-*` in the same class list, mobile-first (`lg:`)
      // or desktop-first (`max-sm:`), shows a deliberate mobile choice.
      for (const m of codeLine.matchAll(GRID_COLS_CLASS_RE)) {
        const cols = Number(m[2]);
        if (cols < 3 || hasWideBreakpointVariant(m[1]) || hasNarrowBreakpointVariant(m[1])) continue;
        const hasResponsiveCols = [...classText.matchAll(GRID_COLS_CLASS_RE)].some(
          (n) => hasWideBreakpointVariant(n[1]) || hasNarrowBreakpointVariant(n[1]),
        );
        if (hasResponsiveCols) break;
        findings.push({
          severity: "warn",
          ruleId: "no-unresponsive-grid-cols",
          sourceRule: "tailwind-css.md",
          lineIndex: i,
          message: `\`grid-cols-${cols}\` has no breakpoint variants, so phones get ${cols} squeezed columns.`,
          remediation: `Start mobile-first with fewer columns and add more upward (\`grid-cols-1 sm:grid-cols-2 lg:grid-cols-${cols}\`), or document an intentionally fixed grid (e.g. a calendar) with \`guardrail-ignore\`.`,
        });
        break;
      }

      // 16. no-transition-all (Tier 2: warn, motion-interaction.md)
      if (TRANSITION_ALL_CLASS_RE.test(codeLine)) {
        findings.push({
          severity: "warn",
          ruleId: "no-transition-all",
          sourceRule: "motion-interaction.md",
          lineIndex: i,
          message: "`transition-all` animates every changed property, including layout properties (width, padding, height), which causes jank and unintended motion.",
          remediation: "Name the properties: `transition-colors`, `transition-opacity`, `transition-transform`, or `transition-[opacity,transform]`.",
        });
      }

      // 17. no-unguarded-animation (Tier 2: warn, motion-interaction.md / accessibility.md reduced motion)
      for (const m of codeLine.matchAll(ANIMATE_CLASS_RE)) {
        if (UNFLAGGED_ANIMATIONS.has(m[2]) || MOTION_VARIANT_RE.test(m[1]) || MOTION_VARIANT_RE.test(classText)) continue;
        findings.push({
          severity: "warn",
          ruleId: "no-unguarded-animation",
          sourceRule: "motion-interaction.md",
          lineIndex: i,
          message: `\`${m[1]}animate-${m[2]}\` keeps moving for users who set \`prefers-reduced-motion: reduce\`.`,
          remediation: `Apply it only with motion allowed (\`motion-safe:animate-${m[2]}\`) or stop it with \`motion-reduce:animate-none\`.`,
        });
        break;
      }

      // 18. no-hover-layout-shift (Tier 2: warn, motion-interaction.md)
      for (const m of codeLine.matchAll(HOVER_LAYOUT_CLASS_RE)) {
        if (!m[1].split(":").some((variant) => HOVER_VARIANT_RE.test(variant))) continue;
        findings.push({
          severity: "warn",
          ruleId: "no-hover-layout-shift",
          sourceRule: "motion-interaction.md",
          lineIndex: i,
          message: `\`${m[1]}${m[2]}\` changes box size or text metrics on hover, so surrounding content jumps.`,
          remediation: "Show hover with color, shadow, `ring-*`, `outline-*`, or `transform`; reserve border width in the base state (`border-2 border-transparent hover:border-accent`).",
        });
        break;
      }

      // 19. no-unguarded-scroll-motion (Tier 2: warn, motion-interaction.md scroll-driven effects)
      for (const m of codeLine.matchAll(SCROLL_MOTION_CLASS_RE)) {
        if (MOTION_VARIANT_RE.test(m[1]) || SCROLL_MOTION_RESET_RE.test(classText)) continue;
        findings.push({
          severity: "warn",
          ruleId: "no-unguarded-scroll-motion",
          sourceRule: "motion-interaction.md",
          lineIndex: i,
          message: `\`${m[1]}${m[2]}\` moves content on scroll for users who set \`prefers-reduced-motion: reduce\`.`,
          remediation: `Apply it only with motion allowed (\`motion-safe:${m[2]}\`), so reduced motion gets instant scrolling and the static layout.`,
        });
        break;
      }

      // 20. no-unguarded-3d-hover (Tier 2: warn, motion-interaction.md 3D transforms)
      // One finding names every missing guard: reduced motion and fine-pointer input.
      for (const m of codeLine.matchAll(HOVER_3D_CLASS_RE)) {
        const variants = m[1].split(":");
        if (!variants.some((variant) => HOVER_VARIANT_RE.test(variant))) continue;
        const missingMotionGuard = !MOTION_VARIANT_RE.test(m[1]) && !HOVER_3D_RESET_RE.test(classText);
        const missingPointerGuard = !POINTER_FINE_CHAIN_RE.test(m[1]);
        if (!missingMotionGuard && !missingPointerGuard) continue;
        const gaps = [
          missingMotionGuard && "for users who set `prefers-reduced-motion: reduce`",
          missingPointerGuard && "on touch and stylus input (no `pointer-fine:`)",
        ].filter(Boolean);
        const guarded = `${missingMotionGuard ? "motion-safe:" : ""}${missingPointerGuard ? "pointer-fine:" : ""}${m[1]}${m[2]}`;
        findings.push({
          severity: "warn",
          ruleId: "no-unguarded-3d-hover",
          sourceRule: "motion-interaction.md",
          lineIndex: i,
          message: `\`${m[1]}${m[2]}\` tilts or flips in 3D on hover ${gaps.join(" and ")}.`,
          remediation: `Gate it: \`${guarded}\`${missingMotionGuard ? " (or reset it with `motion-reduce:transform-none`)" : ""}.`,
        });
        break;
      }

      // 21. no-arbitrary-backdrop-blur (Tier 2: warn, tailwind-css.md translucent surfaces)
      const backdrop = ARBITRARY_BACKDROP_CLASS_RE.exec(codeLine);
      if (backdrop) {
        findings.push({
          severity: "warn",
          ruleId: "no-arbitrary-backdrop-blur",
          sourceRule: "tailwind-css.md",
          lineIndex: i,
          message: `\`${backdrop[1]}${backdrop[2]}\` hard-codes a glass blur in one component, so surfaces drift apart and skip the reduced-transparency and no-support fallbacks.`,
          remediation: "Define glass once as a token-driven `@utility` (blur, surface alpha, border from `@theme`, with fallbacks) and apply that class.",
        });
      }

      // 22. no-animated-backdrop-filter (Tier 2: warn, tailwind-css.md translucent surfaces / performance.md)
      if (ANIMATED_BACKDROP_CLASS_RE.test(codeLine)) {
        findings.push({
          severity: "warn",
          ruleId: "no-animated-backdrop-filter",
          sourceRule: "tailwind-css.md",
          lineIndex: i,
          message: "Transitioning `backdrop-filter` repaints the blurred region on every frame, which janks scrolling and input.",
          remediation: "Keep the blur static and animate the glass surface's `opacity` or `transform` (`transition-[opacity,transform]`).",
        });
      }
    }
  }

  return findings;
}
