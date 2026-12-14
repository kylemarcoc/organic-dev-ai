#!/usr/bin/env node
/**
 * Deterministic Rule-Kit Validator for organic-dev-ai
 *
 * Enforces repository invariants defined in CLAUDE.md and README.md:
 * - CLAUDE.md stays concise (< 150 lines)
 * - `.claude/rules/*.md` stay within size budgets (10-100 lines) and have a top-level `#` heading
 * - `core-workflow.md` remains unscoped (no frontmatter)
 * - Scoped rules use valid YAML frontmatter with `paths:` (never `globs:`), double-quoted non-empty globs, and no duplicates
 * - `.claude/skills/<name>/SKILL.md` files use valid Agent Skills / Claude Code frontmatter (`name` matching folder, `description`) within size budgets
 * - `CLAUDE.md` indexes and `README.md` stay synchronized with `.claude/rules/*.md` and `.claude/skills/<name>/SKILL.md`
 * - `.claude/settings.json` has valid hook definitions and every referenced hook script exists on disk
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const CLAUDE_MD_MAX_LINES = 149;
const RULE_MIN_LINES = 10;
const RULE_MAX_LINES = 100;
const SKILL_MIN_LINES = 15;
const SKILL_MAX_LINES = 250;
const AGENT_MIN_LINES = 10;
const AGENT_MAX_LINES = 150;
const SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SKILL_NAME_MAX_LEN = 64;
const SKILL_DESC_MAX_LEN = 1024;
const MATCHERLESS_HOOK_EVENTS = new Set(["SessionStart", "Stop", "SubagentStop"]);
const ALLOWED_AGENT_FRONTMATTER_KEYS = new Set([
  "name",
  "description",
  "tools",
  "disallowedTools",
  "model",
  "permissionMode",
  "skills",
  "maxTurns",
]);
const ALLOWED_SKILL_FRONTMATTER_KEYS = new Set([
  "name",
  "description",
  "argument-hint",
  "disable-model-invocation",
  "user-invocable",
  "allowed-tools",
  "model",
  "context",
  "agent",
  "license",
  "compatibility",
  "when_to_use",
]);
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
      if (!MATCHERLESS_HOOK_EVENTS.has(eventName)) {
        if (typeof entry.matcher !== "string" || !entry.matcher.trim()) {
          errors.push(`${settingsRel} — \`hooks.${eventName}[${idx}].matcher\` must be a non-empty string.`);
        }
      } else if (entry.matcher !== undefined && typeof entry.matcher !== "string") {
        errors.push(`${settingsRel} — \`hooks.${eventName}[${idx}].matcher\` must be a string when provided.`);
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
 * Strips matching single or double quotes from a YAML scalar string.
 * @param {string} value
 * @returns {string}
 */
