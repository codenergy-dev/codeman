import { existsSync, lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { RELEASES_DOCS_URL, refusedReference } from "../attachments.ts";
import { MIN_RUN_BUDGET, runLimit } from "../budget.ts";
import type { Change, Manifest } from "../collect.ts";
import type { PodTime } from "../gateway/usage.ts";
import { type HookResult, hookResultsOf } from "../hooks.ts";
import {
  type BranchMoved,
  type Messages,
  messages,
  type RunOutcome,
  taskLanguage,
} from "../i18n/index.ts";
import { UNAVAILABLE_MINUTES } from "../inference/registry.ts";
import { addPod } from "../inference/spend.ts";
import { commits, instructionsOf } from "../instructions.ts";
import {
  type Cut,
  MARGIN,
  outputLimits,
  parsePlanOutput,
  parseRouteOutput,
  parseStageOutput,
  type RouteOutput,
} from "../output.ts";
import { type Flow, leg, legOf, nodeChosen, routeChoices, teamOf } from "../pipeline.ts";
import type { Conventions, MarkdownDialect } from "../platform/conventions.ts";
import type { Platform } from "../platform/platform.ts";
import type { FileChange, TreeFile } from "../platform/types.ts";
import {
  allowedPaths,
  type CheckedChanges,
  checkChanges,
  defaultIgnore,
  IGNORE_FILE,
  type Policy,
  STAGED_WORKFLOWS_DIR,
  stagedPath,
  stagePolicy,
  workflowPath,
} from "../policy.ts";
import { type PreviewFile, previewLink, previewPath } from "../preview.ts";
import type { CommandError } from "../problems.ts";
import { pullRequestBody, pullRequestFooter, pullRequestTitle, replaceFooter } from "../pull.ts";
import {
  applyCommands,
  type NodeStatus,
  nextDecisionId,
  pendingDecisions,
  planRecord,
  type Route,
  reportOf,
  restarted,
  type TaskRecord,
  unroutedRequests,
  withNode,
  writeAnswers,
} from "../record.ts";
import { type ReplayCommit, replayHistory } from "../replay.ts";
import { roundMembers } from "../rounds.ts";
import type { Runtime } from "../runtime/runtime.ts";
import type { Services } from "../services.ts";
import { resolveRun, type SettingsLayer, servedCounts } from "../settings.ts";
import {
  addRow,
  duration,
  parseCosts,
  parsePodTime,
  refreshCosts,
  type SpendRow,
} from "../spend.ts";
import {
  ASSETS_STAGE,
  customStates,
  isMediaStage,
  isWorkStage,
  MERGE_AGENT_STAGE,
  MERGE_STAGE,
  PREVIEW_STAGE,
  routedStageOfState,
  type Stage,
  stageState,
} from "../stages.ts";
import { isStageState, type State } from "../state.ts";
import { decisionsUrl, renderDecisions, renderRun, renderStatus, reportUrl } from "../status.ts";
import { commandsAfter, type TaskContext } from "../tasks.ts";
import {
  inlineText,
  type LinkResolver,
  oneLine,
  safeInline,
  safeMarkdown,
  truncate,
} from "../text.ts";
import {
  checkPlanResult,
  decodeText,
  isManifest,
  missingAttachmentsOf,
  missingToolsOf,
} from "../validate.ts";
import {
  frontMatter,
  isWebPath,
  WEB_DIR,
  WEB_TOOLS_DIR,
  type WebPage,
  webFileProblem,
  webPages,
} from "../webdocs.ts";
import { MAX_OUTPUT_BYTES } from "./agent.ts";
import { readTask, resultDir } from "./common.ts";
import { withStageKinds } from "./start.ts";
import { readTeamPlan, type TeamPlan } from "./team.ts";
import { agentContext, type TeamResult } from "./team-agent.ts";

/**
 * Validates what the earlier jobs produced and writes it to the platform. Runs no LLM. Everything it
 * reads from the agent's result is treated as untrusted.
 */
export async function apply(services: Services): Promise<void> {
  const { runtime } = services;
  const task = readTask(runtime);
  const io: Io = {
    repo: services.platform(),
    runtime,
    conventions: services.conventions,
    jobs: jobResults(runtime),
    resultDir: resultDir(runtime),
    workflowsPlatform: () => services.platform("workflows"),
  };
  const chain = chains(task.action, io.jobs.keyJob, io.jobs.keyStatus);
  if (task.action === "record") await recordAnswers(task, io);
  else if (task.action === "accept") await acceptWorkflows(task, io);
  // A refused key still chains when `chains` says so, as at a profile's cap or without room.
  else if (!(await keyFailed(task, io))) {
    if (task.action === "implement") await applyStage(task, io);
    else if (task.action === "route") await applyRoute(task, io);
    else await applyPlan(task, io);
  }
  await outputNextKeys(services, task, io);
  // The task's own next-run job reads it: each task's jobs start the next run themselves.
  runtime.output("chain", String(chain));
}

/** What apply works with. */
interface Io {
  repo: Platform;
  runtime: Runtime;
  conventions: Conventions;
  jobs: JobResults;
  /** Where the agent job's result is: `manifest.json`, `output.json` and `tree/`. */
  resultDir: string;
  /** The platform with credentials that may write workflows, to accept staged ones. */
  workflowsPlatform: () => Platform;
  /** How the run ended, as `finish` wrote it: whether the task goes on, and its record. */
  ended?: { goesOn: boolean; next: string; record: TaskRecord | undefined } | undefined;
}

/** What the earlier jobs report, from the step's inputs. Older workflow files lack some. */
export interface JobResults {
  /** The result of the key job: `success`, `failure`, `skipped` or `cancelled`. */
  keyJob: string;
  /**
   * Its status output: `opened`, `over-budget`, `over-organization-budget`, `task-budget-spent`,
   * `missing-credentials`, `concurrency-reached` or `profile-unavailable`.
   */
  keyStatus: string;
  /** Its reason output, in English, when it opened nothing. */
  keyReason: string;
  /** The result of the agent job. */
  agentJob: string;
  /** The task's total before the run, as `open-key` read it from the ledger. */
  taskSpent?: number | undefined;
  /** The repository's month before the run, and the organization's when it has a budget. */
  monthSpent?: number | undefined;
  organizationMonthSpent?: number | undefined;
  /** The task's total after the run, as `close-key` read it from the ledger. */
  taskTotal?: number | undefined;
  keyLimit?: number | undefined;
  runCost?: number | undefined;
  inputTokens?: number | undefined;
  outputTokens?: number | undefined;
  requests?: number | undefined;
  maxInputTokens?: number | undefined;
  tokensPerSecond?: number | undefined;
  /** What each run of the task spent, by run ID, as `close-key` read it from the ledger. */
  taskCosts?: Record<string, number> | undefined;
  /** Self-hosted inference: the pod that served the run. */
  pod?: string | undefined;
  /** The pod served several tasks: its billing is not this task's alone. */
  podShared?: boolean | undefined;
  /** A pod run's processing, idle and start costs, and its requests' times. */
  podTime?: PodTime | undefined;
}

export function jobResults(runtime: Runtime): JobResults {
  const amount = (name: string): number | undefined => {
    const value = Number.parseFloat(runtime.input(name));
    return Number.isFinite(value) ? value : undefined;
  };
  return {
    keyJob: runtime.input("key-job-result"),
    keyStatus: runtime.input("key-status"),
    keyReason: runtime.input("key-reason"),
    agentJob: runtime.input("agent-job-result"),
    taskSpent: amount("task-spent"),
    monthSpent: amount("month-spent"),
    organizationMonthSpent: amount("organization-month-spent"),
    taskTotal: amount("task-total"),
    keyLimit: amount("key-limit"),
    runCost: amount("run-cost"),
    inputTokens: amount("input-tokens"),
    outputTokens: amount("output-tokens"),
    requests: amount("requests"),
    maxInputTokens: amount("max-input-tokens"),
    tokensPerSecond: amount("tokens-per-second"),
    taskCosts: parseCosts(runtime.input("task-costs")),
    pod: /^[\w-]{1,64}$/.test(runtime.input("pod")) ? runtime.input("pod") : undefined,
    podShared: runtime.input("pod-shared") === "true",
    podTime: parsePodTime(runtime.input("pod-time")),
  };
}

/**
 * Outputs `next-keys` when the task goes on to a node it names: the settings keys its next node
 * may run on, which `release-pod` keeps the task's pods for, and no others (decision 6 of the plan
 * to stop pods nobody uses sooner). Nothing when the next node is unknown, or its keys cannot be
 * read, as when a profile's kind cannot be inferred: `release-pod` then keeps the pods as before.
 */
async function outputNextKeys(services: Services, task: TaskContext, io: Io): Promise<void> {
  const ended = io.ended;
  if (!ended?.goesOn || ended.next === "" || !task.admission) return;
  const node = ended.next as Stage;
  try {
    const stages = nodeAgents(task.flow, node, ended.record).roles;
    const filled = await withStageKinds(services, task, stages);
    const admission = filled.admission;
    if (!admission) return;
    const keys = nextNodeKeys(
      [admission.own, ...admission.inherited],
      task.flow,
      node,
      ended.record,
    );
    io.runtime.output("next-keys", JSON.stringify(keys));
  } catch (error) {
    io.runtime.info(
      `Could not read the settings keys of the ${node} node, so the task's pods stay kept for it: ${oneLine(error instanceof Error ? error.message : String(error))}`,
    );
  }
}

/** The stages a node's agents work on, a team's merge agent first, and how many run at once. */
function nodeAgents(
  flow: Flow,
  node: Stage,
  record: TaskRecord | undefined,
): { roles: Stage[]; count: number } {
  if (!teamOf(flow, node)) return { roles: [node], count: 1 };
  const { members } = roundMembers(flow, node, record, "");
  const roles = [MERGE_AGENT_STAGE as Stage, ...members];
  return { roles, count: roles.length };
}

/**
 * The settings keys a node may run on, sorted: at each count that serves each of its agents, its
 * profile's key when a pod serves it, and the keys of its tools' pods, which planning and routing
 * do not get. A team's agents are counted together, as `team-start` admits them.
 */
export function nextNodeKeys(
  layers: readonly SettingsLayer[],
  flow: Flow,
  node: Stage,
  record: TaskRecord | undefined,
): string[] {
  const { roles, count } = nodeAgents(flow, node, record);
  const keys = new Set<string>();
  for (const stage of roles) {
    const served = servedCounts(layers, stage, count);
    if (!served.ok) throw new Error(served.error);
    for (const offer of served.value) {
      if (offer.pod) keys.add(offer.key);
      if (stage === "route" || stage === "plan") continue;
      const run = resolveRun(
        layers,
        { stage, tasks: offer.tasks, stageCount: count },
        { profile: offer.profile },
      );
      if (!run.ok) throw new Error(run.error);
      for (const tool of run.value.tools) if (!tool.shared && tool.pod) keys.add(tool.pod.key);
    }
  }
  return [...keys].sort();
}

/**
 * Whether the task goes on to another agent run: it is in a routed stage or routing, or ready,
 * which the next run routes. A pod kept for the task is released otherwise (decision 12 of the
 * self-hosted inference plan).
 */
export function goesOn(state: State | "new"): boolean {
  return (
    state === "ready" ||
    state === "routing" ||
    routedStageOfState(state) !== undefined ||
    isStageState(state)
  );
}

/**
 * Whether to start another run once this one is applied. The next run's `select` finds out
 * whether any task can move, and stops without an LLM if none can. A run without a key moved
 * nothing: another one would pick the same task again, and again.
 */
export function chains(action: TaskContext["action"], keyJob: string, keyStatus: string): boolean {
  return (
    action === "record" ||
    action === "accept" ||
    // A run refused at its profile's cap starts the next, whose `select` makes it wait in view
    // (decision 6 of the plan for limiting concurrent instances of a profile), or, refused for no
    // room, serves it with the next profile (decision 4 of the plan for falling back to the next
    // profile).
    (keyJob === "success" &&
      (keyStatus === "opened" ||
        keyStatus === "concurrency-reached" ||
        keyStatus === "profile-unavailable"))
  );
}

/** Handles a run in which no key was created. Returns true if it did. */
async function keyFailed(task: TaskContext, io: Io): Promise<boolean> {
  const t = say(task);
  if (io.jobs.keyJob !== "success") {
    await finish(io, task, "blocked", {
      outcome: "failed",
      message: `${t.noKey} ${retryHint(t, task)}`,
    });
    return true;
  }
  const status = io.jobs.keyStatus;
  const spent = io.jobs.taskSpent ?? 0;
  const budget = task.settings["task-budget"];
  if (status === "task-budget-spent") {
    await finish(io, task, "blocked", {
      outcome: "blocked",
      message: t.taskBudgetSpent(t.money(spent), t.money(budget), t.money(MIN_RUN_BUDGET)),
    });
    return true;
  }
  if (status === "missing-credentials") {
    // The repository's configuration, which a maintainer fixes before the task can go on.
    await finish(io, task, "blocked", {
      outcome: "blocked",
      message: `${t.missingCredentials} ${retryHint(t, task)}`,
      errors: io.jobs.keyReason ? [oneLine(io.jobs.keyReason)] : [],
    });
    return true;
  }
  if (status !== "opened") {
    // Not the task's fault: go back to where it was, and try again in a later run.
    const limit = t.money(runLimit(budget, spent) ?? 0);
    const reason =
      status === "over-budget"
        ? t.monthlyBudgetReached(
            t.money(io.jobs.monthSpent ?? 0),
            t.money(task.settings["monthly-budget"]),
            limit,
          )
        : status === "over-organization-budget"
          ? t.organizationBudgetReached(
              t.money(io.jobs.organizationMonthSpent ?? 0),
              t.money(task.settings["organization-monthly-budget"] ?? 0),
              limit,
            )
          : status === "concurrency-reached"
            ? t.concurrencyReached(task.profile, task.settings.concurrency)
            : status === "profile-unavailable"
              ? t.profileUnavailable(task.profile, UNAVAILABLE_MINUTES)
              : t.noKey;
    await finish(io, task, task.fromState === "planning" ? "new" : task.fromState, {
      message: t.tryLater(reason),
      retry: true,
    });
    return true;
  }
  return false;
}

async function applyPlan(task: TaskContext, io: Io): Promise<void> {
  if (io.jobs.agentJob !== "success") {
    const t = say(task);
    return finish(io, task, "blocked", {
      outcome: "failed",
      message: `${t.planUnfinished} ${retryHint(t, task)}`,
    });
  }

  const dir = io.resultDir;
  const manifest = readJson(join(dir, "manifest.json"));
  const checked = checkPlanResult(manifest, task.planPath);
  if (!checked.ok) return blocked(io, task, checked.error);

  const planFile = join(dir, "tree", task.planPath);
  if (!lstatSync(planFile).isFile()) return blocked(io, task, `${task.planPath} is not a file.`);
  const plan = decodeText(readFileSync(planFile));
  if (plan === undefined) return blocked(io, task, `${task.planPath} is not UTF-8 text.`);

  const outputFile = join(dir, "output.json");
  if (!existsSync(outputFile)) return blocked(io, task, "The agent did not write output.json.");
  const output = parsePlanOutput(
    readFileSync(outputFile, "utf8").slice(0, MAX_OUTPUT_BYTES),
    outputLimits(task.settings),
    nextDecisionId(task.record),
  );
  if (!output.ok) return blocked(io, task, output.error);

  // A revised plan keeps the settled decisions, numbered before its own.
  const record = planRecord(task.record, {
    branch: task.branch,
    planPath: task.planPath,
    summary: output.value.summary,
    decisions: [...task.settled, ...output.value.decisions],
    // Commands posted before this plan existed do not answer its decisions.
    processedCommentId: task.processed.commentId,
    processedReviewId: task.processed.reviewId,
    language: output.value.language ?? task.record?.language,
  });
  await io.repo.commit({
    branch: task.branch,
    baseSha: task.baseSha,
    createBranch: !task.branchExists,
    // The settled decisions' answers, in the plan from the start.
    changes: [{ path: task.planPath, content: Buffer.from(writeAnswers(plan, record), "utf8") }],
    message: `Plan #${task.number}: ${truncate(oneLine(task.title), 60)}`,
  });

  const pending = pendingDecisions(record).length > 0;
  const state = pending ? "awaiting-decision" : "ready";
  const t = say(task, record);
  const ignored = checked.value.ignored.map((path) => t.ignoredChange(path));
  // The plan is a gate: answered decisions, or none, start the decisions leg.
  const status: NodeStatus = pending ? "decisions" : "done";
  await finish(io, task, state, {
    outcome: "done",
    status,
    record: withNode(record, "plan", {
      status,
      runs: 0,
      outputs: { report: truncate(output.value.summary, 2000) },
    }),
    errors: [...ignored, ...cutTexts(t, output.value.cuts)],
  });
}

/**
 * Commits a stage's work to the task branch, whatever its outcome, so no work is lost; then
 * moves the task to the next stage, or back, or to a human. Review commits nothing.
 */
async function applyStage(task: TaskContext, io: Io): Promise<void> {
  if (!task.record) return blocked(io, task, "The task has no record of its plan.");
  const stage = task.stage ?? "code";
  const { contract } = instructionsOf(task.flow, stage);
  // Review's changes, and those of any stage whose instructions say so, are discarded.
  const commitsWork = commits(contract);
  const flow = task.flow;
  const t = say(task);
  const dir = io.resultDir;
  const manifest = readJson(join(dir, "manifest.json"));
  if (!isManifest(manifest)) {
    return finish(io, task, "blocked", {
      outcome: "failed",
      message: `${t.noResult} ${retryHint(t, task)}`,
    });
  }
  const policy = stagePolicy(
    task,
    stage,
    io.conventions.workflows,
    contract.changes,
    contract.maxBytes,
    contract.maxFileBytes,
  );
  // The resolve-conflicts stage's merge, committed with two parents once it is checked.
  const merge =
    commitsWork && stage === MERGE_STAGE && manifest.merge && !manifest.merge.nothing
      ? await checkMerge(io, task, manifest, policy)
      : undefined;
  if (merge && !merge.ok) return blocked(io, task, merge.error);
  // Review's merge and checks stay in its sandbox.
  const checked = !commitsWork
    ? { ok: true as const, value: { accepted: [], staged: [], dropped: [] } }
    : merge
      ? { ok: true as const, value: merge.value }
      : checkChanges(manifest, policy);
  if (!checked.ok) return blocked(io, task, checked.error);
  if (stage === "web") {
    checked.value = await checkWebFiles(io.repo, task.baseSha, join(dir, "tree"), checked.value);
  }
  // What the maintainers should know of: dropped changes, and texts of the output that were cut.
  const warnings = checked.value.dropped.map(({ path, reason }) => t.droppedChange(path, reason));

  const outputFile = join(dir, "output.json");
  const output = existsSync(outputFile)
    ? parseStageOutput(
        readFileSync(outputFile, "utf8").slice(0, MAX_OUTPUT_BYTES),
        stage,
        contract,
        outputLimits(task.settings),
        io.conventions.workflows,
      )
    : { ok: false as const, error: "The agent did not write output.json." };

  // This node's runs in a row that did not finish it, review's rounds asking for changes
  // included; a maintainer's request starts every node's count over.
  const requested = task.requests.length > 0;
  const counted: TaskRecord =
    requested && task.record.nodes
      ? { ...task.record, nodes: restarted(task.record.nodes) }
      : task.record;
  const runs = (task.resume ? 0 : (counted.nodes?.[stage]?.runs ?? 0)) + 1;
  const maxRuns = task.settings["max-runs"];
  // The count blocks the task at its max-runs-th.
  const reached = (count: number): boolean => count >= maxRuns;
  // The task resumes at this node until it finishes. A run that awaits a workflow sets
  // `awaiting` again; any other outcome ends the wait.
  let record: TaskRecord = withNode(
    {
      ...counted,
      next: hereOf(task, stage),
      trigger: task.trigger ?? counted.trigger,
      awaiting: undefined,
    },
    stage,
    { runs },
  );
  /** The record with this node's status, and its report when it has one. */
  const ran = (base: TaskRecord, status: NodeStatus, report?: string): TaskRecord =>
    withNode(base, stage, {
      status,
      ...(report !== undefined ? { outputs: { ...base.nodes?.[stage]?.outputs, report } } : {}),
    });
  const unfinished = (
    outcome: "partial" | "out-of-time" | "out-of-budget",
    message: string,
    report?: string,
    updated: TaskRecord = record,
  ): Promise<void> =>
    finish(io, task, reached(runs) ? "blocked" : stageState(stage, flow), {
      outcome,
      record: ran(updated, outcome),
      message: reached(runs) ? `${message} ${t.maxRuns(stage, runs, maxRuns)}` : message,
      report,
      errors: warnings,
    });

  const tree = join(dir, "tree");
  const changes = [
    ...readChanges(tree, checked.value.accepted, policy.maxFileBytes),
    ...readChanges(tree, checked.value.staged, policy.maxFileBytes).map((change) => ({
      ...change,
      path: stagedPath(change.path, io.conventions.workflows),
    })),
  ];
  // A staged workflow also stands for the file the accept overwrites.
  const paths = [
    ...changes.map((change) => change.path),
    ...checked.value.staged.map((change) => change.path),
  ];
  /** The branch moved during the run, and nothing of it could be committed. */
  const moved = (reason: BranchMoved): Promise<void> =>
    finish(io, task, "blocked", {
      outcome: "blocked",
      record: ran(record, "blocked"),
      message: `${t.branchMoved} ${retryHint(t, task)}`,
      report: output.ok ? output.value.summary : undefined,
      errors: [t.branchMovedReason(reason), ...warnings],
    });
  let head = task.baseSha;
  // A merge is committed only once its agent resolved it: never half-resolved.
  const mergeDone = output.ok && output.value.status === "done";
  if (merge && !mergeDone) {
    changes.length = 0;
    warnings.push(
      "The merge of the default branch is not committed: the agent did not resolve it. The next run starts it again.",
    );
  }
  if (changes.length > 0) {
    const committed = await commitOnBranch(io, {
      ...(merge ? { mergeParent: merge.parent } : {}),
      branch: task.branch,
      baseSha: head,
      createBranch: !task.branchExists,
      changes,
      message:
        (output.ok ? output.value.commitMessage : undefined) ??
        `${STAGE_NAMES[stage] ?? capitalized(stage)} for #${task.number}`,
      paths,
    });
    if (!committed.ok) return moved(committed.reason);
    head = committed.head;
  }

  if (!output.ok) {
    if (manifest.timedOut) {
      return unfinished("out-of-time", t.outOfTime);
    }
    if (manifest.budget) return unfinished("out-of-budget", t.outOfBudget);
    const exit = manifest.exitCode === 0 ? "" : ` The agent exited with code ${manifest.exitCode}.`;
    return blocked(io, task, `${output.error}${exit}`, warnings, ran(record, "failed"));
  }

  warnings.push(...cutTexts(t, output.value.cuts));
  const { status, summary, reason } = output.value;
  // The stage's declared outputs, this run's: the pipeline's `result` gives them.
  record = withDeclared(record, stage, output.value.outputs);
  // A wrap-up's output: the run is out of time or budget whatever it reports, unless the plan is
  // blocked. Review's wrap-up only reports, and its status stands.
  if (manifest.wrappedUp && status !== "blocked" && commitsWork) {
    if (manifest.timedOut) return unfinished("out-of-time", t.outOfTimeWrappedUp, summary);
    if (manifest.budget) return unfinished("out-of-budget", t.outOfBudgetWrappedUp, summary);
  }
  switch (status) {
    case "partial":
      // Review commits nothing, nor does a stage whose instructions say so: its next run gets
      // what it did as notes.
      if (!commitsWork) {
        const notes = ran({ ...record, last: stage }, "partial", truncate(summary, 4000));
        return unfinished(
          "partial",
          stage === "review" ? t.reviewPartial : t.partial,
          summary,
          notes,
        );
      }
      // An output it wrote before its provider refused it for its budget.
      if (manifest.budget) return unfinished("out-of-budget", t.outOfBudget, summary);
      return unfinished("partial", t.partial, summary);
    case "blocked":
      return finish(io, task, "blocked", {
        outcome: "blocked",
        record: ran(record, "blocked"),
        message: `${t.stageNeedsMaintainer(stage)} ${t.stageBlockedHint}`,
        report: summary,
        errors: [t.agentReports(reason ?? ""), ...warnings],
      });
    case "awaiting-workflow": {
      const workflows = output.value.workflows ?? [];
      const staged = new Set(
        [...(await io.repo.filesUnder(head, STAGED_WORKFLOWS_DIR)).keys()].map((path) =>
          workflowPath(path, io.conventions.workflows),
        ),
      );
      const present = new Set([
        ...(await io.repo.filesUnder(head, io.conventions.workflows.dir)).keys(),
        ...staged,
      ]);
      const missing = workflows.filter((path) => !present.has(path));
      if (missing.length > 0) {
        return blocked(
          io,
          task,
          t.missingWorkflows(missing.join(", ")),
          warnings,
          ran(record, "blocked"),
        );
      }
      const deferring = isWorkStage(stage) ? defer(record, stage, workflows, staged) : undefined;
      if (deferring) {
        const next = (record.next ?? []).slice(1).find(isWorkStage);
        return handOver(
          "awaiting-workflow",
          summary,
          deferring,
          t.deferredWorkflows(stage, workflows.join(", "), reason ?? "", next),
        );
      }
      return finish(io, task, "awaiting-workflow", {
        outcome: "awaiting-workflow",
        // Waiting is no unfinished run.
        record: withNode(ran({ ...record, awaiting: workflows }, "awaiting-workflow"), stage, {
          runs: runs - 1,
        }),
        message: t.awaitingWorkflows(stage, workflows.join(", "), reason ?? ""),
        report: summary,
        errors: warnings,
      });
    }
    case "decisions": {
      // Review's questions are answered before the code stage acts on its report.
      const offset = record.decisions.length;
      const added = (output.value.decisions ?? []).map((decision) => ({
        ...decision,
        id: decision.id + offset,
      }));
      if (stage === "review") await postReview(io, t, task, record, summary, reason);
      // Once they are answered, the decisions leg starts again, at its entry node.
      const asked: TaskRecord = withNode(
        {
          ...record,
          decisions: [...record.decisions, ...added],
          next: undefined,
          trigger: undefined,
          // Review's questions are its notes for the stages that act on the answers.
          last: stage === "review" ? stage : record.last,
        },
        stage,
        { status: "decisions", runs: 0 },
      );
      return finish(io, task, "awaiting-decision", {
        outcome: "decisions",
        record: stage === "review" ? ran(asked, "decisions", truncate(summary, 4000)) : asked,
        message: t.stageDecisions(stage, added.length),
        report: summary,
        errors: warnings,
      });
    }
    case "changes": {
      // Review's runs count its rounds asking for changes.
      await postReview(io, t, task, record, summary, reason);
      const notes = truncate(`${reason ?? ""}\n\n${summary}`, 4000);
      if (reached(runs)) {
        return finish(io, task, "blocked", {
          outcome: "changes",
          record: ran({ ...record, last: stage }, "changes", notes),
          message: t.reviewRounds(runs, maxRuns),
          report: summary,
          errors: warnings,
        });
      }
      // Back to the node whose entry lists `changes`, which addresses the review.
      const next = legOf(task.flow, "changes");
      return finish(io, task, stageState(next[0] ?? "route", flow), {
        outcome: "changes",
        record: ran({ ...record, next, trigger: "changes", last: stage }, "changes", notes),
        report: summary,
        errors: warnings,
      });
    }
  }

  if (stage !== "review") {
    return status === "skipped"
      ? handOver("skipped", reason ?? "", record, undefined, t.skipped(reason ?? ""))
      : handOver("done", summary, record);
  }

  const reviewed = ran(withNode(record, stage, { runs: 0 }), "done", truncate(summary, 2000));
  // The repository's own stages after review work before the task is done.
  if ((reviewed.next ?? []).length > 1) {
    await postReview(io, t, task, reviewed, summary, undefined);
    return handOver("done", summary, reviewed);
  }
  return reviewPassed(reviewed, summary);

  /**
   * Hands the task over to the next stage of its route, with this stage's report as its notes.
   * Review always ends a route, also one recorded before it had to. When code ends, the pull
   * request opens as a draft.
   */
  async function handOver(
    outcome: "done" | "skipped" | "awaiting-workflow",
    report: string,
    base: TaskRecord,
    message?: string,
    notes = report,
  ): Promise<void> {
    // The next node of the leg; review, which has the last word, ends every leg, or the
    // repository's own stages after it.
    const rest = (base.next ?? []).slice(1);
    const pastReview = stage === "review" || (flow.after.review ?? []).includes(stage);
    const next: Stage[] = rest.length > 0 ? rest : pastReview ? [] : ["review"];
    // Kept short: the record lives in the status comment, which the platform limits in size.
    const text = truncate(notes, 2000);
    const updated: TaskRecord = withNode(
      {
        ...base,
        next,
        last: stage,
        commitMessage:
          stage === "code" && output.ok && output.value.commitMessage
            ? output.value.commitMessage
            : base.commitMessage,
      },
      stage,
      { status: outcome, runs: 0, outputs: { ...base.nodes?.[stage]?.outputs, report: text } },
    );
    if (stage === "code") {
      updated.pullRequest = await openPullRequest(io, task, updated, "draft");
    }
    // The last stage after review ends the work, as review passing does without them.
    if (next.length === 0) return reviewPassed(updated, report, false);
    return finish(io, task, stageState(next[0] ?? "review", flow), {
      outcome,
      record: updated,
      message,
      report,
      errors: warnings,
    });
  }

  /**
   * Ends the work once review passed, and the stages after it, if any: adds the proposed
   * `.codemanignore` if the repository has none, opens or updates the pull request and marks it
   * ready, unless staged workflows still wait for a maintainer, and posts review's report on it,
   * unless review posted it already.
   */
  async function reviewPassed(record: TaskRecord, report: string, post = true): Promise<void> {
    if (task.ignore === null && (await io.repo.readFile(task.branch, IGNORE_FILE)) === undefined) {
      const committed = await commitOnBranch(io, {
        branch: task.branch,
        baseSha: head,
        createBranch: false,
        changes: [
          {
            path: IGNORE_FILE,
            content: Buffer.from(defaultIgnore(io.conventions.workflows), "utf8"),
          },
        ],
        message: `Add ${IGNORE_FILE}\n\nThe paths Codeman's agent may not change. Review them before merging.`,
        paths: [IGNORE_FILE],
      });
      if (!committed.ok) return moved(committed.reason);
      head = committed.head;
    }
    // Listed, and recorded, as review read them.
    const files = await io.repo.filesUnder(head, STAGED_WORKFLOWS_DIR);
    const staged = [...files.keys()].map((path) => workflowPath(path, io.conventions.workflows));
    const next = afterReview(t, record, staged, task.flow);
    const pullRequest = await openPullRequest(
      io,
      task,
      record,
      next.state === "done" ? "ready" : "draft",
    );
    const done = { ...next.record, pullRequest };
    if (post) await postReview(io, t, { ...task, record: done }, done, report, undefined);
    await finish(io, task, next.state, {
      outcome: "done",
      pullRequestWritten: true,
      record: done,
      message: next.message,
      report,
      errors: warnings,
      staged: files,
    });
  }
}

/** The node a run of `task` works on: its stage, the route or the plan; none without an agent. */
function nodeOf(task: TaskContext): Stage | undefined {
  if (task.action === "implement") return task.stage ?? "code";
  if (task.action === "route" || task.action === "plan") return task.action;
  return undefined;
}

/** The leg as this node works in it: from this node on. */
function hereOf(task: TaskContext, stage: Stage): Stage[] {
  return task.leg[0] === stage ? task.leg : leg(task.flow, stage);
}

/**
 * Commits a run's changes on the task branch. When the branch moved since `baseSha`, as when a
 * maintainer pushed during the run, commits them on its new head instead, if the new commits
 * change none of `paths`. Once: a branch that moves again is left as it is.
 */
async function commitOnBranch(
  io: Io,
  options: Parameters<Platform["commit"]>[0] & { paths: readonly string[] },
): Promise<{ ok: true; head: string } | { ok: false; reason: BranchMoved }> {
  const { paths, ...commit } = options;
  try {
    return { ok: true, head: await io.repo.commit(commit) };
  } catch (error) {
    if (commit.createBranch) throw error;
    const head = await movedTo(io, commit.branch, commit.baseSha, error);
    // A merge's first parent is the head it was resolved on: it is never moved to another.
    if (commit.mergeParent) return { ok: false, reason: { kind: "moved-again" } };
    const changed = await io.repo.changedPaths(commit.baseSha, head);
    if (changed === undefined) return { ok: false, reason: { kind: "not-compared" } };
    const ours = new Set(paths);
    const conflicts = [...new Set(changed.filter((path) => ours.has(path)))].sort();
    if (conflicts.length > 0) return { ok: false, reason: { kind: "conflict", paths: conflicts } };
    io.runtime.info(`${commit.branch} moved during the run; committing on its head ${head}.`);
    try {
      return { ok: true, head: await io.repo.commit({ ...commit, baseSha: head }) };
    } catch (again) {
      await movedTo(io, commit.branch, head, again);
      return { ok: false, reason: { kind: "moved-again" } };
    }
  }
}

/** The branch's head, after a commit on `baseSha` failed because it moved; else the error. */
async function movedTo(io: Io, branch: string, baseSha: string, error: unknown): Promise<string> {
  const head = await io.repo.branchSha(branch);
  if (head === undefined || head === baseSha) throw error;
  io.runtime.warning(`${branch} moved during the run: ${oneLine(String(error))}`);
  return head;
}

/**
 * Checks the resolve-conflicts stage's merge before it is committed with two parents
 * (docs/tasks/checks-and-hooks.md): its first parent is the head the job started from, its second
 * a commit of the default branch, no conflict marker is left, no path of the workflows directory
 * changes, and every change is either the default branch's content or a resolution the stage's
 * policy keeps. The changes to commit, or why the merge cannot be.
 */
export async function checkMerge(
  io: Pick<Io, "repo" | "conventions">,
  task: Pick<TaskContext, "baseSha" | "defaultBranch">,
  manifest: Manifest,
  policy: Policy,
): Promise<
  | { ok: true; parent: string; value: { accepted: Change[]; staged: Change[]; dropped: [] } }
  | { ok: false; error: string }
> {
  const merge = manifest.merge;
  const sha = /^[0-9a-f]{40}$/;
  const fail = (error: string) => ({
    ok: false as const,
    error: `${error} Merge the default branch into the task branch by hand, or with /codeman fix.`,
  });
  if (!merge || !sha.test(merge.parent) || merge.base !== task.baseSha) {
    return fail("The merge does not start from the task branch's head the job checked out.");
  }
  if (!(await io.repo.contains(task.defaultBranch, merge.parent))) {
    return fail(`The merged commit ${merge.parent} is not a commit of the default branch.`);
  }
  if (merge.markers.length > 0) {
    return fail(
      `Conflict markers remain in ${merge.markers.map((path) => `\`${oneLine(path)}\``).join(", ")}.`,
    );
  }
  const workflows = io.conventions.workflows.dir;
  const touched = manifest.changes.filter((change) => change.path.startsWith(workflows));
  if (touched.length > 0) {
    return fail(
      `The merge changes ${touched.map((change) => `\`${oneLine(change.path)}\``).join(", ")}, under ${workflows}: committing it needs a permission Codeman's apply job does not hold.`,
    );
  }
  const fromDefault = new Set(merge.fromDefault);
  const merged = manifest.changes.filter((change) => fromDefault.has(change.path));
  if (merged.some((change) => change.status !== "deleted" && change.type !== "file")) {
    return fail("The merge brings a path that is not a regular file.");
  }
  const ours = checkChanges(
    { ...manifest, changes: manifest.changes.filter((change) => !fromDefault.has(change.path)) },
    policy,
  );
  if (!ours.ok) return fail(ours.error);
  if (ours.value.dropped.length > 0 || ours.value.staged.length > 0) {
    const paths = [...ours.value.dropped, ...ours.value.staged].map(
      (change) => `\`${oneLine(change.path)}\``,
    );
    return fail(
      `The merge's resolution changes ${paths.join(", ")}, which the stage may not change.`,
    );
  }
  return {
    ok: true,
    parent: merge.parent,
    value: { accepted: [...merged, ...ours.value.accepted], staged: [], dropped: [] },
  };
}

