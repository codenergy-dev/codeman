import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { claimsOf } from "../claims.ts";
import type { Change, Manifest } from "../collect.ts";
import type { InferenceChoice } from "../inference/index.ts";
import type { IntegrationCommit } from "../integration.ts";
import { readPipeline } from "../pipeline.ts";
import { decodeStatus, type TaskRecord } from "../record.ts";
import { roundMembers, unservedAgent } from "../rounds.ts";
import { parseSettings, servedCounts } from "../settings.ts";
import { MemoryStore } from "../store/memory.ts";
import { FakeInference } from "../testing/fake-inference.ts";
import { FakePlatform, fakeServices, pipelineFiles } from "../testing/fake-platform.ts";
import { FakeRuntime } from "../testing/fake-runtime.ts";
import { apply, teamApply } from "./apply.ts";
import { readTask } from "./common.ts";
import { release } from "./keys.ts";
import { select } from "./select.ts";
import { start } from "./start.ts";
import { teamCloseKey, teamOpenKey, teamRelease, teamStart } from "./team.ts";
import type { TeamResult } from "./team-agent.ts";

/**
 * A team node's jobs against a fake platform, as team.yml runs them: its start, its keys, the
 * agent job's result written by the test as the job hands it over, apply and release.
 */

const workdir = mkdtempSync(join(tmpdir(), "codeman-team-"));
after(() => rmSync(workdir, { recursive: true, force: true }));
const secret = "s".repeat(32);
/** Each agent of a team takes a seat: three instances for the merge agent and two members. */
/** On OpenRouter, one instance: the team counts as one task (decision 35 of the plan). */
const TEAM_SETTINGS = "model: a/b\nconcurrency: 1\n";

/** The default pipeline, with a team of `stages` in place of their nodes, before review. */
function teamPipeline(stages = "code test"): Record<string, string> {
  const files = pipelineFiles();
  const path = ".ci/workflows/codeman-task.yml";
  const text = files[path] ?? "";
  const uses = /uses: (codenergy-dev\/codeman\/\.github\/workflows\/)stage\.yml@(\w+)/.exec(text);
  const members = stages.split(" ");
  // Jobs are separated by blank lines: the members' own nodes go, and the template's commented
  // team and docs nodes.
  const blocks = text
    .split("\n\n")
    .filter((block) => !members.some((stage) => new RegExp(`(^|\n) {2}${stage}:\n`).test(block)))
    .filter((block) => !/\n {2}# (build|docs):\n/.test(block));
  const review = blocks.findIndex((block) => /(^|\n) {2}review:\n/.test(block));
  const before = /(?:^|\n) {2}([a-z-]+):\n(?![\s\S]*\n {2}[a-z-]+:\n)/.exec(
    blocks[review - 1] ?? "",
  )?.[1];
  const node = `  # The stages at once, with a merge agent.
  build:
    needs: ${before}
    uses: ${uses?.[1]}team.yml@${uses?.[2]}
    permissions: *permissions
    with:
      task: \${{ inputs.task }}
      team: build
      stages: ${stages}
    secrets: *codeman`;
  blocks.splice(review, 0, node);
  const changed = blocks.join("\n\n").replace(/(\n {2}review:\n {4}needs: )[a-z-]+/, "$1build");
  return { ...files, [path]: changed };
}

function stateLabels(platform: FakePlatform, issue: number): string[] {
  return platform.issues.get(issue)?.labels.filter((label) => label.includes(":")) ?? [];
}

function record(platform: FakePlatform, issue: number): TaskRecord | undefined {
  const panel = platform.botComments(issue).find((body) => body.includes("codeman:status"));
  return panel ? decodeStatus(panel) : undefined;
}

/** Writes what a single agent job uploads, for the plan and the route. */
function agentResult(files: Record<string, string>, output: unknown): void {
  const dir = join(workdir, "result");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const changes: Change[] = Object.entries(files).map(([path, text]) => {
    const file = join(dir, "tree", path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    return { path, status: "added", type: "file", mode: "100644", size: text.length };
  });
  const manifest: Manifest = { version: 1, harness: "test", exitCode: 0, timedOut: false, changes };
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest));
  writeFileSync(join(dir, "output.json"), JSON.stringify(output));
}

const sha = (text: string) => createHash("sha1").update(text).digest("hex");

/** A commit of the integration branch, with its files' contents as blobs. */
interface TestCommit {
  name: string;
  parents: string[];
  author: string;
  message: string;
  files: Record<string, string | { text: string; theirs: true }>;
}

