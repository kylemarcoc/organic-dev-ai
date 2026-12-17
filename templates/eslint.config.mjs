/**
 * Drop-in ESLint 10 Flat Config template for React + Vite + TypeScript + Vitest/Playwright.
 *
 * Deterministically enforces rules from `.claude/rules/` that regex hooks cannot verify:
 * - TypeScript strictness, `import type`, no floating promises, no `any`, no `!` assertions, no deprecated imports
 * - Feature-based architecture unidirectional layer boundaries (`shared -> features -> app`)
 * - React Rules of Hooks & `exhaustive-deps`
 * - Recommended React 19 AST rules (`@eslint-react/eslint-plugin`), TanStack Query (`@tanstack/eslint-plugin-query`), and test-quality plugins (`eslint-plugin-testing-library`, `eslint-plugin-playwright`)
 * - JSX Accessibility (`jsx-a11y-x`, the ESLint 10-compatible `jsx-a11y` fork) baseline, plus `anchor-ambiguous-text` for "click here"/"learn more" links
 * - Security sinks (`no-eval`, `no-implied-eval`, `no-new-func`, `no-script-url`) & client env/logging hygiene (`no-console`, `process.env` in `src/`)
 * - Performance / bundle hygiene (`no-restricted-imports` blocking root `lodash`, legacy `react-router-dom` and `framer-motion`, deprecated `@base-ui-components/react`)
 *
 * Install in your target project:
 *   npm i -D eslint @eslint/js globals typescript-eslint eslint-plugin-react-hooks eslint-plugin-react-refresh eslint-plugin-jsx-a11y-x
 *
 * Copy to your target project root as `eslint.config.mjs`.
 */

import js from "@eslint/js";
import { defineConfig } from "eslint/config";
import jsxA11y from "eslint-plugin-jsx-a11y-x";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import globals from "globals";
import tseslint from "typescript-eslint";

// Shared list of explicitly banned deprecated packages/paths.
// Extend `paths` and `patterns` with your project's legacy modules.
const restrictedImports = {
  paths: [
    {
      name: "moment",
      message: "Deprecated: use date-fns, dayjs, or Temporal instead.",
    },
    {
      name: "lodash",
      message:
        "Performance: root `lodash` hinders tree-shaking; use native JS/TS, `lodash-es`, or subpath imports (`lodash/<fn>`).",
    },
    {
      name: "react-router-dom",
      message:
        'React Router v8: import router APIs from `"react-router"` (`RouterProvider` from `"react-router/dom"`); `"react-router-dom"` was removed in v8.',
    },
  ],
  patterns: [
    {
      group: ["framer-motion", "framer-motion/*"],
      message: 'Renamed: `framer-motion` is the legacy name of Motion for React; depend on `"motion"` and import from `"motion/react"`.',
    },
    {
      group: ["**/legacy/*", "@/deprecated/*"],
      message: "Do not import from deprecated internal modules.",
    },
    {
      group: ["@base-ui-components/react", "@base-ui-components/react/*"],
      message: "Renamed: `@base-ui-components/react` is the deprecated pre-1.0 package; import from `@base-ui/react/<component>`.",
    },
    // Opt-in once the app has standardized on Base UI (`.claude/rules/base-ui.md`): one headless library per app.
    // {
    //   group: ["@radix-ui/*", "!@radix-ui/react-icons", "!@radix-ui/colors", "radix-ui", "radix-ui/*", "@headlessui/react", "react-aria", "react-aria-components", "@ariakit/react", "@reach/*"],
    //   message: "Use Base UI (`@base-ui/react`) primitives through their `src/shared/ui/` wrappers.",
    // },
  ],
};

const mergeRestrictedImports = (base, extra) => ({
  paths: [...base.paths, ...(extra.paths ?? [])],
  patterns: [...base.patterns, ...(extra.patterns ?? [])],
});

const pureModuleReactBan = {
  paths: [
    {
      name: "react",
      message: "Pure `lib/` helpers and `*.schemas.*` files must not import React.",
    },
    {
      name: "react-dom",
      message: "Pure `lib/` helpers and `*.schemas.*` files must not import react-dom.",
    },
  ],
  patterns: [
    {
      group: ["react/*", "react-dom/*"],
      message: "Pure `lib/` helpers and `*.schemas.*` files must not import React internals.",
    },
  ],
};

const sharedLayerRestrictedImports = mergeRestrictedImports(restrictedImports, {
  patterns: [
    {
      group: ["@/features", "@/features/*", "@/app", "@/app/*", "**/features/*", "**/app/*"],
      message:
        "Unidirectional architecture: `src/shared/` must not import from `src/features/` or `src/app/`.",
    },
  ],
});

const sharedPureLayerRestrictedImports = mergeRestrictedImports(
  sharedLayerRestrictedImports,
  pureModuleReactBan,
);

