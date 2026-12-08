import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { parseSettings, SHARED_SETTINGS, servedCounts } from "../../../src/settings.ts";
import { loadScenario, SCENARIOS_ROOT, scenarioFiles } from "./load.ts";

// Every scenario of the suite parses, so `npm test` checks a new one before the e2e run does.
const files = scenarioFiles(SCENARIOS_ROOT);

test("the suite has scenarios", () => {
  assert.ok(files.length > 0);
});

for (const file of files) {
  test(`${file.slice(SCENARIOS_ROOT.length)} parses`, () => {
    const scenario = loadScenario(file);
    assert.ok(scenario.actions.length > 0);
  });
}

test("scenario IDs are unique", () => {
  const ids = files.map((file) => loadScenario(file).id);
  assert.equal(new Set(ids).size, ids.length);
});

test("profiles/expired-seats-left-out seeds a pod of warm's batch key, as select computes it", () => {
  const scenario = loadScenario(join(SCENARIOS_ROOT, "profiles/expired-seats-left-out.yaml"));
  const layer = parseSettings(scenario.world.organizations[0]?.settings ?? "", SHARED_SETTINGS);
  assert.ok(layer.ok);
  const counts = servedCounts([{}, {}, {}, layer.value], "plan");
  assert.ok(counts.ok);
  const warm = counts.value.find((count) => count.profile === "warm")?.key;
  const seed = scenario.actions.find((action) => action.kind === "seed");
  assert.ok(seed?.kind === "seed");
  assert.equal((seed.data as { key?: unknown }).key, warm);
});

test("pipeline/leg-stops-at-busy-profile seeds an open run of coder's batch key, as select computes it", () => {
  const scenario = loadScenario(join(SCENARIOS_ROOT, "pipeline/leg-stops-at-busy-profile.yaml"));
  const layer = parseSettings(scenario.world.organizations[0]?.settings ?? "", SHARED_SETTINGS);
  assert.ok(layer.ok);
  const counts = servedCounts([{}, {}, {}, layer.value], "code");
  assert.ok(counts.ok);
  const coder = counts.value.find((count) => count.profile === "coder")?.key;
  const seed = scenario.actions.find((action) => action.kind === "seed");
  assert.ok(seed?.kind === "seed");
  assert.equal((seed.data as { key?: unknown }).key, coder);
});
