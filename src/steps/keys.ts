import { keySeats } from "../batches.ts";
import { takers } from "../board.ts";
import {
  type BilledHours,
  costsByWorkflowRun,
  ended,
  type LedgerRun,
  MIN_RUN_BUDGET,
  monthStart,
  reservationMs,
  taskTotal,
  usd,
} from "../budget.ts";
import { endClaim, finishNode } from "../claims.ts";
import { encrypt } from "../crypto.ts";
import type { PodTime } from "../gateway/usage.ts";
import {
  choicePool,
  gpuAccount,
  gpuProvider,
  type InferenceChoice,
  onPod,
  type PodChoice,
  parseInferenceChoice,
  type ToolPodChoice,
} from "../inference/index.ts";
import {
  ConcurrencyReached,
  type InferenceProvider,
  type OpenedRun,
  OpenFailure,
  type PodEvent,
  ProfileUnavailable,
  type RunRequest,
  type RunUsage,
} from "../inference/provider.ts";
import { accountOf, isHourlyAccount } from "../inference/providers.ts";
import { PodRegistry, UNAVAILABLE_MINUTES } from "../inference/registry.ts";
import { type PodTakers, releasePod } from "../inference/selfhosted.ts";
import type { GeneratorKind } from "../kinds.ts";
import { type Ledger, ledgerRun } from "../ledger.ts";
import type { Pool } from "../pool.ts";
import type { Log } from "../runtime/runtime.ts";
import type { Services } from "../services.ts";
import { repositoryName, toolRunId } from "../store/layout.ts";
import type { Store } from "../store/store.ts";
import { oneLine } from "../text.ts";
import { parseToolRuns, type ToolRun } from "../tools/runs.ts";
import { positiveNumber } from "./common.ts";

/**
 * Gives the run its access to a model, limited to what remains of the task's budget, unless that
 * is too little or the repository's or the organization's monthly budget would be exceeded. The
 * budgets come from Codeman's ledger, where the run's limit is reserved before the run opens, so
 * runs that open at once never pass them together. With `closeKey`, the only job that holds the
 * providers' management credentials.
 */
export async function openKey(services: Services): Promise<void> {
  const { runtime } = services;
  const run = ledgerRun(runtime);
  const choice = parseInferenceChoice(runtime.input("inference"));
  // The backend first: a run the ledger cannot record opens nothing.
  const ledger = services.ledger("open-key", choicePool(choice, runtime.repository.owner));
  await ledger.check(runtime);
  const outcome = await open(services, ledger, run);
  if (outcome.status === "opened") ledger.open(run, outcome.limit, outcome.pods);
  else ledger.refuse(run, outcome.status, outcome.reason, outcome.pods);
  await ledger.flush(runtime);
}

/** What `open` did: opened the run with a limit, or refused it, and why. */
type Opened =
  | { status: "opened"; limit: number; pods: PodEvent[] | undefined }
  | {
      status:
        | "missing-credentials"
        | "task-budget-spent"
        | "over-budget"
        | "over-organization-budget"
        | "concurrency-reached"
        | "profile-unavailable";
      reason: string;
      /** What the provider did with pods before it refused, such as orphans it terminated. */
      pods?: PodEvent[] | undefined;
    };

