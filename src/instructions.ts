import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { StageStatus } from "./output.ts";
import {
  type BuiltInStage,
  isPackagedStage,
  isRoutedPackagedStage,
  isStage,
  type PackagedStage,
  type Stage,
  stageState,
} from "./stages.ts";
import { isBuiltInState } from "./state.ts";
import { parseYaml, type YamlEntry, type YamlNode } from "./yaml.ts";

/**
 * A stage's instructions: the Markdown body its agent reads, and the contract in its front
 * matter, which says what the stage may change, report and record. Codeman publishes its
 * built-ins in `stages/<name>.md`; a repository overrides, extends or adds stages in
 * `.codeman/stages/<name>.md`, or names another file in a node's `instructions:`. Codeman adds the
 * frame around the body: rules, output shape, limits, clock. See docs/tasks/stage-instructions.md.
 */

/** Codeman's built-in stages, read from the action's own checkout, beside `dist/` and `src/`. */
export const BUILT_IN_DIR = new URL("../stages/", import.meta.url);
/** Where a repository keeps its own stages, on its default branch. */
export const REPOSITORY_STAGES_DIR = ".codeman/stages/";

/** What a stage's machinery is: the plan's, the route's, or a stage that works on the plan. */
export type StageKind = "plan" | "route" | "work";

/** The statuses a working stage may choose among: review's `changes` is review's alone. */
export const WORK_STATUSES = [
  "done",
  "skipped",
  "partial",
  "blocked",
  "decisions",
  "awaiting-workflow",
] as const satisfies readonly StageStatus[];
/** What every working stage reports: Codeman's frame asks for them. */
const REQUIRED_STATUSES: readonly StageStatus[] = ["done", "partial", "blocked"];
/** Review's statuses that wire Codeman's flow: they cannot be narrowed away. */
const REVIEW_STATUSES: readonly StageStatus[] = [
  "done",
  "changes",
  "partial",
  "blocked",
  "decisions",
];
/** A custom stage's statuses, when its front matter names none. */
const DEFAULT_STATUSES: readonly StageStatus[] = ["done", "skipped", "partial", "blocked"];

/**
 * What a stage may change, besides the change policy that always applies:
 * - `all`: whatever the policy allows;
 * - `none`: nothing; its changes are discarded;
 * - `plan`: the plan file only;
 * - `only`: the paths every one of `layers` matches, `.gitignore` patterns each, and the plan.
 */
export type ChangeScope =
  | { kind: "all" }
  | { kind: "none" }
  | { kind: "plan" }
  | { kind: "only"; layers: string[][] };

/** A declared output's type. */
export type OutputSpec =
  | { type: "string"; max: number; required: boolean; description?: string | undefined }
  | { type: "boolean"; required: boolean; description?: string | undefined }
  | { type: "number"; required: boolean; description?: string | undefined }
  | { type: "enum"; values: string[]; required: boolean; description?: string | undefined }
  | {
      type: "list";
      items: "string";
      max: number;
      maxItems: number;
      required: boolean;
      description?: string | undefined;
    }
  | {
      type: "list";
      items: "enum";
      values: string[];
      maxItems: number;
      required: boolean;
      description?: string | undefined;
    };

export interface Contract {
  kind: StageKind;
  /** The task's state label while the stage works, such as `codeman:coding`. */
  label: string;
  /** Whether the route chooses whether it runs. */
  routed: boolean;
  /** What it does, in one line, for the routing agent. */
  description?: string | undefined;
  changes: ChangeScope;
  /** Whether a file or the node narrowed the built-in's changes: the prompt then says so. */
  narrowed?: boolean | undefined;
  /** What a working stage may report in `status`; none for the plan and the route. */
  statuses: StageStatus[];
  /** Its declared outputs, by name, in `output.json`'s `outputs`. */
  outputs: Record<string, OutputSpec>;
  /** The most bytes one run's committed files may hold together, the plan aside; none by default. */
  maxBytes?: number | undefined;
  /** The most bytes each committed file may hold, in place of the `max-file-bytes` setting. */
  maxFileBytes?: number | undefined;
}

/** Where a stage's instructions came from, for the log and the panel. */
export interface InstructionsSource {
  /** Codeman's built-in, the repository's `.codeman/stages/`, or a node's `instructions:`. */
  kind: "built-in" | "repository" | "explicit";
  /** The file, as read: `stages/code.md`, `.codeman/stages/code.md`, or `owner/repo/path@ref`. */
  path: string;
  /** Its blob SHA, as git computes it. */
  sha: string;
  /** For a file that extends a built-in: the built-in it extends. */
  extends?: { path: string; sha: string } | undefined;
}

/** A stage's instructions, resolved: what its agent's prompt and `apply` read. */
export interface StageInstructions {
  contract: Contract;
  /** The Markdown the agent reads as its stage's work, with `{{placeholders}}` left in. */
  body: string;
  source: InstructionsSource;
}

