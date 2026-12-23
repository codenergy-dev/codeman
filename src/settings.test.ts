import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { PROVIDERS } from "./inference/providers.ts";
import {
  agentJobMinutes,
  applies,
  batchKey,
  DEFAULTS,
  FILE_SETTINGS,
  INPUT_SETTINGS,
  isSettingName,
  LIMIT_BOUNDS,
  MAX_JOB_MINUTES,
  MAX_TASKS,
  mostTasks,
  type PartialSettings,
  parseSetting,
  parseSettings,
  resolveRun,
  resolveSettings,
  type Settings,
  type SettingsLayer,
  SHARED_SETTINGS,
  servedCounts,
  settingSources,
  TASK_SETTINGS,
  tasksPerRun,
  WARM_PODS,
} from "./settings.ts";
import { STAGES, type Stage } from "./stages.ts";
import { exampleSettings } from "./testing/settings-example.ts";

test("reads flat settings, with comments and quotes", () => {
  const parsed = parseSettings(
    [
      "# Codeman settings",
      "model: deepseek/deepseek-v4.1-flash # the default model",
      "",
      "task-budget: '1.5'",
      'max-runs: "4"',
      "max-file-bytes: 2048",
    ].join("\n"),
  );
  assert.deepEqual(parsed, {
    ok: true,
    value: {
      model: "deepseek/deepseek-v4.1-flash",
      "task-budget": 1.5,
      "max-runs": 4,
      "max-file-bytes": 2048,
    },
  });
  assert.deepEqual(parseSettings(""), { ok: true, value: {} });
});

test("rejects anything outside the flat subset", () => {
  const errors = [
    "model:\n  nested: a/b",
    "unknown: 1",
    "model: a/b\nmodel: c/d",
    "task-budget: -2",
    "max-runs: 1.5",
    "max-files: many",
    "model: [a/b]",
    "model: !!str a/b",
    "- model: a/b",
    "model: a/b\\c",
    'model: "a/b',
  ].map((text) => parseSettings(text));
  for (const result of errors) assert.equal(result.ok, false, JSON.stringify(result));
  // Anchors mean the same in YAML: the value they name.
  assert.deepEqual(parseSettings("model: &anchor a/b"), { ok: true, value: { model: "a/b" } });
  const unknown = parseSettings("model: a/b\nsecret: x");
  assert.ok(!unknown.ok && unknown.error.includes("line 2"));
});

test("resolves commands, then inputs, then the file, then the defaults", () => {
  const resolved = resolveSettings(
    { "task-budget": 5 },
    { model: "input/model", "task-budget": 3, "max-runs": 2 },
    { model: "file/model", "monthly-budget": 50, "max-runs": 9 },
  );
  assert.deepEqual(resolved, {
    ok: true,
    value: {
      ...DEFAULTS,
      model: "input/model",
      "task-budget": 5,
      "monthly-budget": 50,
      "max-runs": 2,
    },
  });
});

test("the organization's settings come after the file, and errors name where they are", () => {
  const shared = parseSettings(
    "model: org/model\ntask-budget: 4\nmonthly-budget: 40\nmax-runs: 6\nlanguage: pt-BR",
    SHARED_SETTINGS,
  );
  assert.ok(shared.ok);
  if (!shared.ok) return;
  const layers = [
    { "task-budget": 5 },
    { "max-runs": 2 },
    { model: "file/model", "monthly-budget": 50, "max-runs": 9 },
    shared.value,
  ];
  assert.deepEqual(resolveSettings(...layers), {
    ok: true,
    value: {
      ...DEFAULTS,
      model: "file/model",
      "task-budget": 5,
      "monthly-budget": 50,
      "max-runs": 2,
      language: "pt-BR",
    },
  });
  assert.deepEqual(settingSources(layers), [
    "Settings from the task's commands: task-budget=5.",
    "Settings from the workflow's inputs: max-runs=2.",
    "Settings from .codeman/settings.yml: model=file/model, monthly-budget=50.",
    `Settings from ${SHARED_SETTINGS}: language=pt-BR.`,
  ]);
  assert.deepEqual(settingSources([{}, {}, {}, { model: "org/model" }]), [
    `Settings from ${SHARED_SETTINGS}: model=org/model.`,
  ]);

  const invalid = parseSettings("model: a/b\nsecret: x", SHARED_SETTINGS);
  assert.deepEqual(invalid, {
    ok: false,
    error:
      "the `settings` input (organization variable CODEMAN_SETTINGS), line 2: unknown setting `secret`.",
  });
  const file = parseSettings("secret: x");
  assert.ok(!file.ok && file.error.startsWith(".codeman/settings.yml, line 1:"));
});

test("only the organization's settings set organization-monthly-budget", () => {
  const shared = parseSettings("model: a/b\norganization-monthly-budget: 60", SHARED_SETTINGS);
  assert.ok(shared.ok);
  if (!shared.ok) return;
  assert.equal(shared.value["organization-monthly-budget"], 60);
  const resolved = resolveSettings({}, {}, { "monthly-budget": 30 }, shared.value);
  assert.ok(resolved.ok && resolved.value["organization-monthly-budget"] === 60);
  assert.ok(resolved.ok && resolved.value["monthly-budget"] === 30);
  const none = resolveSettings({ model: "a/b" });
  assert.ok(none.ok && none.value["organization-monthly-budget"] === undefined, "no default");

  assert.deepEqual(parseSettings("model: a/b\norganization-monthly-budget: 1000"), {
    ok: false,
    error:
      ".codeman/settings.yml, line 2: `organization-monthly-budget` can be set only in the organization's settings, the CODEMAN_SETTINGS variable.",
  });
  const profile = parseSettings(
    "model: a/b\nprofiles:\n  - name: p\n    organization-monthly-budget: 1000",
    SHARED_SETTINGS,
  );
  assert.ok(
    !profile.ok && /a profile cannot set `organization-monthly-budget`/.test(profile.error),
  );
  assert.ok(!TASK_SETTINGS.has("organization-monthly-budget"), "nor a command");
  assert.deepEqual(parseSettings("organization-monthly-budget: 0", SHARED_SETTINGS), {
    ok: false,
    error:
      "the `settings` input (organization variable CODEMAN_SETTINGS), line 1: `organization-monthly-budget` must be a positive number.",
  });
});

test("the agent's times: defaults, bounds, a profile's own, and one job's limit", () => {
  const top = resolveSettings({ model: "a/b" });
  assert.ok(top.ok && top.value["agent-minutes"] === 50 && top.value["wrap-up-minutes"] === 10);
  assert.ok(top.ok && agentJobMinutes(top.value) === 70);

  assert.deepEqual(parseSetting("wrap-up-minutes", "0"), { ok: true, value: 0 });
  assert.deepEqual(parseSetting("wrap-up-minutes", "1"), {
    ok: false,
    error: "`wrap-up-minutes` must be 0, which turns the wrap-up off, or from 2 to 30.",
  });
  assert.deepEqual(parseSetting("agent-minutes", "0"), {
    ok: false,
    error: "`agent-minutes` must be a positive whole number.",
  });
  assert.deepEqual(parseSetting("agent-minutes", "301"), {
    ok: false,
    error: "`agent-minutes` must be from 5 to 300.",
  });
  assert.ok(!TASK_SETTINGS.has("agent-minutes"), "not a command");

  const parsed = parseSettings(
    [
      "model: a/b",
      "agent-minutes: 40",
      "profiles:",
      "  - name: slow",
      "    stages: [code]",
      "    agent-minutes: 120",
      "    wrap-up-minutes: 0",
    ].join("\n"),
  );
  assert.ok(parsed.ok);
  if (!parsed.ok) return;
  const code = resolveRun([{}, {}, parsed.value], { stage: "code", tasks: 1 });
  assert.ok(code.ok && code.value.profile === "slow");
  assert.ok(code.ok && code.value.settings["agent-minutes"] === 120);
  assert.ok(code.ok && code.value.settings["wrap-up-minutes"] === 0);
  const plan = resolveRun([{}, {}, parsed.value], { stage: "plan", tasks: 1 });
  assert.ok(plan.ok && plan.value.settings["agent-minutes"] === 40);
  assert.ok(plan.ok && plan.value.settings["wrap-up-minutes"] === 10);

  // GitHub stops a job after 360 minutes: the longest agent and wrap-up still fit in one.
  const longest = { "agent-minutes": 300, "wrap-up-minutes": 30 };
  assert.ok(resolveSettings(longest).ok);
  assert.equal(LIMIT_BOUNDS["agent-minutes"]?.max, longest["agent-minutes"]);
  assert.equal(LIMIT_BOUNDS["wrap-up-minutes"]?.max, longest["wrap-up-minutes"]);
  assert.ok(agentJobMinutes(longest) <= MAX_JOB_MINUTES);
});

test("the budget reserve: a percentage, 10 by default, 0 turns it off, and a profile's own", () => {
  const top = resolveSettings({ model: "a/b" });
  assert.ok(top.ok && top.value["budget-reserve"] === 10);
  assert.deepEqual(parseSetting("budget-reserve", "0"), { ok: true, value: 0 });
  assert.deepEqual(parseSetting("budget-reserve", "50"), { ok: true, value: 50 });
  assert.deepEqual(parseSetting("budget-reserve", "51"), {
    ok: false,
    error: "`budget-reserve` must be 0, which turns the reserve off, or from 1 to 50.",
  });
  for (const text of ["-1", "12.5"]) {
    assert.deepEqual(parseSetting("budget-reserve", text), {
      ok: false,
      error: "`budget-reserve` must be a positive whole number.",
    });
  }
  assert.ok(!TASK_SETTINGS.has("budget-reserve"), "not a command");
  assert.ok(!INPUT_SETTINGS.includes("budget-reserve"), "not a workflow input");

  const organization = parseSettings("budget-reserve: 20", SHARED_SETTINGS);
  assert.deepEqual(organization, { ok: true, value: { "budget-reserve": 20 } });
  const parsed = parseSettings(
    [
      "model: a/b",
      "budget-reserve: 15",
      "profiles:",
      "  - name: pod",
      "    stages: [code]",
      "    budget-reserve: 0",
    ].join("\n"),
  );
  assert.ok(parsed.ok);
  if (!parsed.ok) return;
  const code = resolveRun([{}, {}, parsed.value], { stage: "code", tasks: 1 });
  assert.ok(code.ok && code.value.settings["budget-reserve"] === 0);
  const plan = resolveRun([{}, {}, parsed.value], { stage: "plan", tasks: 1 });
  assert.ok(plan.ok && plan.value.settings["budget-reserve"] === 15);
});

test("concurrency: 1 by default, from 1 to 10, inherited by profiles, and no task's to change", () => {
  const top = resolveSettings({ model: "a/b" });
  assert.ok(top.ok && top.value.concurrency === 1);
  assert.deepEqual(parseSetting("concurrency", "0"), {
    ok: false,
    error: "`concurrency` must be a positive whole number.",
  });
  assert.deepEqual(parseSetting("concurrency", "11"), {
    ok: false,
    error: "`concurrency` must be from 1 to 10.",
  });
  assert.deepEqual(parseSetting("concurrency", "1.5"), {
    ok: false,
    error: "`concurrency` must be a positive whole number.",
  });
  assert.ok(!TASK_SETTINGS.has("concurrency"), "not a command");

  const parsed = parseSettings(
    [
      "model: a/b",
      "concurrency: 3",
      "profiles:",
      "  - name: pod",
      "    stages: [code]",
      "    max-tasks: 2",
      "    provider: runpod-pod",
      '    gpu: "GPU A"',
      "    model: qwen3-coder:30b",
      "    concurrency: 2",
      "  - name: review",
      "    stages: [review]",
      "    model: c/d",
    ].join("\n"),
  );
  assert.ok(parsed.ok);
  if (!parsed.ok) return;
  const layers = [{}, {}, parsed.value];
  const code = resolveRun(layers, { stage: "code", tasks: 2 });
  assert.ok(code.ok && code.value.settings.concurrency === 2, "the profile's own");
  const review = resolveRun(layers, { stage: "review", tasks: 1 });
  assert.ok(review.ok && review.value.settings.concurrency === 3, "the top level's");
  // Each count carries how many instances run at once, and the most tasks one serves.
  const counts = servedCounts(layers, "code");
  assert.ok(counts.ok);
  assert.deepEqual(
    counts.ok
      ? counts.value
          .slice(0, 5)
          .map(({ tasks, profile, concurrency }) => [tasks, profile ?? "top", concurrency])
      : [],
    [
      [1, "pod", { instances: 2, tasks: 2 }],
      // The top level serves every count after the profile, with its own.
      [1, "top", { instances: 3, tasks: 2 }],
      [2, "pod", { instances: 2, tasks: 2 }],
      [2, "top", { instances: 3, tasks: 2 }],
      [3, "top", { instances: 3, tasks: 2 }],
    ],
  );
  // It is not what serves the model: the batch key stays the same.
  const once = parseSettings(
    ["model: a/b", "profiles:", "  - name: review", "    stages: [review]", "    model: c/d"].join(
      "\n",
    ),
  );
  assert.ok(once.ok);
  const without = servedCounts([{}, {}, once.ok ? once.value : {}], "review");
  const withIt = servedCounts(layers, "review");
  assert.equal(
    without.ok ? without.value[0]?.key : undefined,
    withIt.ok ? withIt.value[0]?.key : undefined,
  );
});

test("no setting is required: without a model, the top level serves no agent run", () => {
  const resolved = resolveSettings({}, {}, {});
  assert.deepEqual(resolved, { ok: true, value: { ...DEFAULTS, model: "" } });
  assert.deepEqual(resolveRun([{}, {}, {}], { stage: "plan", tasks: 1 }), {
    ok: false,
    error:
      "No settings apply to the `plan` stage with 1 task(s): no profile does, and the top-level settings have no `model`.",
  });
  // Without a model, the top level is checked for what its provider accepts, not requires.
  const pod = resolveSettings({}, {}, { provider: "runpod-pod" });
  assert.ok(pod.ok && pod.value.model === "" && pod.value.engine === "ollama");
  assert.deepEqual(resolveSettings({}, {}, { gpu: "G" }), {
    ok: false,
    error: "`openrouter` does not accept `gpu`; it takes only `model`.",
  });
  // A profile that inherits no model sets its own.
  const file = parseSettings("profiles:\n  - name: planner\n    stages: [plan]");
  assert.ok(file.ok);
  assert.deepEqual(resolveRun([{}, {}, file.ok ? file.value : {}], { stage: "code", tasks: 1 }), {
    ok: false,
    error:
      "Profile `planner` has no `model`, and the top-level settings have none to inherit: set one in the profile.",
  });
});

