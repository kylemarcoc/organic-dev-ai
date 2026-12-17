#!/usr/bin/env node
/**
 * Deterministic Release Preflight for `/prepare-release`
 *
 * Inventories a release candidate before deploy: git range and commits, high-risk surfaces
 * (migrations, env/config, hosting/CI, service worker, auth/billing, headers/routing, dependencies),
 * lockfile hygiene, `VITE_*` keys used in code but missing from `.env.example`, public source maps in
 * the build output, and release-ID stamping.
 *
 * Usage:
 *   node .claude/skills/prepare-release/scripts/release-preflight.mjs [options]
 *
 * Options:
 *   --range <ref>[..<ref>]  Release range (a bare ref means `<ref>..HEAD`; default: latest tag..HEAD)
 *   --dist <dir>            Build output directory to scan (default: dist)
 *   --root <dir>            Repository directory (default: current working directory)
 *   --json                  Print the result as JSON instead of a text report
 *
 * Exit codes: 0 = no blocking findings, 1 = blocking findings, 2 = usage or git error.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const LOCKFILES = ["package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb"];
const MAX_SCANNED_FILE_BYTES = 5 * 1024 * 1024;
const MAX_LISTED_FILES = 20;
// Must start with an alphanumeric so a ref can never be parsed as a git option.
const SAFE_REF_RE = /^[A-Za-z0-9][A-Za-z0-9._/~^@{}-]*$/;
const SOURCE_MAPPING_URL_RE = /(?:\/\/|\/\*)\s*[#@]\s*sourceMappingURL=\S+/;
const ENV_TEMPLATES = [".env.example", ".env.sample", ".env.template"];
const CLIENT_SOURCE_RE = /\.(?:[cm]?[jt]sx?)$/i;
const VITE_ENV_USE_RE = /import\.meta\.env(?:\.(VITE_[A-Z0-9_]+)|\[\s*["'](VITE_[A-Z0-9_]+)["']\s*\])/g;

/** Surfaces whose changes need a closer look before deploy. Order is the report order. */
export const SURFACES = [
  { key: "migrations", label: "Migrations", re: /(?:^|\/)(?:migrations?|prisma|drizzle)\/|\.sql$/i },
  {
    key: "envAndConfig",
    label: "Env & runtime config",
    re: /(?:^|\/)(?:\.env(?:\.[^/]*)?|env\.[cm]?[jt]sx?|vite-env\.d\.ts|config\.json)$/i,
  },
  {
    key: "hostingAndCi",
    label: "Hosting & CI",
    re: /(?:^|\/)(?:vercel\.json|netlify\.toml|staticwebapp\.config\.json|firebase\.json|wrangler\.(?:toml|jsonc?)|fly\.toml|render\.ya?ml|Dockerfile[^/]*|docker-compose[^/]*|nginx[^/]*\.conf|_headers|_redirects|\.gitlab-ci\.ya?ml)$|(?:^|\/)\.github\/workflows\//i,
  },
  {
    key: "serviceWorker",
    label: "Service worker & PWA",
    re: /(?:^|\/)(?:sw|service-worker)\.[cm]?[jt]s$|(?:^|\/)manifest\.webmanifest$/i,
  },
  {
    key: "authAndBilling",
    label: "Auth & billing",
    re: /(?:^|\/)[^/]*(?:auth|session|oauth|csrf|login|logout|billing|payment|stripe|checkout|subscription)[^/]*(?:\/|$)/i,
  },
  {
    key: "headersAndRouting",
    label: "Headers & routing",
    re: /(?:^|\/)(?:vite\.config\.[cm]?[jt]s|index\.html|middleware\.[cm]?[jt]s|router\.[cm]?[jt]sx?)$/i,
  },
  {
    key: "dependencies",
    label: "Dependencies",
    re: /(?:^|\/)(?:package\.json|package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?)$/i,
  },
];

/** Surfaces that make a `security-a11y-auditor` pass mandatory. */
const SECURITY_SURFACES = ["authAndBilling", "envAndConfig", "headersAndRouting", "hostingAndCi"];

/**
 * Parses CLI arguments.
 * @param {string[]} argv
 * @returns {{ rootDir: string, range: string | null, distDir: string, json: boolean }}
 */
