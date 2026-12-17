#!/usr/bin/env node
/**
 * Deterministic Kit Adoption for `/adopt-kit`
 *
 * Installs the organic-dev-ai guardrails into an existing repository in replace mode: the target's
 * Claude rules, skills, and agents, its `CLAUDE.md`, and other AI-tool instruction files are backed up
 * outside the repo and deleted, then the kit's versions are copied in. `.claude/settings.json` and
 * `.gitignore` are merged, never replaced. Re-running updates a repo that already has the kit.
 *
 * Usage:
 *   node .claude/skills/adopt-kit/scripts/adopt.mjs <target-dir> [options]
 *
 * Options:
 *   --apply           Make the changes (default: dry run that writes nothing)
 *   --backup <dir>    Backup directory (default: ~/.organic-dev-ai/backups/<target>-<timestamp>/)
 *   --no-prune        Keep rules for libraries the target does not depend on
 *   --smoke           After --apply, run the target's hooks with sample payloads
 *
 * Exit codes: 0 = done, 1 = done with warnings, 2 = refused or failed (no files deleted).
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_KIT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");

/** Target paths whose whole contents are replaced by the kit's. */
const REPLACED_DIRS = [".claude/rules", ".claude/skills", ".claude/agents"];
/** Other AI-tool instruction files and folders that are deleted (`CLAUDE.md` is regenerated). */
const AI_DOC_PATHS = [
  "CLAUDE.md",
  "AGENTS.md",
  ".cursorrules",
  ".windsurfrules",
  ".cursor/rules",
  ".github/copilot-instructions.md",
];
/** Kit folders under `.claude/` copied into the target. */
const KIT_DIRS = ["rules", "agents", "hooks", "skills"];
/** Kit skills that are useless inside an existing app. */
const EXCLUDED_SKILLS = ["adopt-kit", "scaffold-react-app"];
/** Parent folders that must be real directories, so no write or delete escapes the target. */
const NO_SYMLINK_DIRS = [".claude", ".claude/hooks", ".claude/hooks/checks", ".cursor", ".github"];
const GITIGNORE_ENTRIES = ["CLAUDE.local.md", ".claude/settings.local.json"];
const CLAUDE_MD_MAX_LINES = 150;
const SMOKE_TIMEOUT_MS = 60_000;

/**
 * Rules pruned when the target depends on none of their packages.
 * @type {{ rule: string, label: string, matches: (dep: string) => boolean }[]}
 */
const PRUNABLE_RULES = [
  { rule: "zustand.md", label: "zustand", matches: (d) => d === "zustand" },
  { rule: "tanstack-query.md", label: "@tanstack/react-query", matches: (d) => d === "@tanstack/react-query" },
  { rule: "react-hook-form.md", label: "react-hook-form", matches: (d) => d === "react-hook-form" },
  { rule: "zod.md", label: "zod", matches: (d) => d === "zod" },
  {
    rule: "react-router.md",
    label: "react-router or react-router-dom",
    matches: (d) => d === "react-router" || d === "react-router-dom",
  },
  { rule: "tailwind-css.md", label: "tailwindcss", matches: (d) => d === "tailwindcss" },
  { rule: "base-ui.md", label: "@base-ui/react", matches: (d) => d === "@base-ui/react" },
  {
    rule: "i18n.md",
    label: "i18next, react-i18next, react-intl, or @lingui/*",
    matches: (d) => ["i18next", "react-i18next", "react-intl"].includes(d) || d.startsWith("@lingui/"),
  },
];

/**
 * @typedef {"DELETE" | "BACKUP" | "ADD" | "REPLACE" | "MERGE" | "PRUNE" | "SKIP" | "WARN"} ActionTag
 * @typedef {{ tag: ActionTag, path: string, message?: string, custom?: boolean }} AdoptAction
 * @typedef {{ name: string, status: "ok" | "warn" | "fail" | "skipped", detail: string }} SmokeResult
 * @typedef {{
 *   targetDir: string,
 *   kitRoot: string,
 *   apply: boolean,
 *   backupDir: string | null,
 *   actions: AdoptAction[],
 *   pruned: { rule: string, reason: string }[],
 *   customDeletes: string[],
 *   smoke: SmokeResult[],
 *   exitCode: 0 | 1,
 * }} AdoptResult
 */