test("the language is auto or a language tag, and a task may set it", () => {
  assert.deepEqual(parseSetting("language", "auto"), { ok: true, value: "auto" });
  assert.deepEqual(parseSetting("language", "pt-BR"), { ok: true, value: "pt-BR" });
  assert.equal(parseSetting("language", "português").ok, false);
  assert.equal(parseSetting("language", "pt_BR").ok, false);
  assert.ok(TASK_SETTINGS.has("language"));
});

test("output limits stay within bounds", () => {
  assert.deepEqual(parseSetting("max-label-chars", "200"), { ok: true, value: 200 });
  assert.equal(parseSetting("max-label-chars", "301").ok, false);
  assert.equal(parseSetting("max-options", "1").ok, false);
  assert.equal(parseSetting("max-decisions", "11").ok, false);
  assert.ok(!TASK_SETTINGS.has("max-label-chars"));
  const parsed = parseSettings("max-summary-chars: 5000");
  assert.ok(!parsed.ok && parsed.error.includes("from 1 to 4000"));
});

test("attachment limits: defaults, bounds, 0 where it turns something off, and files only", () => {
  const top = resolveSettings({ model: "a/b" });
  assert.ok(top.ok);
  if (!top.ok) return;
  assert.equal(top.value["max-attachments"], 50);
  assert.equal(top.value["max-attachment-bytes"], 25 * 1024 * 1024);
  assert.equal(top.value["max-attachment-total-bytes"], 100 * 1024 * 1024);
  assert.equal(top.value["max-extracted-bytes"], 200 * 1024 * 1024);
  assert.equal(top.value["max-extracted-files"], 1000);

  assert.deepEqual(parseSetting("max-attachments", "0"), { ok: true, value: 0 });
  assert.deepEqual(parseSetting("max-attachments", "201"), {
    ok: false,
    error: "`max-attachments` must be 0, which turns downloads off, or from 1 to 200.",
  });
  assert.deepEqual(parseSetting("max-extracted-bytes", "0"), { ok: true, value: 0 });
  assert.equal(parseSetting("max-extracted-bytes", String(2 * 1024 ** 3 + 1)).ok, false);
  assert.deepEqual(parseSetting("max-attachment-bytes", "0"), {
    ok: false,
    error: "`max-attachment-bytes` must be a positive whole number.",
  });
  assert.equal(parseSetting("max-attachment-bytes", String(100 * 1024 ** 2 + 1)).ok, false);
  assert.equal(parseSetting("max-attachment-total-bytes", String(1024 ** 3 + 1)).ok, false);
  assert.equal(parseSetting("max-extracted-files", "10001").ok, false);
  assert.equal(parseSetting("max-extracted-files", "1.5").ok, false);

  const parsed = parseSettings("max-attachments: 5\nmax-extracted-bytes: 0");
  assert.deepEqual(parsed, {
    ok: true,
    value: { "max-attachments": 5, "max-extracted-bytes": 0 },
  });
  for (const name of [
    "max-attachments",
    "max-attachment-bytes",
    "max-attachment-total-bytes",
    "max-extracted-bytes",
    "max-extracted-files",
  ] as const) {
    assert.ok(isSettingName(name), name);
    assert.ok(!TASK_SETTINGS.has(name), `${name} is no command`);
    assert.ok(!INPUT_SETTINGS.includes(name), `${name} is no input`);
  }
  const profile = parseSettings(
    ["profiles:", "  - name: p", "    stages: [code]", "    max-attachments: 3"].join("\n"),
  );
  assert.ok(!profile.ok && profile.error.includes("a profile cannot set `max-attachments`"));
});

test("a run takes as many tasks as the profiles' counts allow, and one without them", () => {
  const counts = (...profiles: string[]) => {
    const file = parseSettings(["model: a/b", "profiles:", ...profiles].join("\n"));
    assert.ok(file.ok, file.ok ? "" : file.error);
    return tasksPerRun([{}, {}, file.ok ? file.value : {}]);
  };
  assert.equal(tasksPerRun([{}, {}, { model: "a/b" }]), 1, "no profiles");
  assert.equal(counts("  - name: a", "    stages: [plan]"), 1, "no count condition");
  assert.equal(counts("  - name: a", "    tasks: 4", "  - name: b", "    max-tasks: 3"), 4);
  assert.equal(counts("  - name: a", "    min-tasks: 2", "    max-tasks: 5"), 5);
  assert.equal(counts("  - name: a", "    min-tasks: 2"), MAX_TASKS, "Codeman's cap");
  assert.equal(MAX_TASKS, 10);
  // The repository's list replaces the organization's whole, its counts too.
  const shared = parseSettings("profiles:\n  - name: wide\n    max-tasks: 8\n    model: a/b");
  assert.ok(shared.ok);
  const organization = shared.ok ? shared.value : {};
  assert.equal(tasksPerRun([{}, {}, organization]), 8);
  assert.equal(tasksPerRun([{}, {}, { profiles: [] }, organization]), 1);
});

test("a profile serves at most its count of tasks, which pods' num-parallel defaults to", () => {
  const most = (profile: string | undefined, ...profiles: string[]) => {
    const file = parseSettings(["model: a/b", "profiles:", ...profiles].join("\n"));
    assert.ok(file.ok, file.ok ? "" : file.error);
    return mostTasks([{}, {}, file.ok ? file.value : {}], profile);
  };
  const exact = ["  - name: four", "    tasks: 4", "    model: a/b"];
  const range = ["  - name: range", "    min-tasks: 2", "    max-tasks: 3", "    model: a/b"];
  const upTo = ["  - name: up-to", "    max-tasks: 3", "    model: a/b"];
  const atLeast = ["  - name: at-least", "    min-tasks: 2", "    model: a/b"];
  const any = ["  - name: any", "    stages: [code]", "    model: a/b"];
  assert.equal(most("four", ...exact, ...upTo), 4, "`tasks`");
  assert.equal(most("up-to", ...exact, ...upTo), 3, "`max-tasks`");
  assert.equal(most("range", ...exact, ...range), 3, "`max-tasks` with `min-tasks`");
  assert.equal(most("at-least", ...exact, ...atLeast), MAX_TASKS, "`min-tasks` alone: the cap");
  assert.equal(most("any", ...exact, ...any), 4, "no counts: the run's cap");
  assert.equal(most(undefined, ...exact, ...upTo), 4, "the top level: the run's cap");
  assert.equal(most("any", ...any), 1, "no count anywhere: one at a time");
  assert.equal(mostTasks([{}, {}, { model: "a/b" }], undefined), 1, "no profiles");
  // The responsible person's example: 4 on the full GPU, up to 3 on the MIG partition.
  const example = parseSettings(exampleSettings());
  assert.ok(example.ok);
  const layers = [{}, {}, example.ok ? example.value : {}];
  assert.equal(mostTasks(layers, "parallel-tasks"), 4);
  assert.equal(mostTasks(layers, "mig"), 3);
});

test("conditions sit at the profile's first level, and hold for the run's count", () => {
  const profile = (...lines: string[]) => {
    const file = parseSettings(["profiles:", "  - name: p", ...lines, "    model: a/b"].join("\n"));
    assert.ok(file.ok, file.ok ? "" : file.error);
    const [first] = file.ok ? (file.value.profiles ?? []) : [];
    assert.ok(first);
    return first;
  };
  const holds = (found: ReturnType<typeof profile>, stage: Stage, tasks: number) =>
    applies(found, { stage, tasks });
  const exact = profile("    tasks: 4");
  assert.deepEqual(exact.conditions, { tasks: 4 });
  assert.deepEqual(
    [1, 3, 4, 5].map((tasks) => holds(exact, "code", tasks)),
    [false, false, true, false],
  );
  const upTo = profile("    stages: [code, test]", "    max-tasks: 3");
  assert.deepEqual(
    [1, 3, 4].map((tasks) => holds(upTo, "code", tasks)),
    [true, true, false],
  );
  assert.equal(holds(upTo, "plan", 1), false, "another stage");
  const range = profile("    min-tasks: 2", "    max-tasks: 3");
  assert.deepEqual(
    [1, 2, 3, 4].map((tasks) => holds(range, "review", tasks)),
    [false, true, true, false],
  );
  const atLeast = profile("    min-tasks: 2");
  assert.deepEqual(
    [1, 2, 10].map((tasks) => holds(atLeast, "web", tasks)),
    [false, true, true],
  );
  const always = profile();
  assert.deepEqual(always.conditions, {});
  assert.ok(
    STAGES.every((stage) => holds(always, stage, 7)),
    "every stage, any count",
  );
  // The stages a node runs at once: 1 for a single stage, the default; a team's members and its
  // merge agent (decisions 1 and 3 of the plan for profiles by team size).
  const atOnce = (found: ReturnType<typeof profile>, stage: Stage, stageCount?: number) =>
    applies(found, { stage, tasks: 1, ...(stageCount === undefined ? {} : { stageCount }) });
  const small = profile("    max-stages: 3");
  assert.deepEqual(small.conditions, { "max-stages": 3 });
  assert.deepEqual(
    [undefined, 1, 3, 4].map((count) => atOnce(small, "code", count)),
    [true, true, true, false],
    "a single stage counts 1",
  );
  const big = profile("    stages: [merge, code]", "    min-stages: 4", "    max-tasks: 2");
  assert.deepEqual(
    [1, 3, 4, 10].map((count) => atOnce(big, "merge", count)),
    [false, false, true, true],
  );
  assert.equal(atOnce(big, "test", 4), false, "another stage");
  assert.equal(applies(big, { stage: "code", tasks: 3, stageCount: 4 }), false, "both counts");
  // Any whole number from 1: a team has no cap on members (decision 4 of the plan for media
  // stages in teams).
  const one = profile("    max-stages: 1");
  assert.deepEqual(one.conditions, { "max-stages": 1 });
  assert.deepEqual(
    [1, 2].map((count) => atOnce(one, "code", count)),
    [true, false],
  );
  const large = profile("    min-stages: 11");
  assert.deepEqual(large.conditions, { "min-stages": 11 });
  assert.deepEqual(
    [10, 11, 40].map((count) => atOnce(large, "code", count)),
    [false, true, true],
  );
  const exactly = profile("    min-stages: 3", "    max-stages: 3");
  assert.deepEqual(
    [2, 3, 4].map((count) => atOnce(exactly, "design", count)),
    [false, true, false],
  );
});

test("the counts at which a stage is served, and by what", () => {
  const layers = (lines: string[]) => {
    const file = parseSettings(lines.join("\n"));
    assert.ok(file.ok, file.ok ? "" : file.error);
    return [{}, {}, file.ok ? file.value : {}];
  };
  const pods = layers([
    "profiles:",
    "  - name: four",
    "    stages: [code]",
    "    tasks: 4",
    "    model: a/b",
    "  - name: up-to-two",
    "    stages: [code]",
    "    max-tasks: 2",
    "    model: c/d",
  ]);
  const code = servedCounts(pods, "code");
  assert.ok(code.ok);
  assert.deepEqual(
    code.value.map(({ tasks, profile, place, pod }) => [tasks, profile, place, pod]),
    [
      [1, "up-to-two", 1, false],
      [2, "up-to-two", 1, false],
      [4, "four", 0, false],
    ],
  );
  // The same settings at each count share a batch key; another profile's differs.
  const [one, two, four] = code.value;
  assert.equal(one?.key, two?.key);
  assert.notEqual(one?.key, four?.key);
  assert.match(one?.key ?? "", /^[0-9a-f]{16}$/);
  assert.deepEqual(servedCounts(pods, "plan"), { ok: true, value: [] }, "nothing serves it");
  // At a team's count: the profiles whose `min-stages` and `max-stages` hold for it.
  const sizes = layers([
    "profiles:",
    "  - name: small-gpu",
    "    max-stages: 3",
    "    model: a/b",
    "  - name: big-gpu",
    "    min-stages: 4",
    "    model: a/b",
  ]);
  const by = (count?: number) => {
    const found = servedCounts(sizes, "code", count);
    assert.ok(found.ok);
    return [...new Set(found.ok ? found.value.map((one) => one.profile) : [])];
  };
  assert.deepEqual(by(), ["small-gpu"], "a single stage");
  assert.deepEqual(by(3), ["small-gpu"], "2 members and the merge agent");
  assert.deepEqual(by(4), ["big-gpu"], "3 members and the merge agent");
  const smallOnly = layers([
    "profiles:",
    "  - name: small-gpu",
    "    max-stages: 3",
    "    model: a/b",
  ]);
  assert.deepEqual(servedCounts(smallOnly, "merge", 4), { ok: true, value: [] }, "too large");
  // A top level with a model serves every count, after the profiles that do: their fallback.
  const top = layers(["model: e/f", "profiles:", "  - name: four", "    tasks: 4"]);
  const served = servedCounts(top, "plan");
  assert.ok(served.ok);
  assert.deepEqual(
    served.ok ? served.value.map((count) => `${count.tasks} ${count.profile ?? "top"}`) : [],
    [
      "1 top",
      "2 top",
      "3 top",
      "4 four",
      "4 top",
      "5 top",
      "6 top",
      "7 top",
      "8 top",
      "9 top",
      "10 top",
    ],
  );
  assert.ok(served.ok && served.value.every((count) => count.place === (count.profile ? 0 : 1)));
  // Two profiles at one count: each is an offer, in the list's order, with its own key.
  const both = layers([
    "model: e/f",
    "profiles:",
    "  - name: cheap",
    "    stages: [code]",
    "    max-tasks: 1",
    "    model: a/b",
    "    concurrency: 1",
    "  - name: dear",
    "    stages: [code]",
    "    max-tasks: 3",
    "    model: c/d",
  ]);
  const fallbacks = servedCounts(both, "code");
  assert.ok(fallbacks.ok);
  const atOne = fallbacks.ok ? fallbacks.value.filter((count) => count.tasks === 1) : [];
  assert.deepEqual(
    atOne.map(({ profile, place }) => [profile ?? "top", place]),
    [
      ["cheap", 0],
      ["dear", 1],
      ["top", 2],
    ],
  );
  assert.equal(new Set(atOne.map(({ key }) => key)).size, 3);
  // A batch's run resolves the profile it formed for, not the first that holds.
  const dear = resolveRun(both, { stage: "code", tasks: 1 }, { profile: "dear" });
  assert.ok(dear.ok && dear.value.profile === "dear" && dear.value.settings.model === "c/d");
  const first = resolveRun(both, { stage: "code", tasks: 1 });
  assert.ok(first.ok && first.value.profile === "cheap");
  const atTop = resolveRun(both, { stage: "code", tasks: 1 }, { profile: undefined });
  assert.ok(atTop.ok && atTop.value.profile === undefined && atTop.value.settings.model === "e/f");
  assert.deepEqual(resolveRun(both, { stage: "code", tasks: 2 }, { profile: "cheap" }), {
    ok: false,
    error: "Profile `cheap` does not apply to the `code` stage with 2 task(s).",
  });
  // A task's model gives the top level one, for the top level's provider.
  const own = servedCounts([{ model: "g/h" }, {}, pods[2] ?? {}], "plan");
  assert.ok(own.ok && own.value.length === MAX_TASKS);
});

