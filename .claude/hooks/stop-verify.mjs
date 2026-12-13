#!/usr/bin/env node
/**
 * Claude Code Stop Verification Hook
 *
 * Runs a fast final guardrail pass before Claude finishes a turn:
 * - Guards against infinite loops by exiting 0 immediately when `stop_hook_active` is true
 * - Inspects git-modified and untracked files in the working tree
 * - Blocks (`exit 2`) if any modified file still contains Tier 1 blocking guardrail violations
 *   (e.g., focused tests `.only`, hardcoded secrets, circular runtime dependencies, layer violations)
 * - Runs local `tsc --noEmit` once per affected `tsconfig.json` project when TS files were modified
 *   so cross-file type errors deferred during mid-refactor edits are caught before stopping
 * - Reuses the previous `tsc` result (pass or fail) when nothing changed since the last Stop: same HEAD,
 *   same changed/deleted file set, same file sizes and mtimes, same `tsc` invocation. The cache lives in the
 *   OS temp directory so it never shows up in the project's `git status`.
 *
 * Environment opt-outs:
 * - GUARDRAIL_SKIP_STOP=1       Skip Stop verification entirely
 * - GUARDRAIL_SKIP_TYPECHECK=1  Skip TypeScript verification at Stop
 * - GUARDRAIL_NO_TSC_CACHE=1    Always re-run `tsc` at Stop, even when nothing changed
 */

import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { evaluatePostEdit } from "./post-edit-guard.mjs";
import {
  isAnalyzableFile,
  resolveEslintInvocation,
  resolveProjectTscInvocations,
} from "./post-edit-typecheck-lint.mjs";

const MAX_FILES_TO_CHECK = 60;
const MAX_FILE_BYTES = 512 * 1024;
const MAX_DIAGNOSTIC_LINES = 25;
const DEFAULT_TIMEOUT_MS = 25_000;
const TS_EXT_RE = /\.(?:ts|tsx|mts|cts)$/i;
const TSC_CACHE_VERSION = 1;

/** Default location of the Stop-time `tsc` result cache (outside the project tree). */
export const DEFAULT_TSC_CACHE_DIR = path.join(os.tmpdir(), "claude-guardrails-stop-tsc");

/**
 * Lists modified, staged, and untracked files in `projectRoot` via `git status --porcelain`.
 * Returns `null` when `git` is unavailable or `projectRoot` is not a git worktree.
 * @param {string} projectRoot
 * @returns {string[] | null}
 */
export function listChangedFiles(projectRoot) {
  return readWorkspaceChanges(projectRoot)?.changedFiles ?? null;
}

/**
 * Reads changed (modified, staged, untracked) and deleted files from `git status --porcelain`.
 * Returns `null` when `git` is unavailable or `projectRoot` is not a git worktree.
 * @param {string} projectRoot
 * @returns {{ changedFiles: string[], deletedFiles: string[] } | null}
 */
function readWorkspaceChanges(projectRoot) {
  const run = spawnSync("git", ["status", "--porcelain", "-uall"], {
    cwd: projectRoot,
    encoding: "utf8",
    timeout: 5_000,
  });

  if (run.error || run.status !== 0) {
    return null;
  }

  const changedFiles = [];
  const deletedFiles = [];
  const seen = new Set();
  for (const rawLine of (run.stdout || "").split(/\r?\n/)) {
    if (!rawLine || rawLine.length < 4) continue;
    const status = rawLine.slice(0, 2);
    let relPath = rawLine.slice(3).trim();
    // Handle renames: `old -> new`
    if (relPath.includes(" -> ")) {
      relPath = relPath.split(" -> ").pop().trim();
    }
    relPath = relPath.replace(/^"|"$/g, "");
    if (!relPath || seen.has(relPath)) continue;
    seen.add(relPath);
    // Deleted files are not checked, but still affect typecheck results.
    (status.includes("D") ? deletedFiles : changedFiles).push(path.resolve(projectRoot, relPath));
  }

  return { changedFiles, deletedFiles };
}

/**
 * Fingerprints the workspace state that a Stop-time `tsc` run depends on: the HEAD commit plus
 * every changed file's size and mtime and every deleted path. Unchanged files match HEAD, so
 * this changes whenever any input to the typecheck could have changed.
 * @param {string} absRoot
 * @param {string[]} changedFiles
 * @param {string[]} deletedFiles
 * @returns {string}
 */