const featuresLayerRestrictedImports = mergeRestrictedImports(restrictedImports, {
  patterns: [
    {
      group: ["@/app", "@/app/*", "**/app/*"],
      message: "Unidirectional architecture: `src/features/` must not import from `src/app/`.",
    },
  ],
});

const featureDataLayerRestrictedImports = mergeRestrictedImports(featuresLayerRestrictedImports, {
  patterns: [
    {
      group: [
        "**/components",
        "**/components/*",
        "@/features/*/components",
        "@/features/*/components/*",
      ],
      message:
        "Intra-slice architecture: feature `api/` and `lib/` modules must not import from `components/`.",
    },
  ],
});

const featurePureLayerRestrictedImports = mergeRestrictedImports(
  featureDataLayerRestrictedImports,
  pureModuleReactBan,
);

export default defineConfig(
  {
    ignores: [
      "dist/**",
      "build/**",
      "coverage/**",
      "playwright-report/**",
      "test-results/**",
      ".claude/**",
    ],
  },

  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  jsxA11y.configs.recommended,
  {
    rules: {
      // UI copy: link text must make sense out of context, not "click here"/"learn more" (.claude/rules/ui-copy.md)
      "jsx-a11y-x/anchor-ambiguous-text": "warn",
    },
  },

  {
    files: ["**/*.{ts,tsx,mts,cts}"],
    languageOptions: {
      ecmaVersion: 2022,
      globals: globals.browser,
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // TypeScript & Async Safety (.claude/rules/typescript-javascript.md)
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-non-null-assertion": "error",
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/only-throw-error": "error",
      "@typescript-eslint/no-deprecated": "error",
      "no-restricted-imports": "off",
      "@typescript-eslint/no-restricted-imports": ["error", restrictedImports],
      "@typescript-eslint/consistent-type-imports": [
        "error",
        { prefer: "type-imports", fixStyle: "inline-type-imports" },
      ],
      "@typescript-eslint/ban-ts-comment": [
        "error",
        {
          "ts-ignore": true,
          "ts-nocheck": true,
          "ts-expect-error": "allow-with-description",
          minimumDescriptionLength: 10,
        },
      ],
      "no-empty": ["error", { allowEmptyCatch: false }],
      "prefer-const": "error",

      // Frontend Security (.claude/rules/security.md)
      "no-eval": "error",
      "no-implied-eval": "error",
      "no-new-func": "error",
      "no-script-url": "error",

      // Production logging hygiene (.claude/rules/error-handling.md)
      "no-console": ["warn", { allow: ["warn", "error"] }],
    },
  },

  // Plain JS/MJS/CJS config & script files (disable TS type-checked rules)
  {
    files: ["**/*.{js,jsx,mjs,cjs}"],
    ...tseslint.configs.disableTypeChecked,
    languageOptions: {
      ecmaVersion: 2022,
      globals: {
        ...globals.browser,
        ...globals.node,
      },
    },
    rules: {
      // Re-spread here: this `rules` key would otherwise replace disableTypeChecked's own rules,
      // leaving type-aware rules on for files without type information and crashing ESLint.
      ...tseslint.configs.disableTypeChecked.rules,
      "no-empty": ["error", { allowEmptyCatch: false }],
      "prefer-const": "error",
      "no-restricted-imports": ["error", restrictedImports],
      "no-eval": "error",
      "no-implied-eval": "error",
      "no-new-func": "error",
      "no-script-url": "error",
    },
  },

  // React Hooks & Vite Fast Refresh across both JS and TS files (.claude/rules/react-vite.md)
  {
    files: ["**/*.{js,jsx,ts,tsx}"],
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

  // Feature-based architecture layer & intra-slice boundaries (.claude/rules/architecture.md)
  // Enforces unidirectional flow (`shared -> features -> app`) plus pure-module & UI-decoupling
  // rules (ordered broad -> specific so inherited restrictions stay intact; dormant in non-feature repos).
  {
    files: ["**/src/shared/**/*.{ts,tsx}"],
    ignores: ["**/*.{test,spec}.{ts,tsx}"],
    rules: {
      "@typescript-eslint/no-restricted-imports": ["error", sharedLayerRestrictedImports],
    },
  },
  {
    files: ["**/src/shared/**/*.{js,jsx}"],
    ignores: ["**/*.{test,spec}.{js,jsx}"],
    rules: {
      "no-restricted-imports": ["error", sharedLayerRestrictedImports],
    },
  },
  {
    files: [
      "**/src/shared/lib/**/*.{ts,tsx}",
      "**/src/shared/**/*.schemas.{ts,tsx}",
      "**/src/shared/**/*.schema.{ts,tsx}",
    ],
    ignores: ["**/*.{test,spec}.{ts,tsx}"],
    rules: {
      "@typescript-eslint/no-restricted-imports": ["error", sharedPureLayerRestrictedImports],
    },
  },
  {
    files: [
      "**/src/shared/lib/**/*.{js,jsx}",
      "**/src/shared/**/*.schemas.{js,jsx}",
      "**/src/shared/**/*.schema.{js,jsx}",
    ],
    ignores: ["**/*.{test,spec}.{js,jsx}"],
    rules: {
      "no-restricted-imports": ["error", sharedPureLayerRestrictedImports],
    },
  },
  {
    files: ["**/src/features/**/*.{ts,tsx}"],
    ignores: ["**/*.{test,spec}.{ts,tsx}"],
    rules: {
      "@typescript-eslint/no-restricted-imports": ["error", featuresLayerRestrictedImports],
    },
  },
  {
    files: ["**/src/features/**/*.{js,jsx}"],
    ignores: ["**/*.{test,spec}.{js,jsx}"],
    rules: {
      "no-restricted-imports": ["error", featuresLayerRestrictedImports],
    },
  },
  {
    files: ["**/src/features/*/api/**/*.{ts,tsx}"],
    ignores: ["**/*.{test,spec}.{ts,tsx}"],
    rules: {
      "@typescript-eslint/no-restricted-imports": ["error", featureDataLayerRestrictedImports],
    },
  },
  {
    files: ["**/src/features/*/api/**/*.{js,jsx}"],
    ignores: ["**/*.{test,spec}.{js,jsx}"],
    rules: {
      "no-restricted-imports": ["error", featureDataLayerRestrictedImports],
    },
  },
  {
    files: [
      "**/src/features/*/lib/**/*.{ts,tsx}",
      "**/src/features/**/*.schemas.{ts,tsx}",
      "**/src/features/**/*.schema.{ts,tsx}",
    ],
    ignores: ["**/*.{test,spec}.{ts,tsx}"],
    rules: {
      "@typescript-eslint/no-restricted-imports": ["error", featurePureLayerRestrictedImports],
    },
  },
  {
    files: [
      "**/src/features/*/lib/**/*.{js,jsx}",
      "**/src/features/**/*.schemas.{js,jsx}",
      "**/src/features/**/*.schema.{js,jsx}",
    ],
    ignores: ["**/*.{test,spec}.{js,jsx}"],
    rules: {
      "no-restricted-imports": ["error", featurePureLayerRestrictedImports],
    },
  },

  // Client `src/` Vite env hygiene (.claude/rules/react-vite.md)
  {
    files: ["**/src/**/*.{ts,tsx,js,jsx}"],
    ignores: ["**/*.{test,spec}.{ts,tsx,js,jsx}"],
    rules: {
      "no-restricted-properties": [
        "warn",
        {
          object: "process",
          property: "env",
          message:
            "Vite client code cannot rely on `process.env`; use `import.meta.env.VITE_*` (or `import.meta.env.DEV`/`MODE`).",
        },
      ],
    },
  },

  // Recommended: React 19 AST rules (.claude/rules/react-vite.md)
  // Deterministically catches nested component definitions, array-index keys, leaked numeric `&&` renders,
  // unstable Context values, missing `<button type>`, and deprecated React 19 APIs (`forwardRef`, `ReactDOM.render`).
  // Install with: npm i -D @eslint-react/eslint-plugin
  // Then import `eslintReact from "@eslint-react/eslint-plugin"` and uncomment:
  // eslintReact.configs["recommended-typescript"],

  // Recommended: TanStack Query ESLint rules (.claude/rules/tanstack-query.md)
  // Install with: npm i -D @tanstack/eslint-plugin-query
  // Then import `pluginQuery from "@tanstack/eslint-plugin-query"` and uncomment:
  // ...pluginQuery.configs["flat/recommended"],

  // Optional: Testing Library & Playwright AST rules (.claude/rules/testing.md)
  // Catches `container.querySelector`, `fireEvent` over `userEvent`, missing `await` on `findBy*`, and `.only`/flaky waits.
  // Install with: npm i -D eslint-plugin-testing-library eslint-plugin-playwright
  // Then import `testingLibrary` / `playwright` and enable their flat recommended configs scoped to unit / e2e tests.

  // Optional: Strict cross-feature isolation (`features/<A>` -> `features/<B>`) via eslint-plugin-boundaries
  // Install with: npm i -D eslint-plugin-boundaries
  // Configure elements for `app`, `features/*` (capture featureName), and `shared`, then forbid
  // cross-feature imports between distinct feature captures.

  // Optional: Formatting compatibility with Prettier (`templates/prettierrc.json`)
  // Install with: npm i -D prettier eslint-config-prettier
  // Then import `eslintConfigPrettier from "eslint-config-prettier"` and append it last.

  // Test files: keep safety rules active while allowing ergonomic test assertions
  {
    files: [
      "**/*.{test,spec}.{ts,tsx,js,jsx}",
      "**/tests/**/*.{ts,tsx,js,jsx}",
      "**/e2e/**/*.{ts,tsx,js,jsx}",
    ],
    rules: {
      "@typescript-eslint/no-non-null-assertion": "warn",
      "react-refresh/only-export-components": "off",
      "no-console": "off",
    },
  },
);
