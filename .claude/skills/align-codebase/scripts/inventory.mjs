#!/usr/bin/env node
/**
 * Whole-Repository Guardrail Inventory for `/align-codebase`
 *
 * Runs the `post-edit-guard` checks (`evaluatePostEdit`, through the `/audit-diff` `scanFiles`
 * helper) over every git-tracked and untracked-but-not-ignored file, with no file cap, and groups
 * the findings by rule id and by folder so a legacy backlog can be split into reviewable batches.
 *
 * Usage:
 *   node .claude/skills/align-codebase/scripts/inventory.mjs [options]
 *
 * Options:
 *   --root <dir>     Repository directory to scan (default: current working directory)
 *   --path <path>    Only scan files under this directory or file, relative to the root.
 *                    Repeat to scan several (a batch's files).
 *   --json           Print the result as JSON instead of a text report
 *
 * Files under `.claude/` are left out: the kit owns them and `/adopt-kit` updates them.
 *
 * Exit codes: 0 = no Tier 1 findings, 1 = Tier 1 findings, 2 = usage or git error.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { canonicalPath, runGit, scanFiles } from "../../audit-diff/scripts/static-scan.mjs";

const KIT_OWNED_RE = /(?:^|\/)\.claude\//;

/**
 * Parses CLI arguments.
 * @param {string[]} argv
 * @returns {{ rootDir: string, paths: string[], json: boolean }}
 */
export function parseInventoryArgs(argv) {
  let rootDir = process.cwd();
  /** @type {string[]} */
  const paths = [];
  let json = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") {
      json = true;
    } else if (arg === "--root" || arg === "--path") {
      const value = argv[i + 1];
      if (!value || value.startsWith("-")) throw new Error(`\`${arg}\` requires a path.`);
      if (arg === "--root") rootDir = path.resolve(value);
      else paths.push(value);
      i += 1;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option \`${arg}\`.`);
    } else {
      throw new Error(`Unexpected argument \`${arg}\`. Use \`--path <dir>\` to limit the scan.`);
    }
  }

  return { rootDir, paths, json };
}

/**
 * Lists absolute paths of the tracked and untracked-but-not-ignored files under `rootDir`,
 * optionally limited to `paths` (directories or files relative to `rootDir`).
 * @param {string} rootDir
 * @param {string[]} [paths]
 * @returns {string[]}
 */
export function listTrackedFiles(rootDir, paths = []) {
  const root = canonicalPath(rootDir);
  const topLevel = canonicalPath(runGit(root, ["rev-parse", "--show-toplevel"]).trim());

  const scopes = paths.map((p) => {
    const abs = path.resolve(root, p);
    if (!fs.existsSync(abs)) throw new Error(`\`--path ${p}\` does not exist under ${root}.`);
    const real = canonicalPath(abs);
    const rel = path.relative(root, real);
    if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
      throw new Error(`\`--path ${p}\` is outside ${root}.`);
    }
    return real;
  });

  // From a subdirectory, `ls-files` lists only that subtree; `--full-name` keeps paths top-level relative.
  const relPaths = runGit(root, ["ls-files", "-z", "--full-name", "--cached", "--others", "--exclude-standard"])
    .split("\0")
    .filter((rel) => rel && !KIT_OWNED_RE.test(rel));

  return [...new Set(relPaths)]
    .sort()
    .map((rel) => path.resolve(topLevel, rel))
    .filter((abs) => fs.statSync(abs, { throwIfNoEntry: false })?.isFile() === true)
    .filter((abs) => scopes.length === 0 || scopes.some((s) => abs === s || abs.startsWith(`${s}${path.sep}`)));
}

/**
 * Groups a path into its folder: the first segment, or `src/<segment>` inside `src/`.
 * @param {string} relPath Root-relative path with `/` separators.
 */
function folderOf(relPath) {
  const parts = relPath.split("/");
  if (parts.length === 1) return "(root)";
  if (parts[0] === "src" && parts.length > 2) return `src/${parts[1]}`;
  return parts[0];
}

/**
 * Scans every file and groups the findings by rule id and by folder.
 * @param {string} rootDir
 * @param {string[]} files Absolute paths.
 * @param {string[]} [paths] The `--path` scopes, echoed into the result.
 */
