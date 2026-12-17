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
 * - Blocks once when Claude's last reply contains Tier 1 AI-slop prose (`prose-writing.md`), read from
 *   `last_assistant_message` or the transcript; the loop guard lets the corrected reply through
 * - Reuses the previous `tsc` and ESLint results (pass or fail) when nothing changed since the last Stop:
 *   same HEAD, same changed/deleted file set, same file sizes and mtimes, same tool invocation. The cache
 *   lives in the OS temp directory so it never shows up in the project's `git status`.
 *
 * Environment opt-outs:
 * - GUARDRAIL_SKIP_STOP=1       Skip Stop verification entirely
 * - GUARDRAIL_SKIP_TYPECHECK=1  Skip TypeScript verification at Stop
 * - GUARDRAIL_SKIP_LINT=1       Skip ESLint verification at Stop
 * - GUARDRAIL_NO_STOP_CACHE=1   Always re-run `tsc` and ESLint at Stop, even when nothing changed
 * - GUARDRAIL_SKIP_PROSE=1      Skip the prose AI-slop checks (replies here; Markdown and commit/PR text elsewhere)
 */

import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describeProseIssues, findProseIssues } from "./checks/prose-checks.mjs";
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
const STOP_CACHE_VERSION = 2;

/** Default location of the Stop-time `tsc`/ESLint result cache (outside the project tree). */
export const DEFAULT_STOP_CACHE_DIR = path.join(os.tmpdir(), "claude-guardrails-stop-cache");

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
 * Fingerprints the workspace state that Stop-time `tsc` and ESLint runs depend on: the HEAD commit
 * plus every changed file's size and mtime and every deleted path. Unchanged files match HEAD, so
 * this changes whenever any tracked input to either tool (sources, configs, lockfile) could have changed.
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
function stopCacheFile(cacheDir, absRoot) {
  const rootKey = crypto.createHash("sha256").update(absRoot.toLowerCase()).digest("hex").slice(0, 24);
  return path.join(cacheDir, `${rootKey}.json`);
}

/**
 * @param {string} cacheFile
 * @returns {Record<string, { fingerprint: string, ok: boolean, issue?: string }>}
 */