function stripYamlQuotes(value) {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

/**
 * Validates YAML frontmatter of a `.claude/skills/<name>/SKILL.md` file.
 * @param {string} relPath
 * @param {string} dirName
 * @param {string[]} lines
 * @param {string[]} errors
 */
function validateSkillFrontmatter(relPath, dirName, lines, errors) {
  if (lines[0]?.trim() !== "---") {
    errors.push(`${relPath}:1 — Skill must begin with YAML frontmatter (\`---\`).`);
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
  /** @type {Map<string, string>} */
  const fields = new Map();
  let currentBlockKey = null;
  let currentBlockParts = [];

  const flushBlock = () => {
    if (currentBlockKey !== null) {
      fields.set(currentBlockKey, currentBlockParts.join(" ").trim());
      currentBlockKey = null;
      currentBlockParts = [];
    }
  };

  for (let i = 0; i < fmLines.length; i += 1) {
    const lineNum = i + 2;
    const raw = fmLines[i];
    const trimmed = raw.trim();

    if (currentBlockKey !== null) {
      if (!trimmed) {
        continue;
      }
      if (/^\s+/.test(raw)) {
        currentBlockParts.push(trimmed);
        continue;
      }
      flushBlock();
    }

    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }

    const keyMatch = raw.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!keyMatch) {
      errors.push(`${relPath}:${lineNum} — Unexpected frontmatter line: \`${trimmed}\`.`);
      continue;
    }

    const key = keyMatch[1];
    const rest = keyMatch[2].trim();

    if (!ALLOWED_SKILL_FRONTMATTER_KEYS.has(key)) {
      errors.push(`${relPath}:${lineNum} — Unsupported skill frontmatter key \`${key}:\`.`);
      continue;
    }

    if (fields.has(key)) {
      errors.push(`${relPath}:${lineNum} — Duplicate frontmatter key \`${key}:\`.`);
      continue;
    }

    if (rest === "" || /^[>|][+-]?$/.test(rest)) {
      currentBlockKey = key;
      currentBlockParts = [];
      continue;
    }

    fields.set(key, stripYamlQuotes(rest));
  }

  flushBlock();

  const nameVal = fields.get("name");
  if (!nameVal) {
    errors.push(`${relPath} — Missing required \`name:\` field in YAML frontmatter.`);
  } else {
    if (!SKILL_NAME_RE.test(nameVal) || nameVal.length > SKILL_NAME_MAX_LEN) {
      errors.push(
        `${relPath} — Skill \`name\` (\`${nameVal}\`) must be lowercase kebab-case (max ${SKILL_NAME_MAX_LEN} chars).`,
      );
    }
    if (nameVal !== dirName) {
      errors.push(
        `${relPath} — Skill \`name\` (\`${nameVal}\`) must match parent directory name (\`${dirName}\`).`,
      );
    }
  }

  const descVal = fields.get("description");
  if (!descVal) {
    errors.push(`${relPath} — Missing required non-empty \`description:\` field in YAML frontmatter.`);
  } else if (descVal.length > SKILL_DESC_MAX_LEN) {
    errors.push(
      `${relPath} — Skill \`description\` exceeds ${SKILL_DESC_MAX_LEN} characters (${descVal.length}).`,
    );
  }

  for (const boolKey of ["disable-model-invocation", "user-invocable"]) {
    if (fields.has(boolKey)) {
      const val = fields.get(boolKey);
      if (val !== "true" && val !== "false") {
        errors.push(`${relPath} — Skill \`${boolKey}\` must be \`true\` or \`false\` (got \`${val}\`).`);
      }
    }
  }
}

/**
 * Validates `.claude/skills/<name>/SKILL.md` files and their sync with CLAUDE.md / README.md.
 * @param {string} rootDir
 * @param {string} claudeContent
 * @param {string} readmeContent
 * @param {string[]} errors
 * @returns {string[]}
 */
