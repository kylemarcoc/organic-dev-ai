---
paths:
  - "**/*.tsx"
  - "**/*.jsx"
  - "**/use*.ts"
  - "**/forms/**/*.ts"
  - "**/*form*.ts"
  - "**/*.schemas.ts"
  - "**/*.schema.ts"
---

# React Hook Form

## Schema & Type Discipline
- Validate forms with a Zod schema via `zodResolver(schema)` from `@hookform/resolvers/zod` as the single source of truth; do not combine a schema `resolver` with inline `register(..., { required, pattern, minLength, validate })` rules (RHF ignores inline validation rules when a resolver is active).
- Derive form types from the schema (`z.input<typeof schema>` for input values and `z.output<typeof schema>` / `z.infer<typeof schema>` for validated submit output when transforms or coercion differ) rather than duplicating manual interfaces.
- Always provide complete, typed `defaultValues` (or reactive `values` for server-backed forms) to `useForm(...)` so inputs never switch between uncontrolled (`undefined`) and controlled state and `isDirty`/`reset()` stay reliable.

## Registration, Controlled Inputs & Field Arrays
- Prefer uncontrolled `{...register("fieldName")}` for native HTML inputs (`<input>`, `<select>`, `<textarea>`); reserve `<Controller>` / `useController` for custom or third-party controlled components without standard DOM refs.
- Never use the removed v6 `ref={register}` pattern, and never mix `register()` with manual `value`/`onChange` state on the same input.
- With `useFieldArray`, always use `key={field.id}` (never array `index`) so inserts, removals, and reorders preserve input state, and avoid stacking multiple array mutations synchronously in one tick.

## Performance & State Subscriptions
- Avoid calling `watch()` with no arguments or calling `watch("field")` high in the tree when only a subtree needs updates; isolate reactive subscriptions in child components with `useWatch({ control, name })`.
- Destructure `formState` properties (`errors`, `isDirty`, `isSubmitting`, `isValid`) during render—or isolate them with `useFormState({ control })`—so Proxy subscriptions stay minimal and accurate.
- Use `getValues()` inside event handlers or callbacks when you only need a point-in-time snapshot without subscribing to re-renders.

## Submission, Async Sync & Server Errors
- Bind `<form onSubmit={handleSubmit(onValid)} noValidate>` so schema validation controls error UX instead of inconsistent native browser tooltips.
- Return the async promise from `onValid` and guard submit buttons with `formState.isSubmitting` (or the mutation's `isPending`) to prevent duplicate submissions.
- Prefer `useForm({ values })` over `useEffect` + `reset()` when syncing server data into a form; when calling `reset()` after submission, invoke it in a resolved callback or `useEffect` on `isSubmitSuccessful` rather than mid-render.
- Surface server validation failures via `setError("fieldName", { type: "server", message })` and form-level failures via `setError("root.serverError", { message })` instead of parallel error `useState`.

## Accessibility
- Pair every form control with a `<label htmlFor={id}>`, set `aria-invalid={Boolean(error)}`, and wire inline error messages with `aria-describedby` and `role="alert"` (or an `aria-live="polite"` error summary).
- Keep `shouldFocusError: true` (default) so keyboard and screen-reader focus moves to the first invalid field on failed submit.
