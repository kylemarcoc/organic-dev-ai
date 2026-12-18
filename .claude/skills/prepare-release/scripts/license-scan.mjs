#!/usr/bin/env node
/**
 * Offline Production Dependency License Scan for `/prepare-release` and `/upgrade-dependencies`
 *
 * Walks the production dependency closure (root `dependencies` and `optionalDependencies`, then each
 * installed package's `dependencies`, `optionalDependencies`, and installed `peerDependencies`) through
 * the installed `node_modules/**\/package.json` files, and classifies every package's license against
 * the policy in `.claude/rules/legal-compliance.md` (closed-source commercial app by default).
 * Works with npm, pnpm, Yarn (node_modules linker), and Bun layouts; symlinks are followed by real path.
 * Yarn Plug'n'Play and missing `node_modules` produce a warning and no scan.
 *
 * The result flags packages for human review. It is not legal advice.
 *
 * Usage:
 *   node .claude/skills/prepare-release/scripts/license-scan.mjs [options]
 *
 * Options:
 *   --root <dir>       Project directory (default: current working directory)
 *   --notices <file>   Write a third-party notices file from each package's LICENSE and NOTICE files
 *   --json             Print the result as JSON instead of a text report
 *
 * Exceptions: `.claude/license-exceptions.json` maps `"<name>@<version>"` to a non-empty reason.
 *
 * Exit codes: 0 = no blocking findings, 1 = blocking findings, 2 = usage error.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const EXCEPTIONS_FILE = ".claude/license-exceptions.json";

/** Licenses that are fine to ship in a closed-source commercial app (notice files still apply). */
export const ALLOWED_LICENSES = [
  "MIT",
  "ISC",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "Apache-2.0",
  "0BSD",
  "Zlib",
  "Unlicense",
  "CC0-1.0",
  "BlueOak-1.0.0",
];
const ALLOWED_SET = new Set(ALLOWED_LICENSES.map((id) => id.toLowerCase()));

/** Ordered: the first match wins. `level` is `block` or `warn`. */
const LICENSE_PATTERNS = [
  { re: /^AGPL-/i, level: "block", reason: "network copyleft (AGPL): using it in a served app can require releasing your source" },
  { re: /^GPL-/i, level: "block", reason: "strong copyleft (GPL): distributing it in a bundle can require releasing your source" },
  { re: /^SSPL-/i, level: "block", reason: "source-available (SSPL), not an open-source grant" },
  { re: /^BUSL-/i, level: "block", reason: "source-available (BUSL) with production-use limits" },
  { re: /^CC-BY-(?:[A-Z]+-)*NC\b/i, level: "block", reason: "non-commercial license (CC-BY-NC)" },
  { re: /^CC-BY-ND\b/i, level: "block", reason: "no-derivatives license (CC-BY-ND)" },
  { re: /commons[-\s]?clause/i, level: "block", reason: "Commons Clause forbids selling the software" },
  { re: /^LGPL-/i, level: "warn", reason: "weak copyleft (LGPL): check linking and replacement terms" },
  { re: /^MPL-/i, level: "warn", reason: "file-level copyleft (MPL): changes to its files must stay open" },
  { re: /^EPL-/i, level: "warn", reason: "weak copyleft (EPL)" },
  { re: /^CC-BY-/i, level: "warn", reason: "Creative Commons attribution terms apply" },
];

const LEVEL_RANK = { allow: 0, warn: 1, block: 2 };
const NOTICE_FILE_RE = /^(?:licen[cs]e|copying|notice)(?:[.\-_][^/]*)?$/i;
const MAX_NOTICE_BYTES = 512 * 1024;
const PACKAGE_NAME_RE = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/i;

/**
 * Parses CLI arguments.
 * @param {string[]} argv
 * @returns {{ rootDir: string, notices: string | null, json: boolean }}
 */
