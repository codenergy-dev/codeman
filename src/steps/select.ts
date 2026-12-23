import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { TEMPLATE_VERSION } from "../action.ts";
import { readSeats } from "../admission.ts";
import type { FormedBatch, Skipped, Waiting } from "../batches.ts";
import { type Dispatch, exchange, handshake, type OwnTask, type Started } from "../board.ts";
import { reservationMs } from "../budget.ts";
import { endClaim } from "../claims.ts";
import { descriptionCommands } from "../commands.ts";
import { type Messages, messages, taskLanguage } from "../i18n/index.ts";
import { inferenceChoice } from "../inference/index.ts";
import { Kinds } from "../inference/kinds.ts";
import { sourceText } from "../instructions.ts";
import {
  type Flow,
  legOf,
  type PipelineCall,
  pipelineCall,
  type Read,
  resolvePipeline,
  type Trigger,
  teamOf,
} from "../pipeline.ts";
import type { Conventions, WorkflowConventions } from "../platform/conventions.ts";
import type { Platform } from "../platform/platform.ts";
import type { CiRun, Comment, Review, ReviewComment } from "../platform/types.ts";
import { IGNORE_FILE, unprotected } from "../policy.ts";
import { declaredPool, type Pool } from "../pool.ts";
import type { CommandError } from "../problems.ts";
import {
  applyCommands,
  type CommandSource,
  type Handled,
  pendingDecisions,
  routeOf,
  statusMarker,
  type TaskRecord,
} from "../record.ts";
import { type UnservedAgent, unservedAgent } from "../rounds.ts";
import type { Runtime } from "../runtime/runtime.ts";
import type { Services } from "../services.ts";
import {
  agentJobMinutes,
  type GeneratorService,
  INPUT_SETTINGS,
  MAX_JOB_MINUTES,
  mostTasks,
  type PartialSettings,
  parseSetting,
  parseSettings,
  type RunConditions,
  type RunSettings,
  resolveRun,
  SETTINGS_FILE,
  type ServedCount,
  type ServingChoice,
  type Settings,
  type SettingsLayer,
  SHARED_SETTINGS,
  servedCounts,
  settingSources,
  stageCountBounds,
  tasksPerRun,
  type WarmPods,
} from "../settings.ts";
import {
  customStates,
  isWorkStage,
  MERGE_AGENT_STAGE,
  routedStageOfState,
  type Stage,
  stageState,
} from "../stages.ts";
import { type State, stateOf } from "../state.ts";
import { decisionsUrl, renderRefused, renderStatus, reportUrl } from "../status.ts";
import { ledgerRunId, repositoryName } from "../store/layout.ts";
import {
  type Action,
  acceptRequest,
  authorizedComments,
  authorizedReviews,
  type Candidate,
  chooseTasks,
  commandsAfter,
  commenters,
  findStatus,
  finishedRuns,
  openedByMaintainer,
  type Pending,
  pendingWork,
  type Request,
  type RouteTrigger,
  replanRequests,
  resumeRequests,
  reviewCommands,
  runHistory,
  type Task,
  type TaskComment,
  type TaskContext,
  type TaskReview,
  taskSettings,
  toTask,
} from "../tasks.ts";
import { oneLine, safeInline, slugify } from "../text.ts";
import { taskFile } from "./common.ts";

/**
 * Picks the tasks this run works on, as many as the profiles' counts allow, and writes each one's
 * context for its jobs, and each run in the ledger; says on their panels why other tasks wait or
 * are blocked. Runs no LLM, so it may hold a token that writes to issues.
 *
 * It claims the tasks it picks, and leaves alone those another run claims (`claims.ts`). When it
 * fails after claiming, it ends its claims, so its tasks need not wait for them to expire.
 */
export async function select(services: Services): Promise<void> {
  const written: number[] = [];
  try {
    await selectTasks(services, written);
  } catch (error) {
    if (written.length > 0) await endWritten(services, written);
    throw error;
  }
}

/** Ends this run's claims on `numbers`, best effort: an error only warns. */
async function endWritten(services: Services, numbers: readonly number[]): Promise<void> {
  const { runtime } = services;
  const repository = repositoryName(services.platform().repository);
  for (const number of numbers) {
    try {
      const ended = await endClaim(services.store(), {
        repository,
        number,
        workflowRun: runtime.run.id,
      });
      if (ended.status === "ended") runtime.info(`Ended this run's claim on #${number}.`);
    } catch (error) {
      runtime.warning(
        `Could not end this run's claim on #${number}; it expires on its own: ${(error as Error).message}`,
      );
    }
  }
}

