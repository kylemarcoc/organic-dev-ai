---
paths:
  - "**/auth/**/*.{ts,tsx,js,jsx}"
  - "**/*auth*.{ts,tsx,js,jsx}"
  - "**/*session*.{ts,tsx,js,jsx}"
  - "**/router.{ts,tsx,js,jsx}"
  - "**/routes/**/*.{ts,tsx,js,jsx}"
  - "**/api/**/*.ts"
  - "**/stores/**/*.{ts,tsx}"
  - "**/store/**/*.{ts,tsx}"
---

# Auth, Session & Authorization

## Session Lifecycle & Cache Isolation
- On logout, account switch, or unrecoverable `401` expiry, clear **all** user-scoped caches: `queryClient.clear()` and reset persisted and in-memory Zustand stores, so the next user never sees the prior session's data.
- Deduplicate concurrent `401` token refreshes behind one shared in-flight promise so parallel requests never cause refresh stampedes or premature logout loops.
- Store tokens per `security.md` (`HttpOnly` cookies or short-lived memory, never web storage).

## Route Protection & Redirect Safety
- Gate protected routes only after session state resolves (neutral loading shell during hydration), so unauthenticated users never see a flash of protected UI and authenticated users never hit redirect loops.
- When redirecting unauthenticated users to login, preserve the destination (`?redirect=...` or router state).
- Validate every `?redirect=`/`?next=` target (and any internal redirect read from the URL) as a single-leading-`/` relative path; reject protocol-relative `//`, protocol URLs, and external origins, falling back to a safe internal route.

## Client RBAC & CSRF
- Treat client role/permission checks (`canEdit`, `hasRole`) as UX affordances only; the server must authorize every API endpoint and mutation.
- With cookie auth, protect state-changing requests (`POST`, `PUT`, `PATCH`, `DELETE`) with CSRF defenses (double-submit/synchronizer token header, or a server-enforced custom header + strict `SameSite`).
