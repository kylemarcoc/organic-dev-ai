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
- On logout, account switch, or unrecoverable `401` session expiration, clear **all** user-scoped client caches: call `queryClient.clear()` and reset persisted/in-memory Zustand stores so the next user never sees stale data from a prior session.
- Deduplicate concurrent `401` token refreshes behind a single shared in-flight promise so parallel requests never trigger refresh stampedes or premature logout loops.
- Keep access tokens in `HttpOnly`, `Secure`, `SameSite` cookies (preferred) or short-lived in-memory state—never persist tokens, JWTs, or credentials in `localStorage` or `sessionStorage`.

## Route Protection & Redirect Safety
- Gate protected routes only after session state has resolved (render a neutral loading shell during hydration) so unauthenticated users never see a flash of protected UI and authenticated users are never bounced into redirect loops.
- When redirecting unauthenticated users to login, preserve the intended destination (`?redirect=...` or router state) and validate it as a single-leading-`/` relative path (rejecting `//` and external origins) before navigating back.

## Client RBAC & CSRF Hygiene
- Treat client-side role/permission checks (`canEdit`, `hasRole`) strictly as UX affordances—authorization must always be enforced on the server for every API endpoint and mutation.
- When authenticating with cookies, protect state-mutating requests (`POST`, `PUT`, `PATCH`, `DELETE`) with CSRF defenses (double-submit/synchronizer CSRF token header or server-enforced custom header + strict `SameSite` policy).
- Never embed privileged admin flags, feature bypasses, or secret signing keys in `VITE_*` client env vars or client-controlled storage.
