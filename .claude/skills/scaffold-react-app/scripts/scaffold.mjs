#!/usr/bin/env node
/**
 * Deterministic React + Vite + TypeScript + Tailwind CSS v4 + TanStack Query v5 + Zod Scaffolder
 *
 * Generates a strict, feature-first (`src/features/`) application skeleton with Vitest,
 * Playwright + axe accessibility checks, strict TypeScript/ESLint configs, and `organic-dev-ai` guardrails.
 *
 * Usage:
 *   node .claude/skills/scaffold-react-app/scripts/scaffold.mjs <target-dir> [options]
 *
 * Options:
 *   --name <kebab-name>       Package name (defaults to basename of <target-dir>)
 *   --starter <kebab-name>    Starter feature slice name (default: "home")
 *   --with-router             Include react-router + lazy src/app/router.tsx
 *   --with-motion             Include motion + a lazy-loaded, reduced-motion-aware MotionProvider
 *   --no-copy-kit             Skip copying .claude/ guardrails from this kit
 *   --kit-root <dir>          Override organic-dev-ai kit root directory
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const KEBAB_NAME_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const DEFAULT_KIT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");

/**
 * Converts a kebab-case identifier into PascalCase.
 * @param {string} kebab
 * @returns {string}
 */
export function toPascalCase(kebab) {
  return kebab
    .split("-")
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join("");
}

/**
 * Parses CLI arguments for the scaffold script.
 * @param {string[]} argv
 * @returns {{
 *   targetDir: string,
 *   appName: string,
 *   starterFeature: string,
 *   withRouter: boolean,
 *   withMotion: boolean,
 *   copyKit: boolean,
 *   kitRoot: string,
 * }}
 */
export function parseScaffoldArgs(argv) {
  let targetDir = "";
  let appName = "";
  let starterFeature = "home";
  let withRouter = false;
  let withMotion = false;
  let copyKit = true;
  let kitRoot = DEFAULT_KIT_ROOT;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--with-router") {
      withRouter = true;
    } else if (arg === "--with-motion") {
      withMotion = true;
    } else if (arg === "--no-copy-kit") {
      copyKit = false;
    } else if (arg === "--name") {
      appName = argv[i + 1] ?? "";
      i += 1;
    } else if (arg === "--starter") {
      starterFeature = argv[i + 1] ?? "";
      i += 1;
    } else if (arg === "--kit-root") {
      kitRoot = path.resolve(argv[i + 1] ?? "");
      i += 1;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else if (!targetDir) {
      targetDir = arg;
    } else {
      throw new Error(`Unexpected positional argument: ${arg}`);
    }
  }

  if (!targetDir) {
    throw new Error(
      "Usage: node .claude/skills/scaffold-react-app/scripts/scaffold.mjs <target-dir> [--name <app-name>] [--starter <feature>] [--with-router] [--with-motion] [--no-copy-kit]",
    );
  }

  const resolvedTarget = path.resolve(targetDir);
  const resolvedName = appName || path.basename(resolvedTarget).toLowerCase();

  return {
    targetDir: resolvedTarget,
    appName: resolvedName,
    starterFeature,
    withRouter,
    withMotion,
    copyKit,
    kitRoot,
  };
}

