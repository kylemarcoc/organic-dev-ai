#!/usr/bin/env node
/**
 * Claude Code PostToolUse Static-Analysis Hook (Auto-Detecting ESLint + TypeScript)
 *
 * Deterministically runs a target project's local ESLint (single-file) and/or
 * TypeScript (`tsc --noEmit`) after Edit/Write/MultiEdit when installed locally.
 *
 * Zero-dependency and safe to keep enabled in any repository:
 * - If local `eslint` or `tsc` (and its config) is not installed, skips silently (exit 0).
 * - If ESLint reports errors or `tsc` reports type errors, blocks with exit 2 and concise stderr.
 * - If ESLint reports warnings only, emits exit 0 with JSON `hookSpecificOutput.additionalContext`.
 * - If a tool crashes due to config/environment error or timeout, fails open (exit 0 + warning)
 *   so Claude is not deadlocked by broken local tooling.
 *
 * Environment opt-outs (useful for very large monorepos):
 * - GUARDRAIL_SKIP_LINT=1       Skip ESLint check
 * - GUARDRAIL_SKIP_TYPECHECK=1  Skip TypeScript check
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit"]);
const TS_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".cts"]);
const JS_EXTENSIONS = new Set([".js", ".jsx", ".mjs", ".cjs"]);
const ANALYZABLE_EXTENSIONS = new Set([...TS_EXTENSIONS, ...JS_EXTENSIONS]);

const ESLINT_CONFIG_FILES = [
  "eslint.config.mjs",
  "eslint.config.js",
  "eslint.config.cjs",
  "eslint.config.ts",
  "eslint.config.mts",
  "eslint.config.cts",
  ".eslintrc.cjs",
  ".eslintrc.js",
  ".eslintrc.json",
  ".eslintrc.yml",
  ".eslintrc.yaml",
  ".eslintrc",
];

const DEFAULT_TIMEOUT_MS = 25_000;
const MAX_DIAGNOSTIC_LINES = 25;
/** Non-blocking diagnostics are capped harder than blocking ones; the rest collapse into a `+N more lines` line. */
const MAX_WARNING_DIAGNOSTIC_LINES = 10;

/**
 * Checks whether a file path should be checked by ESLint/TypeScript.
 * @param {string} filePath
 * @returns {boolean}
 */
export function isAnalyzableFile(filePath) {
  if (!filePath || typeof filePath !== "string") {
    return false;
  }
  const normalized = filePath.replace(/\\/g, "/");
  if (
    /(?:^|\/)(?:node_modules|dist|build|coverage|\.git|\.claude\/hooks|templates)\//.test(
      normalized,
    )
  ) {
    return false;
  }
  const ext = path.posix.extname(normalized).toLowerCase();
  return ANALYZABLE_EXTENSIONS.has(ext);
}

/**
 * Walks upward from `startDir` up to `stopDir` (inclusive) returning the first directory
 * matching `predicate`, or `null` if none matches.
 * @param {string} startDir
 * @param {string} stopDir
 * @param {(dir: string) => boolean} predicate
 * @returns {string | null}
 */
export function findNearestUp(startDir, stopDir, predicate) {
  let current = path.resolve(startDir);
  const boundary = path.resolve(stopDir);
  const isWin = process.platform === "win32";
  const samePath = (a, b) => (isWin ? a.toLowerCase() === b.toLowerCase() : a === b);

  while (true) {
    if (predicate(current)) {
      return current;
    }
    if (samePath(current, boundary)) {
      return null;
    }
    const parent = path.dirname(current);
    if (samePath(parent, current)) {
      return null;
    }
    // If startDir wasn't inside stopDir, avoid walking past filesystem root.
    current = parent;
  }
}

/**
 * Finds a local Node CLI script or `.bin` shim in `node_modules` walking upward.
 * Preferring the JS entrypoint via `process.execPath` avoids shell-quoting issues on Windows.
 * @param {string} startDir
 * @param {string} stopDir
 * @param {string[]} jsEntryRelPaths
 * @param {string} binName
 * @returns {{ command: string, prefixArgs: string[], shell: boolean, baseDir: string } | null}
 */
