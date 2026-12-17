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
- Treat `strict: true` as the baseline; never weaken `tsconfig` options to silence errors.
- Stay compatible with `erasableSyntaxOnly: true`: no `enum`, `namespace`, or constructor parameter properties; use `as const` objects and string literal unions.
- Avoid `any`; use `unknown` and narrow with type guards, discriminated unions, or schema validation.
- Avoid non-null assertions (`!`), `@ts-ignore`, `@ts-nocheck`, and unsafe `as` casts. If an escape hatch is unavoidable, use `@ts-expect-error` explaining the invariant.
- Use `import type` for type-only imports.

## Runtime Boundaries
- Types vanish at runtime: validate untrusted input (API responses, URL params, `JSON.parse`, `localStorage`, env vars) at the boundary before trusting its shape.
- Model multi-state flows (loading/error/ready, result types) as discriminated unions, not bags of optional booleans.
- Format dates, times, numbers, and plurals with explicit `Intl.DateTimeFormat`, `Intl.NumberFormat`, and `Intl.PluralRules`/ICU messages; avoid `new Date("YYYY-MM-DD")` and `toISOString().slice(0, 10)` local-vs-UTC off-by-one bugs, compute currency in integer minor units, and never concatenate translated UI string fragments. Pass the app's active locale to `Intl` APIs and `localeCompare`/`Intl.Collator` (`i18n.md`), never an implicit browser default or a hardcoded `"en-US"` in a localized app.

## Immutability & Module Hygiene
- Default to `const` and pure transformations; never mutate parameters or shared state in place.
- Avoid circular runtime imports; extract shared code into a lower-level module (`lib/` or `src/shared/`) or use `import type` for mutual type references.
- Never use deprecated APIs, packages, or legacy internal modules; replace `@deprecated` symbols with current equivalents and enforce bans with `@typescript-eslint/no-deprecated` and `no-restricted-imports`.

## Async & Errors
- Handle every rejected promise (`try/catch` or caller propagation); no floating promises.
- Propagate `AbortSignal` through cancellable work (`fetch`, listeners, long tasks) and treat `AbortError` as cancellation, not a user-facing crash.
- Throw `Error` instances (context via `{ cause }`), never raw strings or plain objects.
- Never leave an empty `catch`; recover intentionally, log/surface appropriately, or rethrow.
