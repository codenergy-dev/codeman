import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { COMMIT_PLACEHOLDER } from "./action.ts";
import { builtInStage, stageFromFile } from "./instructions.ts";
import {
  checkStages,
  DEFAULT_FLOW,
  type Graph,
  isRouted,
  leg,
  legOf,
  nodeChosen,
  pipelineCall,
  readPipeline,
  routeChoices,
  whenHolds,
} from "./pipeline.ts";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const OTHER = "fedcba9876543210fedcba9876543210fedcba98";
const FILE = ".github/workflows/codeman-task.yml";
const TEMPLATE = readFileSync("templates/codeman-task.yml", "utf8").replaceAll(
  COMMIT_PLACEHOLDER,
  SHA,
);
/** The classic pipeline the tests run, one node per built-in stage: the template until version 7. */
const CLASSIC = readFileSync("src/testing/classic-codeman-task.yml", "utf8").replaceAll(
  COMMIT_PLACEHOLDER,
  SHA,
);

/** A pipeline of `nodes`, each `[job, stage, needs, entry]`, with the jobs in `extra` after. */
function pipeline(nodes: [string, string, string[], string?][], extra = "", ref = SHA): string {
  const jobs = nodes.map(([job, stage, needs, entry]) =>
    [
      `  ${job}:`,
      ...(needs.length > 0 ? [`    needs: [${needs.join(", ")}]`] : []),
      `    uses: codenergy-dev/codeman/.github/workflows/stage.yml@${ref}`,
      "    with:",
      `      task: \${{ inputs.task }}`,
      `      stage: ${stage}`,
      ...(entry ? [`      entry: ${entry}`] : []),
    ].join("\n"),
  );
  return `on:\n  workflow_call:\njobs:\n${jobs.join("\n")}\n${extra}`;
}

/** The graph a read pipeline gives, without its nodes' inputs. */
function graphOf(value: Graph): Graph {
  return { order: value.order, entries: value.entries, after: value.after };
}

function errors(text: string, commit: string | undefined = SHA): string[] {
  const read = readPipeline(text, FILE, commit);
  assert.ok(!read.ok, "expected the pipeline to be refused");
  return read.ok ? [] : read.errors;
}

test("reads the classic pipeline as the default flow", () => {
  const read = readPipeline(CLASSIC, FILE, SHA);
  assert.ok(read.ok, read.ok ? "" : read.errors.join("\n"));
  assert.deepEqual(read.ok && graphOf(read.value), graphOf(DEFAULT_FLOW));
  assert.deepEqual(read.ok && read.value.nodes.map((node) => node.stage), DEFAULT_FLOW.order);
  assert.deepEqual(legOf(DEFAULT_FLOW, "changes"), [
    "route",
    "web",
    "design",
    "code",
    "test",
    "review",
  ]);
  assert.deepEqual(leg(DEFAULT_FLOW, "test"), ["test", "review"]);
  // Without a known commit, as in a local build, any one commit is enough.
  assert.ok(readPipeline(CLASSIC, FILE, undefined).ok);
});

test("reads the template: a dynamic team after the merge check, then docs, review and preview", () => {
  const read = readPipeline(TEMPLATE, FILE, SHA);
  assert.ok(read.ok, read.ok ? "" : read.errors.join("\n"));
  if (!read.ok) return;
  assert.deepEqual(read.value.order, [
    "plan",
    "route",
    "resolve-conflicts",
    "build",
    "docs",
    "review",
    "preview",
  ]);
  assert.deepEqual(
    read.value.checks.map((check) => [check.id, check.check]),
    [["merge-check", "merge"]],
  );
  assert.deepEqual(read.value.entries, {
    new: "plan",
    replan: "plan",
    decisions: "route",
    fix: "route",
    changes: "route",
  });
  // Every routed stage but review is a possible member: none has a node of its own.
  assert.deepEqual(read.value.teams, {
    build: {
      dynamic: true,
      members: ["web", "design", "image", "video", "audio", "model-3d", "assets", "code", "test"],
    },
  });
  assert.deepEqual(read.value.after.review, ["preview"]);
  assert.ok(readPipeline(TEMPLATE, FILE, undefined).ok);
  // The nodes' contracts fit their places: resolve-conflicts and docs before review, unrouted;
  // preview after it.
  const stages = Object.fromEntries(
    read.value.nodes.map((node) => [node.stage, builtInStage(node.stage as "plan")]),
  );
  assert.deepEqual(checkStages(read.value, read.value.nodes, stages), []);
  const flow = { ...read.value, stages };
  assert.deepEqual(routeChoices(flow, leg(flow, "route")), [
    "web",
    "design",
    "image",
    "video",
    "audio",
    "model-3d",
    "assets",
    "code",
    "test",
    "review",
  ]);
  // A route that chose code alone: the team works, and so do the unrouted nodes.
  const chosen = new Set(["code", "review"]);
  assert.deepEqual(
    leg(flow, "route")
      .slice(1)
      .filter((node) => nodeChosen(flow, node, chosen)),
    ["resolve-conflicts", "build", "docs", "review", "preview"],
  );
});

