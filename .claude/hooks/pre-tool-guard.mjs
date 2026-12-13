#!/usr/bin/env node
/**
 * Claude Code PreToolUse Guardrail Hook
 *
 * Deterministically blocks high-risk operations before execution:
 * - Shell checks apply to both the `Bash` and `PowerShell` tools
 * - Reading, grepping, editing, or staging real `.env` files (allows `.env.example`, `.env.sample`, `.env.template`)
 * - Destructive git commands (`reset --hard`, `push --force`/`-f`/`--force-with-lease`/`+refspec`/`--delete`/`:refspec`/`--mirror`,
 *   `checkout --`/`.`/`-f`, `switch --discard-changes`/`-f`, `restore`, `clean -f`, `branch -D`/`-d -f`,
 *   `stash drop`/`clear`, `--no-verify`)
 * - Hand-editing package lockfiles (`package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lock*`)
 * - Unapproved package publishing (`npm`/`pnpm`/`yarn`/`bun publish` without `--dry-run`) and catastrophic recursive deletes
 *
 * Exit codes:
 * - 0: Allowed (or non-applicable tool)
 * - 2: Blocked (corrective explanation written to stderr for Claude)
 */

import path from "node:path";
import { fileURLToPath } from "node:url";

const FILE_TOOLS = new Set(["Read", "Edit", "Write", "MultiEdit"]);
const WRITE_TOOLS = new Set(["Edit", "Write", "MultiEdit"]);
const SHELL_TOOLS = new Set(["Bash", "PowerShell"]);
const SAFE_ENV_BASENAMES = new Set([".env.example", ".env.sample", ".env.template"]);
const LOCKFILE_BASENAMES = new Set([
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
]);
const CRITICAL_DELETE_TARGETS = new Set([
  "/",
  "\\",
  ".",
  "./",
  "..",
  "../",
  "~",
  "~/",
  "*",
  "src",
  "src/",
  ".git",
  ".git/",
  ".claude",
  ".claude/",
]);

const SECRET_ENV_VAR_RE =
  /(?:SECRET|TOKEN|KEY|PASS(?:WORD|WD)?|AUTH|CREDENTIAL|DSN|PRIVATE|JWT|COOKIE)/i;
const SELF_GUARDRAIL_PATH_RE = /(?:^|\/)\.claude\/(?:settings\.json|hooks\/)/i;

/**
 * Checks whether a path targets guardrail configuration or hook scripts.
 * @param {string} targetPath
 * @returns {boolean}
 */
