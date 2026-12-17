#!/usr/bin/env node
/**
 * Deterministic Rendered Viewport Scan for `/check-responsive` (and `/audit-diff`)
 *
 * Loads routes from a running dev/preview server in the target repository's own local Playwright
 * install at several viewport widths, detects responsive breakage that code review cannot see,
 * and saves full-page screenshots for `ui-ux-reviewer`. This kit never installs Playwright: when
 * no local install (or no browser binary) is found, the scan prints `[SKIPPED]` and exits 0.
 *
 * Usage:
 *   node .claude/skills/check-responsive/scripts/viewport-scan.mjs --url <base-url> [route ...] [options]
 *
 * Arguments:
 *   --url <base-url>        http(s) URL of the running app, e.g. http://localhost:5173 (loopback hosts only
 *                           unless --allow-remote is given)
 *   [route ...]             Same-origin paths starting with `/` (default: `/`)
 *
 * Options:
 *   --viewports <list>      Comma-separated CSS widths in px (default: 320,375,768,1280)
 *   --out <dir>             Screenshot directory (default: a new directory in the OS temp dir)
 *   --root <dir>            Repository directory used to find Playwright (default: cwd). Trusted input:
 *                           the scan imports Playwright from that directory's node_modules.
 *   --allow-remote          Allow a non-loopback --url (LAN, preview deploy); only for hosts you trust
 *   --axe                   Also run WCAG 2.2 AA axe scans per route and viewport with the repo's own
 *                           `@axe-core/playwright` (prints a [NOTE] and skips axe when it is not installed)
 *   --json                  Print the result as JSON instead of a text report
 *
 * Checks per route and viewport (widths below 1024px are emulated as touch devices):
 *   [BLOCK] viewport-meta-missing     Layout viewport ignores the device width (no meta viewport)
 *   [BLOCK] viewport-page-overflow    Page scrolls horizontally (scrollWidth > clientWidth + 1px rounding)
 *   [WARN]  viewport-element-overflow Outermost element whose box crosses the viewport edge
 *   [WARN]  viewport-small-target     Visible interactive element under 24x24px (WCAG 2.5.8)
 *   [WARN]  viewport-route-error      Route answered with HTTP 4xx/5xx
 *   [BLOCK] axe-<rule>                With --axe: critical or serious WCAG violation
 *   [WARN]  axe-<rule>                With --axe: moderate or minor WCAG violation
 *
 * Exit codes: 0 = no blocking findings (or skipped), 1 = blocking findings, 2 = usage or load error.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { findNearestUp } from "../../../hooks/post-edit-typecheck-lint.mjs";

export const DEFAULT_VIEWPORTS = [320, 375, 768, 1280];
export const MIN_TARGET_PX = 24;
const MOBILE_MAX_WIDTH = 1023;
const VIEWPORT_HEIGHT = 800;
const MIN_VIEWPORT = 200;
const MAX_VIEWPORT = 3840;
const MAX_ROUTES = 50;
const MAX_ITEMS_PER_CHECK = 10;
const NAV_TIMEOUT_MS = 30_000;
const SETTLE_TIMEOUT_MS = 5_000;
const PLAYWRIGHT_PACKAGES = ["@playwright/test", "playwright", "playwright-core"];
const AXE_PACKAGE = "@axe-core/playwright";
export const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

/** Error raised for bad arguments or an unreachable server (exit code 2). */
export class ViewportScanUsageError extends Error {}

/**
 * Parses CLI arguments.
 * @param {string[]} argv
 * @returns {{ baseUrl: string, routes: string[], viewports: number[], outDir: string | null, rootDir: string, json: boolean, allowRemote: boolean, axe: boolean }}
 */
