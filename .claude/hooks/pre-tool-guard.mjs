#!/usr/bin/env node
/**
 * Claude Code PreToolUse Guardrail Hook
 *
 * Deterministically blocks high-risk operations before execution:
 * - Shell checks apply to both the `Bash` and `PowerShell` tools, after unwrapping prefixes (`sudo`, `env`, `nohup`,
 *   `xargs`, full paths), nested interpreters (`bash -c`, `pwsh -Command`/`-EncodedCommand`, `cmd /c`, `eval`, `iex`),
 *   and command substitutions (`$(...)`, backticks, `<(...)`, PowerShell script blocks); over-nested commands fail closed
 * - Indirect execution: variables, arrays, `for`/`foreach` loop values, aliases, and function bodies
 *   (`c="git reset --hard"; $c`, `cmd=(git ...); "${cmd[@]}"`, `git @args`), unresolved command words
 *   (`$x reset --hard`), flags only known at runtime (`git reset $MODE`), `rm -rf $UNSET/`, quote-split and escaped
 *   words (`g""it`, `gi\t`), line continuations, `Start-Process`/`[Process]::Start`, `find -exec`/`-delete`,
 *   `npx`/`npm exec`, inline interpreter code (`node -e`, `python -c`, `perl -e`, ...), script files (`bash x.sh`,
 *   `./x.sh`, `pwsh -File x.ps1`, `node x.mjs` with its constants, local imports, and preloads), scripts written in
 *   the same command (heredoc, `echo >`, `Set-Content`, `Out-File`, `tee`, copies), and `package.json` scripts
 *   (`npm run x`, workspaces, `--prefix`/`-C`, and `install`/`ci`/`pack`/`version` lifecycle scripts)
 * - Reading, grepping, editing, or staging real `.env` files (allows `.env.example`, `.env.sample`, `.env.template`)
 * - Destructive git commands (`reset --hard`, `push --force`/`-f`/`--force-with-lease`/`+refspec`/`--delete`/`:refspec`/`--mirror`,
 *   `checkout --`/`.`/`-f`/`-B`, `switch --discard-changes`/`-f`/`-C`, `restore`, `clean -f`, `branch -D`/`-f`/`-M`/`-C`,
 *   `stash drop`/`clear`, `reflog expire`/`delete`, `gc --prune=now`, `prune`, `update-ref -d`, `filter-branch`/`filter-repo`,
 *   `--no-verify`)
 * - Hand-editing package lockfiles (`package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lock*`), including shell
 *   writes (`>`, `tee`, `sed -i`, `Set-Content`, copy/move onto them); shell writes to real `.env` files
 * - Unapproved package publishing (`npm`/`pnpm`/`yarn`/`bun publish` without `--dry-run`) and catastrophic recursive deletes
 * - AI-slop prose (`prose-writing.md`) in `git commit` messages and `gh pr create`/`edit` titles and bodies: Tier 1
 *   phrases block; Tier 2 words are returned as `additionalContext` warnings (`GUARDRAIL_SKIP_PROSE=1` opts out)
 *
 * Exit codes:
 * - 0: Allowed (or non-applicable tool)
 * - 2: Blocked (corrective explanation written to stderr for Claude)
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describeProseIssues, findProseIssues } from "./checks/prose-checks.mjs";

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
    // `$UNSET/` or `$UNSET/*` is `/` when the variable is empty (`${VAR:?}/` fails safely and is not matched)
    .replace(/^(?:\$\{?(?:env:)?[A-Za-z_]\w*\}?|%\w+%)(?=\/\**$)/i, "")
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
  // A word may join quoted and unquoted parts (`g"i"t`, `--ha''rd`); unterminated quotes fall back to `\S+`.
  return segment.match(/(?:"(?:\\.|[^"\\])*"|'[^']*'|[^\s"']+)+|\S+/g) ?? [];
}

/**
 * Removes quoting from a word the way the shell does (`g""it` -> `git`, `"--hard"` -> `--hard`), keeping
 * words whose quoted parts contain whitespace (commit messages, inline scripts) intact.
 * @param {string} token
 * @param {"bash" | "powershell"} dialect
 * @returns {string}
 */
