/** Label a maintainer applies to opt an issue or pull request in. Codeman ignores everything else. */
export const OPT_IN_LABEL = "codeman";

export const STATES = [
  "planning",
  "awaiting-decision",
  "ready",
  /** The routing agent chooses the stages that run next. */
  "routing",
  /** The web stage records third-party documentation. */
  "researching",
  "designing",
  "coding",
  "testing",
  "reviewing",
  /** Before stages, one agent did all the work. Tasks left in it go on in the code stage. */
  "in-progress",
  "awaiting-workflow",
  "blocked",
  "done",
] as const;

export type BuiltInState = (typeof STATES)[number];

/**
 * A task's state: one of Codeman's, or a stage of the repository's pipeline at work, named by its
 * label without `codeman:` (docs/tasks/stage-instructions.md).
 */
export type State = BuiltInState | (string & {});

export type StateResult = { ok: true; state: State | "new" } | { ok: false; error: string };

export function stateLabel(state: State): string {
  return `${OPT_IN_LABEL}:${state}`;
}

export function isBuiltInState(state: string): state is BuiltInState {
  return (STATES as readonly string[]).includes(state);
}

/** A state of a stage of the repository's own: neither Codeman's own nor `new`. */
export function isStageState(state: string): boolean {
  return state !== "new" && !isBuiltInState(state);
}

/**
 * Reads a task's state from its labels: Codeman's state labels, and the labels of the pipeline's
 * own stages in `custom`. A task without a state label has not started yet.
 */
export function stateOf(labels: readonly string[], custom: readonly string[] = []): StateResult {
  const [first, ...rest] = [...STATES, ...custom.filter((state) => !isBuiltInState(state))].filter(
    (state) => labels.includes(stateLabel(state)),
  );
  if (first === undefined) return { ok: true, state: "new" };
  if (rest.length === 0) return { ok: true, state: first };
  return {
    ok: false,
    error: `multiple state labels: ${[first, ...rest].map(stateLabel).join(", ")}`,
  };
}
