import { createHash } from "node:crypto";
import { ENGINES } from "./inference/engines.ts";
import { type OllamaSettings, ollamaSetting } from "./inference/ollama.ts";
import {
  accountOf,
  BLOCK_ENGINES,
  endpointId,
  isOpenRouterModel,
  isPodProvider,
  listSetting,
  PROVIDER_BLOCKS,
  PROVIDER_NAMES,
  PROVIDER_SETTINGS,
  PROVIDERS,
  type ProviderBlockName,
  type ProviderName,
  providerProblem,
  settingValues,
  withProviderDefaults,
} from "./inference/providers.ts";
import { type VllmSettings, vllmSetting } from "./inference/vllm.ts";
import { type GeneratorKind, isKind, KINDS, type Kind } from "./kinds.ts";
import type { Parsed } from "./output.ts";
import { poolSetting } from "./pool.ts";
import { STAGE_NAME, STAGES, type Stage } from "./stages.ts";
import { parseYaml, type YamlEntry, type YamlNode } from "./yaml.ts";

export const SETTINGS_FILE = ".codeman/settings.yml";
/** Settings shared by an organization's repositories; Codeman's template fills the input. */
export const SHARED_SETTINGS = "the `settings` input (organization variable CODEMAN_SETTINGS)";
/** Where each layer `resolveSettings` takes comes from, in its order, as the run's log names it. */
export const LAYER_SOURCES = [
  "the task's commands",
  "the workflow's inputs",
  SETTINGS_FILE,
  SHARED_SETTINGS,
] as const;

/** How an error names each layer of `LAYER_SOURCES` as the base another inherits from. */
const LAYER_BASES = [
  "the task's commands",
  "the workflow's inputs",
  SETTINGS_FILE,
  "the organization's settings",
] as const;

/** Values a repository can configure. Names match the workflow inputs. */
export interface Settings {
  /**
   * The model ID, in the form the provider takes. Empty only in the settings of a run without an
   * agent (recording answers, accepting workflows) when no layer sets one.
   */
  model: string;
  "task-budget": number;
  "monthly-budget": number;
  /**
   * Spending limit per calendar month of the organization's repositories together; only the
   * organization's settings set it. Undefined: no limit.
   */
  "organization-monthly-budget"?: number | undefined;
  "max-runs": number;
  "max-files": number;
  "max-file-bytes": number;
  /** Limits on what the agent writes for the maintainers; see `src/output.ts`. */
  "max-decisions": number;
  "max-options": number;
  "max-title-chars": number;
  "max-question-chars": number;
  "max-label-chars": number;
  "max-summary-chars": number;
  /**
   * Limits on the attachments the agent job downloads and extracts for the agent; see
   * `src/attachments.ts`. `max-attachments: 0` turns downloads off, `max-extracted-bytes: 0`
   * extraction.
   */
  "max-attachments": number;
  "max-attachment-bytes": number;
  "max-attachment-total-bytes": number;
  "max-extracted-bytes": number;
  "max-extracted-files": number;
  /** How long an agent run has, in minutes, before Codeman stops it. */
  "agent-minutes": number;
  /**
   * How long the wrap-up after a run that ran out of time has, in minutes; 0 turns it off. See
   * docs/runs/agent.md#wrap-up.
   */
  "wrap-up-minutes": number;
  /**
   * The whole percentage of a run's limit held back for its wrap-up: at `100 - budget-reserve`
   * percent spent, Codeman stops the agent and wraps up; 0 turns it off. See
   * docs/runs/agent.md#wrap-up.
   */
  "budget-reserve": number;
  /**
   * How many instances of the run's profile, or of the top level, run at once: pods on the pod
   * providers, batches of runs on other providers. See docs/settings/profiles.md#concurrency.
   */
  concurrency: number;
  /** The language Codeman talks to maintainers in: a BCP 47 tag, or `auto` for the issue's. */
  language: string;
  /**
   * Where agent runs get their model: `openrouter`, `runpod-pod`, `runpod-serverless` or
   * `salad-pod`. The settings that follow it are accepted only by some providers (`src/inference/providers.ts`).
   */
  provider: ProviderName;
  /** What serves the model: `ollama` or `vllm` on pods, `vllm` on Serverless endpoints. */
  engine?: string | undefined;
  /** The GPU type of a pod, as the provider names it, such as `NVIDIA RTX A6000`. */
  gpu?: string | undefined;
  /** The ID of the Serverless endpoint a maintainer created. */
  endpoint?: string | undefined;
  /** `task`: a pod serves the task's next run too, while the task goes on; `run`: one run. */
  "pod-reuse"?: string | undefined;
  /**
   * The kinds of host a pod may run on, by preference, as `secure,community`
   * (`HOST_KINDS` in `src/inference/gpu.ts`); only the settings files set it.
   */
  hosts?: string | undefined;
  /** A pod's priority, as its provider names it, such as `on-demand` on Runpod. */
  priority?: string | undefined;
  /**
   * The whole percentage a pod starts below a cached context that the GPU's memory bounded; 0
   * turns it off. See docs/settings/pod-engines.md#the-margin.
   */
  "fit-margin"?: number | undefined;
  /**
   * The pod's Ollama settings, by key, such as `{ "num-parallel": "4" }`: each becomes a variable
   * of its Ollama server (`OLLAMA_SETTINGS` in `src/inference/ollama.ts`).
   */
  ollama?: OllamaSettings | undefined;
  /**
   * The pod's vLLM settings, by key, such as `{ "max-num-seqs": "4" }`: each becomes an argument
   * of `vllm serve` (`VLLM_SETTINGS` in `src/inference/vllm.ts`).
   */
  vllm?: VllmSettings | undefined;
}

export type SettingName = keyof Settings;
export type PartialSettings = Partial<Settings>;

/** Codeman's own defaults. There is no default model: no setting is required (see docs/settings/reference.md). */
export const DEFAULTS: Omit<Settings, "model"> = {
  "task-budget": 2,
  "monthly-budget": 20,
  "max-runs": 3,
  "max-files": 300,
  "max-file-bytes": 1024 * 1024,
  "max-decisions": 10,
  "max-options": 4,
  "max-title-chars": 80,
  "max-question-chars": 600,
  "max-label-chars": 150,
  "max-summary-chars": 2000,
  "max-attachments": 50,
  "max-attachment-bytes": 25 * 1024 * 1024,
  "max-attachment-total-bytes": 100 * 1024 * 1024,
  "max-extracted-bytes": 200 * 1024 * 1024,
  "max-extracted-files": 1000,
  "agent-minutes": 50,
  "wrap-up-minutes": 10,
  "budget-reserve": 10,
  concurrency: 1,
  language: "auto",
  provider: "openrouter",
};

/**
 * Codeman's cap on the tasks one run works on at once: each runs its own jobs, and may hold its
 * own key or pod. A profile's counts are from 1 to this.
 */
export const MAX_TASKS = 10;

/**
 * Bounds of some settings. The output limits keep what the agent writes within a comment of
 * 65,536 characters, GitHub's limit.
 */
export const LIMIT_BOUNDS: Readonly<Partial<Record<SettingName, { min: number; max: number }>>> = {
  "max-decisions": { min: 1, max: 10 },
  "max-options": { min: 2, max: 6 },
  "max-title-chars": { min: 1, max: 200 },
  "max-question-chars": { min: 1, max: 1500 },
  "max-label-chars": { min: 1, max: 300 },
  "max-summary-chars": { min: 1, max: 4000 },
  "max-attachments": { min: 1, max: 200 },
  "max-attachment-bytes": { min: 1, max: 100 * 1024 * 1024 },
  "max-attachment-total-bytes": { min: 1, max: 1024 * 1024 * 1024 },
  "max-extracted-bytes": { min: 1, max: 2 * 1024 * 1024 * 1024 },
  "max-extracted-files": { min: 1, max: 10_000 },
  "agent-minutes": { min: 5, max: 300 },
  "wrap-up-minutes": { min: 2, max: 30 },
  "budget-reserve": { min: 1, max: 50 },
  "fit-margin": { min: 1, max: 50 },
  concurrency: { min: 1, max: MAX_TASKS },
};

/**
 * GitHub's longest job on its hosted runners, in minutes. The bounds of `agent-minutes` and
 * `wrap-up-minutes` keep the `agent` job's timeout within it.
 */