async function open(services: Services, ledger: Ledger, run: string): Promise<Opened> {
  const { runtime, inference } = services;
  const secret = runtime.input("encryption-secret", { required: true });
  const task = runtime.input("task", { required: true });
  const taskBudget = positiveNumber(runtime, "task-budget");
  const monthlyBudget = positiveNumber(runtime, "monthly-budget");
  // Only the organization's settings set it; empty when they do not.
  const organizationBudget =
    runtime.input("organization-monthly-budget") === ""
      ? undefined
      : positiveNumber(runtime, "organization-monthly-budget");
  const choice = parseInferenceChoice(runtime.input("inference"));
  if (choice.profile) runtime.info(`The run uses the profile \`${choice.profile}\`.`);
  const refuse = (
    status: Exclude<Opened["status"], "opened">,
    reason: string,
    pods?: PodEvent[],
  ): Opened => {
    runtime.output("status", status);
    runtime.output("reason", reason);
    return { status, reason, ...(pods ? { pods } : {}) };
  };

  // The account of the run's provider; with an organization's budget, also each GPU account
  // whose billing reconciles the organization's month: those of the providers the settings
  // name, and those its runs used.
  const accounts = services.accounts();
  const now = new Date();
  const tools = choice.tools ?? [];
  const needed = new Set([
    accountOf(choice.provider),
    ...tools.map(({ pod }) => accountOf(pod.provider)),
  ]);
  if (organizationBudget !== undefined) {
    const used = (await ledger.monthRuns(runtime)).map((other) => other.account);
    for (const name of [...choice.accounts, ...used]) if (isHourlyAccount(name)) needed.add(name);
  }
  const missing = [...needed].flatMap((name) => accounts.missing(name) ?? []);
  if (missing.length > 0) {
    const secrets = missing.map((name) => `\`${name}\``).join(", ");
    const reason = `The run needs secrets the workflow does not pass: ${secrets}. Its provider's account opens the run, and its tools' pods', and with \`organization-monthly-budget\`, each GPU account's billing counts in the organization's month. Add them to the repository's or the organization's secrets.`;
    runtime.error(reason);
    return refuse("missing-credentials", reason);
  }
  const billed = new Map<string, BilledHours>();
  if (organizationBudget !== undefined) {
    for (const name of needed) {
      if (isHourlyAccount(name))
        billed.set(name, await accounts.billedHours(name, monthStart(now), now));
    }
  }

  // OpenRouter's keys tell what the task's ended OpenRouter runs spent: one that expired counts
  // its cost instead of its limit, and one that read its cost too soon gets it right.
  const runs = await ledger.taskRuns(run, runtime);
  const costs = await openRouterCosts(services, runs);
  if (costs) await ledger.refresh(runs, { costs }, runtime);

  // The run's reservation, and its run lease on a pod, outlast its agent job.
  const lastsMs = reservationMs(positiveNumber(runtime, "agent-job-minutes"));
  // A team's agent: its part of what remains (docs/tasks/teams.md). With tools' pods, the agent's
  // part is split evenly with them, each a run of its own (decision 4 of the plan for generators).
  const share = (Number(runtime.input("budget-share")) || 1) * (1 + tools.length);
  // On OpenRouter and Serverless, the ledger's open runs are the instances; on a pod, the
  // registry's pods (decision 4 of the plan for limiting concurrent instances of a profile).
  const cap = choice.concurrency;
  const runsCap =
    cap && !onPod(choice) ? { key: cap.key, runs: cap.instances * cap.tasks } : undefined;
  const reservation = await ledger.reserve(
    run,
    {
      task: Number(task),
      taskBudget,
      monthlyBudget,
      organizationBudget,
      recorded: choice.recorded.spent,
      billed,
      concurrency: runsCap,
      share: share > 1 ? share : undefined,
    },
    lastsMs,
  );
  const { limit } = reservation;
  runtime.output("task-spent", reservation.task.toFixed(4));
  runtime.output("month-spent", reservation.month.toFixed(4));
  runtime.info(`This task has spent ${usd(reservation.task)} of ${usd(taskBudget)}.`);
  const { reserved } = reservation;
  const held =
    reserved.runs > 0
      ? `, of which ${reserved.runs} open run(s) reserve ${usd(reserved.amount)}`
      : "";
  runtime.info(
    `This month, the repository's runs count ${usd(reservation.month)} of ${usd(monthlyBudget)}${held}.`,
  );
  if (reservation.organization !== undefined && organizationBudget !== undefined) {
    runtime.output("organization-month-spent", reservation.organization.toFixed(4));
    const hours =
      billed.size > 0 ? `, with ${[...billed.keys()].join(" and ")}'s hourly billing` : "";
    runtime.info(
      `This month, the organization's runs count ${usd(reservation.organization)} of ${usd(organizationBudget)}${hours}.`,
    );
  }

  if (reservation.outcome === "task-budget-spent" || limit === undefined) {
    return refuse(
      "task-budget-spent",
      `The task has spent ${usd(reservation.task)} of its ${usd(taskBudget)} budget, and a run needs at least ${usd(MIN_RUN_BUDGET)}. A maintainer can raise it with \`/codeman set task-budget <usd>\`.`,
    );
  }
  if (reservation.outcome === "over-budget") {
    return refuse(
      "over-budget",
      `The monthly budget is reached: ${usd(reservation.month)} used of ${usd(monthlyBudget)}, and this run may use up to ${usd(limit)}.`,
    );
  }
  if (reservation.outcome === "over-organization-budget") {
    return refuse(
      "over-organization-budget",
      `The organization's monthly budget is reached: ${usd(reservation.organization ?? 0)} used of ${usd(organizationBudget ?? 0)}, and this run may use up to ${usd(limit)}.`,
    );
  }
  const profile = choice.profile ? `profile \`${choice.profile}\`` : "the top-level settings";
  if (reservation.outcome === "concurrency-reached" && runsCap) {
    return refuse(
      "concurrency-reached",
      `The ${reservation.concurrent ?? 0} open run(s) of ${profile} in the organization are as many as its \`concurrency\` allows: ${cap?.instances} instance(s) of ${cap?.tasks} run(s).`,
    );
  }
  if (runsCap) {
    runtime.info(
      `The organization has ${reservation.concurrent ?? 0} other open run(s) of ${profile}, of ${runsCap.runs} its \`concurrency\` allows.`,
    );
  }
  runtime.info(`Reserved ${usd(limit)} for this run in Codeman's ledger.`);

  const budgets = {
    task: Number(task),
    taskBudget,
    monthlyBudget,
    organizationBudget,
    recorded: choice.recorded.spent,
    billed,
  };
  const toolsReserved = await reserveTools(services, ledger, run, tools, budgets, share, lastsMs);
  const request: Omit<RunRequest, "limit"> = {
    task,
    runId: runtime.run.id,
    reservationMs: lastsMs,
    // A team's agent, which runs at once with its task's others (docs/tasks/teams.md).
    ...(runtime.input("team-agent") ? { agent: runtime.input("team-agent") } : {}),
    ...(tools.length > 0 ? { siblings: true } : {}),
    // The agent job signs the life of each of its pod runs: the agent's and its tools'.
    alive: true,
  };
  // The agent's instance and the tools' pods open at once: each may wait for its pod's start.
  // Each pod prepares the generators of the kinds the run's tools may use there, once, in the
  // background (decision 5 of the plan for media stages in teams).
  const agentKinds = onPod(choice) ? choice.toolKinds : undefined;
  const [agentOpen, ...toolOpens] = await Promise.allSettled([
    inference().open({ ...request, limit, ...kindsOf(agentKinds) }, runtime),
    ...toolsReserved.map((tool) =>
      tool.provider.open({ ...request, limit: tool.limit, ...kindsOf(tool.tool.kinds) }, tool.log),
    ),
  ]);
  const toolRuns = recordTools(ledger, toolsReserved, toolOpens, runtime);
  const closeTools = () => closeToolRuns(ledger, toolRuns, runtime);

  let opened: OpenedRun;
  try {
    if (agentOpen?.status !== "fulfilled") throw agentOpen?.reason;
    opened = agentOpen.value;
  } catch (error) {
    // Nothing of the run goes on: its tools' runs end, and record what they spent.
    await closeTools();
    if (error instanceof ConcurrencyReached) {
      // Refused, not failed: the reservation ends, and a later run tries again.
      return refuse("concurrency-reached", `${error.message} They serve ${profile}.`, error.pods);
    }
    if (error instanceof ProfileUnavailable) {
      // Refused, not failed: the next run serves the task with the next profile (decision 4 of
      // the plan for falling back to the next profile).
      return refuse(
        "profile-unavailable",
        `${error.message} The provider of ${profile} has no room for a pod now; it is set aside for ${UNAVAILABLE_MINUTES} minutes.`,
        error.pods,
      );
    }
    // The reservation ends; a reservation that cannot be ended counts until it expires.
    ledger.fail(
      run,
      oneLine(error instanceof Error ? error.message : String(error)),
      error instanceof OpenFailure ? error.pods : undefined,
    );
    await ledger.flush(runtime).catch((flushError: unknown) => {
      runtime.warning(
        `Could not end the run's reservation, which counts its limit until it expires: ${flushError instanceof Error ? flushError.message : flushError}`,
      );
    });
    throw error;
  }
  runtime.mask(opened.credential);
  const need = choice.toolsNeed;
  if (need && !toolRuns.some(({ run: one }) => one.kinds.some((kind) => need.includes(kind)))) {
    // A media stage's agent would have nothing to work with (step 12 of the plan for generators):
    // the run ends before it starts, and records what it spent.
    const kinds = need.map((kind) => `\`${kind}\``).join(" or ");
    const reason = `The stage makes its files with a tool of kind ${kinds}, whose pod could not open: see the warnings above. The agent does not run.`;
    runtime.error(reason);
    await closeTools();
    const usage = await inference()
      .close(opened.handle, runtime)
      .catch((error: unknown) => {
        runtime.warning(
          `Could not end the agent's run, which ends with its reservation: ${error instanceof Error ? error.message : error}`,
        );
        return undefined;
      });
    ledger.open(run, limit, opened.pods);
    if (usage) ledger.close(run, usage, "");
    else ledger.fail(run, reason);
    await ledger.flush(runtime);
    throw new Error(reason);
  }
  runtime.output("status", "opened");
  runtime.output("key-limit", limit.toFixed(2));
  runtime.output("handle", opened.handle);
  // Older workflow files pass the handle on by this name.
  runtime.output("key-hash", opened.handle);
  runtime.output("encrypted-key", encrypt(opened.credential, secret));
  if (opened.baseUrl) runtime.output("base-url", opened.baseUrl);
  if (opened.contextLength) runtime.output("context-length", String(opened.contextLength));
  if (toolRuns.length > 0) {
    // The tools' pods' runs: their handles in plain text, their tokens encrypted, in one order.
    runtime.output("tool-runs", JSON.stringify(toolRuns.map(({ run: tool }) => tool)));
    runtime.output(
      "encrypted-tool-keys",
      encrypt(JSON.stringify(toolRuns.map(({ opened: one }) => one.credential)), secret),
    );
  }
  return { status: "opened", limit, pods: opened.pods };
}

