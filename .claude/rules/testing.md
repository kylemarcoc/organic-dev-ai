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
- Render routed components inside a per-test `createMemoryRouter` (`initialEntries`, plus a route `path` so `useParams()` resolves) through the shared `renderWithProviders` helper, not ad-hoc wrappers in each test.
- Never rely on live external networks or arbitrary sleeps (`setTimeout`, `waitForTimeout`): configure MSW with `onUnhandledRequest: "error"` (or Playwright route interception), use fake timers where needed, and rely on Playwright's auto-waiting web-first assertions (`expect(locator).toBeVisible()`).
- Keep animated UI deterministic: screenshot with `animations: "disabled"`, emulate reduced motion (`page.emulateMedia({ reducedMotion: "reduce" })` or `contextOptions`) where motion would make assertions flaky, and advance hover/tooltip delays with fake timers instead of waiting them out.

## API Mocking (MSW)
- Mock HTTP at the network layer with MSW so tests exercise the real `queryFn`, `http.ts`, and Zod parsing; never `vi.spyOn(globalThis, "fetch")`, `globalThis.fetch = vi.fn()`, or `vi.mock("@tanstack/react-query")`.
- Keep one `setupServer(...handlers)` in `tests/msw/server.ts` with happy-path defaults in `tests/msw/handlers.ts`; in the setup file call `server.listen({ onUnhandledRequest: "error" })` in `beforeAll`, `server.resetHandlers()` in `afterEach`, and `server.close()` in `afterAll`.
- Override per test with `server.use(http.get(url, () => HttpResponse.json(data)))` to cover all four states: empty (`[]`), error (`new HttpResponse(null, { status: 500 })`, `HttpResponse.error()` for network failure), loading (`await delay("infinite")`), and populated.
- Build fixtures that satisfy the feature's Zod schema (parse them, or type them with `z.input<typeof schema>`) so a contract change breaks the test instead of passing on stale data; validate request bodies in handlers with the same schemas.
- In Playwright, mock with `page.route(...)` or a running MSW worker only for third-party or failure cases; critical journeys hit the real preview build.

## Right Test Layer
- **Vitest (unit & component)**: pure functions, validation schemas, custom hooks, and isolated interactive components.
- **Playwright (E2E)**: critical multi-step journeys, real routing, form submissions, auth flows, and responsive/browser-specific regressions.
