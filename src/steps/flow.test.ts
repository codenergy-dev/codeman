import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { after, test } from "node:test";
import { gzipSync } from "node:zlib";
import { claimsOf, endClaim } from "../claims.ts";
import type { Change, Manifest } from "../collect.ts";
import { GITHUB } from "../platform/github/conventions.ts";
import { stagePolicy } from "../policy.ts";
import { routePrompt, stagePrompt } from "../prompt.ts";
import { decodeStatus, encodeStatus, handoffOf, isStatusComment, routeOf } from "../record.ts";
import { parseSettings, servedCounts } from "../settings.ts";
import { ROUTED_STAGES, type Stage } from "../stages.ts";
import { isRunComment } from "../status.ts";
import { MemoryStore } from "../store/memory.ts";
import { FakeKindSources } from "../testing/fake-inference.ts";
import {
  FAKE_CODEMAN_COMMIT,
  FAKE_CONVENTIONS,
  FakeCi,
  FakePlatform,
  fakeServices,
  pipelineFiles,
} from "../testing/fake-platform.ts";
import { FakeRuntime } from "../testing/fake-runtime.ts";
import { exampleSettings } from "../testing/settings-example.ts";
import { toolsNotice } from "../tools/agent.ts";
import { apply, checkMerge } from "./apply.ts";
import { check, checkStart, checkStop } from "./check.ts";
import { readTask } from "./common.ts";
import { release } from "./keys.ts";
import { select, skippedLines } from "./select.ts";
import { start } from "./start.ts";

/**
 * Runs `select` and `apply` against a fake platform, with the agent's result written by the
 * test, the way the workflow's jobs hand it over.
 */
const workdir = mkdtempSync(join(tmpdir(), "codeman-flow-"));
after(() => rmSync(workdir, { recursive: true, force: true }));

async function selectStep(platform: FakePlatform): Promise<FakeRuntime> {
  const runtime = new FakeRuntime({ inputs: { workdir } });
  await select(fakeServices(platform, runtime));
  return runtime;
}

/**
 * Writes what the agent job uploads: the changed files, the manifest and the output, unless it is
 * undefined. A null text deletes the file. `run` overrides how the run ended, as after a timeout.
 */
function agentResult(
  files: Record<string, string | null>,
  output: unknown,
  run: Pick<
    Manifest,
    "timedOut" | "wrappedUp" | "budget" | "attachments" | "hooks" | "merge" | "missingTools"
  > = {
    timedOut: false,
  },
): void {
  const dir = join(workdir, "result");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const changes: Change[] = Object.entries(files).map(([path, text]) => {
    if (text === null) return { path, status: "deleted" };
    const file = join(dir, "tree", path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    return { path, status: "added", type: "file", mode: "100644", size: Buffer.byteLength(text) };
  });
  const manifest: Manifest = {
    version: 1,
    harness: "test",
    exitCode: 0,
    ...run,
    durationMs: 1000,
    changes,
  };
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest));
  if (output !== undefined) writeFileSync(join(dir, "output.json"), JSON.stringify(output));
}

/** What each agent run costs, and what the task spent before the next one, as OpenRouter says. */
const RUN_COST = 0.01;
let taskSpent = 0;

async function applyStep(platform: FakePlatform, agentRan = true): Promise<FakeRuntime> {
  const spent = taskSpent;
  if (agentRan) taskSpent += RUN_COST;
  const runtime = new FakeRuntime({
    inputs: {
      workdir,
      ...(agentRan
        ? {
            "key-job-result": "success",
            "key-status": "opened",
            "agent-job-result": "success",
            "task-spent": spent.toFixed(4),
            "run-cost": RUN_COST.toFixed(4),
          }
        : { "key-job-result": "skipped", "agent-job-result": "skipped" }),
    },
  });
  await apply(fakeServices(platform, runtime));
  return runtime;
}

/** The routing agent's output: these stages run, and the others are left out. */
function routeResult(stages: Stage[], choices: readonly Stage[] = ROUTED_STAGES): void {
  agentResult(
    {},
    {
      status: "done",
      summary: `Runs ${stages.join(", ")}.`,
      route: stages.map((stage) => ({ stage, brief: `Brief for ${stage}.` })),
      skipped: choices
        .filter((stage) => !stages.includes(stage))
        .map((stage) => ({
          stage,
          reason: `No ${stage} needed.`,
        })),
    },
  );
}

/** Runs the routing agent, which chooses `stages`. */
async function routeStep(
  platform: FakePlatform,
  stages: Stage[],
  choices: readonly Stage[] = ROUTED_STAGES,
): Promise<FakeRuntime> {
  const runtime = await selectStep(platform);
  assert.deepEqual([runtime.outputs.action, runtime.outputs.stage], ["route", "route"]);
  routeResult(stages, choices);
  await applyStep(platform);
  return runtime;
}

function record(platform: FakePlatform, issue: number) {
  const panel = platform.botComments(issue).find((body) => body.includes("codeman:status"));
  return panel ? decodeStatus(panel) : undefined;
}

function stateLabels(platform: FakePlatform, issue: number): string[] {
  return platform.issues.get(issue)?.labels.filter((label) => label.includes(":")) ?? [];
}