describe("fit-margin", () => {
  const pod = "provider: runpod-pod\nmodel: qwen3-coder:30b\ngpu: GPU-A\n";
  test("a whole percentage, 10 by default on the pod providers, 0 turns it off", () => {
    for (const provider of ["runpod-pod", "salad-pod"]) {
      const resolved = resolveSettings({}, {}, { provider, model: "m:1", gpu: "GPU-A" } as never);
      assert.ok(resolved.ok && resolved.value["fit-margin"] === 10, provider);
    }
    assert.deepEqual(parseSetting("fit-margin", "0"), { ok: true, value: 0 });
    assert.deepEqual(parseSetting("fit-margin", "50"), { ok: true, value: 50 });
    assert.deepEqual(parseSetting("fit-margin", "51"), {
      ok: false,
      error: "`fit-margin` must be 0, which turns the margin off, or from 1 to 50.",
    });
    for (const text of ["-1", "12.5", "ten"]) {
      assert.deepEqual(parseSetting("fit-margin", text), {
        ok: false,
        error: "`fit-margin` must be a positive whole number.",
      });
    }
    assert.ok(!TASK_SETTINGS.has("fit-margin"), "not a command");
    assert.ok(!INPUT_SETTINGS.includes("fit-margin"), "not a workflow input");
  });

  test("only the pod providers take it, at the top level or in a profile", () => {
    const top = parseSettings(`${pod}fit-margin: 20`);
    assert.ok(top.ok);
    const resolved = resolveSettings({}, {}, top.ok ? top.value : {});
    assert.ok(resolved.ok && resolved.value["fit-margin"] === 20);
    const openrouter = resolveSettings({}, {}, { model: "a/b", "fit-margin": 5 });
    assert.ok(
      !openrouter.ok && openrouter.error.includes("`openrouter` does not accept `fit-margin`"),
    );
    const serverless = resolveSettings(
      {},
      {},
      { provider: "runpod-serverless", model: "a/b", endpoint: "abc", "fit-margin": 5 },
    );
    assert.ok(
      !serverless.ok &&
        serverless.error.includes("`runpod-serverless` does not accept `fit-margin`"),
    );
    const file = parseSettings(
      `${pod}fit-margin: 20\nprofiles:\n  - name: salad\n    stages: [code]\n    provider: salad-pod\n    model: m:1\n    gpu: GPU-S\n    hosts: [community]\n    fit-margin: 0\n  - name: plan\n    stages: [plan]\n    provider: openrouter\n    model: a/b`,
    );
    assert.ok(file.ok, file.ok ? "" : file.error);
    if (!file.ok) return;
    const code = resolveRun([{}, {}, file.value], { stage: "code", tasks: 1 });
    assert.ok(code.ok && code.value.settings["fit-margin"] === 0, JSON.stringify(code));
    const test = resolveRun([{}, {}, file.value], { stage: "test", tasks: 1 });
    assert.ok(test.ok && test.value.settings["fit-margin"] === 20);
    // A profile that names another provider drops it, like `pod-reuse`.
    const plan = resolveRun([{}, {}, file.value], { stage: "plan", tasks: 1 });
    assert.ok(plan.ok && plan.value.settings["fit-margin"] === undefined);
  });

  test("the default leaves a batch key as it was", () => {
    const resolved = resolveSettings(
      {},
      {},
      { provider: "runpod-pod", model: "m:1", gpu: "GPU-A" },
    );
    assert.ok(resolved.ok);
    if (!resolved.ok) return;
    const { "fit-margin": _margin, ...before } = resolved.value;
    assert.equal(batchKey(resolved.value, "p", 2), batchKey(before as Settings, "p", 2));
    assert.notEqual(
      batchKey({ ...resolved.value, "fit-margin": 0 }, "p", 2),
      batchKey(resolved.value, "p", 2),
    );
  });
});

test("OpenRouter is the default provider, and takes only OpenRouter model IDs", () => {
  const resolved = resolveSettings({}, {}, { model: "deepseek/deepseek-v4.1-flash" });
  assert.ok(resolved.ok && resolved.value.provider === "openrouter");
  assert.ok(resolved.ok && resolved.value.engine === undefined);
  assert.ok(resolved.ok && !("pod-reuse" in resolved.value));
  const ollamaName = resolveSettings({}, {}, { model: "qwen3-coder:30b" });
  assert.ok(!ollamaName.ok && ollamaName.error.includes("OpenRouter model ID"));
  const gpu = parseSettings('provider: openrouter\nmodel: a/b\ngpu: "NVIDIA RTX A6000"');
  assert.ok(gpu.ok);
  const refused = resolveSettings({}, {}, gpu.ok ? gpu.value : {});
  assert.deepEqual(refused, {
    ok: false,
    error: "`openrouter` does not accept `gpu`; it takes only `model`.",
  });
});

test("pods need a GPU, serve Ollama models, and keep the pod for the task", () => {
  const file = parseSettings(
    'provider: runpod-pod\nmodel: qwen3-coder:30b\ngpu: "NVIDIA RTX A6000"',
  );
  assert.ok(file.ok);
  const resolved = resolveSettings({}, {}, file.ok ? file.value : {});
  assert.ok(resolved.ok);
  if (!resolved.ok) return;
  assert.equal(resolved.value.provider, "runpod-pod");
  assert.equal(resolved.value.gpu, "NVIDIA RTX A6000");
  assert.equal(resolved.value.engine, "ollama");
  assert.equal(resolved.value["pod-reuse"], "task");

  const noGpu = resolveSettings({}, {}, { provider: "runpod-pod", model: "qwen3-coder:30b" });
  assert.ok(!noGpu.ok && noGpu.error.includes("`runpod-pod` needs `gpu`"));
  const wrongEngine = resolveSettings(
    {},
    {},
    { provider: "runpod-pod", model: "qwen3-coder:30b", gpu: "G", engine: "sglang" },
  );
  assert.ok(!wrongEngine.ok && wrongEngine.error.includes("does not offer the engine `sglang`"));
  const wrongModel = resolveSettings(
    {},
    {},
    { provider: "runpod-pod", model: "~org/model", gpu: "G1" },
  );
  assert.ok(!wrongModel.ok && wrongModel.error.includes("model name of the engine `ollama`"));
  const endpoint = resolveSettings(
    {},
    {},
    { provider: "runpod-pod", model: "qwen3-coder:30b", gpu: "G", endpoint: "abc" },
  );
  assert.ok(!endpoint.ok && endpoint.error.includes("`runpod-pod` does not accept `endpoint`"));
});

test("Serverless needs an endpoint, by ID or URL, serves vLLM models, and takes no GPU", () => {
  const file = parseSettings(
    [
      "provider: runpod-serverless",
      "endpoint: https://api.runpod.ai/v2/abc123xyz/openai/v1",
      "model: Qwen/Qwen3-Coder-30B-A3B-Instruct",
    ].join("\n"),
  );
  assert.ok(file.ok && file.value.endpoint === "abc123xyz", "the URL's endpoint ID");
  const resolved = resolveSettings({}, {}, file.ok ? file.value : {});
  assert.ok(resolved.ok && resolved.value.engine === "vllm");
  assert.ok(resolved.ok && resolved.value.endpoint === "abc123xyz");
  const elsewhere = parseSettings("endpoint: https://example.com/v2/abc123xyz/run");
  assert.ok(
    !elsewhere.ok &&
      elsewhere.error.startsWith(
        ".codeman/settings.yml, line 1: `endpoint` takes only URLs of `https://api.runpod.ai`",
      ),
  );
  const noEndpoint = resolveSettings(
    {},
    {},
    { provider: "runpod-serverless", model: "Qwen/Qwen3-Coder-30B-A3B-Instruct" },
  );
  assert.ok(!noEndpoint.ok && noEndpoint.error.includes("`runpod-serverless` needs `endpoint`"));
  const gpu = resolveSettings(
    {},
    {},
    {
      provider: "runpod-serverless",
      endpoint: "abc",
      gpu: "G",
      model: "Qwen/Qwen3-Coder-30B-A3B-Instruct",
    },
  );
  assert.ok(!gpu.ok && gpu.error.startsWith("`runpod-serverless` does not accept `gpu`"));
});

test("checks each provider setting on its own, and a task may set its GPU", () => {
  assert.equal(parseSetting("provider", "self-hosted").ok, false);
  assert.equal(parseSetting("provider", "runpod-serverless").ok, true);
  assert.equal(parseSetting("engine", "llama.cpp").ok, false);
  assert.equal(parseSetting("pod-reuse", "run").ok, true);
  assert.equal(parseSetting("gpu", "NVIDIA GeForce RTX 4090").ok, true);
  assert.equal(parseSetting("gpu", "x; rm").ok, false);
  // Salad names its GPU classes with their memory.
  assert.equal(parseSetting("gpu", "RTX 4090 (24 GB)").ok, true);
  assert.equal(parseSetting("gpu", "(24 GB)").ok, false);
  assert.equal(parseSetting("endpoint", "abc-123").ok, false);
  assert.ok(TASK_SETTINGS.has("gpu") && TASK_SETTINGS.has("model"));
  assert.ok(!TASK_SETTINGS.has("provider"));
});

test("an old name stops the run with an error that gives the new one", () => {
  const cases: [string, string][] = [
    ["gpu-type: NVIDIA RTX A6000", "`gpu-type` is now `gpu`."],
    ["inference: openrouter", "`inference` is now `provider`: write `provider: openrouter`."],
    [
      "inference: self-hosted",
      "`inference` is now `provider`: write `provider: runpod-pod` or `provider: runpod-serverless`.",
    ],
    [
      "gpu-mode: serverless",
      "`gpu-mode` is now part of `provider`: write `provider: runpod-serverless`.",
    ],
    ["gpu-mode: pod", "`gpu-mode` is now part of `provider`: write `provider: runpod-pod`."],
    [
      "gpu-provider: runpod",
      "`gpu-provider` is now part of `provider`: write `provider: runpod-pod` or `provider: runpod-serverless`.",
    ],
    [
      "serverless-endpoint: abc123",
      "`serverless-endpoint` is now `endpoint`, with `provider: runpod-serverless`.",
    ],
    ["inference-profiles: []", "`inference-profiles` is now `profiles`."],
  ];
  for (const [text, error] of cases) {
    assert.deepEqual(parseSettings(`model: a/b\n${text}`), {
      ok: false,
      error: `.codeman/settings.yml, line 2: ${error}`,
    });
  }
  // Conditions belong to profiles, at their first level; `when` and `parallel-tasks` are gone.
  const conditions: [string, string][] = [
    [
      "model: a/b\nwhen:\n  stages: [plan]",
      "line 2: `when` is gone, and conditions belong to profiles: write them in a profile, under `profiles`, beside its `name`. The top-level settings apply when no profile does.",
    ],
    ...(
      [
        "stages: [plan]",
        "tasks: 2",
        "min-tasks: 2",
        "max-tasks: 2",
        "min-stages: 2",
        "max-stages: 3",
      ] as const
    ).map((text): [string, string] => [
      `model: a/b\n${text}`,
      `line 2: \`${text.split(":")[0]}\` is a profile's condition: write it in a profile, under \`profiles\`. The top-level settings apply when no profile does.`,
    ]),
    [
      "model: a/b\nparallel-tasks: 3",
      "line 2: `parallel-tasks` is no longer a setting: a run takes as many tasks as its profiles' `tasks`, `min-tasks` and `max-tasks` allow, and one at a time when none sets them. For up to 3 tasks at once, write `max-tasks: 3` in a profile.",
    ],
    [
      "profiles:\n  - name: a\n    when:\n      stages: [plan]",
      "line 3: `when` is gone: write the profile's conditions (`stages`, `tasks`, `min-tasks`, `max-tasks`, `min-stages`, `max-stages`) directly in the profile, beside its `name`.",
    ],
    [
      "profiles:\n  - name: a\n    when: plan",
      "line 3: `when` is gone: write the profile's conditions",
    ],
    [
      "profiles:\n  - name: a\n    parallel-tasks: 2",
      "line 3: `parallel-tasks` is no longer a condition: write `min-tasks: 2` for at least 2 tasks in the run, or `tasks: 2` for exactly 2.",
    ],
  ];
  for (const [text, error] of conditions) {
    const parsed = parseSettings(text);
    assert.ok(!parsed.ok && parsed.error.startsWith(`.codeman/settings.yml, ${error}`), text);
  }
  assert.deepEqual(parseSettings("parallel-tasks: 2", SHARED_SETTINGS), {
    ok: false,
    error: `${SHARED_SETTINGS}, line 1: \`parallel-tasks\` is no longer a setting: a run takes as many tasks as its profiles' \`tasks\`, \`min-tasks\` and \`max-tasks\` allow, and one at a time when none sets them. For up to 2 tasks at once, write \`max-tasks: 2\` in a profile.`,
  });
  assert.equal(parseSetting("max-runs", "2").ok, true);
  assert.ok(!isSettingName("parallel-tasks"), "no longer a setting");

  // In a profile, and in the organization's settings.
  assert.deepEqual(parseSettings("profiles:\n  - name: a\n    gpu-type: G"), {
    ok: false,
    error: ".codeman/settings.yml, line 3: `gpu-type` is now `gpu`.",
  });
  assert.deepEqual(parseSettings("inference-profiles: []", SHARED_SETTINGS), {
    ok: false,
    error: `${SHARED_SETTINGS}, line 1: \`inference-profiles\` is now \`profiles\`.`,
  });
});

test("reads profiles: a list of blocks, with conditions", () => {
  const valid = parseSettings(
    [
      "model: anthropic/claude-sonnet-4.5     # the default profile",
      "profiles:",
      "  - name: small-pod",
      "    stages: [route, code, test]",
      "    min-tasks: 2                      # when the run has at least 2 tasks",
      "    max-tasks: 4",
      "    provider: runpod-pod",
      "    gpu: NVIDIA RTX A6000",
      "    model: qwen3-coder:30b",
      "",
      "  # A block list of stages reads as the brackets do.",
      "  - name: coder",
      "    stages:",
      "      - code",
      "      - 'test'",
      "    model: qwen/qwen3-coder",
      "max-runs: 4",
    ].join("\n"),
  );
  assert.deepEqual(valid, {
    ok: true,
    value: {
      model: "anthropic/claude-sonnet-4.5",
      profiles: [
        {
          name: "small-pod",
          conditions: { stages: ["route", "code", "test"], "min-tasks": 2, "max-tasks": 4 },
          settings: {
            provider: "runpod-pod",
            gpu: "NVIDIA RTX A6000",
            model: "qwen3-coder:30b",
          },
        },
        {
          name: "coder",
          conditions: { stages: ["code", "test"] },
          settings: { model: "qwen/qwen3-coder" },
        },
      ],
      "max-runs": 4,
    },
  });
  const sameIndent = parseSettings(
    "model: a/b\nprofiles:\n- name: planner\n  stages: [plan]\n  model: c/d\nmax-runs: 2",
  );
  assert.deepEqual(sameIndent, {
    ok: true,
    value: {
      model: "a/b",
      profiles: [{ name: "planner", conditions: { stages: ["plan"] }, settings: { model: "c/d" } }],
      "max-runs": 2,
    },
  });
  assert.deepEqual(parseSettings("profiles: []"), { ok: true, value: { profiles: [] } });
  const flowMapping = parseSettings("profiles:\n  - name: a\n    stages: {code: 1}");
  assert.ok(!flowMapping.ok && flowMapping.error.includes("line 3"), "not in the subset");
});