function buildPackageJson(appName, withRouter, withMotion) {
  const dependencies = {
    "@base-ui/react": "^1.9.0",
    "@tanstack/react-query": "^5.108.7",
    react: "^19.3.1",
    "react-dom": "^19.3.1",
    zod: "^4.6.7",
  };
  if (withRouter) {
    dependencies["react-router"] = "^8.5.4";
  }
  if (withMotion) {
    dependencies.motion = "^15.0.2";
  }

  const sortedDeps = Object.fromEntries(
    Object.entries(dependencies).sort(([a], [b]) => a.localeCompare(b)),
  );

  return `${JSON.stringify(
    {
      name: appName,
      version: "0.1.0",
      private: true,
      type: "module",
      scripts: {
        dev: "vite",
        build: "tsc --noEmit && vite build",
        preview: "vite preview",
        typecheck: "tsc --noEmit",
        lint: "eslint .",
        test: "vitest run",
        "test:watch": "vitest",
        "test:e2e": "playwright test",
      },
      dependencies: sortedDeps,
      devDependencies: {
        "@axe-core/playwright": "^4.14.1",
        "@eslint/js": "^10.0.1",
        "@eslint-react/eslint-plugin": "^5.30.9",
        "@playwright/test": "^1.66.0",
        "@tailwindcss/vite": "^4.3.5",
        "@tanstack/eslint-plugin-query": "^5.108.7",
        "@tanstack/react-query-devtools": "^5.108.7",
        "@testing-library/dom": "^10.4.2",
        "@testing-library/jest-dom": "^8.0.0",
        "@testing-library/react": "^16.3.3",
        "@testing-library/user-event": "^14.6.15",
        "@types/node": "^26.6.12",
        "@types/react": "^19.3.3",
        "@types/react-dom": "^19.3.0",
        "@vitejs/plugin-react": "^6.3.1",
        eslint: "^10.17.0",
        "eslint-plugin-jsx-a11y-x": "^0.2.1",
        "eslint-plugin-react-hooks": "^7.1.1",
        "eslint-plugin-react-refresh": "^0.5.8",
        globals: "^17.15.0",
        jsdom: "^31.3.0",
        tailwindcss: "^4.3.5",
        typescript: "^6.0.3",
        "typescript-eslint": "^8.75.0",
        vite: "^8.4.2",
        vitest: "^5.1.2",
      },
    },
    null,
    2,
  )}\n`;
}

function buildTsconfig(kitRoot) {
  const templatePath = path.join(kitRoot, "templates", "tsconfig.strict.json");
  let baseConfig = {
    compilerOptions: {
      target: "ES2022",
      lib: ["ES2022", "DOM", "DOM.Iterable"],
      module: "ESNext",
      moduleResolution: "bundler",
      jsx: "react-jsx",
      resolveJsonModule: true,
      isolatedModules: true,
      verbatimModuleSyntax: true,
      erasableSyntaxOnly: true,
      noEmit: true,
      strict: true,
      noUncheckedIndexedAccess: true,
      noImplicitOverride: true,
      noImplicitReturns: true,
      noFallthroughCasesInSwitch: true,
      noUnusedLocals: true,
      noUnusedParameters: true,
      forceConsistentCasingInFileNames: true,
      skipLibCheck: true,
    },
    include: ["src", "tests", "e2e", "vite.config.ts"],
  };

  if (fs.existsSync(templatePath)) {
    baseConfig = JSON.parse(fs.readFileSync(templatePath, "utf8"));
  }

  baseConfig.compilerOptions = {
    ...baseConfig.compilerOptions,
    paths: {
      "@/*": ["./src/*"],
    },
  };
  baseConfig.include = [
    "src",
    "tests",
    "e2e",
    "vite.config.ts",
    "vitest.config.ts",
    "playwright.config.ts",
  ];

  return `${JSON.stringify(baseConfig, null, 2)}\n`;
}

function buildEslintConfig(kitRoot) {
  const templatePath = path.join(kitRoot, "templates", "eslint.config.mjs");
  if (fs.existsSync(templatePath)) {
    let content = fs.readFileSync(templatePath, "utf8");
    content = content.replace(
      'import js from "@eslint/js";',
      'import js from "@eslint/js";\nimport eslintReact from "@eslint-react/eslint-plugin";\nimport pluginQuery from "@tanstack/eslint-plugin-query";',
    );
    content = content.replace(
      '  // eslintReact.configs["recommended-typescript"],',
      '  eslintReact.configs["recommended-typescript"],',
    );
    content = content.replace(
      '  // ...pluginQuery.configs["flat/recommended"],',
      '  ...pluginQuery.configs["flat/recommended"],',
    );
    return content;
  }

  return `import js from "@eslint/js";
import pluginQuery from "@tanstack/eslint-plugin-query";
import { defineConfig } from "eslint/config";
import jsxA11y from "eslint-plugin-jsx-a11y-x";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import globals from "globals";
import tseslint from "typescript-eslint";

export default defineConfig(
  { ignores: ["dist/**", "build/**", "coverage/**", "playwright-report/**", "test-results/**", ".claude/**"] },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  jsxA11y.configs.recommended,
  ...pluginQuery.configs["flat/recommended"],
  {
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      ecmaVersion: 2022,
      globals: globals.browser,
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    plugins: {
      "react-hooks": reactHooks,
      "react-refresh": reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "react-hooks/exhaustive-deps": "error",
      "react-refresh/only-export-components": ["warn", { allowConstantExport: true }],
    },
  },
  {
    files: ["**/*.{js,mjs,cjs}"],
    ...tseslint.configs.disableTypeChecked,
    languageOptions: { ecmaVersion: 2022, globals: { ...globals.browser, ...globals.node } },
  },
);
`;
}

