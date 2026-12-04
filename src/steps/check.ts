import { spawnSync } from "node:child_process";
import { actionPathIn } from "../action.ts";
import {
  type CheckOutcome,
  ciOutcome,
  MAX_PATHS,
  mergeTreeOutcome,
  SAFE_GIT_ARGS,
  SAFE_GIT_ENV,
  tail,
} from "../checks.ts";
import { checkWorks, endClaim } from "../claims.ts";
import { CHECKS, type CheckKind, whenHolds } from "../pipeline.ts";
import {
  AGENT_HOME,
  type CommandRun,
  copyToAgent,
  createAgentUser,
  program,
  runCommandAsAgent,
} from "../sandbox.ts";
import type { Services } from "../services.ts";
import { repositoryName } from "../store/layout.ts";
import { positiveNumber, readTask } from "./common.ts";

/**
 * A check node's jobs (docs/tasks/checks-and-hooks.md): `check-start` decides whether it works,
 * `check` checks, and `check-stop` ends the leg when the check waits. No LLM.
 */

/** The output of a `run` check that `result` keeps. */
export const RUN_OUTPUT_CHARS = 4000;

/** How long a CI check waits for a head's first check to appear. */
const FIRST_CHECK_MS = 60_000;
const POLL_MS = 30_000;

/**
 * Decides whether the check works in this run: its `when` holds, and the task's claim is the run's,
 * with a leg that has not ended. A check is no node of the leg, so it writes nothing. Gives the
 * task branch and its head, and the default branch's, for the check's job.
 */
export async function checkStart(services: Services): Promise<void> {
  const { runtime } = services;
  const number = positiveNumber(runtime, "task");
  const line = `#${number}'s ${runtime.input("check") || "check"} check`;
  if (!whenHolds(runtime.input("when"))) {
    runtime.output("works", "false");
    runtime.info(`Idle: ${line} does not work in this run, since its \`when\` is false.`);
    return;
  }
  const decision = await checkWorks(services.store(), {
    repository: repositoryName(runtime.repository),
    number,
    workflowRun: runtime.run.id,
  });
  runtime.output("works", String(decision.works));
  if (!decision.works) {
    runtime.info(`Idle: ${line} does not work in this run, since ${decision.why}.`);
    return;
  }
  const task = readTask(runtime);
  const repo = services.platform();
  const defaultBranch = await repo.defaultBranch();
  const head = await repo.branchSha(task.branch);
  runtime.output("branch", task.branch);
  runtime.output("head", head ?? "");
  runtime.output("default-branch", defaultBranch);
  runtime.output("default-head", (await repo.branchSha(defaultBranch)) ?? "");
  runtime.info(
    head
      ? `${line} works in this run, on ${task.branch} at ${head}.`
      : `${line} works in this run; ${task.branch} does not exist yet.`,
  );
}

/** Runs the check, and gives its `status` and `result`. */
export async function check(services: Services): Promise<void> {
  const { runtime } = services;
  const kind = runtime.input("check", { required: true });
  if (!(CHECKS as readonly string[]).includes(kind)) {
    throw new Error(`Input check must be one of ${CHECKS.join(", ")}, not ${kind}.`);
  }
  const head = runtime.input("head");
  const outcome: CheckOutcome =
    head === ""
      ? { status: "passed", result: { branch: false } }
      : await checks[kind as CheckKind](services, head);
  runtime.info(`The ${kind} check ${outcome.status}: ${JSON.stringify(outcome.result)}`);
  runtime.output("status", outcome.status);
  runtime.output("result", JSON.stringify(outcome.result));
}

const checks: Record<CheckKind, (services: Services, head: string) => Promise<CheckOutcome>> = {
  merge: mergeCheck,
  ci: ciCheck,
  run: runCheck,
};

/**
 * Whether the task branch merges into the default branch: the pull request's mergeability when
 * GitHub knows it, with the paths `git merge-tree` lists when it conflicts; else `git merge-tree`
 * on the checkout, which runs no program the repository names.
 */
async function mergeCheck(services: Services, head: string): Promise<CheckOutcome> {
  const { runtime } = services;
  const base = runtime.input("default-head", { required: true });
  const branch = runtime.input("branch", { required: true });
  const number = await services.platform().findChangeRequest(branch);
  if (number !== undefined) {
    let mergeable: boolean | undefined;
    for (let attempt = 0; attempt < 3 && mergeable === undefined; attempt++) {
      if (attempt > 0) await pause(Number(runtime.input("poll-ms") || 5_000));
      mergeable = await services.platform().mergeable(number);
    }
    if (mergeable === true) {
      return {
        status: "passed",
        result: { conflicts: false, paths: [], source: "pull-request", base, head },
      };
    }
    if (mergeable === false) {
      // GitHub's answer stands; git lists the paths when it can.
      const paths = mergeTree(runtime.workspace(), head, base)?.paths ?? [];
      return {
        status: "failed",
        result: { conflicts: true, paths, source: "pull-request", base, head },
      };
    }
  }
  const merged = mergeTree(runtime.workspace(), head, base);
  if (!merged) {
    throw new Error(`git merge-tree could not merge ${head} with the default branch's ${base}.`);
  }
  return {
    status: merged.conflicts ? "failed" : "passed",
    result: { ...merged, source: "merge-tree", base, head },
  };
}