function normalizeWord(token, dialect) {
  let spaced = false;
  let word = token.replace(/"((?:\\.|[^"\\])*)"|'([^']*)'/g, (_m, dq, sq) => {
    const inner = dq !== undefined ? dq.replace(/\\(["\\$`])/g, "$1") : sq;
    if (/\s/.test(inner)) spaced = true;
    return inner;
  });
  if (spaced || word === "") return token;
  if (dialect === "powershell") word = word.replace(/`(?=[\w-])/g, "");
  return word;
}

/**
 * Normalizes every word of a segment (see `normalizeWord`); in Bash, `gi\t` runs `git`.
 * @param {string} segment
 * @param {"bash" | "powershell"} dialect
 * @returns {string}
 */
function normalizeSegment(segment, dialect) {
  const words = tokenizeShell(segment).map((t) => normalizeWord(t, dialect));
  if (dialect === "bash") {
    // Unquoted backslashes escape the next character (`sudo gi\t`, `--ha\rd`); paths with `/`, `.`, or `:` are left alone.
    for (let i = 0; i < words.length; i += 1) {
      if (words[i].includes("\\") && /^[\w\\-]+$/.test(words[i])) words[i] = words[i].replace(/\\/g, "");
    }
  }
  return words.join(" ");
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
  // Package binary runners: `npx tsx x.ts`, `bunx`, `pnpx` (`npx -c '<cmd>'` runs a command string)
  ["npx", new Set(["-p", "--package"])],
  ["pnpx", new Set(["-p", "--package"])],
  ["bunx", new Set(["-p", "--package"])],
]);
/** `npm exec`, `pnpm exec`/`dlx`, `yarn exec`/`dlx`, `bun x` run a package binary like `npx`. */
const PACKAGE_EXEC_SUBCOMMANDS = new Set(["exec", "dlx", "x"]);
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
 * Extracts the script (`-Command`/`-EncodedCommand`) or script file (`-File`) a PowerShell host runs.
 * @param {string[]} args
 * @returns {{ script: string | null, file: string | null }}
 */
function powershellInvocation(args) {
  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i];
    if (!/^[-/]/.test(tok)) {
      // Windows PowerShell treats a leading positional argument as `-Command`.
      return { script: scriptFromTokens(args.slice(i)), file: null };
    }
    const name = tok.slice(1).toLowerCase();
    if (name === "e" || name === "ec" || (name.length >= 3 && "encodedcommand".startsWith(name))) {
      const encoded = unquoteScript(args[i + 1] ?? "");
      return { script: Buffer.from(encoded, "base64").toString("utf16le"), file: null };
    }
    if (name.length >= 1 && "command".startsWith(name)) {
      return { script: scriptFromTokens(args.slice(i + 1)), file: null };
    }
    if (name.length >= 1 && "file".startsWith(name)) {
      return { script: null, file: args[i + 1] ?? null };
    }
    if (PWSH_ARG_ALIASES.has(name) || (name.length >= 3 && PWSH_ARG_OPTIONS.some((o) => o.startsWith(name)))) {
      i += 1;
    }
  }
  return { script: null, file: null };
}

const START_PROCESS_VALUE_PARAMS = [
  "workingdirectory",
  "credential",
  "redirectstandarderror",
  "redirectstandardinput",
  "redirectstandardoutput",
  "verb",
  "windowstyle",
  "environment",
];

/**
 * Splits a PowerShell array argument (`'reset','--hard'`) into its unquoted items.
 * @param {string} value
 * @returns {string[]}
 */
function splitArgumentList(value) {
  const list = value.trim().replace(/^@?\(([\s\S]*)\)$/, "$1");
  return (list.match(/"(?:\\.|[^"\\])*"|'[^']*'|[^,\s]+/g) ?? []).map(unquoteScript);
}

/**
 * Builds the command lines `Start-Process`/`saps`/`start` (PowerShell or cmd) would launch.
 * @param {string} lower
 * @param {string[]} args
 * @returns {string[]}
 */
function startProcessCommands(lower, args) {
  let file = null;
  const argItems = [];
  const positional = [];
  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i];
    const isOption = /^-[A-Za-z]/.test(tok) || /^\/[A-Za-z]+$/.test(tok);
    if (!isOption) {
      positional.push(tok);
      continue;
    }
    const [rawName, attached] = tok.slice(1).split(/:(.*)/s);
    const name = rawName.toLowerCase();
    if ("filepath".startsWith(name) || name === "path" || name === "pspath") {
      file = attached ?? args[(i += 1)] ?? null;
    } else if (name.length >= 2 && ("argumentlist".startsWith(name) || name === "args")) {
      let value = attached ?? args[(i += 1)] ?? "";
      while ((value.endsWith(",") || args[i + 1]?.startsWith(",")) && i + 1 < args.length) {
        value += ` ${args[(i += 1)]}`;
      }
      argItems.push(...splitArgumentList(value));
    } else if (
      (name.length >= 2 && START_PROCESS_VALUE_PARAMS.some((p) => p.startsWith(name))) ||
      (tok.startsWith("/") && name === "d")
    ) {
      if (attached === undefined) i += 1;
    }
  }
  const quotedTitle = lower === "start" && /^["']/.test(positional[0] ?? "");
  if (!file) file = positional.shift() ?? null;
  for (const tok of positional) argItems.push(...splitArgumentList(tok));
  if (!file) return [];
  const commands = [];
  const program = unquoteScript(file);
  if (program) commands.push([program, ...argItems].join(" "));
  // cmd's `start "title" program args`: the first quoted argument is a window title.
  if (quotedTitle && argItems.length) commands.push(argItems.join(" "));
  return commands;
}

/** `find` tests that narrow which paths match, so `{}` no longer stands for the start paths. */
const FIND_FILTER_TESTS = new Set([
  "-name", "-iname", "-path", "-ipath", "-wholename", "-iwholename", "-regex", "-iregex", "-lname", "-ilname",
  "-newer", "-anewer", "-cnewer", "-mtime", "-mmin", "-atime", "-amin", "-ctime", "-cmin", "-size", "-empty",
  "-user", "-group", "-nouser", "-nogroup", "-perm", "-links", "-inum", "-samefile", "-prune",
]);
const FIND_EXEC_ACTIONS = new Set(["-exec", "-execdir", "-ok", "-okdir"]);

/**
 * Parses a `find` invocation into its start paths, `-exec`-style commands, and `-delete` usage.
 * @param {string[]} args
 * @returns {{ roots: string[], filtered: boolean, deletes: boolean, actions: string[][] }}
 */
function parseFind(args) {
  let i = 0;
  while (i < args.length && /^-[HLP]$|^-D$|^-O\d$/.test(args[i])) i += args[i] === "-D" ? 2 : 1;
  const roots = [];
  for (; i < args.length && !/^(?:-|\(|\\\(|!)/.test(args[i]); i += 1) roots.push(unquoteScript(args[i]));
  const result = { roots: roots.length ? roots : ["."], filtered: false, deletes: false, actions: [] };
  for (; i < args.length; i += 1) {
    const tok = args[i];
    if (FIND_FILTER_TESTS.has(tok)) result.filtered = true;
    else if (tok === "-delete") result.deletes = true;
    else if (FIND_EXEC_ACTIONS.has(tok)) {
      const action = [];
      for (i += 1; i < args.length; i += 1) {
        const t = unquoteScript(args[i]);
        if (t === ";" || t === "\\;" || t === "+" || t === "\\") break;
        action.push(t);
      }
      if (action.length) result.actions.push(action);
    }
  }
  return result;
}

/**
 * Peels wrappers off a shell segment so the guard checks the command that actually runs.
 * Returns the innermost command plus any nested scripts (`bash -c`, `pwsh -Command`,
 * `cmd /c`, `eval`, `Invoke-Expression`, `env -S`) to inspect recursively.
 * @param {string} rawSegment
 * @returns {{ segment: string, nested: string[], commandWord: string }} `commandWord` is the final command as written
 */
function unwrapShellSegment(rawSegment) {
  const nested = [];
  let segment = rawSegment.trim();
  let commandWord = "";

  for (let guard = 0; guard < 16; guard += 1) {
    // Peel grouping, control-flow keywords, and function headers (`f() {`, `function f {`): a function
    // defined in a command is there to be called, so its body is checked as if it runs.
    for (let previous = ""; previous !== segment; ) {
      previous = segment;
      segment = stripLeadingEnvAssignments(segment)
        .replace(/^(?:function\s+[\w.:-]+(?:\s*\(\s*\))?|[\w.:-]+\s*\(\s*\))\s*/, "")
        .replace(/^(?:\(\s*|\{\s+|!\s+)+/, "")
        .replace(/^(?:then|do|else|elif|if|while|until)\s+/i, "")
        .trim();
    }
    while (
      segment.endsWith(")") &&
      (segment.match(/\)/g) ?? []).length > (segment.match(/\(/g) ?? []).length
    ) {
      segment = segment.slice(0, -1).trimEnd();
    }

    const tokens = tokenizeShell(segment);
    if (tokens.length === 0) break;
    commandWord = tokens[0];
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
        if ((lower === "npx" || lower === "pnpx") && (tok === "-c" || tok === "--call")) {
          nested.push(unquoteScript(args[i + 1] ?? ""));
          i = args.length;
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

    if (["npm", "pnpm", "yarn", "bun"].includes(lower) && PACKAGE_EXEC_SUBCOMMANDS.has(args[0])) {
      let i = 1;
      while (i < args.length && args[i].startsWith("-")) {
        if (args[i] === "--") {
          i += 1;
          break;
        }
        if (args[i] === "-c" || args[i] === "--call") {
          nested.push(unquoteScript(args[i + 1] ?? ""));
          i = args.length;
          break;
        }
        i += args[i] === "-p" || args[i] === "--package" ? 2 : 1;
      }
      if (i < args.length) {
        segment = args.slice(i).join(" ");
        continue;
      }
      segment = [name, ...args].join(" ");
      break;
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
      const { script } = powershellInvocation(args);
      if (script) nested.push(script);
      segment = [name, ...args].join(" ");
      break;
    }

    if (lower === "start-process" || lower === "saps" || lower === "start") {
      nested.push(...startProcessCommands(lower, args));
      segment = [name, ...args].join(" ");
      break;
    }

    if (lower === "find") {
      const { roots, filtered, actions } = parseFind(args);
      // Without a narrowing test, `{}` is every path under the start paths, including the start paths themselves.
      for (const action of actions) {
        nested.push(action.map((t) => (t === "{}" && !filtered ? roots.join(" ") : t)).join(" "));
      }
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
    break;
  }

  return { segment, nested, commandWord };
}

/**
 * Separates Bash heredoc bodies from the command text. A body fed to a shell interpreter
 * (`bash <<EOF`, `sudo sh -s <<'EOF'`, `pwsh <<EOF`) is a script to inspect; any other body
 * (`cat <<'EOF' > notes.md`, `git commit -F - <<'EOF'`) is data, where only unquoted
 * heredocs can still run `$(...)` / backtick substitutions.
 * @param {string} script
 * @returns {{ text: string, bodies: { body: string, interpreter: boolean, quoted: boolean, target: string | null }[] }}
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
      // `cat > deploy.sh <<'EOF'` / `tee x.ps1 <<EOF` write a script that may run later in the same command.
      const target = line.match(/(?:>>?|\btee\s+(?:-a\s+)?)\s*["']?([^\s"'<>|;&()]+)/)?.[1] ?? null;
      bodies.push({
        body: body.join("\n"),
        interpreter: POSIX_SHELLS.has(feederName) || POWERSHELL_HOSTS.has(feederName) || feederName === "cmd",
        quoted: Boolean(m[2]) || m[4] === "\\",
        target,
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

/** Script file extensions mapped to how their contents run. */
const SCRIPT_EXTENSIONS = new Map([
  ...[".sh", ".bash", ".zsh", ".ksh", ".command"].map((ext) => [ext, "bash"]),
  [".bat", "cmd"],
  [".cmd", "cmd"],
  [".ps1", "powershell"],
  [".psm1", "powershell"],
  ...[".js", ".mjs", ".cjs", ".ts", ".mts", ".cts", ".jsx", ".tsx"].map((ext) => [ext, "js"]),
  [".py", "python"],
  [".pyw", "python"],
  [".pl", "perl"],
  [".pm", "perl"],
  [".rb", "ruby"],
  [".php", "php"],
]);
const MAX_SCRIPT_BYTES = 1024 * 1024;
/** PowerShell parameters of content/copy cmdlets that take a value (so the value is not a positional path). */
const WRITE_VALUE_PARAMS = new Set(["-path", "-literalpath", "-value", "-filepath", "-destination", "-encoding", "-inputobject", "-width", "-stream"]);
/** Upper bound on script files and imported modules read for one command. */
const MAX_FOLLOWED_FILES = 200;

/** Command names tried in place of a command word only known at runtime (`$cmd reset --hard`). */
const UNRESOLVED_COMMAND_STANDINS = ["git", "rm", "Remove-Item", "npm", "cat", "tee", "cp"];
const CD_COMMANDS = new Set(["cd", "chdir", "pushd", "set-location", "sl", "push-location"]);
const PACKAGE_RUNNERS = new Set(["npm", "pnpm", "yarn", "bun"]);
const PACKAGE_LIFECYCLE_ALIASES = new Map([
  ["test", "test"],
  ["t", "test"],
  ["tst", "test"],
  ["start", "start"],
  ["stop", "stop"],
  ["restart", "restart"],
]);
/** Package-manager options that take a separate value (`npm -w pkg`, `pnpm --filter pkg`, `--prefix dir`). */
const PACKAGE_VALUE_OPTIONS = new Set(["-w", "--workspace", "--prefix", "-C", "--dir", "--cwd", "--filter", "-F", "--registry", "--loglevel", "--tag", "--reporter"]);
/** pnpm's `-w` is `--workspace-root` and takes no value. */
const PNPM_VALUE_OPTIONS = new Set([...PACKAGE_VALUE_OPTIONS].filter((o) => o !== "-w"));
const PACKAGE_DIR_OPTIONS = new Set(["--prefix", "-C", "--dir", "--cwd"]);
const PACKAGE_WORKSPACE_OPTIONS = new Set(["--workspace", "--workspaces", "-ws", "--filter", "-F", "-r", "--recursive"]);
const PACKAGE_INSTALL_COMMANDS = new Set(["install", "i", "ci", "add", "isntall", "rebuild", "link", "update", "up", "upgrade"]);
/** Root lifecycle scripts a dependency install runs. */
const INSTALL_LIFECYCLE = ["preinstall", "install", "postinstall", "prepublish", "preprepare", "prepare", "postprepare"];
const BUN_SUBCOMMANDS = new Set([
  "install", "i", "add", "a", "remove", "rm", "update", "outdated", "link", "unlink", "pm", "x", "test",
  "build", "init", "create", "upgrade", "publish", "patch", "audit", "info", "repl", "exec",
]);
const NODE_LIKE = new Set(["node", "nodejs", "tsx", "ts-node", "bun", "deno"]);
const NODE_EVAL_FLAGS = new Set(["-e", "--eval", "-p", "--print", "-pe", "-ep"]);
const NODE_VALUE_OPTIONS = new Set([
  "-r", "--require", "--import", "--loader", "--experimental-loader", "--input-type", "-C", "--conditions",
  "--env-file", "--env-file-if-exists", "--title", "--test-reporter", "--test-reporter-destination",
  "--test-name-pattern", "--test-skip-pattern", "--watch-path", "--inspect-port", "--tsconfig",
]);
const NODE_PRELOAD_OPTIONS = new Set(["-r", "--require", "--import", "--loader", "--experimental-loader"]);
const PYTHON_RE =/^(?:python(?:\d+(?:\.\d+)?)?|py|pypy3?)$/;

/** Calls that run a command line or argv array. */
const SPAWN_CALL_NAMES = [
  "exec", "execSync", "execFile", "execFileSync", "spawn", "spawnSync", "fork", "execa", "execaSync",
  "execaCommand", "execaCommandSync", "system", "popen", "Popen", "run", "call", "check_call", "check_output",
  "getoutput", "getstatusoutput", "shell_exec", "passthru", "proc_open", "capture2", "capture3", "Command",
].join("|");
/** Calls that recursively delete a path. */
const DELETE_CALL_NAMES = [
  "rm", "rmSync", "rmdir", "rmdirSync", "rimraf", "rimrafSync", "remove", "removeSync", "emptyDir",
  "emptyDirSync", "rmtree", "rm_rf", "rm_r", "remove_dir", "deleteSync", "deleteAsync", "del", "delSync",
].join("|");
const SPAWN_HINT_RE =
  /\b(?:child_process|subprocess|execSync|execFileSync|spawnSync|spawn|execFile|exec|execa|fork|system|popen|Popen|shell_exec|passthru|proc_open|Open3|Command)\b|\bBun\.\$|\$`/;
const WRITE_HINT_RE =
  /\b(?:writeFile(?:Sync)?|appendFile(?:Sync)?|createWriteStream|write_text|write_bytes|copyFile(?:Sync)?|cpSync|rename(?:Sync)?|copyfile|copy2?|move|file_put_contents|truncate(?:Sync)?|unlink(?:Sync)?|rmSync)\b|\bopen\s*\([^)]*,\s*['"][^'"]*[wax+]/;

/**
 * Converts a Git Bash path (`/c/Proj/x.sh`) to a native Windows path; other paths only get forward slashes.
 * @param {string} p
 * @returns {string}
 */
function toNativePath(p) {
  const s = p.replace(/\\/g, "/");
  if (process.platform === "win32") {
    const m = s.match(/^\/([a-zA-Z])(\/.*)?$/);
    if (m) return `${m[1]}:${m[2] ?? "/"}`;
  }
  return s;
}

/**
 * Lists the string literals in a piece of source code, unescaped.
 * @param {string} code
 * @returns {{ value: string, backtick: boolean }[]}
 */
function stringLiterals(code) {
  const out = [];
  for (const m of code.matchAll(/"((?:\\.|[^"\\\n])*)"|'((?:\\.|[^'\\\n])*)'|`((?:\\.|[^`\\])*)`/g)) {
    out.push({ value: (m[1] ?? m[2] ?? m[3]).replace(/\\(.)/g, "$1"), backtick: m[3] !== undefined });
  }
  return out;
}

/**
 * Returns the `[start, end)` ranges of string literals, so call names written inside strings are not calls.
 * @param {string} code
 * @returns {[number, number][]}
 */
function literalSpans(code) {
  return [...code.matchAll(/"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`/g)].map((m) => [
    m.index,
    m.index + m[0].length,
  ]);
}

/**
 * For every call to one of `names`, collects the string literals passed directly or inside arrays
 * (and inside nested calls such as `path.join(...)` when `nestedCalls`); object literals are skipped,
 * as are call names that appear inside string literals.
 * @param {string} code
 * @param {string} names Regex alternation of call names
 * @param {boolean} nestedCalls
 * @param {[number, number][]} [spans] Literal ranges from `literalSpans(code)`
 * @param {((name: string, at?: number) => string[] | null) | null} [resolve] Resolves identifiers and `${name}` /
 *   f-string `{name}` placeholders, as seen from the call site, to the string constants they hold, so
 *   `execSync(cmd)` with `const cmd = "..."` is seen
 * @returns {string[][]}
 */
function callArgumentLiterals(code, names, nestedCalls, spans = [], resolve = null) {
  const calls = [];
  for (const m of code.matchAll(new RegExp(String.raw`\b(?:${names})\s*\(`, "g"))) {
    if (spans.some(([start, end]) => m.index >= start && m.index < end)) continue;
    const fill = (value, pattern) =>
      resolve ? value.replace(pattern, (whole, name) => resolve(name, m.index)?.join(" ") ?? whole) : value;
    const literals = [];
    const stack = [];
    for (let i = m.index + m[0].length; i < code.length; i += 1) {
      const ch = code[i];
      const atArgument = stack.every((s) => s === "[" || (nestedCalls && s === "("));
      if (ch === '"' || ch === "'" || ch === "`") {
        let j = i + 1;
        let value = "";
        while (j < code.length && code[j] !== ch) {
          if (code[j] === "\\") {
            value += code[j + 1] ?? "";
            j += 2;
          } else {
            value += code[j];
            j += 1;
          }
        }
        if (atArgument && !isSeparatorLiteral(code, i, j + 1)) {
          if (ch === "`") value = fill(value, /\$\{\s*([A-Za-z_$][\w$]*)\s*\}/g);
          else if (/[fF]/.test(code[i - 1] ?? "")) value = fill(value, /\{([A-Za-z_]\w*)\}/g);
          literals.push(value);
        }
        i = j;
        continue;
      }
      if (resolve && atArgument && /[A-Za-z_$]/.test(ch) && !/[\w$.]/.test(code[i - 1] ?? "")) {
        const name = code.slice(i).match(/^[\w$]+/)[0];
        const after = code.slice(i + name.length).match(/^\s*(\S)/)?.[1];
        // Skip member access, calls, object keys, and keyword arguments (`cwd=...`); string prefixes (`f"..."`) too.
        if (!["(", ".", ":", "="].includes(after) && !/^[fFrRbBuU]{1,2}$/.test(name)) {
          literals.push(...(resolve(name, m.index) ?? []));
        }
        if (!/^[fFrRbBuU]{1,2}$/.test(name) || !/["']/.test(after ?? "")) i += name.length - 1;
        continue;
      }
      if (ch === "(" || ch === "[" || ch === "{") stack.push(ch);
      else if (ch === ")" || ch === "]" || ch === "}") {
        if (stack.length === 0) break;
        stack.pop();
      }
    }
    calls.push(literals);
  }
  return calls;
}

const JS_KEYWORDS = new Set(["true", "false", "null", "undefined", "new", "await", "typeof", "void", "this", "None", "True", "False"]);

/**
 * `true` when the string literal spanning `[start, end)` of `text` is only a separator, not part of a value:
 * the sole argument of `.join(...)` / `.split(...)` (`parts.join("/")`), or Python's `"/".join(...)`.
 * @param {string} text
 * @param {number} start Index of the opening quote (or of an `f`/`r` prefix)
 * @param {number} end Index just past the closing quote
 * @returns {boolean}
 */
function isSeparatorLiteral(text, start, end) {
  const before = text.slice(Math.max(0, start - 24), start);
  const after = text.slice(end, end + 24);
  return (/\.(?:join|split)\s*\(\s*$/.test(before) && /^\s*\)/.test(after)) || /^\s*\.join\s*\(/.test(after);
}

/**
 * Builds a resolver for simple string constants (`const cmd = "git " + mode`, `args = ["reset", "--hard"]`,
 * Python `CMD = f"git {mode}"`), so spawn calls that pass variables can still be checked.
 *
 * A name defined more than once (`const target` in two functions) resolves to its nearest definition before
 * the use site, approximating lexical scope; with no earlier definition (a constant declared below the
 * function that uses it) every definition counts, so a reused name can never hide a dangerous value.
 * @param {string} code
 * @param {string} lang
 * @returns {(name: string, at?: number) => string[] | null} `at` is the use site's index in `code`
 */
function constantResolver(code, lang) {
  /** @type {Map<string, { index: number, expr: string }[]>} */
  const definitions = new Map();
  const re =
    lang === "python"
      ? /^[ \t]*([A-Za-z_]\w*)[ \t]*=(?!=)[ \t]*([^\n]+)/gm
      : /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([^;\n]+)/g;
  for (const m of code.matchAll(re)) {
    const list = definitions.get(m[1]) ?? [];
    list.push({ index: m.index, expr: m[2] });
    definitions.set(m[1], list);
  }

  const resolveExpr = (expr, at, seen) => {
    const items = [];
    const parts = /([fF]?)"((?:\\.|[^"\\])*)"|([fF]?)'((?:\\.|[^'\\])*)'|`((?:\\.|[^`\\])*)`|([A-Za-z_$][\w$]*)/g;
    for (const p of expr.matchAll(parts)) {
      const sub = (value, pattern) =>
        value.replace(pattern, (whole, inner) => resolve(inner, at, new Set(seen))?.join(" ") ?? whole);
      if (p[6] === undefined && isSeparatorLiteral(expr, p.index, p.index + p[0].length)) continue;
      if (p[2] !== undefined) items.push(p[1] ? sub(p[2], /\{([A-Za-z_]\w*)\}/g) : p[2].replace(/\\(.)/g, "$1"));
      else if (p[4] !== undefined) items.push(p[3] ? sub(p[4], /\{([A-Za-z_]\w*)\}/g) : p[4].replace(/\\(.)/g, "$1"));
      else if (p[5] !== undefined) items.push(sub(p[5], /\$\{\s*([A-Za-z_$][\w$]*)\s*\}/g));
      else {
        const before = expr[p.index - 1] ?? "";
        const after = expr.slice(p.index + p[6].length).match(/^\s*(\S)/)?.[1];
        if (before !== "." && after !== "(" && after !== ".") items.push(...(resolve(p[6], at, new Set(seen)) ?? []));
      }
    }
    return items;
  };

  const resolve = (name, at, seen = new Set()) => {
    const list = definitions.get(name);
    if (!list || seen.has(name) || seen.size > 16 || JS_KEYWORDS.has(name)) return null;
    seen.add(name);
    const earlier = list.filter((d) => d.index < at);
    const chosen = earlier.length > 0 ? [earlier[earlier.length - 1]] : list;
    // Names inside a definition resolve as seen from that definition.
    const items = chosen.flatMap((d) => resolveExpr(d.expr, d.index, seen));
    return items.length ? items : null;
  };
  return (name, at = Number.POSITIVE_INFINITY) => resolve(name, at);
}

const JS_MODULE_EXTENSIONS = [".js", ".mjs", ".cjs", ".ts", ".mts", ".cts", ".tsx", ".jsx"];

/**
 * Resolves the local modules a script imports (`./x.mjs`, `require("../lib")`, Python `from .x import y`,
 * `import helpers`) to files next to it; packages from `node_modules` / site-packages are not followed.
 * @param {string} code
 * @param {string} lang
 * @param {string} baseDir
 * @returns {string[]}
 */
function localImports(code, lang, baseDir) {
  const isFile = (p) => {
    try {
      return fs.statSync(p).isFile();
    } catch {
      return false;
    }
  };
  const found = [];
  if (lang === "js") {
    const specRe = /(?:\bfrom\s+|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)(["'])(\.\.?\/[^"']*)\1/gm;
    for (const m of code.matchAll(specRe)) {
      const base = path.resolve(baseDir, m[2]);
      const swapped = base.replace(/\.(m|c)?jsx?$/, (_e, mc) => `.${mc ?? ""}ts`);
      const candidates = [
        base,
        swapped,
        `${swapped}x`,
        ...JS_MODULE_EXTENSIONS.map((ext) => base + ext),
        ...JS_MODULE_EXTENSIONS.map((ext) => path.join(base, `index${ext}`)),
      ];
      const hit = candidates.find(isFile);
      if (hit) found.push(hit);
    }
  } else if (lang === "python") {
    const modules = [];
    for (const m of code.matchAll(/^[ \t]*from[ \t]+(\.*)([\w.]*)[ \t]+import\b/gm)) modules.push([m[1].length, m[2]]);
    for (const m of code.matchAll(/^[ \t]*import[ \t]+([\w.]+(?:[ \t]*,[ \t]*[\w.]+)*)/gm)) {
      for (const name of m[1].split(",")) modules.push([0, name.trim()]);
    }
    for (const [dots, name] of modules) {
      const dir = path.resolve(baseDir, ...Array(Math.max(dots - 1, 0)).fill(".."));
      const base = path.join(dir, ...name.split(".").filter(Boolean));
      const hit = [`${base}.py`, path.join(base, "__init__.py")].find(isFile);
      if (hit) found.push(hit);
    }
  }
  return found;
}

/**
 * Detects a script's language from its shebang line.
 * @param {string} content
 * @returns {string | null}
 */
function shebangKind(content) {
  const m = content.match(/^#!\s*(\S+)(?:\s+(?:-\S+\s+)*(\S+))?/);
  if (!m) return null;
  let interpreter = path.posix.basename(m[1].replace(/\\/g, "/"));
  if (interpreter === "env" && m[2]) interpreter = path.posix.basename(m[2]);
  if (POSIX_SHELLS.has(interpreter)) return "bash";
  if (POWERSHELL_HOSTS.has(interpreter)) return "powershell";
  if (NODE_LIKE.has(interpreter)) return "js";
  if (PYTHON_RE.test(interpreter)) return "python";
  if (interpreter === "perl" || interpreter === "ruby" || interpreter === "php") return interpreter;
  return null;
}

/**
 * Drops comment lines (and PowerShell block comments) from a shell script; strips cmd's `@` echo prefix.
 * @param {string} content
 * @param {string} kind
 * @returns {string}
 */
function stripScriptComments(content, kind) {
  const text = kind === "powershell" ? content.replace(/<#[\s\S]*?#>/g, "") : content;
  const commentRe = kind === "cmd" ? /^\s*(?:::|rem\b)/i : /^\s*#/;
  return text
    .split(/\r?\n/)
    .filter((line) => !commentRe.test(line))
    .map((line) => (kind === "cmd" ? line.replace(/^\s*@/, "") : line))
    .join("\n");
}

/**
 * Returns the first positional argument, skipping options (and the values of `valueOptions`).
 * @param {string[]} args
 * @param {Set<string>} valueOptions
 * @returns {string | undefined}
 */
function firstPositional(args, valueOptions = new Set()) {
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--") return args[i + 1];
    if (valueOptions.has(args[i])) i += 1;
    else if (!args[i].startsWith("-") && !args[i].startsWith("+")) return args[i];
  }
  return undefined;
}

/**
 * Finds inline code (`node -e`, `python -c`, ...) and script files a command runs.
 * @param {string} lower Lowercased command name
 * @param {string} rawWord The command word as written
 * @param {string[]} args
 * @param {"bash" | "powershell"} dialect
 * @returns {{ inline: { code: string, lang: string }[], files: { file: string, kind: string | null }[] }}
 */
function interpreterTargets(lower, rawWord, args, dialect) {
  const out = { inline: [], files: [] };
  const inline = (code, lang) => code !== undefined && out.inline.push({ code: unquoteScript(code), lang });
  const file = (f, kind) => f !== undefined && out.files.push({ file: f, kind });

  if (NODE_LIKE.has(lower)) {
    let rest = args;
    if (lower === "deno") {
      if (rest[0] === "eval") {
        inline(scriptFromTokens(rest.slice(1).filter((t) => !t.startsWith("-"))), "js");
        return out;
      }
      if (rest[0] !== "run") return out;
      rest = rest.slice(1);
    } else if (lower === "bun") {
      if (rest[0] === "run") rest = rest.slice(1);
      else if (BUN_SUBCOMMANDS.has(rest[0])) return out;
    }
    for (let i = 0; i < rest.length; i += 1) {
      const tok = rest[i];
      const eq = tok.startsWith("--") ? tok.indexOf("=") : -1;
      const flag = eq === -1 ? tok : tok.slice(0, eq);
      if (NODE_EVAL_FLAGS.has(flag)) {
        inline(eq === -1 ? rest[i + 1] : tok.slice(eq + 1), "js");
        break;
      }
      if (tok === "--") {
        file(rest[i + 1], "js");
        break;
      }
      if (tok.startsWith("-")) {
        // Preloaded modules (`-r ./setup.cjs`, `--import=./register.mjs`) run before the script.
        const value = eq === -1 ? rest[i + 1] : tok.slice(eq + 1);
        if (NODE_PRELOAD_OPTIONS.has(flag) && value && /^\.{0,2}[\\/]|\.[cm]?[jt]s$/.test(unquoteScript(value))) {
          file(value, "js");
        }
        if (eq === -1 && NODE_VALUE_OPTIONS.has(tok)) i += 1;
        continue;
      }
      file(tok, "js");
      break;
    }
  } else if (PYTHON_RE.test(lower)) {
    for (let i = 0; i < args.length; i += 1) {
      const tok = args[i];
      if (tok === "-m") break;
      const code = tok.match(/^-[BdEhiIOqsSuvVx]*c(.*)$/s);
      if (code) {
        inline(code[1] || args[i + 1], "python");
        break;
      }
      if (tok === "-W" || tok === "-X") i += 1;
      else if (!tok.startsWith("-")) {
        file(tok, "python");
        break;
      }
    }
  } else if (lower === "perl" || lower === "ruby") {
    const evalFlag = lower === "perl" ? /^-[A-Za-z]*[eE]$/ : /^-[A-Za-z]*e$/;
    const idx = args.findIndex((t) => evalFlag.test(t));
    if (idx !== -1) inline(args[idx + 1], lower);
    else file(firstPositional(args, new Set(lower === "ruby" ? ["-r", "-I", "-C"] : ["-I", "-M"])), lower);
  } else if (lower === "php") {
    const idx = args.findIndex((t) => t === "-r" || t === "-f");
    if (idx !== -1 && args[idx] === "-r") inline(args[idx + 1], "php");
    else file(idx !== -1 ? args[idx + 1] : firstPositional(args, new Set(["-d", "-c"])), "php");
  } else if (POSIX_SHELLS.has(lower)) {
    if (!args.some((t) => /^-[a-zA-Z]*[cs][a-zA-Z]*$/.test(t))) {
      file(firstPositional(args, new Set(["-o", "-O", "+O", "+o", "--rcfile", "--init-file"])), "bash");
    }
  } else if (POWERSHELL_HOSTS.has(lower)) {
    const { file: psFile } = powershellInvocation(args);
    if (psFile) file(psFile, "powershell");
  } else if (lower === "source" || lower === ".") {
    file(args[0], dialect);
  } else if (/[\\/]/.test(rawWord) || SCRIPT_EXTENSIONS.has(path.extname(unquoteScript(rawWord)).toLowerCase())) {
    // Direct execution (`./deploy.sh`, `.\build.ps1`, `x.bat`): only files with a known extension or shebang.
    file(rawWord, null);
  }
  return out;
}

/**
 * Returns the end of the first word of a segment when it is only known at runtime
 * (`$cmd`, `${tool}`, `$(echo git)`, `` `which git` ``, `%GIT%`), plus the rest of the segment.
 * @param {string} segment
 * @returns {string | null} The rest of the segment after that word, or null when the command word is literal
 */
function unresolvedCommandRest(segment) {
  let depth = 0;
  let quote = null;
  let i = 0;
  for (; i < segment.length; i += 1) {
    const ch = segment[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'" || (ch === "`" && depth === 0 && i === 0)) {
      quote = ch;
    } else if (ch === "(" || ch === "{") depth += 1;
    else if (ch === ")" || ch === "}") depth -= 1;
    else if (/\s/.test(ch) && depth <= 0) break;
  }
  const word = segment.slice(0, i);
  if (!/[$`]|%\w+%/.test(word)) return null;
  const rest = segment.slice(i).trim();
  return rest || null;
}

/**
 * Records simple variable assignments so later `$name` references can be expanded.
 * Returns null for a pure Bash assignment, the command to run for PowerShell `$x = <command>`,
 * or the segment unchanged.
 * @param {string} segment
 * @param {"bash" | "powershell"} dialect
 * @param {Map<string, string>} vars
 * @returns {string | null}
 */
function recordAssignments(segment, dialect, vars) {
  const words = (text) => tokenizeShell(substituteVariables(text, vars, dialect)).map(unquoteScript).join(" ");
  if (dialect === "powershell") {
    // Aliases: `Set-Alias g git`, `sal -Name g -Value git`, `New-Alias g git`
    const alias = segment.match(/^(?:set-alias|sal|new-alias|nal)\s+(?:-Name\s+)?(\S+)\s+(?:-Value\s+)?(\S+)/i);
    if (alias) {
      vars.set(`alias:${unquoteScript(alias[1]).toLowerCase()}`, unquoteScript(alias[2]));
      return null;
    }
    const m = segment.match(/^\$((?:env:)?[A-Za-z_]\w*)\s*=(?!=)\s*([\s\S]+)$/i);
    if (!m) return segment;
    const value = m[2].trim();
    // Arrays: `$a = 'reset','--hard'` / `$a = @('reset', '--hard')` (splatted by `git $a` or `git @a`)
    const ITEM = String.raw`(?:'[^']*'|"[^"]*"|[\w.:\\/-]+)`;
    if (new RegExp(String.raw`^(?:@\(\s*${ITEM}(?:\s*,\s*${ITEM})*\s*\)|${ITEM}(?:\s*,\s*${ITEM})+)$`).test(value)) {
      vars.set(m[1].toLowerCase(), splitArgumentList(substituteVariables(value, vars, dialect)).join(" "));
      return null;
    }
    const tokens = tokenizeShell(value);
    if (tokens.length === 1 && /^(?:["'$]|[\w.:\\/-]+$)/.test(value)) {
      vars.set(m[1].toLowerCase(), unquoteScript(substituteVariables(value, vars, dialect)));
      return null;
    }
    return value;
  }
  // `set -- git reset --hard` sets the positional parameters that `"$@"` / `$*` expand to.
  const positional = segment.match(/^set\s+--\s+([\s\S]+)$/);
  if (positional) {
    const value = words(positional[1]);
    vars.set("@", value);
    vars.set("*", value);
    return null;
  }
  // `for m in --soft --hard; do git reset $m; done`: the loop variable takes every listed value.
  const loop = segment.match(/^for\s+([A-Za-z_]\w*)\s+in\s+([\s\S]*)$/);
  if (loop) {
    vars.set(loop[1], words(loop[2]));
    return null;
  }
  // `alias g=git` / `alias g='git reset'`
  const alias = segment.match(/^alias\s+([\w.-]+)=([\s\S]+)$/);
  if (alias) {
    vars.set(`alias:${alias[1]}`, unquoteScript(alias[2].trim()));
    return null;
  }
  const body = segment.replace(/^(?:export|declare|typeset|local|readonly)\s+(?:-\w+\s+)*/, "");
  // Arrays: `cmd=(git reset --hard)`, `args+=(--hard)`
  const array = body.match(/^([A-Za-z_]\w*)(\+?)=\(([\s\S]*)\)$/);
  if (array) {
    const items = words(array[3]);
    vars.set(array[1], array[2] && vars.has(array[1]) ? `${vars.get(array[1])} ${items}` : items);
    return null;
  }
  if (!/^[A-Za-z_]\w*=/.test(body) || stripLeadingEnvAssignments(`${body} `)) return segment;
  for (const tok of tokenizeShell(body)) {
    const m = tok.match(/^([A-Za-z_]\w*)=([\s\S]*)$/);
    if (m) vars.set(m[1], unquoteScript(substituteVariables(m[2], vars, dialect)));
  }
  return null;
}

/**
 * Replaces a leading alias (`alias g=git`, `Set-Alias g git`) with what it stands for.
 * @param {string} segment
 * @param {Map<string, string>} vars
 * @param {"bash" | "powershell"} dialect
 * @returns {string}
 */
function expandAlias(segment, vars, dialect) {
  const first = segment.match(/^\S+/)?.[0];
  if (!first) return segment;
  const key = `alias:${dialect === "powershell" ? first.toLowerCase() : first}`;
  return vars.has(key) ? `${vars.get(key)}${segment.slice(first.length)}` : segment;
}

/**
 * Expands known variables (`$name`, `${name}`, PowerShell `$env:NAME`) outside single quotes.
 * @param {string} text
 * @param {Map<string, string>} vars
 * @param {"bash" | "powershell"} dialect
 * @returns {string}
 */
function substituteVariables(text, vars, dialect) {
  if (vars.size === 0 || !/[$@]/.test(text)) return text;
  // Bash `${arr[@]}` / `${arr[0]}` expand to the recorded array (all items, an over-approximation);
  // PowerShell `@name` splats an array variable into arguments.
  const nameRe =
    dialect === "powershell"
      ? /^[$@](?:\{([^}]+)\}|((?:env:)?[A-Za-z_]\w*))/i
      : /^\$(?:\{([A-Za-z_]\w*|[@*])(?:\[[^\]]*\])?\}|([A-Za-z_]\w*|[@*]))/;
  const escapeChar = dialect === "bash" ? "\\" : "`";
  let out = "";
  let single = false;
  let double = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (single) {
      out += ch;
      if (ch === "'") single = false;
      continue;
    }
    if (ch === escapeChar) {
      out += ch + (text[i + 1] ?? "");
      i += 1;
      continue;
    }
    if (ch === "'" && !double) single = true;
    else if (ch === '"') double = !double;
    else if (
      ch === "$" ||
      (ch === "@" && dialect === "powershell" && !double && (i === 0 || /\s/.test(text[i - 1])) && /^@[A-Za-z_]/.test(text.slice(i, i + 2)))
    ) {
      const m = text.slice(i).match(nameRe);
      const key = m ? (m[1] ?? m[2]) : null;
      const lookup = key && (dialect === "powershell" ? key.toLowerCase() : key);
      if (lookup && vars.has(lookup)) {
        const end = i + m[0].length;
        if ((lookup === "@" || m[0].includes("[@]")) && double && text[i - 1] === '"' && text[end] === '"') {
          // `"$@"` / `"${arr[@]}"` expand to separate words, not one quoted string.
          out = out.slice(0, -1) + vars.get(lookup);
          double = false;
          i = end;
          continue;
        }
        out += vars.get(lookup);
        i = end - 1;
        continue;
      }
    }
    out += ch;
  }
  return out;
}

/**
 * Expands a shell command into every command segment it would run, including wrapped,
 * nested-interpreter, substituted, variable-built, and scripted commands. Inline interpreter code
 * and script files that run commands are inspected too; findings that are not shell segments
 * (e.g. inline code reading `.env`) are returned as `reasons`.
 * @param {string} command
 * @param {"bash" | "powershell"} dialect
 * @param {{ cwd?: string }} [options]
 * @returns {{ segments: string[], reasons: string[], tooDeep: boolean }}
 */
export function expandShellCommand(command, dialect = "bash", options = {}) {
  const result = { segments: [], reasons: [], tooDeep: false };
  const seenFiles = new Set();
  const writtenScripts = new Map();
  const packageScripts = new Map();

  const readPackageJson = (dir) => {
    if (!packageScripts.has(dir)) {
      let parsed = null;
      try {
        parsed = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
      } catch {
        // No readable package.json: nothing to inspect.
      }
      packageScripts.set(dir, parsed && typeof parsed === "object" ? parsed : {});
    }
    return packageScripts.get(dir);
  };
  const readPackageScripts = (dir) => {
    const { scripts } = readPackageJson(dir);
    return scripts && typeof scripts === "object" ? scripts : {};
  };

  /** Lists the workspace package directories of a monorepo root (`workspaces`, `pnpm-workspace.yaml`). */
  const workspaceDirs = (root) => {
    const manifest = readPackageJson(root);
    const patterns = [];
    const declared = Array.isArray(manifest.workspaces) ? manifest.workspaces : manifest.workspaces?.packages;
    if (Array.isArray(declared)) patterns.push(...declared.filter((p) => typeof p === "string"));
    try {
      const yaml = fs.readFileSync(path.join(root, "pnpm-workspace.yaml"), "utf8");
      const block = yaml.match(/^packages:\s*\n((?:[ \t]*-.*\n?|[ \t]*#.*\n?|\s*\n)*)/m)?.[1] ?? "";
      for (const m of block.matchAll(/^[ \t]*-[ \t]*["']?([^"'\n#]+?)["']?[ \t]*$/gm)) patterns.push(m[1]);
    } catch {
      // Not a pnpm workspace.
    }
    const dirs = new Set();
    for (const pattern of patterns) {
      if (pattern.startsWith("!")) continue;
      const wildcard = pattern.match(/^(.*?)\/\*{1,2}$/);
      const base = path.resolve(root, wildcard ? wildcard[1] : pattern);
      const candidates = [];
      if (wildcard) {
        try {
          for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
            if (entry.isDirectory()) candidates.push(path.join(base, entry.name));
          }
        } catch {
          // Missing workspace folder.
        }
      } else candidates.push(base);
      for (const dir of candidates) {
        if (dirs.size < MAX_FOLLOWED_FILES && fs.existsSync(path.join(dir, "package.json"))) dirs.add(dir);
      }
    }
    return [...dirs];
  };

  /**
   * Works out which package.json scripts a package-manager command runs, and in which packages:
   * `npm run x`, `npm test`, `pnpm x`, `yarn workspace a x`, `npm run x -ws`, `pnpm -r x`, `--filter`,
   * `--prefix`/`-C`/`--dir`/`--cwd`, and lifecycle scripts of `install`/`ci`/`add`/`pack`/`version`.
   */
  const packageScriptTargets = (runner, args, cwd) => {
    const valueOptions = runner === "pnpm" ? PNPM_VALUE_OPTIONS : PACKAGE_VALUE_OPTIONS;
    let positional = [];
    let base = cwd;
    let workspaces = false;
    for (let i = 0; i < args.length; i += 1) {
      const tok = args[i];
      if (tok === "--") break;
      const eq = tok.startsWith("--") ? tok.indexOf("=") : -1;
      const flag = eq === -1 ? tok : tok.slice(0, eq);
      if (!tok.startsWith("-")) {
        positional.push(tok);
        continue;
      }
      const value = eq === -1 && valueOptions.has(flag) ? args[(i += 1)] : tok.slice(eq + 1);
      if (PACKAGE_DIR_OPTIONS.has(flag) && value) base = path.resolve(cwd, toNativePath(unquoteScript(value)));
      if (PACKAGE_WORKSPACE_OPTIONS.has(flag) || (runner !== "pnpm" && flag === "-w")) {
        workspaces = true;
      }
    }
    if (runner === "yarn" && positional[0] === "workspace") {
      workspaces = true;
      positional = positional.slice(2);
    } else if (runner === "yarn" && positional[0] === "workspaces") {
      workspaces = true;
      positional = positional.slice(positional[1] === "foreach" ? 2 : 1);
    }

    const sub = positional[0];
    let keys = [];
    if (["run", "run-script", "rum", "urn"].includes(sub)) {
      if (positional[1]) keys = [`pre${positional[1]}`, positional[1], `post${positional[1]}`];
    } else if (sub === undefined ? runner === "yarn" : PACKAGE_INSTALL_COMMANDS.has(sub)) {
      keys = INSTALL_LIFECYCLE;
    } else if (sub === "pack") keys = ["prepack", "prepare", "postpack"];
    else if (sub === "version") keys = ["preversion", "version", "postversion"];
    else if (PACKAGE_LIFECYCLE_ALIASES.has(sub) && !(runner === "bun" && sub === "test")) {
      const name = PACKAGE_LIFECYCLE_ALIASES.get(sub);
      keys = [`pre${name}`, name, `post${name}`];
    } else if (runner !== "npm" && sub) keys = [`pre${sub}`, sub, `post${sub}`];

    // A workspace selector may name any package, so every workspace package is checked (plus the root).
    const dirs = workspaces ? [base, ...workspaceDirs(base)] : [base];
    return { dirs, keys };
  };

  const inspectCode = (rawCode, lang, inline, depth, scope, filePath = null) => {
    // Script files: whole-line comments are not code (`// execSync("git reset --hard")`).
    const code = inline
      ? rawCode
      : rawCode
          .split(/\r?\n/)
          .filter((line) => !/^\s*(?:\/\/|\/\*|\*|#)/.test(line))
          .join("\n");
    const spans = inline ? [] : literalSpans(code);
    const runCommand = (cmd) => {
      if (cmd && cmd.trim()) visit(cmd, depth + 1, "bash", { cwd: scope.cwd, vars: new Map() });
    };
    // Local modules the code imports run too; they are followed at the same depth (bounded by a file budget),
    // so a deep import graph is not mistaken for over-nesting.
    if (lang === "js" || lang === "python") {
      for (const imported of localImports(code, lang, filePath ? path.dirname(filePath) : scope.cwd)) {
        if (seenFiles.has(imported) || seenFiles.size >= MAX_FOLLOWED_FILES) continue;
        seenFiles.add(imported);
        const content = readScriptFile(imported);
        if (content !== null) inspectCode(content, lang, false, depth, scope, imported);
      }
    }
    const resolve = constantResolver(code, lang);
    for (const literals of callArgumentLiterals(code, SPAWN_CALL_NAMES, false, spans, resolve)) {
      for (const literal of literals) runCommand(literal);
      if (literals.length > 1) runCommand(literals.join(" "));
    }
    if (lang === "js") {
      // zx / Bun shell tagged templates: $`git reset --hard`
      for (const m of code.matchAll(/\$`((?:\\.|[^`\\])*)`/g)) {
        if (!spans.some(([start, end]) => m.index > start && m.index < end)) runCommand(m[1]);
      }
    } else if (lang !== "python") {
      // Perl/Ruby/PHP backticks, `qx(...)`, and `%x(...)` run shell commands.
      for (const m of code.matchAll(/`([^`]*)`|\bqx\s*[({/]([^)}/]*)[)}/]|%x[({[]([^)}\]]*)[)}\]]/g)) {
        runCommand(m[1] ?? m[2] ?? m[3]);
      }
    }
    const where = inline ? `inline ${lang} code` : `${lang} script`;
    if (inline) {
      const literals = stringLiterals(code).map((l) => l.value);
      if (SPAWN_HINT_RE.test(code)) for (const literal of literals) runCommand(literal);
      const envFile = literals.find((l) => isBlockedEnvPath(l));
      if (envFile) {
        result.reasons.push(
          `[security.md] Blocked ${where} that references real environment file \`${envFile}\`. Inspect \`.env.example\` instead so secrets are not exposed.`,
        );
      }
      const lockfile = WRITE_HINT_RE.test(code) ? literals.find((l) => isLockfilePath(l)) : undefined;
      if (lockfile) {
        result.reasons.push(
          `[core-workflow.md] Blocked ${where} that writes lockfile \`${lockfile}\`. Update dependencies through your package manager instead of hand-editing lockfiles.`,
        );
      }
    }
    for (const literals of callArgumentLiterals(code, DELETE_CALL_NAMES, inline, spans, resolve)) {
      const target = literals.find((l) => CRITICAL_DELETE_TARGETS.has(normalizeDeleteTarget(l)));
      if (target) {
        result.reasons.push(
          `[core-workflow.md] Blocked ${where} that deletes \`${target}\`: deleting root or core repository directories requires explicit user approval.`,
        );
      }
    }
  };

  const inspectScript = (content, kind, depth, scope, filePath = null) => {
    if (kind === "bash" || kind === "cmd" || kind === "powershell") {
      const lang = kind === "powershell" ? "powershell" : "bash";
      visit(stripScriptComments(content, kind), depth, lang, { cwd: scope.cwd, vars: new Map() });
    } else {
      if (depth > MAX_SHELL_NESTING) {
        result.tooDeep = true;
        return;
      }
      inspectCode(content, kind, false, depth, scope, filePath);
    }
  };

  /** Reads a script from the pending writes of this command or from disk; null when unreadable or binary. */
  const readScriptFile = (abs) => {
    let content = writtenScripts.get(abs);
    if (content === undefined) {
      try {
        const stat = fs.statSync(abs);
        if (!stat.isFile() || stat.size > MAX_SCRIPT_BYTES) return null;
        content = fs.readFileSync(abs, "utf8");
      } catch {
        return null;
      }
    }
    return content.includes("\0") ? null : content;
  };

  const resolveScriptPath = (rawPath, scope) => {
    const target = unquoteScript(rawPath ?? "");
    if (!target || /[$`%*?]/.test(target) || isBlockedEnvPath(target)) return null;
    return path.resolve(scope.cwd, toNativePath(target));
  };

  /** Records a script written earlier in the same command (heredoc, `echo > x.sh`) so running it is inspected. */
  const recordWrittenScript = (rawPath, content, scope) => {
    const abs = resolveScriptPath(rawPath, scope);
    if (abs && SCRIPT_EXTENSIONS.has(path.extname(abs).toLowerCase())) writtenScripts.set(abs, content);
  };

  const visitFile = (rawPath, hintKind, depth, scope) => {
    const abs = resolveScriptPath(rawPath, scope);
    if (!abs || seenFiles.has(abs) || seenFiles.size >= MAX_FOLLOWED_FILES) return;
    seenFiles.add(abs);
    const content = readScriptFile(abs);
    if (content === null) return;
    const kind = SCRIPT_EXTENSIONS.get(path.extname(abs).toLowerCase()) ?? shebangKind(content) ?? hintKind;
    if (kind) inspectScript(content, kind, depth + 1, scope, abs);
  };

  /** Follows what a normalized segment runs beyond itself: cd, package scripts, interpreters, script files. */
  const followSegment = (segment, rawSegment, commandWord, depth, dialectHere, scope) => {
    const tokens = tokenizeShell(segment);
    if (tokens.length === 0) return;
    // The command word as written (`./deploy.sh`), since the segment keeps only its basename.
    const rawWord = commandWord || tokens[0];
    const lower = commandBasename(rawWord).toLowerCase();
    const args = tokens.slice(1);

    if (CD_COMMANDS.has(lower)) {
      const dir = firstPositional(args, new Set(["-Path", "-LiteralPath"]));
      if (dir && dir !== "-" && !/[$`%~]/.test(dir)) scope.cwd = path.resolve(scope.cwd, toNativePath(unquoteScript(dir)));
      return;
    }

    if (PACKAGE_RUNNERS.has(lower)) {
      const { dirs, keys } = packageScriptTargets(lower, args, scope.cwd);
      for (const dir of dirs) {
        const scripts = readPackageScripts(dir);
        for (const key of keys) {
          if (typeof scripts[key] === "string") visit(scripts[key], depth + 1, "bash", { cwd: dir, vars: new Map() });
        }
      }
    }

    const targets = interpreterTargets(lower, rawWord, args, dialectHere);
    for (const { code, lang } of targets.inline) {
      if (depth + 1 > MAX_SHELL_NESTING) result.tooDeep = true;
      else inspectCode(code, lang, true, depth + 1, scope);
    }
    for (const { file, kind } of targets.files) visitFile(file, kind, depth, scope);

    // PowerShell `[System.Diagnostics.Process]::Start("git", "reset --hard")`
    if (dialectHere === "powershell" && /\bProcess\]::Start\s*\(/i.test(rawSegment)) {
      for (const literals of callArgumentLiterals(rawSegment, "Start", false)) {
        if (literals.length) visit(literals.join(" "), depth + 1, dialectHere, scope);
      }
    }

    recordScriptWrites(tokens, lower, dialectHere, scope);
  };

  /**
   * Records scripts written in this command so running them later in the same command is inspected:
   * `echo ... > x.sh`, PowerShell `'...' > x.ps1`, `Set-Content`/`Add-Content`, and piped
   * `... | tee x.sh` / `Out-File x.ps1` / `Set-Content x.ps1`, plus copies onto a script path.
   */
  const recordScriptWrites = (tokens, lower, dialectHere, scope) => {
    const redirect = tokens.findIndex((t) => /^\d?>>?/.test(t));
    const redirectTarget = redirect === -1 ? undefined : tokens[redirect].replace(/^\d?>>?/, "") || tokens[redirect + 1];
    const before = redirect === -1 ? tokens : tokens.slice(0, redirect);
    const bareString = dialectHere === "powershell" && /^["']/.test(tokens[0]);
    const pipedIn = scope.lastOutput;
    scope.lastOutput = undefined;

    if (bareString || ["echo", "printf", "write-output", "write"].includes(lower)) {
      const words = (bareString ? before : before.slice(1)).filter((t) => !/^-[a-zA-Z]+$/.test(t)).map(unquoteScript);
      const output = lower === "printf" ? words.join(" ").replace(/\\n/g, "\n") : words.join(" ");
      if (redirectTarget) recordWrittenScript(redirectTarget, output, scope);
      else scope.lastOutput = output;
      return;
    }
    if (redirectTarget && pipedIn !== undefined) recordWrittenScript(redirectTarget, pipedIn, scope);

    const args = before.slice(1);
    const named = (names) => {
      const idx = args.findIndex((t) => names.includes(t.toLowerCase()));
      return idx === -1 ? undefined : args[idx + 1];
    };
    const positional = args.filter((t, i) => !t.startsWith("-") && !WRITE_VALUE_PARAMS.has(args[i - 1]?.toLowerCase()));
    if (["set-content", "sc", "add-content", "ac"].includes(lower)) {
      const target = named(["-path", "-literalpath"]) ?? positional.shift();
      const valueToken = named(["-value"]) ?? positional[0];
      const value = valueToken !== undefined ? splitArgumentList(valueToken).join("\n") : pipedIn;
      if (target && value !== undefined) recordWrittenScript(target, value, scope);
    } else if (["out-file", "tee-object", "tee"].includes(lower)) {
      const target = named(["-filepath", "-path", "-literalpath"]) ?? positional[0];
      if (target && pipedIn !== undefined) recordWrittenScript(target, pipedIn, scope);
    } else if (["cp", "copy", "copy-item", "cpi", "mv", "move", "move-item", "mi"].includes(lower)) {
      const from = named(["-path", "-literalpath"]) ?? positional[0];
      const to = named(["-destination"]) ?? (positional.length >= 2 ? positional[positional.length - 1] : undefined);
      const source = from && to ? resolveScriptPath(from, scope) : null;
      const content = source ? readScriptFile(source) : null;
      if (content !== null) recordWrittenScript(to, content, scope);
    }
  };

  const visitSegment = (rawSegment, depth, dialectHere, scope) => {
    const assigned = recordAssignments(rawSegment.trim(), dialectHere, scope.vars);
    if (assigned === null) return;
    const substituted = expandAlias(substituteVariables(assigned, scope.vars, dialectHere), scope.vars, dialectHere);
    const { segment, nested, commandWord } = unwrapShellSegment(normalizeSegment(substituted, dialectHere));
    if (segment) result.segments.push(segment);
    const rest = unresolvedCommandRest(segment);
    if (rest) for (const name of UNRESOLVED_COMMAND_STANDINS) result.segments.push(`${name} ${rest}`);
    for (const inner of nested) visit(inner, depth + 1, dialectHere, scope);
    followSegment(segment, substituted, commandWord, depth, dialectHere, scope);
  };

  const visit = (script, depth, dialectHere, scope) => {
    if (depth > MAX_SHELL_NESTING) {
      result.tooDeep = true;
      return;
    }
    const { text: rawText, bodies } =
      dialectHere === "bash" ? separateHeredocs(script) : { text: script, bodies: [] };
    // Line continuations (`\` in Bash, a trailing backtick in PowerShell) join one command across lines.
    const text = rawText.replace(dialectHere === "bash" ? /\\\r?\n/g : /`\r?\n/g, " ");
    for (const { body, interpreter, quoted, target } of bodies) {
      if (interpreter) {
        visit(body, depth + 1, dialectHere, scope);
        continue;
      }
      if (!quoted) {
        for (const inner of extractEmbeddedCommands(body, dialectHere)) visit(inner, depth + 1, dialectHere, scope);
      }
      if (target) recordWrittenScript(target, body, scope);
    }
    // Pre-scan assignments, loop variables, and aliases so script blocks and substitutions
    // (checked before the top-level segments) already see them.
    for (const rawSegment of splitShellSegments(text)) {
      const unwrappedStart = rawSegment.trim().replace(/^(?:\{\s+|\(\s*|do\s+|then\s+)+/, "");
      recordAssignments(unwrappedStart, dialectHere, scope.vars);
    }
    if (dialectHere === "powershell") {
      for (const m of text.matchAll(/\bforeach\s*\(\s*\$([A-Za-z_]\w*)\s+in\s+([^)]*)\)/gi)) {
        const list = substituteVariables(m[2].trim(), scope.vars, dialectHere);
        scope.vars.set(m[1].toLowerCase(), splitArgumentList(list).join(" "));
      }
    }
    for (const inner of extractEmbeddedCommands(text, dialectHere)) {
      visit(inner, depth + 1, dialectHere, scope);
    }
    for (const rawSegment of splitShellSegments(text)) {
      visitSegment(rawSegment, depth, dialectHere, scope);
    }
  };

  visit(command, 0, dialect, { cwd: options.cwd ?? process.cwd(), vars: new Map() });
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

/** Git subcommands where every argument may be a destructive flag, and those where only the first one can be. */
const RUNTIME_ARG_ANY = new Set(["reset", "clean", "restore", "gc", "prune", "commit"]);
const RUNTIME_ARG_FIRST = new Set(["stash", "reflog"]);
/** Options whose value is free text (a message, author, file), not a flag. */
const GIT_TEXT_VALUE_OPTIONS = new Set(["-m", "--message", "-F", "--file", "-C", "-c", "--author", "--date", "--reuse-message", "--reedit-message", "--fixup", "--squash", "--pathspec-from-file"]);

/**
 * Returns a plain variable reference (`$MODE`, `${MODE}`) passed where it could be a destructive flag.
 * @param {string} subcommand
 * @param {string[]} rest
 * @returns {string | null}
 */
function runtimeOnlyGitArgument(subcommand, rest) {
  const isVar = (t) => /^\$\{?(?:env:)?[A-Za-z_]\w*\}?$/i.test(t) && !/^\$(?:true|false|null)$/i.test(t);
  if (RUNTIME_ARG_FIRST.has(subcommand)) return rest[0] && isVar(rest[0]) ? rest[0] : null;
  if (!RUNTIME_ARG_ANY.has(subcommand)) return null;
  for (let i = 0; i < rest.length; i += 1) {
    const t = rest[i];
    if (t === "--") return null;
    if (GIT_TEXT_VALUE_OPTIONS.has(t) || /^-[a-zA-Z]*m$/.test(t)) {
      i += 1;
      continue;
    }
    if (isVar(t)) return t;
  }
  return null;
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

  // A flag held in a variable the guard cannot resolve (`git reset $MODE`, `read m; git clean $m`) could be
  // `--hard` / `-f` / `--no-verify`. Only for subcommands where a variable argument is not a normal branch or path.
  const runtimeArg = runtimeOnlyGitArgument(subcommand, rest);
  if (runtimeArg) {
    reasons.push(
      `[core-workflow.md] Blocked \`git ${subcommand}\` with an argument only known at runtime (\`${runtimeArg}\`): it could be a destructive flag. Spell out the arguments so they can be checked.`,
    );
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
    rest.some((t) => t === "--force" || hasShortFlag(t, "D") || hasShortFlag(t, "f") || hasShortFlag(t, "M") || hasShortFlag(t, "C"))
  ) {
    reasons.push(
      "[core-workflow.md] Blocked `git branch -D` / `-f` / `-M` / `-C`: force-deleting, force-moving, or overwriting a branch requires explicit user approval (use `-d` only when requested).",
    );
  }

  if (
    (subcommand === "checkout" && rest.some((t) => hasShortFlag(t, "B"))) ||
    (subcommand === "switch" && rest.some((t) => t === "--force-create" || hasShortFlag(t, "C")))
  ) {
    reasons.push(
      "[core-workflow.md] Blocked `git checkout -B` / `git switch -C`: force-resetting an existing branch requires explicit user approval.",
    );
  }

  if (
    (subcommand === "reflog" && ["expire", "delete"].includes(rest[0]?.toLowerCase())) ||
    (subcommand === "gc" && rest.some((t) => /^--prune=(?:now|all)$/i.test(t))) ||
    (subcommand === "prune" && !rest.some((t) => t === "--dry-run" || hasShortFlag(t, "n")))
  ) {
    reasons.push(
      "[core-workflow.md] Blocked `git reflog expire`/`delete`, `git gc --prune=now`, or `git prune`: destroying the reflog or unreachable objects removes the way to recover lost work and requires explicit user approval.",
    );
  }

  if (subcommand === "update-ref" && rest.some((t) => t === "--delete" || hasShortFlag(t, "d"))) {
    reasons.push("[core-workflow.md] Blocked `git update-ref -d`: deleting refs requires explicit user approval.");
  }

  if (subcommand === "filter-branch" || subcommand === "filter-repo") {
    reasons.push(
      `[core-workflow.md] Blocked \`git ${subcommand}\`: rewriting repository history requires explicit user approval.`,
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

  // 4. Block `find <critical path> -delete` without a narrowing test (`-name`, `-path`, `-mtime`, ...)
  const tokens = tokenizeShell(segment);
  if (commandBasename(tokens[0] ?? "").toLowerCase() === "find") {
    const { roots, filtered, deletes } = parseFind(tokens.slice(1));
    const dangerous = deletes && !filtered && roots.find((r) => CRITICAL_DELETE_TARGETS.has(normalizeDeleteTarget(r)));
    if (dangerous) {
      reasons.push(
        `[core-workflow.md] Blocked \`find ${dangerous} -delete\`: deleting everything under root or core repository directories requires explicit user approval.`,
      );
    }
  }

  return reasons;
}

/**
 * Evaluates a Claude Code PreToolUse payload.
 * @param {Record<string, any>} payload
 * @returns {{ blocked: boolean, reasons: string[] }}
 */
const MAX_MESSAGE_FILE_BYTES = 256 * 1024;
const POWERSHELL_HERE_STRING_RE = /@(['"])\r?\n([\s\S]*?)\r?\n\1@/g;

/**
 * Reads a message file named by `-F`/`--file`/`--body-file`; `-` (stdin) is covered by heredoc bodies.
 * @param {string | undefined} target
 * @param {string} cwd
 * @returns {string | null}
 */
function readMessageFile(target, cwd) {
  if (!target || target === "-") return null;
  try {
    const abs = path.resolve(cwd, unquoteScript(target));
    const stat = fs.statSync(abs);
    return stat.isFile() && stat.size <= MAX_MESSAGE_FILE_BYTES ? fs.readFileSync(abs, "utf8") : null;
  } catch {
    return null;
  }
}

/**
 * Collects the prose of `git commit` messages and `gh pr create`/`gh pr edit` titles and bodies:
 * `-m`/`--message` (including `-am`), `--title`/`--body`, message files (`-F msg.txt`, `--body-file x.md`),
 * data heredocs (`-F - <<'EOF'`, `-m "$(cat <<'EOF' ...)"`), and PowerShell here-strings.
 * Messages assembled from variables at runtime are not resolved.
 * @param {string} command
 * @param {string} cwd
 * @returns {{ label: string, text: string }[]}
 */
export function extractMessageTexts(command, cwd) {
  if (!/\bgit\b[\s\S]*\bcommit\b|\bgh\b[\s\S]*\bpr\s+(?:create|edit)\b/.test(command)) return [];
  const isPr = /\bgh\b[\s\S]*\bpr\s+(?:create|edit)\b/.test(command);
  const blockLabel = isPr ? "PR body" : "commit message";
  const texts = [];

  // Here-strings first, so their bodies are not tokenized a second time as an `-m` value.
  const withoutHereStrings = command.replace(POWERSHELL_HERE_STRING_RE, (_m, _q, body) => {
    texts.push({ label: blockLabel, text: body });
    return "''";
  });
  const { text, bodies } = separateHeredocs(withoutHereStrings);
  for (const b of bodies) {
    // A body written to a file (`cat > notes.md <<EOF`) or fed to a shell is not the message.
    if (!b.interpreter && !b.target) texts.push({ label: blockLabel, text: b.body });
  }

  for (const segment of splitShellSegments(text)) {
    const tokens = tokenizeShell(segment);
    const gitIdx = tokens.findIndex((t) => commandBasename(t).toLowerCase() === "git");
    const ghIdx = tokens.findIndex((t) => commandBasename(t).toLowerCase() === "gh");
    let start = -1;
    let valueOptions;
    if (gitIdx !== -1) {
      let i = gitIdx + 1;
      while (i < tokens.length && tokens[i].startsWith("-")) i += tokens[i] === "-C" || tokens[i] === "-c" ? 2 : 1;
      if (tokens[i] === "commit") {
        start = i + 1;
        valueOptions = { message: ["-m", "--message"], file: ["-F", "--file"], prefix: "commit message" };
      }
    } else if (ghIdx !== -1 && tokens[ghIdx + 1] === "pr" && /^(?:create|edit)$/.test(tokens[ghIdx + 2] ?? "")) {
      start = ghIdx + 3;
      valueOptions = { message: ["-t", "--title", "-b", "--body"], file: ["-F", "--body-file"], prefix: "PR" };
    }
    if (start === -1) continue;

    for (let i = start; i < tokens.length; i += 1) {
      const tok = tokens[i];
      const [flag, inline] = tok.startsWith("--") && tok.includes("=") ? [tok.slice(0, tok.indexOf("=")), tok.slice(tok.indexOf("=") + 1)] : [tok, undefined];
      // `git commit -am "msg"`: combined short flags ending in `m` take the message next.
      const isCombinedMessage = valueOptions.prefix === "commit message" && /^-[a-zA-Z]+m$/.test(flag);
      const label = valueOptions.prefix === "PR" ? (/^(?:-t|--title)$/.test(flag) ? "PR title" : "PR body") : "commit message";
      if (valueOptions.message.includes(flag) || isCombinedMessage) {
        const value = inline ?? tokens[i + 1];
        if (inline === undefined) i += 1;
        if (value && !value.startsWith("$(") && !value.startsWith('"$(')) texts.push({ label, text: unquoteScript(value) });
      } else if (valueOptions.file.includes(flag)) {
        const value = inline ?? tokens[i + 1];
        if (inline === undefined) i += 1;
        const fileText = readMessageFile(value, cwd);
        if (fileText !== null) texts.push({ label, text: fileText });
      } else if (valueOptions.prefix === "commit message" && /^-m./.test(tok)) {
        texts.push({ label, text: unquoteScript(tok.slice(2)) });
      }
    }
  }
  return texts.filter((t) => t.text.trim());
}

export function evaluatePreTool(payload, options = {}) {
  if (!payload || typeof payload !== "object") {
    return { blocked: false, reasons: [], warnings: [] };
  }

  const env = options.env ?? process.env;
  const toolName = payload.tool_name ?? payload.toolName ?? "";
  const toolInput = payload.tool_input ?? payload.toolInput ?? {};
  const reasons = [];
  const warnings = [];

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
    const cwd = options.cwd ?? (typeof payload.cwd === "string" && payload.cwd ? payload.cwd : process.cwd());
    const expanded = expandShellCommand(command, toolName === "PowerShell" ? "powershell" : "bash", { cwd });
    if (expanded.tooDeep) {
      reasons.push(
        `[core-workflow.md] Blocked shell command nested more than ${MAX_SHELL_NESTING} levels deep (\`-c\`/\`eval\`/substitution/scripts); run the inner command directly so it can be checked.`,
      );
    }
    reasons.push(...expanded.reasons);
    for (const segment of expanded.segments) {
      reasons.push(...checkGitSegment(segment));
      reasons.push(...checkEnvReadSegment(segment));
      reasons.push(...checkShellWriteSegment(segment));
      reasons.push(...checkDangerousShellSegment(segment));
    }

    // Commit and PR text (prose-writing.md): Tier 1 phrases block the command, Tier 2 words warn.
    if (env.GUARDRAIL_SKIP_PROSE !== "1") {
      for (const { label, text } of extractMessageTexts(command, cwd)) {
        const findings = findProseIssues(text);
        reasons.push(...describeProseIssues(label, findings.filter((f) => f.severity === "block")));
        warnings.push(...describeProseIssues(label, findings.filter((f) => f.severity === "warn")));
      }
    }
  }

  const unique = [...new Set(reasons)];
  return {
    blocked: unique.length > 0,
    reasons: unique,
    warnings: [...new Set(warnings)],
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

  if (result.warnings.length > 0) {
    // No permissionDecision: warnings must never auto-approve a command the user would be asked about.
    const response = {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        additionalContext: ["Guardrail warnings (review):", ...result.warnings.map((w) => `- ${w}`)].join("\n"),
      },
    };
    process.stdout.write(`${JSON.stringify(response)}\n`);
  }

  process.exit(0);
}

if (isDirectExecution()) {
  main().catch(() => process.exit(0));
}