function findLocalNodeBinary(startDir, stopDir, jsEntryRelPaths, binName) {
  let resolved = null;

  findNearestUp(startDir, stopDir, (dir) => {
    for (const rel of jsEntryRelPaths) {
      const candidate = path.join(dir, "node_modules", rel);
      if (fs.existsSync(candidate)) {
        resolved = {
          command: process.execPath,
          prefixArgs: [candidate],
          shell: false,
          baseDir: dir,
        };
        return true;
      }
    }

    const binFile = process.platform === "win32" ? `${binName}.cmd` : binName;
    const binCandidate = path.join(dir, "node_modules", ".bin", binFile);
    if (fs.existsSync(binCandidate)) {
      resolved = {
        command: binCandidate,
        prefixArgs: [],
        shell: process.platform === "win32",
        baseDir: dir,
      };
      return true;
    }

    return false;
  });

  return resolved;
}

/**
 * Checks whether a directory contains a recognizable ESLint configuration.
 * @param {string} dir
 * @returns {boolean}
 */
function hasEslintConfig(dir) {
  for (const name of ESLINT_CONFIG_FILES) {
    if (fs.existsSync(path.join(dir, name))) {
      return true;
    }
  }
  const pkgPath = path.join(dir, "package.json");
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
      if (pkg && typeof pkg === "object" && pkg.eslintConfig) {
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Resolves a local ESLint invocation for `filePath`, or `null` if ESLint is not configured/installed.
 * @param {string} filePath
 * @param {string} projectRoot
 */
export function resolveEslintInvocation(filePath, projectRoot) {
  const fileDir = path.dirname(path.resolve(filePath));
  const configDir = findNearestUp(fileDir, projectRoot, hasEslintConfig);
  if (!configDir) {
    return null;
  }

  const bin = findLocalNodeBinary(configDir, projectRoot, [path.join("eslint", "bin", "eslint.js")], "eslint");
  if (!bin) {
    return null;
  }

  return {
    command: bin.command,
    args: [...bin.prefixArgs, "--no-warn-ignored", "--format", "stylish", path.resolve(filePath)],
    cwd: configDir,
    shell: bin.shell,
  };
}

const NODE_CONFIG_BASENAME_RE =
  /^(?:vite|vitest|playwright|eslint|tailwind|postcss)\.config\.(?:ts|mts|cts|js|mjs|cjs)$/i;

/**
 * Lightly parses JSONC (`tsconfig.json` with comments and trailing commas).
 * @param {string} raw
 * @returns {any}
 */
function parseJsoncLoose(raw) {
  let out = "";
  let quote = null;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (quote) {
      out += ch;
      if (ch === "\\" && i + 1 < raw.length) {
        out += next;
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"') {
      quote = ch;
      out += ch;
      continue;
    }
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < raw.length && raw[i] !== "\n") i += 1;
      if (i < raw.length) out += "\n";
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < raw.length && !(raw[i] === "*" && raw[i + 1] === "/")) {
        if (raw[i] === "\n") out += "\n";
        i += 1;
      }
      i += 1;
      continue;
    }
    out += ch;
  }
  const withoutTrailingCommas = out.replace(/,\s*([}\]])/g, "$1");
  return JSON.parse(withoutTrailingCommas);
}

/**
 * Resolves referenced tsconfig file paths if `tsconfigPath` is a Vite-style solution config
 * (`"files": []` + non-empty `"references"`). Returns `null` for standard tsconfigs.
 * @param {string} tsconfigPath
 * @returns {string[] | null}
 */
function resolveSolutionTsconfigReferences(tsconfigPath) {
  let parsed;
  try {
    parsed = parseJsoncLoose(fs.readFileSync(tsconfigPath, "utf8"));
  } catch {
    return null;
  }
  if (
    !parsed ||
    typeof parsed !== "object" ||
    !Array.isArray(parsed.references) ||
    parsed.references.length === 0 ||
    !Array.isArray(parsed.files) ||
    parsed.files.length !== 0
  ) {
    return null;
  }

  const baseDir = path.dirname(tsconfigPath);
  const resolved = [];
  for (const ref of parsed.references) {
    if (!ref || typeof ref.path !== "string" || !ref.path.trim()) continue;
    let candidate = path.resolve(baseDir, ref.path);
    if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
      candidate = path.join(candidate, "tsconfig.json");
    } else if (!candidate.endsWith(".json") && fs.existsSync(`${candidate}.json`)) {
      candidate = `${candidate}.json`;
    }
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      resolved.push(candidate);
    }
  }
  return resolved.length > 0 ? resolved : null;
}

/**
 * Picks the best tsconfig for a single edited file when `tsconfig.json` is solution-style.
 * @param {string} filePath
 * @param {string} tsconfigPath
 * @returns {string}
 */
