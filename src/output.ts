import type { Contract, OutputSpec } from "./instructions.ts";
import type { WorkflowConventions } from "./platform/conventions.ts";
import type { Decision } from "./record.ts";
import { isLanguageTag, type Settings } from "./settings.ts";
import { ROUTED_STAGES, type Stage } from "./stages.ts";
import { truncate } from "./text.ts";

/** What the agent reports after planning, in `.codeman/output.json`. */
export interface PlanOutput {
  summary: string;
  decisions: Decision[];
  /** The conversation's language, as a BCP 47 tag, when the agent reported a valid one. */
  language?: string | undefined;
  /** Texts that were too long, and were cut. */
  cuts: Cut[];
}

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

/**
 * The limits the agent is told: targets for texts, which may be `MARGIN` times as long before they
 * are cut, and hard limits for counts.
 */
export interface OutputLimits {
  decisions: number;
  options: number;
  title: number;
  question: number;
  label: number;
  summary: number;
}

/**
 * How many times its limit a text may be before Codeman cuts it. The agent is told the limit as a
 * target, without the margin: LLMs count characters poorly, and a little over the limit is not
 * worth losing a run.
 */
export const MARGIN = 2;
/** Characters of all decisions of one output together (titles, questions and labels). */
export const DECISIONS_TOTAL = 25_000;
/** Characters of a commit message. */
export const COMMIT_MESSAGE = 1000;

type LimitSettings = Pick<
  Settings,
  | "max-decisions"
  | "max-options"
  | "max-title-chars"
  | "max-question-chars"
  | "max-label-chars"
  | "max-summary-chars"
>;

export function outputLimits(settings: LimitSettings): OutputLimits {
  return {
    decisions: settings["max-decisions"],
    options: settings["max-options"],
    title: settings["max-title-chars"],
    question: settings["max-question-chars"],
    label: settings["max-label-chars"],
    summary: settings["max-summary-chars"],
  };
}

/** A text longer than `MARGIN` times its limit, cut to that length. */
export interface Cut {
  field: string;
  /** Its length as the agent wrote it. */
  length: number;
  /** The limit the agent was told, as a target. */
  limit: number;
}

/** A cut, as the agent reads it when asked to fix its output. */
export function cutText(cut: Cut): string {
  return `${cut.field} has ${cut.length} characters; the target is ${cut.limit}.`;
}

/**
 * Validates the agent's output strictly: it is produced by an LLM that read untrusted text.
 * Only texts that are too long are accepted, cut.
 */
/** `firstId` is the number of the plan's first decision: after the settled ones, on replan. */
export function parsePlanOutput(
  text: string,
  limits: OutputLimits,
  firstId = 1,
): Parsed<PlanOutput> {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, error: "output.json is not valid JSON." };
  }
  if (!isObject(data)) return { ok: false, error: "output.json must be an object." };

  const cuts: Cut[] = [];
  const summary = string(data.summary, "summary", limits.summary, cuts);
  if (!summary.ok) return summary;
  const decisions = parseDecisions(data.decisions, limits, cuts, firstId);
  if (!decisions.ok) return decisions;
  // Optional: without it, Codeman keeps talking in the language it used so far.
  const language =
    typeof data.language === "string" && isLanguageTag(data.language) ? data.language : undefined;
  return {
    ok: true,
    value: { summary: summary.value, decisions: decisions.value, language, cuts },
  };
}

/** What a stage's agent reports, in `.codeman/output.json`. */
export interface StageOutput {
  status: StageStatus;
  /** What the stage did, or why it had nothing to do. For review, the review report. */
  summary: string;
  /** Message for this run's commit, if it changed files; from code, the suggested squash message. */
  commitMessage?: string;
  /** What a human must do (blocked), what the workflows must produce, or what to change. */
  reason?: string;
  /** When awaiting a workflow: the workflow files, such as `.github/workflows/ios.yml` on GitHub. */
  workflows?: string[];
  /** When asking the maintainers: the decisions, numbered from 1. */
  decisions?: Decision[];
  /** The stage's declared outputs, as its contract types them; empty without any. */
  outputs: DeclaredOutputs;
  /** Texts that were too long, and were cut. */
  cuts: Cut[];
}

/** A stage's declared outputs, by name: what its node records and gives in its `result`. */
export type DeclaredOutputs = Record<string, string | number | boolean | string[]>;

