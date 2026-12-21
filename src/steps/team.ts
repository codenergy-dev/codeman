import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { admitMembers, type NodeAdmission, nodeSkipLines, readSeats } from "../admission.ts";
import type { Offer } from "../batches.ts";
import { reservationMs } from "../budget.ts";
import { decideNode } from "../claims.ts";
import { leaseHolder } from "../inference/selfhosted.ts";
import { teamOf, whenHolds } from "../pipeline.ts";
import { roundMembers } from "../rounds.ts";
import { OverlayRuntime } from "../runtime/overlay.ts";
import { type Services, servicesFor } from "../services.ts";
import {
  MAX_JOB_MINUTES,
  resolveRun,
  type Settings,
  servedCounts,
  type ToolSettings,
} from "../settings.ts";
import { addPodTime, parsePodTime } from "../spend.ts";
import { MERGE_AGENT_STAGE, STAGE_NAME, type Stage } from "../stages.ts";
import { ledgerRunId, repositoryName } from "../store/layout.ts";
import { findStatus, type TaskContext } from "../tasks.ts";
import { positiveNumber, readTask, taskFile } from "./common.ts";
import { closeKey, formatPodTime, openKey, release, releaseKeptPod } from "./keys.ts";
import {
  type Entry,
  nodeContext,
  RUN_FIELDS,
  runFields,
  skip,
  stopLeg,
  withStageKinds,
} from "./start.ts";

/**
 * A team node's jobs (docs/tasks/teams.md), besides its agent and apply jobs: `team-start`
 * admits the merge agent and the members, each alone; `team-open-key` and `team-close-key` open
 * and close each agent's key with the single-agent steps; `team-release` ends the node. Each
 * agent's ledger run is its own, named by its member's stage, or by the team for the merge agent.
 */

/** An agent of a team in this run, as `team-start` admitted it. */
export interface TeamAgent {
  /** The member's stage, or `merge` for the merge agent. */
  stage: Stage;
  role: "member" | "merge";
  /** Its user on the runner: `codeman-member-<n>`, or `codeman-merge`. */
  user: string;
  settings: Settings;
  profile?: string | undefined;
  model: string;
  /** Its tools: the generator profiles that serve its stage. */
  tools?: ToolSettings[] | undefined;
  /** Its run's fields, as a single node's `start` gives them. */
  fields: Entry;
}

/** What `team-start` admitted, next to the team's context, for the team's other jobs. */
export interface TeamPlan {
  version: 1;
  team: string;
  /** The merge agent first, then the members admitted, in the team's order. */
  agents: TeamAgent[];
  /** Members that work in this round but found no seat now: a later run resumes them. */
  waiting: { stage: Stage; why: string }[];
}

/** Where a team's plan is, next to its context. */
export function teamFile(runtime: Services["runtime"], number: number): string {
  return join(dirname(taskFile(runtime, number)), `${number}.team.json`);
}

export function readTeamPlan(runtime: Services["runtime"], number: number): TeamPlan {
  const file = teamFile(runtime, number);
  if (!existsSync(file)) throw new Error(`#${number}'s team plan is missing.`);
  const plan = JSON.parse(readFileSync(file, "utf8")) as TeamPlan;
  if (plan.version !== 1 || !Array.isArray(plan.agents)) {
    throw new Error("The team plan has an unknown version.");
  }
  return plan;
}

/**
 * The team node's first job: as a single node's `start`, in a transaction on the task's claim,
 * it decides whether the team works in this run. The merge agent is admitted first, then each
 * member of the round, each alone with its own stage's offers; without a seat for the merge agent
 * or for any member, the leg stops as at a single node. Members without a seat wait for a later
 * run; the others work. Writes the team's context and plan for its other jobs.
 */
