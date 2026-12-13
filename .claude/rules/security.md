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
- Never hardcode API keys, tokens, passwords, or private endpoints in source code, tests, or fixtures.
- Every `VITE_*` environment variable is bundled into public client JavaScript—never store secrets, signing keys, privileged admin flags, or feature bypasses in `VITE_*` variables, name client env vars with secret patterns (`VITE_*SECRET*`, `VITE_*PRIVATE*`, `VITE_*PASSWORD*`), broaden `vite.config.*` `envPrefix` to `""`, or inline server `process.env.*` secrets via Vite `define`.
- Keep real `.env` files untracked and document required keys in `.env.example` using safe placeholder values.

## XSS & Unsafe DOM Sinks
- Avoid `dangerouslySetInnerHTML`, `innerHTML`, `outerHTML`, `document.write`, `eval`, and `new Function`.
- If rendering untrusted HTML is strictly required, sanitize it immediately before the sink with a maintained sanitizer (e.g., DOMPurify) using a strict allowlist.

## Safe URLs, Links & Messaging
- Validate any user- or API-supplied URL before assigning it to `href`, `src`, or `window.location`. Allow only safe protocols (`https:`, `http:`, `mailto:`) and explicitly reject `javascript:` and `data:` (especially `data:text/html`) schemes.
- Validate `?redirect=` / `?next=` targets with the single-leading-`/` rule in `auth.md`.
- Add `rel="noopener noreferrer"` on external links using `target="_blank"`, and pass `"noopener,noreferrer"` as the third argument to `window.open(url, "_blank", ...)`.
- Always verify `event.origin` and validate payload shape before handling `window.postMessage` events, and pass an explicit `targetOrigin` (never `"*"`) when sending messages.

## Auth, Storage, CSP & Dependencies
- Do not store auth tokens, JWTs, credentials, or PII in `localStorage` or `sessionStorage` (including via Zustand `persist`); prefer `HttpOnly`, `SameSite`, `Secure` cookies (or short-lived in-memory tokens when cookie auth is unavailable).
- Keep HTML and client bundles compatible with a strict Content-Security-Policy (no inline `<script>` blocks or `unsafe-eval`), and include Subresource Integrity (`integrity` + `crossorigin`) for external CDN scripts/stylesheets in `index.html`.
- Keep dependencies minimal, prefer well-maintained packages, commit lockfile updates, and avoid running untrusted scripts.
