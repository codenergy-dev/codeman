import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { COMMIT_PLACEHOLDER, TEMPLATE_VERSION } from "./action.ts";
import { ACCOUNTS, PROVIDERS } from "./inference/providers.ts";
import { renamedSetting } from "./settings.ts";
import { select as selectStep } from "./steps/select.ts";
import { FakePlatform, fakeServices } from "./testing/fake-platform.ts";
import { FakeRuntime } from "./testing/fake-runtime.ts";
import { parseYaml, type YamlNode } from "./yaml.ts";

/**
 * Checks how the workflow files fit together: a repository's `codeman.yml` calls Codeman's
 * `select.yml`, then its pipeline, `codeman-task.yml`, once per task, whose nodes each call
 * Codeman's `stage.yml`; and each of Codeman's jobs keeps the secrets and permissions it had
 * before parallel tasks. The files are read by indentation, and the pipeline, whose nodes share
 * their permissions and secrets through anchors, with Codeman's own YAML reader.
 */
const caller = readFileSync("templates/codeman.yml", "utf8");
const pipeline = readFileSync("templates/codeman-task.yml", "utf8");
const select = readFileSync(".github/workflows/select.yml", "utf8");
const task = readFileSync(".github/workflows/stage.yml", "utf8");
const team = readFileSync(".github/workflows/team.yml", "utf8");

/** A node of the pipeline as plain data, its aliases read. */
function node(id: string): Record<string, unknown> {
  const parsed = parseYaml(pipeline);
  assert.ok(parsed.ok);
  const plain = (value: YamlNode): unknown =>
    value.kind === "scalar"
      ? value.text
      : value.kind === "list"
        ? value.items.map(plain)
        : Object.fromEntries(value.entries.map((entry) => [entry.key, plain(entry.value)]));
  const jobs = plain(parsed.value) as { jobs: Record<string, Record<string, unknown>> };
  const found = jobs.jobs[id];
  assert.ok(found, `no node ${id}`);
  return found;
}

/**
 * The pipeline's nodes, in order: plan, route, the merge check and resolve-conflicts, a dynamic
 * team, docs, review and preview (decision 9 of the plan for media stages in teams).
 */
const NODES = [
  "plan",
  "route",
  "merge-check",
  "resolve-conflicts",
  "build",
  "docs",
  "review",
  "preview",
];
/** The nodes that share the anchors' permissions and secrets: all but the check. */
const AGENT_NODES = NODES.filter((id) => id !== "merge-check");
/** The workflow each node calls. */
const WORKFLOW: Record<string, string> = {
  ...Object.fromEntries(NODES.map((id) => [id, "stage.yml"])),
  "merge-check": "check.yml",
  build: "team.yml",
};

/** The lines under the key at `path`, each key found below the one before it. */
function block(text: string, path: readonly string[]): string[] {
  let lines = text.split("\n");
  for (const key of path) {
    const index = lines.findIndex((line) => new RegExp(`^\\s*${key}:`).test(line));
    assert.ok(index >= 0, `no ${path.join(".")}`);
    const indent = /^\s*/.exec(lines[index] ?? "")?.[0].length ?? 0;
    const end = lines.findIndex(
      (line, at) =>
        at > index && line.trim() !== "" && (/^\s*/.exec(line)?.[0].length ?? 0) <= indent,
    );
    lines = lines.slice(index + 1, end < 0 ? undefined : end);
  }
  return lines;
}

/** The keys right under `path`, with their values. */
function entries(text: string, path: readonly string[]): Map<string, string> {
  const lines = block(text, path).filter((line) => line.trim() && !line.trim().startsWith("#"));
  const indent = Math.min(...lines.map((line) => /^\s*/.exec(line)?.[0].length ?? 0));
  const found = new Map<string, string>();
  for (const line of lines) {
    const match = new RegExp(`^ {${indent}}([\\w-]+):\\s*(.*)$`).exec(line);
    if (match?.[1]) found.set(match[1], match[2] ?? "");
  }
  return found;
}

/** The secrets a job references. */
function secretsOf(text: string, job: string): string[] {
  const names = block(text, ["jobs", job])
    .join("\n")
    .matchAll(/secrets\.([A-Z_]+)/g);
  return [...new Set([...names].map((match) => match[1] ?? ""))].sort();
}

/** The input of `step` in a job, with its value. */
function stepInput(text: string, job: string, input: string): string | undefined {
  const line = block(text, ["jobs", job]).find((entry) => new RegExp(`^\\s*${input}:`).test(entry));
  return line?.slice(line.indexOf(":") + 1).trim();
}

const workdir = mkdtempSync(join(tmpdir(), "codeman-templates-"));
after(() => rmSync(workdir, { recursive: true, force: true }));

/** The task's fields that a file reads from its `task` input. */
function taskFields(text: string): string[] {
  const names = text.matchAll(/fromJSON\(inputs\.task\)\.([a-z-]+)/g);
  return [...new Set([...names].map((match) => match[1] ?? ""))].sort();
}

