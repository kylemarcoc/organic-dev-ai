---
paths:
  - "**/*.ts"
  - "**/*.tsx"
  - "**/*.js"
  - "**/*.jsx"
  - "**/*.html"
  - "package.json"
  - "vite.config.*"
  - ".env*"
---

# Frontend Security

## Secrets & Environment Variables
- Never hardcode API keys, tokens, passwords, or private endpoints in source, tests, or fixtures.
- Every `VITE_*` variable ships in public client JS: never put secrets, signing keys, privileged admin flags, or feature bypasses in `VITE_*`, name client vars with secret patterns (`VITE_*SECRET*`, `VITE_*PRIVATE*`, `VITE_*PASSWORD*`), set `vite.config.*` `envPrefix` to `""`, or inline server `process.env.*` secrets via Vite `define`.
- Keep real `.env` files untracked; document required keys in `.env.example` with safe placeholders.

## XSS & Unsafe DOM Sinks
- Avoid `dangerouslySetInnerHTML`, `innerHTML`, `outerHTML`, `document.write`, `eval`, and `new Function`.
- When untrusted HTML must render, sanitize it immediately before the sink with a maintained sanitizer (DOMPurify) and a strict allowlist.

## URLs, Links & Messaging
- Validate user- or API-supplied URLs before assigning them to `href`, `src`, or `window.location`: allow only `https:`, `http:`, and `mailto:`, and reject `javascript:` and `data:` (especially `data:text/html`).
- Validate `?redirect=`/`?next=` targets with the single-leading-`/` rule in `auth.md`.
- Add `rel="noopener noreferrer"` to external `target="_blank"` links, and pass `"noopener,noreferrer"` as the third argument to `window.open(url, "_blank", ...)`.
- Verify `event.origin` and payload shape before handling `postMessage` events, and send with an explicit `targetOrigin` (never `"*"`).

## Tokens, CSP & Dependencies
- Never store auth tokens, JWTs, credentials, or PII in `localStorage`/`sessionStorage` (including via Zustand `persist`); prefer `HttpOnly`, `SameSite`, `Secure` cookies, or short-lived in-memory tokens when cookie auth is unavailable.
- Keep HTML and bundles compatible with a strict CSP (no inline `<script>`, no `unsafe-eval`), and add SRI (`integrity` + `crossorigin`) to external CDN scripts/stylesheets in `index.html`.
- Keep dependencies minimal and well-maintained, commit lockfile updates, and avoid running untrusted scripts; add or upgrade packages through `/upgrade-dependencies` (vetting, one major at a time, codemods, full verification).
