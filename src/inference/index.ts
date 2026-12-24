import { checkoutFiles, gatewayArtifact } from "../action.ts";
import { E2E } from "../e2e.ts";
import type { RepositoryRef } from "../platform/types.ts";
import { isLogin, isPoolId, MAX_POOL_MEMBERS, type Pool, soloPool } from "../pool.ts";
import type { Runtime } from "../runtime/runtime.ts";
import {
  type GeneratorKind,
  isKind,
  isModelName,
  LIMIT_BOUNDS,
  MAX_TASKS,
  type Settings,
  type ToolSettings,
  type WarmPods,
} from "../settings.ts";
import { isMediaStage, MEDIA_STAGES } from "../stages.ts";
import { positiveNumber } from "../steps/common.ts";
import type { Store } from "../store/store.ts";
import type { ProviderAccounts } from "./budget.ts";
import { ENGINES } from "./engines.ts";
import type { PodGenerator } from "./generators.ts";
import { type GpuAccount, type GpuProvider, type HostKind, isHostKind } from "./gpu.ts";
import { HuggingFace, type ModelHub } from "./huggingface.ts";
import { podImage } from "./images.ts";
import { KIND_TIMEOUT_MS, type KindSources } from "./kinds.ts";
import { type OllamaSettings, ollamaEnvironment } from "./ollama.ts";
import { type OllamaModels, OllamaRegistry } from "./ollama-registry.ts";
import { OpenRouter, OpenRouterCatalog, OpenRouterProvider } from "./openrouter.ts";
import { Osv } from "./osv.ts";
import type { InferenceProvider } from "./provider.ts";
import {
  ACCOUNTS,
  accountOf,
  hostKinds,
  isHourlyAccount,
  isPodProvider,
  isProviderName,
  type PodProviderName,
  PROVIDERS,
} from "./providers.ts";
import { type PodReleases, StoredReleaseChecks } from "./resolution.ts";
import { Runpod } from "./runpod.ts";
import { Salad } from "./salad.ts";
import { PodInference, ServerlessInference } from "./selfhosted.ts";
import type { PodSpend } from "./spend.ts";
import {
  checkedVllm,
  type VllmSettings,
  vllmArguments,
  vllmContextLength,
  vllmProblems,
} from "./vllm.ts";

/**
 * Where a task's runs get their model, as `select` resolves it and the jobs after it read it
 * (its `inference` output). Holds no secret.
 */
export type InferenceChoice = (
  | { provider: "openrouter" }
  | PodChoice
  | (SelfHostedChoice & { provider: "runpod-serverless"; endpoint: string })
) &
  Budgeted;

/** A choice of a pod Codeman creates, on Runpod or on Salad. */
export type PodChoice = SelfHostedChoice & {
  provider: PodProviderName;
  gpu: string;
  podReuse: "task" | "run";
  /** The `ollama` settings, by key; absent without any. */
  ollama?: OllamaSettings | undefined;
  /** The `vllm` settings, by key; absent without any. */
  vllm?: VllmSettings | undefined;
  /**
   * The kinds of host the pod may run on, by preference (`hosts`); absent for the default,
   * `[secure]`, and from older choices.
   */
  hosts?: HostKind[] | undefined;
  /** The pod's priority (`priority`); absent for the provider's default, the highest. */
  priority?: string | undefined;
  /**
   * The whole percentage a pod starts below a cached context the GPU's memory bounded
   * (`fit-margin`); absent for the default, `DEFAULT_FIT_MARGIN`, and from older choices.
   */
  fitMargin?: number | undefined;
  /**
   * The most tasks the run's profile serves at once, which `num-parallel` defaults to on
   * images that apply Ollama settings (choices 5 and 6 of the plan for fitting Ollama to the
   * GPU); absent from older choices.
   */
  parallel?: number | undefined;
  /**
   * The batch the task runs in, whose pod it joins (decision 13 of the plan for GPU batches
   * across repositories); absent for a task of no batch, and from older choices.
   */
  batch?: string | undefined;
  /**
   * `in-order` when the organization's `warm-pods` keeps the profiles' order, which the pod's
   * hand-over at release follows; absent for the default, `first`, and from older choices.
   */
  warmPods?: "in-order" | undefined;
  /**
   * The generators the pod serves beside its model: its group's (decisions 4 and 5 of the plan
   * for generators). Absent without any, and from older choices.
   */
  generators?: PodGenerator[] | undefined;
  /**
   * The kinds of the run's tools that the agent's own pod serves, among its generators: `open-key`
   * gives them to its gateway, which prepares those generators for the run (decision 5 of the
   * plan for media stages in teams). Absent without any, and from older choices.
   */
  toolKinds?: GeneratorKind[] | undefined;
  /**
   * Set when the pod serves its generators only, with no language model: a tool's pod whose group
   * has no agent profile, or that is outside any group (decision 4 of the plan for generators).
   * `model` is then its first generator's, and no engine starts. Absent otherwise.
   */
  generatorsOnly?: true | undefined;
};

