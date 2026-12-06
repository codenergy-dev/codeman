import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Change } from "./collect.ts";
import { Integration } from "./integration.ts";
import { stagePolicy } from "./policy.ts";
import { replayHistory } from "./replay.ts";
import { FAKE_CONVENTIONS, FakePlatform } from "./testing/fake-platform.ts";

const workflows = FAKE_CONVENTIONS.workflows;
const settings = { "max-files": 50, "max-file-bytes": 100_000 };
const policy = (stage: string) =>
  stagePolicy(
    { ignore: "", planPath: "plans/x.md", settings },
    stage,
    workflows,
    stage === "test" ? { kind: "only", layers: [["tests/**"]] } : undefined,
  );

function setup() {
  const root = mkdtempSync(join(tmpdir(), "codeman-replay-"));
  const source = join(root, "source");
  mkdirSync(source);
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
      cwd: source,
      encoding: "utf8",
    }).trim();
  git("init", "-q", "-b", "main");
  writeFileSync(join(source, "a.txt"), "one\ntwo\nthree\n");
  git("add", ".");
  git("commit", "-q", "-m", "base");
  const base = git("rev-parse", "HEAD");
  const integration = new Integration(join(root, "integration"), source, base);
  let trees = 0;
  const work = (stage: string, files: Record<string, string>, message = `Work of ${stage}`) => {
    const tree = join(root, `tree-${trees++}`);
    const changes: Change[] = Object.entries(files).map(([path, content]) => {
      mkdirSync(join(tree, path, ".."), { recursive: true });
      writeFileSync(join(tree, path), content);
      return { path, status: "added", type: "file", mode: "100644" };
    });
    return integration.commitMember(stage, tree, changes, message);
  };
  return {
    root,
    base,
    integration,
    work,
    done: () => rmSync(root, { recursive: true, force: true }),
  };
}

test("the replay keeps every commit, merges included, with each stage's policy", async () => {
  const { root, base, integration, work, done } = setup();
  try {
    integration.merge(
      "code",
      work("code", { "src/x.ts": "x\n", [`${workflows.dir}ci.yml`]: "on: push\n" }),
    );
    // The test stage may change tests/ alone: its src/ change is dropped.
    integration.merge("test", work("test", { "tests/x.test.ts": "t\n", "src/y.ts": "y\n" }));
    const blobs = join(root, "blobs");
    const replayed = await replayHistory({
      base,
      commits: integration.commits(blobs),
      blobs,
      policy,
      workflows,
      baseContent: async () => undefined,
    });
    assert.ok(replayed.ok, replayed.ok ? "" : replayed.error);
    assert.deepEqual(
      replayed.commits.map(({ parents, message }) => ({ parents, message })),
      [
        { parents: [base], message: "Work of code" },
        { parents: [base], message: "Work of test" },
        { parents: [0, 1], message: "Merge the test member's work" },
      ],
    );
    const paths = (at: number) => replayed.commits[at]?.changes.map((change) => change.path).sort();
    // The workflow is staged; the test member's src/ change is dropped, in its commit and in the merge.
    assert.deepEqual(paths(0), [".codeman/workflows/ci.yml", "src/x.ts"]);
    assert.deepEqual(paths(1), ["tests/x.test.ts"]);
    assert.deepEqual(paths(2), ["tests/x.test.ts"]);
    assert.deepEqual(
      replayed.dropped.map(({ stage, path }) => [stage, path]),
      [["test", "src/y.ts"]],
    );

    // On the platform: one move of the branch, to the merge, with both parents.
    const platform = new FakePlatform({ "a.txt": "one\ntwo\nthree\n" });
    const head = platform.branches.get("main") ?? "";
    platform.branches.set("codeman/1-x", head);
    const created = await platform.commitHistory({
      branch: "codeman/1-x",
      baseSha: head,
      createBranch: false,
      commits: replayed.commits.map((one) => ({
        ...one,
        parents: one.parents.map((parent) => (parent === base ? head : parent)),
      })),
    });
    assert.equal(created.length, 3);
    assert.equal(platform.branches.get("codeman/1-x"), created[2]);
    assert.equal(await platform.readFile("codeman/1-x", "tests/x.test.ts"), "t\n");
    assert.equal(await platform.readFile("codeman/1-x", "src/y.ts"), undefined);
    assert.equal(await platform.readFile("codeman/1-x", ".codeman/workflows/ci.yml"), "on: push\n");
  } finally {
    done();
  }
});

test("a merge's resolution goes through the merge stage's checks", async () => {
  const { root, base, integration, work, done } = setup();
  try {
    integration.merge("code", work("code", { "a.txt": "one\nTWO code\nthree\n" }));
    const conflict = integration.merge(
      "design",
      work("design", { "a.txt": "one\nTWO web\nthree\n" }),
    );
    assert.equal(conflict.kind, "conflict");
    integration.resolve(() => Buffer.from("one\nTWO code and web\nthree\n"), "Keep both lines");
    const blobs = join(root, "blobs");
    const commits = integration.commits(blobs);
    const replay = (more: Partial<Parameters<typeof replayHistory>[0]> = {}) =>
      replayHistory({
        base,
        commits,
        blobs,
        policy,
        workflows,
        baseContent: async () => Buffer.from("one\ntwo\nthree\n"),
        ...more,
      });
    const replayed = await replay();
    assert.ok(replayed.ok, replayed.ok ? "" : replayed.error);
    const merge = replayed.commits[2];
    assert.equal(merge?.message, "Keep both lines");
    assert.equal(merge?.changes[0]?.content?.toString(), "one\nTWO code and web\nthree\n");

    // A marker left in a resolution, or a message apply would refuse, blocks the replay.
    const resolved = commits[2]?.changes[0]?.blob ?? "";
    writeFileSync(join(blobs, resolved), "<<<<<<< ours\nx\n=======\ny\n>>>>>>> theirs\n");
    const marked = await replay();
    assert.equal(marked.ok, false);
    assert.match(marked.ok ? "" : marked.error, /conflict marker/);
    const long = await replay({
      commits: commits.map((one, at) => (at === 0 ? { ...one, message: "x".repeat(80) } : one)),
    });
    assert.match(long.ok ? "" : long.error, /first line/);
    assert.equal(
      readFileSync(join(integration.dir, "a.txt"), "utf8"),
      "one\nTWO code and web\nthree\n",
    );
  } finally {
    done();
  }
});
