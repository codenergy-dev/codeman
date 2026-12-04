import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { actionPathIn } from "../action.ts";
import {
  ATTACHMENT_MINUTES,
  ATTACHMENTS_DIR,
  type AttachmentEntry,
  attachmentTexts,
  describeProblem,
  gatherAttachments,
  missingAttachments,
  RELEASES_DOCS_URL,
  refusedReference,
} from "../attachments.ts";
import {
  BASELINE_DIR,
  type Change,
  collectChanges,
  copyLiveAgentFile,
  copySealedAgentFile,
  listChangesAsAgent,
  type Manifest,
  removeBaseline,
  writeBaseline,
} from "../collect.ts";
import { decrypt } from "../crypto.ts";
import { harnesses } from "../harness/index.ts";
import { type AgentAccess, agentAccess } from "../inference/access.ts";
import { ENGINES } from "../inference/engines.ts";
import { inferenceChoice } from "../inference/index.ts";
import { usageReport } from "../inference/selfhosted.ts";
import { commits, instructionsOf } from "../instructions.ts";
import { outputLimits, outputProblems } from "../output.ts";
import { routeChoices } from "../pipeline.ts";
import type { Conventions } from "../platform/conventions.ts";
import { checkChanges, stagePolicy } from "../policy.ts";
import {
  type DroppedChanges,
  dropReasonText,
  fixPrompt,
  HARNESS_PROMPT,
  noticePrompt,
  OUTPUT_DIR,
  OUTPUT_FILE,
  planPrompt,
  RULES_PATH,
  routePrompt,
  stagePrompt,
  TASK_FILE,
  WEB_TOOL_PATH,
  wrapUpPrompt,
} from "../prompt.ts";
import { nextDecisionId } from "../record.ts";
import { downloadResults, RESULTS_DIR } from "../results.ts";
import { agentRules, readRules } from "../rules.ts";
import {
  AGENT_HOME,
  type AgentRun,
  copyToAgent,
  createAgentUser,
  installForAgent,
  runAsAgent,
  sealAgentSandbox,
  writeAsAgent,
} from "../sandbox.ts";
import type { Services } from "../services.ts";
import type { TaskContext } from "../tasks.ts";
import { oneLine } from "../text.ts";
import { Watch } from "../watch.ts";
import { GENERIC_TOOL } from "../webdocs.ts";
import { readTask, resultDir, workdir } from "./common.ts";
import { type Supervised, superviseAgent } from "./supervise.ts";

export const MAX_OUTPUT_BYTES = 1024 * 1024;

/**
 * Runs the harness on a copy of the checkout, as an unprivileged user, and collects what it
 * changed. This job has a read-only token; the apply job validates and writes the result.
 */
export async function agent(services: Services): Promise<void> {
  let reached = false;
  try {
    await agentJob(services, () => {
      reached = true;
    });
  } catch (error) {
    // Before the agent could reach its model, the run used nothing; without a report, close-key
    // would count a Serverless run's whole limit.
    if (!reached) services.runtime.output("gateway-usage", JSON.stringify(NOTHING_USED));
    throw error;
  }
}

const NOTHING_USED = { requests: 0, inputTokens: 0, outputTokens: 0, cost: 0, start: 0, end: 0 };

