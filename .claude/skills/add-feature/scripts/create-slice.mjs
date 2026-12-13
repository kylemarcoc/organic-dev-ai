#!/usr/bin/env node
/**
 * Deterministic Vertical-Slice Feature Generator
 *
 * Stamps out a strict feature-first slice under `src/features/<feature-name>/` with zero
 * wildcard barrels, Zod v4 boundary schemas, TanStack Query v5 `queryOptions` factories,
 * targeted mutation invalidation, accessible UI states, and behavior-first Vitest tests.
 *
 * Usage:
 *   node .claude/skills/add-feature/scripts/create-slice.mjs <feature-name> [options]
 *
 * Options:
 *   --root <dir>     Target repository root (default: current working directory)
 *   --with-hooks     Include optional `hooks/use<Feature>.ts`
 *   --with-lib       Include optional pure `lib/<feature>.helpers.ts`
 *   --dry-run        Print planned files without writing to disk
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const KEBAB_NAME_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

/**
 * Converts kebab-case (`user-profile`) into PascalCase (`UserProfile`).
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
 * Converts kebab-case (`user-profile`) into camelCase (`userProfile`).
 * @param {string} kebab
 * @returns {string}
 */
export function toCamelCase(kebab) {
  const pascal = toPascalCase(kebab);
  return pascal ? pascal[0].toLowerCase() + pascal.slice(1) : "";
}

/**
 * Parses CLI arguments for the feature slice generator.
 * @param {string[]} argv
 * @returns {{
 *   featureName: string,
 *   rootDir: string,
 *   withHooks: boolean,
 *   withLib: boolean,
 *   dryRun: boolean,
 * }}
 */
export function parseSliceArgs(argv) {
  let featureName = "";
  let rootDir = process.cwd();
  let withHooks = false;
  let withLib = false;
  let dryRun = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--with-hooks") {
      withHooks = true;
    } else if (arg === "--with-lib") {
      withLib = true;
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--root") {
      rootDir = path.resolve(argv[i + 1] ?? "");
      i += 1;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else if (!featureName) {
      featureName = arg;
    } else {
      throw new Error(`Unexpected positional argument: ${arg}`);
    }
  }

  if (!featureName) {
    throw new Error(
      "Usage: node .claude/skills/add-feature/scripts/create-slice.mjs <feature-name> [--root <dir>] [--with-hooks] [--with-lib] [--dry-run]",
    );
  }

  return { featureName, rootDir, withHooks, withLib, dryRun };
}

