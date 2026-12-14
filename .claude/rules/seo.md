---
paths:
  - "index.html"
  - "public/robots.txt"
  - "**/router.{ts,tsx,js,jsx}"
  - "**/routes/**/*.{ts,tsx,js,jsx}"
  - "**/pages/**/*.{ts,tsx,js,jsx}"
  - "**/*Layout.{tsx,jsx}"
  - "vite.config.*"
---

# SEO & Link Previews for Client-Rendered SPAs

## Decide Indexability First
- Before adding SEO work, determine whether the app (or route) is meant to be found via search or shared as a link preview; ask when unclear.
- For internal, authenticated, or staging apps, add `<meta name="robots" content="noindex">` to `index.html` (or an `X-Robots-Tag: noindex` header) and a `robots.txt` `Disallow: /`, then skip the rest of this file.

## Static vs. Runtime Metadata
- Many crawlers and all major link-preview bots (Slack, X, LinkedIn, Facebook) do not execute JavaScript; they see only the static `index.html`. Put the site-wide `<meta name="description">`, `og:*`, and `twitter:*` defaults there.
- Set per-route `<title>`, `<meta>`, and `<link rel="canonical">` by rendering them in the route component (React 19 hoists them into `<head>`); do not add `react-helmet` / `react-helmet-async`.
- Keep exactly one `<title>` in `<head>`: React inserts a rendered `<title>` beside the static `index.html` one without removing it. Once routes render their own titles, drop the static `<title>` or ensure no route renders without one.
- Never claim runtime-injected tags fix link previews or non-JS crawlers. When public content routes need per-page previews or indexing, raise prerendering/SSG (e.g., React Router framework-mode `prerender`, or a Vite prerender step) with the user.

## Crawlable Routing
- Use history routing (`createBrowserRouter`), never hash routing (`createHashRouter` / `HashRouter`); `#/path` URLs are not indexed as distinct pages.
- The SPA catch-all route returns HTTP `200`, so render `<meta name="robots" content="noindex">` in the NotFound view to avoid soft-404 indexing.
- Emit one absolute canonical URL per indexable page, excluding tracking, sort, and filter params that duplicate content.

## Public-Site Assets
- Serve `robots.txt` and `sitemap.xml` from `public/`, listing only canonical, indexable URLs.
- Use absolute HTTPS URLs for `og:image` / `twitter:image` (≈1200×630) and `og:url`.
- Add `hreflang` alternates only when a localized version of the page actually exists.

## Related Rules
- Route titles, heading hierarchy, and image `alt` text: `accessibility.md`. Core Web Vitals: `performance.md`. Crawlable `<Link>` navigation and the `*` 404 route: `react-router.md`.