/** A run request's `generatorKinds`, when there are any. */
function kindsOf(kinds: readonly GeneratorKind[] | undefined): Pick<RunRequest, "generatorKinds"> {
  return kinds && kinds.length > 0 ? { generatorKinds: [...kinds] } : {};
}

/** A tool pod whose run the ledger reserved, and the provider that opens it. */
interface ReservedTool {
  index: number;
  tool: ToolPodChoice;
  run: string;
  limit: number;
  provider: InferenceProvider;
  log: Log;
}

/** The log of a tool pod's run, its lines named after its profiles. */
function toolLog(log: Log, tool: ToolPodChoice): Log {
  const prefix = `[${tool.profiles.join(", ")}] `;
  return {
    info: (message) => log.info(`${prefix}${message}`),
    warning: (message) => log.warning(`${prefix}${message}`),
    error: (message) => log.error(`${prefix}${message}`),
  };
}

/**
 * Reserves a run of the ledger for each tool pod, after the agent's: each gets the same part of
 * what remains as the agent did, `share` counting the agent and its tools' pods. One the budgets
 * refuse is left out, with a warning.
 */
async function reserveTools(
  services: Services,
  ledger: Ledger,
  run: string,
  tools: readonly ToolPodChoice[],
  budgets: Omit<Parameters<Ledger["reserve"]>[1], "share" | "concurrency">,
  share: number,
  lastsMs: number,
): Promise<ReservedTool[]> {
  const { runtime } = services;
  const reserved: ReservedTool[] = [];
  for (const [index, tool] of tools.entries()) {
    const id = toolRunId(run, index + 1);
    const log = toolLog(runtime, tool);
    ledger.pickTool(id, run, {
      model: tool.pod.model,
      provider: tool.pod.provider,
      profile: tool.pod.profile ?? "",
      tools: tool.profiles,
    });
    // Written before its reservation, so the budgets count it.
    await ledger.flush(runtime);
    const left = share - (index + 1);
    const reservation = await ledger.reserve(
      id,
      { ...budgets, share: left > 1 ? left : undefined },
      lastsMs,
    );
    if (reservation.outcome !== "reserved" || reservation.limit === undefined) {
      const reason = `The budgets leave its pod no part of the run's limit (${reservation.outcome}): the agent goes without its tools there.`;
      log.warning(reason);
      ledger.refuse(id, reservation.outcome, reason);
      continue;
    }
    log.info(`Reserved ${usd(reservation.limit)} for the run on its pod in Codeman's ledger.`);
    reserved.push({
      index,
      tool,
      run: id,
      limit: reservation.limit,
      provider: services.toolInference(tool.pod),
      log,
    });
  }
  return reserved;
}

