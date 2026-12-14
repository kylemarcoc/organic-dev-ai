---
paths:
  - "**/router.{ts,tsx,js,jsx}"
  - "**/routes/**/*.{ts,tsx,js,jsx}"
  - "**/pages/**/*.{ts,tsx,js,jsx}"
  - "**/app/**/*.{ts,tsx,js,jsx}"
  - "**/*Layout.{tsx,jsx}"
  - "**/*Nav*.{tsx,jsx}"
---

# React Router v8 & SPA Navigation

## v8 Package & API Hygiene
- Import router APIs from `"react-router"` and the DOM `RouterProvider` from `"react-router/dom"`; `"react-router-dom"` was removed in v8 (legacy since v7).
- Never use removed v5 APIs (`Switch`, `Redirect`, `useHistory`, `withRouter`); use `createBrowserRouter` / `<Routes>`, `<Navigate replace />`, and `useNavigate()`.

## SPA Navigation Discipline
- Use `<Link>` or `<NavLink>` for internal navigation—never raw `<a href="/...">` or `window.location.href = "/..."`, which trigger full page reloads and wipe TanStack Query and Zustand state.
- Reserve `useNavigate()` for imperative post-action transitions (after submit/mutation); never call `navigate(...)` directly during render.
- Use `<Navigate to="..." replace />` or route loaders/guards for declarative redirects so the browser Back button does not trap users in a redirect loop.

## Typed Route Params & URL State
- Validate `useParams()` and `useSearchParams()` values through Zod schemas instead of non-null assertions (`!`) or `as string` casts.
- Keep shareable, bookmarkable UI state (search query, filters, sort order, pagination, active tab) in URL search params rather than duplicating it in component or global store state.

## Route Architecture & Resilience
- Lazy-load route views with `React.lazy(...)` + `<Suspense>` (or route `lazy` modules).
- Wire route-level `errorElement`s (boundary layering in `error-handling.md`) and a catch-all `*` 404 route so unknown URLs never white-screen the app.
- Mount `<ScrollRestoration />` in the root layout when using data routers.