async function agentJob(services: Services, reached: () => void): Promise<void> {
  const { runtime, conventions } = services;
  const task = readTask(runtime);
  const apiKey = decrypt(
    runtime.input("encrypted-key", { required: true }),
    runtime.input("encryption-secret", { required: true }),
  );
  runtime.mask(apiKey);
  const harnessName = runtime.input("harness") || "opencode";
  const harness = harnesses[harnessName];
  if (!harness) throw new Error(`Unknown harness "${harnessName}".`);
  const minutes = task.settings["agent-minutes"];
  const workspace = runtime.workspace();

  runtime.startGroup(`Install ${harness.name}`);
  createAgentUser();
  const executable = installForAgent(
    await harness.install(join(workdir(runtime), "harness")),
    harness.name,
  );
  runtime.endGroup();

  const worktree = `${AGENT_HOME}/work`;
  // Codeman's own checkout, when the job put it in the workspace: not the repository's, so the
  // agent neither reads it as such nor changes it, and it is never collected.
  const action = actionPathIn(workspace);
  const excluded = action ? [action] : [];
  copyToAgent(workspace, worktree, excluded);
  // What lets the fix pass list the agent's changes as the agent, while the sandbox is live.
  const baseline = checksChanges(task) && prepareBaseline(runtime, join(workspace, ".git"));
  if (task.workflowRuns?.length) {
    runtime.startGroup("Download the results of the workflows the agent asked for");
    const results = join(workdir(runtime), "workflow-results");
    await downloadResults(services.ci(), task.workflowRuns, results);
    copyToAgent(results, `${worktree}/${RESULTS_DIR}`);
    runtime.endGroup();
  }
  const attachments = await downloadAttachments(services, task);
  const missing = missingAttachments(attachments);
  if (attachments.length > 0) {
    copyToAgent(join(workdir(runtime), "attachments"), `${worktree}/${ATTACHMENTS_DIR}`);
  }
  const told: TaskContext =
    attachments.length > 0
      ? {
          ...task,
          attachments: {
            files: attachments.filter((entry) => entry.file).length,
            missing: missing.length,
          },
        }
      : task;
  // The agent's time ends here, which its prompt gives in UTC: the harness starts moments later.
  const deadline = Date.now() + minutes * 60_000;
  const clock = { minutes, deadline: new Date(deadline) };
  const prompt =
    told.action === "implement"
      ? stagePrompt(told, minutes, conventions, clock.deadline)
      : told.action === "route"
        ? routePrompt(told, conventions, clock)
        : planPrompt(told, conventions, clock);
  writeAsAgent(`${worktree}/${TASK_FILE}`, prompt);
  if (task.action === "implement" && task.stage === "web") {
    writeAsAgent(`${worktree}/${WEB_TOOL_PATH}`, readFileSync(GENERIC_TOOL, "utf8"));
  }
  const rules = agentRules(readRules(), repositoryRules(workspace));
  if (rules.omitted.length > 0) {
    runtime.info(`The repository's instructions already cover: ${rules.omitted.join(", ")}.`);
  }
  writeAsAgent(`${worktree}/${RULES_PATH}`, rules.text);

  const access = await modelAccess(runtime, task, apiKey);
  reached();
  let run: AgentRun;
  let durationMs: number;
  let wrappedUp = false;
  let budget: Supervised["budget"];
  try {
    runtime.info(`Running ${harness.name} with ${task.model} for up to ${minutes} minutes.`);
    const started = Date.now();
    const options = {
      executable,
      model: task.model,
      apiKey: access.apiKey,
      provider: access.baseUrl
        ? { baseUrl: access.baseUrl, contextLength: access.contextLength, vision: access.vision }
        : undefined,
      prompt: HARNESS_PROMPT,
      instructions: `${worktree}/${RULES_PATH}`,
    };
    const wrapUpMinutes = wrapUpMinutesOf(task);
    // The reserve holds only for a run that wraps up: the others spend their whole limit.
    const reserve = wrapUpMinutes > 0 ? task.settings["budget-reserve"] : 0;
    const watch = new Watch({
      deadline,
      agentMs: minutes * 60_000,
      spend: access.spend,
      notice: harness.resumes,
      reserve,
      log: (message) => runtime.info(oneLine(message)),
    });
    const supervised = await superviseAgent({
      run: (prompt, resume, timeoutMs, interrupt) =>
        runAsAgent(
          harness.command({ ...options, prompt, resume }),
          worktree,
          timeoutMs,
          runtime,
          access.stopped,
          interrupt,
        ),
      watch,
      resumes: harness.resumes,
      deadline,
      minutes,
      wrapUpMinutes,
      stopped: access.stopped,
      fixPrompt: () => {
        const name =
          task.action === "implement"
            ? (task.stage ?? "code")
            : task.action === "route"
              ? "route"
              : undefined;
        const stage = name
          ? {
              name,
              contract: instructionsOf(task.flow, name).contract,
              choices: routeChoices(task.flow, task.leg),
            }
          : undefined;
        const problems = outputProblems(
          readAgentOutput(runtime, `${worktree}/${OUTPUT_FILE}`),
          stage,
          outputLimits(task.settings),
          conventions.workflows,
          nextDecisionId(task.record),
        );
        const changes: DroppedChanges = baseline
          ? liveDroppedChanges(runtime, task, conventions, worktree, excluded)
          : { dropped: [] };
        if (problems.length === 0 && changes.dropped.length === 0 && !changes.error) {
          return undefined;
        }
        runtime.info("Asking the agent to fix its work:");
        for (const problem of problems) runtime.info(`  ${OUTPUT_FILE}: ${oneLine(problem)}`);
        if (changes.error) runtime.info(`  ${changes.error}`);
        for (const { path, reason } of changes.dropped) {
          runtime.info(`  Dropped ${oneLine(path)}: ${dropReasonText(reason)}.`);
        }
        return fixPrompt(problems, changes);
      },
      prompts: {
        notice: (alarm) =>
          noticePrompt(task, {
            reason: alarm.reason,
            used:
              alarm.reason === "budget" && alarm.spent
                ? alarm.spent.spent / alarm.spent.limit
                : 1 - (deadline - Date.now()) / (minutes * 60_000),
            deadline: new Date(deadline),
            wrapUpAt: watch.wrapUpAt,
          }),
        wrapUp: (wrapUp) => wrapUpPrompt(task, wrapUp),
      },
      now: Date.now,
      log: runtime,
    });
    run = supervised.run;
    wrappedUp = supervised.wrappedUp;
    budget = supervised.budget;
    durationMs = Date.now() - started;
    if (baseline) removeBaseline();
    // Stop everything the agent could still run and take its paths away, before root collects.
    sealAgentSandbox(worktree);
  } finally {
    // The run's token stops working, and what the gateway measured goes to close-key.
    const usage = await access.finish();
    if (usage)
      runtime.output(
        "gateway-usage",
        usageReport(usage, (text) => runtime.warning(text)),
      );
  }

  const out = resultDir(runtime);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const changes = collectChanges({
    gitDir: join(workspace, ".git"),
    worktree,
    outDir: out,
    exclude: [OUTPUT_DIR, ...excluded],
  });
  const outputFile = join(out, "output.json");
  // After the seal: nothing of the agent runs, and root owns its paths.
  if (!copySealedAgentFile(`${worktree}/${OUTPUT_FILE}`, outputFile, MAX_OUTPUT_BYTES)) {
    rmSync(outputFile, { force: true });
  }
  const manifest: Manifest = {
    version: 1,
    harness: harness.name,
    exitCode: run.exitCode,
    timedOut: run.timedOut,
    ...(wrappedUp ? { wrappedUp } : {}),
    ...(budget ? { budget } : {}),
    durationMs,
    changes,
    ...(missing.length > 0 ? { attachments: missing } : {}),
  };
  writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest, null, 2));

  runtime.info(`Changed ${changes.length} file(s):`);
  for (const change of changes) {
    const kept = change.type === undefined || change.type === "file";
    runtime.info(
      `  ${change.status} ${oneLine(change.path)}${kept ? "" : ` (${change.type}, not copied)`}`,
    );
  }
  // The result is kept either way: apply commits unfinished work so the next run continues.
  if (access.stopped?.aborted) runtime.fail(`The run stopped: ${stopReason(access.stopped)}`);
  else if (run.timedOut) runtime.fail(`The agent did not finish within ${minutes} minutes.`);
  else if (budget === "spent") runtime.fail("The run's budget is spent.");
  else if (budget === "reserve") {
    runtime.fail(`The run reached its budget reserve of ${task.settings["budget-reserve"]}%.`);
  } else if (run.exitCode !== 0) runtime.fail(`The agent exited with code ${run.exitCode}.`);
}

