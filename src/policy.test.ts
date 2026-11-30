import assert from "node:assert/strict";
import { test } from "node:test";
import type { Change, Manifest } from "./collect.ts";
import { GITHUB } from "./platform/github/conventions.ts";
import {
  checkChanges,
  defaultIgnore,
  ignoredPaths,
  setupActionPath,
  stagedPath,
  unprotected,
  workflowPath,
} from "./policy.ts";

const DEFAULT_IGNORE = defaultIgnore(GITHUB.workflows);

const file = (path: string, size = 10): Change => ({
  path,
  status: "modified",
  type: "file",
  mode: "100644",
  size,
});

const manifest = (changes: Change[]): Manifest => ({
  version: 1,
  harness: "opencode",
  exitCode: 0,
  timedOut: false,
  changes,
});

const policy = {
  ignore: null,
  workflows: GITHUB.workflows,
  maxFiles: 300,
  maxFileBytes: 1000,
  planPath: "plans/2026-09-25-x.md",
};

test("the proposed rules protect workflows, harness settings and agent instructions", () => {
  const ignored = ignoredPaths(DEFAULT_IGNORE, [
    ".github/workflows/ci.yml",
    ".github/CODEOWNERS",
    "opencode.json",
    ".opencode/agent/x.md",
    "AGENTS.md",
    "packages/api/AGENTS.md",
    "CLAUDE.md",
    ".claude/settings.json",
    ".agents/skills/x/SKILL.md",
    "src/index.ts",
    "docs/agents.md",
    "src/.github/fixture.yml",
  ]);
  assert.deepEqual([...ignored].sort(), [
    ".agents/skills/x/SKILL.md",
    ".claude/settings.json",
    ".github/CODEOWNERS",
    ".github/workflows/ci.yml",
    ".opencode/agent/x.md",
    "AGENTS.md",
    "CLAUDE.md",
    "opencode.json",
    "packages/api/AGENTS.md",
  ]);
});

test("`!` re-allows a path, and odd paths are matched literally", () => {
  const rules =
    "/.claude/**\n!/.claude/notes.md\n!/.claude/commands/\n!/.claude/commands/**\n*.secret\n";
  const ignored = ignoredPaths(rules, [
    ".claude/settings.json",
    ".claude/notes.md",
    ".claude/commands/review.md",
    "a b/c.secret",
    "new\nline.secret",
    "-n",
  ]);
  assert.deepEqual([...ignored].sort(), [
    ".claude/settings.json",
    "a b/c.secret",
    "new\nline.secret",
  ]);
});

test("warns about each proposed rule that the repository dropped", () => {
  assert.deepEqual(unprotected(DEFAULT_IGNORE, GITHUB.workflows), []);
  const rules = DEFAULT_IGNORE.replace("AGENTS.md\n", "").replace("/.github/**", "/.github/*.md");
  assert.deepEqual(unprotected(rules, GITHUB.workflows), [
    ".github/workflows/codeman.yml",
    ".github/workflows/codeman-task.yml",
    "AGENTS.md",
  ]);
});

test("drops protected, special and large files, and keeps the plan", () => {
  const result = checkChanges(
    manifest([
      file("src/a.ts"),
      { path: "src/old.ts", status: "deleted" },
      file("AGENTS.md"),
      file(".codemanignore"),
      file(".codeman/settings.yml"),
      file(".github/workflows/ci.yml"),
      { path: "link", status: "added", type: "symlink" },
      file("big.bin", 1001),
      file("../escape"),
      file("a//b"),
      file(policy.planPath),
    ]),
    { ...policy, ignore: "plans/**\n" },
  );
  assert.ok(result.ok);
  assert.deepEqual(
    result.value.staged.map((change) => change.path),
    [".github/workflows/ci.yml"],
  );
  assert.deepEqual(
    result.value.accepted.map((change) => change.path),
    ["src/a.ts", "src/old.ts", "AGENTS.md", policy.planPath],
  );
  assert.deepEqual(
    Object.fromEntries(result.value.dropped.map(({ path, reason }) => [path, reason])),
    {
      ".codemanignore": { kind: "codeman-settings" },
      ".codeman/settings.yml": { kind: "codeman-settings" },
      link: { kind: "not-a-file" },
      "big.bin": { kind: "too-large", max: 1000 },
      "../escape": { kind: "invalid-path" },
      "a//b": { kind: "invalid-path" },
    },
  );
});

test("uses the proposed rules when the repository has none", () => {
  const result = checkChanges(manifest([file("AGENTS.md")]), policy);
  assert.ok(result.ok);
  assert.deepEqual(result.value.dropped, [{ path: "AGENTS.md", reason: { kind: "protected" } }]);
});