function buildProjectClaudeMd(appName, withRouter, withMotion) {
  const routerNote = withRouter
    ? "- `src/app/router.tsx` — Route table; `src/app/RootLayout.tsx` — root layout with lazy-loaded views (`React.lazy` + `Suspense`).\n"
    : "";
  const motionNote = withMotion
    ? "- `src/shared/ui/MotionProvider.tsx` — `LazyMotion` (strict, features loaded on demand from `motion-features.ts`) + `MotionConfig reducedMotion=\"user\"`, wired in `providers.tsx`. Animate with `m.*` from `motion/react-m`, never `motion.*` or `framer-motion`.\n"
    : "";

  return `# ${appName}

React + Vite + TypeScript + Tailwind CSS v4 + TanStack Query v5 + Zod + Base UI application using feature-first architecture (\`src/features/\`) and \`organic-dev-ai\` guardrails.

## Commands

- \`npm run dev\` — Start Vite dev server
- \`npm run typecheck\` — Strict TypeScript check (\`tsc --noEmit\`)
- \`npm run lint\` — ESLint 10 flat config (TS strict, React Hooks, TanStack Query, jsx-a11y-x, layer boundaries)
- \`npm test\` — Run Vitest unit and component tests
- \`npm run build\` — Production typecheck + Vite bundle
- \`npm run test:e2e\` — Run Playwright E2E specs (including \`@axe-core/playwright\` WCAG 2.2 AA checks)

## Architecture

- \`src/shared/\` — Domain-agnostic infrastructure (\`api/http.ts\`, \`config/env.ts\`, \`ui/\`). Never imports from \`features/\` or \`app/\`.
- \`src/shared/ui/\` — Styled wrappers over Base UI (\`@base-ui/react\`) primitives (\`Dialog.tsx\`); features compose these instead of importing Base UI directly.
- \`src/features/<name>/\` — Isolated vertical slices (\`api/\`, \`components/\`, optional \`hooks/\` & \`lib/\`, colocated tests). Never imports from sibling features or \`app/\`.
- \`src/app/\` — Composition layer (\`App.tsx\`, \`providers.tsx\`).
${routerNote}${motionNote}
## Guardrails

- Path-scoped rules live in \`.claude/rules/*.md\`; workflow skills live in \`.claude/skills/\`.
- Skills: \`/add-feature\` (new vertical slice), \`/audit-diff\` (parallel pre-PR review of changed files), \`/check-responsive\` (320–1280px viewport scan).
- Read-only review agents in \`.claude/agents/\`: \`react-reviewer\`, \`security-a11y-auditor\`, \`ui-ux-reviewer\`, \`test-reviewer\`.
- Deterministic hooks in \`.claude/settings.json\` enforce git/\`.env\` safety, static guardrails, layer boundaries, and local ESLint/\`tsc\` checks after edits.
`;
}

