import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";

// The generator server is Python (generators/server/, step 8 of the plan to generate images,
// video, audio and 3D on pods). Its unit tests use the standard library only, with fake
// pipelines, so they run with the system's python3: GitHub's ubuntu-26.04 runner has one.
// Without python3 they are skipped locally, and fail in CI.

const SERVER = join(import.meta.dirname, "..", "..", "generators", "server");

const python = spawnSync("python3", ["--version"], { encoding: "utf8" });
const missing = python.error !== undefined || python.status !== 0;

test("the generator server's Python unit tests pass", {
  skip: missing && !process.env.CI ? "python3 is not installed" : false,
}, () => {
  assert.ok(!missing, "python3 is needed to run the generator server's tests");
  const run = spawnSync(
    "python3",
    ["-I", "-B", "-m", "unittest", "discover", "-s", "tests", "-t", "."],
    { cwd: SERVER, encoding: "utf8", timeout: 120_000 },
  );
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  assert.match(run.stderr, /\nOK\n?$/);
});
