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
- Never use removed v5 APIs (`Switch`, `Redirect`, `useHistory`, `withRouter`); use `createBrowserRouter`/`<Routes>`, `<Navigate replace />`, and `useNavigate()`.

## SPA Navigation
- Navigate internally with `<Link>`/`<NavLink>`, never raw `<a href="/...">` or `window.location.href = "/..."`, which reload the page and wipe TanStack Query and Zustand state.
- Reserve `useNavigate()` for imperative post-action transitions (after submit/mutation); never call `navigate(...)` during render.
- Redirect declaratively with `<Navigate to="..." replace />` or route loaders/guards so Back does not trap users in a redirect loop.

## Typed Params & URL State
- Validate `useParams()` and `useSearchParams()` values with Zod schemas, not non-null assertions (`!`) or `as string` casts.
- Keep shareable, bookmarkable UI state (search, filters, sort, pagination, active tab) in URL search params, not duplicated in component or store state.

## Route Architecture & Resilience
- Lazy-load route views with `React.lazy(...)` + `<Suspense>` (or route `lazy` modules).
- Wire route `errorElement`s (boundary layering: `error-handling.md`) and a catch-all `*` 404 route so unknown URLs never white-screen the app.
- Mount `<ScrollRestoration />` in the root layout when using data routers.
