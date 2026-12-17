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

## Server vs. Client State
- Keep async server state in TanStack Query; never copy server data into `useState` or client stores via `useEffect`.
- Derive filtered, sorted, or reshaped views with `select` (or during render), not synced copies in effects.

## Query Keys & Factories
- Centralize keys and definitions in `queryOptions(...)`/`infiniteQueryOptions(...)` factories so `useQuery`, `useSuspenseQuery`, `prefetchQuery`, and `invalidateQueries` share one typed contract.
- Include every reactive variable `queryFn` reads in `queryKey`; treat it as the dependency array.
- Never call `new QueryClient()` in a component body; create it at module scope or lazily with `useState(() => new QueryClient(...))`.

## v5 API & Cancellation
- Use v5 single-object signatures (`useQuery({ queryKey, queryFn })`, `useMutation({ mutationFn })`, `invalidateQueries({ queryKey })`); never removed v4 positional arrays, `onSuccess`/`onError`/`onSettled` on `useQuery`, or `keepPreviousData: true` (use `placeholderData: keepPreviousData`).
- Use `skipToken` for conditionally disabled queries with non-nullable params, and pair `useSuspenseQuery` with `<QueryErrorResetBoundary>` + an Error Boundary so retry recovers.
- Check `isPending` (not `isLoading`) for missing-data and mutation pending states; `isLoading` means `isPending && isFetching`.
- Forward `({ signal })` from `queryFn` to `fetch` or the HTTP client so superseded or unmounted requests cancel.
- Never return `undefined` from `queryFn`; throw an `Error` on failure or return `null` for intentional empty responses.
- Keep `@tanstack/query/*` ESLint rules enabled; fix key or client-stability issues instead of disabling them.

## Mutations & Cache
- Invalidate targeted keys (`invalidateQueries({ queryKey })`) after mutations; use unscoped `invalidateQueries()` only to deliberately invalidate the whole cache.
- For optimistic updates (`setQueryData`): `cancelQueries`, snapshot previous data, roll back in `onError`, and `invalidateQueries` in `onSettled`.
- Return the `invalidateQueries(...)` promise from `onSuccess` when the mutation should stay `isPending` until refetches settle.
- Set `staleTime` from data freshness needs instead of globally disabling `refetchOnWindowFocus`.

## Server Push (WebSocket / SSE)
- Own each realtime connection once in `shared/api/` (a module-level client or one provider), never `new WebSocket(...)`/`new EventSource(...)` per component; components only read queries.
- Parse every event with a Zod schema, then push it into the cache with `queryClient.setQueryData(...)` for complete payloads or `invalidateQueries({ queryKey })` for change notices; never copy events into `useState`.
- Reconnect with exponential backoff plus jitter, resubscribe and `invalidateQueries` after a reconnect (events were missed), pause or close while the tab is hidden, and close the connection on logout before `queryClient.clear()` (`auth.md`).
- Make subscriptions idempotent under StrictMode's double effect run: return cleanup that unsubscribes, and reference-count the shared connection.

## Offline & Conflicts
- Keep the default `networkMode: "online"` so requests pause offline instead of failing; show an offline banner from `onlineManager` (`useSyncExternalStore(onlineManager.subscribe, onlineManager.isOnline)`) and a paused cue for mutations with `isPaused`.
- Handle `409 Conflict`/`412 Precondition Failed` on mutations: keep the user's unsaved input, refetch the latest server version, and let the user compare and retry; never silently overwrite. Send `If-Match`/version fields when the API supports them.