/** Writes what the team's agent job uploads: each agent's manifest and output, and the history. */
function teamResult(
  base: string,
  agents: Record<
    string,
    {
      role?: "member" | "merge";
      output: unknown;
      commit?: string;
      integrated?: boolean;
      missingTools?: Manifest["missingTools"];
    }
  >,
  commits: TestCommit[] = [],
): void {
  const dir = join(workdir, "result");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, "blobs"), { recursive: true });
  const named = new Map<string, string>();
  const history: IntegrationCommit[] = commits.map((commit) => {
    const id = sha(commit.name);
    named.set(commit.name, id);
    return {
      sha: id,
      parents: commit.parents.map((parent) => named.get(parent) ?? parent),
      message: commit.message,
      author: commit.author,
      changes: Object.entries(commit.files).map(([path, file]) => {
        const text = typeof file === "string" ? file : file.text;
        const blob = sha(`blob:${text}`);
        writeFileSync(join(dir, "blobs", blob), text);
        return {
          path,
          status: "added" as const,
          mode: "100644" as const,
          blob,
          ...(typeof file === "string" ? {} : { theirs: true }),
        };
      }),
    };
  });
  const result: TeamResult = {
    version: 1,
    team: "build",
    base,
    agents: Object.fromEntries(
      Object.entries(agents).map(([stage, agent]) => [
        stage,
        {
          role: agent.role ?? (stage === "merge" ? "merge" : "member"),
          ...(agent.commit
            ? { commit: named.get(agent.commit), integrated: agent.integrated ?? true }
            : {}),
        },
      ]),
    ),
    commits: history,
    messages: {},
  };
  writeFileSync(join(dir, "team.json"), JSON.stringify(result));
  for (const [stage, agent] of Object.entries(agents)) {
    const own = join(dir, "members", stage);
    mkdirSync(own, { recursive: true });
    const manifest: Manifest = {
      version: 1,
      harness: "test",
      exitCode: 0,
      timedOut: false,
      changes: [],
      ...(agent.missingTools ? { missingTools: agent.missingTools } : {}),
    };
    writeFileSync(join(own, "manifest.json"), JSON.stringify(manifest));
    writeFileSync(join(own, "output.json"), JSON.stringify(agent.output));
  }
}

class Run {
  readonly store: MemoryStore;
  readonly platform: FakePlatform;
  readonly runId: string;
  readonly inference = new FakeInference();
  entry = "";

  constructor(platform: FakePlatform, runId: string, store = new MemoryStore()) {
    this.platform = platform;
    this.runId = runId;
    this.store = store;
  }

  services(runtime: FakeRuntime) {
    return fakeServices(this.platform, runtime, undefined, this.inference, undefined, this.store);
  }

  async select(): Promise<FakeRuntime> {
    const runtime = new FakeRuntime({ inputs: { workdir }, runId: this.runId });
    await select(this.services(runtime));
    this.entry = JSON.stringify(JSON.parse(runtime.outputs.tasks ?? "[]")[0] ?? {});
    return runtime;
  }

  async start(stage: string): Promise<FakeRuntime> {
    const runtime = new FakeRuntime({
      inputs: { workdir, task: "1", stage, "task-entry": this.entry, when: "true" },
      runId: this.runId,
    });
    await start(this.services(runtime));
    return runtime;
  }

  async idle(stage: string): Promise<void> {
    assert.equal((await this.start(stage)).outputs.works, "false", `${stage} is idle`);
  }

  /** A stage node that works: the route here. */
  async work(
    stage: string,
    output: unknown,
    files: Record<string, string> = {},
  ): Promise<FakeRuntime> {
    assert.equal((await this.start(stage)).outputs.works, "true", `${stage} works`);
    agentResult(files, output);
    const applied = new FakeRuntime({
      inputs: {
        workdir,
        task: "1",
        "key-job-result": "success",
        "key-status": "opened",
        "agent-job-result": "success",
      },
      runId: this.runId,
    });
    await apply(this.services(applied));
    const released = new FakeRuntime({
      inputs: {
        task: "1",
        stage,
        next: applied.outputs.next ?? "",
        continues: applied.outputs.continues ?? "",
      },
      runId: this.runId,
    });
    await release(this.services(released));
    return applied;
  }

  /** The team node's jobs, with `result` writing the agent job's result. */
  async team(result: (base: string) => void, stages = "") {
    const started = new FakeRuntime({
      inputs: { workdir, task: "1", team: "build", stages, "task-entry": this.entry, when: "true" },
      runId: this.runId,
    });
    await teamStart(this.services(started));
    if (started.outputs.works !== "true") return { started };
    const agents = started.outputs.agents ?? "[]";
    const opened = new FakeRuntime({
      inputs: { workdir, task: "1", agents, "encryption-secret": secret },
      runId: this.runId,
    });
    await teamOpenKey(this.services(opened));
    const keys = opened.outputs.keys ?? "{}";
    result(readTask(new FakeRuntime({ inputs: { workdir, task: "1" } })).baseSha);
    const closed = new FakeRuntime({
      inputs: { workdir, task: "1", agents, keys, "agent-job-result": "success" },
      runId: this.runId,
    });
    await teamCloseKey(this.services(closed));
    const applied = new FakeRuntime({
      inputs: {
        workdir,
        task: "1",
        keys,
        "key-job-result": "success",
        "key-status": opened.outputs.status ?? "",
        "agent-job-result": "success",
        "task-spent": opened.outputs["task-spent"] ?? "",
        "key-limit": opened.outputs["key-limit"] ?? "",
        "run-cost": closed.outputs["run-cost"] ?? "",
        "task-total": closed.outputs["task-total"] ?? "",
        "pod-time": closed.outputs["pod-time"] ?? "",
        closed: closed.outputs.closed ?? "{}",
      },
      runId: this.runId,
    });
    await teamApply(this.services(applied));
    const released = new FakeRuntime({
      inputs: {
        task: "1",
        team: "build",
        agents,
        keys,
        closed: closed.outputs.closed ?? "{}",
        next: applied.outputs.next ?? "",
        "next-keys": applied.outputs["next-keys"] ?? "",
        continues: applied.outputs.continues ?? "",
      },
      runId: this.runId,
    });
    await teamRelease(this.services(released));
    return { started, opened, closed, applied, released };
  }
}

