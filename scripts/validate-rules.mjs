#!/usr/bin/env node
/**
 * Deterministic Rule-Kit Validator for organic-dev-ai
 *
 * Enforces repository invariants defined in CLAUDE.md and README.md:
 * - CLAUDE.md stays concise (< 150 lines)
 * - `.claude/rules/*.md` stay within size budgets (10-100 lines) and have a top-level `#` heading
 * - `core-workflow.md` remains unscoped (no frontmatter)
 * - Scoped rules use valid YAML frontmatter with `paths:` (never `globs:`), double-quoted non-empty globs, and no duplicates
 * - `CLAUDE.md` Guardrail Index and `README.md` stay synchronized with `.claude/rules/*.md`
 * - `.claude/settings.json` has valid hook definitions and every referenced hook script exists on disk
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const CLAUDE_MD_MAX_LINES = 149;
const RULE_MIN_LINES = 10;
const RULE_MAX_LINES = 100;
const UNSCOPED_RULES = new Set(["core-workflow.md"]);

function splitLines(content) {
  const normalized = content.replace(/\r\n/g, "\n").replace(/\n$/, "");
  return normalized ? normalized.split("\n") : [];
}

/**
 * Validates YAML frontmatter of a scoped rule file.
 * @param {string} relPath
 * @param {string[]} lines
 * @param {string[]} errors
 */
function validateScopedFrontmatter(relPath, lines, errors) {
  if (lines[0]?.trim() !== "---") {
    errors.push(`${relPath}:1 — Scoped rule must begin with YAML frontmatter (\`---\`).`);
    return;
  }

  let endIdx = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i].trim() === "---") {
      endIdx = i;
      break;
    }
  }

  if (endIdx === -1) {
    errors.push(`${relPath}:1 — Unterminated YAML frontmatter (missing closing \`---\`).`);
    return;
  }

  const fmLines = lines.slice(1, endIdx);
  let sawPathsKey = false;
  let inPathsList = false;
  const seenGlobs = new Set();

  for (let i = 0; i < fmLines.length; i += 1) {
    const lineNum = i + 2;
    const raw = fmLines[i];
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }

    if (/^globs\s*:/i.test(trimmed)) {
      errors.push(
        `${relPath}:${lineNum} — Invalid frontmatter key \`globs:\`; Claude Code requires \`paths:\`.`,
      );
      inPathsList = false;
      continue;
    }

    if (/^paths\s*:\s*$/.test(trimmed)) {
      if (sawPathsKey) {
        errors.push(`${relPath}:${lineNum} — Duplicate \`paths:\` key in frontmatter.`);
      }
      sawPathsKey = true;
      inPathsList = true;
      continue;
    }

    if (/^[A-Za-z0-9_-]+\s*:/.test(raw)) {
      const keyName = raw.split(":")[0].trim();
      errors.push(
        `${relPath}:${lineNum} — Unsupported frontmatter key \`${keyName}:\`; scoped rules should declare \`paths:\` only.`,
      );
      inPathsList = false;
      continue;
    }

    if (inPathsList && /^\s*-\s+/.test(raw)) {
      const quoted = raw.match(/^\s*-\s+"([^"]+)"\s*$/);
      if (!quoted) {
        errors.push(
          `${relPath}:${lineNum} — \`paths:\` entry must be a double-quoted non-empty glob string (got \`${trimmed}\`).`,
        );
        continue;
      }
      const glob = quoted[1].trim();
      if (!glob) {
        errors.push(`${relPath}:${lineNum} — \`paths:\` entry cannot be blank.`);
        continue;
      }
      if (seenGlobs.has(glob)) {
        errors.push(`${relPath}:${lineNum} — Duplicate glob pattern \`"${glob}"\` in \`paths:\`.`);
        continue;
      }
      seenGlobs.add(glob);
      continue;
    }

    errors.push(`${relPath}:${lineNum} — Unexpected frontmatter line: \`${trimmed}\`.`);
  }

  if (!sawPathsKey) {
    errors.push(`${relPath} — Missing required \`paths:\` key in YAML frontmatter.`);
  } else if (seenGlobs.size === 0) {
    errors.push(`${relPath} — \`paths:\` list must include at least one quoted glob pattern.`);
  }
}

/**
 * Validates `.claude/settings.json` hook declarations and referenced scripts.
 * @param {string} rootDir
 * @param {string[]} errors
 * @returns {string[]}
 */