export function parseLicenseArgs(argv) {
  let rootDir = process.cwd();
  /** @type {string | null} */
  let notices = null;
  let json = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") json = true;
    else if (arg === "--root" || arg === "--notices") {
      const value = argv[i + 1];
      if (!value || value.startsWith("-")) throw new Error(`\`${arg}\` requires a path.`);
      if (arg === "--root") rootDir = value;
      else notices = value;
      i += 1;
    } else throw new Error(`Unknown option \`${arg}\`. Usage: license-scan.mjs [--root <dir>] [--notices <file>] [--json]`);
  }
  return { rootDir: path.resolve(rootDir), notices: notices === null ? null : path.resolve(notices), json };
}

/**
 * Classifies one SPDX license id (no operators).
 * @param {string} rawId
 * @returns {{ level: "allow" | "warn" | "block", reason: string }}
 */
export function classifyLicenseId(rawId) {
  const id = rawId.trim().replace(/\+$/, "");
  if (ALLOWED_SET.has(id.toLowerCase())) return { level: "allow", reason: `${id} is allowlisted` };
  for (const pattern of LICENSE_PATTERNS) {
    if (pattern.re.test(id)) return { level: /** @type {"warn" | "block"} */ (pattern.level), reason: `${id}: ${pattern.reason}` };
  }
  return { level: "warn", reason: `${id}: unrecognized license id; read the license text` };
}

/**
 * Tokenizes and parses an SPDX expression into a tree. Operators match case-insensitively.
 * @param {string} expression
 */
function parseSpdx(expression) {
  const tokens = expression.replace(/\(/g, " ( ").replace(/\)/g, " ) ").trim().split(/\s+/).filter(Boolean);
  let pos = 0;
  const peek = () => tokens[pos];
  const isOp = (/** @type {string | undefined} */ t, /** @type {string} */ op) => t !== undefined && t.toUpperCase() === op;
  const isKeyword = (/** @type {string | undefined} */ t) => ["AND", "OR", "WITH"].some((op) => isOp(t, op)) || t === "(" || t === ")";

  /** @returns {any} */
  const parsePrimary = () => {
    const token = peek();
    if (token === "(") {
      pos += 1;
      const inner = parseOr();
      if (peek() !== ")") throw new Error("missing )");
      pos += 1;
      return inner;
    }
    if (token === undefined || isKeyword(token)) throw new Error(`unexpected ${token ?? "end"}`);
    pos += 1;
    return { type: "id", id: token };
  };
  const parseWith = () => {
    const base = parsePrimary();
    if (!isOp(peek(), "WITH")) return base;
    pos += 1;
    const exception = peek();
    if (exception === undefined || isKeyword(exception)) throw new Error("WITH needs an exception id");
    pos += 1;
    return { type: "with", base, exception };
  };
  const parseAnd = () => {
    let left = parseWith();
    while (isOp(peek(), "AND")) {
      pos += 1;
      left = { type: "and", left, right: parseWith() };
    }
    return left;
  };
  const parseOr = () => {
    let left = parseAnd();
    while (isOp(peek(), "OR")) {
      pos += 1;
      left = { type: "or", left, right: parseAnd() };
    }
    return left;
  };

  const tree = parseOr();
  if (pos !== tokens.length) throw new Error(`unexpected ${tokens[pos]}`);
  return tree;
}

/**
 * @param {any} node
 * @returns {{ level: "allow" | "warn" | "block", reason: string }}
 */
function evaluateNode(node) {
  if (node.type === "id") return classifyLicenseId(node.id);
  if (node.type === "with") {
    if (/commons[-\s]?clause/i.test(node.exception)) {
      return { level: "block", reason: `${node.exception}: Commons Clause forbids selling the software` };
    }
    const base = evaluateNode(node.base);
    // An exception only adds permissions, so it can soften a copyleft block to a review, never clear it.
    if (base.level === "block") return { level: "warn", reason: `${base.reason}; WITH ${node.exception} may relax it, review the terms` };
    return { level: base.level, reason: `${base.reason} WITH ${node.exception}` };
  }
  const left = evaluateNode(node.left);
  const right = evaluateNode(node.right);
  const pickLow = node.type === "or";
  const leftWins = pickLow ? LEVEL_RANK[left.level] <= LEVEL_RANK[right.level] : LEVEL_RANK[left.level] >= LEVEL_RANK[right.level];
  return leftWins ? left : right;
}