export function parseViewportArgs(argv) {
  let baseUrl = null;
  const routes = [];
  let viewports = DEFAULT_VIEWPORTS;
  let outDir = null;
  let rootDir = process.cwd();
  let json = false;
  let allowRemote = false;
  let axe = false;

  const takeValue = (i, flag) => {
    const value = argv[i + 1];
    if (!value || value.startsWith("--")) throw new ViewportScanUsageError(`\`${flag}\` requires a value.`);
    return value;
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") {
      json = true;
    } else if (arg === "--allow-remote") {
      allowRemote = true;
    } else if (arg === "--axe") {
      axe = true;
    } else if (arg === "--url") {
      baseUrl = takeValue(i, arg);
      i += 1;
    } else if (arg === "--viewports") {
      viewports = parseViewportList(takeValue(i, arg));
      i += 1;
    } else if (arg === "--out") {
      outDir = path.resolve(takeValue(i, arg));
      i += 1;
    } else if (arg === "--root") {
      rootDir = path.resolve(takeValue(i, arg));
      i += 1;
    } else if (arg.startsWith("-")) {
      throw new ViewportScanUsageError(`Unknown option \`${arg}\`.`);
    } else {
      routes.push(arg);
    }
  }

  if (!baseUrl) throw new ViewportScanUsageError("`--url <base-url>` is required (the running dev server).");
  const base = parseBaseUrl(baseUrl, allowRemote);
  const finalRoutes = routes.length > 0 ? routes : ["/"];
  if (finalRoutes.length > MAX_ROUTES) {
    throw new ViewportScanUsageError(`At most ${MAX_ROUTES} routes may be scanned at once.`);
  }
  for (const route of finalRoutes) resolveRouteUrl(base, route);

  return { baseUrl: base, routes: [...new Set(finalRoutes)], viewports, outDir, rootDir, json, allowRemote, axe };
}

/**
 * @param {string} raw
 * @returns {number[]}
 */
function parseViewportList(raw) {
  const widths = raw.split(",").map((part) => part.trim());
  const parsed = [];
  for (const w of widths) {
    if (!/^\d+$/.test(w)) throw new ViewportScanUsageError(`Invalid viewport width \`${w}\`.`);
    const n = Number(w);
    if (n < MIN_VIEWPORT || n > MAX_VIEWPORT) {
      throw new ViewportScanUsageError(`Viewport width ${n} must be between ${MIN_VIEWPORT} and ${MAX_VIEWPORT}.`);
    }
    parsed.push(n);
  }
  return [...new Set(parsed)].sort((a, b) => a - b);
}

/**
 * Returns true for hosts that always resolve to this machine: `localhost`, `*.localhost`
 * (RFC 6761), `127.0.0.0/8`, and `[::1]`. Expects a WHATWG-normalized `URL#hostname`, so
 * spellings like `127.1` or `0x7f000001` have already been canonicalized to `127.0.0.1`.
 * @param {string} hostname
 */
export function isLoopbackHost(hostname) {
  const host = hostname.toLowerCase();
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "[::1]" ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)
  );
}

/**
 * @param {string} raw
 * @param {boolean} allowRemote
 * @returns {string} Normalized base URL: origin plus any sub-path (Vite `base`), without a trailing slash.
 */