test("reads a pipeline without a route, and the repository's own jobs between nodes", () => {
  const text = pipeline(
    [
      ["plan", "plan", [], "new replan"],
      ["code", "code", ["lint"], "decisions fix changes"],
      ["review", "review", ["code"]],
    ],
    [
      "  lint:",
      "    needs: plan",
      "    runs-on: ubuntu-26.04",
      "    steps:",
      "      - run: |",
      "          npm ci",
      "          npm run lint",
    ].join("\n"),
  );
  const read = readPipeline(text, FILE, SHA);
  assert.ok(read.ok, read.ok ? "" : read.errors.join("\n"));
  assert.deepEqual(read.ok && graphOf(read.value), {
    order: ["plan", "code", "review"],
    entries: { new: "plan", replan: "plan", decisions: "code", fix: "code", changes: "code" },
    after: { plan: ["code", "review"], code: ["review"], review: [] },
  });
});

test("refuses what Codeman's machinery cannot run, naming the line", () => {
  const base: [string, string, string[], string?][] = [
    ["plan", "plan", [], "new replan"],
    ["route", "route", ["plan"], "decisions fix changes"],
    ["code", "code", ["route"]],
    ["review", "review", ["code"]],
  ];
  const ok = pipeline(base);
  assert.ok(readPipeline(ok, FILE, SHA).ok);

  assert.deepEqual(errors(ok.replace("needs: [code]", "needs: [build]")), [
    `${FILE}, line 24: \`review\` needs \`build\`, which is no job of the pipeline.`,
  ]);
  assert.deepEqual(errors(ok.replace("needs: [plan]", "needs: [review]")), [
    `${FILE}, line 3: the jobs' \`needs\` make a cycle.`,
  ]);
  assert.match(
    errors(ok.replace("stage: code", "stage: Lint_1")).join("\n"),
    /line 22: `code` names the stage `Lint_1`: a stage's name is lowercase letters/,
  );
  // A stage of the repository's own is a node; its instructions are resolved after.
  assert.ok(readPipeline(ok.replace("stage: code", "stage: lint"), FILE, SHA).ok);
  assert.match(
    errors(ok.replace("stage: code", "stage: route")).join("\n"),
    /`code` and `route` are both the route stage; a stage is one node\./,
  );
  assert.match(
    errors(
      ok.replace(
        /stage\.yml@[0-9a-f]+(\n {4}with:\n {6}task: \S+ \S+ \S+\n {6}stage: code)/,
        `team.yml@${SHA}$1`,
      ),
    ).join("\n"),
    /`code` is a team: name it with `with.team`, and its members with `with.stages`\./,
  );
  assert.match(
    errors(
      ok.replace(
        /stage\.yml@[0-9a-f]+(\n {4}with:\n {6}task: \S+ \S+ \S+\n {6}stage: code)/,
        `check.yml@${SHA}$1`,
      ),
    ).join("\n"),
    /`code` calls check\.yml with `check: `: a check is merge, ci, run\./,
  );
  assert.match(
    errors(
      ok.replace(
        /stage\.yml@[0-9a-f]+(\n {4}with:\n {6}task: \S+ \S+ \S+\n {6}stage: code)/,
        `select.yml@${SHA}$1`,
      ),
    ).join("\n"),
    /calls Codeman's `select\.yml`, which is no node/,
  );
  assert.match(
    errors(
      ok.replace(
        /stage\.yml@[0-9a-f]+(\n {4}with:\n {6}task: \S+ \S+ \S+\n {6}stage: code)/,
        `stage.yml@main$1`,
      ),
    ).join("\n"),
    /`code` calls Codeman at `main`: pin a full commit SHA/,
  );
  assert.match(
    errors(
      ok.replace(
        /stage\.yml@[0-9a-f]+(\n {4}with:\n {6}task: \S+ \S+ \S+\n {6}stage: code)/,
        `stage.yml@${OTHER}$1`,
      ),
    ).join("\n"),
    /the nodes pin 2 commits of Codeman/,
  );
  assert.match(errors(pipeline(base, "", OTHER)).join("\n"), /but select runs 0123456789abcdef/);
  assert.match(
    errors(ok.replace("entry: new replan", "entry: new restart")).join("\n"),
    /`plan`'s entry `restart` is not a trigger/,
  );
  assert.match(
    errors(ok.replace("entry: new replan", "entry: new")).join("\n"),
    /no node lists `replan` in its `entry`; each trigger needs one\./,
  );
  assert.match(
    errors(
      pipeline([
        ["plan", "plan", [], "new replan"],
        ["route", "route", ["plan"], "decisions fix changes"],
        ["code", "code", ["route"], "fix"],
        ["review", "review", ["code"]],
      ]),
    ).join("\n"),
    /`route` and `code` both list `fix` in their `entry`; a trigger has one entry node\./,
  );
  assert.match(
    errors(
      pipeline([
        ["plan", "plan", [], "new"],
        ["route", "route", ["plan"], "replan decisions fix changes"],
        ["review", "review", ["route"]],
      ]),
    ).join("\n"),
    /`route` lists `replan` in its entry, which belongs to the plan stage/,
  );
  assert.match(
    errors(
      pipeline([
        ["plan", "plan", [], "new replan"],
        ["code", "code", ["plan"], "decisions fix"],
        ["review", "review", ["code"], "changes"],
      ]),
    ).join("\n"),
    /`review` lists `changes` in its entry, which needs a node between the plan and review/,
  );
  // Review has the last word: after every node but the plan, and nothing of Codeman's after it.
  assert.match(
    errors(
      pipeline([
        ["plan", "plan", [], "new replan"],
        ["route", "route", ["plan"], "decisions fix changes"],
        ["code", "code", ["route"]],
        ["test", "test", ["route"]],
        ["review", "review", ["code"]],
      ]),
    ).join("\n"),
    /`test` does not come before `review`/,
  );
  assert.match(
    errors(
      pipeline([
        ["plan", "plan", [], "new replan"],
        ["route", "route", ["plan"], "decisions fix changes"],
        ["review", "review", ["route"]],
        ["test", "test", ["review"]],
      ]),
    ).join("\n"),
    /`test` comes after `review`: none of Codeman's stages comes after review/,
  );
  assert.match(
    errors(
      pipeline([
        ["route", "route", [], "decisions fix changes"],
        ["review", "review", ["route"]],
      ]),
    ).join("\n"),
    /no node is the plan stage, which starts a task/,
  );
  assert.match(
    errors(
      pipeline([
        ["route", "route", [], "decisions fix changes"],
        ["plan", "plan", ["route"], "new replan"],
        ["review", "review", ["route"]],
      ]),
    ).join("\n"),
    /`plan` comes after `route`: the plan stage comes first/,
  );
  // A node after no entry would never work.
  assert.match(
    errors(
      pipeline([
        ["plan", "plan", [], "new replan"],
        ["web", "web", []],
        ["route", "route", ["plan", "web"], "decisions fix changes"],
        ["review", "review", ["route"]],
      ]),
    ).join("\n"),
    /`web` is after no entry node, so it would never work/,
  );
  assert.match(errors("jobs: [a]").join("\n"), /it has no `jobs`/);
  assert.match(
    errors("jobs:\n  a: b: c").join("\n"),
    /line 2: the value of `a` is not a plain value/,
  );
});

