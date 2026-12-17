/**
 * Host package detection for version- and library-gated guardrail checks.
 *
 * Checks that steer code toward the kit's target majors (Zustand v5, Zod v4, Tailwind v4,
 * TanStack Query v5, React Router v8) are dropped when the host repo still runs an older major,
 * so brownfield repos are never pushed toward APIs their installed version lacks
 * (`core-workflow.md`: follow the installed major's API).
 */

import fs from "node:fs";
import path from "node:path";

const MAX_DEPTH = 12;

/** @type {Map<string, { dir: string, pkg: Record<string, unknown> } | null>} */
const hostCache = new Map();
/** @type {Map<string, number | null>} */
const majorCache = new Map();

/**
 * Rule IDs that only apply from a package's target major upward: `[package, targetMajor]`.
 * A finding is dropped when the host's installed major of that package is known and lower.
 */
export const VERSION_GATED_RULES = new Map([
  ["no-zustand-v4-equality-arg", ["zustand", 5]],
  ["no-zod-v3-deprecated-api", ["zod", 4]],
  ["no-zod-v4-removed-errors", ["zod", 4]],
  ["no-tailwind-v3-directives", ["tailwindcss", 4]],
  // `rotate-x-*`/`rotate-y-*` and `pointer-fine:` only exist from Tailwind v4.
  ["no-unguarded-3d-hover", ["tailwindcss", 4]],
  ["no-tanstack-v4-positional-args", ["@tanstack/react-query", 5]],
  ["no-tanstack-v4-query-callbacks", ["@tanstack/react-query", 5]],
  // v6 apps need `react-router-dom`; from v7 it is a legacy re-export (removed in v8).
  ["no-react-router-dom-import", ["react-router-dom", 7]],
]);

/**
 * Nearest `package.json` above the file, parsed, or `null`.
 * @param {string} absFilePath
 * @returns {{ dir: string, pkg: Record<string, unknown> } | null}
 */
export function readHostPackage(absFilePath) {
  let dir = path.dirname(absFilePath);
  const visited = [];
  for (let depth = 0; depth < MAX_DEPTH; depth += 1) {
    if (hostCache.has(dir)) {
      const cached = hostCache.get(dir) ?? null;
      for (const v of visited) hostCache.set(v, cached);
      return cached;
    }
    visited.push(dir);
    const pkgPath = path.join(dir, "package.json");
    if (fs.existsSync(pkgPath)) {
      let result = null;
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
        result = pkg && typeof pkg === "object" ? { dir, pkg } : null;
      } catch {
        // A malformed package.json means "unknown host", so no check is gated off.
        result = null;
      }
      for (const v of visited) hostCache.set(v, result);
      return result;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  for (const v of visited) hostCache.set(v, null);
  return null;
}

/**
 * All dependency names the host declares.
 * @param {string} absFilePath
 * @returns {Map<string, string>} name -> declared range
 */
export function hostDependencies(absFilePath) {
  const deps = new Map();
  const host = readHostPackage(absFilePath);
  if (!host) return deps;
  for (const field of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
    const group = host.pkg[field];
    if (group && typeof group === "object") {
      for (const [name, range] of Object.entries(group)) {
        if (typeof range === "string" && !deps.has(name)) deps.set(name, range);
      }
    }
  }
  return deps;
}

/**
 * Major version of a declared range (`^4.5.0`, `~3.2`, `>=5`, `4.x`), or `null` when not numeric
 * (`latest`, `workspace:*`, git URLs, `npm:` aliases).
 * @param {string} range
 * @returns {number | null}
 */
export function parseRangeMajor(range) {
  if (typeof range !== "string" || /^(?:npm:|workspace:|file:|link:|git|https?:)/.test(range.trim())) {
    return null;
  }
  const match = /^\s*(?:[\^~]|[<>]=?|=)?\s*v?(\d+)(?:[.x*\s]|$)/.exec(range);
  return match ? Number.parseInt(match[1], 10) : null;
}

/**
 * Installed major of a host package: the installed `node_modules` version when present, else the
 * declared range. `null` when the package is not declared or the version is not numeric.
 * @param {string} absFilePath
 * @param {string} name
 * @returns {number | null}
 */
export function hostMajor(absFilePath, name) {
  const host = readHostPackage(absFilePath);
  if (!host) return null;
  const key = `${host.dir}\0${name}`;
  if (majorCache.has(key)) return majorCache.get(key) ?? null;
  const declared = hostDependencies(absFilePath).get(name);
  let major = null;
  if (declared !== undefined) {
    try {
      const installed = JSON.parse(
        fs.readFileSync(path.join(host.dir, "node_modules", name, "package.json"), "utf8"),
      );
      major = parseRangeMajor(String(installed?.version ?? ""));
    } catch {
      major = null;
    }
    if (major === null) major = parseRangeMajor(declared);
  }
  majorCache.set(key, major);
  return major;
}

/**
 * Whether a version-gated finding should be dropped because the host runs an older major.
 * @param {string} absFilePath
 * @param {string} gateKey rule ID
 * @returns {boolean}
 */
export function isBelowTargetMajor(absFilePath, gateKey) {
  const gate = VERSION_GATED_RULES.get(gateKey);
  if (!gate) return false;
  const [name, target] = gate;
  const major = hostMajor(absFilePath, name);
  return major !== null && major < target;
}

/** Test hook: forget cached host lookups. */
export function clearHostVersionCache() {
  hostCache.clear();
  majorCache.clear();
}