export const MAX_JOB_MINUTES = 360;
/** What the `agent` job needs besides the agent and its wrap-up: setup, seal, collect, upload. */
export const AGENT_JOB_OVERHEAD_MINUTES = 10;

/** The `agent` job's timeout, in minutes: the agent's time, its wrap-up's, and the overhead. */
export function agentJobMinutes(settings: Pick<Settings, "agent-minutes" | "wrap-up-minutes">) {
  return settings["agent-minutes"] + settings["wrap-up-minutes"] + AGENT_JOB_OVERHEAD_MINUTES;
}

/** Settings a maintainer can change for one task with `/codeman set`. */
export const TASK_SETTINGS: ReadonlySet<SettingName> = new Set([
  "model",
  "task-budget",
  "max-runs",
  "language",
  "gpu",
]);

/**
 * Settings only the settings files set, the repository's and the organization's, never a task's
 * commands nor a workflow's inputs: `hosts` decides whose machines get the repository's code
 * (decision 9 of the plan for Salad pods).
 */
export const FILE_SETTINGS: ReadonlySet<SettingName> = new Set(["hosts"]);

/** Settings a manual run may give as workflow inputs; empty inputs fall back to the files. */
export const INPUT_SETTINGS: readonly SettingName[] = [
  "model",
  "task-budget",
  "monthly-budget",
  "max-runs",
];

/** Settings a task could change with `/codeman set` under an older name, and their names now. */
export const RENAMED_TASK_SETTINGS: Readonly<Record<string, SettingName>> = { "gpu-type": "gpu" };

/**
 * Settings only the organization's settings may set: a repository must not raise a limit that
 * holds for every repository.
 */
export const ORGANIZATION_SETTINGS: ReadonlySet<SettingName> = new Set([
  "organization-monthly-budget",
]);

/** Settings that take one of a few values. */
export const CHOICES: Readonly<Partial<Record<SettingName, readonly string[]>>> = {
  provider: PROVIDER_NAMES,
  engine: settingValues("engine"),
  "pod-reuse": settingValues("pod-reuse"),
  priority: settingValues("priority"),
};

const NAMES: readonly SettingName[] = [
  "model",
  "task-budget",
  "monthly-budget",
  "organization-monthly-budget",
  "max-runs",
  "max-files",
  "max-file-bytes",
  "max-decisions",
  "max-options",
  "max-title-chars",
  "max-question-chars",
  "max-label-chars",
  "max-summary-chars",
  "max-attachments",
  "max-attachment-bytes",
  "max-attachment-total-bytes",
  "max-extracted-bytes",
  "max-extracted-files",
  "agent-minutes",
  "wrap-up-minutes",
  "budget-reserve",
  "concurrency",
  "language",
  "provider",
  ...PROVIDER_SETTINGS,
];

/** A model name of OpenRouter or of one of the engines; which one fits is checked once resolved. */
export function isModelName(text: string): boolean {
  return isOpenRouterModel(text) || Object.values(ENGINES).some((engine) => engine.isModel(text));
}

/**
 * GPU type IDs, such as Runpod's `NVIDIA GeForce RTX 4090`, and Salad's GPU class names, such as
 * `RTX 4090 (24 GB)`.
 */
const GPU_TYPE = /^[A-Za-z0-9][A-Za-z0-9 ._()-]{0,78}[A-Za-z0-9)]$/;

/** BCP 47 language tags, such as `pt-BR`, without the rarer extensions. */
const LANGUAGE_TAG = /^[a-z]{2,3}(-[a-z0-9]{2,8}){0,3}$/i;

export function isLanguageTag(text: string): boolean {
  return LANGUAGE_TAG.test(text);
}

export type SettingKind =
  | "model"
  | "language"
  | "number"
  | "integer"
  | "choice"
  | "gpu"
  | "endpoint"
  | "list";

/** What kind of value a setting takes. */
export function settingKind(name: SettingName): SettingKind {
  if (name === "model" || name === "language" || name === "gpu" || name === "endpoint") {
    return name;
  }
  if (CHOICES[name]) return "choice";
  if (name === "hosts") return "list";
  return name === "task-budget" ||
    name === "monthly-budget" ||
    name === "organization-monthly-budget"
    ? "number"
    : "integer";
}

export function isSettingName(name: string): name is SettingName {
  return (NAMES as readonly string[]).includes(name);
}

/** Validates one value, given as text. */
export function parseSetting(name: SettingName, text: string): Parsed<string | number> {
  if (isBlockName(name)) return { ok: false, error: BLOCKS[name].error };
  if (name === "model") {
    return isModelName(text)
      ? { ok: true, value: text }
      : {
          ok: false,
          error: `\`${name}\` must be a model ID, such as \`provider/model\` on OpenRouter.`,
        };
  }
  const choices = CHOICES[name];
  if (choices) {
    return choices.includes(text)
      ? { ok: true, value: text }
      : {
          ok: false,
          error: `\`${name}\` must be one of ${choices.map((c) => `\`${c}\``).join(", ")}.`,
        };
  }
  if (name === "gpu") {
    return GPU_TYPE.test(text)
      ? { ok: true, value: text }
      : { ok: false, error: `\`${name}\` must be a GPU type, such as \`NVIDIA RTX A6000\`.` };
  }
  if (name === "endpoint") return endpointId(text);
  if (name === "hosts") return listSetting(name, text, settingValues(name) ?? []);
  if (name === "language") {
    return text === "auto" || isLanguageTag(text)
      ? { ok: true, value: text }
      : {
          ok: false,
          error: `\`${name}\` must be \`auto\` or a language tag, such as \`pt-BR\`.`,
        };
  }
  const value = Number(text);
  const integer = settingKind(name) === "integer";
  const zero = ZERO_MEANS[name];
  if (zero && text !== "" && value === 0) return { ok: true, value };
  if (
    text === "" ||
    !Number.isFinite(value) ||
    value <= 0 ||
    (integer && !Number.isInteger(value))
  ) {
    return {
      ok: false,
      error: `\`${name}\` must be a positive ${integer ? "whole number" : "number"}.`,
    };
  }
  const bounds = LIMIT_BOUNDS[name];
  if (bounds && (value < bounds.min || value > bounds.max)) {
    const off = zero ? `0, which ${zero}, or ` : "";
    return { ok: false, error: `\`${name}\` must be ${off}from ${bounds.min} to ${bounds.max}.` };
  }
  return { ok: true, value };
}

/** Settings that take 0 besides their bounds, and what 0 means. */
const ZERO_MEANS: Readonly<Partial<Record<SettingName, string>>> = {
  "wrap-up-minutes": "turns the wrap-up off",
  "budget-reserve": "turns the reserve off",
  "fit-margin": "turns the margin off",
  "max-attachments": "turns downloads off",
  "max-extracted-bytes": "turns extraction off",
};

/** Settings a profile may change: where the model is served, and which model. */
export const PROFILE_SETTINGS: readonly SettingName[] = [
  "provider",
  "model",
  ...PROVIDER_SETTINGS,
  ...PROVIDER_BLOCKS,
];

/**
 * Settings a profile may change besides where its model is served: the agent's times, its budget
 * reserve, and how many instances of it run at once.
 */
export const PROFILE_RUNS: readonly SettingName[] = [
  "agent-minutes",
  "wrap-up-minutes",
  "budget-reserve",
  "concurrency",
];

/** The settings that go with a provider: dropped by a layer or profile that changes provider. */
const PROVIDER_KEYS: readonly string[] = [...PROVIDER_SETTINGS, ...PROVIDER_BLOCKS];

/** How the settings file takes each block of settings: its error, and the check of each key. */
const BLOCKS: Readonly<
  Record<
    ProviderBlockName,
    {
      error: string;
      check: (key: string, text: string) => Parsed<string>;
    }
  >
> = {
  ollama: {
    error:
      "`ollama` must be a block of Ollama's settings, one `name: value` per line, indented under it, such as `num-parallel: 4`.",
    check: ollamaSetting,
  },
  vllm: {
    error:
      "`vllm` must be a block of vLLM's settings, one `name: value` per line, indented under it, such as `tool-call-parser: qwen3_xml`.",
    check: vllmSetting,
  },
};

function isBlockName(name: string): name is ProviderBlockName {
  return (PROVIDER_BLOCKS as readonly string[]).includes(name);
}