/** A planned task, routed to code, test and review, with the leg at the team. */
async function atTheTeam(
  platform: FakePlatform,
  runId: string,
  store?: MemoryStore,
  chosen: string[] = ["code", "test"],
  idle: string[] = ["web", "design"],
) {
  platform.maintainers.add("alice");
  const issue = platform.openIssue("alice", "Add a limiter", "Limit requests.");
  // The plan, in a run of its own, whose claim stays in its own store.
  const planning = new Run(platform, `${runId}0`);
  await planning.select();
  const { planPath } = readTask(new FakeRuntime({ inputs: { workdir, task: "1" } }));
  await planning.work(
    "plan",
    { summary: "Adds a limiter.", decisions: [] },
    { [planPath]: "# Plan\n" },
  );
  const run = new Run(platform, runId, store);
  await run.select();
  await run.idle("plan");
  await run.work("route", {
    status: "done",
    summary: "Code and test together, then review.",
    route: [
      ...chosen.map((stage) => ({ stage, brief: `Brief for ${stage}.` })),
      { stage: "review", brief: "Check it." },
    ],
    skipped: ["web", "design", "code", "test"]
      .filter((stage) => !chosen.includes(stage))
      .map((stage) => ({ stage, reason: "Not needed." })),
  });
  for (const stage of idle) await run.idle(stage);
  return { issue, run };
}

test("a team of two members: each commit integrated, the history replayed, one run comment", async () => {
  const platform = new FakePlatform({ ".codeman/settings.yml": TEAM_SETTINGS, ...teamPipeline() });
  const { issue, run } = await atTheTeam(platform, "50");
  // Each agent's run on a pod, as its gateway reports it.
  run.inference.usage = {
    cost: 0.1,
    podTime: { processing: 0.05, idle: 0.03, start: 0.02, processingMs: 100_000, waitingMs: 7_000 },
  };
  const team = await run.team((base) =>
    teamResult(
      base,
      {
        merge: { output: { status: "done", summary: "Integrated both members." } },
        code: {
          output: { status: "done", summary: "Added the limiter.", commitMessage: "Add a limiter" },
          commit: "code",
        },
        test: {
          output: { status: "done", summary: "Tested it.", commitMessage: "Test the limiter" },
          commit: "test",
        },
      },
      [
        {
          name: "code",
          parents: [base],
          author: "code",
          message: "Add a limiter",
          files: { "src/limit.ts": "export const limit = 10;\n" },
        },
        {
          name: "test",
          parents: [base],
          author: "test",
          message: "Test the limiter",
          files: { "test/limit.test.ts": "// limit\n" },
        },
        {
          name: "merge",
          parents: ["code", "test"],
          author: "merge",
          message: "Merge the test member's work",
          files: { "test/limit.test.ts": { text: "// limit\n", theirs: true } },
        },
      ],
    ),
  );
  // Each agent is admitted and has its own key, with its part of the task's budget.
  const agents = JSON.parse(team.started.outputs.agents ?? "[]") as {
    stage: string;
    "ledger-run": string;
  }[];
  assert.deepEqual(
    agents.map((agent) => [agent.stage, agent["ledger-run"]]),
    [
      ["merge", "50-1-build-1"],
      ["code", "50-1-code-1"],
      ["test", "50-1-test-1"],
    ],
  );
  assert.equal(team.opened?.outputs.status, "opened");
  assert.equal(run.inference.opened.length, 3);
  // Each run names its agent, and `concurrency: 1` admits the three: they are one task.
  assert.deepEqual(
    run.inference.opened.map((one) => one.agent),
    ["merge", "code", "test"],
  );
  const limits = Object.values(
    JSON.parse(team.opened?.outputs.keys ?? "{}") as Record<string, Record<string, string>>,
  ).map((key) => key["key-limit"]);
  assert.deepEqual(limits, ["0.66", "0.67", "0.67"], "each agent's part of US$ 2");

  // The task branch gets every commit, the merge with both parents, and moves on to review.
  assert.equal(team.applied?.outputs.status, "done");
  assert.equal(team.applied?.outputs.next, "review");
  // Review runs on OpenRouter: no pod stays kept for it.
  assert.equal(team.applied?.outputs["next-keys"], "[]");
  assert.deepEqual(stateLabels(platform, issue), ["codeman:reviewing"]);
  const branch = record(platform, issue)?.branch ?? "";
  assert.equal(platform.file(branch, "src/limit.ts"), "export const limit = 10;\n");
  assert.equal(platform.file(branch, "test/limit.test.ts"), "// limit\n");
  const head = platform.commits.get(platform.branches.get(branch) ?? "");
  assert.equal(head?.message, "Merge the test member's work");
  assert.ok(head?.mergeParent, "the merge keeps both parents");
  assert.equal(platform.commits.get(head?.parent ?? "")?.message, "Add a limiter");
  assert.equal(platform.commits.get(head?.mergeParent ?? "")?.message, "Test the limiter");

  // The record: each member's status and report, and the team's, whose round ends.
  const done = record(platform, issue);
  assert.equal(done?.nodes?.code?.status, "done");
  assert.equal(done?.nodes?.test?.outputs?.report, "Tested it.");
  assert.equal(done?.nodes?.build?.status, "done");
  assert.equal(done?.nodes?.build?.members, undefined);
  assert.deepEqual(done?.next, ["review"]);
  assert.equal(platform.changeRequests.size, 1, "the code member's work opens the pull request");
  // One run comment, with a section per member and the merge agent.
  const comment = platform.botComments(issue).at(-1) ?? "";
  assert.match(comment, /The code member: done[\s\S]*Added the limiter\./);
  assert.match(comment, /The test member: done[\s\S]*Tested it\./);
  assert.match(comment, /The merge agent: done[\s\S]*Integrated both members\./);
  // Each agent's pod time in its section, and the team's summed under its row.
  assert.match(
    comment,
    /The code member: done\n\nAdded the limiter\.\n\nPod time: US\$ 0\.050 processing its requests, for 1 min 40 s; US\$ 0\.030 idle; US\$ 0\.020 start\. Its requests waited 7 s in the gateway's queue\./,
  );
  assert.equal(
    team.closed?.outputs["pod-time"],
    '{"processing":0.15,"idle":0.09,"start":0.06,"processingMs":300000,"waitingMs":21000}',
  );
  assert.match(comment, /\*\*Pod time\*\*: of this run, US\$ 0\.150 went to processing requests/);
  const result = JSON.parse(team.applied?.outputs.result ?? "{}") as Record<string, unknown>;
  assert.deepEqual(Object.keys(result.members as object), ["code", "test"]);
  assert.equal(team.released?.outputs["goes-on"], "true", "review works next in this run");
  assert.equal(run.inference.closed.length, 3);
});

