#!/usr/bin/env node
/**
 * Deterministic Diff Static Scan for `/audit-diff`
 *
 * Runs the same tiered checks as the `post-edit-guard` hook (`evaluatePostEdit`) over every
 * changed file in a diff, so `/audit-diff` reports mechanical violations from the hook code
 * itself instead of asking review subagents to re-derive them.
 *
 * Usage:
 *   node .claude/skills/audit-diff/scripts/static-scan.mjs [base-branch | --staged] [options]
 *
 * Targets:
 *   (none)           Working-tree, staged, and untracked changes
 *   --staged         Staged changes only
 *   <base-branch>    Changes on `<base-branch>...HEAD`
 *
 * Options:
 *   --root <dir>     Repository directory to scan (default: current working directory)
 *   --json           Print the result as JSON instead of a text report
 *
 * Exit codes: 0 = no blocking findings, 1 = blocking findings, 2 = usage or git error.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { evaluatePostEdit } from "../../../hooks/post-edit-guard.mjs";

const MAX_FILES_TO_CHECK = 200;
const MAX_FILE_BYTES = 512 * 1024;
// Must start with an alphanumeric so a ref can never be parsed as a git option.
const SAFE_REF_RE = /^[A-Za-z0-9][A-Za-z0-9._/~^-]*$/;

/**
 * Parses CLI arguments.
 * @param {string[]} argv
 * @returns {{ target: { kind: "worktree" } | { kind: "staged" } | { kind: "base", ref: string }, rootDir: string, json: boolean }}
 */
export function parseScanArgs(argv) {
  /** @type {{ kind: "worktree" } | { kind: "staged" } | { kind: "base", ref: string }} */
  let target = { kind: "worktree" };
  let rootDir = process.cwd();
  let json = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") {
      json = true;
    } else if (arg === "--staged") {
      target = { kind: "staged" };
    } else if (arg === "--root") {
      const value = argv[i + 1];
      if (!value) throw new Error("`--root` requires a directory.");
      rootDir = path.resolve(value);
      i += 1;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option \`${arg}\`.`);
    } else if (target.kind === "base") {
      throw new Error("Only one base branch may be given.");
    } else {
      if (!SAFE_REF_RE.test(arg) || arg.includes("..")) {
        throw new Error(`Invalid base branch \`${arg}\`.`);
      }
      target = { kind: "base", ref: arg };
    }
  }

  return { target, rootDir, json };
}

/**
 * Runs git and returns stdout, throwing a descriptive error on failure.
 * @param {string} cwd
 * @param {string[]} args
 * @returns {string}
 */
export function runGit(cwd, args) {
  const run = spawnSync("git", args, { cwd, encoding: "utf8", timeout: 15_000, maxBuffer: 16 * 1024 * 1024 });
  if (run.error) {
    throw new Error(`git ${args[0]} failed: ${run.error.message}`, { cause: run.error });
  }
  if (run.status !== 0) {
    throw new Error(`git ${args[0]} failed: ${(run.stderr || "").trim() || `exit ${run.status}`}`);
  }
  return run.stdout || "";
}

/**
 * Lists absolute paths of added, copied, modified, renamed, and untracked files in the target diff.
 * Deleted files are excluded because there is nothing left to scan.
 * @param {string} rootDir
 * @param {{ kind: "worktree" } | { kind: "staged" } | { kind: "base", ref: string }} target
 * @returns {string[]}
 */
