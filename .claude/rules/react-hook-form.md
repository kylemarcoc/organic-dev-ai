---
paths:
  - "**/forms/**/*.{ts,tsx,js,jsx}"
  - "**/*Form.{ts,tsx,js,jsx}"
  - "**/*Form/**/*.{ts,tsx,js,jsx}"
  - "**/*-form.{ts,tsx,js,jsx}"
  - "**/*.form.{ts,tsx,js,jsx}"
---

# React Hook Form

## Schema & Type Discipline
- Validate with a Zod schema via `zodResolver(schema)` (`@hookform/resolvers/zod`) as the single source of truth; never add inline `register(..., { required, pattern, minLength, validate })` rules alongside a resolver (RHF ignores them when a resolver is active).
- Always pass complete, typed `defaultValues` (or reactive `values` for server-backed forms) to `useForm(...)` so inputs never switch between uncontrolled (`undefined`) and controlled and `isDirty`/`reset()` stay reliable.

## Registration, Controlled Inputs & Field Arrays
- Use uncontrolled `{...register("fieldName")}` for native `<input>`, `<select>`, `<textarea>`; reserve `<Controller>`/`useController` for custom or third-party controlled components without standard DOM refs.
- Never use the removed v6 `ref={register}` pattern, and never mix `register()` with manual `value`/`onChange` state on one input.
- In `useFieldArray`, use `key={field.id}` (never array `index`) so inserts, removals, and reorders keep input state, and avoid stacking several array mutations synchronously in one tick.

## Subscriptions & Performance
- Avoid argument-less `watch()`, and `watch("field")` high in the tree when only a subtree needs updates; isolate subscriptions in children with `useWatch({ control, name })`.
- Destructure `formState` properties (`errors`, `isDirty`, `isSubmitting`, `isValid`) during render, or isolate them with `useFormState({ control })`, so Proxy subscriptions stay minimal and accurate.
- Use `getValues()` in event handlers or callbacks for a point-in-time snapshot without subscribing to re-renders.

## Submission, Async Sync & Server Errors
- Bind `<form onSubmit={handleSubmit(onValid)} noValidate>` so schema validation, not inconsistent native browser tooltips, controls error UX.
- Return the async promise from `onValid` and guard submit buttons with `formState.isSubmitting` (or the mutation's `isPending`) to prevent duplicate submissions.
- Sync server data with `useForm({ values })` rather than `useEffect` + `reset()`; call post-submit `reset()` in a resolved callback or a `useEffect` on `isSubmitSuccessful`, never mid-render.
- Surface server field errors with `setError("fieldName", { type: "server", message })` and form-level failures with `setError("root.serverError", { message })`, not parallel error `useState`.

## Unsaved Changes
- Guard in-app navigation away from a dirty form with `useBlocker(isDirty && !isSubmitting && !isSubmitSuccessful)` and confirm through the shared `AlertDialog` ("Discard changes" vs. "Keep editing", `ui-ux.md`), calling `blocker.proceed()`/`blocker.reset()`; never `window.confirm`.
- Add a `beforeunload` listener only while the form is dirty (in an effect with cleanup) to cover reloads and tab closes; never register it unconditionally.
- Release the guard after a successful submit (`isSubmitSuccessful` or `reset(values)`) so post-save navigation is not blocked.

## Accessibility
- Drive the label, error, and announcement wiring (`accessibility.md`) from RHF state: `aria-invalid={Boolean(errors.field)}` and an `aria-describedby` id that renders only while `errors.field` exists.
- Keep `shouldFocusError: true` (default) so focus moves to the first invalid field on failed submit.
