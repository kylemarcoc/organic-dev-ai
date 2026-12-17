---
paths:
  - "**/*.tsx"
  - "**/*.jsx"
  - "**/api/**/*.{ts,js}"
  - "**/use*.{ts,js}"
  - "**/main.{ts,tsx,js,jsx}"
  - "**/*storage*.{ts,js}"
  - "**/*Storage*.{ts,js}"
  - "**/*logger*.{ts,js}"
  - "**/*telemetry*.{ts,js}"
---

# Error Handling, Resilience & Observability

## Layered Error Boundaries
- Place Error Boundaries at three levels: a **root** boundary for fatal crashes, **route** boundaries (`errorElement` or layout wrapper) so one broken page never kills navigation, and **feature/widget** boundaries around independent panels.
- Reset boundaries when route or entity identity changes (`resetKeys` or a keyed boundary) and offer a retry or navigation fallback.
- Never swallow render or lifecycle errors; show actionable feedback and log diagnostic context.

## 4-State Async UI
Every data-driven view must handle all four states:
1. **Loading**: CLS-safe skeleton or placeholder that reserves layout dimensions.
2. **Empty**: why it is empty, plus the primary next action.
3. **Error**: user-friendly message with retry (no raw stack traces or internal codes).
4. **Populated**: the data view.

## HTTP Client Resilience
- Route requests through `shared/api/http.ts`, not ad-hoc `fetch()`.
- Check `response.ok` before `response.json()` (`fetch()` rejects only on network failure, not 4xx/5xx), and handle `204 No Content` and non-JSON error bodies (HTML `502` pages) without a `SyntaxError`.
- Enforce timeouts with `AbortSignal.timeout(...)` combined with caller cancellation via `AbortSignal.any(...)`.
- Normalize failures into a typed `ApiError` (`status`, `code`, user-safe `message`, `{ cause }`); never auto-retry non-transient 4xx (retry only network errors, `5xx`, and `429`).
- Wrap `localStorage`/`sessionStorage` access in `try/catch` (private mode, quota) and version stored payloads with schema validation.

## Browser APIs, Uploads & Tab Lifecycle
- Validate uploads client-side for size and MIME type as a UX guard (always re-validate server-side), revoke `URL.createObjectURL(...)` handles when done, and avoid `FileReader.readAsDataURL` for large binaries.
- Do not poll while the tab is hidden (`refetchIntervalInBackground: false`), and surface offline/network degradation clearly.

## Global Errors & Telemetry
- Report top-level `error`/`unhandledrejection` (or wire an error-tracking SDK) in bootstrap, and report production Core Web Vitals (`web-vitals`) where supported.
- No stray `console.log(...)` in production `src/` modules; use a structured logger, or `console.warn`/`console.error` for genuine diagnostics.
- Redact tokens, credentials, PII, raw form payloads, and sensitive query params (`?token=`, `?code=`, `?email=`) before logging or sending telemetry.
- Keep analytics fire-and-forget (never `await` it before navigation or submit) and degrade silently when ad-blockers block it.