function validateSkills(rootDir, claudeContent, readmeContent, errors) {
  const skillsDir = path.join(rootDir, ".claude", "skills");
  const checkedSkills = [];
  const diskSkillFiles = new Set();

  if (fs.existsSync(skillsDir)) {
    const entries = fs
      .readdirSync(skillsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();

    for (const dirName of entries) {
      const relPath = `.claude/skills/${dirName}/SKILL.md`;
      const absPath = path.join(skillsDir, dirName, "SKILL.md");

      if (!SKILL_NAME_RE.test(dirName) || dirName.length > SKILL_NAME_MAX_LEN) {
        errors.push(
          `.claude/skills/${dirName} — Skill directory name must be lowercase kebab-case (max ${SKILL_NAME_MAX_LEN} chars).`,
        );
      }

      if (!fs.existsSync(absPath)) {
        errors.push(`${relPath} — Missing required \`SKILL.md\` file.`);
        continue;
      }

      diskSkillFiles.add(relPath);
      checkedSkills.push(relPath);

      const content = fs.readFileSync(absPath, "utf8");
      const lines = splitLines(content);

      if (lines.length < SKILL_MIN_LINES || lines.length > SKILL_MAX_LINES) {
        errors.push(
          `${relPath} — Line count (${lines.length}) must be between ${SKILL_MIN_LINES} and ${SKILL_MAX_LINES}.`,
        );
      }

      if (!lines.some((l) => /^#\s+\S/.test(l))) {
        errors.push(`${relPath} — Missing top-level \`# Heading\`.`);
      }

      validateSkillFrontmatter(relPath, dirName, lines, errors);

      const scriptRefs = new Set(
        [...content.matchAll(/\.claude\/skills\/([A-Za-z0-9._-]+)\/scripts\/([A-Za-z0-9._-]+)/g)].map(
          (m) => `.claude/skills/${m[1]}/scripts/${m[2]}`,
        ),
      );
      for (const scriptRel of scriptRefs) {
        const scriptAbs = path.join(rootDir, scriptRel);
        if (!fs.existsSync(scriptAbs)) {
          errors.push(`${relPath} — Referenced skill script does not exist: \`${scriptRel}\`.`);
        }
      }

      if (readmeContent && !readmeContent.includes(dirName)) {
        errors.push(`README.md — Repository layout/guide does not list skill \`${dirName}\`.`);
      }
    }
  }

  if (claudeContent) {
    const indexedSkills = new Set(
      [...claudeContent.matchAll(/`(\.claude\/skills\/[A-Za-z0-9._-]+\/SKILL\.md)`/g)].map(
        (m) => m[1],
      ),
    );

    for (const skillRel of diskSkillFiles) {
      if (!indexedSkills.has(skillRel)) {
        errors.push(`CLAUDE.md — Reusable Skills index is missing \`${skillRel}\`.`);
      }
    }

    for (const ref of indexedSkills) {
      if (!diskSkillFiles.has(ref)) {
        errors.push(`CLAUDE.md — Reusable Skills index references missing file \`${ref}\`.`);
      }
    }
  }

  return checkedSkills;
}

/**
 * Validates YAML frontmatter of a `.claude/agents/<name>.md` subagent file.
 * @param {string} relPath
 * @param {string} expectedName
 * @param {string[]} lines
 * @param {string[]} errors
 */
function validateAgentFrontmatter(relPath, expectedName, lines, errors) {
  if (lines[0]?.trim() !== "---") {
    errors.push(`${relPath}:1 — Subagent must begin with YAML frontmatter (\`---\`).`);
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
  const fields = new Map();
  for (let i = 0; i < fmLines.length; i += 1) {
    const lineNum = i + 2;
    const raw = fmLines[i];
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const keyMatch = raw.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!keyMatch) {
      errors.push(`${relPath}:${lineNum} — Unexpected frontmatter line: \`${trimmed}\`.`);
      continue;
    }
    const key = keyMatch[1];
    const rest = keyMatch[2].trim();
    if (!ALLOWED_AGENT_FRONTMATTER_KEYS.has(key)) {
      errors.push(`${relPath}:${lineNum} — Unsupported subagent frontmatter key \`${key}:\`.`);
      continue;
    }
    if (fields.has(key)) {
      errors.push(`${relPath}:${lineNum} — Duplicate frontmatter key \`${key}:\`.`);
      continue;
    }
    fields.set(key, stripYamlQuotes(rest));
  }

  const nameVal = fields.get("name");
  if (!nameVal) {
    errors.push(`${relPath} — Missing required \`name:\` field in YAML frontmatter.`);
  } else {
    if (!SKILL_NAME_RE.test(nameVal) || nameVal.length > SKILL_NAME_MAX_LEN) {
      errors.push(`${relPath} — Subagent \`name\` (\`${nameVal}\`) must be lowercase kebab-case.`);
    }
    if (nameVal !== expectedName) {
      errors.push(`${relPath} — Subagent \`name\` (\`${nameVal}\`) must match filename (\`${expectedName}\`).`);
    }
  }

  const descVal = fields.get("description");
  if (!descVal) {
    errors.push(`${relPath} — Missing required non-empty \`description:\` field in YAML frontmatter.`);
  }

  const maxTurnsVal = fields.get("maxTurns");
  if (maxTurnsVal !== undefined && !/^[1-9]\d*$/.test(maxTurnsVal)) {
    errors.push(`${relPath} — Subagent \`maxTurns\` (\`${maxTurnsVal}\`) must be a positive integer.`);
  }
}

/**
 * Validates optional specialized subagents in `.claude/agents/*.md` and their index sync.
 * @param {string} rootDir
 * @param {string} claudeContent
 * @param {string} readmeContent
 * @param {string[]} errors
 * @returns {string[]}
 */
function validateAgents(rootDir, claudeContent, readmeContent, errors) {
  const agentsDir = path.join(rootDir, ".claude", "agents");
  const checkedAgents = [];
  const diskAgentFiles = new Set();

  if (fs.existsSync(agentsDir)) {
    const entries = fs
      .readdirSync(agentsDir, { withFileTypes: true })
      .filter((d) => d.isFile() && d.name.endsWith(".md"))
      .map((d) => d.name)
      .sort();

    for (const fileName of entries) {
      const baseName = fileName.slice(0, -3);
      const relPath = `.claude/agents/${fileName}`;
      const absPath = path.join(agentsDir, fileName);

      if (!SKILL_NAME_RE.test(baseName) || baseName.length > SKILL_NAME_MAX_LEN) {
        errors.push(`${relPath} — Subagent filename must be lowercase kebab-case.`);
      }

      diskAgentFiles.add(relPath);
      checkedAgents.push(relPath);

      const content = fs.readFileSync(absPath, "utf8");
      const lines = splitLines(content);

      if (lines.length < AGENT_MIN_LINES || lines.length > AGENT_MAX_LINES) {
        errors.push(
          `${relPath} — Line count (${lines.length}) must be between ${AGENT_MIN_LINES} and ${AGENT_MAX_LINES}.`,
        );
      }

      if (!lines.some((l) => /^#\s+\S/.test(l))) {
        errors.push(`${relPath} — Missing top-level \`# Heading\`.`);
      }

      validateAgentFrontmatter(relPath, baseName, lines, errors);

      if (readmeContent && !readmeContent.includes(fileName)) {
        errors.push(`README.md — Repository layout/guide does not list subagent \`${fileName}\`.`);
      }
    }
  }

  if (claudeContent) {
    const indexedAgents = new Set(
      [...claudeContent.matchAll(/`(\.claude\/agents\/[A-Za-z0-9._-]+\.md)`/g)].map((m) => m[1]),
    );

    for (const agentRel of diskAgentFiles) {
      if (!indexedAgents.has(agentRel)) {
        errors.push(`CLAUDE.md — Specialized Subagents index is missing \`${agentRel}\`.`);
      }
    }

    for (const ref of indexedAgents) {
      if (!diskAgentFiles.has(ref)) {
        errors.push(`CLAUDE.md — Specialized Subagents index references missing file \`${ref}\`.`);
      }
    }
  }

  return checkedAgents;
}

/**
 * Validates the entire guardrails kit repository rooted at `rootDir`.
 * @param {string} rootDir
 * @returns {{ ok: boolean, errors: string[], checkedRules: string[], checkedSkills: string[], checkedAgents: string[], checkedHooks: string[], checkedTemplates: string[] }}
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

  // 5. Validate optional reusable skills in .claude/skills/<name>/SKILL.md
  const checkedSkills = validateSkills(rootDir, claudeContent, readmeContent, errors);

  // 5b. Validate optional specialized subagents in .claude/agents/*.md
  const checkedAgents = validateAgents(rootDir, claudeContent, readmeContent, errors);

  // 6. Validate .claude/settings.json and hook scripts
  const checkedHooks = validateSettingsJson(rootDir, errors);

  // 7. Validate optional starter templates
  const checkedTemplates = validateTemplates(rootDir, readmeContent, errors);

  return {
    ok: errors.length === 0,
    errors,
    checkedRules,
    checkedSkills,
    checkedAgents,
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
    `Rule-kit validation passed (${result.checkedRules.length} rule files, ${result.checkedSkills.length} skills, ${result.checkedAgents.length} subagents, ${result.checkedHooks.length} hook scripts, ${result.checkedTemplates.length} templates verified).\n`,
  );
  process.exit(0);
}