/**
 * The pod of some of the run's tools, which the agent's own instance does not serve: `open-key`
 * opens a run on it beside the agent's (decision 4 of the plan for generators, answered on
 * 2026-12-09).
 */
export interface ToolPodChoice {
  /** The tool profiles it serves in the run. */
  profiles: string[];
  /** Their kinds. */
  kinds: GeneratorKind[];
  /** The pod, as an agent's choice of it would be, without tools of its own. */
  pod: PodChoice & Budgeted;
}

/** Whether a choice's runs are served by a pod Codeman creates. */
export function onPod(choice: InferenceChoice): choice is PodChoice & Budgeted {
  return isPodProvider(choice.provider);
}

/** A choice whose model Codeman serves on rented GPUs. */
export type SelfHostedChoice = {
  engine: string;
  model: string;
  /** The pods its record lists whose billing is the task's alone, not those shared. */
  pods: string[];
};

/** What the key jobs need for the budgets, whichever provider serves the run. */
interface Budgeted {
  /** The profile the run uses; undefined for the top-level settings. */
  profile?: string | undefined;
  /**
   * The account of every provider the settings name: `openrouter`, `runpod` or `salad`; those
   * billed by the hour reconcile the organization's month.
   */
  accounts: string[];
  /**
   * What the task's record says it spent, which the ledger carries for a task that started
   * before it.
   */
  recorded: { spent: number };
  /**
   * The pool whose registry and accounts the run uses: its ID, and the members that agree on it
   * (choice 22 of the plan for GPU batches across repositories). Absent from older choices: the
   * organization alone.
   */
  pool?: Pool | undefined;
  /**
   * The run's batch key, and how many instances of it run at once, each serving at most `tasks`
   * tasks: pods on the pod providers, batches of runs on other providers (the plan for limiting
   * concurrent instances of a profile). Absent from older choices: no cap.
   */
  concurrency?: ChoiceConcurrency | undefined;
  /**
   * The pods of the run's tools outside the agent's instance, which `open-key` opens beside it.
   * Absent without any.
   */
  tools?: ToolPodChoice[] | undefined;
  /**
   * The kinds a media stage makes its files with, when only `tools` may serve them: `open-key`
   * warns when none of their pods opens, and the agent runs without them (decision 2 of the plan
   * for media stages in teams). Absent otherwise.
   */
  toolsNeed?: GeneratorKind[] | undefined;
}

/** A run's cap on the instances of its batch key. */
export interface ChoiceConcurrency {
  key: string;
  instances: number;
  tasks: number;
}

