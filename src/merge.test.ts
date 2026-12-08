import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  abortMerge,
  gitBlobSha,
  hasConflictMarker,
  mergeRecord,
  mergeSection,
  startMerge,
  treeEntries,
} from "./merge.ts";

/** A checkout on the task branch, with the default branch as `origin/main`. */
function repository(conflict: boolean) {
  const dir = mkdtempSync(join(tmpdir(), "codeman-merge-"));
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
  git("checkout", "-q", "main");
  writeFileSync(join(dir, "b.txt"), "main\n");
  if (conflict) writeFileSync(join(dir, "a.txt"), "main\n");
  git("commit", "-q", "-am", "main");
  git("update-ref", "refs/remotes/origin/main", "main");
  git("checkout", "-q", "--detach", "task");
  return { dir, git };
}

test("starts the merge in the checkout, lists its conflicts, and puts the checkout back", () => {
  const { dir, git } = repository(true);
  try {
    const started = startMerge(dir, "main");
    assert.equal(started.base, git("rev-parse", "task"));
    assert.equal(started.parent, git("rev-parse", "main"));
    assert.deepEqual(started.conflicts, ["a.txt"]);
    assert.deepEqual([...started.merged].sort(), ["a.txt", "b.txt"]);
    assert.ok(hasConflictMarker(readFileSync(join(dir, "a.txt"), "utf8")));
    assert.match(mergeSection(started), /These paths conflict[\s\S]*- `a\.txt`/);
    abortMerge(dir);
    assert.equal(git("status", "--porcelain"), "");
    assert.equal(readFileSync(join(dir, "a.txt"), "utf8"), "task\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("finds nothing to merge when the default branch is already in the task branch", () => {
  const { dir, git } = repository(false);
  try {
    git("checkout", "-q", "--detach", "main");
    const started = startMerge(dir, "main");
    assert.equal(started.nothing, true);
    assert.match(mergeSection(started), /There is nothing to merge/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("records which changed paths are the default branch's, and which keep markers", () => {
  const { dir, git } = repository(true);
  try {
    const started = startMerge(dir, "main");
    abortMerge(dir);
    const tree = join(dir, "..", `${join(dir).split("/").pop()}-tree`);
    mkdirSync(tree, { recursive: true });
    writeFileSync(join(tree, "b.txt"), "main\n");
    writeFileSync(join(tree, "a.txt"), "<<<<<<< HEAD\ntask\n=======\nmain\n>>>>>>> main\n");
    const changes = [
      {
        path: "a.txt",
        status: "modified" as const,
        type: "file" as const,
        mode: "100644" as const,
      },
      {
        path: "b.txt",
        status: "modified" as const,
        type: "file" as const,
        mode: "100644" as const,
      },
    ];
    const entries = treeEntries(dir, started.parent);
    assert.equal(entries.get("b.txt")?.sha, gitBlobSha(Buffer.from("main\n")));
    assert.equal(entries.get("b.txt")?.sha, git("rev-parse", "main:b.txt"));
    const record = mergeRecord(started, changes, tree, entries);
    assert.deepEqual(record.fromDefault, ["b.txt"]);
    assert.deepEqual(record.markers, ["a.txt"]);
    writeFileSync(join(tree, "a.txt"), "task and main\n");
    assert.deepEqual(mergeRecord(started, changes, tree, entries).markers, []);
    rmSync(tree, { recursive: true, force: true });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sees only whole lines of conflict markers", () => {
  assert.equal(hasConflictMarker("a\n=======\nb"), true);
  assert.equal(hasConflictMarker(">>>>>>> theirs"), true);
  assert.equal(hasConflictMarker("a ======= b\n<<<<<<<<< not one"), false);
});