/**
 * Names settings had before the provider settings plan, and what to write instead (decision 7):
 * an old name stops the run, so each thing has one name.
 */
export function renamedSetting(name: string, value?: string): string | undefined {
  const now = (text: string) => `\`${name}\` is now ${text}.`;
  switch (name) {
    case "inference":
      if (value === "openrouter") return now("`provider`: write `provider: openrouter`");
      return now(
        value === "self-hosted"
          ? "`provider`: write `provider: runpod-pod` or `provider: runpod-serverless`"
          : `\`provider\`: ${PROVIDER_NAMES.map((provider) => `\`${provider}\``).join(", ")}`,
      );
    case "gpu-provider":
      return now(
        "part of `provider`: write `provider: runpod-pod` or `provider: runpod-serverless`",
      );
    case "gpu-mode":
      if (value === "pod" || value === "serverless") {
        return now(`part of \`provider\`: write \`provider: runpod-${value}\``);
      }
      return now(
        "part of `provider`: write `provider: runpod-pod` or `provider: runpod-serverless`",
      );
    case "gpu-type":
      return now("`gpu`");
    case "serverless-endpoint":
      return now("`endpoint`, with `provider: runpod-serverless`");
    case "inference-profiles":
      return now("`profiles`");
    default:
      return undefined;
  }
}

export { type GeneratorKind, isKind, KINDS, type Kind } from "./kinds.ts";

/** The kinds OpenRouter generates through its APIs: no music (decision 13), and no 3D. */
export const OPENROUTER_KINDS: readonly Kind[] = ["text", "image", "video", "speech"];

/**
 * Keys only a profile takes, beside its settings and conditions: its `group`, the instance it
 * shares, and its model's `kind`, when it cannot be inferred (decisions 3 and 4 of the plan for
 * generators).
 */
const PROFILE_KEYS = ["group", "kind"] as const;

/** The settings the profiles of a group share on a pod, beside the provider (decision 4). */
const POD_GROUP_SETTINGS = ["gpu", "hosts", "priority", "pod-reuse", "fit-margin"] as const;

/** A profile's conditions, written at its first level beside its `name`. */
export const CONDITION_NAMES = [
  "stages",
  "tasks",
  "min-tasks",
  "max-tasks",
  "min-stages",
  "max-stages",
] as const;

export type ConditionName = (typeof CONDITION_NAMES)[number];

function isConditionName(name: string): name is ConditionName {
  return (CONDITION_NAMES as readonly string[]).includes(name);
}

/** What a profile's conditions require; an absent one holds for every run. */
export interface Conditions {
  /** The stages it applies to: Codeman's, or the pipeline's own, by name. */
  stages?: Stage[] | undefined;
  /** The run's batch has exactly this many tasks. */
  tasks?: number | undefined;
  /** The run's batch has at least this many tasks. */
  "min-tasks"?: number | undefined;
  /** The run's batch has at most this many tasks. */
  "max-tasks"?: number | undefined;
  /** The run's node runs at least this many stages at once: a team's members and merge agent. */
  "min-stages"?: number | undefined;
  /** The run's node runs at most this many stages at once. */
  "max-stages"?: number | undefined;
}

/**
 * A rule that picks a provider, a model and that provider's settings, and the agent's times, for
 * some runs: the first profile whose conditions all hold applies.
 */
export interface Profile {
  name: string;
  /** Conditions that must all hold; a profile without any always applies. */
  conditions: Conditions;
  /** The settings it changes, of `PROFILE_SETTINGS` and `PROFILE_RUNS`. */
  settings: PartialSettings;
  /**
   * The group whose profiles share one instance: one pod, or one task key per run on OpenRouter.
   * A profile of a group takes the provider of the group's first profile, and on a pod its
   * `POD_GROUP_SETTINGS`, unless it sets them, and must not set others.
   */
  group?: string | undefined;
  /**
   * Its model's kind: `text` serves the agent, any other kind the stage's tool of that kind.
   * Declared in the settings, or filled in from the model once inferred; a profile without one
   * serves the agent.
   */
  kind?: Kind | undefined;
}

/** What one layer of settings sets: values, and the whole list of profiles. */
export type SettingsLayer = PartialSettings & {
  profiles?: readonly Profile[] | undefined;
  /**
   * The organizations whose repositories batch tasks together, by login; only the
   * organization's settings set it (decision 8 of the plan for GPU batches across repositories).
   */
  pool?: readonly string[] | undefined;
  /**
   * Whether a later profile's warm pod comes before a new pod of an earlier profile (`first`, the
   * default) or the profiles' order holds (`in-order`); only the organization's settings set it
   * (decision 2 of the plan for keeping pods only for runs that will use them).
   */
  "warm-pods"?: WarmPods | undefined;
};

/** The values of `warm-pods`, its default first. */
export const WARM_PODS = ["first", "in-order"] as const;
export type WarmPods = (typeof WARM_PODS)[number];

const PROFILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/**
 * Reads `.codeman/settings.yml`, or settings in its format from `source`, which errors name.
 * The format is a strict subset of YAML (`src/yaml.ts`): `name: value` lines, and the list of
 * `profiles`. Anything else is an error, so the file never means something different from what
 * it looks like.
 */
export function parseSettings(text: string, source = SETTINGS_FILE): Parsed<SettingsLayer> {
  const tree = parseYaml(text);
  if (!tree.ok) return { ok: false, error: `${source}, line ${tree.line}: ${tree.error}` };
  const settings: Record<string, unknown> = {};
  for (const entry of tree.value.entries) {
    const parsed =
      entry.key === "profiles"
        ? profiles(entry.value)
        : entry.key === "pool"
          ? pool(entry)
          : entry.key === "warm-pods"
            ? warmPods(entry)
            : isBlockName(entry.key)
              ? block(entry, entry.key)
              : setting(entry, "setting");
    if (!parsed.ok) return { ok: false, error: `${source}, line ${parsed.line}: ${parsed.error}` };
    if (
      source !== SHARED_SETTINGS &&
      (entry.key === "pool" ||
        entry.key === "warm-pods" ||
        (isSettingName(entry.key) && ORGANIZATION_SETTINGS.has(entry.key)))
    ) {
      return {
        ok: false,
        error: `${source}, line ${entry.line}: \`${entry.key}\` can be set only in the organization's settings, the CODEMAN_SETTINGS variable.`,
      };
    }
    settings[entry.key] = parsed.value;
  }
  return { ok: true, value: settings as SettingsLayer };
}

/** `pool`: a list of logins, such as `[organization-a, organization-b]`. */
function pool(entry: YamlEntry): Read<string[]> {
  const { line, value } = entry;
  const items = value.kind === "list" ? value.items : undefined;
  const texts = items?.flatMap((item) => (item.kind === "scalar" ? [item.text] : []));
  const parsed = poolSetting(texts && texts.length === items?.length ? texts : undefined);
  return parsed.ok ? parsed : { ok: false, line, error: parsed.error };
}

/** `warm-pods`: `first` or `in-order`. */
function warmPods(entry: YamlEntry): Read<WarmPods> {
  const { line, value } = entry;
  const text = value.kind === "scalar" ? value.text : "";
  const found = WARM_PODS.find((one) => one === text);
  return found
    ? { ok: true, value: found }
    : { ok: false, line, error: "`warm-pods` must be `first` or `in-order`." };
}

/** A parse result whose error names the line it is on. */
type Read<T> = { ok: true; value: T } | { ok: false; line: number; error: string };

/**
 * A block of settings, such as `ollama` or `vllm`: an engine's settings, each checked against its
 * list, on its own line.
 */
function block(entry: YamlEntry, name: ProviderBlockName): Read<Record<string, string>> {
  const { line, value } = entry;
  const { error, check } = BLOCKS[name];
  if (value.kind !== "map") return { ok: false, line, error };
  const settings: Record<string, string> = {};
  for (const { key, line: keyLine, value: keyValue } of value.entries) {
    if (keyValue.kind !== "scalar") {
      return {
        ok: false,
        line: keyLine,
        error: `the value of \`${name}\`'s \`${key}\` is not a plain value.`,
      };
    }
    const checked = check(key, keyValue.text);
    if (!checked.ok) return { ok: false, line: keyLine, error: checked.error };
    settings[key] = checked.value;
  }
  return { ok: true, value: settings };
}

