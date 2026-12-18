import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

import { evaluatePostEdit, formatFindings, MAX_WARNINGS_SHOWN } from "../.claude/hooks/post-edit-guard.mjs";
import {
  evaluateStaticAnalysis,
  isAnalyzableFile,
  partitionTscDiagnostics,
  resolveProjectTscInvocations,
  resolveTscInvocation,
} from "../.claude/hooks/post-edit-typecheck-lint.mjs";
import {
  evaluatePreTool,
  expandShellCommand,
  extractMessageTexts,
  isBlockedEnvPath,
  isLockfilePath,
} from "../.claude/hooks/pre-tool-guard.mjs";
import { findProseIssues } from "../.claude/hooks/checks/prose-checks.mjs";
import { buildSessionContext } from "../.claude/hooks/session-context.mjs";
import { evaluateReplyProse, evaluateStopVerification, readLastReply } from "../.claude/hooks/stop-verify.mjs";
import { createFeatureSlice } from "../.claude/skills/add-feature/scripts/create-slice.mjs";
import {
  buildInventory,
  formatInventoryReport,
  listTrackedFiles,
  parseInventoryArgs,
} from "../.claude/skills/align-codebase/scripts/inventory.mjs";
import {
  adoptKit,
  formatAdoptReport,
  mergeGitignore,
  mergeSettings,
  parseAdoptArgs,
} from "../.claude/skills/adopt-kit/scripts/adopt.mjs";
import {
  formatScanReport,
  listDiffFiles,
  parseScanArgs,
  scanFiles,
} from "../.claude/skills/audit-diff/scripts/static-scan.mjs";
import {
  classifyAxeViolations,
  classifyPageMetrics,
  collectPageMetrics,
  DEFAULT_VIEWPORTS,
  findLocalPlaywright,
  formatViewportReport,
  isLoopbackHost,
  parseViewportArgs,
  resolveRouteUrl,
} from "../.claude/skills/check-responsive/scripts/viewport-scan.mjs";
import {
  classifySurfaces,
  findUndocumentedEnvKeys,
  formatPreflightReport,
  normalizeRange,
  parseReleaseArgs,
  runReleasePreflight,
} from "../.claude/skills/prepare-release/scripts/release-preflight.mjs";
import {
  buildNotices,
  classifyPackageLicense,
  formatLicenseReport,
  parseLicenseArgs,
  runLicenseScan,
} from "../.claude/skills/prepare-release/scripts/license-scan.mjs";
import { scaffoldReactApp } from "../.claude/skills/scaffold-react-app/scripts/scaffold.mjs";
import { clearHostVersionCache, hostMajor, parseRangeMajor } from "../.claude/hooks/checks/host-versions.mjs";
import { validateRepository } from "./validate-rules.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const SESSION_HOOK_PATH = path.join(REPO_ROOT, ".claude", "hooks", "session-context.mjs");
const PRE_HOOK_PATH = path.join(REPO_ROOT, ".claude", "hooks", "pre-tool-guard.mjs");
const POST_HOOK_PATH = path.join(REPO_ROOT, ".claude", "hooks", "post-edit-guard.mjs");
const STATIC_HOOK_PATH = path.join(REPO_ROOT, ".claude", "hooks", "post-edit-typecheck-lint.mjs");
const STOP_HOOK_PATH = path.join(REPO_ROOT, ".claude", "hooks", "stop-verify.mjs");

function runHookCli(scriptPath, payload, envOverrides = {}) {
  return spawnSync(process.execPath, [scriptPath], {
    input: JSON.stringify(payload),
    encoding: "utf8",
    env: { ...process.env, ...envOverrides },
  });
}

function makeTempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// A flat-config object that spreads `tseslint.configs.disableTypeChecked` and then declares its own
// `rules` replaces the preset's rules, so type-aware rules crash ESLint on plain JS files.
function assertDisableTypeCheckedRulesKept(eslintSource, label) {
  const spread = "...tseslint.configs.disableTypeChecked,";
  let index = eslintSource.indexOf(spread);
  assert.notEqual(index, -1, `${label}: expected a disableTypeChecked block for JS files`);
  while (index !== -1) {
    const blockEnd = eslintSource.indexOf("\n  },", index);
    const block = eslintSource.slice(index, blockEnd === -1 ? undefined : blockEnd);
    if (/\brules:\s*\{/.test(block)) {
      assert.match(
        block,
        /\.\.\.tseslint\.configs\.disableTypeChecked\.rules/,
        `${label}: a disableTypeChecked block with its own rules must spread disableTypeChecked.rules`,
      );
    }
    index = eslintSource.indexOf(spread, index + spread.length);
  }
}

// ============================================================================
// PreToolUse Guardrail Tests
// ============================================================================

test("pre-tool-guard blocks real .env files and allows safe templates", () => {
  assert.equal(isBlockedEnvPath(".env"), true);
  assert.equal(isBlockedEnvPath("apps/web/.env.local"), true);
  assert.equal(isBlockedEnvPath("C:\\repo\\.env.production"), true);

  assert.equal(isBlockedEnvPath(".env.example"), false);
  assert.equal(isBlockedEnvPath("apps/web/.env.sample"), false);
  assert.equal(isBlockedEnvPath(".env.template"), false);
  assert.equal(isBlockedEnvPath("src/env.ts"), false);

  const blockedRead = evaluatePreTool({
    tool_name: "Read",
    tool_input: { file_path: "apps/web/.env.local" },
  });
  assert.equal(blockedRead.blocked, true);

  const allowedExample = evaluatePreTool({
    tool_name: "Edit",
    tool_input: { file_path: ".env.example" },
  });
  assert.equal(allowedExample.blocked, false);
});

test("pre-tool-guard blocks destructive git commands and .env shell access", () => {
  const blockedCommands = [
    "git reset --hard",
    "git -C subrepo reset --hard HEAD~1",
    "git push --force origin main",
    "git push -f",
    "git checkout -- src/App.tsx",
    "git clean -fd",
    "git branch -D feature/old",
    "git add .env",
    "git add .env.local",
    "cat .env",
    "Get-Content .env.production",
    "echo ok && git push --force",
  ];

  for (const command of blockedCommands) {
    const result = evaluatePreTool({ tool_name: "Bash", tool_input: { command } });
    assert.equal(result.blocked, true, `Expected command to be blocked: ${command}`);
  }

  const allowedCommands = [
    "git status",
    "git push origin main",
    "git branch -d merged-branch",
    'git commit -m "docs: explain why git reset --hard is blocked"',
    "git add .env.example",
    "cat .env.example",
  ];

  for (const command of allowedCommands) {
    const result = evaluatePreTool({ tool_name: "Bash", tool_input: { command } });
    assert.equal(result.blocked, false, `Expected command to be allowed: ${command}`);
  }
});

test("pre-tool-guard CLI exits 2 on block and 0 on allow", () => {
  const blocked = runHookCli(PRE_HOOK_PATH, {
    tool_name: "Bash",
    tool_input: { command: "git reset --hard" },
  });
  assert.equal(blocked.status, 2);
  assert.match(blocked.stderr, /git reset --hard/);

  const allowed = runHookCli(PRE_HOOK_PATH, {
    tool_name: "Bash",
    tool_input: { command: "git status" },
  });
  assert.equal(allowed.status, 0);
  assert.equal(allowed.stderr, "");
});

// ============================================================================
// PostToolUse Guardrail Tests
// ============================================================================

test("post-edit-guard Tier 1 rules block high-confidence security and correctness issues", () => {
  const fakeOpenAiKey = `const token = "${"sk-" + "a".repeat(24)}";`;
  const fakePrivateKey = `const pem = "${"-----BEGIN " + "PRIVATE KEY-----"}";`;

  assert.deepEqual(
    evaluatePostEdit("src/config.ts", fakeOpenAiKey).blocking.map((f) => f.ruleId),
    ["no-hardcoded-secrets"],
  );
  assert.deepEqual(
    evaluatePostEdit(".env.example", fakePrivateKey).blocking.map((f) => f.ruleId),
    ["no-hardcoded-secrets"],
  );

  const unsafeDom = [
    "export function Banner({ html }: { html: string }) {",
    "  return <div dangerouslySetInnerHTML={{ __html: html }} />;",
    "}",
  ].join("\n");
  assert.deepEqual(
    evaluatePostEdit("src/Banner.tsx", unsafeDom).blocking.map((f) => f.ruleId),
    ["no-unsafe-dom-sink"],
  );

  const sanitizedDom = [
    "export function Banner({ html }: { html: string }) {",
    "  const clean = DOMPurify.sanitize(html);",
    "  return <div dangerouslySetInnerHTML={{ __html: clean }} />;",
    "}",
  ].join("\n");
  assert.equal(evaluatePostEdit("src/Banner.tsx", sanitizedDom).blocking.length, 0);

  const evalAndJsUrl = [
    'const link = <a href="javascript:alert(1)">Bad</a>;',
    "eval('1 + 1');",
    "// @ts-ignore",
  ].join("\n");
  assert.deepEqual(
    evaluatePostEdit("src/Bad.tsx", evalAndJsUrl).blocking.map((f) => f.ruleId),
    ["no-javascript-url", "no-unsafe-dom-sink", "no-ts-ignore"],
  );

  // @ts-expect-error is allowed; waitForTimeout only triggers in test files.
  assert.equal(
    evaluatePostEdit("src/Good.ts", "// @ts-expect-error documented invariant\nconst x = 1;").blocking
      .length,
    0,
  );
  assert.deepEqual(
    evaluatePostEdit("e2e/login.spec.ts", "await page.waitForTimeout(500);").blocking.map(
      (f) => f.ruleId,
    ),
    ["no-wait-for-timeout"],
  );
  assert.equal(
    evaluatePostEdit("src/helper.ts", "client.waitForTimeout(500);").blocking.length,
    0,
  );

  // React hooks Tier 1 guardrails: no-disable-react-hooks & no-async-use-effect
  const badReactHooks = [
    "useEffect(async () => {",
    "  await fetch('/api');",
    "  // eslint-disable-next-line react-hooks/exhaustive-deps",
    "}, []);",
    "/* eslint-disable react-hooks/rules-of-hooks */",
    "useLayoutEffect(async function sync() {});",
  ].join("\n");
  assert.deepEqual(
    evaluatePostEdit("src/Panel.tsx", badReactHooks).blocking.map((f) => f.ruleId),
    [
      "no-async-use-effect",
      "no-disable-react-hooks",
      "no-disable-react-hooks",
      "no-async-use-effect",
    ],
  );

  const validReactHooks = [
    "const doc = 'eslint-disable-next-line react-hooks/exhaustive-deps';",
    "useEffect(() => {",
    "  async function load() { await fetch('/api'); }",
    "  void load();",
    "}, []);",
    "// guardrail-ignore no-disable-react-hooks: intentional mount-only subscription",
    "// eslint-disable-next-line react-hooks/exhaustive-deps",
  ].join("\n");
  assert.equal(evaluatePostEdit("src/Panel.tsx", validReactHooks).blocking.length, 0);

  // TanStack Query Tier 1 guardrails: no-disable-tanstack-query & no-tanstack-v4-positional-args
  const badTanStackQuery = [
    'import { useQuery, useQueryClient } from "@tanstack/react-query";',
    "export function useUsers() {",
    "  const qc = useQueryClient();",
    "  // eslint-disable-next-line @tanstack/query/exhaustive-deps",
    "  const q = useQuery(['users'], fetchUsers);",
    "  void qc.invalidateQueries(['users']);",
    "  return q;",
    "}",
  ].join("\n");
  assert.deepEqual(
    evaluatePostEdit("src/useUsers.ts", badTanStackQuery).blocking.map((f) => f.ruleId),
    [
      "no-disable-tanstack-query",
      "no-tanstack-v4-positional-args",
      "no-tanstack-v4-positional-args",
    ],
  );

  // Valid v5 TanStack Query usage and non-TanStack files should not trigger
  const validTanStackQuery = [
    'import { useQuery, useQueryClient } from "@tanstack/react-query";',
    "export function useUsers() {",
    "  const qc = useQueryClient();",
    "  const q = useQuery({ queryKey: ['users'], queryFn: ({ signal }) => fetchUsers(signal) });",
    "  void qc.invalidateQueries({ queryKey: ['users'] });",
    "  return q;",
    "}",
  ].join("\n");
  assert.equal(evaluatePostEdit("src/useUsers.ts", validTanStackQuery).blocking.length, 0);
  assert.equal(evaluatePostEdit("src/useUsers.ts", validTanStackQuery).warnings.length, 0);
  assert.equal(
    evaluatePostEdit("src/custom.ts", "const x = useQuery(['local'], fn);").blocking.length,
    0,
  );
});

test("post-edit-guard enforces React Hook Form Tier 1 blocks and Tier 2 warnings accurately", () => {
  // Tier 1: removed v6 ref={register} and useFieldArray key={index}
  const badRhfBlocking = [
    'import { useFieldArray, useForm } from "react-hook-form";',
    "export function OrderForm() {",
    "  const form = useForm({ defaultValues: { email: '', items: [{ name: '' }] } });",
    "  const { register, control } = form;",
    '  const { fields } = useFieldArray({ control, name: "items" });',
    "  return (",
    "    <form>",
    '      <input name="email" ref={register} />',
    '      <input name="code" ref={form.register({ required: true })} />',
    "      {fields.map((field, index) => (",
    "        <div key={index}>",
    "          <input {...register(`items.${index}.name`)} />",
    "        </div>",
    "      ))}",
    "    </form>",
    "  );",
    "}",
  ].join("\n");
  const blockRes = evaluatePostEdit("src/OrderForm.tsx", badRhfBlocking);
  assert.deepEqual(
    blockRes.blocking.map((f) => ({ ruleId: f.ruleId, line: f.line })),
    [
      { ruleId: "no-rhf-v6-ref-register", line: 8 },
      { ruleId: "no-rhf-v6-ref-register", line: 9 },
      { ruleId: "no-rhf-field-array-index-key", line: 11 },
    ],
  );
  assert.equal(blockRes.warnings.length, 0);

  // Tier 2: unscoped watch(), missing defaultValues/values, inline rules with resolver
  const badRhfWarnings = [
    'import { useForm } from "react-hook-form";',
    'import { zodResolver } from "@hookform/resolvers/zod";',
    "export function LoginForm() {",
    "  const form = useForm<LoginInput>({",
    "    resolver: zodResolver(loginSchema),",
    "  });",
    "  const bare = useForm();",
    "  const all = form.watch();",
    "  const { register, watch } = form;",
    "  const everything = watch();",
    "  return (",
    "    <form>",
    '      <input {...register("email", { required: "Required" })} />',
    '      <input {...register("age", { valueAsNumber: true })} />',
    '      <input {...register("bio", {',
    "        maxLength: 200,",
    "      })} />",
    "    </form>",
    "  );",
    "}",
  ].join("\n");
  const warnRes = evaluatePostEdit("src/LoginForm.tsx", badRhfWarnings);
  assert.equal(warnRes.blocking.length, 0);
  assert.deepEqual(
    warnRes.warnings.map((f) => ({ ruleId: f.ruleId, line: f.line })),
    [
      { ruleId: "no-rhf-missing-default-values", line: 4 },
      { ruleId: "no-rhf-missing-default-values", line: 7 },
      { ruleId: "no-unscoped-rhf-watch", line: 8 },
      { ruleId: "no-unscoped-rhf-watch", line: 10 },
      { ruleId: "no-rhf-inline-rules-with-resolver", line: 13 },
      { ruleId: "no-rhf-inline-rules-with-resolver", line: 15 },
    ],
  );

  // Valid modern React Hook Form usage should emit zero blocks and zero warnings
  const validRhf = [
    'import { useFieldArray, useForm, useWatch } from "react-hook-form";',
    'import { zodResolver } from "@hookform/resolvers/zod";',
    "export function ProfileForm({ serverValues, sharedOpts }: Props) {",
    "  const form = useForm<ProfileInput>({",
    "    resolver: zodResolver(profileSchema),",
    "    values: serverValues,",
    "  });",
    "  const fromShared = useForm(sharedOpts);",
    "  const fromSpread = useForm({ ...sharedOpts, mode: 'onBlur' });",
    '  const { fields } = useFieldArray({ control: form.control, name: "tags" });',
    '  const email = useWatch({ control: form.control, name: "email" });',
    '  const scopedWatch = form.watch("email");',
    "  const sub = form.watch((data) => onChange(data));",
    '  const { ref, ...nameField } = form.register("name");',
    "  return (",
    "    <form>",
    "      <input ref={ref} {...nameField} />",
    '      <input {...form.register("age", { valueAsNumber: true, disabled: false })} />',
    "      {fields.map((field, index) => (",
    "        <div key={field.id}>",
    "          {badges.map((badge) => <span key={badge}>{badge}</span>)}",
    "        </div>",
    "      ))}",
    "    </form>",
    "  );",
    "}",
  ].join("\n");
  const validRes = evaluatePostEdit("src/ProfileForm.tsx", validRhf);
  assert.equal(validRes.blocking.length, 0);
  assert.equal(validRes.warnings.length, 0);

  // Nested non-RHF `.map(..., index)` warns on general `no-array-index-key` without triggering Tier 1 RHF block
  const nestedNonRhfIndex = [
    'import { useFieldArray, useForm } from "react-hook-form";',
    "export function BadgeForm() {",
    "  const { control } = useForm({ defaultValues: { tags: [] } });",
    '  const { fields } = useFieldArray({ control, name: "tags" });',
    "  return (",
    "    <div>",
    "      {fields.map((field, index) => (",
    "        <div key={field.id}>",
    "          {badges.map((badge, index) => <span key={index}>{badge}</span>)}",
    "        </div>",
    "      ))}",
    "    </div>",
    "  );",
    "}",
  ].join("\n");
  const nestedNonRhfRes = evaluatePostEdit("src/BadgeForm.tsx", nestedNonRhfIndex);
  assert.equal(nestedNonRhfRes.blocking.length, 0);
  assert.deepEqual(
    nestedNonRhfRes.warnings.map((w) => w.ruleId),
    ["no-array-index-key"],
  );

  // Inline register validation rules without a resolver are allowed
  const noResolverRhf = [
    'import { useForm } from "react-hook-form";',
    "export function QuickForm() {",
    "  const { register } = useForm({ defaultValues: { title: '' } });",
    '  return <input {...register("title", { required: true })} />;',
    "}",
  ].join("\n");
  assert.equal(evaluatePostEdit("src/QuickForm.tsx", noResolverRhf).warnings.length, 0);

  // Escape hatch works and non-RHF files stay unaffected
  const ignoredRhf = [
    'import { useForm } from "react-hook-form";',
    "// guardrail-ignore no-rhf-missing-default-values: populated asynchronously by parent",
    "const { watch } = useForm();",
    "// guardrail-ignore no-unscoped-rhf-watch: live JSON preview needs all form fields",
    "const preview = watch();",
  ].join("\n");
  assert.equal(evaluatePostEdit("src/PreviewForm.tsx", ignoredRhf).warnings.length, 0);

  const nonRhfFile = [
    "const { register, watch } = useForm();",
    "const all = watch();",
    "<input ref={register} />",
  ].join("\n");
  const nonRhfRes = evaluatePostEdit("src/customForm.tsx", nonRhfFile);
  assert.equal(nonRhfRes.blocking.length, 0);
  assert.equal(nonRhfRes.warnings.length, 0);
});

test("post-edit-guard enforces Zod v4 Tier 1 blocks and Tier 2 warnings accurately", () => {
  // Tier 1: z.any() and z.coerce.boolean() (supports "zod" and "zod/v4" imports)
  const badZodBlocking = [
    'import { z } from "zod/v4";',
    "export const payloadSchema = z.object({",
    "  raw: z.any(),",
    "  enabled: z.coerce.boolean(),",
    "});",
  ].join("\n");
  const blockRes = evaluatePostEdit("src/features/auth/api/auth.schemas.ts", badZodBlocking);
  assert.deepEqual(
    blockRes.blocking.map((f) => ({ ruleId: f.ruleId, line: f.line })),
    [
      { ruleId: "no-zod-any", line: 3 },
      { ruleId: "no-zod-coerce-boolean", line: 4 },
    ],
  );
  assert.equal(blockRes.warnings.length, 0);

  // Tier 2: deprecated Zod v3 APIs and passthrough/loose objects
  const badZodWarnings = [
    'import { z } from "zod";',
    "const baseSchema = z.object({ id: z.string().uuid() });",
    "const roleSchema = z.nativeEnum(Role);",
    "const userSchema = z.object({ email: z.string().email() }).passthrough();",
    "const extended = baseSchema.merge(userSchema);",
    "const mergedInline = baseSchema.merge(z.object({ active: z.boolean() }));",
    "const loose = z.looseObject({ name: z.string() });",
  ].join("\n");
  const warnRes = evaluatePostEdit("src/features/users/api/users.schemas.ts", badZodWarnings);
  assert.equal(warnRes.blocking.length, 0);
  assert.deepEqual(
    warnRes.warnings.map((f) => ({ ruleId: f.ruleId, line: f.line })),
    [
      { ruleId: "no-zod-v3-deprecated-api", line: 2 },
      { ruleId: "no-zod-v3-deprecated-api", line: 3 },
      { ruleId: "no-zod-v3-deprecated-api", line: 4 },
      { ruleId: "no-zod-passthrough", line: 4 },
      { ruleId: "no-zod-v3-deprecated-api", line: 5 },
      { ruleId: "no-zod-v3-deprecated-api", line: 6 },
      { ruleId: "no-zod-passthrough", line: 7 },
    ],
  );

  // Valid Zod v4 usage emits zero blocks and zero warnings
  const validZod = [
    'import { z } from "zod";',
    "export const baseSchema = z.strictObject({",
    "  id: z.uuid(),",
    "  email: z.email(),",
    "  website: z.url(),",
    "  createdAt: z.iso.datetime(),",
    "  debug: z.stringbool(),",
    "  role: z.enum(Role),",
    "  metadata: z.unknown(),",
    "});",
    "export const fullSchema = baseSchema.extend({ name: z.string().min(1) });",
    "const unrelated = map.merge(a, b);",
  ].join("\n");
  const validRes = evaluatePostEdit("src/features/users/api/users.schemas.ts", validZod);
  assert.equal(validRes.blocking.length, 0);
  assert.equal(validRes.warnings.length, 0);

  // Escape hatch works and non-Zod files stay unaffected
  const ignoredZod = [
    'import { z } from "zod";',
    "// guardrail-ignore no-zod-passthrough: webhook payload preserves vendor extension fields",
    "export const webhookSchema = z.looseObject({ type: z.string() });",
  ].join("\n");
  assert.equal(evaluatePostEdit("src/webhook.schemas.ts", ignoredZod).warnings.length, 0);

  const nonZodFile = [
    'import { zodToJsonSchema } from "zod-to-json-schema";',
    "const x = z.any();",
    "const b = z.coerce.boolean();",
    "const p = obj.passthrough();",
  ].join("\n");
  const nonZodRes = evaluatePostEdit("src/helper.ts", nonZodFile);
  assert.equal(nonZodRes.blocking.length, 0);
  assert.equal(nonZodRes.warnings.length, 0);
});

test("post-edit-guard enforces Zustand v5 Tier 1 blocks and Tier 2 warnings accurately", (t) => {
  // Tier 1: v4 equality arg, unwrapped object/array selectors, and create() inside React components
  const badConsumer = [
    'import { shallow } from "zustand/shallow";',
    'import { useCartStore } from "../store/cart.store";',
    "export function CartSummary() {",
    "  const oldShallow = useCartStore((s) => ({ items: s.items, total: s.total }), shallow);",
    "  const objLoop = useCartStore((s) => ({ items: s.items, total: s.total }));",
    "  const arrLoop = useCartStore((s) => [s.items, s.total]);",
    "  const blockLoop = useCartStore((s) => {",
    "    return { items: s.items };",
    "  });",
    "  return <div>{oldShallow.total + objLoop.total + arrLoop.length + blockLoop.items.length}</div>;",
    "}",
  ].join("\n");
  const consumerBlockRes = evaluatePostEdit(
    "src/features/cart/components/CartSummary.tsx",
    badConsumer,
  );
  assert.deepEqual(
    consumerBlockRes.blocking.map((f) => ({ ruleId: f.ruleId, line: f.line })),
    [
      { ruleId: "no-zustand-v4-equality-arg", line: 4 },
      { ruleId: "no-zustand-unwrapped-object-selector", line: 5 },
      { ruleId: "no-zustand-unwrapped-object-selector", line: 6 },
      { ruleId: "no-zustand-unwrapped-object-selector", line: 7 },
    ],
  );
  assert.equal(consumerBlockRes.warnings.length, 0);

  // Tier 1: create() inside a React component (both function declaration and arrow component)
  const badCreateInComponent = [
    'import { create } from "zustand";',
    "export function CounterPanel() {",
    "  const useLocalStore = create<{ count: number }>()((set) => ({ count: 0 }));",
    "  const count = useLocalStore((s) => s.count);",
    "  return <span>{count}</span>;",
    "}",
    "export const ArrowPanel = () => {",
    "  const useInline = create(() => ({ open: false }));",
    "  return <div>{String(useInline((s) => s.open))}</div>;",
    "};",
  ].join("\n");
  const createBlockRes = evaluatePostEdit(
    "src/features/counter/components/CounterPanel.tsx",
    badCreateInComponent,
  );
  assert.deepEqual(
    createBlockRes.blocking.map((f) => ({ ruleId: f.ruleId, line: f.line })),
    [
      { ruleId: "no-zustand-create-in-component", line: 3 },
      { ruleId: "no-zustand-create-in-component", line: 8 },
    ],
  );

  // Tier 2: unscoped use*Store() and persist() missing partialize
  const badWarningsStore = [
    'import { create } from "zustand";',
    'import { persist } from "zustand/middleware";',
    "interface UiState { sidebarOpen: boolean; modalOpen: boolean; }",
    "export const useUiStore = create<UiState>()(",
    "  persist(",
    "    () => ({ sidebarOpen: true, modalOpen: false }),",
    '    { name: "ui-store" },',
    "  ),",
    ");",
    "export function SidebarToggle() {",
    "  const { sidebarOpen } = useUiStore();",
    "  return <button type=\"button\">{String(sidebarOpen)}</button>;",
    "}",
  ].join("\n");
  const warnRes = evaluatePostEdit("src/shared/store/ui.store.tsx", badWarningsStore);
  assert.equal(warnRes.blocking.length, 0);
  assert.deepEqual(
    warnRes.warnings.map((f) => ({ ruleId: f.ruleId, line: f.line })),
    [
      { ruleId: "no-zustand-persist-unfiltered", line: 5 },
      { ruleId: "no-unscoped-zustand-store", line: 11 },
    ],
  );

  // Valid Zustand v5 usage emits zero blocks and zero warnings
  const validStore = [
    'import { create } from "zustand";',
    'import { persist } from "zustand/middleware";',
    'import { useShallow } from "zustand/react/shallow";',
    'import { createStore } from "zustand/vanilla";',
    'import { useState } from "react";',
    "interface CartState { items: string[]; total: number; draftModalOpen: boolean; }",
    "export const useCartStore = create<CartState>()(",
    "  persist(",
    "    () => ({ items: [], total: 0, draftModalOpen: false }),",
    "    {",
    '      name: "cart-storage",',
    "      version: 1,",
    "      partialize: (state) => ({ items: state.items, total: state.total }),",
    "    },",
    "  ),",
    ");",
    "export function makeCartStore() {",
    "  return create<CartState>()(() => ({ items: [], total: 0, draftModalOpen: false }));",
    "}",
    "export function CartView() {",
    "  const [localStore] = useState(() => createStore<CartState>(() => ({ items: [], total: 0, draftModalOpen: false })));",
    "  const total = useCartStore((s) => s.total);",
    "  const summary = useCartStore(useShallow((s) => ({ items: s.items, total: s.total })));",
    "  const handleLog = () => {",
    "    return useCartStore.getState().items.length + localStore.getState().total;",
    "  };",
    "  return <button type=\"button\" onClick={handleLog}>{total + summary.items.length}</button>;",
    "}",
  ].join("\n");
  const validRes = evaluatePostEdit("src/features/cart/store/cart.store.tsx", validStore);
  assert.equal(validRes.blocking.length, 0);
  assert.equal(validRes.warnings.length, 0);

  // Vanilla useStore(store, selector) checks
  const badVanillaUseStore = [
    'import { useStore } from "zustand";',
    'import { shallow } from "zustand/shallow";',
    "export function Panel({ store }: { store: never }) {",
    "  const a = useStore(store, (s) => ({ x: s }));",
    "  const b = useStore(store, (s) => s, shallow);",
    "  return <div>{String(a) + String(b)}</div>;",
    "}",
  ].join("\n");
  const vanillaRes = evaluatePostEdit("src/features/panel/components/Panel.tsx", badVanillaUseStore);
  assert.deepEqual(
    vanillaRes.blocking.map((f) => ({ ruleId: f.ruleId, line: f.line })),
    [
      { ruleId: "no-zustand-unwrapped-object-selector", line: 4 },
      { ruleId: "no-zustand-v4-equality-arg", line: 5 },
    ],
  );

  // Escape hatch works
  const ignoredZustand = [
    'import { useCartStore } from "../store/cart.store";',
    "export function DebugCart() {",
    "  // guardrail-ignore no-unscoped-zustand-store: intentional debug inspector",
    "  const full = useCartStore();",
    "  return <pre>{JSON.stringify(full)}</pre>;",
    "}",
  ].join("\n");
  const ignoredRes = evaluatePostEdit("src/features/cart/components/DebugCart.tsx", ignoredZustand);
  assert.equal(ignoredRes.blocking.length, 0);
  assert.equal(ignoredRes.warnings.length, 0);

  // Non-Zustand state libs (react-redux) and on-disk non-Zustand context hooks are unaffected
  const reduxFile = [
    'import { useStore } from "react-redux";',
    "export function ReduxWidget() {",
    "  const store = useStore();",
    "  return <div>{String(Boolean(store))}</div>;",
    "}",
  ].join("\n");
  const reduxRes = evaluatePostEdit("src/features/legacy/components/ReduxWidget.tsx", reduxFile);
  assert.equal(reduxRes.blocking.length, 0);
  assert.equal(reduxRes.warnings.length, 0);

  const tmpDir = makeTempDir(t, "organic-zustand-disk-");
  const storeDir = path.join(tmpDir, "src", "features", "theme", "store");
  const compDir = path.join(tmpDir, "src", "features", "theme", "components");
  fs.mkdirSync(storeDir, { recursive: true });
  fs.mkdirSync(compDir, { recursive: true });
  fs.writeFileSync(
    path.join(storeDir, "theme.store.ts"),
    [
      'import { createContext, useContext } from "react";',
      'const ThemeContext = createContext({ dark: false });',
      "export function useThemeStore() { return useContext(ThemeContext); }",
    ].join("\n"),
    "utf8",
  );
  const contextConsumerPath = path.join(compDir, "ThemeBadge.tsx");
  const contextConsumer = [
    'import { useThemeStore } from "../store/theme.store";',
    "export function ThemeBadge() {",
    "  const { dark } = useThemeStore();",
    "  return <span>{String(dark)}</span>;",
    "}",
  ].join("\n");
  const contextRes = evaluatePostEdit(contextConsumerPath, contextConsumer);
  assert.equal(contextRes.blocking.length, 0);
  assert.equal(contextRes.warnings.length, 0);
});

test("post-edit-guard Tier 2 rules emit warnings without hard-blocking", () => {
  const tsWithWarnings = [
    "export function parse(input: any) {",
    "  try {",
    "    return JSON.parse(input);",
    "  } catch (err) {",
    "  }",
    "}",
    "// Comment mentioning : any should not trigger.",
  ].join("\n");
  const tsRes = evaluatePostEdit("src/parse.ts", tsWithWarnings);
  assert.equal(tsRes.blocking.length, 0);
  assert.deepEqual(
    tsRes.warnings.map((f) => f.ruleId),
    ["no-explicit-any", "no-empty-catch"],
  );

  const tsxWithWarnings = [
    "export function Card({ status }: { status: string }) {",
    '  return <a href="https://example.com" target="_blank" className={`text-${status}-600`}>Go</a>;',
    "}",
  ].join("\n");
  const tsxRes = evaluatePostEdit("src/Card.tsx", tsxWithWarnings);
  assert.equal(tsxRes.blocking.length, 0);
  assert.deepEqual(
    tsxRes.warnings.map((f) => f.ruleId),
    ["no-unsafe-target-blank", "no-dynamic-tailwind-class"],
  );

  const safeBlank = '<a href="https://example.com" target="_blank" rel="noopener noreferrer">Ok</a>';
  assert.equal(evaluatePostEdit("src/Safe.tsx", safeBlank).warnings.length, 0);

  const cssRes = evaluatePostEdit(
    "src/styles.css",
    "/* !important in comment */\n.btn { color: red !important; }",
  );
  assert.deepEqual(
    cssRes.warnings.map((f) => f.ruleId),
    ["no-css-important"],
  );

  const testSleepRes = evaluatePostEdit(
    "src/app.test.ts",
    "await new Promise((resolve) => setTimeout(resolve, 200));",
  );
  assert.deepEqual(
    testSleepRes.warnings.map((f) => f.ruleId),
    ["no-test-sleep"],
  );

  const unscopedInvalidate = [
    'import { useQueryClient } from "@tanstack/react-query";',
    "export function useReset() {",
    "  const qc = useQueryClient();",
    "  return () => qc.invalidateQueries();",
    "}",
  ].join("\n");
  assert.deepEqual(
    evaluatePostEdit("src/useReset.ts", unscopedInvalidate).warnings.map((f) => f.ruleId),
    ["no-unscoped-invalidate-queries"],
  );
});

test("post-edit-guard blocks feature-based architecture layer and cross-feature violations only in feature/shared layers", () => {
  const sharedViolations = [
    'import { useAuth } from "@/features/auth/hooks/useAuth";',
    'import { router } from "../../app/router";',
    'import { http } from "./http";',
    'import { env } from "@/shared/config/env";',
    'import { localAppHelper } from "../app/helper";',
    '// import { ignored } from "@/features/billing/api";',
    'export const note = "copied from \'@/features/billing/api\'";',
  ].join("\n");
  const sharedRes = evaluatePostEdit("src/shared/api/client.ts", sharedViolations);
  assert.equal(sharedRes.warnings.length, 0);
  assert.deepEqual(
    sharedRes.blocking.map((f) => ({ ruleId: f.ruleId, line: f.line })),
    [
      { ruleId: "no-upward-layer-import", line: 1 },
      { ruleId: "no-upward-layer-import", line: 2 },
    ],
  );

  const featureViolations = [
    'import { usePlan } from "@/features/billing/api/billing.queries";',
    'import { InvoiceCard } from "../../billing/components/InvoiceCard";',
    "import {",
    "  CheckoutModal,",
    '} from "@/features/checkout/components/CheckoutModal";',
    'const lazyView = () => import("@/features/reports/components/Report");',
    'import { router } from "../../../app/router";',
    'import { login } from "../api/auth.mutations";',
    'import { authSchema } from "@/features/auth/api/auth.schemas";',
    'import { http } from "@/shared/api/http";',
  ].join("\n");
  const featureRes = evaluatePostEdit(
    "apps/web/src/features/auth/components/Login.tsx",
    featureViolations,
  );
  assert.equal(featureRes.warnings.length, 0);
  assert.deepEqual(
    featureRes.blocking.map((f) => ({ ruleId: f.ruleId, line: f.line })),
    [
      { ruleId: "no-cross-feature-import", line: 1 },
      { ruleId: "no-cross-feature-import", line: 2 },
      { ruleId: "no-cross-feature-import", line: 5 },
      { ruleId: "no-cross-feature-import", line: 6 },
      { ruleId: "no-upward-layer-import", line: 7 },
    ],
  );

  // Escape hatch works for intentional exceptions
  const ignoredCrossFeature = [
    "// guardrail-ignore no-cross-feature-import: temporary migration adapter",
    'import { usePlan } from "@/features/billing/api/billing.queries";',
  ].join("\n");
  const ignoredRes = evaluatePostEdit(
    "src/features/auth/components/Login.tsx",
    ignoredCrossFeature,
  );
  assert.equal(ignoredRes.blocking.length, 0);
  assert.equal(ignoredRes.warnings.length, 0);

  // Dormant in src/app/, colocated test files, and brownfield non-feature repos
  const appComposition = [
    'import { Login } from "@/features/auth/components/Login";',
    'import { BillingPage } from "@/features/billing/components/BillingPage";',
    'import { http } from "@/shared/api/http";',
  ].join("\n");
  assert.equal(evaluatePostEdit("src/app/router.tsx", appComposition).blocking.length, 0);
  assert.equal(
    evaluatePostEdit("src/features/auth/Login.test.tsx", featureViolations).blocking.length,
    0,
  );
  assert.equal(evaluatePostEdit("src/components/Navbar.tsx", appComposition).blocking.length, 0);
});

test("post-edit-guard blocks intra-slice UI imports and warns on React in pure modules, wildcard barrels, and raw fetch in feature components", () => {
  // 1. api/ and lib/ importing components/ (Tier 1: block)
  const apiUiImport = [
    'import { LoginForm } from "../components/LoginForm";',
    'import { Badge } from "@/features/auth/components/Badge";',
    'import { authSchema } from "./auth.schemas";',
    'import { http } from "@/shared/api/http";',
  ].join("\n");
  const apiRes = evaluatePostEdit("src/features/auth/api/auth.queries.ts", apiUiImport);
  assert.equal(apiRes.warnings.length, 0);
  assert.deepEqual(
    apiRes.blocking.map((f) => ({ ruleId: f.ruleId, line: f.line })),
    [
      { ruleId: "no-ui-import-in-data-layer", line: 1 },
      { ruleId: "no-ui-import-in-data-layer", line: 2 },
    ],
  );

  // 2. React imported in pure modules (features/*/lib, shared/lib, *.schemas.ts)
  const pureReactImport = [
    'import { useState } from "react";',
    'import { createPortal } from "react-dom";',
    'import { z } from "zod";',
  ].join("\n");
  assert.deepEqual(
    evaluatePostEdit("src/features/billing/lib/prorate.ts", pureReactImport).warnings.map(
      (f) => f.ruleId,
    ),
    ["no-react-in-pure-module", "no-react-in-pure-module"],
  );
  assert.deepEqual(
    evaluatePostEdit("src/shared/lib/formatDate.ts", 'import React from "react/jsx-runtime";')
      .warnings.map((f) => f.ruleId),
    ["no-react-in-pure-module"],
  );
  assert.deepEqual(
    evaluatePostEdit("src/features/billing/api/billing.schemas.ts", 'import { useMemo } from "react";')
      .warnings.map((f) => f.ruleId),
    ["no-react-in-pure-module"],
  );
  // React is allowed in components/ and hooks/
  assert.equal(
    evaluatePostEdit("src/features/billing/hooks/usePlan.ts", 'import { useMemo } from "react";')
      .warnings.length,
    0,
  );
  assert.equal(
    evaluatePostEdit(
      "src/features/billing/components/PlanCard.tsx",
      'import { useState } from "react";',
    ).warnings.length,
    0,
  );

  // 3. Wildcard barrel re-export in index.ts under features/ or shared/
  const barrelContent = [
    'export * from "./components/LoginForm";',
    'export { authSchema } from "./api/auth.schemas";',
  ].join("\n");
  assert.deepEqual(
    evaluatePostEdit("src/features/auth/index.ts", barrelContent).warnings.map((f) => ({
      ruleId: f.ruleId,
      line: f.line,
    })),
    [{ ruleId: "no-barrel-reexport", line: 1 }],
  );
  // Non-index files and non-feature files are unaffected
  assert.equal(
    evaluatePostEdit("src/features/auth/api/reexport.ts", 'export * from "./auth.schemas";')
      .warnings.length,
    0,
  );

  // 4. Raw fetch() in feature components (but not refetch(), client.fetch(), or api/ modules)
  const componentWithFetch = [
    "export function PlanList({ refetch }: { refetch: () => void }) {",
    '  const load = () => fetch("/api/plans");',
    '  const loadGlobal = () => window.fetch("/api/plans");',
    "  refetch();",
    "  return null;",
    "}",
  ].join("\n");
  const compRes = evaluatePostEdit(
    "src/features/billing/components/PlanList.tsx",
    componentWithFetch,
  );
  assert.deepEqual(
    compRes.warnings.map((f) => ({ ruleId: f.ruleId, line: f.line })),
    [
      { ruleId: "no-fetch-in-feature-component", line: 2 },
      { ruleId: "no-fetch-in-feature-component", line: 3 },
    ],
  );
  assert.equal(
    evaluatePostEdit("src/features/billing/api/billing.queries.ts", 'fetch("/api/plans");')
      .warnings.length,
    0,
  );
  assert.equal(
    evaluatePostEdit("src/shared/api/http.ts", 'fetch("/api/plans");').warnings.length,
    0,
  );

  // Escape hatch & test skip still honored
  const ignoredFetch = [
    "// guardrail-ignore no-fetch-in-feature-component: intentional download blob stream",
    'fetch("/api/export");',
  ].join("\n");
  assert.equal(
    evaluatePostEdit("src/features/billing/components/ExportBtn.tsx", ignoredFetch).warnings.length,
    0,
  );
  assert.equal(
    evaluatePostEdit("src/features/billing/components/PlanList.test.tsx", componentWithFetch)
      .warnings.length,
    0,
  );
});

test("post-edit-guard honors guardrail-ignore only when a reason is provided and skips hook files", () => {
  const withReason = [
    "// guardrail-ignore no-unsafe-dom-sink: sanitized upstream via DOMPurify",
    "el.innerHTML = safeHtml;",
  ].join("\n");
  assert.equal(evaluatePostEdit("src/render.ts", withReason).blocking.length, 0);

  const withoutReason = [
    "// guardrail-ignore no-unsafe-dom-sink:",
    "el.innerHTML = unsafeHtml;",
  ].join("\n");
  assert.deepEqual(
    evaluatePostEdit("src/render.ts", withoutReason).blocking.map((f) => f.ruleId),
    ["no-unsafe-dom-sink"],
  );

  const skippedSelf = evaluatePostEdit(".claude/hooks/post-edit-guard.mjs", "eval('test');");
  assert.equal(skippedSelf.skipped, true);
  const skippedSuite = evaluatePostEdit("scripts/test-guardrails.mjs", "eval('fixture');");
  assert.equal(skippedSuite.skipped, true);
  assert.equal(evaluatePostEdit("src/scripts/test-guardrails.ts", "eval('x');").skipped, false);
});

test("post-edit-guard blocks circular runtime dependencies across relative, alias, ESM .js, and index imports", (t) => {
  const dir = makeTempDir(t, "organic-cycles-");
  const srcDir = path.join(dir, "src");
  const barrelDir = path.join(srcDir, "barrel");
  const customDir = path.join(srcDir, "custom");
  fs.mkdirSync(barrelDir, { recursive: true });
  fs.mkdirSync(customDir, { recursive: true });

  // tsconfig.json with JSONC comments, trailing comma, and custom ~/* alias alongside @/*
  fs.writeFileSync(
    path.join(dir, "tsconfig.json"),
    [
      "{",
      "  // Path aliases used by circular-dependency resolver",
      '  "compilerOptions": {',
      '    "paths": {',
      '      "@/*": ["./src/*"],',
      '      "~/*": ["./src/custom/*"],',
      "    },",
      "  },",
      "}",
    ].join("\n"),
    "utf8",
  );

  // 1. Direct 2-file cycle (a.ts <-> b.ts)
  const aPath = path.join(srcDir, "a.ts");
  const bPath = path.join(srcDir, "b.ts");
  fs.writeFileSync(aPath, 'import { b } from "./b";\nexport const a = () => b();\n', "utf8");
  fs.writeFileSync(bPath, 'import { a } from "./a";\nexport const b = () => a();\n', "utf8");

  const directRes = evaluatePostEdit(aPath, fs.readFileSync(aPath, "utf8"));
  assert.deepEqual(
    directRes.blocking.map((f) => ({ ruleId: f.ruleId, line: f.line })),
    [{ ruleId: "no-circular-dependency", line: 1 }],
  );
  assert.match(directRes.blocking[0].message, /src\/a\.ts -> src\/b\.ts -> src\/a\.ts/);

  // 2. Multi-hop 3-file cycle (m1 -> m2 -> m3 -> m1)
  const m1 = path.join(srcDir, "m1.ts");
  const m2 = path.join(srcDir, "m2.ts");
  const m3 = path.join(srcDir, "m3.ts");
  fs.writeFileSync(m1, 'import { two } from "./m2";\nexport const one = two;\n', "utf8");
  fs.writeFileSync(m2, 'import { three } from "./m3";\nexport const two = three;\n', "utf8");
  fs.writeFileSync(m3, 'import { one } from "./m1";\nexport const three = one;\n', "utf8");

  const multiHopRes = evaluatePostEdit(m1, fs.readFileSync(m1, "utf8"));
  assert.deepEqual(
    multiHopRes.blocking.map((f) => f.ruleId),
    ["no-circular-dependency"],
  );
  assert.match(
    multiHopRes.blocking[0].message,
    /src\/m1\.ts -> src\/m2\.ts -> src\/m3\.ts -> src\/m1\.ts/,
  );

  // 3. Self-import
  const selfPath = path.join(srcDir, "self.ts");
  const selfRes = evaluatePostEdit(selfPath, 'import { selfVal } from "./self";\nexport const selfVal = 1;\n');
  assert.deepEqual(
    selfRes.blocking.map((f) => f.ruleId),
    ["no-circular-dependency"],
  );

  // 4. @/ and custom tsconfig ~/* aliases
  const aliasA = path.join(customDir, "aliasA.ts");
  const aliasB = path.join(customDir, "aliasB.ts");
  fs.writeFileSync(aliasA, 'import { b } from "~/aliasB";\nexport const a = b;\n', "utf8");
  fs.writeFileSync(aliasB, 'import { a } from "@/custom/aliasA";\nexport const b = a;\n', "utf8");
  assert.deepEqual(
    evaluatePostEdit(aliasA, fs.readFileSync(aliasA, "utf8")).blocking.map((f) => f.ruleId),
    ["no-circular-dependency"],
  );

  // 5. TypeScript ESM `.js` specifier mapping to `.ts` file + mixed `{ type Foo, bar }` runtime import
  const esmA = path.join(srcDir, "esmA.ts");
  const esmB = path.join(srcDir, "esmB.ts");
  fs.writeFileSync(
    esmA,
    'import { type BType, bVal } from "./esmB.js";\nexport type AType = BType;\nexport const aVal = bVal;\n',
    "utf8",
  );
  fs.writeFileSync(
    esmB,
    'import { aVal } from "./esmA.js";\nexport type BType = string;\nexport const bVal = aVal;\n',
    "utf8",
  );
  assert.deepEqual(
    evaluatePostEdit(esmA, fs.readFileSync(esmA, "utf8")).blocking.map((f) => f.ruleId),
    ["no-circular-dependency"],
  );

  // 6. Directory `index.ts` re-export cycle (`entry.ts -> ./barrel -> barrel/index.ts -> ../entry`)
  const entry = path.join(srcDir, "entry.ts");
  const barrelIndex = path.join(barrelDir, "index.ts");
  fs.writeFileSync(entry, 'import { helper } from "./barrel";\nexport const root = helper;\n', "utf8");
  fs.writeFileSync(barrelIndex, 'export { root as helper } from "../entry";\n', "utf8");
  assert.deepEqual(
    evaluatePostEdit(entry, fs.readFileSync(entry, "utf8")).blocking.map((f) => f.ruleId),
    ["no-circular-dependency"],
  );

  // 7. Side-effect import cycle
  const sideA = path.join(srcDir, "sideA.ts");
  const sideB = path.join(srcDir, "sideB.ts");
  fs.writeFileSync(sideA, 'import "./sideB";\n', "utf8");
  fs.writeFileSync(sideB, 'import "./sideA";\n', "utf8");
  assert.deepEqual(
    evaluatePostEdit(sideA, fs.readFileSync(sideA, "utf8")).blocking.map((f) => f.ruleId),
    ["no-circular-dependency"],
  );

  // 8. CLI end-to-end exit code 2
  const cliRun = runHookCli(POST_HOOK_PATH, {
    tool_name: "Edit",
    tool_input: { file_path: aPath },
  });
  assert.equal(cliRun.status, 2);
  assert.match(cliRun.stderr, /no-circular-dependency/);
});

test("post-edit-guard allows type-only cycles, acyclic diamonds, unrelated downstream cycles, test files, and guardrail-ignore", (t) => {
  const dir = makeTempDir(t, "organic-cycles-ok-");
  const srcDir = path.join(dir, "src");
  fs.mkdirSync(srcDir, { recursive: true });

  // 1. Mutual `import type`, multi-line `import type`, `export type`, and inline `{ type ... }`
  const typeA = path.join(srcDir, "typeA.ts");
  const typeB = path.join(srcDir, "typeB.ts");
  fs.writeFileSync(
    typeA,
    [
      "import type {",
      "  BShape,",
      '} from "./typeB";',
      'import { type BId } from "./typeB";',
      'export type { BShape as ReExportedB } from "./typeB";',
      "export interface AShape { b: BShape; id: BId }",
      "export const aRuntime = 1;",
    ].join("\n"),
    "utf8",
  );
  fs.writeFileSync(
    typeB,
    [
      'import { aRuntime } from "./typeA";',
      "export interface BShape { ok: boolean }",
      "export type BId = string;",
      "export const bRuntime = aRuntime + 1;",
    ].join("\n"),
    "utf8",
  );
  assert.equal(evaluatePostEdit(typeA, fs.readFileSync(typeA, "utf8")).blocking.length, 0);
  assert.equal(evaluatePostEdit(typeB, fs.readFileSync(typeB, "utf8")).blocking.length, 0);

  // 2. Acyclic diamond (top -> left, top -> right, left -> leaf, right -> leaf)
  const leaf = path.join(srcDir, "leaf.ts");
  const left = path.join(srcDir, "left.ts");
  const right = path.join(srcDir, "right.ts");
  const top = path.join(srcDir, "top.ts");
  fs.writeFileSync(leaf, "export const leaf = 1;\n", "utf8");
  fs.writeFileSync(left, 'import { leaf } from "./leaf";\nexport const left = leaf + 1;\n', "utf8");
  fs.writeFileSync(right, 'import { leaf } from "./leaf";\nexport const right = leaf + 2;\n', "utf8");
  fs.writeFileSync(
    top,
    'import { left } from "./left";\nimport { right } from "./right";\nexport const sum = left + right;\n',
    "utf8",
  );
  assert.equal(evaluatePostEdit(top, fs.readFileSync(top, "utf8")).blocking.length, 0);

  // 3. Unrelated downstream cycle (consumer -> cycA <-> cycB) does not block edits to consumer
  const cycA = path.join(srcDir, "cycA.ts");
  const cycB = path.join(srcDir, "cycB.ts");
  const consumer = path.join(srcDir, "consumer.ts");
  fs.writeFileSync(cycA, 'import { b } from "./cycB";\nexport const a = () => b();\n', "utf8");
  fs.writeFileSync(cycB, 'import { a } from "./cycA";\nexport const b = () => a();\n', "utf8");
  fs.writeFileSync(consumer, 'import { a } from "./cycA";\nexport const run = () => a();\n', "utf8");
  assert.equal(evaluatePostEdit(consumer, fs.readFileSync(consumer, "utf8")).blocking.length, 0);

  // 4. Strings, template literals, and comments mentioning imports do not trigger false cycles
  const docA = path.join(srcDir, "docA.ts");
  const docB = path.join(srcDir, "docB.ts");
  fs.writeFileSync(
    docA,
    [
      'import { snippet } from "./docB";',
      'const example = `import { x } from "./docB";`;',
      "export const out = snippet + example;",
    ].join("\n"),
    "utf8",
  );
  fs.writeFileSync(
    docB,
    [
      '// import { out } from "./docA";',
      'export const snippet = `import { out } from "./docA";`;',
    ].join("\n"),
    "utf8",
  );
  assert.equal(evaluatePostEdit(docA, fs.readFileSync(docA, "utf8")).blocking.length, 0);

  // 5. Dynamic `import(...)` and Vite `?raw` query do not trigger static cycle block
  const dynA = path.join(srcDir, "dynA.ts");
  const dynB = path.join(srcDir, "dynB.ts");
  fs.writeFileSync(dynA, 'import { b } from "./dynB";\nexport const a = b;\n', "utf8");
  fs.writeFileSync(
    dynB,
    'import rawA from "./dynA?raw";\nexport const loadA = () => import("./dynA");\nexport const b = rawA.length;\n',
    "utf8",
  );
  assert.equal(evaluatePostEdit(dynA, fs.readFileSync(dynA, "utf8")).blocking.length, 0);

  // 6. Test files are skipped; guardrail-ignore works on single-line and above multi-line imports
  const testPath = path.join(srcDir, "cycA.test.ts");
  assert.equal(
    evaluatePostEdit(testPath, 'import { a } from "./cycA.test";\nexport const x = a;\n').blocking
      .length,
    0,
  );

  const ignoredMultiLine = [
    "// guardrail-ignore no-circular-dependency: intentional lazy factory registry",
    "import {",
    "  b,",
    '} from "./cycB";',
    "export const a = () => b();",
  ].join("\n");
  assert.equal(evaluatePostEdit(cycA, ignoredMultiLine).blocking.length, 0);
});

test("post-edit-guard warns on unshaken library imports and render-blocking HTML scripts", () => {
  const unshakenSample = [
    'import _ from "lodash";',
    'import { debounce } from "lodash";',
    "import {",
    "  throttle,",
    '} from "lodash";',
    'import * as Icons from "lucide-react";',
    'import * as MuiIcons from "@mui/icons-material";',
    'import * as FaIcons from "react-icons/fa";',
    'import * as HeroIcons from "@heroicons/react/24/outline";',
    "export const x = [_, debounce, throttle, Icons, MuiIcons, FaIcons, HeroIcons];",
  ].join("\n");

  const unshakenRes = evaluatePostEdit("src/features/dashboard/components/Toolbar.tsx", unshakenSample);
  assert.equal(unshakenRes.blocking.length, 0);
  const unshakenWarnings = unshakenRes.warnings.filter(
    (w) => w.ruleId === "no-unshaken-library-import",
  );
  assert.equal(unshakenWarnings.length, 7);
  assert.ok(unshakenWarnings.every((w) => w.sourceRule === "performance.md"));

  const cleanImports = [
    'import debounce from "lodash/debounce";',
    'import { throttle } from "lodash-es";',
    'import type { DebouncedFunc } from "lodash";',
    'import { type ThrottleSettings } from "lodash";',
    'import { Search, Plus } from "lucide-react";',
    "// guardrail-ignore no-unshaken-library-import: dynamic icon registry",
    'import * as DynamicIcons from "lucide-react";',
    "// guardrail-ignore no-unshaken-library-import: legacy adapter pending migration",
    "import {",
    "  merge,",
    '} from "lodash";',
    "export const ok = [debounce, throttle, Search, Plus, DynamicIcons, merge];",
  ].join("\n");

  const cleanImportRes = evaluatePostEdit("src/features/dashboard/components/Clean.tsx", cleanImports);
  assert.deepEqual(cleanImportRes.blocking, []);
  assert.deepEqual(cleanImportRes.warnings, []);

  // Test files are exempt from no-unshaken-library-import
  const testImportRes = evaluatePostEdit(
    "src/features/dashboard/components/Toolbar.test.tsx",
    'import * as Icons from "lucide-react";\nexport const count = Object.keys(Icons).length;\n',
  );
  assert.equal(
    testImportRes.warnings.filter((w) => w.ruleId === "no-unshaken-library-import").length,
    0,
  );

  const htmlBlocking = [
    "<!doctype html>",
    "<html>",
    "  <head>",
    '    <script src="https://cdn.example.com/vendor.js"></script>',
    "    <script",
    '      type="text/javascript"',
    '      src="/legacy.js"',
    "    ></script>",
    '    <script type="module" src="/src/main.tsx"></script>',
    '    <script defer src="https://cdn.example.com/deferred.js"></script>',
    '    <script async src="https://cdn.example.com/analytics.js"></script>',
    '    <script type="application/ld+json" src="/schema.json"></script>',
    "    <script>window.__BOOT__ = true;</script>",
    '    <!-- <script src="/commented-out.js"></script> -->',
    "    <!-- guardrail-ignore no-render-blocking-script: theme bootstrap avoids FOUC -->",
    '    <script src="/theme-init.js"></script>',
    "  </head>",
    "</html>",
  ].join("\n");

  const htmlRes = evaluatePostEdit("index.html", htmlBlocking);
  assert.deepEqual(htmlRes.blocking, []);
  const scriptWarnings = htmlRes.warnings.filter((w) => w.ruleId === "no-render-blocking-script");
  assert.deepEqual(
    scriptWarnings.map((w) => w.line),
    [4, 5],
  );
  assert.ok(scriptWarnings.every((w) => w.sourceRule === "performance.md"));
});

test("post-edit-guard enforces React 19, Vite, Router v8, A11y, Tailwind v4, Security, and Test Focus checks", () => {
  // 1. Tier 1: no-react-dom-render & no-lazy-in-component
  const badReact19 = [
    'import React, { lazy, lazy as reactLazy } from "react";',
    'import ReactDOM, { render, findDOMNode } from "react-dom";',
    "ReactDOM.render(<App />, document.getElementById('root'));",
    "ReactDOM.hydrate(<App />, document.getElementById('root'));",
    "render(<App />, document.getElementById('root'));",
    "findDOMNode(node);",
    "export function Shell() {",
    '  const LazyA = React.lazy(() => import("./A"));',
    '  const LazyB = lazy(() => import("./B"));',
    '  const LazyC = reactLazy(() => import("./C"));',
    "  return <div><LazyA /><LazyB /><LazyC /></div>;",
    "}",
  ].join("\n");
  const react19Res = evaluatePostEdit("src/Shell.tsx", badReact19);
  assert.deepEqual(
    react19Res.blocking.map((b) => b.ruleId),
    [
      "no-react-dom-render",
      "no-react-dom-render",
      "no-react-dom-render",
      "no-react-dom-render",
      "no-lazy-in-component",
      "no-lazy-in-component",
      "no-lazy-in-component",
    ],
  );
  assert.ok(react19Res.blocking.every((b) => b.sourceRule === "react-vite.md"));

  // Valid React 19 createRoot, module-scope lazy, and Testing Library render() should pass cleanly
  const cleanReact19 = [
    'import { lazy, Suspense, useEffect } from "react";',
    'import { createRoot } from "react-dom/client";',
    'const SettingsPage = lazy(() => import("./SettingsPage"));',
    "export function App() {",
    "  useEffect(() => {",
    "    document.title = 'Home';",
    "  }, []);",
    "  return <Suspense fallback={null}><SettingsPage /></Suspense>;",
    "}",
    "createRoot(document.getElementById('root')!).render(<App />);",
  ].join("\n");
  assert.deepEqual(evaluatePostEdit("src/App.tsx", cleanReact19).blocking, []);
  assert.deepEqual(evaluatePostEdit("src/App.tsx", cleanReact19).warnings, []);

  const rtlTest = [
    'import { render, screen } from "@testing-library/react";',
    'test("renders", () => {',
    "  render(<App />);",
    '  expect(screen.getByText("ok")).toBeVisible();',
    "});",
  ].join("\n");
  assert.deepEqual(evaluatePostEdit("src/App.test.tsx", rtlTest).blocking, []);
  assert.deepEqual(evaluatePostEdit("src/App.test.tsx", rtlTest).warnings, []);

  // 2. Tier 1: no-vite-secret-env (JS/TS + .env.example)
  const badViteEnv = [
    "export const secret = import.meta.env.VITE_API_SECRET;",
    "export const pass = import.meta.env.VITE_DB_PASSWORD;",
    "export const priv = import.meta.env.VITE_PRIVATE_KEY;",
    "export const pub = import.meta.env.VITE_API_BASE_URL;",
    "export const key = import.meta.env.VITE_PUBLIC_KEY;",
  ].join("\n");
  const viteEnvRes = evaluatePostEdit("src/shared/config/env.ts", badViteEnv);
  assert.deepEqual(
    viteEnvRes.blocking.map((b) => b.ruleId),
    ["no-vite-secret-env", "no-vite-secret-env", "no-vite-secret-env"],
  );
  assert.ok(viteEnvRes.blocking.every((b) => b.sourceRule === "security.md"));

  const envExample = [
    "# VITE_API_SECRET should never be exposed",
    "VITE_API_BASE_URL=https://api.example.com",
    "VITE_STRIPE_SECRET_KEY=placeholder",
  ].join("\n");
  const envExampleRes = evaluatePostEdit(".env.example", envExample);
  assert.deepEqual(
    envExampleRes.blocking.map((b) => b.ruleId),
    ["no-vite-secret-env"],
  );

  // 3. Tier 1: no-focused-test (blocks in tests, ignores string literals and non-test files)
  const focusedTest = [
    'test.only("only this", () => {});',
    'it.only("only it", () => {});',
    'describe.only("only suite", () => {});',
    'test.describe.only("playwright suite", () => {});',
    'fit("focused it", () => {});',
    'fdescribe("focused suite", () => {});',
    'const doc = "test.only( should not match inside a string )";',
  ].join("\n");
  const focusedRes = evaluatePostEdit("e2e/login.spec.ts", focusedTest);
  assert.deepEqual(
    focusedRes.blocking.map((b) => b.ruleId),
    [
      "no-focused-test",
      "no-focused-test",
      "no-focused-test",
      "no-focused-test",
      "no-focused-test",
      "no-focused-test",
    ],
  );
  assert.ok(focusedRes.blocking.every((b) => b.sourceRule === "testing.md"));
  assert.equal(
    evaluatePostEdit("src/helper.ts", 'export const x = () => describe.only("not a test file");')
      .blocking.length,
    0,
  );

  // 4. Tier 2: no-process-env-in-client, no-console-log-in-src, no-storage-auth-token, no-effect-missing-deps
  const clientWarningsSample = [
    'import React, { useEffect } from "react";',
    "export function SessionSync() {",
    "  const mode = process.env.NODE_ENV;",
    "  console.log(mode);",
    "  console.warn('allowed diagnostic');",
    '  localStorage.setItem("access_token", "tok");',
    '  window.sessionStorage.setItem("jwt", "tok");',
    '  localStorage.setItem("theme", "dark");',
    '  localStorage.setItem("design_tokens", "v1");',
    "  useEffect(() => {",
    "    document.title = mode;",
    "  });",
    "  React.useLayoutEffect(() => {",
    "    document.body.dataset.ready = '1';",
    "  });",
    "  return <div />;",
    "}",
  ].join("\n");
  const clientRes = evaluatePostEdit("src/features/auth/components/SessionSync.tsx", clientWarningsSample);
  assert.deepEqual(clientRes.blocking, []);
  assert.deepEqual(
    clientRes.warnings.map((w) => w.ruleId),
    [
      "no-process-env-in-client",
      "no-console-log-in-src",
      "no-storage-auth-token",
      "no-storage-auth-token",
      "no-effect-missing-deps",
      "no-effect-missing-deps",
    ],
  );

  // Non-src configs/scripts and test files are exempt from client-only process.env / console.log / storage checks
  const viteConfigSample = [
    "const port = Number(process.env.PORT ?? 5173);",
    "console.log('starting on', port);",
    "export default { server: { port } };",
  ].join("\n");
  assert.deepEqual(evaluatePostEdit("vite.config.ts", viteConfigSample).warnings, []);

  const testStorageSample = [
    'localStorage.setItem("access_token", "fixture");',
    "console.log(process.env.CI);",
  ].join("\n");
  assert.deepEqual(evaluatePostEdit("src/auth.test.ts", testStorageSample).warnings, []);

  // 5. Tier 2: no-react-router-dom-import
  const badRouter = [
    'import { BrowserRouter, Link } from "react-router-dom";',
    'import { Switch, useHistory } from "react-router";',
    "export const r = [BrowserRouter, Link, Switch, useHistory];",
  ].join("\n");
  const routerRes = evaluatePostEdit("src/app/router.tsx", badRouter);
  assert.deepEqual(routerRes.blocking, []);
  assert.deepEqual(
    routerRes.warnings.map((w) => w.ruleId),
    ["no-react-router-dom-import", "no-react-router-dom-import"],
  );
  assert.ok(routerRes.warnings.every((w) => w.sourceRule === "react-router.md"));

  const cleanRouter = [
    'import { createBrowserRouter, Link, useNavigate } from "react-router";',
    "export const r = [createBrowserRouter, Link, useNavigate];",
  ].join("\n");
  assert.deepEqual(evaluatePostEdit("src/app/router.tsx", cleanRouter).warnings, []);

  // 5b. Tier 2: no-hash-router & no-react-helmet (seo.md)
  const hashRouter = [
    'import { createHashRouter } from "react-router";',
    "export const router = createHashRouter([]);",
  ].join("\n");
  const hashRes = evaluatePostEdit("src/app/router.tsx", hashRouter);
  assert.deepEqual(hashRes.blocking, []);
  assert.deepEqual(hashRes.warnings.map((w) => w.ruleId), ["no-hash-router"]);
  assert.equal(hashRes.warnings[0].sourceRule, "seo.md");

  const legacyHashRouter = [
    'import { HashRouter } from "react-router-dom";',
    "export const r = HashRouter;",
  ].join("\n");
  assert.deepEqual(
    evaluatePostEdit("src/app/router.tsx", legacyHashRouter).warnings.map((w) => w.ruleId),
    ["no-react-router-dom-import", "no-hash-router"],
  );

  const helmetSample = [
    'import { Helmet } from "react-helmet-async";',
    "export function Page() {",
    "  return <Helmet><title>Home</title></Helmet>;",
    "}",
  ].join("\n");
  const helmetRes = evaluatePostEdit("src/pages/Home.tsx", helmetSample);
  assert.deepEqual(helmetRes.blocking, []);
  assert.deepEqual(helmetRes.warnings.map((w) => w.ruleId), ["no-react-helmet"]);
  assert.equal(helmetRes.warnings[0].sourceRule, "seo.md");

  const helmetTypeOnly = [
    'import type { HelmetProps } from "react-helmet-async";',
    "export type P = HelmetProps;",
  ].join("\n");
  assert.deepEqual(evaluatePostEdit("src/pages/types.ts", helmetTypeOnly).warnings, []);

  // 6. Tier 2: no-nested-component-def
  const nestedComp = [
    "export function ParentList({ items }: { items: string[] }) {",
    "  function RowItem({ label }: { label: string }) {",
    "    return <li>{label}</li>;",
    "  }",
    "  const EmptyState = () => <p>Empty</p>;",
    "  const FormatLabel = (s: string) => s.trim().toUpperCase();",
    "  const MAX_ITEMS = 50;",
    "  return (",
    "    <ul>",
    "      {items.length === 0 ? <EmptyState /> : items.slice(0, MAX_ITEMS).map((x) => <RowItem key={x} label={FormatLabel(x)} />)}",
    "    </ul>",
    "  );",
    "}",
  ].join("\n");
  const nestedRes = evaluatePostEdit("src/components/ParentList.tsx", nestedComp);
  assert.deepEqual(nestedRes.blocking, []);
  assert.deepEqual(
    nestedRes.warnings.map((w) => w.ruleId),
    ["no-nested-component-def", "no-nested-component-def"],
  );

  // 7. Tier 2: no-tailwind-v3-directives
  const badCss = [
    "@tailwind base;",
    "@tailwind components;",
    "@tailwind utilities;",
  ].join("\n");
  const cssRes = evaluatePostEdit("src/styles/index.css", badCss);
  assert.deepEqual(cssRes.blocking, []);
  assert.deepEqual(
    cssRes.warnings.map((w) => w.ruleId),
    ["no-tailwind-v3-directives", "no-tailwind-v3-directives", "no-tailwind-v3-directives"],
  );
  assert.ok(cssRes.warnings.every((w) => w.sourceRule === "tailwind-css.md"));

  const cleanCss = '@import "tailwindcss";\n@theme { --color-surface: #ffffff; }\n';
  assert.deepEqual(evaluatePostEdit("src/styles/index.css", cleanCss).warnings, []);

  // 8. Tier 2: no-outline-none-without-focus & no-positive-tabindex
  const badA11y = [
    "export function Controls() {",
    "  return (",
    "    <div>",
    '      <button type="button" className="outline-none bg-blue-600">Bad</button>',
    '      <button type="button" className="focus:outline-none text-sm">Also bad</button>',
    '      <button type="button" tabIndex={2} className="outline-none focus-visible:ring-2">Positive tab</button>',
    '      <button type="button" tabIndex={0} className="outline-none focus-visible:outline-2">Good</button>',
    '      <div tabIndex={-1} className="focus:outline-none focus:ring-2">Good programmatic</div>',
    "      {/* guardrail-ignore no-positive-tabindex: legacy kiosk hardware requirement */}",
    '      <input tabIndex={1} />',
    "    </div>",
    "  );",
    "}",
  ].join("\n");
  const a11yRes = evaluatePostEdit("src/components/Controls.tsx", badA11y);
  assert.deepEqual(a11yRes.blocking, []);
  assert.deepEqual(
    a11yRes.warnings.map((w) => w.ruleId),
    [
      "no-outline-none-without-focus",
      "no-outline-none-without-focus",
      "no-positive-tabindex",
    ],
  );
  assert.ok(a11yRes.warnings.every((w) => w.sourceRule === "accessibility.md"));
});

test("post-edit-guard CLI returns exit 2 on Tier 1 and exit 0 + JSON additionalContext on Tier 2", (t) => {
  const dir = makeTempDir(t, "organic-post-hook-");

  const blockFile = path.join(dir, "bad.ts");
  fs.writeFileSync(blockFile, "// @ts-ignore\nexport const x = 1;\n", "utf8");
  const blockRun = runHookCli(POST_HOOK_PATH, {
    tool_name: "Write",
    tool_input: { file_path: blockFile },
  });
  assert.equal(blockRun.status, 2);
  assert.match(blockRun.stderr, /no-ts-ignore/);
  // Each finding carries tag, rule id, source rule, file:line, problem, and fix on one line.
  assert.match(blockRun.stderr, /^- \[BLOCK\]\[no-ts-ignore \| typescript-javascript\.md\] \S*bad\.ts:1: .+ Fix: .+$/m);

  const warnFile = path.join(dir, "warn.ts");
  fs.writeFileSync(warnFile, "export const x: any = 1;\n", "utf8");
  const warnRun = runHookCli(POST_HOOK_PATH, {
    tool_name: "Edit",
    tool_input: { file_path: warnFile },
  });
  assert.equal(warnRun.status, 0);
  const parsed = JSON.parse(warnRun.stdout);
  assert.equal(parsed.hookSpecificOutput.hookEventName, "PostToolUse");
  assert.match(parsed.hookSpecificOutput.additionalContext, /no-explicit-any/);
  assert.match(
    parsed.hookSpecificOutput.additionalContext,
    /^- \[WARN\]\[no-explicit-any \| typescript-javascript\.md\] \S*warn\.ts:1: .+ Fix: .+$/m,
  );

  const cleanFile = path.join(dir, "clean.ts");
  fs.writeFileSync(cleanFile, "export const count: number = 42;\n", "utf8");
  const cleanRun = runHookCli(POST_HOOK_PATH, {
    tool_name: "Edit",
    tool_input: { file_path: cleanFile },
  });
  assert.equal(cleanRun.status, 0);
  assert.equal(cleanRun.stdout, "");
  assert.equal(cleanRun.stderr, "");
});

test("post-edit-guard output groups repeated findings, caps warnings with a +N more line, and shows project-relative paths", (t) => {
  const finding = (ruleId, line, message = `${ruleId} problem.`) => ({
    ruleId,
    sourceRule: "react-vite.md",
    line,
    message,
    remediation: `Fix ${ruleId}.`,
  });
  const root = path.join(os.tmpdir(), "organic-fmt-root");
  const file = path.join(root, "src", "features", "x", "Widget.tsx");
  const warnings = [
    finding("rule-b", 9),
    finding("rule-b", 15),
    ...Array.from({ length: MAX_WARNINGS_SHOWN + 2 }, (_, i) => finding(`rule-${i}`, 20 + i)),
  ];
  const out = formatFindings(file, [finding("rule-block", 3)], warnings, { projectRoot: root });
  const lines = out.split("\n");

  assert.equal(lines[0], "Guardrail BLOCK (fix required):");
  assert.equal(lines[1], "- [BLOCK][rule-block | react-vite.md] src/features/x/Widget.tsx:3: rule-block problem. Fix: Fix rule-block.");
  assert.equal(lines[2], "Guardrail warnings (review):");
  const shown = lines.filter((l) => l.startsWith("- [WARN]"));
  assert.equal(shown.length, MAX_WARNINGS_SHOWN);
  // Identical findings collapse into one entry listing every line.
  assert.equal(shown[0], "- [WARN][rule-b | react-vite.md] src/features/x/Widget.tsx:9,15: rule-b problem. Fix: Fix rule-b.");
  for (const l of shown) assert.match(l, /^- \[WARN\]\[[\w-]+ \| [\w-]+\.md\] src\/features\/x\/Widget\.tsx:[\d,]+: .+ Fix: .+$/);
  // Groups past the cap become rule-id:line refs on one summary line.
  assert.equal(lines.at(-1), `+3 more: rule-${MAX_WARNINGS_SHOWN - 1}:${20 + MAX_WARNINGS_SHOWN - 1}, rule-${MAX_WARNINGS_SHOWN}:${20 + MAX_WARNINGS_SHOWN}, rule-${MAX_WARNINGS_SHOWN + 1}:${20 + MAX_WARNINGS_SHOWN + 1}`);
  assert.equal(lines.length, 3 + MAX_WARNINGS_SHOWN + 1);

  // Outside the project root the path stays absolute; at or under the cap there is no summary line.
  const outside = formatFindings(file, [], [finding("rule-a", 1)], { projectRoot: path.join(os.tmpdir(), "elsewhere") });
  assert.ok(outside.includes(`${file.replace(/\\/g, "/")}:1:`));
  assert.doesNotMatch(outside, /^\+\d+ more/m);

  // CLI: a file with many Tier 2 findings still exits 0 and injects a capped list.
  const dir = makeTempDir(t, "organic-post-cap-");
  const widget = path.join(dir, "src", "features", "x", "Widget.tsx");
  fs.mkdirSync(path.dirname(widget), { recursive: true });
  fs.writeFileSync(
    widget,
    [
      "export function Widget({ items, count }: { items: any[]; count: number }) {",
      "  console.log(count);",
      "  return (",
      '    <div className="h-screen transition-all" onClick={() => {}}>',
      "      {count && <span>{count}</span>}",
      '      <img src="/x.png" />',
      "      <button onClick={() => {}}>Save</button>",
      '      <a href="/about">About</a>',
      "      {items.map((it, i) => <p key={i}>{it}</p>)}",
      '      <p className="z-[9999] w-[1200px]">Invoice total</p>',
      "    </div>",
      "  );",
      "}",
      "",
    ].join("\n"),
    "utf8",
  );
  const run = runHookCli(POST_HOOK_PATH, { tool_name: "Edit", tool_input: { file_path: widget } }, { CLAUDE_PROJECT_DIR: dir });
  assert.equal(run.status, 0);
  const ctx = JSON.parse(run.stdout).hookSpecificOutput.additionalContext;
  const ctxLines = ctx.split("\n");
  assert.equal(ctxLines[0], "Guardrail warnings (review):");
  assert.equal(ctxLines.filter((l) => l.startsWith("- [WARN]")).length, MAX_WARNINGS_SHOWN);
  assert.match(ctxLines.at(-1), /^\+\d+ more: [\w-]+:[\d,]+(?:, [\w-]+:[\d,]+)*$/);
  assert.match(ctx, /\] src\/features\/x\/Widget\.tsx:\d/);
  assert.ok(!ctx.includes(dir), "project-relative paths only");
});

// ============================================================================
// PostToolUse Auto-Detecting Static-Analysis (ESLint + TypeScript) Tests
// ============================================================================

test("post-edit-typecheck-lint filters file paths and skips cleanly when no tools are installed", (t) => {
  assert.equal(isAnalyzableFile("src/App.tsx"), true);
  assert.equal(isAnalyzableFile("src/utils/format.ts"), true);
  assert.equal(isAnalyzableFile("scripts/build.mjs"), true);

  assert.equal(isAnalyzableFile("README.md"), false);
  assert.equal(isAnalyzableFile("src/styles.css"), false);
  assert.equal(isAnalyzableFile("templates/eslint.config.mjs"), false);
  assert.equal(isAnalyzableFile(".claude/hooks/post-edit-guard.mjs"), false);
  assert.equal(isAnalyzableFile("dist/bundle.js"), false);

  const dir = makeTempDir(t, "organic-no-tools-");
  const filePath = path.join(dir, "src", "App.tsx");
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, "export const App = () => null;\n", "utf8");

  const evalResult = evaluateStaticAnalysis(filePath, { projectRoot: dir });
  assert.equal(evalResult.skipped, true);
  assert.deepEqual(evalResult.blocking, []);
  assert.deepEqual(evalResult.warnings, []);

  const cliRun = runHookCli(
    STATIC_HOOK_PATH,
    { tool_name: "Write", tool_input: { file_path: filePath } },
    { CLAUDE_PROJECT_DIR: dir },
  );
  assert.equal(cliRun.status, 0);
  assert.equal(cliRun.stdout, "");
  assert.equal(cliRun.stderr, "");
});

