import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { actionCommit } from "../action.ts";
import { type FormedBatch, keySeats, type Skipped, type Waiting } from "../batches.ts";
import { type Dispatch, exchange, handshake, type OwnTask, type Started } from "../board.ts";
import { reservationMs } from "../budget.ts";
import { endClaim } from "../claims.ts";
import { descriptionCommands } from "../commands.ts";
import { type Messages, messages, taskLanguage } from "../i18n/index.ts";
import { inferenceChoice } from "../inference/index.ts";
import { PodRegistry } from "../inference/registry.ts";
import type { WorkflowConventions } from "../platform/conventions.ts";
import type { CiRun, Comment, Review, ReviewComment } from "../platform/types.ts";
import { IGNORE_FILE, unprotected } from "../policy.ts";
import { declaredPool, type Pool } from "../pool.ts";
import type { CommandError } from "../problems.ts";
import {
  applyCommands,
  type CommandSource,
  type Handled,
  pendingDecisions,
  type TaskRecord,
} from "../record.ts";
import type { Runtime } from "../runtime/runtime.ts";
import type { Services } from "../services.ts";
import {
  agentJobMinutes,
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
  tasksPerRun,
  type WarmPods,
} from "../settings.ts";
import { ROUTED_STAGE_STATE, type RoutedStage, routedStageOfState, type Stage } from "../stages.ts";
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
import { oneLine, slugify } from "../text.ts";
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
    const record = talk.status?.record;
    if (!record) return [];
    return [
      ...commandsAfter(
        authorizedComments(talk.comments, talk.maintainers),
        record.processedCommentId,
      ),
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
    const result = stateOf(task.labels);
    if (!result.ok) {
      runtime.warning(`${line}: ${result.error}`);
      continue;
    }
    const candidate: Candidate = { number: task.number, state: result.state };
    if (result.state !== "new" && result.state !== "planning") {
      const talk = await conversation(task.number);
      const record = talk.status?.record;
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

  const inherited: SettingsLayer[] = [inputs, fileSettings.value, shared.value];
  // How many tasks a run takes comes from the profiles' counts (decision 3 of the plan for
  // profiles that pick the tasks).
  const cap = tasksPerRun(inherited);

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
    const route =
      choice.action === "implement" ? routing(task.labels, record, newRequests) : undefined;
    const action = route ? "route" : choice.action;
    // Without a route, a stage goes on where the task was.
    const stage: RoutedStage | undefined =
      action !== "implement"
        ? undefined
        : (record?.stage ??
          routedStageOfState(fromStateOf(task.labels)) ??
          firstStage(task.labels));
    // Settings may also come from the description, which the agent reads without command lines.
    const description = descriptionCommands(task.body);
    const settled = resolveOwn(taskSettings(maintainerComments, description.commands));
    // The profile depends on the stage the agent works on, and on how many agents the run has.
    const agentStage: Stage | undefined = action === "plan" || action === "route" ? action : stage;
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
      description,
      own: settled.own,
      rejected: settled.rejected,
      language: settled.resolved.settings.language,
      taskBudget: settled.resolved.settings["task-budget"],
      agentJobMinutes: agentJobMinutes(settled.resolved.settings),
      counts: served.value,
    };
  };

  const ready: Work[] = [];
  for (const choice of chooseTasks(candidates, candidates.length)) {
    ready.push(await describe(choice));
  }
  // Recording answers and accepting workflows come first, take places of the run as before, and
  // are in no batch (choice 9 of the plan for profiles that pick the tasks).
  const withoutAgent = ready.filter((work) => !work.agentStage).slice(0, cap);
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
  const pods = await new PodRegistry(store, pool.id).instances();
  const open = await ledger.openRuns(
    own.flatMap((task) => task.offers.filter((offer) => !offer.pod).map((offer) => offer.key)),
    runtime,
  );
  // A key whose provider had no room lately takes only its live pods' seats (decision 4 of the plan
  // for falling back to the next profile). With `warm-pods: first`, the default, a later profile's
  // live pod with a free seat comes before a new pod of an earlier one (decision 2 of the plan for
  // keeping pods only for runs that will use them).
  const warmPods = shared.value["warm-pods"] ?? "first";
  const { seats, unavailable, warm } = keySeats(pods, now, {
    open,
    warmFirst: warmPods === "first",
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
    const replan = choice.action === "plan" ? replanRequests(sources) : [];
    const settled =
      choice.action === "plan" && record
        ? applyCommands(record, sources).record.decisions.filter((decision) => decision.answer)
        : [];
    const resume = pending === "resume";
    // A route's stages read the requests its router handled, then any newer ones.
    const window = action === "implement" ? record?.route?.requests : undefined;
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
    const fromState = stateOf(task.labels);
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
      route,
      processed: handled(work),
      problems,
      fromState: fromState.state,
      model,
      settings,
      profile,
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
    };

    const needsAgent = action === "plan" || action === "route" || action === "implement";
    /** Marks the task as started, and writes its context for its jobs. */
    const start = async (): Promise<void> => {
      if (needsAgent) {
        const t = messages(taskLanguage(settings.language, record?.language));
        const state = stage ? ROUTED_STAGE_STATE[stage] : route ? "routing" : "planning";
        await repo.setState(task.number, task.labels, state);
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
      needsAgent,
      stage: stage ?? (action === "plan" || action === "route" ? action : ""),
      baseSha,
      model,
      settings,
      record: record ?? null,
      profile,
      accounts,
      parallel,
      batch: started?.batch,
      key: started?.key,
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
    const updated = record
      ? {
          ...record,
          processedCommentId: Math.max(record.processedCommentId, processed.commentId),
          processedReviewId: Math.max(record.processedReviewId ?? 0, processed.reviewId),
        }
      : undefined;
    runtime.warning(
      `#${task.number} ${oneLine(task.title)}: no settings apply to the ${stage} stage at any count; blocked.`,
    );
    await repo.setState(task.number, task.labels, "blocked");
    await repo.upsertComment(
      task.number,
      talk.status?.id ?? null,
      panel(work, "blocked", `${t.noSettingsForStage(stage)} ${hint}`, "", updated),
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
      panel(work, fromStateOf(task.labels), message, served.resolved.settings.model),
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
  const commit = actionCommit();
  const outputs = picked.map((one) => taskOutputs(one, runOf(one), pool, warmPods, commit));
  // The jobs of each task, a leg of the run's matrix, take its outputs from this list.
  runtime.output("tasks", JSON.stringify(outputs));
  // The first task's, as one output each, and its context as `task.json`, for workflow files
  // from before parallel tasks.
  const [first] = outputs;
  const [firstPicked] = picked;
  if (first && firstPicked) {
    for (const [name, value] of Object.entries(first)) runtime.output(name, value);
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
  stage: RoutedStage | undefined;
  /** The stage its agent works on; undefined for a run without an agent. */
  agentStage: Stage | undefined;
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
): Record<string, string> {
  const choice = inferenceChoice(task.settings, task.record, {
    profile: task.profile,
    accounts: task.accounts,
    parallel: task.parallel,
    pool,
    batch: task.batch,
    key: task.key,
    warmPods,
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
  };
}

/**
 * Whether the routing agent runs instead of a routed stage, and why: after decisions are answered
 * (or a plan has none), which leaves the task ready; after a `fix` request, or review asking for
 * changes, which leaves it routing; and on `continue` after the router blocked the task, or after
 * the task was blocked between its plan and its first route. The
 * fallback is the first routed stage of the fixed order, for when its result cannot be used.
 */
export function routing(
  labels: readonly string[],
  record: TaskRecord | undefined,
  requests: readonly Request[],
): TaskContext["route"] {
  const state = fromStateOf(labels);
  if (requests.some((request) => request.kind === "fix")) {
    return { trigger: "fix", fallback: "code" };
  }
  if (record?.route?.stages.length === 0) {
    return { trigger: "continue", fallback: record.stage ?? "design" };
  }
  // Blocked after its plan, before any route, as when no settings served routing: route it.
  if (state === "blocked" && record && !record.stage && !record.route) {
    return { trigger: "continue", fallback: "design" };
  }
  if (state === "routing" && record?.handoff?.stage === "review") {
    return { trigger: "changes", fallback: "code" };
  }
  if (state === "ready" || state === "routing") {
    return { trigger: "decisions", fallback: record?.stage ?? "design" };
  }
  return undefined;
}

/** Where work starts without a recorded stage: design, or code once a task was done. */
function firstStage(labels: readonly string[]): RoutedStage {
  return fromStateOf(labels) === "done" ? "code" : "design";
}

function fromStateOf(labels: readonly string[]): State | "new" {
  const result = stateOf(labels);
  return result.ok ? result.state : "new";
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
