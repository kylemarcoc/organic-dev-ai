/**
 * Line-level Tier 2 checks for objectively checkable bullets in the scoped rules:
 *
 * - `no-fetch-spy-in-tests` (testing.md): `fetch` spies/stubs or a mocked TanStack Query in tests.
 * - `no-raw-dark-variant` (tailwind-css.md): `dark:` paired with a raw palette shade.
 * - `no-react-fc` (react-vite.md): `React.FC`/`FunctionComponent` component typing.
 * - `no-unvalidated-route-param` (react-router.md): `useParams()`/`searchParams.get()` cast or `!`.
 * - `no-global-refetch-on-focus-disabled` (tanstack-query.md): `refetchOnWindowFocus: false` in
 *   `QueryClient` defaults.
 * - `no-framer-motion-import` (motion-interaction.md): the legacy `framer-motion` package.
 * - `no-socket-in-component` (tanstack-query.md): `new WebSocket`/`new EventSource` in JSX modules.
 * - `no-missing-preload-error-handler` (react-vite.md): a `src/main.*` entry that calls
 *   `createRoot` without a `vite:preloadError` listener.
 */

const FETCH_MOCK_RES = [
  /\bvi\.spyOn\(\s*(?:globalThis|window|global)\s*,\s*["']fetch["']/,
  /\b(?:globalThis|window|global)\.fetch\s*=\s*(?:vi|jest)\.fn\b/,
  /\bvi\.stubGlobal\(\s*["']fetch["']/,
  /\bvi\.mock\(\s*["']@tanstack\/react-query["']/,
];
const PALETTE =
  "(?:white|black|(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\\d{2,3})";
const RAW_DARK_VARIANT_RE = new RegExp(
  `(?:^|[\\s"'\`{])(?:[\\w-]+:)*dark:(?:[\\w-]+:)*!?(?:bg|text|border(?:-[xytrblse])?|ring|outline|fill|stroke|divide|from|via|to|placeholder|shadow|decoration|caret|accent)-${PALETTE}(?:\\/\\d+)?(?=[\\s"'\`}]|$)`,
);
const REACT_FC_RE = /\bReact\.(?:FC|VFC|FunctionComponent)\b|:\s*(?:FC|VFC|FunctionComponent)\s*</;
const USE_PARAMS_CAST_RE =
  /\buseParams\s*(?:<[^>]*>)?\s*\(\s*\)\s*(?:as\b|\.\s*\w+\s*(?:!(?!=)|as\s+string\b))/;
const SEARCH_PARAM_CAST_RE = /\.get\(\s*["'][^"']+["']\s*\)\s*(?:!(?!=)|as\s+string\b)/;
const REFETCH_FOCUS_OFF_RE = /\brefetchOnWindowFocus\s*:\s*false\b/;
const FRAMER_MOTION_IMPORT_RE = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["']framer-motion(?:\/[^"']*)?["']/;
const SOCKET_RE = /\bnew\s+(?:WebSocket|EventSource)\s*\(/;
const ENTRY_FILE_RE = /(?:^|\/)src\/main\.(?:tsx|ts|jsx|js)$/i;

/**
 * @param {string} filePath
 * @param {string} content
 * @param {string[]} codeLines comment-masked source lines
 * @param {{ isJsTs: boolean, isJsxTsx: boolean, isTsOnly: boolean, isCss: boolean, isTestFile: boolean, usesTanStackQuery: boolean }} ctx
 * @returns {Array<{ severity: "warn", ruleId: string, sourceRule: string, lineIndex: number, message: string, remediation: string }>}
 */
export function findStackHygieneIssues(filePath, content, codeLines, ctx) {
  const { isJsTs, isJsxTsx, isTsOnly, isCss, isTestFile, usesTanStackQuery } = ctx;
  const normPath = filePath.replace(/\\/g, "/");
  const isDts = /\.d\.[cm]?ts$/i.test(normPath);
  const usesSearchParams = isJsTs && /\buseSearchParams\b/.test(content);
  const hasQueryDefaults = usesTanStackQuery && /\bdefaultOptions\b/.test(content);
  const findings = [];
  const warn = (ruleId, sourceRule, lineIndex, message, remediation) => {
    findings.push({ severity: "warn", ruleId, sourceRule, lineIndex, message, remediation });
  };

  for (let i = 0; i < codeLines.length; i += 1) {
    const line = codeLines[i];

    if (isTestFile && FETCH_MOCK_RES.some((re) => re.test(line))) {
      warn(
        "no-fetch-spy-in-tests",
        "testing.md",
        i,
        "Stubbing `fetch` or mocking TanStack Query skips the real `queryFn`, `http.ts` error handling, and Zod parsing.",
        "Mock at the network layer with MSW: `server.use(http.get(url, () => HttpResponse.json(data)))` from the shared `tests/msw/server`.",
      );
    }

    if ((isJsxTsx || isCss) && !isTestFile) {
      const dark = RAW_DARK_VARIANT_RE.exec(line);
      if (dark) {
        warn(
          "no-raw-dark-variant",
          "tailwind-css.md",
          i,
          `\`${dark[0].trim()}\` hardcodes a dark-mode palette shade, so themes drift and every component repeats the dark palette.`,
          "Use a semantic token (`bg-surface`, `text-ink`) and override its value for dark mode in the `@theme` CSS (`tailwind-css.md`, \"Theming & Dark Mode\").",
        );
      }
    }

    if (!isJsTs) continue;

    if (isTsOnly && !isDts && !isTestFile && REACT_FC_RE.test(line)) {
      warn(
        "no-react-fc",
        "react-vite.md",
        i,
        "`React.FC`/`FunctionComponent` typing hides the props contract and adds implicit behavior.",
        "Type props on the function signature: `function Card({ title }: CardProps) { ... }`.",
      );
    }

    if (!isTestFile && (USE_PARAMS_CAST_RE.test(line) || (usesSearchParams && SEARCH_PARAM_CAST_RE.test(line)))) {
      warn(
        "no-unvalidated-route-param",
        "react-router.md",
        i,
        "Route or search param is cast (`as string`) or non-null asserted (`!`); a missing or malformed value crashes later instead of rendering a 404 or fallback.",
        "Parse params with a Zod schema (`schema.safeParse(useParams())`) and render a not-found or fallback state on failure.",
      );
    }

    if (hasQueryDefaults && REFETCH_FOCUS_OFF_RE.test(line)) {
      warn(
        "no-global-refetch-on-focus-disabled",
        "tanstack-query.md",
        i,
        "Disabling `refetchOnWindowFocus` globally leaves every view showing stale data after the user returns to the tab.",
        "Set `staleTime` per query from its freshness needs, and disable focus refetch only on the specific queries that need it.",
      );
    }

    if (FRAMER_MOTION_IMPORT_RE.test(line)) {
      warn(
        "no-framer-motion-import",
        "motion-interaction.md",
        i,
        '`"framer-motion"` is the legacy package name of Motion for React.',
        'Import from `"motion/react"` (or `m` from `"motion/react-m"` with `LazyMotion`) and depend on `"motion"`.',
      );
    }

    if (isJsxTsx && !isTestFile && SOCKET_RE.test(line)) {
      warn(
        "no-socket-in-component",
        "tanstack-query.md",
        i,
        "A realtime connection opened in a component duplicates sockets per mount (twice under StrictMode) and bypasses the query cache.",
        "Own the connection once in `shared/api/`, parse events with Zod, and push them into the cache with `setQueryData`/`invalidateQueries` (`tanstack-query.md`, \"Server Push\").",
      );
    }
  }

  if (isJsTs && ENTRY_FILE_RE.test(normPath) && /\bcreateRoot\s*\(/.test(content) && !content.includes("vite:preloadError")) {
    const lineIndex = Math.max(
      0,
      codeLines.findIndex((l) => /\bcreateRoot\s*\(/.test(l)),
    );
    warn(
      "no-missing-preload-error-handler",
      "react-vite.md",
      lineIndex,
      "The entry module has no `vite:preloadError` listener, so tabs opened before a deploy white-screen when a lazy chunk is gone.",
      'Add `window.addEventListener("vite:preloadError", ...)` that reloads once, guarded by a timestamp in `sessionStorage` to avoid reload loops.',
    );
  }

  return findings;
}