test("the run calls the pipeline per task with select's task as JSON, whose nodes call Codeman's stage", async () => {
  assert.deepEqual([...entries(caller, ["jobs"]).keys()], ["select", "task"]);
  const call = entries(caller, ["jobs", "task"]);
  assert.equal(call.get("uses"), "./.github/workflows/codeman-task.yml");
  assert.equal(call.get("needs"), "select");
  assert.equal(
    call.get("if"),
    "needs.select.outputs.tasks != '' && needs.select.outputs.tasks != '[]'",
  );
  assert.equal(call.get("secrets"), "inherit");
  assert.equal(call.get("name"), `"#\${{ matrix.task.number }} \${{ matrix.task.title }}"`);
  assert.deepEqual(
    entries(caller, ["jobs", "task", "strategy"]),
    new Map([
      ["fail-fast", "false"],
      ["matrix", ""],
    ]),
  );
  assert.equal(
    entries(caller, ["jobs", "task", "strategy", "matrix"]).get("task"),
    `\${{ fromJSON(needs.select.outputs.tasks) }}`,
  );
  assert.deepEqual(
    entries(caller, ["jobs", "task", "with"]),
    new Map([["task", `\${{ toJSON(matrix.task) }}`]]),
  );

  // The pipeline passes the task on as it is, to each node in order, with the triggers on plan
  // and route: the team runs the stages the route chose, after the merge check and
  // resolve-conflicts.
  assert.deepEqual([...entries(pipeline, ["on", "workflow_call", "inputs"]).keys()], ["task"]);
  assert.deepEqual([...entries(pipeline, ["jobs"]).keys()], NODES);
  for (const [index, id] of NODES.entries()) {
    const job = node(id);
    assert.equal(
      job.uses,
      `codenergy-dev/codeman/.github/workflows/${WORKFLOW[id]}@${COMMIT_PLACEHOLDER}`,
    );
    const needs = id === "build" ? ["route", "resolve-conflicts"] : NODES[index - 1];
    assert.deepEqual(job.needs, index === 0 ? undefined : needs, id);
    const entry = { plan: "new replan", route: "decisions fix changes" }[id];
    const inputs =
      id === "merge-check"
        ? { check: "merge" }
        : id === "build"
          ? { team: "build", stages: `\${{ needs.route.outputs.stages }}` }
          : {
              stage: id,
              ...(entry ? { entry } : {}),
              ...(id === "resolve-conflicts"
                ? { when: `\${{ fromJSON(needs.merge-check.outputs.result).conflicts }}` }
                : {}),
            };
    assert.deepEqual(job.with, { task: `\${{ inputs.task }}`, ...inputs }, id);
  }
  // The secrets and permissions, written once with anchors; the check asks for its own.
  assert.match(pipeline, /^ {4}secrets: &codeman$/m);
  assert.equal(pipeline.match(/^ {4}secrets: \*codeman$/gm)?.length, AGENT_NODES.length - 1);
  assert.match(pipeline, /^ {4}permissions: &permissions$/m);
  assert.equal(
    pipeline.match(/^ {4}permissions: \*permissions$/gm)?.length,
    AGENT_NODES.length - 1,
  );
  assert.deepEqual(
    [...entries(task, ["on", "workflow_call", "inputs"]).keys()],
    [
      "task",
      "stage",
      "entry",
      "setup",
      "runner",
      "instructions",
      "changes",
      "when",
      "before",
      "after",
      "after-attempts",
      "hook-minutes",
    ],
  );
  // Each node's outputs: its status or idle, its result, recorded when it did not work, and a
  // route's chosen stages, for a dynamic team.
  assert.deepEqual(
    [...entries(task, ["on", "workflow_call", "outputs"]).keys()],
    ["status", "result", "stages"],
  );
  const outputs = block(task, ["on", "workflow_call", "outputs"]).join("\n");
  assert.match(
    outputs,
    /jobs\.start\.outputs\.works == 'true' && \(jobs\.apply\.outputs\.status \|\| 'failed'\) \|\| 'idle'/,
  );
  assert.match(
    outputs,
    /jobs\.apply\.outputs\.result \|\| fromJSON\(inputs\.task\)\.results\[inputs\.stage\] \|\| '\{\}'/,
  );
  // The setup action and the runner, shown in the commented single-stage node.
  assert.match(pipeline, /^ {2}# {5}# setup: \.github\/actions\/codeman-setup$/m);
  assert.match(pipeline, /^ {2}# {5}# runner: ubuntu-26\.04-arm$/m);

  // Each field stage.yml reads is one of select's, which also gives the title for the job's
  // name, the action for settle and the logs, and the stage and whether it runs an agent.
  const platform = new FakePlatform({ ".codeman/settings.yml": "model: a/b\n" });
  platform.maintainers.add("alice");
  platform.openIssue("alice", "Add a cache", "Cache responses.");
  const runtime = new FakeRuntime({ inputs: { workdir } });
  await selectStep(fakeServices(platform, runtime));
  const [first] = JSON.parse(runtime.outputs.tasks ?? "") as Record<string, string>[];
  // The run's fields, which a node's start passes on when select admitted it, or computes.
  const run = [
    "base-sha",
    "task-budget",
    "monthly-budget",
    "organization-monthly-budget",
    "inference",
    "agent-job-minutes",
    "ledger-run",
  ];
  assert.deepEqual(
    Object.keys(first ?? {}).sort(),
    [...taskFields(task), ...run, "title", "action", "stage", "needs-agent", "node"].sort(),
  );
  // stage.yml's jobs read them from start's outputs, never from the task.
  for (const name of run) {
    assert.ok(!taskFields(task).includes(name), name);
    assert.equal(
      entries(task, ["jobs", "start", "outputs"]).get(name),
      `\${{ steps.codeman.outputs.${name} }}`,
      name,
    );
  }
  assert.equal(first?.node, "plan");
  assert.equal(first?.number, "1");
  assert.equal(first?.title, "Add a cache");
});

test("select calls Codeman's select.yml with the App's key only, whose outputs give the tasks", () => {
  assert.equal(
    entries(caller, ["jobs", "select"]).get("uses"),
    `codenergy-dev/codeman/.github/workflows/select.yml@${COMMIT_PLACEHOLDER}`,
  );
  assert.deepEqual(
    entries(caller, ["jobs", "select", "with"]),
    new Map([["template-version", `"${TEMPLATE_VERSION}"`]]),
  );
  assert.deepEqual(
    entries(caller, ["jobs", "select", "secrets"]),
    new Map([["CODEMAN_GITHUB_APP_PRIVATE_KEY", `\${{ secrets.CODEMAN_GITHUB_APP_PRIVATE_KEY }}`]]),
  );
  assert.deepEqual(
    [...entries(select, ["on", "workflow_call", "secrets"]).keys()],
    ["CODEMAN_GITHUB_APP_PRIVATE_KEY"],
  );
  const outputs = block(select, ["on", "workflow_call", "outputs"]).join("\n");
  assert.deepEqual(
    [...entries(select, ["on", "workflow_call", "outputs"]).keys()],
    ["action", "tasks"],
  );
  assert.match(outputs, /value: \$\{\{ jobs\.select\.outputs\.action \}\}/);
  assert.match(outputs, /value: \$\{\{ jobs\.select\.outputs\.tasks \}\}/);
  // A manual run's inputs reach select from the caller's event.
  for (const name of ["model", "task-budget", "monthly-budget", "max-runs", "batch"]) {
    assert.equal(stepInput(select, "select", name), `\${{ github.event.inputs.${name} }}`, name);
    assert.ok(entries(caller, ["on", "workflow_dispatch", "inputs"]).has(name), name);
  }
});

test("the agent job's timeout comes from the settings, and open-key reserves past it", () => {
  assert.equal(
    entries(task, ["jobs", "agent"]).get("timeout-minutes"),
    `\${{ fromJSON(needs.start.outputs.agent-job-minutes) }}`,
  );
  assert.equal(
    stepInput(task, "open-key", "agent-job-minutes"),
    `\${{ needs.start.outputs.agent-job-minutes }}`,
  );
  // The agent's time is a setting the agent step reads from the task, not an input.
  assert.equal(stepInput(task, "agent", "agent-minutes"), undefined);
  assert.doesNotMatch(readFileSync("action.yml", "utf8"), /^ {2}agent-minutes:$/m);
});

test("each job keeps the secrets it had before parallel tasks, and the agent job its permissions", () => {
  const declared = entries(task, ["on", "workflow_call", "secrets"]);
  assert.deepEqual(
    [...entries(team, ["on", "workflow_call", "secrets"]).keys()].sort(),
    [...declared.keys()].sort(),
  );
  // The check node uses no secret.
  assert.equal(node("merge-check").secrets, undefined);
  for (const id of AGENT_NODES) {
    const passed = node(id).secrets as Record<string, string>;
    assert.deepEqual(Object.keys(passed).sort(), [...declared.keys()].sort());
    for (const [name, value] of Object.entries(passed)) {
      assert.equal(value, `\${{ secrets.${name} }}`);
    }
  }

  const expected: Record<string, string[]> = {
    // Its App token reads the task, and sets a later node's state label.
    start: ["CODEMAN_GITHUB_APP_PRIVATE_KEY"],
    "open-key": [
      "CODEMAN_KEY_ENCRYPTION_SECRET",
      "CODEMAN_OPENROUTER_MANAGEMENT_KEY",
      "CODEMAN_RUNPOD_API_KEY",
      "CODEMAN_SALAD_API_KEY",
    ],
    agent: ["CODEMAN_KEY_ENCRYPTION_SECRET", "CODEMAN_RUNPOD_SERVERLESS_KEY"],
    "close-key": [
      "CODEMAN_OPENROUTER_MANAGEMENT_KEY",
      "CODEMAN_RUNPOD_API_KEY",
      "CODEMAN_SALAD_API_KEY",
    ],
    apply: ["CODEMAN_GITHUB_APP_PRIVATE_KEY"],
    "release-pod": ["CODEMAN_RUNPOD_API_KEY", "CODEMAN_SALAD_API_KEY"],
    "next-run": [],
  };
  assert.deepEqual([...entries(task, ["jobs"]).keys()], Object.keys(expected));
  for (const [job, secrets] of Object.entries(expected)) {
    assert.deepEqual(secretsOf(task, job), secrets, job);
  }
  assert.deepEqual(secretsOf(select, "select"), ["CODEMAN_GITHUB_APP_PRIVATE_KEY"]);
  assert.deepEqual(secretsOf(select, "settle"), ["CODEMAN_GITHUB_APP_PRIVATE_KEY"]);
  assert.deepEqual(secretsOf(select, "dispatch"), ["CODEMAN_GITHUB_APP_PRIVATE_KEY"]);
  assert.deepEqual(secretsOf(select, "forward-review"), []);
  assert.deepEqual(
    [...entries(select, ["jobs"]).keys()],
    ["forward-review", "select", "settle", "dispatch"],
  );

  // No token permissions but the agent job's, and the store's OIDC token, which the call grants
  // at most.
  for (const text of [select, task, pipeline]) assert.match(text, /^permissions: \{\}$/m);
  const read = new Map([
    ["contents", "read"],
    ["actions", "read"],
    ["issues", "read"],
    ["pull-requests", "read"],
  ]);
  // next-run starts workflows: the call grants actions: write, which only that job asks for.
  const most = new Map([...read, ["actions", "write"], ["id-token", "write"]]);
  for (const id of AGENT_NODES) {
    assert.deepEqual(new Map(Object.entries(node(id).permissions as object)), most, id);
  }
  // The caller also grants what a check node's jobs read: check runs and commit statuses.
  assert.deepEqual(
    entries(caller, ["permissions"]),
    new Map([...most, ["checks", "read"], ["statuses", "read"]]),
  );
  // The check node asks for those, without issues: read.
  assert.deepEqual(
    new Map(Object.entries(node("merge-check").permissions as object)),
    new Map([
      ["contents", "read"],
      ["actions", "write"],
      ["pull-requests", "read"],
      ["checks", "read"],
      ["statuses", "read"],
      ["id-token", "write"],
    ]),
  );
  assert.ok(!entries(caller, ["jobs", "select"]).has("permissions"));
  assert.ok(!entries(caller, ["jobs", "task"]).has("permissions"));
  assert.deepEqual(entries(task, ["jobs", "agent", "permissions"]), read);
  assert.ok(!entries(task, ["jobs", "apply"]).has("permissions"));
});

test("each provider's secrets reach the jobs that use them, under the inputs the registry names", () => {
  for (const [name, provider] of Object.entries(PROVIDERS)) {
    const account = ACCOUNTS[provider.account];
    assert.ok(account, name);
    // Pods are also released by release-pod, which opens their account.
    const jobs = ["open-key", "close-key", ...(provider.serves === "pod" ? ["release-pod"] : [])];
    for (const job of jobs) {
      assert.equal(stepInput(task, job, account.input), `\${{ secrets.${account.secret} }}`, job);
      // The values that name the account's resources are variables, not secrets.
      for (const { input, variable } of account.variables ?? []) {
        assert.equal(stepInput(task, job, input), `\${{ vars.${variable} }}`, `${job}: ${input}`);
      }
    }
    for (const { secret, input, job } of provider.secrets) {
      assert.equal(stepInput(task, job, input), `\${{ secrets.${secret} }}`, `${name}: ${job}`);
    }
  }
});

test("the templates and the action name settings only as they are named now", () => {
  const settings = readFileSync("templates/settings.yml", "utf8");
  const action = readFileSync("action.yml", "utf8");
  for (const [file, text] of Object.entries({ caller, pipeline, select, task, settings, action })) {
    const names = [...text.matchAll(/[a-z][a-z-]*[a-z]/g)].map((match) => match[0]);
    const old = names.filter((name) => renamedSetting(name) !== undefined && name !== "inference");
    assert.deepEqual(old, [], file);
  }
  // `inference` is the run's choice between jobs, not a setting; the settings file has none.
  assert.ok(!/^#? ?inference:/m.test(settings));
});

test("only the jobs that use Codeman's store get an OIDC token and the backend's settings", () => {
  const oidc = new Map([["id-token", "write"]]);
  const backend = new Map([
    ["firebase-project", `\${{ vars.CODEMAN_FIREBASE_PROJECT }}`],
    ["workload-identity-provider", `\${{ vars.CODEMAN_WORKLOAD_IDENTITY_PROVIDER }}`],
    ["service-account", `\${{ vars.CODEMAN_SERVICE_ACCOUNT }}`],
  ]);
  const settingsOf = (text: string, job: string) => {
    const lines = block(text, ["jobs", job]).join("\n");
    return new Map([...backend].filter(([name]) => new RegExp(`^\\s+${name}:`, "m").test(lines)));
  };
  const using: [string, string][] = [
    [select, "select"],
    [select, "settle"],
    [task, "start"],
    [task, "open-key"],
    [task, "close-key"],
    [task, "release-pod"],
  ];
  for (const [text, job] of using) {
    // settle and start also start the next run.
    const extra = job === "settle" || job === "start" ? [["actions", "write"] as const] : [];
    assert.deepEqual(
      entries(text, ["jobs", job, "permissions"]),
      new Map([...oidc, ...extra]),
      job,
    );
    const lines = block(text, ["jobs", job]);
    for (const [name, value] of backend) {
      assert.ok(lines.includes(`          ${name}: ${value}`), `${job} passes ${name}`);
    }
  }
  for (const job of ["agent", "apply"]) {
    assert.ok(!block(task, ["jobs", job]).join("\n").includes("id-token"), job);
    assert.deepEqual(settingsOf(task, job), new Map(), job);
  }
  for (const job of ["forward-review", "dispatch"]) {
    assert.ok(!block(select, ["jobs", job]).join("\n").includes("id-token"), job);
  }
  assert.ok(!block(task, ["jobs", "next-run"]).join("\n").includes("id-token"));
  // The run's document in the ledger reaches the jobs that add to it.
  for (const job of ["open-key", "close-key", "release-pod"]) {
    assert.ok(
      block(task, ["jobs", job]).includes(
        `          ledger-run: \${{ needs.start.outputs.ledger-run }}`,
      ),
    );
  }
  assert.ok(
    block(task, ["jobs", "close-key"]).includes(
      `          agent-job-result: \${{ needs.agent.result }}`,
    ),
  );
});

test("each task's jobs read its own context and result, end its claim, and start the next run", () => {
  for (const job of ["open-key", "agent", "apply", "release-pod"]) {
    assert.ok(
      block(task, ["jobs", job]).includes(`          task: \${{ fromJSON(inputs.task).number }}`),
      job,
    );
  }
  const agent = block(task, ["jobs", "agent"]).join("\n");
  const apply = block(task, ["jobs", "apply"]).join("\n");
  assert.match(agent, /name: codeman-result-\$\{\{ fromJSON\(inputs\.task\)\.number \}\}/);
  assert.match(apply, /name: codeman-result-\$\{\{ fromJSON\(inputs\.task\)\.number \}\}/);
  // No artifact marks a task that moved: its own next-run reads apply's output.
  for (const text of [task, select, caller]) assert.ok(!text.includes("codeman-chain-"));

  // release-pod ends the claim at the end of every task's jobs, whatever happened, and releases
  // the kept pod when the task does not go on.
  const release = entries(task, ["jobs", "release-pod"]);
  assert.equal(release.get("needs"), "[start, open-key, close-key, apply]");
  assert.equal(release.get("if"), "always() && needs.start.outputs.works == 'true'");
  assert.equal(
    stepInput(task, "release-pod", "kept-pod"),
    `\${{ needs.close-key.outputs.kept-pod }}`,
  );
  assert.equal(
    stepInput(task, "release-pod", "continues"),
    `\${{ needs.apply.outputs.continues }}`,
  );
  // It keeps the pods only for a next node that runs on their keys.
  for (const [text, job] of [
    [task, "release-pod"],
    [team, "release"],
  ] as const) {
    assert.equal(
      entries(text, ["jobs", "apply", "outputs"]).get("next-keys"),
      `\${{ steps.codeman.outputs.next-keys }}`,
    );
    assert.equal(stepInput(text, job, "next-keys"), `\${{ needs.apply.outputs.next-keys }}`);
  }
  assert.equal(
    entries(task, ["jobs", "release-pod", "outputs"]).get("wanted"),
    `\${{ steps.codeman.outputs.wanted }}`,
  );
  assert.equal(
    entries(task, ["jobs", "release-pod", "outputs"]).get("handed-over"),
    `\${{ steps.codeman.outputs.handed-over }}`,
  );
  // The hand-over gives release-pod no token: the next run's select and dispatch wake the takers.
  assert.deepEqual(
    entries(task, ["jobs", "release-pod", "permissions"]),
    new Map([["id-token", "write"]]),
  );

  // next-run comes after the claim ended, and starts Codeman's workflow when the task moved,
  // another run wanted it, or its pod went to ready tasks, with a manual run's inputs. A task
  // that goes on, whose pod close-key kept, so starts its next run at once. A pod handed over
  // starts it even while the task's leg goes on in this run.
  const next = entries(task, ["jobs", "next-run"]);
  assert.equal(next.get("needs"), "[apply, release-pod]");
  assert.equal(
    next.get("if"),
    "always() && (needs.release-pod.outputs.handed-over == 'true' || (needs.release-pod.outputs.goes-on != 'true' && (needs.apply.outputs.chain == 'true' || needs.release-pod.outputs.wanted == 'true')))",
  );
  assert.equal(
    entries(team, ["jobs", "next-run"]).get("if"),
    "always() && (needs.release.outputs.handed-over == 'true' || (needs.release.outputs.goes-on != 'true' && (needs.apply.outputs.chain == 'true' || needs.release.outputs.wanted == 'true')))",
  );
  assert.deepEqual(
    entries(task, ["jobs", "next-run", "permissions"]),
    new Map([["actions", "write"]]),
  );
  const run = block(task, ["jobs", "next-run"]).join("\n");
  assert.match(
    run,
    /gh workflow run codeman\.yml --repo "\$REPOSITORY" --ref "\$REF" \\\n\s+-f model="\$MODEL" -f task-budget="\$TASK_BUDGET" \\\n\s+-f monthly-budget="\$MONTHLY_BUDGET" -f max-runs="\$MAX_RUNS"/,
  );
  for (const name of ["model", "task-budget", "monthly-budget", "max-runs"]) {
    assert.ok(run.includes(`\${{ github.event.inputs.${name} }}`), name);
  }
  // It says when a pending run waits for select, which this one replaces.
  assert.match(run, /actions\/concurrency_groups\/codeman-select/);
  // Untrusted values reach the shell through the environment only.
  assert.ok(!/run: [^\n]*\$\{\{/.test(run));
});

/** A condition's text, without its layout. */
function condition(lines: readonly string[]): string {
  return lines.join(" ").replace(/\s+/g, " ").replace(/\( /g, "(").replace(/ \)/g, ")").trim();
}

test("issue events start select only for the codeman label, and skipped runs never replace a pending one", () => {
  assert.deepEqual(
    entries(caller, ["on", "issues"]).get("types"),
    "[labeled, unlabeled, closed, reopened]",
  );
  const condition_ = condition(block(select, ["jobs", "select", "if"]));
  assert.match(condition_, /github\.event\.label\.name == 'codeman'/);
  assert.match(condition_, /contains\(github\.event\.issue\.labels\.\*\.name, 'codeman'\)/);
  // One select of a repository at a time: its group is `codeman-select` exactly when it runs;
  // otherwise one of the run's own. No workflow has a group: each task's jobs end on their own.
  for (const text of [caller, pipeline, select, task]) assert.ok(!/^concurrency:/m.test(text));
  const group = condition(block(select, ["jobs", "select", "concurrency", "group"]));
  assert.equal(
    group,
    `\${{ (${condition_}) && 'codeman-select' || format('codeman-skipped-{0}', github.run_id) }}`,
  );
  assert.equal(
    entries(select, ["jobs", "select", "concurrency"]).get("cancel-in-progress"),
    "false",
  );
  // Each task's jobs in a group of their own, which act's schema reads: no `queue`.
  assert.deepEqual(
    entries(caller, ["jobs", "task", "concurrency"]),
    new Map([
      ["group", `codeman-task-\${{ matrix.task.number }}`],
      ["cancel-in-progress", "false"],
    ]),
  );
  for (const text of [caller, pipeline, select, task]) assert.ok(!/^\s+queue:/m.test(text));
  assert.ok(!/^\s+concurrency:/m.test(task) && !/^\s+concurrency:/m.test(pipeline));
  // A dispatched run's batch reaches select, for its log only.
  assert.ok(entries(caller, ["on", "workflow_dispatch", "inputs"]).has("batch"));
});

test("the dispatch job wakes each repository with a token for it alone, that may only start workflows", () => {
  const job = block(select, ["jobs", "dispatch"]).join("\n");
  assert.match(job, /needs: select/);
  assert.equal(entries(select, ["jobs", "dispatch"]).get("permissions"), "{}");
  assert.ok(!job.includes("actions/checkout"), "no checkout");
  assert.ok(!job.includes("id-token"), "no OIDC token");
  assert.ok(!job.includes("codeman/action"), "no Codeman step");
  const token = entries(select, ["jobs", "dispatch", "steps", "with"]);
  assert.deepEqual(
    [...token.keys()].filter((key) => key.startsWith("permission-")),
    ["permission-actions", "permission-metadata"],
  );
  assert.equal(token.get("permission-actions"), "write");
  assert.equal(token.get("permission-metadata"), "read");
  assert.equal(token.get("owner"), `\${{ matrix.owner }}`);
  assert.equal(token.get("repositories"), `\${{ matrix.repository }}`);
  assert.match(job, /uses: actions\/create-github-app-token@[0-9a-f]{40} # v3\.2\.0/);
  assert.match(job, /include: \$\{\{ fromJSON\(needs\.select\.outputs\.dispatches\) \}\}/);
  // Untrusted-looking values reach the shell through the environment only.
  assert.ok(!/\$\{\{ matrix\.[a-z]+ \}\}"/.test(job));
  // Always Codeman's workflow on the default branch: nothing from the board picks the file or ref.
  // The branch comes from REST, which metadata: read allows; gh's own GraphQL read does not.
  assert.match(job, /branch=\$\(gh api "repos\/\$OWNER\/\$REPOSITORY" --jq \.default_branch\)/);
  assert.match(
    job,
    /gh workflow run codeman\.yml --repo "\$OWNER\/\$REPOSITORY" --ref "\$branch" -f batch="\$BATCHES"/,
  );
  assert.equal(job.match(/--ref/g)?.length, 1);
  assert.ok(!/matrix\.(workflow|ref)/.test(job));
  // It logs whether the target's select is busy, which its run waits for.
  assert.match(job, /actions\/concurrency_groups\/codeman-select/);
  assert.ok(!/concurrency_groups\/codeman\b(?!-)/.test(job));
  assert.equal(
    entries(select, ["jobs", "select", "outputs"]).get("dispatches"),
    `\${{ steps.codeman.outputs.dispatches }}`,
  );
});

/** A job's steps, each as its lines, without comments. */
function stepsOf(text: string, job: string): string[][] {
  const steps: string[][] = [];
  for (const line of block(text, ["jobs", job, "steps"])) {
    if (line.trim() === "" || line.trim().startsWith("#")) continue;
    if (line.startsWith("      - ")) steps.push([]);
    steps.at(-1)?.push(line);
  }
  return steps;
}

/** The check of Codeman's commit; stage.yml's also checks that select ran the same commit. */
function check(sameAsSelect: boolean): string[] {
  return [
    "      - name: Check Codeman's commit",
    "        run: |",
    '          if [[ "$WORKFLOW_REPOSITORY" != "codenergy-dev/codeman" || ! "$WORKFLOW_SHA" =~ ^[0-9a-f]{40}$ ]]; then',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the shell's expansion, as the file has it.
    '            echo "::error::Codeman runs only from codenergy-dev/codeman\'s own workflows, at a full commit SHA, but GitHub names this job\'s workflow \\"${WORKFLOW_REPOSITORY:-none}\\" at \\"${WORKFLOW_SHA:-none}\\". GitHub Enterprise Server gives neither."',
    "            exit 1",
    "          fi",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the shell's expansion, as the file has it.
    '          if [[ "${WORKFLOW_REF##*@}" != "$WORKFLOW_SHA" ]]; then',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the shell's expansion, as the file has it.
    '            echo "::warning::Pin codenergy-dev/codeman\'s workflows to a full commit SHA, not to \\"${WORKFLOW_REF##*@}\\": a tag or a branch lets the code that holds your secrets change without you."',
    "          fi",
    ...(sameAsSelect
      ? [
          '          if [[ "$WORKFLOW_SHA" != "$SELECT_SHA" ]]; then',
          // biome-ignore lint/suspicious/noTemplateCurlyInString: the shell's expansion, as the file has it.
          '            echo "::error::One commit of Codeman per run: select ran \\"${SELECT_SHA:-an unknown commit}\\", but this job runs $WORKFLOW_SHA. Pin the same commit in every uses: of codenergy-dev/codeman\'s workflows, in codeman.yml and codeman-task.yml."',
          "            exit 1",
          "          fi",
        ]
      : []),
    '          status=$(gh api "repos/codenergy-dev/codeman/compare/main...$WORKFLOW_SHA" --jq .status) || status=""',
    '          if [[ "$status" != "behind" && "$status" != "identical" ]]; then',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the shell's expansion, as the file has it.
    '            echo "::error::Codeman\'s commit $WORKFLOW_SHA must be a commit of codenergy-dev/codeman\'s main branch, but GitHub compares it with main as \\"${status:-not found}\\"."',
    "            exit 1",
    "          fi",
    "        env:",
    `          WORKFLOW_REPOSITORY: \${{ job.workflow_repository }}`,
    `          WORKFLOW_SHA: \${{ job.workflow_sha }}`,
    `          WORKFLOW_REF: \${{ job.workflow_ref }}`,
    ...(sameAsSelect ? [`          SELECT_SHA: \${{ fromJSON(inputs.task).codeman-commit }}`] : []),
    `          GH_TOKEN: \${{ github.token }}`,
  ];
}
const CHECKOUT = [
  "      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1",
  "        with:",
  `          repository: \${{ job.workflow_repository }}`,
  `          ref: \${{ job.workflow_sha }}`,
  "          path: .codeman/action",
  "          persist-credentials: false",
];
/** The jobs that run Codeman, by file. */
const CODEMAN_JOBS: [string, string, string][] = [
  ["select.yml", "select", select],
  ["select.yml", "settle", select],
  ["stage.yml", "start", task],
  ["stage.yml", "open-key", task],
  ["stage.yml", "agent", task],
  ["stage.yml", "close-key", task],
  ["stage.yml", "apply", task],
  ["stage.yml", "release-pod", task],
  ["team.yml", "start", team],
  ["team.yml", "open-key", team],
  ["team.yml", "agent", team],
  ["team.yml", "close-key", team],
  ["team.yml", "apply", team],
  ["team.yml", "release", team],
];

test("each job runs Codeman from a checkout of its own workflow's commit, checked first", () => {
  for (const [file, job, text] of CODEMAN_JOBS) {
    const steps = stepsOf(text, job);
    const at = steps.findLastIndex((step) => step[0] === "      - uses: ./.codeman/action");
    assert.ok(at >= 2, `${file}: ${job} runs Codeman`);
    // The agent job also runs Codeman's check of the runner first; settle, apply and release.
    assert.equal(
      steps.filter((step) => step.join("\n").includes(".codeman/action")).length,
      job === "agent" || job === "settle" ? 3 : 2,
      `${file}: ${job} checks out and runs Codeman once`,
    );
    const expected = check(text !== select);
    const at_ = steps.findIndex((step) => step[0] === expected[0]);
    assert.deepEqual(steps[at_], expected, `${file}: ${job} checks the commit`);
    assert.deepEqual(steps[at_ + 1], CHECKOUT, `${file}: ${job} checks out right after`);
    assert.ok(at_ + 1 < at, `${file}: ${job} checks out before it runs Codeman`);
    // The values reach the shell through the environment only.
    const script = steps[at_] ?? [];
    assert.ok(
      !script.slice(1, script.indexOf("        env:")).join("\n").includes("${{"),
      `${file}: ${job}`,
    );
    // select's from codeman.yml; each node's from select, in the task.
    const version =
      text !== select
        ? `          template-version: \${{ fromJSON(inputs.task).template-version }}`
        : `          template-version: \${{ inputs.template-version }}`;
    assert.ok(steps[at]?.includes(version), `${file}: ${job} passes the template version`);
  }
  // The agent job checks out the repository first: its checkout cleans the workspace.
  const agent = stepsOf(task, "agent");
  assert.equal(agent[0]?.[0], CHECKOUT[0]);
  assert.ok(!agent[0]?.join("\n").includes("repository:"));
  assert.deepEqual(agent[1], check(true));
});

test("no other job runs Codeman, and the templates pin Codeman's workflows by one placeholder", () => {
  for (const [text, jobs] of [
    [select, ["forward-review", "dispatch"]],
    [task, ["next-run"]],
    [team, ["next-run"]],
  ] as const) {
    for (const job of jobs)
      assert.ok(!block(text, ["jobs", job]).join("\n").includes("codeman/action"), job);
  }
  for (const text of [caller, pipeline, select, task, team]) {
    assert.ok(!text.includes("CODEMAN_COMMIT_SHA"), "no variable");
    assert.ok(!text.includes("codenergy-dev/codeman@"), "no pinned action");
  }
  for (const text of [select, task, team]) {
    assert.equal(
      [...text.matchAll(/uses: \.\/\.codeman\/action$/gm)].length,
      CODEMAN_JOBS.filter(([, , source]) => source === text).length + 1,
    );
  }
  // Each template calls Codeman's workflows only, each at the placeholder, and runs no step.
  const calls = (text: string) => [...text.matchAll(/^\s+uses: (.+)$/gm)].map((one) => one[1]);
  assert.deepEqual(calls(caller), [
    `codenergy-dev/codeman/.github/workflows/select.yml@${COMMIT_PLACEHOLDER}`,
    "./.github/workflows/codeman-task.yml",
  ]);
  assert.deepEqual(
    calls(pipeline),
    NODES.map(
      (id) => `codenergy-dev/codeman/.github/workflows/${WORKFLOW[id]}@${COMMIT_PLACEHOLDER}`,
    ),
  );
  for (const text of [caller, pipeline]) assert.ok(!/^\s+(steps|runs-on):/m.test(text));
  // Codeman's own workflows are called only.
  for (const text of [select, task, team]) {
    assert.deepEqual([...entries(text, ["on"]).keys()], ["workflow_call"]);
  }
  assert.match(readFileSync("action.yml", "utf8"), /^ {2}template-version:$/m);
});

// The sandbox has been reviewed on Ubuntu 24.04 and then 26.04: Codeman's workflows, CI and the
// e2e workflow name the reviewed label, never ubuntu-latest, which moves without a review. See
// docs/plans/2026-11-05-review-codeman-on-ubuntu-26-04.md.
test("Codeman's workflows and the workflows that test the sandbox run on Ubuntu 26.04", () => {
  // The agent job's runner is the pipeline's to choose, ubuntu-26.04 by default; no other job's.
  assert.equal(entries(task, ["jobs", "agent"]).get("runs-on"), `\${{ inputs.runner }}`);
  assert.equal(
    entries(task, ["on", "workflow_call", "inputs", "runner"]).get("default"),
    "ubuntu-26.04",
  );
  const labels = (file: string) =>
    [...readFileSync(file, "utf8").matchAll(/^\s*runs-on:\s*(.+)$/gm)]
      .map((match) => match[1])
      .filter((label) => label !== `\${{ inputs.runner }}`);
  for (const file of [
    ".github/workflows/select.yml",
    ".github/workflows/stage.yml",
    ".github/workflows/team.yml",
    ".github/workflows/ci.yml",
    ".github/workflows/e2e.yml",
  ]) {
    assert.ok(labels(file).length > 0, file);
    for (const label of labels(file)) assert.equal(label, "ubuntu-26.04", file);
  }
});

test("checking Codeman out changes no job's permissions", () => {
  const permissions = (text: string, job: string) => {
    const inline = entries(text, ["jobs", job]).get("permissions");
    if (inline === undefined) return "none";
    return inline === ""
      ? JSON.stringify([...entries(text, ["jobs", job, "permissions"])])
      : inline;
  };
  const expected: [string, string, string][] = [
    [select, "forward-review", '[["actions","write"]]'],
    [select, "select", '[["id-token","write"]]'],
    [select, "settle", '[["id-token","write"],["actions","write"]]'],
    [select, "dispatch", "{}"],
    [task, "start", '[["id-token","write"],["actions","write"]]'],
    [task, "open-key", '[["id-token","write"]]'],
    [
      task,
      "agent",
      '[["contents","read"],["actions","read"],["issues","read"],["pull-requests","read"]]',
    ],
    [task, "close-key", '[["id-token","write"]]'],
    [task, "apply", "none"],
    [task, "release-pod", '[["id-token","write"]]'],
    [task, "next-run", '[["actions","write"]]'],
    // A team's jobs hold what a stage's do.
    [team, "start", '[["id-token","write"],["actions","write"]]'],
    [team, "open-key", '[["id-token","write"]]'],
    [
      team,
      "agent",
      '[["contents","read"],["actions","read"],["issues","read"],["pull-requests","read"]]',
    ],
    [team, "close-key", '[["id-token","write"]]'],
    [team, "apply", "none"],
    [team, "release", '[["id-token","write"]]'],
    [team, "next-run", '[["actions","write"]]'],
  ];
  for (const [text, job, value] of expected) assert.equal(permissions(text, job), value, job);
});

test("the agent job checks its runner, then runs the repository's setup action from the run's commit", () => {
  const steps = stepsOf(task, "agent").map((step) => step.join("\n"));
  const index = (text: string) => steps.findIndex((step) => step.includes(text));
  const checkout = index("path: .codeman/action");
  const check = index("step: check-runner");
  const source = index("path: .codeman/setup-source");
  const run = index("uses: ./.codeman/setup");
  const remove = index("rm -rf .codeman/setup .codeman/setup-source");
  const agent = index("step: agent");
  assert.ok(checkout < check && check < source && source < run && run < remove && remove < agent);
  // Each setup step only when the pipeline names one; the action from the run's commit, which is
  // the default branch's, never the task branch's base, and with a fixed path for uses:.
  for (const at of [source, run, remove, source + 1]) {
    assert.match(steps[at] ?? "", /if: inputs\.setup != ''/);
  }
  assert.match(steps[source] ?? "", /ref: \$\{\{ github\.sha \}\}/);
  assert.match(steps[source] ?? "", /sparse-checkout: \$\{\{ inputs\.setup \}\}/);
  assert.match(steps[source] ?? "", /persist-credentials: false/);
  assert.doesNotMatch(steps[source] ?? "", /base-sha/);
  // The path reaches the shell through the environment only, checked.
  const place = steps[source + 1] ?? "";
  assert.match(place, /SETUP: \$\{\{ inputs\.setup \}\}/);
  assert.ok(!place.slice(0, place.indexOf("env:")).includes("${{"));
  // The agent and apply steps protect its folder.
  for (const job of ["agent", "apply"]) {
    assert.equal(stepInput(task, job, "setup-action"), `\${{ inputs.setup }}`, job);
  }
  assert.match(readFileSync("action.yml", "utf8"), /^ {2}setup-action:$/m);
});

test("each node's start job decides whether it works, and the others need it", () => {
  const steps = stepsOf(task, "start").map((step) => step.join("\n"));
  const index = (text: string) => steps.findIndex((step) => step.includes(text));
  // It downloads select's context, runs Codeman's start, uploads the node's own context, and
  // starts the next run when its admission stopped the leg.
  const run = index("step: start");
  const upload = index("name: codeman-node-");
  const next = index("gh workflow run codeman.yml");
  assert.ok(index("name: codeman-task") < run && run < upload && upload < next);
  assert.match(steps[run] ?? "", /stage: \$\{\{ inputs\.stage \}\}/);
  assert.match(steps[run] ?? "", /task-entry: \$\{\{ inputs\.task \}\}/);
  assert.match(steps[upload] ?? "", /if: steps\.codeman\.outputs\.works == 'true'/);
  assert.match(steps[next] ?? "", /if: steps\.codeman\.outputs\.chain == 'true'/);
  assert.ok(!/run: [^\n]*\$\{\{/.test(steps[next] ?? ""));
  // Its App token reads the task and sets a label; it writes nothing else on GitHub.
  const token = steps[index("id: app-token")] ?? "";
  assert.deepEqual(
    [...token.matchAll(/permission-([a-z-]+): (\w+)/g)].map((match) => `${match[1]}=${match[2]}`),
    ["contents=read", "issues=write", "pull-requests=read"],
  );
  // The agent and apply read the node's own context; the result is the node's.
  for (const job of ["agent", "apply"]) {
    assert.match(
      block(task, ["jobs", job]).join("\n"),
      /name: codeman-node-\$\{\{ fromJSON\(inputs\.task\)\.number \}\}-\$\{\{ inputs\.stage \}\}/,
    );
  }
  assert.equal(entries(task, ["jobs", "open-key"]).get("needs"), "start");
  assert.equal(
    entries(task, ["jobs", "open-key"]).get("if"),
    "needs.start.outputs.works == 'true'",
  );
  assert.equal(entries(task, ["jobs", "close-key"]).get("needs"), "[start, open-key, agent]");
  assert.match(
    block(task, ["jobs", "close-key"]).join("\n"),
    /always\(\) && needs\.start\.outputs\.works == 'true' &&\n\s+\(needs\.open-key\.outputs\.handle != ''/,
  );
  assert.equal(
    entries(task, ["jobs", "apply"]).get("needs"),
    "[start, open-key, agent, close-key]",
  );
  assert.equal(
    entries(task, ["jobs", "apply"]).get("if"),
    "always() && needs.start.outputs.works == 'true'",
  );
});

test("select.yml settles answers and accepts before the pipeline, then ends the claim", () => {
  const settle = entries(select, ["jobs", "settle"]);
  assert.equal(settle.get("needs"), "select");
  assert.equal(
    settle.get("if"),
    "needs.select.outputs.to-settle != '' && needs.select.outputs.to-settle != '[]'",
  );
  assert.equal(
    entries(select, ["jobs", "select", "outputs"]).get("to-settle"),
    `\${{ steps.codeman.outputs.settle }}`,
  );
  const steps = stepsOf(select, "settle").map((step) => step.join("\n"));
  const index = (text: string) => steps.findIndex((step) => step.includes(text));
  // A token that may write workflows only to accept them.
  assert.match(steps[index("id: workflow-token")] ?? "", /if: matrix\.task\.action == 'accept'/);
  const apply = index("step: apply");
  const release = index("step: release-pod");
  const next = index("gh workflow run codeman.yml");
  assert.ok(apply > 0 && apply < release && release < next);
  assert.match(steps[apply] ?? "", /key-job-result: skipped/);
  assert.match(steps[release] ?? "", /if: always\(\)/);
  assert.match(
    steps[next] ?? "",
    /if: always\(\) && steps\.release\.outputs\.goes-on != 'true' && \(steps\.codeman\.outputs\.chain == 'true' \|\| steps\.release\.outputs\.wanted == 'true'\)/,
  );
  assert.ok(!/run: [^\n]*\$\{\{/.test(steps[next] ?? ""));
});

test("a check node's jobs ask for the least they need, and the run check for no secret", () => {
  const checkFile = readFileSync(".github/workflows/check.yml", "utf8");
  assert.match(checkFile, /^permissions: \{\}$/m);
  assert.ok(!entries(checkFile, ["on", "workflow_call"]).has("secrets"), "no secrets");
  assert.doesNotMatch(checkFile, /secrets\./);
  assert.deepEqual(
    entries(checkFile, ["jobs", "start", "permissions"]),
    new Map([
      ["id-token", "write"],
      ["contents", "read"],
    ]),
  );
  assert.deepEqual(
    entries(checkFile, ["jobs", "api-check", "permissions"]),
    new Map([
      ["contents", "read"],
      ["pull-requests", "read"],
      ["checks", "read"],
      ["statuses", "read"],
    ]),
  );
  assert.deepEqual(
    entries(checkFile, ["jobs", "run-check", "permissions"]),
    new Map([["contents", "read"]]),
  );
  assert.deepEqual(
    entries(checkFile, ["jobs", "stop", "permissions"]),
    new Map([
      ["id-token", "write"],
      ["actions", "write"],
    ]),
  );
  // No checkout persists its credentials.
  const checkouts = checkFile.match(/uses: actions\/checkout@/g)?.length ?? 0;
  assert.equal(checkFile.match(/persist-credentials: false/g)?.length, checkouts);
  assert.deepEqual(
    [...entries(checkFile, ["on", "workflow_call", "inputs"]).keys()],
    ["task", "check", "when", "run", "timeout-minutes", "wait-minutes", "runner"],
  );
});