test("finds the pipeline codeman.yml calls, here or in another repository", () => {
  const codeman = readFileSync("templates/codeman.yml", "utf8");
  assert.deepEqual(pipelineCall(codeman, "codeman.yml", ".github/workflows/"), {
    ok: true,
    value: {
      kind: "local",
      path: ".github/workflows/codeman-task.yml",
      line: codeman.split("\n").indexOf("  task:") + 1,
    },
    warnings: [],
  });
  const remote = codeman.replace(
    "uses: ./.github/workflows/codeman-task.yml",
    `uses: organization-a/repository-a/.github/workflows/pipeline.yml@${SHA}`,
  );
  const read = pipelineCall(remote, "codeman.yml", ".github/workflows/");
  assert.ok(read.ok);
  assert.deepEqual(read.ok && { ...read.value, line: 0 }, {
    kind: "remote",
    owner: "organization-a",
    repo: "repository-a",
    path: ".github/workflows/pipeline.yml",
    ref: SHA,
    line: 0,
  });
  const branch = pipelineCall(
    remote.replace(`pipeline.yml@${SHA}`, "pipeline.yml@main"),
    "codeman.yml",
    ".github/workflows/",
  );
  assert.ok(
    branch.ok && branch.warnings[0]?.includes("pinned to `main`, not to a full commit SHA"),
  );
  const none = pipelineCall(
    codeman.replace("uses: ./.github/workflows/codeman-task.yml", "runs-on: ubuntu-26.04"),
    "codeman.yml",
    ".github/workflows/",
  );
  assert.ok(!none.ok && none.errors[0]?.includes("no job calls the pipeline"));
  const odd = pipelineCall(
    codeman.replace("uses: ./.github/workflows/codeman-task.yml", "uses: ./elsewhere/task.yml"),
    "codeman.yml",
    ".github/workflows/",
  );
  assert.ok(!odd.ok && odd.errors[0]?.includes("which is neither"));
});