function setting(entry: YamlEntry, what: "setting" | "profile"): Read<string | number> {
  const { key: name, line, value } = entry;
  const text = value.kind === "scalar" ? value.text : undefined;
  const renamed = renamedSetting(name, text);
  if (renamed) return { ok: false, line, error: renamed };
  const misplaced = misplacedCondition(name, what, text);
  if (misplaced) return { ok: false, line, error: misplaced };
  if (!isSettingName(name)) return { ok: false, line, error: `unknown setting \`${name}\`.` };
  const allowed = [...PROFILE_SETTINGS, ...PROFILE_RUNS];
  if (what === "profile" && !allowed.includes(name)) {
    return {
      ok: false,
      line,
      error: `a profile cannot set \`${name}\`; it sets only ${allowed.map((n) => `\`${n}\``).join(", ")}.`,
    };
  }
  // A list setting, such as `hosts: [secure, community]`, is read as `secure,community`.
  const items = value.kind === "list" && settingKind(name) === "list" ? value.items : undefined;
  const listed = items?.flatMap((item) => (item.kind === "scalar" ? [item.text] : []));
  if (items && listed?.length === items.length) {
    const parsed = parseSetting(name, listed.join(","));
    return parsed.ok ? parsed : { ok: false, line, error: parsed.error };
  }
  if (value.kind !== "scalar") {
    return { ok: false, line, error: `the value of \`${name}\` is not a plain value.` };
  }
  const parsed = parseSetting(name, value.text);
  return parsed.ok ? parsed : { ok: false, line, error: parsed.error };
}

/**
 * Where a condition, or a setting the profiles' conditions replaced, was written, what to write
 * instead (decision 2 of the plan for profiles that pick the tasks): conditions belong to
 * profiles, at their first level, since the top level applies when no profile does; `when` and
 * `parallel-tasks` are gone.
 */
function misplacedCondition(
  name: string,
  what: "setting" | "profile",
  value: string | undefined,
): string | undefined {
  const count = value !== undefined && /^[1-9][0-9]*$/.test(value) ? value : "N";
  if (name === "when") {
    return what === "profile"
      ? "`when` is gone: write the profile's conditions (`stages`, `tasks`, `min-tasks`, `max-tasks`, `min-stages`, `max-stages`) directly in the profile, beside its `name`."
      : "`when` is gone, and conditions belong to profiles: write them in a profile, under `profiles`, beside its `name`. The top-level settings apply when no profile does.";
  }
  if (name === "parallel-tasks") {
    return what === "profile"
      ? `\`parallel-tasks\` is no longer a condition: write \`min-tasks: ${count}\` for at least ${count} tasks in the run, or \`tasks: ${count}\` for exactly ${count}.`
      : `\`parallel-tasks\` is no longer a setting: a run takes as many tasks as its profiles' \`tasks\`, \`min-tasks\` and \`max-tasks\` allow, and one at a time when none sets them. For up to ${count} tasks at once, write \`max-tasks: ${count}\` in a profile.`;
  }
  if (what === "setting" && (PROFILE_KEYS as readonly string[]).includes(name)) {
    return `\`${name}\` is a profile's key: write it in a profile, under \`profiles\`, beside its \`name\`.`;
  }
  if (what === "setting" && isConditionName(name)) {
    return `\`${name}\` is a profile's condition: write it in a profile, under \`profiles\`. The top-level settings apply when no profile does.`;
  }
  return undefined;
}

/** `profiles`: a list of profiles, or `[]` for none. */
function profiles(node: YamlNode): Read<Profile[]> {
  if (node.kind !== "list" || node.items.some((item) => item.kind !== "map")) {
    return {
      ok: false,
      line: node.kind === "list" ? (node.items[0]?.line ?? node.line) : node.line,
      error: "`profiles` must be a list of profiles, each a block of settings.",
    };
  }
  const list: Profile[] = [];
  for (const item of node.items) {
    const parsed = profile(item);
    if (!parsed.ok) return parsed;
    if (list.some((other) => other.name === parsed.value.name)) {
      return {
        ok: false,
        line: item.line,
        error: `two profiles are named \`${parsed.value.name}\`.`,
      };
    }
    list.push(parsed.value);
  }
  return { ok: true, value: list };
}

function profile(node: YamlNode): Read<Profile> {
  if (node.kind !== "map") return { ok: false, line: node.line, error: "expected a profile." };
  const result: Profile = { name: "", conditions: {}, settings: {} };
  for (const entry of node.entries) {
    const { key, line, value } = entry;
    if (key === "name") {
      if (value.kind !== "scalar" || !PROFILE_NAME.test(value.text)) {
        return {
          ok: false,
          line,
          error:
            "a profile's `name` must be letters, digits, `.`, `_` or `-`, such as `small-pod`.",
        };
      }
      result.name = value.text;
    } else if (key === "group") {
      if (value.kind !== "scalar" || !PROFILE_NAME.test(value.text)) {
        return {
          ok: false,
          line,
          error:
            "a profile's `group` must be letters, digits, `.`, `_` or `-`, such as `studio`: the profiles that name it share one instance.",
        };
      }
      result.group = value.text;
    } else if (key === "kind") {
      if (value.kind !== "scalar" || !isKind(value.text)) {
        return {
          ok: false,
          line,
          error: `a profile's \`kind\` must be one of ${KINDS.map((kind) => `\`${kind}\``).join(", ")}: the kind of its model, when Codeman cannot infer it.`,
        };
      }
      result.kind = value.text;
    } else if (isConditionName(key)) {
      const parsed = condition(entry, key);
      if (!parsed.ok) return parsed;
      Object.assign(result.conditions, { [key]: parsed.value });
    } else if (isBlockName(key)) {
      const parsed = block(entry, key);
      if (!parsed.ok) return parsed;
      result.settings[key] = parsed.value;
    } else {
      const parsed = setting(entry, "profile");
      if (!parsed.ok) return parsed;
      Object.assign(result.settings, { [key]: parsed.value });
    }
  }
  if (!result.name) return { ok: false, line: node.line, error: "a profile needs a `name`." };
  const { tasks, "min-tasks": min, "max-tasks": max } = result.conditions;
  if (tasks !== undefined && (min !== undefined || max !== undefined)) {
    return {
      ok: false,
      line: node.line,
      error:
        "`tasks` is an exact count: write it alone, or `min-tasks` and `max-tasks` for a range.",
    };
  }
  if (min !== undefined && max !== undefined && min > max) {
    return {
      ok: false,
      line: node.line,
      error: "`min-tasks` must not be more than `max-tasks`.",
    };
  }
  const { "min-stages": fewest, "max-stages": most } = result.conditions;
  if (fewest !== undefined && most !== undefined && fewest > most) {
    return {
      ok: false,
      line: node.line,
      error: "`min-stages` must not be more than `max-stages`.",
    };
  }
  return { ok: true, value: result };
}

function condition(entry: YamlEntry, name: ConditionName): Read<Stage[] | number> {
  const { line, value } = entry;
  if (name === "stages") {
    const names = value.kind === "list" ? value.items : [];
    const stages = names.flatMap((item) => (item.kind === "scalar" ? [item.text] : []));
    // Any stage's name: Codeman's own, or one a pipeline declares, which `select` checks.
    const valid = stages.length === names.length && stages.every((stage) => STAGE_NAME.test(stage));
    if (names.length === 0 || !valid) {
      return {
        ok: false,
        line,
        error: `\`stages\` must list stages by name, Codeman's ${STAGES.map((stage) => `\`${stage}\``).join(", ")} or the pipeline's own, such as \`[plan, route]\`.`,
      };
    }
    return { ok: true, value: stages as Stage[] };
  }
  const count = value.kind === "scalar" && value.text !== "" ? Number(value.text) : Number.NaN;
  if (name === "min-stages" || name === "max-stages") {
    // No upper bound: a team has no cap on members (decision 4 of the plan for media stages in teams).
    if (!Number.isInteger(count) || count < 1) {
      return {
        ok: false,
        line,
        error: `\`${name}\` must be a whole number from 1: the stages a node runs at once, 1 for a single stage, or a team's members and its merge agent.`,
      };
    }
    return { ok: true, value: count };
  }
  if (!Number.isInteger(count) || count < 1 || count > MAX_TASKS) {
    return {
      ok: false,
      line,
      error: `\`${name}\` must be a whole number from 1 to ${MAX_TASKS}: the tasks of a batch, which run at once with the same settings.`,
    };
  }
  return { ok: true, value: count };
}