test("commits nothing when the run changes too many files", () => {
  const result = checkChanges(manifest([file("a"), file("b"), file("c")]), {
    ...policy,
    maxFiles: 2,
  });
  assert.ok(!result.ok && result.error.includes("max-files"));
  assert.equal(checkChanges({ version: 2 }, policy).ok, false);
});

test("workflow files are staged when the rules allow them, and never deleted", () => {
  const result = checkChanges(
    manifest([
      file(".github/workflows/deploy.yml"),
      { path: ".github/workflows/ci.yml", status: "deleted" },
      file(".github/CODEOWNERS"),
    ]),
    { ...policy, ignore: "/.github/**\n!/.github/workflows/\n!/.github/workflows/**\n" },
  );
  assert.ok(result.ok);
  assert.deepEqual(
    result.value.staged.map((change) => change.path),
    [".github/workflows/deploy.yml"],
  );
  assert.deepEqual(result.value.dropped, [
    { path: ".github/workflows/ci.yml", reason: { kind: "workflow-deletion" } },
    { path: ".github/CODEOWNERS", reason: { kind: "protected" } },
  ]);
  assert.equal(
    stagedPath(".github/workflows/deploy.yml", GITHUB.workflows),
    ".codeman/workflows/deploy.yml",
  );
  assert.equal(
    workflowPath(".codeman/workflows/deploy.yml", GITHUB.workflows),
    ".github/workflows/deploy.yml",
  );
});

test("the proposed rules keep workflows out entirely", () => {
  const result = checkChanges(manifest([file(".github/workflows/deploy.yml")]), policy);
  assert.ok(result.ok);
  assert.deepEqual(result.value.staged, []);
});

test("the web stage changes only docs/web/ and the plan, and other stages never docs/web/", () => {
  const changes = manifest([
    file("docs/web/acme/acme-api.md"),
    file(policy.planPath),
    file("src/index.ts"),
  ]);
  const web = checkChanges(changes, { ...policy, ignore: "", webDocs: "only" });
  assert.ok(web.ok);
  assert.deepEqual(
    web.value.accepted.map((change) => change.path),
    ["docs/web/acme/acme-api.md", policy.planPath],
  );
  assert.deepEqual(web.value.dropped, [
    { path: "src/index.ts", reason: { kind: "web-stage-only" } },
  ]);
  const code = checkChanges(changes, { ...policy, ignore: "", webDocs: "never" });
  assert.ok(code.ok);
  assert.deepEqual(
    code.value.accepted.map((change) => change.path),
    [policy.planPath, "src/index.ts"],
  );
  assert.deepEqual(code.value.dropped, [
    { path: "docs/web/acme/acme-api.md", reason: { kind: "web-docs" } },
  ]);
});

test("the repository's setup action is dropped whatever .codemanignore says", () => {
  const setup = setupActionPath(".github/actions/codeman-setup/") ?? "";
  assert.equal(setup, ".github/actions/codeman-setup");
  const changes = manifest([
    file(".github/actions/codeman-setup/action.yml"),
    file(".github/actions/codeman-setup/install.sh"),
    file(".github/actions/codeman-setup-other/action.yml"),
    file("src/index.ts"),
  ]);
  // Rules that let the agent change everything still keep it out of the setup action.
  const checked = checkChanges(changes, { ...policy, ignore: "", setupAction: setup });
  assert.ok(checked.ok);
  assert.deepEqual(
    checked.value.dropped,
    [".github/actions/codeman-setup/action.yml", ".github/actions/codeman-setup/install.sh"].map(
      (path) => ({ path, reason: { kind: "setup-action" } }),
    ),
  );
  assert.deepEqual(
    checked.value.accepted.map((change) => change.path),
    [".github/actions/codeman-setup-other/action.yml", "src/index.ts"],
  );
  // Without one, nothing is dropped for it.
  const none = checkChanges(changes, { ...policy, ignore: "" });
  assert.ok(none.ok);
  assert.equal(none.value.dropped.length, 0);
});

test("a setup action's path must stay inside the repository, outside .codeman/", () => {
  assert.equal(setupActionPath(""), undefined);
  assert.equal(setupActionPath("  "), undefined);
  assert.equal(setupActionPath("tools/setup"), "tools/setup");
  for (const bad of [
    "/etc",
    "../x",
    "a/../b",
    "a//b",
    ".codeman/setup",
    "a/.git/b",
    "a b",
    "$(x)",
  ]) {
    assert.throws(() => setupActionPath(bad), /must be a folder of the repository/, bad);
  }
});