export type StageStatus =
  | "done"
  | "skipped"
  | "partial"
  | "blocked"
  | "awaiting-workflow"
  | "decisions"
  | "changes";

/**
 * What Codeman would reject or cut in the agent's output, for the agent to fix while it still
 * runs. `stage` is undefined when planning, and `firstDecision` is then the number of the plan's
 * first decision; it is `route` for the routing agent. Empty when Codeman can use the output as
 * it is.
 */
export function outputProblems(
  text: string | undefined,
  stage: { name: Stage; contract: Contract; choices?: readonly Stage[] } | undefined,
  limits: OutputLimits,
  workflows: WorkflowConventions,
  firstDecision = 1,
): string[] {
  if (text === undefined) return ["output.json is missing."];
  const parsed =
    stage === undefined
      ? parsePlanOutput(text, limits, firstDecision)
      : stage.contract.kind === "route"
        ? parseRouteOutput(text, limits, stage.choices)
        : parseStageOutput(text, stage.name, stage.contract, limits, workflows);
  if (!parsed.ok) return [parsed.error];
  return parsed.value.cuts.map(cutText);
}

/** Statuses that must say why. */
const NEEDS_REASON: ReadonlySet<StageStatus> = new Set([
  "skipped",
  "blocked",
  "awaiting-workflow",
  "changes",
]);
/**
 * Validates a working stage's output strictly, with the statuses and the declared outputs its
 * contract allows (docs/tasks/stage-instructions.md).
 */
export function parseStageOutput(
  text: string,
  stage: Stage,
  contract: Pick<Contract, "statuses" | "outputs">,
  limits: OutputLimits,
  workflows: WorkflowConventions,
): Parsed<StageOutput> {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, error: "output.json is not valid JSON." };
  }
  if (!isObject(data)) return { ok: false, error: "output.json must be an object." };
  const allowed = contract.statuses;
  if (typeof data.status !== "string" || !(allowed as readonly string[]).includes(data.status)) {
    return {
      ok: false,
      error: `status must be one of ${allowed.join(", ")} in the ${stage} stage.`,
    };
  }
  const status = data.status as StageStatus;
  const cuts: Cut[] = [];
  const summary = string(data.summary, "summary", limits.summary, cuts);
  if (!summary.ok) return summary;
  const outputs = parseDeclared(data.outputs, contract.outputs, cuts);
  if (!outputs.ok) return outputs;
  const output: StageOutput = { status, summary: summary.value, outputs: outputs.value, cuts };

  if (data.commitMessage !== undefined) {
    const message = string(data.commitMessage, "commitMessage", COMMIT_MESSAGE, cuts);
    if (!message.ok) return message;
    const [subject = "", ...body] = message.value.split(/\r?\n/);
    output.commitMessage = [truncate(subject.trim(), 72), ...body].join("\n").trim();
  }
  if (NEEDS_REASON.has(status)) {
    const reason = string(data.reason, "reason", limits.summary, cuts);
    if (!reason.ok) return reason;
    output.reason = reason.value;
  }
  if (status === "awaiting-workflow") {
    const files = data.workflows;
    if (
      !Array.isArray(files) ||
      files.length === 0 ||
      files.length > 5 ||
      !files.every((path) => typeof path === "string" && workflows.file.test(path))
    ) {
      return {
        ok: false,
        error: `workflows must list 1 to 5 ${workflows.fileDescription}.`,
      };
    }
    output.workflows = [...new Set(files as string[])];
  }
  if (status === "decisions") {
    const decisions = parseDecisions(data.decisions, limits, cuts);
    if (!decisions.ok) return decisions;
    if (decisions.value.length === 0) return { ok: false, error: "decisions must not be empty." };
    output.decisions = decisions.value;
  }
  return { ok: true, value: output };
}

/**
 * The declared outputs, strictly: each a value of its type, the required ones present, no other
 * name; texts too long are cut, as other texts are, and lists too long refused, as counts are.
 */
