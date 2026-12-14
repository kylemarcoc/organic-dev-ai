// Starter responsive E2E spec. Copy to `e2e/responsive.spec.ts` and list the app's main routes.
// Runs once per project in `templates/playwright.config.ts` (mobile 320px, mobile, desktop), so each
// route is checked at each project's viewport. Rules: `.claude/rules/ui-ux.md` ("Responsive Behavior").
// Routes behind auth or that need data render a login redirect or a loading state instead of the real
// view: set up auth state (`storageState`) or route interception for them first.
import { expect, test, type Page } from "@playwright/test";

const MAIN_ROUTES = ["/"] as const;

// Outermost visible elements crossing the viewport edge that no ancestor clips or scrolls. Catches content
// hidden behind `overflow-x: hidden` on `html`/`body`, which keeps the page itself from scrolling.
function findOffscreenElements(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const root = document.documentElement;
    const vw = root.clientWidth;
    // An ancestor's `overflow` clips an element only when that ancestor is on the element's containing-block
    // chain: an absolute dropdown skips non-positioned wrappers up to its positioned ancestor, and a fixed
    // element escapes everything unless a transform/filter/containment ancestor captures it. `body`/`html`
    // never count: content cut off by `body { overflow-x: hidden }` is still broken.
    const createsContainingBlock = (s: CSSStyleDeclaration) =>
      s.transform !== "none" ||
      s.perspective !== "none" ||
      s.filter !== "none" ||
      (s.getPropertyValue("backdrop-filter") || "none") !== "none" ||
      /\b(?:layout|paint|strict|content)\b/.test(s.contain) ||
      (s.getPropertyValue("container-type") || "normal") !== "normal" ||
      /\b(?:transform|perspective|filter)\b/.test(s.willChange);
    const containingBlockOf = (node: Element, position: string): Element | null => {
      if (position !== "absolute" && position !== "fixed") return node.parentElement;
      for (let a = node.parentElement; a && a !== root; a = a.parentElement) {
        const s = getComputedStyle(a);
        if ((position === "absolute" && s.position !== "static") || createsContainingBlock(s)) return a;
      }
      return null;
    };
    const isClippedByAncestor = (el: Element, position: string): boolean => {
      let node = el;
      let pos = position;
      for (;;) {
        const cb = containingBlockOf(node, pos);
        if (!cb || cb === document.body || cb === root) return false;
        const s = getComputedStyle(cb);
        if (s.overflowX !== "visible") return true;
        node = cb;
        pos = s.position;
      }
    };

    const flagged = new Set<Element>();
    const found: string[] = [];
    for (const el of document.body.querySelectorAll("*")) {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0 || (r.right <= vw + 1 && r.left >= -1)) continue;
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") continue;
      // Closed drawers and menus parked fully off-screen are intentional.
      const fullyOffscreen = r.right <= 0 || r.left >= vw;
      if (fullyOffscreen && (cs.position === "fixed" || cs.position === "absolute")) continue;
      if (isClippedByAncestor(el, cs.position)) continue;
      flagged.add(el);
      if (el.parentElement && flagged.has(el.parentElement)) continue;
      const id = el.id ? `#${el.id}` : "";
      const cls = (el.getAttribute("class") ?? "").trim().split(/\s+/).filter(Boolean).slice(0, 3);
      found.push(`${el.tagName.toLowerCase()}${id}${cls.length > 0 ? `.${cls.join(".")}` : ""}`);
    }
    return found.slice(0, 5);
  });
}

for (const route of MAIN_ROUTES) {
  test(`${route} fits the viewport without horizontal scrolling`, async ({ page }, testInfo) => {
    await page.goto(route);
    // Wait for the rendered view (adjust if the app has no <main> landmark), then for web fonts.
    await expect(page.getByRole("main")).toBeVisible();
    await page.evaluate(async () => {
      await document.fonts.ready;
    });

    if (testInfo.project.use.isMobile) {
      // A missing <meta name="viewport"> lays the page out at ~980px on phones.
      const deviceWidth = page.viewportSize()?.width;
      await expect
        .poll(() => page.evaluate(() => document.documentElement.clientWidth), {
          message: "layout viewport should match the device width",
        })
        .toBe(deviceWidth);
    }

    // Polled so late layout shifts (lazy chunks, images, Suspense fallbacks) settle before the verdict.
    // 1px tolerance: subpixel layout can round `scrollWidth` up by one without any visible scroll.
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), {
        message: `${route} scrolls horizontally`,
      })
      .toBeLessThanOrEqual(1);
    await expect
      .poll(() => findOffscreenElements(page), { message: `${route} has elements past the viewport edge` })
      .toEqual([]);
  });
}