function parseBaseUrl(raw, allowRemote) {
  let url;
  try {
    url = new URL(raw);
  } catch (err) {
    throw new ViewportScanUsageError(`Invalid --url \`${raw}\`.`, { cause: err });
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ViewportScanUsageError(`--url must use http or https, got \`${url.protocol}\`.`);
  }
  if (url.username || url.password) {
    throw new ViewportScanUsageError("--url must not embed credentials.");
  }
  // The scan drives a real browser and saves screenshots, so a prompt-injected URL must not reach
  // internal services or cloud metadata endpoints without an explicit opt-in.
  if (!allowRemote && !isLoopbackHost(url.hostname)) {
    throw new ViewportScanUsageError(
      `--url host \`${url.hostname}\` is not a loopback address (localhost, 127.x, [::1]). Pass --allow-remote only for a host you trust.`,
    );
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

/**
 * Resolves a route against the base origin, rejecting anything that would leave that origin.
 * @param {string} baseUrl
 * @param {string} route
 * @returns {string}
 */
export function resolveRouteUrl(baseUrl, route) {
  // Requiring a single leading slash rules out protocol-relative (`//host`) and absolute URLs.
  if (!/^\/(?!\/)/.test(route) || /[\s\\]/.test(route)) {
    throw new ViewportScanUsageError(`Route \`${route}\` must be a path starting with a single \`/\`.`);
  }
  // Routes are relative to the base URL's sub-path: `--url http://host/app/` + `/dashboard` -> `/app/dashboard`.
  const base = new URL(baseUrl);
  const resolved = new URL(`${base.pathname.replace(/\/+$/, "")}${route}`, base.origin);
  if (resolved.origin !== base.origin) {
    throw new ViewportScanUsageError(`Route \`${route}\` resolves outside ${baseUrl}.`);
  }
  return resolved.href;
}

/**
 * Finds the target repository's own Playwright install, walking upward to the git top level
 * so monorepo packages can use a root install.
 * @param {string} rootDir
 * @returns {{ packageName: string, baseDir: string } | null}
 */
export function findLocalPlaywright(rootDir) {
  const start = path.resolve(rootDir);
  const git = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd: start, encoding: "utf8", timeout: 10_000 });
  const stopDir = git.status === 0 && git.stdout.trim() ? path.resolve(git.stdout.trim()) : start;

  let found = null;
  findNearestUp(start, stopDir, (dir) => {
    for (const packageName of PLAYWRIGHT_PACKAGES) {
      if (fs.existsSync(path.join(dir, "node_modules", ...packageName.split("/"), "package.json"))) {
        found = { packageName, baseDir: dir };
        return true;
      }
    }
    return false;
  });
  return found;
}

/**
 * Finds the target repository's own `@axe-core/playwright` next to (or above) its Playwright install.
 * @param {string} rootDir
 * @returns {string | null} directory whose node_modules holds the package
 */
export function findLocalAxe(rootDir) {
  const start = path.resolve(rootDir);
  const git = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd: start, encoding: "utf8", timeout: 10_000 });
  const stopDir = git.status === 0 && git.stdout.trim() ? path.resolve(git.stdout.trim()) : start;
  let found = null;
  findNearestUp(start, stopDir, (dir) => {
    if (fs.existsSync(path.join(dir, "node_modules", ...AXE_PACKAGE.split("/"), "package.json"))) {
      found = dir;
      return true;
    }
    return false;
  });
  return found;
}

/**
 * Imports `AxeBuilder` from the target repository's install.
 * @param {string} baseDir
 */
export async function loadAxeBuilder(baseDir) {
  const require = createRequire(path.join(baseDir, "package.json"));
  const mod = await import(pathToFileURL(require.resolve(AXE_PACKAGE)).href);
  const AxeBuilder = mod.default?.default ?? mod.default ?? mod.AxeBuilder;
  if (typeof AxeBuilder !== "function") {
    throw new ViewportScanUsageError(`\`${AXE_PACKAGE}\` does not export AxeBuilder.`);
  }
  return AxeBuilder;
}

/**
 * Maps axe violations to findings: critical/serious block, moderate/minor warn.
 * @param {Array<{ id: string, impact?: string | null, help: string, helpUrl?: string, nodes: Array<{ target: unknown[] }> }>} violations
 */
export function classifyAxeViolations(violations) {
  return violations.map((v) => {
    const first = v.nodes[0]?.target?.map(String).join(" ") ?? "";
    return {
      severity: v.impact === "critical" || v.impact === "serious" ? "block" : "warn",
      ruleId: `axe-${v.id}`,
      sourceRule: "accessibility.md",
      key: v.id,
      message: `${v.help} (${v.nodes.length} element(s)${first ? `, e.g. \`${first.slice(0, 80)}\`` : ""}).`,
      remediation: `Fix per ${v.helpUrl ?? "the axe rule docs"} and the matching bullet in \`accessibility.md\`.`,
    };
  });
}

/**
 * Imports the located Playwright package and returns its `chromium` browser type.
 * @param {{ packageName: string, baseDir: string }} located
 */
