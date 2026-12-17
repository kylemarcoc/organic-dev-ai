// Starter Playwright config with mobile and desktop projects for React + Vite apps.
// Copy to `playwright.config.ts` in the target repo root, then install:
//   npm i -D @playwright/test && npx playwright install --with-deps chromium
// Pair with `templates/responsive.spec.ts` (copied to `e2e/responsive.spec.ts`), and add
// `playwright-report/` and `test-results/` to `.gitignore`.
import { defineConfig, devices } from "@playwright/test";

const PORT = 4173;
const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? `http://localhost:${String(PORT)}`;
const isCI = Boolean(process.env.CI);

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: isCI,
  retries: isCI ? 2 : 0,
  workers: isCI ? 1 : undefined,
  reporter: isCI ? [["github"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
  },
  // Every spec runs once per project, so responsive checks cover each viewport.
  // All projects use Chromium so CI installs one browser; add WebKit presets
  // (e.g. devices["iPhone 13"]) after `npx playwright install webkit`.
  projects: [
    {
      // Narrowest supported width from `.claude/rules/ui-ux.md` ("Responsive Behavior").
      name: "mobile-320",
      use: { ...devices["Pixel 7"], viewport: { width: 320, height: 640 } },
    },
    { name: "mobile", use: { ...devices["Pixel 7"] } },
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
  ],
  // Test the production build; skipped when PLAYWRIGHT_BASE_URL points at a running server.
  webServer: process.env.PLAYWRIGHT_BASE_URL
    ? undefined
    : {
        // Swap `npm run` for your package manager (`pnpm`, `yarn`, `bun run`), and adjust the flags if
        // your `preview` script is not plain `vite preview`.
        command: `npm run build && npm run preview -- --port ${String(PORT)} --strictPort`,
        url: baseURL,
        // Locally, an already-running server on PORT is reused as-is, even if it serves an older build
        // or the dev server. Stop it (or set this to `false`) to always test a fresh build. CI always builds.
        reuseExistingServer: !isCI,
        timeout: 120_000,
      },
});