/**
 * Parses CLI arguments.
 * @param {string[]} argv
 * @returns {{ targetDir: string, apply: boolean, backupDir: string | undefined, prune: boolean, smoke: boolean }}
 */
export function parseAdoptArgs(argv) {
  /** @type {string | undefined} */
  let targetDir;
  /** @type {string | undefined} */
  let backupDir;
  let apply = false;
  let prune = true;
  let smoke = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--apply") {
      apply = true;
    } else if (arg === "--no-prune") {
      prune = false;
    } else if (arg === "--smoke") {
      smoke = true;
    } else if (arg === "--backup") {
      const value = argv[i + 1];
      if (!value || value.startsWith("-")) throw new Error("`--backup` requires a directory.");
      backupDir = value;
      i += 1;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option \`${arg}\`.`);
    } else if (targetDir !== undefined) {
      throw new Error("Only one target directory may be given.");
    } else {
      targetDir = arg;
    }
  }

  if (!targetDir) throw new Error("Usage: adopt.mjs <target-dir> [--apply] [--backup <dir>] [--no-prune] [--smoke]");
  if (smoke && !apply) throw new Error("`--smoke` requires `--apply`: the hooks must be installed first.");
  return { targetDir, apply, backupDir, prune, smoke };
}

/**
 * `true` when `child` is strictly inside `parent` (case-insensitive on Windows via `path.relative`).
 * @param {string} parent
 * @param {string} child
 */
function isInside(parent, child) {
  const rel = path.relative(parent, child);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/** @param {string} a @param {string} b */
function isSamePath(a, b) {
  return path.relative(a, b) === "";
}

/**
 * `fs.lstatSync` that returns `null` for a missing path and rethrows anything else.
 * @param {string} absPath
 * @returns {fs.Stats | null}
 */
function lstatOrNull(absPath) {
  try {
    return fs.lstatSync(absPath);
  } catch (err) {
    if (err instanceof Error && "code" in err && err.code === "ENOENT") return null;
    throw new Error(`Cannot inspect \`${absPath}\`.`, { cause: err });
  }
}

/**
 * Reads and parses a JSON file, naming the file in the error.
 * @param {string} absPath
 * @param {string} label
 * @returns {unknown}
 */
function readJson(absPath, label) {
  const raw = fs.readFileSync(absPath, "utf8");
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new Error(`${label} is not valid JSON; fix it before adopting the kit.`, { cause: err });
  }
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param {string} root @param {string} rel */
function toAbs(root, rel) {
  return path.join(root, ...rel.split("/"));
}

/**
 * Lists files and symlinks under `absDir` (never following symlinks), sorted, as POSIX paths.
 * @param {string} absDir
 * @param {string} relDir
 * @param {{ rel: string, kind: "file" | "symlink" }[]} out
 */
function walk(absDir, relDir, out) {
  const entries = fs.readdirSync(absDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, "en"));
  for (const entry of entries) {
    const rel = `${relDir}/${entry.name}`;
    if (entry.isSymbolicLink()) out.push({ rel, kind: "symlink" });
    else if (entry.isDirectory()) walk(path.join(absDir, entry.name), rel, out);
    else if (entry.isFile()) out.push({ rel, kind: "file" });
  }
}

/**
 * Merges the kit's `settings.json` into the target's: target keys, permissions, and hooks are kept,
 * `permissions.deny` is unioned, and kit hook commands already present in an event are not re-added.
 * @param {unknown} target
 * @param {unknown} kit
 * @returns {Record<string, unknown>}
 */
