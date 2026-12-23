import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { COMMIT_PLACEHOLDER } from "../../../src/action.ts";
import { resolvePipeline } from "../../../src/pipeline.ts";
import { parseSettings, resolveRun, SHARED_SETTINGS, servedCounts } from "../../../src/settings.ts";
import type { Stage } from "../../../src/stages.ts";
import { TOOL_KINDS } from "../../../src/tools/generators.ts";
import { E2E_GENERATORS } from "../../fakes/mirror/mirror.ts";
import { E2E_MODELS } from "../../fakes/openrouter/generators.ts";
import { installedTemplates } from "../templates.ts";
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

test("each generators scenario's stage gets the tools its agent calls, of the e2e models", () => {
  const known = new Set<string>([...Object.values(E2E_GENERATORS), ...Object.values(E2E_MODELS)]);
  const scenarios = files
    .map((file) => loadScenario(file))
    .filter((one) => one.profiles.includes("generators"));
  assert.ok(scenarios.length >= 8);
  for (const scenario of scenarios) {
    const layer = parseSettings(scenario.world.organizations[0]?.settings ?? "", SHARED_SETTINGS);
    assert.ok(layer.ok, `${scenario.id}: ${layer.ok ? "" : layer.error}`);
    for (const [stage, rounds] of Object.entries(scenario.agent.script.i1 ?? {})) {
      const called = new Set(
        (rounds ?? []).flatMap((round) =>
          round.steps.flatMap(({ action }) =>
            action.kind === "mcp"
              ? [TOOL_KINDS[action.tool.replace(/^media_/, "") as keyof typeof TOOL_KINDS]]
              : [],
          ),
        ),
      );
      if (called.size === 0) continue;
      const run = resolveRun([{}, {}, {}, layer.value], { stage: stage as Stage, tasks: 1 });
      assert.ok(run.ok, `${scenario.id} ${stage}: ${run.ok ? "" : run.error}`);
      const tools = run.value.tools;
      assert.deepEqual(
        [...called].sort(),
        tools
          .map((tool) => tool.kind)
          .filter((kind) => called.has(kind))
          .sort(),
        `${scenario.id} ${stage}: its tools`,
      );
      for (const tool of tools) {
        assert.ok(known.has(tool.settings.model), `${scenario.id}: ${tool.settings.model}`);
      }
    }
  }
});

test("each generators scenario's pipeline passes select's checks, and its settings serve each node", async () => {
  const file = ".github/workflows/codeman-task.yml";
  const sha = "0123456789abcdef0123456789abcdef01234567";
  const scenarios = files
    .map((one) => loadScenario(one))
    .filter((one) => one.profiles.includes("generators"));
  assert.ok(scenarios.length >= 8);
  for (const scenario of scenarios) {
    // The pipeline it pushes, else the one its repository starts with.
    const pushed = scenario.actions.find(
      (action) => action.kind === "push" && typeof action.files[file] === "string",
    );
    const files: Record<string, string | null> =
      pushed?.kind === "push"
        ? pushed.files
        : installedTemplates(sha, scenario.world.repositories[0]?.pipeline);
    const repository = async (path: string) => files[path] ?? undefined;
    const text = (files[file] ?? "").replaceAll(COMMIT_PLACEHOLDER, sha);
    const flow = await resolvePipeline(text, file, sha, {
      repository,
      public: async () => undefined,
    });
    assert.ok(flow.ok, `${scenario.id}: ${flow.ok ? "" : flow.errors.join(" ")}`);
    const layer = parseSettings(scenario.world.organizations[0]?.settings ?? "", SHARED_SETTINGS);
    assert.ok(layer.ok, `${scenario.id}: ${layer.ok ? "" : layer.error}`);
    // The nodes, and each team's members and merge agent.
    const teams = Object.values(flow.value.teams ?? {});
    const stages = new Set<Stage>([
      ...flow.value.order.filter((stage) => !flow.value.teams?.[stage]),
      ...teams.flatMap((team) => team.members),
      ...(teams.length > 0 ? ["merge"] : []),
    ]);
    for (const stage of stages) {
      const run = resolveRun([{}, {}, {}, layer.value], { stage, tasks: 1 });
      assert.ok(run.ok, `${scenario.id} ${stage}: ${run.ok ? "" : run.error}`);
    }
    for (const stage of Object.keys(scenario.agent.script.i1 ?? {})) {
      assert.ok(stages.has(stage), `${scenario.id}: no node runs ${stage}`);
    }
  }
});