export function isSelfGuardrailPath(targetPath) {
  if (!targetPath || typeof targetPath !== "string") {
    return false;
  }
  const normalized = targetPath.replace(/\\/g, "/").trim().replace(/^["']|["']$/g, "");
  return SELF_GUARDRAIL_PATH_RE.test(normalized);
}

/**
 * Checks whether a glob pattern targets real `.env` files.
 * @param {string} globPattern
 * @returns {boolean}
 */
function isBlockedEnvGlob(globPattern) {
  if (!globPattern || typeof globPattern !== "string") {
    return false;
  }
  const normalized = globPattern.replace(/\\/g, "/").trim();
  const base = path.posix.basename(normalized).toLowerCase();
  if (SAFE_ENV_BASENAMES.has(base)) {
    return false;
  }
  if (isBlockedEnvPath(normalized.replace(/^\*\*\//, ""))) {
    return true;
  }
  // Catch wildcard globs like `*.env*`, `**/.env*`, `{.env,.env.local}`
  return /(?:^|[/{,*?])\.env(?:$|[.*},?])/i.test(normalized);
}

/**
 * Normalizes a delete target path so `./src` and `./.git` match critical targets.
 * @param {string} rawTarget
 * @returns {string}
 */
function normalizeDeleteTarget(rawTarget) {
  const cleaned = rawTarget.replace(/^["']|["']$/g, "").replace(/\\/g, "/").trim();
  if (CRITICAL_DELETE_TARGETS.has(cleaned)) {
    return cleaned;
  }
  const stripped = cleaned.replace(/^(?:\.\/)+/, "");
  return stripped || ".";
}
/**
 * Checks whether a path targets a package manager lockfile.
 * @param {string} targetPath
 * @returns {boolean}
 */
export function isLockfilePath(targetPath) {
  if (!targetPath || typeof targetPath !== "string") {
    return false;
  }
  const normalized = targetPath.replace(/\\/g, "/").trim().replace(/^["']|["']$/g, "");
  const base = path.posix.basename(normalized).toLowerCase();
  return LOCKFILE_BASENAMES.has(base);
}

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

/** Pathspecs that target the whole working tree (`git checkout .` discards every unstaged change). */
const WHOLE_TREE_PATHSPECS = new Set([".", "./", ".\\", ":/", ":(top)", "*"]);

/**
 * Whether a token is a single-dash short-flag cluster containing `letter` (e.g. `-f`, `-fd`, `-Df`).
 * @param {string} token
 * @param {string} letter
 */
function hasShortFlag(token, letter) {
  return /^-[a-zA-Z]+$/.test(token) && token.slice(1).includes(letter);
}

/** @param {string} token */
function unquote(token) {
  return token.replace(/^(["'])(.*)\1$/, "$2");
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
    rest.some(
      (t) =>
        t === "--force" ||
        /^--force-with-lease(?:=|$)/.test(t) ||
        t === "--force-if-includes" ||
        hasShortFlag(t, "f") ||
        (!t.startsWith("-") && t.startsWith("+") && t.length > 1),
    )
  ) {
    reasons.push(
      "[core-workflow.md] Blocked `git push --force` / `-f` / `--force-with-lease` / `+refspec`: rewriting remote history requires explicit user approval.",
    );
  }

  if (
    subcommand === "push" &&
    rest.some(
      (t) =>
        t === "--delete" ||
        t === "--mirror" ||
        t === "--prune" ||
        hasShortFlag(t, "d") ||
        (!t.startsWith("-") && t.startsWith(":") && t.length > 1),
    )
  ) {
    reasons.push(
      "[core-workflow.md] Blocked `git push --delete` / `-d` / `:refspec` / `--mirror` / `--prune`: deleting remote refs requires explicit user approval.",
    );
  }

  if (
    subcommand === "checkout" &&
    rest.some(
      (t) => t === "--" || t === "--force" || hasShortFlag(t, "f") || WHOLE_TREE_PATHSPECS.has(unquote(t)),
    )
  ) {
    reasons.push(
      "[core-workflow.md] Blocked `git checkout --` / `.` / `-f`: discarding working-tree changes requires explicit user approval.",
    );
  }

  if (
    subcommand === "switch" &&
    rest.some((t) => t === "--discard-changes" || t === "--force" || hasShortFlag(t, "f"))
  ) {
    reasons.push(
      "[core-workflow.md] Blocked `git switch --discard-changes` / `-f`: discarding working-tree changes requires explicit user approval.",
    );
  }

  if (subcommand === "stash" && ["drop", "clear"].includes(rest[0]?.toLowerCase())) {
    reasons.push(
      `[core-workflow.md] Blocked \`git stash ${rest[0].toLowerCase()}\`: permanently deleting stashed work requires explicit user approval.`,
    );
  }

  // `restore` touches the worktree by default, or explicitly with `--worktree`/`-W` (even alongside `--staged`).
  if (
    subcommand === "restore" &&
    (rest.some((t) => t === "--worktree" || hasShortFlag(t, "W")) ||
      (!rest.some((t) => t === "--staged" || hasShortFlag(t, "S")) && rest.some((t) => !t.startsWith("-"))))
  ) {
    reasons.push(
      "[core-workflow.md] Blocked `git restore`: discarding working-tree changes requires explicit user approval.",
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

  if (
    subcommand === "branch" &&
    (rest.some((t) => hasShortFlag(t, "D")) ||
      (rest.some((t) => t === "--delete" || hasShortFlag(t, "d")) &&
        rest.some((t) => t === "--force" || hasShortFlag(t, "f"))))
  ) {
    reasons.push(
      "[core-workflow.md] Blocked `git branch -D`: force-deleting a branch requires explicit user approval (use `-d` only when requested).",
    );
  }

  if (subcommand === "commit" && rest.some((t) => t === "--no-verify" || /^-[a-zA-Z]*n[a-zA-Z]*$/.test(t))) {
    reasons.push(
      "[core-workflow.md] Blocked `git commit --no-verify` / `-n`: bypassing pre-commit hooks requires explicit user approval.",
    );
  }

  if (subcommand === "push" && rest.some((t) => t === "--no-verify")) {
    reasons.push(
      "[core-workflow.md] Blocked `git push --no-verify`: bypassing pre-push hooks requires explicit user approval.",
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
 * Checks whether a shell command reads, searches, copies, or prints a real `.env` file or dumps environment secrets.
 * @param {string} segment
 * @returns {string[]}
 */
function checkEnvReadSegment(segment) {
  const reasons = [];

  // 1. Direct shell input redirection from a real `.env` file (e.g., `< .env` or `< .env.local`)
  const redirMatches = [...segment.matchAll(/(?:^|\s)<\s*(?:"([^"]+)"|'([^']+)'|([^\s;|&>]+))/g)];
  for (const m of redirMatches) {
    const target = m[1] ?? m[2] ?? m[3] ?? "";
    if (isBlockedEnvPath(target)) {
      reasons.push(
        `[security.md] Blocked reading real environment file \`${target}\` via shell redirection. Inspect \`.env.example\` instead.`,
      );
      return reasons;
    }
  }

  // 2. Dumping the full process environment or printing secret-named environment variables
  if (
    /^(?:printenv|env)\s*$/i.test(segment) ||
    /^(?:Get-ChildItem|gci|ls|dir|Get-Item|gi)\s+(?:-Path\s+)?env:[\\/]?\*?\s*$/i.test(segment) ||
    /\[(?:System\.)?Environment\]::GetEnvironmentVariables\s*\(/i.test(segment)
  ) {
    reasons.push(
      "[security.md] Blocked dumping full environment variables. Check specific non-secret keys or `.env.example` instead.",
    );
    return reasons;
  }

  const printEnvVarMatch = segment.match(/^printenv\s+(.+)$/i);
  if (printEnvVarMatch) {
    const vars = printEnvVarMatch[1].match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
    const secretVar = vars.find((v) => !v.startsWith("-") && SECRET_ENV_VAR_RE.test(v));
    if (secretVar) {
      reasons.push(
        `[security.md] Blocked printing sensitive environment variable \`${secretVar.replace(/^["']|["']$/g, "")}\`.`,
      );
      return reasons;
    }
  }

  // PowerShell equivalents of `printenv SECRET`: `Get-Item env:SECRET`, `$env:SECRET`, `echo $env:SECRET`
  const psEnvItemMatch = segment.match(
    /^(?:Get-ChildItem|gci|ls|dir|Get-Item|gi|Get-Content|gc|cat|type)\s+(?:-Path\s+)?env:[\\/]?([A-Za-z_]\w*)\s*$/i,
  );
  const psEnvVarMatch = segment.match(
    /^(?:(?:echo|Write-Output|Write-Host)\s+)?["']?\$env:([A-Za-z_]\w*)["']?\s*$/i,
  );
  const psSecretVar = psEnvItemMatch?.[1] ?? psEnvVarMatch?.[1];
  if (psSecretVar && SECRET_ENV_VAR_RE.test(psSecretVar)) {
    reasons.push(`[security.md] Blocked printing sensitive environment variable \`${psSecretVar}\`.`);
    return reasons;
  }

  // 3. File-reading, searching, or copying commands targeting a real `.env` file
  const match = segment.match(
    /^(?:cat|type|head|tail|less|more|bat|nl|strings|sed|awk|grep|egrep|fgrep|rg|jq|cp|mv|Get-Content|gc|Select-String|sls|Copy-Item|Move-Item)\b\s+(.*)$/i,
  );
  if (!match) {
    return reasons;
  }

  const tokens = match[1].match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
  for (const token of tokens) {
    if (token.startsWith("-")) continue;
    if (isBlockedEnvPath(token)) {
      reasons.push(
        `[security.md] Blocked accessing real environment file \`${token.replace(/^["']|["']$/g, "")}\`. Inspect \`.env.example\` instead so secrets are not exposed.`,
      );
      break;
    }
  }
  return reasons;
}

/**
 * Checks for unapproved package publishes or catastrophic recursive deletes.
 * @param {string} segment
 * @returns {string[]}
 */
function checkDangerousShellSegment(segment) {
  const reasons = [];

  // 1. Block package publishing unless `--dry-run` is explicitly passed
  const pubMatch = segment.match(/^(?:npm|pnpm|yarn|bun)(?:\.cmd|\.exe)?\s+publish\b(.*)$/i);
  if (pubMatch) {
    const rest = pubMatch[1] ?? "";
    if (!/(?:^|\s)--dry-run(?:\s|$)/.test(rest)) {
      reasons.push(
        "[core-workflow.md] Blocked package `publish` command: publishing requires explicit user approval (use `--dry-run` to inspect).",
      );
    }
  }

  // 2. Block catastrophic `rm -rf` on root, home, repo root, `src`, `.git`, or wildcard
  const rmMatch = segment.match(/^rm(?:\.exe)?\s+(.*)$/i);
  if (rmMatch) {
    const tokens = rmMatch[1].match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
    let hasRecursive = false;
    let hasForce = false;
    const targets = [];
    for (const tok of tokens) {
      if (tok === "--recursive") hasRecursive = true;
      else if (tok === "--force") hasForce = true;
      else if (/^-[a-zA-Z]+$/.test(tok)) {
        if (/[rR]/.test(tok)) hasRecursive = true;
        if (/f/.test(tok)) hasForce = true;
      } else if (!tok.startsWith("-")) {
        targets.push(tok.replace(/^["']|["']$/g, ""));
      }
    }
    if (hasRecursive && hasForce) {
      const dangerous = targets.find((t) => CRITICAL_DELETE_TARGETS.has(normalizeDeleteTarget(t)));
      if (dangerous) {
        reasons.push(
          `[core-workflow.md] Blocked destructive \`rm -rf ${dangerous}\`: deleting root or core repository directories requires explicit user approval.`,
        );
      }
    }
  }

  // 3. Block catastrophic PowerShell `Remove-Item -Recurse -Force` (including unambiguous abbreviations) on critical targets
  const psRmMatch = segment.match(/^(?:Remove-Item|ri|del|rd|rmdir)\b\s+(.*)$/i);
  if (psRmMatch) {
    const rest = psRmMatch[1];
    const hasRecurse = /(?:^|\s)-rec(?:u(?:r(?:s(?:e)?)?)?)?\b/i.test(rest);
    const hasForce = /(?:^|\s)-fo(?:r(?:c(?:e)?)?)?\b/i.test(rest);
    if (hasRecurse && hasForce) {
      const tokens = rest.match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
      for (const tok of tokens) {
        if (tok.startsWith("-")) continue;
        const normalized = normalizeDeleteTarget(tok);
        if (CRITICAL_DELETE_TARGETS.has(normalized)) {
          reasons.push(
            `[core-workflow.md] Blocked destructive recursive delete on \`${normalized}\`: deleting root or core repository directories requires explicit user approval.`,
          );
          break;
        }
      }
    }
  }

  return reasons;
}

/**
 * Evaluates a Claude Code PreToolUse payload.
 * @param {Record<string, any>} payload
 * @returns {{ blocked: boolean, reasons: string[] }}
 */
export function evaluatePreTool(payload, options = {}) {
  if (!payload || typeof payload !== "object") {
    return { blocked: false, reasons: [] };
  }

  const env = options.env ?? process.env;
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
    if (WRITE_TOOLS.has(toolName) && isLockfilePath(filePath)) {
      reasons.push(
        `[core-workflow.md] Blocked direct ${toolName} on lockfile \`${filePath}\`. Update dependencies through your package manager (\`npm\`, \`pnpm\`, \`yarn\`, or \`bun\`) instead of hand-editing lockfiles.`,
      );
    }
    if (
      WRITE_TOOLS.has(toolName) &&
      env.GUARDRAIL_PROTECT_SELF === "1" &&
      isSelfGuardrailPath(filePath)
    ) {
      reasons.push(
        `[core-workflow.md] Blocked ${toolName} on guardrail file \`${filePath}\` while \`GUARDRAIL_PROTECT_SELF=1\` is active. Ask the user before modifying hooks or hook settings.`,
      );
    }
  }

  if (toolName === "Grep") {
    const grepPath = toolInput.path ?? "";
    const grepGlob = toolInput.glob ?? "";
    if (isBlockedEnvPath(grepPath)) {
      reasons.push(
        `[security.md] Blocked Grep on real environment file \`${grepPath}\`. Inspect \`.env.example\` instead so secrets are not exposed.`,
      );
    } else if (typeof grepGlob === "string" && isBlockedEnvGlob(grepGlob)) {
      reasons.push(
        `[security.md] Blocked Grep targeting real environment files via glob \`${grepGlob}\`. Inspect \`.env.example\` instead.`,
      );
    }
  }

  if (SHELL_TOOLS.has(toolName)) {
    const command = typeof toolInput.command === "string" ? toolInput.command : "";
    for (const rawSegment of splitShellSegments(command)) {
      const segment = stripLeadingEnvAssignments(rawSegment);
      reasons.push(...checkGitSegment(segment));
      reasons.push(...checkEnvReadSegment(segment));
      reasons.push(...checkDangerousShellSegment(segment));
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
    process.stderr.write("PreToolUse guardrail blocked operation: malformed JSON hook payload.\n");
    process.exit(2);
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