export async function loadChromium(located) {
  const require = createRequire(path.join(located.baseDir, "package.json"));
  const entry = require.resolve(located.packageName);
  const mod = await import(pathToFileURL(entry).href);
  const chromium = mod.chromium ?? mod.default?.chromium;
  if (!chromium || typeof chromium.launch !== "function") {
    throw new ViewportScanUsageError(`\`${located.packageName}\` does not export a Chromium browser type.`);
  }
  return chromium;
}

/**
 * Runs in the page (serialized by Playwright): must not reference anything outside its body.
 * @param {{ minTarget: number, maxItems: number }} opts
 */
export async function collectPageMetrics(opts) {
  if (document.fonts?.ready) await document.fonts.ready;
  const root = document.documentElement;
  const vw = root.clientWidth;
  const describe = (el) => {
    let s = el.tagName.toLowerCase();
    if (el.id) s += `#${el.id}`;
    const cls = typeof el.className === "string" ? el.className.trim().split(/\s+/).filter(Boolean) : [];
    if (cls.length > 0) s += `.${cls.slice(0, 3).join(".")}${cls.length > 3 ? "…" : ""}`;
    const label = (el.getAttribute("aria-label") || el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 40);
    return label ? `${s} "${label}"` : s;
  };
  const isHidden = (el, cs) =>
    cs.display === "none" || cs.visibility === "hidden" || cs.opacity === "0" || el.closest('[aria-hidden="true"], [inert]') !== null;

  // An ancestor's `overflow` clips an element only when that ancestor is on the element's containing-block
  // chain: an absolute dropdown skips non-positioned wrappers up to its positioned ancestor, and a fixed
  // element escapes everything unless a transform/filter/containment ancestor captures it. `body`/`html`
  // never count: content cut off by `body { overflow-x: hidden }` is still broken.
  const clipsOverflow = (s) => ["hidden", "clip", "auto", "scroll"].includes(s.overflowX);
  const createsContainingBlock = (s) =>
    s.transform !== "none" ||
    s.perspective !== "none" ||
    s.filter !== "none" ||
    (Boolean(s.backdropFilter) && s.backdropFilter !== "none") ||
    /\b(?:layout|paint|strict|content)\b/.test(s.contain || "") ||
    (Boolean(s.containerType) && s.containerType !== "normal") ||
    /\b(?:transform|perspective|filter)\b/.test(s.willChange || "");
  const containingBlockOf = (node, position) => {
    if (position !== "absolute" && position !== "fixed") return node.parentElement;
    for (let a = node.parentElement; a && a !== root; a = a.parentElement) {
      const s = getComputedStyle(a);
      if ((position === "absolute" && s.position !== "static") || createsContainingBlock(s)) return a;
    }
    return null;
  };
  const isClippedByAncestor = (el, cs) => {
    let node = el;
    let position = cs.position;
    for (;;) {
      const cb = containingBlockOf(node, position);
      if (!cb || cb === document.body || cb === root) return false;
      const s = getComputedStyle(cb);
      if (clipsOverflow(s)) return true;
      node = cb;
      position = s.position;
    }
  };

  // Outermost elements whose box crosses the viewport edge and is not clipped by a scroll/clip container.
  const overflowing = new Set();
  const elementOverflows = [];
  let elementOverflowCount = 0;
  const all = document.body ? document.body.querySelectorAll("*") : [];
  for (let i = 0; i < all.length && i < 5000; i += 1) {
    const el = all[i];
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0 || (r.right <= vw + 1 && r.left >= -1)) continue;
    const cs = getComputedStyle(el);
    if (isHidden(el, cs)) continue;
    const fullyOffscreen = r.right <= 0 || r.left >= vw;
    if (fullyOffscreen && (cs.position === "fixed" || cs.position === "absolute")) continue;
    if (isClippedByAncestor(el, cs)) continue;
    overflowing.add(el);
    if (el.parentElement && overflowing.has(el.parentElement)) continue;
    elementOverflowCount += 1;
    if (elementOverflows.length < opts.maxItems) {
      elementOverflows.push({ element: describe(el), left: Math.round(r.left), right: Math.round(r.right) });
    }
  }

  // Interactive targets under the minimum size, honoring WCAG 2.5.8 inline and spacing exceptions.
  const selector = [
    "a[href]", "button", 'input:not([type="hidden"])', "select", "textarea", "summary",
    '[role="button"]', '[role="link"]', '[role="checkbox"]', '[role="radio"]', '[role="switch"]',
    '[role="tab"]', '[role="menuitem"]', '[role="option"]', '[tabindex]:not([tabindex="-1"])',
  ].join(",");
  const targets = [];
  for (const el of document.querySelectorAll(selector)) {
    if (el.matches(":disabled")) continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 1 || r.height <= 1) continue;
    const cs = getComputedStyle(el);
    if (isHidden(el, cs) || cs.clipPath !== "none" || (cs.clip && cs.clip !== "auto")) continue;
    targets.push({ el, r, cs });
    if (targets.length >= 2000) break;
  }
  const center = (r) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
  const distToRect = (p, r) => Math.hypot(Math.max(r.left - p.x, 0, p.x - r.right), Math.max(r.top - p.y, 0, p.y - r.bottom));
  const isSmall = (t) => t.r.width < opts.minTarget || t.r.height < opts.minTarget;
  const smallTargets = [];
  let smallTargetCount = 0;
  for (const t of targets) {
    if (!isSmall(t)) continue;
    if (t.el.tagName === "A" && t.cs.display === "inline") continue;
    if ((t.el.type === "checkbox" || t.el.type === "radio") && t.el.labels && t.el.labels.length > 0) continue;
    const c = center(t.r);
    const radius = opts.minTarget / 2;
    const crowded = targets.some((o) => {
      if (o === t || o.el.contains(t.el) || t.el.contains(o.el)) return false;
      if (isSmall(o)) {
        const oc = center(o.r);
        return Math.hypot(oc.x - c.x, oc.y - c.y) < opts.minTarget;
      }
      return distToRect(c, o.r) < radius;
    });
    if (!crowded) continue;
    smallTargetCount += 1;
    if (smallTargets.length < opts.maxItems) {
      smallTargets.push({ element: describe(t.el), width: Math.round(t.r.width), height: Math.round(t.r.height) });
    }
  }

  return {
    clientWidth: vw,
    scrollWidth: root.scrollWidth,
    elementOverflows,
    elementOverflowCount,
    smallTargets,
    smallTargetCount,
  };
}