/** `select`, which adds each task it claims to `written`. */
async function selectTasks(services: Services, written: number[]): Promise<void> {
  const { runtime, conventions } = services;
  // The backend first: a run that cannot record its runs marks no task (decision 4).
  const ledger = services.ledger("select");
  await ledger.check(runtime);
  const repo = services.platform();
  const ci = services.ci();
  const bot = repo.self();
  const inputs = inputSettings(runtime);
  // An organization's defaults, which the repository's file overrides. Empty when the workflow
  // file is older or the variable is not set.
  const shared = parseSettings(runtime.input("settings"), SHARED_SETTINGS);
  if (!shared.ok) throw new Error(shared.error);
  // The pool the organization declares, before any task is marked (decision 8 of the plan for GPU
  // batches across repositories).
  const declared = declaredPool(repo.repository.owner, shared.value.pool);
  if (!declared.ok) throw new Error(`${SHARED_SETTINGS}: ${declared.error}`);
  // A run another repository's run started for a batch says so; only the store decides.
  const batchInput = runtime.input("batch");
  if (batchInput !== "") {
    runtime.info(
      `This run was started for batch ${oneLine(batchInput).slice(0, 200)}; the tasks it starts come from Codeman's store, not from this input.`,
    );
  }
  // Rules and settings come from the default branch, where the agent cannot change them.
  const defaultBranch = await repo.defaultBranch();
  const settingsText = await repo.readFile(defaultBranch, SETTINGS_FILE);
  const fileSettings =
    settingsText === undefined ? { ok: true as const, value: {} } : parseSettings(settingsText);
  if (!fileSettings.ok) throw new Error(fileSettings.error);
  const ignore = (await repo.readFile(defaultBranch, IGNORE_FILE)) ?? null;
  await warnUnprotected(runtime, conventions.workflows, ignore);
  // The pipeline, from the default branch too: how each task's nodes run (decision 5 of the plan
  // to declare the task pipeline).
  const pipeline = await readTaskPipeline(repo, conventions, defaultBranch, services.commit);
  for (const warning of pipeline.ok ? pipeline.warnings : []) runtime.warning(warning);
  // The labels of the pipeline's own stages, which are task states too.
  const custom = pipeline.ok ? customStates(pipeline.value) : [];
  if (pipeline.ok) {
    for (const [stage, instructions] of Object.entries(pipeline.value.stages)) {
      runtime.info(`The ${stage} stage's instructions: ${sourceText(instructions.source)}.`);
    }
    for (const warning of profileStageWarnings(
      [inputs, fileSettings.value, shared.value],
      pipeline.value,
    )) {
      runtime.warning(warning);
    }
    // Before any kind is read: a profile counts as a language model here, so a generator may hide
    // a gap, which `unservedAgent` still finds when a task reaches the team.
    for (const warning of teamSizeWarnings(
      [inputs, fileSettings.value, shared.value],
      pipeline.value,
    )) {
      runtime.warning(warning);
    }
  }

  const tasks = (await repo.listOptedIn()).map(toTask).filter((task) => task.kind === "issue");
  runtime.info(`Found ${tasks.length} open issue(s) labeled "codeman".`);

  // Permission per user, asked once per run.
  const permissions = new Map<string, Promise<boolean>>();
  const maintainersAmong = async (logins: readonly string[]): Promise<Set<string>> => {
    for (const login of logins) {
      if (!permissions.has(login)) permissions.set(login, repo.isMaintainer(login));
    }
    const maintainer = await Promise.all(logins.map((login) => permissions.get(login)));
    return new Set(logins.filter((_, index) => maintainer[index]));
  };

  // Everything maintainers said about a task: on the issue and on its pull request.
  const conversations = new Map<number, Promise<Conversation>>();
  const conversation = (number: number): Promise<Conversation> => {
    let loaded = conversations.get(number);
    if (!loaded) {
      loaded = (async () => {
        const comments = await repo.listComments(number);
        const status = findStatus(comments, bot);
        const pullRequest = status?.record?.pullRequest;
        const reviews = pullRequest ? await repo.listReviews(pullRequest) : [];
        if (pullRequest) comments.push(...(await repo.listChangeRequestComments(pullRequest)));
        const maintainers = await maintainersAmong(commenters([...comments, ...reviews]));
        return { comments, reviews, status, maintainers };
      })();
      conversations.set(number, loaded);
    }
    return loaded;
  };
  const newCommands = (talk: Conversation, reviews: readonly TaskReview[]): CommandSource[] => {
    // A record of an older version still says which comments were handled.
    const handled =
      talk.status?.record?.processedCommentId ?? talk.status?.older?.processedCommentId;
    if (handled === undefined) return [];
    return [
      ...commandsAfter(authorizedComments(talk.comments, talk.maintainers), handled),
      ...reviewCommands(reviews),
    ];
  };

  // Only issues opened by maintainers are tasks. Others get a panel that says why, written once.
  const authors = await maintainersAmong([
    ...new Set(tasks.flatMap((task) => (task.author ? [task.author] : []))),
  ]);
  const refuse = async (task: Task): Promise<void> => {
    const talk = await conversation(task.number);
    const record = talk.status?.record;
    const language =
      taskSettings(authorizedComments(talk.comments, talk.maintainers)).language ??
      fileSettings.value.language ??
      shared.value.language ??
      "auto";
    const body = renderRefused(messages(taskLanguage(language, record?.language)), record);
    if (talk.status?.body !== body) {
      await repo.upsertComment(task.number, talk.status?.id ?? null, body);
    }
  };

  /**
   * Says on a task's panel that its record is from an older version, once, keeping that record's
   * hidden block, which still says which comments were handled.
   */
  const refuseOlder = async (task: Task, talk: Conversation): Promise<void> => {
    const t = messages(taskLanguage(languageOf(talk), undefined));
    const marker = talk.status ? statusMarker(talk.status.body) : undefined;
    if (!talk.status || !marker || talk.status.body.includes(t.olderRecord)) return;
    const body = renderStatus({
      t,
      conventions,
      state: fromStateOf(task.labels, custom),
      record: undefined,
      model: "",
      runUrl: runtime.run.url,
      message: t.olderRecord,
    });
    const kept = body.replace(statusMarker(body) ?? "", marker);
    await repo.upsertComment(task.number, talk.status.id, kept);
  };
  /** The language of a task's conversation, from its settings, before a run resolves them. */
  const languageOf = (talk: Conversation): string =>
    taskSettings(authorizedComments(talk.comments, talk.maintainers)).language ??
    fileSettings.value.language ??
    shared.value.language ??
    "auto";

  // Finished runs of the workflows each waiting task asked for.
  const workflowRuns = new Map<number, CiRun[]>();

  const candidates: Candidate[] = [];
  for (const task of tasks) {
    const line = `#${task.number} ${oneLine(task.title)}`;
    if (!openedByMaintainer(task, authors)) {
      runtime.warning(`${line}: not opened by a maintainer, so it is not a task. Left alone.`);
      await refuse(task);
      continue;
    }
    const result = stateOf(task.labels, custom);
    if (!result.ok) {
      runtime.warning(`${line}: ${result.error}`);
      continue;
    }
    const candidate: Candidate = { number: task.number, state: result.state };
    if (result.state !== "new" && result.state !== "planning") {
      const talk = await conversation(task.number);
      const record = talk.status?.record;
      // A record from before the pipeline is not read (decision 6 of the plan to declare the
      // task pipeline): a replan starts a new one; else the task waits for a maintainer.
      if (talk.status?.older) {
        const replanned = newCommands(talk, []).some(({ command }) => command.kind === "replan");
        if (!replanned) {
          runtime.warning(
            `${line}: its record is from an older version of Codeman, which this one does not read. Replan it with /codeman replan, or remove its state label to start over.`,
          );
          await refuseOlder(task, talk);
          continue;
        }
        candidate.pending = "replan";
      }
      if (record) {
        const reviews = authorizedReviews(
          talk.reviews,
          [],
          talk.maintainers,
          record.processedReviewId ?? 0,
        );
        candidate.pending = pendingWork(newCommands(talk, reviews), result.state);
        candidate.planned = pendingDecisions(record).length === 0;
        candidate.accept =
          acceptRequest(
            authorizedComments(talk.comments, talk.maintainers),
            record.acceptedCommentId ?? 0,
          ) !== undefined;
        if (result.state === "awaiting-workflow" && record.awaiting?.length) {
          const head = await repo.branchSha(record.branch);
          const runs = head
            ? finishedRuns(await ci.runsForCommit(head), record.awaiting)
            : undefined;
          if (runs) workflowRuns.set(task.number, runs);
          candidate.workflowsDone = runs !== undefined;
        }
      }
    }
    candidates.push(candidate);
    runtime.info(`${line} [${result.state}]${candidate.pending ? ` (${candidate.pending})` : ""}`);
  }

  // The layers the tasks inherit, with the kinds of the profiles their stages need, filled in as
  // each task's stage is known: each model is read once in the job (`Kinds`).
  let inherited: SettingsLayer[] = [inputs, fileSettings.value, shared.value];
  const kinds = new Kinds(services.kindSources());
  /** Fills in the kinds of the profiles that may serve `stages`; a lookup that fails stops the run. */
  const knowKinds = async (stages: readonly Stage[]): Promise<void> => {
    if (stages.length === 0) return;
    const filled = await kinds.fill([{}, ...inherited], stages);
    if (!filled.ok) throw new Error(filled.error);
    inherited = filled.value.slice(1);
  };

  /**
   * A task's own settings, and its resolved settings for a run: a task's model that does not fit
   * the top level's provider, or a GPU that no provider accepts, stops this task only: it goes on
   * without them, and says why.
   */
  const resolveOwn = (
    own: PartialSettings,
    run?: RunConditions,
    chosen?: ServingChoice,
  ): { own: PartialSettings; resolved: RunSettings; rejected?: string } => {
    const resolved = resolveRun([own, ...inherited], run, chosen);
    if (resolved.ok) return { own, resolved: resolved.value };
    if (own.model !== undefined || own.gpu !== undefined) {
      const { model: _model, gpu: _gpu, ...rest } = own;
      const fallback = resolveRun([rest, ...inherited], run, chosen);
      if (fallback.ok) return { own: rest, resolved: fallback.value, rejected: resolved.error };
    }
    throw new Error(resolved.error);
  };

  /** Says on a task's panel why the pipeline cannot run, when the panel does not say so yet. */
  const refusePipeline = async (task: Task, errors: readonly string[]): Promise<void> => {
    const talk = await conversation(task.number);
    const record = talk.status?.record;
    const t = messages(taskLanguage(languageOf(talk), record?.language));
    // The file's text is the maintainers', but kept inert: no mentions nor references.
    const message = t.pipelineInvalid(
      errors.map((error) => safeInline(error, conventions.markdown)),
    );
    if (talk.status?.body.includes(message)) return;
    const body = renderStatus({
      t,
      conventions,
      state: fromStateOf(task.labels, custom),
      record,
      model: "",
      runUrl: runtime.run.url,
      message,
      reportUrl: reportUrl(record, (id) => repo.commentUrl(task.url, id)),
      decisionsUrl: decisionsUrl(record, (id) => repo.commentUrl(task.url, id)),
    });
    // A record of an older version keeps its hidden block.
    const marker = talk.status?.older ? statusMarker(talk.status.body) : undefined;
    await repo.upsertComment(
      task.number,
      talk.status?.id ?? null,
      marker ? body.replace(statusMarker(body) ?? "", marker) : body,
    );
  };

  /** What a ready task would do: its action, its stage, and what serves it. */
  const describe = async (choice: { number: number; action: Action }): Promise<Work> => {
    const task = tasks.find((candidate) => candidate.number === choice.number);
    if (!task) throw new Error(`Task #${choice.number} disappeared.`);
    const pending = candidates.find((candidate) => candidate.number === task.number)?.pending;
    const talk = await conversation(task.number);
    const record = talk.status?.record;
    const maintainerComments = authorizedComments(talk.comments, talk.maintainers).sort(
      (a, b) => a.id - b.id,
    );
    const reviewComments = record?.pullRequest
      ? await repo.listReviewComments(record.pullRequest)
      : [];
    const reviews = authorizedReviews(
      talk.reviews,
      reviewComments,
      talk.maintainers,
      record?.processedReviewId ?? 0,
    );
    const sources = newCommands(talk, reviews);
    const newRequests = choice.action === "implement" ? resumeRequests(sources) : [];
    // The node the task resumes at, in the pipeline: a trigger's entry, or where it stopped.
    const resume = resumePoint(flow, choice.action, task.labels, record, newRequests);
    // Recording answers and accepting workflows are no nodes: the task goes on in the same run at
    // the node their outcome resumes it at, when `settle` gets the outcome predicted here.
    const then =
      record && !resume
        ? afterSettle(
            flow,
            choice.action,
            task.labels,
            record,
            commandsAfter(maintainerComments, record.processedCommentId),
          )
        : undefined;
    const node = resume?.node;
    const action: Action =
      node === "plan" ? "plan" : node === "route" ? "route" : node ? "implement" : choice.action;
    const stage: Stage | undefined = node && isWorkStage(node) ? node : undefined;
    const route = node === "route" ? resume?.route : undefined;
    // Settings may also come from the description, which the agent reads without command lines.
    const description = descriptionCommands(task.body);
    const settled = resolveOwn(taskSettings(maintainerComments, description.commands));
    // A team's agents are admitted by its own start, each alone (docs/tasks/teams.md): the task
    // goes on there as after `settle`, in no batch.
    const team = node !== undefined && teamOf(flow, node) !== undefined;
    // The profile depends on the stage the agent works on, and on how many agents the run has.
    const agentStage: Stage | undefined = team ? undefined : node;
    // Which profiles serve its agents, or a team's, depends on their models' kinds.
    await knowKinds(
      team
        ? [MERGE_AGENT_STAGE, ...(teamOf(flow, node)?.members ?? [])]
        : agentStage
          ? [agentStage]
          : [],
    );
    // A team that no settings serve at its count is blocked here, where it waits (decision 4 of
    // the plan for profiles by team size).
    const unserved =
      team && node !== undefined
        ? unservedAgent([settled.own, ...inherited], flow, node, record)
        : undefined;
    const served = agentStage
      ? servedCounts([settled.own, ...inherited], agentStage)
      : { ok: true as const, value: [] };
    if (!served.ok) throw new Error(served.error);
    return {
      choice,
      task,
      pending,
      talk,
      record,
      maintainerComments,
      reviewComments,
      reviews,
      sources,
      newRequests,
      route,
      action,
      stage,
      agentStage,
      unserved,
      leg: resume?.leg ?? then?.leg ?? [],
      trigger: resume?.trigger ?? then?.trigger,
      goesOn: team ? resume : then,
      description,
      own: settled.own,
      rejected: settled.rejected,
      language: settled.resolved.settings.language,
      taskBudget: settled.resolved.settings["task-budget"],
      agentJobMinutes: agentJobMinutes(settled.resolved.settings),
      counts: served.value,
    };
  };

  // A pipeline Codeman cannot run stops the run before it picks anything, and says why on the
  // panel of each task it would have started.
  if (!pipeline.ok) {
    for (const choice of chooseTasks(candidates, candidates.length)) {
      const task = tasks.find((candidate) => candidate.number === choice.number);
      if (task) await refusePipeline(task, pipeline.errors);
    }
    for (const error of pipeline.errors) runtime.error(error);
    throw new Error(
      `Codeman cannot run this repository's pipeline: ${pipeline.errors.length} problem(s), above.`,
    );
  }
  const flow = pipeline.value;
  const ready: Work[] = [];
  for (const choice of chooseTasks(candidates, candidates.length)) {
    ready.push(await describe(choice));
  }
  // How many tasks a run takes comes from the profiles' counts (decision 3 of the plan for
  // profiles that pick the tasks), once the kinds of those that serve the tasks' stages are known.
  const cap = tasksPerRun(inherited);
  // Recording answers and accepting workflows come first, take places of the run as before, and
  // are in no batch (choice 9 of the plan for profiles that pick the tasks).
  const withoutAgent = ready.filter((work) => !work.agentStage && !work.unserved).slice(0, cap);
  const unservedTeams = ready.filter((work) => work.unserved);
  const agentWork = ready.filter((work) => work.agentStage);
  const workOf = (number: number) => agentWork.find((work) => work.task.number === number);

  // The pool, with the members that agree on it; then the board and the batches, in one
  // transaction (decisions 2, 8, 10 and 11 of the plan for GPU batches across repositories).
  const store = services.store();
  const now = new Date();
  const agreed = await handshake(store, repo.repository.owner, declared.value, now);
  for (const note of agreed.notes) runtime.warning(note);
  const pool: Pool = agreed.pool;
  if (pool.members.length > 1 || declared.value.members.length > 1) {
    runtime.info(`Pool ${pool.id}: batches with the repositories of ${pool.members.join(", ")}.`);
  }
  const own: OwnTask[] = agentWork.map((work) => ({
    number: work.task.number,
    stage: work.agentStage ?? "",
    updatedAt: work.task.updatedAt,
    offers: work.counts.filter((count) => count.tasks <= cap),
  }));
  // The free seats of each key: what its `concurrency` allows, less its busy instances (decision
  // 5 of the plan for limiting concurrent instances of a profile). Pods are the pool's; runs on
  // other providers, the organization's.
  // The same reads as a later node's admission (`admission.ts`).
  const warmPods = shared.value["warm-pods"] ?? "first";
  const { pods, seats, unavailable, warm } = await readSeats(store, ledger, {
    pool,
    offers: own.flatMap((task) => task.offers),
    warmPods,
    now,
    log: runtime,
  });
  /**
   * Until when the run claims a task: the agent job's timeout and an hour, as the run's reservation
   * holds, from its settings with its batch's profile; the longest when they do not resolve.
   */
  const claimUntil = (number: number, started?: Started): Date => {
    const work = ready.find((one) => one.task.number === number);
    let minutes = work?.agentJobMinutes ?? MAX_JOB_MINUTES;
    if (work?.agentStage && started) {
      try {
        const run = { stage: work.agentStage, tasks: started.size };
        const { resolved } = resolveOwn(work.own, run, { profile: started.profile });
        minutes = agentJobMinutes(resolved.settings);
      } catch {
        minutes = MAX_JOB_MINUTES;
      }
    }
    return new Date(now.getTime() + reservationMs(minutes));
  };
  const board = await exchange(store, {
    pool,
    repository: repositoryName(repo.repository),
    run: { id: runtime.run.id, attempt: runtime.run.attempt },
    now,
    own,
    places: cap - withoutAgent.length,
    others: withoutAgent.map((work) => work.task.number),
    wanted: candidates.flatMap((candidate) => (candidate.pending ? [candidate.number] : [])),
    claimUntil,
    leg: (number) => {
      const work = ready.find((one) => one.task.number === number);
      if (work?.agentStage) {
        return { first: work.agentStage, next: work.agentStage, settle: false, nodes: {} };
      }
      // After `settle`, the node is admitted on demand: none is the first.
      return work?.goesOn
        ? { first: "", next: work.goesOn.node, settle: true, nodes: {} }
        : undefined;
    },
    seats,
    unavailable,
    ...(warm ? { warm } : {}),
  });
  written.push(...board.others, ...[...board.honored, ...board.formed].map((one) => one.number));
  for (const claim of board.claimed) {
    runtime.info(
      `#${claim.number} is claimed by run ${claim.workflowRun} until ${claim.expiresAt.toISOString()}: left to it${claim.wanted || candidates.some((one) => one.number === claim.number && one.pending) ? "; that run starts the next once it ends, for its new commands" : ""}.`,
    );
  }
  for (const { number, batch } of board.dropped) {
    runtime.info(
      `#${number} was reserved by batch ${batch}, but is no longer ready for it; released.`,
    );
  }
  for (const one of board.honored) {
    runtime.info(
      `#${one.number} was reserved by batch ${one.batch}, of ${one.size} task(s) for profile \`${one.profile ?? ""}\`; it starts now.`,
    );
  }
  for (const batch of board.batches) {
    if (batch.id) {
      runtime.info(
        `Formed batch ${batch.id}: ${batch.size} task(s) for profile \`${batch.profile ?? ""}\`, ${batch.tasks.map((task) => `${task.repository}#${task.number}`).join(", ")}.`,
      );
    }
    for (const line of skippedLines(batch, (key) => pods.get(key)?.warmPods ?? [])) {
      runtime.info(line);
    }
  }
  const starting: { work: Work; started: Started }[] = [];
  for (const started of [...board.honored, ...board.formed]) {
    const work = workOf(started.number);
    if (work) starting.push({ work, started });
  }

  /**
   * Reads one picked task and resolves its settings, with its batch's count; `start` marks it as
   * started.
   */
  const prepare = async (work: Work, started?: Started): Promise<Picked> => {
    const { choice, task, talk, record, maintainerComments, reviewComments, reviews } = work;
    const { sources, newRequests, route, action, stage, description, pending } = work;
    // A new plan keeps the answers given so far and says what to change.
    const replan = action === "plan" ? replanRequests(sources) : [];
    const settled =
      action === "plan" && record
        ? applyCommands(record, sources).record.decisions.filter((decision) => decision.answer)
        : [];
    const resume = pending === "resume";
    // A route's stages read the requests its router handled, then any newer ones.
    const window = action === "implement" ? routeOf(record)?.requests : undefined;
    const windowReviews = window
      ? authorizedReviews(
          talk.reviews,
          reviewComments,
          talk.maintainers,
          window.after.reviewId,
        ).filter((review) => review.id <= window.upTo.reviewId)
      : [];
    const windowSources = window
      ? [
          ...commandsAfter(maintainerComments, window.after.commentId).filter(
            (source) => source.commentId <= window.upTo.commentId,
          ),
          ...reviewCommands(windowReviews),
        ]
      : [];
    const requests = [...resumeRequests(windowSources), ...newRequests];
    // Problems in the description are reported in every run, until a maintainer fixes them.
    const problems: CommandError[] = [
      ...description.commands,
      ...sources.map(({ command }) => command),
    ].flatMap((command) =>
      command.kind === "invalid" ? [{ text: command.text, problem: command.problem }] : [],
    );
    const fromState = stateOf(task.labels, custom);
    if (!fromState.ok) throw new Error(fromState.error);

    const slug = slugify(task.title);
    const branch = record?.branch ?? `codeman/${task.number}-${slug}`;
    const branchSha = await repo.branchSha(branch);
    const baseSha = branchSha ?? (await repo.branchSha(defaultBranch));
    if (!baseSha) throw new Error(`Branch ${defaultBranch} not found.`);
    const runConditions: RunConditions | undefined =
      work.agentStage && started ? { stage: work.agentStage, tasks: started.size } : undefined;
    // The profile the batch formed for, which may be a fallback (decision 2 of the plan for falling
    // back to the next profile).
    const { own, resolved, rejected } = resolveOwn(
      work.own,
      runConditions,
      started ? { profile: started.profile } : undefined,
    );
    const rejection = rejected ?? work.rejected;
    if (rejection) problems.push({ problem: { kind: "settings-rejected", error: rejection } });
    for (const line of settingSources([own, ...inherited])) runtime.info(line);
    const { profile, accounts, settings } = resolved;
    if (profile) runtime.info(`Profile \`${profile}\` applies to this run.`);
    // A pod's `num-parallel` defaults to it (choice 5 of the plan for fitting Ollama to the GPU).
    const parallel = mostTasks([own, ...inherited], profile);
    const model = settings.model;

    const context: TaskContext = {
      version: 1,
      action,
      owner: repo.repository.owner,
      repo: repo.repository.name,
      number: task.number,
      title: task.title,
      body: description.text,
      url: task.url,
      comments: maintainerComments,
      reviews: [...windowReviews, ...reviews],
      requests,
      resume,
      accept:
        choice.action === "accept"
          ? acceptRequest(maintainerComments, record?.acceptedCommentId ?? 0)
          : undefined,
      workflowRuns: action === "implement" ? workflowRuns.get(task.number) : undefined,
      history: action === "implement" || route ? runHistory(talk.comments, bot) : undefined,
      stage,
      flow,
      leg: work.leg,
      trigger: work.trigger,
      route,
      processed: handled(work),
      problems,
      fromState: fromState.state,
      model,
      settings,
      profile,
      tools: resolved.tools,
      ignore,
      defaultBranch,
      branch,
      branchExists: branchSha !== undefined,
      baseSha,
      planPath:
        record?.planPath ?? `docs/plans/${new Date().toISOString().slice(0, 10)}-${slug}.md`,
      record: record ?? null,
      replan,
      settled,
      statusCommentId: talk.status?.id ?? null,
      runUrl: runtime.run.url,
      // What a later node of the run admits itself with (decision 1 of the plan to run several
      // stages per run).
      admission: { own, inherited, pool, warmPods },
    };

    // A team's start admits its agents: select runs none of them.
    const needsAgent =
      (action === "plan" || action === "route" || action === "implement") &&
      teamOf(flow, work.goesOn?.node) === undefined;
    /** Marks the task as started, and writes its context for its jobs. */
    const start = async (): Promise<void> => {
      if (needsAgent) {
        const t = messages(taskLanguage(settings.language, record?.language));
        const node = work.agentStage ?? "plan";
        const state = stageState(node, flow);
        await repo.setState(task.number, task.labels, state, custom);
        context.statusCommentId = await repo.upsertComment(
          task.number,
          context.statusCommentId,
          renderStatus({
            t,
            conventions,
            state,
            record,
            model,
            runUrl: context.runUrl,
            message: startMessage(t, context),
            instructions: flow.stages[node]?.source,
            cost: { task: record?.spent, budget: settings["task-budget"] },
            reportUrl: reportUrl(record, (id) => repo.commentUrl(task.url, id)),
            decisionsUrl: decisionsUrl(record, (id) => repo.commentUrl(task.url, id)),
          }),
        );
      }
      mkdirSync(dirname(taskFile(runtime, task.number)), { recursive: true });
      writeFileSync(taskFile(runtime, task.number), JSON.stringify(context, null, 2));
    };
    runtime.info(
      model
        ? `Selected #${task.number} to ${action}, with model ${model}.`
        : `Selected #${task.number} to ${action}.`,
    );
    return {
      number: task.number,
      action,
      goesOn: work.goesOn,
      needsAgent,
      stage: work.agentStage ?? "",
      baseSha,
      model,
      settings,
      record: record ?? null,
      profile,
      accounts,
      parallel,
      batch: started?.batch,
      key: started?.key,
      generators: resolved.generators,
      context,
      start,
    };
  };

  /** A task's panel, as `select` writes it for a task it does not start. */
  const panel = (
    work: Work,
    state: State | "new",
    message: string,
    model: string,
    record = work.record,
  ) => {
    const t = messages(taskLanguage(work.language, record?.language));
    return renderStatus({
      t,
      conventions,
      state,
      record,
      model,
      runUrl: runtime.run.url,
      message,
      cost: { task: record?.spent, budget: work.taskBudget },
      reportUrl: reportUrl(record, (id) => repo.commentUrl(work.task.url, id)),
      decisionsUrl: decisionsUrl(record, (id) => repo.commentUrl(work.task.url, id)),
    });
  };

  /**
   * Blocks a task whose stage no settings serve at any count (decision 4), and marks what it saw
   * as handled, as `apply` does whatever a run's outcome (choice 11).
   */
  const block = async (work: Work): Promise<void> => {
    const { task, talk, record } = work;
    const t = messages(taskLanguage(work.language, record?.language));
    const stage = work.agentStage ?? "plan";
    // `continue` needs a record; a task never planned goes on once its label is removed.
    const hint = record ? t.continueHint : t.removeLabelHint;
    const processed = handled(work);
    // It resumes at this node once a maintainer says to go on.
    const updated: TaskRecord | undefined = record
      ? {
          ...record,
          processedCommentId: Math.max(record.processedCommentId, processed.commentId),
          processedReviewId: Math.max(record.processedReviewId ?? 0, processed.reviewId),
          next: work.leg,
          trigger: work.trigger ?? record.trigger,
        }
      : undefined;
    const unserved = work.unserved;
    runtime.warning(
      unserved
        ? `#${task.number} ${oneLine(task.title)}: no settings apply to the ${unserved.team} team's ${unserved.stage === MERGE_AGENT_STAGE ? "merge agent" : `${unserved.stage} member`} with ${unserved.count} stages at once; blocked.`
        : `#${task.number} ${oneLine(task.title)}: no settings apply to the ${stage} stage at any count; blocked.`,
    );
    const message = unserved
      ? t.noSettingsForTeam(unserved.team, unserved.stage, unserved.count)
      : t.noSettingsForStage(stage);
    await repo.setState(task.number, task.labels, "blocked", custom);
    await repo.upsertComment(
      task.number,
      talk.status?.id ?? null,
      panel(work, "blocked", `${message} ${hint}`, "", updated),
    );
  };

  /**
   * Says why a task waits (decision 3), on its panel; written only when the message changes, so
   * the runs that find it still waiting leave it alone (choice 10).
   */
  const wait = async (work: Work, waiting: Waiting): Promise<void> => {
    const { task, talk, record } = work;
    const profile = waiting.profile ?? "";
    const { ready, repositories, busy, unavailableUntil } = waiting;
    const named =
      waiting.profile === undefined ? "the top-level settings" : `profile \`${profile}\``;
    runtime.info(
      unavailableUntil
        ? `#${task.number} ${oneLine(task.title)}: waits; the provider of ${named} had no room for a pod, and is set aside until ${unavailableUntil.toISOString()}.`
        : busy === undefined
          ? `#${task.number} ${oneLine(task.title)}: waits for ${waiting.tasks} tasks ready for profile \`${profile}\`; ${ready} ${ready === 1 ? "is" : "are"}, in ${repositories} ${repositories === 1 ? "repository" : "repositories"}.`
          : `#${task.number} ${oneLine(task.title)}: waits for a seat; the ${busy} instance(s) of ${named} that its \`concurrency\` allows are busy.`,
    );
    if (waiting.others) {
      runtime.info(
        `#${task.number}: the ${waiting.others} other profile(s) or top-level settings that could serve it cannot now either.`,
      );
    }
    const t = messages(taskLanguage(work.language, record?.language));
    const message = unavailableUntil
      ? t.waitingForRoom(waiting.profile, unavailableUntil.toISOString(), waiting.others)
      : busy === undefined
        ? t.waitingForTasks(waiting.tasks, profile, ready, repositories, waiting.others)
        : t.waitingForInstances(waiting.profile, busy, waiting.others);
    if (talk.status?.body.includes(message)) return;
    const served = resolveOwn(
      work.own,
      { stage: work.agentStage ?? "plan", tasks: waiting.tasks },
      { profile: waiting.profile },
    );
    await repo.upsertComment(
      task.number,
      talk.status?.id ?? null,
      panel(work, fromStateOf(task.labels, custom), message, served.resolved.settings.model),
    );
  };

  // Every task first, so that a task whose settings stop the run leaves the others unmarked.
  const picked: Picked[] = [];
  for (const work of withoutAgent) {
    if (board.others.includes(work.task.number)) picked.push(await prepare(work));
  }
  for (const { work, started } of starting) picked.push(await prepare(work, started));
  for (const number of board.unserved) {
    const work = workOf(number);
    if (work) await block(work);
  }
  for (const work of unservedTeams) await block(work);
  for (const waiting of board.waiting) {
    const work = workOf(waiting.number);
    if (work) await wait(work, waiting);
  }
  // The runs of other repositories to start for the batches this run formed, which the dispatch
  // job starts, each with a token for that repository alone (decision 7).
  runtime.output("dispatches", JSON.stringify(board.dispatches satisfies Dispatch[]));
  for (const one of board.dispatches) {
    runtime.info(
      `Starts ${one.owner}/${one.repository}'s codeman.yml, on its default branch, for batch ${one.batches}.`,
    );
  }
  if (picked.length === 0) {
    runtime.output("action", "none");
    runtime.info("Nothing to do.");
    return;
  }
  const list = picked.map((one) => `#${one.number} (${one.action})`).join(", ");
  const agents = picked.filter((one) => one.needsAgent).length;
  runtime.info(
    `Picked ${picked.length} task(s), of up to ${cap}: ${list}; ${agents} run an agent.`,
  );
  for (const one of picked) await one.start();
  const runOf = (one: Picked) => ledgerRunId(runtime.run.id, runtime.run.attempt, one.number);
  const commit = services.commit;
  const outputs = picked.map((one) => taskOutputs(one, runOf(one), pool, warmPods, commit));
  // The pipeline runs each task a node works on, a leg of the run's matrix each; select.yml's
  // settle job records answers and accepts workflows, which are not nodes.
  const settling = (one: Picked | undefined) =>
    one?.action === "record" || one?.action === "accept";
  runtime.output(
    "tasks",
    JSON.stringify(
      outputs.flatMap((entry, index) => {
        const one = picked[index];
        if (one?.needsAgent) return [entry];
        // A task `settle` works on first goes on in the pipeline at the node its outcome resumes
        // it at, which its `start` admits, as a later node of a leg.
        return one?.goesOn
          ? [{ ...entry, action: actionOf(one.goesOn.node), node: one.goesOn.node }]
          : [];
      }),
    ),
  );
  runtime.output(
    "settle",
    JSON.stringify(
      outputs.flatMap((entry, index) => {
        const one = picked[index];
        if (!settling(one)) return [];
        // The node it goes on at, when `settle`'s outcome lets it: `settle` then keeps its claim.
        return [one?.goesOn ? { ...entry, node: one.goesOn.node } : entry];
      }),
    ),
  );
  // The first task's, as one output each, and its context as `task.json`, for workflow files
  // from before parallel tasks.
  const [first] = outputs;
  const [firstPicked] = picked;
  if (first && firstPicked) {
    for (const [name, value] of Object.entries(first)) {
      runtime.output(name, typeof value === "string" ? value : JSON.stringify(value));
    }
    runtime.output("model", firstPicked.model);
    writeFileSync(taskFile(runtime), JSON.stringify(firstPicked.context, null, 2));
  }
  // After GitHub's writes: a ledger that fails fails the job, and its tasks run nothing.
  for (const one of picked) {
    ledger.pick(runOf(one), {
      action: one.action,
      stage: one.stage,
      agent: one.needsAgent,
      model: one.model,
      provider: one.settings.provider,
      profile: one.profile,
      batch: one.batch,
      key: one.key,
    });
  }
  await ledger.flush(runtime);
}