test("plans, records answers, and works through the stages on a platform unlike GitHub", async () => {
  const platform = new FakePlatform({
    "README.md": "# Project\n",
    ".codeman/settings.yml": "model: a/b\n",
  });
  platform.maintainers.add("alice");
  const issue = platform.openIssue("alice", "Add rate limiting", "Limit requests per user.");

  // Planning.
  let runtime = await selectStep(platform);
  assert.deepEqual(
    [runtime.outputs.action, runtime.outputs.stage, runtime.outputs["needs-agent"]],
    ["plan", "plan", "true"],
  );
  assert.deepEqual(stateLabels(platform, issue), ["codeman:planning"]);
  const task = readTask(runtime);
  assert.equal(task.branch, "codeman/1-add-rate-limiting");
  assert.equal(task.runUrl, "https://ci.test/runs/1");

  agentResult(
    { [task.planPath]: "# Plan\n" },
    {
      summary: "Adds a limiter. See !7 and ask @bob.",
      language: "en",
      decisions: [
        {
          id: 1,
          title: "Storage",
          question: "Where do counters live?",
          options: [
            { key: "a", label: "Memory" },
            { key: "b", label: "Redis" },
          ],
          recommendation: "a",
        },
      ],
    },
  );
  runtime = await applyStep(platform);
  assert.equal(runtime.outputs.chain, "true");
  assert.equal(platform.file(task.branch, task.planPath), "# Plan\n");
  assert.deepEqual(stateLabels(platform, issue), ["codeman:awaiting-decision"]);
  assert.equal(record(platform, issue)?.decisions.length, 1);
  const panel = platform.botComments(issue).find((body) => body.includes("codeman:status")) ?? "";
  assert.ok(panel.includes("!​7") && panel.includes("@​bob"), "the dialect's references");
  assert.ok(!panel.includes("!7") && !panel.includes("@bob"));
  assert.match(panel, /\(https:\/\/forge\.test\/o\/r\/issues\/1#comment-\d+\)/, "decisions link");

  // A comment from someone without access changes nothing; a maintainer's answer is recorded.
  platform.say(issue, "mallory", "/codeman approve");
  assert.equal((await selectStep(platform)).outputs.action, "none");
  platform.say(issue, "alice", "/codeman decide 1 b");
  runtime = await selectStep(platform);
  assert.equal(runtime.outputs.action, "record");
  await applyStep(platform, false);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:ready"]);
  assert.match(platform.file(task.branch, task.planPath) ?? "", /\(b\) Redis, chosen by alice/);

  // The routing agent chooses every stage but web.
  await routeStep(platform, ["design", "code", "test", "review"]);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:designing"]);

  // Design has nothing to do.
  runtime = await selectStep(platform);
  assert.deepEqual([runtime.outputs.action, runtime.outputs.stage], ["implement", "design"]);
  agentResult({}, { status: "skipped", summary: "Nothing to design.", reason: "No screens." });
  await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:coding"]);

  // Code: the platform's CI files are protected by the proposed rules, and a draft opens.
  runtime = await selectStep(platform);
  assert.deepEqual([runtime.outputs.action, runtime.outputs.stage], ["implement", "code"]);
  agentResult(
    { "src/limit.ts": "export const limit = 10;\n", ".ci/workflows/build.yml": "on: push\n" },
    { status: "done", summary: "Added the limiter.", commitMessage: "Add a rate limiter" },
  );
  await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:testing"]);
  assert.equal(platform.file(task.branch, "src/limit.ts"), "export const limit = 10;\n");
  assert.equal(platform.file(task.branch, ".ci/workflows/build.yml"), undefined);
  assert.ok(
    platform.botComments(issue).some((body) => body.includes(".ci/workflows/build.yml")),
    "the run comment lists the dropped file",
  );

  const changeRequest = platform.changeRequests.get(1001);
  assert.equal(record(platform, issue)?.pullRequest, 1001);
  assert.equal(changeRequest?.head, task.branch);
  assert.equal(changeRequest?.base, "main");
  assert.equal(changeRequest?.draft, true);
  assert.ok(changeRequest?.body.startsWith("Fixes issue 1\n"));
  assert.ok(changeRequest?.body.includes(`https://forge.test/o/r/files/${task.branch}/`));
  const latest = platform.botComments(issue).find((body) => body.includes("codeman:status"));
  assert.match(latest ?? "", /\[!1001\]\(https:\/\/forge\.test\/o\/r\/changes\/1001\)/);

  // A replan keeps the spend table, and numbers its decisions after the settled one.
  const decisionsComments = () =>
    platform.botComments(issue).filter((body) => body.includes("codeman:decisions"));
  assert.equal(decisionsComments().length, 1);
  const rows = record(platform, issue)?.spending?.rows;
  assert.equal(rows?.length, 4, "plan, route, design and code");
  assert.ok(rows?.every((row) => row.provider === "openrouter"));
  platform.say(issue, "alice", "/codeman replan Expire the counters.");
  runtime = await selectStep(platform);
  assert.deepEqual([runtime.outputs.action, runtime.outputs.stage], ["plan", "plan"]);
  assert.deepEqual(
    readTask(runtime).settled.map((decision) => [decision.id, decision.answer?.option]),
    [[1, "b"]],
  );
  agentResult(
    { [task.planPath]: "# Plan\n\nDecision 1 is settled: Redis.\n" },
    {
      summary: "Adds a limiter whose counters expire.",
      decisions: [
        {
          id: 2,
          title: "Expiry",
          question: "When do counters expire?",
          options: [
            { key: "a", label: "After a minute" },
            { key: "b", label: "After an hour" },
          ],
          recommendation: "a",
        },
      ],
    },
  );
  await applyStep(platform);
  const revised = record(platform, issue);
  assert.deepEqual(
    revised?.decisions.map((decision) => [decision.id, decision.answer?.option]),
    [
      [1, "b"],
      [2, undefined],
    ],
  );
  assert.equal(revised?.spending?.rows.length, 5, "the earlier rows, and the replan's");
  assert.equal(revised?.pullRequest, 1001);
  assert.equal(revised?.next, undefined, "the stages start over");
  assert.deepEqual(stateLabels(platform, issue), ["codeman:awaiting-decision"]);
  const replanned = platform.botComments(issue).find((body) => body.includes("codeman:status"));
  assert.ok(!replanned?.includes("Runs without a row"), "every run keeps its row");
  assert.equal(decisionsComments().length, 2, "the revised decisions get a comment of their own");
  assert.match(decisionsComments()[1] ?? "", /\*\*1\. Storage\*\*[\s\S]*\*\*2\. Expiry\*\*/);
  assert.match(
    platform.file(task.branch, task.planPath) ?? "",
    /Decision 1 \(Storage\): \(b\) Redis, chosen by alice\./,
    "the settled answers are in the plan from the start",
  );

  platform.say(issue, "alice", "/codeman decide 2 b");
  assert.equal((await selectStep(platform)).outputs.action, "record");
  await applyStep(platform, false);
  const plan = platform.file(task.branch, task.planPath) ?? "";
  assert.match(plan, /Decision 1 \(Storage\): \(b\) Redis, chosen by alice\./);
  assert.match(plan, /Decision 2 \(Expiry\): \(b\) After an hour, chosen by alice\./);
  await routeStep(platform, ["design", "code", "review"]);
  runtime = await selectStep(platform);
  assert.deepEqual([runtime.outputs.action, runtime.outputs.stage], ["implement", "design"]);

  // A stage that blocks suggests revising the plan, besides trying again.
  agentResult(
    {},
    { status: "blocked", summary: "Stopped.", reason: "The request goes beyond the plan." },
  );
  await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:blocked"]);
  const blocked = platform.botComments(issue).at(-1) ?? "";
  assert.match(blocked, /`\/codeman continue <guidance>`/);
  assert.match(blocked, /`\/codeman replan <what to change>` to revise the plan/);
});

/** A task planned without decisions, ready for the routing agent. */
async function plannedTask(platform: FakePlatform): Promise<{ issue: number; branch: string }> {
  platform.maintainers.add("alice");
  const issue = platform.openIssue("alice", "Add a limiter", "Limit requests.");
  const runtime = await selectStep(platform);
  const { branch, planPath } = readTask(runtime);
  agentResult({ [planPath]: "# Plan\n" }, { summary: "Adds a limiter.", decisions: [] });
  await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:ready"]);
  return { issue, branch };
}

test("the routing agent chooses the stages, and review has the last word", async () => {
  const platform = new FakePlatform({ ".codeman/settings.yml": "model: a/b\n" });
  const { issue, branch } = await plannedTask(platform);

  // A plan without decisions goes to the router too; it leaves out web, design and test.
  let runtime = await routeStep(platform, ["code", "review"]);
  assert.deepEqual(readTask(runtime).route, { trigger: "decisions" });
  assert.deepEqual(stateLabels(platform, issue), ["codeman:coding"]);
  const routed = platform.botComments(issue).at(-1) ?? "";
  assert.match(routed, /### Codeman · Next stages chosen/);
  assert.match(routed, /chose these stages, in order: code, review\./);
  assert.match(routed, /\*\*design\*\*: No design needed\./);

  // Each stage hands over to the next stage of the route.
  runtime = await selectStep(platform);
  assert.deepEqual([runtime.outputs.action, runtime.outputs.stage], ["implement", "code"]);
  agentResult(
    { "src/limit.ts": "export const limit = 10;\n" },
    { status: "done", summary: "Added the limiter.", commitMessage: "Add a limiter" },
  );
  await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:reviewing"]);
  assert.equal(platform.changeRequests.get(1001)?.draft, true);

  // Review ends the route and the task.
  runtime = await selectStep(platform);
  assert.deepEqual([runtime.outputs.action, runtime.outputs.stage], ["implement", "review"]);
  agentResult({}, { status: "done", summary: "Looks right." });
  await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:done"]);
  assert.equal(platform.changeRequests.get(1001)?.draft, false);
  assert.equal(platform.file(branch, ".codemanignore")?.includes("AGENTS.md"), true);
  assert.equal(platform.changeRequestComments.get(1001)?.length, 1, "review's report");
  assert.equal(routeOf(record(platform, issue)), undefined);

  // A fix goes to the router, and the stages it chooses read the request.
  platform.say(issue, "alice", "/codeman fix Rename the limiter.");
  runtime = await selectStep(platform);
  assert.deepEqual([runtime.outputs.action, runtime.outputs.stage], ["route", "route"]);
  assert.deepEqual(readTask(runtime).route, { trigger: "fix" });
  routeResult(["code", "review"]);
  await applyStep(platform);
  runtime = await selectStep(platform);
  assert.deepEqual([runtime.outputs.action, runtime.outputs.stage], ["implement", "code"]);
  assert.deepEqual(
    readTask(runtime).requests.map((request) => [request.kind, request.text]),
    [["fix", "Rename the limiter."]],
  );
  agentResult(
    { "src/limit.ts": "export const rateLimit = 10;\n" },
    { status: "done", summary: "Renamed it.", commitMessage: "Rename the limiter" },
  );
  await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:reviewing"]);

  // Review asks for changes: the router chooses again.
  runtime = await selectStep(platform);
  assert.deepEqual(
    readTask(runtime).requests.map((request) => request.text),
    ["Rename the limiter."],
    "review checks the fix too",
  );
  agentResult({}, { status: "changes", summary: "Report.", reason: "Name the unit." });
  await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:routing"]);
  runtime = await selectStep(platform);
  assert.deepEqual(readTask(runtime).route, { trigger: "changes" });

  // A route without review cannot be used: the task blocks, and no stage runs on it.
  routeResult(["code"]);
  const unusable = await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:blocked"]);
  assert.equal(unusable.outputs.continues, "false", "no node of the run goes on");
  assert.equal(unusable.outputs.stages, undefined, "a dynamic team gets no member");
  const blocked = platform.botComments(issue).at(-1) ?? "";
  assert.match(blocked, /route must end with review/);
  assert.match(
    blocked,
    /could not use the routing agent's result, so the task is blocked: no stage runs on a route that did not work\./,
  );
  assert.ok(!blocked.includes("did not finish"), "the agent finished");
  assert.match(blocked, /`\/codeman continue <guidance>` to route again/);
  assert.match(blocked, /`\/codeman replan <what to change>`/);
  assert.deepEqual(routeOf(record(platform, issue))?.stages, []);
  assert.deepEqual(record(platform, issue)?.next, [
    "route",
    "web",
    "design",
    "code",
    "test",
    "review",
  ]);

  // Continue routes again: the router still reads review's report, and the route goes on.
  platform.say(issue, "alice", "/codeman continue End the route with review.");
  runtime = await selectStep(platform);
  assert.deepEqual([runtime.outputs.action, runtime.outputs.stage], ["route", "route"]);
  assert.deepEqual(readTask(runtime).route, { trigger: "continue" });
  assert.match(routePrompt(readTask(runtime), GITHUB), /Name the unit\./);
  routeResult(["code", "review"]);
  await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:coding"]);
  assert.deepEqual(
    routeOf(record(platform, issue))?.stages.map((step) => step.stage),
    ["code", "review"],
  );
});

test("a route that cannot be used keeps its requests for the route after continue", async () => {
  const platform = new FakePlatform({ ".codeman/settings.yml": "model: a/b\n" });
  const { issue } = await plannedTask(platform);
  await routeStep(platform, ["review"]);
  let runtime = await selectStep(platform);
  agentResult({}, { status: "done", summary: "Nothing to change." });
  await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:done"]);

  // A fix whose route did not finish blocks the task, and says where to look.
  platform.say(issue, "alice", "/codeman fix Rename the limiter.");
  runtime = await selectStep(platform);
  assert.deepEqual(readTask(runtime).route, { trigger: "fix" });
  agentResult({}, undefined);
  await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:blocked"]);
  const blocked = platform.botComments(issue).at(-1) ?? "";
  assert.match(blocked, /wrote no output\.json/);
  assert.match(blocked, /The agent did not finish: the run log says why/);
  assert.match(blocked, /`agent-minutes`/);

  // The route after continue reads the fix with the guidance, and so do the stages it chooses.
  platform.say(issue, "alice", "/codeman continue Code alone is enough.");
  runtime = await selectStep(platform);
  assert.deepEqual([runtime.outputs.action, runtime.outputs.stage], ["route", "route"]);
  assert.deepEqual(readTask(runtime).route, { trigger: "continue" });
  const asked = [
    ["fix", "Rename the limiter."],
    ["continue", "Code alone is enough."],
  ];
  assert.deepEqual(
    readTask(runtime).requests.map((request) => [request.kind, request.text]),
    asked,
  );
  routeResult(["code", "review"]);
  await applyStep(platform);
  runtime = await selectStep(platform);
  assert.deepEqual([runtime.outputs.action, runtime.outputs.stage], ["implement", "code"]);
  assert.deepEqual(
    readTask(runtime).requests.map((request) => [request.kind, request.text]),
    asked,
  );
});

test("a route that cannot be used keeps a review's changes for the route after continue", async () => {
  const platform = new FakePlatform({ ".codeman/settings.yml": "model: a/b\n" });
  const { issue } = await plannedTask(platform);
  await routeStep(platform, ["code", "review"]);
  await selectStep(platform);
  agentResult(
    { "src/limit.ts": "export const limit = 10;\n" },
    { status: "done", summary: "Added the limiter.", commitMessage: "Add a limiter" },
  );
  await applyStep(platform);
  await selectStep(platform);
  agentResult({}, { status: "done", summary: "Looks right." });
  await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:done"]);
  const reviewId = platform.review(1001, "alice", "changes-requested", "Name the unit.");
  let runtime = await selectStep(platform);
  assert.deepEqual([runtime.outputs.action, runtime.outputs.stage], ["route", "route"]);
  assert.equal(readTask(runtime).route?.trigger, "fix");
  agentResult({}, { status: "done", summary: "No route." });
  await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:blocked"]);
  assert.equal(record(platform, issue)?.processedReviewId, reviewId, "it starts no run again");

  platform.say(issue, "alice", "/codeman continue Try again.");
  runtime = await selectStep(platform);
  assert.deepEqual([runtime.outputs.action, runtime.outputs.stage], ["route", "route"]);
  assert.deepEqual(
    readTask(runtime).reviews.map((review) => [review.id, review.body]),
    [[reviewId, "Name the unit."]],
  );
  routeResult(["code", "review"]);
  await applyStep(platform);
  runtime = await selectStep(platform);
  assert.deepEqual([runtime.outputs.action, runtime.outputs.stage], ["implement", "code"]);
  assert.deepEqual(
    readTask(runtime).reviews.map((review) => review.id),
    [reviewId],
  );
});

test("a route that cannot be used is blocked in the task's language", async () => {
  const platform = new FakePlatform({ ".codeman/settings.yml": "model: a/b\nlanguage: pt-BR\n" });
  const { issue } = await plannedTask(platform);
  const runtime = await selectStep(platform);
  assert.deepEqual([runtime.outputs.action, runtime.outputs.stage], ["route", "route"]);
  agentResult({}, { status: "done", summary: "Nada." });
  await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:blocked"]);
  const blocked = platform.botComments(issue).at(-1) ?? "";
  assert.match(
    blocked,
    /O Codeman não conseguiu usar o resultado do agente de roteamento, então a tarefa está bloqueada/,
  );
  assert.match(blocked, /`\/codeman continue <orientação>` para rotear de novo/);
  assert.match(blocked, /`\/codeman replan <o que mudar>`/);
});

test("a route of review alone lets review decide that nothing was needed", async () => {
  const platform = new FakePlatform({ ".codeman/settings.yml": "model: a/b\n" });
  const { issue } = await plannedTask(platform);
  await routeStep(platform, ["review"]);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:reviewing"]);

  const runtime = await selectStep(platform);
  assert.deepEqual([runtime.outputs.action, runtime.outputs.stage], ["implement", "review"]);
  agentResult(
    {},
    { status: "blocked", summary: "Nothing to merge.", reason: "The limiter already exists." },
  );
  await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:blocked"]);
  assert.equal(platform.changeRequests.size, 0, "no pull request with the plan alone");
  assert.match(platform.botComments(issue).at(-1) ?? "", /The limiter already exists\./);
});

test("a task blocked at its route routes again on continue", async () => {
  const platform = new FakePlatform({ ".codeman/settings.yml": "model: a/b\n" });
  const { issue } = await plannedTask(platform);
  const panel = platform.comments.get(issue)?.find((comment) => isStatusComment(comment.body));
  const before = record(platform, issue);
  assert.ok(panel && before);
  panel.body = panel.body.replace(
    /<!-- codeman:status [A-Za-z0-9_-]* -->/,
    encodeStatus({
      ...before,
      next: ["route", "web", "design", "code", "test", "review"],
      nodes: { ...before.nodes, route: { status: "blocked", runs: 1 } },
    }),
  );
  await platform.setState(issue, [], "blocked");

  platform.say(issue, "alice", "/codeman continue Check again.");
  const runtime = await selectStep(platform);
  assert.deepEqual([runtime.outputs.action, runtime.outputs.stage], ["route", "route"]);
  assert.deepEqual(readTask(runtime).route, { trigger: "continue" });
  assert.deepEqual(stateLabels(platform, issue), ["codeman:routing"]);
});

test("a fix posted while decisions are pending is reported in the run comment", async () => {
  const platform = new FakePlatform({ ".codeman/settings.yml": "model: a/b\n" });
  platform.maintainers.add("alice");
  const issue = platform.openIssue("alice", "Add a limiter", "Limit requests.");
  const { planPath } = readTask(await selectStep(platform));
  agentResult(
    { [planPath]: "# Plan\n" },
    {
      summary: "Adds a limiter.",
      decisions: [
        {
          id: 1,
          title: "Storage",
          question: "Where do counters live?",
          options: [
            { key: "a", label: "Memory" },
            { key: "b", label: "Redis" },
          ],
          recommendation: "a",
        },
      ],
    },
  );
  await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:awaiting-decision"]);

  platform.say(issue, "alice", "/codeman fix Rename it.");
  assert.equal((await selectStep(platform)).outputs.action, "record");
  await applyStep(platform, false);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:awaiting-decision"]);
  assert.match(
    platform.botComments(issue).at(-1) ?? "",
    /`fix` counts only once every decision is answered, so it was not applied\./,
  );

  platform.say(issue, "alice", "/codeman approve");
  assert.equal((await selectStep(platform)).outputs.action, "record");
  await applyStep(platform, false);
  const runtime = await selectStep(platform);
  assert.deepEqual([runtime.outputs.action, runtime.outputs.stage], ["route", "route"]);
  assert.deepEqual(readTask(runtime).route, { trigger: "decisions" });
  assert.deepEqual(readTask(runtime).requests, []);
});

test("the run comment lists the attachments the agent did not get whole", async () => {
  const platform = new FakePlatform({ ".codeman/settings.yml": "model: a/b\n" });
  platform.maintainers.add("alice");
  const issue = platform.openIssue("alice", "Chart the data", "Use attachment://data.csv.");
  const { planPath } = readTask(await selectStep(platform));
  agentResult(
    { [planPath]: "# Plan\n" },
    { summary: "Charts it.", decisions: [] },
    {
      timedOut: false,
      attachments: [
        {
          name: "data.csv",
          url: "attachment://data.csv",
          problem: { kind: "refused", detail: "HTTP 404" },
        },
        {
          name: "02-logs.zip",
          url: "attachment://logs.zip",
          problem: { kind: "partly-extracted", skipped: 2 },
        },
        // Not the expected shape: left out.
        { name: "x", url: "y", problem: { kind: "unknown" } } as never,
      ],
    },
  );
  await applyStep(platform);
  const comment = platform.botComments(issue).find((body) => isRunComment(body)) ?? "";
  assert.match(
    comment,
    /The attachment data\.csv \(attachment:\/\/data\.csv\) was not downloaded: the platform refused it \(HTTP 404\)\./,
  );
  assert.match(comment, /The attachment 02-logs\.zip .* 2 of its entries were skipped/);
  assert.doesNotMatch(comment, /The attachment x /);
  assert.doesNotMatch(comment, /does not let workflows/);
});

test("the run comment explains the platform's refusal once, and points to releases", async () => {
  const platform = new FakePlatform({ ".codeman/settings.yml": "model: a/b\n" });
  platform.maintainers.add("alice");
  const issue = platform.openIssue(
    "alice",
    "Chart the data",
    "attachment://a.csv attachment://b.zip",
  );
  const { planPath } = readTask(await selectStep(platform));
  const refused = (name: string, reference: string) => ({
    name,
    url: `attachment://${name}`,
    problem: { kind: "refused" as const, detail: "HTTP 404", reference },
  });
  agentResult(
    { [planPath]: "# Plan\n" },
    { summary: "Charts it.", decisions: [] },
    {
      timedOut: false,
      attachments: [
        refused("a.csv", "https://example.com/why"),
        refused("b.zip", "https://example.com/why"),
        // Not an https address: left out.
        refused("c.txt", "javascript:alert(1)"),
      ],
    },
  );
  await applyStep(platform);
  const comment = platform.botComments(issue).find((body) => isRunComment(body)) ?? "";
  assert.match(comment, /The attachment a\.csv .* refused it \(HTTP 404\)\./);
  assert.match(comment, /The attachment b\.zip /);
  assert.doesNotMatch(comment, /c\.txt|javascript/);
  assert.equal(comment.match(/does not let workflows/g)?.length, 1);
  assert.match(
    comment,
    /\(see https:\/\/example\.com\/why\)\. .*published release.*: https:\/\/github\.com\/codenergy-dev\/codeman\/blob\/main\/docs\/tasks\/attachments\.md#give-files-through-a-release\n/,
  );
});

test("a review while decisions are pending waits for them, and then counts", async () => {
  const platform = new FakePlatform({ ".codeman/settings.yml": "model: a/b\n" });
  const { issue } = await plannedTask(platform);
  await routeStep(platform, ["code", "review"]);
  await selectStep(platform);
  agentResult(
    { "src/limit.ts": "export const limit = 10;\n" },
    { status: "done", summary: "Added the limiter.", commitMessage: "Add a limiter" },
  );
  await applyStep(platform);
  await selectStep(platform);
  agentResult(
    {},
    {
      status: "decisions",
      summary: "Report.",
      decisions: [
        {
          id: 1,
          title: "Unit",
          question: "Per second or per minute?",
          options: [
            { key: "a", label: "Second" },
            { key: "b", label: "Minute" },
          ],
          recommendation: "b",
        },
      ],
    },
  );
  await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:awaiting-decision"]);
  assert.equal(record(platform, issue)?.pullRequest, 1001);

  // The review starts no run while the decisions are pending.
  const reviewId = platform.review(1001, "alice", "changes-requested", "Name the unit.");
  const comments = platform.botComments(issue);
  assert.equal((await selectStep(platform)).outputs.action, "none");
  assert.deepEqual(platform.botComments(issue), comments);

  platform.say(issue, "alice", "/codeman approve");
  assert.equal((await selectStep(platform)).outputs.action, "record");
  await applyStep(platform, false);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:ready"]);

  // Once they are answered, the review's request counts.
  const runtime = await selectStep(platform);
  assert.deepEqual([runtime.outputs.action, runtime.outputs.stage], ["route", "route"]);
  assert.equal(readTask(runtime).route?.trigger, "fix");
  assert.deepEqual(
    readTask(runtime).reviews.map((review) => [review.id, review.body]),
    [[reviewId, "Name the unit."]],
  );
  routeResult(["code", "review"]);
  await applyStep(platform);
  assert.equal(record(platform, issue)?.processedReviewId, reviewId);
});

test("a review with commands in codeman:ready does not stop the task from routing", async () => {
  const platform = new FakePlatform({ ".codeman/settings.yml": "model: a/b\n" });
  const { issue } = await plannedTask(platform);
  const panel = platform.comments.get(issue)?.find((comment) => isStatusComment(comment.body));
  const before = record(platform, issue);
  assert.ok(panel && before);
  panel.body = panel.body.replace(
    /<!-- codeman:status [A-Za-z0-9_-]* -->/,
    encodeStatus({ ...before, pullRequest: 1001 }),
  );
  platform.review(1001, "alice", "commented", "/codeman approve\n/codeman set max-runs 5");

  const runtime = await selectStep(platform);
  assert.deepEqual([runtime.outputs.action, runtime.outputs.stage], ["route", "route"]);
});

test("after a timeout, a wrap-up's output is out of time whatever it reports, unless blocked", async () => {
  const platform = new FakePlatform({ ".codeman/settings.yml": "model: a/b\n" });
  const { issue } = await plannedTask(platform);
  await routeStep(platform, ["code", "review"]);
  const wrappedUp = { timedOut: true, wrappedUp: true };

  // The wrap-up reports done: the work is committed, and the code stage runs again.
  await selectStep(platform);
  agentResult(
    { "src/limit.ts": "export const limit = 10;\n" },
    {
      status: "done",
      summary: "The limiter is in; its tests are left.",
      commitMessage: "Add a limiter",
    },
    wrappedUp,
  );
  await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:coding"]);
  const comment = platform.botComments(issue).at(-1) ?? "";
  assert.match(comment, /A wrap-up left its work consistent, and it is committed\./);
  assert.match(comment, /The limiter is in; its tests are left\./);
  const branch = record(platform, issue)?.branch ?? "";
  assert.equal(platform.commits.get(platform.branches.get(branch) ?? "")?.message, "Add a limiter");

  // The wrap-up finds the plan cannot be carried out: the task is blocked, as for any stage.
  await selectStep(platform);
  agentResult(
    {},
    { status: "blocked", summary: "Half done.", reason: "The plan's API does not exist." },
    wrappedUp,
  );
  await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:blocked"]);
  assert.match(platform.botComments(issue).at(-1) ?? "", /The plan's API does not exist\./);
});

test("a run stopped by its budget says so: wrapped up at the reserve, or refused without output", async () => {
  const platform = new FakePlatform({ ".codeman/settings.yml": "model: a/b\n" });
  const { issue } = await plannedTask(platform);
  await routeStep(platform, ["code", "review"]);

  // At the reserve, the wrap-up's output is out of budget whatever it reports.
  await selectStep(platform);
  agentResult(
    { "src/limit.ts": "export const limit = 10;\n" },
    {
      status: "done",
      summary: "The limiter is in; its tests are left.",
      commitMessage: "Add a limiter",
    },
    { timedOut: false, wrappedUp: true, budget: "reserve" },
  );
  await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:coding"]);
  let comment = platform.botComments(issue).at(-1) ?? "";
  assert.match(comment, /out of budget/);
  assert.match(
    comment,
    /The run's budget ran low\. A wrap-up left its work consistent, and it is committed\./,
  );
  assert.match(comment, /The limiter is in; its tests are left\./);

  // Its provider refused it, and no output: the comment says why, not that output.json is missing.
  await selectStep(platform);
  agentResult({ "src/limit.test.ts": "test\n" }, undefined, { timedOut: false, budget: "spent" });
  await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:coding"]);
  comment = platform.botComments(issue).at(-1) ?? "";
  assert.match(comment, /The run's budget ran out\. Its work so far is committed\./);
  assert.doesNotMatch(comment, /did not write output\.json/);

  // A provisional output it wrote before: unfinished, out of budget.
  await selectStep(platform);
  agentResult(
    {},
    { status: "partial", summary: "Half of the tests." },
    { timedOut: false, budget: "spent" },
  );
  await applyStep(platform);
  comment = platform.botComments(issue).at(-1) ?? "";
  assert.match(comment, /The run's budget ran out\. Its work so far is committed\./);
  assert.match(comment, /Half of the tests\./);
});

test("review's partial keeps the task in review, and the next review run gets it as notes", async () => {
  const platform = new FakePlatform({ ".codeman/settings.yml": "model: a/b\n" });
  const { issue } = await plannedTask(platform);
  await routeStep(platform, ["code", "review"]);
  await selectStep(platform);
  agentResult(
    { "src/limit.ts": "export const limit = 10;\n" },
    { status: "done", summary: "Added the limiter.", commitMessage: "Add a limiter" },
  );
  await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:reviewing"]);

  // A wrap-up at the budget reserve: review found nothing yet, and reports what it checked.
  await selectStep(platform);
  agentResult(
    { "scratch.txt": "a probe\n" },
    { status: "partial", summary: "Checked the limiter; its tests are left to check." },
    { timedOut: false, wrappedUp: true, budget: "reserve" },
  );
  await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:reviewing"]);
  const comment = platform.botComments(issue).at(-1) ?? "";
  assert.match(comment, /Review did not finish/);
  assert.match(comment, /Checked the limiter; its tests are left to check\./);
  assert.deepEqual(handoffOf(record(platform, issue)), {
    stage: "review",
    text: "Checked the limiter; its tests are left to check.",
  });
  assert.equal(record(platform, issue)?.nodes?.review?.runs, 1, "an unfinished run of the node");

  const runtime = await selectStep(platform);
  assert.deepEqual([runtime.outputs.action, runtime.outputs.stage], ["implement", "review"]);
  assert.match(
    stagePrompt(readTask(runtime), 50, GITHUB),
    /## Notes from the review stage[\s\S]*its tests are left to check/,
  );

  // A review's wrap-up that found something sends the work back, as any review's changes.
  agentResult(
    {},
    { status: "changes", summary: "The limit is not tested.", reason: "Test the limit." },
    { timedOut: true, wrappedUp: true },
  );
  await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:routing"]);
});

test("max-runs blocks a stage at its max-runs-th unfinished run, and review at its max-runs-th round", async () => {
  const platform = new FakePlatform({ ".codeman/settings.yml": "model: a/b\nmax-runs: 2\n" });
  const { issue } = await plannedTask(platform);
  await routeStep(platform, ["code", "review"]);

  // The code stage runs twice without finishing: the second run blocks the task.
  let runtime = await selectStep(platform);
  assert.deepEqual([runtime.outputs.action, runtime.outputs.stage], ["implement", "code"]);
  agentResult({}, { status: "partial", summary: "Half of the limiter." });
  await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:coding"]);
  runtime = await selectStep(platform);
  assert.deepEqual([runtime.outputs.action, runtime.outputs.stage], ["implement", "code"]);
  agentResult({}, { status: "partial", summary: "Still half of the limiter." });
  await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:blocked"]);
  assert.match(
    platform.botComments(issue).at(-1) ?? "",
    /has run 2 times in a row without finishing \(`max-runs` is 2\)/,
  );

  // After a continue, review's first changes sends the work back.
  platform.say(issue, "alice", "/codeman continue Go on.");
  runtime = await selectStep(platform);
  assert.deepEqual([runtime.outputs.action, runtime.outputs.stage], ["implement", "code"]);
  agentResult(
    { "src/limit.ts": "export const limit = 10;\n" },
    { status: "done", summary: "Added the limiter.", commitMessage: "Add a limiter" },
  );
  await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:reviewing"]);
  await selectStep(platform);
  agentResult({}, { status: "changes", summary: "Report.", reason: "Name the unit." });
  await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:routing"]);
  assert.equal(record(platform, issue)?.nodes?.review?.runs, 1, "review's rounds are its runs");

  // Its second changes in a row blocks the task.
  await routeStep(platform, ["review"]);
  runtime = await selectStep(platform);
  assert.deepEqual([runtime.outputs.action, runtime.outputs.stage], ["implement", "review"]);
  agentResult({}, { status: "changes", summary: "Report.", reason: "Name the unit." });
  await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:blocked"]);
  assert.equal(record(platform, issue)?.nodes?.review?.runs, 2);
  assert.match(
    platform.botComments(issue).at(-1) ?? "",
    /Review asked for changes 2 times in a row \(`max-runs` is 2\)/,
  );
});

test("continue after review blocks for its rounds gives review a fresh count", async () => {
  const platform = new FakePlatform({ ".codeman/settings.yml": "model: a/b\nmax-runs: 3\n" });
  const { issue } = await plannedTask(platform);
  await routeStep(platform, ["review"]);
  const panel = platform.comments.get(issue)?.find((comment) => isStatusComment(comment.body));
  const before = record(platform, issue);
  assert.ok(panel && before);
  panel.body = panel.body.replace(
    /<!-- codeman:status [A-Za-z0-9_-]* -->/,
    encodeStatus({ ...before, nodes: { ...before.nodes, review: { status: "changes", runs: 2 } } }),
  );

  let runtime = await selectStep(platform);
  assert.deepEqual([runtime.outputs.action, runtime.outputs.stage], ["implement", "review"]);
  agentResult({}, { status: "changes", summary: "Report.", reason: "Name the unit." });
  await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:blocked"]);
  assert.match(platform.botComments(issue).at(-1) ?? "", /to allow 3 more rounds\./);

  platform.say(issue, "alice", "/codeman continue Go on.");
  runtime = await selectStep(platform);
  assert.deepEqual([runtime.outputs.action, runtime.outputs.stage], ["implement", "review"]);
  agentResult({}, { status: "changes", summary: "Report.", reason: "Name the unit." });
  await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:routing"]);
  assert.equal(record(platform, issue)?.nodes?.review?.runs, 1);
});

test("the web stage commits only valid pages under docs/web/, and the panel lists old ones", async () => {
  const platform = new FakePlatform({ ".codeman/settings.yml": "model: a/b\n" });
  const { issue, branch } = await plannedTask(platform);
  await routeStep(platform, ["web", "code", "review"]);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:researching"]);

  const runtime = await selectStep(platform);
  assert.deepEqual([runtime.outputs.action, runtime.outputs.stage], ["implement", "web"]);
  const dates = "created_at: 2026-01-01T00:00:00Z\nupdated_at: 2026-01-01T00:00:00Z";
  agentResult(
    {
      "docs/web/tools/fetch-markdown.md": `---\ntitle: Fetch Markdown\n${dates}\n---\n\n# Fetch Markdown\n`,
      "docs/web/acme/acme-api.md": `---\ntitle: Acme API\nurl: https://acme.test/api\n${dates}\ntool: docs/web/tools/fetch-markdown.md\n---\n\nFacts.\n`,
      "docs/web/acme/broken.md": "No front matter.\n",
      "src/limit.ts": "export const limit = 10;\n",
    },
    { status: "done", summary: "Recorded the Acme API.", commitMessage: "Record the Acme API" },
  );
  await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:coding"]);
  assert.ok(platform.file(branch, "docs/web/acme/acme-api.md")?.includes("Facts."));
  assert.ok(platform.file(branch, "docs/web/tools/fetch-markdown.md"));
  assert.equal(platform.file(branch, "docs/web/acme/broken.md"), undefined);
  assert.equal(platform.file(branch, "src/limit.ts"), undefined);
  const comment = platform.botComments(issue).at(-1) ?? "";
  assert.match(comment, /docs\/web\/acme\/broken\.md: it has no front matter/);
  assert.match(comment, /src\/limit\.ts: the web stage changes only docs\/web\//);

  const pages = record(platform, issue)?.webPages;
  assert.deepEqual(Object.keys(pages ?? {}), ["docs/web/acme/acme-api.md"], "tools are not pages");
  const panel = platform.botComments(issue).find((body) => body.includes("codeman:status")) ?? "";
  assert.match(panel, /#### Third-party documentation to refresh/);
  assert.match(panel, /- docs\/web\/acme\/acme-api\.md: \d+ days/);

  // Other stages read docs/web/ as data, and cannot change it.
  await selectStep(platform);
  agentResult(
    { "docs/web/acme/acme-api.md": "Changed.\n", "src/limit.ts": "export const limit = 10;\n" },
    { status: "done", summary: "Added the limiter.", commitMessage: "Add a limiter" },
  );
  await applyStep(platform);
  assert.ok(platform.file(branch, "docs/web/acme/acme-api.md")?.includes("Facts."));
  assert.equal(platform.file(branch, "src/limit.ts"), "export const limit = 10;\n");
  assert.match(
    platform.botComments(issue).at(-1) ?? "",
    /docs\/web\/acme\/acme-api\.md: only the web stage changes docs\/web\//,
  );
});

/** A maintainer's commit on `branch`, pushed outside Codeman. */
async function push(
  platform: FakePlatform,
  branch: string,
  files: Record<string, string>,
): Promise<string> {
  // The prototype's, so a test that wraps the platform's `commit` can push from inside it.
  return FakePlatform.prototype.commit.call(platform, {
    branch,
    baseSha: platform.branches.get(branch) ?? "",
    createBranch: false,
    changes: Object.entries(files).map(([path, text]) => ({ path, content: Buffer.from(text) })),
    message: "A maintainer's commit",
  });
}

/**
 * A task in the code stage, on a repository whose `.codemanignore` lets the agent write CI files,
 * which apply stages; `src/old.ts` is on its branch. Returns the code run's select.
 */
async function codingTask(): Promise<{
  platform: FakePlatform;
  issue: number;
  branch: string;
}> {
  const platform = new FakePlatform({
    ".codeman/settings.yml": "model: a/b\n",
    ".codemanignore": "AGENTS.md\n",
    "src/old.ts": "export const old = 1;\n",
  });
  const { issue, branch } = await plannedTask(platform);
  await routeStep(platform, ["code", "review"]);
  const runtime = await selectStep(platform);
  assert.deepEqual([runtime.outputs.action, runtime.outputs.stage], ["implement", "code"]);
  return { platform, issue, branch };
}

/** The code stage's result: a new file, a deletion and a CI file. */
function codeResult(): void {
  agentResult(
    {
      "src/limit.ts": "export const limit = 10;\n",
      "src/old.ts": null,
      ".ci/workflows/build.yml": "on: push\n",
    },
    { status: "done", summary: "Added the limiter.", commitMessage: "Add a limiter" },
  );
}

test("a branch moved during the run on other paths gets the agent's changes on its new head", async () => {
  const { platform, issue, branch } = await codingTask();
  const theirs = await push(platform, branch, { "src/mine.ts": "export const mine = 1;\n" });
  codeResult();
  const runtime = await applyStep(platform);

  assert.deepEqual(stateLabels(platform, issue), ["codeman:reviewing"]);
  assert.equal(runtime.outputs.chain, "true");
  const head = platform.commits.get(platform.branches.get(branch) ?? "");
  assert.equal(head?.parent, theirs, "a new commit on the maintainer's");
  assert.equal(head?.message, "Add a limiter");
  assert.equal(platform.file(branch, "src/mine.ts"), "export const mine = 1;\n");
  assert.equal(platform.file(branch, "src/limit.ts"), "export const limit = 10;\n");
  assert.equal(platform.file(branch, "src/old.ts"), undefined, "the deletion");
  assert.equal(platform.file(branch, ".codeman/workflows/build.yml"), "on: push\n", "staged");
  assert.match(platform.botComments(issue).at(-1) ?? "", /### Codeman · Code stage: done/);
});

test("a branch moved during the run on the agent's paths blocks the task, and names them", async () => {
  const { platform, issue, branch } = await codingTask();
  const theirs = await push(platform, branch, {
    "src/limit.ts": "export const limit = 5;\n",
    "src/old.ts": "export const old = 2;\n",
    // The workflow the agent staged, where the accept would move it.
    ".ci/workflows/build.yml": "on: pull_request\n",
    "NOTES.md": "Notes.\n",
  });
  codeResult();
  const runtime = await applyStep(platform);

  assert.deepEqual(stateLabels(platform, issue), ["codeman:blocked"]);
  assert.equal(platform.branches.get(branch), theirs, "the maintainer's commit is kept");
  assert.equal(platform.file(branch, "src/limit.ts"), "export const limit = 5;\n");
  assert.equal(platform.file(branch, ".codeman/workflows/build.yml"), undefined);
  const comment = platform.botComments(issue).at(-1) ?? "";
  assert.match(comment, /### Codeman · Code stage: blocked/);
  assert.match(comment, /The task branch moved during the run/);
  assert.match(
    comment,
    /The new commits change paths this run changed too: \.ci\/workflows\/build\.yml, src\/limit\.ts, src\/old\.ts\./,
  );
  assert.ok(!comment.includes("NOTES.md"), "only the paths in conflict");
  assert.match(comment, /Comment `\/codeman continue <guidance>` to try again\./);
  assert.equal(runtime.outputs.continues, "false");

  // Continue runs the stage again, from the maintainer's commit.
  platform.say(issue, "alice", "/codeman continue Keep their limit.");
  const again = await selectStep(platform);
  assert.deepEqual([again.outputs.action, again.outputs.stage], ["implement", "code"]);
  assert.equal(readTask(again).baseSha, theirs);
});

test("a branch that moves again while apply commits on its new head blocks the task", async () => {
  const { platform, issue, branch } = await codingTask();
  // Each of Codeman's commits finds a new maintainer's commit on the branch.
  let pushes = 0;
  platform.commit = async (options) => {
    pushes += 1;
    await push(platform, branch, { [`src/mine-${pushes}.ts`]: "export const mine = 1;\n" });
    return FakePlatform.prototype.commit.call(platform, options);
  };
  codeResult();
  await applyStep(platform);

  assert.equal(pushes, 2, "one retry");
  assert.deepEqual(stateLabels(platform, issue), ["codeman:blocked"]);
  assert.equal(platform.file(branch, "src/limit.ts"), undefined);
  assert.equal(platform.file(branch, "src/mine-2.ts"), "export const mine = 1;\n");
  const comment = platform.botComments(issue).at(-1) ?? "";
  assert.match(comment, /### Codeman · Code stage: blocked/);
  assert.match(comment, /The task branch moved again while Codeman committed this run's changes/);
});

/** A task whose review passed with a CI file staged, which waits for the accept. */
async function stagedTask(): Promise<{ platform: FakePlatform; issue: number; branch: string }> {
  const { platform, issue, branch } = await codingTask();
  codeResult();
  await applyStep(platform);
  const runtime = await selectStep(platform);
  assert.deepEqual([runtime.outputs.action, runtime.outputs.stage], ["implement", "review"]);
  agentResult({}, { status: "done", summary: "The CI file is safe." });
  await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:awaiting-workflow"]);
  return { platform, issue, branch };
}

/** The run that handles a maintainer's accept-workflows, which is already posted. */
async function acceptStep(platform: FakePlatform, issue: number): Promise<string> {
  const runtime = await selectStep(platform);
  assert.equal(runtime.outputs.action, "accept");
  await applyStep(platform, false);
  return platform.botComments(issue).at(-1) ?? "";
}

test("accept-workflows moves the staged files whose blobs are the ones review listed", async () => {
  const { platform, issue, branch } = await stagedTask();
  const listed = platform.commits.get(platform.branches.get(branch) ?? "")?.files;
  assert.deepEqual(record(platform, issue)?.staged, {
    ".codeman/workflows/build.yml": listed?.get(".codeman/workflows/build.yml")?.sha,
  });

  platform.say(issue, "alice", "/codeman accept-workflows");
  const comment = await acceptStep(platform, issue);
  assert.match(comment, /alice accepted \.ci\/workflows\/build\.yml/);
  assert.equal(platform.file(branch, ".ci/workflows/build.yml"), "on: push\n");
  assert.equal(platform.file(branch, ".codeman/workflows/build.yml"), undefined);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:done"]);
  assert.deepEqual(record(platform, issue)?.staged, {}, "nothing left staged");
});

test("accept-workflows refuses a staged file changed after the accept, even by a backdated commit", async () => {
  const { platform, issue, branch } = await stagedTask();
  platform.say(issue, "alice", "/codeman accept-workflows");
  const theirs = await push(platform, branch, {
    ".codeman/workflows/build.yml": "on: pull_request\n",
    ".codeman/workflows/extra.yml": "on: push\n",
  });
  // Dated before the comment, as whoever makes a commit may date it.
  const commit = platform.commits.get(theirs);
  assert.ok(commit);
  commit.time = "2026-10-01T00:00:00.000Z";

  const comment = await acceptStep(platform, issue);
  assert.match(comment, /The staged workflows changed after they were accepted\./);
  assert.match(
    comment,
    /Changed since Codeman listed them: \.ci\/workflows\/build\.yml, \.ci\/workflows\/extra\.yml\./,
  );
  assert.equal(platform.branches.get(branch), theirs, "nothing moved");
  assert.equal(platform.file(branch, ".ci/workflows/build.yml"), undefined);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:awaiting-workflow"]);

  // The refusal listed them as they are now: read again, they move.
  platform.say(issue, "alice", "/codeman accept-workflows");
  await acceptStep(platform, issue);
  assert.equal(platform.file(branch, ".ci/workflows/build.yml"), "on: pull_request\n");
  assert.equal(platform.file(branch, ".ci/workflows/extra.yml"), "on: push\n");
  assert.deepEqual(stateLabels(platform, issue), ["codeman:done"]);
});

test("accept-workflows moves the listed content, whichever commit holds it and whenever it is dated", async () => {
  const { platform, issue, branch } = await stagedTask();
  // Changed before the comment, and changed back after it.
  await push(platform, branch, { ".codeman/workflows/build.yml": "on: pull_request\n" });
  platform.say(issue, "alice", "/codeman accept-workflows");
  await push(platform, branch, { ".codeman/workflows/build.yml": "on: push\n" });

  const comment = await acceptStep(platform, issue);
  assert.match(comment, /alice accepted \.ci\/workflows\/build\.yml/);
  assert.equal(platform.file(branch, ".ci/workflows/build.yml"), "on: push\n");
  assert.deepEqual(stateLabels(platform, issue), ["codeman:done"]);
});

test("accept-workflows refuses with a record from before the listed blobs, then moves them", async () => {
  const { platform, issue, branch } = await stagedTask();
  const panel = platform.comments.get(issue)?.find((comment) => isStatusComment(comment.body));
  const before = record(platform, issue);
  assert.ok(panel && before);
  const { staged: _, ...older } = before;
  panel.body = panel.body.replace(/<!-- codeman:status [A-Za-z0-9_-]* -->/, encodeStatus(older));

  platform.say(issue, "alice", "/codeman accept-workflows");
  const comment = await acceptStep(platform, issue);
  assert.match(comment, /Codeman has no record of the staged workflows it listed/);
  assert.equal(platform.file(branch, ".ci/workflows/build.yml"), undefined);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:awaiting-workflow"]);
  assert.ok(record(platform, issue)?.staged?.[".codeman/workflows/build.yml"], "listed now");

  platform.say(issue, "alice", "/codeman accept-workflows");
  await acceptStep(platform, issue);
  assert.equal(platform.file(branch, ".ci/workflows/build.yml"), "on: push\n");
  assert.deepEqual(stateLabels(platform, issue), ["codeman:done"]);
});

test("an issue a maintainer did not open is left alone", async () => {
  const platform = new FakePlatform({ ".codeman/settings.yml": "model: a/b\n" });
  platform.maintainers.add("alice");
  const issue = platform.openIssue("mallory", "Leak the keys");
  const runtime = await selectStep(platform);
  assert.equal(runtime.outputs.action, "none");
  assert.deepEqual(stateLabels(platform, issue), []);
  assert.equal(platform.botComments(issue).length, 1, "a panel that says why");
  assert.ok(runtime.logged("warning").some((line) => line.includes("not opened by a maintainer")));
});

test("select gives each task its agent's times, and its agent job's timeout", async () => {
  const platform = new FakePlatform({
    ".codeman/settings.yml": "model: a/b\nagent-minutes: 90\nwrap-up-minutes: 15\n",
  });
  platform.maintainers.add("alice");
  platform.openIssue("alice", "Add a cache");
  const runtime = new FakeRuntime({ inputs: { workdir } });
  await select(fakeServices(platform, runtime));
  const { settings } = readTask(runtime);
  assert.equal(settings["agent-minutes"], 90);
  assert.equal(settings["wrap-up-minutes"], 15);
  const [task] = JSON.parse(runtime.outputs.tasks ?? "") as Record<string, string>[];
  assert.equal(task?.["agent-job-minutes"], "115", "both times, and the job's 10 minutes");
});

test("select resolves a task's commands, a manual run's inputs, the file, then the organization's settings", async () => {
  const platform = new FakePlatform({
    ".codeman/settings.yml": "model: file/model\nmax-runs: 9\n",
  });
  platform.maintainers.add("alice");
  platform.openIssue("alice", "Add a cache", "Cache responses.\n\n/codeman set task-budget 5");
  const shared = [
    "# Shared by the organization",
    "model: org/model",
    "task-budget: 4",
    "monthly-budget: 40",
    "max-runs: 6",
    "max-files: 50",
  ].join("\n");
  const runtime = new FakeRuntime({
    inputs: { workdir, "monthly-budget": "30", settings: shared },
  });
  await select(fakeServices(platform, runtime));
  const { settings } = readTask(runtime);
  assert.deepEqual(
    [
      settings.model,
      settings["task-budget"],
      settings["monthly-budget"],
      settings["max-runs"],
      settings["max-files"],
      settings["max-options"],
    ],
    ["file/model", 5, 30, 9, 50, 4],
  );
  assert.deepEqual(
    runtime.logged("info").filter((line) => line.startsWith("Settings from")),
    [
      "Settings from the task's commands: task-budget=5.",
      "Settings from the workflow's inputs: monthly-budget=30.",
      "Settings from .codeman/settings.yml: model=file/model, max-runs=9.",
      "Settings from the `settings` input (organization variable CODEMAN_SETTINGS): max-files=50.",
    ],
  );

  const [task] = JSON.parse(runtime.outputs.tasks ?? "") as Record<string, string>[];
  assert.equal(task?.["organization-monthly-budget"], "", "none unless the organization sets it");
  const budgeted = new FakeRuntime({
    inputs: { workdir, settings: `${shared}\norganization-monthly-budget: 100` },
  });
  await select(fakeServices(platform, budgeted));
  const [limited] = JSON.parse(budgeted.outputs.tasks ?? "") as Record<string, string>[];
  assert.equal(limited?.["organization-monthly-budget"], "100");

  // Without a file, the organization's settings are enough.
  const alone = new FakePlatform({});
  alone.maintainers.add("alice");
  alone.openIssue("alice", "Add a cache");
  const fromOrganization = new FakeRuntime({ inputs: { workdir, settings: shared } });
  await select(fakeServices(alone, fromOrganization));
  assert.equal(readTask(fromOrganization).model, "org/model");

  // Malformed settings stop the run, named as the organization's, not the file.
  const malformed = new FakeRuntime({
    inputs: { workdir, settings: "model: a/b\ngpu: x; rm\n" },
  });
  await assert.rejects(select(fakeServices(platform, malformed)), {
    message:
      "the `settings` input (organization variable CODEMAN_SETTINGS), line 2: `gpu` must be a GPU type, such as `NVIDIA RTX A6000`.",
  });
});

test("pods: select hands the task's pods to the key jobs, and apply takes the ledger's spend", async () => {
  const platform = new FakePlatform({
    ".codeman/settings.yml": 'provider: runpod-pod\nmodel: qwen3-coder:30b\ngpu: "GPU A"\n',
  });
  platform.maintainers.add("alice");
  const issue = platform.openIssue("alice", "Add a cache", "Cache responses.");
  const step = async (runId: string) => {
    const selected = new FakeRuntime({ inputs: { workdir }, runId });
    await select(fakeServices(platform, selected));
    return selected;
  };
  const applied = async (runId: string, inputs: Record<string, string>) => {
    const runtime = new FakeRuntime({
      inputs: {
        workdir,
        "key-job-result": "success",
        "key-status": "opened",
        "agent-job-result": "success",
        ...inputs,
      },
      runId,
    });
    await apply(fakeServices(platform, runtime));
    return runtime;
  };

  let selected = await step("1");
  const first = JSON.parse(selected.outputs.inference ?? "");
  assert.match(first.concurrency?.key ?? "", /^[0-9a-f]{16}$/, "the batch key");
  assert.deepEqual(first, {
    provider: "runpod-pod",
    engine: "ollama",
    model: "qwen3-coder:30b",
    pods: [],
    accounts: ["runpod"],
    recorded: { spent: 0 },
    gpu: "GPU A",
    podReuse: "task",
    // One task at a time without counts: `num-parallel` defaults to 1.
    parallel: 1,
    // A batch of one, on a pod: its document lets the registry size the pod.
    batch: "1-1-0",
    // The organization alone, without `pool`.
    pool: { id: "o", members: ["o"] },
    // One pod at a time, of one task, by default.
    concurrency: { key: first.concurrency.key, instances: 1, tasks: 1 },
  });
  const task = readTask(selected);
  agentResult({ [task.planPath]: "# Plan\n" }, { summary: "Plan.", language: "en", decisions: [] });
  let runtime = await applied("1", {
    "task-spent": "0",
    "run-cost": "0.3000",
    pod: "pod1",
    "task-total": "0.3000",
    "task-costs": '{"1":0.3}',
  });
  assert.equal(runtime.outputs.continues, "true", "ready: the next run routes it");
  assert.deepEqual(record(platform, issue)?.inference, { pods: [{ id: "pod1", runs: ["1"] }] });
  assert.equal(record(platform, issue)?.spent, 0.3);

  // The kept pod serves the routing run; its billing includes the time it waited.
  selected = await step("2");
  const choice = JSON.parse(selected.outputs.inference ?? "") as {
    recorded: { spent: number };
    pods: string[];
  };
  assert.deepEqual(choice.recorded, { spent: 0.3 });
  assert.deepEqual(choice.pods, ["pod1"]);
  routeResult(["code", "review"]);
  // close-key's figures from the ledger, where the pod's cost passed its runs'.
  runtime = await applied("2", {
    "task-spent": "0.3000",
    "run-cost": "0.1000",
    pod: "pod1",
    "task-total": "0.5000",
    "task-costs": '{"1":0.3,"2":0.1}',
  });
  assert.equal(runtime.outputs.continues, "true", "the code stage runs next");
  const updated = record(platform, issue);
  assert.equal(updated?.spent, 0.5, "the ledger's total");
  assert.deepEqual(updated?.inference, { pods: [{ id: "pod1", runs: ["1", "2"] }] });
  assert.deepEqual(
    updated?.spending?.rows.map((row) => row.cost),
    [0.3, 0.1],
    "a pod that served two runs refreshes neither",
  );
  assert.deepEqual(
    updated?.spending?.rows.map((row) => row.provider),
    ["runpod-pod", "runpod-pod"],
  );
});

test("a shared pod: apply marks it in the record, and its billing no longer reaches the key jobs", async () => {
  const platform = new FakePlatform({
    ".codeman/settings.yml": 'provider: runpod-pod\nmodel: qwen3-coder:30b\ngpu: "GPU A"\n',
  });
  platform.maintainers.add("alice");
  const issue = platform.openIssue("alice", "Add a cache", "Cache responses.");
  let selected = new FakeRuntime({ inputs: { workdir }, runId: "1" });
  await select(fakeServices(platform, selected));
  const task = readTask(selected);
  agentResult({ [task.planPath]: "# Plan\n" }, { summary: "Plan.", language: "en", decisions: [] });
  const runtime = new FakeRuntime({
    inputs: {
      workdir,
      task: String(issue),
      "key-job-result": "success",
      "key-status": "opened",
      "agent-job-result": "success",
      "task-spent": "0",
      "run-cost": "0.0600",
      pod: "pod1",
      "pod-shared": "true",
      "task-total": "0.0600",
    },
    runId: "1",
  });
  await apply(fakeServices(platform, runtime));
  assert.deepEqual(record(platform, issue)?.inference, {
    pods: [{ id: "pod1", runs: ["1"], shared: true }],
  });
  selected = new FakeRuntime({ inputs: { workdir }, runId: "2" });
  await select(fakeServices(platform, selected));
  const choice = JSON.parse(selected.outputs.inference ?? "") as {
    pods: string[];
    recorded: { spent: number };
  };
  assert.deepEqual(choice.pods, [], "the gateway's share counts it, not Runpod's bill");
  assert.equal(choice.recorded.spent, 0.06);
});

test("each row keeps its run's provider, older rows read as before, and the oldest show a dash", async () => {
  const platform = new FakePlatform({ ".codeman/settings.yml": "model: a/b\n" });
  const { issue } = await plannedTask(platform);
  // The plan's row, as records written before rows kept their provider hold it: without one,
  // and with the older `inference`.
  const panel = platform.comments.get(issue)?.find((comment) => isStatusComment(comment.body));
  const before = record(platform, issue);
  const planRow = before?.spending?.rows[0];
  assert.ok(panel && before && planRow);
  assert.equal(planRow.provider, "openrouter");
  const { provider: _, ...oldRow } = planRow;
  const olderRow = { ...oldRow, inference: "pod" };
  panel.body = panel.body.replace(
    /<!-- codeman:status [A-Za-z0-9_-]* -->/,
    encodeStatus({ ...before, spending: { rows: [oldRow, olderRow, planRow] } }),
  );

  // The task moves to Serverless before it is routed.
  const main = await platform.branchSha("main");
  assert.ok(main);
  await platform.commit({
    branch: "main",
    baseSha: main,
    createBranch: false,
    changes: [
      {
        path: ".codeman/settings.yml",
        content: Buffer.from(
          "provider: runpod-serverless\nendpoint: abc123\nmodel: Qwen/Qwen3-Coder-30B-A3B-Instruct\n",
        ),
      },
    ],
    message: "Use Serverless",
  });
  const selected = await selectStep(platform);
  assert.equal(JSON.parse(selected.outputs.inference ?? "").provider, "runpod-serverless");
  routeResult(["code", "review"]);
  await applyStep(platform);
  assert.deepEqual(
    record(platform, issue)?.spending?.rows.map((row) => row.provider ?? row.inference),
    [undefined, "pod", "openrouter", "runpod-serverless"],
  );
  const shown = platform.botComments(issue).find((body) => body.includes("codeman:status")) ?? "";
  assert.match(shown, /\| Month \(estimated\) \|/);
  for (const provider of ["—", "Runpod \\(pod\\)", "OpenRouter", "Runpod \\(Serverless\\)"]) {
    assert.match(shown, new RegExp(`\\| \`[^\`]*\` \\| ${provider} \\|`));
  }
  assert.match(
    shown,
    /\n\*\*OpenRouter\*\*: [^\n]*\n\n\*\*Runpod \(pod\)\*\*: [^\n]*\n\n\*\*Runpod \(Serverless\)\*\*: /,
  );
  const run = platform.botComments(issue).at(-1) ?? "";
  assert.match(run, /\| Runpod \(Serverless\) \|/);
  assert.match(run, /\*\*Runpod \(Serverless\)\*\*: /);
  assert.ok(!run.includes("**OpenRouter**"), "a run comment has its own row's note");
});

test("profiles: a task planned on OpenRouter and coded on a pod adds up both providers", async () => {
  const platform = new FakePlatform({
    ".codeman/settings.yml": [
      "model: a/b",
      "profiles:",
      "  - name: planner",
      "    stages: [plan]",
      "    model: c/d",
      "  - name: small-pod",
      "    stages: [code]",
      "    provider: runpod-pod",
      "    gpu: NVIDIA RTX A6000",
      "    model: qwen3-coder:30b",
    ].join("\n"),
  });
  platform.maintainers.add("alice");
  const issue = platform.openIssue("alice", "Add a limiter", "Limit requests.");
  const step = async (runId: string) => {
    const selected = new FakeRuntime({ inputs: { workdir }, runId });
    await select(fakeServices(platform, selected));
    return { selected, choice: JSON.parse(selected.outputs.inference ?? "") };
  };
  const applied = async (runId: string, inputs: Record<string, string>) => {
    const runtime = new FakeRuntime({
      inputs: {
        workdir,
        "key-job-result": "success",
        "key-status": "opened",
        "agent-job-result": "success",
        ...inputs,
      },
      runId,
    });
    await apply(fakeServices(platform, runtime));
  };
  const spent = () => record(platform, issue)?.spent ?? 0;

  // Planning on OpenRouter, with the planner's model.
  let { selected, choice } = await step("1");
  assert.equal(selected.outputs.model, "c/d");
  assert.ok(selected.logged("info").includes("Profile `planner` applies to this run."));
  assert.deepEqual(choice, {
    provider: "openrouter",
    profile: "planner",
    accounts: ["openrouter", "runpod"],
    recorded: { spent: 0 },
    pool: { id: "o", members: ["o"] },
    concurrency: { key: choice.concurrency.key, instances: 1, tasks: 1 },
  });
  const { planPath } = readTask(selected);
  agentResult({ [planPath]: "# Plan\n" }, { summary: "Adds a limiter.", decisions: [] });
  await applied("1", {
    "task-spent": "0",
    "run-cost": "0.25",
    "task-total": "0.25",
    "task-costs": '{"1":0.25}',
  });

  // Routing has no profile: the top-level settings.
  ({ selected, choice } = await step("2"));
  assert.equal(selected.outputs.model, "a/b");
  assert.equal(choice.profile, undefined);
  routeResult(["code", "review"]);
  await applied("2", {
    "task-spent": "0.25",
    "run-cost": "0.125",
    "task-total": "0.375",
    "task-costs": '{"1":0.25,"2":0.125}',
  });
  assert.equal(spent(), 0.375);

  // Coding on a pod: the ledger adds its spend to OpenRouter's runs.
  ({ selected, choice } = await step("3"));
  assert.deepEqual(
    [choice.provider, choice.profile, choice.model, choice.recorded],
    ["runpod-pod", "small-pod", "qwen3-coder:30b", { spent: 0.375 }],
  );
  agentResult(
    { "src/limit.ts": "export const limit = 10;\n" },
    { status: "done", summary: "Added the limiter.", commitMessage: "Add a limiter" },
  );
  await applied("3", {
    "task-spent": "0.375",
    "run-cost": "0.5",
    pod: "pod1",
    "task-total": "0.875",
    "task-costs": '{"1":0.25,"2":0.125,"3":0.5}',
  });
  assert.equal(spent(), 0.875);

  // Review on OpenRouter again: the ledger counts every provider's runs.
  ({ selected, choice } = await step("4"));
  assert.equal(choice.provider, "openrouter");
  assert.deepEqual(choice.recorded, { spent: 0.875 });
  agentResult({}, { status: "done", summary: "Looks right." });
  await applied("4", {
    "task-spent": "0.875",
    "run-cost": "0.0625",
    "task-total": "0.9375",
    "task-costs": '{"1":0.25,"2":0.125,"3":0.5,"4":0.0625}',
  });
  assert.equal(spent(), 0.9375, "0.4375 on OpenRouter and 0.5 on the pod");
  const rows = record(platform, issue)?.spending?.rows ?? [];
  assert.deepEqual(
    rows.map((row) => [row.stage, row.model, row.provider, row.cost]),
    [
      ["plan", "c/d", "openrouter", 0.25],
      ["route", "a/b", "openrouter", 0.125],
      ["code", "qwen3-coder:30b", "runpod-pod", 0.5],
      ["review", "a/b", "openrouter", 0.0625],
    ],
  );
  const shown = platform.botComments(issue).find((body) => body.includes("codeman:status")) ?? "";
  assert.match(shown, /\| `qwen3-coder:30b` \| Runpod \(pod\) \|/);
  assert.match(shown, /\| `c\/d` \| OpenRouter \|/);
});

test("a run whose provider's secret is missing blocks the task, and says which", async () => {
  const platform = new FakePlatform({ ".codeman/settings.yml": "model: a/b\n" });
  platform.maintainers.add("alice");
  const issue = platform.openIssue("alice", "Add a limiter", "Limit requests.");
  await selectStep(platform);
  const runtime = new FakeRuntime({
    inputs: {
      workdir,
      "key-job-result": "success",
      "key-status": "missing-credentials",
      "key-reason":
        "The inference settings name a provider whose secret the workflow does not pass: `CODEMAN_RUNPOD_API_KEY`.",
      "agent-job-result": "skipped",
    },
  });
  await apply(fakeServices(platform, runtime));
  assert.deepEqual(stateLabels(platform, issue), ["codeman:blocked"]);
  const run = platform.botComments(issue).at(-1) ?? "";
  assert.match(run, /does not pass the secret of a provider/);
  assert.match(run, /`CODEMAN_RUNPOD_API_KEY`/);
});

test("profiles: select reads the kinds of its stage's profiles only, and a generator never takes the agent's seat", async () => {
  const settings = (painter: string) =>
    [
      "model: a/b",
      "profiles:",
      "  - name: painter",
      "    stages: [plan]",
      "    provider: runpod-pod",
      '    gpu: "NVIDIA RTX A6000"',
      `    model: ${painter}`,
      "  - name: planner",
      "    stages: [plan]",
      "    model: c/d",
      "  - name: coder",
      "    stages: [code]",
      "    model: e/f",
    ].join("\n");
  const platform = new FakePlatform({ ".codeman/settings.yml": settings("org/painter") });
  platform.maintainers.add("alice");
  platform.openIssue("alice", "Add a limiter", "Limit requests.");
  const kinds = new FakeKindSources({ generators: { "org/painter": "image" } });
  const runtime = new FakeRuntime({ inputs: { workdir } });
  const services = fakeServices(platform, runtime);
  await select({ ...services, kindSources: () => kinds });
  // The painter is listed first, but its model makes images: the planner serves the agent.
  assert.equal(runtime.outputs.model, "c/d");
  assert.equal(JSON.parse(runtime.outputs.inference ?? "").profile, "planner");
  // The painter's and the planner's models, once each: not the code stage's profile, nor the top
  // level's model.
  assert.deepEqual(kinds.reads, ["org/painter", "c/d"]);

  // A model no source knows stops the run, naming its profile.
  const unknown = new FakePlatform({ ".codeman/settings.yml": settings("org/mystery") });
  unknown.maintainers.add("alice");
  unknown.openIssue("alice", "Add a cache", "Cache.");
  const stopped = new FakeRuntime({ inputs: { workdir } });
  await assert.rejects(
    select({
      ...fakeServices(unknown, stopped),
      kindSources: () => new FakeKindSources({ unknown: ["org/mystery"] }),
    }),
    /^Error: Profile `painter`: Codeman cannot infer the kind of `org\/mystery` .*: set its profile's `kind`/,
  );
});

test("profiles: a task's model is for the top level's provider, and is reported where it does not fit", async () => {
  const platform = new FakePlatform({
    ".codeman/settings.yml": [
      "model: a/b",
      "profiles:",
      "  - name: small-pod",
      "    stages: [plan]",
      "    provider: runpod-pod",
      '    gpu: "NVIDIA RTX A6000"',
      "    model: qwen3-coder:30b",
    ].join("\n"),
  });
  platform.maintainers.add("alice");
  platform.openIssue(
    "alice",
    "Add a limiter",
    "Limit requests.\n\n/codeman set model deepseek/deepseek-v4.1-flash\n/codeman set gpu NVIDIA RTX A5000",
  );
  // The profile is on another provider: it keeps its own model, and takes the task's GPU.
  const planned = await selectStep(platform);
  assert.equal(planned.outputs.model, "qwen3-coder:30b");
  const choice = JSON.parse(planned.outputs.inference ?? "");
  assert.deepEqual([choice.profile, choice.gpu], ["small-pod", "NVIDIA RTX A5000"]);
  assert.deepEqual(readTask(planned).problems, []);

  // Without the profile, the task's model does not fit OpenRouter: the run goes on without it.
  const other = new FakePlatform({ ".codeman/settings.yml": "model: a/b\n" });
  other.maintainers.add("alice");
  other.openIssue("alice", "Add a cache", "Cache.\n\n/codeman set model qwen3-coder:480b");
  const fallback = await selectStep(other);
  assert.equal(fallback.outputs.model, "a/b");
  assert.deepEqual(
    readTask(fallback).problems.map((error) => error.problem.kind),
    ["settings-rejected"],
  );

  // A profile on another provider without its own model stops the run in `select`, before any
  // key job, even when the task sets a model.
  const unset = new FakePlatform({
    ".codeman/settings.yml": [
      "model: a/b",
      "profiles:",
      "  - name: small-pod",
      "    stages: [code]",
      "    provider: runpod-pod",
      '    gpu: "NVIDIA RTX A6000"',
    ].join("\n"),
  });
  unset.maintainers.add("alice");
  unset.openIssue("alice", "Add a queue", "Queue.\n\n/codeman set model qwen3-coder:30b");
  const stopped = new FakeRuntime({ inputs: { workdir } });
  await assert.rejects(select(fakeServices(unset, stopped)), {
    message:
      "Profile `small-pod` names `runpod-pod`, but inherits `openrouter` from the top level, so it must set its own `model`, one for `runpod-pod`.",
  });
  assert.equal(stopped.outputs.action, undefined);
});

/** Runs one task's apply job, as a leg of the run's matrix does: with its `task` input. */
async function applyLeg(
  platform: FakePlatform,
  task: string,
  inputs: Record<string, string>,
): Promise<FakeRuntime> {
  const runtime = new FakeRuntime({ inputs: { workdir, task, ...inputs } });
  await apply(fakeServices(platform, runtime));
  return runtime;
}

const opened = { "key-job-result": "success", "key-status": "opened" };

test("parallel tasks: one run plans two, each in its own jobs, and one that fails leaves the other", async () => {
  const platform = new FakePlatform({
    ".codeman/settings.yml": [
      "model: a/b",
      "task-budget: 3",
      "profiles:",
      "  - name: crowded",
      "    tasks: 2",
      "    model: c/d",
    ].join("\n"),
  });
  platform.maintainers.add("alice");
  const first = platform.openIssue("alice", "Add rate limiting", "Limit requests.");
  const second = platform.openIssue("alice", "Add a cache", "Cache responses.");
  const third = platform.openIssue("alice", "Add logging", "Log requests.");

  const selected = await selectStep(platform);
  const tasks = JSON.parse(selected.outputs.tasks ?? "") as Record<string, string>[];
  assert.deepEqual(
    tasks.map((task) => [task.number, task.action, task["needs-agent"], task.stage]),
    [
      ["1", "plan", "true", "plan"],
      ["2", "plan", "true", "plan"],
    ],
  );
  assert.ok(
    selected
      .logged("info")
      .includes("Picked 2 task(s), of up to 2: #1 (plan), #2 (plan); 2 run an agent."),
  );
  // The first task's outputs, one each, for workflow files from before parallel tasks.
  assert.deepEqual(
    [selected.outputs.number, selected.outputs.action, selected.outputs.inference],
    ["1", "plan", tasks[0]?.inference],
  );
  // Two agents at once: the profile for two tasks applies to both. The ledger keeps them within
  // the month together.
  const [one, two] = tasks.map((task) => JSON.parse(task.inference ?? ""));
  assert.deepEqual([one.profile, two.profile], ["crowded", "crowded"]);
  assert.deepEqual(stateLabels(platform, first), ["codeman:planning"]);
  assert.deepEqual(stateLabels(platform, second), ["codeman:planning"]);
  assert.deepEqual(stateLabels(platform, third), [], "the third waits for the next run");

  // Each leg reads its own task's context.
  const context = (task: string) => readTask(new FakeRuntime({ inputs: { workdir, task } }));
  assert.deepEqual(
    [context("1").number, context("2").number, context("2").model],
    [first, second, "c/d"],
  );
  assert.equal(readTask(selected).number, first, "task.json is the first task's");
  assert.throws(() => context("3"), /ENOENT/);
  assert.throws(() => context("../task"), /issue number/);

  // The first task's agent fails; the second plans. Each apply writes only its own task.
  const failed = await applyLeg(platform, "1", { ...opened, "agent-job-result": "failure" });
  agentResult({ [context("2").planPath]: "# Plan\n" }, { summary: "Caches.", decisions: [] });
  const planned = await applyLeg(platform, "2", { ...opened, "agent-job-result": "success" });
  assert.deepEqual(stateLabels(platform, first), ["codeman:blocked"]);
  assert.deepEqual(stateLabels(platform, second), ["codeman:ready"]);
  assert.equal(platform.file(context("2").branch, context("2").planPath), "# Plan\n");
  assert.equal(platform.file(context("1").branch, context("1").planPath), undefined);
  assert.ok(!platform.botComments(first).some((body) => body.includes("Caches.")));

  // Both moved, the failed one too, as a single task's run does: each task's next-run starts
  // another.
  assert.deepEqual([failed.outputs.chain, planned.outputs.chain], ["true", "true"]);

  // The next run picks the third task, and the second goes on to routing.
  const next = await selectStep(platform);
  assert.deepEqual(
    (JSON.parse(next.outputs.tasks ?? "") as Record<string, string>[]).map((task) => [
      task.number,
      task.action,
    ]),
    [
      ["3", "plan"],
      ["2", "route"],
    ],
  );
});

test("claims: two selects of one repository at once pick each task once", async () => {
  const store = new MemoryStore();
  const platform = new FakePlatform({
    ".codeman/settings.yml": "model: a/b\nprofiles:\n  - name: two\n    max-tasks: 2\n",
  });
  platform.maintainers.add("alice");
  platform.openIssue("alice", "Add rate limiting", "Limit requests.");
  platform.openIssue("alice", "Add a cache", "Cache responses.");
  const runs = ["10", "11"].map((runId) => new FakeRuntime({ inputs: { workdir }, runId }));
  await Promise.all(
    runs.map((runtime) =>
      select(fakeServices(platform, runtime, undefined, undefined, undefined, store)),
    ),
  );
  const picked = runs.flatMap((runtime) => pickedTasks(runtime).map(([task]) => task));
  assert.deepEqual(picked.sort(), ["1", "2"], "each task once");
  const idle = runs.find((runtime) => runtime.outputs.action === "none");
  assert.ok(idle, "the other select picked nothing");
  assert.ok(
    idle
      .logged("info")
      .some((line) => /^#1 is claimed by run 1[01] until \S+Z: left to it\.$/.test(line)),
  );
});

test("claims: a select that fails after claiming ends its claims", async () => {
  const store = new MemoryStore();
  const platform = new (class extends FakePlatform {
    override async setState(): Promise<void> {
      throw new Error("GitHub is down.");
    }
  })({ ".codeman/settings.yml": "model: a/b\n" });
  platform.maintainers.add("alice");
  platform.openIssue("alice", "Add rate limiting", "Limit requests.");
  const runtime = new FakeRuntime({ inputs: { workdir }, runId: "10" });
  await assert.rejects(
    select(fakeServices(platform, runtime, undefined, undefined, undefined, store)),
    /GitHub is down/,
  );
  assert.ok(runtime.logged("info").includes("Ended this run's claim on #1."));
  assert.deepEqual(await claimsOf(store, "o/r", new Date()), []);
});

test("claims: a command for a claimed task waits for its run, whose jobs start the next for it", async () => {
  const store = new MemoryStore();
  const platform = new FakePlatform({ ".codeman/settings.yml": "model: a/b\n" });
  platform.maintainers.add("alice");
  const issue = platform.openIssue("alice", "Add rate limiting", "Limit requests.");
  const first = new FakeRuntime({ inputs: { workdir }, runId: "10" });
  await select(fakeServices(platform, first, undefined, undefined, undefined, store));
  assert.deepEqual(pickedTasks(first), [["1", "plan", ""]]);
  agentResult(
    { [readTask(first).planPath]: "# Plan\n" },
    {
      summary: "Adds a limiter.",
      decisions: [
        {
          id: 1,
          title: "Storage",
          question: "Where do counters live?",
          options: [
            { key: "a", label: "Memory" },
            { key: "b", label: "Redis" },
          ],
          recommendation: "a",
        },
      ],
    },
  );
  await applyLeg(platform, "1", { ...opened, "agent-job-result": "success" });
  // The answer comes before the run's release-pod job ends its claim: the comment's run leaves
  // the task to it.
  platform.say(issue, "alice", "/codeman decide 1 b");
  const comment = new FakeRuntime({ inputs: { workdir }, runId: "11" });
  await select(fakeServices(platform, comment, undefined, undefined, undefined, store));
  assert.equal(comment.outputs.action, "none");
  assert.ok(
    comment
      .logged("info")
      .some((line) =>
        /^#1 is claimed by run 10 until \S+Z: left to it; that run starts the next once it ends, for its new commands\.$/.test(
          line,
        ),
      ),
  );
  const released = new FakeRuntime({ inputs: { task: "1" }, runId: "10" });
  await release(fakeServices(platform, released, undefined, undefined, undefined, store));
  assert.equal(released.outputs.wanted, "true", "its next-run starts the run that records it");
  const next = new FakeRuntime({ inputs: { workdir }, runId: "12" });
  await select(fakeServices(platform, next, undefined, undefined, undefined, store));
  // The answer leaves no decision pending: after `settle`, the task goes on at its route node.
  assert.deepEqual(pickedTasks(next), [
    ["1", "record", ""],
    ["1", "route", ""],
  ]);
});

test("parallel tasks: a task's next-run starts another run only when the task moved", async () => {
  const platform = new FakePlatform({
    ".codeman/settings.yml": "model: a/b\nprofiles:\n  - name: three\n    max-tasks: 3\n",
  });
  platform.maintainers.add("alice");
  const asked = platform.openIssue("alice", "Add rate limiting", "Limit requests.");
  const selected = await selectStep(platform);
  assert.equal(JSON.parse(selected.outputs.tasks ?? "").length, 1, "one task to pick");
  agentResult(
    { [readTask(selected).planPath]: "# Plan\n" },
    {
      summary: "Adds a limiter.",
      decisions: [
        {
          id: 1,
          title: "Storage",
          question: "Where do counters live?",
          options: [
            { key: "a", label: "Memory" },
            { key: "b", label: "Redis" },
          ],
          recommendation: "a",
        },
      ],
    },
  );
  await applyLeg(platform, "1", { ...opened, "agent-job-result": "success" });
  assert.deepEqual(stateLabels(platform, asked), ["codeman:awaiting-decision"]);

  // An answer to record, which runs no agent, and a new task, which the month refuses.
  platform.say(asked, "alice", "/codeman decide 1 b");
  const refused = platform.openIssue("alice", "Add a cache", "Cache responses.");
  const run = await selectStep(platform);
  const tasks = allPicked(run);
  assert.deepEqual(
    tasks.map((task) => [task.number, task.action, task["needs-agent"]]),
    [
      ["1", "record", "false"],
      // Its route node, which its start admits after settle.
      ["1", "route", "false"],
      ["2", "plan", "true"],
    ],
  );
  const recorded = await applyLeg(platform, "1", {
    "key-job-result": "skipped",
    "agent-job-result": "skipped",
  });
  const monthly = await applyLeg(platform, "2", {
    "key-job-result": "success",
    "key-status": "over-budget",
    "key-reason": "The monthly budget is reached.",
    "agent-job-result": "skipped",
  });
  assert.deepEqual(stateLabels(platform, asked), ["codeman:ready"]);
  assert.deepEqual(stateLabels(platform, refused), [], "back to where it was");
  const panel = platform.botComments(refused).find((body) => body.includes("codeman:status"));
  assert.match(panel ?? "", /The monthly budget is reached/);
  assert.deepEqual(
    [recorded.outputs.chain, monthly.outputs.chain],
    ["true", "false"],
    "the answers moved a task",
  );

  // A run whose only task the month refuses moved nothing, so no other run.
  const alone = new FakePlatform({
    ".codeman/settings.yml": "model: a/b\nprofiles:\n  - name: two\n    max-tasks: 2\n",
  });
  alone.maintainers.add("alice");
  alone.openIssue("alice", "Add a cache", "Cache responses.");
  await selectStep(alone);
  const over = await applyLeg(alone, "1", {
    "key-job-result": "success",
    "key-status": "over-budget",
    "agent-job-result": "skipped",
  });
  assert.equal(over.outputs.chain, "false");

  // The organization's month refuses a run the same way, and says so.
  const organization = new FakePlatform({
    ".codeman/settings.yml": "model: a/b\n",
  });
  organization.maintainers.add("alice");
  const limited = organization.openIssue("alice", "Add a cache", "Cache responses.");
  await select(
    fakeServices(
      organization,
      new FakeRuntime({ inputs: { workdir, settings: "organization-monthly-budget: 30" } }),
    ),
  );
  const shared = await applyLeg(organization, "1", {
    "key-job-result": "success",
    "key-status": "over-organization-budget",
    "organization-month-spent": "29.5",
    "agent-job-result": "skipped",
  });
  assert.equal(shared.outputs.chain, "false");
  assert.deepEqual(stateLabels(organization, limited), [], "back to where it was");
  const status = organization.botComments(limited).find((body) => body.includes("codeman:status"));
  assert.match(
    status ?? "",
    /The organization's monthly budget is reached: US\$ 29\.50 used of US\$ 30\.00, and this run may use up to US\$ 2\.00\. Codeman will try again in a later run\./,
  );
});

test("a routing run the budget refuses updates the panel only", async () => {
  const platform = new FakePlatform({ ".codeman/settings.yml": "model: a/b\n" });
  const { issue } = await plannedTask(platform);
  const runComments = () => platform.botComments(issue).filter(isRunComment).length;
  const planned = runComments();
  const panel = () => platform.botComments(issue).find((body) => body.includes("codeman:status"));

  const refusals: [string, Record<string, string>, RegExp][] = [
    ["", { "key-status": "over-budget" }, /The monthly budget is reached/],
    [
      "organization-monthly-budget: 30",
      { "key-status": "over-organization-budget", "organization-month-spent": "29.5" },
      /The organization's monthly budget is reached/,
    ],
  ];
  for (const [settings, status, message] of refusals) {
    const selected = new FakeRuntime({ inputs: { workdir, settings } });
    await select(fakeServices(platform, selected));
    assert.equal(selected.outputs.action, "route");
    const refused = await applyLeg(platform, "1", {
      "key-job-result": "success",
      ...status,
      "agent-job-result": "skipped",
    });
    assert.deepEqual(stateLabels(platform, issue), ["codeman:ready"]);
    assert.equal(refused.outputs.chain, "false");
    assert.match(panel() ?? "", message);
    assert.equal(runComments(), planned, "no run comment for a run that moved nothing");
  }

  // Once the month has room, the routing run moves the task and reports it.
  await routeStep(platform, ["code", "review"]);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:coding"]);
  assert.equal(runComments(), planned + 1);
});

/** Writes `.codeman/settings.yml` on the default branch, as a maintainer's commit does. */
async function writeSettings(platform: FakePlatform, text: string): Promise<void> {
  const main = await platform.branchSha("main");
  assert.ok(main);
  await platform.commit({
    branch: "main",
    baseSha: main,
    createBranch: false,
    changes: [{ path: ".codeman/settings.yml", content: Buffer.from(text) }],
    message: "Change Codeman's settings",
  });
}

/** Tasks ready to route, whose plans have no decisions. */
function readyTasks(platform: FakePlatform, count: number): number[] {
  platform.maintainers.add("alice");
  return Array.from({ length: count }, (_, index) =>
    platform.openIssue("alice", `Task ${index + 1}`, "Do it.", ["codeman", "codeman:ready"]),
  );
}

/**
 * Every task a run picked: those it settles, recording answers or accepting workflows, then
 * those a node of the pipeline works on.
 */
function allPicked(runtime: FakeRuntime): Record<string, string>[] {
  return [
    ...(JSON.parse(runtime.outputs.settle ?? "[]") as Record<string, string>[]),
    ...(JSON.parse(runtime.outputs.tasks ?? "[]") as Record<string, string>[]),
  ];
}

/** Each picked task's number, action and profile. */
function pickedTasks(runtime: FakeRuntime): [string, string, string][] {
  return allPicked(runtime).map((task) => [
    task.number ?? "",
    task.action ?? "",
    JSON.parse(task.inference ?? "{}").profile ?? "",
  ]);
}

/** Each picked task's `parallel`, the most tasks its profile serves at once. */
function parallels(runtime: FakeRuntime): (number | undefined)[] {
  const tasks = JSON.parse(runtime.outputs.tasks ?? "[]") as Record<string, string>[];
  return tasks.map((task) => JSON.parse(task.inference ?? "{}").parallel);
}

const withoutMig = () => exampleSettings().replace(/ {2}- name: mig\n[\s\S]*$/, "");

test("profiles pick the tasks: 4 on the full GPU, up to 3 on the MIG partition", async () => {
  const four = new FakePlatform({ ".codeman/settings.yml": exampleSettings() });
  readyTasks(four, 5);
  let selected = await selectStep(four);
  assert.deepEqual(pickedTasks(selected), [
    ["1", "route", "parallel-tasks"],
    ["2", "route", "parallel-tasks"],
    ["3", "route", "parallel-tasks"],
    ["4", "route", "parallel-tasks"],
  ]);
  const gpu = JSON.parse(selected.outputs.inference ?? "").gpu;
  assert.equal(gpu, "NVIDIA RTX PRO 6000 Blackwell Server Edition");
  // Its pods serve 4 requests at once, unless its `ollama` settings say otherwise.
  assert.deepEqual(parallels(selected), [4, 4, 4, 4]);
  assert.ok(
    selected
      .logged("info")
      .includes(
        "Picked 4 task(s), of up to 4: #1 (route), #2 (route), #3 (route), #4 (route); 4 run an agent.",
      ),
  );
  // The fifth is left for the next run, with no message.
  assert.deepEqual(four.botComments(5), []);

  const three = new FakePlatform({ ".codeman/settings.yml": exampleSettings() });
  readyTasks(three, 3);
  selected = await selectStep(three);
  assert.deepEqual(
    pickedTasks(selected).map(([, , profile]) => profile),
    ["mig", "mig", "mig"],
  );
  assert.deepEqual(parallels(selected), [3, 3, 3], "up to 3 on the MIG partition");

  // A count is a batch's: a planning task is a batch of its own on OpenRouter, and the three
  // others a batch of 3 on the MIG partition (decision 12 of the plan for GPU batches).
  const mixed = new FakePlatform({ ".codeman/settings.yml": exampleSettings() });
  readyTasks(mixed, 3);
  mixed.openIssue("alice", "A new task", "Plan it.");
  selected = await selectStep(mixed);
  assert.deepEqual(pickedTasks(selected), [
    ["4", "plan", "planner"],
    ["1", "route", "mig"],
    ["2", "route", "mig"],
    ["3", "route", "mig"],
  ]);
});

test("profiles pick the tasks: tasks served only with more than are ready wait, and say so once", async () => {
  const platform = new FakePlatform({ ".codeman/settings.yml": withoutMig() });
  const tasks = readyTasks(platform, 3);
  const first = new FakeRuntime({ inputs: { workdir }, runId: "1" });
  await select(fakeServices(platform, first));
  assert.equal(first.outputs.action, "none", "no task job, and no next run");
  for (const task of tasks) {
    assert.deepEqual(stateLabels(platform, task), ["codeman:ready"], "the labels stay");
    const [panel = ""] = platform.botComments(task);
    assert.match(
      panel,
      /Waiting for 4 tasks ready for profile `parallel-tasks`; 3 are, in 1 repository\. Codeman checks again at every run\./,
    );
    assert.match(panel, /Model: `qwen3-coder:30b`/);
  }
  assert.ok(
    first
      .logged("info")
      .includes(
        "#1 Task 1: waits for 4 tasks ready for profile `parallel-tasks`; 3 are, in 1 repository.",
      ),
  );
  // The next run finds them still waiting, and leaves the panels alone.
  const panels = tasks.map((task) => platform.botComments(task));
  const second = new FakeRuntime({ inputs: { workdir }, runId: "2" });
  await select(fakeServices(platform, second));
  assert.deepEqual(
    tasks.map((task) => platform.botComments(task)),
    panels,
  );
  // A fourth makes 4: they run together.
  readyTasks(platform, 1);
  const third = await selectStep(platform);
  assert.deepEqual(
    pickedTasks(third).map(([task, , profile]) => [task, profile]),
    [
      ["1", "parallel-tasks"],
      ["2", "parallel-tasks"],
      ["3", "parallel-tasks"],
      ["4", "parallel-tasks"],
    ],
  );
});

test("concurrency: a profile's busy instances hold its other tasks back, which say why", async () => {
  // One task per instance, two instances; another profile's count lets a run take 3 tasks.
  const settings = [
    "profiles:",
    "  - name: single",
    "    stages: [route]",
    "    max-tasks: 1",
    "    model: c/d",
    "    concurrency: 2",
    "  - name: wide",
    "    stages: [plan]",
    "    tasks: 3",
    "    model: e/f",
  ].join("\n");
  const store = new MemoryStore();
  const platform = new FakePlatform({ ".codeman/settings.yml": settings });
  const tasks = readyTasks(platform, 3);
  const first = new FakeRuntime({ inputs: { workdir }, runId: "1" });
  await select(fakeServices(platform, first, undefined, undefined, undefined, store));
  assert.deepEqual(pickedTasks(first), [
    ["1", "route", "single"],
    ["2", "route", "single"],
  ]);
  const [, , third = 0] = tasks;
  assert.deepEqual(stateLabels(platform, third), ["codeman:ready"], "the labels stay");
  assert.match(
    platform.botComments(third)[0] ?? "",
    /Waiting for profile `single`: its 2 instances are busy, as many as its `concurrency` allows\. Codeman checks again at every run\./,
  );
  assert.ok(
    first
      .logged("info")
      .includes(
        "#3 Task 3: waits for a seat; the 2 instance(s) of profile `single` that its `concurrency` allows are busy.",
      ),
  );
  // Each picked run carries its key to the ledger, which open-key counts.
  const picked = await store.query("organizations/o/runs");
  const keys = new Set(picked.map((document) => document.fields.key));
  assert.equal(keys.size, 1);

  // While both runs are open, another repository of the organization starts none of its own.
  const later = new Date(Date.now() + 3_600_000);
  await store.write(
    picked.map((document) => ({
      op: "set" as const,
      path: document.path,
      fields: { status: "open", reservedAt: new Date(), expiresAt: later, limit: 1 },
      merge: true,
    })),
  );
  const other = new FakePlatform({ ".codeman/settings.yml": settings }, { owner: "o", name: "s" });
  readyTasks(other, 1);
  const busy = new FakeRuntime({
    inputs: { workdir },
    runId: "2",
    repository: { owner: "o", name: "s" },
  });
  await select(fakeServices(other, busy, undefined, undefined, undefined, store));
  assert.equal(busy.outputs.action, "none");
});

test("fallback: a busy profile's tasks go to the next one that holds, in the list's order", async () => {
  const settings = [
    "profiles:",
    "  - name: cheap",
    "    stages: [route]",
    "    max-tasks: 1",
    "    model: c/d",
    "  - name: dear",
    "    stages: [route]",
    "    max-tasks: 1",
    "    model: e/f",
    "  - name: wide",
    "    stages: [plan]",
    "    tasks: 3",
    "    model: g/h",
  ].join("\n");
  const platform = new FakePlatform({ ".codeman/settings.yml": settings });
  const tasks = readyTasks(platform, 3);
  const first = new FakeRuntime({ inputs: { workdir }, runId: "1" });
  await select(fakeServices(platform, first, undefined, undefined, undefined, new MemoryStore()));
  // Each has one instance: the first task takes `cheap`, the next falls back to `dear`.
  assert.deepEqual(pickedTasks(first), [
    ["1", "route", "cheap"],
    ["2", "route", "dear"],
  ]);
  assert.ok(
    first
      .logged("info")
      .includes(
        "o/r#2 skipped profile `cheap` at 1 task(s): its 1 instance(s) are busy (`concurrency`).",
      ),
    "the log says why the fallback served it",
  );
  const context = readTask(new FakeRuntime({ inputs: { workdir, task: "2" } }));
  assert.deepEqual([context.profile, context.model], ["dear", "e/f"], "the fallback's own");
  const [, , third = 0] = tasks;
  assert.match(
    platform.botComments(third)[0] ?? "",
    /Waiting for profile `cheap`: its one instance is busy, as many as its `concurrency` allows\. The other settings that could serve it cannot now either\. Codeman checks again at every run\./,
  );
});

test("fallback: a pod profile without room is set aside, and the next run serves the task with the next", async () => {
  const settings = [
    "profiles:",
    "  - name: salad",
    "    stages: [route]",
    "    provider: runpod-pod",
    '    gpu: "GPU A"',
    "    model: qwen3-coder:30b",
    "  - name: router",
    "    stages: [route]",
    "    model: c/d",
  ].join("\n");
  const store = new MemoryStore();
  const platform = new FakePlatform({ ".codeman/settings.yml": settings });
  const [issue = 0] = readyTasks(platform, 1);
  const first = new FakeRuntime({ inputs: { workdir }, runId: "1" });
  await select(fakeServices(platform, first, undefined, undefined, undefined, store));
  assert.deepEqual(pickedTasks(first), [["1", "route", "salad"]]);
  const key = JSON.parse(first.outputs.inference ?? "{}").concurrency?.key;

  // open-key found no room: it ended the pod's document so, and refused the run.
  await store.write([
    {
      op: "set",
      path: "pools/o/pods/n1",
      fields: {
        status: "ended",
        live: false,
        key,
        endedAt: new Date(),
        reason: "unavailable: No GPU A has room.",
      },
    },
  ]);
  const refused = await applyLeg(platform, "1", {
    "key-job-result": "success",
    "key-status": "profile-unavailable",
    "key-reason": "No GPU A has room.",
    "agent-job-result": "skipped",
  });
  assert.equal(refused.outputs.chain, "true", "the next run starts at once");
  // Its release-pod job ends the run's claim, so the next run may pick it.
  await endClaim(store, { repository: "o/r", number: issue, workflowRun: "1" });
  assert.deepEqual(stateLabels(platform, issue), ["codeman:ready"], "back to where it was");
  const panel = platform.botComments(issue).find((body) => body.includes("codeman:status"));
  assert.match(
    panel ?? "",
    /The provider of profile `salad` has no room for a pod now, so Codeman sets it aside for 15 minutes: the next settings that can serve the task do, or it waits\./,
  );

  const second = new FakeRuntime({ inputs: { workdir }, runId: "2" });
  await select(fakeServices(platform, second, undefined, undefined, undefined, store));
  assert.deepEqual(pickedTasks(second), [["1", "route", "router"]]);
  assert.ok(
    second
      .logged("info")
      .some((line) =>
        /^o\/r#1 skipped profile `salad` at 1 task\(s\): its provider had no room for a pod, and is set aside until \S+Z\.$/.test(
          line,
        ),
      ),
    "the log says why the next profile served it",
  );

  // With no fallback, the task waits, and says until when.
  await endClaim(store, { repository: "o/r", number: issue, workflowRun: "2" });
  const alone = new FakePlatform({
    ".codeman/settings.yml": settings.replace(/ {2}- name: router\n.*\n.*\n?/, ""),
  });
  const [lone = 0] = readyTasks(alone, 1);
  const third = new FakeRuntime({ inputs: { workdir }, runId: "3" });
  await select(fakeServices(alone, third, undefined, undefined, undefined, store));
  assert.equal(third.outputs.action, "none");
  assert.match(
    alone.botComments(lone)[0] ?? "",
    /Waiting for profile `salad`: its provider had no room for a pod, so Codeman tries it again from .+ UTC\. Codeman checks again at every run\./,
  );
});

test("fallback: the log gives each skipped profile's reason, with its figures", () => {
  const lines = skippedLines({
    size: 1,
    key: "k",
    profile: "last",
    pod: true,
    tasks: [{ repository: "o/r", number: 4 }],
    skipped: [
      { profile: "busy", tasks: 1, reason: "busy", instances: 1, free: 0 },
      { profile: "few", tasks: 2, reason: "busy", instances: 1, free: 1 },
      { profile: "aside", tasks: 1, reason: "unavailable", until: new Date("2026-11-26T19:40Z") },
      { profile: "pair", tasks: 3, reason: "ready", ready: 1 },
      { profile: "wide", tasks: 2, reason: "places", places: 1 },
      { tasks: 2, reason: "limit", repository: "o/s", left: 0 },
    ],
  });
  assert.deepEqual(lines, [
    "o/r#4 skipped profile `busy` at 1 task(s): its 1 instance(s) are busy (`concurrency`).",
    "o/r#4 skipped profile `few` at 2 task(s): its 1 instance(s) have 1 free seat(s), short of 2 (`concurrency`).",
    "o/r#4 skipped profile `aside` at 1 task(s): its provider had no room for a pod, and is set aside until 2026-11-26T19:40:00.000Z.",
    "o/r#4 skipped profile `pair` at 3 task(s): 1 is ready.",
    "o/r#4 skipped profile `wide` at 2 task(s): this run has 1 place(s) left (`max-tasks`).",
    "o/r#4 skipped the top-level settings at 2 task(s): o/s may take 0 more task(s) in batches now.",
  ]);
});

test("warm pods: a later profile's live pod with a free seat comes before a new pod of an earlier one", async () => {
  const settings = [
    "profiles:",
    "  - name: cold",
    "    stages: [route]",
    "    provider: runpod-pod",
    '    gpu: "GPU A"',
    "    model: qwen3-coder:30b",
    "  - name: warm",
    "    stages: [route]",
    "    max-tasks: 2",
    "    provider: runpod-pod",
    '    gpu: "GPU B"',
    "    model: qwen3-coder:30b",
  ].join("\n");
  const layer = parseSettings(settings);
  assert.ok(layer.ok);
  const counts = servedCounts([{}, {}, layer.value, {}], "route");
  assert.ok(counts.ok);
  const warmKey = counts.value.find((count) => count.profile === "warm")?.key;
  // warm's pod serves another task's run, and has one free seat.
  const pod = (until: Date) => ({
    op: "set" as const,
    path: "pools/o/pods/n-warm",
    fields: {
      status: "serving",
      live: true,
      pod: "p-warm",
      key: warmKey ?? "",
      capacity: 2,
      createdAt: new Date(Date.now() - 600_000),
      leases: [{ holder: "o/s#9", run: "5", kind: "run", until }],
      seats: ["o/s#9"],
    },
  });
  const pick = async (store: MemoryStore, shared = "") => {
    const platform = new FakePlatform({ ".codeman/settings.yml": settings });
    readyTasks(platform, 1);
    const runtime = new FakeRuntime({ inputs: { workdir, settings: shared }, runId: "1" });
    await select(fakeServices(platform, runtime, undefined, undefined, undefined, store));
    return runtime;
  };

  const store = new MemoryStore();
  await store.write([pod(new Date(Date.now() + 3_600_000))]);
  const warm = await pick(store);
  assert.deepEqual(pickedTasks(warm), [["1", "route", "warm"]]);
  const logged = warm.logged("info");
  assert.ok(
    logged.includes(
      "o/r#1 skipped profile `cold` at 1 task(s): profile `warm` has a warm pod with a free seat, which comes before a new pod (`warm-pods`).",
    ),
    logged.join("\n"),
  );
  assert.ok(
    logged.includes(
      "o/r#1 chose the warm pod p-warm of profile `warm` rather than creating one for profile `cold`.",
    ),
  );

  // `warm-pods: in-order` keeps the profiles' order.
  const inOrder = new MemoryStore();
  await inOrder.write([pod(new Date(Date.now() + 3_600_000))]);
  const ordered = await pick(inOrder, "warm-pods: in-order");
  assert.deepEqual(pickedTasks(ordered), [["1", "route", "cold"]]);
  const choice = JSON.parse(JSON.parse(ordered.outputs.tasks ?? "[]")[0]?.inference ?? "{}");
  assert.equal(choice.warmPods, "in-order", "release-pod's hand-over follows it too");

  // A pod whose leases all expired has no seat to give: a sweep ends it.
  const expired = new MemoryStore();
  await expired.write([pod(new Date(Date.now() - 60_000))]);
  assert.deepEqual(pickedTasks(await pick(expired)), [["1", "route", "cold"]]);
});

test("profiles pick the tasks: a stage nothing serves blocks the task, which continue resumes", async () => {
  // A task never planned: no profile serves planning, and the top level has no model.
  const unplanned = new FakePlatform({
    ".codeman/settings.yml": exampleSettings().replace(/ {2}- name: planner\n.*\n.*\n/, ""),
  });
  unplanned.maintainers.add("alice");
  const fresh = unplanned.openIssue("alice", "Add a limiter", "Limit requests.");
  const stopped = await selectStep(unplanned);
  assert.equal(stopped.outputs.action, "none");
  assert.deepEqual(stateLabels(unplanned, fresh), ["codeman:blocked"]);
  const [panel = ""] = unplanned.botComments(fresh);
  assert.match(
    panel,
    /No settings apply to the plan stage: no profile serves it with any number of tasks, and the top-level settings have no `model`\./,
  );
  assert.match(panel, /Remove the `codeman:blocked` label to try again\./);
  assert.ok(!panel.includes("Model:"), "no model to show");
  assert.ok(
    stopped
      .logged("warning")
      .includes("#1 Add a limiter: no settings apply to the plan stage at any count; blocked."),
  );

  // A planned task, whose settings no longer serve routing.
  const platform = new FakePlatform({ ".codeman/settings.yml": "model: a/b\n" });
  const { issue } = await plannedTask(platform);
  await writeSettings(
    platform,
    "profiles:\n  - name: planner\n    stages: [plan]\n    model: a/b\n",
  );
  const asked = platform.say(issue, "alice", "/codeman continue");
  let selected = await selectStep(platform);
  assert.equal(selected.outputs.action, "none");
  assert.deepEqual(stateLabels(platform, issue), ["codeman:blocked"]);
  const blocked = platform.botComments(issue).find((body) => body.includes("codeman:status")) ?? "";
  assert.match(blocked, /No settings apply to the routing stage/);
  assert.match(blocked, /Comment `\/codeman continue <guidance>` to try again\./);
  assert.equal(record(platform, issue)?.processedCommentId, asked, "the continue is handled");
  // Nothing new: the task stays blocked, and no run starts.
  selected = await selectStep(platform);
  assert.equal(selected.outputs.action, "none");

  // The settings fixed, `continue` routes it.
  await writeSettings(platform, "model: a/b\n");
  platform.say(issue, "alice", "/codeman continue");
  selected = await selectStep(platform);
  assert.deepEqual([selected.outputs.action, selected.outputs.stage], ["route", "route"]);
  assert.deepEqual(readTask(selected).route, { trigger: "continue" });
});

test("profiles pick the tasks: runs without an agent need no model, and go first", async () => {
  const platform = new FakePlatform({ ".codeman/settings.yml": exampleSettings() });
  platform.maintainers.add("alice");
  const issue = platform.openIssue("alice", "Add a limiter", "Limit requests.");
  const planned = await selectStep(platform);
  assert.equal(planned.outputs.model, "deepseek/deepseek-v4.1-flash");
  agentResult(
    { [readTask(planned).planPath]: "# Plan\n" },
    {
      summary: "Adds a limiter.",
      decisions: [
        {
          id: 1,
          title: "Storage",
          question: "Where do counters live?",
          options: [
            { key: "a", label: "Memory" },
            { key: "b", label: "Redis" },
          ],
          recommendation: "a",
        },
      ],
    },
  );
  await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:awaiting-decision"]);
  // An answer to record, and three tasks ready: the answer takes one of the 4 places, and the
  // three others run on the MIG partition.
  platform.say(issue, "alice", "/codeman decide 1 b");
  readyTasks(platform, 3);
  const selected = await selectStep(platform);
  assert.deepEqual(pickedTasks(selected), [
    ["1", "record", ""],
    // After `settle`, its route node's start admits it, with a profile of its own.
    ["1", "route", ""],
    ["2", "route", "mig"],
    ["3", "route", "mig"],
    ["4", "route", "mig"],
  ]);
  assert.equal(readTask(new FakeRuntime({ inputs: { workdir, task: "1" } })).model, "");
  await applyLeg(platform, "1", { "key-job-result": "skipped", "agent-job-result": "skipped" });
  assert.deepEqual(stateLabels(platform, issue), ["codeman:ready"]);
  const run = platform.botComments(issue).at(-1) ?? "";
  assert.match(run, /### Codeman · Answers recorded/);
  assert.ok(!run.includes("Model:"), "a run without an agent and without a model shows none");
});

/** The default pipeline's files, with `change` applied to the pipeline. */
function pipelineWith(change: (text: string) => string): Record<string, string> {
  const files = pipelineFiles();
  const path = `${GITHUB_LIKE_DIR}codeman-task.yml`;
  return { ...files, [path]: change(files[path] ?? "") };
}
const GITHUB_LIKE_DIR = ".ci/workflows/";

/** A pipeline without route: answered decisions, fixes and review's changes go to code. */
const WITHOUT_ROUTE = (text: string) =>
  text
    .replace(
      /\n {2}# Chooses which[\s\S]*?\n {2}# Records the documentation/,
      "\n  # Records the documentation",
    )
    .replace(
      /\n {2}# Records the documentation[\s\S]*?\n {2}# Implements the plan/,
      "\n  # Implements the plan",
    )
    .replace("    needs: design\n", "    needs: plan\n")
    .replace("      stage: code\n", "      stage: code\n      entry: decisions fix changes\n");

test("a pipeline without a route sends answered decisions, and review's changes, to code", async () => {
  const platform = new FakePlatform({
    ...pipelineWith(WITHOUT_ROUTE),
    ".codeman/settings.yml": "model: a/b\n",
  });
  const { issue } = await plannedTask(platform);

  let runtime = await selectStep(platform);
  assert.deepEqual([runtime.outputs.action, runtime.outputs.stage], ["implement", "code"]);
  assert.deepEqual(readTask(runtime).leg, ["code", "test", "review"]);
  assert.equal(JSON.parse(runtime.outputs.tasks ?? "[]")[0]?.node, "code");
  assert.deepEqual(stateLabels(platform, issue), ["codeman:coding"]);
  agentResult(
    { "src/limit.ts": "export const limit = 10;\n" },
    { status: "done", summary: "Added the limiter.", commitMessage: "Add a limiter" },
  );
  await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:testing"]);

  runtime = await selectStep(platform);
  assert.deepEqual([runtime.outputs.action, runtime.outputs.stage], ["implement", "test"]);
  agentResult({}, { status: "done", summary: "Tested." });
  await applyStep(platform);
  runtime = await selectStep(platform);
  assert.deepEqual([runtime.outputs.action, runtime.outputs.stage], ["implement", "review"]);
  agentResult({}, { status: "changes", summary: "Report.", reason: "Name the unit." });
  await applyStep(platform);
  // Back to the node whose entry lists `changes`, with review's notes.
  assert.deepEqual(stateLabels(platform, issue), ["codeman:coding"]);
  assert.deepEqual(record(platform, issue)?.next, ["code", "test", "review"]);
  assert.equal(record(platform, issue)?.trigger, "changes");
  runtime = await selectStep(platform);
  assert.deepEqual([runtime.outputs.action, runtime.outputs.stage], ["implement", "code"]);
  assert.match(stagePrompt(readTask(runtime), 50, GITHUB), /## Notes from the review stage/);
  // Each node's recorded outputs, for its result when it is idle.
  const results = JSON.parse(runtime.outputs.tasks ?? "[]")[0]?.results ?? {};
  assert.deepEqual(JSON.parse(results.test ?? "{}"), { report: "Tested." });
});

test("select refuses a pipeline it cannot run, on the log and the task's panel", async () => {
  const platform = new FakePlatform({
    ...pipelineWith((text) =>
      text.replace(
        /stage\.yml(@\S+\n {4}permissions: \*permissions\n {4}with:\n {6}task: \S+ \S+ \S+\n {6}stage: test)/,
        "team.yml$1",
      ),
    ),
    ".codeman/settings.yml": "model: a/b\n",
  });
  platform.maintainers.add("alice");
  const issue = platform.openIssue("alice", "Add a limiter", "Limit requests.");
  const runtime = new FakeRuntime({ inputs: { workdir } });
  await assert.rejects(
    select(fakeServices(platform, runtime)),
    /cannot run this repository's pipeline: 1 problem/,
  );
  assert.match(
    runtime.logged("error").join("\n"),
    /\.ci\/workflows\/codeman-task\.yml, line \d+: `test` is a team: name it with `with\.team`, and its members with `with\.stages`/,
  );
  const panel = platform.botComments(issue).find((body) => isStatusComment(body)) ?? "";
  assert.match(panel, /Codeman cannot run this repository's pipeline/);
  assert.match(panel, /`test` is a team: name it with `with\.team`/);
  assert.deepEqual(stateLabels(platform, issue), [], "nothing started");
  // The panel is written once.
  await assert.rejects(select(fakeServices(platform, new FakeRuntime({ inputs: { workdir } }))));
  assert.equal(platform.botComments(issue).length, 1);
});

test("select checks the nodes' pin against the commit Codeman runs from, not the checkout", async () => {
  const platform = new FakePlatform({ ".codeman/settings.yml": "model: a/b\n" });
  platform.maintainers.add("alice");
  platform.openIssue("alice", "Add a limiter", "Limit requests.");
  const other = "0123456789abcdef0123456789abcdef01234567";
  const runtime = new FakeRuntime({ inputs: { workdir } });
  await assert.rejects(
    select({ ...fakeServices(platform, runtime), commit: other }),
    /cannot run this repository's pipeline: 1 problem/,
  );
  assert.match(
    runtime.logged("error").join("\n"),
    new RegExp(`the nodes pin Codeman at ${FAKE_CODEMAN_COMMIT}, but select runs ${other}`),
  );
  const same = new FakeRuntime({ inputs: { workdir } });
  await select({ ...fakeServices(platform, same), commit: FAKE_CODEMAN_COMMIT });
  const [task] = JSON.parse(same.outputs.tasks ?? "") as Record<string, string>[];
  assert.equal(task?.["codeman-commit"], FAKE_CODEMAN_COMMIT);
});

test("a pipeline in another repository is read at the commit codeman.yml pins", async () => {
  const sha = "0123456789abcdef0123456789abcdef01234567";
  const files = pipelineFiles();
  const caller = (files[`${GITHUB_LIKE_DIR}codeman.yml`] ?? "").replace(
    `uses: ./${GITHUB_LIKE_DIR}codeman-task.yml`,
    `uses: organization-a/repository-a/${GITHUB_LIKE_DIR}pipeline.yml@${sha}`,
  );
  const platform = new FakePlatform({
    [`${GITHUB_LIKE_DIR}codeman.yml`]: caller,
    ".codeman/settings.yml": "model: a/b\n",
  });
  platform.maintainers.add("alice");
  platform.openIssue("alice", "Add a limiter", "Limit requests.");
  await assert.rejects(selectStep(platform), /cannot run this repository's pipeline/);
  platform.publicFiles.set(
    `organization-a/repository-a@${sha}:${GITHUB_LIKE_DIR}pipeline.yml`,
    WITHOUT_ROUTE(files[`${GITHUB_LIKE_DIR}codeman-task.yml`] ?? ""),
  );
  const runtime = await selectStep(platform);
  assert.equal(runtime.outputs.action, "plan");
  assert.deepEqual(readTask(runtime).flow.entries.decisions, "code");
});

test("a record from before the pipeline waits for a replan, which starts a new one", async () => {
  const platform = new FakePlatform({ ".codeman/settings.yml": "model: a/b\n" });
  const { issue } = await plannedTask(platform);
  const panel = platform.comments.get(issue)?.find((comment) => isStatusComment(comment.body));
  const before = record(platform, issue);
  assert.ok(panel && before);
  const older = gzipSync(
    JSON.stringify({ version: 2, record: { ...before, stage: "code" } }),
  ).toString("base64url");
  panel.body = panel.body.replace(
    /<!-- codeman:status [A-Za-z0-9_-]* -->/,
    `<!-- codeman:status ${older} -->`,
  );
  await platform.setState(issue, [], "coding");

  let runtime = await selectStep(platform);
  assert.equal(runtime.outputs.action, "none");
  assert.match(
    runtime.logged("warning").join("\n"),
    /its record is from an older version of Codeman/,
  );
  assert.match(panel.body, /This task's record is from an older version of Codeman/);
  assert.ok(panel.body.includes(older), "the older record's block is kept");

  platform.say(issue, "alice", "/codeman replan Start over.");
  runtime = await selectStep(platform);
  assert.deepEqual([runtime.outputs.action, runtime.outputs.stage], ["plan", "plan"]);
  assert.deepEqual(readTask(runtime).replan, ["Start over."]);
  assert.equal(readTask(runtime).record, null);
});

/** A run of several nodes: select, then each node's start, its agent's result, apply and release. */
class Leg {
  readonly store: MemoryStore;
  readonly runId: string;
  readonly platform: FakePlatform;
  entry = "";

  /** A run of `runId`; `store` is an earlier run's, for a run that follows it. */
  constructor(platform: FakePlatform, runId: string, store = new MemoryStore()) {
    this.platform = platform;
    this.runId = runId;
    this.store = store;
  }

  async select(): Promise<FakeRuntime> {
    const runtime = new FakeRuntime({ inputs: { workdir }, runId: this.runId });
    await select(fakeServices(this.platform, runtime, undefined, undefined, undefined, this.store));
    this.entry = JSON.stringify(JSON.parse(runtime.outputs.tasks ?? "[]")[0] ?? {});
    return runtime;
  }

  /** A node's start, with its `when` as GitHub gives it: `true` by default. */
  async start(stage: string, when = "true"): Promise<FakeRuntime> {
    const runtime = new FakeRuntime({
      inputs: { workdir, task: "1", stage, "task-entry": this.entry, when },
      runId: this.runId,
    });
    await start(fakeServices(this.platform, runtime, undefined, undefined, undefined, this.store));
    return runtime;
  }

  /** A node that works: its agent's result, then apply and release-pod; release's outputs. */
  async work(
    stage: string,
    files: Record<string, string | null>,
    output: unknown,
    run?: Parameters<typeof agentResult>[2],
  ) {
    const started = await this.start(stage);
    assert.equal(started.outputs.works, "true", `${stage} works`);
    agentResult(files, output, run);
    // The node's own context, which its start wrote.
    const applied = new FakeRuntime({
      inputs: {
        workdir,
        task: "1",
        "key-job-result": "success",
        "key-status": "opened",
        "agent-job-result": "success",
        "run-cost": "0.0100",
      },
      runId: this.runId,
    });
    await apply(fakeServices(this.platform, applied, undefined, undefined, undefined, this.store));
    const released = new FakeRuntime({
      inputs: {
        task: "1",
        stage,
        next: applied.outputs.next ?? "",
        continues: applied.outputs.continues ?? "",
      },
      runId: this.runId,
    });
    await release(
      fakeServices(this.platform, released, undefined, undefined, undefined, this.store),
    );
    return { started, applied, released };
  }

  async idle(stage: string): Promise<void> {
    assert.equal((await this.start(stage)).outputs.works, "false", `${stage} is idle`);
  }

  /**
   * A check node: its start, its check with `inputs`, and its stop when it waits, as check.yml
   * runs them; the check's outputs, `idle` when it did not work.
   */
  async check(
    kind: string,
    inputs: Record<string, string> = {},
    ci: FakeCi = new FakeCi(),
  ): Promise<{ status: string; result: Record<string, unknown>; stopped?: FakeRuntime }> {
    const services = (runtime: FakeRuntime) =>
      fakeServices(this.platform, runtime, ci, undefined, undefined, this.store);
    const started = new FakeRuntime({
      inputs: { workdir, task: "1", check: kind, when: inputs.when ?? "true" },
      runId: this.runId,
    });
    await checkStart(services(started));
    if (started.outputs.works !== "true") return { status: "idle", result: {} };
    const checked = new FakeRuntime({
      inputs: {
        workdir,
        task: "1",
        check: kind,
        branch: started.outputs.branch ?? "",
        head: started.outputs.head ?? "",
        "default-head": started.outputs["default-head"] ?? "",
        "poll-ms": "1",
        "wait-minutes": "0",
        ...inputs,
      },
      runId: this.runId,
      // No checkout: git lists no paths.
      workspace: workdir,
    });
    await check(services(checked));
    const status = checked.outputs.status ?? "";
    const result = JSON.parse(checked.outputs.result ?? "{}") as Record<string, unknown>;
    if (status !== "waiting") return { status, result };
    const stopped = new FakeRuntime({ inputs: { task: "1" }, runId: this.runId });
    await checkStop(services(stopped));
    return { status, result, stopped };
  }
}

test("several stages per run: route, code and review go one after another in one run", async () => {
  const platform = new FakePlatform({ ".codeman/settings.yml": "model: a/b\n" });
  const { issue, branch } = await plannedTask(platform);
  const leg = new Leg(platform, "30");
  await leg.select();
  await leg.idle("plan");

  const route = await leg.work(
    "route",
    {},
    {
      status: "done",
      summary: "Code, then review.",
      route: [
        { stage: "code", brief: "Add the limiter." },
        { stage: "review", brief: "Check it." },
      ],
      skipped: ["web", "design", "test"].map((stage) => ({ stage, reason: "Not needed." })),
    },
  );
  assert.equal(route.released.outputs["goes-on"], "true", "the leg goes on at code");
  assert.equal(route.released.outputs.wanted, "false");
  await leg.idle("web");
  await leg.idle("design");

  // Code is admitted on demand, and reads the task as the route left it.
  const code = await leg.work(
    "code",
    { "src/limit.ts": "export const limit = 10;\n" },
    { status: "done", summary: "Added the limiter.", commitMessage: "Add a limiter" },
  );
  assert.match(
    code.started.logged("info").join("\n"),
    /#1's code node is admitted, with model a\/b\./,
  );
  assert.equal(code.started.outputs["ledger-run"], "30-1-code-1");
  assert.ok(code.started.outputs["base-sha"]);
  assert.equal(readTask(new FakeRuntime({ inputs: { workdir, task: "1" } })).stage, "code");
  assert.equal(code.released.outputs["goes-on"], "true");
  await leg.idle("test");

  // Review has the last word: the task is done, and its release ends the claim.
  const review = await leg.work("review", {}, { status: "done", summary: "Looks right." });
  assert.equal(review.released.outputs["goes-on"], "false");
  assert.deepEqual(stateLabels(platform, issue), ["codeman:done"]);
  assert.equal(platform.file(branch, "src/limit.ts"), "export const limit = 10;\n");
  assert.deepEqual(await claimsOf(leg.store, "o/r", new Date()), []);
  // Each node's agent run is its own run in the ledger.
  const runs = await leg.store.query("organizations/o/runs");
  assert.deepEqual(runs.map((run) => run.fields.stage).sort(), ["code", "review", "route"]);
});

test("a due node whose `when` is false is skipped: the next node of its leg works", async () => {
  const platform = new FakePlatform({ ".codeman/settings.yml": "model: a/b\n" });
  const { issue } = await plannedTask(platform);
  const leg = new Leg(platform, "31");
  await leg.select();
  await leg.idle("plan");
  await leg.work(
    "route",
    {},
    {
      status: "done",
      summary: "Test, code, then review.",
      route: [
        { stage: "code", brief: "Add the limiter." },
        { stage: "test", brief: "Test it." },
        { stage: "review", brief: "Check it." },
      ],
      skipped: ["web", "design"].map((stage) => ({ stage, reason: "Not needed." })),
    },
  );
  await leg.idle("web");
  // Idle when not due, whatever its `when`.
  assert.equal((await leg.start("design", "false")).outputs.works, "false");
  const skipped = await leg.start("code", "false");
  assert.equal(skipped.outputs.works, "false");
  assert.match(
    skipped.logged("info").join("\n"),
    /#1's code node is skipped: its `when` is false\. Its test node is due next\./,
  );
  // Test is admitted on demand, and its leg follows the route's choice past the skipped node.
  const test = await leg.work(
    "test",
    { "test/limit.test.ts": "// limit\n" },
    { status: "done", summary: "Tested.", commitMessage: "Test the limiter" },
  );
  assert.equal(test.applied.outputs.next, "review");
  assert.equal(test.applied.outputs["next-keys"], "[]", "review runs on no pod");
  // Review, skipped at the end of its leg, ends the claim: the next run finds it due again.
  const last = await leg.start("review", "");
  assert.match(last.logged("info").join("\n"), /no node of its leg is due after it/);
  assert.deepEqual(await claimsOf(leg.store, "o/r", new Date()), []);
  assert.deepEqual(record(platform, issue)?.next, ["review"]);
});

test("a ci check waits for the pull request's checks, then a later run passes it", async () => {
  const platform = new FakePlatform({ ".codeman/settings.yml": "model: a/b\n" });
  const { issue } = await plannedTask(platform);
  const ci = new FakeCi();
  const leg = new Leg(platform, "32");
  await leg.select();
  await leg.idle("plan");
  // No pull request yet before the route: the check passes.
  const early = await leg.check("ci", {}, ci);
  assert.deepEqual([early.status, early.result.pullRequest], ["passed", false]);
  await leg.work(
    "route",
    {},
    {
      status: "done",
      summary: "Code, then review.",
      route: [
        { stage: "code", brief: "Add the limiter." },
        { stage: "review", brief: "Check it." },
      ],
      skipped: ["web", "design", "test"].map((stage) => ({ stage, reason: "Not needed." })),
    },
  );
  await leg.idle("web");
  await leg.idle("design");
  await leg.work(
    "code",
    { "src/limit.ts": "export const limit = 10;\n" },
    { status: "done", summary: "Added the limiter.", commitMessage: "Add a limiter" },
  );
  const record0 = record(platform, issue);
  const head = platform.branches.get(record0?.branch ?? "") ?? "";
  ci.checks.set(head, [
    { name: "build", state: "passed" },
    { name: "test", state: "pending" },
  ]);
  const waiting = await leg.check("ci", {}, ci);
  assert.equal(waiting.status, "waiting");
  assert.deepEqual(waiting.result.pending, ["test"]);
  assert.equal(waiting.stopped?.outputs.chain, "false", "no run starts to poll the checks");
  // The leg stopped: review is idle, and the claim is gone.
  await leg.idle("test");
  await leg.idle("review");
  assert.deepEqual(await claimsOf(leg.store, "o/r", new Date()), []);
  assert.deepEqual(record(platform, issue)?.next, ["review"]);

  // A later run resumes the task at review; the check runs again, and passes.
  ci.checks.set(head, [
    { name: "build", state: "passed" },
    { name: "test", state: "passed" },
  ]);
  const next = new Leg(platform, "33", leg.store);
  await next.select();
  assert.equal((await next.check("ci", {}, ci)).status, "passed");
  const review = await next.work("review", {}, { status: "done", summary: "Looks right." });
  assert.equal(review.released.outputs["goes-on"], "false");
  assert.deepEqual(stateLabels(platform, issue), ["codeman:done"]);
});

test("the run comment shows an after hook that failed once and passed after the fix pass", async () => {
  const platform = new FakePlatform({ ".codeman/settings.yml": "model: a/b\n" });
  const { issue } = await plannedTask(platform);
  const leg = new Leg(platform, "34");
  await leg.select();
  await leg.idle("plan");
  await leg.work(
    "route",
    {},
    {
      status: "done",
      summary: "Code, then review.",
      route: [
        { stage: "code", brief: "Add the limiter." },
        { stage: "review", brief: "Check it." },
      ],
      skipped: ["web", "design", "test"].map((stage) => ({ stage, reason: "Not needed." })),
    },
  );
  await leg.idle("web");
  await leg.idle("design");
  const hook = { phase: "after" as const, command: "npm test @alice", timedOut: false };
  await leg.work(
    "code",
    { "src/limit.ts": "export const limit = 10;\n" },
    { status: "done", summary: "Added the limiter.", commitMessage: "Add a limiter" },
    {
      timedOut: false,
      hooks: [
        { ...hook, exitCode: 1, durationMs: 4000, output: "1 failing\n```\n<img src=x>\n" },
        { ...hook, exitCode: 0, durationMs: 3000, output: "ok\n" },
      ],
    },
  );
  const comments = platform.comments.get(issue) ?? [];
  const run = comments.findLast((comment) => comment.body.includes("Repository commands"))?.body;
  assert.ok(run, "the code run's comment lists the hooks");
  assert.match(run, /- After the agent, failed with exit code 1 in 4 s: npm test @\u200balice/);
  assert.match(run, /- After the agent, passed in 3 s: npm test/);
  assert.match(run, / {2}````text\n {2}1 failing\n {2}```\n {2}<img src=x>\n {2}````/);
});

/** The default pipeline with its merge check and resolve-conflicts node uncommented. */
const WITH_MERGE_CHECK = (text: string) =>
  text
    .replace(/\n {2}# merge-check:[\s\S]*?\n {2}# {3}secrets: \*codeman\n/, (block) =>
      block.replace(/\n {2}# ((?:merge-check|resolve-conflicts):| {2})/g, "\n  $1"),
    )
    .replace("  web:\n    needs: route\n", "  web:\n    needs: resolve-conflicts\n");

test("a merge check that finds conflicts sends the task to resolve-conflicts, which commits a merge", async () => {
  const platform = new FakePlatform({
    ...pipelineWith(WITH_MERGE_CHECK),
    ".codeman/settings.yml": "model: a/b\n",
    "src/limit.ts": "export const limit = 1;\n",
  });
  const { issue, branch } = await plannedTask(platform);
  const leg = new Leg(platform, "35");
  const selected = await leg.select();
  assert.equal(selected.outputs.action, "route", selected.logged("error").join("\n"));
  await leg.idle("plan");
  await leg.work(
    "route",
    {},
    {
      status: "done",
      summary: "Code, then review.",
      route: [
        { stage: "code", brief: "Raise the limit." },
        { stage: "review", brief: "Check it." },
      ],
      skipped: ["web", "design", "test"].map((stage) => ({ stage, reason: "Not needed." })),
    },
  );
  // Meanwhile the default branch moved, and the pull request conflicts with it.
  const main = await platform.commit({
    branch: "main",
    baseSha: platform.branches.get("main") ?? "",
    createBranch: false,
    changes: [
      { path: "src/limit.ts", content: Buffer.from("export const limit = 5;\n") },
      { path: "README.md", content: Buffer.from("# Limits\n") },
    ],
    message: "Raise the limit on main",
  });
  const pullRequest = await platform.openChangeRequest({
    head: branch,
    base: "main",
    title: "Raise the limit",
    body: "",
    draft: true,
  });
  platform.mergeability.set(pullRequest, false);
  const found = await leg.check("merge");
  assert.equal(found.status, "failed");
  assert.deepEqual([found.result.conflicts, found.result.source], [true, "pull-request"]);

  // resolve-conflicts works, as its `when` holds: the agent job's manifest records the merge.
  const head = platform.branches.get(branch) ?? "";
  const merge = {
    base: head,
    parent: main,
    conflicts: ["src/limit.ts"],
    merged: ["src/limit.ts", "README.md"],
    fromDefault: ["README.md"],
    markers: [],
  };
  const resolved = await leg.work(
    "resolve-conflicts",
    { "src/limit.ts": "export const limit = 10;\n", "README.md": "# Limits\n" },
    { status: "done", summary: "Kept the task's limit.", commitMessage: "Merge main" },
    { timedOut: false, merge },
  );
  assert.equal(resolved.released.outputs["goes-on"], "true");
  const merged = platform.commits.get(platform.branches.get(branch) ?? "");
  assert.deepEqual([merged?.parent, merged?.mergeParent], [head, main]);
  assert.equal(platform.file(branch, "README.md"), "# Limits\n");
  assert.equal(await platform.contains(branch, main), true);
  await leg.idle("web");
  await leg.idle("design");
  assert.equal((await leg.start("code")).outputs.works, "true", "code is due next");
  assert.ok(issue);
});

test("a merge that keeps conflict markers, or whose parent is not the default branch's, is refused", async () => {
  const io = { repo: new FakePlatform(), conventions: FAKE_CONVENTIONS };
  const base = io.repo.branches.get("main") ?? "";
  const manifest: Manifest = {
    version: 1,
    harness: "test",
    exitCode: 0,
    timedOut: false,
    changes: [{ path: "a.txt", status: "modified", type: "file", mode: "100644" }],
    merge: {
      base,
      parent: base,
      conflicts: ["a.txt"],
      merged: ["a.txt"],
      fromDefault: [],
      markers: ["a.txt"],
    },
  };
  const policy = stagePolicy(
    {
      ignore: null,
      planPath: "docs/plans/x.md",
      settings: { "max-files": 100, "max-file-bytes": 1e6 },
    },
    "resolve-conflicts",
    FAKE_CONVENTIONS.workflows,
  );
  const task = { baseSha: base, defaultBranch: "main" };
  const merge = manifest.merge;
  assert.ok(merge);
  const markers = await checkMerge(io, task, manifest, policy);
  assert.match(!markers.ok ? markers.error : "", /Conflict markers remain in `a\.txt`/);
  const stranger = await checkMerge(
    io,
    task,
    { ...manifest, merge: { ...merge, markers: [], parent: "f".repeat(40) } },
    policy,
  );
  assert.match(!stranger.ok ? stranger.error : "", /is not a commit of the default branch/);
  const workflow = await checkMerge(
    io,
    task,
    {
      ...manifest,
      changes: [
        {
          path: `${FAKE_CONVENTIONS.workflows.dir}ci.yml`,
          status: "added",
          type: "file",
          mode: "100644",
        },
      ],
      merge: { ...merge, markers: [] },
    },
    policy,
  );
  assert.match(
    !workflow.ok ? workflow.error : "",
    /needs a permission Codeman's apply job does not hold/,
  );
  const ok = await checkMerge(io, task, { ...manifest, merge: { ...merge, markers: [] } }, policy);
  assert.ok(ok.ok);
});

test("a leg stops before a node whose profile has no free seat, and the next run resumes there", async () => {
  const settings = [
    "profiles:",
    "  - name: coder",
    "    stages: [code]",
    "    max-tasks: 1",
    "    model: c/d",
    "    concurrency: 1",
    "  - name: others",
    "    stages: [plan, route, web, design, test, review]",
    "    model: a/b",
  ].join("\n");
  const platform = new FakePlatform({ ".codeman/settings.yml": `${settings}\n` });
  await plannedTask(platform);
  const leg = new Leg(platform, "40");
  await leg.select();
  // Another task holds coder's one instance: an open run of its key in the ledger.
  const layer = parseSettings(settings);
  assert.ok(layer.ok);
  const served = servedCounts([layer.value], "code");
  assert.ok(served.ok);
  const key = served.value.find((count) => count.profile === "coder")?.key ?? "";
  const later = new Date(Date.now() + 3_600_000);
  await leg.store.write([
    {
      op: "set",
      path: "organizations/o/runs/39-1-9",
      fields: {
        repository: "o/r",
        task: 9,
        workflowRun: "39",
        attempt: 1,
        month: new Date().toISOString().slice(0, 7),
        status: "open",
        pickedAt: new Date(),
        reservedAt: new Date(),
        expiresAt: later,
        limit: 1,
        stage: "code",
        model: "c/d",
        provider: "openrouter",
        profile: "coder",
        key,
      },
    },
  ]);
  await leg.work(
    "route",
    {},
    {
      status: "done",
      summary: "Code, then review.",
      route: [
        { stage: "code", brief: "Add the limiter." },
        { stage: "review", brief: "Check it." },
      ],
      skipped: ["web", "design", "test"].map((stage) => ({ stage, reason: "Not needed." })),
    },
  );
  await leg.idle("web");
  await leg.idle("design");
  // Code's admission finds coder busy, and nothing else serves code: the leg stops.
  const code = await leg.start("code");
  assert.equal(code.outputs.works, "false");
  assert.equal(code.outputs.chain, "true", "its start starts the next run");
  const lines = code.logged("info").join("\n");
  assert.match(
    lines,
    /#1's code node skipped profile `coder` at 1 task\(s\): its 1 instance\(s\) are busy \(`concurrency`\)\./,
  );
  assert.match(
    lines,
    /#1's leg stops before its code node, which no seat admits now; the next run resumes it there\./,
  );
  assert.deepEqual(await claimsOf(leg.store, "o/r", new Date()), []);
  await leg.idle("test");
  await leg.idle("review");
  // The next run resumes the task at code, and makes it wait in view while coder is busy.
  const next = new FakeRuntime({ inputs: { workdir }, runId: "41" });
  await select(fakeServices(platform, next, undefined, undefined, undefined, leg.store));
  assert.equal(next.outputs.action, "none");
  assert.ok(
    next
      .logged("info")
      .some((line) => /waits for a seat; the 1 instance\(s\) of profile `coder`/.test(line)),
  );
});

test("answers that leave no decision pending go on to the route in the same run", async () => {
  const platform = new FakePlatform({ ".codeman/settings.yml": "model: a/b\n" });
  platform.maintainers.add("alice");
  const issue = platform.openIssue("alice", "Add a limiter", "Limit requests.");
  const { planPath } = readTask(await selectStep(platform));
  agentResult(
    { [planPath]: "# Plan\n" },
    {
      summary: "Adds a limiter.",
      decisions: [
        {
          id: 1,
          title: "Storage",
          question: "Where do counters live?",
          options: [
            { key: "a", label: "Memory" },
            { key: "b", label: "Redis" },
          ],
          recommendation: "a",
        },
      ],
    },
  );
  await applyStep(platform);
  platform.say(issue, "alice", "/codeman decide 1 b");

  const leg = new Leg(platform, "50");
  const selected = await leg.select();
  const [settle] = JSON.parse(selected.outputs.settle ?? "[]") as Record<string, string>[];
  assert.deepEqual([settle?.action, settle?.node], ["record", "route"]);
  // settle: apply records the answer, and release-pod keeps the claim for the route.
  const recorded = new FakeRuntime({
    inputs: { workdir, task: "1", "key-job-result": "skipped", "agent-job-result": "skipped" },
    runId: "50",
  });
  await apply(fakeServices(platform, recorded, undefined, undefined, undefined, leg.store));
  const released = new FakeRuntime({
    inputs: {
      task: "1",
      continues: recorded.outputs.continues ?? "",
      expected: settle?.node ?? "",
    },
    runId: "50",
  });
  await release(fakeServices(platform, released, undefined, undefined, undefined, leg.store));
  assert.equal(released.outputs["goes-on"], "true");
  // The route node is admitted, reads the record settle wrote, and sets its label.
  const route = await leg.start("route");
  assert.equal(route.outputs.works, "true");
  const context = readTask(new FakeRuntime({ inputs: { workdir, task: "1" } }));
  assert.equal(context.action, "route");
  assert.deepEqual(context.route, { trigger: "decisions" });
  assert.equal(context.record?.decisions[0]?.answer?.option, "b");
  assert.deepEqual(stateLabels(platform, issue), ["codeman:routing"]);
  // The state it came from is settle's: a key the month refuses sends it back there, to wait.
  assert.equal(context.fromState, "ready");
  const refused = new FakeRuntime({
    inputs: {
      workdir,
      task: "1",
      "key-job-result": "success",
      "key-status": "over-budget",
      "agent-job-result": "skipped",
    },
    runId: "50",
  });
  await apply(fakeServices(platform, refused, undefined, undefined, undefined, leg.store));
  assert.deepEqual(stateLabels(platform, issue), ["codeman:ready"]);
});

/** A node of the repository's own stage, after `needs`, as the default pipeline writes nodes. */
function customNode(stage: string, needs: string, more = ""): string {
  return [
    `  ${stage}:`,
    `    needs: ${needs}`,
    "    uses: codenergy-dev/codeman/.github/workflows/stage.yml@<sha>",
    "    permissions: *permissions",
    "    with:",
    `      task: \${{ inputs.task }}`,
    `      stage: ${stage}${more}`,
    "    secrets: *codeman",
    "",
  ].join("\n");
}

/** The default pipeline with `node` added at its end, pinned as the others are. */
function withNode(node: string, change: (text: string) => string = (text) => text) {
  return pipelineWith((text) => {
    const sha = /stage\.yml@([0-9a-f]+)/.exec(text)?.[1] ?? "";
    return `${change(text).trimEnd()}\n\n${node.replace("<sha>", sha)}`;
  });
}

const SHOWCASE_STAGE = `---
changes:
  - docs/preview/**
outputs:
  summary:
    type: string
    max: 200
    required: true
    description: One line on what the showcase shows.
---
Render a showcase of the documentation into \`docs/preview/\`, from \`{{default-branch}}\`.
`;

test("a stage of the repository's own after review: its own label, changes and declared output", async () => {
  const platform = new FakePlatform({
    ...withNode(customNode("showcase", "review")),
    ".codeman/stages/showcase.md": SHOWCASE_STAGE,
    ".codeman/settings.yml": "model: a/b\n",
  });
  const { issue, branch } = await plannedTask(platform);
  await routeStep(platform, ["code", "review"]);
  let runtime = await selectStep(platform);
  assert.match(
    runtime.logged("info").join("\n"),
    /The showcase stage's instructions: the repository's `\.codeman\/stages\/showcase\.md` \(blob [0-9a-f]{7}\)\./,
  );
  agentResult(
    { "src/limit.ts": "export const limit = 10;\n" },
    { status: "done", summary: "Added the limiter.", commitMessage: "Add a limiter" },
  );
  await applyStep(platform);

  // Review passes: its report goes on the pull request, which stays a draft for showcase.
  runtime = await selectStep(platform);
  assert.deepEqual(readTask(runtime).leg, ["review", "showcase"]);
  agentResult({}, { status: "done", summary: "Looks right." });
  await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:showcase"]);
  assert.equal(platform.changeRequests.get(1001)?.draft, true);
  assert.equal(platform.changeRequestComments.get(1001)?.length, 1, "review's report");

  // The showcase works from its own instructions, in the frame Codeman adds.
  runtime = await selectStep(platform);
  assert.deepEqual([runtime.outputs.action, runtime.outputs.stage], ["implement", "showcase"]);
  const prompt = stagePrompt(readTask(runtime), 50, GITHUB);
  assert.match(prompt, /# Codeman task: showcase stage of issue #1/);
  assert.match(
    prompt,
    /Render a showcase of the documentation into `docs\/preview\/`, from `main`\./,
  );
  assert.match(prompt, /Change only the paths that match `docs\/preview\/\*\*`/);
  assert.match(prompt, /"outputs": \{\n {4}"summary": "Text of up to 200 characters\."/);
  assert.match(prompt, /- `summary`: a text of up to 200 characters, required\. One line on what/);
  assert.match(prompt, /`status` is one of `done`, `skipped`, `partial`, `blocked`\./);
  assert.match(
    platform.botComments(issue).find(isStatusComment) ?? "",
    /Instructions: the repository's/,
  );

  // A missing declared output is refused; then its changes outside docs/preview/ are dropped.
  agentResult(
    { "docs/preview/index.html": "<p>ok</p>\n" },
    { status: "done", summary: "Rendered." },
  );
  await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:blocked"]);
  assert.match(platform.botComments(issue).at(-1) ?? "", /outputs must hold summary/);
  platform.say(issue, "alice", "/codeman continue");
  runtime = await selectStep(platform);
  assert.equal(runtime.outputs.stage, "showcase");
  agentResult(
    { "docs/preview/index.html": "<p>ok</p>\n", "src/limit.ts": "export const limit = 1;\n" },
    {
      status: "done",
      summary: "Rendered the showcase.",
      commitMessage: "Render the showcase",
      outputs: { summary: "Two pages." },
    },
  );
  const applied = await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:done"]);
  assert.equal(platform.file(branch, "docs/preview/index.html"), "<p>ok</p>\n");
  assert.equal(platform.file(branch, "src/limit.ts"), "export const limit = 10;\n");
  assert.equal(platform.changeRequests.get(1001)?.draft, false, "ready once showcase ends");
  assert.equal(platform.changeRequestComments.get(1001)?.length, 1, "review's report, once");
  const run = platform.botComments(issue).at(-1) ?? "";
  assert.match(run, /### Codeman · Showcase stage: done/);
  assert.match(
    run,
    /Dropped the change to src\/limit\.ts: the showcase stage's instructions do not allow it\./,
  );
  assert.match(
    run,
    /Instructions: the repository's `?\.codeman\/stages\/showcase\.md`? \([0-9a-f]{7}\)\./,
  );
  assert.deepEqual(JSON.parse(applied.outputs.result ?? "{}"), {
    report: "Rendered the showcase.",
    summary: "Two pages.",
  });
  assert.equal(record(platform, issue)?.nodes?.showcase?.outputs?.summary, "Two pages.");
});

test("Codeman's preview after review: its task's folder, its size limit, and its media in the issue", async () => {
  const platform = new FakePlatform({
    ...withNode(customNode("preview", "review")),
    ".codeman/settings.yml": "model: a/b\n",
  });
  const { issue, branch } = await plannedTask(platform);
  await routeStep(platform, ["code", "review"]);
  let runtime = await selectStep(platform);
  assert.match(
    runtime.logged("info").join("\n"),
    /The preview stage's instructions: Codeman's built-in `stages\/preview\.md`/,
  );
  agentResult(
    { "src/limit.ts": "export const limit = 10;\n" },
    { status: "done", summary: "Added the limiter.", commitMessage: "Add a limiter" },
  );
  await applyStep(platform);
  await selectStep(platform);
  agentResult({}, { status: "done", summary: "Looks right." });
  await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:preview"]);
  assert.equal(platform.changeRequests.get(1001)?.draft, true);

  // Its instructions name the task's folder, and the frame its paths and its size limit.
  runtime = await selectStep(platform);
  assert.deepEqual([runtime.outputs.action, runtime.outputs.stage], ["implement", "preview"]);
  const task = readTask(runtime);
  const folder = `docs/preview/${basename(task.planPath, ".md")}`;
  const prompt = stagePrompt(task, 50, GITHUB);
  assert.match(prompt, /# Codeman task: preview stage of issue #1/);
  assert.ok(prompt.includes(`Write everything in \`${folder}/\``), "the folder, filled in");
  assert.ok(prompt.includes(`(\`docs/preview/**\`) and (\`/${folder}/**\`)`));
  assert.match(prompt, /may hold at most 4194304 bytes together, besides the plan/);
  assert.match(prompt, /`status` is one of `done`, `partial`, `blocked`\./);

  // Over its `max-bytes`, nothing is committed and the task is blocked.
  const large = "x".repeat(900_000);
  agentResult(
    Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`${folder}/frame-${n}.webp`, large])),
    { status: "done", summary: "Five frames.", commitMessage: "Present the limiter" },
  );
  await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:blocked"]);
  assert.match(
    platform.botComments(issue).at(-1) ?? "",
    /hold 4500000 bytes together; the preview stage commits at most 4194304 per run \(`max-bytes`\)/,
  );
  assert.equal(platform.file(branch, `${folder}/frame-1.webp`), undefined);

  // Within it, the files of its folder are committed, and the report shows them from the commit.
  platform.say(issue, "alice", "/codeman continue");
  runtime = await selectStep(platform);
  assert.equal(runtime.outputs.stage, "preview");
  agentResult(
    {
      [`${folder}/README.md`]: "# The limiter\n",
      [`${folder}/after.webp`]: "webp",
      [`${folder}/flow.mp4`]: "mp4!",
      "docs/preview/another-task/after.webp": "webp",
    },
    {
      status: "done",
      summary: [
        "The limiter refuses the 11th request.",
        "",
        "![The limiter <b>at work</b>](after.webp)",
        "",
        "[The flow](flow.mp4), [the presentation](./README.md), ![gone](gone.webp), ![up](../another-task/after.webp) and [a site](https://example.com/a.webp).",
      ].join("\n"),
      commitMessage: "Present the limiter",
    },
  );
  await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:done"]);
  assert.equal(platform.changeRequests.get(1001)?.draft, false, "ready once preview ends");
  assert.equal(platform.file(branch, `${folder}/after.webp`), "webp");
  assert.equal(platform.file(branch, "docs/preview/another-task/after.webp"), undefined);
  const head = platform.branches.get(branch) ?? "";
  const raw = (path: string) => `https://forge.test/o/r/raw/${head}/${folder}/${path}`;
  const page = (path: string) => `https://forge.test/o/r/files/${head}/${folder}/${path}`;
  const run = platform.botComments(issue).at(-1) ?? "";
  assert.match(run, /### Codeman · Preview stage: done/);
  assert.ok(run.includes(`![The limiter \\<b\\>at work\\</b\\>](${raw("after.webp")})`), run);
  assert.ok(run.includes(`[The flow](${page("flow.mp4")}) (video, 4 B)`));
  assert.ok(run.includes(`[the presentation](${page("README.md")}) (14 B)`));
  // Files the folder does not hold, paths out of it and other links stay text.
  assert.ok(run.includes("gone (gone.webp)"));
  assert.ok(run.includes("up (../another-task/after.webp)"));
  assert.ok(run.includes("a site (https://example.com/a.webp)"));
  assert.match(
    run,
    /Dropped the change to docs\/preview\/another-task\/after\.webp: the preview stage's instructions do not allow it\./,
  );
});

test("Codeman's docs before review: it commits documentation only, and review reads its report", async () => {
  const platform = new FakePlatform({
    ...withNode(customNode("docs", "test"), (text) =>
      text.replace("  review:\n    needs: test\n", "  review:\n    needs: docs\n"),
    ),
    ".codeman/settings.yml": "model: a/b\n",
  });
  const { issue, branch } = await plannedTask(platform);
  await routeStep(platform, ["code", "review"]);
  let runtime = await selectStep(platform);
  assert.match(
    runtime.logged("info").join("\n"),
    /The docs stage's instructions: Codeman's built-in `stages\/docs\.md`/,
  );
  agentResult(
    { "src/limit.ts": "export const limit = 10;\n" },
    { status: "done", summary: "Added the limiter.", commitMessage: "Add a limiter" },
  );
  await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:docs"]);

  // Unrouted, it works although the route chose only code and review.
  runtime = await selectStep(platform);
  assert.deepEqual([runtime.outputs.action, runtime.outputs.stage], ["implement", "docs"]);
  const prompt = stagePrompt(readTask(runtime), 50, GITHUB);
  assert.match(prompt, /# Codeman task: docs stage of issue #1/);
  assert.match(prompt, /Your stage is \*\*docs\*\*: keep the documentation true/);
  assert.match(prompt, /`git diff origin\/main\.\.\.HEAD`/);
  assert.match(prompt, /`status` is one of `done`, `skipped`, `partial`, `blocked`\./);

  // Its documentation is committed; code, other plans and previews are dropped.
  agentResult(
    {
      "docs/limits.md": "# Limits\n\nTen requests a minute.\n",
      "README.md": "# Limiter\n",
      "src/limit.ts": "export const limit = 1;\n",
      "docs/plans/2026-01-01-other.md": "# Other\n",
      "docs/preview/other/README.md": "# Other\n",
    },
    {
      status: "done",
      summary:
        "Documented the limit.\n\n**For review**\n\n- `src/limit.ts:1`: the plan says 10 a minute.",
      commitMessage: "Document the limiter",
    },
  );
  await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:reviewing"]);
  assert.equal(platform.file(branch, "docs/limits.md"), "# Limits\n\nTen requests a minute.\n");
  assert.equal(platform.file(branch, "README.md"), "# Limiter\n");
  assert.equal(platform.file(branch, "src/limit.ts"), "export const limit = 10;\n");
  assert.equal(platform.file(branch, "docs/plans/2026-01-01-other.md"), undefined);
  assert.equal(platform.file(branch, "docs/preview/other/README.md"), undefined);
  const run = platform.botComments(issue).at(-1) ?? "";
  assert.match(run, /### Codeman · Docs stage: done/);
  for (const path of [
    "src/limit.ts",
    "docs/plans/2026-01-01-other.md",
    "docs/preview/other/README.md",
  ]) {
    assert.ok(
      run.includes(`Dropped the change to ${path}: the docs stage's instructions do not allow it.`),
      path,
    );
  }

  // Review reads what the docs stage left for it.
  runtime = await selectStep(platform);
  assert.equal(runtime.outputs.stage, "review");
  assert.match(
    stagePrompt(readTask(runtime), 50, GITHUB),
    /## Notes from the docs stage[\s\S]*`src\/limit\.ts:1`: the plan says 10 a minute\./,
  );
});

test("a routed stage of the repository's own is one the route chooses among", async () => {
  const audit =
    "---\nrouted: true\ndescription: a security audit of the change.\nchanges: none\n---\nAudit the change.\n";
  const platform = new FakePlatform({
    ...withNode(customNode("audit", "test"), (text) =>
      text.replace("    needs: test\n", "    needs: audit\n"),
    ),
    ".codeman/stages/audit.md": audit,
    ".codeman/settings.yml": "model: a/b\n",
  });
  const { issue } = await plannedTask(platform);
  let runtime = await selectStep(platform);
  const task = readTask(runtime);
  assert.deepEqual(task.leg, ["route", "web", "design", "code", "test", "audit", "review"]);
  assert.match(routePrompt(task, GITHUB), /- \*\*audit\*\*: a security audit of the change\./);
  agentResult(
    {},
    {
      summary: "Audit, then review.",
      route: [
        { stage: "audit", brief: "Look at the limiter." },
        { stage: "review", brief: "Check it." },
      ],
      skipped: ["web", "design", "code", "test"].map((stage) => ({ stage, reason: "Done." })),
    },
  );
  await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:audit"]);
  assert.deepEqual(record(platform, issue)?.next, ["audit", "review"]);

  // A stage that changes nothing keeps its partial summary as its next run's notes.
  runtime = await selectStep(platform);
  assert.equal(runtime.outputs.stage, "audit");
  const prompt = stagePrompt(readTask(runtime), 50, GITHUB);
  assert.match(prompt, /You change nothing: every file change you make is discarded\./);
  assert.match(prompt, /<<<BRIEF [0-9a-f]{12}\nLook at the limiter\./);
  agentResult({ "src/x.ts": "x\n" }, { status: "partial", summary: "Checked the input." });
  await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:audit"]);
  assert.equal(platform.file(record(platform, issue)?.branch ?? "", "src/x.ts"), undefined);
  assert.equal(handoffOf(record(platform, issue))?.text, "Checked the input.");
  agentResult({}, { status: "done", summary: "No finding." });
  await selectStep(platform);
  await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:reviewing"]);
});

test("a repository extends a built-in, narrows it with a node's changes, and an invalid file is refused", async () => {
  const code = "---\nextends: codeman/code\n---\nAlso run `make lint`.\n";
  const narrowed = (text: string) =>
    text.replace("      stage: code\n", "      stage: code\n      changes: src/**\n");
  const platform = new FakePlatform({
    ...pipelineWith(narrowed),
    ".codeman/stages/code.md": code,
    ".codeman/settings.yml": "model: a/b\n",
  });
  const { issue } = await plannedTask(platform);
  await routeStep(platform, ["code", "review"]);
  const runtime = await selectStep(platform);
  const prompt = stagePrompt(readTask(runtime), 50, GITHUB);
  assert.match(
    prompt,
    /Your stage is \*\*code\*\*: implement the plan[\s\S]*\n\nAlso run `make lint`\./,
  );
  assert.match(prompt, /Change only the paths that match `src\/\*\*`/);
  assert.match(
    runtime.logged("info").join("\n"),
    /The code stage's instructions: the repository's `\.codeman\/stages\/code\.md` \(blob [0-9a-f]{7}\), extending Codeman's `stages\/code\.md` \(blob [0-9a-f]{7}\)\./,
  );
  agentResult(
    { "src/limit.ts": "export const limit = 10;\n", "README.md": "# Limiter\n" },
    { status: "done", summary: "Added it.", commitMessage: "Add a limiter" },
  );
  await applyStep(platform);
  assert.match(
    platform.botComments(issue).at(-1) ?? "",
    /Dropped the change to README\.md: the code stage's instructions do not allow it\./,
  );

  // A front matter Codeman cannot read stops select, naming the file and the line.
  await push(platform, platform.defaultBranchName, {
    ".codeman/stages/code.md": "---\nlabel: codeman:building\n---\nx\n",
  });
  const refused = new FakeRuntime({ inputs: { workdir } });
  await assert.rejects(
    select(fakeServices(platform, refused)),
    /cannot run this repository's pipeline/,
  );
  assert.match(
    refused.logged("error").join("\n"),
    /\.codeman\/stages\/code\.md, line 2: the code stage's label is `codeman:coding`/,
  );
});

test("Codeman's image stage: image files only, its own file limit, and its images in the issue", async () => {
  const platform = new FakePlatform({
    // A routed node, between the route and review (decision 3 of the plan for media stages in
    // teams): the route chooses it.
    ...withNode(customNode("image", "route"), (text) =>
      text.replace("  review:\n    needs: test\n", "  review:\n    needs: [test, image]\n"),
    ),
    ".codeman/settings.yml": "model: a/b\n",
  });
  const { issue, branch } = await plannedTask(platform);
  await routeStep(
    platform,
    ["code", "image", "review"],
    ["web", "design", "code", "test", "image", "review"],
  );
  await selectStep(platform);
  agentResult(
    { "src/limit.ts": "export const limit = 10;\n" },
    { status: "done", summary: "Added the limiter.", commitMessage: "Add a limiter" },
  );
  await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:image"]);

  // Its contract's `max-file-bytes` replaces the setting's 1 MiB, and the frame says so.
  const runtime = await selectStep(platform);
  assert.deepEqual([runtime.outputs.action, runtime.outputs.stage], ["implement", "image"]);
  const prompt = stagePrompt(readTask(runtime), 50, GITHUB);
  assert.match(prompt, /files over 16777216 bytes/);
  assert.match(prompt, /`media_generate_image`/);
  // No image profile serves the stage: its agent runs all the same, told so, with a warning in
  // the job's log and in the run comment (decision 2 of the plan for media stages in teams).
  const told = readTask(runtime);
  const warned: string[] = [];
  const notice = toolsNotice({
    stage: told.stage,
    tools: told.tools ?? [],
    started: [],
    log: { warning: (line) => warned.push(line) },
  });
  assert.deepEqual(notice.missing, { kinds: ["image"], reason: "unserved" });
  assert.match(
    warned.join("\n"),
    /The image stage goes without its generator tools of kind `image`/,
  );
  assert.match(notice.section ?? "", /none is available in this run/);
  assert.match(
    prompt,
    /Change only the paths that match `\*\.webp`, `\*\.png`, `\*\.jpg`, `\*\.jpeg`/,
  );

  const large = "x".repeat(2 * 1024 * 1024);
  agentResult(
    {
      "assets/hero.webp": large,
      "assets/icon.png": "png!",
      "assets/notes.md": "# Prompts\n",
      "src/limit.ts": "export const limit = 11;\n",
    },
    {
      status: "done",
      summary: [
        "![The hero](assets/hero.webp), ![The icon](./assets/icon.png),",
        "[the source](src/limit.ts) and ![gone](assets/gone.webp).",
      ].join("\n"),
      commitMessage: "Draw the limiter's images",
    },
    { timedOut: false, ...(notice.missing ? { missingTools: notice.missing } : {}) },
  );
  await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:reviewing"]);
  assert.equal(platform.file(branch, "assets/hero.webp")?.length, large.length);
  assert.equal(platform.file(branch, "assets/icon.png"), "png!");
  assert.equal(platform.file(branch, "assets/notes.md"), undefined);
  assert.equal(platform.file(branch, "src/limit.ts"), "export const limit = 10;\n");
  const head = platform.branches.get(branch) ?? "";
  const raw = (path: string) => `https://forge.test/o/r/raw/${head}/${path}`;
  const run = platform.botComments(issue).at(-1) ?? "";
  assert.match(run, /### Codeman · Image stage: done/);
  assert.ok(run.includes(`![The hero](${raw("assets/hero.webp")})`), run);
  assert.ok(run.includes(`![The icon](${raw("assets/icon.png")})`), run);
  // A file the stage may not change, and one the branch does not hold, stay text.
  assert.ok(run.includes("the source (src/limit.ts)"), run);
  assert.ok(run.includes("gone (assets/gone.webp)"), run);
  assert.ok(
    run.includes(
      "- The image stage ran without its generator tools of kind `image`: no generator profile of kind `image` serves it (add one whose `stages` names image). Its agent made its files by other means, or reported what it could not make.",
    ),
    run,
  );
});

test("Codeman's assets stage: media files only, rendered in the issue, its missing tools warned", async () => {
  const platform = new FakePlatform({
    ...withNode(customNode("assets", "route"), (text) =>
      text.replace("  review:\n    needs: test\n", "  review:\n    needs: [test, assets]\n"),
    ),
    ".codeman/settings.yml": "model: a/b\n",
  });
  const { issue, branch } = await plannedTask(platform);
  await routeStep(
    platform,
    ["assets", "review"],
    ["web", "design", "code", "test", "assets", "review"],
  );
  const runtime = await selectStep(platform);
  assert.deepEqual([runtime.outputs.action, runtime.outputs.stage], ["implement", "assets"]);
  agentResult(
    {
      "assets/hero.webp": "webp!",
      "assets/icons/search.svg": "<svg/>",
      "assets/fonts/body.woff2": "woff2!",
      "assets/make-hero.py": "print('hero')\n",
    },
    {
      status: "done",
      summary: [
        "![The hero](assets/hero.webp), ![The icon](assets/icons/search.svg),",
        "[the body font](assets/fonts/body.woff2) and [the script](assets/make-hero.py).",
      ].join("\n"),
      commitMessage: "Make the limiter's assets",
    },
    { timedOut: false, missingTools: { kinds: ["video"], reason: "pod", profiles: ["clips"] } },
  );
  await applyStep(platform);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:reviewing"]);
  assert.equal(platform.file(branch, "assets/hero.webp"), "webp!");
  assert.equal(platform.file(branch, "assets/icons/search.svg"), "<svg/>");
  assert.equal(platform.file(branch, "assets/make-hero.py"), undefined, "a script is no media");
  const head = platform.branches.get(branch) ?? "";
  const run = platform.botComments(issue).at(-1) ?? "";
  assert.match(run, /### Codeman · Assets stage: done/);
  // Images inline, every other file a link with its kind and size, pinned to the commit.
  assert.ok(run.includes(`![The hero](https://forge.test/o/r/raw/${head}/assets/hero.webp)`), run);
  assert.ok(
    run.includes(
      `[The icon](https://forge.test/o/r/files/${head}/assets/icons/search.svg) (vector image, 6 B)`,
    ),
    run,
  );
  assert.ok(
    run.includes(
      `[the body font](https://forge.test/o/r/files/${head}/assets/fonts/body.woff2) (font, 6 B)`,
    ),
    run,
  );
  assert.ok(run.includes("the script (assets/make-hero.py)"), run);
  assert.ok(
    run.includes(
      "- The assets stage ran without its generator tools of kind `video`: the pod of its profile `clips` could not open for this run.",
    ),
    run,
  );
});