test("a media member without its tool runs beside the other: its warning and its files in its section", async () => {
  const platform = new FakePlatform({
    ".codeman/settings.yml": TEAM_SETTINGS,
    ...teamPipeline("test image"),
  });
  const { issue, run } = await atTheTeam(
    platform,
    "57",
    undefined,
    ["test", "image"],
    ["web", "design", "code"],
  );
  const team = await run.team((base) =>
    teamResult(
      base,
      {
        merge: { output: { status: "done", summary: "Integrated both members." } },
        test: {
          output: {
            status: "done",
            summary: "Tested it, beside ![the hero](assets/hero.png).",
            commitMessage: "Test the limiter",
          },
          commit: "test",
        },
        image: {
          output: {
            status: "done",
            summary: "Drew ![the hero](assets/hero.png) as SVG, rendered to PNG.",
            commitMessage: "Draw the hero",
          },
          commit: "image",
          missingTools: { kinds: ["image"], reason: "unserved" },
        },
      },
      [
        {
          name: "test",
          parents: [base],
          author: "test",
          message: "Test the limiter",
          files: { "test/limit.test.ts": "// limit\n" },
        },
        {
          name: "image",
          parents: ["test"],
          author: "image",
          message: "Draw the hero",
          files: { "assets/hero.png": "png!" },
        },
      ],
    ),
  );
  // Both members ran and their work is on the branch; the team is done.
  assert.equal(team.applied?.outputs.status, "done");
  assert.deepEqual(stateLabels(platform, issue), ["codeman:reviewing"]);
  const branch = record(platform, issue)?.branch ?? "";
  assert.equal(platform.file(branch, "test/limit.test.ts"), "// limit\n");
  assert.equal(platform.file(branch, "assets/hero.png"), "png!");
  const comment = platform.botComments(issue).at(-1) ?? "";
  const head = platform.branches.get(branch) ?? "";
  const warning =
    "The image stage ran without its generator tools of kind `image`: no generator profile of kind `image` serves it (add one whose `stages` names image). Its agent made its files by other means, or reported what it could not make.";
  // The image member's file shows inline in its own section, pinned to the commit; another
  // member's link to it stays text, as its own stage may not change it.
  assert.match(
    comment,
    /The test member: done\n\nTested it, beside the hero \(assets\/hero\.png\)\.\n/,
  );
  assert.doesNotMatch(comment, /beside the hero \(assets\/hero\.png\)\.\n\nThe image stage/);
  assert.ok(
    comment.includes(
      `##### The image member: done\n\nDrew ![the hero](https://forge.test/o/r/raw/${head}/assets/hero.png) as SVG, rendered to PNG.\n\n${warning}`,
    ),
    comment,
  );
});