function parseDeclared(
  value: unknown,
  specs: Readonly<Record<string, OutputSpec>>,
  cuts: Cut[],
): Parsed<DeclaredOutputs> {
  const names = Object.keys(specs);
  if (value === undefined) {
    const required = names.filter((name) => specs[name]?.required);
    return required.length > 0
      ? { ok: false, error: `outputs must hold ${required.join(", ")}.` }
      : { ok: true, value: {} };
  }
  if (!isObject(value)) return { ok: false, error: "outputs must be an object." };
  const unknown = Object.keys(value).filter((name) => !names.includes(name));
  if (unknown.length > 0) {
    return {
      ok: false,
      error: `outputs has ${unknown.join(", ")}, which this stage does not declare${names.length > 0 ? `; it declares ${names.join(", ")}` : ""}.`,
    };
  }
  const outputs: DeclaredOutputs = {};
  for (const [name, spec] of Object.entries(specs)) {
    const field = `outputs.${name}`;
    const item = value[name];
    if (item === undefined || item === null) {
      if (spec.required) return { ok: false, error: `${field} is required.` };
      continue;
    }
    switch (spec.type) {
      case "string": {
        const text = string(item, field, spec.max, cuts);
        if (!text.ok) return text;
        outputs[name] = text.value;
        break;
      }
      case "boolean":
        if (typeof item !== "boolean")
          return { ok: false, error: `${field} must be true or false.` };
        outputs[name] = item;
        break;
      case "number":
        if (typeof item !== "number" || !Number.isFinite(item)) {
          return { ok: false, error: `${field} must be a number.` };
        }
        outputs[name] = item;
        break;
      case "enum":
        if (typeof item !== "string" || !spec.values.includes(item)) {
          return { ok: false, error: `${field} must be one of ${spec.values.join(", ")}.` };
        }
        outputs[name] = item;
        break;
      case "list": {
        if (!Array.isArray(item) || item.length > spec.maxItems) {
          return { ok: false, error: `${field} must be a list of at most ${spec.maxItems}.` };
        }
        const items: string[] = [];
        for (const [index, entry] of item.entries()) {
          if (spec.items === "enum") {
            if (typeof entry !== "string" || !spec.values.includes(entry)) {
              return {
                ok: false,
                error: `${field}[${index}] must be one of ${spec.values.join(", ")}.`,
              };
            }
            items.push(entry);
          } else {
            const text = string(entry, `${field}[${index}]`, spec.max, cuts);
            if (!text.ok) return text;
            items.push(text.value);
          }
        }
        outputs[name] = items;
        break;
      }
    }
  }
  return { ok: true, value: outputs };
}

/** What the routing agent reports, in `.codeman/output.json`. */
export interface RouteOutput {
  summary: string;
  /** The stages to run, in the routed stages' order, each with a brief; review always ends it. */
  route: { stage: Stage; brief: string }[];
  /** Every other routed stage, with why it is left out. */
  skipped: { stage: Stage; reason: string }[];
  cuts: Cut[];
}

/**
 * Validates the routing agent's output strictly. Every stage of `choices`, the routed nodes after
 * the route in the pipeline, is either in the route or left out with a reason; the route keeps
 * their order; and it always ends with review, which has the last word on the task. A route of
 * review alone means no other stage has work.
 */
export function parseRouteOutput(
  text: string,
  limits: OutputLimits,
  choices: readonly Stage[] = ROUTED_STAGES,
): Parsed<RouteOutput> {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, error: "output.json is not valid JSON." };
  }
  if (!isObject(data)) return { ok: false, error: "output.json must be an object." };
  const cuts: Cut[] = [];
  const summary = string(data.summary, "summary", limits.summary, cuts);
  if (!summary.ok) return summary;

  const seen = new Set<Stage>();
  const steps = <T extends string>(
    value: unknown,
    name: "route" | "skipped",
    field: T,
  ): Parsed<({ stage: Stage } & Record<T, string>)[]> => {
    if (!Array.isArray(value)) return { ok: false, error: `${name} must be a list.` };
    const list: ({ stage: Stage } & Record<T, string>)[] = [];
    for (const [index, item] of value.entries()) {
      const where = `${name}[${index}]`;
      if (!isObject(item) || !(choices as readonly unknown[]).includes(item.stage)) {
        return { ok: false, error: `${where}.stage must be one of ${choices.join(", ")}.` };
      }
      const stage = item.stage as Stage;
      if (seen.has(stage)) return { ok: false, error: `${where}: ${stage} is listed twice.` };
      seen.add(stage);
      const text = string(item[field], `${where}.${field}`, limits.summary, cuts);
      if (!text.ok) return text;
      list.push({ stage, [field]: text.value } as { stage: Stage } & Record<T, string>);
    }
    return { ok: true, value: list };
  };
  const route = steps(data.route, "route", "brief");
  if (!route.ok) return route;
  const order = route.value.map((step) => choices.indexOf(step.stage));
  if (order.some((position, index) => index > 0 && position < (order[index - 1] ?? 0))) {
    return {
      ok: false,
      error: `route must keep the order of the routed stages: ${choices.join(", ")}.`,
    };
  }
  if (route.value.at(-1)?.stage !== "review") {
    return { ok: false, error: "route must end with review, which always runs." };
  }
  const skipped = steps(data.skipped ?? [], "skipped", "reason");
  if (!skipped.ok) return skipped;
  const missing = choices.filter((stage) => !seen.has(stage));
  if (missing.length > 0) {
    return {
      ok: false,
      error: `Every routed stage must be in route or in skipped; missing: ${missing.join(", ")}.`,
    };
  }
  return {
    ok: true,
    value: { summary: summary.value, route: route.value, skipped: skipped.value, cuts },
  };
}

