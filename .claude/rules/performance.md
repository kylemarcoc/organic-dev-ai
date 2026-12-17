---
paths:
  - "**/*.tsx"
  - "**/*.jsx"
  - "**/api/**/*.{ts,js}"
  - "**/use*.{ts,js}"
  - "**/*.css"
  - "**/*.html"
  - "vite.config.*"
---

# Frontend Performance

## Measurement & Restraint
- Measure (React DevTools Profiler, browser Performance/Network panels, bundle analysis) before optimizing.
- Do not add `useMemo`, `useCallback`, or `React.memo` by default; memoize only measurably expensive work or a verified re-render bottleneck.

## Async Waterfalls
- Run independent async work in parallel (`Promise.all`/`Promise.allSettled`, or `useQueries`) instead of sequential `await`s.
- Avoid fetch-on-render waterfalls: start sibling queries concurrently and prefetch route- or intent-triggered data via shared query factories.

## Bundle Size & Tree-Shaking
- Dynamically `import()` heavy, interaction-gated dependencies (charts, rich-text editors, PDF/CSV exporters, syntax highlighters, maps) instead of loading them on the initial bundle path.
- Avoid root CommonJS utility imports (`lodash`) and namespace imports (`import * as`) from large icon packages (`lucide-react`, `@mui/icons-material`, `@heroicons/react`, `react-icons`, `@tabler/icons-react`); use native APIs, `lodash-es`, or named/subpath imports.
- Keep large static datasets, inline SVGs, and media out of eager JS chunks; load them on demand or serve them as static assets.

## Core Web Vitals
- CLS: give `<img>`, `<video>`, async embeds, and skeletons explicit `width`/`height` or an `aspect-*` ratio.
- LCP: add `loading="lazy"` and `decoding="async"` to below-the-fold images; never lazy-load the above-the-fold hero (use `fetchPriority="high"`).
- Serve content images at the rendered size: `srcSet` with width descriptors plus a `sizes` that matches the layout, modern formats (AVIF/WebP) via `<picture>` with a fallback, and never a full-resolution original scaled down by CSS.
- Avoid render-blocking external `<script src>` in HTML (use `type="module"`, `defer`, or `async`); load web fonts with `font-display: swap` and only the needed weights/subsets.
- INP: keep input, scroll, and resize handlers light; defer expensive derived updates with `useTransition`/`useDeferredValue`, or debounce/throttle high-frequency work.

## Large Lists
- Paginate, virtualize (`@tanstack/react-virtual`), or use CSS `content-visibility: auto` for long lists and large tables instead of rendering hundreds of nodes eagerly.
