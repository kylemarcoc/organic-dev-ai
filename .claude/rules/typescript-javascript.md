---
paths:
  - "**/*.ts"
  - "**/*.tsx"
  - "**/*.js"
  - "**/*.jsx"
  - "**/*.mjs"
  - "**/*.cjs"
  - "tsconfig*.json"
---

# TypeScript & JavaScript

## Type Safety
- Treat TypeScript `strict: true` as the baseline; do not weaken `tsconfig` compiler options to silence errors.
- Keep code compatible with `erasableSyntaxOnly: true` (avoid TypeScript `enum`, `namespace`, and constructor parameter properties; prefer `as const` objects and string literal unions).
- Avoid `any`. Use `unknown` and narrow with type guards, discriminated unions, or schema validation.
- Avoid non-null assertions (`!`), `@ts-ignore`, `@ts-nocheck`, and unsafe `as` casts. If an escape hatch is unavoidable, use `@ts-expect-error` with an explanation of the invariant.
- Use `import type` for type-only imports so runtime bundles stay clean.

## Runtime Boundaries
- TypeScript types disappear at runtime. Validate all untrusted inputs—API responses, URL params, `JSON.parse`, `localStorage`, and environment variables—at the boundary before trusting their shape.
- Model multi-state flows (loading/error/ready, result types) with discriminated unions rather than bags of optional booleans.
- Format dates, times, numbers, and plurals with explicit `Intl.DateTimeFormat`, `Intl.NumberFormat`, and `Intl.PluralRules` / ICU messages; avoid `new Date("YYYY-MM-DD")` and `toISOString().slice(0, 10)` local-vs-UTC off-by-one bugs, compute currency in integer minor units, and avoid concatenating translated UI string fragments.

## Immutability & Module Hygiene
- Default to `const` and pure transformations; never mutate function parameters or shared state in place.
- Prefer direct named imports over broad barrel re-exports (`index.ts`) that hinder tree-shaking and create circular dependencies.
- Avoid circular runtime module dependencies; extract shared code into a lower-level module (`lib/` or `src/shared/`) or use `import type` for mutual type references.
- Never import or call deprecated APIs, packages, or legacy internal modules; replace `@deprecated` symbols with their current equivalents and enforce bans via `@typescript-eslint/no-deprecated` and `no-restricted-imports`.

## Async & Error Handling
- Always handle rejected promises (`try/catch` or caller propagation); never leave floating promises.
- Propagate `AbortSignal` through cancellable async work (`fetch`, listeners, long tasks) and handle `AbortError` cleanly without treating cancellation as a user-facing crash.
- Throw `Error` instances (preserving context via `{ cause }`), never raw strings or plain objects.
- Never swallow errors in empty `catch` blocks; either recover intentionally, log/surface appropriately, or rethrow.
