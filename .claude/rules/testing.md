---
paths:
  - "**/*.test.*"
  - "**/*.spec.*"
  - "**/tests/**/*"
  - "**/e2e/**/*"
  - "vitest.config.*"
  - "playwright.config.*"
---

# Testing (Vitest & Playwright)

## Test Behavior, Not Implementation
- Assert observable behavior and public contracts (rendered output, navigation, API effects, return values), not private helpers, internal hook state, or Tailwind class lists.
- Every bug fix includes a regression test that fails before the fix and passes after it.
- Never commit focused tests (`.only`, `fit`, `fdescribe`); they silently skip the rest of the suite in CI.

## Accessible Locators & A11y Checks
- Prefer user-facing queries in order: `getByRole`, `getByLabel`/`getByLabelText`, `getByPlaceholder`, `getByText`.
- Avoid brittle CSS/DOM structure selectors (`container.querySelector(...)`, `div > span:nth-child(2)`); use `data-testid` only when no semantic locator exists.
- Simulate real user interactions (`userEvent` in Testing Library; Playwright locator actions like `.click()`, `.fill()`).
- Add automated accessibility assertions (`vitest-axe` in component tests, `@axe-core/playwright` in E2E) on primary views, forms, and dialogs.

## Determinism & Isolation
- Keep tests independent and order-agnostic: reset mocks, storage, DOM state, and Zustand stores (via their `reset()` helpers) between tests.
- Create a fresh `QueryClient` per test with `defaultOptions: { queries: { retry: false } }` so cache state never leaks.
- Never rely on live external networks or arbitrary sleeps (`setTimeout`, `waitForTimeout`): configure MSW with `onUnhandledRequest: "error"` (or Playwright route interception), use fake timers where needed, and rely on Playwright's auto-waiting web-first assertions (`expect(locator).toBeVisible()`).
- Keep animated UI deterministic: screenshot with `animations: "disabled"`, emulate reduced motion (`page.emulateMedia({ reducedMotion: "reduce" })` or `contextOptions`) where motion would make assertions flaky, and advance hover/tooltip delays with fake timers instead of waiting them out.

## Right Test Layer
- **Vitest (unit & component)**: pure functions, validation schemas, custom hooks, and isolated interactive components.
- **Playwright (E2E)**: critical multi-step journeys, real routing, form submissions, auth flows, and responsive/browser-specific regressions.
