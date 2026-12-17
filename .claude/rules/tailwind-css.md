---
paths:
  - "**/*.css"
  - "**/*.tsx"
  - "**/*.jsx"
---

# Tailwind CSS v4

## CSS-First Configuration
- Use v4 CSS-first entrypoints (`@import "tailwindcss";`, `@theme { ... }`, `@custom-variant`) with `@tailwindcss/vite`; never write v3 `@tailwind base; @tailwind components; @tailwind utilities;` directives or a redundant `tailwind.config.js`.
- Define colors, typography, spacing, and radii as semantic `@theme` tokens / CSS custom properties instead of repeating arbitrary hex values (`bg-[#...]`).
- Prefer semantic token classes over raw shades (`bg-white`, `text-black`) so dark mode and theming work, using only names the repo's `@theme` defines (the scaffold ships `bg-surface`, `bg-surface-subtle`, `text-ink`, `text-muted`, `border-border`, `bg-accent`). Tailwind emits nothing for an unknown class, so check `@theme` before using one and add the token there first.

## Theming & Dark Mode
- Theme by overriding the same `@theme` tokens per scheme (`@media (prefers-color-scheme: dark) { :root { --color-surface: ...; } }`, or `[data-theme=dark]` for a user toggle) so components never need `dark:` color utilities; a `dark:bg-gray-900` next to a semantic token is a missing token.
- For a user toggle, declare `@custom-variant dark (&:where([data-theme=dark], [data-theme=dark] *));`, offer light, dark, and system, persist the choice in `localStorage` inside `try/catch`, and follow `prefers-color-scheme` through `matchMedia` + `useSyncExternalStore` while "system" is selected.
- Set `color-scheme` (`<meta name="color-scheme" content="light dark">` and on `:root`) so native inputs, scrollbars, and form controls match the theme.
- Avoid the flash of the wrong theme with an external script or `color-scheme` media defaults, never an inline `<script>` in `index.html`, which a strict CSP blocks (`security.md`).
- Meet AA contrast in every theme (`accessibility.md`); check both whenever a token changes.

## Static Classes & Composition
- Write complete, static class names so the scanner keeps them in production builds; never build them from template fragments (`` `text-${status}-600` ``), use a lookup object of full class strings.
- In reusable primitives that accept `className` or variants, compose with `cn()` (`clsx` + `tailwind-merge`) or `cva`, not string concatenation, to avoid utility conflicts.

## Cascade & Utility Discipline
- Avoid `!important` (v4 trailing `class!` or CSS) and inline `style={{ ... }}` except for truly dynamic runtime values (measured coordinates, custom-property percentages).
- Define custom utilities with v4 `@utility <name> { ... }` (so `hover:`/`md:` variants work), and put custom base resets or component classes in explicit `@layer base` / `@layer components` blocks.
- Dry up repeated class patterns with React components, not sprawling `@apply` chains.

## Translucent Surfaces (Glass)
- Define glass once as a token-driven `@utility` (`@utility glass { ... }`: surface alpha, blur, border, and shadow from `@theme` tokens, with light and dark values); never sprinkle per-component `backdrop-blur-[..]`, `bg-white/10`, or arbitrary `[backdrop-filter:...]`.
- Keep text on glass at AA contrast against the worst-case backdrop (bright photo, busy content) in every theme (`accessibility.md`); raise surface opacity instead of adding text shadows.
- Swap in an opaque surface under `prefers-reduced-transparency: reduce`, `forced-colors: active`, and `@supports not (backdrop-filter: blur(1px))` (`browser-support.md`).
- Blur is expensive paint: keep few blurred layers on screen, never stack glass on glass, never blur large scrolling regions, and never animate `backdrop-filter`; animate the surface's `opacity`/`transform` instead (`performance.md`).

## Responsive & Layout Resilience
- Style mobile-first, layering `sm:`/`md:`/`lg:` upward; prefer logical utilities (`ms-*`, `me-*`, `ps-*`, `pe-*`, `start-*`, `end-*`) over `ml-*`/`mr-*` when RTL or multi-locale support applies.
- Prefer `min-h-dvh` over `h-screen`/`min-h-screen` (mobile address-bar clipping), using a fixed `h-dvh` only for shells whose content scrolls inside (`responsive-design.md`), and `w-full` over `w-screen` (Windows horizontal scrollbars).
- Prevent blowout from dynamic or translated text: `min-w-0` on flex/grid children with truncating or wrapping text, `break-words`/`truncate` on long unbroken strings (emails, URLs, IDs), and no fixed pixel widths on buttons/labels.
- Use tokenized z-index layers or the native Top Layer (`<dialog>.showModal()`, Popover API) instead of arbitrary `z-[9999]`.
- Never put essential information or controls behind hover alone (`group-hover:` without focus-within/tap visibility on touch devices); hover only enhances focus- and tap-reachable UI.
- Focus-visible and `motion-reduce:` requirements: `accessibility.md`; animation, hover feedback, and overlays: `motion-interaction.md`.