/** The task's choice of inference, from its resolved settings and its record. */
export function inferenceChoice(
  settings: Settings,
  record: {
    spent?: number | undefined;
    inference?: { pods: PodSpend[] } | undefined;
  } | null,
  options: {
    profile?: string | undefined;
    accounts?: readonly string[];
    /** The most tasks the run's profile serves at once (`mostTasks`). */
    parallel?: number | undefined;
    pool?: Pool | undefined;
    /** The batch of a pod's task. */
    batch?: string | undefined;
    /** The run's batch key, which its `concurrency` caps. */
    key?: string | undefined;
    /** The organization's `warm-pods`. */
    warmPods?: WarmPods | undefined;
    /** The generators of the agent's group, on a pod (`RunSettings.generators`). */
    generators?: readonly { kind: GeneratorKind; model: string }[] | undefined;
    /** The agent's tools (`RunSettings.tools`): those on pods of their own get `tools`. */
    tools?: readonly ToolSettings[] | undefined;
    /** The run's stage, whose tools a media stage needs (`toolsNeed`). */
    stage?: string | undefined;
  } = {},
): InferenceChoice {
  const budgeted: Budgeted = {
    ...(options.profile ? { profile: options.profile } : {}),
    accounts: [...new Set([accountOf(settings.provider), ...(options.accounts ?? [])])],
    recorded: { spent: record?.spent ?? 0 },
    ...(options.pool ? { pool: options.pool } : {}),
    ...(options.key === undefined
      ? {}
      : {
          concurrency: {
            key: options.key,
            instances: settings.concurrency,
            tasks: options.parallel ?? 1,
          },
        }),
    ...toolPods(options.tools ?? [], options),
  };
  if (settings.provider === "openrouter") return { provider: "openrouter", ...budgeted };
  const common = {
    engine: settings.engine ?? "",
    model: settings.model,
    pods: record?.inference?.pods.filter((pod) => !pod.shared).map((pod) => pod.id) ?? [],
    ...budgeted,
  };
  if (settings.provider === "runpod-serverless") {
    return { ...common, provider: "runpod-serverless", endpoint: settings.endpoint ?? "" };
  }
  return {
    ...common,
    provider: settings.provider,
    gpu: settings.gpu ?? "",
    podReuse: settings["pod-reuse"] === "run" ? "run" : "task",
    ...(settings.ollama && Object.keys(settings.ollama).length > 0
      ? { ollama: settings.ollama }
      : {}),
    ...(settings.vllm && Object.keys(settings.vllm).length > 0 ? { vllm: settings.vllm } : {}),
    ...podPlacement(settings),
    ...podFitMargin(settings),
    ...(options.parallel === undefined ? {} : { parallel: options.parallel }),
    ...(options.batch === undefined ? {} : { batch: options.batch }),
    ...(options.warmPods === "in-order" ? { warmPods: "in-order" as const } : {}),
    ...(options.generators && options.generators.length > 0
      ? { generators: options.generators.map(({ kind, model }) => ({ kind, model })) }
      : {}),
    ...sharedToolKinds(options.tools ?? [], options.generators ?? []),
  };
}

/** The kinds of the tools the agent's own pod serves, among its generators (`toolKinds`). */
function sharedToolKinds(
  tools: readonly ToolSettings[],
  generators: readonly { kind: GeneratorKind }[],
): Pick<PodChoice, "toolKinds"> {
  const kinds = [
    ...new Set(
      tools
        .filter((tool) => tool.shared && generators.some(({ kind }) => kind === tool.kind))
        .map((tool) => tool.kind),
    ),
  ];
  return kinds.length > 0 ? { toolKinds: kinds } : {};
}

/**
 * The pods of the tools the agent's instance does not serve, one per pod: the tools of a group
 * share its pod. With `toolsNeed` when a media stage's kinds are served only there.
 */
function toolPods(
  tools: readonly ToolSettings[],
  options: { pool?: Pool | undefined; warmPods?: WarmPods | undefined; stage?: string | undefined },
): Pick<Budgeted, "tools" | "toolsNeed"> {
  const pods = new Map<string, ToolPodChoice>();
  for (const tool of tools) {
    const { pod } = tool;
    if (tool.shared || !pod) continue;
    const known = pods.get(pod.profile);
    if (known) {
      known.profiles.push(tool.profile);
      if (!known.kinds.includes(tool.kind)) known.kinds.push(tool.kind);
      continue;
    }
    const choice = inferenceChoice(pod.settings, null, {
      profile: pod.profile,
      accounts: [accountOf(pod.settings.provider)],
      parallel: pod.parallel,
      pool: options.pool,
      key: pod.key,
      warmPods: options.warmPods,
      generators: pod.generators,
    });
    if (!onPod(choice)) continue;
    pods.set(pod.profile, {
      profiles: [tool.profile],
      kinds: [tool.kind],
      pod: { ...choice, ...(pod.primary ? {} : { generatorsOnly: true as const }) },
    });
  }
  if (pods.size === 0) return {};
  const needed: readonly GeneratorKind[] = isMediaStage(options.stage)
    ? MEDIA_STAGES[options.stage]
    : [];
  const served = (kind: GeneratorKind) => tools.some((tool) => tool.shared && tool.kind === kind);
  const podsServe = [...pods.values()].some(({ kinds }) =>
    kinds.some((kind) => needed.includes(kind)),
  );
  return {
    tools: [...pods.values()],
    ...(podsServe && !needed.some(served) ? { toolsNeed: [...needed] } : {}),
  };
}