test("a member without a seat waits for a later run while the other works", async () => {
  const settings = [
    "profiles:",
    "  - name: tester",
    "    stages: [test]",
    "    max-tasks: 1",
    "    model: c/d",
    "    concurrency: 1",
    "  - name: others",
    "    stages: [plan, route, web, design, code, review, merge]",
    "    model: a/b",
    "    concurrency: 3",
  ].join("\n");
  const platform = new FakePlatform({
    ".codeman/settings.yml": `${settings}\n`,
    ...teamPipeline(),
  });
  const store = new MemoryStore();
  // Another task holds tester's one instance: an open run of its key in the ledger.
  const layer = parseSettings(settings);
  assert.ok(layer.ok);
  const served = servedCounts([layer.value], "test");
  assert.ok(served.ok);
  const key = served.value.find((count) => count.profile === "tester")?.key ?? "";
  const busy = {
    op: "set" as const,
    path: "organizations/o/runs/49-1-9",
    fields: {
      repository: "o/r",
      task: 9,
      workflowRun: "49",
      attempt: 1,
      month: new Date().toISOString().slice(0, 7),
      status: "open",
      pickedAt: new Date(),
      reservedAt: new Date(),
      expiresAt: new Date(Date.now() + 3_600_000),
      limit: 1,
      stage: "test",
      model: "c/d",
      provider: "openrouter",
      profile: "tester",
      key,
    },
  };
  await store.write([busy]);
  const { issue, run } = await atTheTeam(platform, "51", store);
  const team = await run.team((base) =>
    teamResult(
      base,
      {
        merge: { output: { status: "done", summary: "Integrated the code member." } },
        code: {
          output: { status: "done", summary: "Added the limiter.", commitMessage: "Add a limiter" },
          commit: "code",
        },
      },
      [
        {
          name: "code",
          parents: [base],
          author: "code",
          message: "Add a limiter",
          files: { "src/limit.ts": "x\n" },
        },
      ],
    ),
  );
  assert.match(
    team.started.logged("info").join("\n"),
    /build team's test member waits for a later run/,
  );
  assert.equal(team.applied?.outputs.status, "partial");
  // The code member's work is on the branch; the task stays at the team, for the test member.
  const kept = record(platform, issue);
  assert.equal(platform.file(kept?.branch ?? "", "src/limit.ts"), "x\n");
  assert.deepEqual(stateLabels(platform, issue), ["codeman:build"]);
  assert.deepEqual(kept?.nodes?.build?.members, { code: "done", test: "waiting" });
  assert.deepEqual(kept?.next, ["build", "review"]);
  assert.match(
    platform.botComments(issue).at(-1) ?? "",
    /The test member: waiting[\s\S]*No seat served it/,
  );
  assert.equal(team.released?.outputs["goes-on"], "false");
  assert.deepEqual(await claimsOf(run.store, "o/r", new Date()), []);

  // The seat is free in the next run: the team resumes with the test member alone.
  await store.write([{ op: "delete", path: busy.path }]);
  const next = new Run(platform, "52", store);
  const picked = await next.select();
  assert.match(picked.outputs.tasks ?? "", /"node":"build"/);
  const resumed = await next.team((base) =>
    teamResult(
      base,
      {
        merge: { output: { status: "done", summary: "Integrated the test member." } },
        test: {
          output: { status: "done", summary: "Tested it.", commitMessage: "Test the limiter" },
          commit: "test",
        },
      },
      [
        {
          name: "test",
          parents: [base],
          author: "test",
          message: "Test the limiter",
          files: { "test/x.test.ts": "t\n" },
        },
      ],
    ),
  );
  assert.match(
    resumed.started.logged("info").join("\n"),
    /build team's code member rests: it ended done/,
  );
  assert.deepEqual(
    (JSON.parse(resumed.started.outputs.agents ?? "[]") as { stage: string }[]).map(
      (one) => one.stage,
    ),
    ["merge", "test"],
  );
  assert.equal(resumed.applied?.outputs.status, "done");
  assert.deepEqual(stateLabels(platform, issue), ["codeman:reviewing"]);
});