/**
 * Reads a package.json's license fields and classifies them.
 * `OR` passes when any branch is allowed; `AND` takes the strictest branch; the legacy `licenses`
 * array is read as a choice between its entries.
 * @param {Record<string, unknown>} pkg
 * @returns {{ license: string | null, level: "allow" | "warn" | "block", reason: string }}
 */
export function classifyPackageLicense(pkg) {
  /** @type {string | null} */
  let expression = null;
  const field = pkg.license;
  if (typeof field === "string" && field.trim()) expression = field.trim();
  else if (field && typeof field === "object" && typeof (/** @type {any} */ (field).type) === "string") {
    expression = /** @type {any} */ (field).type.trim();
  } else if (Array.isArray(pkg.licenses)) {
    const types = pkg.licenses
      .map((entry) => (typeof entry === "string" ? entry : entry && typeof entry === "object" ? entry.type : null))
      .filter((type) => typeof type === "string" && type.trim())
      .map((type) => `(${type.trim()})`);
    if (types.length > 0) expression = types.join(" OR ");
  }

  if (!expression) return { license: null, level: "block", reason: "no license field: no permission to use it" };
  if (/^UNLICENSED$/i.test(expression)) {
    return { license: expression, level: "block", reason: "UNLICENSED: proprietary, no permission to use it" };
  }
  if (/commons[-\s]?clause/i.test(expression)) {
    return { license: expression, level: "block", reason: "Commons Clause forbids selling the software" };
  }
  const seeFile = /^SEE LICEN[CS]E IN\s+(.+)$/i.exec(expression);
  if (seeFile) return { license: expression, level: "warn", reason: `custom license in ${seeFile[1].trim()}; read it` };

  try {
    return { license: expression, ...evaluateNode(parseSpdx(expression)) };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { license: expression, level: "warn", reason: `not a valid SPDX expression (${detail}); read the license text` };
  }
}

/**
 * @param {string} absPath
 * @returns {Record<string, any> | null}
 */