/** A ready task, as `select` reads it before choosing the tasks the run takes. */
interface Work {
  choice: { number: number; action: Action };
  task: Task;
  pending: Pending | undefined;
  talk: Conversation;
  record: TaskRecord | undefined;
  /** Maintainer comments, oldest first. */
  maintainerComments: TaskComment[];
  reviewComments: ReviewComment[];
  /** Maintainer reviews not handled yet. */
  reviews: TaskReview[];
  /** Commands not handled yet. */
  sources: CommandSource[];
  newRequests: Request[];
  route: TaskContext["route"];
  action: Action;
  stage: Stage | undefined;
  /** The stage its agent works on, its node; undefined for a run without an agent. */
  agentStage: Stage | undefined;
  /** At a team's node: the first of its agents that no settings serve at the team's count. */
  unserved: UnservedAgent | undefined;
  /** Its node and the nodes after it in its leg. */
  leg: Stage[];
  /** For answers to record or workflows to accept: where the task goes on after `settle`. */
  goesOn: ResumePoint | undefined;
  /** The trigger that starts its leg in this run, if one does. */
  trigger: Trigger | undefined;
  description: ReturnType<typeof descriptionCommands>;
  /** The settings its commands set, without those that do not fit. */
  own: PartialSettings;
  /** Why its own settings were left out, if they were. */
  rejected: string | undefined;
  language: string;
  taskBudget: number;
  /** Its agent job's timeout, from its settings without a profile's. */
  agentJobMinutes: number;
  /** The counts of a batch at which something serves its stage: its offers. */
  counts: ServedCount[];
}