export type Checked<T> = { ok: true; value: T } | { ok: false; errors: string[] };

/** A stage file's front matter, as written. */
interface FrontMatter {
  extends?: { name: string; line: number } | undefined;
  label?: { value: string; line: number } | undefined;
  routed?: { value: boolean; line: number } | undefined;
  description?: string | undefined;
  changes?: { value: ChangeScope; line: number } | undefined;
  statuses?: { value: StageStatus[]; line: number } | undefined;
  outputs?: { value: Record<string, OutputSpec>; line: number } | undefined;
  maxBytes?: { value: number; line: number } | undefined;
  maxFileBytes?: { value: number; line: number } | undefined;
}

/** A stage file: its front matter and its body, with the line the body starts on. */
export interface StageFile {
  front: FrontMatter;
  body: string;
}

const MAX_DESCRIPTION = 400;
const MAX_OUTPUTS = 10;
const MAX_STRING = 4000;
const MAX_ITEMS = 50;
/** The most characters a stage's declared outputs may hold together, which the record keeps. */
const MAX_OUTPUTS_TOTAL = 8000;
const OUTPUT_NAME = /^[a-z][a-z0-9_]{0,39}$/;
/** Names the node's record uses for its own outputs. */
const RESERVED_OUTPUTS = new Set(["report", "route"]);
const LABEL = /^codeman:[a-z][a-z0-9-]{0,39}$/;
const FRONT_KEYS = [
  "extends",
  "label",
  "routed",
  "description",
  "changes",
  "statuses",
  "outputs",
  "max-bytes",
  "max-file-bytes",
];
/**
 * The most `max-bytes` and `max-file-bytes` may say: 64 MiB, far beyond what a run should commit,
 * and what a generated video or mesh may need (decision 9 of the plan for generators).
 */
export const MAX_MAX_BYTES = 64 * 1024 * 1024;

/** The blob SHA git gives a file's content. */
export function blobSha(text: string): string {
  const content = Buffer.from(text, "utf8");
  return createHash("sha1").update(`blob ${content.length}\0`).update(content).digest("hex");
}

/**
 * Reads a stage file: an optional front matter between `---` lines, then its body. `builtIn` lets
 * the front matter use what only Codeman's own files may, such as `changes: plan`.
 */
export function parseStageFile(text: string, file: string, builtIn = false): Checked<StageFile> {
  const lines = text.split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return { ok: true, value: { front: {}, body: text.trim() } };
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
  if (end === -1) {
    return { ok: false, errors: [`${file}, line 1: the front matter has no closing \`---\`.`] };
  }
  const parsed = parseYaml(lines.slice(1, end).join("\n"));
  // The front matter starts on the file's second line.
  const at = (line: number) => `${file}, line ${line + 1}`;
  if (!parsed.ok) return { ok: false, errors: [`${at(parsed.line)}: ${parsed.error}`] };
  const errors: string[] = [];
  const front: FrontMatter = {};
  for (const entry of parsed.value.entries) {
    const where = at(entry.line);
    if (!FRONT_KEYS.includes(entry.key)) {
      errors.push(
        `${where}: \`${entry.key}\` is not a field of a stage: ${FRONT_KEYS.join(", ")}.`,
      );
      continue;
    }
    const text = entry.value.kind === "scalar" ? entry.value.text.trim() : undefined;
    switch (entry.key) {
      case "extends": {
        const match = /^codeman\/([a-z][a-z0-9-]*)$/.exec(text ?? "");
        if (!match?.[1]) {
          errors.push(`${where}: \`extends\` names a built-in stage, as \`codeman/code\`.`);
        } else front.extends = { name: match[1], line: entry.line + 1 };
        break;
      }
      case "label":
        if (!text || !LABEL.test(text)) {
          errors.push(
            `${where}: \`label\` is \`codeman:\` and a lowercase name, such as \`codeman:previewing\`.`,
          );
        } else if (isBuiltInState(text.slice("codeman:".length)) && !builtIn) {
          errors.push(`${where}: \`${text}\` is one of Codeman's own state labels.`);
        } else front.label = { value: text, line: entry.line + 1 };
        break;
      case "routed":
        if (text !== "true" && text !== "false") {
          errors.push(`${where}: \`routed\` is \`true\` or \`false\`.`);
        } else front.routed = { value: text === "true", line: entry.line + 1 };
        break;
      case "description":
        if (!text || text.includes("\n") || text.length > MAX_DESCRIPTION) {
          errors.push(
            `${where}: \`description\` is one line of up to ${MAX_DESCRIPTION} characters.`,
          );
        } else front.description = text;
        break;
      case "changes": {
        const scope = changeScope(entry.value, builtIn);
        if (typeof scope === "string") errors.push(`${where}: ${scope}`);
        else front.changes = { value: scope, line: entry.line + 1 };
        break;
      }
      case "statuses": {
        const list = scalarList(entry.value);
        const known: readonly string[] = builtIn ? [...WORK_STATUSES, "changes"] : WORK_STATUSES;
        const wrong = list?.filter((status) => !known.includes(status));
        if (!list || list.length === 0 || (wrong && wrong.length > 0)) {
          errors.push(
            `${where}: \`statuses\` lists some of ${WORK_STATUSES.map((status) => `\`${status}\``).join(", ")}${wrong?.length ? `, not ${wrong.map((status) => `\`${status}\``).join(", ")}` : ""}.`,
          );
        } else
          front.statuses = { value: [...new Set(list)] as StageStatus[], line: entry.line + 1 };
        break;
      }
      case "outputs": {
        const outputs = outputSpecs(entry, at);
        if (!outputs.ok) errors.push(...outputs.errors);
        else front.outputs = { value: outputs.value, line: entry.line + 1 };
        break;
      }
      case "max-bytes":
      case "max-file-bytes": {
        const bytes = /^[1-9][0-9]*$/.test(text ?? "") ? Number(text) : Number.NaN;
        if (!(bytes <= MAX_MAX_BYTES)) {
          errors.push(
            `${where}: \`${entry.key}\` is a whole number of bytes, from 1 to ${MAX_MAX_BYTES}.`,
          );
        } else if (entry.key === "max-bytes")
          front.maxBytes = { value: bytes, line: entry.line + 1 };
        else front.maxFileBytes = { value: bytes, line: entry.line + 1 };
        break;
      }
    }
  }
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      front,
      body: lines
        .slice(end + 1)
        .join("\n")
        .trim(),
    },
  };
}