function pickTsconfigForFile(filePath, tsconfigPath) {
  const refs = resolveSolutionTsconfigReferences(tsconfigPath);
  if (!refs) {
    return tsconfigPath;
  }
  const baseName = path.basename(filePath);
  if (NODE_CONFIG_BASENAME_RE.test(baseName)) {
    const nodeRef = refs.find((r) => /tsconfig\.node\.json$/i.test(r));
    if (nodeRef) return nodeRef;
  }
  const appRef = refs.find((r) => /tsconfig\.app\.json$/i.test(r));
  return appRef ?? refs[0];
}

/**
 * Resolves a local TypeScript (`tsc --noEmit`) invocation for `filePath`, or `null` if unavailable.
 * Automatically resolves Vite-style solution `tsconfig.json` (`"files": []` + `"references"`)
 * to the appropriate referenced config (e.g., `tsconfig.app.json` or `tsconfig.node.json`).
 * @param {string} filePath
 * @param {string} projectRoot
 */
export function resolveTscInvocation(filePath, projectRoot) {
  const ext = path.extname(filePath).toLowerCase();
  if (!TS_EXTENSIONS.has(ext)) {
    return null;
  }

  const fileDir = path.dirname(path.resolve(filePath));
  const tsconfigDir = findNearestUp(fileDir, projectRoot, (dir) =>
    fs.existsSync(path.join(dir, "tsconfig.json")),
  );
  if (!tsconfigDir) {
    return null;
  }

  const bin = findLocalNodeBinary(
    tsconfigDir,
    projectRoot,
    [path.join("typescript", "bin", "tsc")],
    "tsc",
  );
  if (!bin) {
    return null;
  }

  const rootTsconfig = path.join(tsconfigDir, "tsconfig.json");
  const targetTsconfig = pickTsconfigForFile(filePath, rootTsconfig);

  return {
    command: bin.command,
    args: [
      ...bin.prefixArgs,
      "--noEmit",
      "--pretty",
      "false",
      "-p",
      targetTsconfig,
    ],
    cwd: tsconfigDir,
    tsconfigPath: targetTsconfig,
    shell: bin.shell,
  };
}

/**
 * Resolves all `tsc --noEmit` invocations needed to verify the full project owning `filePath`.
 * For Vite solution-style `tsconfig.json` files, returns one invocation per referenced tsconfig.
 * @param {string} filePath
 * @param {string} projectRoot
 */
export function resolveProjectTscInvocations(filePath, projectRoot) {
  const single = resolveTscInvocation(filePath, projectRoot);
  if (!single) {
    return [];
  }
  const rootTsconfig = path.join(single.cwd, "tsconfig.json");
  const refs = resolveSolutionTsconfigReferences(rootTsconfig);
  if (!refs) {
    return [single];
  }
  const prefixArgs = single.args.slice(0, single.args.indexOf("--noEmit"));
  return refs.map((refPath) => ({
    command: single.command,
    args: [...prefixArgs, "--noEmit", "--pretty", "false", "-p", refPath],
    cwd: single.cwd,
    tsconfigPath: refPath,
    shell: single.shell,
  }));
}

/**
 * Splits `tsc --noEmit --pretty false` diagnostics into those belonging to `editedFilePath`
 * versus cross-file downstream diagnostics in other files.
 * @param {string} rawOutput
 * @param {string} editedFilePath
 * @param {string} tscCwd
 * @returns {{ editedFileLines: string[], otherFileLines: string[], hasFileScopedDiagnostics: boolean }}
 */