/** The comments and reviews a run handles: every one up to the newest it read. */
function handled(work: Work): Handled {
  return {
    commentId: Math.max(
      work.record?.processedCommentId ?? 0,
      ...work.maintainerComments.map((comment) => comment.id),
    ),
    reviewId: Math.max(
      work.record?.processedReviewId ?? 0,
      ...work.reviews.map((review) => review.id),
    ),
  };
}

/** A task `select` picked, as its jobs need it. */
interface Picked {
  number: number;
  action: TaskContext["action"];
  /** For `record` and `accept`: the node the task goes on at after `settle`, if any. */
  goesOn: ResumePoint | undefined;
  needsAgent: boolean;
  /** Its stage: `plan`, `route` or a routed stage; empty without an agent. */
  stage: string;
  baseSha: string;
  model: string;
  settings: Settings;
  record: TaskRecord | null;
  profile: string | undefined;
  /** The account of every provider the settings name. */
  accounts: string[];
  /** The most tasks its profile serves at once. */
  parallel: number;
  /** The batch of a pod's task, whose pod it joins. */
  batch: string | undefined;
  /** Its batch key, whose instances its `concurrency` caps; undefined without an agent. */
  key: string | undefined;
  /** The generators its pod serves beside its model: its group's. */
  generators: readonly GeneratorService[];
  context: TaskContext;
  start: () => Promise<void>;
}

