#!/usr/bin/env node
/**
 * Claude Code PreToolUse Guardrail Hook
 *
 * Deterministically blocks high-risk operations before execution:
 * - Shell checks apply to both the `Bash` and `PowerShell` tools, after unwrapping prefixes (`sudo`, `env`, `nohup`,
 *   `xargs`, full paths), nested interpreters (`bash -c`, `pwsh -Command`/`-EncodedCommand`, `cmd /c`, `eval`, `iex`),
 *   and command substitutions (`$(...)`, backticks, `<(...)`, PowerShell script blocks); over-nested commands fail closed
 * - Reading, grepping, editing, or staging real `.env` files (allows `.env.example`, `.env.sample`, `.env.template`)
 * - Destructive git commands (`reset --hard`, `push --force`/`-f`/`--force-with-lease`/`+refspec`/`--delete`/`:refspec`/`--mirror`,
 *   `checkout --`/`.`/`-f`, `switch --discard-changes`/`-f`, `restore`, `clean -f`, `branch -D`/`-d -f`,
 *   `stash drop`/`clear`, `--no-verify`)
 * - Hand-editing package lockfiles (`package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lock*`), including shell
 *   writes (`>`, `tee`, `sed -i`, `Set-Content`, copy/move onto them); shell writes to real `.env` files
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
  const cleaned = rawTarget
    .replace(/^["']|["']$/g, "")
    .replace(/\\/g, "/")
    .trim()
    // `$HOME`, `${HOME}`, `$env:USERPROFILE`, `%USERPROFILE%` -> `~`; `$PWD`, `$(pwd)`, `%CD%` -> `.`
    .replace(/^(?:\$HOME|\$\{HOME\}|\$env:(?:HOME|USERPROFILE)|%USERPROFILE%|%HOMEPATH%)(?=\/|$)/i, "~")
    .replace(/^(?:\$PWD|\$\{PWD\}|\$\(pwd\)|`pwd`|%CD%)(?=\/|$)/i, ".")
    // Windows drive roots (`C:\\`, `C:/`) -> `/`
    .replace(/^[A-Za-z]:(?=\/|$)/, "")
    // Trailing wildcards (`src/*`, `/*`, `~/*`) target everything inside the directory
    .replace(/\/\*+$/, "/");
  if (cleaned === "") {
    return "/";
  }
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

    // A lone `&` backgrounds a command (Bash) or is the call operator (PowerShell); keep `2>&1` / `&>` redirections.
    if (ch === "&" && next !== ">" && command[i - 1] !== ">" && command[i - 1] !== "<") {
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

/** Maximum depth of nested `-c`/`eval`/substitution scripts inspected before failing closed. */
const MAX_SHELL_NESTING = 5;

/**
 * Tokenizes a shell segment, keeping quoted strings (with escaped quotes) intact.
 * @param {string} segment
 * @returns {string[]}
 */
function tokenizeShell(segment) {
  return segment.match(/"(?:\\.|[^"\\])*"|'[^']*'|\S+/g) ?? [];
}

/**
 * Removes one layer of matching outer quotes and unescapes `\"` inside double quotes.
 * @param {string} token
 * @returns {string}
 */