export function mergeSettings(target, kit) {
  if (!isPlainObject(target)) throw new Error("Target .claude/settings.json must contain a JSON object.");
  if (!isPlainObject(kit)) throw new Error("Kit .claude/settings.json must contain a JSON object.");
  /** @type {Record<string, unknown>} */
  const merged = structuredClone(target);

  const kitPermissions = isPlainObject(kit.permissions) ? kit.permissions : {};
  const kitDeny = Array.isArray(kitPermissions.deny) ? kitPermissions.deny : [];
  if (kitDeny.length > 0) {
    if (merged.permissions !== undefined && !isPlainObject(merged.permissions)) {
      throw new Error("Target .claude/settings.json `permissions` must be an object.");
    }
    const permissions = isPlainObject(merged.permissions) ? merged.permissions : {};
    if (permissions.deny !== undefined && !Array.isArray(permissions.deny)) {
      throw new Error("Target .claude/settings.json `permissions.deny` must be an array.");
    }
    const deny = Array.isArray(permissions.deny) ? permissions.deny : [];
    permissions.deny = [...new Set([...deny, ...kitDeny])];
    merged.permissions = permissions;
  }

  const kitHooks = isPlainObject(kit.hooks) ? kit.hooks : {};
  if (Object.keys(kitHooks).length > 0) {
    if (merged.hooks !== undefined && !isPlainObject(merged.hooks)) {
      throw new Error("Target .claude/settings.json `hooks` must be an object.");
    }
    const hooks = isPlainObject(merged.hooks) ? merged.hooks : {};
    for (const [event, kitGroups] of Object.entries(kitHooks)) {
      if (!Array.isArray(kitGroups)) continue;
      const existing = hooks[event] ?? [];
      if (!Array.isArray(existing)) {
        throw new Error(`Target .claude/settings.json \`hooks.${event}\` must be an array.`);
      }
      const commands = new Set(
        existing.flatMap((group) =>
          isPlainObject(group) && Array.isArray(group.hooks)
            ? group.hooks.map((h) => (isPlainObject(h) ? h.command : undefined))
            : [],
        ),
      );
      const groups = [...existing];
      for (const kitGroup of kitGroups) {
        if (!isPlainObject(kitGroup) || !Array.isArray(kitGroup.hooks)) continue;
        const fresh = kitGroup.hooks.filter((h) => !(isPlainObject(h) && commands.has(h.command)));
        if (fresh.length > 0) groups.push({ ...structuredClone(kitGroup), hooks: structuredClone(fresh) });
      }
      hooks[event] = groups;
    }
    merged.hooks = hooks;
  }

  return merged;
}

/**
 * Wraps text in a Markdown code span, widening the fence when the text contains backticks.
 * @param {string} text
 */