/** A task's title as its jobs' name shows it: one line, at most 60 characters. */
function truncateTitle(title: string): string {
  const line = oneLine(title).trim();
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
}

/**
 * A task's outputs, which its jobs read from the `tasks` list. The run's tasks open their keys at
 * once; Codeman's ledger keeps them within the budgets together.
 */
function taskOutputs(
  task: Picked,
  run: string,
  pool: Pool,
  warmPods: WarmPods,
  commit: string | undefined,
): Record<string, string | Record<string, string>> {
  const choice = inferenceChoice(task.settings, task.record, {
    profile: task.profile,
    accounts: task.accounts,
    parallel: task.parallel,
    pool,
    batch: task.batch,
    key: task.key,
    warmPods,
    generators: task.generators,
    // Only a routed stage's agent gets tools (`agentJob`): their pods open with its run.
    ...(task.action === "implement"
      ? { tools: task.context.tools, stage: task.context.stage }
      : {}),
  });
  return {
    number: String(task.number),
    // For the job's name in the Actions tab, on one line and short.
    title: truncateTitle(task.context.title),
    // The commit of Codeman that picked it: each of the task's jobs runs this one too.
    "codeman-commit": commit ?? "",
    action: task.action,
    "needs-agent": String(task.needsAgent),
    stage: task.stage,
    "base-sha": task.baseSha,
    "task-budget": String(task.settings["task-budget"]),
    "monthly-budget": String(task.settings["monthly-budget"]),
    // Only the organization's settings set it; empty when they do not.
    "organization-monthly-budget": String(task.settings["organization-monthly-budget"] ?? ""),
    inference: JSON.stringify(choice),
    // The agent job's timeout, which the run's reservation outlasts.
    "agent-job-minutes": String(agentJobMinutes(task.settings)),
    // The run's document in the ledger, which the key jobs add to; none without an agent.
    "ledger-run": task.needsAgent ? run : "",
    // The node that works in this run: the others pass, idle (docs/tasks/pipeline.md).
    node: task.stage,
    // Each node's recorded outputs, as JSON, by stage: an idle node's `result`.
    results: Object.fromEntries(
      Object.entries(task.record?.nodes ?? {}).map(([stage, node]) => [
        stage,
        JSON.stringify(node.outputs ?? {}),
      ]),
    ),
    "template-version": String(TEMPLATE_VERSION),
  };
}