test("rejects malformed profiles, naming the line", () => {
  const cases: [string, string][] = [
    ["profiles:\n  - model: a/b", "line 2: a profile needs a `name`."],
    [
      "profiles:\n  - name: a\n    task-budget: 5",
      "line 3: a profile cannot set `task-budget`; it sets only `provider`, `model`, `engine`, `gpu`, `endpoint`, `pod-reuse`, `hosts`, `priority`, `fit-margin`, `ollama`, `vllm`, `agent-minutes`, `wrap-up-minutes`, `budget-reserve`, `concurrency`.",
    ],
    ["profiles:\n  - name: a\n    secret: x", "line 3: unknown setting `secret`."],
    ["profiles:\n  - name: a\n    provider: spot", "line 3: `provider` must be one of"],
    ["profiles:\n  - name: a\n  - name: a", "line 3: two profiles are named `a`."],
    ["profiles:\n  - name: a b", "line 2: a profile's `name` must be"],
    [
      "profiles:\n  - name: a\n    stages: [Deploy_1]",
      "line 3: `stages` must list stages by name, Codeman's `plan`, `route`, `web`",
    ],
    ["profiles:\n  - name: a\n    stages: []", "line 3: `stages` must list"],
    ["profiles:\n  - name: a\n    stages: code", "line 3: `stages` must list"],
    [
      "profiles:\n  - name: a\n    tasks: 0",
      "line 3: `tasks` must be a whole number from 1 to 10: the tasks of a batch, which run at once with the same settings.",
    ],
    ["profiles:\n  - name: a\n    max-tasks: 11", "line 3: `max-tasks` must be a whole number"],
    ["profiles:\n  - name: a\n    min-tasks: 1.5", "line 3: `min-tasks` must be a whole number"],
    ["profiles:\n  - name: a\n    tasks: [2]", "line 3: `tasks` must be a whole number"],
    [
      "profiles:\n  - name: a\n    tasks: 4\n    max-tasks: 4",
      "line 2: `tasks` is an exact count: write it alone, or `min-tasks` and `max-tasks` for a range.",
    ],
    ["profiles:\n  - name: a\n    min-tasks: 2\n    tasks: 4", "line 2: `tasks` is an exact count"],
    [
      "profiles:\n  - name: a\n    min-tasks: 4\n    max-tasks: 3",
      "line 2: `min-tasks` must not be more than `max-tasks`.",
    ],
    [
      "profiles:\n  - name: a\n    min-stages: 0",
      "line 3: `min-stages` must be a whole number from 1: the stages a node runs at once, 1 for a single stage, or a team's members and its merge agent.",
    ],
    ["profiles:\n  - name: a\n    max-stages: 0", "line 3: `max-stages` must be a whole number"],
    ["profiles:\n  - name: a\n    max-stages: two", "line 3: `max-stages` must be a whole number"],
    [
      "profiles:\n  - name: a\n    min-stages: 4\n    max-stages: 3",
      "line 2: `min-stages` must not be more than `max-stages`.",
    ],
    ["profiles:\n  - name: a\n    labels: [x]", "line 3: unknown setting `labels`."],
    ["profiles: [a, b]", "line 1: `profiles` must be a list of profiles"],
    ["profiles:\n  - a", "line 2: `profiles` must be a list of profiles"],
    ["profiles:", "line 1: `profiles` must be a list of profiles"],
    ["profiles:\n  - name: a\n     model: b/c", "line 3: unexpected indentation."],
    ["profiles:\n  - name: a\n   model: b/c", "line 3: unexpected indentation."],
    ["profiles:\n  -\n    name: a", "line 2: expected a value after `-`"],
    ["profiles:\n  - - name: a", "line 2: a list item cannot be a list."],
    ["profiles:\n\t- name: a", "line 2: indent with spaces, not tabs."],
    ["model: [a/b", "line 1: an item of `model` is not a plain value."],
    ["model: [a/b] x", "line 1: expected only a comment after the list of `model`."],
    ["model: a/b\nmodel:\n  - c/d", "line 2: `model` appears twice."],
    ["model:\n  - c/d", "line 1: the value of `model` is not a plain value."],
    ["model: a: b", "line 1: the value of `model` is not a plain value."],
    ["max-runs: 2\n  max-files: 3", "line 2: unexpected indentation."],
  ];
  for (const [text, error] of cases) {
    const parsed = parseSettings(text);
    assert.ok(!parsed.ok, text);
    if (!parsed.ok)
      assert.ok(parsed.error.startsWith(`.codeman/settings.yml, ${error}`), parsed.error);
  }
});

