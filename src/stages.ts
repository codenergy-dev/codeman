import type { GeneratorKind } from "./kinds.ts";
import type { State } from "./state.ts";

/**
 * Codeman's built-in stages, whose instructions it publishes in `stages/<name>.md`. A repository's
 * pipeline may add stages of its own, with a name of `STAGE_NAME` (docs/tasks/stage-instructions.md).
 */

/**
 * The built-in stages a route chooses among, in order: web, design, code, test and review, which
 * always runs last. Each runs its own agent, one run at a time.
 */
export const ROUTED_STAGES = ["web", "design", "code", "test", "review"] as const;
export type RoutedStage = (typeof ROUTED_STAGES)[number];

/** Every built-in stage: each agent run is one. Planning and routing come before the routed ones. */
export const STAGES = ["plan", "route", ...ROUTED_STAGES] as const;
export type BuiltInStage = (typeof STAGES)[number];

/**
 * The stages Codeman publishes besides those of the default pipeline: a pipeline places them, and
 * Codeman reads their instructions from `stages/<name>.md` when the repository has none of its own.
 * They are custom stages otherwise: their labels are their own, and only `ROUTED_PACKAGED_STAGES`
 * are routed.
 */
export const PACKAGED_STAGES = [
  "resolve-conflicts",
  "merge",
  "docs",
  "preview",
  "image",
  "video",
  "audio",
  "model-3d",
  "assets",
] as const;
export type PackagedStage = (typeof PACKAGED_STAGES)[number];

/**
 * The packaged stages a route chooses among, as the routed built-ins, when a pipeline places them
 * after the route, or when a dynamic team may run them (decision 3 of the plan for media stages in
 * teams). Their contracts say `routed: true`, which a repository's file cannot change.
 */
export const ROUTED_PACKAGED_STAGES = [
  "image",
  "video",
  "audio",
  "model-3d",
  "assets",
] as const satisfies readonly PackagedStage[];

/** Whether a packaged stage is routed. */
export function isRoutedPackagedStage(value: unknown): boolean {
  return typeof value === "string" && (ROUTED_PACKAGED_STAGES as readonly string[]).includes(value);
}

/**
 * The stages a dynamic team may run, in the order the route lists them: every routed built-in
 * but review, and every routed packaged stage. Its members are those without a node of their own
 * (docs/tasks/teams.md).
 */
export const DYNAMIC_TEAM_STAGES: readonly Stage[] = [
  "web",
  "design",
  ...ROUTED_PACKAGED_STAGES,
  "code",
  "test",
];

/**
 * The media stages, which make files with the generators' tools, and the kinds of tool each uses:
 * without one of them, its agent runs all the same, with a warning, and makes its files by other
 * means (docs/tasks/media-stages.md).
 */
export const MEDIA_STAGES = {
  image: ["image"],
  video: ["video"],
  audio: ["speech", "music"],
  "model-3d": ["3d"],
} as const satisfies Partial<Record<PackagedStage, readonly GeneratorKind[]>>;
export type MediaStage = keyof typeof MEDIA_STAGES;

/** Whether a stage is one of the media stages. */
export function isMediaStage(stage: unknown): stage is MediaStage {
  return typeof stage === "string" && Object.hasOwn(MEDIA_STAGES, stage);
}

/** The stage whose agent resolves the default branch's merge into the task branch. */
export const MERGE_STAGE: PackagedStage = "resolve-conflicts";

/** The stage of a team's merge agent, which integrates its members' commits (docs/tasks/teams.md). */
export const MERGE_AGENT_STAGE: PackagedStage = "merge";

/**
 * The stage that checks and fixes the documentation in the task's reach, before review
 * (docs/tasks/docs-stage.md).
 */
export const DOCS_STAGE: PackagedStage = "docs";

/**
 * The stage that presents the finished work after review, in its task's folder of `docs/preview/`
 * (docs/tasks/preview.md).
 */
export const PREVIEW_STAGE: PackagedStage = "preview";

/**
 * The generalist media stage: it makes every kind of media, with the generators' tools of every
 * kind that profiles serve it, or by other means (docs/tasks/media-stages.md).
 */
export const ASSETS_STAGE: PackagedStage = "assets";

/** Whether a name is one of the stages Codeman publishes besides the default pipeline's. */
export function isPackagedStage(value: unknown): value is PackagedStage {
  return typeof value === "string" && (PACKAGED_STAGES as readonly string[]).includes(value);
}

/** A stage of the pipeline: a built-in one, or one of the repository's own, by its name. */
export type Stage = string;

/** A stage's name: lowercase letters, digits and hyphens, starting with a letter. */
export const STAGE_NAME = /^[a-z][a-z0-9-]{0,39}$/;

/** The state label of a task while a routed stage works on it. */
export const ROUTED_STAGE_STATE: Readonly<Record<RoutedStage, State>> = {
  web: "researching",
  design: "designing",
  code: "coding",
  test: "testing",
  review: "reviewing",
};

/** What a stage's state label is, for the stages of a pipeline: its contract's label. */
export interface StageLabels {
  stages?: Readonly<Record<Stage, { contract: { label: string } }>> | undefined;
  /** The pipeline's teams, whose labels are `codeman:<name>` (docs/tasks/teams.md). */
  teams?: Readonly<Record<string, unknown>> | undefined;
}

/**
 * The stage a state belongs to: a routed built-in's, or a stage of `flow` whose label it is.
 * `in-progress` is the single implementation stage from before the routed stages existed.
 */
export function routedStageOfState(state: State | "new", flow?: StageLabels): Stage | undefined {
  if (state === "in-progress") return "code";
  const builtIn = ROUTED_STAGES.find((stage) => ROUTED_STAGE_STATE[stage] === state);
  if (builtIn) return builtIn;
  if (flow?.teams && Object.hasOwn(flow.teams, state)) return state;
  return Object.entries(flow?.stages ?? {}).find(
    ([name, stage]) => !isStage(name) && stage.contract.label === `codeman:${state}`,
  )?.[0];
}

/** Whether a name is one of Codeman's built-in stages. */
export function isStage(value: unknown): value is BuiltInStage {
  return typeof value === "string" && (STAGES as readonly string[]).includes(value);
}

export function isRoutedStage(value: unknown): value is RoutedStage {
  return typeof value === "string" && (ROUTED_STAGES as readonly string[]).includes(value);
}

/** Whether a stage works on the plan's steps: any stage but planning and routing. */
export function isWorkStage(stage: Stage): boolean {
  return stage !== "plan" && stage !== "route";
}

/** The state label of a task while a stage works on it: a built-in's, or its contract's label. */
export function stageState(stage: Stage, flow?: StageLabels): State {
  if (stage === "plan") return "planning";
  if (stage === "route") return "routing";
  if (isRoutedStage(stage)) return ROUTED_STAGE_STATE[stage];
  const label = flow?.stages?.[stage]?.contract.label ?? `codeman:${stage}`;
  return label.slice("codeman:".length);
}

/** The states of a pipeline's own stages, from their labels: what `stateOf` reads besides its own. */
export function customStates(flow: StageLabels | undefined): string[] {
  return [
    ...Object.entries(flow?.stages ?? {}).flatMap(([name, stage]) =>
      isStage(name) ? [] : [stage.contract.label.slice("codeman:".length)],
    ),
    ...Object.keys(flow?.teams ?? {}),
  ];
}