test("post-edit-typecheck-lint auto-detects local eslint/tsc in nested workspaces and enforces exit codes", (t) => {
  const repoDir = makeTempDir(t, "organic-static-");
  const appDir = path.join(repoDir, "apps", "web");
  const srcDir = path.join(appDir, "src");
  const eslintBinDir = path.join(repoDir, "node_modules", "eslint", "bin");
  const tscBinDir = path.join(repoDir, "node_modules", "typescript", "bin");

  fs.mkdirSync(srcDir, { recursive: true });
  fs.mkdirSync(eslintBinDir, { recursive: true });
  fs.mkdirSync(tscBinDir, { recursive: true });

  fs.writeFileSync(path.join(appDir, "eslint.config.mjs"), "export default [];\n", "utf8");
  fs.writeFileSync(path.join(appDir, "tsconfig.json"), '{"compilerOptions":{"strict":true}}\n', "utf8");

  const targetFile = path.join(srcDir, "Widget.tsx");
  fs.writeFileSync(targetFile, "export const Widget = () => <div />;\n", "utf8");

  // Mock eslint binary whose behavior is driven by MOCK_ESLINT_MODE env var
  const mockEslintScript = `
    const mode = process.env.MOCK_ESLINT_MODE || "pass";
    if (mode === "error") {
      console.log("src/Widget.tsx\\n  1:10  error  Unexpected any  @typescript-eslint/no-explicit-any");
      process.exit(1);
    }
    if (mode === "warn") {
      console.log("src/Widget.tsx\\n  1:10  warning  Fast refresh only works when exporting components  react-refresh/only-export-components");
      process.exit(0);
    }
    if (mode === "crash") {
      console.error("Oops! Something went wrong in eslint.config.mjs");
      process.exit(2);
    }
    process.exit(0);
  `;
  fs.writeFileSync(path.join(eslintBinDir, "eslint.js"), mockEslintScript, "utf8");

  // Mock tsc binary whose behavior is driven by MOCK_TSC_MODE env var
  const mockTscScript = `
    const mode = process.env.MOCK_TSC_MODE || "pass";
    if (mode === "error") {
      console.log("src/Widget.tsx(1,14): error TS2322: Type 'string' is not assignable to type 'number'.");
      process.exit(2);
    }
    process.exit(0);
  `;
  fs.writeFileSync(path.join(tscBinDir, "tsc"), mockTscScript, "utf8");

  // 1. Clean run -> exit 0, no output
  const cleanRun = runHookCli(
    STATIC_HOOK_PATH,
    { tool_name: "Edit", tool_input: { file_path: targetFile } },
    { CLAUDE_PROJECT_DIR: repoDir, MOCK_ESLINT_MODE: "pass", MOCK_TSC_MODE: "pass" },
  );
  assert.equal(cleanRun.status, 0);
  assert.equal(cleanRun.stdout, "");
  assert.equal(cleanRun.stderr, "");

  // 2. ESLint error -> exit 2 (hard block) with stderr
  const lintErrRun = runHookCli(
    STATIC_HOOK_PATH,
    { tool_name: "Edit", tool_input: { file_path: targetFile } },
    { CLAUDE_PROJECT_DIR: repoDir, MOCK_ESLINT_MODE: "error", MOCK_TSC_MODE: "pass" },
  );
  assert.equal(lintErrRun.status, 2);
  assert.match(lintErrRun.stderr, /\[eslint\]/);
  assert.match(lintErrRun.stderr, /no-explicit-any/);

  // 3. ESLint warning only -> exit 0 with structured JSON additionalContext
  const lintWarnRun = runHookCli(
    STATIC_HOOK_PATH,
    { tool_name: "Edit", tool_input: { file_path: targetFile } },
    { CLAUDE_PROJECT_DIR: repoDir, MOCK_ESLINT_MODE: "warn", MOCK_TSC_MODE: "pass" },
  );
  assert.equal(lintWarnRun.status, 0);
  const warnPayload = JSON.parse(lintWarnRun.stdout);
  assert.equal(warnPayload.hookSpecificOutput.hookEventName, "PostToolUse");
  assert.match(warnPayload.hookSpecificOutput.additionalContext, /react-refresh/);

  // 4. ESLint config crash (exit 2) -> fails open (exit 0) with warning context
  const lintCrashRun = runHookCli(
    STATIC_HOOK_PATH,
    { tool_name: "Edit", tool_input: { file_path: targetFile } },
    { CLAUDE_PROJECT_DIR: repoDir, MOCK_ESLINT_MODE: "crash", MOCK_TSC_MODE: "pass" },
  );
  assert.equal(lintCrashRun.status, 0);
  const crashPayload = JSON.parse(lintCrashRun.stdout);
  assert.match(crashPayload.hookSpecificOutput.additionalContext, /exited with code 2/);

  // 5. TypeScript error -> exit 2 (hard block) with stderr
  const tscErrRun = runHookCli(
    STATIC_HOOK_PATH,
    { tool_name: "Write", tool_input: { file_path: targetFile } },
    { CLAUDE_PROJECT_DIR: repoDir, MOCK_ESLINT_MODE: "pass", MOCK_TSC_MODE: "error" },
  );
  assert.equal(tscErrRun.status, 2);
  assert.match(tscErrRun.stderr, /\[tsc\]/);
  assert.match(tscErrRun.stderr, /TS2322/);

  // 6. Opt-out env vars skip cleanly
  const skippedRun = runHookCli(
    STATIC_HOOK_PATH,
    { tool_name: "Write", tool_input: { file_path: targetFile } },
    {
      CLAUDE_PROJECT_DIR: repoDir,
      MOCK_ESLINT_MODE: "error",
      MOCK_TSC_MODE: "error",
      GUARDRAIL_SKIP_LINT: "1",
      GUARDRAIL_SKIP_TYPECHECK: "1",
    },
  );
  assert.equal(skippedRun.status, 0);
  assert.equal(skippedRun.stderr, "");
});

