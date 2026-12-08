import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  checkRunState,
  ciOutcome,
  commitStatusState,
  fenced,
  mergeTreeOutcome,
  tail,
} from "./checks.ts";
import { mergeTree } from "./steps/check.ts";

test("reads git merge-tree's exit code and conflicted names", () => {
  assert.deepEqual(mergeTreeOutcome(0, "abc\n"), { conflicts: false, paths: [] });
  assert.deepEqual(mergeTreeOutcome(1, "abc\0a.txt\0b/c.txt\0a.txt\0\0Auto-merging a.txt\0"), {
    conflicts: true,
    paths: ["a.txt", "b/c.txt"],
  });
  assert.equal(mergeTreeOutcome(128, "fatal"), undefined);
});

test("merges a branch with git merge-tree, which leaves the checkout as it was", () => {
  const dir = mkdtempSync(join(tmpdir(), "codeman-merge-"));
  try {
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
        cwd: dir,
        encoding: "utf8",
      }).trim();
    git("init", "-q", "-b", "main");
    writeFileSync(join(dir, "a.txt"), "one\n");
    writeFileSync(join(dir, "b.txt"), "two\n");
    git("add", ".");
    git("commit", "-q", "-m", "base");
    git("checkout", "-q", "-b", "task");
    writeFileSync(join(dir, "a.txt"), "task\n");
    git("commit", "-q", "-am", "task");
    const task = git("rev-parse", "HEAD");
    git("checkout", "-q", "main");
    writeFileSync(join(dir, "b.txt"), "main\n");
    git("commit", "-q", "-am", "clean");
    const clean = git("rev-parse", "HEAD");
    assert.deepEqual(mergeTree(dir, task, clean), { conflicts: false, paths: [] });
    writeFileSync(join(dir, "a.txt"), "main\n");
    git("commit", "-q", "-am", "conflict");
    assert.deepEqual(mergeTree(dir, task, git("rev-parse", "HEAD")), {
      conflicts: true,
      paths: ["a.txt"],
    });
    assert.equal(git("status", "--porcelain"), "");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("reads a commit's checks as the CI check does", () => {
  assert.equal(checkRunState("in_progress", null), "pending");
  assert.equal(checkRunState("completed", "skipped"), "passed");
  assert.equal(checkRunState("completed", "timed_out"), "failed");
  assert.equal(commitStatusState("error"), "failed");
  assert.equal(commitStatusState("pending"), "pending");
  const pending = ciOutcome(
    [
      { name: "build", state: "passed" },
      { name: "test", state: "pending" },
      { name: "lint", state: "failed" },
    ],
    "abc",
  );
  assert.equal(pending.status, "waiting");
  assert.deepEqual(pending.result, {
    head: "abc",
    pending: ["test"],
    failed: ["lint"],
    passed: ["build"],
  });
  assert.equal(ciOutcome([{ name: "lint", state: "failed" }], "abc").status, "failed");
  assert.equal(ciOutcome([], "abc").status, "passed");
});

test("quotes and cuts untrusted output", () => {
  assert.equal(tail("abcdef", 4), "…def");
  assert.equal(tail("abc", 4), "abc");
  assert.equal(fenced("ok\n"), "```text\nok\n```");
  assert.equal(fenced("a ```` b"), "`````text\na ```` b\n`````");
});
