#!/usr/bin/env node
/**
 * Claude Code PreToolUse Guardrail Hook
 *
 * Deterministically blocks high-risk operations before execution:
 * - Reading, editing, or staging real `.env` files (allows `.env.example`, `.env.sample`, `.env.template`)
 * - Destructive git commands (`reset --hard`, `push --force`/`-f`, `checkout --`, `clean -f`, `branch -D`)
 *
 * Exit codes:
 * - 0: Allowed (or non-applicable tool)
 * - 2: Blocked (corrective explanation written to stderr for Claude)
 */

import path from "node:path";
import { fileURLToPath } from "node:url";

const FILE_TOOLS = new Set(["Read", "Edit", "Write", "MultiEdit"]);
const SAFE_ENV_BASENAMES = new Set([".env.example", ".env.sample", ".env.template"]);

/**
 * Checks whether a path targets a real `.env` file rather than a safe template.
 * @param {string} targetPath
 * @returns {boolean}
 */
export function isBlockedEnvPath(targetPath) {
  if (!targetPath || typeof targetPath !== "string") {
    return false;
  }
  const normalized = targetPath.replace(/\\/g, "/").trim().replace(/^["']|["']$/g, "");
  const base = path.posix.basename(normalized).toLowerCase();
  if (SAFE_ENV_BASENAMES.has(base)) {
    return false;
  }
  return base === ".env" || base.startsWith(".env.");
}

/**
 * Splits a shell command string into top-level command segments while preserving quoted strings.
 * @param {string} command
 * @returns {string[]}
 */
function splitShellSegments(command) {
  const segments = [];
  let current = "";
  let quote = null;

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    const next = command[i + 1];

    if (quote) {
      current += ch;
      if (ch === "\\" && quote === '"' && i + 1 < command.length) {
        current += next;
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }

    if (ch === ";" || ch === "\n") {
      if (current.trim()) segments.push(current.trim());
      current = "";
      continue;
    }

    if ((ch === "&" && next === "&") || (ch === "|" && next === "|")) {
      if (current.trim()) segments.push(current.trim());
      current = "";
      i += 1;
      continue;
    }

    if (ch === "|") {
      if (current.trim()) segments.push(current.trim());
      current = "";
      continue;
    }

    current += ch;
  }

  if (current.trim()) {
    segments.push(current.trim());
  }
  return segments;
}

/**
 * Strips leading KEY=VAL env assignments from a shell segment.
 * @param {string} segment
 * @returns {string}
 */
function stripLeadingEnvAssignments(segment) {
  return segment.replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S+)\s+)+/, "").trim();
}

/**
 * Inspects a single normalized git command segment for destructive operations.
 * @param {string} segment
 * @returns {string[]}
 */
function checkGitSegment(segment) {
  const reasons = [];
  const match = segment.match(/^git(?:\.exe)?\s+(.*)$/i);
  if (!match) {
    return reasons;
  }

  // Extract the git subcommand while skipping global flags like `-C dir` or `-c key=val`.
  const tokens = match[1].match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
  let subIdx = 0;
  while (subIdx < tokens.length) {
    const tok = tokens[subIdx];
    if (tok === "-C" || tok === "-c" || tok === "--git-dir" || tok === "--work-tree") {
      subIdx += 2;
      continue;
    }
    if (tok.startsWith("-")) {
      subIdx += 1;
      continue;
    }
    break;
  }

  const subcommand = tokens[subIdx]?.toLowerCase();
  const rest = tokens.slice(subIdx + 1);

  if (!subcommand) {
    return reasons;
  }

  if (subcommand === "reset" && rest.some((t) => t === "--hard")) {
    reasons.push(
      "[core-workflow.md] Blocked `git reset --hard`: destructive history/worktree reset requires explicit user approval.",
    );
  }

  if (
    subcommand === "push" &&
    rest.some((t) => t === "--force" || t === "-f" || /^-[a-zA-Z]*f[a-zA-Z]*$/.test(t))
  ) {
    reasons.push(
      "[core-workflow.md] Blocked `git push --force` / `-f`: force-pushing requires explicit user approval.",
    );
  }

  if (subcommand === "checkout" && rest.includes("--")) {
    reasons.push(
      "[core-workflow.md] Blocked `git checkout --`: discarding working-tree changes requires explicit user approval.",
    );
  }

  if (
    subcommand === "clean" &&
    rest.some((t) => t === "--force" || /^-[a-zA-Z]*f[a-zA-Z]*$/.test(t))
  ) {
    reasons.push(
      "[core-workflow.md] Blocked `git clean -f`: deleting untracked files requires explicit user approval.",
    );
  }

  if (subcommand === "branch" && rest.some((t) => t === "-D")) {
    reasons.push(
      "[core-workflow.md] Blocked `git branch -D`: force-deleting a branch requires explicit user approval (use `-d` only when requested).",
    );
  }

  if (subcommand === "add" && rest.some((t) => isBlockedEnvPath(t))) {
    reasons.push(
      "[security.md] Blocked staging a real `.env` file with `git add`. Keep `.env` files untracked and document placeholders in `.env.example`.",
    );
  }

  return reasons;
}