function readPackageJson(absPath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(absPath, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Finds an installed package the way Node does: `node_modules/<name>` in the start folder, then each parent.
 * @param {string} fromDir
 * @param {string} name
 * @returns {string | null}
 */
function resolvePackageDir(fromDir, name) {
  let dir = fromDir;
  for (;;) {
    const candidate = path.join(dir, "node_modules", ...name.split("/"));
    if (fs.existsSync(path.join(candidate, "package.json"))) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** @param {unknown} value */
function depNames(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? Object.keys(value) : [];
}

/** @param {string} root @param {string} abs */
function toRel(root, abs) {
  const rel = path.relative(root, abs);
  return (rel || ".").split(path.sep).join("/");
}

/**
 * Loads `.claude/license-exceptions.json`.
 * @param {string} rootDir
 * @returns {{ accepted: Map<string, string>, blockers: string[] }}
 */
export function loadExceptions(rootDir) {
  const accepted = new Map();
  /** @type {string[]} */
  const blockers = [];
  const abs = path.join(rootDir, ...EXCEPTIONS_FILE.split("/"));
  if (!fs.existsSync(abs)) return { accepted, blockers };
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(abs, "utf8"));
  } catch (error) {
    blockers.push(`${EXCEPTIONS_FILE}: invalid JSON (${error instanceof Error ? error.message : String(error)})`);
    return { accepted, blockers };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    blockers.push(`${EXCEPTIONS_FILE}: must be an object of "<name>@<version>": "<reason>" entries`);
    return { accepted, blockers };
  }
  for (const [key, reason] of Object.entries(parsed)) {
    if (typeof reason === "string" && reason.trim()) accepted.set(key, reason.trim());
    else blockers.push(`${EXCEPTIONS_FILE}: "${key}" has no reason; write who approved it and why`);
  }
  return { accepted, blockers };
}

/**
 * @typedef {{
 *   name: string,
 *   version: string,
 *   path: string,
 *   realPath: string,
 *   license: string | null,
 *   level: "allow" | "warn" | "block" | "excepted",
 *   reason: string,
 *   repository: string | null,
 * }} ScannedPackage
 */

/**
 * Scans the production dependency closure of `rootDir`.
 * @param {{ rootDir: string }} options
 */
export function runLicenseScan({ rootDir }) {
  const root = path.resolve(rootDir);
  const rootPkg = readPackageJson(path.join(root, "package.json"));
  if (!rootPkg) throw new Error(`No readable package.json in \`${root}\`.`);

  /** @type {string[]} */
  const blockers = [];
  /** @type {string[]} */
  const warnings = [];
  /** @type {ScannedPackage[]} */
  const packages = [];
  const base = { rootDir: root, packages, blockers, warnings, scanned: false };

  if (fs.existsSync(path.join(root, ".pnp.cjs")) || fs.existsSync(path.join(root, ".pnp.js"))) {
    warnings.push("Yarn Plug'n'Play install found: license scan skipped. Set `nodeLinker: node-modules` or review licenses another way.");
    return base;
  }
  if (!fs.existsSync(path.join(root, "node_modules"))) {
    warnings.push("No node_modules folder: license scan skipped. Install dependencies, then rerun.");
    return base;
  }

  const exceptions = loadExceptions(root);
  blockers.push(...exceptions.blockers);
  const usedExceptions = new Set();

  /** @type {Set<string>} */
  const visited = new Set();
  /** @type {Set<string>} */
  const reported = new Set();
  /** @type {{ fromDir: string, name: string, optional: boolean, parent: string }[]} */
  const queue = [
    ...depNames(rootPkg.dependencies).map((name) => ({ fromDir: root, name, optional: false, parent: "package.json" })),
    ...depNames(rootPkg.optionalDependencies).map((name) => ({ fromDir: root, name, optional: true, parent: "package.json" })),
  ];

  while (queue.length > 0) {
    const item = /** @type {typeof queue[number]} */ (queue.shift());
    if (!PACKAGE_NAME_RE.test(item.name)) {
      warnings.push(`${item.parent}: skipped dependency with an invalid name \`${item.name}\``);
      continue;
    }
    const dir = resolvePackageDir(item.fromDir, item.name);
    if (!dir) {
      if (!item.optional) warnings.push(`${item.name} (required by ${item.parent}) is not installed; its license was not checked`);
      continue;
    }
    const realDir = fs.realpathSync(dir);
    if (visited.has(realDir)) continue;
    visited.add(realDir);

    const pkg = readPackageJson(path.join(realDir, "package.json"));
    if (!pkg) {
      warnings.push(`${toRel(root, dir)}/package.json is unreadable; its license was not checked`);
      continue;
    }
    const name = typeof pkg.name === "string" && pkg.name ? pkg.name : item.name;
    const version = typeof pkg.version === "string" && pkg.version ? pkg.version : "0.0.0";
    const id = `${name}@${version}`;

    const next = (/** @type {string} */ depName, /** @type {boolean} */ optional) => ({ fromDir: realDir, name: depName, optional, parent: id });
    queue.push(
      ...depNames(pkg.dependencies).map((d) => next(d, false)),
      ...depNames(pkg.optionalDependencies).map((d) => next(d, true)),
      ...depNames(pkg.peerDependencies).map((d) => next(d, true)),
    );

    // Workspace and `file:` links resolve outside node_modules: they are first-party code.
    if (!realDir.split(path.sep).includes("node_modules")) continue;
    if (reported.has(id)) continue;
    reported.add(id);

    const verdict = classifyPackageLicense(pkg);
    /** @type {ScannedPackage["level"]} */
    let level = verdict.level;
    let reason = verdict.reason;
    if (level !== "allow" && exceptions.accepted.has(id)) {
      usedExceptions.add(id);
      level = "excepted";
      reason = `${verdict.reason}; accepted in ${EXCEPTIONS_FILE}: ${exceptions.accepted.get(id)}`;
    }
    const repo = pkg.repository;
    packages.push({
      name,
      version,
      path: toRel(root, dir),
      realPath: realDir,
      license: verdict.license,
      level,
      reason,
      repository: typeof repo === "string" ? repo : repo && typeof repo.url === "string" ? repo.url : null,
    });
    if (level === "block") blockers.push(`${id}: ${reason}`);
    else if (level === "warn") warnings.push(`${id}: ${reason}`);
  }

  for (const key of exceptions.accepted.keys()) {
    if (!usedExceptions.has(key)) warnings.push(`${EXCEPTIONS_FILE}: "${key}" matches no flagged production package; remove it`);
  }
  packages.sort((a, b) => `${a.name}@${a.version}`.localeCompare(`${b.name}@${b.version}`));
  return { ...base, scanned: true };
}

/**
 * Builds the third-party notices text from each scanned package's LICENSE, COPYING, and NOTICE files.
 * @param {ReturnType<typeof runLicenseScan>} result
 * @returns {{ text: string, missing: string[] }}
 */
export function buildNotices(result) {
  const rootPkg = readPackageJson(path.join(result.rootDir, "package.json")) ?? {};
  const rule = "=".repeat(72);
  const sections = [
    `Third-party notices for ${typeof rootPkg.name === "string" ? rootPkg.name : path.basename(result.rootDir)}`,
    "Generated by license-scan.mjs from installed production dependencies.",
  ];
  /** @type {string[]} */
  const missing = [];
  for (const pkg of result.packages) {
    const files = fs
      .readdirSync(pkg.realPath, { withFileTypes: true })
      .filter((entry) => entry.isFile() && NOTICE_FILE_RE.test(entry.name))
      .map((entry) => entry.name)
      .sort();
    const header = [rule, `${pkg.name}@${pkg.version}`, `License: ${pkg.license ?? "none declared"}`];
    if (pkg.repository) header.push(`Source: ${pkg.repository}`);
    sections.push(header.join("\n"));
    if (files.length === 0) {
      missing.push(`${pkg.name}@${pkg.version}`);
      sections.push("(No LICENSE or NOTICE file in the package.)");
      continue;
    }
    for (const file of files) {
      const abs = path.join(pkg.realPath, file);
      const size = fs.statSync(abs).size;
      const body = size > MAX_NOTICE_BYTES ? `(File larger than ${MAX_NOTICE_BYTES} bytes; copy it from ${pkg.path}/${file}.)` : fs.readFileSync(abs, "utf8").replace(/\r\n/g, "\n").trimEnd();
      sections.push(`--- ${file} ---\n${body}`);
    }
  }
  return { text: `${sections.join("\n\n")}\n`, missing };
}

/**
 * Formats a scan result as a text report.
 * @param {ReturnType<typeof runLicenseScan>} result
 * @returns {string}
 */
export function formatLicenseReport(result) {
  const lines = [
    result.scanned
      ? `License scan: ${result.packages.length} production package(s) in ${result.rootDir}`
      : `License scan: not run in ${result.rootDir}`,
  ];
  for (const message of result.blockers) lines.push(`[BLOCK] ${message}`);
  for (const message of result.warnings) lines.push(`[WARN] ${message}`);
  for (const pkg of result.packages.filter((p) => p.level === "excepted")) lines.push(`[EXCEPTED] ${pkg.name}@${pkg.version}: ${pkg.reason}`);
  lines.push(`Result: ${result.blockers.length} blocking, ${result.warnings.length} warning(s). Flags are for human review, not legal advice.`);
  return `${lines.join("\n")}\n`;
}

function main() {
  let options;
  try {
    options = parseLicenseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`license-scan: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(2);
  }
  let result;
  try {
    result = runLicenseScan(options);
    if (options.notices && result.scanned) {
      const notices = buildNotices(result);
      fs.mkdirSync(path.dirname(options.notices), { recursive: true });
      fs.writeFileSync(options.notices, notices.text, "utf8");
      for (const id of notices.missing) result.warnings.push(`${id}: no LICENSE or NOTICE file to copy into ${path.basename(options.notices)}`);
    }
  } catch (error) {
    process.stderr.write(`license-scan: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(2);
  }
  process.stdout.write(options.json ? `${JSON.stringify(result, null, 2)}\n` : formatLicenseReport(result));
  process.exit(result.blockers.length > 0 ? 1 : 0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