export function parseReleaseArgs(argv) {
  let rootDir = process.cwd();
  /** @type {string | null} */
  let range = null;
  let distDir = "dist";
  let json = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") {
      json = true;
      continue;
    }
    if (arg === "--root" || arg === "--range" || arg === "--dist") {
      const value = argv[i + 1];
      if (!value || value.startsWith("-")) throw new Error(`\`${arg}\` requires a value.`);
      i += 1;
      if (arg === "--root") rootDir = path.resolve(value);
      else if (arg === "--dist") distDir = value;
      else range = normalizeRange(value);
      continue;
    }
    throw new Error(`Unknown option \`${arg}\`.`);
  }

  return { rootDir, range, distDir, json };
}

/**
 * Validates a release range and expands a bare ref to `<ref>..HEAD`.
 * @param {string} value
 * @returns {string}
 */
export function normalizeRange(value) {
  const parts = value.split(/\.\.\.?/);
  if (parts.length > 2 || parts.some((part) => !SAFE_REF_RE.test(part))) {
    throw new Error(`Invalid range \`${value}\`. Use <ref> or <ref>..<ref>.`);
  }
  return parts.length === 1 ? `${value}..HEAD` : value;
}

/**
 * Runs git and returns stdout, or throws a descriptive error.
 * @param {string} cwd
 * @param {string[]} args
 * @returns {string}
 */
