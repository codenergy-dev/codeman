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
import type { Fetch } from "../budget.ts";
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
import { E2E } from "../e2e.ts";
import type { HarnessOptions } from "../harness/harness.ts";
import { harnesses } from "../harness/index.ts";
import {
  beforeHooksSection,
  type HookPhase,
  type HookResult,
  hookPassed,
  hookResult,
  parseHooks,
} from "../hooks.ts";
import { type AgentAccess, agentAccess } from "../inference/access.ts";
import { ENGINES } from "../inference/engines.ts";
import { inferenceChoice } from "../inference/index.ts";
import { parseHandle, usageReport } from "../inference/selfhosted.ts";
import { commits, fileBytesLimit, instructionsOf } from "../instructions.ts";
import {
  abortMerge,
  hasConflictMarker,
  mergeRecord,
  mergeSection,
  startMerge,
  treeEntries,
} from "../merge.ts";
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
  type CommandRun,
  copyToAgent,
  createAgentUser,
  DEFAULT_AGENT,
  installForAgent,
  runAsAgent,
  runCommandAsAgent,
  sealAgentSandbox,
  writeAsAgent,
} from "../sandbox.ts";
import type { Services } from "../services.ts";
import { MERGE_STAGE } from "../stages.ts";
import type { TaskContext } from "../tasks.ts";
import { oneLine } from "../text.ts";
import {
  type AgentTools,
  generatorBackends,
  type MissingTools,
  startGeneratorTools,
  type ToolPodAccess,
  toolsNotice,
  withSection,
} from "../tools/agent.ts";
import { toolPodAccess } from "../tools/runs.ts";
import { gatewaySpend, LifeSigns, type SignedRun, Watch } from "../watch.ts";
import { GENERIC_TOOL } from "../webdocs.ts";
import { readTask, resultDir, workdir } from "./common.ts";
import { FIX_MS, type Supervised, superviseAgent } from "./supervise.ts";

export const MAX_OUTPUT_BYTES = 1024 * 1024;

/** A hook needs at least this much of the agent's time left to start. */
const MIN_HOOK_MS = 30_000;

/** The node's hooks, from the agent step's inputs (docs/tasks/checks-and-hooks.md). */
export function hookSettings(runtime: Services["runtime"]): {
  before: string[];
  after: string[];
  afterAttempts: number;
  ms: number;
} {
  const number = (name: string, fallback: number, most: number) => {
    const value = Number(runtime.input(name) || fallback);
    if (!Number.isInteger(value) || value < 0 || value > most) {
      throw new Error(`Input ${name} must be a whole number from 0 to ${most}.`);
    }
    return value;
  };
  return {
    before: parseHooks(runtime.input("before")),
    after: parseHooks(runtime.input("after")),
    afterAttempts: number("after-attempts", 2, 5),
    ms: Math.max(1, number("hook-minutes", 10, 60)) * 60_000,
  };
}

/**
 * Runs the harness on a copy of the checkout, as an unprivileged user, and collects what it
 * changed. This job has a read-only token; the apply job validates and writes the result.
 */
export async function agent(services: Services): Promise<void> {
  let reached = false;
  // The step signs its pod runs' life until its end (docs/inference/pods.md#signs-of-life).
  const signs = new LifeSigns({ log: (message) => services.runtime.info(oneLine(message)) });
  try {
    await agentJob(
      services,
      () => {
        reached = true;
      },
      signs,
    );
  } catch (error) {
    // Before the agent could reach its model, the run used nothing; without a report, close-key
    // would count a Serverless run's whole limit.
    if (!reached) services.runtime.output("gateway-usage", JSON.stringify(NOTHING_USED));
    throw error;
  } finally {
    await signs.stop();
  }
}

/**
 * The pod runs whose life an agent step signs (decision 1 of the plan to stop pods nobody uses
 * sooner): its own, named `name`, when its handle is a pod run's, and each of its tools' pods'.
 */
export function podRuns(
  run: { name: string; handle: string; baseUrl: string; token: string },
  tools: readonly ToolPodAccess[],
  fetchFn: Fetch = E2E?.fetch ?? fetch,
): SignedRun[] {
  const own =
    run.baseUrl !== "" && onPodHandle(run.handle)
      ? [{ name: run.name, read: gatewaySpend(run.baseUrl, run.token, fetchFn) }]
      : [];
  const pods = tools.map((tool) => ({
    name: `${run.name} on the pod of ${tool.profiles.join(", ")}`,
    read: gatewaySpend(tool.baseUrl, tool.token, fetchFn),
  }));
  return [...own, ...pods];
}

/** Whether `text` is a pod run's handle: OpenRouter's and Serverless's runs have no pod to sign. */
function onPodHandle(text: string): boolean {
  try {
    return parseHandle(text).mode === "pod";
  } catch {
    return false;
  }
}

const NOTHING_USED = { requests: 0, inputTokens: 0, outputTokens: 0, cost: 0, start: 0, end: 0 };

