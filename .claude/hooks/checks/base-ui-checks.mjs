/**
 * Base UI deterministic guardrail checks (`base-ui.md`).
 *
 * - `no-legacy-base-ui-package` (Tier 1, always): the deprecated pre-1.0 `@base-ui-components/react`.
 * - `prefer-base-ui-primitive` (Tier 2): competing headless-library imports and hand-rolled
 *   `role="dialog"`-style widgets, only in hosts whose `package.json` lists `@base-ui/react`, so
 *   repos standardized on Radix, React Aria, or Headless UI are left alone.
 * - `no-radix-state-selectors` (Tier 2): Radix `data-[state=...]` selectors in a file that imports
 *   Base UI, which never sets `data-state`, so the styles silently never apply.
 */

import fs from "node:fs";
import path from "node:path";

const BASE_UI_PACKAGE = "@base-ui/react";
const LEGACY_SPECIFIER_RE = /^@base-ui-components\/react(?:\/|$)/;
const BASE_UI_SPECIFIER_RE = /^@base-ui\/react(?:\/|$)/;
// Headless primitive libraries that overlap with Base UI. Radix icons and colors are not primitives.
const COMPETING_SPECIFIER_RE =
  /^(?:@radix-ui\/(?!react-icons(?:\/|$)|colors(?:\/|$))|radix-ui(?:\/|$)|@headlessui\/react(?:\/|$)|react-aria(?:-components)?(?:\/|$)|@ariakit\/react(?:\/|$)|@reach\/)/;