test("three members and the merge agent, on one pod profile of capacity 1 and `concurrency: 1`, share one pod", async () => {
  const settings = [
    "profiles:",
    "  - name: gpu",
    "    stages: [plan, route, web, design, code, test, review, merge]",
    "    provider: runpod-pod",
    '    gpu: "GPU A"',
    "    model: qwen3-coder:30b",
    "    max-tasks: 1",
    "    concurrency: 1",
  ].join("\n");
  const platform = new FakePlatform({
    ".codeman/settings.yml": `${settings}\n`,
    ...teamPipeline("design code test"),
  });
  const { run } = await atTheTeam(platform, "56", undefined, ["design", "code", "test"], ["web"]);
  const team = await run.team((base) =>
    teamResult(
      base,
      {
        merge: { output: { status: "done", summary: "Integrated." } },
        design: { output: { status: "done", summary: "Drew it.", commitMessage: "Draw it" } },
        code: { output: { status: "done", summary: "Built it.", commitMessage: "Build it" } },
        test: { output: { status: "done", summary: "Tested it.", commitMessage: "Test it" } },
      },
      [],
    ),
  );
  // The merge agent takes the one pod `concurrency` allows; the members join it, without seats.
  const agents = JSON.parse(team.started.outputs.agents ?? "[]") as {
    stage: string;
    inference: string;
  }[];
  assert.deepEqual(
    agents.map((agent) => [agent.stage, (JSON.parse(agent.inference) as InferenceChoice).profile]),
    [
      ["merge", "gpu"],
      ["design", "gpu"],
      ["code", "gpu"],
      ["test", "gpu"],
    ],
  );
  assert.equal(
    new Set(
      agents.map((agent) => (JSON.parse(agent.inference) as InferenceChoice).concurrency?.key),
    ).size,
    1,
    "one key, so one pod",
  );
  assert.doesNotMatch(team.started.logged("info").join("\n"), /waits for a later run/);
  assert.deepEqual(
    run.inference.opened.map((one) => one.agent),
    ["merge", "design", "code", "test"],
  );
});

test("members on two profiles: each profile counts the task once", async () => {
  const settings = [
    "profiles:",
    "  - name: tester",
    "    stages: [test]",
    "    model: c/d",
    "    concurrency: 1",
    "  - name: others",
    "    stages: [plan, route, web, design, code, review, merge]",
    "    model: a/b",
    "    concurrency: 1",
  ].join("\n");
  const platform = new FakePlatform({
    ".codeman/settings.yml": `${settings}\n`,
    ...teamPipeline("design code test"),
  });
  const { run } = await atTheTeam(platform, "57", undefined, ["design", "code", "test"], ["web"]);
  const team = await run.team((base) =>
    teamResult(
      base,
      {
        merge: { output: { status: "done", summary: "Integrated." } },
        design: { output: { status: "done", summary: "Drew it.", commitMessage: "Draw it" } },
        code: { output: { status: "done", summary: "Built it.", commitMessage: "Build it" } },
        test: { output: { status: "done", summary: "Tested it.", commitMessage: "Test it" } },
      },
      [],
    ),
  );
  const agents = JSON.parse(team.started.outputs.agents ?? "[]") as {
    stage: string;
    inference: string;
  }[];
  assert.deepEqual(
    agents.map((agent) => [agent.stage, (JSON.parse(agent.inference) as InferenceChoice).profile]),
    [
      ["merge", "others"],
      ["design", "others"],
      ["code", "others"],
      ["test", "tester"],
    ],
  );
  // Each profile's one instance holds the task once: every key opened.
  assert.equal(team.opened?.outputs.status, "opened");
  const keys = JSON.parse(team.opened?.outputs.keys ?? "{}") as Record<string, { status: string }>;
  assert.deepEqual(
    Object.values(keys).map((key) => key.status),
    ["opened", "opened", "opened", "opened"],
  );
});

/** Each agent's profile, as `team-start` admitted it. */
function agentProfiles(started: FakeRuntime): [string, string | undefined][] {
  const agents = JSON.parse(started.outputs.agents ?? "[]") as {
    stage: string;
    inference: string;
  }[];
  return agents.map((agent) => [
    agent.stage,
    (JSON.parse(agent.inference) as InferenceChoice).profile,
  ]);
}

/** A profile for each size of node: single stages and small teams, and larger teams. */
const BY_SIZE = [
  "profiles:",
  "  - name: small-gpu",
  "    max-stages: 3",
  "    model: a/b",
  "  - name: big-gpu",
  "    min-stages: 4",
  "    model: c/d",
].join("\n");

const allDone = {
  merge: { output: { status: "done", summary: "Integrated." } },
  design: { output: { status: "done", summary: "Drew it.", commitMessage: "Draw it" } },
  code: { output: { status: "done", summary: "Built it.", commitMessage: "Build it" } },
  test: { output: { status: "done", summary: "Tested it.", commitMessage: "Test it" } },
};