/** `all`, `none`, a list of `.gitignore` patterns, or, in Codeman's own files, `plan`. */
function changeScope(node: YamlNode, builtIn: boolean): ChangeScope | string {
  if (node.kind === "scalar") {
    const text = node.text.trim();
    if (text === "all") return { kind: "all" };
    if (text === "none") return { kind: "none" };
    if (text === "plan" && builtIn) return { kind: "plan" };
  }
  const patterns = node.kind === "scalar" ? undefined : scalarList(node);
  if (!patterns || patterns.length === 0) {
    return "`changes` is `all`, `none`, or a list of paths in `.gitignore` syntax, such as `- docs/preview/**`.";
  }
  const bad = patterns.find((pattern) => !validPattern(pattern));
  if (bad !== undefined) return `\`${bad}\` is not a path pattern of one line.`;
  return { kind: "only", layers: [patterns] };
}

/** A `.gitignore` pattern of one line, not a comment. */
export function validPattern(pattern: string): boolean {
  return pattern.trim() !== "" && !/[\r\n\0]/.test(pattern) && !pattern.trim().startsWith("#");
}

function scalarList(node: YamlNode): string[] | undefined {
  if (node.kind !== "list") return undefined;
  const items = node.items.map((item) => (item.kind === "scalar" ? item.text.trim() : undefined));
  return items.every((item) => item !== undefined && item !== "") ? (items as string[]) : undefined;
}

/** The `outputs` map: each name's type and limits. */
function outputSpecs(
  entry: YamlEntry,
  at: (line: number) => string,
): Checked<Record<string, OutputSpec>> {
  if (entry.value.kind !== "map" || entry.value.entries.length === 0) {
    return {
      ok: false,
      errors: [`${at(entry.line)}: \`outputs\` maps each output's name to its \`type\`.`],
    };
  }
  const errors: string[] = [];
  const specs: Record<string, OutputSpec> = {};
  if (entry.value.entries.length > MAX_OUTPUTS) {
    errors.push(`${at(entry.line)}: a stage declares at most ${MAX_OUTPUTS} outputs.`);
  }
  let total = 0;
  for (const output of entry.value.entries) {
    const where = at(output.line);
    const name = output.key;
    if (!OUTPUT_NAME.test(name) || RESERVED_OUTPUTS.has(name)) {
      errors.push(
        `${where}: \`${name}\` is not an output's name: lowercase letters, digits and \`_\`, and neither \`report\` nor \`route\`, which Codeman records.`,
      );
      continue;
    }
    const spec = outputSpec(output.value);
    if (typeof spec === "string") {
      errors.push(`${where}: output \`${name}\`: ${spec}`);
      continue;
    }
    specs[name] = spec;
    total += "max" in spec ? spec.max * ("maxItems" in spec ? spec.maxItems : 1) : 0;
  }
  if (total > MAX_OUTPUTS_TOTAL) {
    errors.push(
      `${at(entry.line)}: the outputs' texts hold up to ${total} characters together; the record keeps at most ${MAX_OUTPUTS_TOTAL}.`,
    );
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, value: specs };
}