export function listDiffFiles(rootDir, target) {
  const topLevel = canonicalPath(runGit(rootDir, ["rev-parse", "--show-toplevel"]).trim());
  /** @type {string[]} */
  let relPaths = [];

  if (target.kind === "worktree") {
    // `-z` entries are `XY path`; renames and copies carry the original path as the next entry.
    const entries = runGit(rootDir, ["status", "--porcelain", "-z", "-uall"]).split("\0");
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i];
      if (entry.length < 4) continue;
      const status = entry.slice(0, 2);
      if (status.includes("R") || status.includes("C")) i += 1;
      if (status.includes("D")) continue;
      relPaths.push(entry.slice(3));
    }
  } else {
    const args =
      target.kind === "staged"
        ? ["diff", "--cached", "--name-only", "-z", "--diff-filter=d"]
        : ["diff", "--name-only", "-z", "--diff-filter=d", `${target.ref}...HEAD`];
    relPaths = runGit(rootDir, args).split("\0").filter(Boolean);
  }

  return [...new Set(relPaths)].map((rel) => path.resolve(topLevel, rel));
}

/**
 * Resolves symlinks and Windows 8.3 short names (`RUNNER~1`) so paths from git and the CLI compare equal.
 * @param {string} p
 */
export function canonicalPath(p) {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
}

/**
 * Runs the post-edit guardrail checks over each file.
 * @param {string} rootDir
 * @param {string[]} files Absolute paths.
 * @param {{ maxFiles?: number }} [options] `maxFiles` caps how many files are read (default 200);
 *   `/align-codebase` passes `Infinity` to scan a whole repository.
 */
export function scanFiles(rootDir, files, { maxFiles = MAX_FILES_TO_CHECK } = {}) {
  const results = [];
  const skipped = [];
  let scannedFiles = 0;
  let blockingCount = 0;
  let warningCount = 0;
  const root = canonicalPath(rootDir);
  const toRel = (abs) => path.relative(root, abs).replace(/\\/g, "/");

  for (const absPath of files.slice(0, maxFiles)) {
    let content;
    try {
      const stat = fs.statSync(absPath);
      if (!stat.isFile() || stat.size > MAX_FILE_BYTES) {
        skipped.push({ path: toRel(absPath), reason: stat.isFile() ? "too-large" : "not-a-file" });
        continue;
      }
      content = fs.readFileSync(absPath, "utf8");
    } catch {
      skipped.push({ path: toRel(absPath), reason: "unreadable" });
      continue;
    }

    const res = evaluatePostEdit(absPath, content);
    if (res.skipped) continue;
    scannedFiles += 1;
    blockingCount += res.blocking.length;
    warningCount += res.warnings.length;
    if (res.blocking.length > 0 || res.warnings.length > 0) {
      results.push({ path: toRel(absPath), blocking: res.blocking, warnings: res.warnings });
    }
  }

  for (const absPath of files.slice(maxFiles)) {
    skipped.push({ path: toRel(absPath), reason: "file-limit" });
  }

  return { scannedFiles, skipped, results, blockingCount, warningCount };
}

/**
 * Formats a scan result as a plain-text report.
 * @param {ReturnType<typeof scanFiles>} result
 * @returns {string}
 */
export function formatScanReport(result) {
  const lines = [
    `Static guardrail scan: ${result.scannedFiles} file(s) scanned, ${result.blockingCount} blocking, ${result.warningCount} warning(s).`,
  ];
  for (const file of result.results) {
    for (const f of file.blocking) {
      lines.push(`[BLOCK][${f.ruleId} | ${f.sourceRule}] ${file.path}:${f.line}: ${f.message} Fix: ${f.remediation}`);
    }
    for (const f of file.warnings) {
      lines.push(`[WARN][${f.ruleId} | ${f.sourceRule}] ${file.path}:${f.line}: ${f.message} Fix: ${f.remediation}`);
    }
  }
  for (const s of result.skipped) {
    lines.push(`[SKIPPED] ${s.path} (${s.reason})`);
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
    const options = parseScanArgs(process.argv.slice(2));
    const result = scanFiles(options.rootDir, listDiffFiles(options.rootDir, options.target));
    process.stdout.write(options.json ? `${JSON.stringify(result, null, 2)}\n` : formatScanReport(result));
    process.exit(result.blockingCount > 0 ? 1 : 0);
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(2);
  }
}
