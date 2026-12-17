---
paths:
  - "index.html"
  - "vite.config.*"
  - "public/_headers"
  - "public/_redirects"
  - "**/vercel.json"
  - "**/netlify.toml"
  - "**/staticwebapp.config.json"
  - "**/firebase.json"
  - "**/wrangler.{toml,json,jsonc}"
  - "**/nginx*.conf"
  - "**/Dockerfile*"
  - "**/{sw,service-worker}.{ts,js}"
  - "**/config/env.{ts,js}"
  - ".github/workflows/*.{yml,yaml}"
---

# Release & Deployment

## HTTP Cache Policy
- Serve `index.html` (every HTML entry), `sw.js`, and runtime config files with `Cache-Control: no-cache` so the next navigation after a deploy picks up the new release.
- Serve content-hashed build output (`dist/assets/*`) with `Cache-Control: public, max-age=31536000, immutable`.
- Give unhashed `public/` files (favicon, `robots.txt`, OG images) a short `max-age` or `no-cache`; their URL never changes, so never mark them `immutable`.
- Let the API set its own headers; user-specific `/api/*` responses need `private, no-store`, never the static host's catch-all policy.
- Never serve HTML or `sw.js` with `immutable` or a long `max-age`: a cached shell pins users to chunks the next deploy deletes.

## SPA Fallback & Real 404s
- Fall back to `index.html` only for navigation requests. Missing `.js`/`.css`/`.map`/media files must return a real `404`, not `200 text/html` (that surfaces as a MIME-type module error and hides the real failure); add an explicit `/assets/*` rule ahead of the fallback when the host's default rewrite catches everything.
- Exclude `/api/*` from the SPA fallback so a missing endpoint returns a JSON `404` instead of the app shell.
- Keep Vite `base`, the router `basename`, and the host's deploy sub-path identical when the app is not served from `/`.

## Build-Time vs. Runtime Configuration
- `import.meta.env.VITE_*` values are inlined at build time, so one build carries one environment's values. Either build per environment, or promote a single artifact and load per-environment values at runtime (for example a `no-cache` `/config.json` validated with Zod before the first render).
- Never hardcode stage-specific endpoints (staging API URLs, preview hosts) in source that gets promoted across environments.
- Document every new config key in `.env.example` and confirm it exists in each deploy environment before release. Secret handling stays in `security.md`.

## Release Identity & Source Maps
- Stamp each build with a release ID (commit SHA or version, for example `VITE_APP_RELEASE` set in CI) and attach it to error tracking, logs, and a `<meta>` tag or `/version.json`, so a live page traces back to a commit.
- Build production with `build.sourcemap: 'hidden'` (emits `.map` files without a `sourceMappingURL` comment), upload the maps to error tracking keyed by release ID, then remove them from the deploy output or block `*.map` at the host.
- Never ship `sourcemap: true` or `'inline'` to production for closed-source apps.

## Rolling Deploys & Service Workers
- Keep the previous release's hashed assets reachable for a grace period (atomic deploys or retained `assets/`) so open tabs can still load lazy chunks; the `vite:preloadError` recovery in `react-vite.md` is the fallback, not the plan.
- When a service worker controls the page, let the new worker wait, show an update prompt, `postMessage({ type: "SKIP_WAITING" })` on confirm, and reload once on `controllerchange`.
- Never combine blind `skipWaiting()` + `clients.claim()` + `location.reload()` mid-session (it discards unsaved input), and version service-worker caches by release, deleting old ones in `activate`.

## Rollout & Rollback
- Ship database and API changes expand-and-contract (old and new clients both work for one release) so the frontend can roll back on its own.
- Know the rollback path before deploying (redeploy the previous artifact or the host's instant rollback) and confirm it is compatible with migrations and runtime config.
- Put risky behavior behind a flag that can be switched off without a redeploy.
- Mark staging and preview deploys `noindex` per `seo.md`.

## Related Rules
- `VITE_*` secrets, CSP & SRI: `security.md` (starter headers in `templates/security-headers.json`). Chunk-load recovery: `react-vite.md`. Error tracking and telemetry: `error-handling.md`. Pre-ship gate: `/prepare-release`.