/**
 * What a run's profile depends on: its stage, how many tasks its batch has, and how many stages its
 * node runs at once.
 */
export interface RunConditions {
  stage: Stage;
  /**
   * The tasks of its batch: those that run at once with the same resolved settings, on one pod
   * across the pool's repositories, or in one workflow run on other providers (decision 12 of the
   * plan for GPU batches across repositories).
   */
  tasks: number;
  /**
   * The stages its node runs at once: 1 for a single stage, the default; for a team, the members
   * that work in the round and the merge agent, the same for each of its agents (decisions 1 and 3
   * of the plan for profiles by team size).
   */
  stageCount?: number | undefined;
}

/** The settings of one run, and where its model is served. */
export interface RunSettings {
  settings: Settings;
  /** The profile that applies; undefined when none does, and the top-level settings do. */
  profile?: string | undefined;
  /**
   * The account of the top-level settings' provider and of each profile's, whose months add up
   * against the monthly budget: `openrouter` or `runpod`.
   */
  accounts: string[];
  /**
   * The agent's tools: for each generator kind, the first profile of that kind whose conditions
   * hold for the run (decision 2 of the plan for generators). On OpenRouter, only the agent's own
   * group's (decision 12).
   */
  tools: ToolSettings[];
  /**
   * The generators the agent's pod serves beside its model, when the agent's profile is in a
   * group on a pod: every generator profile of the group, whatever its conditions, since one pod
   * serves every model of its group (decisions 4 and 5 of the plan for generators). Empty
   * otherwise.
   */
  generators: GeneratorService[];
}

/** A generator a pod serves: its kind and model, and the profile that names it. */
export interface GeneratorService {
  kind: GeneratorKind;
  model: string;
  profile: string;
}

/** A tool of a run's agent: a generator profile, and its settings for the run. */
export interface ToolSettings {
  kind: GeneratorKind;
  profile: string;
  settings: Settings;
  /**
   * Whether the agent's own instance serves it: its group's pod, or on OpenRouter its group's task
   * key. A generator on a pod of its own needs a second instance in the run, which `open-key`
   * opens on `pod`.
   */
  shared: boolean;
  /**
   * The pod that serves it when the agent's instance does not, and its provider is a pod's: its
   * group's pod, or a pod of its own outside any group (decision 4 of the plan for generators,
   * answered on 2026-12-09). Absent otherwise, and from contexts written before it.
   */
  pod?: ToolPod | undefined;
}

/**
 * The pod of a tool outside the agent's instance, as an agent's pod of the same group would be: the
 * settings of the group's first profile, or of the tool's own profile outside any group.
 */
export interface ToolPod {
  /** The profile whose settings start the pod: the group's first, or the tool's own. */
  profile: string;
  settings: Settings;
  /**
   * Whether a language model is its primary engine, as on a group whose first profile is an
   * agent's; otherwise the pod serves its generators only.
   */
  primary: boolean;
  /** The generators it serves: every generator of its group, or the tool's alone. */
  generators: GeneratorService[];
  /** The most tasks its profile serves at once (`mostTasks`): the pod's capacity. */
  parallel: number;
  /** Its batch key, whose live pods its `concurrency` caps (`batchKey`). */
  key: string;
}

/** The kind of a profile's model; one not declared nor inferred serves the agent. */
export function kindOf(profile: Pick<Profile, "kind">): Kind {
  return profile.kind ?? "text";
}

/** The top level and the profiles, each resolved and checked, with what the task sets. */
interface Resolved {
  /** The top-level settings; without a model, they serve no agent run. */
  top: PartialSettings;
  profiled: { profile: Profile; settings: PartialSettings }[];
  /** The task's own provider, model and provider settings. */
  forTask: PartialSettings;
  /** The provider of the top level and of each profile. */
  providers: ProviderName[];
}

/**
 * Resolves the top level from the first layer that sets each value, then Codeman's defaults, and
 * each profile on it; checks them all. The layers are, in order: the task's commands, the
 * workflow inputs, the repository's settings file and the organization's (`LAYER_SOURCES`). The
 * list of profiles is one value: the first layer that has one gives it whole.
 *
 * A provider's settings go with it: a layer or a profile that names another provider than the
 * one it inherits leaves out the settings that were for that one, and must set its own model when
 * one would carry over. No setting is required: a top level without a model serves no agent run,
 * so a profile that inherits no model must set one.
 *
 * The top-level settings and every profile must fit their providers on their own, without the
 * task's commands, so that a mistake shows on the first run and not when a stage reaches it.
 */