/**
 * Where a pod's settings place it, when not their provider's defaults: its `hosts`, and its
 * `priority`. Defaults are left out, so that choices, and pods' settings, stay as before them.
 */
function podPlacement(settings: Settings): { hosts?: HostKind[]; priority?: string } {
  const specs = PROVIDERS[settings.provider].settings;
  const { hosts, priority } = settings;
  return {
    ...(hosts !== undefined && hosts !== specs.hosts?.default ? { hosts: hostKinds(hosts) } : {}),
    ...(priority !== undefined && priority !== specs.priority?.default ? { priority } : {}),
  };
}

/**
 * A pod's `fit-margin`, when not its provider's default: left out otherwise, so that choices and
 * pods' settings stay as before it.
 */
function podFitMargin(settings: Settings): { fitMargin?: number } {
  const margin = settings["fit-margin"];
  const fallback = PROVIDERS[settings.provider].settings["fit-margin"]?.default;
  return margin === undefined || margin === fallback ? {} : { fitMargin: margin };
}

/** A batch's ID: the workflow run and attempt that formed it, and its place among them. */
export function isBatchId(text: string): boolean {
  return /^\d+-\d+-\d+$/.test(text);
}

/**
 * The pool a choice names, which must include the repository's owner; the owner alone for a
 * choice without one.
 */
export function choicePool(choice: InferenceChoice, owner: string): Pool {
  const pool = choice.pool ?? soloPool(owner);
  if (!pool.members.includes(owner.toLowerCase())) {
    throw new Error(`The inference input names pool ${pool.id}, without ${owner.toLowerCase()}.`);
  }
  return pool;
}