test("starter templates have valid syntax and strict compiler baseline", () => {
  const eslintTemplate = path.join(REPO_ROOT, "templates", "eslint.config.mjs");
  const syntaxCheck = spawnSync(process.execPath, ["--check", eslintTemplate], {
    encoding: "utf8",
  });
  assert.equal(syntaxCheck.status, 0, `eslint.config.mjs syntax error: ${syntaxCheck.stderr}`);
  const eslintContent = fs.readFileSync(eslintTemplate, "utf8");
  assertDisableTypeCheckedRulesKept(eslintContent, "templates/eslint.config.mjs");
  assert.match(eslintContent, /\*\*\/\*\.\{js,jsx,ts,tsx\}/);
  assert.match(eslintContent, /\*\*\/src\/shared\/\*\*\/\*\.\{ts,tsx\}/);
  assert.match(eslintContent, /\*\*\/src\/shared\/lib\/\*\*\/\*\.\{ts,tsx\}/);
  assert.match(eslintContent, /\*\*\/src\/features\/\*\*\/\*\.\{ts,tsx\}/);
  assert.match(eslintContent, /\*\*\/src\/features\/\*\/api\/\*\*\/\*\.\{ts,tsx\}/);
  assert.match(eslintContent, /\*\*\/src\/features\/\*\/lib\/\*\*\/\*\.\{ts,tsx\}/);
  assert.match(eslintContent, /name:\s*"lodash"/);
  assert.match(eslintContent, /name:\s*"react-router-dom"/);
  assert.match(eslintContent, /"no-console":\s*\["warn"/);
  assert.match(eslintContent, /object:\s*"process"/);
  assert.match(eslintContent, /@eslint-react\/eslint-plugin/);
  assert.match(eslintContent, /eslint-plugin-testing-library/);

  const tsconfigTemplate = path.join(REPO_ROOT, "templates", "tsconfig.strict.json");
  const tsconfig = JSON.parse(fs.readFileSync(tsconfigTemplate, "utf8"));
  assert.equal(tsconfig.compilerOptions.strict, true);
  assert.equal(tsconfig.compilerOptions.noEmit, true);
  assert.equal(tsconfig.compilerOptions.verbatimModuleSyntax, true);
  assert.equal(tsconfig.compilerOptions.erasableSyntaxOnly, true);
  assert.equal(tsconfig.compilerOptions.noUncheckedIndexedAccess, true);
  assert.equal(tsconfig.compilerOptions.noImplicitReturns, true);
});

// ============================================================================
// Rule-Kit Validator Tests
// ============================================================================

test("validate-rules passes on the organic-dev-ai repository", () => {
  const result = validateRepository(REPO_ROOT);
  assert.equal(result.ok, true, `Unexpected validator errors:\n${result.errors.join("\n")}`);
  assert.ok(result.checkedRules.length >= 17);
  assert.ok(result.checkedRules.includes(".claude/rules/architecture.md"));
  assert.ok(result.checkedRules.includes(".claude/rules/accessibility.md"));
  assert.ok(result.checkedRules.includes(".claude/rules/auth.md"));
  assert.ok(result.checkedRules.includes(".claude/rules/error-handling.md"));
  assert.ok(result.checkedRules.includes(".claude/rules/performance.md"));
  assert.ok(result.checkedRules.includes(".claude/rules/react-hook-form.md"));
  assert.ok(result.checkedRules.includes(".claude/rules/react-router.md"));
  assert.ok(result.checkedRules.includes(".claude/rules/zod.md"));
  assert.ok(result.checkedRules.includes(".claude/rules/ui-ux.md"));
  assert.ok(result.checkedSkills.length >= 2);
  assert.ok(result.checkedSkills.includes(".claude/skills/scaffold-react-app/SKILL.md"));
  assert.ok(result.checkedSkills.includes(".claude/skills/add-feature/SKILL.md"));
  assert.ok(result.checkedAgents.length >= 4);
  assert.ok(result.checkedAgents.includes(".claude/agents/react-reviewer.md"));
  assert.ok(result.checkedAgents.includes(".claude/agents/security-a11y-auditor.md"));
  assert.ok(result.checkedAgents.includes(".claude/agents/ui-ux-reviewer.md"));
  assert.ok(result.checkedAgents.includes(".claude/agents/test-reviewer.md"));
  assert.ok(result.checkedHooks.length >= 4);
  assert.ok(result.checkedTemplates.length >= 2);
});

test("validate-rules catches globs:, unquoted paths, index drift, CLAUDE.md bloat, and missing hooks", (t) => {
  const dir = makeTempDir(t, "organic-validator-");
  fs.mkdirSync(path.join(dir, ".claude", "rules"), { recursive: true });
  fs.mkdirSync(path.join(dir, ".claude", "hooks"), { recursive: true });

  // CLAUDE.md > 149 lines and missing rule index entry
  const bloatedClaude = [
    "# Repo",
    "| `.claude/rules/core-workflow.md` | Always | Core |",
    ...Array.from({ length: 155 }, (_, i) => `line ${i}`),
  ].join("\n");
  fs.writeFileSync(path.join(dir, "CLAUDE.md"), bloatedClaude, "utf8");
  fs.writeFileSync(path.join(dir, "README.md"), "# README\ncore-workflow.md\n", "utf8");

  // Valid unscoped core-workflow.md
  fs.writeFileSync(
    path.join(dir, ".claude", "rules", "core-workflow.md"),
    ["# Core Workflow", ...Array.from({ length: 12 }, (_, i) => `- rule ${i}`)].join("\n"),
    "utf8",
  );

  // Broken scoped rule using `globs:` and unquoted entries
  fs.writeFileSync(
    path.join(dir, ".claude", "rules", "bad-rule.md"),
    [
      "---",
      "globs:",
      "  - **/*.ts",
      "paths:",
      "  - **/*.tsx",
      "---",
      "# Bad Rule",
      ...Array.from({ length: 8 }, (_, i) => `- item ${i}`),
    ].join("\n"),
    "utf8",
  );

  // settings.json pointing to non-existent hook script
  fs.writeFileSync(
    path.join(dir, ".claude", "settings.json"),
    JSON.stringify(
      {
        hooks: {
          PreToolUse: [
            {
              matcher: "Bash",
              hooks: [
                {
                  type: "command",
                  command: 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/missing-hook.mjs"',
                },
              ],
            },
          ],
        },
      },
      null,
      2,
    ),
    "utf8",
  );

  const result = validateRepository(dir);
  assert.equal(result.ok, false);
  const combined = result.errors.join("\n");
  assert.match(combined, /Exceeds 149-line limit/);
  assert.match(combined, /Invalid frontmatter key `globs:`/);
  assert.match(combined, /must be a double-quoted non-empty glob string/);
  assert.match(combined, /Guardrail Index is missing `\.claude\/rules\/bad-rule\.md`/);
  assert.match(combined, /Referenced hook script does not exist/);
});

test("validate-rules validates .claude/skills/*/SKILL.md metadata and index sync", (t) => {
  const dir = makeTempDir(t, "organic-skill-validator-");
  fs.mkdirSync(path.join(dir, ".claude", "rules"), { recursive: true });
  fs.mkdirSync(path.join(dir, ".claude", "hooks"), { recursive: true });
  fs.mkdirSync(path.join(dir, ".claude", "skills", "Bad_Skill"), { recursive: true });
  fs.mkdirSync(path.join(dir, ".claude", "skills", "missing-file"), { recursive: true });

  fs.writeFileSync(
    path.join(dir, "CLAUDE.md"),
    [
      "# Repo",
      "| `.claude/rules/core-workflow.md` | Always | Core |",
      "| `.claude/skills/ghost-skill/SKILL.md` | /ghost-skill | Missing |",
    ].join("\n"),
    "utf8",
  );
  fs.writeFileSync(path.join(dir, "README.md"), "# README\ncore-workflow.md\n", "utf8");
  fs.writeFileSync(
    path.join(dir, ".claude", "rules", "core-workflow.md"),
    ["# Core Workflow", ...Array.from({ length: 12 }, (_, i) => `- rule ${i}`)].join("\n"),
    "utf8",
  );
  fs.writeFileSync(path.join(dir, ".claude", "hooks", "ok.mjs"), "// hook\n", "utf8");
  fs.writeFileSync(
    path.join(dir, ".claude", "settings.json"),
    JSON.stringify(
      {
        hooks: {
          PreToolUse: [
            {
              matcher: "Bash",
              hooks: [{ type: "command", command: 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/ok.mjs"' }],
            },
          ],
        },
      },
      null,
      2,
    ),
    "utf8",
  );

  // Skill with mismatched name, missing description, unknown key, invalid boolean, missing script, and invalid directory name
  fs.writeFileSync(
    path.join(dir, ".claude", "skills", "Bad_Skill", "SKILL.md"),
    [
      "---",
      "name: wrong-name",
      "unknown-key: true",
      "disable-model-invocation: yes",
      "---",
      "# Bad Skill",
      "Run `node .claude/skills/Bad_Skill/scripts/missing.mjs`",
      ...Array.from({ length: 14 }, (_, i) => `- step ${i}`),
    ].join("\n"),
    "utf8",
  );

  const result = validateRepository(dir);
  assert.equal(result.ok, false);
  const combined = result.errors.join("\n");
  assert.match(combined, /Skill directory name must be lowercase kebab-case/);
  assert.match(combined, /Missing required `SKILL\.md` file/);
  assert.match(combined, /Unsupported skill frontmatter key `unknown-key:`/);
  assert.match(combined, /Skill `disable-model-invocation` must be `true` or `false`/);
  assert.match(combined, /Referenced skill script does not exist/);
  assert.match(combined, /must match parent directory name/);
  assert.match(combined, /Missing required non-empty `description:` field/);
  assert.match(combined, /Reusable Skills index is missing `\.claude\/skills\/Bad_Skill\/SKILL\.md`/);
  assert.match(combined, /Reusable Skills index references missing file `\.claude\/skills\/ghost-skill\/SKILL\.md`/);
  assert.match(combined, /README\.md — Repository layout\/guide does not list skill `Bad_Skill`/);
});

// ============================================================================
// Bundled Skill Generator Tests
// ============================================================================

test("scaffold-react-app script generates a guardrail-clean workspace (with and without router/motion)", (t) => {
  const baseDir = makeTempDir(t, "organic-scaffold-");
  const plainDir = path.join(baseDir, "demo-app");

  const plainRes = scaffoldReactApp({ targetDir: plainDir, kitRoot: REPO_ROOT });
  assert.equal(plainRes.appName, "demo-app");
  assert.equal(plainRes.copiedKit, true);
  assert.ok(fs.existsSync(path.join(plainDir, ".claude", "settings.json")));
  assert.ok(fs.existsSync(path.join(plainDir, ".claude", "agents", "react-reviewer.md")));
  assert.ok(fs.existsSync(path.join(plainDir, ".claude", "rules", "core-workflow.md")));
  assert.ok(fs.existsSync(path.join(plainDir, ".claude", "hooks", "pre-tool-guard.mjs")));
  assert.ok(fs.existsSync(path.join(plainDir, ".claude", "skills", "audit-diff", "SKILL.md")));
  assert.equal(fs.existsSync(path.join(plainDir, ".claude", "skills", "scaffold-react-app")), false);
  assert.equal(fs.existsSync(path.join(plainDir, ".claude", "skills", "adopt-kit")), false);
  const projectClaudeMd = fs.readFileSync(path.join(plainDir, "CLAUDE.md"), "utf8");
  assert.match(projectClaudeMd, /\/audit-diff/);
  assert.match(projectClaudeMd, /react-reviewer/);
  assert.ok(fs.existsSync(path.join(plainDir, "src", "features", "home", "components", "HomeView.tsx")));
  assert.equal(fs.existsSync(path.join(plainDir, "src", "app", "router.tsx")), false);

  const tsconfig = JSON.parse(fs.readFileSync(path.join(plainDir, "tsconfig.json"), "utf8"));
  assert.equal(tsconfig.compilerOptions.strict, true);
  assert.equal(tsconfig.compilerOptions.noEmit, true);
  assert.deepEqual(tsconfig.compilerOptions.paths, { "@/*": ["./src/*"] });

  const eslintContent = fs.readFileSync(path.join(plainDir, "eslint.config.mjs"), "utf8");
  assert.match(eslintContent, /import pluginQuery from "@tanstack\/eslint-plugin-query";/);
  assert.match(eslintContent, /^\s*\.\.\.pluginQuery\.configs\["flat\/recommended"\],/m);
  assertDisableTypeCheckedRulesKept(eslintContent, "generated eslint.config.mjs");

  // `tsc --noEmit` needs Vite client types (`import.meta.env`) and Node types (config files)
  assert.equal(
    fs.readFileSync(path.join(plainDir, "src", "vite-env.d.ts"), "utf8").trim(),
    '/// <reference types="vite/client" />',
  );
  const plainPkg = JSON.parse(fs.readFileSync(path.join(plainDir, "package.json"), "utf8"));
  assert.ok(plainPkg.devDependencies["@types/node"], "@types/node is required by vite/vitest/playwright configs");

  // Errors are reported once through the shared seam: React root callbacks, query/mutation caches, window
  const providers = fs.readFileSync(path.join(plainDir, "src", "app", "providers.tsx"), "utf8");
  assert.doesNotMatch(providers, /componentDidCatch\(_/);
  assert.match(providers, /new QueryCache\(\{\s*onError/);
  assert.match(providers, /retry: \(failureCount, error\) => failureCount < 3 && isRetryableError\(error\)/);
  const reportError = fs.readFileSync(path.join(plainDir, "src", "shared", "lib", "report-error.ts"), "utf8");
  assert.match(reportError, /console\.error\(/);
  const mainTsx = fs.readFileSync(path.join(plainDir, "src", "main.tsx"), "utf8");
  for (const needle of ["vite:preloadError", "unhandledrejection", "onCaughtError", "onUncaughtError"]) {
    assert.ok(mainTsx.includes(needle), `main.tsx must handle ${needle}`);
  }

  // http.ts implements the error-handling.md contract: typed ApiError, 204/empty bodies, timeouts, FormData
  const httpTs = fs.readFileSync(path.join(plainDir, "src", "shared", "api", "http.ts"), "utf8");
  assert.match(httpTs, /export class ApiError extends Error/);
  assert.match(httpTs, /AbortSignal\.any\(/);
  assert.match(httpTs, /AbortSignal\.timeout\(/);
  assert.match(httpTs, /body instanceof FormData/);
  assert.match(httpTs, /response\.text\(\)/);
  assert.doesNotMatch(httpTs, /failed with status/);

  // Test harness: MSW + vitest-axe wired in setup; ES2023 lib so `.toSorted()` (react-vite.md) typechecks
  assert.ok(plainPkg.devDependencies.msw, "scaffold must install msw");
  assert.ok(plainPkg.devDependencies["vitest-axe"], "scaffold must install vitest-axe");
  const setupTs = fs.readFileSync(path.join(plainDir, "tests", "setup.ts"), "utf8");
  assert.match(setupTs, /server\.listen\(\{ onUnhandledRequest: "error" \}\)/);
  assert.match(setupTs, /server\.resetHandlers\(\)/);
  assert.ok(fs.existsSync(path.join(plainDir, "tests", "msw", "handlers.ts")));
  assert.ok(tsconfig.compilerOptions.lib.includes("ES2023"));

  // Playwright covers the 320px floor, and dark mode overrides the same tokens
  const playwrightConfig = fs.readFileSync(path.join(plainDir, "playwright.config.ts"), "utf8");
  assert.match(playwrightConfig, /name: "mobile-320"/);
  assert.ok(fs.existsSync(path.join(plainDir, "e2e", "responsive.spec.ts")));
  assert.match(fs.readFileSync(path.join(plainDir, "index.html"), "utf8"), /<title>demo-app<\/title>/);

  // Fallback ESLint config (kit without templates/) must also disable type-aware rules for JS files
  const bareKit = makeTempDir(t, "organic-bare-kit-");
  const fallbackDir = path.join(baseDir, "fallback-app");
  scaffoldReactApp({ targetDir: fallbackDir, copyKit: false, kitRoot: bareKit });
  const fallbackEslint = fs.readFileSync(path.join(fallbackDir, "eslint.config.mjs"), "utf8");
  assert.match(fallbackEslint, /\.\.\.tseslint\.configs\.strictTypeChecked/);
  assertDisableTypeCheckedRulesKept(fallbackEslint, "fallback eslint.config.mjs");

  // Base UI ships as the default headless primitive library, wrapped in shared/ui
  assert.ok(plainPkg.dependencies["@base-ui/react"], "scaffold must install @base-ui/react");
  const dialogWrapper = fs.readFileSync(path.join(plainDir, "src", "shared", "ui", "Dialog.tsx"), "utf8");
  assert.match(dialogWrapper, /from "@base-ui\/react\/dialog"/);
  assert.match(dialogWrapper, /<BaseDialog\.Title\b/);
  assert.doesNotMatch(dialogWrapper, /data-\[state=/);
  const indexCss = fs.readFileSync(path.join(plainDir, "src", "styles", "index.css"), "utf8");
  assert.match(indexCss, /isolation:\s*isolate/);
  assert.match(indexCss, /color-scheme: light dark/);
  assert.match(indexCss, /@media \(prefers-color-scheme: dark\)/);

  // axe ships by default so the a11y rules' required E2E check is runnable out of the box
  assert.ok(plainPkg.devDependencies["@axe-core/playwright"], "scaffold must install @axe-core/playwright");
  const smokeSpec = fs.readFileSync(path.join(plainDir, "e2e", "smoke.spec.ts"), "utf8");
  assert.match(smokeSpec, /^import AxeBuilder from "@axe-core\/playwright";$/m);
  assert.match(smokeSpec, /\.withTags\(\[[^\]]*"wcag22aa"[^\]]*\]\)/);
  assert.match(smokeSpec, /expect\(results\.violations\)\.toEqual\(\[\]\)/);

  // motion is opt-in: absent without --with-motion
  assert.equal(plainPkg.dependencies.motion, undefined);
  assert.equal(fs.existsSync(path.join(plainDir, "src", "shared", "ui", "MotionProvider.tsx")), false);
  assert.doesNotMatch(providers, /MotionProvider/);
  assert.doesNotMatch(projectClaudeMd, /MotionProvider/);

  // Every generated file must pass post-edit-guard with zero blocking findings and zero warnings
  for (const relPath of plainRes.createdFiles) {
    const absPath = path.join(plainDir, relPath);
    const content = fs.readFileSync(absPath, "utf8");
    const check = evaluatePostEdit(absPath, content);
    assert.deepEqual(check.blocking, [], `Unexpected blocking findings in ${relPath}`);
    assert.deepEqual(check.warnings, [], `Unexpected warnings in ${relPath}`);
  }

  // Refuses to overwrite non-empty directory
  assert.throws(
    () => scaffoldReactApp({ targetDir: plainDir, kitRoot: REPO_ROOT }),
    /already exists and is not empty/,
  );

  // Router + motion variant
  const routerDir = path.join(baseDir, "routed-app");
  const routerRes = scaffoldReactApp({
    targetDir: routerDir,
    starterFeature: "dashboard",
    withRouter: true,
    withMotion: true,
    copyKit: false,
    kitRoot: REPO_ROOT,
  });
  assert.equal(routerRes.copiedKit, false);
  assert.ok(fs.existsSync(path.join(routerDir, "src", "app", "router.tsx")));
  assert.ok(
    fs.existsSync(path.join(routerDir, "src", "features", "dashboard", "components", "DashboardView.tsx")),
  );
  const routerPkg = JSON.parse(fs.readFileSync(path.join(routerDir, "package.json"), "utf8"));
  assert.ok(routerPkg.dependencies["react-router"]);
  assert.ok(routerPkg.dependencies.motion, "--with-motion must install motion");
  const motionProvider = fs.readFileSync(path.join(routerDir, "src", "shared", "ui", "MotionProvider.tsx"), "utf8");
  assert.match(motionProvider, /<MotionConfig reducedMotion="user">/);
  assert.match(motionProvider, /<LazyMotion features=\{loadMotionFeatures\} strict>/);
  assert.match(motionProvider, /import\("\.\/motion-features"\)/);
  assert.doesNotMatch(motionProvider, /framer-motion/);
  assert.match(
    fs.readFileSync(path.join(routerDir, "src", "shared", "ui", "motion-features.ts"), "utf8"),
    /^import \{ domMax \} from "motion\/react";$/m,
  );
  const routerProviders = fs.readFileSync(path.join(routerDir, "src", "app", "providers.tsx"), "utf8");
  assert.match(routerProviders, /^import \{ MotionProvider \} from "@\/shared\/ui\/MotionProvider";$/m);
  assert.match(routerProviders, /<MotionProvider>\{children\}<\/MotionProvider>/);
  assert.match(fs.readFileSync(path.join(routerDir, "CLAUDE.md"), "utf8"), /MotionProvider\.tsx/);
  const routerTable = fs.readFileSync(path.join(routerDir, "src", "app", "router.tsx"), "utf8");
  assert.match(routerTable, /ErrorBoundary: RouteErrorBoundary/);
  assert.match(routerTable, /path: "\*"/);
  const rootLayout = fs.readFileSync(path.join(routerDir, "src", "app", "RootLayout.tsx"), "utf8");
  assert.match(rootLayout, /<ScrollRestoration \/>/);
  assert.match(rootLayout, /href="#main"/);
  assert.match(fs.readFileSync(path.join(routerDir, "tests", "test-utils.tsx"), "utf8"), /createMemoryRouter/);
  // Routes render their own <title>, so index.html must not add a second one (seo.md)
  assert.doesNotMatch(fs.readFileSync(path.join(routerDir, "index.html"), "utf8"), /<title>/);
  for (const relPath of routerRes.createdFiles) {
    const absPath = path.join(routerDir, relPath);
    const check = evaluatePostEdit(absPath, fs.readFileSync(absPath, "utf8"));
    assert.deepEqual(check.blocking, [], `Unexpected blocking findings in routed ${relPath}`);
    assert.deepEqual(check.warnings, [], `Unexpected warnings in routed ${relPath}`);
  }
});

// ============================================================================
// adopt-kit Tests
// ============================================================================

/** Maps every file under `dir` (POSIX relative path) to its content; symlinks map to `symlink:<target>`. */
function snapshotDir(dir) {
  const out = {};
  const visit = (abs, rel) => {
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      const childAbs = path.join(abs, entry.name);
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) out[childRel] = `symlink:${fs.readlinkSync(childAbs)}`;
      else if (entry.isDirectory()) {
        out[`${childRel}/`] = "dir";
        visit(childAbs, childRel);
      } else out[childRel] = fs.readFileSync(childAbs, "utf8");
    }
  };
  visit(dir, "");
  return out;
}

/** Writes `files` (POSIX relative path -> content) under `root`. */
function writeFixture(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, ...rel.split("/"));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }
}

/** A brownfield repo with its own Claude config, other AI-tool docs, and personal files. */
function makeBrownfieldRepo(t) {
  const base = makeTempDir(t, "organic-adopt-");
  const target = path.join(base, "shop-app");
  writeFixture(target, {
    "package.json": JSON.stringify({
      name: "shop-app",
      scripts: { dev: "vite", build: "tsc -b && vite build" },
      dependencies: { react: "^19.0.0", zod: "^4.0.0", "@tanstack/react-query": "^5.0.0" },
      devDependencies: { tailwindcss: "^4.0.0" },
    }),
    "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
    ".gitignore": "node_modules",
    "CLAUDE.md": "# Shop\n\nUse the payments sandbox.\n",
    "CLAUDE.local.md": "personal notes\n",
    "AGENTS.md": "agent notes\n",
    ".cursorrules": "cursor rules\n",
    ".cursor/rules/style.mdc": "style\n",
    ".github/copilot-instructions.md": "copilot\n",
    ".github/workflows/ci.yml": "name: ci\n",
    ".claude/rules/team-conventions.md": "# Team conventions\n",
    ".claude/skills/team-deploy/SKILL.md": "# Deploy\n",
    ".claude/agents/team-reviewer.md": "# Reviewer\n",
    ".claude/hooks/team-hook.mjs": "// team hook\n",
    ".claude/settings.local.json": "{}\n",
    ".claude/license-exceptions.json": JSON.stringify({ "lgpl-lib@1.0.0": "Approved by counsel" }),
    ".claude/settings.json": JSON.stringify({
      model: "opus",
      env: { FOO: "1" },
      permissions: { allow: ["Bash(pnpm test)"], deny: ["Read(**/.env)"] },
      hooks: { Stop: [{ hooks: [{ type: "command", command: "node .claude/hooks/team-hook.mjs" }] }] },
    }),
    "src/main.ts": "export const answer = 42;\n",
  });
  return { base, target, backup: path.join(base, "backup") };
}

test("adopt-kit dry run plans the replacement and writes nothing", (t) => {
  const { target, backup } = makeBrownfieldRepo(t);
  const before = snapshotDir(target);

  const result = adoptKit({ targetDir: target, backupDir: backup, kitRoot: REPO_ROOT });
  assert.deepEqual(snapshotDir(target), before);
  assert.equal(fs.existsSync(backup), false);
  assert.equal(result.apply, false);
  assert.equal(result.backupDir, path.resolve(backup));
  for (const rel of [".claude/rules/team-conventions.md", ".claude/skills/team-deploy/SKILL.md", "AGENTS.md", "CLAUDE.md"]) {
    assert.ok(result.customDeletes.includes(rel), `expected ${rel} flagged as not from the kit`);
  }
  assert.deepEqual(
    result.pruned.map((p) => p.rule).sort(),
    ["base-ui.md", "i18n.md", "react-hook-form.md", "react-router.md", "zustand.md"],
  );
  const report = formatAdoptReport(result);
  assert.match(report, /^\[DELETE\] \.claude\/agents\/team-reviewer\.md: not from the kit$/m);
  assert.match(report, /^\[PRUNE\] \.claude\/rules\/zustand\.md: no zustand dependency$/m);
  assert.match(report, /^\[SKIP\] \.claude\/hooks\/team-hook\.mjs: kept: not a kit hook$/m);
  assert.match(report, /Nothing was changed\. Re-run with --apply/);
});

test("adopt-kit apply backs up, replaces Claude and AI-tool docs, merges settings, and is idempotent", (t) => {
  const { target, backup } = makeBrownfieldRepo(t);
  const before = snapshotDir(target);

  const result = adoptKit({ targetDir: target, apply: true, backupDir: backup, kitRoot: REPO_ROOT });
  assert.equal(result.exitCode, 0);

  // Every deleted or overwritten file is in the backup, byte for byte.
  for (const rel of [
    ".claude/rules/team-conventions.md",
    ".claude/skills/team-deploy/SKILL.md",
    ".claude/agents/team-reviewer.md",
    "CLAUDE.md",
    "AGENTS.md",
    ".cursorrules",
    ".cursor/rules/style.mdc",
    ".github/copilot-instructions.md",
    ".claude/settings.json",
    ".gitignore",
  ]) {
    assert.equal(fs.readFileSync(path.join(backup, ...rel.split("/")), "utf8"), before[rel], `backup of ${rel}`);
  }

  const after = snapshotDir(target);
  for (const gone of [
    ".claude/rules/team-conventions.md",
    ".claude/skills/team-deploy/SKILL.md",
    ".claude/agents/team-reviewer.md",
    "AGENTS.md",
    ".cursorrules",
    ".cursor/",
    ".github/copilot-instructions.md",
    ".claude/rules/zustand.md",
    ".claude/skills/adopt-kit/",
    ".claude/skills/scaffold-react-app/",
  ]) {
    assert.equal(gone in after, false, `${gone} should be gone`);
  }
  // Personal files, unrelated .github content, and target-only hooks survive.
  assert.equal(after["CLAUDE.local.md"], before["CLAUDE.local.md"]);
  assert.equal(after[".claude/settings.local.json"], before[".claude/settings.local.json"]);
  assert.equal(after[".claude/license-exceptions.json"], before[".claude/license-exceptions.json"]);
  assert.equal(after[".github/workflows/ci.yml"], before[".github/workflows/ci.yml"]);
  assert.equal(after[".claude/hooks/team-hook.mjs"], before[".claude/hooks/team-hook.mjs"]);
  // Kit files are installed, minus pruned rules.
  for (const rel of [".claude/rules/core-workflow.md", ".claude/rules/zod.md", ".claude/agents/react-reviewer.md", ".claude/skills/audit-diff/scripts/static-scan.mjs", ".claude/hooks/checks/tokenizer.mjs"]) {
    assert.equal(after[rel], fs.readFileSync(path.join(REPO_ROOT, ...rel.split("/")), "utf8"), `kit file ${rel}`);
  }

  const claudeMd = after["CLAUDE.md"];
  assert.match(claudeMd, /^# shop-app$/m);
  assert.doesNotMatch(claudeMd, /zustand\.md|adopt-kit|scaffold-react-app|Maintaining This Repository|Starter configs/);
  assert.match(claudeMd, /`\.claude\/rules\/zod\.md`/);
  assert.match(claudeMd, /## Project Commands\n\nPackage manager: `pnpm`\.\n\n- `pnpm run dev` runs `vite`\n- `pnpm run build` runs `tsc -b && vite build`\n$/);
  assert.ok(claudeMd.split("\n").length < 150);

  const settings = JSON.parse(after[".claude/settings.json"]);
  const kitSettings = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, ".claude", "settings.json"), "utf8"));
  assert.equal(settings.model, "opus");
  assert.deepEqual(settings.env, { FOO: "1" });
  assert.deepEqual(settings.permissions.allow, ["Bash(pnpm test)"]);
  assert.deepEqual(settings.permissions.deny, kitSettings.permissions.deny);
  const stopCommands = settings.hooks.Stop.flatMap((g) => g.hooks.map((h) => h.command));
  assert.equal(stopCommands[0], "node .claude/hooks/team-hook.mjs");
  assert.ok(stopCommands.some((c) => c.includes("stop-verify.mjs")));
  for (const event of Object.keys(kitSettings.hooks)) assert.ok(Array.isArray(settings.hooks[event]), event);

  assert.equal(after[".gitignore"], "node_modules\nCLAUDE.local.md\n.claude/settings.local.json\n");

  // A second run changes nothing it merged and duplicates nothing.
  const second = adoptKit({ targetDir: target, apply: true, backupDir: path.join(path.dirname(backup), "backup-2"), kitRoot: REPO_ROOT });
  assert.equal(second.exitCode, 0);
  const again = snapshotDir(target);
  assert.deepEqual(again, after);
  assert.deepEqual(second.customDeletes, ["CLAUDE.md"]);
  assert.ok(second.actions.some((a) => a.tag === "SKIP" && a.path === ".claude/settings.json"));
  assert.ok(second.actions.some((a) => a.tag === "SKIP" && a.path === ".gitignore"));
});

test("adopt-kit --no-prune keeps every rule and --smoke runs the installed hooks", (t) => {
  const { target, backup } = makeBrownfieldRepo(t);
  const result = adoptKit({ targetDir: target, apply: true, prune: false, smoke: true, backupDir: backup, kitRoot: REPO_ROOT });
  assert.deepEqual(result.pruned, []);
  assert.ok(fs.existsSync(path.join(target, ".claude", "rules", "zustand.md")));
  assert.deepEqual(
    result.smoke.map((s) => [s.name, s.status]),
    [["session-context", "ok"], ["pre-tool-guard", "ok"], ["post-edit-guard", "ok"]],
  );
  assert.equal(result.exitCode, 0);
  assert.match(formatAdoptReport(result), /^\[SMOKE\] pre-tool-guard: OK /m);
});

test("adopt-kit refuses unsafe targets before changing anything", (t) => {
  const { base, target, backup } = makeBrownfieldRepo(t);
  const before = snapshotDir(target);
  const refuse = (options, pattern) => {
    assert.throws(() => adoptKit({ apply: true, backupDir: backup, kitRoot: REPO_ROOT, ...options }), pattern);
    assert.deepEqual(snapshotDir(target), before);
    assert.equal(fs.existsSync(backup), false);
  };

  refuse({ targetDir: path.join(base, "missing") }, /does not exist/);
  // Overlap checks use throwaway fake kits, so a broken check could never touch this repository.
  const fakeKit = path.join(base, "fake-kit");
  writeFixture(fakeKit, { ".claude/settings.json": "{}", "CLAUDE.md": "# Kit\n", "package.json": "{}" });
  const fakeKitBefore = snapshotDir(fakeKit);
  for (const kitTarget of [fakeKit, path.join(fakeKit, ".claude")]) {
    assert.throws(
      () => adoptKit({ targetDir: kitTarget, apply: true, backupDir: backup, kitRoot: fakeKit }),
      /is the kit itself or overlaps it/,
    );
  }
  assert.deepEqual(snapshotDir(fakeKit), fakeKitBefore);
  // A kit nested inside the target is refused too.
  writeFixture(target, { "vendor/kit/.claude/settings.json": "{}", "vendor/kit/CLAUDE.md": "# Kit\n" });
  const withKit = snapshotDir(target);
  assert.throws(
    () => adoptKit({ targetDir: target, apply: true, backupDir: backup, kitRoot: path.join(target, "vendor", "kit") }),
    /is the kit itself or overlaps it/,
  );
  assert.deepEqual(snapshotDir(target), withKit);
  fs.rmSync(path.join(target, "vendor"), { recursive: true });

  refuse({ targetDir: target, backupDir: path.join(target, "backup") }, /Backup directory .* is inside the target/);
  assert.throws(() => adoptKit({ targetDir: target, smoke: true, kitRoot: REPO_ROOT }), /requires `apply`/);

  const noPkg = path.join(base, "no-pkg");
  fs.mkdirSync(noPkg);
  assert.throws(() => adoptKit({ targetDir: noPkg, apply: true, backupDir: backup, kitRoot: REPO_ROOT }), /has no package\.json/);

  fs.writeFileSync(path.join(target, ".claude", "settings.json"), "{ not json", "utf8");
  const broken = snapshotDir(target);
  assert.throws(
    () => adoptKit({ targetDir: target, apply: true, backupDir: backup, kitRoot: REPO_ROOT }),
    /Target \.claude\/settings\.json is not valid JSON/,
  );
  assert.deepEqual(snapshotDir(target), broken);
  assert.equal(fs.existsSync(backup), false);

  // A symlinked .claude/ would make every write land outside the repository.
  const linked = path.join(base, "linked-app");
  const shared = path.join(base, "shared-claude");
  writeFixture(linked, { "package.json": "{}" });
  writeFixture(shared, { "rules/x.md": "# x\n" });
  try {
    fs.symlinkSync(shared, path.join(linked, ".claude"), process.platform === "win32" ? "junction" : "dir");
  } catch {
    t.diagnostic("symlink creation unavailable; skipping the symlinked .claude/ refusal");
    return;
  }
  assert.throws(() => adoptKit({ targetDir: linked, apply: true, backupDir: backup, kitRoot: REPO_ROOT }), /`\.claude` is a symlink/);
  assert.equal(fs.readFileSync(path.join(shared, "rules", "x.md"), "utf8"), "# x\n");
});

test("adopt-kit settings merge, gitignore merge, and CLI parsing", () => {
  const kit = {
    permissions: { deny: ["Read(**/.env)", "Edit(**/yarn.lock)"] },
    hooks: { Stop: [{ hooks: [{ type: "command", command: "node kit-stop.mjs" }] }] },
  };
  const merged = mergeSettings({ permissions: { deny: ["Read(**/.env)"], ask: ["Bash(git push)"] } }, kit);
  assert.deepEqual(merged.permissions, { deny: ["Read(**/.env)", "Edit(**/yarn.lock)"], ask: ["Bash(git push)"] });
  assert.deepEqual(mergeSettings(merged, kit), merged);
  assert.throws(() => mergeSettings([], kit), /must contain a JSON object/);
  assert.throws(() => mergeSettings({ hooks: { Stop: {} } }, kit), /`hooks\.Stop` must be an array/);
  assert.throws(() => mergeSettings({ permissions: { deny: "x" } }, kit), /`permissions\.deny` must be an array/);

  assert.deepEqual(mergeGitignore(null), { content: "CLAUDE.local.md\n.claude/settings.local.json\n", added: ["CLAUDE.local.md", ".claude/settings.local.json"] });
  assert.deepEqual(mergeGitignore("/CLAUDE.local.md\r\n.claude/settings.local.json\r\n").added, []);

  assert.deepEqual(parseAdoptArgs(["../app", "--apply", "--smoke", "--no-prune", "--backup", "bk"]), {
    targetDir: "../app",
    apply: true,
    backupDir: "bk",
    prune: false,
    smoke: true,
  });
  assert.throws(() => parseAdoptArgs([]), /Usage/);
  assert.throws(() => parseAdoptArgs(["app", "--smoke"]), /requires `--apply`/);
  assert.throws(() => parseAdoptArgs(["app", "--backup"]), /requires a directory/);
  assert.throws(() => parseAdoptArgs(["app", "--force"]), /Unknown option/);
});

test("add-feature create-slice script generates guardrail-clean vertical slices and rejects collisions", (t) => {
  const dir = makeTempDir(t, "organic-slice-");

  // Dry run writes nothing
  const dry = createFeatureSlice({
    featureName: "user-profile",
    rootDir: dir,
    dryRun: true,
  });
  assert.equal(dry.pascalName, "UserProfile");
  assert.equal(dry.createdFiles.length, 6);
  assert.equal(fs.existsSync(path.join(dir, "src")), false);

  // Full slice with optional hooks & lib
  const res = createFeatureSlice({
    featureName: "user-profile",
    rootDir: dir,
    withHooks: true,
    withLib: true,
  });
  assert.equal(res.createdFiles.length, 8);
  // 4-state view with user-safe error copy, MSW-based tests, and a locale-aware sort helper
  const view = fs.readFileSync(path.join(dir, "src", "features", "user-profile", "components", "UserProfileView.tsx"), "utf8");
  assert.doesNotMatch(view, /error\.message/);
  assert.match(view, /aria-busy="true"/);
  assert.match(view, /Add the first one/);
  const sliceTest = fs.readFileSync(path.join(dir, "src", "features", "user-profile", "UserProfileView.test.tsx"), "utf8");
  assert.match(sliceTest, /from "msw"/);
  assert.doesNotMatch(sliceTest, /vi\.spyOn\(globalThis, "fetch"\)/);
  assert.equal((sliceTest.match(/^\s*it\(/gm) ?? []).length, 5);
  assert.match(fs.readFileSync(path.join(dir, "src", "features", "user-profile", "lib", "user-profile.helpers.ts"), "utf8"), /Intl\.Collator\(locale/);
  for (const relPath of res.createdFiles) {
    const absPath = path.join(dir, relPath);
    assert.ok(fs.existsSync(absPath), `Expected generated file ${relPath}`);
    const check = evaluatePostEdit(absPath, fs.readFileSync(absPath, "utf8"));
    assert.deepEqual(check.blocking, [], `Unexpected blocking findings in ${relPath}`);
    assert.deepEqual(check.warnings, [], `Unexpected warnings in ${relPath}`);
  }

  // Rejects existing slice and invalid names
  assert.throws(
    () => createFeatureSlice({ featureName: "user-profile", rootDir: dir }),
    /already exists/,
  );
  assert.throws(
    () => createFeatureSlice({ featureName: "UserProfile", rootDir: dir }),
    /expected lowercase kebab-case/,
  );
});

test("bundled skill generator scripts themselves pass post-edit-guard cleanly", () => {
  const scripts = [
    path.join(REPO_ROOT, ".claude", "skills", "scaffold-react-app", "scripts", "scaffold.mjs"),
    path.join(REPO_ROOT, ".claude", "skills", "add-feature", "scripts", "create-slice.mjs"),
    path.join(REPO_ROOT, ".claude", "skills", "align-codebase", "scripts", "inventory.mjs"),
  ];
  for (const scriptPath of scripts) {
    const check = evaluatePostEdit(scriptPath, fs.readFileSync(scriptPath, "utf8"));
    assert.deepEqual(check.blocking, [], `Blocking finding in ${scriptPath}`);
    assert.deepEqual(check.warnings, [], `Warning in ${scriptPath}`);
  }
});

// ============================================================================
// Hardened PreToolUse, Extended React Checks, Mid-Refactor TSC, Stop & Agent Tests
// ============================================================================

test("pre-tool-guard blocks Grep on .env, --no-verify, lockfile writes, publish, env dumps, and destructive deletes", () => {
  // Grep on real .env blocked; Grep on .env.example allowed
  assert.equal(evaluatePreTool({ tool_name: "Grep", tool_input: { path: ".env.local", pattern: "KEY" } }).blocked, true);
  assert.equal(evaluatePreTool({ tool_name: "Grep", tool_input: { glob: "**/.env", pattern: "SECRET" } }).blocked, true);
  assert.equal(evaluatePreTool({ tool_name: "Grep", tool_input: { path: ".env.example", pattern: "VITE_" } }).blocked, false);

  // Lockfile writes blocked; reading lockfile allowed
  assert.equal(isLockfilePath("package-lock.json"), true);
  assert.equal(isLockfilePath("apps/web/pnpm-lock.yaml"), true);
  assert.equal(isLockfilePath("yarn.lock"), true);
  assert.equal(evaluatePreTool({ tool_name: "Edit", tool_input: { file_path: "package-lock.json" } }).blocked, true);
  assert.equal(evaluatePreTool({ tool_name: "Write", tool_input: { file_path: "pnpm-lock.yaml" } }).blocked, true);
  assert.equal(evaluatePreTool({ tool_name: "Read", tool_input: { file_path: "package-lock.json" } }).blocked, false);

  // git --no-verify blocked
  assert.equal(evaluatePreTool({ tool_name: "Bash", tool_input: { command: 'git commit --no-verify -m "wip"' } }).blocked, true);
  assert.equal(evaluatePreTool({ tool_name: "Bash", tool_input: { command: 'git commit -nm "wip"' } }).blocked, true);
  assert.equal(evaluatePreTool({ tool_name: "Bash", tool_input: { command: "git push --no-verify origin main" } }).blocked, true);
  assert.equal(evaluatePreTool({ tool_name: "Bash", tool_input: { command: "git push -n origin main" } }).blocked, false);

  // Expanded env access & full env dump blocked
  const blockedShell = [
    "grep API_KEY .env",
    "sed -n '1,5p' .env.production",
    "Select-String -Path .env.local -Pattern SECRET",
    "wc -l < .env",
    "printenv",
    "env",
    "Get-ChildItem Env:",
    "npm publish",
    "pnpm publish --access public",
    "rm -rf .",
    "rm -rf src",
    "Remove-Item -Recurse -Force src",
  ];
  for (const command of blockedShell) {
    assert.equal(
      evaluatePreTool({ tool_name: "Bash", tool_input: { command } }).blocked,
      true,
      `Expected Bash command to be blocked: ${command}`,
    );
  }

  // Safe variants allowed
  const allowedShell = [
    "npm publish --dry-run",
    "rm -rf dist",
    "grep VITE_ .env.example",
    "env NODE_ENV=test node --test",
  ];
  for (const command of allowedShell) {
    assert.equal(
      evaluatePreTool({ tool_name: "Bash", tool_input: { command } }).blocked,
      false,
      `Expected Bash command to be allowed: ${command}`,
    );
  }
});

test("post-edit-guard enforces extended React 19, TanStack v5, Router v8, A11y, Zod v4, effect-cleanup, and package.json checks", () => {
  // 1. TanStack Query: new QueryClient() in component & removed v4 callbacks/keepPreviousData
  const badQueryCode = [
    'import { QueryClient, useQuery, useMutation } from "@tanstack/react-query";',
    "export function Dashboard() {",
    "  const client = new QueryClient();",
    "  const q = useQuery({",
    '    queryKey: ["items"],',
    "    queryFn: fetchItems,",
    "    onSuccess: (data) => console.warn(data),",
    "    keepPreviousData: true,",
    "  });",
    "  const m = useMutation({ mutationFn: saveItem, onSuccess: () => {} });",
    "  return <div>{client ? q.status : m.status}</div>;",
    "}",
  ].join("\n");
  const badQueryRes = evaluatePostEdit("src/Dashboard.tsx", badQueryCode);
  assert.deepEqual(
    badQueryRes.blocking.map((f) => f.ruleId).sort(),
    [
      "no-query-client-in-component",
      "no-tanstack-v4-query-callbacks",
      "no-tanstack-v4-query-callbacks",
    ],
  );

  // Valid lazy useState(() => new QueryClient()) & module-scope QueryClient allowed
  const validQueryCode = [
    'import { useState } from "react";',
    'import { QueryClient, keepPreviousData, useQuery } from "@tanstack/react-query";',
    "export const sharedClient = new QueryClient();",
    "export function AppProviders({ children }: Props) {",
    "  const [client] = useState(() => new QueryClient());",
    '  const q = useQuery({ queryKey: ["items"], queryFn: fetchItems, placeholderData: keepPreviousData });',
    "  return <div>{client ? q.status : children}</div>;",
    "}",
  ].join("\n");
  const validQueryRes = evaluatePostEdit("src/AppProviders.tsx", validQueryCode);
  assert.equal(validQueryRes.blocking.length, 0);
  assert.equal(validQueryRes.warnings.length, 0);

  // 2. React 19 deprecated APIs, leaked && render, unstable context value, missing button type, internal anchor, uncleaned effect
  const badReact19 = [
    'import { forwardRef, useEffect } from "react";',
    "export const FancyInput = forwardRef<HTMLInputElement>(function FancyInput(props, ref) {",
    "  useEffect(() => {",
    "    if (!ref) return;",
    '    window.addEventListener("resize", () => { return; });',
    "  }, [ref]);",
    "  return (",
    "    <AuthContext value={{ user: props.user }}>",
    "      {items.length && <ul>{items.map((item, idx) => <li key={idx}>{item.name}</li>)}</ul>}",
    "      <button onClick={props.onSave}>Save</button>",
    '      <a href="/settings">Settings</a>',
    "    </AuthContext>",
    "  );",
    "});",
    "FancyInput.defaultProps = { user: null };",
    "export function redirectHome() {",
    '  window.location.href = "/home";',
    "}",
  ].join("\n");
  const badReactRes = evaluatePostEdit("src/FancyInput.tsx", badReact19);
  assert.deepEqual(
    badReactRes.blocking.map((f) => f.ruleId),
    ["no-react-19-deprecated-apis"],
  );
  assert.deepEqual(
    badReactRes.warnings.map((f) => f.ruleId).sort(),
    [
      "no-array-index-key",
      "no-internal-anchor-nav",
      "no-internal-anchor-nav",
      "no-leaked-conditional-render",
      "no-missing-button-type",
      "no-react-19-deprecated-apis",
      "no-uncleaned-effect-resource",
      "no-unstable-context-value",
    ],
  );

  // Clean modern React 19 patterns produce zero blocks and zero warnings
  const cleanReact19 = [
    'import { useEffect, useMemo } from "react";',
    'import { Link } from "react-router";',
    "export function CleanPanel({ user, items, onSave, ...buttonProps }: Props) {",
    "  const ctxValue = useMemo(() => ({ user }), [user]);",
    "  useEffect(() => {",
    '    const onResize = () => {};',
    '    window.addEventListener("resize", onResize);',
    '    return () => window.removeEventListener("resize", onResize);',
    "  }, []);",
    "  return (",
    "    <AuthContext value={ctxValue}>",
    "      {items.length > 0 && <ul>{items.map((item) => <li key={item.id}>{item.name}</li>)}</ul>}",
    "      {!items.length && <p>Empty</p>}",
    '      <button type="button" onClick={onSave}>Save</button>',
    "      <button {...buttonProps}>Forwarded</button>",
    '      <Link to="/settings">Settings</Link>',
    '      <a href="/exports/report.pdf" download>Download</a>',
    '      <a href="https://example.com" target="_blank" rel="noopener noreferrer">Docs</a>',
    "    </AuthContext>",
    "  );",
    "}",
  ].join("\n");
  const cleanReactRes = evaluatePostEdit("src/CleanPanel.tsx", cleanReact19);
  assert.equal(cleanReactRes.blocking.length, 0);
  assert.equal(cleanReactRes.warnings.length, 0);

  // 3. Zod v4 removed error APIs & z.coerce.number()
  const badZodErrors = [
    'import { z } from "zod";',
    "const ageSchema = z.coerce.number();",
    "const result = ageSchema.safeParse(raw);",
    "if (!result.success) {",
    "  const list = result.error.errors;",
    "  const flat = result.error.flatten();",
    "  return { list, flat };",
    "}",
  ].join("\n");
  const badZodRes = evaluatePostEdit("src/age.schema.ts", badZodErrors);
  assert.deepEqual(
    badZodRes.blocking.map((f) => f.ruleId),
    ["no-zod-v4-removed-errors"],
  );
  assert.deepEqual(
    badZodRes.warnings.map((f) => f.ruleId),
    ["no-zod-v4-removed-errors", "no-zod-v4-removed-errors"],
  );

  // 4. package.json legacy & incompatible dependency checks
  const badPkgJson = JSON.stringify(
    {
      name: "demo-app",
      dependencies: {
        "react-router-dom": "^7.6.0",
        moment: "^2.30.1",
        lodash: "^4.17.21",
        "@hookform/resolvers": "^3.9.0",
        zod: "^4.0.0",
        "framer-motion": "^12.0.0",
      },
    },
    null,
    2,
  );
  const pkgRes = evaluatePostEdit("package.json", badPkgJson);
  assert.equal(pkgRes.blocking.length, 0);
  assert.equal(pkgRes.warnings.length, 5);
  // v6 apps legitimately depend on react-router-dom (follow the installed major)
  const v6PkgRes = evaluatePostEdit("package.json", JSON.stringify({ dependencies: { "react-router-dom": "^6.28.0" } }, null, 2));
  assert.deepEqual(v6PkgRes.warnings, []);
  assert.ok(pkgRes.warnings.every((w) => w.ruleId === "no-legacy-package-in-pkg-json"));

  const cleanPkgJson = JSON.stringify(
    {
      name: "demo-app",
      dependencies: {
        "react-router": "^7.5.0",
        "@hookform/resolvers": "^5.0.1",
        zod: "^4.0.0",
      },
    },
    null,
    2,
  );
  const cleanPkgRes = evaluatePostEdit("package.json", cleanPkgJson);
  assert.equal(cleanPkgRes.blocking.length, 0);
  assert.equal(cleanPkgRes.warnings.length, 0);
});

test("post-edit-typecheck-lint caps ESLint warnings, drops the problem tally, and shows project-relative paths", (t) => {
  const repoDir = makeTempDir(t, "organic-lint-cap-");
  const srcDir = path.join(repoDir, "src");
  const eslintBinDir = path.join(repoDir, "node_modules", "eslint", "bin");
  fs.mkdirSync(srcDir, { recursive: true });
  fs.mkdirSync(eslintBinDir, { recursive: true });
  fs.writeFileSync(path.join(repoDir, "eslint.config.mjs"), "export default [];\n", "utf8");
  const targetFile = path.join(srcDir, "Widget.tsx");
  fs.writeFileSync(targetFile, "export const Widget = () => <div />;\n", "utf8");
  const stylish = [
    targetFile,
    ...Array.from({ length: 14 }, (_, i) => `  ${i + 1}:1  warning  Problem ${i + 1}  demo/rule-${i + 1}`),
    "",
    "✖ 14 problems (0 errors, 14 warnings)",
  ].join("\n");
  fs.writeFileSync(path.join(eslintBinDir, "eslint.js"), `console.log(${JSON.stringify(stylish)}); process.exit(0);\n`, "utf8");

  const run = runHookCli(
    STATIC_HOOK_PATH,
    { tool_name: "Edit", tool_input: { file_path: targetFile } },
    { CLAUDE_PROJECT_DIR: repoDir, GUARDRAIL_SKIP_TYPECHECK: "1" },
  );
  assert.equal(run.status, 0);
  const ctx = JSON.parse(run.stdout).hookSpecificOutput.additionalContext;
  const lines = ctx.split("\n");
  assert.equal(lines[0], "Static analysis warnings: src/Widget.tsx");
  assert.equal(lines[1], "[eslint]");
  assert.equal(lines[2].replace(/\\/g, "/"), "src/Widget.tsx"); // ESLint prints native separators
  // 10 diagnostic lines shown (file header + 9 warnings), the remaining 5 summarized.
  assert.equal(lines.filter((l) => /demo\/rule-\d+$/.test(l)).length, 9);
  assert.equal(lines.at(-1), "+5 more lines");
  assert.doesNotMatch(ctx, /problems \(/);
});

test("post-edit-typecheck-lint partitions edited-file vs cross-file tsc errors mid-refactor", (t) => {
  const repoDir = makeTempDir(t, "organic-tsc-part-");
  const srcDir = path.join(repoDir, "src");
  const tscBinDir = path.join(repoDir, "node_modules", "typescript", "bin");
  fs.mkdirSync(srcDir, { recursive: true });
  fs.mkdirSync(tscBinDir, { recursive: true });
  fs.writeFileSync(path.join(repoDir, "tsconfig.json"), '{"compilerOptions":{"strict":true}}\n', "utf8");

  const editedFile = path.join(srcDir, "types.ts");
  fs.writeFileSync(editedFile, "export interface User { id: string }\n", "utf8");

  const mockTsc = `
    console.log("src/Consumer.tsx(12,5): error TS2339: Property 'name' does not exist on type 'User'.");
    process.exit(2);
  `;
  fs.writeFileSync(path.join(tscBinDir, "tsc"), mockTsc, "utf8");

  const part = partitionTscDiagnostics(
    "src/Consumer.tsx(12,5): error TS2339: Property 'name' does not exist on type 'User'.",
    editedFile,
    repoDir,
  );
  assert.equal(part.editedFileLines.length, 0);
  assert.equal(part.otherFileLines.length, 1);

  // Mid-refactor edit where only another file fails tsc -> non-blocking exit 0 + warning context
  const cliRun = runHookCli(
    STATIC_HOOK_PATH,
    { tool_name: "Edit", tool_input: { file_path: editedFile } },
    { CLAUDE_PROJECT_DIR: repoDir, GUARDRAIL_SKIP_LINT: "1" },
  );
  assert.equal(cliRun.status, 0);
  const payload = JSON.parse(cliRun.stdout);
  assert.equal(payload.hookSpecificOutput.hookEventName, "PostToolUse");
  assert.match(payload.hookSpecificOutput.additionalContext, /^Static analysis warnings: src\/types\.ts\n\[tsc\]\n/);
  assert.match(payload.hookSpecificOutput.additionalContext, /src\/Consumer\.tsx\(12,5\): error TS2339/);
});

test("stop-verify blocks leftover Tier 1 issues and cross-file tsc errors while respecting stop_hook_active", (t) => {
  const repoDir = makeTempDir(t, "organic-stop-");
  const srcDir = path.join(repoDir, "src");
  const tscBinDir = path.join(repoDir, "node_modules", "typescript", "bin");
  fs.mkdirSync(srcDir, { recursive: true });
  fs.mkdirSync(tscBinDir, { recursive: true });
  fs.writeFileSync(path.join(repoDir, "tsconfig.json"), '{"compilerOptions":{"strict":true}}\n', "utf8");

  const badTestFile = path.join(srcDir, "App.test.tsx");
  fs.writeFileSync(badTestFile, 'test.only("focused", () => {});\n', "utf8");

  const mockTsc = `
    if (process.env.MOCK_STOP_TSC === "fail") {
      console.log("src/Consumer.tsx(8,3): error TS2322: Type 'string' is not assignable to type 'number'.");
      process.exit(2);
    }
    process.exit(0);
  `;
  fs.writeFileSync(path.join(tscBinDir, "tsc"), mockTsc, "utf8");

  // 1. Leftover Tier 1 blocking violation -> blocked
  const tier1Res = evaluateStopVerification(repoDir, {
    changedFiles: [badTestFile],
    env: { ...process.env, MOCK_STOP_TSC: "pass" },
  });
  assert.equal(tier1Res.blocked, true);
  assert.ok(tier1Res.issues.some((i) => i.includes("no-focused-test")));

  // 2. Clean file with cross-file tsc failure -> blocked
  const cleanTsFile = path.join(srcDir, "types.ts");
  fs.writeFileSync(cleanTsFile, "export type Id = string;\n", "utf8");
  const tscFailRes = evaluateStopVerification(repoDir, {
    changedFiles: [cleanTsFile],
    env: { ...process.env, MOCK_STOP_TSC: "fail" },
  });
  assert.equal(tscFailRes.blocked, true);
  assert.ok(tscFailRes.issues.some((i) => i.includes("TS2322")));

  // 3. Clean file + passing tsc -> allowed
  const passRes = evaluateStopVerification(repoDir, {
    changedFiles: [cleanTsFile],
    env: { ...process.env, MOCK_STOP_TSC: "pass" },
  });
  assert.equal(passRes.blocked, false);

  // 4. GUARDRAIL_SKIP_STOP=1 skips cleanly
  const skipRes = evaluateStopVerification(repoDir, {
    changedFiles: [badTestFile],
    env: { ...process.env, GUARDRAIL_SKIP_STOP: "1" },
  });
  assert.equal(skipRes.skipped, true);
  assert.equal(skipRes.blocked, false);

  // 5. CLI honors stop_hook_active: true to prevent Stop loops
  const loopSafeRun = runHookCli(
    STOP_HOOK_PATH,
    { hook_event_name: "Stop", stop_hook_active: true, cwd: repoDir },
    { CLAUDE_PROJECT_DIR: repoDir },
  );
  assert.equal(loopSafeRun.status, 0);
});

test("audit-diff static-scan reports hook findings for worktree, staged, and base-branch diffs", (t) => {
  const dir = makeTempDir(t, "organic-static-scan-");
  const git = (...args) => {
    const run = spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], {
      cwd: dir,
      encoding: "utf8",
    });
    assert.equal(run.status, 0, run.stderr);
    return run.stdout;
  };
  const write = (rel, content) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content, "utf8");
  };
  const clean = "export function Good() {\n  return <p>Hi</p>;\n}\n";
  const unsafe = "export function Bad({ html }: { html: string }) {\n  return <div dangerouslySetInnerHTML={{ __html: html }} />;\n}\n";

  git("init", "-q", "-b", "main");
  write("src/features/a/components/Good.tsx", clean);
  write("src/features/a/components/Old.tsx", clean);
  git("add", "-A");
  git("commit", "-q", "-m", "base");

  // Args: targets, options, and refs that could be parsed as git options are rejected
  assert.deepEqual(parseScanArgs([]).target, { kind: "worktree" });
  assert.deepEqual(parseScanArgs(["--staged"]).target, { kind: "staged" });
  assert.deepEqual(parseScanArgs(["main", "--json"]).target, { kind: "base", ref: "main" });
  assert.throws(() => parseScanArgs(["--output=/tmp/x"]), /Unknown option/);
  assert.throws(() => parseScanArgs(["main..evil"]), /Invalid base branch/);
  assert.throws(() => parseScanArgs(["main", "dev"]), /Only one base branch/);

  // Worktree: untracked unsafe file is scanned; deleted file is excluded
  write("src/features/a/components/Bad.tsx", unsafe);
  fs.rmSync(path.join(dir, "src/features/a/components/Old.tsx"));
  const worktreeFiles = listDiffFiles(dir, { kind: "worktree" }).map((p) => path.basename(p));
  assert.deepEqual(worktreeFiles, ["Bad.tsx"]);
  const worktree = scanFiles(dir, listDiffFiles(dir, { kind: "worktree" }));
  assert.equal(worktree.blockingCount, 1);
  assert.equal(worktree.results[0].path, "src/features/a/components/Bad.tsx");
  assert.match(formatScanReport(worktree), /\[BLOCK\]\[no-unsafe-dom-sink \| [a-z-]+\.md\] src\/features\/a\/components\/Bad\.tsx:2:/);

  // Staged: nothing staged yet, then only the staged file
  assert.deepEqual(listDiffFiles(dir, { kind: "staged" }), []);
  git("add", "src/features/a/components/Bad.tsx");
  assert.deepEqual(
    listDiffFiles(dir, { kind: "staged" }).map((p) => path.basename(p)),
    ["Bad.tsx"],
  );

  // Base branch: committed changes on a topic branch relative to main
  git("checkout", "-q", "-b", "topic");
  git("add", "-A");
  git("commit", "-q", "-m", "topic");
  const base = scanFiles(dir, listDiffFiles(dir, { kind: "base", ref: "main" }));
  assert.equal(base.scannedFiles, 1);
  assert.equal(base.blockingCount, 1);

  // CLI: exit 1 on blocking findings, 0 when clean, 2 on bad args
  const scriptPath = path.join(REPO_ROOT, ".claude", "skills", "audit-diff", "scripts", "static-scan.mjs");
  const cli = (...args) => spawnSync(process.execPath, [scriptPath, "--root", dir, ...args], { encoding: "utf8" });
  const blocked = cli("main", "--json");
  assert.equal(blocked.status, 1, blocked.stderr);
  assert.equal(JSON.parse(blocked.stdout).blockingCount, 1);
  write("src/features/a/components/Bad.tsx", clean);
  const passed = cli();
  assert.equal(passed.status, 0, passed.stderr);
  assert.match(passed.stdout, /1 file\(s\) scanned, 0 blocking/);
  assert.equal(cli("--nope").status, 2);
});

test("align-codebase inventory scans the whole repo past 200 files, scopes by --path, groups findings, and sets exit codes", (t) => {
  const dir = makeTempDir(t, "organic-inventory-");
  const git = (...args) => {
    const run = spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], {
      cwd: dir,
      encoding: "utf8",
    });
    assert.equal(run.status, 0, run.stderr);
  };
  const write = (rel, content) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content, "utf8");
  };
  const clean = "export function Good() {\n  return <p>Hi</p>;\n}\n";
  const unsafe = "export function Bad({ html }: { html: string }) {\n  return <div dangerouslySetInnerHTML={{ __html: html }} />;\n}\n";

  // Args: repeatable --path, --json, --root; positionals and options without values are rejected
  assert.deepEqual(parseInventoryArgs([]).paths, []);
  const parsed = parseInventoryArgs(["--path", "src/a", "--json", "--path", "src/b.ts", "--root", dir]);
  assert.deepEqual(parsed, { rootDir: path.resolve(dir), paths: ["src/a", "src/b.ts"], json: true });
  assert.throws(() => parseInventoryArgs(["--nope"]), /Unknown option/);
  assert.throws(() => parseInventoryArgs(["src"]), /Unexpected argument/);
  assert.throws(() => parseInventoryArgs(["--path"]), /requires a path/);
  assert.throws(() => parseInventoryArgs(["--path", "--json"]), /requires a path/);

  // 205 clean files sort before the one Tier 1 file, so a 200-file cap would miss it
  git("init", "-q", "-b", "main");
  for (let i = 0; i < 205; i += 1) {
    write(`src/features/a/components/C${String(i).padStart(3, "0")}.tsx`, clean);
  }
  write("src/features/z/components/Bad.tsx", unsafe);
  write("src/shared/lib/parse.ts", "export function parse(input: any) {\n  return input;\n}\n");
  write("README.md", "# Demo\n");
  // Ignored and kit-owned files stay out of the inventory
  write(".gitignore", "ignored/\n");
  write("ignored/Bad.tsx", unsafe);
  write(".claude/skills/demo/scripts/Bad.tsx", unsafe);
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  // Untracked files that are not ignored are scanned (new files created by a batch)
  write("src/features/z/components/New.tsx", clean);

  // Windows runners hand out an 8.3 short temp path (RUNNER~1); listed files use the long real path
  const realDir = fs.realpathSync.native(dir);
  const files = listTrackedFiles(dir).map((p) => path.relative(realDir, p).replace(/\\/g, "/"));
  assert.equal(files.length, 210);
  assert.ok(files.includes("src/features/z/components/New.tsx"));
  assert.ok(!files.some((f) => f.startsWith("ignored/") || f.startsWith(".claude/")));

  const inventory = buildInventory(dir, listTrackedFiles(dir));
  // `.gitignore` is listed but has no checks, so it is not counted as scanned
  assert.equal(inventory.scannedFiles, 209);
  assert.deepEqual(inventory.skipped, []);
  assert.equal(inventory.tier1Count, 1);
  assert.equal(inventory.tier2Count, 1);
  assert.equal(inventory.filesWithFindings, 2);
  assert.deepEqual(
    inventory.byRule.map((r) => [r.tier, r.ruleId, r.count]),
    [[1, "no-unsafe-dom-sink", 1], [2, "no-explicit-any", 1]],
  );
  assert.deepEqual(inventory.byRule[0].files, [{ path: "src/features/z/components/Bad.tsx", lines: [2] }]);
  assert.equal(inventory.byRule[1].sourceRule, "typescript-javascript.md");
  assert.deepEqual(inventory.byFolder, [
    { folder: "src/features", tier1: 1, tier2: 0, files: 1 },
    { folder: "src/shared", tier1: 0, tier2: 1, files: 1 },
  ]);

  const report = formatInventoryReport(inventory);
  assert.match(report, /^Guardrail inventory: 209 file\(s\) scanned, 2 with findings: 1 Tier 1, 1 Tier 2\./);
  assert.match(report, /\[T1\]\[no-unsafe-dom-sink \| [a-z-]+\.md\] 1 finding\(s\) in 1 file\(s\)/);
  assert.match(report, /\n {4}src\/features\/z\/components\/Bad\.tsx:2\n/);
  assert.match(report, /\[T2\]\[no-explicit-any \| typescript-javascript\.md\][^\n]*\n {4}Problem: [^\n]+\n {4}Fix: /);
  assert.match(report, /By folder:\n {2}src\/features: 1 Tier 1, 0 Tier 2 in 1 file\(s\)\n {2}src\/shared: 0 Tier 1, 1 Tier 2/);
  assert.ok(report.indexOf("[T1]") < report.indexOf("[T2]"));

  // --path: a folder, a file, several scopes, native separators; missing and outside paths are errors
  const scoped = (...paths) => listTrackedFiles(dir, paths).map((p) => path.relative(realDir, p).replace(/\\/g, "/"));
  assert.deepEqual(scoped("src/shared"), ["src/shared/lib/parse.ts"]);
  assert.deepEqual(scoped(path.join("src", "features", "z")), ["src/features/z/components/Bad.tsx", "src/features/z/components/New.tsx"]);
  assert.deepEqual(scoped("src/shared/lib/parse.ts", "README.md").sort(), ["README.md", "src/shared/lib/parse.ts"]);
  assert.throws(() => listTrackedFiles(dir, ["src/missing"]), /does not exist/);
  assert.throws(() => listTrackedFiles(path.join(dir, "src"), [".."]), /is outside/);
  assert.equal(buildInventory(dir, listTrackedFiles(dir, ["src/shared"]), ["src/shared"]).tier1Count, 0);

  // CLI: exit 1 with Tier 1 findings, 0 without, 2 on usage and git errors
  const scriptPath = path.join(REPO_ROOT, ".claude", "skills", "align-codebase", "scripts", "inventory.mjs");
  const cli = (root, ...args) => spawnSync(process.execPath, [scriptPath, "--root", root, ...args], { encoding: "utf8" });
  const blocked = cli(dir, "--json");
  assert.equal(blocked.status, 1, blocked.stderr);
  const json = JSON.parse(blocked.stdout);
  assert.deepEqual(
    Object.keys(json),
    ["root", "paths", "scannedFiles", "filesWithFindings", "tier1Count", "tier2Count", "byRule", "byFolder", "skipped", "results"],
  );
  assert.equal(json.scannedFiles, 209);
  assert.deepEqual(Object.keys(json.byRule[0]), ["ruleId", "tier", "sourceRule", "count", "message", "remediation", "files"]);
  const passed = cli(dir, "--path", "src/shared");
  assert.equal(passed.status, 0, passed.stderr);
  assert.match(passed.stdout, /^Guardrail inventory: 1 file\(s\) scanned, 1 with findings: 0 Tier 1, 1 Tier 2\.\nScope: src\/shared\n/);
  assert.equal(cli(dir, "--nope").status, 2);
  assert.equal(cli(dir, "--path", "src/missing").status, 2);
  const notRepo = cli(makeTempDir(t, "organic-inventory-nogit-"));
  assert.equal(notRepo.status, 2);
  assert.match(notRepo.stderr, /git rev-parse failed/);
});

test("post-edit-guard warns on fixed pixel widths, fixed multi-column grids, and missing viewport meta", () => {
  const layout = [
    "export function Layout() {",
    "  return (",
    '    <div className="w-[1200px] p-4">',
    '      <aside className="md:w-[400px] w-full" />',
    '      <section className="min-w-[800px]" />',
    '      <div className="w-[480px] max-w-full" />',
    '      <div className="overflow-x-auto">',
    '        <table className="min-w-[900px]" />',
    "      </div>",
    '      <p className="w-[320px] max-w-[1200px]" />',
    '      <ul className="grid grid-cols-4 gap-4" />',
    '      <ul className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4" />',
    '      <ul className="grid grid-cols-3 lg:grid-cols-6" />',
    '      <ul className="grid grid-cols-2" />',
    "      {/* guardrail-ignore no-unresponsive-grid-cols: seven-day calendar week */}",
    '      <ol className="grid grid-cols-7" />',
    "      <ul",
    "        className={cn(",
    '          "grid grid-cols-3 gap-2",',
    '          "lg:grid-cols-6",',
    "        )}",
    "      />",
    // Desktop-first overrides below a breakpoint are responsive...
    '      <div className="w-[800px] max-md:w-full" />',
    // ...but a fixed width that only applies on narrow screens is the overflow itself.
    '      <div className="max-md:w-[800px]" />',
    '      <ul className="grid grid-cols-3 max-sm:grid-cols-1" />',
    // A sibling's `max-w-*` on the same line does not cap this element; its own does.
    '      <p className="max-w-prose">a</p><div className="w-[900px]">b</div>',
    '      <p className="w-[200px]">a</p><div className="w-[900px] max-w-full">b</div>',
    // A responsive variant earlier in the same multi-line class list counts...
    "      <ul",
    "        className={cn(",
    '          "md:grid-cols-6",',
    '          "grid grid-cols-3",',
    "        )}",
    "      />",
    // ...but one on the previous sibling element does not.
    '      <ol className="md:grid-cols-6" />',
    "      <ul",
    '        className="grid grid-cols-5"',
    "      />",
    // A `max-w-*` later in the element's own multi-line class list caps it...
    "      <div",
    "        className={cn(",
    '          "w-[480px]",',
    '          "max-w-full",',
    "        )}",
    "      />",
    // ...while a single-line tag still needs its own cap.
    '      <div className="w-[640px]" />',
    "    </div>",
    "  );",
    "}",
  ].join("\n");
  const res = evaluatePostEdit("src/shared/ui/Layout.tsx", layout);
  assert.deepEqual(res.blocking, []);
  const widths = res.warnings.filter((w) => w.ruleId === "no-fixed-pixel-width");
  assert.deepEqual(widths.map((w) => w.line), [3, 5, 24, 26, 44]);
  assert.ok(widths.every((w) => w.sourceRule === "tailwind-css.md"));
  assert.match(widths[2].message, /`max-md:w-\[800px\]` applies on narrow screens/);
  const grids = res.warnings.filter((w) => w.ruleId === "no-unresponsive-grid-cols");
  assert.deepEqual(grids.map((w) => w.line), [11, 36]);

  // Test files are exempt
  const testRes = evaluatePostEdit("src/shared/ui/Layout.test.tsx", layout);
  assert.equal(testRes.warnings.filter((w) => w.ruleId === "no-fixed-pixel-width").length, 0);

  // index.html without a viewport meta warns on <head>; commented-out meta does not count
  const htmlMissing = [
    "<!doctype html>",
    '<html lang="en">',
    "  <head>",
    '    <!-- <meta name="viewport" content="width=device-width"> -->',
    "    <title>App</title>",
    "  </head>",
    "</html>",
  ].join("\n");
  const missing = evaluatePostEdit("index.html", htmlMissing).warnings.filter((w) => w.ruleId === "no-missing-viewport-meta");
  assert.deepEqual(missing.map((w) => [w.line, w.sourceRule]), [[3, "ui-ux.md"]]);

  const htmlOk = htmlMissing.replace("<!-- <meta", "<meta").replace("> -->", ">");
  assert.equal(evaluatePostEdit("index.html", htmlOk).warnings.filter((w) => w.ruleId === "no-missing-viewport-meta").length, 0);
  const ignored = htmlMissing.replace(
    "  <head>",
    "  <!-- guardrail-ignore no-missing-viewport-meta: embedded widget iframe document -->\n  <head>",
  );
  assert.equal(evaluatePostEdit("index.html", ignored).warnings.filter((w) => w.ruleId === "no-missing-viewport-meta").length, 0);
  // Partial HTML fragments and other HTML files are not checked
  assert.equal(evaluatePostEdit("public/partial.html", htmlMissing).warnings.filter((w) => w.ruleId === "no-missing-viewport-meta").length, 0);

  const withMeta = (meta) => htmlMissing.replace('    <!-- <meta name="viewport" content="width=device-width"> -->', meta);
  const htmlRule = (html, ruleId, file = "index.html") =>
    evaluatePostEdit(file, html).warnings.filter((w) => w.ruleId === ruleId).map((w) => [w.line, w.sourceRule]);
  // Only a whole `name="viewport"` attribute counts as the viewport meta
  assert.deepEqual(htmlRule(withMeta('    <meta data-name="viewport" content="width=device-width">'), "no-missing-viewport-meta"), [[3, "ui-ux.md"]]);
  assert.deepEqual(htmlRule(withMeta('    <meta name="viewport-fit" content="width=device-width">'), "no-missing-viewport-meta"), [[3, "ui-ux.md"]]);
  assert.deepEqual(htmlRule(withMeta("    <meta name=viewport content=width=device-width>"), "no-missing-viewport-meta"), []);
  assert.deepEqual(
    htmlRule(withMeta('    <META\n      CONTENT="initial-scale=1, WIDTH=device-width"\n      NAME="VIEWPORT">'), "no-missing-viewport-meta"),
    [],
  );
  // A viewport meta without `width=device-width` warns on the meta line
  const fixedWidth = htmlRule(withMeta('    <meta name="viewport" content="width=1024">'), "no-missing-viewport-meta");
  assert.deepEqual(fixedWidth, [[4, "ui-ux.md"]]);
  assert.match(
    evaluatePostEdit("index.html", withMeta('    <meta name="viewport" content="width=1024">')).warnings.find((w) => w.ruleId === "no-missing-viewport-meta").message,
    /does not set `width=device-width`/,
  );

  // Zoom blocking (axe meta-viewport thresholds) warns in any HTML document
  const zoom = (content, file) => htmlRule(withMeta(`    <meta name="viewport" content="${content}">`), "no-zoom-disabled-viewport", file);
  assert.deepEqual(zoom("width=device-width, initial-scale=1, user-scalable=no"), [[4, "accessibility.md"]]);
  assert.deepEqual(zoom("width=device-width, user-scalable=0"), [[4, "accessibility.md"]]);
  assert.deepEqual(zoom("width=device-width, maximum-scale=1"), [[4, "accessibility.md"]]);
  assert.deepEqual(zoom("width=device-width, maximum-scale=1.5", "public/embed.html"), [[4, "accessibility.md"]]);
  assert.deepEqual(zoom("width=device-width, maximum-scale=2"), []);
  assert.deepEqual(zoom("width=device-width, initial-scale=1, user-scalable=yes"), []);
  const zoomIgnored = withMeta(
    '    <!-- guardrail-ignore no-zoom-disabled-viewport: kiosk display without touch -->\n    <meta name="viewport" content="width=device-width, user-scalable=no">',
  );
  assert.deepEqual(htmlRule(zoomIgnored, "no-zoom-disabled-viewport"), []);
});

