---
paths:
  - "**/*.tsx"
  - "**/*.jsx"
  - "**/use*.ts"
  - "**/queries/**/*.ts"
  - "**/mutations/**/*.ts"
  - "**/api/**/*.ts"
  - "**/*query*.ts"
  - "**/*mutation*.ts"
---

# TanStack Query

## Server State vs. Client State
- Use TanStack Query for async server state; never replicate server data into `useState` or client stores via `useEffect`.
- Derive filtered, sorted, or reshaped views via the `select` option (or during render) instead of syncing derived copies in effects.

## Query Keys & Factories
- Centralize query keys and definitions with `queryOptions(...)` / `infiniteQueryOptions(...)` factories so `useQuery`, `useSuspenseQuery`, `prefetchQuery`, and `invalidateQueries` share one typed contract.
- Include every reactive variable read inside `queryFn` in `queryKey`—treat `queryKey` as the query's dependency array.
- Never instantiate `new QueryClient()` directly inside a component render body; define it at module scope or initialize it lazily via `useState(() => new QueryClient(...))`.

## v5 API & Cancellation Discipline
- Always use TanStack Query v5 single-object signatures (`useQuery({ queryKey, queryFn })`, `useMutation({ mutationFn })`, `invalidateQueries({ queryKey })`); never use removed v4 positional array arguments, `onSuccess`/`onError`/`onSettled` callbacks on `useQuery`, or `keepPreviousData: true` (use `placeholderData: keepPreviousData`).
- Use `skipToken` for conditionally disabled queries with non-nullable parameters, and pair `useSuspenseQuery` with `<QueryErrorResetBoundary>` + an Error Boundary so retry recovers cleanly.
- Check `isPending` (not `isLoading`) for missing-data/mutation pending states; reserve `isLoading` for `isPending && isFetching`.
- Forward `({ signal })` from `queryFn` to `fetch` or your HTTP client so superseded or unmounted requests cancel cleanly.
- Never return `undefined` from `queryFn`; throw an `Error` on failure or return `null` for intentional empty responses.
- Keep `@tanstack/query/*` ESLint rules enabled; fix key or client-stability issues instead of disabling lint checks.

## Mutations & Cache Consistency
- Prefer targeted `queryClient.invalidateQueries({ queryKey })` after mutations; avoid unscoped `invalidateQueries()` unless intentionally invalidating the entire cache.
- For optimistic updates (`setQueryData`), always `cancelQueries`, snapshot previous data, roll back in `onError`, and `invalidateQueries` in `onSettled`.
- Return the `invalidateQueries(...)` promise from `onSuccess` when mutation `isPending` should remain `true` until refetches settle.

## Caching & Testing
- Set `staleTime` intentionally based on data freshness needs rather than blindly disabling `refetchOnWindowFocus` globally.
- In unit/component tests, create a fresh `QueryClient` per test with `defaultOptions: { queries: { retry: false } }` so cache state never leaks between tests.
