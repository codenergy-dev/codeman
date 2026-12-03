import assert from "node:assert/strict";
import { test } from "node:test";
import {
  isRoutedStage,
  ROUTED_STAGE_STATE,
  ROUTED_STAGES,
  routedStageOfState,
  STAGES,
  stageState,
} from "./stages.ts";
import { chooseTask } from "./tasks.ts";

test("every agent run is a stage; the routed ones run in order, each with its own state", () => {
  assert.deepEqual(STAGES, ["plan", "route", "web", "design", "code", "test", "review"]);
  assert.deepEqual(ROUTED_STAGES, ["web", "design", "code", "test", "review"]);
  for (const stage of ROUTED_STAGES) {
    assert.equal(routedStageOfState(ROUTED_STAGE_STATE[stage]), stage);
  }
  assert.equal(
    routedStageOfState("in-progress"),
    "code",
    "tasks from before the routed stages go on coding",
  );
  assert.equal(routedStageOfState("ready"), undefined);
  assert.equal(routedStageOfState("planning"), undefined);
  assert.ok(isRoutedStage("test") && !isRoutedStage("plan") && !isRoutedStage("route"));
});

test("a task in any routed stage goes on", () => {
  for (const state of ["designing", "coding", "testing", "reviewing"] as const) {
    assert.deepEqual(chooseTask([{ number: 1, state }]), { number: 1, action: "implement" });
  }
});

test("each stage sets its state label while it works", () => {
  assert.deepEqual(STAGES.map(stageState), [
    "planning",
    "routing",
    "researching",
    "designing",
    "coding",
    "testing",
    "reviewing",
  ]);
});

test("a task left routing goes on routing", () => {
  assert.deepEqual(chooseTask([{ number: 1, state: "routing" }]), {
    number: 1,
    action: "implement",
  });
});
