import assert from "node:assert/strict";
import { test } from "node:test";
import { en } from "../i18n/en.ts";
import { DEFAULT_FLOW, type Flow } from "../pipeline.ts";
import type { TaskRecord } from "../record.ts";
import { parseSettings, servedCounts } from "../settings.ts";
import type { Stage } from "../stages.ts";
import { afterAccept, afterReview, chains, defer, goesOn, nextNodeKeys } from "./apply.ts";

test("starts another run only when this one moved a task", () => {
  assert.equal(chains("record", "skipped", ""), true);
  assert.equal(chains("accept", "skipped", ""), true);
  assert.equal(chains("plan", "success", "opened"), true);
  assert.equal(chains("implement", "success", "opened"), true);
  assert.equal(chains("implement", "success", "over-budget"), false, "the budget is reached");
  assert.equal(
    chains("implement", "success", "concurrency-reached"),
    true,
    "the next run's select makes it wait in view",
  );
  assert.equal(
    chains("implement", "success", "profile-unavailable"),
    true,
    "the next run's select serves it with the next profile",
  );
  assert.equal(chains("plan", "failure", ""), false, "no key was created");
});

test("accepting workflows resumes a blocked stage", () => {
  const record: TaskRecord = {
    branch: "b",
    planPath: "p.md",
    summary: "",
    decisions: [],
    processedCommentId: 0,
    next: ["test", "review"],
    nodes: { test: { status: "blocked", runs: 2 } },
  };
  const workflows = [".github/workflows/deploy.yml"];
  const accepted = { by: "alice", workflows };

  const blocked = afterAccept(en, "blocked", record, "alice", workflows, DEFAULT_FLOW);
  assert.equal(blocked.state, "testing");
  assert.equal(blocked.record.nodes?.test?.runs, 0, "a fresh run count");
  assert.deepEqual(blocked.record.accepted, accepted);
  assert.match(blocked.message, /test stage goes on/);

  const waiting = afterAccept(en, "awaiting-workflow", record, "alice", workflows, DEFAULT_FLOW);
  assert.equal(waiting.state, "awaiting-workflow", "waits for the runs");
  assert.equal(waiting.record.nodes?.test?.runs, 2);
  assert.deepEqual(waiting.record.accepted, accepted);

  const planning = afterAccept(
    en,
    "blocked",
    { ...record, next: undefined },
    "alice",
    workflows,
    DEFAULT_FLOW,
  );
  assert.equal(planning.state, "blocked", "no stage to resume");
  assert.equal(planning.message, "");
});

const base: TaskRecord = {
  branch: "b",
  planPath: "p.md",
  summary: "",
  decisions: [],
  processedCommentId: 0,
};
const ios = ".github/workflows/ios.yml";

test("a stage that needs staged workflows defers its wait, and the task goes on", () => {
  const staged = new Set([ios]);
  assert.deepEqual(defer(base, "code", [ios], staged)?.deferred, {
    stage: "code",
    workflows: [ios],
  });
  assert.deepEqual(defer(base, "test", [ios, ".github/workflows/ci.yml"], staged)?.deferred, {
    stage: "test",
    workflows: [ios, ".github/workflows/ci.yml"],
  });
  assert.equal(defer(base, "test", [ios], new Set()), undefined, "accepted ones are waited for");
});

test("after review, staged workflows wait for the accept; deferred runs, for their runs", () => {
  const deferred: TaskRecord = {
    ...base,
    next: ["review"],
    deferred: { stage: "code" as const, workflows: [ios] },
  };

  const waiting = afterReview(en, deferred, [ios], DEFAULT_FLOW);
  assert.equal(waiting.state, "awaiting-workflow");
  assert.equal(waiting.record.reviewed, true);
  assert.deepEqual(waiting.record.deferred, deferred.deferred, "kept for the accept");
  assert.match(
    waiting.message,
    /Review passed\. The task waits for the staged workflows to be accepted: \.github\/workflows\/ios\.yml/,
  );

  const accepted = afterReview(en, deferred, [], DEFAULT_FLOW);
  assert.equal(accepted.state, "awaiting-workflow", "accepted meanwhile: wait for their runs");
  assert.deepEqual(accepted.record.next, ["code", "test", "review"]);
  assert.deepEqual(accepted.record.awaiting, [ios]);
  assert.equal(accepted.record.deferred, undefined);

  const done = afterReview(en, { ...base, next: ["review"] }, [], DEFAULT_FLOW);
  assert.equal(done.state, "done");
  assert.equal(done.record.next, undefined);
});

