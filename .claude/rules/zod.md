---
paths:
  - "**/schemas/**/*.ts"
  - "**/*schema*.ts"
  - "**/api/**/*.ts"
  - "**/config/**/*.ts"
  - "**/forms/**/*.{ts,tsx}"
  - "**/*Form.{ts,tsx}"
  - "**/*-form.{ts,tsx}"
  - "**/*.form.{ts,tsx}"
  - "**/routes/**/*.{ts,tsx}"
---

# Zod (v4)

## Schema & Type Discipline
- Define schemas once at module scope—never inside React render bodies or per-request callbacks—so schemas are reused without repeated allocation.
- Derive TypeScript types from schemas (`z.infer<typeof schema>`, or `z.input<typeof schema>` and `z.output<typeof schema>` when defaults, coercion, or transforms differ) instead of hand-maintaining parallel interfaces.
- Never use `z.any()`; model opaque payloads with `z.unknown()` and narrow them explicitly, or validate their concrete shape.
- Prefer default stripped `z.object(...)` or `z.strictObject(...)` at API and mutation boundaries; avoid `.passthrough()` / `z.looseObject(...)` unless forwarding unknown keys is explicitly required and documented.

## Zod v4 API Hygiene
- Use Zod v4 top-level format validators (`z.email()`, `z.url()`, `z.uuid()`, `z.iso.datetime()`, `z.iso.date()`) instead of deprecated chained `z.string().email()` / `.url()` / `.uuid()` / `.datetime()` calls.
- Use `z.enum(...)` (not deprecated `z.nativeEnum(...)`) for both literal tuples and TypeScript enums, and `.extend(...)` (not deprecated `.merge(...)`) to compose object schemas.
- Read validation failures from `error.issues` (never removed v3 `error.errors`), and format errors with `z.flattenError(error)`, `z.treeifyError(error)`, or `z.prettifyError(error)` instead of deprecated `error.format()` / `error.flatten()`.

## Parsing, Coercion & Unions
- Use `.safeParse()` at untrusted UI, URL search-param, `localStorage`, and `JSON.parse` boundaries so invalid input is handled gracefully; reserve `.parse()` for centralized boundary modules (`shared/api/http.ts`, `shared/config/env.ts`) that intentionally throw on contract violations.
- Never use `z.coerce.boolean()` on string inputs (`"false"` and `"0"` coerce to `true`); use `z.stringbool()` for env/query flags or explicit boolean parsing. Guard `z.coerce.number()` on form strings (empty string `""` coerces to `0`) by rejecting blank strings or using explicit `z.preprocess`.
- Model tagged multi-variant shapes with `z.discriminatedUnion("type", [...])` rather than flat `z.union([...])` for clearer error paths and faster matching.
- Keep `.refine()`, `.superRefine()`, and `.transform()` synchronous unless callers invoke `.parseAsync()` / `.safeParseAsync()` (synchronous `.parse()` / `.safeParse()` throws on async refinements).