function runGit(cwd, args) {
  const run = spawnSync("git", ["-c", "core.quotepath=false", ...args], {
    cwd,
    encoding: "utf8",
    timeout: 15_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (run.error) throw new Error(`git ${args[0]} failed: ${run.error.message}`);
  if (run.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${run.stderr.trim() || `exit ${run.status}`}`);
  return run.stdout;
}

/**
 * Runs git and returns stdout, or null when the command fails (missing tag, empty repo).
 * @param {string} cwd
 * @param {string[]} args
 * @returns {string | null}
 */
function tryGit(cwd, args) {
  try {
    return runGit(cwd, args);
  } catch {
    return null;
  }
}

/** @param {string} output */
function splitNul(output) {
  return output.split("\0").filter(Boolean);
}

/**
 * Groups changed files by high-risk surface. Claude Code tooling under `.claude/` never ships with
 * the app, so it is left out (its `session-context.mjs` would otherwise read as an auth change).
 * @param {string[]} files
 * @returns {Record<string, string[]>}
 */
export function classifySurfaces(files) {
  const shippable = files.filter((file) => !file.startsWith(".claude/"));
  /** @type {Record<string, string[]>} */
  const surfaces = {};
  for (const { key, re } of SURFACES) {
    surfaces[key] = shippable.filter((file) => re.test(file));
  }
  return surfaces;
}

/**
 * Scans build output for public source maps and release-ID stamping.
 * @param {string} rootDir
 * @param {string} distDir
 * @param {string | null} headSha
 */
export function scanBuildOutput(rootDir, distDir, headSha) {
  const distAbs = path.resolve(rootDir, distDir);
  const result = {
    checked: false,
    mapFiles: /** @type {string[]} */ ([]),
    sourceMappingUrlFiles: /** @type {string[]} */ ([]),
    releaseStamped: false,
  };
  if (!fs.existsSync(distAbs) || !fs.statSync(distAbs).isDirectory()) return result;
  result.checked = true;

  const shortSha = headSha ? headSha.slice(0, 7) : null;
  /** @param {string} dir */
  const walk = (dir) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(abs);
        continue;
      }
      if (!entry.isFile()) continue;
      const rel = path.relative(rootDir, abs).split(path.sep).join("/");
      if (entry.name.endsWith(".map")) {
        result.mapFiles.push(rel);
        continue;
      }
      if (!/\.(?:[cm]?js|css|html|json|txt)$/i.test(entry.name)) continue;
      if (fs.statSync(abs).size > MAX_SCANNED_FILE_BYTES) continue;
      const text = fs.readFileSync(abs, "utf8");
      if (/\.(?:[cm]?js|css)$/i.test(entry.name) && SOURCE_MAPPING_URL_RE.test(text)) {
        result.sourceMappingUrlFiles.push(rel);
      }
      if (shortSha && !result.releaseStamped && text.includes(shortSha)) {
        result.releaseStamped = true;
      }
    }
  };
  walk(distAbs);
  return result;
}

/**
 * Runs the release preflight.
 * @param {{ rootDir?: string, range?: string | null, distDir?: string }} [options]
 */
/**
 * `VITE_*` keys read via `import.meta.env` in tracked source files but not declared in the env template
 * (`.env.example`, `.env.sample`, or `.env.template`), so a deploy would ship them undefined.
 * Only templates are read, never real `.env` files.
 * @param {string} rootDir
 * @param {string[]} trackedFiles repo-relative POSIX paths
 * @returns {{ template: string | null, used: string[], undocumented: string[] }}
 */
export function findUndocumentedEnvKeys(rootDir, trackedFiles) {
  const used = new Set();
  for (const file of trackedFiles) {
    if (!CLIENT_SOURCE_RE.test(file) || /(?:^|\/)(?:node_modules|dist|build)\//.test(file)) continue;
    const abs = path.join(rootDir, file);
    let content;
    try {
      if (fs.statSync(abs).size > MAX_SCANNED_FILE_BYTES) continue;
      content = fs.readFileSync(abs, "utf8");
    } catch {
      content = "";
    }
    for (const m of content.matchAll(VITE_ENV_USE_RE)) used.add(m[1] ?? m[2]);
  }
  const template = ENV_TEMPLATES.find((name) => fs.existsSync(path.join(rootDir, name))) ?? null;
  const documented = new Set();
  if (template) {
    for (const line of fs.readFileSync(path.join(rootDir, template), "utf8").split(/\r?\n/)) {
      const m = /^\s*(?:export\s+)?(VITE_[A-Z0-9_]+)\s*=/.exec(line);
      if (m) documented.add(m[1]);
    }
  }
  const sortedUsed = [...used].sort();
  return { template, used: sortedUsed, undocumented: sortedUsed.filter((key) => !documented.has(key)) };
}

export function runReleasePreflight({ rootDir = process.cwd(), range = null, distDir = "dist" } = {}) {
  runGit(rootDir, ["rev-parse", "--git-dir"]);
  const headSha = tryGit(rootDir, ["rev-parse", "HEAD"])?.trim() || null;
  const branch = tryGit(rootDir, ["rev-parse", "--abbrev-ref", "HEAD"])?.trim() || null;
  const dirtyCount = splitNul(runGit(rootDir, ["status", "--porcelain", "-z"])).length;

  /** @type {string[]} */
  const blockers = [];
  /** @type {string[]} */
  const warnings = [];

  let resolvedRange = range;
  if (!resolvedRange && headSha) {
    const latestTag = tryGit(rootDir, ["describe", "--tags", "--abbrev=0"])?.trim();
    if (latestTag) resolvedRange = `${latestTag}..HEAD`;
  }

  /** @type {string[]} */
  let changedFiles = [];
  let commitCount = 0;
  if (resolvedRange) {
    changedFiles = splitNul(runGit(rootDir, ["diff", "--name-only", "-z", resolvedRange, "--"]));
    commitCount = Number(runGit(rootDir, ["rev-list", "--count", resolvedRange, "--"]).trim()) || 0;
  } else {
    changedFiles = splitNul(runGit(rootDir, ["ls-files", "-z"]));
    warnings.push(
      "No release tag found, so the inventory covers every tracked file. Pass `--range <last-release-ref>` to scope it.",
    );
  }
  changedFiles.sort();

  const surfaces = classifySurfaces(changedFiles);
  const envKeys = findUndocumentedEnvKeys(rootDir, splitNul(runGit(rootDir, ["ls-files", "-z"])));
  if (envKeys.undocumented.length > 0) {
    warnings.push(
      `${envKeys.undocumented.length} \`VITE_*\` key(s) used in code but missing from ${envKeys.template ? `\`${envKeys.template}\`` : "an env template (no `.env.example` found)"}: ${envKeys.undocumented.join(", ")}; document them and confirm each is set for the deploy target.`,
    );
  }
  const lockfiles = LOCKFILES.filter((name) => fs.existsSync(path.join(rootDir, name)));
  const build = scanBuildOutput(rootDir, distDir, headSha);

  if (dirtyCount > 0) {
    warnings.push(`Working tree has ${dirtyCount} uncommitted change(s); the deployed build may not match HEAD.`);
  }
  if (lockfiles.length > 1) {
    blockers.push(`Multiple lockfiles found (${lockfiles.join(", ")}); keep exactly one package manager.`);
  } else if (lockfiles.length === 0) {
    warnings.push("No lockfile found; installs in CI will not be reproducible.");
  }
  const manifestChanged = changedFiles.some((file) => /(?:^|\/)package\.json$/.test(file));
  const lockfileChanged = changedFiles.some((file) => LOCKFILES.includes(path.posix.basename(file)));
  if (resolvedRange && manifestChanged && !lockfileChanged) {
    warnings.push("`package.json` changed without a lockfile change; confirm no dependency versions changed.");
  }
  if (!build.checked) {
    warnings.push(`No build output at \`${distDir}/\`; run the production build and rerun to check source maps.`);
  } else {
    if (build.sourceMappingUrlFiles.length > 0) {
      blockers.push(
        `${build.sourceMappingUrlFiles.length} built file(s) reference a sourceMappingURL (e.g. ${build.sourceMappingUrlFiles[0]}); build with \`sourcemap: 'hidden'\`.`,
      );
    }
    if (build.mapFiles.length > 0) {
      warnings.push(
        `${build.mapFiles.length} .map file(s) in \`${distDir}/\`; upload them to error tracking, then remove them from the deploy or block \`*.map\` at the host.`,
      );
    }
    if (!build.releaseStamped) {
      warnings.push(
        "HEAD commit SHA not found in the build output; confirm the build is stamped with a release ID (ignore if stamping uses a version number).",
      );
    }
  }

  const triggered = SECURITY_SURFACES.filter((key) => surfaces[key].length > 0);
  const securityReview = triggered.length > 0
    ? `required (${triggered.map((key) => SURFACES.find((s) => s.key === key)?.label).join(", ")})`
    : "skipped (no auth, env, header, routing, or hosting changes)";

  return {
    branch,
    headSha,
    range: resolvedRange,
    commitCount,
    changedFileCount: changedFiles.length,
    dirtyCount,
    lockfiles,
    surfaces,
    build,
    envKeys,
    securityReview,
    blockers,
    warnings,
  };
}

