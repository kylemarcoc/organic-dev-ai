---
paths:
  - "**/router.{ts,tsx,js,jsx}"
  - "**/routes/**/*.{ts,tsx,js,jsx}"
  - "**/*.tsx"
  - "**/*.jsx"
---

# React Router v7 & SPA Navigation

## v7 Package & API Hygiene
- Import router APIs from `"react-router"` (not legacy `"react-router-dom"` in React Router v7 apps).
- Never use removed v5 APIs (`Switch`, `Redirect`, `useHistory`, `withRouter`); use `createBrowserRouter` / `<Routes>`, `<Navigate replace />`, and `useNavigate()`.

## SPA Navigation Discipline
- Use `<Link>` or `<NavLink>` for internal navigation—never raw `<a href="/...">` or `window.location.href = "/..."`, which trigger full page reloads and wipe TanStack Query and Zustand state.
- Reserve `useNavigate()` for imperative post-action transitions (after submit/mutation); never call `navigate(...)` directly during render.
- Use `<Navigate to="..." replace />` or route loaders/guards for declarative redirects so the browser Back button does not trap users in a redirect loop.

## Typed Route Params & URL State
- Validate `useParams()` and `useSearchParams()` values through Zod schemas instead of non-null assertions (`!`) or `as string` casts.
- Keep shareable, bookmarkable UI state (search query, filters, sort order, pagination, active tab) in URL search params rather than duplicating it in component or global store state.
- Validate any `?redirect=` / `?next=` return target as a single-leading-`/` relative path (reject protocol-relative `//` and external origins) before redirecting.

## Route Architecture & Resilience
- Lazy-load route views with `React.lazy(...)` + `<Suspense>` (or route `lazy` modules) and define `React.lazy` exclusively at module scope.
- Provide a root and route-level `errorElement` / Error Boundary plus a catch-all `*` 404 route so broken routes or unknown URLs never white-screen the app.
- Mount `<ScrollRestoration />` in the root layout (when using data routers) and handle `vite:preloadError` so users on stale tabs recover gracefully from redeployed lazy chunks.
