// Starter responsive E2E spec. Copy to `e2e/responsive.spec.ts` and list the app's main routes.
// Runs once per project in `templates/playwright.config.ts` (mobile 320px, mobile, desktop), so each
// route is checked at each project's viewport. Rules: `.claude/rules/ui-ux.md` ("Responsive Behavior").
import { expect, test } from "@playwright/test";

const MAIN_ROUTES = ["/"] as const;

for (const route of MAIN_ROUTES) {
  test(`${route} fits the viewport without horizontal scrolling`, async ({ page }, testInfo) => {
    await page.goto(route);
    // Wait for the rendered view (adjust if the app has no <main> landmark), then for web fonts.
    await expect(page.getByRole("main")).toBeVisible();
    await page.evaluate(async () => {
      await document.fonts.ready;
    });

    const { scrollWidth, clientWidth } = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));

    if (testInfo.project.use.isMobile) {
      // A missing <meta name="viewport"> lays the page out at ~980px on phones.
      expect(clientWidth, "layout viewport should match the device width").toBe(page.viewportSize()?.width);
    }
    expect(scrollWidth, `${route} scrolls horizontally at ${clientWidth}px`).toBeLessThanOrEqual(clientWidth);
  });
}