/**
 * Turns page metrics into findings for one route at one viewport.
 * @param {ReturnType<typeof collectPageMetrics> extends Promise<infer T> ? T : never} metrics
 * @param {{ width: number, mobile: boolean }} ctx
 */
export function classifyPageMetrics(metrics, ctx) {
  const findings = [];
  const more = (shown, total) => (total > shown ? ` (+${total - shown} more)` : "");

  if (ctx.mobile && metrics.clientWidth > ctx.width + 1) {
    findings.push({
      severity: "block",
      ruleId: "viewport-meta-missing",
      sourceRule: "ui-ux.md",
      key: "page",
      message: `Layout viewport is ${metrics.clientWidth}px on a ${ctx.width}px touch screen, so the page renders zoomed out.`,
      remediation: 'Add `<meta name="viewport" content="width=device-width, initial-scale=1">` to `index.html`.',
    });
  } else if (metrics.scrollWidth > metrics.clientWidth + 1) {
    // 1px tolerance: subpixel layout can round `scrollWidth` up by one without any visible scroll.
    findings.push({
      severity: "block",
      ruleId: "viewport-page-overflow",
      sourceRule: "ui-ux.md",
      key: "page",
      message: `Page scrolls horizontally (scrollWidth ${metrics.scrollWidth}px > viewport ${metrics.clientWidth}px).`,
      remediation: "Fix the widest element below (fixed widths, unwrapped rows, non-stacking grids); scroll wide content inside its own container.",
    });
  }

  metrics.elementOverflows.forEach((o, idx) => {
    const tail = idx === metrics.elementOverflows.length - 1 ? more(metrics.elementOverflows.length, metrics.elementOverflowCount) : "";
    findings.push({
      severity: "warn",
      ruleId: "viewport-element-overflow",
      sourceRule: "ui-ux.md",
      key: o.element,
      message: `\`${o.element}\` spans ${o.left}px to ${o.right}px, past the ${metrics.clientWidth}px viewport${tail}.`,
      remediation: "Constrain it (`w-full`, `max-w-full`, `min-w-0`, wrap/stack at a breakpoint) or let its container scroll (`overflow-x-auto`).",
    });
  });

  metrics.smallTargets.forEach((t, idx) => {
    const tail = idx === metrics.smallTargets.length - 1 ? more(metrics.smallTargets.length, metrics.smallTargetCount) : "";
    findings.push({
      severity: "warn",
      ruleId: "viewport-small-target",
      sourceRule: "accessibility.md",
      key: t.element,
      message: `\`${t.element}\` is ${t.width}x${t.height}px, under the ${MIN_TARGET_PX}x${MIN_TARGET_PX}px minimum, and crowds a neighboring target${tail}.`,
      remediation: "Enlarge the hit area (`min-h-6 min-w-6`, padding, or a `size-*` utility) or add spacing between targets.",
    });
  });

  return findings;
}