export async function teamStart(services: Services): Promise<void> {
  const { runtime } = services;
  const number = positiveNumber(runtime, "task");
  const team = runtime.input("team", { required: true });
  if (!STAGE_NAME.test(team)) throw new Error(`Input team must be a team's name, not ${team}.`);
  const read = readTask(runtime);
  if (!teamOf(read.flow, team)) throw new Error(`The pipeline has no team ${team}.`);
  const store = services.store();
  const repository = repositoryName(runtime.repository);
  const now = new Date();
  const line = `#${number}'s ${team} team`;

  if (!whenHolds(runtime.input("when"))) {
    await skip(services, read, number, team);
    return;
  }
  // The record as the nodes before it left it: which members work in this round.
  const repo = services.platform();
  const record = findStatus(await repo.listComments(number), repo.self())?.record;
  const round = roundMembers(read.flow, team, record, runtime.input("stages"));
  for (const { stage, why } of round.left) runtime.info(`${line}'s ${stage} member rests: ${why}.`);
  if (round.members.length === 0) {
    runtime.info(`${line} has no member to work in this run.`);
    await skip(services, read, number, team);
    return;
  }
  // Before the transaction: which profiles serve its agents depends on their models' kinds.
  const base = await withStageKinds(services, read, [MERGE_AGENT_STAGE, ...round.members]);

  const roles = [
    { stage: MERGE_AGENT_STAGE as Stage, role: "merge" as const },
    ...round.members.map((stage) => ({ stage, role: "member" as const })),
  ];
  let admitted: { stage: Stage; admission: NodeAdmission; offers: Offer[] }[] = [];
  const decision = await decideNode(
    store,
    {
      repository,
      number,
      workflowRun: runtime.run.id,
      stage: team,
      until: new Date(now.getTime() + reservationMs(MAX_JOB_MINUTES)),
    },
    async () => {
      admitted = await admitTeam(services, base, number, roles, now);
      const [merge, ...members] = admitted;
      // An agent that no settings serve at the team's count never gets a seat: the team does not
      // start, and the next run's select blocks the task (decision 4 of the plan for profiles by
      // team size).
      if (admitted.some((one) => one.offers.length === 0)) return false;
      return !!merge?.admission.admitted && members.some((one) => one.admission.admitted);
    },
  );
  runtime.output("works", String(decision.works));
  if (!decision.works) {
    const unserved = admitted.find((one) => one.offers.length === 0);
    if (unserved) {
      runtime.info(
        `${line}'s ${unserved.stage === MERGE_AGENT_STAGE ? "merge agent" : `${unserved.stage} member`} has no settings that serve it with ${roles.length} stages at once (\`stages\`, \`min-stages\`, \`max-stages\`); the next run blocks the task.`,
      );
    }
    const stopped =
      unserved ??
      admitted.find((one) => one.stage === MERGE_AGENT_STAGE && !one.admission.admitted) ??
      admitted.find((one) => !one.admission.admitted);
    if (stopped) {
      await stopLeg(
        services,
        base,
        number,
        team,
        { ...stopped.admission, offers: stopped.offers },
        now,
      );
      runtime.output("chain", "true");
      return;
    }
    runtime.info(`Idle: ${line} does not work in this run.`);
    return;
  }

  const context = await nodeContext(services, base, team, undefined);
  // The first node of the leg: the run's requests and problems are its own to handle.
  const first = base.leg?.[0] === team;
  const own: TaskContext = first
    ? {
        ...context,
        resume: base.resume,
        problems: base.problems,
        accept: base.accept,
        workflowRuns: base.workflowRuns,
        replan: base.replan,
        settled: base.settled,
      }
    : context;
  const admission = own.admission;
  if (!admission) throw new Error("The task's context lacks what a team admits itself with.");
  const layers = [admission.own, ...admission.inherited];
  const team_ = teamOf(base.flow, team);
  const agents: TeamAgent[] = [];
  const waiting: TeamPlan["waiting"] = [];
  const ledger = services.ledger("start", admission.pool);
  for (const { stage, admission: one } of admitted) {
    const role = stage === MERGE_AGENT_STAGE ? "merge" : "member";
    for (const text of nodeSkipLines(`#${number}`, stage, one.skipped)) runtime.info(text);
    if (!one.admitted) {
      waiting.push({ stage, why: "no seat serves it now" });
      runtime.info(`${line}'s ${stage} member waits for a later run: no seat serves it now.`);
      continue;
    }
    const resolved = resolveRun(
      layers,
      { stage, tasks: one.started.size, stageCount: roles.length },
      {
        profile: one.started.profile,
      },
    );
    if (!resolved.ok) throw new Error(resolved.error);
    const settings = resolved.value.settings;
    const agentContext: TaskContext = {
      ...own,
      stage,
      settings,
      profile: resolved.value.profile,
      tools: resolved.value.tools,
      model: settings.model,
    };
    const run = ledgerRunId(
      runtime.run.id,
      runtime.run.attempt,
      number,
      role === "merge" ? team : stage,
    );
    const index = (team_?.members.indexOf(stage) ?? 0) + 1;
    agents.push({
      stage,
      role,
      user: role === "merge" ? "codeman-merge" : `codeman-member-${index}`,
      settings,
      profile: resolved.value.profile,
      model: settings.model,
      tools: resolved.value.tools,
      fields: runFields(agentContext, run, one.started, roles.length),
    });
    ledger.pick(run, {
      action: "implement",
      stage,
      agent: true,
      model: settings.model,
      provider: settings.provider,
      profile: resolved.value.profile,
      key: one.started.key,
    });
    runtime.info(
      `${line}'s ${role === "merge" ? "merge agent" : `${stage} member`} is admitted${one.started.profile ? ` on profile \`${one.started.profile}\`` : ""}, with model ${settings.model}.`,
    );
  }
  await ledger.flush(runtime);

  const plan: TeamPlan = { version: 1, team, agents, waiting };
  mkdirSync(dirname(taskFile(runtime, number)), { recursive: true });
  writeFileSync(taskFile(runtime, number), JSON.stringify(own, null, 2));
  writeFileSync(teamFile(runtime, number), JSON.stringify(plan, null, 2));
  const [merge] = agents;
  // The team's own fields: the merge agent's, with the longest agent job of its agents.
  for (const name of RUN_FIELDS) runtime.output(name, merge?.fields[name] ?? "");
  runtime.output(
    "agent-job-minutes",
    String(Math.max(...agents.map((agent) => Number(agent.fields["agent-job-minutes"]) || 0))),
  );
  runtime.output(
    "agents",
    JSON.stringify(agents.map((agent) => ({ stage: agent.stage, ...agent.fields }))),
  );
}

/**
 * Admits the merge agent, then each member, each with its stage's offers, sharing the seats. Every
 * agent's offers are at the team's count: its agents in this run, the merge agent included
 * (decisions 1 and 3 of the plan for profiles by team size).
 */
async function admitTeam(
  services: Services,
  base: TaskContext,
  number: number,
  roles: readonly { stage: Stage }[],
  now: Date,
): Promise<{ stage: Stage; admission: NodeAdmission; offers: Offer[] }[]> {
  const admission = base.admission;
  if (!admission) throw new Error("The task's context lacks what a team admits itself with.");
  const agents = roles.map(({ stage }) => {
    const served = servedCounts([admission.own, ...admission.inherited], stage, roles.length);
    if (!served.ok) throw new Error(served.error);
    return { stage, offers: served.value as Offer[] };
  });
  const seats = await readSeats(services.store(), services.ledger("start", admission.pool), {
    pool: admission.pool,
    offers: agents.flatMap((agent) => agent.offers),
    warmPods: admission.warmPods,
    now,
    log: services.runtime,
    // The pods where the task holds a seat, which its agents join without another.
    holder: leaseHolder(services.runtime.repository, String(number)),
  });
  const admitted = admitMembers(number, agents, seats);
  return admitted.map((one, index) => ({ ...one, offers: agents[index]?.offers ?? [] }));
}

/** An agent's fields, as `team-start`'s `agents` output gives them. */
type AgentFields = { stage: Stage } & Entry;

function readAgents(services: Services): AgentFields[] {
  const text = services.runtime.input("agents");
  if (text === "") return [];
  const agents = JSON.parse(text) as unknown;
  if (!Array.isArray(agents)) throw new Error("Input agents must be a JSON array.");
  return agents.filter(
    (agent): agent is AgentFields =>
      typeof agent === "object" && agent !== null && STAGE_NAME.test(String(agent.stage)),
  );
}

/** Each agent's outputs of a step, by its stage, from a JSON input. */
function readByAgent(services: Services, name: string): Record<string, Record<string, string>> {
  const text = services.runtime.input(name);
  if (text === "") return {};
  const value = JSON.parse(text) as unknown;
  return typeof value === "object" && value !== null
    ? (value as Record<string, Record<string, string>>)
    : {};
}

/**
 * Opens each agent's key, the merge agent first, with `open-key`'s step: each limit is the
 * agent's part of what remains of the task's budget (`budget-share`). Without the merge agent's
 * key, no other opens. Outputs each agent's outputs by stage (`keys`), and `status`: `opened`
 * when the merge agent and a member have keys, else the merge agent's, or the first member's.
 */
export async function teamOpenKey(services: Services): Promise<void> {
  const { runtime } = services;
  const agents = readAgents(services);
  const keys: Record<string, Record<string, string>> = {};
  for (const [index, agent] of agents.entries()) {
    const overlay = new OverlayRuntime(
      runtime,
      { ...agent, "budget-share": String(agents.length - index), "team-agent": agent.stage },
      agent.stage,
    );
    try {
      await openKey(servicesFor(services, overlay));
    } catch (error) {
      runtime.warning(
        `[${agent.stage}] Could not open a key: ${error instanceof Error ? error.message : String(error)}`,
      );
      overlay.outputs.set("status", "failed");
    }
    keys[agent.stage] = Object.fromEntries(overlay.outputs);
    if (index === 0 && overlay.outputs.get("status") !== "opened") break;
  }
  const [merge, ...members] = agents.map((agent) => keys[agent.stage] ?? {});
  const opened = members.filter((one) => one.status === "opened");
  const status =
    merge?.status !== "opened"
      ? (merge?.status ?? "failed")
      : opened.length > 0
        ? "opened"
        : (members[0]?.status ?? "failed");
  runtime.output("keys", JSON.stringify(keys));
  runtime.output("status", status);
  // The single-agent outputs apply reads, the merge agent's or the refusal's.
  const first =
    status === "opened" ? merge : (members.find((one) => one.status === status) ?? merge);
  for (const name of ["reason", "task-spent", "month-spent", "organization-month-spent"]) {
    const value = first?.[name];
    if (value !== undefined) runtime.output(name, value);
  }
  const limits = Object.values(keys).flatMap((one) =>
    one["key-limit"] ? [Number(one["key-limit"])] : [],
  );
  if (limits.length > 0) {
    runtime.output("key-limit", limits.reduce((sum, limit) => sum + limit, 0).toFixed(2));
  }
}

/**
 * Closes each agent's key that opened, with `close-key`'s step, and gives on the sums `apply`
 * reads as a single run's: the team's cost, tokens and requests; the task's total from the last
 * close. Each agent's outputs by stage are `closed`.
 */
export async function teamCloseKey(services: Services): Promise<void> {
  const { runtime } = services;
  const agents = readAgents(services);
  const keys = readByAgent(services, "keys");
  const usage = readByAgent(services, "gateway-usage");
  const closed: Record<string, Record<string, string>> = {};
  let failure: unknown;
  for (const agent of agents) {
    const key = keys[agent.stage];
    if (!key?.handle && !key?.["key-hash"]) continue;
    const overlay = new OverlayRuntime(
      runtime,
      {
        ...agent,
        handle: key.handle ?? "",
        "key-hash": key["key-hash"] ?? "",
        "tool-runs": key["tool-runs"] ?? "",
        "gateway-usage": typeof usage[agent.stage] === "string" ? String(usage[agent.stage]) : "",
      },
      agent.stage,
    );
    try {
      await closeKey(servicesFor(services, overlay));
    } catch (error) {
      failure ??= error;
      runtime.warning(
        `[${agent.stage}] Could not close its key: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    closed[agent.stage] = Object.fromEntries(overlay.outputs);
  }
  runtime.output("closed", JSON.stringify(closed));
  const all = Object.values(closed);
  const sum = (name: string, digits = 0) => {
    const values = all.flatMap((one) => (one[name] !== undefined ? [Number(one[name])] : []));
    if (values.length > 0) {
      runtime.output(name, values.reduce((total, value) => total + value, 0).toFixed(digits));
    }
  };
  sum("run-cost", 4);
  sum("input-tokens");
  sum("output-tokens");
  sum("requests");
  // A pod's figures, summed over the agents whose gateway reported them.
  const times = all.flatMap((one) => parsePodTime(one["pod-time"] ?? "") ?? []);
  if (times.length > 0) runtime.output("pod-time", formatPodTime(times.reduce(addPodTime)));
  const most = all.flatMap((one) =>
    one["max-input-tokens"] ? [Number(one["max-input-tokens"])] : [],
  );
  if (most.length > 0) runtime.output("max-input-tokens", String(Math.max(...most)));
  const last = all.at(-1);
  for (const name of ["task-costs", "task-total", "pod", "pod-shared"]) {
    const value = last?.[name] ?? all.find((one) => one[name] !== undefined)?.[name];
    if (value !== undefined) runtime.output(name, value);
  }
  if (failure !== undefined) throw failure;
}

