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
- Remember that every `VITE_*` environment variable is bundled into public client JavaScript—never store secrets in `VITE_*` variables.
- Keep real `.env` files untracked and document required keys in `.env.example` using safe placeholder values.

## XSS & Unsafe DOM Sinks
- Avoid `dangerouslySetInnerHTML`, `innerHTML`, `outerHTML`, `document.write`, `eval`, and `new Function`.
- If rendering untrusted HTML is strictly required, sanitize it immediately before the sink with a maintained sanitizer (e.g., DOMPurify) using a strict allowlist.

## Safe URLs, Links & Messaging
- Validate any user- or API-supplied URL before assigning it to `href`, `src`, or `window.location`. Allow only safe protocols (`https:`, `http:`, `mailto:`) and explicitly reject `javascript:` and `data:` schemes.
- Validate internal redirect targets as relative paths starting with a single `/` (reject protocol-relative `//evil.com`).
- Add `rel="noopener noreferrer"` on external links using `target="_blank"`.
- Always verify `event.origin` and validate payload shape before handling `window.postMessage` events.

## Auth, Storage & Dependencies
- Do not store sensitive session tokens or PII in `localStorage`/`sessionStorage` when `HttpOnly`, `SameSite`, `Secure` cookies are available.
- Keep dependencies minimal, prefer well-maintained packages, commit lockfile updates, and avoid running untrusted scripts.