export function partitionTscDiagnostics(rawOutput, editedFilePath, tscCwd) {
  const lines = rawOutput
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => l.length > 0);

  const absEdited = path.resolve(editedFilePath);
  const relEdited = path.relative(tscCwd, absEdited).replace(/\\/g, "/");
  const isWin = process.platform === "win32";
  const normalizePath = (p) => {
    const clean = p.replace(/\\/g, "/").replace(/^\.\//, "");
    return isWin ? clean.toLowerCase() : clean;
  };
  const editedRelNorm = normalizePath(relEdited);
  const editedAbsNorm = normalizePath(absEdited);

  const editedFileLines = [];
  const otherFileLines = [];
  let hasFileScopedDiagnostics = false;
  let currentBucket = "edited";

  for (const line of lines) {
    const diagMatch = line.match(/^([^(\s][^(\r\n]*?)\(\d+,\d+\):\s*(?:error|warning)\s+TS\d+:/);
    if (diagMatch) {
      hasFileScopedDiagnostics = true;
      const diagPath = diagMatch[1].trim();
      const diagNorm = normalizePath(diagPath);
      const diagResolvedNorm = normalizePath(path.resolve(tscCwd, diagPath));
      if (
        diagNorm === editedRelNorm ||
        diagNorm === editedAbsNorm ||
        diagResolvedNorm === editedAbsNorm
      ) {
        currentBucket = "edited";
        editedFileLines.push(line);
      } else {
        currentBucket = "other";
        otherFileLines.push(line);
      }
      continue;
    }

    // Indented continuation lines stay attached to the preceding diagnostic's bucket
    if (/^\s+/.test(line) && hasFileScopedDiagnostics) {
      if (currentBucket === "edited") editedFileLines.push(line);
      else otherFileLines.push(line);
    } else {
      editedFileLines.push(line);
    }
  }

  return { editedFileLines, otherFileLines, hasFileScopedDiagnostics };
}

/**
 * Formats and caps multi-line tool output so diagnostics remain concise for Claude.
 * Optionally prioritizes lines referencing `editedFilePath`.
 * @param {string} rawOutput
 * @param {string} [editedFilePath]
 * @returns {string}
 */
function formatDiagnostics(rawOutput, editedFilePath, options = {}) {
  const maxLines = options.maxLines ?? MAX_DIAGNOSTIC_LINES;
  const rootRe = options.projectRoot ? projectRootPattern(options.projectRoot) : null;
  const lines = rawOutput
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => (rootRe ? l.replace(rootRe, "") : l).trimEnd())
    .filter((l) => l.length > 0 && !/^\s*✖ \d+ problems? \(/.test(l));

  if (lines.length === 0) {
    return "";
  }

  let ordered = lines;
  if (editedFilePath) {
    const baseName = path.basename(editedFilePath).toLowerCase();
    const focused = lines.filter((l) => l.toLowerCase().includes(baseName));
    const others = lines.filter((l) => !l.toLowerCase().includes(baseName));
    if (focused.length > 0 && others.length > 0) {
      ordered = [...focused, ...others];
    }
  }

  if (ordered.length <= maxLines) {
    return ordered.join("\n");
  }

  return `${ordered.slice(0, maxLines).join("\n")}\n+${ordered.length - maxLines} more lines`;
}

/**
 * Matches `absRoot` plus a trailing separator in either slash style (case-insensitive on Windows),
 * so diagnostics can show project-relative paths.
 * @param {string} absRoot
 * @returns {RegExp}
 */
function projectRootPattern(absRoot) {
  const esc = (p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const variants = [...new Set([absRoot.replace(/\\/g, "/"), absRoot.replace(/\//g, "\\")])].map(esc);
  return new RegExp(`(?:${variants.join("|")})[\\\\/]`, process.platform === "win32" ? "gi" : "g");
}

/**
 * Runs detected local ESLint and TypeScript checks for an edited file.
 * @param {string} filePath
 * @param {{ projectRoot?: string, env?: NodeJS.ProcessEnv, timeoutMs?: number }} [options]
 * @returns {{ blocking: Array<{ tool: string, message: string }>, warnings: Array<{ tool: string, message: string }>, skipped: boolean }}
 */
export function evaluateStaticAnalysis(filePath, options = {}) {
  const result = { blocking: [], warnings: [], skipped: true };
  if (!isAnalyzableFile(filePath)) {
    return result;
  }

  const absFile = path.resolve(filePath);
  if (!fs.existsSync(absFile)) {
    return result;
  }

  const env = options.env ?? process.env;
  const projectRoot = path.resolve(options.projectRoot ?? env.CLAUDE_PROJECT_DIR ?? process.cwd());
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  // 1. ESLint (fast single-file check)
  if (env.GUARDRAIL_SKIP_LINT !== "1") {
    const eslintInv = resolveEslintInvocation(absFile, projectRoot);
    if (eslintInv) {
      result.skipped = false;
      const run = spawnSync(eslintInv.command, eslintInv.args, {
        cwd: eslintInv.cwd,
        encoding: "utf8",
        shell: eslintInv.shell,
        timeout: timeoutMs,
      });

      const combined = [run.stdout, run.stderr].filter(Boolean).join("\n").trim();

      if (run.error) {
        result.warnings.push({
          tool: "eslint",
          message: `ESLint could not run (${run.error.message}); skipping lint check.`,
        });
      } else if (run.status === 1) {
        result.blocking.push({
          tool: "eslint",
          message: formatDiagnostics(combined || "ESLint reported lint errors.", absFile, { projectRoot }),
        });
      } else if (run.status === 0) {
        if (combined) {
          result.warnings.push({
            tool: "eslint",
            message: formatDiagnostics(combined, absFile, { projectRoot, maxLines: MAX_WARNING_DIAGNOSTIC_LINES }),
          });
        }
      } else {
        // ESLint exit code 2 (or other) signals config/internal error; fail open with context.
        result.warnings.push({
          tool: "eslint",
          message: `ESLint exited with code ${run.status} (config or runtime error); fix the local ESLint setup:\n${formatDiagnostics(combined, undefined, { projectRoot, maxLines: MAX_WARNING_DIAGNOSTIC_LINES })}`,
        });
      }
    }
  }

  // 2. TypeScript (`tsc --noEmit`)
  if (env.GUARDRAIL_SKIP_TYPECHECK !== "1") {
    const tscInv = resolveTscInvocation(absFile, projectRoot);
    if (tscInv) {
      result.skipped = false;
      const run = spawnSync(tscInv.command, tscInv.args, {
        cwd: tscInv.cwd,
        encoding: "utf8",
        shell: tscInv.shell,
        timeout: timeoutMs,
      });

      const combined = [run.stdout, run.stderr].filter(Boolean).join("\n").trim();

      if (run.error) {
        result.warnings.push({
          tool: "tsc",
          message: `TypeScript check could not run (${run.error.message}); skipping typecheck.`,
        });
      } else if (run.status !== 0) {
        const partitioned = partitionTscDiagnostics(combined, absFile, tscInv.cwd);
        if (partitioned.editedFileLines.length > 0 || !partitioned.hasFileScopedDiagnostics) {
          const primaryRaw =
            partitioned.editedFileLines.length > 0
              ? partitioned.editedFileLines.join("\n")
              : combined || `tsc exited with code ${run.status}.`;
          result.blocking.push({
            tool: "tsc",
            message: formatDiagnostics(primaryRaw, absFile, { projectRoot }),
          });
          if (partitioned.otherFileLines.length > 0) {
            result.warnings.push({
              tool: "tsc",
              message: `Type errors in other files (also enforced at Stop):\n${formatDiagnostics(partitioned.otherFileLines.join("\n"), undefined, { projectRoot, maxLines: MAX_WARNING_DIAGNOSTIC_LINES })}`,
            });
          }
        } else {
          // Edited file itself has zero TS errors; surface cross-file errors as non-blocking
          // context mid-refactor so Claude can update callers before the Stop hook enforces them.
          result.warnings.push({
            tool: "tsc",
            message: `Edited file typechecks; downstream files have type errors (enforced at Stop):\n${formatDiagnostics(partitioned.otherFileLines.join("\n"), undefined, { projectRoot, maxLines: MAX_WARNING_DIAGNOSTIC_LINES })}`,
          });
        }
      }
    }
  }

  return result;
}

/**
 * Shows `filePath` relative to `projectRoot` (forward slashes) when it lies inside it.
 * @param {string} filePath
 * @param {string} projectRoot
 * @returns {string}
 */
function displayPath(filePath, projectRoot) {
  const rel = path.relative(projectRoot, filePath);
  const shown = rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel : filePath;
  return shown.replace(/\\/g, "/");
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
  if (!raw) {
    process.exit(0);
  }

  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    process.exit(0);
  }

  if (!payload || !EDIT_TOOLS.has(payload.tool_name)) {
    process.exit(0);
  }

  const filePath = payload.tool_input?.file_path;
  if (!filePath || typeof filePath !== "string") {
    process.exit(0);
  }

  const projectRoot = process.env.CLAUDE_PROJECT_DIR || payload.cwd || process.cwd();
  const absPath = path.isAbsolute(filePath) ? filePath : path.resolve(projectRoot, filePath);
  const { blocking, warnings } = evaluateStaticAnalysis(absPath, { projectRoot });

  const shownPath = displayPath(absPath, projectRoot);
  if (blocking.length > 0) {
    const sections = [
      `Static analysis BLOCK (fix required): ${shownPath}`,
      ...blocking.map((b) => `[${b.tool}]\n${b.message}`),
      ...(warnings.length > 0 ? ["Warnings:", ...warnings.map((w) => `[${w.tool}] ${w.message}`)] : []),
    ];
    process.stderr.write(`${sections.join("\n")}\n`);
    process.exit(2);
  }

  if (warnings.length > 0) {
    const context = [
      `Static analysis warnings: ${shownPath}`,
      ...warnings.map((w) => `[${w.tool}]\n${w.message}`),
    ].join("\n");

    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "PostToolUse",
          additionalContext: context,
        },
      }),
    );
  }

  process.exit(0);
}

if (isDirectExecution()) {
  main().catch(() => process.exit(0));
}