test("a team's size picks its profile: 2 members and the merge agent on one, 3 on another", async () => {
  // The route chooses 2 of the team's 3 members: 3 stages at once.
  const small = new FakePlatform({
    ".codeman/settings.yml": `${BY_SIZE}\n`,
    ...teamPipeline("design code test"),
  });
  const two = await atTheTeam(small, "58", undefined, ["design", "code"], ["web"]);
  const { test: _test, ...twoDone } = allDone;
  const smallTeam = await two.run.team((base) => teamResult(base, twoDone, []));
  assert.match(
    smallTeam.started.logged("info").join("\n"),
    /test member rests: the route did not choose it/,
  );
  assert.deepEqual(agentProfiles(smallTeam.started), [
    ["merge", "small-gpu"],
    ["design", "small-gpu"],
    ["code", "small-gpu"],
  ]);
  // The route chooses all 3: 4 stages at once.
  const big = new FakePlatform({
    ".codeman/settings.yml": `${BY_SIZE}\n`,
    ...teamPipeline("design code test"),
  });
  const three = await atTheTeam(big, "59", undefined, ["design", "code", "test"], ["web"]);
  const bigTeam = await three.run.team((base) => teamResult(base, allDone, []));
  assert.deepEqual(agentProfiles(bigTeam.started), [
    ["merge", "big-gpu"],
    ["design", "big-gpu"],
    ["code", "big-gpu"],
    ["test", "big-gpu"],
  ]);
  assert.match(
    bigTeam.started.logged("info").join("\n"),
    /#1's build team's test member is admitted on profile `big-gpu`, with model c\/d\./,
  );
});

test("a merge agent served by another profile still counts among the team's stages", async () => {
  const settings = [
    "profiles:",
    "  - name: merger",
    "    stages: [merge]",
    "    model: e/f",
    "  - name: small-gpu",
    "    max-stages: 3",
    "    model: a/b",
    "  - name: big-gpu",
    "    min-stages: 4",
    "    model: c/d",
  ].join("\n");
  const platform = new FakePlatform({
    ".codeman/settings.yml": `${settings}\n`,
    ...teamPipeline("design code test"),
  });
  const { run } = await atTheTeam(platform, "60", undefined, ["design", "code", "test"], ["web"]);
  const team = await run.team((base) => teamResult(base, allDone, []));
  assert.deepEqual(agentProfiles(team.started), [
    ["merge", "merger"],
    ["design", "big-gpu"],
    ["code", "big-gpu"],
    ["test", "big-gpu"],
  ]);
});

test("a team that no settings serve at its size stops, and the next run blocks the task", async () => {
  const settings = ["profiles:", "  - name: small-gpu", "    max-stages: 3", "    model: a/b"];
  const platform = new FakePlatform({
    ".codeman/settings.yml": `${settings.join("\n")}\n`,
    ...teamPipeline("design code test"),
  });
  const { issue, run } = await atTheTeam(
    platform,
    "61",
    undefined,
    ["design", "code", "test"],
    ["web"],
  );
  const team = await run.team((base) => teamResult(base, allDone, []));
  assert.equal(team.started.outputs.works, "false", "the team does not start");
  assert.equal(team.started.outputs.chain, "true", "the next run starts");
  assert.match(
    team.started.logged("info").join("\n"),
    /#1's build team's merge agent has no settings that serve it with 4 stages at once/,
  );
  const next = new Run(platform, "62");
  const selected = await next.select();
  assert.deepEqual(JSON.parse(selected.outputs.tasks ?? "[]"), [], "nothing starts");
  assert.ok(stateLabels(platform, issue).includes("codeman:blocked"));
  const panel = platform.botComments(issue).find((body) => body.includes("codeman:status")) ?? "";
  assert.match(
    panel,
    /No settings apply to the merge agent of the `build` team, which runs 4 stages at once with its merge agent/,
  );
  assert.match(
    selected.logged("warning").join("\n"),
    /no settings apply to the build team's merge agent with 4 stages at once; blocked\./,
  );
});

test("a route that cannot be used blocks the task: the dynamic team runs no member and no merge agent", async () => {
  const path = ".ci/workflows/codeman-task.yml";
  const files = teamPipeline();
  const dynamic = (files[path] ?? "").replace(
    "stages: code test",
    `stages: \${{ needs.route.outputs.stages }}`,
  );
  assert.notEqual(dynamic, files[path]);
  const platform = new FakePlatform({
    ".codeman/settings.yml": TEAM_SETTINGS,
    ...files,
    [path]: dynamic,
  });
  platform.maintainers.add("alice");
  const issue = platform.openIssue("alice", "Add a limiter", "Limit requests.");
  const planning = new Run(platform, "710");
  await planning.select();
  const { planPath } = readTask(new FakeRuntime({ inputs: { workdir, task: "1" } }));
  await planning.work(
    "plan",
    { summary: "Adds a limiter.", decisions: [] },
    { [planPath]: "# Plan\n" },
  );
  const run = new Run(platform, "71");
  await run.select();
  await run.idle("plan");
  // A route without review cannot be used.
  const routed = await run.work("route", {
    status: "done",
    summary: "Code alone.",
    route: [{ stage: "code", brief: "Brief for code." }],
    skipped: [],
  });
  assert.equal(routed.outputs.continues, "false");
  assert.equal(routed.outputs.stages, undefined);
  assert.deepEqual(stateLabels(platform, issue), ["codeman:blocked"]);
  for (const stage of ["web", "design"]) await run.idle(stage);

  const team = await run.team(() => assert.fail("no agent of the team runs"), "");
  assert.equal(team.started.outputs.works, "false", "the team does not start");
  assert.equal(team.started.outputs.agents, undefined, "no member and no merge agent");
  assert.match(team.started.logged("info").join("\n"), /the route did not choose it/);
  assert.deepEqual(record(platform, issue)?.next?.[0], "route", "it resumes at the route");
  assert.match(platform.botComments(issue).at(-1) ?? "", /so the task is blocked/);
});

