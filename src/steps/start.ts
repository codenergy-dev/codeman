import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { admitNode, type NodeAdmission, nodeSkipLines, readSeats } from "../admission.ts";
import type { Offer } from "../batches.ts";
import { BOARD_TTL_MS, boardEntry, type Started } from "../board.ts";
import { reservationMs } from "../budget.ts";
import { decideNode, endClaim, skipNode } from "../claims.ts";
import { inferenceChoice } from "../inference/index.ts";
import { Kinds } from "../inference/kinds.ts";
import { sourceText } from "../instructions.ts";
import { type Flow, leg as legFrom, whenHolds } from "../pipeline.ts";
import type { TaskRecord } from "../record.ts";
import type { Services } from "../services.ts";
import {
  agentJobMinutes,
  MAX_JOB_MINUTES,
  mostTasks,
  resolveRun,
  servedCounts,
} from "../settings.ts";
import { customStates, isWorkStage, STAGE_NAME, type Stage, stageState } from "../stages.ts";
import { stateOf } from "../state.ts";
import { LAYOUT, ledgerRunId, repositoryName } from "../store/layout.ts";
import { findStatus, runHistory, type TaskContext } from "../tasks.ts";
import { positiveNumber, readTask, taskFile } from "./common.ts";
import { resumePoint } from "./select.ts";

/**
 * A node's first job (docs/tasks/pipeline.md, several stages per run): decides, in a transaction
 * on the task's claim, whether the node works in this run. The first node of a leg was admitted by
 * `select`; a later one is admitted here, on demand, with the rules `select` forms batches by
 * (decision 1 of the plan to run several stages per run). When its admission finds no seat, the
 * leg stops: the task goes back to the board, the claim ends, and the next run resumes it here.
 * A node that works gets its context, `select`'s or rebuilt from the issue and the branch as the
 * nodes before it left them, and its run's fields, for the node's other jobs. No LLM.
 */