function validateSettingsJson(rootDir, errors) {
  const settingsRel = ".claude/settings.json";
  const settingsPath = path.join(rootDir, settingsRel);
  const checkedHooks = [];

  if (!fs.existsSync(settingsPath)) {
    errors.push(`${settingsRel} — Missing required Claude Code hooks configuration.`);
    return checkedHooks;
  }

  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
  } catch (err) {
    errors.push(`${settingsRel} — Invalid JSON: ${err instanceof Error ? err.message : String(err)}`);
    return checkedHooks;
  }

  if (!parsed || typeof parsed !== "object" || !parsed.hooks || typeof parsed.hooks !== "object") {
    errors.push(`${settingsRel} — Must contain a top-level \`hooks\` object.`);
    return checkedHooks;
  }

  for (const [eventName, entries] of Object.entries(parsed.hooks)) {
    if (!Array.isArray(entries) || entries.length === 0) {
      errors.push(`${settingsRel} — \`hooks.${eventName}\` must be a non-empty array.`);
      continue;
    }

    entries.forEach((entry, idx) => {
      if (!entry || typeof entry !== "object") {
        errors.push(`${settingsRel} — \`hooks.${eventName}[${idx}]\` must be an object.`);
        return;
      }
      if (typeof entry.matcher !== "string" || !entry.matcher.trim()) {
        errors.push(`${settingsRel} — \`hooks.${eventName}[${idx}].matcher\` must be a non-empty string.`);
      }
      if (!Array.isArray(entry.hooks) || entry.hooks.length === 0) {
        errors.push(`${settingsRel} — \`hooks.${eventName}[${idx}].hooks\` must be a non-empty array.`);
        return;
      }

      entry.hooks.forEach((handler, hIdx) => {
        if (!handler || handler.type !== "command" || typeof handler.command !== "string" || !handler.command.trim()) {
          errors.push(
            `${settingsRel} — \`hooks.${eventName}[${idx}].hooks[${hIdx}]\` must specify \`type: "command"\` and a non-empty \`command\`.`,
          );
          return;
        }

        const refMatches = [
          ...handler.command.matchAll(/(?:\$CLAUDE_PROJECT_DIR|\$\{CLAUDE_PROJECT_DIR\})\/([^\s"']+)/g),
        ];
        if (refMatches.length === 0) {
          errors.push(
            `${settingsRel} — \`hooks.${eventName}[${idx}].hooks[${hIdx}].command\` should reference scripts via \`$CLAUDE_PROJECT_DIR/...\`.`,
          );
          return;
        }

        for (const match of refMatches) {
          const scriptRel = match[1];
          const scriptAbs = path.join(rootDir, scriptRel);
          checkedHooks.push(scriptRel);
          if (!fs.existsSync(scriptAbs)) {
            errors.push(
              `${settingsRel} — Referenced hook script does not exist: \`${scriptRel}\`.`,
            );
          }
        }
      });
    });
  }

  return checkedHooks;
}

/**
 * Validates optional starter templates in `templates/` when present.
 * @param {string} rootDir
 * @param {string} readmeContent
 * @param {string[]} errors
 * @returns {string[]}
 */
function validateTemplates(rootDir, readmeContent, errors) {
  const templatesDir = path.join(rootDir, "templates");
  const checkedTemplates = [];

  if (!fs.existsSync(templatesDir)) {
    return checkedTemplates;
  }

  const entries = fs
    .readdirSync(templatesDir, { withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => d.name)
    .sort();

  for (const fileName of entries) {
    const relPath = `templates/${fileName}`;
    const absPath = path.join(templatesDir, fileName);
    checkedTemplates.push(relPath);

    const content = fs.readFileSync(absPath, "utf8");
    if (!content.trim()) {
      errors.push(`${relPath} — Template file must not be empty.`);
      continue;
    }

    if (fileName.endsWith(".json")) {
      let parsed;
      try {
        parsed = JSON.parse(content);
      } catch (err) {
        errors.push(
          `${relPath} — Invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
        );
        continue;
      }

      if (fileName.startsWith("tsconfig")) {
        if (parsed?.compilerOptions?.strict !== true) {
          errors.push(`${relPath} — TypeScript template must enable \`compilerOptions.strict: true\`.`);
        }
        if (parsed?.compilerOptions?.noEmit !== true) {
          errors.push(`${relPath} — TypeScript template must enable \`compilerOptions.noEmit: true\`.`);
        }
      }
    }

    if (readmeContent && !readmeContent.includes(fileName)) {
      errors.push(`README.md — Repository layout/guide does not list \`${fileName}\`.`);
    }
  }

  return checkedTemplates;
}

/**
 * Validates the entire guardrails kit repository rooted at `rootDir`.
 * @param {string} rootDir
 * @returns {{ ok: boolean, errors: string[], checkedRules: string[], checkedHooks: string[], checkedTemplates: string[] }}
 */
export function validateRepository(rootDir) {
  const errors = [];
  const checkedRules = [];

  // 1. Validate CLAUDE.md
  const claudePath = path.join(rootDir, "CLAUDE.md");
  let claudeContent = "";
  if (!fs.existsSync(claudePath)) {
    errors.push("CLAUDE.md — Missing repository entry point.");
  } else {
    claudeContent = fs.readFileSync(claudePath, "utf8");
    const claudeLines = splitLines(claudeContent);
    if (claudeLines.length > CLAUDE_MD_MAX_LINES) {
      errors.push(
        `CLAUDE.md — Exceeds ${CLAUDE_MD_MAX_LINES}-line limit (${claudeLines.length} lines).`,
      );
    }
  }

  // 2. Validate README.md existence
  const readmePath = path.join(rootDir, "README.md");
  let readmeContent = "";
  if (!fs.existsSync(readmePath)) {
    errors.push("README.md — Missing repository guide.");
  } else {
    readmeContent = fs.readFileSync(readmePath, "utf8");
  }

  // 3. Validate .claude/rules/*.md
  const rulesDir = path.join(rootDir, ".claude", "rules");
  const diskRuleFiles = new Set();

  if (!fs.existsSync(rulesDir)) {
    errors.push(".claude/rules — Directory is missing.");
  } else {
    const entries = fs
      .readdirSync(rulesDir, { withFileTypes: true })
      .filter((d) => d.isFile() && d.name.endsWith(".md"))
      .map((d) => d.name)
      .sort();

    if (entries.length === 0) {
      errors.push(".claude/rules — Must contain at least one `.md` rule file.");
    }

    for (const fileName of entries) {
      const relPath = `.claude/rules/${fileName}`;
      diskRuleFiles.add(relPath);
      checkedRules.push(relPath);

      const content = fs.readFileSync(path.join(rulesDir, fileName), "utf8");
      const lines = splitLines(content);

      if (lines.length < RULE_MIN_LINES || lines.length > RULE_MAX_LINES) {
        errors.push(
          `${relPath} — Line count (${lines.length}) must be between ${RULE_MIN_LINES} and ${RULE_MAX_LINES}.`,
        );
      }

      if (!lines.some((l) => /^#\s+\S/.test(l))) {
        errors.push(`${relPath} — Missing top-level \`# Heading\`.`);
      }

      if (UNSCOPED_RULES.has(fileName)) {
        if (lines[0]?.trim() === "---") {
          errors.push(
            `${relPath}:1 — Unscoped rule \`${fileName}\` must not declare YAML frontmatter.`,
          );
        }
      } else {
        validateScopedFrontmatter(relPath, lines, errors);
      }
    }
  }

  // 4. Cross-file sync between CLAUDE.md, README.md, and .claude/rules/
  if (claudeContent) {
    const indexedInClaude = new Set(
      [...claudeContent.matchAll(/`(\.claude\/rules\/[A-Za-z0-9._-]+\.md)`/g)].map((m) => m[1]),
    );

    for (const ruleRel of diskRuleFiles) {
      if (!indexedInClaude.has(ruleRel)) {
        errors.push(`CLAUDE.md — Guardrail Index is missing \`${ruleRel}\`.`);
      }
    }

    for (const ref of indexedInClaude) {
      if (!diskRuleFiles.has(ref)) {
        errors.push(`CLAUDE.md — Guardrail Index references missing file \`${ref}\`.`);
      }
    }
  }

  if (readmeContent) {
    for (const ruleRel of diskRuleFiles) {
      const baseName = path.posix.basename(ruleRel);
      if (!readmeContent.includes(baseName)) {
        errors.push(`README.md — Repository layout/guide does not list \`${baseName}\`.`);
      }
    }
  }

  // 5. Validate .claude/settings.json and hook scripts
  const checkedHooks = validateSettingsJson(rootDir, errors);

  // 6. Validate optional starter templates
  const checkedTemplates = validateTemplates(rootDir, readmeContent, errors);

  return {
    ok: errors.length === 0,
    errors,
    checkedRules,
    checkedHooks,
    checkedTemplates,
  };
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

if (isDirectExecution()) {
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const result = validateRepository(rootDir);

  if (!result.ok) {
    process.stderr.write("Rule-kit validation failed:\n");
    for (const err of result.errors) {
      process.stderr.write(`  - ${err}\n`);
    }
    process.exit(1);
  }

  process.stdout.write(
    `Rule-kit validation passed (${result.checkedRules.length} rule files, ${result.checkedHooks.length} hook scripts, ${result.checkedTemplates.length} templates verified).\n`,
  );
  process.exit(0);
}