export function computeWorkspaceFingerprint(absRoot, changedFiles, deletedFiles = []) {
  const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: absRoot, encoding: "utf8", timeout: 5_000 });
  const toRel = (p) => path.relative(absRoot, path.isAbsolute(p) ? p : path.resolve(absRoot, p)).replace(/\\/g, "/");
  const files = changedFiles.map((filePath) => {
    try {
      const stat = fs.statSync(path.isAbsolute(filePath) ? filePath : path.resolve(absRoot, filePath));
      return `${toRel(filePath)}:${stat.size}:${stat.mtimeMs}`;
    } catch {
      return `${toRel(filePath)}:missing`;
    }
  });
  return crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        head: head.status === 0 ? head.stdout.trim() : "",
        files: files.sort(),
        deleted: deletedFiles.map(toRel).sort(),
      }),
    )
    .digest("hex");
}

/**
 * @param {string} cacheDir
 * @param {string} absRoot
 */
function tscCacheFile(cacheDir, absRoot) {
  const rootKey = crypto.createHash("sha256").update(absRoot.toLowerCase()).digest("hex").slice(0, 24);
  return path.join(cacheDir, `${rootKey}.json`);
}

/**
 * @param {string} cacheFile
 * @returns {Record<string, { fingerprint: string, ok: boolean, issue?: string }>}
 */
function readTscCache(cacheFile) {
  try {
    const parsed = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
    return parsed?.version === TSC_CACHE_VERSION && parsed.targets && typeof parsed.targets === "object"
      ? parsed.targets
      : {};
  } catch {
    return {};
  }
}

/**
 * @param {string} cacheFile
 * @param {Record<string, { fingerprint: string, ok: boolean, issue?: string }>} targets
 */
function writeTscCache(cacheFile, targets) {
  try {
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    fs.writeFileSync(cacheFile, JSON.stringify({ version: TSC_CACHE_VERSION, targets }), "utf8");
  } catch {
    // A cache write failure only costs a re-run next time.
  }
}

function capLines(raw) {
  const lines = raw
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trimEnd())
    .filter(Boolean);
  if (lines.length <= MAX_DIAGNOSTIC_LINES) return lines.join("\n");
  return `${lines.slice(0, MAX_DIAGNOSTIC_LINES).join("\n")}\n... (${lines.length - MAX_DIAGNOSTIC_LINES} more lines omitted)`;
}

/**
 * Evaluates stop-time verification across changed files in `projectRoot`.
 * @param {string} projectRoot
 * Pass `tscCacheDir` to reuse the previous `tsc` result when the workspace fingerprint is unchanged
 * (the CLI does this; direct callers always run `tsc` unless they opt in).
 * @param {{ env?: NodeJS.ProcessEnv, changedFiles?: string[], deletedFiles?: string[], timeoutMs?: number, tscCacheDir?: string }} [options]
 * @returns {{ blocked: boolean, issues: string[], checkedFiles: number, skipped: boolean, typecheckRuns: number, typecheckCacheHits: number }}
 */