test("accepting after review finishes the task, or waits for the deferred runs", () => {
  const reviewed = { ...base, reviewed: true };
  const done = afterAccept(en, "awaiting-workflow", reviewed, "alice", [ios], DEFAULT_FLOW);
  assert.equal(done.state, "done");
  assert.equal(done.record.reviewed, undefined);

  const deferred = { ...reviewed, deferred: { stage: "test" as const, workflows: [ios] } };
  const runs = afterAccept(en, "awaiting-workflow", deferred, "alice", [ios], DEFAULT_FLOW);
  assert.equal(runs.state, "awaiting-workflow");
  assert.deepEqual(runs.record.next, ["test", "review"]);
  assert.deepEqual(runs.record.awaiting, [ios]);
  assert.equal(runs.record.deferred, undefined);
  assert.equal(runs.record.reviewed, undefined);
  assert.deepEqual(runs.record.accepted, { by: "alice", workflows: [ios] });
});

test("a task goes on to another agent run while it is ready, routing or in a stage", () => {
  for (const state of [
    "ready",
    "routing",
    "designing",
    "coding",
    "reviewing",
    "in-progress",
  ] as const) {
    assert.equal(goesOn(state), true, state);
  }
  for (const state of [
    "new",
    "awaiting-decision",
    "awaiting-workflow",
    "blocked",
    "done",
  ] as const) {
    assert.equal(goesOn(state), false, state);
  }
});

test("the settings keys of the node due next: its agents' pods', and their own tools' pods'", () => {
  const parsed = parseSettings(
    [
      "model: openai/gpt-5",
      "profiles:",
      "  - name: coder",
      "    stages: [code, design]",
      "    max-tasks: 2",
      "    provider: runpod-pod",
      "    gpu: NVIDIA RTX 4090",
      "    model: qwen3-coder:30b",
      "  - name: voice",
      "    stages: [audio, plan]",
      "    provider: runpod-pod",
      "    gpu: NVIDIA RTX 4090",
      "    model: openbmb/VoxCPM2",
      "    kind: speech",
    ].join("\n"),
  );
  assert.ok(parsed.ok, parsed.ok ? "" : parsed.error);
  if (!parsed.ok) return;
  const layers = [{}, {}, parsed.value];
  const key = (stage: Stage, count = 1) => {
    const served = servedCounts(layers, stage, count);
    return served.ok ? served.value.find((offer) => offer.pod)?.key : undefined;
  };
  const coder = key("code");
  assert.ok(coder);
  // The coder's pod serves code; the counts past its most tasks run on OpenRouter, with no key.
  assert.deepEqual(nextNodeKeys(layers, DEFAULT_FLOW, "code", undefined), [coder]);
  // Review runs on OpenRouter: no pod may stay kept for it.
  assert.deepEqual(nextNodeKeys(layers, DEFAULT_FLOW, "review", undefined), []);
  // The audio agent runs on OpenRouter; its speech tool on a pod of its own, which is the node's.
  const keys = nextNodeKeys(layers, DEFAULT_FLOW, "audio", undefined);
  assert.equal(keys.length, 1);
  assert.notEqual(keys[0], coder);
  // Planning gets no tools: the voice profile serves no planning agent, being a generator.
  assert.deepEqual(nextNodeKeys(layers, DEFAULT_FLOW, "plan", undefined), []);
  // A team's agents count together, its merge agent with them.
  const flow: Flow = { ...DEFAULT_FLOW, teams: { build: { members: ["design", "code"] } } };
  assert.deepEqual(nextNodeKeys(layers, flow, "build" as Stage, undefined), [key("code", 3)]);
});