/** A tool pod's run that opened. */
interface OpenedTool {
  run: ToolRun;
  opened: OpenedRun;
  provider: InferenceProvider;
  log: Log;
}

/**
 * Records what each tool pod's open did: the runs that opened, and those that could not, each
 * with a warning; the agent goes without those tools.
 */
function recordTools(
  ledger: Ledger,
  reserved: readonly ReservedTool[],
  outcomes: readonly PromiseSettledResult<OpenedRun>[],
  runtime: Pick<Services["runtime"], "mask">,
): OpenedTool[] {
  const opened: OpenedTool[] = [];
  for (const [place, tool] of reserved.entries()) {
    const outcome = outcomes[place];
    if (outcome?.status === "fulfilled") {
      const { value } = outcome;
      ledger.open(tool.run, tool.limit, value.pods);
      if (!value.baseUrl) {
        tool.log.warning("Its pod gave no gateway API: the agent goes without its tools there.");
        continue;
      }
      opened.push({
        run: {
          index: tool.index,
          profiles: tool.tool.profiles,
          kinds: tool.tool.kinds,
          run: tool.run,
          handle: value.handle,
          baseUrl: value.baseUrl,
        },
        opened: value,
        provider: tool.provider,
        log: tool.log,
      });
      runtime.mask(value.credential);
      continue;
    }
    const error: unknown = outcome?.reason;
    const message = oneLine(error instanceof Error ? error.message : String(error));
    const pods = error instanceof OpenFailure ? error.pods : undefined;
    tool.log.warning(`Its pod could not open, so the agent goes without its tools: ${message}`);
    if (error instanceof ConcurrencyReached) {
      ledger.refuse(tool.run, "concurrency-reached", message, pods);
    } else if (error instanceof ProfileUnavailable) {
      ledger.refuse(tool.run, "profile-unavailable", message, pods);
    } else ledger.fail(tool.run, message, pods);
  }
  return opened;
}