/** A pipeline with the repository's own `showcase` node after review. */
const WITH_SHOWCASE = pipeline([
  ["plan", "plan", [], "new replan"],
  ["route", "route", ["plan"], "decisions fix changes"],
  ["code", "code", ["route"]],
  ["review", "review", ["code"]],
  ["showcase", "showcase", ["review"]],
]);

test("a stage of the repository's own may come after review, and gives its inputs", () => {
  const read = readPipeline(
    WITH_SHOWCASE.replace(
      "      stage: showcase",
      "      stage: showcase\n      instructions: shared/showcase.md\n      changes: docs/preview/**",
    ),
    FILE,
    SHA,
  );
  assert.ok(read.ok, read.ok ? "" : read.errors.join("\n"));
  assert.deepEqual(read.ok && read.value.after.review, ["showcase"]);
  assert.deepEqual(read.ok && read.value.nodes.find((node) => node.stage === "showcase"), {
    stage: "showcase",
    at: `${FILE}, line 29`,
    instructions: { value: "shared/showcase.md", at: `${FILE}, line 35` },
    changes: { value: "docs/preview/**", at: `${FILE}, line 36` },
  });
});

test("Codeman's preview stage comes only after review, which passed the work it presents", () => {
  const after = readPipeline(WITH_SHOWCASE.replace("stage: showcase", "stage: preview"), FILE, SHA);
  assert.ok(after.ok, after.ok ? "" : after.errors.join("\n"));
  const before = readPipeline(
    pipeline([
      ["plan", "plan", [], "new replan"],
      ["route", "route", ["plan"], "decisions fix changes"],
      ["code", "code", ["route"]],
      ["show", "preview", ["code"]],
      ["review", "review", ["show"]],
    ]),
    FILE,
    SHA,
  );
  assert.ok(!before.ok);
  assert.match(
    before.ok ? "" : before.errors.join("\n"),
    /`show` runs the preview stage, which presents the work review passed: make it need `review`\./,
  );
});

test("Codeman's docs stage comes only before review, which sees what it changed", () => {
  const before = readPipeline(
    pipeline([
      ["plan", "plan", [], "new replan"],
      ["route", "route", ["plan"], "decisions fix changes"],
      ["code", "code", ["route"]],
      ["docs", "docs", ["code"]],
      ["review", "review", ["docs"]],
    ]),
    FILE,
    SHA,
  );
  assert.ok(before.ok, before.ok ? "" : before.errors.join("\n"));
  const after = readPipeline(WITH_SHOWCASE.replace("stage: showcase", "stage: docs"), FILE, SHA);
  assert.ok(!after.ok);
  assert.match(
    after.ok ? "" : after.errors.join("\n"),
    /`showcase` runs the docs stage, whose changes review must see: make `review` need it\./,
  );
});

test("checks the contracts' places: labels, routed nodes and stages after review", () => {
  const read = readPipeline(WITH_SHOWCASE, FILE, SHA);
  assert.ok(read.ok);
  if (!read.ok) return;
  const showcase = (front: string) => {
    const made = stageFromFile("showcase", {
      text: `---\n${front}\n---\nRender the showcase.`,
      path: ".codeman/stages/showcase.md",
      kind: "repository",
    });
    assert.ok(made.ok, made.ok ? "" : made.errors.join("\n"));
    return made.ok ? made.value : builtInStage("code");
  };
  const stages = (front: string) => ({
    plan: builtInStage("plan"),
    route: builtInStage("route"),
    code: builtInStage("code"),
    review: builtInStage("review"),
    showcase: showcase(front),
  });
  assert.deepEqual(
    checkStages(read.value, read.value.nodes, stages("label: codeman:showcasing")),
    [],
  );
  assert.match(
    checkStages(
      read.value,
      read.value.nodes,
      stages("routed: true\ndescription: Previews."),
    ).join(),
    /line 29: the showcase stage is routed, but comes after review/,
  );
  assert.match(
    checkStages(
      read.value,
      read.value.nodes,
      stages("statuses: [done, partial, blocked, awaiting-workflow]"),
    ).join(),
    /may report `awaiting-workflow`, but comes after review/,
  );
  // Two stages with one label.
  const twin = {
    ...stages(""),
    showcase: { ...showcase(""), contract: { ...showcase("").contract, label: "codeman:coding" } },
  };
  assert.match(
    checkStages(read.value, read.value.nodes, twin).join(),
    /the showcase and code stages both have the label `codeman:coding`/,
  );
});

