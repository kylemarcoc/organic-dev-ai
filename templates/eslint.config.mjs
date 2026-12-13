/**
 * Drop-in ESLint 9+ Flat Config template for React + Vite + TypeScript + Vitest/Playwright.
 *
 * Deterministically enforces rules from `.claude/rules/` that regex hooks cannot verify:
 * - TypeScript strictness, `import type`, no floating promises, no `any`, no `!` assertions
 * - React Rules of Hooks & `exhaustive-deps`
 * - JSX Accessibility (`jsx-a11y`) baseline
 * - Security sinks (`no-eval`, `no-implied-eval`, `no-new-func`, `no-script-url`)
 *
 * Install in your target project:
 *   npm i -D eslint @eslint/js globals typescript-eslint eslint-plugin-react-hooks eslint-plugin-react-refresh eslint-plugin-jsx-a11y
 *
 * Copy to your target project root as `eslint.config.mjs`.
 */

import js from "@eslint/js";
import jsxA11y from "eslint-plugin-jsx-a11y";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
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
  jsxA11y.flatConfigs.recommended,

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
      "no-empty": ["error", { allowEmptyCatch: false }],
      "prefer-const": "error",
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
    },
  },
);