/**
 * Checks whether a shell command reads or prints a real `.env` file directly.
 * @param {string} segment
 * @returns {string[]}
 */
function checkEnvReadSegment(segment) {
  const reasons = [];
  const match = segment.match(
    /^(?:cat|type|head|tail|less|more|Get-Content|gc)\b\s+(.*)$/i,
  );
  if (!match) {
    return reasons;
  }

  const tokens = match[1].match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
  for (const token of tokens) {
    if (token.startsWith("-")) continue;
    if (isBlockedEnvPath(token)) {
      reasons.push(
        `[security.md] Blocked reading real environment file \`${token.replace(/^["']|["']$/g, "")}\`. Inspect \`.env.example\` instead so secrets are not exposed.`,
      );
      break;
    }
  }
  return reasons;
}

/**
 * Evaluates a Claude Code PreToolUse payload.
 * @param {Record<string, any>} payload
 * @returns {{ blocked: boolean, reasons: string[] }}
 */
export function evaluatePreTool(payload) {
  if (!payload || typeof payload !== "object") {
    return { blocked: false, reasons: [] };
  }

  const toolName = payload.tool_name ?? payload.toolName ?? "";
  const toolInput = payload.tool_input ?? payload.toolInput ?? {};
  const reasons = [];

  if (FILE_TOOLS.has(toolName)) {
    const filePath = toolInput.file_path ?? toolInput.path ?? "";
    if (isBlockedEnvPath(filePath)) {
      reasons.push(
        `[security.md] Blocked ${toolName} on \`${filePath}\`. Real \`.env\` files must stay untracked and protected; read or update \`.env.example\` with safe placeholder values instead.`,
      );
    }
  }

  if (toolName === "Bash") {
    const command = typeof toolInput.command === "string" ? toolInput.command : "";
    for (const rawSegment of splitShellSegments(command)) {
      const segment = stripLeadingEnvAssignments(rawSegment);
      reasons.push(...checkGitSegment(segment));
      reasons.push(...checkEnvReadSegment(segment));
    }
  }

  return {
    blocked: reasons.length > 0,
    reasons,
  };
}

async function readStdin() {
  let raw = "";
  for await (const chunk of process.stdin) {
    raw += chunk;
  }
  return raw;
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
  const raw = await readStdin();
  if (!raw.trim()) {
    process.exit(0);
  }

  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    // Fail open on malformed hook input rather than surfacing a crash.
    process.exit(0);
  }

  const result = evaluatePreTool(payload);
  if (result.blocked) {
    const output = [
      "PreToolUse guardrail blocked this operation:",
      ...result.reasons.map((r) => `- ${r}`),
    ].join("\n");
    process.stderr.write(`${output}\n`);
    process.exit(2);
  }

  process.exit(0);
}

if (isDirectExecution()) {
  main().catch(() => process.exit(0));
}
