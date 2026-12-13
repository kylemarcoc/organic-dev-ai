---
paths:
  - "**/*.css"
  - "**/*.tsx"
  - "**/*.jsx"
---

# Tailwind CSS

## Design Tokens First
- Define colors, typography, spacing, and radii as semantic CSS custom properties / theme tokens rather than repeating arbitrary hex values (`bg-[#...]`) across components.
- Prefer semantic token classes (`bg-surface`, `text-muted`, `border-subtle`) over raw palette shades when a theme layer exists.

## Static Class Detection
- Always write complete, static Tailwind class names so Tailwind's content scanner preserves them in production builds.
- Never construct class names dynamically with template fragments (e.g., `` `text-${status}-600` ``); use an explicit lookup object mapping variants to full class strings.

## Cascade & Utility Discipline
- Avoid `!important` (`!`) overrides and inline `style={{ ... }}` except for truly dynamic runtime values (e.g., measured coordinates, CSS custom property percentages).
- Place any custom base resets, component classes, or utilities inside explicit `@layer` blocks to keep specificity predictable.
- Keep repeated multi-class patterns dry through React components rather than sprawling `@apply` chains.

## Responsive, Focus & Motion
- Style mobile-first and layer responsive breakpoints (`sm:`, `md:`, `lg:`) upward.
- Preserve visible keyboard focus styles (`focus-visible:outline-*` or `focus-visible:ring-*`); never remove outlines without a clear replacement.
- Animate compositor-friendly properties (`transform`, `opacity`) instead of layout properties (`width`, `height`, `top`, `left`), and guard non-essential animations with `motion-reduce:`.
