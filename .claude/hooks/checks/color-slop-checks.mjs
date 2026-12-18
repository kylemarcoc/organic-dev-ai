/**
 * AI-slop color combination checks (`tailwind-css.md`), all Tier 1 blocks under one rule ID,
 * `no-ai-slop-colors`; `guardrail-ignore no-ai-slop-colors: <reason>` exempts a documented brand palette.
 * At most one finding per line, in this order:
 *
 * 1. Gradient text: `bg-clip-text` + `text-transparent` over a gradient, or CSS `background-clip: text`
 *    in a rule with a gradient background.
 * 2. Purple gradient: two or more stops of different hues, all in the cyan-to-rose arc, at least one
 *    indigo/violet/purple/fuchsia (`from-indigo-500 to-purple-600`, `linear-gradient(#667eea, #764ba2)`).
 * 3. Neon on near-black: a near-black background (`bg-black`, neutral `-900`/`-950`, channels <= 45)
 *    with a neon accent (cyan, lime, green, pink, yellow, ...) on the same line or CSS rule.
 * 4. Colored glow: `shadow-<hue>-*`, `drop-shadow-<hue>-*`, `text-shadow-<hue>-*`, or a zero-offset
 *    `box-shadow`/`text-shadow` with blur >= 8px in a saturated color.
 * 5. Pure black and white: `bg-black` + `text-white` (no opacity modifier) or `#000` + `#fff` in one rule.
 * 6. Indigo/violet/purple accent: palette utilities in those families, `var(--color-indigo-*)`, or the
 *    Tailwind default hex values for them.
 *
 * Sources for the list: Pixelslop "AI Slop Pattern Catalog", the Laith0003/ux-skill "Anti AI slop ban
 * list", Refero's anti-ai-slop.md, and two dev.to posts (alanwest on `indigo-500`, Raxxo on dark mode).
 *
 * Scans JSX/TSX, HTML, and CSS; the caller skips test and story files. Class checks work per line,
 * so a class list split across lines is only partly seen.
 */

/** Tailwind palette families with a representative hue (degrees) for the 500 shade. */
export const TAILWIND_COLOR_HUES = {
  slate: 215,
  gray: 220,
  zinc: 240,
  neutral: 0,
  stone: 25,
  red: 0,
  orange: 25,
  amber: 40,
  yellow: 50,
  lime: 85,
  green: 140,
  emerald: 155,
  teal: 172,
  cyan: 190,
  sky: 200,
  blue: 220,
  indigo: 239,
  violet: 258,
  purple: 271,
  fuchsia: 292,
  pink: 330,
  rose: 350,
};
export const TAILWIND_COLOR_FAMILIES = Object.keys(TAILWIND_COLOR_HUES);

const NEUTRAL_FAMILIES = new Set(["slate", "gray", "zinc", "neutral", "stone"]);
const PURPLE_FAMILIES = new Set(["indigo", "violet", "purple"]);
const NEON_FAMILIES = new Set(["cyan", "sky", "lime", "green", "emerald", "yellow", "pink", "fuchsia", "purple", "violet"]);
const SHADE_LIGHTNESS = { 50: 0.97, 100: 0.94, 200: 0.88, 300: 0.8, 400: 0.68, 500: 0.58, 600: 0.5, 700: 0.42, 800: 0.35, 900: 0.28, 950: 0.18 };

// Tailwind v3 default hex values for indigo/violet/purple 400-700, plus the "AI default" #667eea/#764ba2 pair.
const PURPLE_ACCENT_HEX_RE =
  /(?<![\w&])#(?:818cf8|6366f1|4f46e5|4338ca|a78bfa|8b5cf6|7c3aed|6d28d9|c084fc|a855f7|9333ea|7e22ce|667eea|764ba2)\b/i;
const PURPLE_ACCENT_VAR_RE = /var\(\s*--color-(?:indigo|violet|purple)-\d{2,3}\s*\)/;

