import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Change } from "./collect.ts";
import { Integration, messageProblem, readBlob } from "./integration.ts";

/** A checkout with `a.txt` and `b.txt`, and a member's collected changes to write. */
function setup() {
  const root = mkdtempSync(join(tmpdir(), "codeman-integration-"));
  const source = join(root, "source");
  mkdirSync(source);
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
      cwd: source,
      encoding: "utf8",
    }).trim();
  git("init", "-q", "-b", "main");
  writeFileSync(join(source, "a.txt"), "one\ntwo\nthree\n");
  writeFileSync(join(source, "b.txt"), "bee\n");
  git("add", ".");
  git("commit", "-q", "-m", "base");
  const base = git("rev-parse", "HEAD");
  const integration = new Integration(join(root, "integration"), source, base);
  /** A member's tree of changed files, as the agent job collects it. */
  const member = (name: string, files: Record<string, string | null>) => {
    const tree = join(root, `tree-${name}`);
    const changes: Change[] = [];
    for (const [path, content] of Object.entries(files)) {
      if (content === null) {
        changes.push({ path, status: "deleted" });
        continue;
      }
      mkdirSync(join(tree, path, ".."), { recursive: true });
      writeFileSync(join(tree, path), content);
      changes.push({ path, status: "modified", type: "file", mode: "100644" });
    }
    return { tree, changes };
  };
  return {
    root,
    base,
    integration,
    member,
    done: () => rmSync(root, { recursive: true, force: true }),
  };
}

test("members' commits fast-forward, then merge with git's own merge commit", () => {
  const { base, integration, member, root, done } = setup();
  try {
    const code = member("code", { "a.txt": "ONE\ntwo\nthree\n", "src/new.ts": "export {};\n" });
    const first = integration.commitMember("code", code.tree, code.changes, "Add the parser");
    assert.deepEqual(integration.merge("code", first), { kind: "fast-forward", head: first });
    const test = member("test", { "a.txt": "one\ntwo\nTHREE\n", "b.txt": null });
    const second = integration.commitMember("test", test.tree, test.changes, "Test the parser");
    const merged = integration.merge("test", second);
    assert.equal(merged.kind, "merged");
    assert.equal(readFileSync(join(integration.dir, "a.txt"), "utf8"), "ONE\ntwo\nTHREE\n");

    const blobs = join(root, "blobs");
    const commits = integration.commits(blobs);
    assert.deepEqual(
      commits.map(({ parents, message, author }) => ({ parents: parents.length, message, author })),
      [
        { parents: 1, message: "Add the parser", author: "code" },
        { parents: 1, message: "Test the parser", author: "test" },
        { parents: 2, message: "Merge the test member's work", author: "merge" },
      ],
    );
    assert.equal(commits[0]?.parents[0], base);
    assert.equal(commits[1]?.parents[0], base);
    assert.deepEqual(commits[2]?.parents, [first, second]);
    // The merge's changes against its first parent: b.txt is the test member's, a.txt is git's.
    const changes = commits[2]?.changes ?? [];
    assert.deepEqual(
      changes.map(({ path, status, theirs }) => ({ path, status, theirs })),
      [
        { path: "a.txt", status: "modified", theirs: undefined },
        { path: "b.txt", status: "deleted", theirs: true },
      ],
    );
    const added = commits[0]?.changes.find((change) => change.path === "src/new.ts");
    assert.equal(readBlob(blobs, added?.blob ?? "")?.toString(), "export {};\n");
  } finally {
    done();
  }
});

test("a conflict waits for the merge agent, which resolves it with a merge commit", () => {
  const { integration, member, root, done } = setup();
  try {
    const code = member("code", { "a.txt": "one\nTWO (code)\nthree\n" });
    integration.merge("code", integration.commitMember("code", code.tree, code.changes, "Code"));
    const test = member("test", { "a.txt": "one\nTWO (test)\nthree\n" });
    const theirs = integration.commitMember("test", test.tree, test.changes, "Test");
    assert.deepEqual(integration.merge("test", theirs), { kind: "conflict", paths: ["a.txt"] });
    assert.match(readFileSync(join(integration.dir, "a.txt"), "utf8"), /^<{7}/m);
    assert.throws(() => integration.merge("test", theirs), /pending/);

    // Markers left: refused, and the merge stays pending.
    const left = integration.resolve(
      () => readFileSync(join(integration.dir, "a.txt")),
      "Keep both",
    );
    assert.equal(left.ok, false);
    assert.match(left.ok ? "" : left.error, /conflict marker/);
    assert.equal(integration.resolve(() => Buffer.from("x\n"), "x".repeat(73)).ok, false);
    assert.deepEqual(integration.pending, { stage: "test", sha: theirs, paths: ["a.txt"] });

    const resolved = integration.resolve(
      () => Buffer.from("one\nTWO (code and test)\nthree\n"),
      "Keep both members' lines\n\nThe code and test members both changed line 2.",
    );
    assert.equal(resolved.ok, true);
    assert.equal(integration.pending, undefined);
    const commits = integration.commits(join(root, "blobs"));
    const merge = commits.at(-1);
    assert.equal(merge?.parents.length, 2);
    assert.equal(merge?.author, "merge");
    assert.match(merge?.message ?? "", /^Keep both members' lines\n\nThe code and test/);
    assert.deepEqual(
      merge?.changes.map(({ path, theirs }) => ({ path, theirs })),
      [{ path: "a.txt", theirs: undefined }],
    );
  } finally {
    done();
  }
});

test("a conflict given up leaves the branch as it was", () => {
  const { integration, member, done } = setup();
  try {
    const code = member("code", { "b.txt": "code\n" });
    const head = integration.commitMember("code", code.tree, code.changes, "Code");
    integration.merge("code", head);
    const test = member("test", { "b.txt": "test\n" });
    integration.merge("test", integration.commitMember("test", test.tree, test.changes, "Test"));
    integration.abort();
    assert.equal(integration.pending, undefined);
    assert.equal(integration.head(), head);
    assert.equal(readFileSync(join(integration.dir, "b.txt"), "utf8"), "code\n");
  } finally {
    done();
  }
});

test("commit messages are checked as apply checks them", () => {
  assert.equal(messageProblem("Add the parser\n\nWhy."), undefined);
  assert.match(messageProblem(" \n") ?? "", /empty/);
  assert.match(messageProblem("a\u0001") ?? "", /control/);
  assert.match(messageProblem("x".repeat(73)) ?? "", /first line/);
  assert.match(messageProblem(`a\n${"x".repeat(4000)}`) ?? "", /longer than 4000/);
});
