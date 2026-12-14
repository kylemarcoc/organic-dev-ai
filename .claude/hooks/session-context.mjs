#!/usr/bin/env node
/**
 * Claude Code SessionStart Context Hook
 *
 * Injects a concise, factual snapshot of the host React/Vite project (package manager,
 * detected library major/minor versions, available scripts, tsconfig layout, and folder
 * architecture) at session start so Claude never guesses stack versions or commands.
 *
 * Opt-out: `GUARDRAIL_SKIP_SESSION_CONTEXT=1`
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TRACKED_DEPS = [
  "react",
  "vite",
  "typescript",
  "tailwindcss",
  "@tailwindcss/vite",
  "@base-ui/react",
  "@tanstack/react-query",
  "react-router",
  "react-router-dom",
  "zustand",
  "react-hook-form",
  "zod",
  "vitest",
  "@playwright/test",
  "eslint",
];

const LOCKFILE_TO_PM = [
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
  ["package-lock.json", "npm"],
];

const PRIORITY_SCRIPTS = [
  "typecheck",
  "lint",
  "test",
  "test:e2e",
  "build",
  "check",
  "validate",
  "dev",
];

/**
 * Strips single-line/block comments and trailing commas from JSONC loosely.
 * @param {string} raw
 */
function parseJsoncLoose(raw) {
  const withoutComments = raw
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:\\])\/\/[^\n]*/g, "$1")
    .replace(/,\s*([}\]])/g, "$1");
  return JSON.parse(withoutComments);
}

/**
 * Builds a concise SessionStart context string for `projectRoot`, or `null` if skipped/empty.
 * @param {string} projectRoot
 * @param {{ env?: NodeJS.ProcessEnv }} [options]
 * @returns {string | null}
 */
export function buildSessionContext(projectRoot, options = {}) {
  const env = options.env ?? process.env;
  if (env.GUARDRAIL_SKIP_SESSION_CONTEXT === "1") {
    return null;
  }

  const absRoot = path.resolve(projectRoot);
  const pkgPath = path.join(absRoot, "package.json");
  if (!fs.existsSync(pkgPath)) {
    return null;
  }

  let pkg;
  try {
    pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  } catch {
    return null;
  }
  if (!pkg || typeof pkg !== "object") {
    return null;
  }

  // 1. Package manager
  let pm = "npm";
  if (typeof pkg.packageManager === "string" && pkg.packageManager.trim()) {
    pm = pkg.packageManager.split("@")[0];
  } else {
    for (const [lockfile, candidate] of LOCKFILE_TO_PM) {
      if (fs.existsSync(path.join(absRoot, lockfile))) {
        pm = candidate;
        break;
      }
    }
  }

  // 2. Stack versions
  const allDeps = {
    ...(pkg.dependencies && typeof pkg.dependencies === "object" ? pkg.dependencies : {}),
    ...(pkg.devDependencies && typeof pkg.devDependencies === "object" ? pkg.devDependencies : {}),
  };
  const detectedStack = [];
  for (const dep of TRACKED_DEPS) {
    if (typeof allDeps[dep] === "string") {
      detectedStack.push(`${dep}@${allDeps[dep]}`);
    }
  }

  // 3. Scripts
  const scriptsObj = pkg.scripts && typeof pkg.scripts === "object" ? pkg.scripts : {};
  const scriptNames = Object.keys(scriptsObj);
  const orderedScripts = [
    ...PRIORITY_SCRIPTS.filter((s) => s in scriptsObj),
    ...scriptNames.filter((s) => !PRIORITY_SCRIPTS.includes(s)),
  ].slice(0, 10);

  // 4. tsconfig layout
  let tsconfigNote = "none";
  const tsconfigPath = path.join(absRoot, "tsconfig.json");
  if (fs.existsSync(tsconfigPath)) {
    try {
      const parsed = parseJsoncLoose(fs.readFileSync(tsconfigPath, "utf8"));
      if (
        Array.isArray(parsed?.references) &&
        parsed.references.length > 0 &&
        Array.isArray(parsed?.files) &&
        parsed.files.length === 0
      ) {
        const refs = parsed.references
          .map((r) => (typeof r?.path === "string" ? r.path : null))
          .filter(Boolean);
        tsconfigNote = `solution-style (${refs.join(", ")})`;
      } else {
        const flags = [];
        if (parsed?.compilerOptions?.strict === true) flags.push("strict");
        if (parsed?.compilerOptions?.erasableSyntaxOnly === true) flags.push("erasableSyntaxOnly");
        tsconfigNote = flags.length > 0 ? `standard (${flags.join(", ")})` : "standard";
      }
    } catch {
      tsconfigNote = "present";
    }
  }

  // 5. Folder layout
  const layoutParts = [];
  for (const rel of ["src/app", "src/features", "src/shared"]) {
    if (fs.existsSync(path.join(absRoot, rel))) {
      layoutParts.push(`${rel}/`);
    }
  }
  const layoutNote =
    layoutParts.length > 0
      ? layoutParts.join(", ")
      : fs.existsSync(path.join(absRoot, "src"))
        ? "src/ (custom/brownfield)"
        : "no src/ directory";

  const lines = [
    `Workspace snapshot (${pkg.name ?? path.basename(absRoot)}):`,
    `- Package manager: ${pm}`,
    `- Scripts: ${orderedScripts.length > 0 ? orderedScripts.join(", ") : "none"}`,
    `- Stack: ${detectedStack.length > 0 ? detectedStack.join(", ") : "none detected"}`,
    `- TypeScript config: ${tsconfigNote} | Layout: ${layoutNote}`,
  ];

  return lines.join("\n");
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
  let payload = {};
  try {
    const raw = (await readStdin()).trim();
    if (raw) {
      payload = JSON.parse(raw);
    }
  } catch {
    payload = {};
  }

  const projectRoot = process.env.CLAUDE_PROJECT_DIR || payload?.cwd || process.cwd();
  const context = buildSessionContext(projectRoot);
  if (context) {
    process.stdout.write(
      `${JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "SessionStart",
          additionalContext: context,
        },
      })}\n`,
    );
  }
  process.exit(0);
}

if (isDirectExecution()) {
  main().catch(() => process.exit(0));
}
