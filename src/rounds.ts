import { type Flow, isRouted, teamOf } from "./pipeline.ts";
import { routeOf, type TaskRecord } from "./record.ts";
import { type SettingsLayer, servedCounts } from "./settings.ts";
import { MERGE_AGENT_STAGE, type Stage } from "./stages.ts";

/**
 * A team's round (docs/tasks/teams.md): the members that work in a run, and whether settings serve
 * each of its agents at the team's count. `team-start` and `select` both read it, so a task that
 * no settings serve is blocked where it waits (decision 4 of the plan for profiles by team size).
 */

/** The members of a team that work in this round, and why the others do not. */
export function roundMembers(
  flow: Pick<Flow, "stages" | "teams">,
  team: string,
  record: TaskRecord | undefined,
  stages: string,
): { members: Stage[]; left: { stage: Stage; why: string }[] } {
  const node = teamOf(flow, team);
  if (!node) throw new Error(`${team} is not a team of the pipeline.`);
  const left: { stage: Stage; why: string }[] = [];
  const asked = stages.split(/\s+/).filter((stage) => stage !== "");
  // A dynamic team works on the stages its `stages` gives, of those it may run; on the route's
  // choice alone when the route did not work in this run, and its `stages` is empty.
  const candidates =
    node.dynamic && asked.length > 0
      ? node.members.filter((stage) => asked.includes(stage))
      : node.members;
  const route = routeOf(record);
  const chosen = route ? new Set(route.stages.map((one) => one.stage)) : undefined;
  const round = record?.nodes?.[team]?.members ?? {};
  const members = candidates.filter((stage) => {
    if (chosen && isRouted(flow, stage) && !chosen.has(stage)) {
      left.push({ stage, why: "the route did not choose it" });
      return false;
    }
    const status = round[stage];
    if (status === "done" || status === "skipped") {
      left.push({ stage, why: `it ended ${status} in the team's current round` });
      return false;
    }
    return true;
  });
  return { members, left };
}

/** A team's agent that no settings serve at the team's count, and that count. */
export interface UnservedAgent {
  team: string;
  /** The member's stage, or `merge` for the merge agent. */
  stage: Stage;
  /** The stages the team runs at once: its members in the round and its merge agent. */
  count: number;
}

/**
 * The first of a team's agents in this round, the merge agent first, that no profile and no
 * top-level model serve at the team's count; undefined when each has settings, or when no member
 * works in the round.
 */
export function unservedAgent(
  layers: readonly SettingsLayer[],
  flow: Pick<Flow, "stages" | "teams">,
  team: string,
  record: TaskRecord | undefined,
): UnservedAgent | undefined {
  const { members } = roundMembers(flow, team, record, "");
  if (members.length === 0) return undefined;
  const count = members.length + 1;
  for (const stage of [MERGE_AGENT_STAGE as Stage, ...members]) {
    const served = servedCounts(layers, stage, count);
    if (!served.ok) throw new Error(served.error);
    if (served.value.length === 0) return { team, stage, count };
  }
  return undefined;
}