function resolveLayers(layers: readonly SettingsLayer[]): Parsed<Resolved> {
  const [own = {}] = layers;
  const { profiles: list = [], pool: _pool, "warm-pods": _warm, ...values } = merge(layers);
  // The top level, as the layers the task's commands inherit set it; a task's model fills it only
  // when none of them sets one.
  const inherited = serving(
    layers.slice(1).map((settings, index) => ({
      name: layerSource(index + 1),
      source: LAYER_BASES[index + 1] ?? `layer ${index + 2}`,
      settings,
    })),
    { source: "Codeman's default", settings: { provider: DEFAULTS.provider } },
  );
  if (!inherited.ok) return inherited;
  const model = inherited.value.model ?? values.model;
  const top: PartialSettings = {
    ...omit(values, PROFILE_SETTINGS),
    ...inherited.value,
    ...(model === undefined ? {} : { model }),
  };
  const topError = settingsProblem(top);
  if (topError) return { ok: false, error: topError };
  const profiled: Resolved["profiled"] = [];
  // The first profile of each group, whose provider and pod settings the others take.
  const leads = new Map<string, Resolved["profiled"][number]>();
  for (const profile of list) {
    const name = `Profile \`${profile.name}\``;
    const lead = profile.group === undefined ? undefined : leads.get(profile.group);
    const own = lead
      ? { ...shared(lead.settings, profile.settings), ...profile.settings }
      : profile.settings;
    const served = serving([{ name, source: name, settings: own }], {
      source: "the top level",
      settings: top,
    });
    if (!served.ok) return served;
    const settings = {
      ...omit(top, PROFILE_SETTINGS),
      ...pick(profile.settings, PROFILE_RUNS),
      ...served.value,
    };
    if (settings.model === undefined) {
      return {
        ok: false,
        error: `${name} has no \`model\`, and the top-level settings have none to inherit: set one in the profile.`,
      };
    }
    const error = settingsProblem(settings);
    if (error) return { ok: false, error: `${name}: ${error}` };
    if (lead) {
      const different = groupProblem(lead, { profile, settings });
      if (different) return { ok: false, error: different };
    } else if (profile.group !== undefined) {
      leads.set(profile.group, { profile, settings });
    }
    profiled.push({ profile, settings });
  }
  const kinds = kindProblem(profiled);
  if (kinds) return { ok: false, error: kinds };

  const forTask = pick(own, PROFILE_SETTINGS);
  // A task's model is for the top level's provider: a profile on another one keeps its own.
  if (forTask.model !== undefined) {
    const error = settingsProblem({ ...top, model: forTask.model });
    if (error) {
      return {
        ok: false,
        error: `The task's \`model\` is for \`${top.provider}\`, the top-level settings' provider. ${error}`,
      };
    }
  }
  const providers = [top, ...profiled.map(({ settings }) => settings)].map(
    (settings) => settings.provider ?? DEFAULTS.provider,
  );
  for (const name of PROVIDER_SETTINGS) {
    if (forTask[name] !== undefined && !providers.some((p) => PROVIDERS[p].settings[name])) {
      return {
        ok: false,
        error: `No provider of the settings accepts \`${name}\`: they name ${[...new Set(providers)].map((p) => `\`${p}\``).join(", ")}.`,
      };
    }
  }
  return { ok: true, value: { top, profiled, forTask, providers } };
}

/**
 * What may serve a run, by preference (decision 2 of the plan for falling back to the next
 * profile): each profile whose conditions hold, in the list's order, then the top level when it
 * has a model. Empty when none does.
 */
function servingRuns(
  resolved: Resolved,
  run: RunConditions,
): { profile?: Profile; settings: PartialSettings }[] {
  const chosen = resolved.profiled.filter(
    ({ profile }) => kindOf(profile) === "text" && applies(profile, run),
  );
  return resolved.top.model === undefined ? chosen : [...chosen, { settings: resolved.top }];
}

/**
 * Which of the profiles, or the top level, a run is resolved with: `profile` undefined for the
 * top level. Without it, the first that may serve the run.
 */
export interface ServingChoice {
  profile: string | undefined;
}

/**
 * The settings of a run: the profile that serves it (the first whose conditions hold, or the one
 * `chosen` names, with the values it sets replacing the top level's, except those the task's own
 * commands set), else the top level. Without `run`, as for a run without an agent, the top level,
 * whose model may be empty. A task's own provider settings (`gpu`) apply to the runs whose
 * provider accepts them, and its model to the runs on the top level's provider.
 */
export function resolveRun(
  layers: readonly SettingsLayer[],
  run?: RunConditions,
  chosen?: ServingChoice,
): Parsed<RunSettings> {
  const resolved = resolveLayers(layers);
  if (!resolved.ok) return resolved;
  const { top, forTask, providers } = resolved.value;
  const candidates = run ? servingRuns(resolved.value, run) : [];
  const served = !run
    ? { settings: top }
    : chosen
      ? candidates.find(({ profile }) => profile?.name === chosen.profile)
      : candidates[0];
  if (!served) {
    const what = chosen
      ? `${chosen.profile === undefined ? "The top-level settings do" : `Profile \`${chosen.profile}\` does`} not apply`
      : "No settings apply";
    const count = run?.stageCount ?? 1;
    const at = `with ${run?.tasks} task(s)${count > 1 ? `, among ${count} stages at once` : ""}`;
    return {
      ok: false,
      error: chosen
        ? `${what} to the \`${run?.stage}\` stage ${at}.`
        : `${what} to the \`${run?.stage}\` stage ${at}: no profile does, and the top-level settings have no \`model\`.`,
    };
  }
  // A task's own provider settings apply to what serves the run, and its model to the agent on
  // the top level's provider.
  const forRun = (base: PartialSettings, agent: boolean): Settings => {
    const accepted = PROVIDERS[base.provider ?? DEFAULTS.provider].settings;
    const taskServing = Object.fromEntries(
      Object.entries(forTask).filter(([name]) =>
        name === "model" ? agent && base.provider === top.provider : name in accepted,
      ),
    );
    return withProviderDefaults({ model: "", ...base, ...taskServing } as Settings);
  };
  const settings = forRun(served.settings, true);
  const error = settingsProblem(settings);
  if (error) {
    return {
      ok: false,
      error: served.profile ? `Profile \`${served.profile.name}\`: ${error}` : error,
    };
  }
  const tools: ToolSettings[] = [];
  for (const { profile, settings: base } of run ? resolved.value.profiled : []) {
    const kind = kindOf(profile);
    if (kind === "text" || !run || !applies(profile, run)) continue;
    if (tools.some((tool) => tool.kind === kind)) continue;
    // On OpenRouter, a tool runs on its agent's task key: only its group's (decision 12).
    if (
      base.provider === "openrouter" &&
      (profile.group === undefined || profile.group !== served.profile?.group)
    ) {
      continue;
    }
    const toolSettings = forRun(base, false);
    const toolError = settingsProblem(toolSettings);
    if (toolError) return { ok: false, error: `Profile \`${profile.name}\`: ${toolError}` };
    const shared =
      profile.group !== undefined &&
      profile.group === served.profile?.group &&
      base.provider === settings.provider;
    const pod =
      shared || !isPodProvider(toolSettings.provider)
        ? undefined
        : toolPod(layers, resolved.value.profiled, profile, toolSettings, forRun);
    if (pod && !pod.ok) return pod;
    tools.push({
      kind,
      profile: profile.name,
      settings: toolSettings,
      shared,
      ...(pod ? { pod: pod.value } : {}),
    });
  }
  // The other models of the agent's pod: its group's generators (decision 4).
  const group = served.profile?.group;
  const generators: GeneratorService[] =
    group !== undefined && isPodProvider(settings.provider)
      ? resolved.value.profiled.flatMap(({ profile, settings: base }) => {
          const kind = kindOf(profile);
          return profile.group === group && kind !== "text" && base.model !== undefined
            ? [{ kind, model: base.model, profile: profile.name }]
            : [];
        })
      : [];
  return {
    ok: true,
    value: {
      settings,
      profile: served.profile?.name,
      accounts: [...new Set(providers.map(accountOf))],
      tools,
      generators,
    },
  };
}

/**
 * The pod of a tool that the agent's instance does not serve: its group's pod, whose first profile
 * starts it and whose generators it serves, or outside any group a pod of the tool's own (decision
 * 4 of the plan for generators). A group whose first profile is a language model's has it as its
 * primary engine, as an agent of that profile would; otherwise the pod serves generators only.
 */
function toolPod(
  layers: readonly SettingsLayer[],
  profiled: Resolved["profiled"],
  tool: Profile,
  toolSettings: Settings,
  forRun: (base: PartialSettings, agent: boolean) => Settings,
): Parsed<ToolPod> {
  const members =
    tool.group === undefined
      ? profiled.filter(({ profile }) => profile === tool)
      : profiled.filter(({ profile }) => profile.group === tool.group);
  const lead = members[0];
  const primary = lead !== undefined && kindOf(lead.profile) === "text";
  const settings = lead && lead.profile !== tool ? forRun(lead.settings, primary) : toolSettings;
  const name = lead?.profile.name ?? tool.name;
  const error = settingsProblem(settings);
  if (error) return { ok: false, error: `Profile \`${name}\`: ${error}` };
  const generators = members.flatMap(({ profile, settings: base }): GeneratorService[] => {
    const kind = kindOf(profile);
    return kind !== "text" && base.model !== undefined
      ? [{ kind, model: base.model, profile: profile.name }]
      : [];
  });
  const parallel = mostTasks(layers, name);
  return {
    ok: true,
    value: {
      profile: name,
      settings,
      primary,
      generators,
      parallel,
      key: batchKey(settings, name, parallel),
    },
  };
}

/**
 * Each profile, in the list's order, with the settings it serves its model with, before a task's
 * own: what its model's kind is inferred from (`src/inference/kinds.ts`).
 */
export function profileSettings(
  layers: readonly SettingsLayer[],
): Parsed<{ profile: Profile; settings: Settings }[]> {
  const resolved = resolveLayers(layers);
  if (!resolved.ok) return resolved;
  return {
    ok: true,
    value: resolved.value.profiled.map(({ profile, settings }) => ({
      profile,
      settings: withProviderDefaults({ model: "", ...settings } as Settings),
    })),
  };
}

/**
 * The layers, with each profile's kind from `kinds`, by its name, where it declares none: the
 * list of profiles is the first layer's that has one, as `resolveRun` reads it.
 */
export function withKinds(
  layers: readonly SettingsLayer[],
  kinds: ReadonlyMap<string, Kind>,
): SettingsLayer[] {
  const index = layers.findIndex((layer) => layer.profiles !== undefined);
  return layers.map((layer, at) =>
    at !== index
      ? layer
      : {
          ...layer,
          profiles: layer.profiles?.map((profile) => {
            const kind = profile.kind ?? kinds.get(profile.name);
            return kind === undefined ? profile : { ...profile, kind };
          }),
        },
  );
}

/** The top-level settings, as `resolveRun` resolves them for a run without an agent. */
export function resolveSettings(...layers: SettingsLayer[]): Parsed<Settings> {
  const resolved = resolveRun(layers);
  return resolved.ok ? { ok: true, value: resolved.value.settings } : resolved;
}

/** Whether all of a profile's conditions hold for a run. */
export function applies(profile: Profile, run: RunConditions): boolean {
  const { stages, tasks, "min-tasks": min, "max-tasks": max } = profile.conditions;
  const { "min-stages": fewest, "max-stages": most } = profile.conditions;
  const count = run.stageCount ?? 1;
  return (
    (!stages || stages.includes(run.stage)) &&
    (tasks === undefined || run.tasks === tasks) &&
    (min === undefined || run.tasks >= min) &&
    (max === undefined || run.tasks <= max) &&
    (fewest === undefined || count >= fewest) &&
    (most === undefined || count <= most)
  );
}

/**
 * The most tasks one run works on at once, from the profiles' counts (decision 3 of the plan for
 * profiles that pick the tasks): the largest `tasks` or `max-tasks`; `min-tasks` without
 * `max-tasks` allows up to `MAX_TASKS`; with no count anywhere, one.
 */