function readStopCache(cacheFile) {
  try {
    const parsed = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
    return parsed?.version === STOP_CACHE_VERSION && parsed.targets && typeof parsed.targets === "object"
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
function writeStopCache(cacheFile, targets) {
  try {
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    fs.writeFileSync(cacheFile, JSON.stringify({ version: STOP_CACHE_VERSION, targets }), "utf8");
  } catch {
    // A cache write failure only costs a re-run next time.
  }
}

/**
 * Caps diagnostic output at `MAX_DIAGNOSTIC_LINES`, drops ESLint's `✖ N problems` tally, and shows
 * paths under `absRoot` relative to it.
 * @param {string} raw
 * @param {string} [absRoot]
 * @returns {string}
 */
function capLines(raw, absRoot) {
  const rootRe = absRoot ? projectRootPattern(absRoot) : null;
  const lines = raw
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => (rootRe ? l.replace(rootRe, "") : l).trimEnd())
    .filter((l) => l && !/^\s*✖ \d+ problems? \(/.test(l));
  if (lines.length <= MAX_DIAGNOSTIC_LINES) return lines.join("\n");
  return `${lines.slice(0, MAX_DIAGNOSTIC_LINES).join("\n")}\n+${lines.length - MAX_DIAGNOSTIC_LINES} more lines`;
}

/**
 * Matches `absRoot` plus a trailing separator in either slash style (case-insensitive on Windows).
 * @param {string} absRoot
 * @returns {RegExp}
 */
function projectRootPattern(absRoot) {
  const esc = (p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const variants = [...new Set([absRoot.replace(/\\/g, "/"), absRoot.replace(/\//g, "\\")])].map(esc);
  return new RegExp(`(?:${variants.join("|")})[\\\\/]`, process.platform === "win32" ? "gi" : "g");
}

/**
 * Evaluates stop-time verification across changed files in `projectRoot`.
 * @param {string} projectRoot
 * Pass `cacheDir` to reuse the previous `tsc` and ESLint results when the workspace fingerprint is
 * unchanged (the CLI does this; direct callers always run both tools unless they opt in).
 * @param {{ env?: NodeJS.ProcessEnv, changedFiles?: string[], deletedFiles?: string[], timeoutMs?: number, cacheDir?: string }} [options]
 * @returns {{ blocked: boolean, issues: string[], checkedFiles: number, skipped: boolean, typecheckRuns: number, typecheckCacheHits: number, lintRuns: number, lintCacheHits: number }}
 */
export function evaluateStopVerification(projectRoot, options = {}) {
  const env = options.env ?? process.env;
  const skippedResult = {
    blocked: false,
    issues: [],
    checkedFiles: 0,
    skipped: true,
    typecheckRuns: 0,
    typecheckCacheHits: 0,
    lintRuns: 0,
    lintCacheHits: 0,
  };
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
  const useCache =
    Boolean(options.cacheDir) &&
    env.GUARDRAIL_NO_STOP_CACHE !== "1" &&
    (tscTargets.size > 0 || eslintBatches.size > 0);
  const cacheFile = useCache ? stopCacheFile(options.cacheDir, absRoot) : null;
  const cachedEntries = cacheFile ? readStopCache(cacheFile) : {};
  const workspaceFingerprint = useCache
    ? computeWorkspaceFingerprint(absRoot, changedFiles, workspace.deletedFiles ?? [])
    : "";
  const counts = { tsc: { runs: 0, hits: 0 }, eslint: { runs: 0, hits: 0 } };
  let cacheDirty = false;

  /**
   * Runs `check` unless the cache holds its result for this workspace state and invocation.
   * `check` returns `{ issue?: string }` when conclusive, or `null` when inconclusive (timeout,
   * spawn failure, tool crash), which neither blocks nor gets cached.
   * @param {"tsc" | "eslint"} tool
   * @param {string} key
   * @param {unknown} invocation
   * @param {() => { issue?: string } | null} check
   */
  const runCached = (tool, key, invocation, check) => {
    const entryKey = `${tool}:${key}`;
    const fingerprint = useCache
      ? crypto.createHash("sha256").update(JSON.stringify([workspaceFingerprint, invocation])).digest("hex")
      : "";
    const cached = cachedEntries[entryKey];
    if (useCache && cached?.fingerprint === fingerprint) {
      counts[tool].hits += 1;
      if (!cached.ok && cached.issue) issues.push(cached.issue);
      return;
    }

    counts[tool].runs += 1;
    const result = check();
    if (!result) return;
    if (result.issue) issues.push(result.issue);
    if (useCache) {
      cachedEntries[entryKey] = { fingerprint, ok: !result.issue, ...(result.issue ? { issue: result.issue } : {}) };
      cacheDirty = true;
    }
  };

  for (const [key, inv] of tscTargets) {
    runCached("tsc", key, [inv.command, inv.args, inv.cwd], () => {
      const run = spawnSync(inv.command, inv.args, {
        cwd: inv.cwd,
        encoding: "utf8",
        shell: inv.shell,
        timeout: timeoutMs,
        env,
      });
      if (run.error) return null;
      if (run.status === 0) return {};
      const combined = [run.stdout, run.stderr].filter(Boolean).join("\n").trim();
      const relTarget = path.relative(absRoot, inv.tsconfigPath ?? inv.cwd).replace(/\\/g, "/") || ".";
      return {
        issue: `[tsc] Project typecheck failed for \`${relTarget}\`:\n${capLines(combined || `tsc exited with code ${run.status}.`, absRoot)}`,
      };
    });
  }

  for (const batch of eslintBatches.values()) {
    const files = [...batch.files].sort();
    runCached("eslint", batch.cwd, [batch.command, batch.baseArgs, batch.cwd, files], () => {
      const run = spawnSync(batch.command, [...batch.baseArgs, ...batch.files], {
        cwd: batch.cwd,
        encoding: "utf8",
        shell: batch.shell,
        timeout: timeoutMs,
        env,
      });
      if (run.error) return null;
      if (run.status === 0) return {};
      // ESLint exits 2 on config errors and crashes: inconclusive, like a spawn failure.
      if (run.status !== 1) return null;
      const combined = [run.stdout, run.stderr].filter(Boolean).join("\n").trim();
      const relCwd = path.relative(absRoot, batch.cwd).replace(/\\/g, "/") || ".";
      return {
        issue: `[eslint] Lint errors remain in modified files under \`${relCwd}\`:\n${capLines(combined || "ESLint reported lint errors.", absRoot)}`,
      };
    });
  }

  if (cacheFile && cacheDirty) {
    writeStopCache(cacheFile, cachedEntries);
  }

  return {
    blocked: issues.length > 0,
    issues,
    checkedFiles,
    skipped: false,
    typecheckRuns: counts.tsc.runs,
    typecheckCacheHits: counts.tsc.hits,
    lintRuns: counts.eslint.runs,
    lintCacheHits: counts.eslint.hits,
  };
}

/** Only the end of a long transcript is read: the last turn is all the reply check needs. */
const MAX_TRANSCRIPT_TAIL_BYTES = 2 * 1024 * 1024;

/**
 * Text Claude wrote since the user's last message: `last_assistant_message` when the Stop payload
 * carries it, otherwise every assistant text block after the last real user turn in `transcript_path`
 * (JSONL). Subagent (sidechain) entries and tool results are skipped.
 * @param {{ last_assistant_message?: unknown, transcript_path?: unknown }} payload
 * @returns {string}
 */
export function readLastReply(payload) {
  if (typeof payload?.last_assistant_message === "string") return payload.last_assistant_message;
  const transcriptPath = payload?.transcript_path;
  if (typeof transcriptPath !== "string" || !transcriptPath) return "";

  let raw;
  try {
    const size = fs.statSync(transcriptPath).size;
    const start = Math.max(0, size - MAX_TRANSCRIPT_TAIL_BYTES);
    const fd = fs.openSync(transcriptPath, "r");
    try {
      const buf = Buffer.alloc(size - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      raw = buf.toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
    // A tail read can start mid-line; drop the partial first line.
    if (start > 0) raw = raw.slice(raw.indexOf("\n") + 1);
  } catch {
    return "";
  }

  const entries = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      entries.push(JSON.parse(line));
    } catch {
      // Skip malformed lines.
    }
  }

  const texts = [];
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];
    if (!entry || entry.isSidechain) continue;
    const content = entry.message?.content;
    if (entry.type === "user") {
      const toolResultsOnly =
        Array.isArray(content) && content.length > 0 && content.every((b) => b?.type === "tool_result");
      if (!toolResultsOnly && !entry.isMeta) break;
      continue;
    }
    if (entry.type === "assistant" && Array.isArray(content)) {
      const text = content
        .filter((b) => b?.type === "text" && typeof b.text === "string")
        .map((b) => b.text)
        .join("\n");
      if (text) texts.unshift(text);
    }
  }
  return texts.join("\n\n");
}

/**
 * Tier 1 prose AI-slop in Claude's last reply (`prose-writing.md`). Tier 2 words are not checked:
 * a Stop hook can only pass feedback back by blocking.
 * @param {object} payload Stop hook payload
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string[]}
 */
export function evaluateReplyProse(payload, env = process.env) {
  if (env.GUARDRAIL_SKIP_STOP === "1" || env.GUARDRAIL_SKIP_PROSE === "1") return [];
  const reply = readLastReply(payload);
  if (!reply.trim()) return [];
  const findings = findProseIssues(reply, { includeWarnings: false });
  if (findings.length === 0) return [];
  return [
    ...describeProseIssues("your last reply", findings),
    "[reply] Send the corrected reply in full; the user already saw the original.",
  ];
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
  const result = evaluateStopVerification(projectRoot, { cacheDir: DEFAULT_STOP_CACHE_DIR });
  const issues = [...evaluateReplyProse(payload), ...result.issues];

  if (issues.length > 0) {
    process.stderr.write(`Stop blocked — fix these before finishing:\n${issues.map((i) => `- ${i}`).join("\n")}\n`);
    process.exit(2);
  }

  process.exit(0);
}

if (isDirectExecution()) {
  main().catch(() => process.exit(0));
}