test("the route chooses among the routed nodes after it, built-ins and the repository's own", () => {
  const flow = {
    stages: {
      ...DEFAULT_FLOW.stages,
      audit: {
        ...builtInStage("code"),
        contract: { ...builtInStage("code").contract, routed: true },
      },
      notes: {
        ...builtInStage("code"),
        contract: { ...builtInStage("code").contract, routed: false },
      },
    },
  };
  assert.ok(isRouted(flow, "audit") && !isRouted(flow, "notes") && !isRouted(flow, "plan"));
  assert.deepEqual(routeChoices(flow, ["route", "code", "audit", "notes", "review"]), [
    "code",
    "audit",
    "review",
  ]);
});

/** A check node's job, after `needs`, with `with` lines of its own. */
function checkJob(id: string, needs: string, lines: string[]): string {
  return [
    `  ${id}:`,
    `    needs: ${needs}`,
    `    uses: codenergy-dev/codeman/.github/workflows/check.yml@${SHA}`,
    "    with:",
    `      task: \${{ inputs.task }}`,
    ...lines.map((line) => `      ${line}`),
  ].join("\n");
}

test("reads check nodes, which legs pass through", () => {
  const text = pipeline(
    [
      ["plan", "plan", [], "new replan"],
      ["route", "route", ["plan"], "decisions fix changes"],
      ["resolve", "resolve-conflicts", ["merge-check"]],
      ["code", "code", ["resolve", "tests"]],
      ["review", "review", ["code", "ci"]],
    ],
    [
      checkJob("merge-check", "route", ["check: merge"]),
      checkJob("tests", "plan", ["check: run", "run: npm test"]),
      checkJob("ci", "code", ["check: ci", `when: \${{ needs.code.outputs.status == 'done' }}`]),
    ].join("\n"),
  );
  const read = readPipeline(text, FILE, SHA);
  assert.ok(read.ok, read.ok ? "" : read.errors.join("\n"));
  assert.deepEqual(read.ok && read.value.order, [
    "plan",
    "route",
    "resolve-conflicts",
    "code",
    "review",
  ]);
  assert.deepEqual(read.ok && read.value.after.route, ["resolve-conflicts", "code", "review"]);
  assert.deepEqual(read.ok && read.value.checks.map((check) => [check.id, check.check]), [
    ["merge-check", "merge"],
    ["tests", "run"],
    ["ci", "ci"],
  ]);
});

test("refuses check nodes without what they need", () => {
  const base: [string, string, string[], string?][] = [
    ["plan", "plan", [], "new replan"],
    ["code", "code", ["plan"], "decisions fix changes"],
    ["review", "review", ["code"]],
  ];
  const withCheck = (lines: string[]) => pipeline(base, checkJob("check", "code", lines));
  assert.ok(readPipeline(withCheck(["check: ci"]), FILE, SHA).ok);
  assert.match(errors(withCheck(["check: lint"])).join(), /a check is merge, ci, run/);
  assert.match(errors(withCheck(["check: run"])).join(), /a `run` check without a command/);
  assert.match(
    errors(withCheck(["check: merge", "run: make"])).join(),
    /`with\.run` belongs to `check: run`/,
  );
  assert.match(errors(withCheck(["check: ci", "entry: fix"])).join(), /a check, which is no entry/);
  assert.match(
    errors(withCheck(["check: ci", "wait-minutes: 90"])).join(),
    /`wait-minutes` is 90: a whole number of minutes from 0 to 60/,
  );
  // A check pins Codeman's commit, as a stage node does.
  assert.match(
    errors(withCheck(["check: ci"]).replace(`check.yml@${SHA}`, `check.yml@${OTHER}`)).join(),
    /the nodes pin 2 commits of Codeman/,
  );
});

test("refuses `when` on an entry node, and takes it elsewhere", () => {
  const text = pipeline([
    ["plan", "plan", [], "new replan"],
    ["code", "code", ["plan"], "decisions fix changes"],
    ["test", "test", ["code"]],
    ["review", "review", ["test"]],
  ]);
  const when = `      when: \${{ needs.code.outputs.status == 'done' }}`;
  assert.ok(
    readPipeline(text.replace("      stage: test", `      stage: test\n${when}`), FILE, SHA).ok,
  );
  assert.match(
    errors(text.replace("      stage: code", `      stage: code\n${when}`)).join(),
    /`code` lists an `entry` and has a `when`/,
  );
});

test("refuses `after` hooks on a stage that commits nothing", () => {
  const text = pipeline([
    ["plan", "plan", [], "new replan"],
    ["code", "code", ["plan"], "decisions fix changes"],
    ["review", "review", ["code"]],
  ]);
  const read = (from: string) => {
    const one = readPipeline(from, FILE, SHA);
    assert.ok(one.ok, one.ok ? "" : one.errors.join("\n"));
    return one.ok ? checkStages(one.value, one.value.nodes, DEFAULT_FLOW.stages) : [];
  };
  assert.deepEqual(
    read(text.replace("      stage: code", "      stage: code\n      after: npm test")),
    [],
  );
  assert.match(
    read(text.replace("      stage: review", "      stage: review\n      after: npm test")).join(),
    /line 23: the review node has `after` hooks, but its stage commits no change/,
  );
});

