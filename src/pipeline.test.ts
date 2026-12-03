import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { COMMIT_PLACEHOLDER } from "./action.ts";
import { DEFAULT_FLOW, leg, legOf, pipelineCall, readPipeline } from "./pipeline.ts";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const OTHER = "fedcba9876543210fedcba9876543210fedcba98";
const FILE = ".github/workflows/codeman-task.yml";
const TEMPLATE = readFileSync("templates/codeman-task.yml", "utf8").replaceAll(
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

function errors(text: string, commit: string | undefined = SHA): string[] {
  const read = readPipeline(text, FILE, commit);
  assert.ok(!read.ok, "expected the pipeline to be refused");
  return read.ok ? [] : read.errors;
}

test("reads the default pipeline as today's flow", () => {
  const read = readPipeline(TEMPLATE, FILE, SHA);
  assert.ok(read.ok, read.ok ? "" : read.errors.join("\n"));
  assert.deepEqual(read.ok && read.value, DEFAULT_FLOW);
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
  assert.ok(readPipeline(TEMPLATE, FILE, undefined).ok);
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
  assert.deepEqual(read.ok && read.value, {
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
    errors(ok.replace("stage: code", "stage: lint")).join("\n"),
    /line 22: `code` names the stage `lint`, which is not one of Codeman's/,
  );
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
    /`code` calls Codeman's `team.yml`, whose team nodes are not available yet/,
  );
  assert.match(
    errors(
      ok.replace(
        /stage\.yml@[0-9a-f]+(\n {4}with:\n {6}task: \S+ \S+ \S+\n {6}stage: code)/,
        `check.yml@${SHA}$1`,
      ),
    ).join("\n"),
    /whose check nodes are not available yet/,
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
    /`test` comes after `review`: nothing of Codeman's comes after review/,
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