/**
 * Formats a preflight result as a text report.
 * @param {ReturnType<typeof runReleasePreflight>} result
 * @returns {string}
 */
export function formatPreflightReport(result) {
  const lines = [
    `Release preflight: ${result.branch ?? "detached"} @ ${result.headSha?.slice(0, 7) ?? "no commits"}, range ${result.range ?? "full tree"} (${result.commitCount} commit(s), ${result.changedFileCount} file(s))`,
  ];
  for (const message of result.blockers) lines.push(`[BLOCK] ${message}`);
  for (const message of result.warnings) lines.push(`[WARN] ${message}`);
  lines.push("High-risk surfaces:");
  let anySurface = false;
  for (const { key, label } of SURFACES) {
    const files = result.surfaces[key];
    if (files.length === 0) continue;
    anySurface = true;
    const shown = files.slice(0, MAX_LISTED_FILES).join(", ");
    const more = files.length > MAX_LISTED_FILES ? `, +${files.length - MAX_LISTED_FILES} more` : "";
    lines.push(`  ${label} (${files.length}): ${shown}${more}`);
  }
  if (!anySurface) lines.push("  none");
  lines.push(`security-a11y-auditor: ${result.securityReview}`);
  lines.push(`Result: ${result.blockers.length} blocking, ${result.warnings.length} warning(s)`);
  return `${lines.join("\n")}\n`;
}

function main() {
  let options;
  try {
    options = parseReleaseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`release-preflight: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(2);
  }
  let result;
  try {
    result = runReleasePreflight(options);
  } catch (error) {
    process.stderr.write(`release-preflight: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(2);
  }
  process.stdout.write(options.json ? `${JSON.stringify(result, null, 2)}\n` : formatPreflightReport(result));
  process.exit(result.blockers.length > 0 ? 1 : 0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