async function agentJob(services: Services, reached: () => void, signs: LifeSigns): Promise<void> {
  const { runtime, conventions } = services;
  const task = readTask(runtime);
  const secret = runtime.input("encryption-secret", { required: true });
  const apiKey = decrypt(runtime.input("encrypted-key", { required: true }), secret);
  runtime.mask(apiKey);
  // The runs on the pods of its tools outside its instance (decision 4 of the plan for generators).
  const toolPods = toolPodAccess(
    runtime.input("tool-runs"),
    runtime.input("encrypted-tool-keys"),
    secret,
    (token) => runtime.mask(token),
  );
  // From the step's first moment: its gateways stop a run that gives no sign for minutes.
  signs.start(
    podRuns(
      {
        name: "the run",
        handle: runtime.input("handle"),
        baseUrl: runtime.input("base-url"),
        token: apiKey,
      },
      toolPods,
    ),
  );
  const harnessName = runtime.input("harness") || "opencode";
  const harness = harnesses[harnessName];
  if (!harness) throw new Error(`Unknown harness "${harnessName}".`);
  // Only a routed stage's agent makes files: planning and routing commit none.
  const toolSettings = task.action === "implement" ? (task.tools ?? []) : [];
  const stage = task.action === "implement" ? (task.stage ?? "code") : undefined;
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
  // The resolve-conflicts stage: Codeman starts the merge in the trusted checkout, copies it to
  // the agent, and puts the checkout back, so it knows the commit merged and lists the changes
  // against the task branch's head.
  const merge =
    task.action === "implement" && task.stage === MERGE_STAGE
      ? startMerge(workspace, task.defaultBranch)
      : undefined;
  copyToAgent(workspace, worktree, excluded);
  if (merge && !merge.nothing) abortMerge(workspace);
  if (merge) {
    runtime.info(
      merge.nothing
        ? `Nothing to merge: ${merge.parent} is already in the task branch.`
        : `Merging ${merge.parent} into ${merge.base}: ${merge.conflicts.length} path(s) conflict.`,
    );
  }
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
  // The repository's hooks run within it, so the job keeps its timeout.
  const deadline = Date.now() + minutes * 60_000;
  const clock = { minutes, deadline: new Date(deadline) };
  const hooks = hookSettings(runtime);
  const hookResults: HookResult[] = [];
  const runHooks = async (phase: HookPhase, commands: readonly string[]) => {
    const runs: CommandRun[] = [];
    for (const command of commands) {
      const limit = Math.min(hooks.ms, deadline - Date.now() - FIX_MS);
      if (limit < MIN_HOOK_MS) {
        runtime.warning(`No time is left for the ${phase} hook \`${oneLine(command)}\`.`);
        break;
      }
      runtime.startGroup(`Run the ${phase} hook, as the agent, in its jail: ${oneLine(command)}`);
      try {
        const run = await runCommandAsAgent(command, worktree, limit, runtime);
        runs.push(run);
        hookResults.push(hookResult(phase, run));
        runtime.info(
          `The ${phase} hook ${hookPassed(run) ? "passed" : run.timedOut ? "reached its time limit" : `exited with code ${run.exitCode}`}.`,
        );
      } finally {
        runtime.endGroup();
      }
    }
    return runs;
  };
  const before = await runHooks("before", hooks.before);
  const framed =
    told.action === "implement"
      ? stagePrompt(told, minutes, conventions, clock.deadline)
      : told.action === "route"
        ? routePrompt(told, conventions, clock)
        : planPrompt(told, conventions, clock);
  const sections = [
    ...(merge ? [mergeSection(merge)] : []),
    ...(before.length > 0 ? [beforeHooksSection(before)] : []),
  ];
  const prompt = sections.length > 0 ? `${framed}\n\n${sections.join("\n\n")}\n` : framed;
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
  let tools: AgentTools | undefined;
  let unavailable: MissingTools | undefined;
  try {
    // The generators' tools of the stage (decision 8 of the plan for generators).
    tools = await startGeneratorTools({
      backends: await generatorBackends({
        tools: toolSettings,
        access,
        pods: toolPods,
        log: runtime,
      }),
      worktree,
      user: DEFAULT_AGENT,
      scratch: workdir(runtime),
      refused: refusedPath(task, conventions),
      maxFileBytes: fileBytesLimit(
        instructionsOf(task.flow, task.stage ?? "code").contract,
        task.settings,
      ),
      log: runtime,
    });
    // A stage without its tools runs all the same, told so, with a warning (decision 2 of the
    // plan for media stages in teams).
    const notice = toolsNotice({
      stage,
      tools: toolSettings,
      started: tools?.kinds ?? [],
      pods: toolPods,
      log: runtime,
    });
    unavailable = notice.missing;
    if (notice.section)
      writeAsAgent(`${worktree}/${TASK_FILE}`, withSection(prompt, notice.section));
    runtime.info(`Running ${harness.name} with ${task.model} for up to ${minutes} minutes.`);
    const started = Date.now();
    const options: HarnessOptions = {
      executable,
      model: task.model,
      apiKey: access.apiKey,
      provider: access.baseUrl
        ? { baseUrl: access.baseUrl, contextLength: access.contextLength, vision: access.vision }
        : undefined,
      prompt: HARNESS_PROMPT,
      instructions: `${worktree}/${RULES_PATH}`,
      mcp: tools ? [tools.server] : undefined,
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
          undefined,
          tools ? { mounts: tools.mounts } : {},
        ),
      watch,
      resumes: harness.resumes,
      deadline,
      minutes,
      wrapUpMinutes,
      stopped: access.stopped,
      fixPrompt: async (pass) => {
        // The after hooks run after each session with time left; their failures go back to the
        // agent up to `after-attempts` times. The output and the changes get one pass, the first.
        const after = hooks.after.length > 0 ? await runHooks("after", hooks.after) : [];
        const failed = pass < hooks.afterAttempts ? after.filter((run) => !hookPassed(run)) : [];
        if (pass > 0) {
          if (failed.length === 0) return undefined;
          runtime.info(`Asking the agent to fix what the after hooks found (pass ${pass + 1}).`);
          return fixPrompt([], { dropped: [] }, failed);
        }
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
        const live: DroppedChanges = baseline
          ? liveDroppedChanges(runtime, task, conventions, worktree, excluded)
          : { dropped: [] };
        // The merge's own paths come from the default branch: apply checks them itself.
        const changes: DroppedChanges = merge
          ? { ...live, dropped: live.dropped.filter(({ path }) => !merge.merged.includes(path)) }
          : live;
        const markers = merge ? liveMarkers(runtime, worktree, merge.conflicts) : [];
        if (
          problems.length === 0 &&
          changes.dropped.length === 0 &&
          !changes.error &&
          failed.length === 0 &&
          markers.length === 0
        ) {
          return undefined;
        }
        runtime.info("Asking the agent to fix its work:");
        for (const problem of problems) runtime.info(`  ${OUTPUT_FILE}: ${oneLine(problem)}`);
        if (changes.error) runtime.info(`  ${changes.error}`);
        for (const { path, reason } of changes.dropped) {
          runtime.info(`  Dropped ${oneLine(path)}: ${dropReasonText(reason)}.`);
        }
        for (const run of failed) runtime.info(`  The after hook failed: ${oneLine(run.command)}`);
        for (const path of markers) runtime.info(`  Conflict markers remain in ${oneLine(path)}.`);
        return fixPrompt(problems, changes, failed, markers);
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
    await tools?.close();
    // Stop everything the agent could still run and take its paths away, before root collects.
    sealAgentSandbox(worktree);
  } finally {
    await tools?.close();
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
    ...(hookResults.length > 0 ? { hooks: hookResults } : {}),
    ...(unavailable ? { missingTools: unavailable } : {}),
    ...(merge
      ? {
          merge: mergeRecord(
            merge,
            changes,
            join(out, "tree"),
            merge.nothing ? new Map() : treeEntries(workspace, merge.parent),
          ),
        }
      : {}),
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
  const { contract } = instructionsOf(task.flow, stage);
  const checked = checkChanges(
    { version: 1, harness: "", exitCode: 0, timedOut: false, changes },
    stagePolicy(
      task,
      stage,
      conventions.workflows,
      contract.changes,
      contract.maxBytes,
      contract.maxFileBytes,
    ),
  );
  return checked.ok ? { dropped: checked.value.dropped } : { dropped: [], error: checked.error };
}

/**
 * Why `apply` would not commit a file of `bytes` at `path` for the task's stage, as the
 * generators' tools check before they write one; undefined when it would.
 */
export function refusedPath(
  task: Parameters<typeof droppedChanges>[0],
  conventions: Conventions,
): (path: string, bytes: number) => string | undefined {
  return (path, bytes) => {
    if (path.startsWith(conventions.workflows.dir)) return "workflows are not generated";
    const checked = droppedChanges(task, conventions, [
      { path, status: "added", type: "file", size: bytes },
    ]);
    const [dropped] = checked.dropped;
    return dropped ? dropReasonText(dropped.reason) : checked.error;
  };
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
export async function modelAccess(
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

export function stopReason(signal: AbortSignal): string {
  const reason: unknown = signal.reason;
  return reason instanceof Error ? reason.message : String(reason);
}

/**
 * The conflicted paths that still hold a conflict marker, read as the agent while its sandbox is
 * live. A path that cannot be read counts as resolved: apply checks again after the seal.
 */
function liveMarkers(
  runtime: Services["runtime"],
  worktree: string,
  conflicts: readonly string[],
): string[] {
  const copy = join(workdir(runtime), "marker-check");
  return conflicts.filter((path) => {
    try {
      return (
        copyLiveAgentFile(`${worktree}/${path}`, copy, MAX_OUTPUT_BYTES) &&
        hasConflictMarker(readFileSync(copy, "utf8"))
      );
    } catch {
      return false;
    } finally {
      rmSync(copy, { force: true });
    }
  });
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
export function repositoryRules(workspace: string): string | undefined {
  for (const name of ["AGENTS.md", "CLAUDE.md"]) {
    const file = join(workspace, name);
    if (existsSync(file) && lstatSync(file).isFile()) return readFileSync(file, "utf8");
  }
  return undefined;
}