/**
 * Whether the fix pass checks the agent's changes: only for the routed stages that commit them.
 * Review's changes are all discarded, and planning and routing are told so.
 */
export function checksChanges(
  task: Pick<TaskContext, "action" | "stage"> & { flow?: TaskContext["flow"] | undefined },
): boolean {
  return (
    task.action === "implement" &&
    task.stage !== "review" &&
    commits(instructionsOf(task.flow, task.stage ?? "code").contract)
  );
}

/**
 * Writes the baseline of the checkout that the fix pass lists the changes against; false, with a
 * warning, if it cannot, and the fix pass then checks the output alone.
 */
function prepareBaseline(runtime: Services["runtime"], gitDir: string): boolean {
  try {
    writeBaseline(gitDir);
    return true;
  } catch (error) {
    runtime.warning(
      `Codeman cannot tell the agent which changes it would drop: ${error instanceof Error ? error.message : String(error)}`,
    );
    return false;
  }
}

/**
 * The changes `apply` would drop, from the agent's changes while its sandbox is live; none, with a
 * warning, if they cannot be listed or checked: the fix pass then checks the output alone.
 */
function liveDroppedChanges(
  runtime: Services["runtime"],
  task: TaskContext,
  conventions: Conventions,
  worktree: string,
  excluded: readonly string[],
): DroppedChanges {
  try {
    const changes = listChangesAsAgent({
      gitDir: BASELINE_DIR,
      worktree,
      exclude: [OUTPUT_DIR, ...excluded],
    });
    return droppedChanges(task, conventions, changes);
  } catch (error) {
    runtime.warning(
      `Could not check the agent's changes for its fix pass: ${error instanceof Error ? error.message : String(error)}`,
    );
    return { dropped: [] };
  }
}

/**
 * The changes `apply` would drop, with its rules for the task's stage, or why it would commit
 * none. `apply` decides again from what is collected after the seal: this only informs the agent.
 */
