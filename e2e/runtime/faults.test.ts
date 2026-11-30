import assert from "node:assert/strict";
import { test } from "node:test";
import { type JobFault, takeFault } from "./faults.ts";

const fault = (job: JobFault["job"], extra: Partial<JobFault> = {}): JobFault => ({
  job,
  issue: undefined,
  conclusion: "failure",
  times: undefined,
  ...extra,
});

test("a job fault names the templates' jobs as GitHub does, each task's next-run and release-pod too", () => {
  assert.ok(takeFault([fault("next-run")], "#1 Add a route / Codeman / Next run"));
  assert.equal(takeFault([fault("next-run")], "Next run"), undefined, "no run-level next-run");
  assert.ok(takeFault([fault("release-pod")], "#2 Add a cache / Codeman / Release"));
  assert.equal(
    takeFault([fault("release-pod", { issue: 1 })], "#2 Add a cache / Codeman / Release"),
    undefined,
  );
  const once = [fault("release-pod", { times: 1 })];
  assert.ok(takeFault(once, "#1 Add a route / Codeman / Release"));
  assert.equal(takeFault(once, "#1 Add a route / Codeman / Release"), undefined, "once only");
  // The issue's number, then its title: #1 is not #10.
  assert.equal(
    takeFault([fault("apply", { issue: 1 })], "#10 Add a cache / Codeman / Apply"),
    undefined,
  );
  assert.ok(takeFault([fault("select")], "Codeman / Select tasks"));
});
