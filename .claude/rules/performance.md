---
paths:
  - "**/*.ts"
  - "**/*.tsx"
  - "**/*.js"
  - "**/*.jsx"
  - "**/*.css"
  - "**/*.html"
  - "vite.config.*"
---

# Frontend Performance

## Measurement & Restraint
- Measure before optimizing (React DevTools Profiler, browser Performance/Network panels, or bundle analysis) instead of guessing bottlenecks.
- Do not wrap trivial expressions or callbacks in `useMemo`, `useCallback`, or `React.memo` by default; memoize only to skip measurably expensive work or fix a verified re-render bottleneck.

## Async & Data Waterfalls
- Parallelize independent async work with `Promise.all` / `Promise.allSettled` (or TanStack Query's `useQueries`) instead of chaining sequential `await` calls.
- Avoid cascading fetch-on-render waterfalls: start independent sibling queries concurrently and prefetch route or intent-triggered data via shared query factories.

## Bundle Size & Tree-Shaking
- Dynamically `import()` heavy, interaction-gated dependencies (charts, rich-text editors, PDF/CSV exporters, syntax highlighters, maps) rather than statically importing them on the initial bundle path.
- Avoid root CommonJS utility imports (`lodash`) and namespace imports (`import * as ...`) from large icon packages (`lucide-react`, `@mui/icons-material`, `@heroicons/react`, `react-icons`, `@tabler/icons-react`); use native APIs, `lodash-es`, or named/subpath imports instead.
- Keep large static datasets, inline SVGs, and media out of eagerly loaded JS chunks; load them on demand or serve them as static assets.

## Core Web Vitals (LCP, CLS, INP)
- Prevent layout shift (CLS): declare explicit `width`/`height` attributes or an `aspect-*` ratio on `<img>`, `<video>`, and async-loaded embeds or skeleton placeholders.
- Protect Largest Contentful Paint (LCP): add `loading="lazy"` and `decoding="async"` to below-the-fold images, and never lazy-load the above-the-fold hero image (use `fetchPriority="high"` instead).
- Avoid render-blocking external `<script src="...">` tags in HTML; use `type="module"`, `defer`, or `async`, and load custom web fonts with `font-display: swap` and only needed weights/subsets.
- Protect responsiveness (INP): keep input, scroll, and resize handlers lightweight; defer expensive derived updates with `useTransition` or `useDeferredValue`, or debounce/throttle high-frequency work.

## Rendering & Large Lists
- Never declare a React component inside another component's render body—recreating the component type every render forces full remounts, DOM thrashing, and lost local state.
- Paginate, virtualize (e.g., `@tanstack/react-virtual`), or apply CSS `content-visibility: auto` for long lists and large tables instead of rendering hundreds of DOM nodes eagerly.
- Keep React Context providers narrowly scoped and separate fast-changing values from stable callbacks so updates do not re-render unrelated subtrees.