/**
 * Records the routing agent's choice and starts its first stage; review always ends the route.
 * A route that cannot be used blocks the task: no routed node runs on it, and its requests wait
 * for the route after `/codeman continue`.
 */
async function applyRoute(task: TaskContext, io: Io): Promise<void> {
  if (!task.record) return blocked(io, task, "The task has no record of its plan.");
  const t = say(task);
  // The requests the router handled, which its stages read again: from those an earlier route
  // that could not be used left.
  const after = unroutedRequests(task.record)?.after ?? {
    commentId: task.record.processedCommentId,
    reviewId: task.record.processedReviewId ?? 0,
  };
  const requests =
    task.requests.length > 0 || task.reviews.length > 0
      ? { after, upTo: task.processed }
      : undefined;
  // The routed nodes after the route in its leg, among which it chooses.
  const choices = routeChoices(task.flow, task.leg);
  const start = (route: Route, view: Parameters<typeof finish>[3]): Promise<void> => {
    // The nodes of the leg the route chose, and those it does not choose among.
    const chosen = new Set<Stage>(route.stages.map((step) => step.stage));
    const after = task.leg.slice(1).filter((node) => nodeChosen(task.flow, node, chosen));
    const next: Stage[] = after.length > 0 ? after : ["review"];
    const record: TaskRecord = withNode(
      {
        ...(task.record as TaskRecord),
        next,
        trigger: task.trigger ?? task.record?.trigger,
      },
      "route",
      { status: "done", runs: 0, outputs: { route } },
    );
    // A dynamic team's members (docs/tasks/teams.md): `${{ needs.route.outputs.stages }}`.
    io.runtime.output("stages", route.stages.map((step) => step.stage).join(" "));
    return finish(io, task, stageState(next[0] ?? "review", task.flow), { ...view, record });
  };
  const block = (error: string, unfinished: boolean): Promise<void> => {
    io.runtime.error(oneLine(error));
    // It resumes at the route, with no stage chosen: no routed node of this run starts, and the
    // requests it saw stay for the next route.
    const record: TaskRecord = withNode(
      {
        ...(task.record as TaskRecord),
        next: task.leg,
        trigger: task.trigger ?? task.record?.trigger,
      },
      "route",
      {
        status: "failed",
        runs: 0,
        outputs: { route: { stages: [], skipped: [], requests } },
      },
    );
    return finish(io, task, "blocked", {
      outcome: "failed",
      record,
      message: t.routeBlocked(unfinished),
      errors: [error],
    });
  };

  const outputFile = join(io.resultDir, "output.json");
  if (io.jobs.agentJob !== "success" || !existsSync(outputFile)) {
    return block("The routing agent did not finish, or wrote no output.json.", true);
  }
  const output = parseRouteOutput(
    readFileSync(outputFile, "utf8").slice(0, MAX_OUTPUT_BYTES),
    outputLimits(task.settings),
    choices,
  );
  if (!output.ok) return block(output.error, false);
  const { value } = output;
  const cuts = cutTexts(t, value.cuts);
  // Kept short: the record lives in the status comment, which the platform limits in size.
  const skipped = value.skipped.map(({ stage, reason }) => ({
    stage,
    reason: truncate(reason, 1000),
  }));
  const stages = value.route.map(({ stage, brief }) => ({ stage, brief: truncate(brief, 2000) }));
  return start(
    { stages, skipped, requests },
    {
      outcome: "done",
      message: t.routeChosen(stages.map(({ stage }) => t.stage(stage)).join(", ")),
      report: routeReport(t, value),
      errors: cuts,
    },
  );
}