function unquoteScript(token) {
  if (/^"[\s\S]*"$/.test(token) && token.length >= 2) {
    return token.slice(1, -1).replace(/\\(["\\$`])/g, "$1");
  }
  if (/^'[\s\S]*'$/.test(token) && token.length >= 2) {
    return token.slice(1, -1);
  }
  return token;
}

/**
 * Normalizes a command word: strips quotes, directories (`/usr/bin/git`, `C:\...\git.exe`),
 * a leading alias-bypass backslash (`\rm`), and Windows executable extensions.
 * @param {string} token
 * @returns {string}
 */
function commandBasename(token) {
  const cleaned = unquoteScript(token).replace(/\\/g, "/");
  if (cleaned === "." || cleaned === "..") return cleaned;
  const base = cleaned.includes("/") ? cleaned.slice(cleaned.lastIndexOf("/") + 1) : cleaned;
  return (base || cleaned).replace(/\.(?:exe|cmd|bat|com)$/i, "");
}

/** Wrapper commands that run another command, mapped to their options that consume a value. */
const WRAPPER_ARG_OPTIONS = new Map([
  ["sudo", new Set(["-u", "-g", "-h", "-p", "-C", "-D", "-r", "-t", "-U", "-T"])],
  ["doas", new Set(["-u", "-C"])],
  ["env", new Set(["-u", "-C", "--unset", "--chdir"])],
  ["command", new Set()],
  ["builtin", new Set()],
  ["exec", new Set(["-a"])],
  ["nohup", new Set()],
  ["time", new Set(["-f", "-o"])],
  ["nice", new Set(["-n", "--adjustment"])],
  ["ionice", new Set(["-c", "-n", "-p"])],
  ["stdbuf", new Set(["-i", "-o", "-e"])],
  ["timeout", new Set(["-s", "-k", "--signal", "--kill-after"])],
  ["xargs", new Set(["-I", "-n", "-P", "-d", "-L", "-a", "-E", "-s", "--max-args", "--max-procs", "--delimiter", "--arg-file"])],
]);
const POSIX_SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh", "ash", "fish"]);
const POWERSHELL_HOSTS = new Set(["pwsh", "powershell"]);
const PWSH_ARG_OPTIONS = [
  "executionpolicy",
  "workingdirectory",
  "windowstyle",
  "outputformat",
  "inputformat",
  "configurationname",
  "version",
  "psconsolefile",
  "custompipename",
  "settingsfile",
];
const PWSH_ARG_ALIASES = new Set(["ep", "ex", "wd", "w", "o", "of", "if", "v"]);

/**
 * Joins the remaining tokens of an interpreter invocation into the script it will run.
 * @param {string[]} tokens
 * @returns {string}
 */
function scriptFromTokens(tokens) {
  return tokens.length === 1 ? unquoteScript(tokens[0]) : tokens.map(unquoteScript).join(" ");
}

/**
 * Extracts the script a PowerShell host (`pwsh`/`powershell`) is asked to run.
 * @param {string[]} args
 * @returns {string | null}
 */
function powershellScript(args) {
  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i];
    if (!/^[-/]/.test(tok)) {
      // Windows PowerShell treats a leading positional argument as `-Command`.
      return scriptFromTokens(args.slice(i));
    }
    const name = tok.slice(1).toLowerCase();
    if (name === "e" || name === "ec" || (name.length >= 3 && "encodedcommand".startsWith(name))) {
      const encoded = unquoteScript(args[i + 1] ?? "");
      return Buffer.from(encoded, "base64").toString("utf16le");
    }
    if (name.length >= 1 && "command".startsWith(name)) {
      return scriptFromTokens(args.slice(i + 1));
    }
    if (name.length >= 1 && "file".startsWith(name)) {
      return null;
    }
    if (PWSH_ARG_ALIASES.has(name) || (name.length >= 3 && PWSH_ARG_OPTIONS.some((o) => o.startsWith(name)))) {
      i += 1;
    }
  }
  return null;
}

/**
 * Peels wrappers off a shell segment so the guard checks the command that actually runs.
 * Returns the innermost command plus any nested scripts (`bash -c`, `pwsh -Command`,
 * `cmd /c`, `eval`, `Invoke-Expression`, `env -S`) to inspect recursively.
 * @param {string} rawSegment
 * @returns {{ segment: string, nested: string[] }}
 */
function unwrapShellSegment(rawSegment) {
  const nested = [];
  let segment = rawSegment.trim();

  for (let guard = 0; guard < 16; guard += 1) {
    const before = segment;
    segment = stripLeadingEnvAssignments(segment)
      .replace(/^(?:\(\s*|\{\s+|!\s+)+/, "")
      .replace(/^(?:then|do|else|elif|if|while|until)\s+/i, "")
      .trim();
    while (
      segment.endsWith(")") &&
      (segment.match(/\)/g) ?? []).length > (segment.match(/\(/g) ?? []).length
    ) {
      segment = segment.slice(0, -1).trimEnd();
    }

    const tokens = tokenizeShell(segment);
    if (tokens.length === 0) break;
    const name = commandBasename(tokens[0]);
    const lower = name.toLowerCase();
    const args = tokens.slice(1);

    if (WRAPPER_ARG_OPTIONS.has(lower)) {
      const argOptions = WRAPPER_ARG_OPTIONS.get(lower);
      let i = 0;
      while (i < args.length) {
        const tok = args[i];
        if (tok === "--") {
          i += 1;
          break;
        }
        if (lower === "env" && (tok === "-S" || tok === "--split-string")) {
          nested.push(unquoteScript(args[i + 1] ?? ""));
          i = args.length;
          break;
        }
        if (lower === "env" && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tok)) {
          i += 1;
          continue;
        }
        if (lower === "timeout" && !tok.startsWith("-")) {
          // First positional argument is the duration.
          i += 1;
          break;
        }
        if (!tok.startsWith("-")) break;
        i += argOptions.has(tok) ? 2 : 1;
      }
      const rest = args.slice(i);
      if (rest.length === 0) {
        segment = [name, ...args].join(" ");
        break;
      }
      segment = rest.join(" ");
      continue;
    }

    if (POSIX_SHELLS.has(lower)) {
      const cIdx = args.findIndex((t) => /^-[a-zA-Z]*c[a-zA-Z]*$/.test(t));
      if (cIdx !== -1 && args[cIdx + 1] !== undefined) {
        nested.push(unquoteScript(args[cIdx + 1]));
      }
      segment = [name, ...args].join(" ");
      break;
    }

    if (POWERSHELL_HOSTS.has(lower)) {
      const script = powershellScript(args);
      if (script) nested.push(script);
      segment = [name, ...args].join(" ");
      break;
    }

    if (lower === "cmd") {
      const cIdx = args.findIndex((t) => /^\/[ck]$/i.test(t));
      if (cIdx !== -1) nested.push(scriptFromTokens(args.slice(cIdx + 1)));
      segment = [name, ...args].join(" ");
      break;
    }

    if (lower === "eval" || lower === "invoke-expression" || lower === "iex") {
      const scriptArgs = args.filter((t) => !/^-c(?:o(?:m(?:m(?:a(?:n(?:d)?)?)?)?)?)?$/i.test(t));
      if (scriptArgs.length) nested.push(scriptFromTokens(scriptArgs));
      segment = [name, ...args].join(" ");
      break;
    }

    segment = [name, ...args].join(" ");
    if (segment === before) break;
  }

  return { segment, nested };
}

/**
 * Separates Bash heredoc bodies from the command text. A body fed to a shell interpreter
 * (`bash <<EOF`, `sudo sh -s <<'EOF'`, `pwsh <<EOF`) is a script to inspect; any other body
 * (`cat <<'EOF' > notes.md`, `git commit -F - <<'EOF'`) is data, where only unquoted
 * heredocs can still run `$(...)` / backtick substitutions.
 * @param {string} script
 * @returns {{ text: string, bodies: { body: string, interpreter: boolean, quoted: boolean }[] }}
 */
function separateHeredocs(script) {
  const lines = script.split(/\r?\n/);
  const out = [];
  const bodies = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    out.push(line);
    i += 1;
    for (const m of line.matchAll(/(?<!<)<<(?!<)(-?)\s*(?:(['"])([^'"\s]+)\2|(\\?)([A-Za-z_][\w-]*))/g)) {
      const stripTabs = m[1] === "-";
      const delimiter = m[3] ?? m[5];
      const body = [];
      while (i < lines.length) {
        const bodyLine = lines[i];
        i += 1;
        out.push("");
        if ((stripTabs ? bodyLine.replace(/^\t+/, "") : bodyLine) === delimiter) break;
        body.push(bodyLine);
      }
      const prefix = line.slice(0, m.index).split(/\$\(|`|\(/).pop() ?? "";
      const feeder = unwrapShellSegment(splitShellSegments(prefix).pop() ?? "").segment;
      const feederName = commandBasename(tokenizeShell(feeder)[0] ?? "").toLowerCase();
      bodies.push({
        body: body.join("\n"),
        interpreter: POSIX_SHELLS.has(feederName) || POWERSHELL_HOSTS.has(feederName) || feederName === "cmd",
        quoted: Boolean(m[2]) || m[4] === "\\",
      });
    }
  }
  return { text: out.join("\n"), bodies };
}

/**
 * Extracts commands embedded via `$(...)`, `<(...)`, `>(...)`, backticks (Bash),
 * and `@(...)` / `{ ... }` script blocks (PowerShell). Single-quoted text is literal.
 * @param {string} text
 * @param {"bash" | "powershell"} dialect
 * @returns {string[]}
 */
function extractEmbeddedCommands(text, dialect) {
  const found = [];
  const escapeChar = dialect === "bash" ? "\\" : "`";
  let quote = null;

  const closingIndex = (start, open, close) => {
    let depth = 0;
    for (let j = start; j < text.length; j += 1) {
      if (text[j] === open) depth += 1;
      else if (text[j] === close) {
        depth -= 1;
        if (depth === 0) return j;
      }
    }
    return text.length;
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote === "'") {
      if (ch === "'") quote = null;
      continue;
    }
    if (ch === escapeChar) {
      i += 1;
      continue;
    }
    if (ch === "'" && quote === null) {
      quote = "'";
      continue;
    }
    if (ch === '"') {
      quote = quote === '"' ? null : '"';
      continue;
    }
    const opensParen = text[i + 1] === "(" && ("$<>".includes(ch) || (dialect === "powershell" && ch === "@"));
    if (opensParen) {
      const end = closingIndex(i + 1, "(", ")");
      found.push(text.slice(i + 2, end));
      i = end;
      continue;
    }
    if (dialect === "bash" && ch === "`") {
      let end = i + 1;
      while (end < text.length && text[end] !== "`") end += text[end] === "\\" ? 2 : 1;
      found.push(text.slice(i + 1, end));
      i = end;
      continue;
    }
    if (dialect === "powershell" && ch === "{" && quote === null && text[i - 1] !== "$" && text[i - 1] !== "@") {
      const end = closingIndex(i, "{", "}");
      found.push(text.slice(i + 1, end));
      i = end;
    }
  }
  return found.filter((inner) => inner.trim());
}

/**
 * Expands a shell command into every command segment it would run, including wrapped,
 * nested-interpreter, and substituted commands.
 * @param {string} command
 * @param {"bash" | "powershell"} dialect
 * @returns {{ segments: string[], tooDeep: boolean }}
 */
export function expandShellCommand(command, dialect = "bash") {
  const result = { segments: [], tooDeep: false };
  const visit = (script, depth) => {
    if (depth > MAX_SHELL_NESTING) {
      result.tooDeep = true;
      return;
    }
    const { text, bodies } = dialect === "bash" ? separateHeredocs(script) : { text: script, bodies: [] };
    for (const { body, interpreter, quoted } of bodies) {
      if (interpreter) {
        visit(body, depth + 1);
      } else if (!quoted) {
        for (const inner of extractEmbeddedCommands(body, dialect)) visit(inner, depth + 1);
      }
    }
    for (const inner of extractEmbeddedCommands(text, dialect)) {
      visit(inner, depth + 1);
    }
    for (const rawSegment of splitShellSegments(text)) {
      const { segment, nested } = unwrapShellSegment(rawSegment);
      if (segment) result.segments.push(segment);
      for (const inner of nested) visit(inner, depth + 1);
    }
  };
  visit(command, 0);
  return result;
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
    /^(?:(?:cat|type|head|tail|less|more|bat|nl|strings|sed|awk|grep|egrep|fgrep|rg|jq|cp|mv|Get-Content|gc|Select-String|sls|Copy-Item|Move-Item|source)\b|\.(?=\s))\s+(.*)$/i,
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
 * Checks whether a shell command writes into a lockfile or a real `.env` file
 * (redirections, `tee`, in-place `sed`/`perl`, PowerShell content cmdlets, copy/move destinations).
 * @param {string} segment
 * @returns {string[]}
 */
function checkShellWriteSegment(segment) {
  const targets = [];
  for (const m of segment.matchAll(/(?:\d+|&)?>>?\|?\s*(?:"([^"]+)"|'([^']+)'|([^\s;|&<>()]+))/g)) {
    targets.push(m[1] ?? m[2] ?? m[3] ?? "");
  }

  const tokens = tokenizeShell(segment);
  const name = (tokens[0] ?? "").toLowerCase();
  const args = tokens.slice(1);
  const positional = args.filter((t) => !t.startsWith("-"));
  if (/^(?:tee|tee-object|set-content|sc|add-content|ac|out-file|clear-content|clc|new-item|ni)$/.test(name)) {
    targets.push(...positional);
  } else if (
    /^(?:sed|gsed|perl)$/.test(name) &&
    args.some((t) => /^--in-place/.test(t) || /^-[a-zA-Z]*i/.test(t))
  ) {
    targets.push(...positional);
  } else if (/^(?:cp|mv|copy|move|copy-item|cpi|move-item|mi|install)$/.test(name) && positional.length >= 2) {
    targets.push(positional[positional.length - 1]);
  }

  const reasons = [];
  const lockfile = targets.find((t) => isLockfilePath(t));
  if (lockfile) {
    reasons.push(
      `[core-workflow.md] Blocked shell write to lockfile \`${lockfile.replace(/^["']|["']$/g, "")}\`. Update dependencies through your package manager (\`npm\`, \`pnpm\`, \`yarn\`, or \`bun\`) instead of hand-editing lockfiles.`,
    );
  }
  const envFile = targets.find((t) => isBlockedEnvPath(t));
  if (envFile) {
    reasons.push(
      `[security.md] Blocked shell write to real environment file \`${envFile.replace(/^["']|["']$/g, "")}\`. Ask the user to update local \`.env\` values; document new keys in \`.env.example\`.`,
    );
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
    const { segments, tooDeep } = expandShellCommand(command, toolName === "PowerShell" ? "powershell" : "bash");
    if (tooDeep) {
      reasons.push(
        `[core-workflow.md] Blocked shell command nested more than ${MAX_SHELL_NESTING} levels deep (\`-c\`/\`eval\`/substitution); run the inner command directly so it can be checked.`,
      );
    }
    for (const segment of segments) {
      reasons.push(...checkGitSegment(segment));
      reasons.push(...checkEnvReadSegment(segment));
      reasons.push(...checkShellWriteSegment(segment));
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