// One palette or arbitrary-value color utility, with optional variants (`hover:`, `dark:`), `!`, and `/opacity`.
const CLASS_RE =
  /(?<=^|[\s"'`{(,])(?:[\w-]+:)*!?(text-shadow|drop-shadow|bg|text|border(?:-[xytrblse])?|ring|outline|fill|stroke|divide|from|via|to|shadow|decoration|caret|accent)-(?:([a-z]+)-(\d{2,3})|(black|white)|\[([^\]\s]+)\])(\/[\d.]+)?!?(?=$|[\s"'`},)\]])/g;
const GRADIENT_CLASS_RE = /(?<![\w-])(?:bg-gradient-to-[a-z]+|bg-(?:linear|radial|conic)(?:-[\w[\]-]+)?)(?![\w-])/;
const CLIP_TEXT_CLASS_RE = /(?<![\w-])bg-clip-text(?![\w-])/;
const TRANSPARENT_TEXT_CLASS_RE = /(?<![\w-])text-transparent(?![\w-])/;
const GRADIENT_FN_RE = /\b(?:repeating-)?(?:linear|radial|conic)-gradient\(/g;
const COLOR_TOKEN_RE = /(?<![\w&])#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch)\([^()]*\)|var\(\s*--color-[a-z]+-\d{2,3}\s*\)/gi;
const SHADOW_VALUE_RE = /\b(?:box-shadow|text-shadow|boxShadow|textShadow)\s*:\s*["'`]?([^;"'`}]+)/g;
const CSS_DECL_RE = /^\s*(-?-?[a-zA-Z][\w-]*)\s*:\s*(.+?)\s*$/;

const IGNORE_HINT = "or keep a documented brand palette with `guardrail-ignore no-ai-slop-colors: <reason>`";

/**
 * @typedef {{ h: number, s: number, l: number, r: number, g: number, b: number, family?: string, shade?: number }} Color
 */

/**
 * @param {number} r
 * @param {number} g
 * @param {number} b
 * @returns {Color}
 */
function fromRgb(r, g, b) {
  const [rn, gn, bn] = [r / 255, g / 255, b / 255];
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  const d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === rn) h = 60 * (((gn - bn) / d) % 6);
    else if (max === gn) h = 60 * ((bn - rn) / d + 2);
    else h = 60 * ((rn - gn) / d + 4);
  }
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  return { h: (h + 360) % 360, s, l, r, g, b };
}

/**
 * @param {string} family
 * @param {number | null} shade null for black/white
 * @returns {Color | null}
 */
function fromPalette(family, shade) {
  if (family === "black") return { h: 0, s: 0, l: 0, r: 0, g: 0, b: 0, family };
  if (family === "white") return { h: 0, s: 0, l: 1, r: 255, g: 255, b: 255, family };
  const h = TAILWIND_COLOR_HUES[family];
  const l = SHADE_LIGHTNESS[shade];
  if (h === undefined || l === undefined) return null;
  const s = NEUTRAL_FAMILIES.has(family) ? 0.08 : 0.8;
  const v = Math.round(l * 255);
  return { h, s, l, r: v, g: v, b: v, family, shade };
}

/**
 * @param {string} value `50%` or `0.5`
 * @param {number} scale value of 100%
 * @returns {number}
 */
function numberOrPercent(value, scale) {
  return value.endsWith("%") ? (parseFloat(value) / 100) * scale : parseFloat(value);
}

/**
 * @param {number} L 0-1
 * @param {number} C
 * @param {number} H degrees
 * @returns {Color}
 */
function fromOklch(L, C, H) {
  const a = C * Math.cos((H * Math.PI) / 180);
  const b = C * Math.sin((H * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const linear = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  const [r, g, bl] = linear.map((x) => {
    const v = x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055;
    return Math.round(Math.min(1, Math.max(0, v)) * 255);
  });
  return fromRgb(r, g, bl);
}

/**
 * Parses one CSS color token from COLOR_TOKEN_RE.
 * @param {string} token
 * @returns {Color | null}
 */
function parseColor(token) {
  const t = token.trim().toLowerCase();
  if (t.startsWith("#")) {
    const hex = t.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      return fromRgb(...[0, 1, 2].map((i) => parseInt(hex[i] + hex[i], 16)));
    }
    if (hex.length === 6 || hex.length === 8) {
      return fromRgb(...[0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)));
    }
    return null;
  }
  const varMatch = /^var\(\s*--color-([a-z]+)-(\d{2,3})\s*\)$/.exec(t);
  if (varMatch) return fromPalette(varMatch[1], Number(varMatch[2]));
  const fn = /^(rgba?|hsla?|oklch)\(([^()]*)\)$/.exec(t);
  if (!fn) return null;
  const parts = fn[2].split(/[\s,/]+/).filter(Boolean);
  if (parts.length < 3) return null;
  if (fn[1].startsWith("rgb")) {
    const [r, g, b] = parts.slice(0, 3).map((p) => numberOrPercent(p, 255));
    return [r, g, b].every(Number.isFinite) ? fromRgb(r, g, b) : null;
  }
  if (fn[1].startsWith("hsl")) {
    const h = parseFloat(parts[0]);
    const s = numberOrPercent(parts[1], 1) / (parts[1].endsWith("%") ? 1 : 100);
    const l = numberOrPercent(parts[2], 1) / (parts[2].endsWith("%") ? 1 : 100);
    if (![h, s, l].every(Number.isFinite)) return null;
    const v = Math.round(l * 255);
    return { h: ((h % 360) + 360) % 360, s, l, r: v, g: v, b: v };
  }
  const L = numberOrPercent(parts[0], 1);
  const [C, H] = [parseFloat(parts[1]), parseFloat(parts[2])];
  return [L, C, H].every(Number.isFinite) ? fromOklch(L, C, H) : null;
}

/** @param {Color} c */
const isChromatic = (c) => c.s >= 0.35 && c.l >= 0.12 && c.l <= 0.98;
/** @param {Color} c */
const isCoolArc = (c) => isChromatic(c) && (c.h >= 180 || c.h < 10);
/** @param {Color} c */
const isPurpleBand = (c) => isChromatic(c) && c.h >= 235 && c.h < 300;
/** @param {Color} c */
const isNearBlack = (c) =>
  c.family !== undefined
    ? c.family === "black" || (NEUTRAL_FAMILIES.has(c.family) && (c.shade ?? 0) >= 900)
    : Math.max(c.r, c.g, c.b) <= 45;
/** @param {Color} c */
const isNeon = (c) =>
  c.family !== undefined
    ? NEON_FAMILIES.has(c.family) && (c.shade ?? 0) >= 200 && (c.shade ?? 0) <= 500
    : c.s >= 0.7 && c.l >= 0.45 && c.l <= 0.75;
/** @param {Color} c */
const isGlowColor = (c) => c.s >= 0.3 && c.l >= 0.15 && c.l <= 0.9;

/**
 * Smallest angle between two hues.
 * @param {number} a
 * @param {number} b
 */
function hueGap(a, b) {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

/**
 * True when the stops form the purple-into-blue/pink/cyan gradient.
 * @param {Color[]} stops
 */
function isPurpleGradient(stops) {
  if (stops.length < 2 || !stops.every(isCoolArc) || !stops.some(isPurpleBand)) return false;
  return stops.some((a) => stops.some((b) => hueGap(a.h, b.h) >= 12));
}

/**
 * @typedef {{ util: string, token: string, color: Color | null, arbitrary: string | null, opacity: boolean }} ClassHit
 */

/**
 * Color utilities on one line.
 * @param {string} line
 * @returns {ClassHit[]}
 */
function colorClasses(line) {
  const hits = [];
  for (const m of line.matchAll(CLASS_RE)) {
    const [token, util, family, shade, bw, arbitrary, opacity] = m;
    let color = null;
    if (family !== undefined) color = fromPalette(family, Number(shade));
    else if (bw !== undefined) color = fromPalette(bw, null);
    else if (/^#[0-9a-f]{3,8}$/i.test(arbitrary) || /^(?:rgba?|hsla?|oklch)\(/i.test(arbitrary)) {
      color = parseColor(arbitrary.replace(/_/g, " "));
    }
    if (family !== undefined && color === null) continue;
    hits.push({ util, token: token.trim(), color, arbitrary: arbitrary ?? null, opacity: opacity !== undefined });
  }
  return hits;
}

/**
 * Text inside each gradient function call on the line.
 * @param {string} text
 * @returns {string[]}
 */
function gradientArgs(text) {
  const args = [];
  for (const m of text.matchAll(GRADIENT_FN_RE)) {
    let depth = 1;
    let i = m.index + m[0].length;
    const start = i;
    for (; i < text.length && depth > 0; i += 1) {
      if (text[i] === "(") depth += 1;
      else if (text[i] === ")") depth -= 1;
    }
    args.push(text.slice(start, depth === 0 ? i - 1 : i));
  }
  return args;
}

/**
 * @param {string} text
 * @returns {Color[]}
 */
function colorsIn(text) {
  return [...text.matchAll(COLOR_TOKEN_RE)].map((m) => parseColor(m[0])).filter(Boolean);
}

/**
 * Splits on commas outside parentheses.
 * @param {string} value
 * @returns {string[]}
 */
function splitTopLevel(value) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < value.length; i += 1) {
    if (value[i] === "(") depth += 1;
    else if (value[i] === ")") depth -= 1;
    else if (value[i] === "," && depth === 0) {
      parts.push(value.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(value.slice(start));
  return parts;
}

/**
 * True when a `box-shadow`/`text-shadow` value has a zero-offset, blurred, saturated layer.
 * @param {string} value
 */
function isGlowShadow(value) {
  return splitTopLevel(value).some((layer) => {
    const colors = colorsIn(layer);
    if (colors.length === 0 || !isGlowColor(colors[0])) return false;
    const lengths = layer
      .replace(COLOR_TOKEN_RE, " ")
      .replace(/\binset\b/g, " ")
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map((p) => {
        const m = /^(-?[\d.]+)(px|rem|em)?$/.exec(p);
        if (!m) return Number.NaN;
        return parseFloat(m[1]) * (m[2] === "rem" || m[2] === "em" ? 16 : 1);
      });
    return lengths.length >= 3 && lengths[0] === 0 && lengths[1] === 0 && lengths[2] >= 8;
  });
}

const FINDINGS = {
  gradientText: (what) => ({
    message: `${what} is gradient text, a default treatment in generated headlines and metrics.`,
    remediation: `Set the text in one solid color from a token (\`text-ink\`, or \`text-accent\` for emphasis); keep at most one gradient element per page ${IGNORE_HINT}.`,
  }),
  purpleGradient: (what) => ({
    message: `${what} blends indigo, violet, or purple with blue, pink, cyan, or another purple, the gradient that reads as an AI default.`,
    remediation: `Use a solid brand token (\`bg-accent\`); if the design needs a gradient, use two stops of one brand hue defined in \`@theme\` (add the second token first), ${IGNORE_HINT}.`,
  }),
  neonOnBlack: (what) => ({
    message: `${what} puts a neon accent on a near-black background, the default generated dark-mode palette.`,
    remediation: `Use a tinted off-black surface token (such as \`#1f1f21\` for \`--color-surface\` in the dark theme) with one accent color per viewport; make secondary actions ghost buttons (border only), ${IGNORE_HINT}.`,
  }),
  glow: (what) => ({
    message: `${what} is a colored glow, a generated-UI default that competes with the content.`,
    remediation: `Use neutral elevation (\`shadow-sm\`, or \`0 1px 3px rgb(0 0 0 / 0.1)\`) or no shadow, and separate surfaces with tonal steps and borders, ${IGNORE_HINT}.`,
  }),
  blackWhite: (what) => ({
    message: `${what} pairs pure black with pure white, the default generated dark theme.`,
    remediation: `Define off-black and off-white tokens in \`@theme\` (such as \`#1f1f21\` surface and \`#f5f5f7\` text) and use those, ${IGNORE_HINT}.`,
  }),
  purpleAccent: (what) => ({
    message: `${what} uses indigo/violet/purple as the accent, the most common generated-UI color.`,
    remediation: `Take the accent from the product's brand; with no brand color, use blue \`#2563eb\` in place of indigo or teal \`#0d9488\` in place of violet, defined once as \`--color-accent\` in \`@theme\` and used as \`bg-accent\`/\`text-accent\`, ${IGNORE_HINT}.`,
  }),
};

/**
 * First slop-color finding among the Tailwind classes and inline color values of one line.
 * @param {string} line
 * @returns {{ message: string, remediation: string } | null}
 */
function findOnLine(line) {
  const classes = colorClasses(line);
  const stops = classes.filter((c) => ["from", "via", "to"].includes(c.util));
  const hasGradient = stops.length > 0 || GRADIENT_CLASS_RE.test(line) || gradientArgs(line).length > 0;

  if (CLIP_TEXT_CLASS_RE.test(line) && TRANSPARENT_TEXT_CLASS_RE.test(line) && hasGradient) {
    return FINDINGS.gradientText("`bg-clip-text text-transparent` over a gradient");
  }

  const stopColors = stops.map((s) => s.color).filter(Boolean);
  if (isPurpleGradient(stopColors)) {
    return FINDINGS.purpleGradient(`\`${stops.map((s) => s.token).join(" ")}\``);
  }
  for (const args of gradientArgs(line)) {
    if (isPurpleGradient(colorsIn(args))) return FINDINGS.purpleGradient(`The gradient \`${args.trim().slice(0, 60)}\``);
  }

  const darkBg = classes.find((c) => c.util === "bg" && c.color && !c.opacity && isNearBlack(c.color));
  const neon = classes.find((c) => c !== darkBg && !c.util.includes("shadow") && c.color && isNeon(c.color));
  if (darkBg && neon) return FINDINGS.neonOnBlack(`\`${darkBg.token}\` with \`${neon.token}\``);

  const glowClass = classes.find((c) => {
    if (!c.util.includes("shadow")) return false;
    if (c.arbitrary !== null && c.color === null) return isGlowShadow(c.arbitrary.replace(/_/g, " "));
    return c.color !== null && c.color.family !== undefined && isGlowColor(c.color);
  });
  if (glowClass) return FINDINGS.glow(`\`${glowClass.token}\``);
  for (const m of line.matchAll(SHADOW_VALUE_RE)) {
    if (isGlowShadow(m[1])) return FINDINGS.glow(`\`${m[1].trim().slice(0, 60)}\``);
  }

  const black = classes.find((c) => c.util === "bg" && !c.opacity && c.color?.r === 0 && c.color.g === 0 && c.color.b === 0);
  const white = classes.find((c) => c.util === "text" && !c.opacity && c.color?.r === 255 && c.color.g === 255 && c.color.b === 255);
  if (black && white) return FINDINGS.blackWhite(`\`${black.token} ${white.token}\``);

  const purple = classes.find((c) => c.color?.family !== undefined && PURPLE_FAMILIES.has(c.color.family));
  if (purple) return FINDINGS.purpleAccent(`\`${purple.token}\``);
  const literal = PURPLE_ACCENT_HEX_RE.exec(line) ?? PURPLE_ACCENT_VAR_RE.exec(line);
  if (literal) return FINDINGS.purpleAccent(`\`${literal[0]}\``);
  return null;
}

const BLACK_VALUE_RE = /^(?:black|#000(?:000)?)$/i;
const WHITE_VALUE_RE = /^(?:white|#fff(?:fff)?)$/i;

/**
 * Rule-level CSS combinations (gradient text, neon on near-black, black on white) for one `{ ... }` block.
 * @param {Array<{ prop: string, value: string, lineIndex: number }>} decls
 * @returns {{ lineIndex: number, message: string, remediation: string } | null}
 */
function findInCssBlock(decls) {
  const get = (re) => decls.find((d) => re.test(d.prop));
  const clip = decls.find((d) => /^(?:-webkit-)?background-clip$/.test(d.prop) && /\btext\b/.test(d.value));
  const gradientBg = decls.some((d) => /^background(?:-image)?$/.test(d.prop) && gradientArgs(d.value).length > 0);
  if (clip && gradientBg) {
    return { lineIndex: clip.lineIndex, ...FINDINGS.gradientText("`background-clip: text` over a gradient") };
  }

  const bg = get(/^background(?:-color)?$/);
  const fg = decls.filter((d) => /^(?:color|border(?:-color)?|outline(?:-color)?|caret-color|accent-color)$/.test(d.prop));
  if (bg) {
    const bgColors = colorsIn(bg.value);
    const bgValue = bg.value.trim();
    if (bgColors.length === 1 && isNearBlack(bgColors[0])) {
      const neon = fg.find((d) => colorsIn(d.value).some(isNeon));
      if (neon) {
        return { lineIndex: neon.lineIndex, ...FINDINGS.neonOnBlack(`\`${bg.prop}: ${bgValue}\` with \`${neon.prop}: ${neon.value.trim()}\``) };
      }
    }
    const color = get(/^color$/);
    if (BLACK_VALUE_RE.test(bgValue) && color && WHITE_VALUE_RE.test(color.value.trim())) {
      return { lineIndex: color.lineIndex, ...FINDINGS.blackWhite(`\`${bg.prop}: ${bgValue}\` with \`color: ${color.value.trim()}\``) };
    }
  }
  return null;
}

/**
 * Collects `{ ... }` blocks of declarations from comment-masked CSS lines.
 * @param {string[]} codeLines
 * @returns {Array<Array<{ prop: string, value: string, lineIndex: number }>>}
 */
function cssBlocks(codeLines) {
  const blocks = [];
  const stack = [[]];
  for (let i = 0; i < codeLines.length; i += 1) {
    for (const segment of codeLines[i].split(/(?=[{}])|(?<=[{}])/)) {
      if (segment === "{") stack.push([]);
      else if (segment === "}") {
        if (stack.length > 1) blocks.push(stack.pop());
      } else {
        for (const part of segment.split(";")) {
          const decl = CSS_DECL_RE.exec(part);
          // Top-level text is a selector or at-rule; a nested selector such as `a:hover` parses as an
          // unknown property, which no block check reads.
          if (decl && stack.length > 1) {
            stack[stack.length - 1].push({ prop: decl[1].toLowerCase(), value: decl[2], lineIndex: i });
          }
        }
      }
    }
  }
  return blocks;
}

/**
 * Finds AI-slop color combinations.
 * @param {string[]} codeLines comment-masked source lines
 * @param {{ isCss: boolean }} ctx
 * @returns {Array<{ severity: "block", ruleId: string, sourceRule: string, lineIndex: number, message: string, remediation: string }>}
 */
export function findColorSlopIssues(codeLines, { isCss }) {
  const byLine = new Map();
  if (isCss) {
    for (const block of cssBlocks(codeLines)) {
      const hit = findInCssBlock(block);
      if (hit && !byLine.has(hit.lineIndex)) byLine.set(hit.lineIndex, hit);
    }
  }
  for (let i = 0; i < codeLines.length; i += 1) {
    if (byLine.has(i)) continue;
    const hit = findOnLine(codeLines[i]);
    if (hit) byLine.set(i, { lineIndex: i, ...hit });
  }
  return [...byLine.values()]
    .sort((a, b) => a.lineIndex - b.lineIndex)
    .map((hit) => ({ severity: "block", ruleId: "no-ai-slop-colors", sourceRule: "tailwind-css.md", ...hit }));
}