export function evaluateStopVerification(projectRoot, options = {}) {
  const env = options.env ?? process.env;
  const skippedResult = { blocked: false, issues: [], checkedFiles: 0, skipped: true, typecheckRuns: 0, typecheckCacheHits: 0 };
  if (env.GUARDRAIL_SKIP_STOP === "1") {
    return skippedResult;
  }

  const absRoot = path.resolve(projectRoot);
  const workspace = options.changedFiles
    ? { changedFiles: options.changedFiles, deletedFiles: options.deletedFiles ?? [] }
    : readWorkspaceChanges(absRoot);
  const changedFiles = workspace?.changedFiles;
  if (!changedFiles || changedFiles.length === 0) {
    return skippedResult;
  }

  const issues = [];
  let checkedFiles = 0;
  const tscTargets = new Map();
  const eslintBatches = new Map();

  for (const filePath of changedFiles.slice(0, MAX_FILES_TO_CHECK)) {
    const absPath = path.isAbsolute(filePath) ? filePath : path.resolve(absRoot, filePath);
    if (!fs.existsSync(absPath)) continue;

    let stat;
    try {
      stat = fs.statSync(absPath);
    } catch {
      continue;
    }
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) continue;

    let content;
    try {
      content = fs.readFileSync(absPath, "utf8");
    } catch {
      continue;
    }

    checkedFiles += 1;
    const guardRes = evaluatePostEdit(absPath, content);
    if (!guardRes.skipped && guardRes.blocking.length > 0) {
      const relDisplay = path.relative(absRoot, absPath).replace(/\\/g, "/");
      for (const f of guardRes.blocking) {
        issues.push(
          `[BLOCK][${f.ruleId} | ${f.sourceRule}] ${relDisplay}:${f.line}: ${f.message} Fix: ${f.remediation}`,
        );
      }
    }

    if (env.GUARDRAIL_SKIP_TYPECHECK !== "1" && TS_EXT_RE.test(absPath)) {
      for (const inv of resolveProjectTscInvocations(absPath, absRoot)) {
        const key = inv.tsconfigPath ?? inv.cwd;
        if (!tscTargets.has(key)) {
          tscTargets.set(key, inv);
        }
      }
    }

    if (env.GUARDRAIL_SKIP_LINT !== "1" && isAnalyzableFile(absPath)) {
      const eslintInv = resolveEslintInvocation(absPath, absRoot);
      if (eslintInv) {
        let batch = eslintBatches.get(eslintInv.cwd);
        if (!batch) {
          batch = {
            command: eslintInv.command,
            baseArgs: eslintInv.args.slice(0, -1),
            cwd: eslintInv.cwd,
            shell: eslintInv.shell,
            files: [],
          };
          eslintBatches.set(eslintInv.cwd, batch);
        }
        batch.files.push(absPath);
      }
    }
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const useTscCache = Boolean(options.tscCacheDir) && env.GUARDRAIL_NO_TSC_CACHE !== "1" && tscTargets.size > 0;
  const cacheFile = useTscCache ? tscCacheFile(options.tscCacheDir, absRoot) : null;
  const cachedTargets = cacheFile ? readTscCache(cacheFile) : {};
  const workspaceFingerprint = useTscCache
    ? computeWorkspaceFingerprint(absRoot, changedFiles, workspace.deletedFiles ?? [])
    : "";
  let typecheckRuns = 0;
  let typecheckCacheHits = 0;
  let cacheDirty = false;

  for (const [key, inv] of tscTargets) {
    const fingerprint = useTscCache
      ? crypto
          .createHash("sha256")
          .update(JSON.stringify([workspaceFingerprint, inv.command, inv.args, inv.cwd]))
          .digest("hex")
      : "";
    const cached = cachedTargets[key];
    if (useTscCache && cached?.fingerprint === fingerprint) {
      typecheckCacheHits += 1;
      if (!cached.ok && cached.issue) issues.push(cached.issue);
      continue;
    }

    typecheckRuns += 1;
    const run = spawnSync(inv.command, inv.args, {
      cwd: inv.cwd,
      encoding: "utf8",
      shell: inv.shell,
      timeout: timeoutMs,
      env,
    });
    // Timeouts and spawn failures are inconclusive: neither block nor cache them.
    if (run.error) continue;
    let issue;
    if (run.status !== 0) {
      const combined = [run.stdout, run.stderr].filter(Boolean).join("\n").trim();
      const relTarget =
        path.relative(absRoot, inv.tsconfigPath ?? inv.cwd).replace(/\\/g, "/") || ".";
      issue = `[tsc] Project typecheck failed for \`${relTarget}\`:\n${capLines(combined || `tsc exited with code ${run.status}.`)}`;
      issues.push(issue);
    }
    if (useTscCache) {
      cachedTargets[key] = { fingerprint, ok: !issue, ...(issue ? { issue } : {}) };
      cacheDirty = true;
    }
  }
  if (cacheFile && cacheDirty) {
    writeTscCache(cacheFile, cachedTargets);
  }

  for (const batch of eslintBatches.values()) {
    const run = spawnSync(batch.command, [...batch.baseArgs, ...batch.files], {
      cwd: batch.cwd,
      encoding: "utf8",
      shell: batch.shell,
      timeout: timeoutMs,
      env,
    });
    if (run.error) continue;
    if (run.status === 1) {
      const combined = [run.stdout, run.stderr].filter(Boolean).join("\n").trim();
      const relCwd = path.relative(absRoot, batch.cwd).replace(/\\/g, "/") || ".";
      issues.push(
        `[eslint] Lint errors remain in modified files under \`${relCwd}\`:\n${capLines(combined || "ESLint reported lint errors.")}`,
      );
    }
  }

  return {
    blocked: issues.length > 0,
    issues,
    checkedFiles,
    skipped: false,
    typecheckRuns,
    typecheckCacheHits,
  };
}

function readStdin() {
  return new Promise((resolve) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => {
      data += chunk;
    });
    process.stdin.on("end", () => resolve(data));
    process.stdin.on("error", () => resolve(""));
  });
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
  const raw = (await readStdin()).trim();
  let payload = {};
  if (raw) {
    try {
      payload = JSON.parse(raw);
    } catch {
      process.exit(0);
    }
  }

  // Critical Claude Code Stop-hook loop guard: never block twice in a row.
  if (payload?.stop_hook_active === true) {
    process.exit(0);
  }

  const projectRoot = process.env.CLAUDE_PROJECT_DIR || payload?.cwd || process.cwd();
  const result = evaluateStopVerification(projectRoot, { tscCacheDir: DEFAULT_TSC_CACHE_DIR });

  if (result.blocked) {
    process.stderr.write(
      `Stop guardrail blocked completion — resolve these issues in modified files before finishing:\n\n${result.issues.map((i) => `- ${i}`).join("\n")}\n`,
    );
    process.exit(2);
  }

  process.exit(0);
}

if (isDirectExecution()) {
  main().catch(() => process.exit(0));
}