function codeSpan(text) {
  const runs = text.match(/`+/g) ?? [];
  const fence = "`".repeat(Math.max(0, ...runs.map((r) => r.length)) + 1);
  return fence.length > 1 ? `${fence} ${text} ${fence}` : `\`${text}\``;
}

/**
 * Detects the target's package manager from its lockfile.
 * @param {string} targetDir
 */
function detectPackageManager(targetDir) {
  if (fs.existsSync(path.join(targetDir, "pnpm-lock.yaml"))) return "pnpm";
  if (fs.existsSync(path.join(targetDir, "yarn.lock"))) return "yarn";
  if (fs.existsSync(path.join(targetDir, "bun.lock")) || fs.existsSync(path.join(targetDir, "bun.lockb"))) return "bun";
  return "npm";
}

/**
 * Builds the target's `CLAUDE.md` from the kit's: project heading, no kit-maintenance content, no index
 * rows for pruned rules or excluded skills, and a Project Commands section from `package.json` scripts.
 * @param {string} kitClaudeMd
 * @param {{ projectName: string, prunedRules: string[], scripts: Record<string, string>, packageManager: string }} options
 * @returns {string}
 */
export function buildClaudeMd(kitClaudeMd, { projectName, prunedRules, scripts, packageManager }) {
  const dropRefs = [
    ...prunedRules.map((rule) => `\`.claude/rules/${rule}\``),
    ...EXCLUDED_SKILLS.map((skill) => `\`.claude/skills/${skill}/SKILL.md\``),
  ];
  const lines = kitClaudeMd.replace(/\r\n/g, "\n").split("\n");
  /** @type {string[]} */
  const out = [];
  let skippingSection = false;
  for (const line of lines) {
    if (/^## /.test(line)) skippingSection = line.trim() === "## Maintaining This Repository";
    if (skippingSection) continue;
    if (line.startsWith("Starter configs for target repos")) continue;
    if (line.startsWith("|") && dropRefs.some((ref) => line.includes(ref))) continue;
    out.push(line);
  }
  const headingIndex = out.findIndex((line) => /^# /.test(line));
  if (headingIndex !== -1) out[headingIndex] = `# ${projectName}`;
  while (out.length > 0 && out[out.length - 1].trim() === "") out.pop();

  const names = Object.keys(scripts);
  const commandLines =
    names.length === 0
      ? ["- `package.json` defines no scripts."]
      : names.map((name) => `- ${codeSpan(`${packageManager} run ${name}`)} runs ${codeSpan(scripts[name])}`);
  return [...out, "", "## Project Commands", "", `Package manager: \`${packageManager}\`.`, "", ...commandLines, ""].join(
    "\n",
  );
}

/**
 * Appends the missing personal-file entries to `.gitignore` content (`null` when it does not exist).
 * @param {string | null} content
 * @returns {{ content: string, added: string[] }}
 */
export function mergeGitignore(content) {
  const present = new Set(
    (content ?? "")
      .replace(/\r\n/g, "\n")
      .split("\n")
      .map((line) => line.trim().replace(/^\//, "")),
  );
  const added = GITIGNORE_ENTRIES.filter((entry) => !present.has(entry));
  if (added.length === 0) return { content: content ?? "", added };
  const base = content ?? "";
  const separator = base === "" || base.endsWith("\n") ? "" : "\n";
  return { content: `${base}${separator}${added.join("\n")}\n`, added };
}

/** @param {Date} date */
function timestamp(date) {
  /** @param {number} n */
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

/**
 * Picks a backup directory that does not exist yet.
 * @param {string} targetDir
 */
function defaultBackupDir(targetDir) {
  const name = path.basename(targetDir).replace(/[^A-Za-z0-9._-]/g, "_") || "repo";
  const base = path.join(os.homedir(), ".organic-dev-ai", "backups", `${name}-${timestamp(new Date())}`);
  let candidate = base;
  for (let n = 2; fs.existsSync(candidate); n += 1) candidate = `${base}-${n}`;
  return candidate;
}

/**
 * Finds the first JS/TS source file under `src/` (sorted, skipping `node_modules` and `.d.ts`).
 * @param {string} targetDir
 * @returns {string | null}
 */
function findSourceFile(targetDir) {
  const srcDir = path.join(targetDir, "src");
  const stat = lstatOrNull(srcDir);
  if (!stat || !stat.isDirectory()) return null;
  /** @type {{ rel: string, kind: "file" | "symlink" }[]} */
  const files = [];
  walk(srcDir, "src", files);
  const match = files.find(
    (f) =>
      f.kind === "file" &&
      !f.rel.includes("/node_modules/") &&
      /\.(?:tsx|ts|jsx|js)$/.test(f.rel) &&
      !f.rel.endsWith(".d.ts"),
  );
  return match ? toAbs(targetDir, match.rel) : null;
}

/**
 * Runs one installed hook of the target with a JSON payload.
 * @param {string} targetDir
 * @param {string} hookFile
 * @param {Record<string, unknown>} payload
 */
function runTargetHook(targetDir, hookFile, payload) {
  const env = { ...process.env, CLAUDE_PROJECT_DIR: targetDir };
  delete env.GUARDRAIL_SKIP_SESSION_CONTEXT;
  return spawnSync(process.execPath, [path.join(targetDir, ".claude", "hooks", hookFile)], {
    cwd: targetDir,
    input: JSON.stringify(payload),
    encoding: "utf8",
    env,
    timeout: SMOKE_TIMEOUT_MS,
  });
}

/**
 * Smoke-tests the target's installed hooks with sample payloads.
 * @param {string} targetDir
 * @returns {SmokeResult[]}
 */
export function smokeTestHooks(targetDir) {
  /** @type {SmokeResult[]} */
  const results = [];

  const session = runTargetHook(targetDir, "session-context.mjs", { cwd: targetDir });
  results.push(
    session.status === 0 && session.stdout.includes("additionalContext")
      ? { name: "session-context", status: "ok", detail: "printed the workspace snapshot" }
      : { name: "session-context", status: "fail", detail: `exit ${session.status}, no snapshot output ${session.stderr.trim()}`.trim() },
  );

  const blocked = runTargetHook(targetDir, "pre-tool-guard.mjs", {
    tool_name: "Bash",
    tool_input: { command: "git reset --hard" },
    cwd: targetDir,
  });
  const allowed = runTargetHook(targetDir, "pre-tool-guard.mjs", {
    tool_name: "Bash",
    tool_input: { command: "git status" },
    cwd: targetDir,
  });
  results.push(
    blocked.status === 2 && allowed.status === 0
      ? { name: "pre-tool-guard", status: "ok", detail: "blocked `git reset --hard` (exit 2), allowed `git status` (exit 0)" }
      : {
          name: "pre-tool-guard",
          status: "fail",
          detail: `expected exits 2/0 for \`git reset --hard\`/\`git status\`, got ${blocked.status}/${allowed.status}`,
        },
  );

  const sourceFile = findSourceFile(targetDir);
  if (!sourceFile) {
    results.push({ name: "post-edit-guard", status: "skipped", detail: "no JS/TS file under src/" });
  } else {
    const rel = path.relative(targetDir, sourceFile).split(path.sep).join("/");
    const edit = runTargetHook(targetDir, "post-edit-guard.mjs", {
      tool_name: "Edit",
      tool_input: { file_path: sourceFile },
      cwd: targetDir,
    });
    if (edit.status === 0) {
      results.push({ name: "post-edit-guard", status: "ok", detail: `exit 0 on ${rel}` });
    } else if (edit.status === 2) {
      const first = edit.stderr.split("\n").find((line) => line.includes("[BLOCK]")) ?? edit.stderr.trim();
      results.push({ name: "post-edit-guard", status: "warn", detail: `exit 2 on ${rel}: pre-existing Tier 1 finding ${first.trim()}` });
    } else {
      results.push({ name: "post-edit-guard", status: "fail", detail: `exit ${edit.status} on ${rel} ${edit.stderr.trim()}`.trim() });
    }
  }

  return results;
}

/**
 * Plans, and with `apply` performs, the kit adoption into `targetDir`.
 * @param {{ targetDir: string, apply?: boolean, backupDir?: string, prune?: boolean, smoke?: boolean, kitRoot?: string }} options
 * @returns {AdoptResult}
 */
export function adoptKit(options) {
  const apply = Boolean(options.apply);
  const prune = options.prune !== false;
  const smoke = Boolean(options.smoke);
  if (smoke && !apply) throw new Error("`smoke` requires `apply`: the hooks must be installed first.");

  const kitRoot = fs.realpathSync(path.resolve(options.kitRoot ?? DEFAULT_KIT_ROOT));
  const requestedTarget = path.resolve(options.targetDir);
  const targetStat = lstatOrNull(requestedTarget);
  if (!targetStat) throw new Error(`Target \`${requestedTarget}\` does not exist.`);
  const targetDir = fs.realpathSync(requestedTarget);
  if (!fs.statSync(targetDir).isDirectory()) throw new Error(`Target \`${targetDir}\` is not a directory.`);

  // Refusals: every check runs before anything is written.
  if (isSamePath(kitRoot, targetDir) || isInside(kitRoot, targetDir) || isInside(targetDir, kitRoot)) {
    throw new Error(`Target \`${targetDir}\` is the kit itself or overlaps it; choose a separate repository.`);
  }
  const kitClaudeDir = path.join(kitRoot, ".claude");
  if (!fs.existsSync(path.join(kitClaudeDir, "settings.json")) || !fs.existsSync(path.join(kitRoot, "CLAUDE.md"))) {
    throw new Error(`Kit root \`${kitRoot}\` has no .claude/settings.json or CLAUDE.md.`);
  }
  const pkgPath = path.join(targetDir, "package.json");
  if (!fs.existsSync(pkgPath)) throw new Error(`Target \`${targetDir}\` has no package.json; is it a JS project root?`);
  const pkg = readJson(pkgPath, "Target package.json");
  if (!isPlainObject(pkg)) throw new Error("Target package.json must contain a JSON object.");

  const backupDir = options.backupDir ? path.resolve(options.backupDir) : null;
  if (backupDir && (isSamePath(targetDir, backupDir) || isInside(targetDir, backupDir))) {
    throw new Error(`Backup directory \`${backupDir}\` is inside the target; choose a folder outside the repository.`);
  }
  for (const rel of NO_SYMLINK_DIRS) {
    const stat = lstatOrNull(toAbs(targetDir, rel));
    if (stat?.isSymbolicLink()) {
      throw new Error(`Target \`${rel}\` is a symlink; adopting would write outside the repository.`);
    }
    if (stat && !stat.isDirectory()) throw new Error(`Target \`${rel}\` exists but is not a directory.`);
  }

  const targetSettingsPath = path.join(targetDir, ".claude", "settings.json");
  const kitSettings = readJson(path.join(kitClaudeDir, "settings.json"), "Kit .claude/settings.json");
  const hadSettings = fs.existsSync(targetSettingsPath);
  const targetSettings = hadSettings ? readJson(targetSettingsPath, "Target .claude/settings.json") : {};
  const mergedSettings = mergeSettings(targetSettings, kitSettings);
  const settingsChanged = !hadSettings || JSON.stringify(mergedSettings) !== JSON.stringify(targetSettings);

  /** @type {AdoptAction[]} */
  const actions = [];

  // Rules to prune.
  const deps = new Set([
    ...Object.keys(isPlainObject(pkg.dependencies) ? pkg.dependencies : {}),
    ...Object.keys(isPlainObject(pkg.devDependencies) ? pkg.devDependencies : {}),
  ]);
  const pruned = prune
    ? PRUNABLE_RULES.filter((entry) => ![...deps].some(entry.matches)).map((entry) => ({
        rule: entry.rule,
        reason: `no ${entry.label} dependency`,
      }))
    : [];
  const prunedRules = pruned.map((p) => p.rule);

  // Kit files to install.
  /** @type {{ rel: string, kind: "file" | "symlink" }[]} */
  const kitEntries = [];
  for (const dir of KIT_DIRS) walk(path.join(kitClaudeDir, dir), `.claude/${dir}`, kitEntries);
  const kitFiles = kitEntries
    .filter((e) => e.kind === "file")
    .map((e) => e.rel)
    .filter((rel) => !EXCLUDED_SKILLS.some((skill) => rel.startsWith(`.claude/skills/${skill}/`)))
    .filter((rel) => !prunedRules.some((rule) => rel === `.claude/rules/${rule}`));
  const kitFileSet = new Set(kitEntries.filter((e) => e.kind === "file").map((e) => e.rel));

  // Paths to delete, with every file inside them.
  /** @type {{ rel: string, kind: "file" | "symlink" | "dir", entries: { rel: string, kind: "file" | "symlink" }[] }[]} */
  const deleteRoots = [];
  for (const rel of [...REPLACED_DIRS, ...AI_DOC_PATHS]) {
    const stat = lstatOrNull(toAbs(targetDir, rel));
    if (!stat) continue;
    if (stat.isSymbolicLink()) deleteRoots.push({ rel, kind: "symlink", entries: [{ rel, kind: "symlink" }] });
    else if (stat.isDirectory()) {
      /** @type {{ rel: string, kind: "file" | "symlink" }[]} */
      const entries = [];
      walk(toAbs(targetDir, rel), rel, entries);
      deleteRoots.push({ rel, kind: "dir", entries });
    } else deleteRoots.push({ rel, kind: "file", entries: [{ rel, kind: "file" }] });
  }
  const deletedFiles = deleteRoots.flatMap((root) => root.entries);
  const deletedSet = new Set(deletedFiles.map((e) => e.rel));

  /** @param {string} rel */
  const sameAsKit = (rel) =>
    kitFileSet.has(rel) && fs.readFileSync(toAbs(targetDir, rel)).equals(fs.readFileSync(toAbs(kitRoot, rel)));

  /** @type {string[]} */
  const customDeletes = [];
  for (const entry of deletedFiles) {
    const custom = entry.kind === "symlink" || !sameAsKit(entry.rel);
    if (custom && entry.rel !== "CLAUDE.md") customDeletes.push(entry.rel);
    actions.push({
      tag: "DELETE",
      path: entry.rel,
      custom,
      message: entry.kind === "symlink" ? "symlink (link only, target untouched)" : custom ? "not from the kit" : undefined,
    });
  }
  if (deletedSet.has("CLAUDE.md")) customDeletes.push("CLAUDE.md");

  for (const p of pruned) actions.push({ tag: "PRUNE", path: `.claude/rules/${p.rule}`, message: p.reason });

  // Files written over in place (kit hooks, merged settings, .gitignore) are backed up too.
  /** @type {string[]} */
  const overwritten = [];
  /** @type {string[]} */
  const toCopy = [];
  for (const rel of kitFiles) {
    const abs = toAbs(targetDir, rel);
    if (deletedSet.has(rel) || !fs.existsSync(abs)) {
      actions.push({ tag: "ADD", path: rel });
      toCopy.push(rel);
    } else if (sameAsKit(rel)) {
      actions.push({ tag: "SKIP", path: rel, message: "already up to date" });
    } else {
      actions.push({ tag: "REPLACE", path: rel, message: "differs from the kit" });
      overwritten.push(rel);
      toCopy.push(rel);
    }
  }
  const hooksDir = path.join(targetDir, ".claude", "hooks");
  if (fs.existsSync(hooksDir)) {
    /** @type {{ rel: string, kind: "file" | "symlink" }[]} */
    const targetHooks = [];
    walk(hooksDir, ".claude/hooks", targetHooks);
    for (const entry of targetHooks) {
      if (!kitFileSet.has(entry.rel)) actions.push({ tag: "SKIP", path: entry.rel, message: "kept: not a kit hook" });
    }
  }

  const scripts = isPlainObject(pkg.scripts)
    ? Object.fromEntries(Object.entries(pkg.scripts).filter((entry) => typeof entry[1] === "string"))
    : {};
  const claudeMd = buildClaudeMd(fs.readFileSync(path.join(kitRoot, "CLAUDE.md"), "utf8"), {
    projectName: typeof pkg.name === "string" && pkg.name ? pkg.name : path.basename(targetDir),
    prunedRules,
    scripts,
    packageManager: detectPackageManager(targetDir),
  });
  actions.push({ tag: "ADD", path: "CLAUDE.md", message: "generated from the kit with Project Commands" });
  const claudeMdLines = claudeMd.split("\n").length;
  if (claudeMdLines > CLAUDE_MD_MAX_LINES) {
    actions.push({ tag: "WARN", path: "CLAUDE.md", message: `${claudeMdLines} lines; keep it under ${CLAUDE_MD_MAX_LINES}` });
  }

  if (!hadSettings) actions.push({ tag: "ADD", path: ".claude/settings.json", message: "kit hooks and deny rules" });
  else if (settingsChanged) {
    actions.push({ tag: "MERGE", path: ".claude/settings.json", message: "kept target settings; added kit hooks and deny rules" });
    overwritten.push(".claude/settings.json");
  } else actions.push({ tag: "SKIP", path: ".claude/settings.json", message: "already has the kit hooks and deny rules" });

  const gitignorePath = path.join(targetDir, ".gitignore");
  const gitignoreBefore = fs.existsSync(gitignorePath) ? fs.readFileSync(gitignorePath, "utf8") : null;
  const gitignore = mergeGitignore(gitignoreBefore);
  if (gitignore.added.length === 0) actions.push({ tag: "SKIP", path: ".gitignore", message: "already ignores personal Claude files" });
  else {
    actions.push({ tag: gitignoreBefore === null ? "ADD" : "MERGE", path: ".gitignore", message: `added ${gitignore.added.join(", ")}` });
    if (gitignoreBefore !== null) overwritten.push(".gitignore");
  }

  const toBackup = [...deletedFiles, ...overwritten.map((rel) => ({ rel, kind: /** @type {const} */ ("file") }))];
  const resolvedBackup = toBackup.length > 0 ? (backupDir ?? defaultBackupDir(targetDir)) : null;
  if (resolvedBackup) {
    for (const entry of toBackup) actions.push({ tag: "BACKUP", path: entry.rel, message: entry.kind === "symlink" ? "link target recorded" : undefined });
  }

  /** @type {AdoptResult} */
  const result = {
    targetDir,
    kitRoot,
    apply,
    backupDir: resolvedBackup,
    actions,
    pruned,
    customDeletes,
    smoke: [],
    exitCode: actions.some((a) => a.tag === "WARN") ? 1 : 0,
  };
  if (!apply) return result;

  // 1. Back up everything that will be deleted or overwritten; any failure stops before deletion.
  if (resolvedBackup) {
    for (const entry of toBackup) {
      const src = toAbs(targetDir, entry.rel);
      const dest = toAbs(resolvedBackup, entry.kind === "symlink" ? `${entry.rel}.symlink` : entry.rel);
      try {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        if (entry.kind === "symlink") fs.writeFileSync(dest, `${fs.readlinkSync(src)}\n`, "utf8");
        else fs.copyFileSync(src, dest);
      } catch (err) {
        throw new Error(`Backup of \`${entry.rel}\` to \`${dest}\` failed; nothing was deleted.`, { cause: err });
      }
    }
  }

  // 2. Delete the replaced folders and AI-tool docs (symlinks are unlinked, never followed).
  for (const root of deleteRoots) {
    const abs = toAbs(targetDir, root.rel);
    if (!isInside(targetDir, abs)) throw new Error(`Refusing to delete \`${abs}\` outside the target.`);
    try {
      if (root.kind === "dir") fs.rmSync(abs, { recursive: true });
      else fs.unlinkSync(abs);
    } catch (err) {
      throw new Error(`Deleting \`${root.rel}\` failed; restore from \`${resolvedBackup}\`.`, { cause: err });
    }
  }
  // Remove `.cursor/` or `.github/` only when deleting their AI docs left them empty.
  for (const folder of [".cursor", ".github"]) {
    const abs = toAbs(targetDir, folder);
    const emptied = deleteRoots.some((root) => root.rel.startsWith(`${folder}/`));
    if (emptied && fs.existsSync(abs) && fs.readdirSync(abs).length === 0) fs.rmdirSync(abs);
  }

  // 3. Install the kit and write the generated and merged files.
  for (const rel of toCopy) {
    const dest = toAbs(targetDir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(toAbs(kitRoot, rel), dest);
  }
  for (const dir of REPLACED_DIRS) fs.mkdirSync(toAbs(targetDir, dir), { recursive: true });
  fs.writeFileSync(path.join(targetDir, "CLAUDE.md"), claudeMd, "utf8");
  if (settingsChanged) {
    fs.mkdirSync(path.dirname(targetSettingsPath), { recursive: true });
    fs.writeFileSync(targetSettingsPath, `${JSON.stringify(mergedSettings, null, 2)}\n`, "utf8");
  }
  if (gitignore.added.length > 0) fs.writeFileSync(gitignorePath, gitignore.content, "utf8");

  if (smoke) {
    result.smoke = smokeTestHooks(targetDir);
    if (result.smoke.some((s) => s.status === "warn" || s.status === "fail")) result.exitCode = 1;
  }
  return result;
}

/**
 * Formats an adoption result as `[TAG] path: message` lines plus a summary.
 * @param {AdoptResult} result
 * @returns {string}
 */
export function formatAdoptReport(result) {
  const lines = result.actions.map((a) => `[${a.tag}] ${a.path}${a.message ? `: ${a.message}` : ""}`);
  for (const s of result.smoke) lines.push(`[SMOKE] ${s.name}: ${s.status.toUpperCase()} ${s.detail}`);
  /** @param {ActionTag} tag */
  const count = (tag) => result.actions.filter((a) => a.tag === tag).length;
  lines.push("");
  lines.push(
    `${result.apply ? "Applied" : "Dry run"} for ${result.targetDir}: ${count("DELETE")} deleted (${result.customDeletes.length} not from the kit), ${count("ADD")} added, ${count("REPLACE")} replaced, ${count("MERGE")} merged, ${count("PRUNE")} rules pruned.`,
  );
  if (result.customDeletes.length > 0) {
    lines.push(
      `${result.apply ? "Deleted, not from the kit (copies in the backup)" : "Not from the kit (review before applying)"}: ${result.customDeletes.join(", ")}`,
    );
  }
  if (result.backupDir) lines.push(`Backup ${result.apply ? "written to" : "will be written to"}: ${result.backupDir}`);
  if (!result.apply) lines.push("Nothing was changed. Re-run with --apply to make these changes.");
  return `${lines.join("\n")}\n`;
}

function isDirectExecution() {
  if (!process.argv[1]) return false;
  const selfPath = path.resolve(fileURLToPath(import.meta.url));
  const entryPath = path.resolve(process.argv[1]);
  if (process.platform === "win32") return selfPath.toLowerCase() === entryPath.toLowerCase();
  return selfPath === entryPath;
}

if (isDirectExecution()) {
  try {
    const result = adoptKit(parseAdoptArgs(process.argv.slice(2)));
    process.stdout.write(formatAdoptReport(result));
    process.exit(result.exitCode);
  } catch (err) {
    const cause = err instanceof Error && err.cause instanceof Error ? ` (${err.cause.message})` : "";
    process.stderr.write(`[ERROR] ${err instanceof Error ? err.message : String(err)}${cause}\n`);
    process.exit(2);
  }
}
