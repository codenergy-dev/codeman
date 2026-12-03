import type { State } from "./state.ts";

/**
 * The stages a route chooses among, in order: web, design, code, test and review, which always
 * runs last. Each runs its own agent, one run at a time.
 */
export const ROUTED_STAGES = ["web", "design", "code", "test", "review"] as const;
export type RoutedStage = (typeof ROUTED_STAGES)[number];

/** Every stage: each agent run is one. Planning and routing come before the routed stages. */
export const STAGES = ["plan", "route", ...ROUTED_STAGES] as const;
export type Stage = (typeof STAGES)[number];

/** The state label of a task while a routed stage works on it. */
export const ROUTED_STAGE_STATE: Readonly<Record<RoutedStage, State>> = {
  web: "researching",
  design: "designing",
  code: "coding",
  test: "testing",
  review: "reviewing",
};

/**
 * The routed stage a state belongs to. `in-progress` is the single implementation stage from
 * before the routed stages existed.
 */
export function routedStageOfState(state: State | "new"): RoutedStage | undefined {
  if (state === "in-progress") return "code";
  return ROUTED_STAGES.find((stage) => ROUTED_STAGE_STATE[stage] === state);
}

export function isStage(value: unknown): value is Stage {
  return typeof value === "string" && (STAGES as readonly string[]).includes(value);
}

export function isRoutedStage(value: unknown): value is RoutedStage {
  return typeof value === "string" && (ROUTED_STAGES as readonly string[]).includes(value);
}

/** The state label of a task while a stage works on it. */
export function stageState(stage: Stage): State {
  if (stage === "plan") return "planning";
  if (stage === "route") return "routing";
  return ROUTED_STAGE_STATE[stage];
}