/** Where a task resumes in the pipeline, and the leg it works through from there. */
export interface ResumePoint {
  node: Stage;
  leg: Stage[];
  /** The trigger that starts the leg in this run; none when the task goes on where it was. */
  trigger?: Trigger | undefined;
  /** For the route: why it runs, and the first routed node of its fallback. */
  route?: TaskContext["route"];
}

/**
 * The node a task resumes at (docs/tasks/pipeline.md, the resume point):
 * - a new task, or `/codeman replan`, at the plan's entry;
 * - a `/codeman fix`, or a review requesting changes, at the `fix` entry;
 * - a ready task, whose decisions are answered or which had none, at the `decisions` entry;
 * - otherwise where it stopped, or the next node to work, as its record says: review's own
 *   changes left it at the `changes` entry;
 * - with nothing next, as when it is done or was blocked before any leg, at `decisions`.
 * Undefined for recording answers and accepting workflows, which are not nodes.
 */
export function resumePoint(
  flow: Flow,
  action: Action,
  labels: readonly string[],
  record: TaskRecord | undefined,
  requests: readonly Request[],
): ResumePoint | undefined {
  if (action === "record" || action === "accept") return undefined;
  if (action === "plan") {
    const trigger: Trigger = record ? "replan" : "new";
    return { node: flow.entries[trigger], leg: [flow.entries[trigger]], trigger };
  }
  const state = fromStateOf(labels, customStates(flow));
  // The record's next nodes that the pipeline still has.
  const next = (record?.next ?? []).filter((stage) => flow.order.includes(stage));
  const stopped = routedStageOfState(state, flow);
  let trigger: Trigger | undefined;
  let leg: Stage[] | undefined;
  if (requests.some((request) => request.kind === "fix")) trigger = "fix";
  else if (state === "ready") trigger = "decisions";
  else if (next.length > 0) leg = next;
  else if (stopped && flow.order.includes(stopped)) leg = flowFrom(flow, stopped);
  else trigger = "decisions";
  if (trigger) leg = legOf(flow, trigger);
  const [node] = leg ?? [];
  if (!node || !leg) return undefined;
  const why: Trigger | undefined = trigger ?? record?.trigger;
  const routeTrigger: RouteTrigger =
    !trigger && requests.some((request) => request.kind === "continue")
      ? "continue"
      : why === "fix" || why === "changes"
        ? why
        : "decisions";
  return {
    node,
    leg,
    trigger,
    ...(node === "route"
      ? {
          route: {
            trigger: routeTrigger,
            fallback: routeTrigger === "fix" || routeTrigger === "changes" ? "code" : "design",
          },
        }
      : {}),
  };
}