function outputSpec(node: YamlNode): OutputSpec | string {
  if (node.kind !== "map") return "give its `type`, and its limits, each on its own line.";
  const fields = new Map(node.entries.map((one) => [one.key, one.value]));
  const known = ["type", "max", "max-items", "items", "values", "required", "description"];
  const unknown = node.entries.find((one) => !known.includes(one.key));
  if (unknown) return `\`${unknown.key}\` is not a field of an output: ${known.join(", ")}.`;
  const text = (key: string) => {
    const value = fields.get(key);
    return value?.kind === "scalar" ? value.text.trim() : undefined;
  };
  const required = text("required");
  if (required !== undefined && required !== "true" && required !== "false") {
    return "`required` is `true` or `false`.";
  }
  const description = text("description");
  if (fields.has("description") && (!description || description.length > MAX_DESCRIPTION)) {
    return `\`description\` is one line of up to ${MAX_DESCRIPTION} characters.`;
  }
  const common = { required: required === "true", ...(description ? { description } : {}) };
  const count = (key: string, max: number): number | string => {
    const value = text(key);
    const number = value !== undefined && /^[1-9][0-9]*$/.test(value) ? Number(value) : Number.NaN;
    return number >= 1 && number <= max ? number : `\`${key}\` is a whole number from 1 to ${max}.`;
  };
  const values = (): string[] | string => {
    const list = fields.get("values");
    const items = list ? scalarList(list) : undefined;
    if (
      !items ||
      items.length === 0 ||
      items.length > 20 ||
      items.some((item) => item.length > 100)
    ) {
      return "`values` lists 1 to 20 values, each of up to 100 characters.";
    }
    return [...new Set(items)];
  };
  const extra = (allowed: string[]): string | undefined => {
    const field = node.entries.find(
      (one) => !["type", "required", "description", ...allowed].includes(one.key),
    );
    return field ? `\`${field.key}\` does not apply to its type.` : undefined;
  };
  switch (text("type")) {
    case "string": {
      const max = count("max", MAX_STRING);
      return extra(["max"]) ?? (typeof max === "string" ? max : { type: "string", max, ...common });
    }
    case "boolean":
      return extra([]) ?? { type: "boolean", ...common };
    case "number":
      return extra([]) ?? { type: "number", ...common };
    case "enum": {
      const list = values();
      return (
        extra(["values"]) ??
        (typeof list === "string" ? list : { type: "enum", values: list, ...common })
      );
    }
    case "list": {
      const maxItems = count("max-items", MAX_ITEMS);
      if (typeof maxItems === "string") return maxItems;
      const items = text("items");
      if (items === "string") {
        const max = count("max", MAX_STRING);
        return (
          extra(["items", "max", "max-items"]) ??
          (typeof max === "string" ? max : { type: "list", items, max, maxItems, ...common })
        );
      }
      if (items === "enum") {
        const list = values();
        return (
          extra(["items", "values", "max-items"]) ??
          (typeof list === "string"
            ? list
            : { type: "list", items, values: list, maxItems, ...common })
        );
      }
      return "a list's `items` are `string` or `enum`.";
    }
    default:
      return "`type` is `string`, `boolean`, `number`, `enum` or `list`.";
  }
}

/** The built-in stage's file, as Codeman publishes it. */
export function builtInPath(name: BuiltInStage | PackagedStage): string {
  return `stages/${name}.md`;
}

const builtIns = new Map<BuiltInStage | PackagedStage, StageInstructions>();

/**
 * A built-in stage's instructions, read once from the action's checkout. A built-in that breaks
 * the wiring its name has fails loudly: it is Codeman's own bug.
 */
export function builtInStage(name: BuiltInStage | PackagedStage): StageInstructions {
  const known = builtIns.get(name);
  if (known) return known;
  const path = builtInPath(name);
  const text = readFileSync(new URL(`${name}.md`, BUILT_IN_DIR), "utf8");
  const file = parseStageFile(text, path, true);
  if (!file.ok) throw new Error(file.errors.join("\n"));
  const { front, body } = file.value;
  const kind: StageKind = name === "plan" || name === "route" ? name : "work";
  const contract: Contract = {
    kind,
    label: front.label?.value ?? "",
    routed: front.routed?.value ?? false,
    ...(front.description ? { description: front.description } : {}),
    changes: front.changes?.value ?? { kind: "all" },
    statuses: front.statuses?.value ?? [],
    outputs: front.outputs?.value ?? {},
    ...(front.maxBytes ? { maxBytes: front.maxBytes.value } : {}),
    ...(front.maxFileBytes ? { maxFileBytes: front.maxFileBytes.value } : {}),
  };
  const wiring = wiringProblem(name, contract) ?? limitsProblem(contract);
  if (wiring || body === "") throw new Error(`${path}: ${wiring ?? "it has no instructions."}`);
  const stage = { contract, body, source: { kind: "built-in" as const, path, sha: blobSha(text) } };
  builtIns.set(name, stage);
  return stage;
}