test("reads `when` as GitHub casts an expression's value to a string", () => {
  for (const value of ["false", "0", "", "  ", "null", "FALSE"])
    assert.equal(whenHolds(value), false, value);
  for (const value of ["true", "1", "yes", "conflicts"])
    assert.equal(whenHolds(value), true, value);
});

/** A pipeline with a team node, `team`, between the route and review, with `with` as its inputs. */
function teamPipeline(withLines: string[], extraNodes = ""): string {
  return `on:\n  workflow_call:\njobs:\n${[
    "  plan:",
    `    uses: codenergy-dev/codeman/.github/workflows/stage.yml@${SHA}`,
    "    with:",
    "      stage: plan",
    "      entry: new replan",
    "  route:",
    "    needs: plan",
    `    uses: codenergy-dev/codeman/.github/workflows/stage.yml@${SHA}`,
    "    with:",
    "      stage: route",
    "      entry: decisions fix changes",
    "  team:",
    "    needs: route",
    `    uses: codenergy-dev/codeman/.github/workflows/team.yml@${SHA}`,
    "    with:",
    `      task: \${{ inputs.task }}`,
    ...withLines.map((line) => `      ${line}`),
    "  review:",
    "    needs: team",
    `    uses: codenergy-dev/codeman/.github/workflows/stage.yml@${SHA}`,
    "    with:",
    "      stage: review",
  ].join("\n")}\n${extraNodes}`;
}

test("reads a team node: a node of its own name, whose members the route chooses among", async () => {
  const read = readPipeline(teamPipeline(["team: build", "stages: design code"]), FILE, SHA);
  assert.ok(read.ok, read.ok ? "" : read.errors.join("\n"));
  if (!read.ok) return;
  assert.deepEqual(read.value.order, ["plan", "route", "build", "review"]);
  assert.deepEqual(read.value.teams, { build: { members: ["design", "code"] } });
  // The members' and the merge agent's instructions are resolved as stage nodes' are.
  assert.deepEqual(
    read.value.nodes.map((node) => node.stage),
    ["plan", "route", "review", "design", "code", "merge"],
  );
  const flow = { ...read.value, stages: DEFAULT_FLOW.stages };
  assert.deepEqual(routeChoices(flow, ["route", "build", "review"]), ["design", "code", "review"]);
  assert.ok(isRouted(flow, "build"));
  assert.ok(nodeChosen(flow, "build", new Set(["code"])));
  assert.ok(!nodeChosen(flow, "build", new Set(["web", "review"])));
  assert.deepEqual(checkStages(read.value, read.value.nodes, DEFAULT_FLOW.stages), []);
});