function buildSliceFiles({ featureName, pascalName, camelName, withHooks, withLib }) {
  const base = `src/features/${featureName}`;
  const files = new Map();

  files.set(
    `${base}/api/${featureName}.schemas.ts`,
    `import { z } from "zod";

export const ${camelName}ItemSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
});

export const ${camelName}ListSchema = z.array(${camelName}ItemSchema);

export const create${pascalName}InputSchema = z.object({
  title: z.string().trim().min(1, "Title is required."),
});

export type ${pascalName}Item = z.infer<typeof ${camelName}ItemSchema>;
export type Create${pascalName}Input = z.infer<typeof create${pascalName}InputSchema>;
`,
  );

  files.set(
    `${base}/api/${featureName}.queries.ts`,
    `import { queryOptions } from "@tanstack/react-query";
import { fetchJson } from "@/shared/api/http";
import { ${camelName}ListSchema } from "./${featureName}.schemas";

export const ${camelName}QueryKeys = {
  all: ["${featureName}"] as const,
  list: () => [...${camelName}QueryKeys.all, "list"] as const,
};

export const ${camelName}Queries = {
  list: () =>
    queryOptions({
      queryKey: ${camelName}QueryKeys.list(),
      queryFn: ({ signal }) => fetchJson("/api/${featureName}", ${camelName}ListSchema, { signal }),
    }),
};
`,
  );

  files.set(
    `${base}/api/${featureName}.mutations.ts`,
    `import { useMutation, useQueryClient } from "@tanstack/react-query";
import { fetchJson } from "@/shared/api/http";
import { ${camelName}QueryKeys } from "./${featureName}.queries";
import {
  type Create${pascalName}Input,
  ${camelName}ItemSchema,
  create${pascalName}InputSchema,
} from "./${featureName}.schemas";

export function useCreate${pascalName}Mutation() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (input: Create${pascalName}Input) => {
      const validated = create${pascalName}InputSchema.parse(input);
      return fetchJson("/api/${featureName}", ${camelName}ItemSchema, {
        method: "POST",
        body: validated,
      });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ${camelName}QueryKeys.all });
    },
  });
}
`,
  );

  files.set(
    `${base}/components/${pascalName}View.tsx`,
    `import { useQuery } from "@tanstack/react-query";
import { ${camelName}Queries } from "../api/${featureName}.queries";

export function ${pascalName}View() {
  const { data, isPending, isError, error, refetch } = useQuery(${camelName}Queries.list());

  if (isPending) {
    return (
      <section aria-busy="true" className="mx-auto max-w-3xl px-4 py-8">
        <p className="text-sm text-muted">Loading ${featureName}...</p>
      </section>
    );
  }

  if (isError) {
    return (
      <section role="alert" className="mx-auto max-w-3xl px-4 py-8">
        <p className="text-sm text-danger">
          {error instanceof Error ? error.message : "Failed to load ${featureName}."}
        </p>
        <button
          type="button"
          onClick={() => {
            void refetch();
          }}
          className="mt-3 rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-accent-ink transition-colors motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          Retry
        </button>
      </section>
    );
  }

  return (
    <section aria-labelledby="${featureName}-heading" className="mx-auto max-w-3xl px-4 py-8">
      <h1 id="${featureName}-heading" className="text-2xl font-bold text-ink">
        ${pascalName}
      </h1>
      {data.length === 0 ? (
        <p className="mt-4 text-sm text-muted">No items yet.</p>
      ) : (
        <ul className="mt-4 divide-y divide-border rounded-lg border border-border">
          {data.map((item) => (
            <li key={item.id} className="px-4 py-3 text-sm text-ink">
              {item.title}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
`,
  );

  files.set(
    `${base}/${pascalName}View.test.tsx`,
    `import { screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "../../../tests/test-utils";
import { ${pascalName}View } from "./components/${pascalName}View";

describe("${pascalName}View", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders fetched items", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify([{ id: "1", title: "First item" }]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    renderWithProviders(<${pascalName}View />);
    expect(await screen.findByText("First item")).toBeInTheDocument();
  });

  it("renders an error alert when loading fails", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response("Server error", { status: 500 }),
    );

    renderWithProviders(<${pascalName}View />);
    expect(await screen.findByRole("alert")).toBeInTheDocument();
  });
});
`,
  );

  if (withHooks) {
    files.set(
      `${base}/hooks/use${pascalName}.ts`,
      `import { useQuery } from "@tanstack/react-query";
import { ${camelName}Queries } from "../api/${featureName}.queries";

export function use${pascalName}() {
  return useQuery(${camelName}Queries.list());
}
`,
    );
  }

  if (withLib) {
    files.set(
      `${base}/lib/${featureName}.helpers.ts`,
      `import type { ${pascalName}Item } from "../api/${featureName}.schemas";

export function sort${pascalName}Items(items: readonly ${pascalName}Item[]): ${pascalName}Item[] {
  return [...items].sort((a, b) => a.title.localeCompare(b.title));
}
`,
    );
  }

  return files;
}

/**
 * Deterministically creates a feature-first vertical slice skeleton.
 * @param {{
 *   featureName: string,
 *   rootDir?: string,
 *   withHooks?: boolean,
 *   withLib?: boolean,
 *   dryRun?: boolean,
 * }} options
 * @returns {{
 *   featureName: string,
 *   pascalName: string,
 *   sliceDir: string,
 *   createdFiles: string[],
 *   dryRun: boolean,
 * }}
 */
export function createFeatureSlice(options) {
  const featureName = options.featureName;
  const rootDir = path.resolve(options.rootDir || process.cwd());
  const withHooks = Boolean(options.withHooks);
  const withLib = Boolean(options.withLib);
  const dryRun = Boolean(options.dryRun);

  if (!KEBAB_NAME_RE.test(featureName)) {
    throw new Error(
      `Invalid feature name "${featureName}": expected lowercase kebab-case (e.g. billing or user-profile).`,
    );
  }

  const sliceDir = path.join(rootDir, "src", "features", featureName);
  if (fs.existsSync(sliceDir)) {
    throw new Error(`Feature slice already exists: ${sliceDir}`);
  }

  const pascalName = toPascalCase(featureName);
  const camelName = toCamelCase(featureName);
  const files = buildSliceFiles({ featureName, pascalName, camelName, withHooks, withLib });
  const createdFiles = [...files.keys()];

  if (!dryRun) {
    for (const [relPath, content] of files.entries()) {
      const absPath = path.join(rootDir, relPath);
      fs.mkdirSync(path.dirname(absPath), { recursive: true });
      fs.writeFileSync(absPath, content, "utf8");
    }
  }

  return { featureName, pascalName, sliceDir, createdFiles, dryRun };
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
    const options = parseSliceArgs(process.argv.slice(2));
    const result = createFeatureSlice(options);
    const verb = result.dryRun ? "Planned" : "Created";
    process.stdout.write(
      `${verb} feature slice "${result.featureName}" (${result.createdFiles.length} files):\n${result.createdFiles.map((f) => `  - ${f}`).join("\n")}\n`,
    );
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  }
}