/** What a built-in's contract must say for Codeman's machinery to work, if it does not. */
function wiringProblem(name: BuiltInStage | PackagedStage, contract: Contract): string | undefined {
  if (contract.label !== `codeman:${stageState(name)}`) return "its label is not its state's.";
  if (isPackagedStage(name)) {
    if (contract.routed !== isRoutedPackagedStage(name)) return "`routed` is wrong.";
    if (contract.routed && !contract.description) return "a routed stage needs a description.";
    if (!commits(contract)) return "it commits its work.";
    return REQUIRED_STATUSES.some((status) => !contract.statuses.includes(status)) ||
      contract.statuses.includes("changes")
      ? `its statuses must include ${REQUIRED_STATUSES.join(", ")}, and not changes.`
      : undefined;
  }
  if (name === "plan" && contract.changes.kind !== "plan") return "the plan changes only the plan.";
  if ((name === "route" || name === "review") && contract.changes.kind !== "none") {
    return "its changes are discarded: `changes: none`.";
  }
  if (contract.routed !== (name !== "plan" && name !== "route")) return "`routed` is wrong.";
  if (contract.routed && !contract.description) return "a routed stage needs a description.";
  if (contract.kind !== "work")
    return contract.statuses.length > 0 ? "it has no statuses." : undefined;
  const required = name === "review" ? REVIEW_STATUSES : REQUIRED_STATUSES;
  if (required.some((status) => !contract.statuses.includes(status))) {
    return `its statuses must include ${required.join(", ")}.`;
  }
  if (name !== "review" && contract.statuses.includes("changes"))
    return "only review asks for changes.";
  return undefined;
}

/**
 * A stage's instructions, as the task's flow carries them from `select`; Codeman's built-in for a
 * flow without them.
 */
export function instructionsOf(
  flow: { stages?: Readonly<Record<Stage, StageInstructions>> | undefined } | undefined,
  stage: Stage,
): StageInstructions {
  const found = flow?.stages?.[stage];
  if (found) return found;
  if (isStage(stage) || isPackagedStage(stage)) return builtInStage(stage);
  throw new Error(`The pipeline has no instructions for the ${stage} stage.`);
}

/** Every built-in stage's instructions, by name. */
export function builtInStages(): Record<BuiltInStage, StageInstructions> {
  return {
    plan: builtInStage("plan"),
    route: builtInStage("route"),
    web: builtInStage("web"),
    design: builtInStage("design"),
    code: builtInStage("code"),
    test: builtInStage("test"),
    review: builtInStage("review"),
  };
}

/** A file read for a stage: its text, where it is, and how it was found. */
export interface ReadStageFile {
  text: string;
  path: string;
  kind: "repository" | "explicit";
}

/**
 * A stage's instructions from a repository's file: for a built-in name, the built-in's contract,
 * which the file may only narrow, and its body added to the built-in's with `extends`, or in its
 * place; for a new name, the file's own contract. `nodeChanges` is the node's `changes`, which
 * narrows it further. Errors name the file and the line.
 */