const IMPORT_SPECIFIER_RE = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)(["'])([^"'\n]+)\1/g;
const WIDGET_ROLE_RE = /\brole\s*=\s*\{?\s*["'`](dialog|alertdialog|menu|listbox|tooltip)["'`]|\baria-modal\b/;
// `<` not preceded by an identifier or closing bracket, so TS generics (`useState<boolean>`) are skipped.
const TAG_OPEN_RE = /(?<![\w$)\]])<([A-Za-z][\w.:-]*)\b/g;
const RADIX_STATE_SELECTOR_RE = /data-\[state[=~^$*|]|\[data-state(?:[=~^$*|]|\])|\bdata-state\s*=\s*["'{]/;
const TAG_LOOKBACK_LINES = 8;

/** @type {Map<string, boolean>} */
const hostCache = new Map();

/**
 * Whether the nearest `package.json` above the file lists `@base-ui/react` as a dependency.
 * @param {string} absFilePath
 * @returns {boolean}
 */
export function hostUsesBaseUi(absFilePath) {
  let dir = path.dirname(absFilePath);
  for (let depth = 0; depth < 12; depth += 1) {
    const pkgPath = path.join(dir, "package.json");
    if (hostCache.has(pkgPath)) return /** @type {boolean} */ (hostCache.get(pkgPath));
    if (fs.existsSync(pkgPath)) {
      let uses = false;
      try {
        uses = dependencyNames(JSON.parse(fs.readFileSync(pkgPath, "utf8"))).has(BASE_UI_PACKAGE);
      } catch {
        // An unreadable or malformed package.json is treated as "not a Base UI host".
        uses = false;
      }
      hostCache.set(pkgPath, uses);
      return uses;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return false;
}

/**
 * @param {unknown} pkg parsed package.json
 * @returns {Set<string>}
 */
function dependencyNames(pkg) {
  const names = new Set();
  if (!pkg || typeof pkg !== "object") return names;
  for (const field of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
    const deps = /** @type {Record<string, unknown>} */ (pkg)[field];
    if (deps && typeof deps === "object") {
      for (const name of Object.keys(deps)) names.add(name);
    }
  }
  return names;
}

/**
 * Finds the tag that owns an attribute on line `i` (same line or an opening tag a few lines above).
 * @param {string[]} codeLines
 * @param {number} i
 * @param {number} attrIndex column of the attribute on line `i`
 * @returns {{ name: string, key: string } | null} tag name and a position key unique to that tag
 */
function owningTag(codeLines, i, attrIndex) {
  for (let j = i; j >= Math.max(0, i - TAG_LOOKBACK_LINES); j -= 1) {
    const text = j === i ? codeLines[j].slice(0, attrIndex) : codeLines[j];
    const tags = [...text.matchAll(TAG_OPEN_RE)];
    if (tags.length > 0) {
      const last = tags[tags.length - 1];
      return { name: last[1], key: `${j}:${last.index}` };
    }
  }
  return null;
}

/**
 * Finds Base UI violations in a JS/TS source file.
 * @param {string[]} codeLines comment-masked source lines
 * @param {{ isJsxTsx: boolean, isBaseUiHost: () => boolean }} ctx `isBaseUiHost` is called lazily
 * @returns {Array<{ severity: "block" | "warn", ruleId: string, sourceRule: string, lineIndex: number, message: string, remediation: string }>}
 */
export function findBaseUiIssues(codeLines, { isJsxTsx, isBaseUiHost }) {
  const findings = [];
  /** @type {boolean | undefined} */
  let hostCached;
  const host = () => (hostCached ??= isBaseUiHost());
  let importsBaseUi = false;
  const reportedTags = new Set();

  for (let i = 0; i < codeLines.length; i += 1) {
    for (const m of codeLines[i].matchAll(IMPORT_SPECIFIER_RE)) {
      const specifier = m[2];
      if (BASE_UI_SPECIFIER_RE.test(specifier)) importsBaseUi = true;
      if (LEGACY_SPECIFIER_RE.test(specifier)) {
        findings.push({
          severity: "block",
          ruleId: "no-legacy-base-ui-package",
          sourceRule: "base-ui.md",
          lineIndex: i,
          message: `\`${specifier}\` is the deprecated pre-1.0 Base UI package; it was renamed to \`@base-ui/react\`.`,
          remediation: `Install \`@base-ui/react\` and import from \`${specifier.replace("@base-ui-components/react", "@base-ui/react")}\`.`,
        });
      } else if (COMPETING_SPECIFIER_RE.test(specifier) && host()) {
        findings.push({
          severity: "warn",
          ruleId: "prefer-base-ui-primitive",
          sourceRule: "base-ui.md",
          lineIndex: i,
          message: `\`${specifier}\` adds a second headless primitive library to an app that uses Base UI.`,
          remediation: "Use the matching Base UI primitive through its `src/shared/ui/` wrapper, or document an intentional exception with `guardrail-ignore prefer-base-ui-primitive: <reason>`.",
        });
      }
    }
  }

  if (!isJsxTsx) return findings;

  for (let i = 0; i < codeLines.length; i += 1) {
    const line = codeLines[i];

    const role = WIDGET_ROLE_RE.exec(line);
    if (role) {
      const owner = owningTag(codeLines, i, role.index);
      const tag = owner?.name;
      // Native <dialog> is allowed; capitalized components (including Base UI parts) manage their own roles.
      if (owner && tag && tag !== "dialog" && /^[a-z]/.test(tag) && !reportedTags.has(owner.key) && host()) {
        reportedTags.add(owner.key);
        findings.push({
          severity: "warn",
          ruleId: "prefer-base-ui-primitive",
          sourceRule: "base-ui.md",
          lineIndex: i,
          message: `Hand-rolled \`<${tag} ${role[1] ? `role="${role[1]}"` : "aria-modal"}>\` widget in an app that uses Base UI.`,
          remediation: "Build it from the Base UI primitive (Dialog, AlertDialog, Menu, Select/Combobox, Tooltip) wrapped in `src/shared/ui/`, which handles focus, dismissal, and ARIA state.",
        });
      }
    }

    if (importsBaseUi && RADIX_STATE_SELECTOR_RE.test(line)) {
      findings.push({
        severity: "warn",
        ruleId: "no-radix-state-selectors",
        sourceRule: "base-ui.md",
        lineIndex: i,
        message: "Base UI never sets Radix's `data-state` attribute, so this selector never matches.",
        remediation: "Use Base UI state attributes: `data-open:`/`data-closed:`, `data-checked:`, `data-highlighted:`, `data-starting-style:`/`data-ending-style:`.",
      });
    }
  }

  return findings;
}

/**
 * Flags the deprecated Base UI package and mixed headless libraries in `package.json`.
 * @param {string} content
 * @param {string[]} lines
 * @returns {Array<{ severity: "block" | "warn", ruleId: string, sourceRule: string, lineIndex: number, message: string, remediation: string }>}
 */
export function findBaseUiPackageJsonIssues(content, lines) {
  const findings = [];
  let pkg;
  try {
    pkg = JSON.parse(content);
  } catch {
    return findings;
  }
  const names = dependencyNames(pkg);
  const lineOf = (name) => {
    const idx = lines.findIndex((l) => l.includes(`"${name}"`));
    return idx === -1 ? 0 : idx;
  };

  for (const name of names) {
    if (LEGACY_SPECIFIER_RE.test(name)) {
      findings.push({
        severity: "block",
        ruleId: "no-legacy-base-ui-package",
        sourceRule: "base-ui.md",
        lineIndex: lineOf(name),
        message: `\`"${name}"\` is the deprecated pre-1.0 Base UI package; it was renamed to \`"@base-ui/react"\`.`,
        remediation: 'Replace it with `"@base-ui/react"` and update imports to `@base-ui/react/<component>`.',
      });
    } else if (names.has(BASE_UI_PACKAGE) && COMPETING_SPECIFIER_RE.test(name)) {
      findings.push({
        severity: "warn",
        ruleId: "prefer-base-ui-primitive",
        sourceRule: "base-ui.md",
        lineIndex: lineOf(name),
        message: `\`"${name}"\` mixes a second headless primitive library with \`"@base-ui/react"\`.`,
        remediation: "Keep one headless library: migrate its usages to Base UI wrappers in `src/shared/ui/` and remove the dependency.",
      });
    }
  }
  return findings;
}