function parseDecisions(
  value: unknown,
  limits: OutputLimits,
  cuts: Cut[],
  firstId = 1,
): Parsed<Decision[]> {
  if (!Array.isArray(value) || value.length > limits.decisions) {
    return { ok: false, error: `decisions must be a list of at most ${limits.decisions}.` };
  }
  const decisions: Decision[] = [];
  for (const [index, item] of value.entries()) {
    const decision = parseDecision(item, index, firstId + index, limits, cuts);
    if (!decision.ok) return decision;
    decisions.push(decision.value);
  }
  // Each text is bounded; together they must still fit in a comment.
  const total = decisions.reduce(
    (sum, decision) =>
      sum +
      decision.title.length +
      decision.question.length +
      decision.options.reduce((labels, option) => labels + option.label.length, 0),
    0,
  );
  if (total > DECISIONS_TOTAL * MARGIN) {
    return {
      ok: false,
      error: `decisions have ${total} characters in total; the target is ${DECISIONS_TOTAL}.`,
    };
  }
  return { ok: true, value: decisions };
}

function parseDecision(
  item: unknown,
  index: number,
  id: number,
  limits: OutputLimits,
  cuts: Cut[],
): Parsed<Decision> {
  const where = `decisions[${index}]`;
  if (!isObject(item)) return { ok: false, error: `${where} must be an object.` };
  if (item.id !== id) return { ok: false, error: `${where}.id must be ${id}.` };
  const title = string(item.title, `${where}.title`, limits.title, cuts);
  if (!title.ok) return title;
  const question = string(item.question, `${where}.question`, limits.question, cuts);
  if (!question.ok) return question;

  if (
    !Array.isArray(item.options) ||
    item.options.length < 2 ||
    item.options.length > limits.options
  ) {
    return { ok: false, error: `${where}.options must have 2 to ${limits.options} items.` };
  }
  const options = [];
  for (const [index, option] of item.options.entries()) {
    const key = String.fromCharCode(97 + index);
    if (!isObject(option) || option.key !== key) {
      return { ok: false, error: `${where}.options[${index}].key must be "${key}".` };
    }
    const label = string(option.label, `${where}.options[${index}].label`, limits.label, cuts);
    if (!label.ok) return label;
    options.push({ key, label: label.value });
  }

  if (!options.some((option) => option.key === item.recommendation)) {
    return { ok: false, error: `${where}.recommendation must be one of the option keys.` };
  }
  return {
    ok: true,
    value: {
      id,
      title: title.value,
      question: question.value,
      options,
      recommendation: item.recommendation as string,
    },
  };
}

/** A non-empty string, cut to `MARGIN` times its limit. */
function string(value: unknown, name: string, limit: number, cuts: Cut[]): Parsed<string> {
  if (typeof value !== "string" || value.trim() === "") {
    return { ok: false, error: `${name} must be a non-empty string.` };
  }
  const text = value.trim();
  const max = limit * MARGIN;
  if (text.length <= max) return { ok: true, value: text };
  cuts.push({ field: name, length: text.length, limit });
  return { ok: true, value: truncate(text, max) };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