/**
 * Ends the team node, as a single node's `release-pod` ends one: each member's kept pod is
 * released when the task does not go on, then the merge agent's, with the node's finish and the
 * claim's end.
 */
export async function teamRelease(services: Services): Promise<void> {
  const { runtime } = services;
  const agents = readAgents(services);
  const closed = readByAgent(services, "closed");
  const keys = readByAgent(services, "keys");
  const inputs = (agent: AgentFields | undefined): Record<string, string> =>
    agent
      ? {
          ...agent,
          handle: keys[agent.stage]?.handle ?? "",
          "kept-pod": closed[agent.stage]?.["kept-pod"] ?? "",
          "tool-runs": keys[agent.stage]?.["tool-runs"] ?? "",
          "kept-tool-pods": closed[agent.stage]?.["kept-tool-pods"] ?? "",
        }
      : {
          handle: "",
          "kept-pod": "",
          "tool-runs": "",
          "kept-tool-pods": "",
          inference: "",
          "ledger-run": "",
        };
  const [merge, ...members] = agents;
  // Each member's kept pods, but for those the task's next run can use (`keptForNext`).
  let handedOver = false;
  for (const member of members) {
    const kept = closed[member.stage];
    if (!kept?.["kept-pod"] && !kept?.["kept-tool-pods"]) continue;
    try {
      handedOver =
        (await releaseKeptPod(
          servicesFor(services, new OverlayRuntime(runtime, inputs(member), member.stage)),
        )) || handedOver;
    } catch (error) {
      runtime.warning(
        `[${member.stage}] Could not release its pod, which terminates itself once idle: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  const overlay = new OverlayRuntime(
    runtime,
    { ...inputs(merge), stage: runtime.input("team", { required: true }) },
    "team",
  );
  await release(servicesFor(services, overlay));
  for (const [name, value] of overlay.outputs) {
    // A member's pod handed over starts the next run too, whose select forms the takers' batch.
    runtime.output(name, name === "handed-over" && handedOver ? "true" : value);
  }
}
