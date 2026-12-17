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
  // Human-readable copy: `user-profile` -> "user profile" / "User profile".
  const label = featureName.replace(/-/g, " ");
  const heading = label[0].toUpperCase() + label.slice(1);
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
    `${base}/components/Create${pascalName}Form.tsx`,
    `import { type SubmitEvent, useId, useState } from "react";
import { useCreate${pascalName}Mutation } from "../api/${featureName}.mutations";
import { create${pascalName}InputSchema } from "../api/${featureName}.schemas";

// One field, so plain React state is enough; move to React Hook Form + zodResolver as fields grow.
export function Create${pascalName}Form() {
  const inputId = useId();
  const errorId = useId();
  const [fieldError, setFieldError] = useState<string | null>(null);
  const mutation = useCreate${pascalName}Mutation();

  function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const parsed = create${pascalName}InputSchema.safeParse({ title: new FormData(form).get("title") });
    if (!parsed.success) {
      setFieldError(parsed.error.issues[0]?.message ?? "Enter a title.");
      return;
    }
    setFieldError(null);
    mutation.mutate(parsed.data, {
      onSuccess: () => {
        form.reset();
      },
    });
  }

  const errorMessage =
    fieldError ?? (mutation.isError ? "Couldn't add the ${label}. Try again." : null);

  return (
    <form onSubmit={handleSubmit} noValidate className="mt-6 flex flex-wrap items-end gap-3">
      <div className="flex min-w-0 grow flex-col">
        <label htmlFor={inputId} className="text-sm font-medium text-ink">
          Title
        </label>
        <input
          id={inputId}
          name="title"
          type="text"
          autoComplete="off"
          aria-invalid={fieldError !== null}
          aria-describedby={errorMessage ? errorId : undefined}
          className="mt-1 rounded-md border border-border bg-surface px-3 py-2 text-base text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        />
      </div>
      <button
        type="submit"
        disabled={mutation.isPending}
        className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-accent-ink transition-colors disabled:opacity-60 motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        {mutation.isPending ? "Adding ${label}..." : "Add ${label}"}
      </button>
      {errorMessage ? (
        <p id={errorId} role="alert" className="w-full text-sm text-danger">
          {errorMessage}
        </p>
      ) : null}
    </form>
  );
}
`,
  );

  files.set(
    `${base}/components/${pascalName}View.tsx`,
    `import { useQuery } from "@tanstack/react-query";
import { ${camelName}Queries } from "../api/${featureName}.queries";
import { Create${pascalName}Form } from "./Create${pascalName}Form";

const skeletonRowClass =
  "h-11 animate-pulse border-b border-border bg-surface-subtle last:border-b-0 motion-reduce:animate-none";

function ${pascalName}List() {
  const { data, isPending, isError, isFetching, refetch } = useQuery(${camelName}Queries.list());

  if (isPending) {
    // Skeleton rows reserve the list's height so the page does not shift when data arrives.
    return (
      <div aria-busy="true" className="mt-6">
        <span className="sr-only">Loading ${label}</span>
        <div className="overflow-hidden rounded-lg border border-border">
          <div className={skeletonRowClass} />
          <div className={skeletonRowClass} />
          <div className={skeletonRowClass} />
        </div>
      </div>
    );
  }

  if (isError) {
    // Never render the raw error: its message can carry URLs, status codes, or server text.
    return (
      <div role="alert" className="mt-6 rounded-lg border border-border p-4">
        <p className="text-sm text-danger">
          Couldn't load the ${label} list. Check your connection and try again.
        </p>
        <button
          type="button"
          disabled={isFetching}
          onClick={() => {
            void refetch();
          }}
          className="mt-3 rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-accent-ink transition-colors disabled:opacity-60 motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          Try again
        </button>
      </div>
    );
  }

  if (data.length === 0) {
    return (
      <p className="mt-6 text-sm text-muted">
        No ${label} items yet. Add the first one with the form above.
      </p>
    );
  }

  return (
    <ul className="mt-6 divide-y divide-border rounded-lg border border-border">
      {data.map((item) => (
        <li key={item.id} className="px-4 py-3 text-sm break-words text-ink">
          {item.title}
        </li>
      ))}
    </ul>
  );
}

export function ${pascalName}View() {
  return (
    <section aria-labelledby="${featureName}-heading" className="mx-auto max-w-3xl px-4 py-8">
      <h1 id="${featureName}-heading" className="text-2xl font-bold text-ink">
        ${heading}
      </h1>
      <Create${pascalName}Form />
      <${pascalName}List />
    </section>
  );
}
`,
  );

  files.set(
    `${base}/${pascalName}View.test.tsx`,
    `import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { delay, http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { server } from "../../../tests/msw/server";
import { renderWithProviders } from "../../../tests/test-utils";
import { type ${pascalName}Item, create${pascalName}InputSchema } from "./api/${featureName}.schemas";
import { ${pascalName}View } from "./components/${pascalName}View";

const ENDPOINT = "/api/${featureName}";

describe("${pascalName}View", () => {
  it("shows a loading state while the list is pending", async () => {
    server.use(
      http.get(ENDPOINT, async () => {
        await delay("infinite");
        return HttpResponse.json([]);
      }),
    );
    renderWithProviders(<${pascalName}View />);
    expect(await screen.findByText("Loading ${label}")).toBeInTheDocument();
  });

  it("explains the empty state and points to the create form", async () => {
    server.use(http.get(ENDPOINT, () => HttpResponse.json([])));
    renderWithProviders(<${pascalName}View />);
    expect(await screen.findByText(/No ${label} items yet/)).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Title" })).toBeInTheDocument();
  });

  it("renders fetched items", async () => {
    server.use(http.get(ENDPOINT, () => HttpResponse.json([{ id: "1", title: "First item" }])));
    renderWithProviders(<${pascalName}View />);
    expect(await screen.findByText("First item")).toBeInTheDocument();
  });

  it("shows a retryable error without leaking server details", async () => {
    server.use(http.get(ENDPOINT, () => new HttpResponse("Internal error", { status: 500 })));
    renderWithProviders(<${pascalName}View />);
    const alert = await screen.findByRole("alert");
    expect(alert).not.toHaveTextContent(/500|Internal error/);
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });

  it("adds an item and refreshes the list", async () => {
    const user = userEvent.setup();
    let items: ${pascalName}Item[] = [];
    server.use(
      http.get(ENDPOINT, () => HttpResponse.json(items)),
      http.post(ENDPOINT, async ({ request }) => {
        const input = create${pascalName}InputSchema.parse(await request.json());
        const created = { id: String(items.length + 1), title: input.title };
        items = [...items, created];
        return HttpResponse.json(created, { status: 201 });
      }),
    );
    renderWithProviders(<${pascalName}View />);
    await user.type(await screen.findByRole("textbox", { name: "Title" }), "New item");
    await user.click(screen.getByRole("button", { name: "Add ${label}" }));
    expect(await screen.findByText("New item")).toBeInTheDocument();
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

/** Sorts by title in the user's active locale (pass the i18n locale, not the browser default). */
export function sort${pascalName}Items(
  items: readonly ${pascalName}Item[],
  locale: string,
): ${pascalName}Item[] {
  const collator = new Intl.Collator(locale, { sensitivity: "base", numeric: true });
  return [...items].sort((a, b) => collator.compare(a.title, b.title));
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