export function tasksPerRun(layers: readonly SettingsLayer[]): number {
  const list = layers.find((layer) => layer.profiles !== undefined)?.profiles ?? [];
  let most = 1;
  // A generator's counts say when its tool serves, not how many tasks a run takes.
  for (const { conditions } of list.filter((profile) => kindOf(profile) === "text")) {
    const { tasks, "min-tasks": min, "max-tasks": max } = conditions;
    const named = tasks ?? max ?? (min === undefined ? undefined : MAX_TASKS);
    if (named !== undefined) most = Math.max(most, named);
  }
  return most;
}

/**
 * The counts of stages at once where a profile's conditions may change: 1, and every `min-stages`
 * and `max-stages` the profiles write. A stage served at some count is served at one of these.
 */
export function stageCountBounds(layers: readonly SettingsLayer[]): number[] {
  const list = layers.find((layer) => layer.profiles !== undefined)?.profiles ?? [];
  const counts = new Set([1]);
  for (const { conditions } of list) {
    if (conditions["min-stages"] !== undefined) counts.add(conditions["min-stages"]);
    if (conditions["max-stages"] !== undefined) counts.add(conditions["max-stages"]);
  }
  return [...counts].sort((a, b) => a - b);
}

/**
 * The most tasks a run's profile serves at once, which a pod's `num-parallel` defaults to (choice
 * 5 of the plan for fitting Ollama to the GPU): its `tasks`, else its `max-tasks`, else the run's
 * cap (`tasksPerRun`), as for `min-tasks` alone, a profile without counts, and the top level
 * (`profile` undefined).
 */
export function mostTasks(layers: readonly SettingsLayer[], profile: string | undefined): number {
  const cap = tasksPerRun(layers);
  if (profile === undefined) return cap;
  const list = layers.find((layer) => layer.profiles !== undefined)?.profiles ?? [];
  const { tasks, "max-tasks": max } = list.find(({ name }) => name === profile)?.conditions ?? {};
  return tasks ?? max ?? cap;
}

/**
 * A count of a batch's tasks at which a stage is served (an offer, in the terms of the plan for GPU
 * batches across repositories), a profile that serves it, and the batch key: tasks with the
 * same count and key run with the same resolved settings, so they form a batch.
 */
export interface ServedCount {
  tasks: number;
  /** Undefined when the top level does. */
  profile?: string | undefined;
  /**
   * Its place in the list of profiles, which a batch prefers before its count (decision 1 of the
   * plan for falling back to the next profile); the top level's is after every profile's.
   */
  place: number;
  /** A hash of what serves the task at this count (`batchKey`). */
  key: string;
  /** Whether a pod serves it: its batch may span the pool's repositories. */
  pod: boolean;
  /** How many instances of what serves it run at once (`concurrency`). */
  concurrency: Instances;
}

/**
 * How many instances of a profile, or of the top level, run at once: pods on pod providers,
 * batches of runs on other providers (decision 2 of the plan for limiting concurrent instances of
 * a profile).
 */
export interface Instances {
  /** Its `concurrency`. */
  instances: number;
  /** The most tasks one instance serves (`mostTasks`): a pod's capacity, or a batch's runs. */
  tasks: number;
}

/**
 * The counts of a batch's tasks, from 1 to `MAX_TASKS`, at which some profile or the top level
 * serves a stage: at each count, each profile that may serve it, then the top level, with what
 * serves it there. Empty when nothing does at any count. `stageCount` is how many stages the node
 * runs at once: 1 for a single stage, more for a team.
 */
export function servedCounts(
  layers: readonly SettingsLayer[],
  stage: Stage,
  stageCount = 1,
): Parsed<ServedCount[]> {
  const resolved = resolveLayers(layers);
  if (!resolved.ok) return resolved;
  const places = new Map(resolved.value.profiled.map(({ profile }, index) => [profile, index]));
  const counts: ServedCount[] = [];
  for (let tasks = 1; tasks <= MAX_TASKS; tasks++) {
    for (const served of servingRuns(resolved.value, { stage, tasks, stageCount })) {
      const run = resolveRun(
        layers,
        { stage, tasks, stageCount },
        { profile: served.profile?.name },
      );
      if (!run.ok) return run;
      const { settings, profile } = run.value;
      const most = mostTasks(layers, profile);
      counts.push({
        tasks,
        profile,
        place: served.profile ? (places.get(served.profile) ?? 0) : places.size,
        key: batchKey(settings, profile, most),
        pod: isPodProvider(settings.provider),
        concurrency: { instances: settings.concurrency, tasks: most },
      });
    }
  }
  return { ok: true, value: counts };
}

/**
 * The batch key of a run's resolved settings (choice 20 of the plan for GPU batches across
 * repositories): a hash of its profile, and of what serves its model, with the most tasks its
 * profile serves for pods, which their parallel requests default to. Not the pod registry's
 * hash, which depends on the image `open-key` uses.
 */
export function batchKey(
  settings: Settings,
  profile: string | undefined,
  parallel: number,
): string {
  const sorted = (block: Readonly<Record<string, string>> | undefined) =>
    block === undefined
      ? null
      : Object.fromEntries(Object.entries(block).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  const pod = isPodProvider(settings.provider);
  const serving = {
    profile: profile ?? null,
    provider: settings.provider,
    model: settings.model,
    engine: settings.engine ?? null,
    gpu: settings.gpu ?? null,
    endpoint: settings.endpoint ?? null,
    reuse: settings["pod-reuse"] ?? null,
    ollama: sorted(settings.ollama),
    vllm: sorted(settings.vllm),
    parallel: pod ? parallel : null,
    // Only when they are not their provider's defaults, so that batch keys from before them stay.
    ...nonDefault(settings, "hosts"),
    ...nonDefault(settings, "priority"),
    ...nonDefault(settings, "fit-margin"),
  };
  return createHash("sha256").update(JSON.stringify(serving)).digest("hex").slice(0, 16);
}

/** `{ [name]: value }` when the setting is not its provider's default; `{}` otherwise. */
function nonDefault(
  settings: Settings,
  name: "hosts" | "priority" | "fit-margin",
): Partial<Settings> {
  const value = settings[name];
  const spec = PROVIDERS[settings.provider]?.settings[name];
  return value === undefined || value === spec?.default ? {} : { [name]: value };
}

/**
 * What a profile of a group takes from the group's first profile, `lead`, when it does not set
 * it: the provider, and on a pod `POD_GROUP_SETTINGS`. Nothing when it names another provider,
 * which `groupProblem` refuses.
 */
function shared(lead: PartialSettings, own: PartialSettings): PartialSettings {
  const provider = lead.provider ?? DEFAULTS.provider;
  if (own.provider !== undefined && own.provider !== provider) return {};
  const names = isPodProvider(provider) ? POD_GROUP_SETTINGS : [];
  return { provider, ...omit(pick(lead, names), Object.keys(pick(own, names))) };
}

/**
 * Why a profile cannot share its group's instance with the group's first profile: another
 * provider, or account; on a pod, another value of one of `POD_GROUP_SETTINGS`. Undefined when it
 * can (decision 4 of the plan for generators).
 */
function groupProblem(
  lead: { profile: Profile; settings: PartialSettings },
  member: { profile: Profile; settings: PartialSettings },
): string | undefined {
  const [first, second] = [lead, member].map(({ settings }) =>
    withProviderDefaults({
      model: "",
      ...settings,
      provider: settings.provider ?? DEFAULTS.provider,
    } as Settings),
  ) as [Settings, Settings];
  const names = `Profiles \`${lead.profile.name}\` and \`${member.profile.name}\` share the group \`${member.profile.group}\`, one instance`;
  if (first.provider !== second.provider) {
    return `${names}, so they need the same provider and account, not \`${first.provider}\` and \`${second.provider}\`.`;
  }
  if (!isPodProvider(first.provider)) return undefined;
  for (const name of POD_GROUP_SETTINGS) {
    const [a, b] = [first[name], second[name]].map((value) =>
      value === undefined ? "none" : `\`${value}\``,
    );
    if (a !== b) return `${names}, a pod, so they need the same \`${name}\`, not ${a} and ${b}.`;
  }
  return undefined;
}

/**
 * Why the profiles' kinds do not fit their providers and groups, by decisions 4, 12 and 13 of the
 * plan for generators; undefined when they do. A profile whose kind is not known yet counts as
 * `text`.
 */
function kindProblem(profiled: Resolved["profiled"]): string | undefined {
  const groups = new Map<string, Resolved["profiled"]>();
  for (const one of profiled) {
    if (one.profile.group !== undefined) {
      groups.set(one.profile.group, [...(groups.get(one.profile.group) ?? []), one]);
    }
  }
  for (const { profile, settings } of profiled) {
    const kind = kindOf(profile);
    const provider = settings.provider ?? DEFAULTS.provider;
    const name = `Profile \`${profile.name}\``;
    if (kind === "text") continue;
    if (!isPodProvider(provider) && provider !== "openrouter") {
      return `${name} is ${generator(kind)}, which \`${provider}\` does not serve: put it on a pod or on OpenRouter.`;
    }
    if (provider !== "openrouter") continue;
    if (!OPENROUTER_KINDS.includes(kind)) {
      return `${name} is ${generator(kind)}, which OpenRouter does not serve: put it on a pod.`;
    }
    const members = profile.group === undefined ? [] : (groups.get(profile.group) ?? []);
    if (!members.some((member) => kindOf(member.profile) === "text")) {
      return `${name} is ${generator(kind)} on OpenRouter, so it needs the \`group\` of the agent profiles of its stages, on OpenRouter too: the run's one task key pays for both.`;
    }
  }
  for (const [group, members] of groups) {
    const [lead] = members;
    const provider = lead?.settings.provider ?? DEFAULTS.provider;
    const models = [...new Set(members.map(({ settings }) => settings.model))];
    if (provider === "runpod-serverless" && models.length > 1) {
      return `Group \`${group}\` is on \`runpod-serverless\`, whose endpoint serves one model, not ${models.map((model) => `\`${model}\``).join(" and ")}.`;
    }
    const agent = members.find(({ profile }) => kindOf(profile) === "text");
    if (isPodProvider(provider) && lead && agent && agent !== lead) {
      return `Group \`${group}\`'s first profile is its pod's primary engine, so it must be a language model's: list \`${agent.profile.name}\` before \`${lead.profile.name}\`.`;
    }
    // One pod has one primary engine: the group's language models are all its model. Only kinds
    // known count, since the kinds of a pod's group are read together (`Kinds`).
    const other =
      isPodProvider(provider) && lead
        ? members.find(
            ({ profile, settings }) =>
              profile.kind === "text" &&
              (settings.model !== lead.settings.model ||
                engineOf(settings) !== engineOf(lead.settings)),
          )
        : undefined;
    if (other && lead) {
      return `Group \`${group}\` is one pod, whose primary engine serves \`${lead.profile.name}\`'s model: \`${other.profile.name}\` serves a language model too, so it needs the same \`model\` and \`engine\`, or another group.`;
    }
  }
  return undefined;
}