/** Ends the tools' pods' runs of a run that does not go on, recording what each spent. */
async function closeToolRuns(
  ledger: Ledger,
  tools: readonly OpenedTool[],
  log: Log,
): Promise<void> {
  for (const tool of tools) {
    try {
      ledger.close(tool.run.run, await tool.provider.close(tool.run.handle, tool.log), "");
    } catch (error) {
      log.warning(
        `Could not end the run on the pod of ${tool.run.profiles.join(", ")}, which ends with its reservation: ${error instanceof Error ? error.message : error}`,
      );
    }
  }
}

/**
 * Ends the run's access to the model, whatever happened, then reads what it spent and used, and
 * records it in the ledger, with what the providers now say each earlier run of the task spent.
 * Reports the task's total and each run's cost from the ledger, so apply can refresh the costs
 * that earlier runs read too soon.
 */
export async function closeKey(services: Services): Promise<void> {
  const { runtime, inference } = services;
  const handle = runtime.input("handle") || runtime.input("key-hash", { required: true });
  const choice = parseInferenceChoice(runtime.input("inference"));
  // The tools' pods' runs end whatever the agent's close does.
  let usage: RunUsage;
  try {
    usage = await inference().close(handle, runtime);
  } catch (error) {
    const tools = await closeTools(services, choice);
    try {
      const ledger = services.ledger("close-key", choicePool(choice, runtime.repository.owner));
      for (const { run: tool, usage: one } of tools) {
        ledger.close(tool.run, one, runtime.input("agent-job-result"));
      }
      await ledger.flush(runtime);
    } catch (ledgerError) {
      runtime.warning(
        `Could not record the tools' pods' runs in Codeman's ledger: ${ledgerError instanceof Error ? ledgerError.message : ledgerError}`,
      );
    }
    throw error;
  }
  const tools = await closeTools(services, choice);
  const toolsCost = tools.reduce((sum, { usage: one }) => sum + one.cost, 0);

  runtime.output("run-cost", (usage.cost + toolsCost).toFixed(4));
  runtime.info(
    tools.length > 0
      ? `This run spent ${usd(usage.cost + toolsCost)}: ${usd(usage.cost)} on its agent's model, and ${usd(toolsCost)} on its tools' pods.`
      : `This run spent ${usd(usage.cost)}.`,
  );
  if (usage.inputTokens !== undefined && usage.outputTokens !== undefined) {
    runtime.output("input-tokens", String(usage.inputTokens));
    runtime.output("output-tokens", String(usage.outputTokens));
    runtime.info(
      `This run used ${usage.inputTokens} input and ${usage.outputTokens} output tokens.`,
    );
  }
  if (usage.requests !== undefined) {
    runtime.output("requests", String(usage.requests));
    if (usage.maxInputTokens !== undefined) {
      runtime.output("max-input-tokens", String(usage.maxInputTokens));
    }
    if (usage.tokensPerSecond !== undefined) {
      runtime.output("tokens-per-second", usage.tokensPerSecond.toFixed(1));
    }
    runtime.info(
      `Requests: ${usage.requests}; largest prompt: ${usage.maxInputTokens ?? "unknown"} tokens; mean throughput: ${usage.tokensPerSecond?.toFixed(1) ?? "unknown"} tokens per second.`,
    );
  }
  if (usage.podTime) {
    const time = usage.podTime;
    runtime.output("pod-time", formatPodTime(time));
    runtime.info(
      `On its pod, this run spent US$ ${time.processing.toFixed(4)} on its requests' processing, US$ ${time.idle.toFixed(4)} on its task's part of the idle time and US$ ${time.start.toFixed(4)} on the pod's start. Its requests were processed for ${seconds(time.processingMs)} and waited ${seconds(time.waitingMs)} in the gateway's queue.`,
    );
  }
  if (usage.pod) runtime.output("pod", usage.pod);
  if (usage.podShared) runtime.output("pod-shared", "true");
  if (usage.keptPod) runtime.output("kept-pod", usage.keptPod);
  const kept = Object.fromEntries(
    tools.flatMap(({ run: tool, usage: one }) => (one.keptPod ? [[tool.run, one.keptPod]] : [])),
  );
  if (Object.keys(kept).length > 0) runtime.output("kept-tool-pods", JSON.stringify(kept));

  // Last: the run's access is ended and its usage reported whatever the ledger does.
  const ledger = services.ledger("close-key", choicePool(choice, runtime.repository.owner));
  const run = ledgerRun(runtime);
  ledger.close(run, usage, runtime.input("agent-job-result"));
  for (const { run: tool, usage: one } of tools) {
    ledger.close(tool.run, one, runtime.input("agent-job-result"));
  }
  await ledger.flush(runtime);
  const before = await ledger.taskRuns(run, runtime);
  // An OpenRouter run's close read the task's keys already.
  const costs =
    accountOf(choice.provider) === "openrouter"
      ? usage.taskCosts
      : await openRouterCosts(services, before);
  const priced = [usage, ...tools.map(({ usage: one }) => one)].flatMap((one) =>
    one.podCosts ? [one.podCosts] : [],
  );
  const podCosts: Record<string, number> | undefined =
    priced.length > 0 ? Object.assign({}, ...priced) : undefined;
  const runs = await ledger.refresh(before, { costs, pods: podCosts }, runtime);
  const total = taskTotal(runs);
  runtime.output("task-total", total.toFixed(4));
  runtime.output("task-costs", JSON.stringify(costsByWorkflowRun(runs)));
  runtime.info(`The task has spent ${usd(total)} in all.`);
}