/** The `inference` input; empty, as from older workflow files, is OpenRouter. */
export function parseInferenceChoice(text: string): InferenceChoice {
  if (text.trim() === "") {
    return { provider: "openrouter", accounts: ["openrouter"], recorded: zero() };
  }
  const choice = JSON.parse(text) as InferenceChoice;
  const amount = (value: unknown) => typeof value === "number" && Number.isFinite(value);
  const budgeted =
    isProviderName(choice.provider) &&
    Array.isArray(choice.accounts) &&
    choice.accounts.every((name) => typeof name === "string" && name !== "") &&
    amount(choice.recorded?.spent) &&
    (choice.profile === undefined || typeof choice.profile === "string") &&
    (choice.pool === undefined || validPool(choice.pool)) &&
    (choice.concurrency === undefined || validConcurrency(choice.concurrency));
  if (!budgeted) throw new Error("The inference input is not a valid choice.");
  if (choice.tools !== undefined) validToolPods(choice.tools);
  const generatorKinds = (kinds: unknown) =>
    Array.isArray(kinds) &&
    kinds.length > 0 &&
    kinds.every((kind) => typeof kind === "string" && isKind(kind) && kind !== "text");
  if (choice.toolsNeed !== undefined && !generatorKinds(choice.toolsNeed)) {
    throw new Error("The inference input is not a valid choice.");
  }
  const toolKinds: unknown = (choice as { toolKinds?: unknown }).toolKinds;
  if (toolKinds !== undefined && !generatorKinds(toolKinds)) {
    throw new Error("The inference input is not a valid choice.");
  }
  if (choice.provider === "openrouter") return choice;
  const valid =
    typeof choice.model === "string" &&
    ENGINES[choice.engine] !== undefined &&
    Array.isArray(choice.pods) &&
    (onPod(choice) ? typeof choice.gpu === "string" : typeof choice.endpoint === "string");
  if (!valid) throw new Error("The inference input is not a valid choice.");
  if (onPod(choice)) {
    // The pod's environment comes from them: only the keys and values the lists take.
    for (const [block, check] of [
      [choice.ollama, ollamaEnvironment],
      [choice.vllm, vllmArguments],
    ] as const) {
      if (block === undefined) continue;
      const value: unknown = block;
      const strings =
        typeof value === "object" &&
        value !== null &&
        !Array.isArray(value) &&
        Object.values(value).every((text) => typeof text === "string");
      if (!strings) throw new Error("The inference input is not a valid choice.");
      check(block);
    }
  }
  if (
    onPod(choice) &&
    choice.batch !== undefined &&
    (typeof choice.batch !== "string" || !isBatchId(choice.batch))
  ) {
    throw new Error("The inference input is not a valid choice.");
  }
  if (onPod(choice)) {
    const { hosts, priority } = choice;
    const listed =
      hosts === undefined ||
      (Array.isArray(hosts) &&
        hosts.length > 0 &&
        new Set(hosts).size === hosts.length &&
        hosts.every((host) => typeof host === "string" && isHostKind(host)));
    const values = PROVIDERS[choice.provider].settings.priority?.values ?? [];
    if (!listed || (priority !== undefined && !values.includes(priority))) {
      throw new Error("The inference input is not a valid choice.");
    }
  }
  if (onPod(choice) && choice.fitMargin !== undefined) {
    const { fitMargin } = choice;
    const most = LIMIT_BOUNDS["fit-margin"]?.max ?? 0;
    if (!Number.isInteger(fitMargin) || fitMargin < 0 || fitMargin > most) {
      throw new Error("The inference input is not a valid choice.");
    }
  }
  if (onPod(choice) && choice.warmPods !== undefined && choice.warmPods !== "in-order") {
    throw new Error("The inference input is not a valid choice.");
  }
  if (onPod(choice) && choice.generators !== undefined) {
    const generators: unknown = choice.generators;
    const valid =
      Array.isArray(generators) &&
      generators.length > 0 &&
      generators.every((one: Partial<Record<string, unknown>> | null) => {
        const { kind, model } = one ?? {};
        return (
          typeof model === "string" &&
          isModelName(model) &&
          typeof kind === "string" &&
          isKind(kind) &&
          kind !== "text"
        );
      });
    if (!valid) throw new Error("The inference input is not a valid choice.");
  }
  if (onPod(choice) && choice.generatorsOnly !== undefined) {
    if (choice.generatorsOnly !== true || !choice.generators) {
      throw new Error("The inference input is not a valid choice.");
    }
  }
  if (onPod(choice) && choice.parallel !== undefined) {
    const { parallel } = choice;
    if (!Number.isInteger(parallel) || parallel < 1 || parallel > MAX_TASKS) {
      throw new Error("The inference input is not a valid choice.");
    }
  }
  return choice;
}

/** The tools' pods as a choice carries them: each a pod's choice with generators, and no tools. */
function validToolPods(value: unknown): void {
  const invalid = () => new Error("The inference input is not a valid choice.");
  if (!Array.isArray(value) || value.length === 0) throw invalid();
  for (const one of value as (Partial<ToolPodChoice> | null)[]) {
    const { profiles, kinds, pod } = one ?? {};
    const listed =
      Array.isArray(profiles) &&
      profiles.length > 0 &&
      profiles.every((name) => typeof name === "string" && name !== "") &&
      Array.isArray(kinds) &&
      kinds.length > 0 &&
      kinds.every((kind: unknown) => typeof kind === "string" && isKind(kind) && kind !== "text");
    if (!listed || typeof pod !== "object" || pod === null) throw invalid();
    if (pod.tools !== undefined || pod.toolsNeed !== undefined) throw invalid();
    const parsed = parseInferenceChoice(JSON.stringify(pod));
    if (!onPod(parsed) || !parsed.generators) throw invalid();
  }
}

/** A cap as a choice carries it: a batch key, and counts from 1 to `MAX_TASKS`. */
function validConcurrency(value: unknown): boolean {
  const cap = value as Partial<ChoiceConcurrency> | null;
  const count = (number: unknown) =>
    Number.isInteger(number) && (number as number) >= 1 && (number as number) <= MAX_TASKS;
  return (
    typeof cap?.key === "string" &&
    /^[0-9a-f]{16}$/.test(cap.key) &&
    count(cap.instances) &&
    count(cap.tasks)
  );
}