/** The action of a run of a node. */
function actionOf(node: Stage): Action {
  return node === "plan" ? "plan" : node === "route" ? "route" : "implement";
}

/**
 * Where a task goes on after `settle`, as `apply` will leave it (docs/tasks/pipeline.md):
 * - recorded answers that leave no decision pending start the `decisions` leg;
 * - workflows accepted for a task blocked at a node resume it there.
 * Undefined when the task waits: for more answers, or for the accepted workflows' runs.
 */
export function afterSettle(
  flow: Flow,
  action: Action,
  labels: readonly string[],
  record: TaskRecord,
  comments: readonly CommandSource[],
): ResumePoint | undefined {
  if (action === "record") {
    if (pendingDecisions(applyCommands(record, comments).record).length > 0) return undefined;
    const leg = legOf(flow, "decisions");
    const [node] = leg;
    if (!node) return undefined;
    return {
      node,
      leg,
      trigger: "decisions",
      ...(node === "route" ? { route: { trigger: "decisions", fallback: "design" } } : {}),
    };
  }
  const stopped = record.next?.[0];
  if (
    action === "accept" &&
    fromStateOf(labels, customStates(flow)) === "blocked" &&
    stopped &&
    flow.order.includes(stopped)
  ) {
    const leg = record.next?.filter((stage) => flow.order.includes(stage)) ?? [];
    return {
      node: stopped,
      leg,
      ...(stopped === "route" ? { route: { trigger: "continue", fallback: "design" } } : {}),
    };
  }
  return undefined;
}

/** The leg from a node of the pipeline. */
function flowFrom(flow: Flow, from: Stage): Stage[] {
  return [from, ...(flow.after[from] ?? [])];
}

function fromStateOf(labels: readonly string[], custom: readonly string[]): State | "new" {
  const result = stateOf(labels, custom);
  return result.ok ? result.state : "new";
}

/**
 * The stages that profiles name and the pipeline has no node for: their `stages` take any valid
 * name, since an organization's settings serve several pipelines, but a typo would serve nothing.
 */
export function profileStageWarnings(
  layers: readonly SettingsLayer[],
  flow: Pick<Flow, "order" | "teams">,
): string[] {
  const warnings: string[] = [];
  // The stages the pipeline runs: its nodes', and its teams' members and merge agent.
  const teams = Object.values(flow.teams ?? {});
  const run = new Set<Stage>([
    ...flow.order,
    ...teams.flatMap((team) => team.members),
    ...(teams.length > 0 ? [MERGE_AGENT_STAGE] : []),
  ]);
  for (const layer of layers) {
    for (const profile of layer.profiles ?? []) {
      for (const stage of profile.conditions.stages ?? []) {
        if (!run.has(stage)) {
          warnings.push(
            `Profile \`${profile.name}\` names the stage \`${stage}\`, which is no node of the pipeline: it serves nothing here.`,
          );
        }
      }
    }
  }
  return [...new Set(warnings)];
}

/**
 * The team agents that settings serve at some number of stages at once, but not at every number
 * their team may run: a round runs from 1 member to all of them, with the merge agent. A task that
 * reaches the team at such a number is blocked there (decision 4 of the plan for profiles by team
 * size). An agent that no settings serve at any number is left out: its stage has no settings at
 * all.
 */
