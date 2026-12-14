---
paths:
  - "**/shared/ui/**/*.{ts,tsx,js,jsx}"
  - "**/components/ui/**/*.{ts,tsx,js,jsx}"
---

# Base UI Primitives

## When It Applies
- Build dialogs, alert dialogs, drawers, popovers, menus, selects, comboboxes, tooltips, tabs, accordions, checkboxes, switches, sliders, and toasts on Base UI (`@base-ui/react`) in repos that already use it or have no headless primitive library yet.
- In a repo that has standardized on another headless library (Radix, React Aria, Headless UI, Ariakit), keep using that library; never mix two headless libraries in one app.
- Never install or import `@base-ui-components/react`: it is the deprecated pre-1.0 name of `@base-ui/react`.
- Do not hand-roll `role="dialog"`, `menu`, `listbox`, or `tooltip` widgets when Base UI ships the primitive.

## Imports & Layering
- Import each component from its subpath: `import { Dialog } from "@base-ui/react/dialog"`.
- Wrap and style each primitive once in `src/shared/ui/` and expose a small, typed API; features compose those wrappers instead of importing `@base-ui/react` and restyling parts (see `ui-ux.md`).
- Type wrapper props from the part's namespace (`Dialog.Root.Props`, `Popover.Popup.Props`) instead of redeclaring them, so the wrapper stays in sync with Base UI.

## Anatomy & Composition
- Keep the full part tree: `Root` -> `Trigger` -> `Portal` -> `Backdrop` or `Positioner` -> `Popup` -> `Title`/`Description`/`Close` (plus `Arrow` for anchored popups). Skipping `Portal` or `Positioner` breaks stacking and collision handling.
- Compose with the `render` prop (`<Menu.Trigger render={<Button variant="ghost" />} />`), never Radix-style `asChild`.
- Build custom parts that need Base UI-style `render` support with `useRender` (`@base-ui/react/use-render`), and combine event handlers with `mergeProps` (`@base-ui/react/merge-props`) instead of overwriting them.
- `className` and `style` accept a function of component state; prefer data-attribute variants for simple cases.

## Styling & Motion
- Style state with Base UI data attributes through Tailwind v4 `data-*` variants: `data-open:`, `data-closed:`, `data-disabled:`, `data-highlighted:`, `data-checked:`, `data-popup-open:`, `data-[side=top]:`. Base UI never sets Radix's `data-state`, so `data-[state=open]:` classes silently do nothing.
- Animate enter and exit with `data-starting-style:` and `data-ending-style:` on transitioned `opacity`/`transform`; Base UI keeps the popup mounted until the exit transition ends. Timing and easing tokens are specified in `motion-interaction.md`.
- Size and orient anchored popups with the positioner CSS variables (`--anchor-width`, `--available-height`, `--available-width`, `--transform-origin`) instead of measuring the DOM in JS.

## State & Accessibility
- Prefer uncontrolled props (`defaultOpen`, `defaultValue`). When the parent must drive state, pass `open` + `onOpenChange` (or `value` + `onValueChange`) as the single source of truth.
- Always render `Dialog.Title` (and `Dialog.Description` when there is supporting text) so the popup gets its accessible name and description.
- Confirm destructive actions with `AlertDialog`, and point `initialFocus` on the popup at the safe action.
- Wrap tooltip regions in one `Tooltip.Provider` with a shared `delay` so adjacent tooltips open instantly after the first.
- Build form controls from `Field.Root`/`Field.Label`/`Field.Control`/`Field.Description`/`Field.Error`, and pass `invalid` to `Field.Root` from the form library's error state. Wire non-native controls (Select, Checkbox, Switch, Slider, NumberField) to React Hook Form with `Controller` (see `react-hook-form.md`).

## App Setup
- Add `isolation: isolate` to the app root (`#root`) so portaled popups always stack above page content, and `position: relative` on `body` so backdrops cover the full visual viewport on iOS Safari.
- Under a strict CSP without `'unsafe-inline'` styles, wrap the app in `CSPProvider` (`@base-ui/react/csp-provider`) with the per-request `nonce` (see `security.md`).

## Enforcement
- `post-edit-guard` blocks `@base-ui-components/react` imports and dependencies (`no-legacy-base-ui-package`).
- In repos whose `package.json` lists `@base-ui/react`, it warns on competing headless-library imports and dependencies and on hand-rolled `role="dialog"`-style widgets (`prefer-base-ui-primitive`).
- In any file that imports Base UI, it warns on Radix `data-[state=...]` selectors (`no-radix-state-selectors`).
- `templates/eslint.config.mjs` restricts `@base-ui-components/react` and ships an opt-in, commented-out ban on competing headless libraries.