export function droppedChanges(
  task: Pick<TaskContext, "stage" | "ignore" | "planPath" | "settings"> & {
    flow?: TaskContext["flow"] | undefined;
  },
  conventions: Conventions,
  changes: Change[],
): DroppedChanges {
  const stage = task.stage ?? "code";
  const checked = checkChanges(
    { version: 1, harness: "", exitCode: 0, timedOut: false, changes },
    stagePolicy(
      task,
      stage,
      conventions.workflows,
      instructionsOf(task.flow, stage).contract.changes,
    ),
  );
  return checked.ok ? { dropped: checked.value.dropped } : { dropped: [], error: checked.error };
}

/**
 * Downloads the conversation's attachments into the job's own directory, within
 * ATTACHMENT_MINUTES, and logs each one. A failure costs the run its attachments, never the run.
 */
async function downloadAttachments(
  services: Services,
  task: TaskContext,
): Promise<AttachmentEntry[]> {
  const { runtime } = services;
  runtime.startGroup("Download the attachments");
  try {
    const entries = await gatherAttachments(
      services.attachments(),
      attachmentTexts(task),
      join(workdir(runtime), "attachments"),
      task.settings,
      AbortSignal.timeout(ATTACHMENT_MINUTES * 60_000),
    );
    if (entries.length === 0) runtime.info("No attachments to download.");
    for (const entry of entries) {
      const name = oneLine(entry.file ?? entry.url);
      if (entry.problem) runtime.warning(`Attachment ${name}: ${describeProblem(entry.problem)}.`);
      else if (entry.empty) runtime.info(`Release ${name}: no assets.`);
      else runtime.info(`Attachment ${name}: ${entry.bytes} bytes.`);
    }
    const reference = refusedReference(entries.flatMap(({ problem }) => problem ?? []));
    if (reference) {
      runtime.warning(
        `The platform does not let workflows download the files attached to a private repository's issues and comments (${reference}). Upload them to a published release of the repository, and link the assets or the release instead: ${RELEASES_DOCS_URL}`,
      );
    }
    return entries;
  } catch (error) {
    runtime.warning(
      `Could not download the attachments: ${error instanceof Error ? error.message : String(error)}`,
    );
    return [];
  } finally {
    runtime.endGroup();
  }
}

/**
 * The minutes of the wrap-up of a run that ran out of time or reached its budget reserve:
 * `wrap-up-minutes` for a routed stage, whose unfinished work is committed, or, for review, whose
 * findings so far are reported; 0, none, for planning and routing, whose unfinished runs commit
 * nothing.
 */
export function wrapUpMinutesOf(task: Pick<TaskContext, "action" | "stage" | "settings">): number {
  if (task.action !== "implement") return 0;
  return task.settings["wrap-up-minutes"];
}

/**
 * The agent's access to its model, for the task's inference. A Serverless endpoint's key is an
 * input of this step only: the gateway that holds it runs here, outside the sandbox.
 */
async function modelAccess(
  runtime: Services["runtime"],
  task: ReturnType<typeof readTask>,
  credential: string,
): Promise<AgentAccess> {
  const choice = inferenceChoice(task.settings, task.record);
  const serverlessKey = runtime.input("serverless-key");
  if (serverlessKey) runtime.mask(serverlessKey);
  const contextLength = Number(runtime.input("context-length"));
  return agentAccess({
    provider: choice.provider,
    credential,
    baseUrl: runtime.input("base-url") || undefined,
    contextLength: Number.isInteger(contextLength) && contextLength > 0 ? contextLength : undefined,
    handle: runtime.input("handle"),
    serverlessKey: serverlessKey || undefined,
    engine: choice.provider === "openrouter" ? undefined : ENGINES[choice.engine],
    log: (message) => runtime.info(oneLine(message)),
  });
}

function stopReason(signal: AbortSignal): string {
  const reason: unknown = signal.reason;
  return reason instanceof Error ? reason.message : String(reason);
}

/**
 * The agent's output as it is now, if it wrote one Codeman would read. The sandbox is still live
 * (processes the agent left may run), so the file is read as the agent, never as root.
 */
function readAgentOutput(runtime: Services["runtime"], source: string): string | undefined {
  const copy = join(workdir(runtime), "output-check.json");
  try {
    return copyLiveAgentFile(source, copy, MAX_OUTPUT_BYTES)
      ? readFileSync(copy, "utf8")
      : undefined;
  } finally {
    rmSync(copy, { force: true });
  }
}

/** The repository's own instructions, as the harness finds them: `AGENTS.md`, else `CLAUDE.md`. */
function repositoryRules(workspace: string): string | undefined {
  for (const name of ["AGENTS.md", "CLAUDE.md"]) {
    const file = join(workspace, name);
    if (existsSync(file) && lstatSync(file).isFile()) return readFileSync(file, "utf8");
  }
  return undefined;
}