export function stageFromFile(
  name: Stage,
  read: ReadStageFile,
  nodeChanges?: { value: ChangeScope; at: string } | undefined,
): Checked<StageInstructions> {
  const file = parseStageFile(read.text, read.path);
  if (!file.ok) return file;
  const { front, body } = file.value;
  const at = (line: number | undefined) => `${read.path}, line ${line ?? 1}`;
  const errors: string[] = [];
  const sha = blobSha(read.text);
  let contract: Contract;
  let text = body;
  let extended: InstructionsSource["extends"];
  if (isStage(name) || isPackagedStage(name)) {
    const base = builtInStage(name);
    if (front.extends) {
      if (front.extends.name !== name) {
        errors.push(
          `${at(front.extends.line)}: \`extends: codeman/${front.extends.name}\` in the file of the ${name} stage; a file extends only the built-in of its own stage, \`codeman/${name}\`.`,
        );
      }
      text = `${base.body}\n\n${body}`.trim();
      extended = { path: base.source.path, sha: base.source.sha };
    }
    contract = { ...base.contract, outputs: { ...base.contract.outputs } };
    if (front.label && front.label.value !== base.contract.label) {
      errors.push(
        `${at(front.label.line)}: the ${name} stage's label is \`${base.contract.label}\`, which Codeman's states rely on.`,
      );
    }
    if (front.routed && front.routed.value !== base.contract.routed) {
      errors.push(
        `${at(front.routed.line)}: whether the ${name} stage is routed is Codeman's, not the file's.`,
      );
    }
    if (front.description) contract.description = front.description;
    if (front.changes) {
      if (base.contract.changes.kind === "plan" || base.contract.changes.kind === "none") {
        errors.push(
          `${at(front.changes.line)}: the ${name} stage's changes are Codeman's: ${base.contract.changes.kind === "plan" ? "the plan only" : "they are discarded"}.`,
        );
      } else {
        contract.changes = narrow(contract.changes, front.changes.value);
        contract.narrowed = true;
      }
    }
    if (front.statuses) {
      if (base.contract.kind !== "work") {
        errors.push(`${at(front.statuses.line)}: the ${name} stage reports no status.`);
      } else {
        const wider = front.statuses.value.filter(
          (status) => !base.contract.statuses.includes(status),
        );
        const required = name === "review" ? REVIEW_STATUSES : REQUIRED_STATUSES;
        const missing = required.filter((status) => !front.statuses?.value.includes(status));
        if (wider.length > 0) {
          errors.push(
            `${at(front.statuses.line)}: the ${name} stage may report only ${base.contract.statuses.join(", ")}; a file narrows them, and \`${wider.join("`, `")}\` is not among them.`,
          );
        } else if (missing.length > 0) {
          errors.push(
            `${at(front.statuses.line)}: the ${name} stage always reports ${required.join(", ")}; \`${missing.join("`, `")}\` is missing.`,
          );
        } else
          contract.statuses = base.contract.statuses.filter((status) =>
            front.statuses?.value.includes(status),
          );
      }
    }
    if (front.maxBytes) {
      if (!commits(base.contract)) {
        errors.push(
          `${at(front.maxBytes.line)}: the ${name} stage commits nothing, so \`max-bytes\` does not apply.`,
        );
      } else if (
        base.contract.maxBytes !== undefined &&
        front.maxBytes.value > base.contract.maxBytes
      ) {
        errors.push(
          `${at(front.maxBytes.line)}: the ${name} stage commits at most ${base.contract.maxBytes} bytes a run; a file may lower \`max-bytes\`, not raise it.`,
        );
      } else contract.maxBytes = front.maxBytes.value;
    }
    if (front.maxFileBytes) {
      if (!commits(base.contract)) {
        errors.push(
          `${at(front.maxFileBytes.line)}: the ${name} stage commits nothing, so \`max-file-bytes\` does not apply.`,
        );
      } else if (
        base.contract.maxFileBytes !== undefined &&
        front.maxFileBytes.value > base.contract.maxFileBytes
      ) {
        errors.push(
          `${at(front.maxFileBytes.line)}: the ${name} stage commits files of at most ${base.contract.maxFileBytes} bytes; a file may lower \`max-file-bytes\`, not raise it.`,
        );
      } else contract.maxFileBytes = front.maxFileBytes.value;
    }
    if (front.outputs) {
      if (base.contract.kind !== "work") {
        errors.push(
          `${at(front.outputs.line)}: the ${name} stage's output is Codeman's; it declares no outputs.`,
        );
      } else contract.outputs = { ...contract.outputs, ...front.outputs.value };
    }
  } else {
    if (front.extends) {
      errors.push(
        `${at(front.extends.line)}: \`${name}\` is no built-in stage, so it extends none: a file extends only the built-in of its own stage.`,
      );
    }
    const routed = front.routed?.value ?? false;
    if (routed && !front.description) {
      errors.push(
        `${at(front.routed?.line)}: a routed stage needs a \`description\`, the line the routing agent reads.`,
      );
    }
    const statuses = front.statuses?.value ?? [...DEFAULT_STATUSES];
    const missing = REQUIRED_STATUSES.filter((status) => !statuses.includes(status));
    if (missing.length > 0) {
      errors.push(
        `${at(front.statuses?.line)}: a stage always reports ${REQUIRED_STATUSES.join(", ")}; \`${missing.join("`, `")}\` is missing.`,
      );
    }
    contract = {
      kind: "work",
      label: front.label?.value ?? `codeman:${name}`,
      routed,
      ...(front.description ? { description: front.description } : {}),
      changes: front.changes?.value ?? { kind: "all" },
      statuses: WORK_STATUSES.filter((status) => statuses.includes(status)),
      outputs: front.outputs?.value ?? {},
      ...(front.maxBytes ? { maxBytes: front.maxBytes.value } : {}),
      ...(front.maxFileBytes ? { maxFileBytes: front.maxFileBytes.value } : {}),
    };
    for (const [field, limit] of [
      ["max-bytes", front.maxBytes],
      ["max-file-bytes", front.maxFileBytes],
    ] as const) {
      if (limit && contract.changes.kind === "none") {
        errors.push(
          `${at(limit.line)}: the stage commits nothing (\`changes: none\`), so \`${field}\` does not apply.`,
        );
      }
    }
    if (!LABEL.test(contract.label)) {
      errors.push(
        `${at(1)}: the stage's name gives no valid label; set \`label: codeman:<name>\`.`,
      );
    }
  }
  const limits = limitsProblem(contract);
  if (limits) errors.push(`${at(front.maxFileBytes?.line ?? front.maxBytes?.line)}: ${limits}`);
  if (text === "") {
    errors.push(`${at(1)}: it has no instructions: write the stage's work below the front matter.`);
  }
  if (nodeChanges) {
    if (contract.changes.kind === "plan" || contract.changes.kind === "none" || name === "review") {
      errors.push(
        `${nodeChanges.at}: the ${name} stage's changes are ${contract.changes.kind === "plan" ? "the plan only" : "discarded"}; a node's \`changes\` cannot narrow them.`,
      );
    } else {
      contract.changes = narrow(contract.changes, nodeChanges.value);
      contract.narrowed = true;
    }
  }
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      contract,
      body: text,
      source: { kind: read.kind, path: read.path, sha, ...(extended ? { extends: extended } : {}) },
    },
  };
}