/**
 * @param {string} route
 * @param {number} index
 * @param {number} width
 */
function screenshotName(route, index, width) {
  const slug = route.replace(/[?#].*$/, "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "") || "root";
  return `${String(index + 1).padStart(2, "0")}-${slug.slice(0, 60)}-${width}px.png`;
}

function isMissingBrowserError(err) {
  const msg = err instanceof Error ? err.message : String(err);
  return /Executable doesn't exist|playwright install|browserType\.launch: .*not found/i.test(msg);
}

/**
 * Runs the scan with a Playwright `chromium` browser type.
 * @param {ReturnType<typeof parseViewportArgs>} options
 * @param {{ launch: Function }} chromium
 * @param {{ AxeBuilder?: any }} [extras] `AxeBuilder` enables the --axe scans
 */
export async function runViewportScan(options, chromium, extras = {}) {
  const { AxeBuilder } = extras;
  let browser;
  try {
    browser = await chromium.launch({ headless: true });
  } catch (err) {
    if (isMissingBrowserError(err)) {
      return {
        skipped: true,
        reason: "Playwright is installed but its Chromium browser is not. Run `npx playwright install chromium` in the target repo.",
      };
    }
    throw new ViewportScanUsageError(`Could not launch Chromium: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }

  const outDir = options.outDir ?? fs.mkdtempSync(path.join(os.tmpdir(), "viewport-scan-"));
  fs.mkdirSync(outDir, { recursive: true });
  /** @type {Map<string, any>} */
  const grouped = new Map();
  const screenshots = [];

  try {
    for (const width of options.viewports) {
      const mobile = width <= MOBILE_MAX_WIDTH;
      const context = await browser.newContext({
        viewport: { width, height: VIEWPORT_HEIGHT },
        isMobile: mobile,
        hasTouch: mobile,
        deviceScaleFactor: 1,
      });
      try {
        const page = await context.newPage();
        for (const [index, route] of options.routes.entries()) {
          const url = resolveRouteUrl(options.baseUrl, route);
          let response;
          try {
            response = await page.goto(url, { waitUntil: "load", timeout: NAV_TIMEOUT_MS });
          } catch (err) {
            throw new ViewportScanUsageError(
              `Could not load ${url}: ${err instanceof Error ? err.message : String(err)}. Is the dev server running?`,
              { cause: err },
            );
          }
          // Best-effort settle for lazy routes and data; a still-busy network is not an error.
          await page.waitForLoadState("networkidle", { timeout: SETTLE_TIMEOUT_MS }).catch(() => undefined);

          const shotPath = path.join(outDir, screenshotName(route, index, width));
          await page.screenshot({ path: shotPath, fullPage: true });
          screenshots.push({ route, width, path: shotPath });

          const status = typeof response?.status === "function" ? response.status() : 200;
          const findings =
            status >= 400
              ? [{
                  severity: "warn",
                  ruleId: "viewport-route-error",
                  sourceRule: "error-handling.md",
                  key: "page",
                  message: `Route answered HTTP ${status}; layout checks skipped.`,
                  remediation: "Pass routes the app serves, or fix the route before reviewing its layout.",
                }]
              : classifyPageMetrics(
                  await page.evaluate(collectPageMetrics, { minTarget: MIN_TARGET_PX, maxItems: MAX_ITEMS_PER_CHECK }),
                  { width, mobile },
                );
          if (AxeBuilder && status < 400) {
            const axeResult = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
            findings.push(...classifyAxeViolations(axeResult.violations ?? []));
          }

          for (const f of findings) {
            const groupKey = `${route}\0${f.ruleId}\0${f.key}`;
            const existing = grouped.get(groupKey);
            if (existing) {
              existing.widths.push(width);
            } else {
              const { key: _key, ...rest } = f;
              grouped.set(groupKey, { ...rest, route, widths: [width] });
            }
          }
        }
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }

  const findings = [...grouped.values()];
  return {
    skipped: false,
    baseUrl: options.baseUrl,
    routes: options.routes,
    viewports: options.viewports,
    outDir,
    findings,
    screenshots,
    notes: [],
    blockingCount: findings.filter((f) => f.severity === "block").length,
    warningCount: findings.filter((f) => f.severity === "warn").length,
  };
}

/**
 * Formats a scan result as a plain-text report in the same `[BLOCK]`/`[WARN]` shape as `static-scan.mjs`.
 * @param {Awaited<ReturnType<typeof runViewportScan>>} result
 * @returns {string}
 */
export function formatViewportReport(result) {
  if (result.skipped) return `[SKIPPED] Viewport scan: ${result.reason}\n`;
  const lines = [
    `Viewport scan: ${result.routes.length} route(s) x ${result.viewports.length} viewport(s) (${result.viewports.join(", ")}px), ${result.blockingCount} blocking, ${result.warningCount} warning(s).`,
  ];
  const ordered = [...result.findings.filter((f) => f.severity === "block"), ...result.findings.filter((f) => f.severity === "warn")];
  for (const f of ordered) {
    const tag = f.severity === "block" ? "BLOCK" : "WARN";
    lines.push(`[${tag}][${f.ruleId} | ${f.sourceRule}] ${f.route} @${f.widths.join(",")}px: ${f.message} Fix: ${f.remediation}`);
  }
  for (const s of result.screenshots) {
    lines.push(`[SCREENSHOT] ${s.route} @${s.width}px: ${s.path}`);
  }
  for (const note of result.notes ?? []) {
    lines.push(`[NOTE] ${note}`);
  }
  return `${lines.join("\n")}\n`;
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
  const options = parseViewportArgs(process.argv.slice(2));
  const located = findLocalPlaywright(options.rootDir);
  let AxeBuilder;
  let axeNote = null;
  if (located && options.axe) {
    const axeDir = findLocalAxe(options.rootDir);
    if (axeDir) AxeBuilder = await loadAxeBuilder(axeDir);
    else axeNote = `--axe skipped: \`${AXE_PACKAGE}\` is not installed in the target repo (\`npm i -D ${AXE_PACKAGE}\`).`;
  }
  const result = located
    ? await runViewportScan(options, await loadChromium(located), { AxeBuilder })
    : {
        skipped: true,
        reason: "no local Playwright install found (`@playwright/test`, `playwright`, or `playwright-core`). Add `@playwright/test` as a devDependency of the target repo to enable rendered checks.",
      };
  if (axeNote && !result.skipped) result.notes.push(axeNote);
  process.stdout.write(options.json ? `${JSON.stringify(result, null, 2)}\n` : formatViewportReport(result));
  return result.skipped ? 0 : result.blockingCount > 0 ? 1 : 0;
}

if (isDirectExecution()) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
      process.exit(2);
    },
  );
}