test("a member asking for decisions waits for the answers while the other's work is kept", async () => {
  const platform = new FakePlatform({
    ".codeman/settings.yml": TEAM_SETTINGS,
    ...teamPipeline("design code test"),
  });
  const { issue, run } = await atTheTeam(platform, "53", undefined, ["design", "code"], ["web"]);
  const decision = {
    id: 1,
    title: "Unit",
    question: "Per second or per minute?",
    options: [
      { key: "a", label: "Second" },
      { key: "b", label: "Minute" },
    ],
    recommendation: "b",
  };
  const team = await run.team((base) =>
    teamResult(
      base,
      {
        merge: { output: { status: "done", summary: "Integrated the code member." } },
        code: {
          output: { status: "done", summary: "Added the limiter.", commitMessage: "Add a limiter" },
          commit: "code",
        },
        design: {
          output: { status: "decisions", summary: "Needs a unit.", decisions: [decision] },
        },
      },
      [
        {
          name: "code",
          parents: [base],
          author: "code",
          message: "Add a limiter",
          files: { "src/limit.ts": "x\n" },
        },
      ],
    ),
  );
  assert.equal(team.applied?.outputs.status, "decisions");
  assert.deepEqual(stateLabels(platform, issue), ["codeman:awaiting-decision"]);
  const asked = record(platform, issue);
  assert.equal(platform.file(asked?.branch ?? "", "src/limit.ts"), "x\n");
  assert.equal(asked?.decisions.at(-1)?.title, "Unit");
  assert.deepEqual(asked?.nodes?.build?.members, { design: "decisions", code: "done" });
  // The next round runs the design member alone: the code member is done in it.
  const flow = readTask(new FakeRuntime({ inputs: { workdir, task: "1" } })).flow;
  assert.deepEqual(roundMembers(flow, "build", asked, "").members, ["design"]);
  // So it runs 2 stages at once, the merge agent's included: a profile for teams of 3 or more
  // serves neither.
  const sized = (text: string) => {
    const file = parseSettings(text);
    assert.ok(file.ok, file.ok ? "" : file.error);
    return [{}, {}, file.ok ? file.value : {}];
  };
  const upToTwo = sized("profiles:\n  - name: small\n    max-stages: 2\n    model: a/b");
  assert.equal(unservedAgent(upToTwo, flow, "build", asked), undefined);
  const threeOrMore = sized("profiles:\n  - name: big\n    min-stages: 3\n    model: a/b");
  assert.deepEqual(unservedAgent(threeOrMore, flow, "build", asked), {
    team: "build",
    stage: "merge",
    count: 2,
  });
});

test("a conflict the merge agent resolved lands as a merge commit with both parents", async () => {
  const platform = new FakePlatform({ ".codeman/settings.yml": TEAM_SETTINGS, ...teamPipeline() });
  const { issue, run } = await atTheTeam(platform, "54");
  const team = await run.team((base) =>
    teamResult(
      base,
      {
        merge: { output: { status: "done", summary: "Resolved the conflict in src/limit.ts." } },
        code: {
          output: { status: "done", summary: "Limit 10.", commitMessage: "Limit to 10" },
          commit: "code",
        },
        test: {
          output: { status: "done", summary: "Limit 20.", commitMessage: "Limit to 20" },
          commit: "test",
        },
      },
      [
        {
          name: "code",
          parents: [base],
          author: "code",
          message: "Limit to 10",
          files: { "src/limit.ts": "10\n" },
        },
        {
          name: "test",
          parents: [base],
          author: "test",
          message: "Limit to 20",
          files: { "src/limit.ts": "20\n" },
        },
        {
          name: "merge",
          parents: ["code", "test"],
          author: "merge",
          message: "Keep the code member's limit\n\nThe test member's limit was a guess.",
          files: { "src/limit.ts": "10 // tested\n" },
        },
      ],
    ),
  );
  assert.equal(team.applied?.outputs.status, "done");
  const branch = record(platform, issue)?.branch ?? "";
  const head = platform.commits.get(platform.branches.get(branch) ?? "");
  assert.match(head?.message ?? "", /^Keep the code member's limit\n\nThe test member's limit/);
  assert.ok(head?.parent && head.mergeParent);
  assert.equal(platform.file(branch, "src/limit.ts"), "10 // tested\n");
});

test("a team node is read from the pipeline with its members", () => {
  const files = teamPipeline();
  const read = readPipeline(
    files[".ci/workflows/codeman-task.yml"] ?? "",
    ".ci/workflows/codeman-task.yml",
    undefined,
  );
  assert.ok(read.ok, read.ok ? "" : read.errors.join("\n"));
});
