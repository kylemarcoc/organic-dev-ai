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
- Prefer semantic token classes (`bg-surface`, `text-foreground`, `text-muted`, `border-subtle`) over raw shades (`bg-white`, `text-black`) so dark mode and theming work.

## Static Classes & Composition
- Write complete, static class names so the scanner keeps them in production builds; never build them from template fragments (`` `text-${status}-600` ``), use a lookup object of full class strings.
- In reusable primitives that accept `className` or variants, compose with `cn()` (`clsx` + `tailwind-merge`) or `cva`, not string concatenation, to avoid utility conflicts.

## Cascade & Utility Discipline
- Avoid `!important` (v4 trailing `class!` or CSS) and inline `style={{ ... }}` except for truly dynamic runtime values (measured coordinates, custom-property percentages).
- Define custom utilities with v4 `@utility <name> { ... }` (so `hover:`/`md:` variants work), and put custom base resets or component classes in explicit `@layer base` / `@layer components` blocks.
- Dry up repeated class patterns with React components, not sprawling `@apply` chains.

## Responsive & Layout Resilience
- Style mobile-first, layering `sm:`/`md:`/`lg:` upward; prefer logical utilities (`ms-*`, `me-*`, `ps-*`, `pe-*`, `start-*`, `end-*`) over `ml-*`/`mr-*` when RTL or multi-locale support applies.
- Prefer `h-dvh`/`min-h-dvh` over `h-screen`/`min-h-screen` (mobile address-bar clipping) and `w-full` over `w-screen` (Windows horizontal scrollbars).
- Prevent blowout from dynamic or translated text: `min-w-0` on flex/grid children with truncating or wrapping text, `break-words`/`truncate` on long unbroken strings (emails, URLs, IDs), and no fixed pixel widths on buttons/labels.
- Use tokenized z-index layers or the native Top Layer (`<dialog>.showModal()`, Popover API) instead of arbitrary `z-[9999]`.
- Never put essential information or controls behind hover alone (`group-hover:` without focus-within/tap visibility on touch devices); hover only enhances focus- and tap-reachable UI.
- Focus-visible and `motion-reduce:` requirements: `accessibility.md`; animation, hover feedback, and overlays: `motion-interaction.md`.