/** A tool pod's run that `close-key` ended, and what it used. */
interface ClosedTool {
  run: ToolRun;
  usage: RunUsage;
}

/**
 * Ends each tool pod's run that `open-key` opened (`tool-runs`), keeping or leaving its pod as an
 * agent's run does. One that cannot be ended is left to its reservation, with a warning.
 */
async function closeTools(services: Services, choice: InferenceChoice): Promise<ClosedTool[]> {
  const { runtime } = services;
  const closed: ClosedTool[] = [];
  for (const run of parseToolRuns(runtime.input("tool-runs"))) {
    const tool = choice.tools?.[run.index];
    const log = tool ? toolLog(runtime, tool) : runtime;
    try {
      if (!tool) throw new Error(`The inference input has no tool pod ${run.index}.`);
      const usage = await services.toolInference(tool.pod).close(run.handle, log);
      log.info(`Its pod's run spent ${usd(usage.cost)}.`);
      closed.push({ run, usage });
    } catch (error) {
      log.warning(
        `Could not end the run on its pod, which counts its limit until its reservation expires: ${error instanceof Error ? error.message : error}`,
      );
    }
  }
  return closed;
}

/** `close-key`'s `pod-time` output: a pod run's parts in USD and its requests' times in ms. */
export function formatPodTime(time: PodTime): string {
  return JSON.stringify({
    processing: Number(time.processing.toFixed(6)),
    idle: Number(time.idle.toFixed(6)),
    start: Number(time.start.toFixed(6)),
    processingMs: Math.round(time.processingMs),
    waitingMs: Math.round(time.waitingMs),
  });
}

function seconds(ms: number): string {
  return `${Math.round(ms / 1000)} s`;
}

/**
 * What each run of the task spent on OpenRouter, from its keys, when the task has an OpenRouter
 * run that ended, whatever provider this run uses: a run that read its cost before OpenRouter
 * counted it, or that expired, gets it from any later run of the task. Undefined when it has none,
 * when the job has no OpenRouter management key, or when the keys cannot be read, which only
 * warns.
 */
async function openRouterCosts(
  services: Services,
  runs: readonly LedgerRun[],
): Promise<Record<string, number> | undefined> {
  const { runtime } = services;
  const now = new Date();
  const ran = runs.find((other) => other.account === "openrouter" && ended(other, now));
  if (!ran) return undefined;
  const accounts = services.accounts();
  const secret = accounts.missing("openrouter");
  if (secret) {
    runtime.info(
      `The task's OpenRouter runs keep the costs the ledger has: the job has no \`${secret}\` to read their keys.`,
    );
    return undefined;
  }
  return accounts.taskCosts(String(ran.task)).catch((error: unknown) => {
    runtime.warning(
      `Could not read what the task's OpenRouter runs spent: ${error instanceof Error ? error.message : error}`,
    );
    return undefined;
  });
}