test("post-edit-guard warns on transition-all, unguarded looping animation, and hover layout shift", () => {
  const ui = [
    "export function Card() {",
    "  return (",
    "    <div>",
    '      <div className="transition-all duration-200" />',
    '      <div className="transition-colors motion-reduce:transition-none" />',
    '      <span className="animate-bounce" />',
    '      <span className="motion-safe:animate-bounce" />',
    '      <span className="animate-ping motion-reduce:animate-none" />',
    '      <svg className="size-4 animate-spin" />',
    '      <div className="animate-pulse rounded bg-muted" />',
    '      <div className="data-[state=open]:animate-in data-[state=closed]:animate-out" />',
    '      <div className="animate-[wiggle_1s_ease-in-out_infinite]" />',
    '      <a className="hover:font-bold" />',
    '      <a className="border-2 border-transparent hover:border-accent" />',
    '      <a className="hover:border-2" />',
    '      <a className="group-hover:px-4" />',
    '      <a className="hover:text-lg" />',
    '      <a className="hover:text-foreground hover:bg-surface hover:shadow-md hover:scale-105" />',
    '      <a className="p-2 hover:underline md:hover:border-b-2" />',
    "      <div",
    '        className={cn(',
    '          "animate-bounce",',
    '          "motion-reduce:animate-none",',
    "        )}",
    "      />",
    "    </div>",
    "  );",
    "}",
  ].join("\n");
  const res = evaluatePostEdit("src/shared/ui/Card.tsx", ui);
  assert.deepEqual(res.blocking, []);
  const rule = (id) => res.warnings.filter((w) => w.ruleId === id);
  assert.deepEqual(rule("no-transition-all").map((w) => w.line), [4]);
  assert.deepEqual(rule("no-unguarded-animation").map((w) => w.line), [6, 9, 12]);
  assert.match(rule("no-unguarded-animation")[1].remediation, /motion-safe:animate-spin/);
  assert.match(rule("no-unguarded-animation")[0].remediation, /motion-safe:animate-bounce/);
  assert.deepEqual(rule("no-hover-layout-shift").map((w) => w.line), [13, 15, 16, 17, 19]);
  assert.ok(
    [...rule("no-transition-all"), ...rule("no-unguarded-animation"), ...rule("no-hover-layout-shift")].every(
      (w) => w.sourceRule === "motion-interaction.md",
    ),
  );

  // Test files are exempt
  const testRes = evaluatePostEdit("src/shared/ui/Card.test.tsx", ui);
  assert.equal(
    testRes.warnings.filter((w) => /^no-(?:transition-all|unguarded-animation|hover-layout-shift)$/.test(w.ruleId)).length,
    0,
  );

  // CSS: `transition: all` and `@apply transition-all` warn; named properties and `allow-discrete` do not
  const css = [
    ".a { transition: all 200ms ease; }",
    ".b { transition-property: all; }",
    ".c { @apply transition-all duration-200; }",
    ".d { transition: opacity 200ms, transform 200ms; }",
    ".e { transition-behavior: allow-discrete; }",
  ].join("\n");
  const cssHits = evaluatePostEdit("src/index.css", css).warnings.filter((w) => w.ruleId === "no-transition-all");
  assert.deepEqual(cssHits.map((w) => [w.line, w.sourceRule]), [
    [1, "motion-interaction.md"],
    [2, "motion-interaction.md"],
    [3, "motion-interaction.md"],
  ]);
});

test("post-edit-guard warns on unguarded scroll motion, unguarded 3D hover, and ad-hoc or animated glass blur", () => {
  const ui = [
    "export function Showcase() {",
    "  return (",
    "    <div>",
    '      <main className="scroll-smooth" />',
    '      <main className="motion-safe:scroll-smooth" />',
    '      <main className="scroll-smooth motion-reduce:scroll-auto" />',
    '      <div className="[animation-timeline:view()] animate-reveal" />',
    '      <div className="motion-safe:[animation-timeline:view()] motion-safe:animate-reveal" />',
    '      <div className="transition-transform hover:rotate-y-12" />',
    '      <div className="group-hover/card:-rotate-x-6" />',
    '      <div className="motion-safe:pointer-fine:hover:rotate-y-180" />',
    '      <div className="pointer-fine:hover:rotate-y-180 motion-reduce:transform-none" />',
    '      <div className="rotate-y-180 perspective-distant transform-3d backface-hidden" />',
    '      <div className="glass backdrop-blur-[18px]" />',
    '      <div className="[backdrop-filter:blur(8px)_saturate(1.5)]" />',
    '      <div className="backdrop-blur-md backdrop-blur-(--glass-blur)" />',
    '      <div className="transition-[backdrop-filter,opacity] duration-200" />',
    '      <div className="transition-[opacity,transform]" />',
    "    </div>",
    "  );",
    "}",
  ].join("\n");
  const res = evaluatePostEdit("src/shared/ui/Showcase.tsx", ui);
  assert.deepEqual(res.blocking, []);
  const rule = (id) => res.warnings.filter((w) => w.ruleId === id);
  assert.deepEqual(rule("no-unguarded-scroll-motion").map((w) => [w.line, w.sourceRule]), [
    [4, "motion-interaction.md"],
    [7, "motion-interaction.md"],
  ]);
  assert.match(rule("no-unguarded-scroll-motion")[0].remediation, /motion-safe:scroll-smooth/);
  assert.deepEqual(rule("no-unguarded-3d-hover").map((w) => [w.line, w.sourceRule]), [
    [9, "motion-interaction.md"],
    [10, "motion-interaction.md"],
  ]);
  assert.match(rule("no-unguarded-3d-hover")[0].message, /prefers-reduced-motion.*and on touch and stylus input/);
  assert.match(rule("no-unguarded-3d-hover")[0].remediation, /`motion-safe:pointer-fine:hover:rotate-y-12`/);

  // Each missing guard is named on its own; `pointer-fine:` and an arbitrary pointer media variant both count
  const hover3d = (cls) =>
    evaluatePostEdit("src/shared/ui/Tilt.tsx", `export const Tilt = () => <div className="${cls}" />;`).warnings.filter(
      (w) => w.ruleId === "no-unguarded-3d-hover",
    );
  const pointerGap = hover3d("motion-safe:hover:rotate-y-6");
  assert.equal(pointerGap.length, 1);
  assert.doesNotMatch(pointerGap[0].message, /prefers-reduced-motion/);
  assert.match(pointerGap[0].remediation, /`pointer-fine:motion-safe:hover:rotate-y-6`/);
  const motionGap = hover3d("pointer-fine:hover:-rotate-x-3");
  assert.equal(motionGap.length, 1);
  assert.doesNotMatch(motionGap[0].message, /touch and stylus/);
  assert.match(motionGap[0].remediation, /motion-reduce:transform-none/);
  assert.deepEqual(hover3d("motion-safe:any-pointer-fine:hover:rotate-y-6"), []);
  assert.deepEqual(hover3d("[@media(pointer:fine)]:motion-safe:hover:rotate-y-6"), []);
  assert.deepEqual(hover3d("pointer-fine:rotate-y-6 motion-safe:transition-transform"), []);
  assert.deepEqual(rule("no-arbitrary-backdrop-blur").map((w) => [w.line, w.sourceRule]), [
    [14, "tailwind-css.md"],
    [15, "tailwind-css.md"],
  ]);
  assert.deepEqual(rule("no-animated-backdrop-filter").map((w) => [w.line, w.sourceRule]), [[17, "tailwind-css.md"]]);

  // Test files are exempt
  const testRes = evaluatePostEdit("src/shared/ui/Showcase.test.tsx", ui);
  assert.equal(
    testRes.warnings.filter((w) =>
      /^no-(?:unguarded-scroll-motion|unguarded-3d-hover|arbitrary-backdrop-blur|animated-backdrop-filter)$/.test(w.ruleId),
    ).length,
    0,
  );

  // CSS: smooth scrolling and scroll timelines warn only when the file has no reduced-motion guard
  const css = [
    "html { scroll-behavior: smooth; }",
    ".reveal { animation: reveal linear both; animation-timeline: view(); }",
    ".plain { animation-timeline: auto; }",
    ".b { @apply scroll-smooth; }",
    ".glass { transition: backdrop-filter 300ms, opacity 200ms; }",
    ".glass-2 { transition-property: opacity, transform; }",
    ".glass-3 { @apply transition-[backdrop-filter]; }",
  ].join("\n");
  const cssRes = evaluatePostEdit("src/index.css", css);
  const cssRule = (id) => cssRes.warnings.filter((w) => w.ruleId === id).map((w) => w.line);
  assert.deepEqual(cssRule("no-unguarded-scroll-motion"), [1, 2, 4]);
  assert.deepEqual(cssRule("no-animated-backdrop-filter"), [5, 7]);

  const guardedCss = [
    "@media (prefers-reduced-motion: no-preference) {",
    "  html { scroll-behavior: smooth; }",
    "  @supports (animation-timeline: view()) {",
    "    .reveal { animation: reveal linear both; animation-timeline: view(); }",
    "  }",
    "}",
  ].join("\n");
  assert.deepEqual(
    evaluatePostEdit("src/index.css", guardedCss).warnings.filter((w) => w.ruleId === "no-unguarded-scroll-motion"),
    [],
  );
});

test("post-edit-guard warns on undisposed WebGL renderers and gates 3D hover to Tailwind v4 hosts", (t) => {
  const webgl = (source, file = "src/features/hero/hooks/useHeroScene.ts") =>
    evaluatePostEdit(file, source).warnings.filter((w) => w.ruleId === "no-undisposed-webgl-renderer");

  // Never disposed: named, typed, ref-assigned, WebGPU, and unassigned renderers
  const leaky = [
    'import * as THREE from "three";',
    "export function mount(el: HTMLElement, rendererRef: { current: THREE.WebGLRenderer | null }) {",
    "  const renderer = new THREE.WebGLRenderer({ antialias: true });",
    "  const typed: THREE.WebGLRenderer = new THREE.WebGLRenderer();",
    "  rendererRef.current = new WebGLRenderer();",
    "  const gpu = new WebGPURenderer();",
    "  el.append(new THREE.WebGLRenderer().domElement);",
    "  return () => { geometry.dispose(); material.dispose(); };",
    "}",
  ].join("\n");
  const leaks = webgl(leaky);
  assert.deepEqual(leaks.map((w) => [w.line, w.sourceRule]), [
    [3, "motion-interaction.md"],
    [4, "motion-interaction.md"],
    [5, "motion-interaction.md"],
    [6, "motion-interaction.md"],
  ]);
  assert.match(leaks[0].remediation, /`renderer\.dispose\(\)`/);
  assert.match(leaks[2].message, /`rendererRef\.current`/);
  assert.match(leaks[3].message, /WebGPURenderer/);

  // Disposed by name (optional chaining and refs included), or an unassigned renderer with any `.dispose()` in the file
  const disposed = [
    'import * as THREE from "three";',
    "export function mount(el: HTMLElement, rendererRef: { current: THREE.WebGLRenderer | null }) {",
    "  const renderer = new THREE.WebGLRenderer({ antialias: true });",
    "  const typed: THREE.WebGLRenderer = new THREE.WebGLRenderer();",
    "  rendererRef.current = new WebGLRenderer();",
    "  el.append(new THREE.WebGLRenderer().domElement);",
    "  return () => {",
    "    renderer.dispose();",
    "    typed?.dispose();",
    "    rendererRef.current?.dispose();",
    "  };",
    "}",
  ].join("\n");
  assert.deepEqual(webgl(disposed), []);

  // React Three Fiber's `<Canvas>` owns its renderer; test files are exempt
  assert.deepEqual(webgl('import { Canvas } from "@react-three/fiber";\nexport const Hero = () => <Canvas />;', "src/features/hero/components/Hero.tsx"), []);
  assert.deepEqual(webgl(leaky, "src/features/hero/hooks/useHeroScene.test.ts"), []);

  // `rotate-x-*`/`rotate-y-*` and `pointer-fine:` are Tailwind v4: hosts on v3 skip the 3D hover check
  const tilt = 'export const Tilt = () => <div className="hover:rotate-y-12" />;';
  const legacyDir = makeTempDir(t, "organic-tw3-");
  fs.writeFileSync(path.join(legacyDir, "package.json"), JSON.stringify({ devDependencies: { tailwindcss: "^3.4.0" } }));
  const hover3d = (file) => evaluatePostEdit(file, tilt).warnings.filter((w) => w.ruleId === "no-unguarded-3d-hover");
  assert.deepEqual(hover3d(path.join(legacyDir, "src", "shared", "ui", "Tilt.tsx")), []);
  assert.equal(hover3d("src/shared/ui/Tilt.tsx").length, 1);
});