/** A pool as a choice carries it: its ID, and some of its members, by their lowercase logins. */
function validPool(value: unknown): boolean {
  const pool = value as Partial<Pool> | null;
  const members = pool?.members;
  return (
    typeof pool?.id === "string" &&
    isPoolId(pool.id) &&
    Array.isArray(members) &&
    members.length > 0 &&
    members.length <= MAX_POOL_MEMBERS &&
    members.every(
      (member) =>
        typeof member === "string" &&
        isLogin(member) &&
        member === member.toLowerCase() &&
        pool.id?.split("+").includes(member),
    )
  );
}

function zero(): Budgeted["recorded"] {
  return { spent: 0 };
}

/** The GPU cloud of an account that rents GPUs, with what opens the account. */
export function gpuProvider(account: string, settings: GpuAccount): GpuProvider {
  const { key } = settings;
  // The e2e build reaches the fakes (src/e2e.ts); the published build, the providers.
  if (account === "runpod") return E2E ? E2E.gpu(new Runpod(key, E2E.fetch)) : new Runpod(key);
  if (account === "salad") {
    return E2E ? E2E.gpu(new Salad(settings, E2E.fetch)) : new Salad(settings);
  }
  throw new Error(`Unknown GPU account "${account}".`);
}

/**
 * What opens a GPU account, from the key job's inputs: its key, required, and the values that
 * name its resources, such as Salad's organization and project, each required too.
 */
export function gpuAccount(runtime: Runtime, account: string): GpuAccount {
  const found = ACCOUNTS[account];
  if (!found) throw new Error(`Unknown GPU account "${account}".`);
  const settings: GpuAccount = { key: runtime.input(found.input, { required: true }) };
  for (const { field, input, variable } of found.variables ?? []) {
    const value = runtime.input(input).trim();
    if (value === "") {
      throw new Error(
        `The run's ${account} account needs \`${variable}\`, which the workflow passes as \`${input}\`: add it to the repository's or the organization's variables.`,
      );
    }
    settings[field] = value;
  }
  return settings;
}

/**
 * The inference provider a key job uses, with the credentials of its inputs; pods use the pod
 * registry in Codeman's store.
 */
export function inferenceProvider(runtime: Runtime, store: () => Store): InferenceProvider {
  const choice = parseInferenceChoice(runtime.input("inference"));
  if (choice.provider === "openrouter") {
    return openRouterProvider(runtime, runtime.input("management-key", { required: true }));
  }
  return keyJobSelfHosted(runtime, store, choice);
}

/**
 * The provider of a tool's pod outside the agent's instance (`InferenceChoice.tools`), with the
 * key job's credentials for that pod's GPU account.
 */
export function toolPodInference(
  runtime: Runtime,
  store: () => Store,
  choice: PodChoice & InferenceChoice,
): InferenceProvider {
  return keyJobSelfHosted(runtime, store, choice);
}

/** Self-hosted inference for a key job's choice, with its inputs' credentials. */
function keyJobSelfHosted(
  runtime: Runtime,
  store: () => Store,
  choice: Exclude<InferenceChoice, { provider: "openrouter" }>,
): InferenceProvider {
  return selfHosted(choice, runtime.repository, {
    account: gpuAccount(runtime, accountOf(choice.provider)),
    image: podImage(choice.engine, runtime.input("pod-image")),
    usage: runtime.input("gateway-usage"),
    store,
    fetch: E2E?.fetch,
    // The e2e jobs reach only fakes: without a fake of Ollama's registry, no estimate is tried.
    ...(E2E && !E2E.endpoints.ollamaRegistry
      ? {
          ollamaModels: {
            model: async () => ({ unknown: "the e2e suite fakes no Ollama registry" }),
          },
        }
      : {}),
  });
}

/**
 * Where a job reads its profiles' kinds (`Kinds`): OpenRouter's catalog, Hugging Face's Hub and
 * Ollama's registry, each public and read without a key, each request within `KIND_TIMEOUT_MS`.
 */
export function kindSources(): KindSources {
  const options = { timeoutMs: KIND_TIMEOUT_MS };
  return {
    openrouter: new OpenRouterCatalog(E2E?.fetch, options),
    hub: new HuggingFace(E2E?.fetch, options),
    // The e2e jobs reach only fakes: without a fake of Ollama's registry, its models are the
    // suite's language models.
    ollama:
      E2E && !E2E.endpoints.ollamaRegistry
        ? { capabilities: async () => ["completion"] }
        : new OllamaRegistry(E2E?.fetch, options),
  };
}