function buildFiles({ appName, starterFeature, withRouter, withMotion, kitRoot }) {
  const starterPascal = toPascalCase(starterFeature);
  const files = new Map();

  files.set("package.json", buildPackageJson(appName, withRouter, withMotion));
  files.set("tsconfig.json", buildTsconfig(kitRoot));
  files.set("eslint.config.mjs", buildEslintConfig(kitRoot));
  files.set("CLAUDE.md", buildProjectClaudeMd(appName, withRouter, withMotion));

  files.set(
    ".env.example",
    `# Client-exposed configuration only (never put secrets in VITE_* variables)
VITE_API_BASE_URL=https://api.example.com
`,
  );

  files.set(
    ".gitignore",
    `node_modules
dist
build
coverage
playwright-report
test-results
.env
.env.local
.env.*.local
CLAUDE.local.md
.claude/settings.local.json
`,
  );

  files.set(
    "index.html",
    `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="description" content="${appName}" />
    <title>${appName}</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
`,
  );

  files.set(
    "vite.config.ts",
    `import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
    },
  },
});
`,
  );

  files.set(
    "vitest.config.ts",
    `import path from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
    },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./tests/setup.ts"],
    exclude: ["node_modules/**", "dist/**", "e2e/**"],
  },
});
`,
  );

  files.set(
    "playwright.config.ts",
    `import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  retries: process.env.CI ? 2 : 0,
  use: {
    baseURL: "http://127.0.0.1:4173",
    trace: "on-first-retry",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: {
    command: "npm run preview -- --host 127.0.0.1 --port 4173",
    url: "http://127.0.0.1:4173",
    reuseExistingServer: !process.env.CI,
  },
});
`,
  );

  files.set(
    "src/styles/index.css",
    `@import "tailwindcss";

@theme {
  --color-surface: #ffffff;
  --color-surface-subtle: #f8fafc;
  --color-ink: #0f172a;
  --color-muted: #475569;
  --color-accent: #2563eb;
  --color-accent-ink: #ffffff;
  --color-border: #e2e8f0;
  --color-danger: #b91c1c;
}

@layer base {
  body {
    /* Lets Base UI backdrops cover the full visual viewport on iOS Safari. */
    position: relative;
    background-color: var(--color-surface);
    color: var(--color-ink);
    font-family: system-ui, -apple-system, sans-serif;
  }

  /* Own stacking context so portaled Base UI popups always render above page content. */
  #root {
    isolation: isolate;
  }
}
`,
  );

  // Types `import.meta.env` and Vite asset imports for `tsc --noEmit`.
  files.set("src/vite-env.d.ts", `/// <reference types="vite/client" />\n`);

  files.set(
    "src/shared/config/env.ts",
    `import { z } from "zod";

const envSchema = z.object({
  VITE_API_BASE_URL: z.url().optional(),
});

export type AppEnv = z.infer<typeof envSchema>;

export function parseEnv(raw: unknown): AppEnv {
  const result = envSchema.safeParse(raw);
  if (!result.success) {
    throw new Error("Invalid client environment configuration.", { cause: result.error });
  }
  return result.data;
}

export const env = parseEnv(import.meta.env);
`,
  );

  files.set(
    "src/shared/api/http.ts",
    `import type { ZodType } from "zod";

export interface HttpRequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

export async function fetchJson<T>(
  url: string,
  schema: ZodType<T>,
  options: HttpRequestOptions = {},
): Promise<T> {
  const { method = "GET", body, headers, signal } = options;

  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers: {
        Accept: "application/json",
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal,
    });
  } catch (err) {
    throw new Error(\`Network request failed for \${url}\`, { cause: err });
  }

  if (!response.ok) {
    throw new Error(\`Request to \${url} failed with status \${String(response.status)}\`);
  }

  let raw: unknown;
  try {
    raw = await response.json();
  } catch (err) {
    throw new Error(\`Failed to parse JSON response from \${url}\`, { cause: err });
  }

  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(\`Invalid response payload from \${url}\`, { cause: parsed.error });
  }

  return parsed.data;
}
`,
  );

  files.set(
    "src/shared/ui/ErrorFallback.tsx",
    `export interface ErrorFallbackProps {
  message?: string;
  onReset?: () => void;
}

export function ErrorFallback({
  message = "Something went wrong while rendering this view.",
  onReset,
}: ErrorFallbackProps) {
  return (
    <section
      role="alert"
      className="mx-auto my-8 max-w-lg rounded-lg border border-border bg-surface-subtle p-6 text-ink"
    >
      <h2 className="text-lg font-semibold text-danger">Unexpected error</h2>
      <p className="mt-2 text-sm text-muted">{message}</p>
      {onReset ? (
        <button
          type="button"
          onClick={onReset}
          className="mt-4 rounded-md bg-accent px-4 py-2 text-sm font-medium text-accent-ink transition-colors motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          Try again
        </button>
      ) : null}
    </section>
  );
}
`,
  );

  files.set(
    "src/shared/ui/Dialog.tsx",
    `import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import type { ReactNode } from "react";

export interface DialogProps
  extends Pick<BaseDialog.Root.Props, "open" | "defaultOpen" | "onOpenChange"> {
  /** Content of the button that opens the dialog. */
  trigger: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  /** Label of the button that dismisses the dialog. */
  closeLabel?: string;
  children?: ReactNode;
}

/**
 * Shared modal dialog built on Base UI, which provides the focus trap, Escape and
 * outside-click dismissal, scroll lock, and focus return to the trigger.
 */
export function Dialog({
  trigger,
  title,
  description,
  closeLabel = "Close",
  children,
  ...rootProps
}: DialogProps) {
  return (
    <BaseDialog.Root {...rootProps}>
      <BaseDialog.Trigger className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-accent-ink transition-colors motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
        {trigger}
      </BaseDialog.Trigger>
      <BaseDialog.Portal>
        <BaseDialog.Backdrop className="fixed inset-0 bg-ink/40 transition-opacity duration-200 data-starting-style:opacity-0 data-ending-style:opacity-0 motion-reduce:transition-none" />
        <BaseDialog.Popup className="fixed top-1/2 left-1/2 max-h-[calc(100dvh-2rem)] w-[min(32rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg border border-border bg-surface p-6 text-ink shadow-lg transition-[opacity,scale] duration-200 data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0 motion-reduce:transition-none">
          <BaseDialog.Title className="text-lg font-semibold">{title}</BaseDialog.Title>
          {description !== undefined ? (
            <BaseDialog.Description className="mt-2 text-sm text-muted">
              {description}
            </BaseDialog.Description>
          ) : null}
          {children !== undefined ? <div className="mt-4">{children}</div> : null}
          <div className="mt-6 flex justify-end">
            <BaseDialog.Close className="rounded-md border border-border px-4 py-2 text-sm font-medium transition-colors hover:bg-surface-subtle motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
              {closeLabel}
            </BaseDialog.Close>
          </div>
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}
`,
  );

  files.set(
    "src/app/providers.tsx",
    `import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ReactQueryDevtools } from "@tanstack/react-query-devtools";
import { Component, type ErrorInfo, type ReactNode, useState } from "react";
import { ErrorFallback } from "@/shared/ui/ErrorFallback";
${withMotion ? 'import { MotionProvider } from "@/shared/ui/MotionProvider";\n' : ""}
interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

class AppErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    // Replace with an observability reporter when one is configured.
    console.error("Unhandled render error", error, info.componentStack);
  }

  private readonly handleReset = () => {
    this.setState({ hasError: false });
  };

  override render() {
    if (this.state.hasError) {
      return <ErrorFallback onReset={this.handleReset} />;
    }
    return this.props.children;
  }
}

export interface ProvidersProps {
  children: ReactNode;
}

export function Providers({ children }: ProvidersProps) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 30_000,
          },
        },
      }),
  );

  return (
    <AppErrorBoundary>
      <QueryClientProvider client={queryClient}>
        ${withMotion ? "<MotionProvider>{children}</MotionProvider>" : "{children}"}
        {import.meta.env.DEV ? <ReactQueryDevtools initialIsOpen={false} /> : null}
      </QueryClientProvider>
    </AppErrorBoundary>
  );
}
`,
  );

  if (withMotion) {
    files.set(
      "src/shared/ui/MotionProvider.tsx",
      `import { LazyMotion, MotionConfig } from "motion/react";
import type { ReactNode } from "react";

// Animation features load in their own chunk after first paint; \`strict\` rejects the
// heavyweight \`motion.*\` components so every animated element uses \`m.*\` from "motion/react-m".
const loadMotionFeatures = () => import("./motion-features").then((mod) => mod.motionFeatures);

export interface MotionProviderProps {
  children: ReactNode;
}

export function MotionProvider({ children }: MotionProviderProps) {
  return (
    <MotionConfig reducedMotion="user">
      <LazyMotion features={loadMotionFeatures} strict>
        {children}
      </LazyMotion>
    </MotionConfig>
  );
}
`,
    );

    files.set(
      "src/shared/ui/motion-features.ts",
      `import { domMax } from "motion/react";

// \`domMax\` adds layout and shared-element (\`layout\` / \`layoutId\`) animations on top of \`domAnimation\`.
// Switch to \`domAnimation\` for a smaller chunk if the app never animates layout.
export const motionFeatures = domMax;
`,
    );
  }

  files.set(
    `src/features/${starterFeature}/components/${starterPascal}View.tsx`,
    `export function ${starterPascal}View() {
  return (
    <section aria-labelledby="starter-heading" className="mx-auto max-w-3xl px-4 py-12">
      <h1 id="starter-heading" className="text-3xl font-bold tracking-tight text-ink">
        ${appName}
      </h1>
      <p className="mt-3 text-base text-muted">
        Feature-first React + Vite + TypeScript workspace ready for vertical slices in{" "}
        <code>src/features/</code>.
      </p>
    </section>
  );
}
`,
  );

  files.set(
    `src/features/${starterFeature}/${starterPascal}View.test.tsx`,
    `import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { renderWithProviders } from "../../../tests/test-utils";
import { ${starterPascal}View } from "./components/${starterPascal}View";

describe("${starterPascal}View", () => {
  it("renders the application heading", () => {
    renderWithProviders(<${starterPascal}View />);
    expect(screen.getByRole("heading", { level: 1, name: "${appName}" })).toBeInTheDocument();
  });
});
`,
  );

  if (withRouter) {
    // The lazy view lives in a component-only module so Vite Fast Refresh keeps working
    // (`react-refresh/only-export-components`); `router.tsx` then exports only the router.
    files.set(
      "src/app/RootLayout.tsx",
      `import { Suspense, lazy } from "react";

const ${starterPascal}View = lazy(async () => {
  const mod = await import("@/features/${starterFeature}/components/${starterPascal}View");
  return { default: mod.${starterPascal}View };
});

export function RootLayout() {
  return (
    <div className="min-h-dvh bg-surface text-ink">
      <header className="border-b border-border bg-surface-subtle">
        <nav aria-label="Primary" className="mx-auto flex max-w-3xl items-center px-4 py-3">
          <span className="text-sm font-semibold">${appName}</span>
        </nav>
      </header>
      <main>
        <Suspense fallback={<p className="p-4 text-sm text-muted">Loading...</p>}>
          <${starterPascal}View />
        </Suspense>
      </main>
    </div>
  );
}
`,
    );

    files.set(
      "src/app/router.tsx",
      `import { createBrowserRouter } from "react-router";
import { RootLayout } from "./RootLayout";

export const router = createBrowserRouter([
  {
    path: "/",
    Component: RootLayout,
  },
]);
`,
    );

    files.set(
      "src/app/App.tsx",
      `import { RouterProvider } from "react-router/dom";
import { router } from "./router";

export function App() {
  return <RouterProvider router={router} />;
}
`,
    );
  } else {
    files.set(
      "src/app/App.tsx",
      `import { ${starterPascal}View } from "@/features/${starterFeature}/components/${starterPascal}View";

export function App() {
  return (
    <div className="min-h-dvh bg-surface text-ink">
      <header className="border-b border-border bg-surface-subtle">
        <div className="mx-auto flex max-w-3xl items-center px-4 py-3">
          <span className="text-sm font-semibold">${appName}</span>
        </div>
      </header>
      <main>
        <${starterPascal}View />
      </main>
    </div>
  );
}
`,
    );
  }

  files.set(
    "src/main.tsx",
    `import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@/app/App";
import { Providers } from "@/app/providers";
import "@/styles/index.css";

const rootEl = document.getElementById("root");
if (!rootEl) {
  throw new Error("Root element #root not found.");
}

createRoot(rootEl).render(
  <StrictMode>
    <Providers>
      <App />
    </Providers>
  </StrictMode>,
);
`,
  );

  files.set(
    "tests/setup.ts",
    `import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

afterEach(() => {
  cleanup();
});
`,
  );

  files.set(
    "tests/test-utils.tsx",
    `import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type RenderOptions, render } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";

export function createTestQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
      mutations: {
        retry: false,
      },
    },
  });
}

export function renderWithProviders(
  ui: ReactElement,
  options?: Omit<RenderOptions, "wrapper">,
) {
  const queryClient = createTestQueryClient();
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  }
  return {
    queryClient,
    ...render(ui, { wrapper: Wrapper, ...options }),
  };
}
`,
  );

  files.set(
    "e2e/smoke.spec.ts",
    `import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test("renders root heading", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: "${appName}" })).toBeVisible();
});

test("has no WCAG 2.2 AA axe violations on the root page", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: "${appName}" })).toBeVisible();
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(results.violations).toEqual([]);
});
`,
  );

  return files;
}