/**
 * Ends the task's jobs: releases the task's keep lease on the pod that `closeKey` kept, unless
 * `apply` says the task goes on to another run now on a node that can use the pod (`next-keys`),
 * and hands the pod over to the pool's ready tasks that a batch on its key takes now, or
 * terminates it when no other task uses or keeps it; then, unless the task's leg goes on in this
 * run, ends this run's claim on the task, whatever the pod's release did, so the next run may
 * pick it. Says whether another run's `select` wanted the task meanwhile (`wanted`), and whether
 * it handed the pod over (`handed-over`), for the job that starts the next run, whose `select`
 * forms the takers' batch. A kept pod that this job does not reach terminates itself after its
 * idle limit; a claim, at its expiry.
 */
export async function release(services: Services): Promise<void> {
  const { runtime } = services;
  const task = positiveNumber(runtime, "task");
  // A node's leg goes on in this run when the task goes on and the node due next has not decided
  // yet (decision 4 of the plan to run several stages per run): the claim stays, and the pod stays
  // kept for it; the last node of the leg ends them.
  const stage = runtime.input("stage");
  const next = runtime.input("next");
  if (stage !== "" && runtime.input("continues") === "true") {
    const repository = repositoryName(runtime.repository);
    const finished = await finishNode(
      services.store(),
      { repository, number: task, workflowRun: runtime.run.id, stage },
      next || undefined,
    );
    if (finished.goesOn) {
      runtime.info(`#${task}'s leg goes on in this run, at its ${next} node; the claim stays.`);
      await goOn(services);
      return;
    }
  }
  // After `settle`, the task goes on at the node `select` predicted when its outcome lets it: the
  // claim's leg already names that node.
  if (runtime.input("expected") !== "" && runtime.input("continues") === "true") {
    runtime.info(
      `#${task} goes on in this run, at its ${runtime.input("expected")} node; the claim stays.`,
    );
    await goOn(services);
    return;
  }
  runtime.output("goes-on", "false");
  let failure: unknown;
  let handedOver = false;
  try {
    handedOver = await releaseKeptPod(services);
  } catch (error) {
    failure = error;
  }
  runtime.output("handed-over", String(handedOver));
  if (handedOver) {
    runtime.info("The next run starts now, and its select forms the batch that takes the pod.");
  }
  const ended = await endClaim(services.store(), {
    repository: repositoryName(runtime.repository),
    number: task,
    workflowRun: runtime.run.id,
  });
  const wanted = ended.status === "ended" && ended.claim.wanted;
  runtime.output("wanted", String(wanted));
  if (ended.status === "ended") runtime.info(`Ended this run's claim on #${task}.`);
  else if (ended.status === "other") {
    runtime.info(`#${task} is claimed by run ${ended.claim.workflowRun} now: left to it.`);
  } else runtime.info(`#${task} had no claim to end.`);
  if (wanted) {
    runtime.info(
      `Another run found new commands for #${task} while this run held it: the next run starts for them.`,
    );
  }
  if (failure !== undefined) throw failure;
}

/**
 * The task's leg goes on in this run: the claim stays, and so do the kept pods its next node can
 * use; the others are released. A hand-over starts the next run (`handed-over`), whose `select`
 * forms the takers' batch, while this run's leg goes on. A release that fails warns and does not
 * fail the job, which would skip the next node: the pod terminates itself once idle.
 */