function openRouterProvider(runtime: Runtime, managementKey: string): OpenRouterProvider {
  return new OpenRouterProvider(new OpenRouter(managementKey, E2E?.fetch), runtime.repository, () =>
    positiveNumber(runtime, "key-expiry-hours"),
  );
}

/** The providers' accounts that the budgets read, with the key jobs' credentials. */
export function providerAccounts(runtime: Runtime): ProviderAccounts {
  const credential = (name: string) => {
    const found = ACCOUNTS[name];
    if (!found) throw new Error(`Unknown account "${name}".`);
    return { ...found, key: runtime.input(found.input) };
  };
  return {
    missing: (name) => {
      const { key, secret, variables = [] } = credential(name);
      if (key === "") return secret;
      return variables.find(({ input }) => runtime.input(input).trim() === "")?.variable;
    },
    taskCosts: async (task) => {
      const { key } = credential("openrouter");
      return key === "" ? undefined : openRouterProvider(runtime, key).taskCosts(task);
    },
    billedHours: async (name, start, end) => {
      const gpu = isHourlyAccount(name)
        ? gpuProvider(name, { key: credential(name).key })
        : undefined;
      if (!gpu?.billedHours) throw new Error(`${name} has no hourly billing.`);
      return gpu.billedHours(start, end);
    },
  };
}

/** Self-hosted inference for a choice, with what opens the account and the jobs' other inputs. */
export function selfHosted(
  choice: Exclude<InferenceChoice, { provider: "openrouter" }>,
  repository: RepositoryRef,
  inputs: {
    account: GpuAccount;
    image: string;
    usage: string;
    store: () => Store;
    gpu?: GpuProvider;
    /** For tests and the e2e build: the gateways' fetch, and where vLLM's models are checked. */
    fetch?: typeof fetch;
    hub?: ModelHub;
    /** Where an Ollama pod's model is read for the estimate of its fit: Ollama's registry by default. */
    ollamaModels?: OllamaModels;
    /**
     * For tests: what a pod runs and how it is checked. By default, the action's gateway, OSV.dev
     * and the release checks in Codeman's store.
     */
    releases?: PodReleases;
  },
): InferenceProvider {
  const gpu = inputs.gpu ?? gpuProvider(accountOf(choice.provider), inputs.account);
  const engine = ENGINES[choice.engine];
  if (!engine) throw new Error(`Unknown engine "${choice.engine}".`);
  const common = { model: choice.model, engine, pods: choice.pods };
  if (onPod(choice)) {
    const store = inputs.store();
    return new PodInference(
      {
        ...common,
        gpuType: choice.gpu,
        image: inputs.image,
        reuse: choice.podReuse,
        ollama: ollamaEnvironment(choice.ollama),
        ...(choice.engine === "vllm" ? { vllm: checkedVllm(choice.vllm) } : {}),
        ...(choice.hosts ? { hosts: choice.hosts } : {}),
        ...(choice.priority ? { priority: choice.priority } : {}),
        ...(choice.fitMargin !== undefined ? { fitMargin: choice.fitMargin } : {}),
        parallel: choice.parallel,
        batch: choice.batch,
        ...(choice.generators ? { generators: choice.generators } : {}),
        ...(choice.generatorsOnly ? { generatorsOnly: true } : {}),
        ...(choice.concurrency
          ? { concurrency: { key: choice.concurrency.key, pods: choice.concurrency.instances } }
          : {}),
      },
      {
        repository,
        gpu,
        account: inputs.account,
        store,
        pool: choicePool(choice, repository.owner),
        ...(inputs.fetch ? { fetch: inputs.fetch } : {}),
        ...(inputs.hub ? { hub: inputs.hub } : {}),
        ...(inputs.ollamaModels ? { ollamaModels: inputs.ollamaModels } : {}),
        releases: inputs.releases ?? {
          gateway: () => gatewayArtifact(),
          osv: new Osv(inputs.fetch),
          cache: new StoredReleaseChecks(store),
          generators: () => ({ ...checkoutFiles(), fetch: inputs.fetch }),
        },
      },
    );
  }
  return new ServerlessInference(
    {
      ...common,
      endpoint: choice.endpoint,
      engineProblems: vllmProblems,
      contextLength: vllmContextLength,
    },
    gpu,
    { usage: inputs.usage },
  );
}