test("post-edit-guard blocks placeholder, emoji, and AI-slop UI copy", () => {
  const ui = [
    'const features = [{ title: "Feature 1", description: "Exports invoices as CSV" }];',
    "export function Landing() {",
    "  return (",
    '    <main className="seamless-scroll">',
    "      <h1>Unlock the power of your data</h1>",
    "      <h2>🚀 Get started</h2>",
    '      <button type="button" aria-label="✨ Magic" onClick={() => toast.success("Saved successfully!")}>Go</button>',
    "      <p>Lorem ipsum dolor sit amet</p>",
    '      <input placeholder="Jane Doe" />',
    "      <p>© 2026 Company™ ✓ ★</p>",
    '      <Button type="button">Create invoice</Button>',
    "      <p>Seamless sync across devices</p>",
    "      <p>",
    "        Oops! Something broke while loading",
    "        your invoices.",
    "      </p>",
    "      {/* guardrail-ignore no-ai-slop-copy: brand tagline */}",
    "      <p>Take your team to the next level</p>",
    "      <p>Couldn't load. Check your connection ⚠️</p>",
    "    </main>",
    "  );",
    "}",
  ].join("\n");
  const res = evaluatePostEdit("src/features/landing/Landing.tsx", ui);
  assert.deepEqual(res.warnings.filter((w) => w.sourceRule === "ui-copy.md"), []);
  const rule = (id) => res.blocking.filter((w) => w.ruleId === id);
  assert.deepEqual(rule("no-placeholder-copy").map((w) => w.line), [1, 8]);
  assert.deepEqual(rule("no-emoji-in-ui-copy").map((w) => w.line), [6, 7, 19]);
  assert.deepEqual(rule("no-ai-slop-copy").map((w) => w.line), [5, 7, 12, 14]);
  assert.match(rule("no-ai-slop-copy")[1].remediation, /Invoice sent/);
  assert.match(rule("no-ai-slop-copy")[2].message, /buzzword/);
  assert.deepEqual(rule("no-vague-ui-label").map((w) => w.line), [7]);
  const copyHits = res.blocking.filter((w) => w.sourceRule === "ui-copy.md");
  assert.equal(copyHits.length, 10);
  assert.ok(copyHits.every((w) => w.severity === "block"));

  // Test files are exempt
  const testRes = evaluatePostEdit("src/features/landing/Landing.test.tsx", ui);
  assert.equal([...testRes.blocking, ...testRes.warnings].filter((w) => w.sourceRule === "ui-copy.md").length, 0);

  // HTML: `<title>` text is checked; commented-out text is not
  const html = [
    "<!doctype html>",
    "<html><head><title>🚀 Unlock the power of X</title>",
    "<!-- lorem ipsum -->",
    "</head></html>",
  ].join("\n");
  const htmlHits = evaluatePostEdit("index.html", html).blocking.filter((w) => w.sourceRule === "ui-copy.md");
  assert.deepEqual(htmlHits.map((w) => [w.line, w.ruleId]), [
    [2, "no-emoji-in-ui-copy"],
    [2, "no-ai-slop-copy"],
  ]);

  // Headline and error-copy clichés; near misses ("Unlock your account", "Elevated access") stay clean
  const cliches = [
    "export const Hero = () => (",
    "  <section>",
    "    <h1>Unlock your full potential</h1>",
    "    <h2>Elevate your workflow</h2>",
    "    <p>Don’t take our word for it</p>",
    `    <Alert title="It's not you, it's us" />`,
    "    <p>Unlock your account to continue</p>",
    "    <p>Elevated access is required</p>",
    "  </section>",
    ");",
  ].join("\n");
  const clicheHits = evaluatePostEdit("src/features/landing/Hero.tsx", cliches).blocking.filter(
    (w) => w.ruleId === "no-ai-slop-copy",
  );
  assert.deepEqual(clicheHits.map((w) => w.line), [3, 4, 5, 6]);
  assert.match(clicheHits[3].remediation, /Couldn't save/);

  // Former review-only patterns; runtime data, onboarding headlines, single em-dash pairs, and
  // actionable errors stay clean
  const patterns = [
    "export const Landing = () => (",
    "  <main>",
    "    <h1>Welcome to Ledgerly</h1>",
    "    <p>It's not just a tool — it's a platform</p>",
    "    <p>Whether you're a startup or an enterprise</p>",
    "    <p>Trusted by 10,000+ teams</p>",
    "    <p>Effortless setup, cutting-edge analytics</p>",
    "    <p>Fast. Simple. Secure.</p>",
    "    <p>Invoice sent!!</p>",
    "    <p>Fast — simple — secure — yours</p>",
    "    <p>Something went wrong.</p>",
    "    <p>Awesome! Your invoice is out.</p>",
    '    <button type="submit" onClick={() => track("submit")}>Submit</button>',
    '    <a href="/pricing">Learn more</a>',
    "    <p>To export, click here.</p>",
    "    <p>Trusted by {teamCount} teams</p>",
    "    <h1>Welcome to your workspace</h1>",
    "    <p>Something went wrong. Refresh the page and try again.</p>",
    "    <p>Exports — the fast way — are ready</p>",
    '    <a href="/pricing">Read the pricing guide</a>',
    '    <button type="button">Save draft</button>',
    "    <p>Dr. Smith signed it. Invoice sent.</p>",
    '    <p>{isReady && !!count ? "Ready" : "Wait"}</p>',
    "    {/* guardrail-ignore no-ai-slop-copy: the product reports financial leverage */}",
    "    <p>Track leverage ratios</p>",
    "  </main>",
    ");",
  ].join("\n");
  const patternRes = evaluatePostEdit("src/features/landing/Patterns.tsx", patterns);
  const linesFor = (id) => patternRes.blocking.filter((w) => w.ruleId === id).map((w) => w.line);
  assert.deepEqual(linesFor("no-ai-slop-copy"), [3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  assert.deepEqual(linesFor("no-vague-ui-label"), [13, 14, 15]);
  assert.deepEqual(patternRes.warnings.filter((w) => w.sourceRule === "ui-copy.md"), []);
});

test("post-edit-guard blocks AI-slop color combinations in TSX, HTML, and CSS with a replacement", () => {
  const colorHits = (res) => res.blocking.filter((w) => w.ruleId === "no-ai-slop-colors");
  const tsx = [
    "export const Hero = () => (",
    '  <section className="bg-gradient-to-r from-indigo-500 to-purple-600">',
    '    <h1 className="bg-linear-to-r from-cyan-400 to-pink-500 bg-clip-text text-transparent">Ledger</h1>',
    '    <div className="bg-zinc-950 text-cyan-400">Status</div>',
    '    <div className="shadow-lg shadow-purple-500/50">Card</div>',
    '    <div className="bg-black text-white">Panel</div>',
    '    <button type="button" className="bg-indigo-600 hover:bg-indigo-700">Save draft</button>',
    '    <div style={{ background: "linear-gradient(135deg, #667eea 0%, #764ba2 100%)" }} />',
    '    <div className="shadow-[0_0_80px_rgba(120,80,200,0.6)]" />',
    '    <div className="bg-black/50 text-white">Overlay</div>',
    '    <div className="bg-accent text-ink shadow-sm">Tokens</div>',
    '    <div className="bg-linear-to-r from-blue-500 to-teal-500">Brand</div>',
    '    <div className="bg-gray-900 text-gray-100 shadow-black/20">Neutral</div>',
    "    {/* guardrail-ignore no-ai-slop-colors: brand gradient approved by design */}",
    '    <div className="from-indigo-500 to-purple-600" />',
    "  </section>",
    ");",
  ].join("\n");
  const hits = colorHits(evaluatePostEdit("src/features/landing/Hero.tsx", tsx));
  assert.deepEqual(hits.map((w) => w.line), [2, 3, 4, 5, 6, 7, 8, 9]);
  assert.ok(hits.every((w) => w.severity === "block" && w.sourceRule === "tailwind-css.md"));
  assert.match(hits[0].message, /gradient that reads as an AI default/);
  assert.match(hits[0].remediation, /bg-accent/);
  assert.match(hits[1].message, /gradient text/);
  assert.match(hits[2].remediation, /#1f1f21/);
  assert.match(hits[3].remediation, /shadow-sm/);
  assert.match(hits[4].remediation, /#f5f5f7/);
  assert.match(hits[5].remediation, /#2563eb/);

  // Test and story files are exempt
  assert.deepEqual(colorHits(evaluatePostEdit("src/features/landing/Hero.test.tsx", tsx)), []);
  assert.deepEqual(colorHits(evaluatePostEdit("src/features/landing/Hero.stories.tsx", tsx)), []);

  // HTML class lists are checked; commented-out markup is not
  const html = [
    "<!doctype html>",
    '<html lang="en"><body class="bg-black text-white">',
    '<!-- <div class="from-violet-500 to-blue-500"></div> -->',
    "</body></html>",
  ].join("\n");
  assert.deepEqual(colorHits(evaluatePostEdit("index.html", html)).map((w) => w.line), [2]);

  // CSS: rule-level combinations, oklch stops, zero-offset glows; focus rings, neutral elevation, and
  // a single-hue gradient are not combinations (the indigo stops still hit the accent check)
  const css = [
    "@theme { --color-accent: #6366f1; }",
    ".hero {",
    "  background: linear-gradient(90deg, oklch(58.5% 0.233 277.117), #3b82f6);",
    "}",
    ".title {",
    "  background-image: linear-gradient(90deg, #0ea5e9, #14b8a6);",
    "  -webkit-background-clip: text;",
    "}",
    ".dark { background-color: #0a0a0a; color: #00d4ff; }",
    ".card { box-shadow: 0 0 80px rgba(120, 80, 200, 0.6); }",
    ".neon { text-shadow: 0 0 20px #00ffff; }",
    ".page { background: #000; color: #fff; }",
    ".focus { box-shadow: 0 0 0 3px #2563eb; }",
    ".lift { box-shadow: 0 1px 3px rgba(0, 0, 0, 0.1); }",
    ".brand { background: linear-gradient(#6366f1, #4f46e5); }",
    ".calm { background: linear-gradient(#0ea5e9, #14b8a6); color: #111827; }",
  ].join("\n");
  const cssHits = colorHits(evaluatePostEdit("src/app/styles.css", css));
  assert.deepEqual(cssHits.map((w) => w.line), [1, 3, 7, 9, 10, 11, 12, 15]);
  assert.match(cssHits[0].message, /indigo\/violet\/purple as the accent/);
  assert.match(cssHits[7].message, /accent/);
});

test("post-edit-guard blocks the legacy Base UI package and gates headless-library warnings on Base UI hosts", (t) => {
  const baseUiHits = (res) =>
    [...res.blocking, ...res.warnings]
      .filter((f) => f.sourceRule === "base-ui.md")
      .map((f) => [f.line, f.ruleId, f.severity]);

  // Legacy package blocks everywhere, including tests and non-Base UI hosts (this repo's package.json)
  assert.deepEqual(
    baseUiHits(evaluatePostEdit("src/shared/ui/Menu.tsx", 'import { Menu } from "@base-ui-components/react/menu";\n')),
    [[1, "no-legacy-base-ui-package", "block"]],
  );
  assert.deepEqual(
    baseUiHits(evaluatePostEdit("src/shared/ui/Menu.test.tsx", 'const m = await import("@base-ui-components/react");\n')),
    [[1, "no-legacy-base-ui-package", "block"]],
  );

  const feature = [
    'import * as RadixDialog from "@radix-ui/react-dialog";', // 1
    'import { CheckIcon } from "@radix-ui/react-icons";', // 2
    'import { useState } from "react";', // 3
    "export function Panel() {", // 4
    "  const [open] = useState<boolean>(false);", // 5
    "  return (", // 6
    "    <div", // 7
    '      role="dialog"', // 8
    '      aria-modal="true"', // 9
    "    >", // 10
    '      <dialog role="alertdialog" />', // 11
    '      <RadixDialog.Content role="dialog" />', // 12
    '      <ul role="listbox" />', // 13
    "    </div>", // 14
    "  );", // 15
    "}", // 16
  ].join("\n");

  // Brownfield safety: without @base-ui/react in the host, competing libraries and widgets are not flagged
  assert.deepEqual(baseUiHits(evaluatePostEdit("src/features/panel/components/Panel.tsx", feature)), []);

  const host = makeTempDir(t, "organic-base-ui-host-");
  fs.writeFileSync(path.join(host, "package.json"), JSON.stringify({ dependencies: { "@base-ui/react": "^1.9.0" } }));
  const panelPath = path.join(host, "src", "features", "panel", "components", "Panel.tsx");
  assert.deepEqual(baseUiHits(evaluatePostEdit(panelPath, feature)), [
    [1, "prefer-base-ui-primitive", "warn"],
    [8, "prefer-base-ui-primitive", "warn"],
    [13, "prefer-base-ui-primitive", "warn"],
  ]);
  // Warnings skip test files in Base UI hosts too
  assert.deepEqual(baseUiHits(evaluatePostEdit(path.join(host, "src", "Panel.test.tsx"), feature)), []);
  // guardrail-ignore suppresses the warning
  assert.deepEqual(
    baseUiHits(
      evaluatePostEdit(
        panelPath,
        '// guardrail-ignore prefer-base-ui-primitive: migrating to Base UI in #42\nimport { Menu } from "@headlessui/react";\n',
      ),
    ),
    [],
  );

  // Radix state selectors warn only in files importing Base UI (Base UI never sets data-state)
  const radixStyled = [
    'import { Popover } from "@base-ui/react/popover";',
    'export const A = () => <Popover.Popup className="data-[state=open]:opacity-100 data-open:scale-100" />;',
    'export const css = "[data-state=closed] { opacity: 0; }";',
    'export const ok = "data-open:opacity-100 data-starting-style:opacity-0";',
  ].join("\n");
  assert.deepEqual(baseUiHits(evaluatePostEdit("src/shared/ui/Popover.tsx", radixStyled)), [
    [2, "no-radix-state-selectors", "warn"],
    [3, "no-radix-state-selectors", "warn"],
  ]);
  assert.deepEqual(
    baseUiHits(evaluatePostEdit("src/shared/ui/Sheet.tsx", 'export const A = () => <div className="data-[state=open]:block" />;\n')),
    [],
  );

  // package.json: legacy dependency blocks; competing libraries warn only alongside @base-ui/react
  const mixedPkg = JSON.stringify(
    {
      dependencies: {
        "@base-ui-components/react": "1.0.0-rc.0",
        "@base-ui/react": "^1.9.0",
        "@radix-ui/react-icons": "^1.3.2",
        "@radix-ui/react-popover": "^1.1.0",
      },
    },
    null,
    2,
  );
  assert.deepEqual(baseUiHits(evaluatePostEdit("package.json", mixedPkg)), [
    [3, "no-legacy-base-ui-package", "block"],
    [6, "prefer-base-ui-primitive", "warn"],
  ]);
  const radixOnlyPkg = JSON.stringify({ dependencies: { "@radix-ui/react-popover": "^1.1.0" } }, null, 2);
  assert.deepEqual(baseUiHits(evaluatePostEdit("package.json", radixOnlyPkg)), []);
});

/**
 * Runs the in-page `collectPageMetrics` (re-evaluated from its source, as Playwright serializes it)
 * against a minimal stub DOM: each node is `{ id, parent?, rect: [left, right], style? }`.
 */
async function collectMetricsInStubDom(nodes, { vw = 320, bodyStyle = {} } = {}) {
  const baseStyle = {
    display: "block",
    visibility: "visible",
    opacity: "1",
    position: "static",
    overflowX: "visible",
    transform: "none",
    perspective: "none",
    filter: "none",
    backdropFilter: "none",
    contain: "none",
    containerType: "normal",
    willChange: "auto",
    clipPath: "none",
    clip: "auto",
  };
  const root = { tagName: "HTML", parentElement: null, style: {}, clientWidth: vw, scrollWidth: vw };
  const body = { tagName: "BODY", parentElement: root, style: bodyStyle };
  const byId = new Map();
  const elements = nodes.map((spec) => {
    const el = {
      tagName: "DIV",
      id: spec.id,
      className: "",
      style: spec.style ?? {},
      textContent: "",
      getAttribute: () => null,
      closest: () => null,
      matches: () => false,
      getBoundingClientRect: () => ({
        left: spec.rect[0],
        right: spec.rect[1],
        top: 0,
        bottom: 10,
        width: spec.rect[1] - spec.rect[0],
        height: 10,
      }),
    };
    byId.set(spec.id, el);
    return el;
  });
  nodes.forEach((spec, idx) => {
    elements[idx].parentElement = spec.parent ? byId.get(spec.parent) : body;
  });
  body.querySelectorAll = () => elements;
  const document = { documentElement: root, body, querySelectorAll: () => [] };
  const getComputedStyle = (el) => ({ ...baseStyle, ...el.style });
  const fn = vm.runInNewContext(`(${collectPageMetrics.toString()})`, { document, getComputedStyle });
  // JSON round-trip mirrors Playwright's serialization of `page.evaluate` results across realms.
  return JSON.parse(JSON.stringify(await fn({ minTarget: 24, maxItems: 10 })));
}

test("check-responsive collectPageMetrics follows the containing-block chain when deciding what clips an element", async () => {
  const metrics = await collectMetricsInStubDom(
    [
      // Static overflow: reported even though `body` hides horizontal overflow
      { id: "wide", rect: [0, 600] },
      // Scroll container around wide content: clipped
      { id: "scroller", rect: [0, 320], style: { overflowX: "auto" } },
      { id: "in-scroller", parent: "scroller", rect: [0, 900] },
      // Absolute dropdown inside a non-positioned overflow-hidden wrapper escapes it
      { id: "plain-hidden", rect: [0, 320], style: { overflowX: "hidden" } },
      { id: "escapes-abs", parent: "plain-hidden", rect: [200, 500], style: { position: "absolute" } },
      // ...but is clipped when the wrapper is its containing block
      { id: "relative-hidden", rect: [0, 320], style: { position: "relative", overflowX: "hidden" } },
      { id: "clipped-abs", parent: "relative-hidden", rect: [200, 500], style: { position: "absolute" } },
      // ...and when an overflow-hidden ancestor contains its positioned containing block
      { id: "outer-hidden", rect: [0, 320], style: { overflowX: "hidden" } },
      { id: "inner-relative", parent: "outer-hidden", rect: [0, 320], style: { position: "relative" } },
      { id: "clipped-via-cb", parent: "inner-relative", rect: [200, 500], style: { position: "absolute" } },
      // Fixed elements escape overflow ancestors unless a transform captures them
      { id: "hidden-for-fixed", rect: [0, 320], style: { overflowX: "hidden" } },
      { id: "escapes-fixed", parent: "hidden-for-fixed", rect: [250, 450], style: { position: "fixed" } },
      { id: "transformed-hidden", rect: [0, 320], style: { overflowX: "hidden", transform: "translateX(0px)" } },
      { id: "clipped-fixed", parent: "transformed-hidden", rect: [250, 450], style: { position: "fixed" } },
      // Fully off-screen positioned drawers are intentional
      { id: "drawer", rect: [-300, 0], style: { position: "fixed" } },
    ],
    { bodyStyle: { overflowX: "hidden" } },
  );
  assert.deepEqual(
    metrics.elementOverflows.map((o) => o.element),
    ["div#wide", "div#escapes-abs", "div#escapes-fixed"],
  );
  assert.equal(metrics.elementOverflowCount, 3);
  assert.equal(metrics.clientWidth, 320);
});

const FAKE_PLAYWRIGHT_INDEX = `"use strict";
const fs = require("node:fs");
const path = require("node:path");
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, "fixture.json"), "utf8"));
const log = (entry) => fs.appendFileSync(path.join(__dirname, "calls.log"), JSON.stringify(entry) + "\\n");
exports.chromium = {
  async launch() {
    if (fixture.launchError) throw new Error(fixture.launchError);
    return {
      async newContext(opts) {
        log({ context: opts });
        const width = opts.viewport.width;
        return {
          async newPage() {
            return {
              async goto(url) {
                if (fixture.gotoError) throw new Error(fixture.gotoError);
                const status = (fixture.status || {})[new URL(url).pathname] || 200;
                return { status: () => status };
              },
              async waitForLoadState() {},
              async screenshot(opts) { fs.writeFileSync(opts.path, "png"); },
              async evaluate() { return fixture.metrics[String(width)] || fixture.metrics.default; },
            };
          },
          async close() {},
        };
      },
      async close() {},
    };
  },
};
`;

function installFakePlaywright(dir, packageName, fixture) {
  const pkgDir = path.join(dir, "node_modules", ...packageName.split("/"));
  fs.mkdirSync(pkgDir, { recursive: true });
  fs.writeFileSync(path.join(pkgDir, "package.json"), JSON.stringify({ name: packageName, version: "0.0.0", main: "index.js" }));
  fs.writeFileSync(path.join(pkgDir, "index.js"), FAKE_PLAYWRIGHT_INDEX);
  const setFixture = (next) => fs.writeFileSync(path.join(pkgDir, "fixture.json"), JSON.stringify(next));
  setFixture(fixture);
  return { pkgDir, setFixture };
}

test("check-responsive viewport-scan parses args, classifies metrics, and formats static-scan style output", () => {
  const parsed = parseViewportArgs(["--url", "http://localhost:5173/app/", "/", "/settings", "/"]);
  assert.equal(parsed.baseUrl, "http://localhost:5173/app");
  assert.deepEqual(parsed.routes, ["/", "/settings"]);
  assert.deepEqual(parsed.viewports, DEFAULT_VIEWPORTS);
  assert.deepEqual(DEFAULT_VIEWPORTS, [320, 375, 768, 1280]);
  assert.equal(parsed.outDir, null);
  assert.equal(parsed.json, false);
  assert.deepEqual(parseViewportArgs(["--url", "http://localhost", "--viewports", "1280, 320,320"]).viewports, [320, 1280]);

  // Loopback hosts only, unless --allow-remote opts in
  for (const host of ["localhost", "LOCALHOST", "app.localhost", "127.0.0.1", "127.12.0.9", "[::1]"]) {
    assert.equal(isLoopbackHost(new URL(`http://${host}:5173`).hostname), true, host);
  }
  for (const host of ["localhost.evil.test", "evil-localhost", "10.0.0.5", "169.254.169.254", "[::ffff:127.0.0.1]", "0.0.0.0"]) {
    assert.equal(isLoopbackHost(new URL(`http://${host}`).hostname), false, host);
  }
  assert.equal(parseViewportArgs(["--url", "http://127.1:5173"]).baseUrl, "http://127.0.0.1:5173");
  assert.equal(parseViewportArgs(["--url", "http://localhost:5173"]).allowRemote, false);
  assert.throws(() => parseViewportArgs(["--url", "http://169.254.169.254/latest/meta-data"]), /not a loopback address.*--allow-remote/);
  assert.throws(() => parseViewportArgs(["--url", "https://preview.example.test"]), /not a loopback address/);
  const remote = parseViewportArgs(["--url", "https://preview.example.test", "--allow-remote"]);
  assert.equal(remote.baseUrl, "https://preview.example.test");
  assert.equal(remote.allowRemote, true);
  assert.deepEqual(parseViewportArgs(["--url", "http://localhost:3000"]).routes, ["/"]);

  assert.throws(() => parseViewportArgs([]), /--url <base-url>` is required/);
  assert.throws(() => parseViewportArgs(["--url"]), /requires a value/);
  assert.throws(() => parseViewportArgs(["--url", "file:///etc/passwd"]), /http or https/);
  assert.throws(() => parseViewportArgs(["--url", "http://user:pw@localhost"]), /credentials/);
  assert.throws(() => parseViewportArgs(["--url", "not a url"]), /Invalid --url/);
  assert.throws(() => parseViewportArgs(["--url", "http://localhost", "//evil.test/x"]), /single `\/`/);
  assert.throws(() => parseViewportArgs(["--url", "http://localhost", "https://evil.test"]), /single `\/`/);
  assert.throws(() => parseViewportArgs(["--url", "http://localhost", "/\\evil.test"]), /single `\/`/);
  assert.throws(() => parseViewportArgs(["--url", "http://localhost", "--viewports", "320,abc"]), /Invalid viewport width/);
  assert.throws(() => parseViewportArgs(["--url", "http://localhost", "--viewports", "50"]), /between/);
  assert.throws(() => parseViewportArgs(["--url", "http://localhost", "--full"]), /Unknown option/);
  assert.equal(resolveRouteUrl("http://localhost:5173", "/a?b=1#c"), "http://localhost:5173/a?b=1#c");
  // Apps served under a sub-path (Vite `base`) keep it: routes resolve under the base URL's path.
  assert.equal(parseViewportArgs(["--url", "http://localhost:4173/app/?x=1#y"]).baseUrl, "http://localhost:4173/app");
  assert.equal(resolveRouteUrl("http://localhost:4173/app", "/dashboard?tab=2"), "http://localhost:4173/app/dashboard?tab=2");
  assert.equal(resolveRouteUrl("http://localhost:4173/app", "/"), "http://localhost:4173/app/");

  // Mobile layout viewport wider than the device means a missing meta viewport (reported instead of overflow)
  const metaMissing = classifyPageMetrics(
    { clientWidth: 980, scrollWidth: 980, elementOverflows: [], elementOverflowCount: 0, smallTargets: [], smallTargetCount: 0 },
    { width: 320, mobile: true },
  );
  assert.deepEqual(metaMissing.map((f) => [f.severity, f.ruleId]), [["block", "viewport-meta-missing"]]);

  const metrics = {
    clientWidth: 320,
    scrollWidth: 540,
    elementOverflows: [{ element: 'div.grid.grid-cols-4 "Plans"', left: 16, right: 540 }],
    elementOverflowCount: 3,
    smallTargets: [{ element: 'button "Close"', width: 16, height: 16 }],
    smallTargetCount: 1,
  };
  const findings = classifyPageMetrics(metrics, { width: 320, mobile: true });
  assert.deepEqual(
    findings.map((f) => [f.severity, f.ruleId, f.sourceRule]),
    [
      ["block", "viewport-page-overflow", "ui-ux.md"],
      ["warn", "viewport-element-overflow", "ui-ux.md"],
      ["warn", "viewport-small-target", "accessibility.md"],
    ],
  );
  assert.match(findings[1].message, /\(\+2 more\)/);
  assert.equal(classifyPageMetrics({ ...metrics, scrollWidth: 320, elementOverflows: [], smallTargets: [] }, { width: 320, mobile: true }).length, 0);
  // 1px subpixel rounding is tolerated; 2px is real overflow
  const pageOnly = { ...metrics, elementOverflows: [], smallTargets: [] };
  assert.deepEqual(classifyPageMetrics({ ...pageOnly, scrollWidth: 321 }, { width: 320, mobile: true }), []);
  assert.deepEqual(
    classifyPageMetrics({ ...pageOnly, scrollWidth: 322 }, { width: 320, mobile: true }).map((f) => f.ruleId),
    ["viewport-page-overflow"],
  );

  const report = formatViewportReport({
    skipped: false,
    routes: ["/"],
    viewports: [320, 375],
    findings: [
      { ...findings[2], route: "/", widths: [320, 375] },
      { ...findings[0], route: "/", widths: [320] },
    ],
    screenshots: [{ route: "/", width: 320, path: "/tmp/shots/01-root-320px.png" }],
    blockingCount: 1,
    warningCount: 1,
  });
  const lines = report.trimEnd().split("\n");
  assert.match(lines[0], /^Viewport scan: 1 route\(s\) x 2 viewport\(s\) \(320, 375px\), 1 blocking, 1 warning\(s\)\.$/);
  assert.match(lines[1], /^\[BLOCK\]\[viewport-page-overflow \| ui-ux\.md\] \/ @320px: Page scrolls horizontally .* Fix: /);
  assert.match(lines[2], /^\[WARN\]\[viewport-small-target \| accessibility\.md\] \/ @320,375px: `button "Close"` is 16x16px/);
  assert.equal(lines[3], "[SCREENSHOT] / @320px: /tmp/shots/01-root-320px.png");
  assert.equal(formatViewportReport({ skipped: true, reason: "nope" }), "[SKIPPED] Viewport scan: nope\n");
});

test("check-responsive viewport-scan skips without local Playwright and runs the repo's own install", (t) => {
  const scriptPath = path.join(REPO_ROOT, ".claude", "skills", "check-responsive", "scripts", "viewport-scan.mjs");
  const cli = (...args) => spawnSync(process.execPath, [scriptPath, ...args], { encoding: "utf8", timeout: 30_000 });

  // No Playwright anywhere up to the git root: clean skip, exit 0, no screenshot dir created
  const empty = makeTempDir(t, "organic-viewport-empty-");
  spawnSync("git", ["init", "-q"], { cwd: empty });
  assert.equal(findLocalPlaywright(empty), null);
  const outDir = path.join(empty, "shots");
  const skipped = cli("--url", "http://localhost:5173", "--root", empty, "--out", outDir);
  assert.equal(skipped.status, 0, skipped.stderr);
  assert.match(skipped.stdout, /^\[SKIPPED\] Viewport scan: no local Playwright install found/);
  assert.equal(fs.existsSync(outDir), false);
  const skippedJson = cli("--url", "http://localhost:5173", "--root", empty, "--json");
  assert.equal(JSON.parse(skippedJson.stdout).skipped, true);

  // Usage errors exit 2 before any Playwright lookup
  assert.equal(cli("--root", empty).status, 2);
  assert.equal(cli("--url", "ftp://localhost", "--root", empty).status, 2);

  // Monorepo: `@playwright/test` installed at the git root is found from a nested package
  const repo = makeTempDir(t, "organic-viewport-repo-");
  spawnSync("git", ["init", "-q"], { cwd: repo });
  const appDir = path.join(repo, "apps", "web");
  fs.mkdirSync(appDir, { recursive: true });
  const fake = installFakePlaywright(repo, "@playwright/test", {
    metrics: {
      320: {
        clientWidth: 320,
        scrollWidth: 600,
        elementOverflows: [{ element: "div.w-[600px]", left: 0, right: 600 }],
        elementOverflowCount: 1,
        smallTargets: [{ element: 'button "x"', width: 16, height: 16 }],
        smallTargetCount: 1,
      },
      default: {
        clientWidth: 375,
        scrollWidth: 375,
        elementOverflows: [],
        elementOverflowCount: 0,
        smallTargets: [{ element: 'button "x"', width: 16, height: 16 }],
        smallTargetCount: 1,
      },
    },
    status: { "/missing": 404 },
  });
  assert.deepEqual(findLocalPlaywright(appDir), { packageName: "@playwright/test", baseDir: repo });

  const shots = path.join(repo, "shots");
  const scan = cli("--url", "http://localhost:5173", "/", "/missing", "--viewports", "320,1280", "--root", appDir, "--out", shots);
  assert.equal(scan.status, 1, scan.stderr);
  assert.match(scan.stdout, /2 route\(s\) x 2 viewport\(s\) \(320, 1280px\), 1 blocking, 3 warning\(s\)/);
  assert.match(scan.stdout, /^\[BLOCK\]\[viewport-page-overflow \| ui-ux\.md\] \/ @320px: /m);
  assert.match(scan.stdout, /^\[WARN\]\[viewport-element-overflow \| ui-ux\.md\] \/ @320px: `div\.w-\[600px\]`/m);
  // Same element at several widths is reported once with all widths
  assert.match(scan.stdout, /^\[WARN\]\[viewport-small-target \| accessibility\.md\] \/ @320,1280px: /m);
  assert.match(scan.stdout, /^\[WARN\]\[viewport-route-error \| error-handling\.md\] \/missing @320,1280px: Route answered HTTP 404/m);
  const shotLines = scan.stdout.split("\n").filter((l) => l.startsWith("[SCREENSHOT]"));
  assert.equal(shotLines.length, 4);
  for (const line of shotLines) {
    const shotPath = line.slice(line.indexOf(": ") + 2);
    assert.ok(shotPath.startsWith(shots), shotPath);
    assert.ok(fs.existsSync(shotPath), shotPath);
  }
  assert.ok(fs.existsSync(path.join(shots, "02-missing-1280px.png")));

  // Widths under 1024px are emulated as touch devices
  const contexts = fs
    .readFileSync(path.join(fake.pkgDir, "calls.log"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l).context);
  assert.deepEqual(contexts.map((c) => [c.viewport.width, c.isMobile, c.hasTouch]), [[320, true, true], [1280, false, false]]);

  // Clean pages exit 0; JSON output carries screenshot paths
  const clean = cli("--url", "http://localhost:5173", "--viewports", "1280", "--root", appDir, "--out", shots, "--json");
  assert.equal(clean.status, 0, clean.stderr);
  const cleanJson = JSON.parse(clean.stdout);
  assert.equal(cleanJson.blockingCount, 0);
  assert.equal(cleanJson.screenshots.length, 1);

  // Missing browser binary is a clean skip; an unreachable server is a load error (exit 2)
  fake.setFixture({ launchError: "browserType.launch: Executable doesn't exist at /ms-playwright/chromium" });
  const noBrowser = cli("--url", "http://localhost:5173", "--root", appDir, "--out", shots);
  assert.equal(noBrowser.status, 0, noBrowser.stderr);
  assert.match(noBrowser.stdout, /^\[SKIPPED\] .*npx playwright install chromium/);
  fake.setFixture({ gotoError: "page.goto: net::ERR_CONNECTION_REFUSED", metrics: {} });
  const down = cli("--url", "http://localhost:5173", "--root", appDir, "--out", shots);
  assert.equal(down.status, 2);
  assert.match(down.stderr, /Could not load http:\/\/localhost:5173\/: .*Is the dev server running\?/);
});

test("validate-rules validates .claude/agents/*.md metadata, index sync, and Stop hook config", (t) => {
  const dir = makeTempDir(t, "organic-agent-val-");
  fs.mkdirSync(path.join(dir, ".claude", "rules"), { recursive: true });
  fs.mkdirSync(path.join(dir, ".claude", "hooks"), { recursive: true });
  fs.mkdirSync(path.join(dir, ".claude", "agents"), { recursive: true });

  fs.writeFileSync(
    path.join(dir, ".claude", "rules", "core-workflow.md"),
    `${Array.from({ length: 12 }, (_, i) => (i === 0 ? "# Core" : `- Rule ${i}`)).join("\n")}\n`,
    "utf8",
  );
  fs.writeFileSync(path.join(dir, ".claude", "hooks", "stop.mjs"), "process.exit(0);\n", "utf8");
  fs.writeFileSync(
    path.join(dir, ".claude", "settings.json"),
    JSON.stringify({
      hooks: {
        Stop: [
          {
            hooks: [{ type: "command", command: 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/stop.mjs"' }],
          },
        ],
      },
    }),
    "utf8",
  );

  // Bad agent: mismatched name + missing description + missing from CLAUDE.md and README.md
  fs.writeFileSync(
    path.join(dir, ".claude", "agents", "my-reviewer.md"),
    [
      "---",
      "name: wrong-name",
      "tools: Read, Grep",
      "maxTurns: 0",
      "---",
      "# Reviewer",
      ...Array.from({ length: 8 }, (_, i) => `- Check ${i}`),
    ].join("\n"),
    "utf8",
  );
  fs.writeFileSync(path.join(dir, "CLAUDE.md"), "# Kit\n- `.claude/rules/core-workflow.md`\n", "utf8");
  fs.writeFileSync(path.join(dir, "README.md"), "# Kit\ncore-workflow.md\n", "utf8");

  const bad = validateRepository(dir);
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => e.includes("must match filename")));
  assert.ok(bad.errors.some((e) => e.includes("Missing required non-empty `description:`")));
  assert.ok(bad.errors.some((e) => e.includes("`maxTurns` (`0`) must be a positive integer")));
  assert.ok(bad.errors.some((e) => e.includes("Specialized Subagents index is missing")));
  assert.ok(bad.errors.some((e) => e.includes("does not list subagent `my-reviewer.md`")));

  // Fix agent + sync docs -> passes cleanly (including matcherless Stop hook)
  fs.writeFileSync(
    path.join(dir, ".claude", "agents", "my-reviewer.md"),
    [
      "---",
      "name: my-reviewer",
      "description: Read-only React reviewer.",
      "tools: Read, Grep",
      "maxTurns: 30",
      "---",
      "# Reviewer",
      ...Array.from({ length: 8 }, (_, i) => `- Check ${i}`),
    ].join("\n"),
    "utf8",
  );
  fs.writeFileSync(
    path.join(dir, "CLAUDE.md"),
    "# Kit\n- `.claude/rules/core-workflow.md`\n- `.claude/agents/my-reviewer.md`\n",
    "utf8",
  );
  fs.writeFileSync(path.join(dir, "README.md"), "# Kit\ncore-workflow.md\nmy-reviewer.md\n", "utf8");

  const good = validateRepository(dir);
  assert.equal(good.ok, true, `Unexpected validator errors:\n${good.errors.join("\n")}`);
  assert.deepEqual(good.checkedAgents, [".claude/agents/my-reviewer.md"]);
});

// ============================================================================
// Wave 1–4 Guardrail Tests: Hardening, Modern React 19/Security/A11y/Test Checks,
// Vite Solution Tsconfig, SessionStart Context & New Templates
// ============================================================================

test("pre-tool-guard blocks refspec force-push, git restore, secret printenv, normalized deletes, wildcard .env globs, self-edits, and malformed JSON", () => {
  assert.equal(
    evaluatePreTool({ tool_name: "Bash", tool_input: { command: "git push origin +main" } }).blocked,
    true,
  );
  assert.equal(
    evaluatePreTool({ tool_name: "Bash", tool_input: { command: "git restore src/App.tsx" } }).blocked,
    true,
  );
  assert.equal(
    evaluatePreTool({ tool_name: "Bash", tool_input: { command: "git restore --staged src/App.tsx" } }).blocked,
    false,
  );
  assert.equal(
    evaluatePreTool({ tool_name: "Bash", tool_input: { command: "printenv DATABASE_SECRET" } }).blocked,
    true,
  );
  assert.equal(
    evaluatePreTool({ tool_name: "Bash", tool_input: { command: "printenv NODE_ENV" } }).blocked,
    false,
  );
  assert.equal(
    evaluatePreTool({ tool_name: "Bash", tool_input: { command: "rm -rf ./src" } }).blocked,
    true,
  );
  assert.equal(
    evaluatePreTool({ tool_name: "Bash", tool_input: { command: "Remove-Item -Rec -Fo ./.git" } }).blocked,
    true,
  );
  assert.equal(
    evaluatePreTool({ tool_name: "Grep", tool_input: { glob: "*.env*" } }).blocked,
    true,
  );
  assert.equal(
    evaluatePreTool({ tool_name: "Grep", tool_input: { glob: ".env.example" } }).blocked,
    false,
  );

  // Opt-in guardrail self-protection
  assert.equal(
    evaluatePreTool(
      { tool_name: "Edit", tool_input: { file_path: ".claude/hooks/pre-tool-guard.mjs" } },
      { env: { GUARDRAIL_PROTECT_SELF: "1" } },
    ).blocked,
    true,
  );
  assert.equal(
    evaluatePreTool(
      { tool_name: "Edit", tool_input: { file_path: ".claude/hooks/pre-tool-guard.mjs" } },
      { env: {} },
    ).blocked,
    false,
  );

  // Malformed stdin JSON fails closed (exit 2)
  const malformed = spawnSync(process.execPath, [PRE_HOOK_PATH], {
    input: "{not-json",
    encoding: "utf8",
  });
  assert.equal(malformed.status, 2);
});

test("tokenizer and post-edit-guard handle string block-comment tokens, regex literals, @ts-nocheck, non-suppressible secrets, and .mts/.scss files", () => {
  // `"/*"` inside a string must not mask out subsequent `@ts-nocheck` or `eval`
  const stringCommentTrick = [
    'const glob = "src/*";',
    "const regex = /['\"`]/;",
    "eval(userInput);",
  ].join("\n");
  const trickRes = evaluatePostEdit("src/util.mts", stringCommentTrick);
  assert.equal(trickRes.skipped, false);
  assert.ok(trickRes.blocking.some((f) => f.ruleId === "no-unsafe-dom-sink"));

  // `@ts-nocheck` is Tier 1 blocked
  const nocheckRes = evaluatePostEdit("src/legacy.ts", "// @ts-nocheck\nexport const x = 1;\n");
  assert.ok(nocheckRes.blocking.some((f) => f.ruleId === "no-ts-ignore"));

  // Hardcoded secrets cannot be suppressed via guardrail-ignore; expanded patterns caught
  const secretAttempt = [
    "// guardrail-ignore no-hardcoded-secrets: test fixture",
    'const db = "postgres://admin:supersecret@db.internal:5432/app";',
    'const slack = "xoxb-1234567890-abcdefghij";',
  ].join("\n");
  const secretRes = evaluatePostEdit("src/config.ts", secretAttempt);
  assert.equal(secretRes.blocking.filter((f) => f.ruleId === "no-hardcoded-secrets").length, 2);

  // `.scss` checked by CSS rules
  const scssRes = evaluatePostEdit("src/styles/app.scss", ".btn { color: red !important; }\n");
  assert.equal(scssRes.skipped, false);
  assert.ok(scssRes.warnings.some((f) => f.ruleId === "no-css-important"));
});

test("post-edit-guard detects Stripe secret keys without flagging snake_case identifiers", () => {
  // Built at runtime so this test file itself never contains a literal key.
  const body = "4eC39HqLyjWDarjtT1zdp7dc".repeat(2);
  for (const key of [`sk_${"live"}_${body}`, `sk_${"test"}_${body}`, `rk_${"live"}_${body}`]) {
    const res = evaluatePostEdit("src/payments.ts", `const key = "${key}";\n`);
    assert.ok(
      res.blocking.some((f) => f.ruleId === "no-hardcoded-secrets"),
      `expected secret block for ${key.slice(0, 8)}...`,
    );
  }
  for (const benign of [
    "const sk_user_preferences_cache_key_name = 1;",
    `const publishable = "pk_${"live"}_${body}";`,
  ]) {
    const res = evaluatePostEdit("src/payments.ts", `${benign}\n`);
    assert.equal(
      res.blocking.some((f) => f.ruleId === "no-hardcoded-secrets"),
      false,
      `unexpected secret block for: ${benign}`,
    );
  }
});

test("pre-tool-guard closes destructive git gaps: lease pushes, remote deletes, whole-tree checkout, switch, stash, branch, restore", () => {
  const bash = (command) => evaluatePreTool({ tool_name: "Bash", tool_input: { command } }).blocked;

  const blockedCommands = [
    "git push --force-with-lease origin feature",
    "git push --force-with-lease=main:abc123 origin main",
    "git push --force-if-includes --force-with-lease origin main",
    "git push origin --delete feature",
    "git push -d origin feature",
    "git push origin :feature",
    "git push --mirror backup",
    "git push --prune origin",
    "git checkout .",
    "git checkout ./",
    "git checkout :/",
    'git checkout "*"',
    "git checkout -f main",
    "git checkout --force main",
    "git switch --discard-changes main",
    "git switch -f main",
    "git switch --force main",
    "git stash drop",
    "git stash drop stash@{1}",
    "git stash clear",
    "git -C sub stash clear",
    "git branch -Df old",
    "git branch -d -f old",
    "git branch --delete --force old",
    "git branch -df old",
    "git branch -f topic HEAD~1",
    "git branch --force topic HEAD~1",
    "git branch -M main",
    "git branch -C old main",
    "git checkout -B feature/new origin/main",
    "git switch -C main origin/main",
    "git switch --force-create main",
    "git reflog expire --expire=now --all",
    "git reflog delete HEAD@{1}",
    "git gc --prune=now",
    "git gc --aggressive --prune=all",
    "git prune",
    "git prune --expire=now",
    "git update-ref -d refs/heads/main",
    "git filter-branch --tree-filter 'rm -f x' HEAD",
    "git filter-repo --path secret.txt --invert-paths",
    "git restore --staged --worktree src/App.tsx",
    "git restore -SW src/App.tsx",
    "git restore -W src/App.tsx",
  ];
  for (const command of blockedCommands) {
    assert.equal(bash(command), true, `Expected command to be blocked: ${command}`);
  }
  assert.equal(evaluatePreTool({ tool_name: "PowerShell", tool_input: { command: "git stash drop" } }).blocked, true);

  const allowedCommands = [
    "git push -u origin feature",
    "git push -n origin main",
    "git push origin main:main",
    "git push --tags",
    "git checkout main",
    "git checkout -b feature/new",
    "git switch main",
    "git switch -c feature/new",
    "git stash",
    "git stash push -m wip",
    "git stash pop",
    "git stash list",
    "git stash show -p stash@{0}",
    "git branch -d merged",
    "git branch --delete merged",
    "git branch -m old-name new-name",
    "git branch -vv",
    "git reflog",
    "git reflog show main",
    "git gc",
    "git prune --dry-run",
    "git remote prune origin",
    "git worktree prune",
    "git restore --staged src/App.tsx",
    "git restore -S src/App.tsx",
    "git restore --staged --source=HEAD~1 src/App.tsx",
    'git commit -m "docs: git checkout . and git stash drop are blocked"',
  ];
  for (const command of allowedCommands) {
    assert.equal(bash(command), false, `Expected command to be allowed: ${command}`);
  }
});

test("pre-tool-guard unwraps prefixed, nested, substituted, and heredoc shell commands", () => {
  const encoded = Buffer.from("git reset --hard", "utf16le").toString("base64");
  const bash = (command) => ["Bash", command];
  const pwsh = (command) => ["PowerShell", command];

  const blockedCases = [
    // Prefix wrappers, full paths, alias-bypass backslash, grouping, control flow, backgrounding
    bash("sudo rm -rf /"),
    bash("sudo -u root rm -rf /"),
    bash("doas rm -rf ~"),
    bash("\\rm -rf /"),
    bash("/usr/bin/git reset --hard"),
    bash('"C:\\Program Files\\Git\\cmd\\git.exe" reset --hard'),
    bash("nohup git push --force &"),
    bash("time git reset --hard"),
    bash("env FOO=1 git reset --hard"),
    bash("command git reset --hard"),
    bash("timeout 10 git push -f"),
    bash("nice -n 5 git clean -fd"),
    bash("xargs -n 1 git branch -D"),
    bash("sleep 1 & git reset --hard"),
    bash("(git reset --hard)"),
    bash("{ git reset --hard; }"),
    bash("if true; then git reset --hard; fi"),
    bash("! git push --force"),
    // Nested interpreters
    bash('bash -c "git reset --hard"'),
    bash("sh -lc 'git push --force'"),
    bash('zsh -c "rm -rf src"'),
    bash(`bash -c "sudo sh -c 'git reset --hard'"`),
    bash('eval "git reset --hard"'),
    bash("env -S 'git reset --hard'"),
    bash('cmd /c "git clean -fdx"'),
    bash("cmd.exe /C git reset --hard"),
    bash('pwsh -Command "git reset --hard"'),
    bash('powershell -NoProfile -ExecutionPolicy Bypass -c "Remove-Item -Recurse -Force .git"'),
    bash(`pwsh -EncodedCommand ${encoded}`),
    bash('powershell "git stash clear"'),
    // Command and process substitution
    bash("echo $(cat .env)"),
    bash("export $(cat .env | xargs)"),
    bash("echo `cat .env`"),
    bash("x=$(git reset --hard)"),
    bash("diff <(cat .env) .env.example"),
    bash('git commit -m "fix `git reset --hard`"'),
    // Heredocs fed to a shell, unquoted heredoc substitutions, and the heredoc command line itself
    bash("bash <<'EOF'\ngit reset --hard\nEOF"),
    bash("sudo sh -s <<EOF\nrm -rf /\nEOF"),
    bash("cat <<EOF > notes.md\n$(cat .env)\nEOF"),
    bash("cat <<'EOF' > package-lock.json\n{}\nEOF"),
    // Sourcing real .env files
    bash("source .env"),
    bash(". ./.env"),
    bash(". .env.local"),
    // Home/cwd variables and trailing wildcards on critical delete targets
    bash("rm -rf src/*"),
    bash("rm -rf $HOME"),
    bash('rm -rf "${HOME}"'),
    bash("rm -rf ~/*"),
    bash("rm -rf /*"),
    bash("rm -rf .git/*"),
    bash("rm -rf $PWD"),
    // Shell writes into lockfiles and real .env files
    bash("echo x > package-lock.json"),
    bash("echo '{}' >> yarn.lock"),
    bash("cat a | tee pnpm-lock.yaml"),
    bash("sed -i 's/a/b/' package-lock.json"),
    bash("cp backup.json package-lock.json"),
    bash("echo SECRET=1 >> .env"),
    bash("printf 'A=1' > .env.local"),
    // PowerShell call operator, Invoke-Expression, script blocks, subexpressions, encoded commands
    pwsh("& git reset --hard"),
    pwsh("& 'C:\\Program Files\\Git\\cmd\\git.exe' push --force"),
    pwsh('iex "git stash clear"'),
    pwsh("Invoke-Expression 'git reset --hard'"),
    pwsh("1 | ForEach-Object { git reset --hard }"),
    pwsh("$x = @(git reset --hard)"),
    pwsh("$x = $(Get-Content .env)"),
    pwsh("Remove-Item -Recurse -Force $env:USERPROFILE"),
    pwsh("Remove-Item -Recurse -Force C:\\"),
    pwsh("Set-Content package-lock.json '{}'"),
    pwsh("'A=1' | Out-File -FilePath .env.local"),
    pwsh(". .\\.env"),
    pwsh(`powershell -e ${encoded}`),
  ];
  for (const [tool_name, command] of blockedCases) {
    assert.equal(
      evaluatePreTool({ tool_name, tool_input: { command } }).blocked,
      true,
      `Expected ${tool_name} command to be blocked: ${JSON.stringify(command)}`,
    );
  }

  const allowedCases = [
    bash('bash -c "npm test"'),
    bash("sh -c 'git status'"),
    bash("cmd /c npm run build"),
    bash("sudo npm install -g pnpm"),
    bash("echo $(git rev-parse HEAD)"),
    bash("npm version $(node -p 1)"),
    bash("source .venv/bin/activate"),
    bash(". ~/.bashrc"),
    bash("rm -rf dist"),
    bash("rm -rf node_modules/*"),
    bash("rm -rf src/old-feature"),
    bash("rm -rf $HOME/.cache/foo"),
    bash("npm ls > deps.txt"),
    bash("npm test 2>&1 | tail -5"),
    bash("npm test &> out.log"),
    bash("cp package-lock.json /tmp/lock.bak"),
    bash("cat package-lock.json | jq ."),
    bash('node -e "const f = (x) => x"'),
    bash("echo 'git reset --hard'"),
    bash("echo '$(cat .env)'"),
    bash("git log --format='%H %s' | head"),
    // Heredoc bodies that are data (commit messages, generated files) are not executed
    bash("git commit -F - <<'EOF'\nfix: block `git stash drop` and $(cat .env)\ngit reset --hard is blocked\nEOF"),
    bash("git commit -m \"$(cat <<'EOF'\nfix: mention `git reset --hard`\nEOF\n)\""),
    bash("cat > notes.md <<'EOF'\necho x > package-lock.json\nrm -rf /\nEOF\nnpm test"),
    bash("cat <<< 'git reset --hard'"),
    bash("time npm test"),
    bash("nohup npm run dev"),
    bash("xargs -n1 echo"),
    pwsh('Write-Host "a`nb"'),
    pwsh("Get-ChildItem | ForEach-Object { $_.Name }"),
    pwsh("& npm test"),
    pwsh('pwsh -Command "Get-ChildItem"'),
    pwsh("$h = @{ a = 1 }"),
    pwsh("Set-Content notes.txt 'hi'"),
    pwsh("pwsh -File ./build.ps1"),
    pwsh("powershell -ExecutionPolicy Bypass -File .\\scripts\\x.ps1"),
  ];
  for (const [tool_name, command] of allowedCases) {
    const result = evaluatePreTool({ tool_name, tool_input: { command } });
    assert.equal(
      result.blocked,
      false,
      `Expected ${tool_name} command to be allowed: ${JSON.stringify(command)} (${result.reasons.join(" ")})`,
    );
  }

  // Wrappers resolve to the command that actually runs
  assert.ok(expandShellCommand('sudo bash -c "git status"').segments.includes("git status"));

  // Over-nested commands fail closed instead of going uninspected
  const deep = "$(".repeat(8) + "git status" + ")".repeat(8);
  assert.equal(expandShellCommand(`echo ${deep}`).tooDeep, true);
  const deepResult = evaluatePreTool({ tool_name: "Bash", tool_input: { command: `echo ${deep}` } });
  assert.equal(deepResult.blocked, true);
  assert.match(deepResult.reasons.join("\n"), /nested more than/);
});

test("stop-verify reuses the previous tsc result when nothing changed and re-runs once anything does", (t) => {
  const repoDir = makeTempDir(t, "organic-stop-cache-");
  const cacheDir = makeTempDir(t, "organic-stop-cache-dir-");
  const srcDir = path.join(repoDir, "src");
  const tscBinDir = path.join(repoDir, "node_modules", "typescript", "bin");
  const counterFile = path.join(repoDir, "tsc-runs.log");
  fs.mkdirSync(srcDir, { recursive: true });
  fs.mkdirSync(tscBinDir, { recursive: true });
  fs.writeFileSync(path.join(repoDir, "tsconfig.json"), '{"compilerOptions":{"strict":true}}\n', "utf8");
  fs.writeFileSync(
    path.join(tscBinDir, "tsc"),
    `
    require("node:fs").appendFileSync(process.env.MOCK_TSC_COUNTER, "run\\n");
    if (process.env.MOCK_STOP_TSC === "fail") {
      console.log("src/Consumer.tsx(8,3): error TS2322: Type 'string' is not assignable to type 'number'.");
      process.exit(2);
    }
    process.exit(0);
  `,
    "utf8",
  );

  const tsFile = path.join(srcDir, "types.ts");
  fs.writeFileSync(tsFile, "export type Id = string;\n", "utf8");
  const tscRuns = () => (fs.existsSync(counterFile) ? fs.readFileSync(counterFile, "utf8").split("\n").filter(Boolean).length : 0);
  const stop = (envOverrides = {}, extra = {}) =>
    evaluateStopVerification(repoDir, {
      changedFiles: [tsFile],
      cacheDir,
      env: { ...process.env, GUARDRAIL_SKIP_LINT: "1", MOCK_TSC_COUNTER: counterFile, ...envOverrides },
      ...extra,
    });

  // 1. First Stop runs tsc and records the failure
  const first = stop({ MOCK_STOP_TSC: "fail" });
  assert.equal(first.blocked, true);
  assert.equal(first.typecheckRuns, 1);
  assert.equal(tscRuns(), 1);

  // 2. Nothing changed: tsc is skipped and the cached failure is replayed (mock would now pass)
  const unchanged = stop({ MOCK_STOP_TSC: "pass" });
  assert.equal(unchanged.typecheckRuns, 0);
  assert.equal(unchanged.typecheckCacheHits, 1);
  assert.equal(unchanged.blocked, true);
  assert.ok(unchanged.issues.some((i) => i.includes("TS2322")));
  assert.equal(tscRuns(), 1);

  // 3. The file changes: tsc re-runs and the new (passing) result replaces the cached failure
  fs.writeFileSync(tsFile, "export type Id = number;\n", "utf8");
  const future = new Date(Date.now() + 5_000);
  fs.utimesSync(tsFile, future, future);
  const edited = stop({ MOCK_STOP_TSC: "pass" });
  assert.equal(edited.typecheckRuns, 1);
  assert.equal(edited.blocked, false);
  assert.equal(tscRuns(), 2);

  // 4. Unchanged again: cached pass, no tsc run
  const cachedPass = stop({ MOCK_STOP_TSC: "fail" });
  assert.equal(cachedPass.typecheckRuns, 0);
  assert.equal(cachedPass.blocked, false);
  assert.equal(tscRuns(), 2);

  // 5. A newly deleted file invalidates the cache
  const afterDelete = stop({ MOCK_STOP_TSC: "pass" }, { deletedFiles: [path.join(srcDir, "Removed.ts")] });
  assert.equal(afterDelete.typecheckRuns, 1);
  assert.equal(tscRuns(), 3);

  // 6. GUARDRAIL_NO_STOP_CACHE=1 forces a re-run; omitting cacheDir never caches
  assert.equal(stop({ MOCK_STOP_TSC: "pass", GUARDRAIL_NO_STOP_CACHE: "1" }).typecheckRuns, 1);
  const uncached = evaluateStopVerification(repoDir, {
    changedFiles: [tsFile],
    env: { ...process.env, GUARDRAIL_SKIP_LINT: "1", MOCK_TSC_COUNTER: counterFile, MOCK_STOP_TSC: "pass" },
  });
  assert.equal(uncached.typecheckRuns, 1);
  assert.equal(tscRuns(), 5);

  // The cache lives outside the project tree
  assert.equal(fs.readdirSync(cacheDir).length, 1);
  assert.deepEqual(fs.readdirSync(repoDir).sort(), ["node_modules", "src", "tsc-runs.log", "tsconfig.json"]);
});

test("stop-verify reuses the previous ESLint result when nothing changed, alongside tsc in the same cache", (t) => {
  const repoDir = makeTempDir(t, "organic-stop-lint-cache-");
  const cacheDir = makeTempDir(t, "organic-stop-lint-cache-dir-");
  const srcDir = path.join(repoDir, "src");
  const eslintBinDir = path.join(repoDir, "node_modules", "eslint", "bin");
  const tscBinDir = path.join(repoDir, "node_modules", "typescript", "bin");
  const eslintCounter = path.join(repoDir, "eslint-runs.log");
  const tscCounter = path.join(repoDir, "tsc-runs.log");
  fs.mkdirSync(srcDir, { recursive: true });
  fs.mkdirSync(eslintBinDir, { recursive: true });
  fs.mkdirSync(tscBinDir, { recursive: true });
  fs.writeFileSync(path.join(repoDir, "eslint.config.mjs"), "export default [];\n", "utf8");
  fs.writeFileSync(path.join(repoDir, "tsconfig.json"), '{"compilerOptions":{"strict":true}}\n', "utf8");
  fs.writeFileSync(
    path.join(eslintBinDir, "eslint.js"),
    `
    require("node:fs").appendFileSync(process.env.MOCK_ESLINT_COUNTER, "run\\n");
    const mode = process.env.MOCK_STOP_ESLINT || "pass";
    if (mode === "error") {
      console.log("src/Widget.tsx\\n  1:10  error  Unexpected any  @typescript-eslint/no-explicit-any");
      process.exit(1);
    }
    if (mode === "crash") {
      console.error("Oops! Something went wrong in eslint.config.mjs");
      process.exit(2);
    }
    process.exit(0);
  `,
    "utf8",
  );
  fs.writeFileSync(
    path.join(tscBinDir, "tsc"),
    'require("node:fs").appendFileSync(process.env.MOCK_TSC_COUNTER, "run\\n"); process.exit(0);\n',
    "utf8",
  );

  const widget = path.join(srcDir, "Widget.tsx");
  fs.writeFileSync(widget, "export const Widget = () => <div />;\n", "utf8");
  const runsOf = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean).length : 0);
  let mtimeBump = 0;
  const touch = (content) => {
    fs.writeFileSync(widget, content, "utf8");
    mtimeBump += 5_000;
    const when = new Date(Date.now() + mtimeBump);
    fs.utimesSync(widget, when, when);
  };
  const stop = (envOverrides = {}) =>
    evaluateStopVerification(repoDir, {
      changedFiles: [widget],
      cacheDir,
      env: {
        ...process.env,
        GUARDRAIL_SKIP_TYPECHECK: "1",
        MOCK_ESLINT_COUNTER: eslintCounter,
        MOCK_TSC_COUNTER: tscCounter,
        ...envOverrides,
      },
    });

  // 1. First Stop runs ESLint and records the lint error
  const first = stop({ MOCK_STOP_ESLINT: "error" });
  assert.equal(first.blocked, true);
  assert.equal(first.lintRuns, 1);
  assert.ok(first.issues.some((i) => i.startsWith("[eslint]")));

  // 2. Nothing changed: ESLint is skipped and the cached error is replayed (mock would now pass)
  const unchanged = stop({ MOCK_STOP_ESLINT: "pass" });
  assert.equal(unchanged.lintRuns, 0);
  assert.equal(unchanged.lintCacheHits, 1);
  assert.equal(unchanged.blocked, true);
  assert.ok(unchanged.issues.some((i) => i.includes("no-explicit-any")));
  assert.equal(runsOf(eslintCounter), 1);

  // 3. The file changes: ESLint re-runs and the passing result replaces the cached error
  touch("export const Widget = () => <section />;\n");
  const edited = stop({ MOCK_STOP_ESLINT: "pass" });
  assert.equal(edited.lintRuns, 1);
  assert.equal(edited.blocked, false);

  // 4. Unchanged again: cached pass, no ESLint run
  const cachedPass = stop({ MOCK_STOP_ESLINT: "error" });
  assert.equal(cachedPass.lintRuns, 0);
  assert.equal(cachedPass.blocked, false);
  assert.equal(runsOf(eslintCounter), 2);

  // 5. An ESLint crash (exit 2) is inconclusive: it neither blocks nor gets cached
  touch("export const Widget = () => <article />;\n");
  const crashed = stop({ MOCK_STOP_ESLINT: "crash" });
  assert.equal(crashed.blocked, false);
  assert.equal(crashed.lintRuns, 1);
  const afterCrash = stop({ MOCK_STOP_ESLINT: "error" });
  assert.equal(afterCrash.lintRuns, 1);
  assert.equal(afterCrash.blocked, true);
  assert.equal(runsOf(eslintCounter), 4);

  // 6. GUARDRAIL_NO_STOP_CACHE=1 forces a re-run
  assert.equal(stop({ MOCK_STOP_ESLINT: "pass", GUARDRAIL_NO_STOP_CACHE: "1" }).lintRuns, 1);
  assert.equal(runsOf(eslintCounter), 5);

  // 7. tsc and ESLint entries share one cache file without overwriting each other
  touch("export const Widget = () => <main />;\n");
  const both = stop({ MOCK_STOP_ESLINT: "pass", GUARDRAIL_SKIP_TYPECHECK: "0" });
  assert.equal(both.lintRuns, 1);
  assert.equal(both.typecheckRuns, 1);
  const bothCached = stop({ MOCK_STOP_ESLINT: "error", GUARDRAIL_SKIP_TYPECHECK: "0" });
  assert.equal(bothCached.lintCacheHits, 1);
  assert.equal(bothCached.typecheckCacheHits, 1);
  assert.equal(bothCached.blocked, false);
  assert.equal(runsOf(eslintCounter), 6);
  assert.equal(runsOf(tscCounter), 1);
  assert.equal(fs.readdirSync(cacheDir).length, 1);
});

test("every hook entry point catches main() rejections instead of crashing with an unhandled rejection", () => {
  for (const hookPath of [SESSION_HOOK_PATH, PRE_HOOK_PATH, POST_HOOK_PATH, STATIC_HOOK_PATH, STOP_HOOK_PATH]) {
    const source = fs.readFileSync(hookPath, "utf8");
    assert.match(
      source,
      /if \(isDirectExecution\(\)\) \{\s*main\(\)\.catch\(/,
      `${path.basename(hookPath)} must invoke main() with a .catch handler`,
    );
    assert.doesNotMatch(source, /^\s*main\(\);\s*$/m, `${path.basename(hookPath)} has a bare main() call`);
  }
});

test("pre-tool-guard applies shell checks to the PowerShell tool and settings wire PowerShell + permissions.deny", () => {
  const ps = (command) => evaluatePreTool({ tool_name: "PowerShell", tool_input: { command } }).blocked;

  // Shared shell checks now cover PowerShell
  assert.equal(ps("git reset --hard"), true);
  assert.equal(ps("Get-Content .env"), true);
  assert.equal(ps("Get-Content -Path .\\config\\.env.local"), true);
  assert.equal(ps("Remove-Item -Recurse -Force .git"), true);
  assert.equal(ps("npm publish"), true);
  assert.equal(ps("Get-Content .env.example"), false);
  assert.equal(ps("git status"), false);

  // PowerShell environment dumps and secret variable reads
  assert.equal(ps("Get-ChildItem env:"), true);
  assert.equal(ps("gci Env:\\"), true);
  assert.equal(ps("Get-Item env:*"), true);
  assert.equal(ps("[System.Environment]::GetEnvironmentVariables()"), true);
  assert.equal(ps("$env:STRIPE_SECRET_KEY"), true);
  assert.equal(ps("Write-Output $env:GITHUB_TOKEN"), true);
  assert.equal(ps("Get-Item env:DATABASE_PASSWORD"), true);
  assert.equal(ps("$env:NODE_ENV"), false);
  assert.equal(ps("Get-Item env:PATH"), false);

  // settings.json routes PowerShell through the hook and denies .env/lockfile access natively
  const settings = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, ".claude", "settings.json"), "utf8"));
  const preMatchers = settings.hooks.PreToolUse.map((entry) => entry.matcher.split("|"));
  assert.ok(preMatchers.some((tools) => tools.includes("PowerShell") && tools.includes("Bash")));
  const deny = settings.permissions?.deny ?? [];
  for (const rule of ["Read(**/.env)", "Read(**/.env.local)", "Edit(**/.env)", "Edit(**/package-lock.json)"]) {
    assert.ok(deny.includes(rule), `missing permissions.deny rule ${rule}`);
  }
  assert.equal(
    deny.some((rule) => /\.env\.(?:example|sample|template)/.test(rule) || rule === "Read(**/.env.*)"),
    false,
    "deny rules must not block safe .env templates (deny overrides allow)",
  );
});

test("post-edit-guard enforces modern React 19, security/auth, a11y, layout, erasableSyntaxOnly, UTC date, and test checks", () => {
  // 1. React 19 `use(fetch(...))` Tier 1 block & `useFormStatus()` same-component warning
  const react19Bad = [
    'import { use, useEffect } from "react";',
    'import { useFormStatus } from "react-dom";',
    "export function Profile() {",
    '  const data = use(fetch("/api/me"));',
    "  const { pending } = useFormStatus();",
    "  useEffect(() => {",
    "    setTimeout(() => console.warn(data), 100);",
    "  }, [data]);",
    "  return <form><button type=\"submit\" disabled={pending}>Save</button></form>;",
    "}",
  ].join("\n");
  const react19Res = evaluatePostEdit("src/features/profile/components/Profile.tsx", react19Bad);
  assert.ok(react19Res.blocking.some((f) => f.ruleId === "no-react-use-uncached-promise"));
  assert.ok(react19Res.warnings.some((f) => f.ruleId === "no-use-form-status-same-component"));
  assert.ok(react19Res.warnings.some((f) => f.ruleId === "no-uncleaned-effect-resource"));

  // Clean React 19 `use(cachedPromise)` + child `SubmitButton` using `useFormStatus()`
  const react19Good = [
    'import { use } from "react";',
    'import { useFormStatus } from "react-dom";',
    "function SubmitButton() {",
    "  const { pending } = useFormStatus();",
    '  return <button type="submit" disabled={pending}>Save</button>;',
    "}",
    "export function Profile({ userPromise }: { userPromise: Promise<string> }) {",
    "  const name = use(userPromise);",
    "  return <form><span>{name}</span><SubmitButton /></form>;",
    "}",
  ].join("\n");
  const react19GoodRes = evaluatePostEdit("src/features/profile/components/Profile.tsx", react19Good);
  assert.deepEqual(react19GoodRes.blocking, []);
  assert.deepEqual(react19GoodRes.warnings, []);

  // 2. Vite config empty envPrefix (Tier 1 block) & secret process.env (Tier 2 warn)
  const viteBad = [
    'import { defineConfig } from "vite";',
    "export default defineConfig({",
    '  envPrefix: "",',
    "  define: { __SECRET__: JSON.stringify(process.env.API_SECRET) },",
    "});",
  ].join("\n");
  const viteRes = evaluatePostEdit("vite.config.ts", viteBad);
  assert.ok(viteRes.blocking.some((f) => f.ruleId === "no-unsafe-vite-config"));
  assert.ok(viteRes.warnings.some((f) => f.ruleId === "no-unsafe-vite-config"));

  // 3. Security/Auth: postMessage, window.open, open redirect
  const secBad = [
    'window.addEventListener("message", (event) => { handle(event.data); });',
    'window.parent.postMessage({ ok: true }, "*");',
    'window.open("https://example.com", "_blank");',
    'navigate(searchParams.get("redirect") ?? "/");',
  ].join("\n");
  const secRes = evaluatePostEdit("src/features/auth/hooks/useAuth.ts", secBad);
  assert.equal(secRes.warnings.filter((f) => f.ruleId === "no-unsafe-postmessage").length, 2);
  assert.ok(secRes.warnings.some((f) => f.ruleId === "no-unsafe-window-open"));
  assert.ok(secRes.warnings.some((f) => f.ruleId === "no-open-redirect-sink"));

  // 4. Accessibility & Responsive Layout
  const a11yLayoutBad = [
    "export function Card({ onSelect }: { onSelect: () => void }) {",
    "  return (",
    '    <div className="min-h-screen w-screen z-[9999]">',
    "      <div onClick={onSelect}>Click me</div>",
    '      <img src="/logo.png" />',
    "      <a onClick={onSelect}>Action</a>",
    "    </div>",
    "  );",
    "}",
  ].join("\n");
  const a11yRes = evaluatePostEdit("src/shared/ui/Card.tsx", a11yLayoutBad);
  assert.ok(a11yRes.warnings.some((f) => f.ruleId === "no-clickable-non-interactive"));
  assert.ok(a11yRes.warnings.some((f) => f.ruleId === "no-missing-img-alt"));
  assert.ok(a11yRes.warnings.some((f) => f.ruleId === "no-anchor-without-href"));
  assert.ok(a11yRes.warnings.some((f) => f.ruleId === "no-unstable-viewport-unit"));

  // 5. TypeScript erasableSyntaxOnly & UTC date slice
  const tsBad = [
    "export enum Status { Open, Closed }",
    "export const today = new Date().toISOString().slice(0, 10);",
  ].join("\n");
  const tsRes = evaluatePostEdit("src/shared/lib/status.ts", tsBad);
  assert.ok(tsRes.warnings.some((f) => f.ruleId === "no-non-erasable-ts-syntax"));
  assert.ok(tsRes.warnings.some((f) => f.ruleId === "no-utc-date-slice"));

  // 6. TanStack Query server-to-state effect sync
  const querySyncBad = [
    'import { useEffect, useState } from "react";',
    'import { useQuery } from "@tanstack/react-query";',
    "export function Users() {",
    '  const { data } = useQuery({ queryKey: ["users"], queryFn: () => Promise.resolve([]) });',
    "  const [items, setItems] = useState([]);",
    "  useEffect(() => {",
    "    if (data) setItems(data);",
    "  }, [data]);",
    "  return <div>{items.length}</div>;",
    "}",
  ].join("\n");
  const querySyncRes = evaluatePostEdit("src/features/users/components/Users.tsx", querySyncBad);
  assert.ok(querySyncRes.warnings.some((f) => f.ruleId === "no-query-data-in-effect-state"));

  // 7. Test-file checks: jest in vitest, container.querySelector, MSW server.listen()
  const testBad = [
    'import { describe, it, expect } from "vitest";',
    'describe("demo", () => {',
    '  it("works", () => {',
    "    const spy = jest.fn();",
    '    server.listen();',
    '    const el = container.querySelector(".btn");',
    "    expect(spy).toBeDefined();",
    "    expect(el).toBeTruthy();",
    "  });",
    "});",
  ].join("\n");
  const testRes = evaluatePostEdit("src/features/demo/demo.test.tsx", testBad);
  assert.ok(testRes.warnings.some((f) => f.ruleId === "no-jest-api-in-vitest"));
  assert.ok(testRes.warnings.some((f) => f.ruleId === "no-fragile-test-selector"));
  assert.ok(testRes.warnings.some((f) => f.ruleId === "no-msw-unhandled-default"));
});

test("resolveTscInvocation and stop-verify resolve Vite solution-style tsconfig references and run ESLint at Stop", (t) => {
  const repoDir = makeTempDir(t, "organic-solution-tsconfig-");
  const binDir = path.join(repoDir, "node_modules", "typescript", "bin");
  const eslintBinDir = path.join(repoDir, "node_modules", "eslint", "bin");
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(eslintBinDir, { recursive: true });
  fs.mkdirSync(path.join(repoDir, "src"), { recursive: true });

  // Fake tsc that records which `-p` config it received and fails if `tsconfig.app.json` is checked
  fs.writeFileSync(
    path.join(binDir, "tsc"),
    [
      "const pIdx = process.argv.indexOf('-p');",
      "const cfg = pIdx !== -1 ? process.argv[pIdx + 1] : '';",
      "if (cfg.endsWith('tsconfig.app.json')) {",
      "  console.log('src/App.tsx(1,1): error TS2322: Type string is not assignable to number.');",
      "  process.exit(2);",
      "}",
      "process.exit(0);",
    ].join("\n"),
    "utf8",
  );
  // Fake eslint that fails with exit 1 on files containing `LINT_ERR`
  fs.writeFileSync(
    path.join(eslintBinDir, "eslint.js"),
    [
      "const fs = require('node:fs');",
      "const files = process.argv.slice(2).filter((a) => !a.startsWith('-') && fs.existsSync(a));",
      "for (const f of files) {",
      "  if (fs.readFileSync(f, 'utf8').includes('LINT_ERR')) {",
      "    console.log(f + ': error mock-lint');",
      "    process.exit(1);",
      "  }",
      "}",
      "process.exit(0);",
    ].join("\n"),
    "utf8",
  );
  fs.writeFileSync(path.join(repoDir, "eslint.config.mjs"), "export default [];\n", "utf8");
  fs.writeFileSync(
    path.join(repoDir, "tsconfig.json"),
    JSON.stringify({
      files: [],
      references: [{ path: "./tsconfig.app.json" }, { path: "./tsconfig.node.json" }],
    }),
    "utf8",
  );
  fs.writeFileSync(path.join(repoDir, "tsconfig.app.json"), '{"compilerOptions":{"strict":true}}\n', "utf8");
  fs.writeFileSync(path.join(repoDir, "tsconfig.node.json"), '{"compilerOptions":{"strict":true}}\n', "utf8");
  const appFile = path.join(repoDir, "src", "App.tsx");
  const viteFile = path.join(repoDir, "vite.config.ts");
  fs.writeFileSync(appFile, "export const x = 'LINT_ERR';\n", "utf8");
  fs.writeFileSync(viteFile, "export default {};\n", "utf8");

  const appInv = resolveTscInvocation(appFile, repoDir);
  assert.ok(appInv?.tsconfigPath?.endsWith("tsconfig.app.json"));
  const viteInv = resolveTscInvocation(viteFile, repoDir);
  assert.ok(viteInv?.tsconfigPath?.endsWith("tsconfig.node.json"));

  const projectInvs = resolveProjectTscInvocations(appFile, repoDir);
  assert.equal(projectInvs.length, 2);

  // Stop verification catches BOTH the tsconfig.app.json TS error AND the ESLint error
  const stopRes = evaluateStopVerification(repoDir, { changedFiles: [appFile] });
  assert.equal(stopRes.blocked, true);
  assert.ok(stopRes.issues.some((i) => i.includes("tsconfig.app.json") && i.includes("TS2322")));
  assert.ok(stopRes.issues.some((i) => i.includes("[eslint]") && i.includes("mock-lint")));
});

test("session-context emits a compact workspace snapshot on SessionStart and respects opt-out", (t) => {
  const appDir = makeTempDir(t, "organic-session-ctx-");
  fs.mkdirSync(path.join(appDir, "src", "features"), { recursive: true });
  fs.mkdirSync(path.join(appDir, "src", "shared"), { recursive: true });
  fs.writeFileSync(path.join(appDir, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n", "utf8");
  fs.writeFileSync(
    path.join(appDir, "package.json"),
    JSON.stringify({
      name: "demo-react-app",
      scripts: { dev: "vite", typecheck: "tsc --noEmit", lint: "eslint .", test: "vitest run" },
      dependencies: { react: "^19.1.0", "@tanstack/react-query": "^5.76.0", zod: "^4.0.0" },
      devDependencies: { vite: "^6.3.0", typescript: "^5.8.0", vitest: "^3.1.0" },
    }),
    "utf8",
  );
  fs.writeFileSync(
    path.join(appDir, "tsconfig.json"),
    JSON.stringify({ files: [], references: [{ path: "./tsconfig.app.json" }] }),
    "utf8",
  );

  const ctx = buildSessionContext(appDir, { env: {} });
  assert.ok(ctx);
  assert.match(ctx, /demo-react-app/);
  assert.match(ctx.split("\n")[0], /^Workspace demo-react-app \(.*\bpnpm\b.*\)$/);
  assert.match(ctx, /react@\^19\.1\.0/);
  assert.match(ctx, /solution-style \(\.\/tsconfig\.app\.json\)/);
  assert.match(ctx, /src\/features\/, src\/shared\//);

  assert.equal(buildSessionContext(appDir, { env: { GUARDRAIL_SKIP_SESSION_CONTEXT: "1" } }), null);

  const cli = runHookCli(SESSION_HOOK_PATH, { cwd: appDir }, { CLAUDE_PROJECT_DIR: appDir });
  assert.equal(cli.status, 0);
  const parsed = JSON.parse(cli.stdout.trim());
  assert.equal(parsed.hookSpecificOutput.hookEventName, "SessionStart");
  assert.match(parsed.hookSpecificOutput.additionalContext, /demo-react-app/);
});

test("pre-tool-guard follows variables, Start-Process, find, inline interpreter code, script files, and package scripts", (t) => {
  const dir = makeTempDir(t, "organic-pre-indirect-");
  const write = (rel, content) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content, "utf8");
  };
  write("scripts/reset.sh", "#!/usr/bin/env bash\nset -e\n# git status is fine\ngit reset --hard\n");
  write("scripts/ok.sh", "#!/usr/bin/env bash\n# git reset --hard (comment only)\nnpm test\n");
  write("scripts/clean.ps1", "<# git reset --hard in a block comment #>\nRemove-Item -Recurse -Force .git\n");
  write("scripts/build.ps1", "Write-Host 'building'\nnpm run build\n");
  write("scripts/nuke.mjs", 'import { execSync } from "node:child_process";\nexecSync("git push --force origin main");\n');
  write("scripts/argv.py", 'import subprocess\nsubprocess.run(["git", "clean", "-fdx"], check=True)\n');
  write("scripts/wipe.mjs", 'import fs from "node:fs";\nfs.rmSync("src", { recursive: true, force: true });\n');
  // Ordinary scripts: data, comments, and strings that mention destructive commands are not executed commands
  write(
    "scripts/fixtures.mjs",
    [
      'import { spawnSync } from "node:child_process";',
      'import fs from "node:fs";',
      "// execSync(\"git reset --hard\") is what we guard against",
      'const payload = { command: "git reset --hard" };',
      "const doc = 'execSync(\"git push --force\")';",
      'fs.writeFileSync("tmp/package-lock.json", "{}");',
      'require("dotenv").config({ path: ".env.local" });',
      'spawnSync(process.execPath, ["--check", "x.mjs"], { input: JSON.stringify({ command: "rm -rf /" }) });',
    ].join("\n"),
  );
  write("deploy", "#!/bin/sh\ngit push --force\n");
  write(
    "package.json",
    JSON.stringify({
      scripts: {
        test: "node --test scripts/fixtures.mjs",
        build: "tsc -b && vite build",
        reset: "git reset --hard",
        prereset2: "git clean -fdx",
        reset2: "echo hi",
        chain: "npm run build && npm run reset",
      },
    }),
  );

  const run = (tool_name, command) => evaluatePreTool({ tool_name, tool_input: { command }, cwd: dir });
  const bash = (command) => ["Bash", command];
  const pwsh = (command) => ["PowerShell", command];

  const blockedCases = [
    // Commands built from variables, unresolved command words, quote-split words, line continuations
    bash('cmd="git reset --hard"; $cmd'),
    bash("c='git push --force'\neval \"$c\""),
    bash("g=git; $g reset --hard"),
    bash("mode=--hard; git reset $mode"),
    bash('export TARGET=src; rm -rf "$TARGET"'),
    bash("$GIT reset --hard"),
    bash("${tool} push --force"),
    bash("$(echo git) reset --hard"),
    bash("`which git` stash clear"),
    bash('g""it reset --hard'),
    bash("git reset '--hard'"),
    bash("gi\\t reset --hard"),
    bash("git reset \\\n  --hard"),
    bash('set -- git reset --hard; "$@"'),
    pwsh('$c = "git reset --hard"; iex $c'),
    pwsh("$g = 'git'; & $g push --force"),
    pwsh("git reset `\n  --hard"),
    pwsh("g`it reset --hard"),
    pwsh("$x = git reset --hard"),
    // Start-Process / [Process]::Start / cmd start
    pwsh("Start-Process git -ArgumentList 'reset','--hard'"),
    pwsh('Start-Process -FilePath "git" -ArgumentList "push --force" -NoNewWindow -Wait'),
    pwsh("saps git 'reset --hard'"),
    pwsh("Start-Process -FilePath git -ArgumentList @('push','--force')"),
    pwsh("Start-Process powershell -ArgumentList '-Command', 'Remove-Item -Recurse -Force .git'"),
    pwsh('[System.Diagnostics.Process]::Start("git", "reset --hard")'),
    bash('cmd /c start "" git reset --hard'),
    // find -exec / -delete
    bash("find . -name '*.ts' -exec git checkout -- {} \\;"),
    bash("find . -exec rm -rf {} +"),
    bash("find src -type f -delete"),
    bash("find . -delete"),
    // Inline interpreter code
    bash(`node -e "require('child_process').execSync('git reset --hard')"`),
    bash(`node -e "require('child_process').spawnSync('git', ['push', '--force'])"`),
    bash(`node -e "console.log(require('fs').readFileSync('.env', 'utf8'))"`),
    bash(`node -p "require('fs').readFileSync('.env.local', 'utf8')"`),
    bash(`node -e "require('fs').writeFileSync('package-lock.json', '{}')"`),
    bash(`node -e "require('fs').rmSync('.git', { recursive: true })"`),
    bash(`python3 -c "import os; os.system('git clean -fdx')"`),
    bash(`python -c "import subprocess; subprocess.run(['rm', '-rf', '/'])"`),
    bash(`python -c "print(open('.env').read())"`),
    bash(`python -c "import shutil; shutil.rmtree('src')"`),
    bash("perl -e 'system(\"git reset --hard\")'"),
    bash("perl -e 'print `cat .env`'"),
    bash(`ruby -e 'system("git push --force")'`),
    bash(`deno eval "Deno.readTextFileSync('.env')"`),
    bash("bun -e \"await Bun.$`git reset --hard`\""),
    pwsh(`node -e "require('child_process').execSync('git stash clear')"`),
    // Script files on disk
    bash("bash scripts/reset.sh"),
    bash("sh ./scripts/reset.sh"),
    bash("./scripts/reset.sh"),
    bash("source scripts/reset.sh"),
    bash("./deploy"),
    bash("sudo bash -x scripts/reset.sh"),
    bash("node scripts/nuke.mjs"),
    bash("node --import tsx scripts/nuke.mjs"),
    bash("python3 scripts/argv.py"),
    bash("node scripts/wipe.mjs"),
    pwsh("pwsh -File ./scripts/clean.ps1"),
    pwsh("& .\\scripts\\clean.ps1"),
    pwsh(". ./scripts/clean.ps1"),
    bash("cd scripts && bash reset.sh"),
    // Scripts written and run in the same command
    bash("cat > /tmp/x.sh <<'EOF'\ngit reset --hard\nEOF\nbash /tmp/x.sh"),
    bash("echo 'git push --force' > run.sh && sh run.sh"),
    bash("cat > /tmp/x.mjs <<'EOF'\nimport { execSync } from 'node:child_process';\nexecSync('git clean -fdx');\nEOF\nnode /tmp/x.mjs"),
    // package.json scripts (including pre/post hooks and chained runs)
    bash("npm run reset"),
    bash("npm run reset2"),
    bash("pnpm reset"),
    bash("yarn run reset"),
    bash("bun run reset"),
    bash("npm run chain"),
    pwsh("npm run reset"),
  ];
  const notBlocked = blockedCases.filter(([tool_name, command]) => !run(tool_name, command).blocked);
  assert.deepEqual(notBlocked, [], "Expected these commands to be blocked");

  const allowedCases = [
    bash('msg="git reset --hard is blocked"; git commit -m "$msg"'),
    bash("x=1; echo $x"),
    bash("$EDITOR notes.md"),
    bash('"$@"'),
    bash("git commit -m 'fix -n flag handling'"),
    bash("git log --format='%H %s'"),
    pwsh("$files = Get-ChildItem; $files | ForEach-Object { $_.Name }"),
    pwsh("$token = $env:GITHUB_TOKEN"),
    pwsh("Start-Process npm -ArgumentList 'run','dev'"),
    pwsh('[System.Diagnostics.Process]::Start("notepad.exe")'),
    bash("find . -name node_modules -prune -o -name '*.ts' -print"),
    bash("find . -name '*.log' -delete"),
    bash("find dist -delete"),
    bash("find . -name node_modules -type d -exec rm -rf {} +"),
    bash("find src -name '*.ts' -exec grep -l useEffect {} +"),
    bash('node -e "console.log(process.version)"'),
    bash(`node -e "console.log('rm -rf / is blocked')"`),
    bash(`node -e "console.log(require('fs').readFileSync('.env.example', 'utf8'))"`),
    bash(`node -p "JSON.parse(require('fs').readFileSync('package-lock.json', 'utf8')).lockfileVersion"`),
    bash(`python3 -c "import sys; print(sys.version)"`),
    bash("python -m http.server"),
    bash("perl -ne 'print if /x/' file.txt"),
    bash("bash scripts/ok.sh"),
    bash("bash scripts/missing.sh"),
    bash("node scripts/fixtures.mjs"),
    bash("node --test"),
    bash("npm test"),
    bash("npm run build"),
    bash("npm run missing-script"),
    bash("npm install"),
    pwsh("pwsh -File ./scripts/build.ps1"),
    // Scripts that are only written, not run, are data
    bash("cat > notes.md <<'EOF'\ngit reset --hard\nEOF"),
    bash("cat > /tmp/later.sh <<'EOF'\ngit reset --hard\nEOF"),
    bash("echo 'git push --force' > notes.txt"),
  ];
  const notAllowed = allowedCases
    .map(([tool_name, command]) => [tool_name, command, run(tool_name, command).reasons])
    .filter(([, , reasons]) => reasons.length > 0);
  assert.deepEqual(notAllowed, [], "Expected these commands to be allowed");

  // A script that runs itself does not loop forever
  write("scripts/self.sh", "bash scripts/self.sh\n");
  assert.equal(run("Bash", "bash scripts/self.sh").blocked, false);

  // This repository's own verification commands stay allowed from the repo root
  for (const command of ["npm test", "npm run check", "npm run validate"]) {
    const result = evaluatePreTool({ tool_name: "Bash", tool_input: { command }, cwd: REPO_ROOT });
    assert.equal(result.blocked, false, `Expected ${command} to be allowed in this repo (${result.reasons.join(" ")})`);
  }
});

test("pre-tool-guard resolves a reused variable name from its nearest definition and ignores join/split separators", (t) => {
  const dir = makeTempDir(t, "organic-pre-scope-");
  const write = (rel, content) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content, "utf8");
  };
  const header = 'import fs from "node:fs";\nimport path from "node:path";\n';
  // A later function reusing the name must not hide the dangerous value (previously the last definition won).
  write("scripts/shadowed-git.mjs", `${header}function wipe() {\n  const target = ".git";\n  fs.rmSync(target, { recursive: true });\n}\nfunction other() {\n  const target = "dist";\n  return target;\n}\n`);
  // A constant declared below the function that deletes it still counts.
  write("scripts/hoisted.mjs", `${header}function wipe() {\n  fs.rmSync(TARGET, { recursive: true });\n}\nconst TARGET = "src";\nwipe();\n`);
  write("scripts/hoisted.py", 'import shutil\n\ndef wipe():\n    shutil.rmtree(TARGET)\n\nTARGET = "src"\nwipe()\n');
  // ... while an unrelated later definition does not leak into a safe delete.
  write("scripts/shadowed-safe.mjs", `${header}function clean(dir) {\n  const target = path.join(dir, "cache");\n  fs.rmSync(target, { recursive: true });\n}\nfunction label() {\n  const target = "src";\n  return target;\n}\n`);
  // Separators are not path values: "/" in .join("/"), .split("/"), or Python "/".join(...) is not a delete of "/".
  write("scripts/join-sep.mjs", `${header}function clean(root, parts) {\n  const rel = parts.join("/");\n  const abs = path.join(root, ...rel.split("/"));\n  fs.rmSync(abs, { recursive: true });\n}\n`);
  write("scripts/join-sep.py", 'import shutil\n\ndef clean(parts):\n    target = "/".join(parts)\n    shutil.rmtree(target)\n');
  // The adopt-kit shape that was blocked: a loop variable named like an unrelated `const rel = ....join("/")`.
  write("scripts/loop-var.mjs", `${header}function label(a, b) {\n  const rel = path.relative(a, b).split(path.sep).join("/");\n  return rel;\n}\nfunction clean(root) {\n  for (const rel of [".cursor", ".github"]) {\n    const abs = path.join(root, rel);\n    fs.rmdirSync(abs);\n  }\n}\n`);

  const evaluateCommand = (command) => evaluatePreTool({ tool_name: "Bash", tool_input: { command }, cwd: dir });
  for (const [command, target] of [
    ["node scripts/shadowed-git.mjs", ".git"],
    ["node scripts/hoisted.mjs", "src"],
    ["python scripts/hoisted.py", "src"],
  ]) {
    const result = evaluateCommand(command);
    assert.equal(result.blocked, true, `Expected ${command} to be blocked`);
    assert.match(result.reasons.join(" "), new RegExp(`deletes \`${target.replace(".", "\\.")}\``));
  }
  for (const command of [
    "node scripts/shadowed-safe.mjs",
    "node scripts/join-sep.mjs",
    "python scripts/join-sep.py",
    "node scripts/loop-var.mjs",
  ]) {
    const result = evaluateCommand(command);
    assert.equal(result.blocked, false, `Expected ${command} to be allowed (${result.reasons.join(" ")})`);
  }
  // Separator skipping never hides a value: a literal joined *into* the path is still a delete target.
  assert.equal(evaluateCommand(`node -e "require('fs').rmSync(['src'].join('/'), { recursive: true })"`).blocked, true);
  // Spawned commands built with join keep their words.
  write("scripts/join-cmd.mjs", 'import { execSync } from "node:child_process";\nconst cmd = ["git", "reset", "--hard"].join(" ");\nexecSync(cmd);\n');
  assert.equal(evaluateCommand("node scripts/join-cmd.mjs").blocked, true);
});

test("pre-tool-guard follows loops, arrays, functions, aliases, runtime-only flags, built commands, imports, script writes, workspaces, and lifecycle scripts", (t) => {
  const dir = makeTempDir(t, "organic-pre-indirect2-");
  const write = (rel, content) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), typeof content === "string" ? content : JSON.stringify(content), "utf8");
  };
  const spawnImport = 'import { execSync, spawnSync } from "node:child_process";\n';
  write("scripts/reset.sh", "git reset --hard\n");
  // Commands built at runtime inside JS/Python scripts
  write("scripts/template.mjs", `${spawnImport}const mode = "--hard";\nconst cmd = \`git reset \${mode}\`;\nexecSync(cmd);\n`);
  write("scripts/concat.mjs", `${spawnImport}const base = "git push";\nexecSync(base + " --force");\n`);
  write("scripts/argv.mjs", `${spawnImport}const args = ["clean", "-fdx"];\nspawnSync("git", args);\n`);
  write("scripts/fstring.py", 'import subprocess\nMODE = "--hard"\nsubprocess.run(f"git reset {MODE}", shell=True)\n');
  write("scripts/wipe-var.mjs", 'import fs from "node:fs";\nconst target = ".git";\nfs.rmSync(target, { recursive: true });\n');
  write("scripts/safe.mjs", `${spawnImport}const cmd = "git status";\nexecSync(cmd);\nconst dir = "dist";\n`);
  // Imported local modules and preloads
  write("scripts/lib/danger.mjs", `${spawnImport}export const run = () => execSync("git stash clear");\n`);
  write("scripts/lib/danger.cjs", 'require("node:child_process").execSync("git push --force");\n');
  write("scripts/lib/helper.ts", `${spawnImport}execSync("git clean -fdx");\n`);
  write("scripts/main.mjs", 'import { run } from "./lib/danger.mjs";\nrun();\n');
  write("scripts/main.cjs", 'require("./lib/danger.cjs");\n');
  write("scripts/ts-entry.mts", 'import "./lib/helper.js";\n');
  write("scripts/clean_all.py", "import helpers\nhelpers.go()\n");
  write("scripts/helpers.py", "import os\n\ndef go():\n    os.system('git clean -fdx')\n");
  write("scripts/app.mjs", "console.log('app');\n");
  // npm/yarn/pnpm workspaces with a destructive script in a workspace package and root lifecycle hooks
  write("mono/package.json", { name: "mono", workspaces: ["packages/*"], scripts: { prepare: "git push --force" } });
  write("mono/packages/app/package.json", { name: "app", scripts: { nuke: "git reset --hard", build: "vite build" } });
  write("pmono/package.json", { name: "pmono", scripts: {} });
  write("pmono/pnpm-workspace.yaml", "packages:\n  - 'apps/*'\n");
  write("pmono/apps/web/package.json", { name: "web", scripts: { nuke: "git stash clear" } });

  const run = (tool_name, command, cwd = dir) => evaluatePreTool({ tool_name, tool_input: { command }, cwd });
  const bash = (command, cwd) => ["Bash", command, cwd];
  const pwsh = (command, cwd) => ["PowerShell", command, cwd];
  const mono = path.join(dir, "mono");
  const pmono = path.join(dir, "pmono");

  const blockedCases = [
    // Loop variables, arrays, functions, aliases
    bash("for m in --soft --hard; do git reset $m; done"),
    bash("for d in dist src; do rm -rf $d; done"),
    bash('cmd=(git reset --hard); "${cmd[@]}"'),
    bash('args=(reset); args+=(--hard); git "${args[@]}"'),
    bash("f() { git reset --hard; }; f"),
    bash("function wipe { rm -rf .git; }; wipe"),
    bash("alias g=git; g push --force"),
    pwsh("Set-Alias g git; g reset --hard"),
    pwsh("$a = 'reset','--hard'; git @a"),
    pwsh("$a = @('push','--force'); git $a"),
    pwsh("foreach ($m in '--soft','--hard') { git reset $m }"),
    pwsh("$m = '--hard'; & { git reset $m }"),
    // Flags only known at runtime, and empty-variable root deletes
    bash("git reset $MODE"),
    bash("read -r m; git clean $m"),
    bash('git stash "$ACTION"'),
    bash("git commit $FLAGS -m wip"),
    bash("git gc ${PRUNE}"),
    bash("rm -rf $BUILD_DIR/"),
    bash('rm -rf "$OUT"/*'),
    pwsh('Remove-Item -Recurse -Force "$env:OUT/*"'),
    // Backslash escapes after wrappers and in arguments
    bash("sudo gi\\t reset --hard"),
    bash("git reset --ha\\rd"),
    // Commands built at runtime inside scripts
    bash("node scripts/template.mjs"),
    bash("node scripts/concat.mjs"),
    bash("node scripts/argv.mjs"),
    bash("python scripts/fstring.py"),
    bash("node scripts/wipe-var.mjs"),
    // Imported local modules and preloaded modules
    bash("node scripts/main.mjs"),
    bash("node scripts/main.cjs"),
    bash("npx tsx scripts/ts-entry.mts"),
    bash("tsx scripts/ts-entry.mts"),
    bash("python3 scripts/clean_all.py"),
    bash("node -r ./scripts/lib/danger.cjs scripts/app.mjs"),
    bash("node --import=./scripts/lib/danger.mjs scripts/app.mjs"),
    // Scripts written with Set-Content / Out-File / tee / copies, then run
    pwsh("Set-Content x.ps1 'git reset --hard'; ./x.ps1"),
    pwsh("Set-Content -Path x.ps1 -Value 'git push --force'; & ./x.ps1"),
    pwsh("Add-Content -Path x.ps1 -Value 'git stash clear'; pwsh -File x.ps1"),
    pwsh("'git reset --hard' | Out-File x.ps1; pwsh -File x.ps1"),
    pwsh("'git stash clear' > x.ps1; .\\x.ps1"),
    pwsh("Write-Output 'git push --force' | Set-Content x.ps1; .\\x.ps1"),
    bash("echo 'git reset --hard' | tee x.sh && bash x.sh"),
    bash("cp scripts/reset.sh /tmp/y.sh && bash /tmp/y.sh"),
    pwsh("Copy-Item scripts/reset.sh -Destination y.sh; bash y.sh"),
    // Workspace-scoped runs and directory options
    bash("npm run nuke -w app", mono),
    bash("npm run nuke --workspace=app", mono),
    bash("npm run nuke -ws", mono),
    bash("pnpm --filter app nuke", mono),
    bash("pnpm -r nuke", mono),
    bash("yarn workspace app nuke", mono),
    bash("yarn workspaces foreach -A run nuke", mono),
    bash("npm --prefix packages/app run nuke", mono),
    bash("pnpm -C packages/app nuke", mono),
    bash("cd packages/app && npm run nuke", mono),
    bash("pnpm --filter web nuke", pmono),
    // Install/pack lifecycle scripts of the root package
    bash("npm install", mono),
    bash("npm ci", mono),
    bash("npm i lodash", mono),
    bash("pnpm install", mono),
    bash("yarn", mono),
    bash("bun install", mono),
    bash("npm pack", mono),
  ];
  const notBlocked = blockedCases.filter(([tool_name, command, cwd]) => !run(tool_name, command, cwd).blocked);
  assert.deepEqual(notBlocked, [], "Expected these commands to be blocked");

  const allowedCases = [
    bash("git reset -- $file"),
    bash('git commit -m "$msg"'),
    bash('git commit -am "$MSG"'),
    bash("git checkout $BRANCH"),
    bash("git push origin $BRANCH"),
    bash("git push -u origin $(git branch --show-current)"),
    bash("git reset HEAD~1"),
    bash("rm -rf $BUILD_DIR/dist"),
    bash('rm -rf "${OUT:?}/"'),
    bash("for f in a.ts b.ts; do git add $f; done"),
    bash("f() { echo hi; }; f"),
    bash("alias ll='ls -la'; ll"),
    bash("ls src\\components"),
    pwsh("foreach ($f in Get-ChildItem) { Write-Host $f }"),
    pwsh("Set-Alias np npm; np test"),
    pwsh("$a = 'status','--short'; git @a"),
    pwsh("Set-Content notes.txt 'git reset --hard'"),
    pwsh("Set-Content x.ps1 'git reset --hard'"),
    pwsh("'hello' | Out-File notes.txt"),
    bash("node scripts/safe.mjs"),
    bash("node scripts/app.mjs"),
    bash("npm run build -w app", mono),
    bash("pnpm --filter web build", pmono),
    bash("npm install", pmono),
    bash("npm run build", path.join(mono, "packages", "app")),
  ];
  const notAllowed = allowedCases
    .map(([tool_name, command, cwd]) => [tool_name, command, run(tool_name, command, cwd).reasons])
    .filter(([, , reasons]) => reasons.length > 0);
  assert.deepEqual(notAllowed, [], "Expected these commands to be allowed");
});

