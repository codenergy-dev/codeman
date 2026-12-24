import assert from "node:assert/strict";
import { test } from "node:test";
import { builtInStage } from "./instructions.ts";
import {
  DYNAMIC_TEAM_STAGES,
  isMediaStage,
  isPackagedStage,
  isRoutedPackagedStage,
  isRoutedStage,
  MEDIA_STAGES,
  PACKAGED_STAGES,
  ROUTED_PACKAGED_STAGES,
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
  assert.deepEqual(
    STAGES.map((stage) => stageState(stage)),
    ["planning", "routing", "researching", "designing", "coding", "testing", "reviewing"],
  );
});

test("a task left routing goes on routing", () => {
  assert.deepEqual(chooseTask([{ number: 1, state: "routing" }]), {
    number: 1,
    action: "implement",
  });
});

test("the packaged stages: assets and the media stages are routed, the others are not", () => {
  assert.deepEqual(PACKAGED_STAGES, [
    "resolve-conflicts",
    "merge",
    "docs",
    "preview",
    "image",
    "video",
    "audio",
    "model-3d",
    "assets",
  ]);
  assert.deepEqual(ROUTED_PACKAGED_STAGES, ["image", "video", "audio", "model-3d", "assets"]);
  for (const stage of PACKAGED_STAGES) {
    const { contract } = builtInStage(stage);
    assert.equal(contract.routed, isRoutedPackagedStage(stage), stage);
    assert.equal(contract.label, `codeman:${stage}`, stage);
    if (contract.routed) assert.ok(contract.description, stage);
  }
  // docs must run when declared; preview comes after review; resolve-conflicts follows a check.
  assert.ok(!isRoutedPackagedStage("docs") && !isRoutedPackagedStage("preview"));
  assert.ok(!isRoutedPackagedStage("resolve-conflicts") && !isRoutedPackagedStage("merge"));
  // assets is the generalist: a packaged stage, but no media stage bound to a kind of tool.
  assert.ok(isPackagedStage("assets") && !isMediaStage("assets"));
  assert.ok(!Object.hasOwn(MEDIA_STAGES, "assets"));
  // Their state labels come from their contracts.
  const flow = { stages: { assets: builtInStage("assets"), image: builtInStage("image") } };
  assert.equal(stageState("assets", flow), "assets");
  assert.equal(routedStageOfState("image", flow), "image");
});

test("a dynamic team may run every routed stage but review, the packaged ones included", () => {
  assert.deepEqual(DYNAMIC_TEAM_STAGES, [
    "web",
    "design",
    "image",
    "video",
    "audio",
    "model-3d",
    "assets",
    "code",
    "test",
  ]);
});