/** "an `image` generator", for errors. */
function generator(kind: Kind): string {
  return `${kind === "image" ? "an" : "a"} \`${kind}\` generator`;
}

/** A layer of `serving`, and how its errors name it. */
interface NamedLayer {
  /** As the layer an error is about, capitalized. */
  name: string;
  /** As the base another layer inherits its provider from. */
  source: string;
  settings: PartialSettings;
}

/**
 * Where the model is served, from `layers` and `base` (the first layer wins; `base` is what the
 * last one inherits): the provider, the model, and the provider's settings. A layer that names
 * another provider than the one it inherits starts that provider's settings afresh (decision 2
 * of the provider settings plan), and must set its own model when one would carry over (the
 * model per provider plan). A block of settings, such as `ollama`, is inherited key by key: a
 * layer replaces the keys it sets, and keeps the others (choice 6 of the Ollama settings plan).
 */
function serving(
  layers: readonly NamedLayer[],
  base: Omit<NamedLayer, "name">,
): Parsed<PartialSettings> {
  let result: PartialSettings = pick(base.settings, PROFILE_SETTINGS);
  // The layer the provider so far comes from.
  let from = base.source;
  for (const { name, source, settings } of [...layers].reverse()) {
    const { provider } = settings;
    if (provider !== undefined && provider !== result.provider) {
      if (result.model !== undefined && settings.model === undefined) {
        return {
          ok: false,
          error: `${name} names \`${provider}\`, but inherits \`${result.provider}\` from ${from}, so it must set its own \`model\`, one for \`${provider}\`.`,
        };
      }
      result = omit(result, PROVIDER_KEYS);
    }
    if (provider !== undefined) from = source;
    // A layer that names another engine leaves out the blocks of the one it inherits.
    const engine = settings.engine;
    if (engine !== undefined && engine !== engineOf(result)) {
      result = omit(
        result,
        PROVIDER_BLOCKS.filter((block) => BLOCK_ENGINES[block] !== engine),
      );
    }
    const { ollama, vllm, ...values } = pick(settings, PROFILE_SETTINGS);
    Object.assign(result, values);
    if (ollama !== undefined) result.ollama = { ...result.ollama, ...ollama };
    if (vllm !== undefined) result.vllm = { ...result.vllm, ...vllm };
  }
  return { ok: true, value: result };
}

/** The engine settings name, or their provider's default one. */
function engineOf(settings: PartialSettings): string | undefined {
  const provider = settings.provider ?? DEFAULTS.provider;
  const engine = PROVIDERS[provider]?.settings.engine?.default;
  return settings.engine ?? (typeof engine === "string" ? engine : undefined);
}

/** How errors name the layer at `index` of `resolveSettings`: where it comes from, capitalized. */
function layerSource(index: number): string {
  const source: string = LAYER_SOURCES[index] ?? `layer ${index + 1}`;
  return source.charAt(0).toUpperCase() + source.slice(1);
}

function merge(
  layers: readonly SettingsLayer[],
  defaults: PartialSettings = DEFAULTS,
): SettingsLayer {
  const merged: SettingsLayer = { ...defaults };
  for (const layer of [...layers].reverse()) {
    for (const [name, value] of Object.entries(layer)) {
      if (value !== undefined) Object.assign(merged, { [name]: value });
    }
  }
  return merged;
}

function pick(layer: PartialSettings, names: readonly string[]): PartialSettings {
  return Object.fromEntries(
    Object.entries(layer).filter(([name, value]) => value !== undefined && names.includes(name)),
  );
}

function omit<T extends PartialSettings>(layer: T, names: readonly string[]): T {
  return Object.fromEntries(Object.entries(layer).filter(([name]) => !names.includes(name))) as T;
}

/**
 * For the run's log: a line per layer of `resolveSettings` that a resolved value comes from,
 * with those values. Values are short and hold no secrets; settings never do. A list of
 * profiles shows their names. The values no line names are Codeman's defaults.
 */
export function settingSources(layers: readonly SettingsLayer[]): string[] {
  const named = new Set<string>();
  const show = (value: unknown) =>
    Array.isArray(value)
      ? `[${value.map((item: Profile | string) => (typeof item === "string" ? item : item.name)).join(", ")}]`
      : typeof value === "object" && value !== null
        ? `{${Object.entries(value)
            .map(([key, text]) => `${key}: ${text}`)
            .join(", ")}}`
        : String(value);
  return layers.flatMap((layer, index) => {
    const values = Object.entries(layer).filter(
      ([name, value]) => value !== undefined && !named.has(name),
    );
    if (values.length === 0) return [];
    for (const [name] of values) named.add(name);
    const source = LAYER_SOURCES[index] ?? `layer ${index + 1}`;
    return [`Settings from ${source}: ${values.map(([n, v]) => `${n}=${show(v)}`).join(", ")}.`];
  });
}

/**
 * Why settings do not fit their provider; undefined when they do. Settings without a model serve
 * no run, so only what their provider accepts is checked, not what it requires (choice 6 of the
 * plan for profiles that pick the tasks).
 */
function settingsProblem(settings: PartialSettings): string | undefined {
  const values = pick(settings, PROVIDER_SETTINGS);
  const model = settings.model ?? "";
  return providerProblem(
    {
      ...values,
      ...(settings.ollama === undefined ? {} : { ollama: settings.ollama }),
      ...(settings.vllm === undefined ? {} : { vllm: settings.vllm }),
      provider: settings.provider ?? DEFAULTS.provider,
      model,
    },
    model !== "",
  );
}