/** A built-in stage, narrowed by its node's `changes`. */
export function narrowedBuiltIn(
  name: BuiltInStage | PackagedStage,
  nodeChanges: { value: ChangeScope; at: string },
): Checked<StageInstructions> {
  const base = builtInStage(name);
  const kind = base.contract.changes.kind;
  if (kind === "plan" || kind === "none") {
    return {
      ok: false,
      errors: [
        `${nodeChanges.at}: the ${name} stage's changes are ${kind === "plan" ? "the plan only" : "discarded"}; a node's \`changes\` cannot narrow them.`,
      ],
    };
  }
  return {
    ok: true,
    value: {
      ...base,
      contract: {
        ...base.contract,
        changes: narrow(base.contract.changes, nodeChanges.value),
        narrowed: true,
      },
    },
  };
}

/** Both scopes at once: a path must be allowed by each. */
export function narrow(scope: ChangeScope, by: ChangeScope): ChangeScope {
  if (scope.kind === "none" || by.kind === "none") return { kind: "none" };
  if (scope.kind === "plan" || by.kind === "plan") return { kind: "plan" };
  if (scope.kind === "all") return by;
  if (by.kind === "all") return scope;
  return { kind: "only", layers: [...scope.layers, ...by.layers] };
}

/** A node's `changes` input: `none`, or patterns separated by spaces or lines. */
export function nodeChangeScope(text: string): ChangeScope | undefined {
  const patterns = text.split(/\s+/).filter((word) => word !== "");
  if (patterns.length === 0) return undefined;
  if (patterns.length === 1 && patterns[0] === "none") return { kind: "none" };
  if (patterns.length === 1 && patterns[0] === "all") return { kind: "all" };
  return { kind: "only", layers: [patterns] };
}

/** What a body's `{{name}}` placeholders stand for in one run; others are left as they are. */
export type Placeholders = Record<string, string>;

export function fillPlaceholders(body: string, values: Placeholders): string {
  return body.replace(/\{\{([a-z][a-z-]*)\}\}/g, (whole, name: string) => values[name] ?? whole);
}

/** Where a stage's instructions came from, in one line, for the log and the panel. */
export function sourceText(source: InstructionsSource): string {
  const short = (sha: string) => sha.slice(0, 7);
  const file = `\`${source.path}\` (blob ${short(source.sha)})`;
  const base = source.extends
    ? `, extending Codeman's \`${source.extends.path}\` (blob ${short(source.extends.sha)})`
    : "";
  switch (source.kind) {
    case "built-in":
      return `Codeman's built-in ${file}`;
    case "repository":
      return `the repository's ${file}${base}`;
    case "explicit":
      return `the node's \`instructions\`, ${file}${base}`;
  }
}

/** Why a contract's limits contradict each other: one file larger than a whole run may commit. */
function limitsProblem(contract: Contract): string | undefined {
  const { maxBytes, maxFileBytes } = contract;
  return maxBytes !== undefined && maxFileBytes !== undefined && maxFileBytes > maxBytes
    ? `\`max-file-bytes\` (${maxFileBytes}) is more than the ${maxBytes} bytes a run commits at most (\`max-bytes\`).`
    : undefined;
}

/**
 * The most bytes each file a stage's run commits may hold: its contract's `max-file-bytes`, which
 * replaces the setting, or else the `max-file-bytes` setting.
 */
export function fileBytesLimit(
  contract: Pick<Contract, "maxFileBytes">,
  settings: { "max-file-bytes": number },
): number {
  return contract.maxFileBytes ?? settings["max-file-bytes"];
}

/** Whether a stage's changes are committed: all but those discarded, as review's and the route's. */
export function commits(contract: Contract): boolean {
  return contract.changes.kind !== "none";
}

/** The `.gitignore` patterns a scope allows, for the prompt; undefined when it is not `only`. */
export function allowedPatterns(scope: ChangeScope): string[][] | undefined {
  return scope.kind === "only" ? scope.layers : undefined;
}