/**
 * `git merge-tree --write-tree` of `head` and `base` in the checkout at `cwd`: no working tree,
 * no index, no system or global configuration, no hooks.
 */
export function mergeTree(
  cwd: string,
  head: string,
  base: string,
): { conflicts: boolean; paths: string[] } | undefined {
  const result = spawnSync(
    program("git"),
    [...SAFE_GIT_ARGS, "merge-tree", "--write-tree", "--name-only", "-z", head, base],
    {
      cwd,
      encoding: "utf8",
      env: { ...SAFE_GIT_ENV, PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "/" },
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  const outcome = mergeTreeOutcome(result.status, result.stdout ?? "");
  return outcome && { ...outcome, paths: outcome.paths.slice(0, MAX_PATHS) };
}

/**
 * The pull request's checks at the branch's head: polled while any is pending, up to
 * `wait-minutes`; a head with no check yet is polled for a minute.
 */
async function ciCheck(services: Services, head: string): Promise<CheckOutcome> {
  const { runtime } = services;
  const branch = runtime.input("branch", { required: true });
  if ((await services.platform().findChangeRequest(branch)) === undefined) {
    return { status: "passed", result: { head, pullRequest: false } };
  }
  const waitMs = Number(runtime.input("wait-minutes") || "10") * 60_000;
  const pollMs = Number(runtime.input("poll-ms") || POLL_MS);
  const started = Date.now();
  for (;;) {
    const found = await services.ci().checksForCommit(head);
    const outcome = ciOutcome(found, head);
    const waited = Date.now() - started;
    const none = found.length === 0 && waited < Math.min(FIRST_CHECK_MS, waitMs);
    if ((outcome.status !== "waiting" && !none) || waited + pollMs > waitMs) {
      if (none) return { status: "passed", result: outcome.result };
      return outcome;
    }
    runtime.info(
      none
        ? `No check at ${head} yet; looking again.`
        : `Waiting for ${(outcome.result.pending as string[]).length} check(s) at ${head}.`,
    );
    await pause(pollMs);
  }
}

/**
 * The repository's command, run on the task branch's head in the agent's jail, as the agent, with
 * its environment, within `timeout-minutes`. The job holds no secret and no token it persisted.
 */
async function runCheck(services: Services, head: string): Promise<CheckOutcome> {
  const { runtime } = services;
  const command = runtime.input("run", { required: true });
  const minutes = Number(runtime.input("timeout-minutes") || "10");
  const workspace = runtime.workspace();
  createAgentUser();
  const worktree = `${AGENT_HOME}/work`;
  const action = actionPathIn(workspace);
  copyToAgent(workspace, worktree, action ? [action] : []);
  runtime.startGroup(`Run the check's command, as the agent, in its jail`);
  let run: CommandRun;
  try {
    run = await runCommandAsAgent(command, worktree, minutes * 60_000, runtime);
  } finally {
    runtime.endGroup();
  }
  return {
    status: run.exitCode === 0 && !run.timedOut ? "passed" : "failed",
    result: {
      head,
      "exit-code": run.exitCode,
      "timed-out": run.timedOut,
      output: tail(run.output, RUN_OUTPUT_CHARS),
    },
  };
}

/**
 * The check waits, so the leg stops here: the claim ends, and the nodes that have not started yet
 * are idle. The next run starts only when another run wanted the task meanwhile.
 */
export async function checkStop(services: Services): Promise<void> {
  const { runtime } = services;
  const number = positiveNumber(runtime, "task");
  const ended = await endClaim(services.store(), {
    repository: repositoryName(runtime.repository),
    number,
    workflowRun: runtime.run.id,
  });
  const wanted = ended.status === "ended" && ended.claim.wanted;
  if (ended.status === "ended") {
    runtime.info(
      `#${number}'s leg stops at its check, which waits: ended this run's claim. A later run checks again.`,
    );
  }
  if (wanted) runtime.info(`Another run found new commands for #${number}: the next run starts.`);
  runtime.output("chain", String(wanted));
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