test("prepare-release preflight validates ranges and classifies high-risk surfaces", () => {
  assert.equal(normalizeRange("v1.2.0"), "v1.2.0..HEAD");
  assert.equal(normalizeRange("v1.2.0..main"), "v1.2.0..main");
  assert.equal(normalizeRange("main...topic"), "main...topic");
  assert.throws(() => normalizeRange("--output=x"), /Invalid range/);
  assert.throws(() => normalizeRange("a..b..c"), /Invalid range/);
  assert.throws(() => normalizeRange("..HEAD"), /Invalid range/);
  assert.equal(parseReleaseArgs(["--range", "v1"]).range, "v1..HEAD");
  assert.equal(parseReleaseArgs(["--dist", "build", "--json"]).distDir, "build");
  assert.throws(() => parseReleaseArgs(["--range"]), /requires a value/);
  assert.throws(() => parseReleaseArgs(["--range", "--json"]), /requires a value/);
  assert.throws(() => parseReleaseArgs(["--nope"]), /Unknown option/);

  const surfaces = classifySurfaces([
    "prisma/migrations/001_init/migration.sql",
    ".env.example",
    "src/shared/config/env.ts",
    "vercel.json",
    "public/_headers",
    ".github/workflows/deploy.yml",
    "public/sw.js",
    "src/features/auth/api/login.ts",
    "src/features/billing/components/Plans.tsx",
    "vite.config.ts",
    "src/app/router.tsx",
    "package.json",
    "pnpm-lock.yaml",
    "src/features/todos/components/TodoList.tsx",
    ".claude/hooks/session-context.mjs",
    ".claude/settings.json",
  ]);
  assert.deepEqual(surfaces.migrations, ["prisma/migrations/001_init/migration.sql"]);
  assert.deepEqual(surfaces.envAndConfig, [".env.example", "src/shared/config/env.ts"]);
  assert.deepEqual(surfaces.hostingAndCi, ["vercel.json", "public/_headers", ".github/workflows/deploy.yml"]);
  assert.deepEqual(surfaces.serviceWorker, ["public/sw.js"]);
  assert.deepEqual(surfaces.authAndBilling, [
    "src/features/auth/api/login.ts",
    "src/features/billing/components/Plans.tsx",
  ]);
  assert.deepEqual(surfaces.headersAndRouting, ["vite.config.ts", "src/app/router.tsx"]);
  assert.deepEqual(surfaces.dependencies, ["package.json", "pnpm-lock.yaml"]);
  const allClassified = Object.values(surfaces).flat();
  assert.ok(!allClassified.includes("src/features/todos/components/TodoList.tsx"));
  assert.ok(!allClassified.some((file) => file.startsWith(".claude/")));
});