export function buildInventory(rootDir, files, paths = []) {
  const scan = scanFiles(rootDir, files, { maxFiles: Infinity });

  /** @type {Map<string, { ruleId: string, tier: 1 | 2, sourceRule: string, count: number, message: string, remediation: string, files: { path: string, lines: number[] }[] }>} */
  const rules = new Map();
  /** @type {Map<string, { folder: string, tier1: number, tier2: number, files: number }>} */
  const folders = new Map();

  for (const file of scan.results) {
    const folderKey = folderOf(file.path);
    const folder = folders.get(folderKey) ?? { folder: folderKey, tier1: 0, tier2: 0, files: 0 };
    folder.files += 1;
    folder.tier1 += file.blocking.length;
    folder.tier2 += file.warnings.length;
    folders.set(folderKey, folder);

    for (const [tier, list] of /** @type {const} */ ([[1, file.blocking], [2, file.warnings]])) {
      for (const finding of list) {
        const key = `${tier}:${finding.ruleId}`;
        const rule = rules.get(key) ?? {
          ruleId: finding.ruleId,
          tier,
          sourceRule: finding.sourceRule,
          count: 0,
          message: finding.message,
          remediation: finding.remediation,
          files: [],
        };
        rule.count += 1;
        const last = rule.files.at(-1);
        if (last && last.path === file.path) last.lines.push(finding.line);
        else rule.files.push({ path: file.path, lines: [finding.line] });
        rules.set(key, rule);
      }
    }
  }

  const byRule = [...rules.values()]
    .map((rule) => ({ ...rule, files: rule.files.map((f) => ({ ...f, lines: [...f.lines].sort((a, b) => a - b) })) }))
    .sort((a, b) => a.tier - b.tier || b.count - a.count || a.ruleId.localeCompare(b.ruleId));
  const byFolder = [...folders.values()].sort(
    (a, b) => b.tier1 - a.tier1 || b.tier1 + b.tier2 - (a.tier1 + a.tier2) || a.folder.localeCompare(b.folder),
  );

  return {
    root: canonicalPath(rootDir),
    paths: paths.map((p) => p.replace(/\\/g, "/")),
    scannedFiles: scan.scannedFiles,
    filesWithFindings: scan.results.length,
    tier1Count: scan.blockingCount,
    tier2Count: scan.warningCount,
    byRule,
    byFolder,
    skipped: scan.skipped,
    results: scan.results,
  };
}

/**
 * Formats an inventory as a plain-text report.
 * @param {ReturnType<typeof buildInventory>} inventory
 * @returns {string}
 */
export function formatInventoryReport(inventory) {
  const lines = [
    `Guardrail inventory: ${inventory.scannedFiles} file(s) scanned, ${inventory.filesWithFindings} with findings: ${inventory.tier1Count} Tier 1, ${inventory.tier2Count} Tier 2.`,
  ];
  if (inventory.paths.length > 0) lines.push(`Scope: ${inventory.paths.join(", ")}`);

  if (inventory.byRule.length > 0) {
    lines.push("", "By rule:");
    for (const rule of inventory.byRule) {
      lines.push(
        `  [T${rule.tier}][${rule.ruleId} | ${rule.sourceRule}] ${rule.count} finding(s) in ${rule.files.length} file(s)`,
        `    Problem: ${rule.message}`,
        `    Fix: ${rule.remediation}`,
      );
      for (const file of rule.files) lines.push(`    ${file.path}:${file.lines.join(",")}`);
    }
    lines.push("", "By folder:");
    for (const folder of inventory.byFolder) {
      lines.push(`  ${folder.folder}: ${folder.tier1} Tier 1, ${folder.tier2} Tier 2 in ${folder.files} file(s)`);
    }
  }

  if (inventory.skipped.length > 0) {
    lines.push("", "Skipped:");
    for (const s of inventory.skipped) lines.push(`  [SKIPPED] ${s.path} (${s.reason})`);
  }
  return `${lines.join("\n")}\n`;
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

if (isDirectExecution()) {
  try {
    const options = parseInventoryArgs(process.argv.slice(2));
    const inventory = buildInventory(options.rootDir, listTrackedFiles(options.rootDir, options.paths), options.paths);
    process.stdout.write(options.json ? `${JSON.stringify(inventory, null, 2)}\n` : formatInventoryReport(inventory));
    process.exit(inventory.tier1Count > 0 ? 1 : 0);
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(2);
  }
}