/** A node of the pipeline, as resolving its instructions needs it. */
export interface NodeInstructions {
  stage: Stage;
  /** The pipeline's file and the node's line, for errors. */
  at: string;
  /** Its `with.instructions`, if it has one. */
  instructions?: { value: string; at: string } | undefined;
  /** Its `with.changes`, if it has one. */
  changes?: { value: string; at: string } | undefined;
  /** Where its `with.after` hooks are, if it has some. */
  after?: string | undefined;
}

/** How `resolveStages` reads the files it needs. */
export interface StageReaders {
  /** A file of the repository's default branch. */
  repository(path: string): Promise<string | undefined>;
  /** A file of a public repository, at a ref. */
  public(owner: string, repo: string, ref: string, path: string): Promise<string | undefined>;
}

const FULL_SHA = /^[0-9a-f]{40}$/;
const REMOTE = /^([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)\/([^@\s]+)@([^@\s]+)$/;

/** A path of the repository: relative, without `.`, `..` or `.git`, of a Markdown file. */
function repositoryPath(path: string): boolean {
  const segments = path.split("/");
  return (
    /^[A-Za-z0-9._/-]+\.md$/.test(path) &&
    !segments.some((part) => ["", ".", "..", ".git"].includes(part))
  );
}

/**
 * Every node's instructions, in this order (docs/tasks/stage-instructions.md): the node's
 * `instructions:`, the repository's `.codeman/stages/<name>.md`, then Codeman's built-in. A node
 * whose stage has none, or whose file is invalid, is refused, with the file and the line.
 */
export async function resolveStages(
  nodes: readonly NodeInstructions[],
  readers: StageReaders,
): Promise<
  | { ok: true; value: Record<Stage, StageInstructions>; warnings: string[] }
  | { ok: false; errors: string[] }
> {
  const errors: string[] = [];
  const warnings: string[] = [];
  const stages: Record<Stage, StageInstructions> = {};
  for (const node of nodes) {
    let changes: { value: ChangeScope; at: string } | undefined;
    if (node.changes) {
      const scope = nodeChangeScope(node.changes.value);
      const bad =
        scope?.kind === "only" ? scope.layers.flat().find((one) => !validPattern(one)) : undefined;
      if (!scope || bad !== undefined) {
        errors.push(
          `${node.changes.at}: the ${node.stage} node's \`changes\` is \`none\`, or paths in \`.gitignore\` syntax separated by spaces or lines.`,
        );
        continue;
      }
      changes = { value: scope, at: node.changes.at };
    }
    let read: ReadStageFile | undefined;
    if (node.instructions) {
      const named = node.instructions.value.trim();
      const remote = REMOTE.exec(named);
      if (remote) {
        const [, owner = "", repo = "", path = "", ref = ""] = remote;
        if (!path.endsWith(".md")) {
          errors.push(
            `${node.instructions.at}: the ${node.stage} node's \`instructions\` name a Markdown file, not \`${path}\`.`,
          );
          continue;
        }
        if (!FULL_SHA.test(ref)) {
          warnings.push(
            `${node.instructions.at}: the ${node.stage} node's instructions ${owner}/${repo}/${path} are pinned to \`${ref}\`, not to a full commit SHA: whoever can push to it can change what your agent is told.`,
          );
        }
        const text = await readers.public(owner, repo, ref, path);
        if (text === undefined) {
          errors.push(
            `${node.instructions.at}: the ${node.stage} node's instructions ${named} cannot be read: its repository must be public, and have the file at that ref.`,
          );
          continue;
        }
        read = { text, path: named, kind: "explicit" };
      } else if (repositoryPath(named)) {
        const text = await readers.repository(named);
        if (text === undefined) {
          errors.push(
            `${node.instructions.at}: the ${node.stage} node's instructions \`${named}\` are not on the default branch.`,
          );
          continue;
        }
        read = { text, path: named, kind: "explicit" };
      } else {
        errors.push(
          `${node.instructions.at}: the ${node.stage} node's \`instructions\` are a Markdown file of the repository, such as \`.codeman/stages/strict-code.md\`, or \`<owner>/<repository>/<path>@<commit>\`.`,
        );
        continue;
      }
    } else {
      const path = `${REPOSITORY_STAGES_DIR}${node.stage}.md`;
      const text = await readers.repository(path);
      if (text !== undefined) read = { text, path, kind: "repository" };
    }
    let resolved: Checked<StageInstructions>;
    if (read) resolved = stageFromFile(node.stage, read, changes);
    else if (isStage(node.stage) || isPackagedStage(node.stage)) {
      resolved = changes
        ? narrowedBuiltIn(node.stage, changes)
        : { ok: true, value: builtInStage(node.stage) };
    } else {
      errors.push(
        `${node.at}: the ${node.stage} stage has no instructions: add \`${REPOSITORY_STAGES_DIR}${node.stage}.md\` to the default branch, or name a file in the node's \`instructions\`.`,
      );
      continue;
    }
    if (!resolved.ok) errors.push(...resolved.errors);
    else stages[node.stage] = resolved.value;
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, value: stages, warnings };
}
