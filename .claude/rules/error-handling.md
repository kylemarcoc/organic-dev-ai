---
paths:
  - "**/*.ts"
  - "**/*.tsx"
  - "**/*.js"
  - "**/*.jsx"
---

# Error Handling, Resilience & Observability

## Layered React Error Boundaries
- Place React Error Boundaries at three levels: a **root boundary** for fatal crashes, **route boundaries** (`errorElement` / layout wrapper) so one broken page never kills app navigation, and **feature/widget boundaries** around independent panels.
- Reset error boundaries automatically when route or entity identity changes (e.g., `resetKeys` or keyed boundary) and offer a clear retry or navigation fallback.
- Never swallow render or lifecycle errors silently; surface actionable user feedback while logging diagnostic context.

## Complete 4-State Async UI
- Every data-driven view must explicitly handle all four states:
  1. **Loading**: CLS-safe skeleton or placeholder reserving layout dimensions.
  2. **Empty**: Clear explanation and primary next action when results are legitimately empty.
  3. **Error**: User-friendly message with a retry action (avoid raw stack traces or internal codes in UI).
  4. **Populated**: The rendered data view.

## Centralized HTTP Client Resilience
- Route HTTP requests through `shared/api/http.ts` rather than ad-hoc `fetch()` calls.
- Always check `response.ok` before parsing `response.json()` (`fetch()` only rejects on network failures, not HTTP 4xx/5xx), and handle `204 No Content` and non-JSON error bodies (e.g., HTML `502` gateway responses) safely without throwing a `SyntaxError`.
- Enforce explicit timeouts via `AbortSignal.timeout(...)` combined with caller cancellation (`AbortSignal.any(...)`), and pass `AbortSignal` through query functions.
- Normalize failed HTTP responses into a typed `ApiError` carrying `status`, `code`, user-safe `message`, and `{ cause }`; do not auto-retry non-transient `4xx` client/validation errors (reserve retries for network errors and `5xx`/`429`).
- Wrap `localStorage`/`sessionStorage` reads and writes in `try/catch` (for private-browsing/quota errors) and version stored payloads with schema validation.
- Deduplicate concurrent 401 token refreshes with a single in-flight promise so parallel requests do not trigger refresh stampedes or logout loops.

## Global Errors & Production Logging
- Wire top-level `error` / `unhandledrejection` reporting (or error-tracking SDK) in app bootstrap so uncaught async failures are observable.
- Do not leave stray `console.log(...)` statements in production `src/` modules; use a structured logger or reserve `console.warn` / `console.error` for genuine runtime diagnostics.
- Redact tokens, credentials, and PII before logging or sending error telemetry.
