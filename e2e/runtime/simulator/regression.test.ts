import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { hasGit } from "../../fakes/github/git.ts";
import { codemanWorkflows, installedTemplates } from "../templates.ts";
import { RecordingExecutor } from "./executor.ts";
import { writeOutputs } from "./files.ts";
import { fixedWorkflows, type RunResult } from "./simulator.ts";
import { byName, setup } from "./testing.ts";

/**
 * The `always()` regression of the MVP plan: a run that only records answers skips `open-key`
 * and `agent`, and a job's implicit `success()` covers every job before it, so `next-run` was
 * skipped even though `apply` succeeded. `7ff267b` fixed it; the template before that commit
 * must skip `next-run`, and today's templates must start the next run: now from select.yml's
 * settle job, which records the answers and ends the claim, since recording is no node.
 */
const FIX = "7ff267b";
/** The commit of Codeman the templates pin, whose workflows the simulator reads as the working tree's. */
const CODEMAN_SHA = "c".repeat(40);

function before(path: string): string | undefined {
  const shown = spawnSync("git", ["show", `${FIX}^:${path}`], { encoding: "utf8" });
  return shown.status === 0 ? shown.stdout : undefined;
}

const old = hasGit() ? before("templates/codeman.yml") : undefined;
const skip = !hasGit()
  ? "git is not on the PATH"
  : old === undefined
    ? `${FIX} is not in this clone`
    : false;

/** Codeman's bundle as a record-only run would answer: select picks task 1 to record, apply moves it. */
function recordOnly() {
  return new RecordingExecutor((command) => {
    if (command.kind !== "action") return undefined;
    const temp = command.env.RUNNER_TEMP ?? "";
    const step = command.inputs.step;
    if (step === "select") {
      mkdirSync(join(temp, "codeman", "task"), { recursive: true });
      writeFileSync(join(temp, "codeman", "task", "1.json"), "{}\n");
      const task = {
        number: "1",
        title: "Answer",
        "codeman-commit": CODEMAN_SHA,
        action: "record",
        "needs-agent": "false",
        stage: "",
        "base-sha": "a".repeat(40),
        "task-budget": "2",
        "monthly-budget": "20",
        "organization-monthly-budget": "",
        inference: "{}",
        "ledger-run": "",
        "template-version": "7",
      };
      writeOutputs(command.env, {
        action: "record",
        "needs-agent": "false",
        task: "1",
        "base-sha": task["base-sha"],
        "task-budget": "2",
        "monthly-budget": "20",
        // Older templates read every task from `tasks`; today's, those of the pipeline only.
        tasks: JSON.stringify(old && command.inputs["template-version"] !== "7" ? [task] : []),
        settle: JSON.stringify([task]),
        dispatches: "[]",
      });
    }
    if (step === "apply") {
      // Older templates' next-run looked for this mark, as an artifact.
      mkdirSync(join(temp, "codeman", "chain"), { recursive: true });
      writeFileSync(join(temp, "codeman", "chain", "1"), "");
      writeOutputs(command.env, { chain: "true", continues: "false" });
    }
    if (step === "release-pod") writeOutputs(command.env, { wanted: "false" });
    return undefined;
  });
}

async function answer(
  files: Record<string, string>,
): Promise<{ result: RunResult; executor: RecordingExecutor }> {
  const executor = recordOnly();
  const { simulator, fake } = await setup(files, executor);
  const [run, ...others] = await simulator.trigger({
    name: "issue_comment",
    repository: "acme/app",
    payload: {
      action: "created",
      issue: { number: 1, labels: [{ name: "codeman" }] },
      comment: { body: "/codeman decide 1a", user: { login: "alice", type: "User" } },
      sender: { login: "alice", type: "User" },
    },
    workflows: fixedWorkflows(files),
  });
  assert.ok(run);
  assert.equal(others.length, 0, "codeman-task.yml runs only when called");
  const result = await run.finished;
  assert.deepEqual(fake.violations, []);
  return { result, executor };
}

test("with the template before the fix, next-run is skipped after a record-only run", {
  skip,
}, async () => {
  const { result } = await answer({ ".github/workflows/codeman.yml": old ?? "" });
  const select = result.jobs.find((job) => job.id === "select");
  assert.equal(select?.result, "success", select?.log);
  assert.equal(result.graph["open-key"]?.result, "skipped");
  assert.equal(result.graph.agent?.result, "skipped");
  assert.equal(
    result.graph.apply?.result,
    "success",
    result.jobs.find((job) => job.id === "apply")?.log,
  );
  assert.equal(result.graph.apply?.outputs.chain, "true");
  assert.equal(result.graph["next-run"]?.result, "skipped");
});

test("with today's templates, select's settle job starts the next run after recording", {
  skip,
}, async () => {
  const { result, executor } = await answer({
    ...installedTemplates(CODEMAN_SHA),
    ...codemanWorkflows(),
  });
  const jobs = byName(result);
  const select = jobs["Codeman / Select tasks"];
  assert.equal(select?.result, "success", select?.log);
  // Recording runs no node: the pipeline is not called.
  const settle = jobs["Codeman / Settle #1 Answer"];
  assert.equal(settle?.result, "success", settle?.log);
  assert.equal(result.graph.task?.result, "skipped");
  assert.equal(result.jobs.find((job) => job.id === "dispatch")?.result, "skipped");
  // apply, then release-pod, which ends the claim whatever apply did, then the next run.
  const steps = executor
    .of("Codeman / Settle #1 Answer")
    .map((command) =>
      command.kind === "action" ? `step ${command.inputs?.step}` : command.script,
    );
  const apply = steps.indexOf("step apply");
  const release = steps.indexOf("step release-pod");
  const next = steps.findIndex((step) => /gh workflow run codeman\.yml/.test(step ?? ""));
  assert.ok(apply >= 0 && apply < release && release < next, steps.join("\n"));
  assert.equal(result.conclusion, "success");
  // Only select's and settle's jobs got an OIDC request token.
  assert.ok(select?.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN);
  assert.ok(settle?.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN);
});
