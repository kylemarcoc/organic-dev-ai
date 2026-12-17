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
- Define schemas once at module scope, never inside React render bodies or per-request callbacks.
- Derive types from schemas (`z.infer<typeof schema>`, or `z.input<typeof schema>` and `z.output<typeof schema>` when defaults, coercion, or transforms differ) instead of hand-maintained parallel interfaces.
- Never use `z.any()`; model opaque payloads with `z.unknown()` and narrow explicitly, or validate the concrete shape.
- Use default stripping `z.object(...)` or `z.strictObject(...)` at API and mutation boundaries; avoid `.passthrough()`/`z.looseObject(...)` unless forwarding unknown keys is explicitly required and documented.

## Zod v4 API Hygiene
- Use v4 top-level format validators (`z.email()`, `z.url()`, `z.uuid()`, `z.iso.datetime()`, `z.iso.date()`), not deprecated chained `z.string().email()`/`.url()`/`.uuid()`/`.datetime()`.
- Use `z.enum(...)` (not deprecated `z.nativeEnum(...)`) for literal tuples and TypeScript enums, and `.extend(...)` (not deprecated `.merge(...)`) to compose object schemas.
- Read failures from `error.issues` (never removed v3 `error.errors`); format with `z.flattenError(error)`, `z.treeifyError(error)`, or `z.prettifyError(error)`, not deprecated `error.format()`/`error.flatten()`.

## Parsing, Coercion & Unions
- Use `.safeParse()` at untrusted UI, URL search-param, `localStorage`, and `JSON.parse` boundaries; reserve `.parse()` for central boundary modules (`shared/api/http.ts`, `shared/config/env.ts`) that intentionally throw on contract violations.
- Never use `z.coerce.boolean()` on string inputs (`"false"` and `"0"` coerce to `true`); use `z.stringbool()` for env/query flags or explicit parsing. Guard `z.coerce.number()` on form strings (`""` coerces to `0`) by rejecting blanks or using explicit `z.preprocess`.
- Model tagged variants with `z.discriminatedUnion("type", [...])`, not flat `z.union([...])`, for clearer error paths and faster matching.
- Keep `.refine()`, `.superRefine()`, and `.transform()` synchronous unless callers use `.parseAsync()`/`.safeParseAsync()` (sync `.parse()`/`.safeParse()` throws on async refinements).