// Kit paths (relative to `.claude/`, POSIX separators) that make no sense inside a generated app:
// the scaffold skill only runs against an empty directory.
const KIT_COPY_EXCLUDES = new Set(["settings.local.json", "skills/scaffold-react-app"]);

function copyDirectoryRecursive(srcDir, destDir, relDir = "") {
  fs.mkdirSync(destDir, { recursive: true });
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    const relPath = relDir ? `${relDir}/${entry.name}` : entry.name;
    if (KIT_COPY_EXCLUDES.has(relPath)) continue;
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copyDirectoryRecursive(srcPath, destPath, relPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

/**
 * Deterministically scaffolds a feature-first React + Vite + TypeScript workspace.
 * @param {{
 *   targetDir: string,
 *   appName?: string,
 *   starterFeature?: string,
 *   withRouter?: boolean,
 *   withMotion?: boolean,
 *   copyKit?: boolean,
 *   kitRoot?: string,
 * }} options
 * @returns {{ targetDir: string, appName: string, createdFiles: string[], copiedKit: boolean }}
 */
export function scaffoldReactApp(options) {
  const targetDir = path.resolve(options.targetDir);
  const appName = options.appName || path.basename(targetDir).toLowerCase();
  const starterFeature = options.starterFeature || "home";
  const withRouter = Boolean(options.withRouter);
  const withMotion = Boolean(options.withMotion);
  const copyKit = options.copyKit !== false;
  const kitRoot = options.kitRoot ? path.resolve(options.kitRoot) : DEFAULT_KIT_ROOT;

  if (!KEBAB_NAME_RE.test(appName)) {
    throw new Error(`Invalid app name "${appName}": expected lowercase kebab-case (e.g. my-app).`);
  }
  if (!KEBAB_NAME_RE.test(starterFeature)) {
    throw new Error(
      `Invalid starter feature "${starterFeature}": expected lowercase kebab-case (e.g. home).`,
    );
  }

  if (fs.existsSync(targetDir)) {
    const existing = fs.readdirSync(targetDir);
    if (existing.length > 0) {
      throw new Error(`Target directory "${targetDir}" already exists and is not empty.`);
    }
  }

  fs.mkdirSync(targetDir, { recursive: true });

  const files = buildFiles({ appName, starterFeature, withRouter, withMotion, kitRoot });
  const createdFiles = [];

  for (const [relPath, content] of files.entries()) {
    const absPath = path.join(targetDir, relPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, content, "utf8");
    createdFiles.push(relPath);
  }

  let copiedKit = false;
  const kitClaudeDir = path.join(kitRoot, ".claude");
  if (copyKit && fs.existsSync(kitClaudeDir)) {
    copyDirectoryRecursive(kitClaudeDir, path.join(targetDir, ".claude"));
    copiedKit = true;
  }

  return { targetDir, appName, createdFiles, copiedKit };
}

function isDirectExecution() {
  if (!process.argv[1]) return false;
  const selfPath = path.resolve(fileURLToPath(import.meta.url));
  const entryPath = path.resolve(process.argv[1]);
  if (process.platform === "win32") {
    return selfPath.toLowerCase() === entryPath.toLowerCase();
  }
  return selfPath === entryPath;
}

if (isDirectExecution()) {
  try {
    const options = parseScaffoldArgs(process.argv.slice(2));
    const result = scaffoldReactApp(options);
    process.stdout.write(
      `Scaffolded "${result.appName}" at ${result.targetDir} (${result.createdFiles.length} files${result.copiedKit ? ", .claude/ kit copied" : ""}).\n`,
    );
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  }
}