test("the template's single code node, uncommented in place of the team, reads", () => {
  const blocks = TEMPLATE.split("\n\n").filter((block) => !/\n {2}build:\n/.test(block));
  const text = blocks
    .join("\n\n")
    .replace(/\n {2}# code:[\s\S]*?\n {2}# {3}secrets: \*codeman\n/, (block) =>
      block.replace(/\n {2}# /g, "\n  "),
    )
    .replace("  docs:\n    needs: build\n", "  docs:\n    needs: code\n");
  assert.notEqual(text, TEMPLATE);
  const read = readPipeline(text, FILE, SHA);
  assert.ok(read.ok, read.ok ? "" : read.errors.join("\n"));
  if (!read.ok) return;
  assert.deepEqual(read.value.order, [
    "plan",
    "route",
    "resolve-conflicts",
    "code",
    "docs",
    "review",
    "preview",
  ]);
  assert.equal(read.value.teams, undefined);
  // Its commented inputs stay comments.
  assert.deepEqual(
    read.value.nodes.find((node) => node.stage === "code"),
    { stage: "code", at: `${FILE}, line ${text.split("\n").indexOf("  code:") + 1}` },
  );
});

test("reads a dynamic team, whose members are the routed stages without a node", () => {
  const read = readPipeline(
    teamPipeline(["team: build", `stages: \${{ needs.route.outputs.stages }}`]),
    FILE,
    SHA,
  );
  assert.ok(read.ok, read.ok ? "" : read.errors.join("\n"));
  // Every routed built-in but review, and the routed packaged stages: the media ones and assets.
  assert.deepEqual(read.ok && read.value.teams, {
    build: {
      dynamic: true,
      members: ["web", "design", "image", "video", "audio", "model-3d", "assets", "code", "test"],
    },
  });
  if (read.ok) {
    // The route offers them all, and the team runs those it chose.
    const stages = {
      ...DEFAULT_FLOW.stages,
      ...Object.fromEntries(
        (["image", "video", "audio", "model-3d", "assets"] as const).map((one) => [
          one,
          builtInStage(one),
        ]),
      ),
    };
    const flow = { ...read.value, stages };
    assert.deepEqual(routeChoices(flow, ["route", "build", "review"]), [
      "web",
      "design",
      "image",
      "video",
      "audio",
      "model-3d",
      "assets",
      "code",
      "test",
      "review",
    ]);
    assert.ok(nodeChosen(flow, "build", new Set(["assets", "review"])));
    assert.ok(!nodeChosen(flow, "build", new Set(["review"])));
    assert.deepEqual(checkStages(read.value, read.value.nodes, stages), []);
  }
  // A stage with a node of its own, or in another team, is no member of the dynamic team.
  const others = readPipeline(
    teamPipeline(
      ["team: build", `stages: \${{ needs.route.outputs.stages }}`],
      [
        "  media:",
        "    needs: route",
        `    uses: codenergy-dev/codeman/.github/workflows/team.yml@${SHA}`,
        "    with:",
        "      team: media",
        "      stages: image audio",
        "  assets:",
        "    needs: route",
        `    uses: codenergy-dev/codeman/.github/workflows/stage.yml@${SHA}`,
        "    with:",
        "      stage: assets",
      ].join("\n"),
    ).replace("    needs: team\n", "    needs: [team, media, assets]\n"),
    FILE,
    SHA,
  );
  assert.ok(others.ok, others.ok ? "" : others.errors.join("\n"));
  assert.deepEqual(others.ok && others.value.teams?.build?.members, [
    "web",
    "design",
    "video",
    "model-3d",
    "code",
    "test",
  ]);
  // Without a route before it, a dynamic team has no choice to take.
  const without = teamPipeline(["team: build", `stages: \${{ needs.route.outputs.stages }}`])
    .replace("entry: decisions fix changes", "entry: decisions")
    .replace("      stage: route\n", "      stage: prep\n");
  assert.match(errors(without).join("\n"), /no route node comes before it/);
});

test("refuses team nodes without what they need", () => {
  const refused = (lines: string[], extra = "") => errors(teamPipeline(lines, extra)).join("\n");
  assert.match(refused(["stages: design code"]), /has no `with.team`, the team's name/);
  assert.match(refused(["team: build"]), /is a team without `with.stages`/);
  assert.match(refused(["team: build", "stage: code"]), /is a team: name it with `with.team`/);
  assert.match(
    refused(["team: build", "stages: code", "after: npm test"]),
    /is a team, which takes no `after`/,
  );
  assert.match(refused(["team: code", "stages: design"]), /which is a stage of Codeman's/);
  // The merge agent's stage runs in teams only.
  assert.match(
    errors(CLASSIC.replace("      stage: test\n", "      stage: merge\n")).join("\n"),
    /names the merge stage, which is a team's merge agent/,
  );
  assert.match(refused(["team: build", "stages: code code"]), /lists `code` twice/);
  assert.match(refused(["team: build", "stages: Code"]), /lists `Code` in its `stages`/);
  // As many members as the pipeline lists (decision 34).
  const many = readPipeline(
    teamPipeline(["team: build", "stages: web design code test lint guide"]),
    FILE,
    SHA,
  );
  assert.ok(many.ok, many.ok ? "" : many.errors.join("\n"));
  assert.deepEqual(many.ok && many.value.teams?.build?.members.length, 6);
  // The stages that hold the task's loop, and three of Codeman's with a place of their own, each
  // with its reason (decision 1 of the plan for media stages in teams).
  for (const [stage, why] of [
    ["plan", /the plan stage starts the task/],
    ["route", /the route stage chooses the stages that run/],
    ["review", /the review stage has the last word/],
    ["merge", /the merge stage is already every team's merge agent/],
    ["resolve-conflicts", /commits a merge of the default branch, which a team's replay cannot/],
    ["preview", /presents the work after review, and a team comes before review/],
  ] as const) {
    const refusal = refused(["team: build", `stages: code ${stage}`]);
    assert.match(refusal, new RegExp(`lists \`${stage}\`, which cannot be a member`), stage);
    assert.match(refusal, why, stage);
  }
  assert.match(
    refused(
      ["team: build", "stages: design code"],
      [
        "  code:",
        "    needs: route",
        `    uses: codenergy-dev/codeman/.github/workflows/stage.yml@${SHA}`,
        "    with:",
        "      stage: code",
      ].join("\n"),
    ),
    /lists `code`, which is also the node `code`/,
  );
  assert.match(
    refused(
      ["team: build", "stages: design code"],
      [
        "  other:",
        "    needs: route",
        `    uses: codenergy-dev/codeman/.github/workflows/team.yml@${SHA}`,
        "    with:",
        "      team: other",
        "      stages: code",
      ].join("\n"),
    ),
    /`team` and `other` both list `code`/,
  );
});

test("a team may hold docs, the media stages, assets and the repository's own stages", () => {
  const read = readPipeline(
    teamPipeline(["team: build", "stages: code docs image video audio model-3d assets lint"]),
    FILE,
    SHA,
  );
  assert.ok(read.ok, read.ok ? "" : read.errors.join("\n"));
  if (!read.ok) return;
  assert.deepEqual(read.value.teams?.build?.members, [
    "code",
    "docs",
    "image",
    "video",
    "audio",
    "model-3d",
    "assets",
    "lint",
  ]);
  const lint = stageFromFile("lint", {
    text: "---\nlabel: codeman:linting\n---\nLint.\n",
    path: "l.md",
    kind: "repository",
  });
  assert.ok(lint.ok);
  const stages = {
    ...DEFAULT_FLOW.stages,
    ...Object.fromEntries(
      (["docs", "image", "video", "audio", "model-3d", "assets", "merge"] as const).map((one) => [
        one,
        builtInStage(one),
      ]),
    ),
    lint: lint.ok ? lint.value : builtInStage("code"),
  };
  assert.deepEqual(checkStages(read.value, read.value.nodes, stages), []);
  // docs and lint are not routed, so the team works on every leg; the route chooses among the
  // others.
  const flow = { ...read.value, stages };
  assert.ok(!isRouted(flow, "build"));
  assert.deepEqual(routeChoices(flow, ["route", "build", "review"]), [
    "code",
    "image",
    "video",
    "audio",
    "model-3d",
    "assets",
    "review",
  ]);
  assert.ok(nodeChosen(flow, "build", new Set(["review"])));
});

test("a media node after the route is routed, and docs is not", () => {
  const text = pipeline([
    ["plan", "plan", [], "new replan"],
    ["route", "route", ["plan"], "decisions fix changes"],
    ["code", "code", ["route"]],
    ["image", "image", ["route"]],
    ["docs", "docs", ["code", "image"]],
    ["review", "review", ["docs"]],
  ]);
  const read = readPipeline(text, FILE, SHA);
  assert.ok(read.ok, read.ok ? "" : read.errors.join("\n"));
  if (!read.ok) return;
  const stages = {
    ...DEFAULT_FLOW.stages,
    image: builtInStage("image"),
    docs: builtInStage("docs"),
  };
  assert.deepEqual(checkStages(read.value, read.value.nodes, stages), []);
  const flow = { ...read.value, stages };
  assert.ok(isRouted(flow, "image") && !isRouted(flow, "docs"));
  assert.deepEqual(routeChoices(flow, leg(flow, "route")), ["code", "image", "review"]);
  // A route that leaves image out leaves its node idle; docs always works.
  const chosen = new Set(["code", "review"]);
  assert.ok(!nodeChosen(flow, "image", chosen));
  assert.ok(nodeChosen(flow, "docs", chosen));
  // A routed media node after review is refused, as any routed node is.
  const late = pipeline([
    ["plan", "plan", [], "new replan"],
    ["route", "route", ["plan"], "decisions fix changes"],
    ["code", "code", ["route"]],
    ["review", "review", ["code"]],
    ["image", "image", ["review"]],
  ]);
  const after = readPipeline(late, FILE, SHA);
  assert.ok(after.ok, after.ok ? "" : after.errors.join("\n"));
  if (!after.ok) return;
  assert.match(
    checkStages(after.value, after.value.nodes, stages).join("\n"),
    /the image stage is routed, but comes after review/,
  );
});

test("a team's members commit their work, and its label is its own", () => {
  const read = readPipeline(teamPipeline(["team: build", "stages: design lint"]), FILE, SHA);
  assert.ok(read.ok, read.ok ? "" : read.errors.join("\n"));
  if (!read.ok) return;
  const lint = stageFromFile("lint", {
    text: "---\nlabel: codeman:linting\nchanges: none\n---\nLint.\n",
    path: "l.md",
    kind: "repository",
  });
  assert.ok(lint.ok);
  const stages = { ...DEFAULT_FLOW.stages, lint: lint.ok ? lint.value : builtInStage("code") };
  assert.match(
    checkStages(read.value, read.value.nodes, stages).join("\n"),
    /lists the lint stage, which commits no work/,
  );
  const twin = stageFromFile("lint", {
    text: "---\nlabel: codeman:build\n---\nLint.\n",
    path: "l.md",
    kind: "repository",
  });
  assert.ok(twin.ok);
  assert.match(
    checkStages(read.value, read.value.nodes, {
      ...stages,
      lint: twin.ok ? twin.value : builtInStage("code"),
    }).join("\n"),
    /the lint and build team both have the label `codeman:build`/,
  );
});
