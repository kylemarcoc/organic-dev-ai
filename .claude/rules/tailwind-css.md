---
paths:
  - "**/*.css"
  - "**/*.tsx"
  - "**/*.jsx"
---

# Tailwind CSS v4

## Tailwind v4 CSS-First Configuration
- Use Tailwind CSS v4 CSS-first entrypoints (`@import "tailwindcss";`, `@theme { ... }`, `@custom-variant`) with `@tailwindcss/vite`; never generate legacy v3 `@tailwind base; @tailwind components; @tailwind utilities;` directives or redundant `tailwind.config.js` files.
- Define colors, typography, spacing, and radii as semantic CSS custom properties / `@theme` tokens rather than repeating arbitrary hex values (`bg-[#...]`) across components.
- Prefer theme-safe semantic token classes (`bg-surface`, `text-foreground`, `text-muted`, `border-subtle`) over raw light/dark palette shades (`bg-white`, `text-black`) so dark mode and theming work consistently.

## Static Class Detection & Composition
- Always write complete, static Tailwind class names so Tailwind's scanner preserves them in production builds.
- Never construct class names dynamically with template fragments (e.g., `` `text-${status}-600` ``); use an explicit lookup object mapping variants to full class strings.
- For reusable UI primitives that accept `className` overrides or variants, compose classes through a `cn()` helper (`clsx` + `tailwind-merge`) or `cva` rather than raw string concatenation to prevent utility specificity conflicts.

## Cascade & Utility Discipline
- Avoid `!important` (`!`) overrides and inline `style={{ ... }}` except for truly dynamic runtime values (e.g., measured coordinates, CSS custom property percentages).
- Place any custom base resets, component classes, or utilities inside explicit `@layer` blocks to keep specificity predictable.
- Keep repeated multi-class patterns dry through React components rather than sprawling `@apply` chains.

## Responsive, Focus & Motion
- Style mobile-first and layer responsive breakpoints (`sm:`, `md:`, `lg:`) upward.
- Preserve visible keyboard focus styles (`focus-visible:outline-*` or `focus-visible:ring-*`); never use `outline-none` without a clear `focus-visible:` replacement.
- Animate compositor-friendly properties (`transform`, `opacity`) instead of layout properties (`width`, `height`, `top`, `left`), and guard non-essential animations with `motion-reduce:`.