export function teamSizeWarnings(
  layers: readonly SettingsLayer[],
  flow: Pick<Flow, "teams">,
): string[] {
  const warnings: string[] = [];
  const served = (stage: Stage, count: number) => {
    const counts = servedCounts(layers, stage, count);
    if (!counts.ok) throw new Error(counts.error);
    return counts.value.length > 0;
  };
  for (const [team, { members }] of Object.entries(flow.teams ?? {})) {
    const sizes = members.map((_, index) => index + 2);
    for (const stage of [MERGE_AGENT_STAGE as Stage, ...members]) {
      // Served at some count: at one of the profiles' bounds, or at one of the team's sizes.
      const all = [...new Set([...stageCountBounds(layers), ...sizes])];
      if (!all.some((count) => served(stage, count))) continue;
      const gaps = sizes.filter((count) => !served(stage, count));
      if (gaps.length === 0) continue;
      const agent = stage === MERGE_AGENT_STAGE ? "merge agent" : `\`${stage}\` member`;
      warnings.push(
        `Team \`${team}\`: no settings serve its ${agent} when it runs ${gaps.join(" or ")} stages at once, its merge agent included (\`min-stages\`, \`max-stages\`): a task that reaches it so is blocked.`,
      );
    }
  }
  return warnings;
}

interface Conversation {
  comments: Comment[];
  reviews: Review[];
  status: ReturnType<typeof findStatus>;
  maintainers: Set<string>;
}

function startMessage(t: Messages, task: TaskContext): string {
  if (task.action === "route") return t.startRoute;
  if (task.action === "implement") {
    if (task.workflowRuns?.length) return t.startWithWorkflowResults;
    if (task.requests.some((request) => request.kind === "fix") || task.reviews.length > 0) {
      return t.startWithChanges;
    }
    return task.resume ? t.startContinue : t.startStage(task.stage ?? "code");
  }
  return t.startPlan(task.replan.length > 0);
}

/**
 * The repository's pipeline: the workflow its `codeman.yml` calls for each task, on the default
 * branch, or in another repository at the ref it pins, read and checked.
 */
async function readTaskPipeline(
  repo: Platform,
  conventions: Conventions,
  defaultBranch: string,
  commit: string | undefined,
): Promise<Read<Flow>> {
  const file = `${conventions.workflows.dir}codeman.yml`;
  const text = await repo.readFile(defaultBranch, file);
  if (text === undefined) {
    return { ok: false, errors: [`${file} is not on the default branch, ${defaultBranch}.`] };
  }
  const call = pipelineCall(text, file, conventions.workflows.dir);
  if (!call.ok) return call;
  const where: PipelineCall = call.value;
  const name =
    where.kind === "local" ? where.path : `${where.owner}/${where.repo}/${where.path}@${where.ref}`;
  const source =
    where.kind === "local"
      ? await repo.readFile(defaultBranch, where.path)
      : await repo.readPublicFile(where.owner, where.repo, where.ref, where.path);
  if (source === undefined) {
    return {
      ok: false,
      errors: [
        `${file}, line ${where.line}: the pipeline ${name} cannot be read${where.kind === "remote" ? ": its repository must be public, and have the file at that ref" : ` on ${defaultBranch}`}.`,
      ],
    };
  }
  // Each node's instructions, from the default branch, or the repositories its nodes name.
  const flow = await resolvePipeline(source, name, commit, {
    repository: (path) => repo.readFile(defaultBranch, path),
    public: (owner, name, ref, path) => repo.readPublicFile(owner, name, ref, path),
  });
  return flow.ok ? { ...flow, warnings: [...call.warnings, ...flow.warnings] } : flow;
}

/** Settings given as workflow inputs. Empty inputs fall back to the settings file. */
function inputSettings(runtime: Runtime): PartialSettings {
  const settings: PartialSettings = {};
  for (const name of INPUT_SETTINGS) {
    const text = runtime.input(name);
    if (text === "") continue;
    const parsed = parseSetting(name, text);
    if (!parsed.ok) throw new Error(`Input ${parsed.error}`);
    Object.assign(settings, { [name]: parsed.value });
  }
  return settings;
}

/** Warns about each path Codeman proposes to protect that the repository's rules allow. */
async function warnUnprotected(
  runtime: Runtime,
  workflows: WorkflowConventions,
  ignore: string | null,
): Promise<void> {
  if (ignore === null) {
    runtime.info(
      `The repository has no ${IGNORE_FILE}; Codeman uses its own and proposes it in the next pull request.`,
    );
    return;
  }
  const paths = unprotected(ignore, workflows);
  for (const path of paths) {
    runtime.warning(
      `${IGNORE_FILE} lets the agent change ${oneLine(path)}, which Codeman proposes to protect.`,
    );
  }
  if (paths.length > 0) {
    await runtime.summary(
      "Paths the agent may change",
      `${IGNORE_FILE} does not protect these paths, which Codeman proposes to protect:`,
      paths,
    );
  }
}

/**
 * Why a batch's first task passed over the profiles, or the top level, tried before its own: one
 * line each, with the figures that held it back. When it passed over them for a warm pod, a last
 * line says so, with the live pods of its key that have a free seat (`warmPods`).
 */
export function skippedLines(
  batch: FormedBatch,
  warmPods: (key: string) => readonly string[] = () => [],
): string[] {
  const [first] = batch.tasks;
  if (!first) return [];
  const named = (profile: string | undefined) =>
    profile === undefined ? "the top-level settings" : `profile \`${profile}\``;
  const task = `${first.repository}#${first.number}`;
  const lines = (batch.skipped ?? []).map(
    (skipped) =>
      `${task} skipped ${named(skipped.profile)} at ${skipped.tasks} task(s): ${skipReason(skipped)}.`,
  );
  const cold = batch.skipped?.find((skipped) => skipped.reason === "cold");
  if (cold) {
    const pods = warmPods(batch.key);
    const pod = pods.length > 0 ? `warm pod ${pods.join(" or ")}` : "warm pod";
    lines.push(
      `${task} chose the ${pod} of ${named(batch.profile)} rather than creating one for ${named(cold.profile)}.`,
    );
  }
  return lines;
}

function skipReason(skipped: Skipped): string {
  switch (skipped.reason) {
    case "ready":
      return `${skipped.ready} ${skipped.ready === 1 ? "is" : "are"} ready`;
    case "busy":
      return skipped.free === 0
        ? `its ${skipped.instances} instance(s) are busy (\`concurrency\`)`
        : `its ${skipped.instances} instance(s) have ${skipped.free} free seat(s), short of ${skipped.tasks} (\`concurrency\`)`;
    case "unavailable":
      return `its provider had no room for a pod, and is set aside until ${skipped.until.toISOString()}`;
    case "places":
      return `this run has ${skipped.places} place(s) left (\`max-tasks\`)`;
    case "limit":
      return `${skipped.repository} may take ${skipped.left} more task(s) in batches now`;
    case "cold":
      return `${skipped.warm === undefined ? "the top-level settings have" : `profile \`${skipped.warm}\` has`} a warm pod with a free seat, which comes before a new pod (\`warm-pods\`)`;
  }
}