test("prepare-release preflight inventories a tagged range, source maps, lockfiles, and release stamping", (t) => {
  const dir = makeTempDir(t, "organic-release-preflight-");
  const git = (...args) => {
    const run = spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], {
      cwd: dir,
      encoding: "utf8",
    });
    assert.equal(run.status, 0, run.stderr);
    return run.stdout.trim();
  };
  const write = (rel, content) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content, "utf8");
  };

  git("init", "-q", "-b", "main");
  write(".gitignore", "dist/\n");
  write("package.json", '{ "name": "app", "private": true }\n');
  write("package-lock.json", "{}\n");
  write("src/features/todos/components/TodoList.tsx", "export const a = 1;\n");
  git("add", "-A");
  git("commit", "-q", "-m", "base");

  // No tag: full-tree inventory with a warning; no dist yet
  const untagged = runReleasePreflight({ rootDir: dir });
  assert.equal(untagged.range, null);
  assert.equal(untagged.changedFileCount, 4);
  assert.ok(untagged.warnings.some((w) => /No release tag found/.test(w)));
  assert.ok(untagged.warnings.some((w) => /No build output/.test(w)));
  assert.deepEqual(untagged.blockers, []);

  git("tag", "v1.0.0");
  write("src/features/auth/api/session.ts", "export const b = 2;\n");
  write("package.json", '{ "name": "app", "private": true, "version": "1.1.0" }\n');
  git("add", "-A");
  git("commit", "-q", "-m", "release");
  const head = git("rev-parse", "HEAD");

  // Clean hidden-map build stamped with the SHA: no blockers, only the leftover .map warning
  write("dist/index.html", `<meta name="release" content="${head.slice(0, 7)}">\n`);
  write("dist/assets/index-abc123.js", "console.info(1);\n");
  write("dist/assets/index-abc123.js.map", "{}\n");
  const tagged = runReleasePreflight({ rootDir: dir });
  assert.equal(tagged.range, "v1.0.0..HEAD");
  assert.equal(tagged.commitCount, 1);
  assert.equal(tagged.changedFileCount, 2);
  assert.deepEqual(tagged.surfaces.authAndBilling, ["src/features/auth/api/session.ts"]);
  assert.match(tagged.securityReview, /^required \(Auth & billing\)/);
  assert.equal(tagged.build.releaseStamped, true);
  assert.deepEqual(tagged.blockers, []);
  assert.ok(tagged.warnings.some((w) => /\.map file\(s\)/.test(w)));
  assert.ok(tagged.warnings.some((w) => /without a lockfile change/.test(w)));
  assert.match(formatPreflightReport(tagged), /Auth & billing \(1\): src\/features\/auth\/api\/session\.ts/);

  // Public source map reference and a second lockfile block; missing SHA warns
  write("dist/index.html", "<!doctype html>\n");
  write("dist/assets/index-abc123.js", "console.info(1);\n//# sourceMappingURL=index-abc123.js.map\n");
  write("yarn.lock", "\n");
  const blocked = runReleasePreflight({ rootDir: dir, range: "v1.0.0..HEAD" });
  assert.equal(blocked.blockers.length, 2);
  assert.ok(blocked.blockers.some((b) => /Multiple lockfiles/.test(b)));
  assert.ok(blocked.blockers.some((b) => /sourceMappingURL/.test(b)));
  assert.ok(blocked.warnings.some((w) => /HEAD commit SHA not found/.test(w)));
  assert.ok(blocked.warnings.some((w) => /uncommitted change/.test(w)));

  // CLI: exit 1 on blockers, 0 when clean, 2 on bad args or unknown refs
  const scriptPath = path.join(REPO_ROOT, ".claude", "skills", "prepare-release", "scripts", "release-preflight.mjs");
  const cli = (...args) => spawnSync(process.execPath, [scriptPath, "--root", dir, ...args], { encoding: "utf8" });
  const failing = cli("--json");
  assert.equal(failing.status, 1, failing.stderr);
  assert.equal(JSON.parse(failing.stdout).blockers.length, 2);
  fs.rmSync(path.join(dir, "yarn.lock"));
  write("dist/assets/index-abc123.js", "console.info(1);\n");
  const passing = cli("--range", "v1.0.0");
  assert.equal(passing.status, 0, passing.stderr);
  assert.match(passing.stdout, /Result: 0 blocking/);
  assert.equal(cli("--nope").status, 2);
  assert.equal(cli("--range", "v9.9.9").status, 2);
});

test("post-edit-guard warns on dead controls (empty onClick, bare href=\"#\") in JSX/TSX", () => {
  const view = [
    "export function Toolbar({ onSave }: { onSave: () => void }) {",
    "  return (",
    "    <nav>",
    '      <a href="#">Docs</a>',
    '      <a href="#main">Skip to content</a>',
    '      <a href={"#"}>Help</a>',
    '      <button type="button" onClick={() => {}}>Export</button>',
    '      <button type="button" onClick={() => undefined}>Share</button>',
    '      <button type="button" onClick={() => onSave()}>Save</button>',
    "    </nav>",
    "  );",
    "}",
  ].join("\n");
  const dead = evaluatePostEdit("src/shared/ui/Toolbar.tsx", view).warnings.filter((w) => w.ruleId === "no-dead-control");
  assert.deepEqual(
    dead.map((w) => [w.line, w.sourceRule]),
    [
      [4, "ui-ux.md"],
      [6, "ui-ux.md"],
      [7, "ui-ux.md"],
      [8, "ui-ux.md"],
    ],
  );

  // Test files and plain .ts modules are exempt; guardrail-ignore suppresses an intentional stub
  assert.equal(
    evaluatePostEdit("src/shared/ui/Toolbar.test.tsx", view).warnings.filter((w) => w.ruleId === "no-dead-control").length,
    0,
  );
  const ignored = view.replace(
    '      <button type="button" onClick={() => {}}>Export</button>',
    '      {/* guardrail-ignore no-dead-control: export lands in the next PR behind a flag */}\n      <button type="button" onClick={() => {}}>Export</button>',
  );
  const ignoredLines = evaluatePostEdit("src/shared/ui/Toolbar.tsx", ignored)
    .warnings.filter((w) => w.ruleId === "no-dead-control")
    .map((w) => w.line);
  assert.deepEqual(ignoredLines, [4, 6, 9]);
});

// ============================================================================
// Stack hygiene, HTML, i18n, version gating, env-key drift & axe classification
// ============================================================================

test("post-edit-guard warns on test fetch stubs, raw dark: shades, React.FC, param casts, focus refetch, framer-motion, sockets, and missing preloadError", () => {
  const ids = (res) => res.warnings.map((f) => f.ruleId);

  const spyTest = [
    'import { vi } from "vitest";',
    'vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("[]"));',
    'vi.mock("@tanstack/react-query");',
  ].join("\n");
  assert.deepEqual(ids(evaluatePostEdit("src/features/a/A.test.tsx", spyTest)), ["no-fetch-spy-in-tests", "no-fetch-spy-in-tests"]);

  const darkView = 'export function A() {\n  return <div className="bg-surface dark:bg-gray-900 md:dark:text-white">x</div>;\n}\n';
  assert.deepEqual(ids(evaluatePostEdit("src/features/a/components/A.tsx", darkView)), ["no-raw-dark-variant"]);
  assert.deepEqual(ids(evaluatePostEdit("src/features/a/components/B.tsx", 'export function B() {\n  return <div className="dark:bg-surface">x</div>;\n}\n')), []);

  const fcView = 'import type React from "react";\nexport const A: React.FC<{ title: string }> = ({ title }) => <h2>{title}</h2>;\n';
  assert.ok(ids(evaluatePostEdit("src/features/a/components/A.tsx", fcView)).includes("no-react-fc"));

  const paramView = [
    'import { useParams, useSearchParams } from "react-router";',
    "export function A() {",
    "  const id = useParams().id as string;",
    "  const [params] = useSearchParams();",
    '  const tab = params.get("tab")!;',
    "  return <p>{id}{tab}</p>;",
    "}",
  ].join("\n");
  assert.deepEqual(
    evaluatePostEdit("src/app/routes/A.tsx", paramView).warnings.filter((f) => f.ruleId === "no-unvalidated-route-param").map((f) => f.line),
    [3, 5],
  );

  const providers = [
    'import { QueryClient } from "@tanstack/react-query";',
    "export const client = new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: false } } });",
  ].join("\n");
  assert.deepEqual(ids(evaluatePostEdit("src/app/query-client.ts", providers)), ["no-global-refetch-on-focus-disabled"]);

  const motionImport = 'import { motion } from "framer-motion";\nexport const Box = motion.div;\n';
  assert.ok(ids(evaluatePostEdit("src/shared/ui/Box.ts", motionImport)).includes("no-framer-motion-import"));

  const socketView = [
    'import { useEffect } from "react";',
    "export function Feed() {",
    "  useEffect(() => {",
    '    const ws = new WebSocket("wss://example.test/feed");',
    "    return () => {",
    "      ws.close();",
    "    };",
    "  }, []);",
    "  return null;",
    "}",
  ].join("\n");
  assert.ok(ids(evaluatePostEdit("src/features/feed/components/Feed.tsx", socketView)).includes("no-socket-in-component"));

  const entry = 'import { createRoot } from "react-dom/client";\nimport { App } from "./App";\ncreateRoot(document.body).render(<App />);\n';
  assert.deepEqual(ids(evaluatePostEdit("src/main.tsx", entry)), ["no-missing-preload-error-handler"]);
  const guardedEntry = `window.addEventListener("vite:preloadError", () => {\n  window.location.reload();\n});\n${entry}`;
  assert.deepEqual(ids(evaluatePostEdit("src/main.tsx", guardedEntry)), []);
});

test("post-edit-guard warns on inline scripts and a missing html lang in index.html", () => {
  const html = [
    "<!doctype html>",
    "<html>",
    "  <head>",
    '    <meta name="viewport" content="width=device-width, initial-scale=1" />',
    "    <script>document.documentElement.dataset.theme = localStorage.theme;</script>",
    '    <script type="application/ld+json">{"@context":"https://schema.org"}</script>',
    "  </head>",
    '  <body><script type="module" src="/src/main.tsx"></script></body>',
    "</html>",
  ].join("\n");
  const res = evaluatePostEdit("index.html", html);
  assert.deepEqual(
    res.warnings.map((f) => ({ ruleId: f.ruleId, line: f.line })),
    [
      { ruleId: "no-inline-script", line: 5 },
      { ruleId: "no-missing-html-lang", line: 2 },
    ],
  );
  const clean = html.replace("<html>", '<html lang="en">').replace(/ {4}<script>.*<\/script>\n/, "");
  assert.deepEqual(evaluatePostEdit("index.html", clean).warnings, []);
});

test("post-edit-guard gates hardcoded-string warnings on i18n hosts and target-major checks on installed majors", (t) => {
  clearHostVersionCache();
  const i18nDir = makeTempDir(t, "organic-i18n-");
  fs.writeFileSync(path.join(i18nDir, "package.json"), JSON.stringify({ dependencies: { "react-i18next": "^16.0.0" } }));
  const view = [
    'import { useTranslation } from "react-i18next";',
    "export function Save() {",
    "  const { t } = useTranslation();",
    "  return (",
    "    <div>",
    '      <button type="button">{t("invoice.save")}</button>',
    '      <button type="button" aria-label="Close dialog">x</button>',
    "      <p>Save draft</p>",
    "    </div>",
    "  );",
    "}",
  ].join("\n");
  const i18nFile = path.join(i18nDir, "src", "Save.tsx");
  assert.deepEqual(
    evaluatePostEdit(i18nFile, view).warnings.filter((f) => f.ruleId === "no-hardcoded-ui-string").map((f) => f.line),
    [7, 8],
  );
  const plainDir = makeTempDir(t, "organic-no-i18n-");
  fs.writeFileSync(path.join(plainDir, "package.json"), JSON.stringify({ dependencies: { react: "^19.0.0" } }));
  assert.deepEqual(
    evaluatePostEdit(path.join(plainDir, "src", "Save.tsx"), view).warnings.filter((f) => f.ruleId === "no-hardcoded-ui-string"),
    [],
  );

  // Older majors: Zustand v4 equality args and Tailwind v3 directives are valid there
  assert.equal(parseRangeMajor("^4.5.2"), 4);
  assert.equal(parseRangeMajor("~3.4"), 3);
  assert.equal(parseRangeMajor(">=5.0.0"), 5);
  assert.equal(parseRangeMajor("workspace:*"), null);
  assert.equal(parseRangeMajor("latest"), null);
  const legacyDir = makeTempDir(t, "organic-legacy-");
  fs.writeFileSync(
    path.join(legacyDir, "package.json"),
    JSON.stringify({ dependencies: { zustand: "^4.5.0" }, devDependencies: { tailwindcss: "^3.4.0" } }),
  );
  assert.equal(hostMajor(path.join(legacyDir, "src", "x.ts"), "zustand"), 4);
  const v4Consumer = [
    'import { shallow } from "zustand/shallow";',
    'import { useCartStore } from "../store/cartStore";',
    "export function Cart() {",
    "  const total = useCartStore((s) => s.total, shallow);",
    "  return <p>{total}</p>;",
    "}",
  ].join("\n");
  assert.deepEqual(
    evaluatePostEdit(path.join(legacyDir, "src", "features", "cart", "components", "Cart.tsx"), v4Consumer).blocking.filter((f) => f.ruleId === "no-zustand-v4-equality-arg"),
    [],
  );
  assert.ok(
    evaluatePostEdit("src/features/cart/components/Cart.tsx", v4Consumer).blocking.some((f) => f.ruleId === "no-zustand-v4-equality-arg"),
    "hosts without an older zustand still block the v4 equality arg",
  );
  const v3Css = "@tailwind base;\n@tailwind components;\n@tailwind utilities;\n";
  assert.deepEqual(evaluatePostEdit(path.join(legacyDir, "src", "index.css"), v3Css).warnings, []);
  clearHostVersionCache();
});

test("prepare-release finds VITE_* keys missing from .env.example, and viewport-scan classifies axe violations", (t) => {
  const dir = makeTempDir(t, "organic-env-keys-");
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src", "config.ts"), 'export const a = import.meta.env.VITE_API_BASE_URL;\nexport const b = import.meta.env["VITE_MAPS_KEY"];\n');
  fs.writeFileSync(path.join(dir, ".env.example"), "VITE_API_BASE_URL=https://api.example.com\n");
  assert.deepEqual(findUndocumentedEnvKeys(dir, ["src/config.ts"]), {
    template: ".env.example",
    used: ["VITE_API_BASE_URL", "VITE_MAPS_KEY"],
    undocumented: ["VITE_MAPS_KEY"],
  });

  assert.equal(parseViewportArgs(["--url", "http://localhost:5173", "--axe"]).axe, true);
  assert.equal(parseViewportArgs(["--url", "http://localhost:5173"]).axe, false);
  const axeFindings = classifyAxeViolations([
    { id: "color-contrast", impact: "serious", help: "Elements must meet minimum color contrast", nodes: [{ target: [".btn"] }] },
    { id: "region", impact: "moderate", help: "All page content should be contained by landmarks", nodes: [{ target: ["p"] }, { target: ["span"] }] },
  ]);
  assert.deepEqual(
    axeFindings.map((f) => [f.severity, f.ruleId]),
    [["block", "axe-color-contrast"], ["warn", "axe-region"]],
  );
  assert.match(axeFindings[1].message, /2 element\(s\)/);
});

test("prose checks block stock LLM phrases and overused words, and skip code, quotes, and comments", () => {
  const md = [
    "# Release notes",
    "",
    "Let's delve into the cache fix.",
    "It's important to note that tokens expire.",
    "Great question! The cache is per tab.",
    "Certainly! Here is the summary.",
    "I hope this helps.",
    "In conclusion, ship it.",
    "It's not just a cache, it's a contract.",
    "As an AI language model, I cannot say.",
    "Moreover, the cache is crucial.",
    "Studies show caching helps.",
    "It is not a bug, but a feature.",
    "Fast — simple — secure — yours.",
    "In summary, ship it.",
    "Use `delve` as the command name.",
    'The rule bans "I hope this helps" in replies.',
    "<!-- In conclusion, this comment is ignored -->",
    "```",
    "In conclusion, code is ignored.",
    "```",
    "<!-- guardrail-ignore no-ai-slop-prose: quoting a customer email verbatim -->",
    "I hope this email finds you well.",
    "The kit has roughly 40 rules, which is a good question to ask about scope.",
    "It is not ready, but it compiles.",
    "<!-- guardrail-ignore prose-ai-tell: the precise word for a mandatory step -->",
    "This step is crucial: skipping it corrupts the cache.",
  ].join("\n");

  const res = evaluatePostEdit("docs/release-notes.md", md);
  assert.equal(res.skipped, false);
  assert.deepEqual(res.warnings, []);
  const byRule = (id) => res.blocking.filter((f) => f.ruleId === id).map((f) => f.line);
  assert.deepEqual(byRule("no-ai-slop-prose"), [3, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(byRule("prose-ai-tell"), [11, 12, 13, 14, 15, 24]);
  assert.ok(res.blocking.every((f) => f.sourceRule === "prose-writing.md" && f.severity === "block"));
  assert.match(res.blocking[0].message, /"delve" is a stock LLM verb/);
  assert.equal(res.blocking.find((f) => f.line === 14).message, "The line chains three or more em-dashes.");
  assert.equal(evaluatePostEdit("docs/page.mdx", "I hope this helps.").blocking.length, 1);
  assert.ok(findProseIssues(md).every((f) => f.severity === "block"));

  // Opt-out
  const previous = process.env.GUARDRAIL_SKIP_PROSE;
  process.env.GUARDRAIL_SKIP_PROSE = "1";
  try {
    assert.equal(evaluatePostEdit("docs/release-notes.md", md).skipped, true);
  } finally {
    if (previous === undefined) delete process.env.GUARDRAIL_SKIP_PROSE;
    else process.env.GUARDRAIL_SKIP_PROSE = previous;
  }
});

test("pre-tool-guard blocks AI-slop phrases and overused words in commit and PR text", (t) => {
  const bash = (command, options = {}) => evaluatePreTool({ tool_name: "Bash", tool_input: { command } }, options);
  const heredoc = (body) => `git commit -q -F - <<'EOF'\n${body}\nEOF`;
  const catHeredoc = (body) => `git commit -m "$(cat <<'EOF'\n${body}\nEOF\n)"`;

  const blocked = [
    'git commit -m "Delve into the fix"',
    'git add . && git commit -am "I hope this helps"',
    'git commit --message="In conclusion, done"',
    'git -C sub commit -m "Here’s the kicker"',
    'git commit -m "fix: cache" -m "It is important to note the TTL."',
    heredoc("fix: cache\n\nIt is important to note the TTL."),
    catHeredoc("fix: cache\n\nAs an AI language model I fixed it."),
    'gh pr create --title "Delve deeper" --body "Fixes the cache."',
    'gh pr edit 12 --body "Fixes the cache. I hope this helps."',
  ];
  for (const command of blocked) {
    const res = bash(command);
    assert.equal(res.blocked, true, command);
    assert.ok(res.reasons.some((r) => r.includes("[no-ai-slop-prose | prose-writing.md]")), command);
  }
  assert.match(bash(blocked[7]).reasons[0], /PR title line 1/);

  const ps = evaluatePreTool({
    tool_name: "PowerShell",
    tool_input: { command: "git commit -m @'\nfix: cache\n\nI hope this helps.\n'@" },
  });
  assert.equal(ps.blocked, true);
  assert.equal(ps.reasons.length, 1);

  // A message file named by -F is read relative to the command's cwd
  const dir = makeTempDir(t, "organic-commit-msg-");
  fs.writeFileSync(path.join(dir, "msg.txt"), "fix: cache\n\nIn conclusion, it works.\n");
  assert.equal(bash("git commit -F msg.txt", { cwd: dir }).blocked, true);

  // Clean messages, non-commit commands, and heredocs written to files pass
  for (const command of [
    'git commit -m "fix(cache): drop stale entries on logout"',
    'git log --grep "delve" && echo "In conclusion"',
    "cat > notes.md <<'EOF'\nIn conclusion\nEOF\ngit commit -m \"docs: add notes\"",
    'git commit -m "docs: ban the phrase \\"I hope this helps\\" in replies"',
    'git commit -m "wip: parser is not finished, but the tests run"',
  ]) {
    assert.equal(bash(command).blocked, false, command);
  }

  // Overused words block too
  const word = bash('git commit -m "fix: the token check is crucial for login"');
  assert.equal(word.blocked, true);
  assert.match(word.reasons[0], /\[BLOCK\]\[prose-ai-tell \| prose-writing\.md\] commit message line 1: "crucial"/);

  // Opt-out
  assert.equal(bash(blocked[0], { env: { GUARDRAIL_SKIP_PROSE: "1" } }).blocked, false);

  // extractMessageTexts labels each source
  assert.deepEqual(
    extractMessageTexts('gh pr create -t "Fix cache" -b "Drops stale entries"', ".").map((m) => m.label),
    ["PR title", "PR body"],
  );

  // CLI: both rules exit 2 with the finding on stderr; a clean message exits 0 silently
  const blockedRun = runHookCli(PRE_HOOK_PATH, { tool_name: "Bash", tool_input: { command: blocked[0] } });
  assert.equal(blockedRun.status, 2);
  assert.match(blockedRun.stderr, /no-ai-slop-prose/);
  const wordRun = runHookCli(PRE_HOOK_PATH, {
    tool_name: "Bash",
    tool_input: { command: 'git commit -m "fix: the token check is crucial"' },
  });
  assert.equal(wordRun.status, 2);
  assert.match(wordRun.stderr, /prose-ai-tell/);
  const cleanRun = runHookCli(PRE_HOOK_PATH, {
    tool_name: "Bash",
    tool_input: { command: 'git commit -m "fix(cache): drop stale entries on logout"' },
  });
  assert.equal(cleanRun.status, 0);
  assert.equal(cleanRun.stdout, "");
});

test("stop-verify blocks once on AI-slop in Claude's last reply", (t) => {
  const dir = makeTempDir(t, "organic-reply-");
  const transcript = path.join(dir, "session.jsonl");
  const entries = [
    { type: "assistant", message: { content: [{ type: "text", text: "In conclusion, the old turn is done." }] } },
    { type: "user", message: { role: "user", content: "Fix the cache" } },
    {
      type: "assistant",
      message: {
        content: [
          { type: "text", text: "Great question! Looking now." },
          { type: "tool_use", id: "t1", name: "Read", input: {} },
        ],
      },
    },
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] } },
    { type: "assistant", isSidechain: true, message: { content: [{ type: "text", text: "I hope this helps" }] } },
    { type: "assistant", message: { content: [{ type: "text", text: "Fixed the cache. I hope this helps." }] } },
  ];
  fs.writeFileSync(transcript, `${entries.map((e) => JSON.stringify(e)).join("\n")}\n`);

  const payload = { transcript_path: transcript };
  assert.equal(readLastReply(payload), "Great question! Looking now.\n\nFixed the cache. I hope this helps.");
  assert.equal(readLastReply({ last_assistant_message: "Done.", transcript_path: transcript }), "Done.");
  assert.equal(readLastReply({ transcript_path: path.join(dir, "missing.jsonl") }), "");

  const issues = evaluateReplyProse(payload, {});
  assert.equal(issues.length, 3);
  assert.match(issues[0], /\[BLOCK\]\[no-ai-slop-prose \| prose-writing\.md\] your last reply line 1: "Great question!"/);
  assert.match(issues[1], /your last reply line 3: "I hope this helps"/);
  assert.match(issues[2], /Send the corrected reply in full/);
  assert.deepEqual(evaluateReplyProse(payload, { GUARDRAIL_SKIP_PROSE: "1" }), []);
  assert.deepEqual(evaluateReplyProse(payload, { GUARDRAIL_SKIP_STOP: "1" }), []);

  // Overused words block a reply too; quoted phrases do not
  const wordIssues = evaluateReplyProse({ last_assistant_message: "Fixed it. Moreover, the cache is warm." }, {});
  assert.match(wordIssues[0], /\[BLOCK\]\[prose-ai-tell \| prose-writing\.md\] your last reply line 1: "Moreover"/);
  assert.deepEqual(evaluateReplyProse({ last_assistant_message: 'The rule bans "I hope this helps" and "crucial".' }, {}), []);

  // CLI: blocks once, then the loop guard lets the corrected reply through
  const run = runHookCli(STOP_HOOK_PATH, { ...payload, cwd: dir }, { CLAUDE_PROJECT_DIR: dir });
  assert.equal(run.status, 2);
  assert.match(run.stderr, /Stop blocked — fix these before finishing:/);
  assert.match(run.stderr, /your last reply line 1/);
  const again = runHookCli(STOP_HOOK_PATH, { ...payload, cwd: dir, stop_hook_active: true }, { CLAUDE_PROJECT_DIR: dir });
  assert.equal(again.status, 0);
});

// ============================================================================
// prepare-release license-scan Tests
// ============================================================================

const LICENSE_SCAN_PATH = path.join(REPO_ROOT, ".claude", "skills", "prepare-release", "scripts", "license-scan.mjs");

/** Writes `<root>/<dir>/package.json` plus extra files in that folder. */
function writeNodePackage(root, dir, pkg, files = {}) {
  writeFixture(root, {
    [`${dir}/package.json`]: JSON.stringify(pkg),
    ...Object.fromEntries(Object.entries(files).map(([name, content]) => [`${dir}/${name}`, content])),
  });
}

/** A project whose production closure is allowlisted, with a GPL dev-only dependency. */
function makeLicenseProject(t, extraDeps = {}) {
  const root = makeTempDir(t, "organic-license-");
  writeFixture(root, {
    "package.json": JSON.stringify({
      name: "shop-app",
      version: "1.0.0",
      dependencies: { "mit-lib": "^1.0.0", "dual-lib": "^2.0.0", ...extraDeps },
      optionalDependencies: { "legacy-lib": "^0.1.0", "absent-optional": "^1.0.0" },
      devDependencies: { "gpl-dev-tool": "^1.0.0" },
    }),
  });
  writeNodePackage(root, "node_modules/mit-lib", { name: "mit-lib", version: "1.2.0", license: "MIT", dependencies: { "isc-child": "^1.0.0" } }, {
    LICENSE: "MIT License\r\n\r\nCopyright (c) Mit Lib authors\r\n",
  });
  writeNodePackage(root, "node_modules/mit-lib/node_modules/isc-child", { name: "isc-child", version: "1.0.1", license: "ISC" }, {
    "LICENSE.md": "ISC License text\n",
  });
  writeNodePackage(root, "node_modules/dual-lib", { name: "dual-lib", version: "2.0.0", license: "(GPL-3.0-only OR MIT)" }, {
    LICENSE: "Dual license text\n",
    NOTICE: "Dual Lib NOTICE\n",
  });
  writeNodePackage(root, "node_modules/legacy-lib", { name: "legacy-lib", version: "0.1.0", licenses: [{ type: "GPL-2.0" }, { type: "Apache-2.0" }] }, {
    "LICENSE-APACHE": "Apache license text\n",
  });
  writeNodePackage(root, "node_modules/gpl-dev-tool", { name: "gpl-dev-tool", version: "1.0.0", license: "GPL-3.0-only" });
  return root;
}

function runLicenseCli(args) {
  return spawnSync(process.execPath, [LICENSE_SCAN_PATH, ...args], { encoding: "utf8" });
}

test("license-scan classifies SPDX expressions, legacy arrays, and special values", () => {
  const level = (pkg) => classifyPackageLicense(pkg).level;
  assert.equal(level({ license: "MIT" }), "allow");
  assert.equal(level({ license: "(MIT OR GPL-3.0-or-later)" }), "allow");
  assert.equal(level({ license: "mit or Apache-2.0" }), "allow");
  assert.equal(level({ license: "MIT AND GPL-2.0-only" }), "block");
  assert.equal(level({ license: "MIT AND (LGPL-2.1-only OR GPL-3.0-only)" }), "warn");
  assert.equal(level({ license: "Apache-2.0 WITH LLVM-exception" }), "allow");
  assert.equal(level({ license: "GPL-2.0-only WITH Classpath-exception-2.0" }), "warn");
  assert.equal(level({ license: "Apache-2.0 WITH Commons-Clause" }), "block");
  assert.equal(level({ license: "MIT with Commons Clause" }), "block");
  assert.equal(level({ license: "AGPL-3.0-only" }), "block");
  assert.equal(level({ license: "SSPL-1.0" }), "block");
  assert.equal(level({ license: "BUSL-1.1" }), "block");
  assert.equal(level({ license: "CC-BY-NC-4.0" }), "block");
  assert.equal(level({ license: "CC-BY-NC-SA-4.0" }), "block");
  assert.equal(level({ license: "CC-BY-ND-4.0" }), "block");
  assert.equal(level({ license: "CC-BY-4.0" }), "warn");
  assert.equal(level({ license: "MPL-2.0" }), "warn");
  assert.equal(level({ license: "EPL-2.0" }), "warn");
  assert.equal(level({ license: "LGPL-3.0-or-later" }), "warn");
  assert.equal(level({ license: "GPL-2.0+" }), "block");
  assert.equal(level({ license: "UNLICENSED" }), "block");
  assert.equal(level({}), "block");
  assert.equal(level({ license: "  " }), "block");
  assert.equal(level({ license: { type: "BSD-3-Clause" } }), "allow");
  assert.equal(level({ licenses: ["GPL-2.0", "MIT"] }), "allow");
  assert.equal(level({ licenses: [{ type: "GPL-2.0" }] }), "block");
  assert.equal(level({ license: "WTFPL" }), "warn");
  assert.equal(level({ license: "(MIT" }), "warn");
  const custom = classifyPackageLicense({ license: "SEE LICENSE IN EULA.txt" });
  assert.equal(custom.level, "warn");
  assert.match(custom.reason, /EULA\.txt/);
});

test("license-scan passes an allowlisted closure and ignores dev-only GPL dependencies", (t) => {
  const root = makeLicenseProject(t);
  const result = runLicenseScan({ rootDir: root });
  assert.equal(result.scanned, true);
  assert.deepEqual(result.blockers, []);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(
    result.packages.map((p) => `${p.name}@${p.version}:${p.level}`),
    ["dual-lib@2.0.0:allow", "isc-child@1.0.1:allow", "legacy-lib@0.1.0:allow", "mit-lib@1.2.0:allow"],
  );
  assert.equal(result.packages.some((p) => p.name === "gpl-dev-tool"), false);

  const cli = runLicenseCli(["--root", root]);
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.stdout, /License scan: 4 production package\(s\)/);
  assert.match(cli.stdout, /Result: 0 blocking, 0 warning\(s\)/);
  assert.doesNotMatch(cli.stdout, /\[BLOCK\]|gpl-dev-tool/);
});

test("license-scan blocks GPL and missing licenses, warns on LGPL, and exits 1", (t) => {
  const root = makeLicenseProject(t, { "gpl-lib": "^3.0.0", "bare-lib": "^1.0.0", "lgpl-lib": "^1.0.0", "not-installed": "^1.0.0" });
  writeNodePackage(root, "node_modules/gpl-lib", { name: "gpl-lib", version: "3.0.0", license: "GPL-3.0-only" });
  writeNodePackage(root, "node_modules/bare-lib", { name: "bare-lib", version: "1.0.0" });
  writeNodePackage(root, "node_modules/lgpl-lib", { name: "lgpl-lib", version: "1.0.0", license: "LGPL-2.1-only" });

  const result = runLicenseScan({ rootDir: root });
  assert.equal(result.blockers.length, 2);
  assert.match(result.blockers.join("\n"), /^gpl-lib@3\.0\.0: GPL-3\.0-only: strong copyleft/m);
  assert.match(result.blockers.join("\n"), /^bare-lib@1\.0\.0: no license field/m);
  assert.match(result.warnings.join("\n"), /^lgpl-lib@1\.0\.0: LGPL-2\.1-only: weak copyleft/m);
  assert.match(result.warnings.join("\n"), /not-installed \(required by package\.json\) is not installed/);
  assert.doesNotMatch(result.warnings.join("\n"), /absent-optional/);

  const cli = runLicenseCli(["--root", root]);
  assert.equal(cli.status, 1);
  assert.match(cli.stdout, /^\[BLOCK\] gpl-lib@3\.0\.0/m);
  assert.match(cli.stdout, /^\[WARN\] lgpl-lib@1\.0\.0/m);
  assert.match(cli.stdout, /not legal advice/);

  const json = runLicenseCli(["--root", root, "--json"]);
  assert.equal(json.status, 1);
  const parsed = JSON.parse(json.stdout);
  assert.equal(parsed.packages.find((p) => p.name === "gpl-lib").level, "block");
});

test("license-scan honors exceptions with a reason and blocks exceptions without one", (t) => {
  const root = makeLicenseProject(t, { "gpl-lib": "^3.0.0", "lgpl-lib": "^1.0.0" });
  writeNodePackage(root, "node_modules/gpl-lib", { name: "gpl-lib", version: "3.0.0", license: "GPL-3.0-only" });
  writeNodePackage(root, "node_modules/lgpl-lib", { name: "lgpl-lib", version: "1.0.0", license: "LGPL-2.1-only" });
  writeFixture(root, {
    ".claude/license-exceptions.json": JSON.stringify({
      "gpl-lib@3.0.0": "Server-side only build tool, approved by legal 2026-11-02",
      "lgpl-lib@1.0.0": "  ",
      "gone-lib@1.0.0": "Removed last release",
    }),
  });

  const result = runLicenseScan({ rootDir: root });
  const gpl = result.packages.find((p) => p.name === "gpl-lib");
  assert.equal(gpl.level, "excepted");
  assert.match(gpl.reason, /approved by legal 2026-11-02/);
  assert.deepEqual(result.blockers, ['.claude/license-exceptions.json: "lgpl-lib@1.0.0" has no reason; write who approved it and why']);
  assert.match(result.warnings.join("\n"), /lgpl-lib@1\.0\.0: LGPL/);
  assert.match(result.warnings.join("\n"), /"gone-lib@1\.0\.0" matches no flagged production package/);
  assert.match(formatLicenseReport(result), /^\[EXCEPTED\] gpl-lib@3\.0\.0: /m);
  assert.equal(runLicenseCli(["--root", root]).status, 1);

  writeFixture(root, { ".claude/license-exceptions.json": "{ not json" });
  assert.match(runLicenseScan({ rootDir: root }).blockers[0], /invalid JSON/);
});

test("license-scan --notices writes each production package's license and notice files", (t) => {
  const root = makeLicenseProject(t, { "no-file-lib": "^1.0.0" });
  writeNodePackage(root, "node_modules/no-file-lib", {
    name: "no-file-lib",
    version: "1.0.0",
    license: "MIT",
    repository: { type: "git", url: "https://example.test/no-file-lib.git" },
  });
  const out = path.join(root, "public", "third-party-notices.txt");

  const cli = runLicenseCli(["--root", root, "--notices", out]);
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.stdout, /^\[WARN\] no-file-lib@1\.0\.0: no LICENSE or NOTICE file/m);
  const text = fs.readFileSync(out, "utf8");
  assert.match(text, /^Third-party notices for shop-app$/m);
  for (const expected of [
    "mit-lib@1.2.0\nLicense: MIT",
    "Copyright (c) Mit Lib authors",
    "--- LICENSE.md ---\nISC License text",
    "--- NOTICE ---\nDual Lib NOTICE",
    "--- LICENSE-APACHE ---\nApache license text",
    "Source: https://example.test/no-file-lib.git",
  ]) {
    assert.ok(text.includes(expected), `notices should contain ${JSON.stringify(expected)}`);
  }
  assert.doesNotMatch(text, /gpl-dev-tool|\r/);
  assert.deepEqual(buildNotices(runLicenseScan({ rootDir: root })).missing, ["no-file-lib@1.0.0"]);
});

test("license-scan follows pnpm-style links and skips first-party workspace packages", (t) => {
  const root = makeTempDir(t, "organic-license-pnpm-");
  writeFixture(root, {
    "package.json": JSON.stringify({ name: "mono", dependencies: { "ui-kit": "workspace:*", "react-ish": "^1.0.0" } }),
    "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
  });
  const store = "node_modules/.pnpm";
  writeNodePackage(root, `${store}/react-ish@1.0.0/node_modules/react-ish`, { name: "react-ish", version: "1.0.0", license: "MIT", dependencies: { "copyleft-dep": "^2.0.0" } });
  writeNodePackage(root, `${store}/copyleft-dep@2.0.0/node_modules/copyleft-dep`, { name: "copyleft-dep", version: "2.0.0", license: "AGPL-3.0-only" });
  writeNodePackage(root, "packages/ui-kit", { name: "ui-kit", private: true, dependencies: { "react-ish": "^1.0.0" } });
  const link = (target, linkPath) => {
    fs.mkdirSync(path.dirname(path.join(root, linkPath)), { recursive: true });
    fs.symlinkSync(path.join(root, target), path.join(root, linkPath), "junction");
  };
  link(`${store}/react-ish@1.0.0/node_modules/react-ish`, "node_modules/react-ish");
  link(`${store}/copyleft-dep@2.0.0/node_modules/copyleft-dep`, `${store}/react-ish@1.0.0/node_modules/copyleft-dep`);
  link("packages/ui-kit", "node_modules/ui-kit");

  const result = runLicenseScan({ rootDir: root });
  assert.deepEqual(result.packages.map((p) => `${p.name}@${p.version}`), ["copyleft-dep@2.0.0", "react-ish@1.0.0"]);
  assert.deepEqual(result.blockers, ["copyleft-dep@2.0.0: AGPL-3.0-only: network copyleft (AGPL): using it in a served app can require releasing your source"]);
});

test("license-scan warns and exits 0 without node_modules or under Yarn PnP", (t) => {
  const root = makeTempDir(t, "organic-license-empty-");
  writeFixture(root, { "package.json": JSON.stringify({ name: "fresh", dependencies: { "gpl-lib": "^1.0.0" } }) });
  const out = path.join(root, "notices.txt");

  const cli = runLicenseCli(["--root", root, "--notices", out]);
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.stdout, /^License scan: not run in /m);
  assert.match(cli.stdout, /^\[WARN\] No node_modules folder: license scan skipped/m);
  assert.equal(fs.existsSync(out), false);

  writeFixture(root, { ".pnp.cjs": "module.exports = {};\n", "node_modules/.keep": "" });
  const pnp = runLicenseScan({ rootDir: root });
  assert.equal(pnp.scanned, false);
  assert.match(pnp.warnings[0], /Yarn Plug'n'Play/);

  assert.throws(() => parseLicenseArgs(["--notices"]), /requires a path/);
  assert.throws(() => parseLicenseArgs(["--bogus"]), /Unknown option/);
  assert.equal(runLicenseCli(["--root", path.join(root, "missing")]).status, 2);
});