async function goOn(services: Services): Promise<void> {
  const { runtime } = services;
  runtime.output("goes-on", "true");
  runtime.output("wanted", "false");
  let handedOver = false;
  try {
    handedOver = await releaseKeptPod(services);
  } catch (error) {
    runtime.warning(
      `Could not release a pod the next node cannot use, which terminates itself once idle: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  runtime.output("handed-over", String(handedOver));
  if (handedOver) {
    runtime.info("The next run starts now, and its select forms the batch that takes the pod.");
  }
}

/**
 * Whether a kept pod of settings key `key` stays for the task's next run: when the task goes on,
 * unless `apply` named the settings keys of the node due next (`next-keys`) and `key` is not among
 * them (decision 6 of the plan to stop pods nobody uses sooner). A pod whose key is unknown, as
 * from an older choice, stays.
 */
export function keptForNext(runtime: Services["runtime"], key: string | undefined): boolean {
  if (runtime.input("continues") !== "true") return false;
  const keys = nextKeys(runtime.input("next-keys"));
  return keys === undefined || key === undefined || keys.includes(key);
}

/** `next-keys`, as `apply` outputs it; undefined when empty or unreadable. */
function nextKeys(text: string): string[] | undefined {
  if (text.trim() === "") return undefined;
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value) && value.every((one) => typeof one === "string")
      ? value
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Releases the kept pod, and the kept pods of the run's tools, but for those the task's next run
 * can use (`keptForNext`); true when it handed one over to the pool's ready tasks.
 */
export async function releaseKeptPod(services: Services): Promise<boolean> {
  const { runtime } = services;
  const choice = parseInferenceChoice(runtime.input("inference"));
  const tools = await releaseToolPods(services, choice);
  return (await releaseAgentPod(services, choice)) || tools;
}

/** Releases the agent's kept pod; true when it handed the pod over to the pool's ready tasks. */
async function releaseAgentPod(services: Services, choice: InferenceChoice): Promise<boolean> {
  const { runtime } = services;
  if (!onPod(choice)) {
    runtime.info("No pod to release: the run had none.");
    return false;
  }
  if (runtime.input("kept-pod") === "") {
    runtime.info("No pod to release: close-key kept none.");
    return false;
  }
  if (keptForNext(runtime, choice.concurrency?.key)) {
    runtime.info("No pod to release: the task goes on to another run, which the pod is kept for.");
    return false;
  }
  if (runtime.input("continues") === "true") {
    runtime.info(
      "The task goes on to a node whose settings do not run on this pod: it is released for it.",
    );
  }
  const handle = runtime.input("handle", { required: true });
  return releaseOne(services, choice, handle, () => ledgerRun(runtime), runtime);
}

/** Releases a kept pod of a choice, on its run's handle; true when it handed the pod over. */
async function releaseOne(
  services: Services,
  choice: PodChoice & InferenceChoice,
  handle: string,
  /** Its run in the ledger, read once the pod is released. */
  run: () => string,
  log: Log,
): Promise<boolean> {
  const { runtime } = services;
  const account = gpuAccount(runtime, accountOf(choice.provider));
  const gpu = gpuProvider(accountOf(choice.provider), account);
  if (!gpu.pods) throw new Error(`${gpu.name} has no pods.`);
  const pool = choicePool(choice, runtime.repository.owner);
  const store = services.store();
  const registry = new PodRegistry(store, pool.id);
  const released = await releasePod(gpu.pods, registry, handle, log, {
    provider: gpu.name,
    gateway: { accountKey: account.key },
    takers: (pod) =>
      podTakers(store, registry, {
        pool,
        key: pod.key ?? choice.concurrency?.key,
        warmFirst: choice.warmPods !== "in-order",
      }),
  });
  const ledger = services.ledger("release-pod", pool);
  ledger.release(run(), released.pods);
  await ledger.flush(runtime);
  return released.handedOver !== undefined;
}

/**
 * Releases the tools' pods that `close-key` kept (`kept-tool-pods`), as the agent's: unless the
 * task's next run can use them (`keptForNext`). A pod that cannot be released terminates itself
 * once idle; a warning says so. True when one was handed over.
 */
async function releaseToolPods(services: Services, choice: InferenceChoice): Promise<boolean> {
  const { runtime } = services;
  const text = runtime.input("kept-tool-pods");
  if (text === "") return false;
  const kept = JSON.parse(text) as Record<string, string>;
  let handed = false;
  for (const run of parseToolRuns(runtime.input("tool-runs"))) {
    if (!kept[run.run]) continue;
    const tool = choice.tools?.[run.index];
    if (keptForNext(runtime, tool?.pod.concurrency?.key)) continue;
    const log = tool ? toolLog(runtime, tool) : runtime;
    try {
      if (!tool) throw new Error(`The inference input has no tool pod ${run.index}.`);
      handed = (await releaseOne(services, tool.pod, run.handle, () => run.run, log)) || handed;
    } catch (error) {
      log.warning(
        `Could not release its pod, which terminates itself once idle: ${error instanceof Error ? error.message : error}`,
      );
    }
  }
  return handed;
}

/**
 * The ready tasks of the pool that a batch on a pod's key takes now, read as `select` reads them:
 * the board, with the seats of the registry's live pods, this one included, and the organization's
 * `warm-pods` (decision 1 of the plan for keeping pods only for runs that will use them). None for
 * a pod of no key, from before keys.
 */
export async function podTakers(
  store: Store,
  registry: PodRegistry,
  input: { pool: Pool; key: string | undefined; warmFirst: boolean; now?: Date },
): Promise<PodTakers | undefined> {
  const { key } = input;
  if (key === undefined) return undefined;
  const now = input.now ?? new Date();
  const { seats, unavailable, warm } = keySeats(await registry.instances(), now, {
    warmFirst: input.warmFirst,
  });
  const batch = await takers(store, {
    pool: input.pool,
    key,
    now,
    seats,
    unavailable,
    ...(warm ? { warm } : {}),
  });
  if (!batch) return undefined;
  return {
    tasks: batch.tasks.map((task) => `${task.repository}#${task.number}`),
    profile: batch.profile,
  };
}