/** The routing agent's report: its summary, the route with briefs, and what it left out. */
function routeReport(t: Messages, output: RouteOutput): string {
  const lines = [output.summary, "", `**${t.routeLabel}**`, ""];
  for (const { stage, brief } of output.route) {
    lines.push(`1. **${t.stage(stage)}**: ${oneLine(brief)}`);
  }
  if (output.skipped.length > 0) {
    lines.push("", `**${t.leftOutLabel}**`, "");
    for (const { stage, reason } of output.skipped) {
      lines.push(`- **${t.stage(stage)}**: ${oneLine(reason)}`);
    }
  }
  return lines.join("\n");
}

/** A name with its first letter in capitals, for a commit message's subject. */
function capitalized(name: string): string {
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/**
 * The record with a stage's declared outputs from this run: they replace the ones it recorded
 * before, and keep its report and the route's choice.
 */
function withDeclared(
  record: TaskRecord,
  stage: Stage,
  declared: Record<string, string | number | boolean | string[]>,
): TaskRecord {
  const previous = record.nodes?.[stage]?.outputs;
  if (Object.keys(declared).length === 0 && !previous) return record;
  return withNode(record, stage, {
    outputs: {
      ...(previous?.report !== undefined ? { report: previous.report } : {}),
      ...(previous?.route !== undefined ? { route: previous.route } : {}),
      ...declared,
    },
  });
}

const STAGE_NAMES: Record<string, string> = {
  web: "Third-party docs",
  design: "Design",
  code: "Code",
  test: "Tests",
  review: "Review",
};

/**
 * Opens the task's pull request, or updates it: a draft while stages still work on it, ready
 * for review once review passes. Repositories without draft pull requests get a regular one.
 */
async function openPullRequest(
  io: Io,
  task: TaskContext,
  record: TaskRecord,
  mode: "draft" | "ready",
): Promise<number> {
  const t = say(task, record);
  const title = pullRequestTitle(task.title);
  const body = pullRequestBody({
    t,
    conventions: io.conventions,
    closes: io.repo.closingReference(task.number),
    planPath: task.planPath,
    planUrl: io.repo.fileUrl(task.branch, task.planPath),
    planSummary: record.summary,
    summary:
      mode === "ready"
        ? t.readySummary(reportOf(record, "code"), reportOf(record, "test"))
        : t.draftSummary,
    commitMessage: record.commitMessage ?? "",
    runUrl: task.runUrl,
    spent: spentLine(t, task, runCosts(io, task).task),
  });
  const existing = await io.repo.findChangeRequest(task.branch);
  if (existing === undefined) {
    return io.repo.openChangeRequest({
      head: task.branch,
      base: task.defaultBranch,
      title,
      body,
      draft: mode === "draft",
    });
  }
  await io.repo.updateChangeRequest(existing, { title, body });
  if (mode === "ready") await io.repo.markReady(existing);
  return existing;
}

/** Posts the review report on the pull request, as safe Markdown. */
async function postReview(
  io: Io,
  t: Messages,
  task: TaskContext,
  record: TaskRecord,
  report: string,
  changes: string | undefined,
): Promise<void> {
  const pullRequest = record.pullRequest ?? (await io.repo.findChangeRequest(task.branch));
  if (pullRequest === undefined) return;
  const body = [
    `### ${t.reviewHeading}`,
    "",
    safeMarkdown(report, io.conventions.markdown),
    ...(changes
      ? ["", `#### ${t.reviewChanges}`, "", safeMarkdown(changes, io.conventions.markdown)]
      : []),
    "",
    `<sub>[${t.run}](${task.runUrl})</sub>`,
  ].join("\n");
  await io.repo.commentOnChangeRequest(pullRequest, body);
}

/** Updates the last line of Codeman's description, if a human has not removed it. */
async function updateFooter(repo: Platform, number: number, footer: string): Promise<void> {
  const { title, body } = await repo.getChangeRequest(number);
  const updated = replaceFooter(body, footer);
  if (updated !== body) await repo.updateChangeRequest(number, { title, body: updated });
}

/**
 * Moves the staged workflows into the workflow directory on the task branch, with a token that
 * may write workflows, if they are what Codeman listed for the maintainer to read: each staged
 * file's blob must be the one the record keeps, and no listed file may be gone.
 */
async function acceptWorkflows(task: TaskContext, io: Io): Promise<void> {
  const accept = task.accept;
  if (!task.record || !accept) return blocked(io, task, "Nothing to accept.");
  const t = say(task);
  const done = (message: string, errors: string[] = []): Promise<void> =>
    finish(io, task, task.fromState, {
      outcome: "failed",
      record: { ...task.record, acceptedCommentId: accept.id } as TaskRecord,
      message,
      errors,
      retry: true,
    });

  const head = await io.repo.branchSha(task.branch);
  const staged = head ? await io.repo.filesUnder(head, STAGED_WORKFLOWS_DIR) : new Map();
  if (!head || staged.size === 0) return done(t.nothingStaged);
  // The versions the status comment listed, by blob: commit dates are the committer's to choose.
  const listed = task.record.staged;
  if (!listed) return done(t.stagedUnrecorded);
  const changed = [...new Set([...staged.keys(), ...Object.keys(listed)])]
    .filter((path) => staged.get(path)?.sha !== listed[path])
    .sort()
    .map((path) => workflowPath(path, io.conventions.workflows));
  if (changed.length > 0) {
    return done(t.stagedChanged, [t.stagedChangedDetail(changed.join(", "))]);
  }

  const moved = [...staged.keys()].map((path) => workflowPath(path, io.conventions.workflows));
  await io.workflowsPlatform().commit({
    branch: task.branch,
    baseSha: head,
    createBranch: false,
    changes: [...staged].flatMap(([path, file]) => [
      {
        path: workflowPath(path, io.conventions.workflows),
        content: null,
        sha: file.sha,
        mode: file.mode,
      },
      { path, content: null },
    ]),
    message: `Accept workflows for #${task.number}\n\nAccepted by ${accept.author} in comment ${accept.id}.`,
  });
  const next = afterAccept(t, task.fromState, task.record, accept.author, moved, task.flow);
  const record: TaskRecord = { ...next.record, acceptedCommentId: accept.id };
  // Review already passed, and nothing waits for the workflows' runs: the work is done.
  if (next.state === "done") record.pullRequest = await openPullRequest(io, task, record, "ready");
  await finish(io, task, next.state, {
    outcome: "done",
    record,
    message: `${t.accepted(accept.author, moved.join(", "))} ${next.message}`.trim(),
    retry: true,
    pullRequestWritten: next.state === "done",
  });
}

/**
 * The record of a stage that waits for workflows still staged, which cannot run before a
 * maintainer accepts them: review goes first, and the stage goes on with their results after
 * the accept. Undefined when every awaited workflow is already accepted.
 */
export function defer(
  record: TaskRecord,
  stage: Stage,
  workflows: readonly string[],
  staged: ReadonlySet<string>,
): TaskRecord | undefined {
  return workflows.some((path) => staged.has(path))
    ? { ...record, deferred: { stage, workflows: [...workflows] } }
    : undefined;
}

/**
 * Where a task goes once review passed. Staged workflows would be merged where they never
 * run, so they wait for the accept, and the pull request stays a draft. A stage that deferred
 * their runs, when they were accepted meanwhile, waits for them now.
 */
export function afterReview(
  t: Messages,
  record: TaskRecord,
  staged: readonly string[],
  flow: Flow,
): { state: State; record: TaskRecord; message: string } {
  // The leg is over: every count starts over, and the route's choice goes.
  const reviewed: TaskRecord = {
    ...record,
    next: undefined,
    trigger: undefined,
    last: undefined,
    ...(record.nodes ? { nodes: restarted(record.nodes, { route: true }) } : {}),
  };
  if (staged.length > 0) {
    return {
      state: "awaiting-workflow",
      record: { ...reviewed, reviewed: true },
      message: t.acceptAfterReview(staged.join(", ")),
    };
  }
  const deferred = record.deferred;
  if (deferred) {
    return {
      state: "awaiting-workflow",
      record: {
        ...reviewed,
        next: leg(flow, deferred.stage),
        awaiting: deferred.workflows,
        deferred: undefined,
      },
      message: t.acceptWaits,
    };
  }
  return { state: "done", record: reviewed, message: t.workDone };
}

/**
 * Where a task goes once a maintainer accepted its staged workflows:
 * - after review passed, to the runs a stage deferred, or else to done;
 * - a task that waits for them goes on when their runs finish;
 * - a blocked stage resumes, with a fresh run count, since accepting answers what it most
 *   likely waited for.
 */
export function afterAccept(
  t: Messages,
  state: State | "new",
  record: TaskRecord,
  by: string,
  workflows: string[],
  flow: Flow,
): { state: State | "new"; record: TaskRecord; message: string } {
  const accepted = { ...record, accepted: { by, workflows } };
  if (state === "awaiting-workflow" && record.reviewed) {
    const reviewed = { ...accepted, reviewed: undefined };
    const deferred = record.deferred;
    if (!deferred) {
      return { state: "done", record: { ...reviewed, accepted: undefined }, message: t.workDone };
    }
    return {
      state,
      record: withNode(
        {
          ...reviewed,
          next: leg(flow, deferred.stage),
          awaiting: deferred.workflows,
          deferred: undefined,
        },
        deferred.stage,
        { runs: 0 },
      ),
      message: t.acceptWaits,
    };
  }
  if (state === "awaiting-workflow") {
    return { state, record: accepted, message: t.acceptWaits };
  }
  const stopped = record.next?.[0];
  if (state === "blocked" && stopped && isWorkStage(stopped)) {
    return {
      state: stageState(stopped, flow),
      record: withNode(accepted, stopped, { runs: 0 }),
      message: t.acceptResumes(stopped),
    };
  }
  return { state, record: accepted, message: "" };
}

/**
 * The web stage's pages and tools that follow the format; the others are dropped, with why.
 * Tools are checked first, so a page may name a tool written in the same run only if it is
 * valid. Other tools must be on the branch at `ref`.
 */
async function checkWebFiles(
  repo: Platform,
  ref: string,
  tree: string,
  checked: CheckedChanges,
): Promise<CheckedChanges> {
  const text = (path: string): string => {
    const file = join(tree, path);
    return lstatSync(file).isFile() ? readFileSync(file, "utf8") : "";
  };
  const written = checked.accepted.filter(
    (change) => change.status !== "deleted" && isWebPath(change.path),
  );
  const tools = new Set<string>();
  const dropped = [...checked.dropped];
  const bad = new Set<string>();
  for (const change of written.filter((file) => file.path.startsWith(WEB_TOOLS_DIR))) {
    const problem = webFileProblem(change.path, text(change.path), () => true);
    if (!problem) {
      tools.add(change.path);
      continue;
    }
    bad.add(change.path);
    dropped.push({ path: change.path, reason: { kind: "invalid-web-page", problem } });
  }
  const onBranch = new Map<string, boolean>();
  for (const change of written.filter((file) => !file.path.startsWith(WEB_TOOLS_DIR))) {
    const content = text(change.path);
    const tool = frontMatter(content)?.get("tool");
    if (tool?.startsWith(WEB_TOOLS_DIR) && !tools.has(tool) && !onBranch.has(tool)) {
      onBranch.set(tool, !bad.has(tool) && (await repo.readFile(ref, tool)) !== undefined);
    }
    const problem = webFileProblem(
      change.path,
      content,
      (path) => tools.has(path) || onBranch.get(path) === true,
    );
    if (problem) {
      bad.add(change.path);
      dropped.push({ path: change.path, reason: { kind: "invalid-web-page", problem } });
    }
  }
  return {
    ...checked,
    accepted: checked.accepted.filter((change) => !bad.has(change.path)),
    dropped,
  };
}

/**
 * The record's pages under `docs/web/`, as they are on the task branch now, or on the default
 * branch before the task has one. Failures keep what the record had: the list is informational.
 */
async function currentWebPages(
  io: Io,
  task: TaskContext,
  known: Record<string, WebPage> | undefined,
): Promise<Record<string, WebPage> | undefined> {
  for (const ref of [task.branch, task.defaultBranch]) {
    try {
      return await webPages(io.repo, ref, known);
    } catch {
      // The task branch may not exist yet.
    }
  }
  io.runtime.warning(`Could not read the pages under ${WEB_DIR}.`);
  return known;
}

/** Reads the accepted changes from the agent's result. Each file is checked again. */
function readChanges(
  tree: string,
  accepted: readonly Change[],
  maxFileBytes: number,
): FileChange[] {
  return accepted.map((change) => {
    if (change.status === "deleted") return { path: change.path, content: null };
    const file = join(tree, change.path);
    const stats = lstatSync(file);
    if (!stats.isFile() || stats.size > maxFileBytes) {
      throw new Error(`${oneLine(change.path)} changed after it was checked.`);
    }
    return {
      path: change.path,
      content: readFileSync(file),
      mode: change.mode === "100755" ? "100755" : "100644",
    };
  });
}

async function recordAnswers(task: TaskContext, io: Io): Promise<void> {
  if (!task.record) return blocked(io, task, "The task has no record of its decisions.");
  const sources = commandsAfter(task.comments, task.record.processedCommentId);
  const { record, errors } = applyCommands(task.record, sources);

  const plan = await io.repo.readFile(task.branch, task.planPath);
  if (plan === undefined) {
    return blocked(io, task, `The plan ${task.planPath} is missing from ${task.branch}.`);
  }
  const updated = writeAnswers(plan, record);
  if (updated !== plan) {
    const head = await io.repo.branchSha(task.branch);
    if (!head) return blocked(io, task, `The branch ${task.branch} is missing.`);
    await io.repo.commit({
      branch: task.branch,
      baseSha: head,
      createBranch: false,
      changes: [{ path: task.planPath, content: Buffer.from(updated, "utf8") }],
      message: `Record decisions for #${task.number}`,
    });
  }

  const pending = pendingDecisions(record).length;
  const t = say(task);
  await finish(io, task, pending === 0 ? "ready" : "awaiting-decision", {
    record,
    errors: errors.map((error) => commandError(t, error)),
    message: pending === 0 ? t.allAnswered : t.stillPending(pending),
  });
}

/** Whether a stage's run comment shows its files: the preview's, the media stages' and assets'. */
function showsFiles(stage: string | undefined): stage is Stage {
  return stage === PREVIEW_STAGE || stage === ASSETS_STAGE || isMediaStage(stage);
}

/** For a run of a stage that shows its files, the report's links to them (`stageLinks`). */
async function previewLinks(io: Io, task: TaskContext): Promise<LinkResolver | undefined> {
  const stage = task.stage;
  if (task.action !== "implement" || !showsFiles(stage)) return undefined;
  return (await stageLinks(io, task, [stage])).get(stage);
}

/**
 * For each of `stages`, the report's links to its files, as the branch holds them now: images
 * inline, other files as links, each pinned to the branch's head commit. The preview's are the
 * files of the task's preview folder; a media stage's or the assets stage's, the files of the
 * branch its contract lets it change, by their paths from the repository's root. Without them, as
 * when the files cannot be read, the report's links show as text.
 */
async function stageLinks(
  io: Io,
  task: TaskContext,
  stages: readonly Stage[],
): Promise<Map<Stage, LinkResolver>> {
  const links = new Map<Stage, LinkResolver>();
  if (stages.length === 0) return links;
  try {
    const head = await io.repo.branchSha(task.branch);
    if (!head) return links;
    const md = io.conventions.markdown;
    let tree: Map<string, TreeFile> | undefined;
    for (const stage of stages) {
      const folder = stage === PREVIEW_STAGE ? `${previewPath(task.planPath)}/` : "";
      if (folder === "") tree ??= await io.repo.filesUnder(head, "");
      const found = folder === "" ? (tree ?? new Map()) : await io.repo.filesUnder(head, folder);
      const allowed =
        stage === PREVIEW_STAGE
          ? undefined
          : allowedPaths(
              stagePolicy(
                task,
                stage,
                io.conventions.workflows,
                instructionsOf(task.flow, stage).contract.changes,
              ),
              [...found.keys()].filter((path) => path !== task.planPath),
            );
      const files = new Map<string, PreviewFile>();
      for (const [path, file] of found) {
        if (allowed && !allowed.has(path)) continue;
        files.set(path.slice(folder.length), {
          url: io.repo.fileUrl(head, path),
          raw: io.repo.rawFileUrl(head, path),
          size: file.size,
        });
      }
      links.set(stage, (link) => previewLink(files, link, (text) => inlineText(text, md)));
    }
  } catch (error) {
    io.runtime.warning(
      `Could not read the stage's files, so the report's links show as text: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return links;
}

/** Each cut text of the agent's output, in the task's language. */
function cutTexts(t: Messages, cuts: readonly Cut[]): string[] {
  return cuts.map((cut) => t.cutText(cut.field, cut.length, cut.limit * MARGIN));
}

/** How a maintainer sends a blocked task back to work. */
function retryHint(t: Messages, task: TaskContext): string {
  if (task.action === "implement" || task.action === "route") return t.continueHint;
  if (task.record) return t.replanHint;
  return t.removeLabelHint;
}

/** The task's messages, in the language of its settings, or else of its record. */
function say(task: TaskContext, record: TaskRecord | null | undefined = task.record): Messages {
  return messages(taskLanguage(task.settings.language, record?.language));
}

/** A problem with a command, in the task's language. */
export function commandError(t: Messages, error: CommandError): string {
  return `${error.text ? `${error.text}: ` : ""}${t.commandProblem(error.problem)}`;
}

function blocked(
  io: Io,
  task: TaskContext,
  error: string,
  more: readonly string[] = [],
  record?: TaskRecord,
): Promise<void> {
  io.runtime.error(oneLine(error));
  const t = say(task, record);
  return finish(io, task, "blocked", {
    outcome: "failed",
    record,
    message: `${t.couldNotUse} ${retryHint(t, task)}`,
    errors: [error, ...more],
  });
}

async function finish(
  io: Io,
  task: TaskContext,
  state: State | "new",
  view: {
    /** How the run ended, for its comment's title. */
    outcome?: RunOutcome;
    record?: TaskRecord | undefined;
    message?: string;
    report?: string | undefined;
    /** In place of `report`, Codeman's own Markdown for it, its untrusted parts already safe. */
    reportMarkdown?: string | undefined;
    errors?: string[];
    /** The run could not start: leave the new requests for the next one. */
    retry?: boolean;
    /** This run already wrote the pull request's description. */
    pullRequestWritten?: boolean;
    /** The staged workflows to list, as this run read them; else as they are on the branch. */
    staged?: ReadonlyMap<string, TreeFile>;
    /** The node's status, when it is not the outcome's, as for a plan with decisions. */
    status?: NodeStatus;
  },
): Promise<void> {
  io.runtime.output("continues", String(goesOn(state)));
  // The node due next in the task's leg, which `release-pod` lets work in this run.
  const next = (view.record ?? task.record)?.next?.[0] ?? "";
  io.runtime.output("next", next);
  io.ended = { goesOn: goesOn(state), next, record: view.record ?? task.record ?? undefined };
  // The node's outputs, for the pipeline's jobs after it: its status, or `waiting` for a run that
  // tries again later, and what it recorded.
  const node = nodeOf(task);
  if (node) {
    io.runtime.output("status", view.status ?? view.outcome ?? (view.retry ? "waiting" : "done"));
    io.runtime.output(
      "result",
      JSON.stringify((view.record ?? task.record)?.nodes?.[node]?.outputs ?? {}),
    );
  }
  const cost = runCosts(io, task);
  const spend = spendRow(io, task, cost.run);
  let record = view.record ?? task.record ?? undefined;
  if (record && cost.task !== undefined) record = { ...record, spent: cost.task };
  // The task's pods, whose billing close-key reads at the task's next runs.
  const pod = io.jobs.pod;
  if (record && pod && selfHostedRun(io, task)) {
    const runId = io.runtime.runIdOf(task.runUrl) ?? io.runtime.run.id;
    const pods = addPod(record.inference?.pods, { runId, pod, shared: io.jobs.podShared });
    record = { ...record, inference: { pods } };
  }
  if (record && spend) record = { ...record, spending: addRow(record.spending, spend) };
  // Earlier runs may have read their cost before OpenRouter, or a pod's billing, counted it.
  const costs = io.jobs.taskCosts;
  if (record?.spending && costs) {
    record = {
      ...record,
      spending: refreshCosts(record.spending, costs, (url) => io.runtime.runIdOf(url)),
    };
  }
  if (record) record = { ...record, webPages: await currentWebPages(io, task, record.webPages) };
  // A stage ran and saw the accepted workflows.
  if (record && task.action === "implement" && !view.retry)
    record = { ...record, accepted: undefined };
  if (record && task.action !== "record" && !view.retry) {
    // Handled, whatever the outcome: a failing request must not start run after run.
    record = {
      ...record,
      processedCommentId: Math.max(record.processedCommentId, task.processed.commentId),
      processedReviewId: Math.max(record.processedReviewId ?? 0, task.processed.reviewId),
    };
  }
  // A node that stopped before its own logic ran, as without a key, resumes where this run was.
  if (record && node && !view.record && !view.retry) {
    record = { ...record, next: task.leg, trigger: task.trigger ?? record.trigger };
  }
  const t = say(task, record);
  const problems = task.action === "record" ? [] : task.problems;
  const errors = [
    ...problems.map((error) => commandError(t, error)),
    ...(view.errors ?? []),
    ...attachmentWarnings(io, t),
    ...toolsWarnings(io, t, task),
  ];
  // Workflows the agent wrote that wait for a maintainer, as they are on the branch now. The
  // record keeps each listed file's blob: an accept moves only those versions.
  const stagedFiles =
    view.staged ??
    (task.action === "implement" || task.action === "accept"
      ? await io.repo.filesUnder(task.branch, STAGED_WORKFLOWS_DIR).catch(() => undefined)
      : undefined);
  if (record && stagedFiles) {
    record = {
      ...record,
      staged: Object.fromEntries([...stagedFiles].map(([path, file]) => [path, file.sha])),
    };
  }
  const staged = [...(stagedFiles?.keys() ?? [])].map((path) =>
    workflowPath(path, io.conventions.workflows),
  );
  const spent = {
    run: cost.run,
    task: cost.task ?? record?.spent,
    budget: task.settings["task-budget"],
  };
  await io.repo.setState(
    task.number,
    await io.repo.currentLabels(task.number),
    state,
    customStates(task.flow),
  );
  // A run that waits to try again moved nothing: only the panel says so.
  const quiet =
    view.retry &&
    (task.action === "plan" || task.action === "route" || task.action === "implement");
  if (!quiet) {
    const id = await io.repo.comment(
      task.number,
      renderRun({
        t,
        conventions: io.conventions,
        title: t.runTitle({
          action: task.action,
          stage: task.stage,
          revised: !!task.record,
          outcome: view.outcome,
        }),
        state,
        model: task.model,
        runUrl: task.runUrl,
        message: view.message,
        instructions: node ? task.flow.stages?.[node]?.source : undefined,
        report: view.report,
        reportMarkdown: view.reportMarkdown,
        links: view.report ? await previewLinks(io, task) : undefined,
        errors,
        hooks: hookResultsOfRun(io),
        cost: spent,
        spend,
      }),
    );
    if (record) record = { ...record, reportCommentId: id };
  }
  // Before the panel, which records the comment's ID. Once a task has one, it stays current.
  if (record && (record.decisions.length > 0 || record.decisionsCommentId)) {
    const id = await io.repo.upsertComment(
      task.number,
      record.decisionsCommentId ?? null,
      renderDecisions({ t, conventions: io.conventions, state, record }),
    );
    record = { ...record, decisionsCommentId: id };
  }
  await io.repo.upsertComment(
    task.number,
    task.statusCommentId,
    renderStatus({
      t,
      conventions: io.conventions,
      state,
      record,
      model: task.model,
      runUrl: task.runUrl,
      planUrl: record ? io.repo.fileUrl(task.branch, record.planPath) : undefined,
      pullRequest: record?.pullRequest
        ? {
            reference: io.repo.changeRequestReference(record.pullRequest),
            url: io.repo.changeRequestUrl(record.pullRequest),
          }
        : undefined,
      message: view.message,
      // The instructions of the node the task goes on at, when it goes on.
      instructions: goesOn(state) ? task.flow.stages?.[record?.next?.[0] ?? ""]?.source : undefined,
      staged,
      cost: spent,
      reportUrl: reportUrl(record, (id) => io.repo.commentUrl(task.url, id)),
      decisionsUrl: decisionsUrl(record, (id) => io.repo.commentUrl(task.url, id)),
    }),
  );
  if (record?.pullRequest && !view.pullRequestWritten) {
    await updateFooter(
      io.repo,
      record.pullRequest,
      pullRequestFooter(t, task.runUrl, spentLine(t, task, record.spent)),
    );
  }
  io.runtime.info(`#${task.number} is now ${state}.`);
}

/**
 * What this run and the whole task have spent, in USD, as far as known: `close-key` reports both
 * from Codeman's ledger. Without its report, as when it failed, the task's total before the run
 * plus the run's cost.
 */
function runCosts(
  io: Io,
  task: TaskContext,
): { run?: number | undefined; task?: number | undefined } {
  const { taskSpent: before, runCost, taskCosts: costs, taskTotal } = io.jobs;
  const id = io.runtime.runIdOf(task.runUrl);
  // The ledger sums a workflow run's agent runs: after an earlier node of the same run, this
  // node's own cost is close-key's.
  const shared = task.record?.spending?.rows.some((row) => row.runUrl === task.runUrl);
  const run = (id === undefined || shared ? undefined : costs?.[id]) ?? runCost;
  if (taskTotal !== undefined) return { run, task: taskTotal };
  if (before === undefined) return { run, task: task.record?.spent };
  return { run, task: before + (run ?? 0) };
}

/** Whether this run used a model Codeman serves on rented GPUs, and reached it. */
function selfHostedRun(io: Io, task: TaskContext): boolean {
  return task.settings.provider !== "openrouter" && io.jobs.keyStatus === "opened";
}

/** The spend table's row for a run that opened a key; older workflow files lack some inputs. */
function spendRow(io: Io, task: TaskContext, cost: number | undefined): SpendRow | undefined {
  if (io.jobs.keyStatus !== "opened") return undefined;
  if (task.action !== "plan" && task.action !== "route" && task.action !== "implement") {
    return undefined;
  }
  return {
    runUrl: task.runUrl,
    at: new Date().toISOString(),
    stage: task.action === "implement" ? (task.stage ?? "code") : task.action,
    model: task.model,
    // The choice select made, from the same settings it passes to the key jobs.
    provider: task.settings.provider,
    cost,
    keyLimit: io.jobs.keyLimit,
    taskBudget: task.settings["task-budget"],
    monthlyBudget: task.settings["monthly-budget"],
    monthSpent: io.jobs.monthSpent,
    durationMs: agentDuration(io.resultDir),
    inputTokens: io.jobs.inputTokens,
    outputTokens: io.jobs.outputTokens,
    requests: io.jobs.requests,
    maxInputTokens: io.jobs.maxInputTokens,
    tokensPerSecond: io.jobs.tokensPerSecond,
    ...(io.jobs.podTime ? { podTime: io.jobs.podTime } : {}),
  };
}

/** How long the agent ran, as the agent job measured it outside the sandbox. */
function agentDuration(dir: string): number | undefined {
  const manifest = readJson(join(dir, "manifest.json"));
  const ms = isManifest(manifest) ? manifest.durationMs : undefined;
  return typeof ms === "number" && Number.isFinite(ms) && ms >= 0 ? ms : undefined;
}

function spentLine(t: Messages, task: TaskContext, spent: number | undefined): string | undefined {
  return spent === undefined
    ? undefined
    : t.of(t.money(spent), t.money(task.settings["task-budget"]));
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

/** The repository's hooks that ran around the agent, from its manifest, if it has one. */
function hookResultsOfRun(io: Io): HookResult[] {
  const manifest = readJson(join(io.resultDir, "manifest.json"));
  return isManifest(manifest) ? hookResultsOf(manifest.hooks) : [];
}

/** The attachments the agent did not get whole, from the agent job's manifest, if it has one. */
function attachmentWarnings(io: Io, t: Messages): string[] {
  const manifest = readJson(join(io.resultDir, "manifest.json"));
  if (!isManifest(manifest)) return [];
  const missing = missingAttachmentsOf(manifest);
  const reference = refusedReference(missing.map(({ problem }) => problem));
  return [
    ...missing.map(({ name, url, problem }) => t.missingAttachment(name, url, problem)),
    ...(reference ? [t.refusedAttachments(reference, RELEASES_DOCS_URL)] : []),
  ];
}

/** The generator tools a stage's agent went without, from its manifest, if it has one. */
function toolsWarnings(io: Io, t: Messages, task: TaskContext): string[] {
  if (task.action !== "implement") return [];
  const manifest = readJson(join(io.resultDir, "manifest.json"));
  const missing = isManifest(manifest) ? missingToolsOf(manifest) : undefined;
  return missing ? [t.missingTools(task.stage ?? "code", missing)] : [];
}

/**
 * A team node's apply (docs/tasks/teams.md): replays the integration branch's commits on the task
 * branch, merges included, then records each member's status and outputs and the team's, and
 * writes one run comment with a section per member and the merge agent. The team's status is its
 * members': blocked, then decisions, then unfinished, then done; done hands the task over.
 */
export async function teamApply(services: Services): Promise<void> {
  const { runtime } = services;
  const task = readTask(runtime);
  const plan = readTeamPlan(runtime, task.number);
  const io: Io = {
    repo: services.platform(),
    runtime,
    conventions: services.conventions,
    jobs: jobResults(runtime),
    resultDir: resultDir(runtime),
    workflowsPlatform: () => services.platform("workflows"),
  };
  const chain = chains(task.action, io.jobs.keyJob, io.jobs.keyStatus);
  if (!(await keyFailed(task, io))) await applyTeam(task, plan, io);
  await outputNextKeys(services, task, io);
  runtime.output("chain", String(chain));
}

/** A member's or the merge agent's outcome in this run. */
interface TeamOutcome {
  stage: Stage;
  role: "member" | "merge";
  status: NodeStatus | "waiting";
  summary?: string | undefined;
  reason?: string | undefined;
  why?: string | undefined;
  /** The generator tools it went without, in its section. */
  warning?: string | undefined;
  declared: Record<string, string | number | boolean | string[]>;
  decisions: TaskRecord["decisions"];
  commitMessage?: string | undefined;
}

async function applyTeam(task: TaskContext, plan: TeamPlan, io: Io): Promise<void> {
  if (!task.record) return blocked(io, task, "The task has no record of its plan.");
  const team = plan.team;
  const flow = task.flow;
  const t = say(task);
  const result = readJson(join(io.resultDir, "team.json")) as TeamResult | undefined;
  if (result?.version !== 1 || !Array.isArray(result.commits)) {
    return finish(io, task, "blocked", {
      outcome: "failed",
      message: `${t.noResult} ${retryHint(t, task)}`,
    });
  }
  const keys = parseKeys(io.runtime.input("keys"));
  const warnings: string[] = [];

  // Each agent's outcome, from its manifest and output, as a single stage's apply reads them.
  const outcomes: TeamOutcome[] = [];
  for (const agent of plan.agents) {
    const ran = result.agents[agent.stage];
    const base = { stage: agent.stage, role: agent.role, declared: {}, decisions: [] };
    if (keys[agent.stage]?.status !== "opened" || !ran) {
      outcomes.push({ ...base, status: "waiting", why: t.teamNoKey });
      continue;
    }
    const dir = join(io.resultDir, "members", agent.stage);
    const manifest = readJson(join(dir, "manifest.json"));
    if (!isManifest(manifest)) {
      outcomes.push({
        ...base,
        status: "failed",
        why: ran.error ? oneLine(ran.error) : t.noResult,
      });
      continue;
    }
    const missing = missingToolsOf(manifest);
    const known = missing ? { ...base, warning: t.missingTools(agent.stage, missing) } : base;
    const context = agentContext(task, agent);
    const output = existsSync(join(dir, "output.json"))
      ? parseStageOutput(
          readFileSync(join(dir, "output.json"), "utf8").slice(0, MAX_OUTPUT_BYTES),
          agent.stage,
          instructionsOf(context.flow, agent.stage).contract,
          outputLimits(task.settings),
          io.conventions.workflows,
        )
      : { ok: false as const, error: "The agent did not write output.json." };
    const unintegrated = agent.role === "member" && ran.commit !== undefined && !ran.integrated;
    if (!output.ok) {
      const status: NodeStatus = manifest.timedOut
        ? "out-of-time"
        : manifest.budget
          ? "out-of-budget"
          : "failed";
      outcomes.push({ ...known, status, why: status === "failed" ? output.error : undefined });
      continue;
    }
    warnings.push(...cutTexts(t, output.value.cuts).map((text) => `${agent.stage}: ${text}`));
    let status: NodeStatus | "waiting" = output.value.status;
    if (manifest.wrappedUp && status !== "blocked") {
      status = manifest.timedOut ? "out-of-time" : manifest.budget ? "out-of-budget" : status;
    }
    if (status === "awaiting-workflow" || status === "changes") status = "partial";
    if (unintegrated && (status === "done" || status === "skipped")) status = "partial";
    outcomes.push({
      ...known,
      status,
      summary: status === "skipped" ? output.value.reason : output.value.summary,
      reason: output.value.reason,
      why: unintegrated ? t.teamUnintegrated : undefined,
      declared: output.value.outputs,
      decisions: status === "decisions" ? (output.value.decisions ?? []) : [],
      commitMessage: output.value.commitMessage,
    });
  }
  for (const { stage } of plan.waiting) {
    outcomes.push({
      stage,
      role: "member",
      status: "waiting",
      why: t.teamNoSeat,
      declared: {},
      decisions: [],
    });
  }

  // The integration branch's history, replayed on the task branch, moved once.
  let head = task.baseSha;
  if (result.commits.length > 0) {
    const replayed = await replayHistory({
      base: result.base,
      commits: result.commits,
      blobs: join(io.resultDir, "blobs"),
      policy: (stage) => {
        const { contract } = instructionsOf(flow, stage);
        return stagePolicy(
          task,
          stage,
          io.conventions.workflows,
          contract.changes,
          contract.maxBytes,
          contract.maxFileBytes,
        );
      },
      workflows: io.conventions.workflows,
      baseContent: async (path) => {
        const text = await io.repo.readFile(task.baseSha, path);
        return text === undefined ? undefined : Buffer.from(text, "utf8");
      },
    });
    if (!replayed.ok || result.base !== task.baseSha) {
      const error = replayed.ok
        ? "The integration branch does not start from the task branch's head."
        : replayed.error;
      return blocked(io, task, error, warnings);
    }
    warnings.push(
      ...replayed.dropped.map(
        ({ stage, path, reason }) => `${stage}: ${t.droppedChange(path, reason)}`,
      ),
    );
    const committed = await commitHistoryOnBranch(io, task, replayed.commits, replayed.paths);
    if (!committed.ok) {
      return finish(io, task, "blocked", {
        outcome: "blocked",
        message: `${t.branchMoved} ${retryHint(t, task)}`,
        errors: [t.branchMovedReason(committed.reason), ...warnings],
      });
    }
    head = committed.head;
    io.runtime.info(
      `Replayed ${replayed.commits.length} commit(s) on ${task.branch}, now at ${head}.`,
    );
  }

  // The record: each member's status and outputs, and the team's.
  const requested = task.requests.length > 0;
  const counted: TaskRecord =
    requested && task.record.nodes
      ? { ...task.record, nodes: restarted(task.record.nodes) }
      : task.record;
  const runs = (task.resume ? 0 : (counted.nodes?.[team]?.runs ?? 0)) + 1;
  const maxRuns = task.settings["max-runs"];
  const members = outcomes.filter((one) => one.role === "member");
  const mergeOutcome = outcomes.find((one) => one.role === "merge");
  const round: Record<Stage, NodeStatus | "waiting"> = { ...counted.nodes?.[team]?.members };
  let record: TaskRecord = {
    ...counted,
    trigger: task.trigger ?? counted.trigger,
    awaiting: undefined,
  };
  const offset = record.decisions.length;
  let added: TaskRecord["decisions"] = [];
  for (const member of members) {
    round[member.stage] = member.status;
    const report = member.summary !== undefined ? truncate(member.summary, 2000) : undefined;
    record = withNode(withDeclared(record, member.stage, member.declared), member.stage, {
      ...(member.status !== "waiting" ? { status: member.status } : {}),
      ...(report !== undefined
        ? { outputs: { ...record.nodes?.[member.stage]?.outputs, ...member.declared, report } }
        : {}),
    });
    const numbered = member.decisions.map((decision) => ({
      ...decision,
      id: decision.id + offset + added.length,
    }));
    added = [...added, ...numbered];
  }
  const statuses = [...members.map((one) => one.status), mergeOutcome?.status];
  const teamStatus: NodeStatus = statuses.some(
    (status) => status === "blocked" || status === "failed",
  )
    ? "blocked"
    : added.length > 0
      ? "decisions"
      : members.every((one) => one.status === "done" || one.status === "skipped") &&
          Object.values(round).every((status) => status === "done" || status === "skipped")
        ? "done"
        : "partial";
  // Each agent's pod time, from its close (team-close-key's `closed`).
  const closed = parseKeys(io.runtime.input("closed"));
  // A media member's files, and an assets member's, show in its section, as a single node's do.
  const links = await stageLinks(
    io,
    task,
    members
      .filter((one) => one.status !== "waiting" && showsFiles(one.stage))
      .map((one) => one.stage),
  );
  const sections = outcomes.map((one) =>
    teamSection(
      t,
      io.conventions.markdown,
      one,
      parsePodTime(closed[one.stage]?.["pod-time"] ?? ""),
      links.get(one.stage),
    ),
  );
  const report = sections.join("\n\n");
  const teamOutputs = {
    report: truncate(
      members.flatMap((one) => (one.summary ? [`${one.stage}: ${one.summary}`] : [])).join("\n\n"),
      2000,
    ),
    members: Object.fromEntries(
      members.map((one) => [
        one.stage,
        {
          status: one.status,
          ...(one.summary !== undefined ? { report: truncate(one.summary, 2000) } : {}),
          ...one.declared,
        },
      ]),
    ),
  };
  const errors = [
    ...outcomes.flatMap((one) =>
      one.status === "blocked" && one.reason ? [`${one.stage}: ${t.agentReports(one.reason)}`] : [],
    ),
    ...warnings,
  ];
  const ran = (base: TaskRecord, status: NodeStatus, members = round): TaskRecord =>
    withNode(base, team, { status, runs, members, outputs: teamOutputs });

  if (teamStatus === "blocked") {
    return finish(io, task, "blocked", {
      outcome: "blocked",
      record: ran({ ...record, next: hereOf(task, team) }, "blocked"),
      message: `${t.stageNeedsMaintainer(team)} ${t.stageBlockedHint}`,
      reportMarkdown: report,
      errors,
    });
  }
  if (teamStatus === "decisions") {
    const asked: TaskRecord = {
      ...record,
      decisions: [...record.decisions, ...added],
      next: undefined,
      trigger: undefined,
    };
    return finish(io, task, "awaiting-decision", {
      outcome: "decisions",
      record: withNode(ran(asked, "decisions"), team, { runs: 0 }),
      message: t.stageDecisions(team, added.length),
      reportMarkdown: report,
      errors,
    });
  }
  if (teamStatus === "partial") {
    const reached = runs >= maxRuns;
    return finish(io, task, reached ? "blocked" : stageState(team, flow), {
      outcome: "partial",
      record: ran({ ...record, next: hereOf(task, team) }, "partial"),
      message: reached ? `${t.teamPartial} ${t.maxRuns(team, runs, maxRuns)}` : t.teamPartial,
      reportMarkdown: report,
      errors,
    });
  }
  // Done: the round ends, and the task goes on at the next node, review at the latest.
  const rest = hereOf(task, team).slice(1);
  const next: Stage[] = rest.length > 0 ? rest : ["review"];
  const code = members.find((one) => one.stage === "code");
  let updated: TaskRecord = ran(
    {
      ...record,
      next,
      last: team,
      commitMessage: code?.commitMessage ?? record.commitMessage,
    },
    "done",
    {},
  );
  updated = withNode(updated, team, { runs: 0, members: undefined });
  if (members.some((one) => one.stage === "code" && one.status === "done")) {
    updated.pullRequest = await openPullRequest(io, task, updated, "draft");
  }
  return finish(io, task, stageState(next[0] ?? "review", flow), {
    outcome: "done",
    record: updated,
    reportMarkdown: report,
    errors,
  });
}

/**
 * A section of the team's run comment: one member's, or the merge agent's, as safe Markdown, with
 * `links` resolving its report's links to its own stage's files.
 */
function teamSection(
  t: Messages,
  md: MarkdownDialect,
  one: TeamOutcome,
  podTime?: PodTime,
  links?: LinkResolver,
): string {
  const heading = one.role === "merge" ? t.teamMergeAgent : t.teamMember(one.stage);
  const text = [one.summary, one.why].filter((part): part is string => !!part).join("\n\n");
  // Outside the report's cut: the warning always shows.
  const warning = one.warning ? `\n\n${one.warning}` : "";
  const time = podTime ? `\n\n${t.teamPodTime(podTime, duration)}` : "";
  const body = `${text === "" ? t.teamNoReport : truncate(text, 4000)}${warning}${time}`;
  return `##### ${safeInline(`${heading}: ${one.status}`, md)}\n\n${safeMarkdown(body, md, links)}`;
}

/** Each agent's key outputs, by stage, from `team-open-key`. */
function parseKeys(text: string): Record<string, Record<string, string>> {
  if (text === "") return {};
  try {
    const value = JSON.parse(text) as unknown;
    return typeof value === "object" && value !== null
      ? (value as Record<string, Record<string, string>>)
      : {};
  } catch {
    return {};
  }
}

/**
 * Commits a replayed history on the task branch. When the branch moved since the run's head, as
 * when a maintainer pushed, replays it on the new head instead, if the new commits change none of
 * `paths`, as `commitOnBranch` does. Once.
 */
async function commitHistoryOnBranch(
  io: Io,
  task: TaskContext,
  commits: readonly ReplayCommit[],
  paths: readonly string[],
): Promise<{ ok: true; head: string } | { ok: false; reason: BranchMoved }> {
  const on = (base: string) =>
    commits.map((one) => ({
      ...one,
      parents: one.parents.map((parent) => (parent === task.baseSha ? base : parent)),
    }));
  const options = { branch: task.branch, createBranch: !task.branchExists };
  try {
    const created = await io.repo.commitHistory({
      ...options,
      baseSha: task.baseSha,
      commits: on(task.baseSha),
    });
    return { ok: true, head: created.at(-1) ?? task.baseSha };
  } catch (error) {
    if (options.createBranch) throw error;
    const head = await movedTo(io, task.branch, task.baseSha, error);
    const changed = await io.repo.changedPaths(task.baseSha, head);
    if (changed === undefined) return { ok: false, reason: { kind: "not-compared" } };
    const ours = new Set(paths);
    const conflicts = [...new Set(changed.filter((path) => ours.has(path)))].sort();
    if (conflicts.length > 0) return { ok: false, reason: { kind: "conflict", paths: conflicts } };
    io.runtime.info(`${task.branch} moved during the run; replaying on its head ${head}.`);
    try {
      const created = await io.repo.commitHistory({ ...options, baseSha: head, commits: on(head) });
      return { ok: true, head: created.at(-1) ?? head };
    } catch (again) {
      await movedTo(io, task.branch, head, again);
      return { ok: false, reason: { kind: "moved-again" } };
    }
  }
}