test("today's flat files read the same, and the template is one", () => {
  const text = readFileSync("templates/settings.yml", "utf8");
  assert.ok(parseSettings(text).ok);
  // Each provider's block and the profiles, once uncommented, read too; a provider's block
  // names the settings the provider accepts.
  const blocks = text.split(/\n\n/).filter((part) => /^# (provider|profiles):/m.test(part));
  const named = blocks.map((block) => {
    const uncommented = parseSettings(block.replace(/^# (?=[a-z-]+:( \S+| "[^"]*")?$| {2})/gm, ""));
    assert.ok(uncommented.ok, uncommented.ok ? "" : uncommented.error);
    return uncommented.ok ? uncommented.value : {};
  });
  for (const name of ["runpod-pod", "runpod-serverless", "salad-pod"] as const) {
    const block = named.find((settings) => settings.provider === name && !settings.profiles);
    assert.deepEqual(
      Object.keys(block ?? {})
        .filter((setting) => setting !== "provider")
        .sort(),
      [
        ...Object.keys(PROVIDERS[name].settings),
        ...Object.keys(PROVIDERS[name].blocks ?? {}),
      ].sort(),
      name,
    );
  }
  assert.ok(named.some((settings) => settings.profiles?.[0]?.name === "small-pod"));
  assert.deepEqual(parseSettings("gpu: \"NVIDIA RTX A6000\"\nmodel: '~a/b' # latest"), {
    ok: true,
    value: { gpu: "NVIDIA RTX A6000", model: "~a/b" },
  });
  // A plain value of several words, as YAML reads it.
  assert.deepEqual(parseSettings("gpu: NVIDIA RTX  A6000 # two spaces"), {
    ok: true,
    value: { gpu: "NVIDIA RTX  A6000" },
  });
  assert.deepEqual(parseSettings("gpu: RTX 4090 (24 GB)"), {
    ok: true,
    value: { gpu: "RTX 4090 (24 GB)" },
  });
});

/** The plan's example, with a profile per stage and the default for the others. */
function profiled(extra: PartialSettings = {}) {
  const file = parseSettings(
    [
      "model: anthropic/claude-sonnet-4.5",
      "profiles:",
      "  - name: crowded",
      "    min-tasks: 2",
      "    model: deepseek/deepseek-v4.1-flash",
      "  - name: planner",
      "    stages: [plan, route]",
      "    model: openai/gpt-5",
      "  - name: small-pod",
      "    stages: [code, test]",
      "    provider: runpod-pod",
      "    gpu: NVIDIA RTX A6000",
      "    model: qwen3-coder:30b",
      "  - name: reviewer",
      "    stages: [review]",
      "    provider: runpod-serverless",
      "    endpoint: abc123",
      "    model: Qwen/Qwen3-Coder-30B-A3B-Instruct",
    ].join("\n"),
  );
  assert.ok(file.ok);
  return file.ok ? [extra, {}, file.value] : [];
}

test("a run uses the first profile whose conditions hold, else the top-level settings", () => {
  const layers = profiled();
  const run = (stage: Stage, tasks = 1) => {
    const resolved = resolveRun(layers, { stage, tasks });
    assert.ok(resolved.ok, resolved.ok ? "" : resolved.error);
    return resolved.ok ? resolved.value : undefined;
  };
  assert.deepEqual(
    STAGES.map((stage) => [stage, run(stage)?.profile, run(stage)?.settings.model]),
    [
      ["plan", "planner", "openai/gpt-5"],
      ["route", "planner", "openai/gpt-5"],
      ["web", undefined, "anthropic/claude-sonnet-4.5"],
      ["design", undefined, "anthropic/claude-sonnet-4.5"],
      ["code", "small-pod", "qwen3-coder:30b"],
      ["test", "small-pod", "qwen3-coder:30b"],
      ["review", "reviewer", "Qwen/Qwen3-Coder-30B-A3B-Instruct"],
    ],
  );
  const pod = run("code")?.settings;
  assert.equal(pod?.provider, "runpod-pod");
  assert.equal(pod?.engine, "ollama");
  assert.equal(pod?.["pod-reuse"], "task");
  assert.equal(run("review")?.settings.engine, "vllm", "the provider's engine");
  assert.equal(run("web")?.settings.provider, "openrouter");
  assert.equal(run("code", 2)?.profile, "crowded", "first in the file's order");
  assert.deepEqual(run("plan")?.accounts, ["openrouter", "runpod"]);
  // Without a run, as for recording answers, no profile applies.
  const top = resolveSettings(...layers);
  assert.ok(top.ok && top.value.model === "anthropic/claude-sonnet-4.5");
  assert.ok(top.ok && !("profiles" in top.value));
});

test("a profile on another provider leaves out the top level's provider settings", () => {
  const file = parseSettings(
    [
      "provider: runpod-pod",
      "gpu: NVIDIA RTX A6000",
      "pod-reuse: run",
      "model: qwen3-coder:30b",
      "profiles:",
      "  - name: reviewer",
      "    stages: [review]",
      "    provider: runpod-serverless",
      "    endpoint: https://api.runpod.ai/v2/abc123/run",
      "    model: Qwen/Qwen3-Coder-30B-A3B-Instruct",
      "  - name: planner",
      "    stages: [plan]",
      "    provider: openrouter",
      "    model: openai/gpt-5",
      "  - name: big-pod",
      "    stages: [code]",
      "    gpu: NVIDIA A100 80GB PCIe",
    ].join("\n"),
  );
  assert.ok(file.ok, file.ok ? "" : file.error);
  const layers = [{}, {}, file.ok ? file.value : {}];
  const settings = (stage: Stage) => {
    const resolved = resolveRun(layers, { stage, tasks: 1 });
    assert.ok(resolved.ok, resolved.ok ? "" : resolved.error);
    return resolved.ok ? resolved.value.settings : undefined;
  };
  const review = settings("review");
  assert.deepEqual(
    [review?.provider, review?.endpoint, review?.engine, review?.gpu, review?.["pod-reuse"]],
    ["runpod-serverless", "abc123", "vllm", undefined, undefined],
  );
  const plan = settings("plan");
  assert.deepEqual([plan?.provider, plan?.gpu, plan?.engine], ["openrouter", undefined, undefined]);
  // A profile on the same provider keeps the top level's settings it does not set.
  const code = settings("code");
  assert.deepEqual(
    [code?.provider, code?.gpu, code?.["pod-reuse"], code?.model],
    ["runpod-pod", "NVIDIA A100 80GB PCIe", "run", "qwen3-coder:30b"],
  );
  // A profile's settings must fit its own provider.
  const wrong = parseSettings(
    "model: a/b\nprofiles:\n  - name: planner\n    stages: [plan]\n    gpu: GPU",
  );
  const resolved = resolveRun([{}, {}, wrong.ok ? wrong.value : {}], { stage: "code", tasks: 1 });
  assert.deepEqual(resolved, {
    ok: false,
    error: "Profile `planner`: `openrouter` does not accept `gpu`; it takes only `model`.",
  });
});

test("a layer on another provider leaves out the provider settings it inherits", () => {
  const shared = parseSettings(
    "provider: runpod-pod\ngpu: GPU\nmodel: qwen3-coder:30b",
    SHARED_SETTINGS,
  );
  assert.ok(shared.ok);
  if (!shared.ok) return;
  const openrouter = resolveSettings(
    {},
    {},
    { provider: "openrouter", model: "a/b" },
    shared.value,
  );
  assert.ok(openrouter.ok && openrouter.value.gpu === undefined);
  const kept = resolveSettings({}, {}, { provider: "runpod-pod" }, shared.value);
  assert.ok(kept.ok && kept.value.gpu === "GPU", "the same provider keeps them");
});

test("a task's model applies to the runs on the top level's provider, and must fit it", () => {
  const layers = profiled({ model: "deepseek/deepseek-v4.1-flash", "task-budget": 5 });
  const run = (stage: Stage) => {
    const resolved = resolveRun(layers, { stage, tasks: 1 });
    assert.ok(resolved.ok, resolved.ok ? "" : resolved.error);
    return resolved.ok ? [resolved.value.profile, resolved.value.settings.model] : [];
  };
  // It overrides a profile on the same provider, and never reaches one on another provider.
  assert.deepEqual(run("web"), [undefined, "deepseek/deepseek-v4.1-flash"]);
  assert.deepEqual(run("plan"), ["planner", "deepseek/deepseek-v4.1-flash"]);
  assert.deepEqual(run("code"), ["small-pod", "qwen3-coder:30b"]);
  assert.deepEqual(run("review"), ["reviewer", "Qwen/Qwen3-Coder-30B-A3B-Instruct"]);
  const code = resolveRun(layers, { stage: "code", tasks: 1 });
  assert.equal(code.ok && code.value.settings["task-budget"], 5);
  // One that does not fit the top level's provider is an error on every run, which `select`
  // reports, going on without it.
  for (const stage of ["plan", "code"] as const) {
    const pod = resolveRun(profiled({ model: "qwen3-coder:480b" }), { stage, tasks: 1 });
    assert.deepEqual(pod, {
      ok: false,
      error:
        "The task's `model` is for `openrouter`, the top-level settings' provider. With `openrouter`, `model` must be an OpenRouter model ID, such as `provider/model`, not `qwen3-coder:480b`.",
    });
  }
});

test("a task's GPU applies to the runs whose provider accepts it", () => {
  const layers = profiled({ gpu: "NVIDIA RTX A5000" });
  const code = resolveRun(layers, { stage: "code", tasks: 1 });
  assert.ok(code.ok && code.value.settings.gpu === "NVIDIA RTX A5000");
  const plan = resolveRun(layers, { stage: "plan", tasks: 1 });
  assert.ok(plan.ok && plan.value.settings.gpu === undefined);
  const review = resolveRun(layers, { stage: "review", tasks: 1 });
  assert.ok(review.ok && review.value.settings.gpu === undefined);
  // When no provider of the settings accepts it, it is an error, which `select` reports.
  const none = resolveRun([{ gpu: "G" }, {}, { model: "a/b" }], { stage: "code", tasks: 1 });
  assert.deepEqual(none, {
    ok: false,
    error: "No provider of the settings accepts `gpu`: they name `openrouter`.",
  });
});

test("every profile must fit with the top-level settings, whichever stage runs", () => {
  const file = parseSettings(
    "model: a/b\nprofiles:\n  - name: pods\n    stages: [code]\n    provider: runpod-pod\n    model: qwen3-coder:30b",
  );
  assert.ok(file.ok);
  const resolved = resolveRun([{}, {}, file.ok ? file.value : {}], { stage: "plan", tasks: 1 });
  assert.ok(!resolved.ok && resolved.error.startsWith("Profile `pods`: `runpod-pod` needs `gpu`"));
});

test("the repository's profiles replace the organization's whole, and the log names them", () => {
  const shared = parseSettings(
    "model: org/model\nprofiles:\n  - name: org-plan\n    stages: [plan]\n    model: org/planner",
    SHARED_SETTINGS,
  );
  const file = parseSettings(
    "profiles:\n  - name: repo-code\n    stages: [code]\n    model: repo/coder",
  );
  assert.ok(shared.ok && file.ok);
  if (!shared.ok || !file.ok) return;
  const layers = [{}, {}, file.value, shared.value];
  const plan = resolveRun(layers, { stage: "plan", tasks: 1 });
  assert.ok(
    plan.ok && plan.value.profile === undefined && plan.value.settings.model === "org/model",
  );
  const code = resolveRun(layers, { stage: "code", tasks: 1 });
  assert.ok(code.ok && code.value.profile === "repo-code");
  assert.deepEqual(settingSources(layers), [
    "Settings from .codeman/settings.yml: profiles=[repo-code].",
    `Settings from ${SHARED_SETTINGS}: model=org/model.`,
  ]);
  // A file without profiles keeps the organization's; `[]` removes them.
  const kept = resolveRun([{}, {}, {}, shared.value], { stage: "plan", tasks: 1 });
  assert.ok(kept.ok && kept.value.profile === "org-plan");
  const none = parseSettings("profiles: []");
  const removed = resolveRun([{}, {}, none.ok ? none.value : {}, shared.value], {
    stage: "plan",
    tasks: 1,
  });
  assert.ok(removed.ok && removed.value.profile === undefined);
});

test("a layer or profile that changes provider must set its own model", () => {
  const code = { stage: "code", tasks: 1 } as const;
  const pods = (profile: string[]) =>
    parseSettings(
      [
        "model: deepseek/deepseek-v4.1-flash",
        "profiles:",
        "  - name: small-pod",
        "    stages: [code]",
        ...profile,
      ].join("\n"),
    );
  const pod = ["    provider: runpod-pod", '    gpu: "NVIDIA RTX A6000"'];
  const without = pods(pod);
  assert.ok(without.ok);
  const error =
    "Profile `small-pod` names `runpod-pod`, but inherits `openrouter` from the top level, so it must set its own `model`, one for `runpod-pod`.";
  // Whichever stage runs, and even when the task sets a model.
  for (const own of [{}, { model: "qwen3-coder:30b" }]) {
    for (const stage of ["plan", "code"] as const) {
      assert.deepEqual(
        resolveRun([own, {}, without.ok ? without.value : {}], { stage, tasks: 1 }),
        {
          ok: false,
          error,
        },
      );
    }
  }
  const own = pods([...pod, "    model: qwen3-coder:30b"]);
  const fine = resolveRun([{}, {}, own.ok ? own.value : {}], code);
  assert.ok(fine.ok && fine.value.settings.model === "qwen3-coder:30b");
  // No provider, or the same one, inherits the model.
  for (const profile of [[], ["    provider: openrouter"]]) {
    const same = parseSettings(
      ["model: deepseek/deepseek-v4.1-flash", "profiles:", "  - name: same", ...profile].join("\n"),
    );
    const resolved = resolveRun([{}, {}, same.ok ? same.value : {}], code);
    assert.ok(resolved.ok, resolved.ok ? "" : resolved.error);
    assert.deepEqual(resolved.ok && [resolved.value.profile, resolved.value.settings.model], [
      "same",
      "deepseek/deepseek-v4.1-flash",
    ]);
  }

  // A repository's file that overrides the organization's provider, or the default `openrouter`.
  const file = { provider: "runpod-pod", gpu: "NVIDIA RTX A6000" } as const;
  const organization = parseSettings("model: deepseek/deepseek-v4.1-flash", SHARED_SETTINGS);
  assert.ok(organization.ok);
  const shared = organization.ok ? organization.value : {};
  const fileError =
    ".codeman/settings.yml names `runpod-pod`, but inherits `openrouter` from Codeman's default, so it must set its own `model`, one for `runpod-pod`.";
  assert.deepEqual(resolveRun([{}, {}, file, shared], code), { ok: false, error: fileError });
  // A manual run's model does not make up for it: scheduled runs have none.
  assert.deepEqual(resolveRun([{}, { model: "qwen3-coder:30b" }, file, shared], code), {
    ok: false,
    error: fileError,
  });
  const set = resolveRun([{}, {}, { ...file, model: "qwen3-coder:30b" }, shared], code);
  assert.ok(set.ok && set.value.settings.model === "qwen3-coder:30b");
  // With no model inherited, none carries over: a layer that inherits the change sets it.
  const noModel = parseSettings('provider: runpod-pod\ngpu: "NVIDIA RTX A6000"', SHARED_SETTINGS);
  assert.ok(noModel.ok);
  for (const layers of [
    [{}, {}, { model: "qwen3-coder:30b" }, noModel.ok ? noModel.value : {}],
    [{}, { model: "qwen3-coder:30b" }, file],
  ]) {
    const resolved = resolveRun(layers, code);
    assert.ok(resolved.ok, resolved.ok ? "" : resolved.error);
    assert.deepEqual(
      resolved.ok && [resolved.value.settings.provider, resolved.value.settings.model],
      ["runpod-pod", "qwen3-coder:30b"],
    );
  }
});

// The examples of docs/settings/provider-settings-across-layers.md, with their outcomes.
describe("provider settings across layers", () => {
  const layer = (lines: string[], source?: string) => {
    const parsed = parseSettings(lines.join("\n"), source);
    assert.ok(parsed.ok, parsed.ok ? "" : parsed.error);
    return parsed.ok ? parsed.value : {};
  };
  const serving = (settings: Partial<Settings> | undefined) => [
    settings?.provider,
    settings?.model,
    settings?.engine,
    settings?.gpu,
    settings?.endpoint,
    settings?.["pod-reuse"],
  ];
  const organization = () =>
    layer(
      [
        "provider: runpod-pod",
        "model: qwen3-coder:30b",
        'gpu: "NVIDIA RTX A6000"',
        "pod-reuse: run",
        "task-budget: 1",
      ],
      SHARED_SETTINGS,
    );

  test("1. a profile that switches provider starts without the provider settings it inherits", () => {
    const file = layer([
      "provider: runpod-pod",
      "model: qwen3-coder:30b",
      'gpu: "NVIDIA RTX A6000"',
      "profiles:",
      "  - name: serverless-review",
      "    stages: [review]",
      "    provider: runpod-serverless",
      "    endpoint: abc123xyz",
      "    model: Qwen/Qwen3-Coder-30B-A3B-Instruct",
    ]);
    const review = resolveRun([{}, {}, file], { stage: "review", tasks: 1 });
    assert.ok(review.ok && review.value.profile === "serverless-review");
    assert.deepEqual(serving(review.ok ? review.value.settings : undefined), [
      "runpod-serverless",
      "Qwen/Qwen3-Coder-30B-A3B-Instruct",
      "vllm",
      undefined,
      "abc123xyz",
      undefined,
    ]);
    const code = resolveRun([{}, {}, file], { stage: "code", tasks: 1 });
    assert.deepEqual(serving(code.ok ? code.value.settings : undefined), [
      "runpod-pod",
      "qwen3-coder:30b",
      "ollama",
      "NVIDIA RTX A6000",
      undefined,
      "task",
    ]);
  });

  test("2. a repository on another provider drops the organization's, but not its budgets", () => {
    const file = layer(["provider: openrouter", "model: deepseek/deepseek-v4.1-flash"]);
    const resolved = resolveRun([{}, {}, file, organization()], { stage: "code", tasks: 1 });
    assert.ok(resolved.ok, resolved.ok ? "" : resolved.error);
    const settings = resolved.ok ? resolved.value.settings : undefined;
    assert.deepEqual(serving(settings), [
      "openrouter",
      "deepseek/deepseek-v4.1-flash",
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    assert.equal(settings?.["task-budget"], 1);
    // Without its own model, the organization's would carry over: the file must set one.
    const alone = resolveRun([{}, {}, layer(["provider: openrouter"]), organization()], {
      stage: "code",
      tasks: 1,
    });
    assert.deepEqual(alone, {
      ok: false,
      error:
        ".codeman/settings.yml names `openrouter`, but inherits `runpod-pod` from the organization's settings, so it must set its own `model`, one for `openrouter`.",
    });
  });

  test("3. no provider, or the same one, keeps the provider settings it inherits", () => {
    for (const lines of [
      ["model: qwen2.5-coder:32b"],
      ["provider: runpod-pod", "model: qwen2.5-coder:32b"],
    ]) {
      const resolved = resolveRun([{}, {}, layer(lines), organization()], {
        stage: "code",
        tasks: 1,
      });
      assert.deepEqual(serving(resolved.ok ? resolved.value.settings : undefined), [
        "runpod-pod",
        "qwen2.5-coder:32b",
        "ollama",
        "NVIDIA RTX A6000",
        undefined,
        "run",
      ]);
    }
    const file = layer([
      "provider: runpod-pod",
      "model: qwen3-coder:30b",
      'gpu: "NVIDIA RTX A6000"',
      "pod-reuse: run",
      "profiles:",
      "  - name: bigger-gpu",
      "    stages: [code]",
      '    gpu: "NVIDIA H100 80GB HBM3"',
      "  - name: other-model",
      "    stages: [test]",
      "    provider: runpod-pod",
      "    model: qwen2.5-coder:32b",
    ]);
    const run = (stage: Stage) => {
      const resolved = resolveRun([{}, {}, file], { stage, tasks: 1 });
      return serving(resolved.ok ? resolved.value.settings : undefined);
    };
    assert.deepEqual(run("code"), [
      "runpod-pod",
      "qwen3-coder:30b",
      "ollama",
      "NVIDIA H100 80GB HBM3",
      undefined,
      "run",
    ]);
    assert.deepEqual(run("test"), [
      "runpod-pod",
      "qwen2.5-coder:32b",
      "ollama",
      "NVIDIA RTX A6000",
      undefined,
      "run",
    ]);
  });

  test("4. a profile that changes provider must set its own model", () => {
    const file = layer([
      "provider: runpod-pod",
      "model: qwen3-coder:30b",
      'gpu: "NVIDIA RTX A6000"',
      "profiles:",
      "  - name: planner",
      "    stages: [plan, route]",
      "    provider: openrouter",
    ]);
    for (const stage of ["plan", "code"] as const) {
      assert.deepEqual(resolveRun([{}, {}, file], { stage, tasks: 1 }), {
        ok: false,
        error:
          "Profile `planner` names `openrouter`, but inherits `runpod-pod` from the top level, so it must set its own `model`, one for `openrouter`.",
      });
    }
    // The other way round too, though an OpenRouter ID has the form of an Ollama name and of a
    // Hugging Face ID.
    const top = ["model: deepseek/deepseek-v4.1-flash", "profiles:", "  - name: gpu"];
    for (const [profile, provider] of [
      [["    provider: runpod-pod", '    gpu: "NVIDIA RTX A6000"'], "runpod-pod"],
      [["    provider: runpod-serverless", "    endpoint: abc123xyz"], "runpod-serverless"],
    ] as const) {
      const resolved = resolveRun([{}, {}, layer([...top, "    stages: [code]", ...profile])], {
        stage: "code",
        tasks: 1,
      });
      assert.deepEqual(resolved, {
        ok: false,
        error: `Profile \`gpu\` names \`${provider}\`, but inherits \`openrouter\` from the top level, so it must set its own \`model\`, one for \`${provider}\`.`,
      });
    }
  });
});

// The responsible person's example, as docs/settings/profiles.md shows it.
test("the example: planning on OpenRouter, 4 tasks on a full GPU or up to 3 on a MIG partition", () => {
  const file = parseSettings(exampleSettings());
  assert.ok(file.ok, file.ok ? "" : file.error);
  const layers = [{}, {}, file.ok ? file.value : {}];
  assert.equal(tasksPerRun(layers), 4);
  const run = (stage: Stage, tasks: number) => {
    const resolved = resolveRun(layers, { stage, tasks });
    assert.ok(resolved.ok, resolved.ok ? "" : resolved.error);
    const settings = resolved.ok ? resolved.value.settings : undefined;
    return [resolved.ok && resolved.value.profile, settings?.provider, settings?.gpu];
  };
  for (const tasks of [1, 4]) {
    assert.deepEqual(run("plan", tasks), ["planner", "openrouter", undefined]);
  }
  const mig = "NVIDIA RTX PRO 6000 Blackwell Server Edition MIG 2g.48gb";
  for (const stage of ["route", "code", "review"] as const) {
    assert.deepEqual(run(stage, 3), ["mig", "runpod-pod", mig]);
    assert.deepEqual(run(stage, 4), [
      "parallel-tasks",
      "runpod-pod",
      "NVIDIA RTX PRO 6000 Blackwell Server Edition",
    ]);
  }
  const code = servedCounts(layers, "code");
  assert.deepEqual(code.ok && code.value.map((count) => [count.tasks, count.profile]), [
    [1, "mig"],
    [2, "mig"],
    [3, "mig"],
    [4, "parallel-tasks"],
  ]);
  // The offers: a code task forms a batch of up to 3 on one MIG pod, or of 4 on a full GPU, with
  // tasks of any repository of the pool; a planning task, a batch of any size on OpenRouter.
  assert.ok(code.ok);
  const keys = new Set(code.value.filter((offer) => offer.profile === "mig").map((o) => o.key));
  assert.equal(keys.size, 1);
  assert.ok(!keys.has(code.value[3]?.key ?? ""));
  assert.ok(code.value.every((offer) => offer.pod));
  const plan = servedCounts(layers, "plan");
  assert.ok(plan.ok && plan.value.length === 10);
  assert.ok(plan.value.every((offer) => !offer.pod && offer.key === plan.value[0]?.key));
  // No top-level model: the runs without an agent need none.
  const top = resolveSettings(...layers);
  assert.ok(top.ok && top.value.model === "" && top.value["task-budget"] === 2);
  // Without `review` in the pod profiles, nothing serves review at any count.
  const noReview = parseSettings(
    exampleSettings().replaceAll(
      "stages: [route, web, design, code, test, review]",
      "stages: [route, web, design, code, test]",
    ),
  );
  assert.ok(noReview.ok);
  assert.deepEqual(servedCounts([{}, {}, noReview.ok ? noReview.value : {}], "review"), {
    ok: true,
    value: [],
  });
});

describe("Ollama settings on pods", () => {
  const parse = (lines: string[], source?: string) => {
    const parsed = parseSettings(lines.join("\n"), source);
    assert.ok(parsed.ok, parsed.ok ? "" : parsed.error);
    return parsed.ok ? parsed.value : {};
  };
  const pod = [
    "provider: runpod-pod",
    "model: qwen3.8:27b-mtp-q4_K_M",
    'gpu: "NVIDIA RTX PRO 6000 Blackwell Server Edition"',
  ];

  test("reads an `ollama` block at the top level and in profiles, with values as Ollama takes them", () => {
    const file = parse([
      ...pod,
      "ollama:",
      "  num-parallel: 04",
      "  kv-cache-type: q8_0",
      "  flash-attention: true",
      "profiles:",
      "  - name: mig",
      "    max-tasks: 3",
      '    gpu: "NVIDIA RTX PRO 6000 Blackwell Server Edition MIG 2g.48gb"',
      "    ollama:",
      "      num-parallel: 3",
      "      context-length: 32768",
      "      load-timeout: 10m",
    ]);
    assert.equal(file.model, "qwen3.8:27b-mtp-q4_K_M", "an underscore needs no quotes");
    assert.deepEqual(file.ollama, {
      "num-parallel": "4",
      "kv-cache-type": "q8_0",
      "flash-attention": "true",
    });
    assert.deepEqual(file.profiles?.[0]?.settings.ollama, {
      "num-parallel": "3",
      "context-length": "32768",
      "load-timeout": "10m",
    });
    const run = (tasks: number) => {
      const resolved = resolveRun([{}, {}, file], { stage: "code", tasks });
      assert.ok(resolved.ok, resolved.ok ? "" : resolved.error);
      return resolved.ok ? resolved.value.settings.ollama : undefined;
    };
    // Each key is inherited on its own: the profile replaces `num-parallel` and keeps the others.
    assert.deepEqual(run(2), {
      "num-parallel": "3",
      "kv-cache-type": "q8_0",
      "flash-attention": "true",
      "context-length": "32768",
      "load-timeout": "10m",
    });
    assert.deepEqual(run(4), file.ollama, "no profile applies: the top level's");
    assert.deepEqual(
      settingSources([{}, {}, file])
        .at(0)
        ?.includes("ollama={num-parallel: 4, kv-cache-type: q8_0, flash-attention: true}"),
      true,
    );
  });

  test("errors name the line, the key and what to write", () => {
    const cases: [string[], string][] = [
      [
        ["ollama:", "  num_parallel: 4"],
        "line 2: `ollama` takes its keys in kebab-case, without `OLLAMA_`: write `num-parallel`, not `num_parallel`.",
      ],
      [
        ["ollama:", "  OLLAMA_NUM_PARALLEL: 4"],
        "line 2: `ollama` takes its keys in kebab-case, without `OLLAMA_`: write `num-parallel`, not `OLLAMA_NUM_PARALLEL`.",
      ],
      [
        ["ollama:", "  host: 0.0.0.0"],
        "line 2: `ollama` cannot set `host`: Codeman runs Ollama on the pod's loopback, where only its gateway reaches it.",
      ],
      [
        ["ollama:", "  OLLAMA_KEEP_ALIVE: 5m"],
        "line 2: `ollama` cannot set `keep-alive`: Codeman keeps the model loaded for as long as the pod lives.",
      ],
      [
        ["ollama:", "  origins: x"],
        "line 2: `ollama` cannot set `origins`: only Codeman's gateway",
      ],
      [["ollama:", "  models: /tmp"], "line 2: `ollama` cannot set `models`:"],
      [["ollama:", "  remotes: x"], "line 2: `ollama` cannot set `remotes`:"],
      [
        ["ollama:", "  debug-log-requests: true"],
        "line 2: `ollama` cannot set `debug-log-requests`:",
      ],
      [
        ["ollama:", "  num-paralel: 4"],
        "line 2: `ollama` does not accept `num-paralel`; it takes `context-length`, `num-parallel`, `max-queue`, `flash-attention`, `kv-cache-type`, `gpu-overhead`, `sched-spread` and `load-timeout` (docs/settings/ollama.md).",
      ],
      [["ollama:", "  debug: 1"], "line 2: `ollama` does not accept `debug`;"],
      [
        ["ollama:", "  num-parallel: four"],
        "line 2: `ollama`'s `num-parallel` must be a whole number, at least 1.",
      ],
      [
        ["ollama:", "  num-parallel: 0"],
        "line 2: `ollama`'s `num-parallel` must be a whole number, at least 1.",
      ],
      [
        ["ollama:", "  gpu-overhead: -1"],
        "line 2: `ollama`'s `gpu-overhead` must be a whole number, at least 0.",
      ],
      [
        ["ollama:", "  flash-attention: yes"],
        "line 2: `ollama`'s `flash-attention` must be `true` or `false`.",
      ],
      [
        ["ollama:", "  kv-cache-type: q5_0"],
        "line 2: `ollama`'s `kv-cache-type` must be one of `f16`, `q8_0`, `q4_0`.",
      ],
      [
        ["ollama:", "  load-timeout: soon"],
        "line 2: `ollama`'s `load-timeout` must be a duration, such as `10m` or `1h30m`, or whole seconds.",
      ],
      [
        ["ollama:", "  num-parallel: [4]"],
        "line 2: the value of `ollama`'s `num-parallel` is not a plain value.",
      ],
      [
        ["ollama:", "  num-parallel: 4", "  num-parallel: 2"],
        "line 3: `num-parallel` appears twice.",
      ],
      [
        ["ollama: 4"],
        "line 1: `ollama` must be a block of Ollama's settings, one `name: value` per line, indented under it, such as `num-parallel: 4`.",
      ],
      [["ollama:"], "line 1: `ollama` must be a block of Ollama's settings"],
      [
        ["ollama: { num-parallel: 4 }"],
        "line 1: the value of `ollama` is in braces, which Codeman does not read: write each `name: value` on its own line, indented under `ollama:`.",
      ],
      [
        ["profiles:", "  - name: a", "    ollama:", "      host: x"],
        "line 4: `ollama` cannot set `host`:",
      ],
    ];
    for (const [lines, error] of cases) {
      const parsed = parseSettings(lines.join("\n"));
      assert.ok(!parsed.ok, lines.join("\n"));
      assert.ok(
        !parsed.ok && parsed.error.startsWith(`.codeman/settings.yml, ${error}`),
        `${lines.join("\n")}\n${parsed.ok ? "" : parsed.error}`,
      );
    }
    assert.deepEqual(parseSetting("ollama", "4").ok, false, "not a value of commands or inputs");
  });

  test("only `runpod-pod` with Ollama takes it", () => {
    const openrouter = resolveSettings(
      {},
      {},
      parse(["model: a/b", "ollama:", "  num-parallel: 2"]),
    );
    assert.deepEqual(openrouter, {
      ok: false,
      error: "`openrouter` does not accept `ollama`; it takes only `model`.",
    });
    const serverless = parse([
      ...pod,
      "profiles:",
      "  - name: review",
      "    stages: [review]",
      "    provider: runpod-serverless",
      "    endpoint: abc123",
      "    model: Qwen/Qwen3-Coder-30B-A3B-Instruct",
      "    ollama:",
      "      num-parallel: 2",
    ]);
    assert.deepEqual(resolveRun([{}, {}, serverless], { stage: "code", tasks: 1 }), {
      ok: false,
      error:
        "Profile `review`: `runpod-serverless` does not accept `ollama`; besides `model`, it takes `engine` and `endpoint`.",
    });
  });

  test("it goes with the provider across layers, key by key", () => {
    const organization = parse([...pod, "ollama:", "  num-parallel: 4"], SHARED_SETTINGS);
    const ollama = (...layers: PartialSettings[]) => {
      const resolved = resolveSettings({}, {}, ...layers, organization);
      assert.ok(resolved.ok, resolved.ok ? "" : resolved.error);
      return resolved.ok ? resolved.value.ollama : undefined;
    };
    assert.deepEqual(ollama({}), { "num-parallel": "4" });
    assert.deepEqual(ollama(parse(["ollama:", "  context-length: 65536"])), {
      "num-parallel": "4",
      "context-length": "65536",
    });
    assert.deepEqual(ollama(parse(["provider: runpod-pod", "ollama:", "  num-parallel: 2"])), {
      "num-parallel": "2",
    });
    assert.equal(ollama(parse(["provider: openrouter", "model: a/b"])), undefined, "dropped");
    // A profile on another provider drops it; one back on pods starts without it.
    const file = parse([
      "profiles:",
      "  - name: planner",
      "    stages: [plan]",
      "    provider: openrouter",
      "    model: a/b",
    ]);
    const plan = resolveRun([{}, {}, file, organization], { stage: "plan", tasks: 1 });
    assert.ok(plan.ok && plan.value.settings.ollama === undefined);
    const code = resolveRun([{}, {}, file, organization], { stage: "code", tasks: 1 });
    assert.ok(code.ok && code.value.settings.ollama?.["num-parallel"] === "4");
  });
});

describe("vLLM settings on pods", () => {
  const parse = (lines: string[], source?: string) => {
    const parsed = parseSettings(lines.join("\n"), source);
    assert.ok(parsed.ok, parsed.ok ? "" : parsed.error);
    return parsed.ok ? parsed.value : {};
  };
  const pod = [
    "provider: runpod-pod",
    "engine: vllm",
    "model: unsloth/Qwen3.8-27B-NVFP4",
    'gpu: "NVIDIA RTX PRO 6000 Blackwell Server Edition"',
  ];

  test("reads a `vllm` block at the top level and in profiles, with values as vLLM takes them", () => {
    const file = parse([
      ...pod,
      "vllm:",
      "  tool-call-parser: qwen3_xml",
      "  reasoning-parser: qwen3",
      "  kv-cache-dtype: fp8",
      "  speculative-method: mtp",
      "  speculative-tokens: 03",
      "  language-model-only: true",
      "  gpu-memory-utilization: .90",
      "profiles:",
      "  - name: mig",
      "    max-tasks: 3",
      '    gpu: "NVIDIA RTX PRO 6000 Blackwell Server Edition MIG 2g.48gb"',
      "    vllm:",
      "      max-model-len: 131072",
      "      enforce-eager: true",
    ]);
    assert.deepEqual(file.vllm, {
      "tool-call-parser": "qwen3_xml",
      "reasoning-parser": "qwen3",
      "kv-cache-dtype": "fp8",
      "speculative-method": "mtp",
      "speculative-tokens": "3",
      "language-model-only": "true",
      "gpu-memory-utilization": "0.9",
    });
    const run = (tasks: number) => {
      const resolved = resolveRun([{}, {}, file], { stage: "code", tasks });
      assert.ok(resolved.ok, resolved.ok ? "" : resolved.error);
      return resolved.ok ? resolved.value.settings : undefined;
    };
    assert.deepEqual(run(2)?.vllm, {
      ...file.vllm,
      "max-model-len": "131072",
      "enforce-eager": "true",
    });
    assert.equal(run(2)?.engine, "vllm");
    assert.deepEqual(run(4)?.vllm, file.vllm, "no profile applies: the top level's");
  });

  test("errors name the line, the key and what to write", () => {
    const cases: [string[], string][] = [
      [
        ["vllm:", "  max_num_seqs: 4"],
        "line 2: `vllm` takes its keys in kebab-case, without `--`: write `max-num-seqs`, not `max_num_seqs`.",
      ],
      [
        ["vllm:", "  MAX_MODEL_LEN: 4096"],
        "line 2: `vllm` takes its keys in kebab-case, without `--`: write `max-model-len`, not `MAX_MODEL_LEN`.",
      ],
      [
        ["vllm:", "  max-num-seq: 4"],
        "line 2: `vllm` does not accept `max-num-seq`; it takes `max-model-len`, `max-num-seqs`,",
      ],
      [
        ["vllm:", "  host: 0.0.0.0"],
        "line 2: `vllm` cannot set `host`: Codeman serves the run's model on the pod's loopback, behind its gateway.",
      ],
      [["vllm:", "  ssl-certfile: x"], "line 2: `vllm` cannot set `ssl-certfile`: only Codeman's"],
      [
        ["vllm:", "  trust_remote_code: true"],
        "line 2: `vllm` cannot set `trust-remote-code`: it runs the model repository's code",
      ],
      [["vllm:", "  tensor-parallel-size: 2"], "line 2: `vllm` cannot set `tensor-parallel-size`:"],
      [["vllm:", "  cpu-offload-gb: 8"], "line 2: `vllm` cannot set `cpu-offload-gb`:"],
      [
        ["vllm:", "  enable-log-requests: true"],
        "line 2: `vllm` cannot set `enable-log-requests`:",
      ],
      [
        ["vllm:", "  speculative-config: x"],
        "line 2: `vllm` takes speculative decoding as keys of their own",
      ],
      [
        ["vllm:", "  tool-call-parser: qwen4"],
        "line 2: `vllm`'s `tool-call-parser` must be one of vLLM 0.32.0's, such as `qwen3_xml`, not `qwen4`",
      ],
      [
        ["vllm:", "  kv-cache-dtype: nvfp4"],
        "line 2: `vllm`'s `kv-cache-dtype` must be one of `auto`, `bfloat16`, `float16`, `fp8`, `fp8_e4m3`, `fp8_e5m2`.",
      ],
      [
        ["vllm:", "  gpu-memory-utilization: 1.5"],
        "line 2: `vllm`'s `gpu-memory-utilization` must be a number above 0 and at most 1",
      ],
      [
        ["vllm:", "  gpu-memory-utilization: 0"],
        "line 2: `vllm`'s `gpu-memory-utilization` must be a number above 0",
      ],
      [
        ["vllm:", "  max-num-seqs: 0"],
        "line 2: `vllm`'s `max-num-seqs` must be a whole number, at least 1.",
      ],
      [
        ["vllm:", "  enforce-eager: yes"],
        "line 2: `vllm`'s `enforce-eager` must be `true` or `false`.",
      ],
      [
        ["vllm:", "  speculative-method: custom_class"],
        "line 2: `vllm`'s `speculative-method` must be one of `mtp`, `ngram`, `eagle3`",
      ],
      [
        ["vllm:", "  speculative-model: draft"],
        "line 2: `vllm`'s `speculative-model` must be a Hugging Face model ID",
      ],
      [["vllm: 4"], "line 1: `vllm` must be a block of vLLM's settings"],
      [
        ["profiles:", "  - name: a", "    vllm:", "      port: 1"],
        "line 4: `vllm` cannot set `port`:",
      ],
    ];
    for (const [lines, error] of cases) {
      const parsed = parseSettings(lines.join("\n"));
      assert.ok(
        !parsed.ok && parsed.error.startsWith(`.codeman/settings.yml, ${error}`),
        `${lines.join("\n")}\n${parsed.ok ? "" : parsed.error}`,
      );
    }
    assert.deepEqual(parseSetting("vllm", "4").ok, false, "not a value of commands or inputs");
  });

  test("a run with vLLM needs a tool call parser, a Hugging Face model and whole blocks", () => {
    const resolve = (...lines: string[]) => resolveSettings({}, {}, parse([...pod, ...lines]));
    assert.deepEqual(resolve(), {
      ok: false,
      error:
        "`vllm` needs `tool-call-parser`, the one that matches the model, such as `qwen3_xml` for Qwen3 models; see the model's card or vLLM's recipe for it (docs/settings/vllm.md).",
    });
    assert.ok(resolve("vllm:", "  tool-call-parser: qwen3_xml").ok);
    const speculative = resolve(
      "vllm:",
      "  tool-call-parser: qwen3_xml",
      "  speculative-method: eagle3",
      "  speculative-tokens: 3",
    );
    assert.ok(!speculative.ok && speculative.error.includes("needs `speculative-model`"));
    const ollama = resolve("vllm:", "  tool-call-parser: hermes", "ollama:", "  num-parallel: 2");
    assert.ok(!ollama.ok && ollama.error.includes("`ollama` configures the engine `ollama`"));
    const top = resolveSettings({}, {}, parse(["provider: runpod-pod", "engine: vllm"]));
    assert.ok(top.ok, "settings without a model serve no run, and need no parser");
  });

  test("a layer or profile that names another engine leaves the other engine's block", () => {
    const organization = parse(
      [
        "provider: runpod-pod",
        "model: qwen3.8:27b-mtp-q4_K_M",
        'gpu: "NVIDIA RTX PRO 6000 Blackwell Server Edition"',
        "ollama:",
        "  num-parallel: 4",
      ],
      SHARED_SETTINGS,
    );
    const file = parse([
      "engine: vllm",
      "model: unsloth/Qwen3.8-27B-NVFP4",
      "vllm:",
      "  tool-call-parser: qwen3_xml",
      "profiles:",
      "  - name: ollama-pod",
      "    stages: [plan]",
      "    engine: ollama",
      "    model: qwen3:8b",
      "    ollama:",
      "      context-length: 65536",
    ]);
    const code = resolveRun([{}, {}, file, organization], { stage: "code", tasks: 1 });
    assert.ok(code.ok, code.ok ? "" : code.error);
    assert.equal(code.ok && code.value.settings.ollama, undefined, "the organization's dropped");
    assert.deepEqual(code.ok && code.value.settings.vllm, { "tool-call-parser": "qwen3_xml" });
    const plan = resolveRun([{}, {}, file, organization], { stage: "plan", tasks: 1 });
    assert.ok(plan.ok, plan.ok ? "" : plan.error);
    assert.equal(plan.ok && plan.value.settings.vllm, undefined);
    assert.deepEqual(plan.ok && plan.value.settings.ollama, { "context-length": "65536" });
  });
});

test("`pool` lists the organizations that batch together, only in the organization's settings", () => {
  const shared = parseSettings("pool: [Organization-A, organization-b]", SHARED_SETTINGS);
  assert.deepEqual(shared, { ok: true, value: { pool: ["Organization-A", "organization-b"] } });
  assert.deepEqual(parseSettings("model: a/b\npool: [a, b]"), {
    ok: false,
    error:
      ".codeman/settings.yml, line 2: `pool` can be set only in the organization's settings, the CODEMAN_SETTINGS variable.",
  });
  for (const value of ["a", "[]", "[a, -b]", "[a, a/b]", `[${"x,".repeat(10)}y]`]) {
    const parsed = parseSettings(`pool: ${value}`, SHARED_SETTINGS);
    assert.ok(!parsed.ok && /line 1: `pool` must list/.test(parsed.error), value);
  }
  const twice = parseSettings("pool: [a, A]", SHARED_SETTINGS);
  assert.ok(!twice.ok && twice.error.endsWith("`pool` lists an organization twice."));
  const profile = parseSettings("profiles:\n  - name: p\n    pool: [a]", SHARED_SETTINGS);
  assert.ok(!profile.ok && /unknown setting `pool`/.test(profile.error));
  // It is not a run's setting: the resolved settings leave it out, and the log names it.
  const layers = [{}, {}, {}, { model: "a/b", pool: ["a", "b"] }];
  const resolved = resolveSettings(...layers);
  assert.ok(resolved.ok && !("pool" in resolved.value));
  assert.ok(settingSources(layers).some((line) => line.includes("pool=[a, b]")));
});

test("`warm-pods` says whether a warm pod comes first, only in the organization's settings", () => {
  for (const value of WARM_PODS) {
    assert.deepEqual(parseSettings(`warm-pods: ${value}`, SHARED_SETTINGS), {
      ok: true,
      value: { "warm-pods": value },
    });
  }
  assert.deepEqual(parseSettings("model: a/b\nwarm-pods: in-order"), {
    ok: false,
    error:
      ".codeman/settings.yml, line 2: `warm-pods` can be set only in the organization's settings, the CODEMAN_SETTINGS variable.",
  });
  for (const value of ["last", "[first]", "true"]) {
    const parsed = parseSettings(`warm-pods: ${value}`, SHARED_SETTINGS);
    assert.ok(
      !parsed.ok && parsed.error.endsWith("line 1: `warm-pods` must be `first` or `in-order`."),
      value,
    );
  }
  const profile = parseSettings("profiles:\n  - name: p\n    warm-pods: first", SHARED_SETTINGS);
  assert.ok(!profile.ok && /unknown setting `warm-pods`/.test(profile.error));
  // It is not a run's setting: the resolved settings leave it out, and the log names it.
  const layers = [{}, {}, {}, { model: "a/b", "warm-pods": "in-order" as const }];
  const resolved = resolveSettings(...layers);
  assert.ok(resolved.ok && !("warm-pods" in resolved.value));
  assert.ok(settingSources(layers).some((line) => line.includes("warm-pods=in-order")));
});

describe("hosts and priority", () => {
  const pod = "provider: runpod-pod\nmodel: qwen3-coder:30b\ngpu: GPU-A\n";
  test("the file lists kinds of host as a list, in either form, or one kind", () => {
    for (const [text, hosts] of [
      ["hosts: [community, secure]", "community,secure"],
      ["hosts:\n  - secure\n  - community", "secure,community"],
      ["hosts: community", "community"],
    ] as const) {
      assert.deepEqual(parseSettings(pod + text), {
        ok: true,
        value: { provider: "runpod-pod", model: "qwen3-coder:30b", gpu: "GPU-A", hosts },
      });
    }
    for (const [text, error] of [
      ["hosts: [secure, datacenter]", "line 4: `hosts` must list some of `secure`, `community`"],
      ["hosts: [secure, secure]", "line 4: `hosts` lists a value twice"],
      ["hosts: []", "line 4: `hosts` must list some of"],
      // Before its provider is known, any provider's value: Runpod's and Salad's.
      ["priority: spot", "line 4: `priority` must be one of `on-demand`, `high`, `medium`"],
    ] as const) {
      const parsed = parseSettings(pod + text);
      assert.ok(!parsed.ok && parsed.error.includes(error), parsed.ok ? text : parsed.error);
    }
    const profile = parseSettings(
      "profiles:\n  - name: p\n    provider: runpod-pod\n    model: m:1\n    gpu: GPU-A\n    hosts: [community]",
    );
    assert.ok(profile.ok && profile.value.profiles?.[0]?.settings.hosts === "community");
  });

  test("only the settings files set `hosts`: neither a task's commands nor a manual run's inputs", () => {
    assert.ok(FILE_SETTINGS.has("hosts"));
    assert.ok(!TASK_SETTINGS.has("hosts"));
    assert.ok(!INPUT_SETTINGS.includes("hosts"));
  });

  test("a provider without pods drops the `hosts` it inherits, like `gpu`", () => {
    const file = parseSettings(
      `${pod}hosts: [community, secure]\nprofiles:\n  - name: plan\n    stages: [plan]\n    provider: openrouter\n    model: a/b`,
    );
    assert.ok(file.ok);
    const plan = resolveRun([{}, {}, file.value], { stage: "plan", tasks: 1 });
    assert.ok(plan.ok && plan.value.settings.hosts === undefined, JSON.stringify(plan));
    const code = resolveRun([{}, {}, file.value], { stage: "code", tasks: 1 });
    assert.ok(code.ok && code.value.settings.hosts === "community,secure");
    // As with `gpu`, a top level on OpenRouter cannot set it.
    const top = resolveRun([{}, {}, { model: "a/b", hosts: "secure" }], {
      stage: "code",
      tasks: 1,
    });
    assert.ok(!top.ok && top.error.includes("`openrouter` does not accept `hosts`"));
  });

  test("the defaults leave a batch key as it was", () => {
    const resolved = resolveSettings(
      {},
      {},
      { provider: "runpod-pod", model: "m:1", gpu: "GPU-A" },
    );
    assert.ok(resolved.ok);
    const { hosts: _hosts, priority: _priority, ...before } = resolved.value;
    assert.equal(resolved.value.hosts, "secure");
    assert.equal(batchKey(resolved.value, "p", 2), batchKey(before as Settings, "p", 2));
    assert.notEqual(
      batchKey({ ...resolved.value, hosts: "community" }, "p", 2),
      batchKey(resolved.value, "p", 2),
    );
  });
});

test("a profile's stages may name the pipeline's own stages", () => {
  const parsed = parseSettings(
    "profiles:\n  - name: cheap\n    stages: [showcase, review]\n    model: a/b",
  );
  assert.ok(parsed.ok, parsed.ok ? "" : parsed.error);
  assert.deepEqual(parsed.ok && parsed.value.profiles?.[0]?.conditions.stages, [
    "showcase",
    "review",
  ]);
});

describe("groups and kinds", () => {
  const parse = (lines: string[]) => {
    const parsed = parseSettings(lines.join("\n"));
    assert.ok(parsed.ok, parsed.ok ? "" : parsed.error);
    return parsed.ok ? parsed.value : {};
  };
  /** The plan's example: a pod group and an OpenRouter group, the generators' kinds declared. */
  const example = [
    "profiles:",
    "  - name: director",
    "    stages: [image, video, audio, model-3d, preview]",
    "    provider: runpod-pod",
    "    gpu: NVIDIA RTX 4090",
    "    model: qwen3-coder:30b",
    "    group: studio",
    "  - name: painter",
    "    stages: [image, preview]",
    "    model: black-forest-labs/FLUX.2-klein-4B",
    "    kind: image",
    "    group: studio",
    "  - name: writer",
    "    stages: [design]",
    "    model: deepseek/deepseek-v4.1-flash",
    "    group: atelier",
    "  - name: illustrator",
    "    stages: [design]",
    "    model: bytedance-seed/seedream-4.5",
    "    kind: image",
    "    group: atelier",
  ];
  const run = (layers: SettingsLayer[], stage: Stage, tasks = 1) => {
    const resolved = resolveRun(layers, { stage, tasks });
    assert.ok(resolved.ok, resolved.ok ? "" : resolved.error);
    return resolved.ok ? resolved.value : undefined;
  };
  const error = (lines: string[], stage: Stage = "image") => {
    const resolved = resolveRun([{}, {}, parse(lines)], { stage, tasks: 1 });
    assert.ok(!resolved.ok, `expected an error for:\n${lines.join("\n")}`);
    return resolved.ok ? "" : resolved.error;
  };

  test("reads `group` and `kind` in profiles only", () => {
    const file = parse(example);
    assert.deepEqual(
      file.profiles?.map(({ name, group, kind }) => [name, group, kind]),
      [
        ["director", "studio", undefined],
        ["painter", "studio", "image"],
        ["writer", "atelier", undefined],
        ["illustrator", "atelier", "image"],
      ],
    );
    const errors: [string, RegExp][] = [
      ["group: studio", /`group` is a profile's key: write it in a profile/],
      ["kind: image", /`kind` is a profile's key/],
      [
        "profiles:\n  - name: a\n    model: a/b\n    group: two words",
        /line 4: a profile's `group` must be letters/,
      ],
      [
        "profiles:\n  - name: a\n    model: a/b\n    kind: mesh",
        /line 4: a profile's `kind` must be one of `text`, `image`, `video`, `speech`, `music`, `3d`/,
      ],
      ["profiles:\n  - name: a\n    model: a/b\n    kind: [image]", /`kind` must be one of/],
    ];
    for (const [text, expected] of errors) {
      const parsed = parseSettings(text);
      assert.ok(!parsed.ok && expected.test(parsed.error), parsed.ok ? text : parsed.error);
    }
  });

  test("a group on a pod: its profiles take the first one's provider and pod settings", () => {
    const layers = [{}, {}, parse(example)];
    const image = run(layers, "image");
    assert.equal(image?.profile, "director", "a generator never serves the agent");
    assert.deepEqual(
      image?.tools.map(({ kind, profile, settings }) => [
        kind,
        profile,
        settings.provider,
        settings.gpu,
        settings.model,
        settings.hosts,
        settings["pod-reuse"],
      ]),
      [
        [
          "image",
          "painter",
          "runpod-pod",
          "NVIDIA RTX 4090",
          "black-forest-labs/FLUX.2-klein-4B",
          "secure",
          "task",
        ],
      ],
    );
    assert.equal(image?.tools[0]?.shared, true, "the agent's pod serves it");
    assert.deepEqual(run(layers, "video")?.tools, [], "painter does not serve `video`");
    // The pod serves every model of its group, whatever the stage (decision 4).
    for (const stage of ["image", "video"] as const) {
      assert.deepEqual(run(layers, stage)?.generators, [
        { kind: "image", model: "black-forest-labs/FLUX.2-klein-4B", profile: "painter" },
      ]);
    }
    assert.deepEqual(run(layers, "design")?.generators, [], "OpenRouter's group is no pod");
    assert.equal(run(layers, "preview")?.tools[0]?.profile, "painter");
    // A task's GPU follows the group: the agent's and its tools' alike.
    const moved = run([{ gpu: "NVIDIA A40" }, {}, parse(example)], "image");
    assert.deepEqual(
      [moved?.settings.gpu, moved?.tools[0]?.settings.gpu],
      ["NVIDIA A40", "NVIDIA A40"],
    );
  });

  test("a group on OpenRouter: its generators are tools of its agents only", () => {
    const layers = [{}, {}, parse(["model: openai/gpt-5", ...example])];
    const design = run(layers, "design");
    assert.equal(design?.profile, "writer");
    assert.deepEqual(
      design?.tools.map(({ kind, profile, settings }) => [kind, profile, settings.provider]),
      [["image", "illustrator", "openrouter"]],
    );
    assert.equal(design?.tools[0]?.shared, true, "on the agent's task key");
    // When the top level serves the stage, OpenRouter's generator has no task key to run on.
    const busy = resolveRun(layers, { stage: "design", tasks: 1 }, { profile: undefined });
    assert.ok(busy.ok, busy.ok ? "" : busy.error);
    assert.deepEqual(busy.ok && [busy.value.profile, busy.value.tools], [undefined, []]);
  });

  test("a generator on a pod outside any group is a tool of whatever agent serves the stage", () => {
    const voice = [
      "  - name: voice",
      "    stages: [audio]",
      "    provider: salad-pod",
      "    gpu: RTX 4090 (24 GB)",
      "    model: Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice",
      "    kind: speech",
    ];
    const layers = [
      {},
      {},
      parse([
        "model: openai/gpt-5",
        "profiles:",
        ...voice,
        "  - name: composer",
        "    stages: [audio]",
        "    provider: runpod-pod",
        "    gpu: NVIDIA RTX 4090",
        "    model: ACE-Step/acestep-v15-xl-turbo-diffusers",
        "    kind: music",
        "    max-tasks: 4",
        "  - name: second-voice",
        "    provider: runpod-pod",
        "    gpu: NVIDIA RTX 4090",
        "    model: openbmb/VoxCPM2",
        "    kind: speech",
      ]),
    ];
    const audio = run(layers, "audio");
    assert.equal(audio?.profile, undefined, "the top level serves the agent");
    assert.deepEqual(
      audio?.tools.map(({ kind, profile }) => [kind, profile]),
      [
        ["speech", "voice"],
        ["music", "composer"],
      ],
      "the first profile of each kind, in the list's order",
    );
    assert.deepEqual(
      audio?.tools.map(({ shared }) => shared),
      [false, false],
      "each needs a pod of its own",
    );
    assert.deepEqual(
      run(layers, "audio", 5)?.tools.map(({ profile }) => profile),
      ["voice"],
      "a tool's conditions hold for the run",
    );
    assert.deepEqual(
      run(layers, "code")?.tools.map(({ profile }) => profile),
      ["second-voice"],
    );
    // A generator's counts do not make a run take more tasks.
    assert.equal(tasksPerRun(layers), 1);
    // Nor does a generator serve a stage that no agent serves.
    const alone = servedCounts([{}, {}, parse(["profiles:", ...voice])], "audio");
    assert.deepEqual(alone, { ok: true, value: [] });
  });

  test("the assets stage gets a tool of every kind that profiles serve it", () => {
    const layers = [
      {},
      {},
      parse([
        "model: openai/gpt-5",
        "profiles:",
        "  - name: painter",
        "    stages: [assets, image]",
        "    provider: runpod-pod",
        "    gpu: NVIDIA RTX 4090",
        "    model: black-forest-labs/FLUX.2-klein-4B",
        "    kind: image",
        "  - name: voice",
        "    stages: [assets]",
        "    provider: runpod-pod",
        "    gpu: NVIDIA RTX 4090",
        "    model: openbmb/VoxCPM2",
        "    kind: speech",
        "  - name: sculptor",
        "    stages: [assets]",
        "    provider: runpod-pod",
        "    gpu: NVIDIA RTX 4090",
        "    model: tencent/Hunyuan3D-2.1",
        "    kind: 3d",
      ]),
    ];
    assert.deepEqual(
      run(layers, "assets")?.tools.map(({ kind, profile }) => [kind, profile]),
      [
        ["image", "painter"],
        ["speech", "voice"],
        ["3d", "sculptor"],
      ],
    );
    assert.deepEqual(
      run(layers, "image")?.tools.map(({ profile }) => profile),
      ["painter"],
    );
  });

  test("a tool outside the agent's instance gets its pod: its own, or its group's", () => {
    const layers = [
      {},
      {},
      parse([
        "model: openai/gpt-5",
        "profiles:",
        "  - name: director",
        "    stages: [code]",
        "    max-tasks: 2",
        "    provider: runpod-pod",
        "    gpu: NVIDIA RTX 4090",
        "    model: qwen3-coder:30b",
        "    group: studio",
        "  - name: painter",
        "    stages: [image]",
        "    model: black-forest-labs/FLUX.2-klein-4B",
        "    kind: image",
        "    group: studio",
        "  - name: voice",
        "    stages: [audio]",
        "    max-tasks: 3",
        "    provider: runpod-pod",
        "    gpu: NVIDIA RTX 4090",
        "    model: openbmb/VoxCPM2",
        "    kind: speech",
        "  - name: sculptor",
        "    stages: [model-3d]",
        "    provider: runpod-pod",
        "    gpu: NVIDIA A40",
        "    model: stabilityai/TripoSR",
        "    kind: 3d",
        "    group: media",
        "  - name: drawer",
        "    stages: [model-3d]",
        "    model: black-forest-labs/FLUX.2-klein-4B",
        "    kind: image",
        "    group: media",
      ]),
    ];
    const pods = (stage: Stage) =>
      run(layers, stage)?.tools.map(({ profile, shared, pod }) => ({
        profile,
        shared,
        pod: pod && {
          profile: pod.profile,
          primary: pod.primary,
          model: pod.settings.model,
          gpu: pod.settings.gpu,
          generators: pod.generators.map(({ profile: name }) => name),
          parallel: pod.parallel,
        },
      }));
    // On OpenRouter, the agent reaches the group's pod, whose language model is its primary.
    assert.deepEqual(pods("image"), [
      {
        profile: "painter",
        shared: false,
        pod: {
          profile: "director",
          primary: true,
          model: "qwen3-coder:30b",
          gpu: "NVIDIA RTX 4090",
          generators: ["painter"],
          parallel: 2,
        },
      },
    ]);
    const image = run(layers, "image")?.tools[0]?.pod;
    assert.equal(image?.key, image && batchKey(image.settings, "director", 2), "the agent's key");
    // Outside any group, a pod of its own.
    assert.deepEqual(pods("audio"), [
      {
        profile: "voice",
        shared: false,
        pod: {
          profile: "voice",
          primary: false,
          model: "openbmb/VoxCPM2",
          gpu: "NVIDIA RTX 4090",
          generators: ["voice"],
          parallel: 3,
        },
      },
    ]);
    // A group of generators only: one pod, its first profile's, for both tools.
    const media = {
      profile: "sculptor",
      primary: false,
      model: "stabilityai/TripoSR",
      gpu: "NVIDIA A40",
      generators: ["sculptor", "drawer"],
      // Its profile sets no count: the run's cap, as for any profile.
      parallel: 2,
    };
    assert.deepEqual(pods("model-3d"), [
      { profile: "sculptor", shared: false, pod: media },
      { profile: "drawer", shared: false, pod: media },
    ]);
    // The agent's own group's tools need no pod of their own.
    assert.equal(run(layers, "code")?.profile, "director");
  });

  test("the profiles of a group need the same provider and account", () => {
    assert.equal(
      error([
        "profiles:",
        "  - name: director",
        "    provider: runpod-pod",
        "    gpu: NVIDIA RTX 4090",
        "    model: qwen3-coder:30b",
        "    group: studio",
        "  - name: painter",
        "    provider: salad-pod",
        "    gpu: RTX 4090 (24 GB)",
        "    model: black-forest-labs/FLUX.2-klein-4B",
        "    kind: image",
        "    group: studio",
      ]),
      "Profiles `director` and `painter` share the group `studio`, one instance, so they need the same provider and account, not `runpod-pod` and `salad-pod`.",
    );
    assert.match(
      error([
        "profiles:",
        "  - name: writer",
        "    model: deepseek/deepseek-v4.1-flash",
        "    group: atelier",
        "  - name: painter",
        "    provider: runpod-pod",
        "    gpu: NVIDIA RTX 4090",
        "    model: black-forest-labs/FLUX.2-klein-4B",
        "    group: atelier",
      ]),
      /not `openrouter` and `runpod-pod`/,
    );
  });

  test("on a pod, the profiles of a group need the same GPU, hosts, priority, reuse and margin", () => {
    const cases: [string, string, string][] = [
      ["gpu", "NVIDIA A40", "not `NVIDIA RTX 4090` and `NVIDIA A40`"],
      ["hosts", "[secure, community]", "not `secure` and `secure,community`"],
      ["pod-reuse", "run", "not `task` and `run`"],
      ["fit-margin", "20", "not `10` and `20`"],
    ];
    for (const [name, value, expected] of cases) {
      assert.equal(
        error([
          "profiles:",
          "  - name: director",
          "    provider: runpod-pod",
          "    gpu: NVIDIA RTX 4090",
          "    model: qwen3-coder:30b",
          "    group: studio",
          "  - name: painter",
          "    model: black-forest-labs/FLUX.2-klein-4B",
          "    kind: image",
          "    group: studio",
          `    ${name}: ${value}`,
        ]),
        `Profiles \`director\` and \`painter\` share the group \`studio\`, one instance, a pod, so they need the same \`${name}\`, ${expected}.`,
      );
    }
    assert.match(
      error([
        "provider: salad-pod",
        "gpu: RTX 4090 (24 GB)",
        "hosts: [community]",
        "profiles:",
        "  - name: director",
        "    model: qwen3-coder:30b",
        "    priority: low",
        "    group: studio",
        "  - name: painter",
        "    model: black-forest-labs/FLUX.2-klein-4B",
        "    kind: image",
        "    group: studio",
        "    priority: high",
      ]),
      /a pod, so they need the same `priority`, not `low` and `high`/,
    );
    assert.match(
      error([
        "profiles:",
        "  - name: painter",
        "    provider: runpod-pod",
        "    gpu: NVIDIA RTX 4090",
        "    model: black-forest-labs/FLUX.2-klein-4B",
        "    kind: image",
        "    group: studio",
        "  - name: director",
        "    model: qwen3-coder:30b",
        "    group: studio",
      ]),
      /^Group `studio`'s first profile is its pod's primary engine, so it must be a language model's: list `director` before `painter`\.$/,
    );
    // One pod serves one language model, its primary engine's.
    assert.match(
      error([
        "profiles:",
        "  - name: director",
        "    provider: runpod-pod",
        "    gpu: NVIDIA RTX 4090",
        "    model: qwen3-coder:30b",
        "    group: studio",
        "  - name: assistant",
        "    model: qwen3:8b",
        "    kind: text",
        "    group: studio",
      ]),
      /^Group `studio` is one pod, whose primary engine serves `director`'s model: `assistant` serves a language model too, so it needs the same `model` and `engine`, or another group\.$/,
    );
    // A group of generators only has no agent to list first.
    const generators = parse([
      "model: openai/gpt-5",
      "profiles:",
      "  - name: painter",
      "    provider: runpod-pod",
      "    gpu: NVIDIA RTX 4090",
      "    model: black-forest-labs/FLUX.2-klein-4B",
      "    kind: image",
      "    group: media",
      "  - name: sculptor",
      "    model: stabilityai/TripoSR",
      "    kind: 3d",
      "    group: media",
    ]);
    assert.deepEqual(
      run([{}, {}, generators], "model-3d")?.tools.map(({ profile, settings }) => [
        profile,
        settings.gpu,
      ]),
      [
        ["painter", "NVIDIA RTX 4090"],
        ["sculptor", "NVIDIA RTX 4090"],
      ],
    );
  });

  test("Serverless serves one model per group, and no generator", () => {
    const endpoint = ["provider: runpod-serverless", "endpoint: abc123"];
    assert.equal(
      error([
        ...endpoint,
        "profiles:",
        "  - name: coder",
        "    model: Qwen/Qwen3-Coder-30B-A3B-Instruct",
        "    group: one",
        "  - name: planner",
        "    model: Qwen/Qwen3-8B",
        "    group: one",
      ]),
      "Group `one` is on `runpod-serverless`, whose endpoint serves one model, not `Qwen/Qwen3-Coder-30B-A3B-Instruct` and `Qwen/Qwen3-8B`.",
    );
    assert.equal(
      error([
        ...endpoint,
        "model: Qwen/Qwen3-8B",
        "profiles:",
        "  - name: painter",
        "    model: black-forest-labs/FLUX.2-klein-4B",
        "    kind: image",
      ]),
      "Profile `painter` is an `image` generator, which `runpod-serverless` does not serve: put it on a pod or on OpenRouter.",
    );
    const same = resolveRun(
      [
        {},
        {},
        parse([
          ...endpoint,
          "profiles:",
          "  - name: coder",
          "    stages: [code]",
          "    model: Qwen/Qwen3-8B",
          "    group: one",
          "  - name: reviewer",
          "    stages: [review]",
          "    model: Qwen/Qwen3-8B",
          "    group: one",
        ]),
      ],
      { stage: "review", tasks: 1 },
    );
    assert.ok(same.ok && same.value.profile === "reviewer", same.ok ? "" : same.error);
  });

  test("on OpenRouter, a generator shares its agent's group, and makes no music nor 3D", () => {
    assert.equal(
      error([
        "model: openai/gpt-5",
        "profiles:",
        "  - name: illustrator",
        "    model: bytedance-seed/seedream-4.5",
        "    kind: image",
      ]),
      "Profile `illustrator` is an `image` generator on OpenRouter, so it needs the `group` of the agent profiles of its stages, on OpenRouter too: the run's one task key pays for both.",
    );
    assert.match(
      error([
        "model: openai/gpt-5",
        "profiles:",
        "  - name: illustrator",
        "    model: bytedance-seed/seedream-4.5",
        "    kind: image",
        "    group: atelier",
      ]),
      /`illustrator` is an `image` generator on OpenRouter, so it needs the `group`/,
    );
    for (const kind of ["music", "3d"]) {
      assert.equal(
        error([
          "profiles:",
          "  - name: writer",
          "    model: deepseek/deepseek-v4.1-flash",
          "    group: atelier",
          "  - name: maker",
          "    model: google/lyria-3-clip-preview",
          `    kind: ${kind}`,
          "    group: atelier",
        ]),
        `Profile \`maker\` is a \`${kind}\` generator, which OpenRouter does not serve: put it on a pod.`,
      );
    }
  });
});
