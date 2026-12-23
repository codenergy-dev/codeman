import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { COMMIT_PLACEHOLDER } from "../../src/action.ts";
import { installedTemplates } from "./templates.ts";

const SHA = "a".repeat(40);
const TASK = ".github/workflows/codeman-task.yml";
const pinned = (path: string) => readFileSync(path, "utf8").replaceAll(COMMIT_PLACEHOLDER, SHA);

test("a repository starts with the classic pipeline by default, pinned", () => {
  const files = installedTemplates(SHA);
  assert.deepEqual(Object.keys(files).sort(), [TASK, ".github/workflows/codeman.yml"]);
  assert.equal(files[TASK], pinned("src/testing/classic-codeman-task.yml"));
  assert.equal(files[".github/workflows/codeman.yml"], pinned("templates/codeman.yml"));
  assert.equal(installedTemplates(SHA, "classic")[TASK], files[TASK]);
});

test("a repository may start with the real task template, pinned as the others are", () => {
  const files = installedTemplates(SHA, "template");
  assert.equal(files[TASK], pinned("templates/codeman-task.yml"));
  assert.ok(!files[TASK]?.includes(COMMIT_PLACEHOLDER));
  assert.ok(files[TASK]?.includes(`codenergy-dev/codeman/.github/workflows/team.yml@${SHA}`));
  assert.equal(files[".github/workflows/codeman.yml"], pinned("templates/codeman.yml"));
});
