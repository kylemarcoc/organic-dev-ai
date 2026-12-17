---
paths:
  - "vite.config.*"
  - "tsconfig*.json"
  - "package.json"
  - ".browserslistrc"
  - "**/*.css"
  - "playwright.config.*"
---

# Browser Support Target

## Declare One Target
- Find the repo's declared target before using a newer platform feature: Vite `build.target`, a `browserslist` entry, or a documented support policy. When none exists, ask; otherwise assume Vite's default (Baseline Widely Available) and say so in the summary.
- Keep `tsconfig` `lib` no newer than the target: a `lib` of ES2023 lets `.toSorted()` typecheck, but Vite transpiles syntax only and never polyfills methods, so the target must support them too.
- Raise the target deliberately (a reviewed change to `build.target` or `browserslist`, noted in the release), never implicitly by using a newer API.

## Newer Platform Features
- Before relying on an API or CSS feature newer than the target (CSS anchor positioning, `@starting-style`, `transition-behavior: allow-discrete`, View Transitions, `AbortSignal.any`, `Array.prototype.toSorted`, `Promise.withResolvers`, `Set` methods), check its support against the target and choose one:
  - progressive enhancement: the experience without it is complete (`@supports`, feature detection with `in`/`typeof`);
  - a fallback path in the same change;
  - a scoped, imported polyfill for that feature only.
- Never ship a feature the target lacks without one of those three; a silent `TypeError` in Safari or Firefox breaks the whole route.
- Prefer CSS `@supports` and JS feature detection over user-agent sniffing.

## Engines in Tests
- Run E2E on Chromium by default; add a WebKit project (`devices["iPhone 13"]` or `devices["Desktop Safari"]`) for Safari-sensitive work (date/time inputs, `dvh` and safe areas, scroll and focus behavior, media, Popover/dialog) and a Firefox project when the target includes it.
- Treat a WebKit-only failure as a real bug when Safari is in the target, not as test flakiness.

## Related Rules
- `dvh`/`svh` usage: `responsive-design.md`. Motion features and reduced motion: `motion-interaction.md`. Release notes for target changes: `release-deployment.md`.