export async function start(services: Services): Promise<void> {
  const { runtime } = services;
  const number = positiveNumber(runtime, "task");
  const stage = runtime.input("stage", { required: true });
  if (!STAGE_NAME.test(stage)) throw new Error(`Input stage must be a stage's name, not ${stage}.`);
  const entry = parseEntry(runtime.input("task-entry"));
  const read = readTask(runtime);
  const store = services.store();
  const repository = repositoryName(runtime.repository);
  const now = new Date();
  const line = `#${number}'s ${stage} node`;

  if (!whenHolds(runtime.input("when"))) {
    await skip(services, read, number, stage);
    return;
  }
  // Before the transaction: which profiles serve the node depends on their models' kinds.
  const base = await withStageKinds(services, read, [stage]);

  let admission: (NodeAdmission & { offers: Offer[] }) | undefined;
  const decision = await decideNode(
    store,
    {
      repository,
      number,
      workflowRun: runtime.run.id,
      stage,
      // The longest a node's run may last: its settings are resolved once it is admitted.
      until: new Date(now.getTime() + reservationMs(MAX_JOB_MINUTES)),
    },
    async () => {
      admission = await admit(services, base, number, stage, now);
      return admission.admitted;
    },
  );
  runtime.output("works", String(decision.works));
  if (!decision.works) {
    if (admission && !admission.admitted) {
      await stopLeg(services, base, number, stage, admission, now);
      runtime.output("chain", "true");
      return;
    }
    const why = {
      "no-claim": "the task has no claim: its leg ended",
      "other-run": "another run claims the task",
      "not-due": `the node due next is ${decision.claim?.leg?.next ?? "none"}`,
      decided: "it decided already in this run",
    }[decision.why];
    runtime.info(`Idle: ${line} does not work in this run, since ${why}.`);
    return;
  }

  // The first node after `select` keeps its context; a later one, or the first after `settle`,
  // reads the task as the nodes before it left it.
  let context = base;
  let fields = entry;
  if (!decision.first || decision.settle) {
    const started = admission?.admitted ? admission.started : undefined;
    for (const text of nodeSkipLines(`#${number}`, stage, admission?.skipped ?? [])) {
      runtime.info(text);
    }
    context = await nodeContext(services, base, stage, started);
    const run = ledgerRunId(runtime.run.id, runtime.run.attempt, number, stage);
    fields = { ...entry, ...runFields(context, run, started) };
    const ledger = services.ledger("start", context.admission?.pool);
    ledger.pick(run, {
      action: context.action,
      stage,
      agent: true,
      model: context.model,
      provider: context.settings.provider,
      profile: context.profile,
      key: started?.key,
    });
    await ledger.flush(runtime);
    runtime.info(
      `${line} is admitted${started?.profile ? ` on profile \`${started.profile}\`` : ""}, with model ${context.model}.`,
    );
  } else {
    runtime.info(`${line} works in this run, as select admitted it.`);
  }
  const instructions = context.flow.stages?.[stage]?.source;
  if (instructions) runtime.info(`${line}'s instructions: ${sourceText(instructions)}.`);
  mkdirSync(dirname(taskFile(runtime, number)), { recursive: true });
  writeFileSync(taskFile(runtime, number), JSON.stringify(context, null, 2));
  for (const name of RUN_FIELDS) runtime.output(name, fields[name] ?? "");
}

/**
 * `base`, with the kinds filled in of the profiles that may serve `stages` (`Kinds`), which its
 * admission and its settings depend on; its node's other jobs then read them from its context.
 * Throws, naming the profile, when a kind cannot be inferred.
 */
export async function withStageKinds(
  services: Services,
  base: TaskContext,
  stages: readonly Stage[],
): Promise<TaskContext> {
  const admission = base.admission;
  if (!admission) return base;
  const kinds = new Kinds(services.kindSources());
  const filled = await kinds.fill([admission.own, ...admission.inherited], stages);
  if (!filled.ok) throw new Error(filled.error);
  const [own = {}, ...inherited] = filled.value;
  return { ...base, admission: { ...admission, own, inherited } };
}

/** The task's fields that a node's jobs read from its `start`, as `select` outputs them. */
export const RUN_FIELDS = [
  "base-sha",
  "task-budget",
  "monthly-budget",
  "organization-monthly-budget",
  "inference",
  "agent-job-minutes",
  "ledger-run",
] as const;

export type Entry = Partial<Record<(typeof RUN_FIELDS)[number], string>>;

export function parseEntry(text: string): Entry {
  if (text === "") return {};
  const value = JSON.parse(text) as Record<string, unknown>;
  return Object.fromEntries(
    RUN_FIELDS.flatMap((name) => (typeof value[name] === "string" ? [[name, value[name]]] : [])),
  );
}

/**
 * The run's fields of a node admitted here, as `select`'s `taskOutputs` gives them; `stageCount`
 * is how many stages the node runs at once, a team's agents.
 */
export function runFields(
  context: TaskContext,
  run: string,
  started: Started | undefined,
  stageCount = 1,
): Entry {
  const admission = context.admission;
  const layers = admission ? [admission.own, ...admission.inherited] : [];
  const resolved = admission
    ? resolveRun(
        layers,
        {
          stage: context.stage ?? (context.action as Stage),
          tasks: started?.size ?? 1,
          stageCount,
        },
        {
          profile: started?.profile,
        },
      )
    : undefined;
  const choice = inferenceChoice(context.settings, context.record, {
    profile: context.profile,
    accounts: resolved?.ok ? resolved.value.accounts : [],
    parallel: admission ? mostTasks(layers, context.profile) : undefined,
    pool: admission?.pool,
    key: started?.key,
    warmPods: admission?.warmPods,
    generators: resolved?.ok ? resolved.value.generators : undefined,
    // Only a routed stage's agent gets tools (`agentJob`): their pods open with its run.
    ...(context.action === "implement" ? { tools: context.tools, stage: context.stage } : {}),
  });
  return {
    "base-sha": context.baseSha,
    "task-budget": String(context.settings["task-budget"]),
    "monthly-budget": String(context.settings["monthly-budget"]),
    "organization-monthly-budget": String(context.settings["organization-monthly-budget"] ?? ""),
    inference: JSON.stringify(choice),
    "agent-job-minutes": String(agentJobMinutes(context.settings)),
    "ledger-run": run,
  };
}

/** The node's admission: its stage's offers, from the task's settings, and their seats. */
async function admit(
  services: Services,
  base: TaskContext,
  number: number,
  stage: Stage,
  now: Date,
): Promise<NodeAdmission & { offers: Offer[] }> {
  const admission = base.admission;
  if (!admission) throw new Error("The task's context lacks what a node admits itself with.");
  const served = servedCounts([admission.own, ...admission.inherited], stage);
  if (!served.ok) throw new Error(served.error);
  // A task arriving alone: every count that serves it, as select's offers.
  const offers: Offer[] = served.value;
  const seats = await readSeats(services.store(), services.ledger("start", admission.pool), {
    pool: admission.pool,
    offers,
    warmPods: admission.warmPods,
    now,
    log: services.runtime,
  });
  return { ...admitNode(number, offers, seats), offers };
}

/**
 * The leg stops at a node that no seat admits (decision 1 of the plan to run several stages per
 * run): says why, puts the task back on the pool's board when a pod could serve it, so batches
 * may take it, and ends the claim. The next run, which `start`'s job starts, resumes it here.
 */
export async function stopLeg(
  services: Services,
  base: TaskContext,
  number: number,
  stage: Stage,
  admission: NodeAdmission & { offers: Offer[] },
  now: Date,
): Promise<void> {
  const { runtime } = services;
  const store = services.store();
  const repository = repositoryName(runtime.repository);
  for (const text of nodeSkipLines(`#${number}`, stage, admission.skipped)) runtime.info(text);
  runtime.info(
    `#${number}'s leg stops before its ${stage} node, which no seat admits now; the next run resumes it there.`,
  );
  const pool = base.admission?.pool;
  const pods = admission.offers.filter((offer) => offer.pod);
  if (pool && pods.length > 0) {
    const path = LAYOUT.boardEntry(pool.id, repository);
    await store.transaction(async (tx) => {
      const document = await tx.get(path);
      const entry = document ? boardEntry(document) : undefined;
      const tasks = (entry?.tasks ?? []).filter((task) => task.number !== number);
      tx.write({
        op: "set",
        path,
        fields: {
          repository,
          updatedAt: now,
          expiresAt: new Date(now.getTime() + BOARD_TTL_MS),
          tasks: [
            ...tasks.map((task) => ({
              number: task.number,
              stage: task.stage,
              ...(task.updatedAt ? { updatedAt: task.updatedAt } : {}),
              since: task.since,
              offers: JSON.stringify(task.offers),
            })),
            { number, stage, since: now, offers: JSON.stringify(pods) },
          ],
        },
      });
    });
  }
  const ended = await endClaim(store, { repository, number, workflowRun: runtime.run.id });
  if (ended.status === "ended") runtime.info(`Ended this run's claim on #${number}.`);
}

/**
 * A later node's context: `select`'s, with what the nodes before it changed read again from the
 * platform: the record, the state, the branch's head and the history; its stage, leg and route
 * from the record; its settings for the seat it was admitted to. The requests and reviews are
 * those `select` read: the run's.
 */
export async function nodeContext(
  services: Services,
  base: TaskContext,
  stage: Stage,
  started: Started | undefined,
): Promise<TaskContext> {
  const repo = services.platform();
  const bot = repo.self();
  const comments = await repo.listComments(base.number);
  const status = findStatus(comments, bot);
  const record = status?.record;
  if (!record) throw new Error(`#${base.number} has no record to go on with.`);
  const labels = await repo.currentLabels(base.number);
  const custom = customStates(base.flow);
  const state = stateOf(labels, custom);
  const resume = resumePoint(base.flow, "implement", labels, record, []);
  const leg = legAt(base.flow, resume, stage);
  const head = await repo.branchSha(record.branch);
  const admission = base.admission;
  let settings = base.settings;
  let profile = base.profile;
  let tools = base.tools;
  if (admission && started) {
    const resolved = resolveRun(
      [admission.own, ...admission.inherited],
      { stage, tasks: started.size },
      {
        profile: started.profile,
      },
    );
    if (!resolved.ok) throw new Error(resolved.error);
    settings = resolved.value.settings;
    profile = resolved.value.profile;
    tools = resolved.value.tools;
  }
  // The state label of the node, which `settle` may have left on another.
  if (!state.ok || state.state !== stageState(stage, base.flow)) {
    await repo.setState(base.number, labels, stageState(stage, base.flow), custom);
  }
  return {
    ...base,
    action: stage === "plan" ? "plan" : stage === "route" ? "route" : "implement",
    stage: isWorkStage(stage) ? stage : undefined,
    leg,
    trigger: resume?.node === stage ? resume.trigger : undefined,
    route:
      stage === "route"
        ? (resume?.route ?? { trigger: "decisions", fallback: "design" })
        : undefined,
    record,
    // Where it was before this node: a node refused its key goes back there (`apply`).
    fromState: state.ok ? state.state : stageState(stage, base.flow),
    branch: record.branch,
    planPath: record.planPath,
    branchExists: head !== undefined,
    baseSha: head ?? base.baseSha,
    statusCommentId: status?.id ?? base.statusCommentId,
    history: runHistory(comments, bot),
    // Counted, reported and handled by the run's first node.
    resume: false,
    problems: [],
    accept: undefined,
    workflowRuns: undefined,
    replan: [],
    settled: [],
    settings,
    profile,
    tools,
    model: settings.model,
  };
}

/**
 * The leg from a node: the record's, from that node, when the record's leg passes through it, as
 * when a node before it was skipped by its `when`; else the graph's.
 */
function legAt(
  flow: Flow,
  resume: { node: Stage; leg: Stage[] } | undefined,
  stage: Stage,
): Stage[] {
  if (resume?.node === stage) return resume.leg;
  const at = resume?.leg.indexOf(stage) ?? -1;
  return at >= 0 && resume ? resume.leg.slice(at) : legFrom(flow, stage);
}

/**
 * A node whose `when` is false (docs/tasks/checks-and-hooks.md): it is idle in this run. When it is
 * the node due next, it is skipped, and the node after it in its leg becomes due; when none is,
 * the leg ends here: the claim ends, and the next run starts only when another run wanted the
 * task. The record is not changed: the next node's `apply` moves it on.
 */
export async function skip(
  services: Services,
  base: TaskContext,
  number: number,
  stage: Stage,
): Promise<void> {
  const { runtime } = services;
  const repository = repositoryName(runtime.repository);
  const line = `#${number}'s ${stage} node`;
  runtime.output("works", "false");
  const decision = await skipNode(
    services.store(),
    { repository, number, workflowRun: runtime.run.id, stage },
    async () => {
      // The first node's leg is select's; a later node's, the record's.
      if (base.leg?.[0] === stage) return base.leg[1];
      const leg = legAt(base.flow, await recordedResume(services, base), stage);
      return leg[1];
    },
  );
  if (!decision.skipped) {
    runtime.info(`Idle: ${line} does not work in this run, and its \`when\` is false.`);
    return;
  }
  if (decision.next !== undefined) {
    runtime.info(
      `${line} is skipped: its \`when\` is false. Its ${decision.next} node is due next.`,
    );
    return;
  }
  runtime.info(
    `${line} is skipped: its \`when\` is false, and no node of its leg is due after it. The leg ends here.`,
  );
  const ended = await endClaim(services.store(), {
    repository,
    number,
    workflowRun: runtime.run.id,
  });
  if (ended.status === "ended") {
    runtime.info(`Ended this run's claim on #${number}.`);
    if (ended.claim.wanted) {
      runtime.info(`Another run found new commands for #${number}: the next run starts for them.`);
      runtime.output("chain", "true");
    }
  }
}

/** Where the task's record resumes it, read from the platform as the nodes before left it. */
async function recordedResume(
  services: Services,
  base: TaskContext,
): Promise<{ node: Stage; leg: Stage[] } | undefined> {
  const repo = services.platform();
  const comments = await repo.listComments(base.number);
  const record: TaskRecord | undefined = findStatus(comments, repo.self())?.record;
  if (!record) return undefined;
  const labels = await repo.currentLabels(base.number);
  return resumePoint(base.flow, "implement", labels, record, []);
}
