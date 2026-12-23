import { createHmac, randomBytes } from "node:crypto";
import { usd } from "../budget.ts";
import { type BootstrapArtifacts, bootstrapCommand, podBootstrap } from "../gateway/bootstrap.ts";
import {
  estimateMessage,
  estimateOllama,
  estimateVllm,
  type FitEstimate,
} from "../gateway/estimate.ts";
import { FLOOR_CONTEXT } from "../gateway/fit.ts";
import { type EndedRun, GATEWAY_VERSION, sha256 } from "../gateway/gateway.ts";
import { type FitReport, GATEWAY_PORT } from "../gateway/pod.ts";
import type { GatewayUsage, Span } from "../gateway/usage.ts";
import type { VllmFitReport } from "../gateway/vllm.ts";
import type { RepositoryRef } from "../platform/types.ts";
import { type Pool, soloPool } from "../pool.ts";
import type { Log } from "../runtime/runtime.ts";
import { LAYOUT, repositoryName } from "../store/layout.ts";
import type { Store } from "../store/store.ts";
import type { InferenceEngine } from "./engine.ts";
import {
  FAMILY_DISK_GB,
  GENERATORS_MIN_CUDA,
  GENERATORS_PEAK_VARIABLE,
  GENERATORS_SWAP_VARIABLE,
  GENERATORS_VARIABLE,
  HOST_MEMORY_VARIABLE,
  VLLM_SWAP_VARIABLE,
  VLLM_WEIGHTS_VARIABLE,
} from "./generator-manifest.ts";
import {
  GENERATOR_IDLE,
  GENERATOR_PEAKS,
  generatorsAlone,
  type PodGenerator,
  servicesFit,
} from "./generators.ts";
import {
  compareCuda,
  DEFAULT_HOSTS,
  endpointProblems,
  FitRefused,
  type GpuAccount,
  type GpuProvider,
  type HostKind,
  MAX_REALLOCATIONS,
  type Pod,
  type PodHost,
  type PodSpec,
  PodStartFailure,
  type PodStatus,
  PodUnavailable,
  podCost,
  type ServerlessHost,
  waitUntilReady,
} from "./gpu.ts";
import { type HostEngine, podHostMemory } from "./host-memory.ts";
import { HuggingFace, type ModelHub } from "./huggingface.ts";
import { imageBytes } from "./images.ts";
import { IMAGES_WITHOUT_OLLAMA_SETTINGS, OLLAMA_VERSION, SINGLE_RUN_IMAGES } from "./ollama.ts";
import { type OllamaModels, OllamaRegistry } from "./ollama-registry.ts";
import {
  ConcurrencyReached,
  type InferenceProvider,
  type OpenedRun,
  OpenFailure,
  type PodEvent,
  type PodLife,
  ProfileUnavailable,
  type RunRequest,
  type RunUsage,
} from "./provider.ts";
import { DEFAULT_FIT_MARGIN } from "./providers.ts";
import {
  type Change,
  CREATE_LEASE_MS,
  heldBy,
  type Lease,
  POOL_HOLDER,
  type PodDescription,
  PodRegistry,
  type RegisteredPod,
  registered,
  UNAVAILABLE,
} from "./registry.ts";
import { type PodReleases, type Resolution, resolvePod } from "./resolution.ts";
import { VLLM_MIN_CUDA } from "./vllm.ts";

/**
 * How long a new pod has to pull its image and model and serve it; on a provider that moves a pod
 * off a slow node (`PodHost.reallocate`), counted again from each move.
 */
export const START_MINUTES = 25;
/**
 * How long a new pod may wait for the provider to give it a machine, before the run falls back to
 * the next profile (decision 4 of the plan for falling back to the next profile).
 */
export const ALLOCATION_MINUTES = 10;
/**
 * The gateway's own start limit, `CODEMAN_START_BY`, in minutes from the pod's creation: on a
 * provider that moves a pod off a slow node, the latest `START_MINUTES` can end, each move made
 * before the start's deadline of the node before, which counts again from it. Such a pod also
 * gets `CODEMAN_START_WITHIN_MINUTES`, `START_MINUTES` from its container's start.
 */
export function startByMinutes(host: Pick<PodHost, "reallocate">): number {
  return host.reallocate ? START_MINUTES * (1 + MAX_REALLOCATIONS) : START_MINUTES;
}
/** How long a kept pod waits for a task's next run, and a task's keep lease lasts. */
export const KEPT_IDLE_MINUTES = 15;
/** A run whose agent sends no request for this long has lost it. */
export const RUN_IDLE_MINUTES = 30;
/** How often a task waiting for another to create the pod of its settings looks again. */
export const CLAIM_POLL_MS = 10_000;
/**
 * The start of the registry's reason for a pod whose gateway reported its start failed, before
 * the failure's message: the tasks that joined the pod read it there once the pod is gone.
 */
const START_FAILED = "its start failed: ";
/** Claims a task makes before it gives up: its waits for a creation lease, and pods it could not join. */
const CLAIMS = Math.ceil(CREATE_LEASE_MS / CLAIM_POLL_MS) + 10;
/** Container disk of a pod, in GB: the model and Ollama's image; the least a vLLM pod gets. */
const DISK_GB = 80;
/** A vLLM pod's disk beside the model's weights, in GB: vLLM's image, unpacked, and its caches. */
const VLLM_BASE_DISK_GB = 40;
/** Room a vLLM pod's disk leaves beyond the model's weights, as a share of them. */
const VLLM_DISK_SPARE = 0.25;
/**
 * Shared memory a vLLM pod asks for, in GB, where the provider sets it per container: vLLM's
 * Docker guide runs it with the host's (`--ipc=host`), and Salad's default is 64 MB.
 */
const VLLM_SHARED_MEMORY_GB = 8;
/** Billing is read this far back; older pods have left the spend table's refreshed rows. */
const BILLING_DAYS = 30;
/** Tries of `/admin/end` at a run's close, and the wait between two. */
export const END_ATTEMPTS = 3;
export const END_RETRY_MS = 5_000;

/** What a task's self-hosted runs use, as `select` resolved it from the settings. */
export interface SelfHostedSettings {
  /** The engine's model name. */
  model: string;
  engine: InferenceEngine;
  /** The pods the task's record lists, whose billing refreshes its spend. */
  pods: readonly string[];
}

export interface PodSettings extends SelfHostedSettings {
  gpuType: string;
  /**
   * The pod image, by digest: the engine's official one from the catalog, or the `pod-image`
   * input's for Ollama.
   */
  image: string;
  /**
   * What the pod's bootstrap downloads and runs (src/gateway/bootstrap.ts): Node.js and the
   * gateway, by URL and SHA-256. `open` resolves it before it computes the settings key; the
   * settings a provider is given leave it undefined.
   */
  bootstrap?: BootstrapArtifacts | undefined;
  /** `task`: a pod serves the next runs on its settings too; `run`: it ends with its runs. */
  reuse: "task" | "run";
  /**
   * The Ollama server's variables from the `ollama` settings, such as `{ OLLAMA_NUM_PARALLEL:
   * "4" }`, sorted (`ollamaEnvironment`); none when undefined or empty.
   */
  ollama?: Readonly<Record<string, string>> | undefined;
  /**
   * The vLLM settings, by key, such as `{ "tool-call-parser": "qwen3_xml" }`, sorted
   * (`checkedVllm`); with the engine `vllm` only.
   */
  vllm?: Readonly<Record<string, string>> | undefined;
  /**
   * The most tasks the run's profile serves at once, which `num-parallel` defaults to on images
   * that fit the model to the GPU (choices 5 and 6 of the plan for fitting Ollama to the GPU), and
   * `max-num-seqs` with vLLM.
   */
  parallel?: number | undefined;
  /** The batch the task runs in, whose pod it joins first. */
  batch?: string | undefined;
  /**
   * The kinds of host the pod may run on, by preference (decision 1 of the plan for Salad pods);
   * `DEFAULT_HOSTS` when undefined.
   */
  hosts?: readonly HostKind[] | undefined;
  /** The pod's priority, as its provider names it; the provider's highest when undefined. */
  priority?: string | undefined;
  /**
   * The whole percentage the pod starts below a cached context that the GPU's memory bounded
   * (`fit-margin`); `DEFAULT_FIT_MARGIN` when undefined.
   */
  fitMargin?: number | undefined;
  /**
   * The run's batch key, and how many live pods of it may run at once (decision 4 of the plan
   * for limiting concurrent instances of a profile); undefined: no cap.
   */
  concurrency?: { key: string; pods: number } | undefined;
  /**
   * The generators the pod serves beside its model: its group's (decisions 4 and 5 of the plan
   * for generators). None when undefined or empty.
   */
  generators?: readonly PodGenerator[] | undefined;
  /**
   * How vLLM swaps with the generators on a group's pod whose services swap: put to sleep at
   * level 1 when the host's memory holds it when undefined, or stopped and started again with
   * `restart`. Only the live checks set it, to measure the restart (decision 6 of the plan for
   * generators, step 19); no setting names it.
   */
  vllmSwap?: "restart" | undefined;
  /**
   * Set when the pod serves its generators only, with no language model: a tool's pod outside
   * the agent's instance whose group has no agent profile (decision 4 of the plan for
   * generators). `model` is its first generator's, and the gateway starts no engine.
   */
  generatorsOnly?: true | undefined;
}

/** The pod's `CODEMAN_ENGINE` when it serves its generators only: the gateway starts no engine. */
export const NO_ENGINE = "none";

/** Whether pod settings serve their model with vLLM. */
function onVllm(settings: Pick<PodSettings, "engine">): boolean {
  return settings.engine.name === "vllm";
}

/**
 * The vLLM settings a pod gets: `max-num-seqs` defaults to the most tasks the run's profile
 * serves, and the settings' own win (decision 3 of the plan for vLLM on pods). Sorted by key.
 */
export function podVllm(settings: Pick<PodSettings, "vllm" | "parallel">): Record<string, string> {
  const derived =
    settings.parallel === undefined ? {} : { "max-num-seqs": String(settings.parallel) };
  return Object.fromEntries(
    Object.entries({ ...derived, ...settings.vllm }).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    ),
  );
}

/**
 * A vLLM pod's container disk, in GB: its model's weights with room to spare, and vLLM's image
 * and caches; 80 GB at least (decision 10 of the plan for vLLM on pods).
 */
export function vllmDiskGb(weightsBytes: number): number {
  return Math.max(
    DISK_GB,
    Math.ceil((weightsBytes / 1e9) * (1 + VLLM_DISK_SPARE) + VLLM_BASE_DISK_GB),
  );
}

/** What `close` needs to find a pod run again. Travels in plain text between jobs. */
export interface PodHandle {
  mode: "pod";
  podId: string;
  /** Names the pod's admin token, which only the account key derives, and its registry document. */
  nonce: string;
  url: string;
  /** When the run's cost started: a new pod's creation, or a kept pod's new run. */
  start: number;
  /** When the pod was created; its whole life counts in the task's spend. */
  created?: number | undefined;
  /**
   * When the provider began billing the pod, as the run saw it once the pod served: on Salad, its
   * instance's start of `running`, after its allocation and image download, which Salad does not
   * bill. A run whose `start` is earlier counts from it on the gateway, and `close` counts from it
   * while the provider still reports the same, else from `start` (decision 5 of the plan for Salad
   * pods, and decision 1 of the plan to count Salad pods as Salad bills them). Absent on other
   * providers' pods, and when the provider could not tell.
   */
  billedFrom?: number | undefined;
  pricePerSecond: number;
  /**
   * What the run may spend, in USD, which caps its cost on a shared pod when the gateway does not
   * report it; none in handles from before it.
   */
  limit?: number | undefined;
  reuse: "task" | "run";
  /** The task's lease in the pod registry: `owner/name#7`. */
  holder: string;
  /**
   * A team's agent, by its stage: its run lease and its run on the gateway are its own, under its
   * task's one seat (decision 35 of the team mode plan). Absent outside teams.
   */
  agent?: string | undefined;
  /**
   * On a pod that serves several tasks: the task's seat on the pod, which names its runs on the
   * gateway, and its token's hash, which names this run. The hash of 32 random bytes tells
   * nothing of the token.
   */
  shared?: { task: string; tokenSha256: string } | undefined;
  /** Set when the pod's model reads images, which the agent job tells the harness. */
  vision?: true | undefined;
}

/** A task's name in the pod registry, across the organization's repositories: `owner/name#7`. */
export function leaseHolder(repository: RepositoryRef, task: string): string {
  return `${repositoryName(repository)}#${task}`;
}

/** Whether the image's gateway serves one run at a time, as before shared pods. */
export function servesOneRun(image: string): boolean {
  return SINGLE_RUN_IMAGES.has(image);
}

/**
 * Whether the image's gateway applies Ollama settings and fits the model to the GPU: every image
 * but those pinned before Ollama settings (choice 6 of the plan for fitting Ollama to the GPU).
 */
export function fitsTheGpu(image: string): boolean {
  return !IMAGES_WITHOUT_OLLAMA_SETTINGS.has(image);
}

/**
 * The Ollama variables a pod gets: on an image that fits the model to the GPU, `num-parallel`
 * defaults to the most tasks the run's profile serves, and the settings' own win; on an older
 * image, the settings' own only, which it refuses. Sorted by variable.
 */
export function podOllama(
  settings: Pick<PodSettings, "ollama" | "parallel" | "image">,
): Record<string, string> {
  const own = settings.ollama ?? {};
  const derived =
    fitsTheGpu(settings.image) && settings.parallel !== undefined
      ? { OLLAMA_NUM_PARALLEL: String(settings.parallel) }
      : {};
  const variables = { ...derived, ...own };
  return Object.fromEntries(
    Object.entries(variables).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}

/**
 * How a group's pod's services share its GPU, as `open-key` decided before any pod (decision 6 of
 * the plan for generators): whether they swap, and, when they coexist beside an engine, the sum of
 * the generators' peaks its gateway keeps free (step 26).
 */
interface Services {
  swaps: boolean;
  peakBytes?: number;
}

/**
 * The key of a pod's settings in the cache of fits (choice 9 of the plan for fitting Ollama to
 * the GPU): the image, the model, the GPU type, and every Ollama variable but the context
 * length, which the cache stands in for. A group's pod whose services coexist adds the memory it
 * keeps for its generators (`coexistPeakBytes`), which shrinks its context; the others keep
 * their key.
 */
export function fitKey(
  settings: Pick<PodSettings, "image" | "model" | "gpuType" | "ollama"> &
    Partial<Pick<PodSettings, "engine" | "vllm">>,
  coexistPeakBytes?: number,
): string {
  // A vLLM pod's: its engine and every vLLM setting but the context (decision 9 of the plan for
  // vLLM on pods).
  const variables =
    settings.engine && onVllm({ engine: settings.engine })
      ? [
          "engine vllm",
          ...vllmValues(settings).filter((value) => !value.startsWith("max-model-len=")),
        ]
      : ollamaVariables(settings).filter(
          (variable) => !variable.startsWith("OLLAMA_CONTEXT_LENGTH="),
        );
  const peak = coexistPeakBytes === undefined ? [] : [`generators-peak ${coexistPeakBytes}`];
  return sha256(
    [settings.image, settings.model, settings.gpuType, ...variables, ...peak].join("\n"),
  ).slice(0, 32);
}

/** The step of a context that a margin reduces: vLLM's and Ollama's contexts take any. */
const MARGIN_STEP = 1024;

/**
 * The context a pod starts with from a cached one (the plan to leave a margin on cached fits):
 * `margin` percent below it, in multiples of 1024 tokens, when the GPU's memory bounded it: below
 * the model's own context, or with none recorded. Never below the floor of 64000 tokens, nor
 * above the cached context. See docs/settings/pod-engines.md#the-margin.
 */
export function marginContext(
  cached: number,
  modelContext: number | undefined,
  margin: number,
): number {
  if (margin <= 0 || (modelContext !== undefined && cached >= modelContext)) return cached;
  const reduced = Math.floor((cached * (100 - margin)) / 100 / MARGIN_STEP) * MARGIN_STEP;
  return Math.min(cached, Math.max(reduced, FLOOR_CONTEXT));
}

/** The vLLM settings of pod settings, as `key=value`; empty without any. */
function vllmValues(settings: Partial<Pick<PodSettings, "vllm">>): string[] {
  return Object.entries(settings.vllm ?? {}).map(([key, value]) => `${key}=${value}`);
}

/** The Ollama variables of pod settings, as `VARIABLE=value`; empty without any. */
function ollamaVariables(settings: Pick<PodSettings, "ollama">): string[] {
  return Object.entries(settings.ollama ?? {}).map(([name, value]) => `${name}=${value}`);
}

/** The Ollama variables of pod settings, for messages: `` `OLLAMA_NUM_PARALLEL=4` ``. */
function quotedVariables(settings: Pick<PodSettings, "ollama">): string {
  return ollamaVariables(settings)
    .map((variable) => `\`${variable}\``)
    .join(", ");
}

/**
 * The hash of the settings a pod serves, which the pool's tasks with the same settings
 * share it by. On an image that serves one run at a time, the task is one of them: it gets a pod
 * of its own. Ollama settings are part of them, only when there are some, so pods without any
 * keep their hash (choice 9 of the Ollama settings plan); a vLLM pod's has its engine and its
 * vLLM settings (decision 9 of the plan for vLLM on pods). Its kinds of host, its priority and
 * its fit margin are part of them only when not the defaults, so pods from before them keep their
 * hash. A pod its bootstrap starts has the gateway's SHA-256, and a hash of the bootstrap's
 * command and the Node.js it downloads, so pods whose gateways or bootstraps differ never mix (the
 * plan to start pods from official engine images): before it, the image's digest named the
 * gateway. A group's pod whose services coexist has the memory it keeps for its generators
 * (`coexistPeakBytes`, step 26 of the plan for generators), so that it never mixes with one that
 * swaps, nor with one that keeps another amount; a pod that swaps keeps its hash.
 */
export function podSettingsKey(
  settings: Pick<PodSettings, "model" | "gpuType" | "image" | "reuse" | "ollama"> &
    Partial<
      Pick<
        PodSettings,
        | "engine"
        | "vllm"
        | "hosts"
        | "priority"
        | "fitMargin"
        | "bootstrap"
        | "generators"
        | "vllmSwap"
        | "generatorsOnly"
      >
    >,
  holder: string,
  coexistPeakBytes?: number,
): string {
  const { model, gpuType, image, reuse, priority, fitMargin, bootstrap } = settings;
  const generators = manifestOf(settings);
  const ollama = ollamaVariables(settings);
  const vllm = settings.engine && onVllm({ engine: settings.engine });
  const hosts = (settings.hosts ?? DEFAULT_HOSTS).join(",");
  const parts = [
    model,
    gpuType,
    image,
    reuse,
    ...(servesOneRun(image) ? [holder] : []),
    ...(ollama.length > 0 ? [`ollama ${ollama.join(" ")}`] : []),
    ...(vllm ? ["engine vllm", `vllm ${vllmValues(settings).join(" ")}`] : []),
    ...(hosts !== DEFAULT_HOSTS.join(",") ? [`hosts ${hosts}`] : []),
    ...(priority !== undefined ? [`priority ${priority}`] : []),
    ...(fitMargin !== undefined && fitMargin !== DEFAULT_FIT_MARGIN
      ? [`fit-margin ${fitMargin}`]
      : []),
    ...(bootstrap
      ? [
          `gateway ${bootstrap.gateway.sha256}`,
          `bootstrap ${sha256(JSON.stringify([bootstrapCommand(), bootstrap.node.url, bootstrap.node.sha256]))}`,
        ]
      : []),
    ...(generators.length > 0
      ? [`generators ${generators.map(({ kind, model }) => `${kind}=${model}`).join(" ")}`]
      : []),
    ...(bootstrap?.generators ? [`generators-manifest ${bootstrap.generators.sha256}`] : []),
    ...(settings.vllmSwap ? [`vllm-swap ${settings.vllmSwap}`] : []),
    ...(settings.generatorsOnly ? ["generators-only"] : []),
    ...(coexistPeakBytes !== undefined ? [`generators-peak ${coexistPeakBytes}`] : []),
  ];
  return sha256(parts.join("\n")).slice(0, 16);
}

/**
 * The disk a group's pod needs for its generators beside its model, in GB: their models' files,
 * and each family's wheels (`FAMILY_DISK_GB`), which the gateway downloads then installs.
 */
export function generatorsDiskGb(
  generators: { modelBytes: number; families: readonly string[] } | undefined,
): number {
  if (!generators) return 0;
  return Math.ceil(generators.modelBytes / 1e9) + FAMILY_DISK_GB * generators.families.length;
}

/**
 * A pod's generators, as its manifest of services lists them: by kind, then model, so that the
 * group's order in the settings does not change the pod's hash. Empty without any.
 */
export function manifestOf(settings: Pick<PodSettings, "generators">): PodGenerator[] {
  return [...(settings.generators ?? [])]
    .map(({ kind, model }) => ({ kind, model }))
    .sort((a, b) =>
      a.kind !== b.kind
        ? a.kind < b.kind
          ? -1
          : 1
        : a.model < b.model
          ? -1
          : a.model > b.model
            ? 1
            : 0,
    );
}

/** A pod's generators, for its log lines: `image=black-forest-labs/FLUX.2-klein-4B`, …. */
function generatorsOf(settings: Pick<PodSettings, "generators">): string {
  return manifestOf(settings)
    .map(({ kind, model }) => `${kind}=${model}`)
    .join(", ");
}

/**
 * Whether a pod carries Codeman's environment for the organization: `CODEMAN_ORGANIZATION`, or
 * `CODEMAN_REPOSITORY` of one of its repositories, which pods created before the registry carry.
 * Codeman never terminates another pod as an orphan.
 */
export function ofOrganization(pod: Pick<Pod, "env">, owner: string): boolean {
  const organization = pod.env.CODEMAN_ORGANIZATION ?? pod.env.CODEMAN_REPOSITORY?.split("/")[0];
  return organization !== undefined && organization.toLowerCase() === owner.toLowerCase();
}

/**
 * Whether a pod is the pool's: it carries the pool's `CODEMAN_POOL`, or, from before pools, no
 * pool and the organization's environment (decision 15 of the plan for GPU batches across
 * repositories).
 */
export function ofPool(pod: Pick<Pod, "env">, pool: string, owner: string): boolean {
  const named = pod.env.CODEMAN_POOL;
  return named ? named.toLowerCase() === pool.toLowerCase() : ofOrganization(pod, owner);
}

/** The pool of another pod the organization created, which only that pool's registry holds. */
export function otherPoolOf(
  pod: Pick<Pod, "env">,
  pool: string,
  owner: string,
): string | undefined {
  const named = pod.env.CODEMAN_POOL?.toLowerCase();
  if (!named || named === pool.toLowerCase()) return undefined;
  return pod.env.CODEMAN_ORGANIZATION?.toLowerCase() === owner.toLowerCase() ? named : undefined;
}

/**
 * The GPU account's fingerprint, which a pod's document and environment carry so that a task
 * joins only pods its account runs: an HMAC of a fixed label with the account key, never the key.
 * An account whose key reaches several organizations and projects, as Salad's does, adds the ones
 * it names, so that pods of different projects never mix; Runpod's names none.
 */
export function accountFingerprint(account: GpuAccount): string {
  const scope =
    account.organization !== undefined || account.project !== undefined
      ? `:${account.organization ?? ""}/${account.project ?? ""}`
      : "";
  return createHmac("sha256", account.key)
    .update(`codeman-account-fingerprint${scope}`)
    .digest("hex")
    .slice(0, 16);
}

/**
 * How many runs a pod of these settings serves at once: the parallel requests its engine gets,
 * when it gets some; undefined (no limit) on images that get neither.
 */
export function podCapacity(settings: Pick<PodSettings, "ollama" | "vllm">): number | undefined {
  const text = settings.ollama?.OLLAMA_NUM_PARALLEL ?? settings.vllm?.["max-num-seqs"];
  const value = Number(text);
  return text !== undefined && Number.isInteger(value) && value > 0 ? value : undefined;
}

/**
 * The token that manages a pod's gateway. It is derived from the account key, so only the jobs
 * that hold that key (open-key, close-key, release-pod) can manage pods, and the pod keeps only
 * its hash.
 */
export function adminToken(accountKey: string, nonce: string): string {
  return createHmac("sha256", accountKey)
    .update(`codeman-gateway-admin:${nonce}`)
    .digest("base64url");
}

/**
 * What a pod's gateway says of itself, from `/admin/status`; older gateways lack the runs, and
 * the Ollama variables they applied.
 */
interface GatewayStatus {
  version?: number;
  ready?: boolean;
  contextLength?: number;
  ollama?: Record<string, unknown>;
  /** The vLLM settings it applied, by key, from gateways that serve vLLM. */
  vllm?: Record<string, unknown>;
  /** How the model fits the GPU, from gateways that check it. */
  fit?: FitReport | VllmFitReport;
  /** Why the model could not be served. */
  failure?: string;
  /**
   * A marker of its cause: `host-cuda` when the host's driver is too old (decision 20), `host-gpu`
   * when Ollama found no GPU it could use (decision 24).
   */
  failureCode?: string;
}

/**
 * A pod `#launch` created, at its listed price, and how to create another of the same spec, its
 * own start limit counted from its creation, to replace it.
 */
interface Launched {
  pod: Pod;
  listed: number;
  again: () => Promise<{ pod: Pod; listed: number }>;
}

/** A pod's gateway, as the key jobs reach it: its URL and the nonce of its admin token. */
type GatewayTarget = Pick<PodHandle, "url" | "nonce">;

/** Calls a pod gateway's admin route with the token the account key derives for it. */
async function callGateway(
  fetchFn: typeof fetch,
  accountKey: string,
  target: GatewayTarget,
  method: string,
  path: string,
  body?: unknown,
): Promise<unknown> {
  const response = await fetchFn(`${target.url}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${adminToken(accountKey, target.nonce)}`,
      ...(body === undefined && method === "GET" ? {} : { "Content-Type": "application/json" }),
    },
    body: method === "GET" ? null : JSON.stringify(body ?? {}),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`The pod's gateway answered ${path} with ${response.status}.`);
  return response.json();
}

export interface SelfHostedOptions {
  repository: RepositoryRef;
  gpu: GpuProvider;
  /** What opens the GPU account: its key derives the gateways' admin tokens. */
  account: GpuAccount;
  /** Codeman's store, which holds the pod registry. */
  store: Store;
  /** The pool whose registry the pods are in; the organization alone when undefined. */
  pool?: Pool | undefined;
  now?: () => Date;
  fetch?: typeof fetch;
  wait?: (ms: number) => Promise<void>;
  /** Where a vLLM pod's model is checked and sized: Hugging Face's API by default. */
  hub?: ModelHub;
  /** Where an Ollama pod's model is read for the estimate of its fit: Ollama's registry by default. */
  ollamaModels?: OllamaModels;
  /** What a pod runs, and how `open` checks it against the release policy before any pod. */
  releases: PodReleases;
  /** For tests: each generator's peak GPU memory, by model; `GENERATOR_PEAKS` by default. */
  generatorPeaks?: Readonly<Record<string, number>>;
  /** Each generator's idle GPU memory, by model; `GENERATOR_IDLE` by default. */
  generatorIdle?: Readonly<Record<string, number>>;
  /** For tests: each pod image's compressed size, in bytes; the catalog's by default (`imageBytes`). */
  imageSizes?: Readonly<Record<string, number>>;
}

/**
 * Self-hosted inference on pods: each run gets a token for a gateway in a pod that serves the
 * task's model. The pool's tasks with the same pod settings share one pod, which they
 * find, create, keep and leave through the pod registry, each with its own run and share of the
 * pod. See docs/inference/pods.md.
 */
export class PodInference implements InferenceProvider {
  readonly name: string;
  readonly #settings: PodSettings;
  /** The `ollama` settings' own variables, without the derived ones. */
  readonly #own: Readonly<Record<string, string>>;
  readonly #options: SelfHostedOptions;
  readonly #host: PodHost;
  readonly #registry: PodRegistry;
  readonly #pool: Pool;
  readonly #account: string;
  /** What this provider did with pods since `open` or `close` last reported it. */
  #events: PodEvent[] = [];
  /**
   * The memory a group's pod keeps for its generators when its services coexist, as `open` last
   * found it; undefined when they swap. Part of the pod's hash and of its key in the cache of fits.
   */
  #coexistPeakBytes: number | undefined;

  constructor(settings: PodSettings, options: SelfHostedOptions) {
    if (!options.gpu.pods) throw new Error(`${options.gpu.name} has no pods.`);
    this.name = `${options.gpu.name} pods`;
    this.#own = settings.ollama ?? {};
    this.#settings = settings.generatorsOnly
      ? { ...settings, ollama: {}, vllm: undefined }
      : onVllm(settings)
        ? { ...settings, ollama: {}, vllm: podVllm(settings) }
        : { ...settings, ollama: podOllama(settings), vllm: undefined };
    this.#options = options;
    this.#host = options.gpu.pods;
    this.#pool = options.pool ?? soloPool(options.repository.owner);
    this.#account = accountFingerprint(options.account);
    this.#registry = new PodRegistry(options.store, this.#pool.id, () => this.#now());
  }

  /** The pod events so far, which the caller reports. */
  #takeEvents(): PodEvent[] {
    const events = this.#events;
    this.#events = [];
    return events;
  }

  #now(): Date {
    return this.#options.now?.() ?? new Date();
  }

  /**
   * Refuses, before any pod, an image whose gateway cannot serve on the provider, and an image
   * known not to apply Ollama settings when the run has some: a requested setting is never
   * dropped (choice 8 of the Ollama settings plan).
   */
  #checkImage(log: Log): void {
    const own = { ollama: this.#own };
    const { image, parallel } = this.#settings;
    if (image && this.#host.unservedImages?.has(image)) {
      throw new Error(
        `The pod image ${image} cannot serve on ${displayName(this.#options.gpu.name)}, so no pod was created: use a version of Codeman whose pinned pod images can (\`IMAGES_BEFORE_SALAD\` in src/inference/images.ts lists those that cannot).`,
      );
    }
    if (this.#settings.generatorsOnly) return;
    if (onVllm(this.#settings)) {
      if (image) return;
      throw new Error(
        "This version of Codeman pins no vLLM pod image yet (`ENGINE_RELEASES` in src/inference/images.ts), so no pod was created: use a version that pins one, or `engine: ollama`. See docs/settings/vllm.md#pod-images.",
      );
    }
    if (fitsTheGpu(image)) return;
    if (ollamaVariables(own).length > 0) {
      throw new Error(
        `The pod image ${image} cannot apply Ollama settings (${quotedVariables(own)}), so no pod was created: use a version of Codeman whose pod image can, or remove \`ollama\` from the settings. See docs/settings/ollama.md#pod-images.`,
      );
    }
    if (parallel !== undefined) {
      log.info(
        `The pod image ${image} predates Ollama settings: its pods serve one request at a time, with the model's own context length, and nothing checks that the model fits the GPU. See docs/settings/ollama.md#pod-images.`,
      );
    }
  }

  /**
   * Gives the run a pod of its settings. First, before any pod is swept, joined or created, it
   * resolves what the pod runs and checks it against the release policy: a block stops the run.
   */
  async open(run: RunRequest, log: Log): Promise<OpenedRun> {
    const token = randomBytes(32).toString("base64url");
    const holder = leaseHolder(this.#options.repository, run.task);
    let handle: PodHandle;
    try {
      this.#checkImage(log);
      const { engine, image } = this.#settings;
      const resolution = await resolvePod(
        engine.name,
        image,
        this.#options.releases,
        this.#now(),
        log,
        manifestOf(this.#settings),
      );
      const services = await this.#services(resolution.generators?.familyOf ?? {}, log);
      this.#coexistPeakBytes = services.swaps ? undefined : services.peakBytes;
      const settings = podSettingsKey(
        { ...this.#settings, bootstrap: resolution.artifacts },
        holder,
        this.#coexistPeakBytes,
      );
      // A team's agent, and a run with other pods, keep the task's other keep leases.
      await this.#sweep(holder, settings, log, run.agent !== undefined || run.siblings === true);
      handle = await this.#claim(run, holder, settings, token, resolution, services, log);
    } catch (error) {
      if (error instanceof ConcurrencyReached) throw error;
      if (error instanceof PodUnavailable) throw new ProfileUnavailable(error, this.#takeEvents());
      throw new OpenFailure(error, this.#takeEvents());
    }
    // The context and images are informational: a failure to read them does not undo the run.
    const status = (await this.#admin(handle, "GET", "/admin/status").catch(
      () => ({}),
    )) as GatewayStatus;
    if (await this.#readsImages(handle.podId, status, log)) handle = { ...handle, vision: true };
    const pods = this.#takeEvents();
    if (!pods.some(({ pod, event }) => pod === handle.podId && event === "created")) {
      pods.push({ pod: handle.podId, event: "joined" });
    }
    return {
      handle: JSON.stringify(handle),
      credential: token,
      baseUrl: `${handle.url}/v1`,
      contextLength: status.contextLength,
      pods,
    };
  }

  /**
   * Whether the agent is told its model reads images (the plan for letting self-hosted models read
   * images): with vLLM, when the model's configuration has a vision tower that the settings do not
   * skip; with Ollama, when the gateway's fit says Ollama lists the `vision` capability. When it
   * cannot tell, text only: images sent to a model that cannot read them would fail its requests.
   */
  async #readsImages(podId: string, status: GatewayStatus, log: Log): Promise<boolean> {
    const { model } = this.#settings;
    if (this.#settings.generatorsOnly) return false;
    const textOnly = "the agent reads text only.";
    if (!onVllm(this.#settings)) {
      const vision = status.fit?.engine === undefined ? status.fit?.vision : undefined;
      log.info(
        vision === undefined
          ? `Pod ${podId}'s gateway does not say whether ${model} reads images: ${textOnly}`
          : vision
            ? `Ollama lists the vision capability of ${model}: the agent reads images.`
            : `Ollama does not list the vision capability of ${model}: ${textOnly}`,
      );
      return vision === true;
    }
    if (this.#settings.vllm?.["language-model-only"] === "true") {
      log.info(
        `\`language-model-only\` keeps vLLM from serving ${model}'s vision tower: ${textOnly}`,
      );
      return false;
    }
    const hub = this.#options.hub ?? new HuggingFace(this.#options.fetch);
    let vision: boolean;
    try {
      vision = await hub.vision(model);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      log.info(
        `Could not tell whether ${model} reads images: ${reason} The agent reads text only.`,
      );
      return false;
    }
    log.info(
      vision
        ? `${model}'s configuration on Hugging Face has a vision tower, which vLLM serves: the agent reads images.`
        : `${model}'s configuration on Hugging Face has no vision tower: ${textOnly}`,
    );
    return vision;
  }

  /**
   * Ends the run on the pod and reads what it used, then keeps the pod for the next runs on its
   * settings (a keep lease) or leaves it; a pod that no run uses and no task keeps is terminated.
   * A run alone on its pod costs the pod's time since it started; a run on a shared pod, its
   * share, and the task counts what the gateway gave it of the pod: the provider bills the pod
   * whole. Both are at the pod's price: the rate its provider bills, or the listed one when it
   * says none, as on Salad, whose costs are only these estimates (decision 5 of the plan for Salad
   * pods).
   */
  async close(text: string, log: Log): Promise<RunUsage> {
    const handle = parseHandle(text);
    if (handle.mode !== "pod") throw new Error("The handle is not a pod run's.");
    const { shared } = handle;
    const ended = await this.#endRun(handle, log);
    const keep = handle.reuse === "task" && ended !== undefined;
    // Before the pod may end, while the provider still lists its instance.
    const billedStart = await billedFromHandle(this.#host, handle, this.#now());
    await this.#leave(handle, keep, ended === undefined, log, billedStart);
    const now = this.#now();
    const usage = { ...tokens(ended), pod: handle.podId, keptPod: keep ? handle.podId : undefined };
    // The minutes the gateway did not count, before the provider began billing the pod, count
    // again once it no longer tells the same time (decision 1 of the plan to count Salad pods as
    // Salad bills them).
    const credit = billedStart === undefined ? credited(handle) : 0;
    if (credit > 0) {
      log.info(
        `The provider no longer tells when it began billing pod ${handle.podId} as it did when the run opened: the run counts from the pod's creation, ${usd(credit)} more at most.`,
      );
    }
    if (shared) {
      const share = ended?.share;
      const billed = await this.#billing(this.#settings.pods, now, log);
      const podCosts = { ...billed };
      // Never past the run's limit, at which the gateway stopped it.
      const cost =
        ended === undefined
          ? undefined
          : Math.max(ended.cost, Math.min(ended.cost + credit, handle.limit ?? Infinity));
      const added = ended && cost !== undefined ? cost - ended.cost : 0;
      if (share) podCosts[handle.podId] = Number((share.taskCost + added).toFixed(6));
      // The minutes added back are the pod's start, which the run waited for.
      const podTime = ended?.podTime
        ? { ...ended.podTime, start: ended.podTime.start + added }
        : undefined;
      return {
        ...usage,
        ...(podTime ? { podTime } : {}),
        cost: cost ?? estimatedShare(handle, now, log, billedStart),
        podCosts,
        podShared: true,
        pods: this.#takeEvents(),
      };
    }
    const billed = await this.#billing([...this.#settings.pods, handle.podId], now, log);
    // Runpod bills a running pod late, and Salad not at all, so the pod also counts for its
    // whole life so far, including a kept pod's time between runs; its billing, when the
    // provider has one, wins once higher.
    // Salad's pods from when Salad began billing them, when known (decision 5 of the plan for
    // Salad pods).
    const from = billedStart ?? handle.created;
    const lifetime =
      from === undefined ? undefined : podCost(new Date(from), now, handle.pricePerSecond);
    const podCosts = billed === undefined && lifetime === undefined ? undefined : { ...billed };
    if (podCosts && lifetime !== undefined) {
      podCosts[handle.podId] = Number(Math.max(podCosts[handle.podId] ?? 0, lifetime).toFixed(6));
    }
    return {
      ...usage,
      cost: podCost(new Date(Math.max(handle.start, billedStart ?? 0)), now, handle.pricePerSecond),
      podCosts,
      pods: this.#takeEvents(),
    };
  }

  /**
   * Ends the run on its pod's gateway and reads what it used. `/admin/end` returns the same usage
   * when called again, so a failed call is tried again, `END_ATTEMPTS` times in all: the
   * provider's proxy or the pod may fail for a moment. Undefined when the gateway never answers,
   * or does not know the run, as after its restart.
   */
  async #endRun(handle: PodHandle, log: Log): Promise<EndedRun | undefined> {
    const { shared } = handle;
    const body = shared
      ? { tokenSha256: shared.tokenSha256, keep: handle.reuse === "task" }
      : undefined;
    for (let attempt = 1; ; attempt++) {
      try {
        const ended = (await this.#admin(handle, "POST", "/admin/end", body)) as EndedRun | null;
        if (!ended) {
          log.warning(
            `Pod ${handle.podId}'s gateway does not know this run, as after a restart: it reported no usage.`,
          );
        }
        return ended ?? undefined;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (attempt >= END_ATTEMPTS) {
          log.warning(
            `Could not read the run's usage from its pod after ${END_ATTEMPTS} tries: ${message}`,
          );
          return undefined;
        }
        log.info(`Could not end the run on its pod (${message}); trying again.`);
        await this.#wait(END_RETRY_MS);
      }
    }
  }

  /**
   * Replaces the run's lease with a keep lease, or drops it, and terminates the pod when no other
   * lease holds it. A pod whose gateway did not answer takes no other task. When the registry
   * cannot be reached, the pod stays: it terminates itself once no run uses it.
   */
  async #leave(
    handle: PodHandle,
    keep: boolean,
    unreachable: boolean,
    log: Log,
    billed?: number,
  ): Promise<void> {
    let left: Awaited<ReturnType<PodRegistry["leave"]>>;
    try {
      left = await this.#registry.leave(handle.nonce, handle.holder, {
        keepUntil: keep ? new Date(this.#now().getTime() + KEPT_IDLE_MINUTES * 60_000) : undefined,
        abandon: unreachable,
        agent: handle.agent,
      });
    } catch (error) {
      log.warning(
        `Could not leave pod ${handle.podId} in the pod registry (${error instanceof Error ? error.message : error}); it terminates itself once no run uses it, after ${KEPT_IDLE_MINUTES} idle minutes.`,
      );
      return;
    }
    if (left.ended) {
      this.#events.push(
        await terminatePod(this.#host, handle.podId, left.pod?.pod ? left.pod : undefined, {
          reason: "no run uses it and no task keeps it",
          life: lifeOf(handle, this.#options.gpu.name, this.#now(), billed),
          log,
        }),
      );
    } else if (keep) {
      const next = handle.shared ? "the next runs on its settings" : "the task's next run";
      log.info(`Kept pod ${handle.podId} for ${next}, for ${KEPT_IDLE_MINUTES} minutes at most.`);
    } else if (left.holders.length > 0) {
      log.info(`Left pod ${handle.podId} to ${tasksOn(left.holders)}.`);
    } else {
      log.info(`Pod ${handle.podId} had already left the pod registry.`);
    }
  }

  /**
   * What the provider billed for these pods; undefined when it could not be read, or when the
   * provider has no billing.
   */
  async #billing(
    pods: readonly string[],
    now: Date,
    log: Log,
  ): Promise<Record<string, number> | undefined> {
    if (!this.#host.billing) return undefined;
    return this.#host
      .billing([...new Set(pods)], new Date(now.getTime() - BILLING_DAYS * 86_400_000))
      .catch((error: unknown) => {
        log.warning(
          `Could not read the pods' billing: ${error instanceof Error ? error.message : error}`,
        );
        return undefined;
      });
  }

  /**
   * Terminates the pool's pods that nothing holds (step 3 of the pod registry plan), and
   * drops this task's keep leases on pods of other settings. Pods are listed before the registry
   * is read, and a task writes a pod's document before it creates the pod, so a pod being created
   * is always held. A pod without Codeman's environment, of another pool and organization, or of
   * another account is never touched (decision 15 of the plan for GPU batches across repositories).
   */
  async #sweep(holder: string, settings: string, log: Log, team = false): Promise<void> {
    const owner = this.#options.repository.owner;
    const pool = this.#pool.id;
    const all = await this.#host.list({});
    const listed = all.filter((pod) => ofPool(pod, pool, owner));
    const statuses = new Map<string, PodStatus | "missing">();
    for (const pod of listed) statuses.set(pod.id, pod.status);
    const held = new Map<string, RegisteredPod>();
    const terminated = new Set<string>();
    for (const record of await this.#registry.live(this.#account)) {
      if (record.pod && !statuses.has(record.pod)) {
        statuses.set(record.pod, (await this.#host.get(record.pod))?.status ?? "missing");
      }
      const decide = (pod: RegisteredPod, now: Date) =>
        sweepChange(pod, {
          now,
          holder,
          settings,
          team,
          status: pod.pod ? statuses.get(pod.pod) : undefined,
        });
      const changed = decide(record, this.#now())
        ? await this.#registry.change(record.nonce, decide)
        : { pod: record, change: undefined };
      const { pod, change } = changed;
      if (pod?.live) held.set(pod.nonce, pod);
      if (!pod || !change?.end) continue;
      const status = pod.pod ? statuses.get(pod.pod) : undefined;
      if (pod.pod && status !== "missing" && status !== "terminated") {
        terminated.add(pod.pod);
        this.#events.push(
          await terminatePod(this.#host, pod.pod, pod, {
            reason: change.end,
            log,
            provider: this.#options.gpu.name,
            now: this.#now(),
          }),
        );
      } else if (pod.pod) {
        log.info(`Pod ${pod.pod} left the pod registry: it no longer exists.`);
      }
    }
    for (const pod of listed) {
      if (terminated.has(pod.id) || pod.status === "terminated") continue;
      const record = held.get(pod.env.CODEMAN_NONCE ?? "");
      // A pod being created, or replaced by its creator, may not be named yet.
      if (record && (record.pod === pod.id || record.status === "creating")) continue;
      this.#events.push(
        await terminatePod(this.#host, pod.id, undefined, {
          reason: "it carries Codeman's environment, and the pod registry does not hold it",
          log,
          life: pod.pricePerSecond
            ? {
                record: pod.env.CODEMAN_NONCE || pod.id,
                provider: this.#options.gpu.name,
                from: pod.createdAt.getTime(),
                to: this.#now().getTime(),
                pricePerSecond: pod.pricePerSecond,
              }
            : undefined,
        }),
      );
    }
    // Pods this organization created for another pool, such as one it declared before: only
    // when that pool's registry does not hold them either.
    for (const pod of all) {
      const other = otherPoolOf(pod, pool, owner);
      if (!other || terminated.has(pod.id) || pod.status === "terminated") continue;
      const nonce = pod.env.CODEMAN_NONCE ?? "";
      const document = nonce ? await this.#options.store.get(LAYOUT.pod(other, nonce)) : undefined;
      if (document && registered(document).live) continue;
      this.#events.push(
        await terminatePod(this.#host, pod.id, undefined, {
          reason: `this organization created it for pool ${other}, whose pod registry does not hold it`,
          log,
          life: pod.pricePerSecond
            ? {
                record: nonce || pod.id,
                provider: this.#options.gpu.name,
                from: pod.createdAt.getTime(),
                to: this.#now().getTime(),
                pricePerSecond: pod.pricePerSecond,
              }
            : undefined,
        }),
      );
    }
  }

  /**
   * Gives the run the pod of its settings: joins the one serving them, or creates it, or waits
   * while another task creates it. A pod the task cannot join takes no other task, and the task
   * claims again, which creates another.
   */
  async #claim(
    run: RunRequest,
    holder: string,
    settings: string,
    token: string,
    resolution: Resolution,
    services: Services,
    log: Log,
  ): Promise<PodHandle> {
    const { swaps } = services;
    const { model, gpuType, image, reuse } = this.#settings;
    const generators = manifestOf(this.#settings);
    // A pod whose services swap serves one task at a time (decision 6 of the plan for generators);
    // one of generators only, which swap among themselves, its profile's tasks.
    const capacity = this.#settings.generatorsOnly
      ? this.#settings.parallel
      : swaps
        ? 1
        : podCapacity(this.#settings);
    const { batch, concurrency } = this.#settings;
    const description: PodDescription = {
      settings,
      model,
      gpuType,
      image,
      reuse,
      provider: this.#options.gpu.name,
      account: this.#account,
      organization: this.#options.repository.owner.toLowerCase(),
      ...(capacity === undefined ? {} : { capacity }),
      ...(batch === undefined ? {} : { batch }),
      ...(concurrency === undefined ? {} : { key: concurrency.key }),
      ...(generators.length > 0
        ? {
            manifest: {
              generators: generators.map(({ kind, model }) => ({ kind, model })),
              swaps,
            },
          }
        : {}),
      resolution: resolution.fields,
    };
    let waiting = false;
    for (let claims = 0; claims < CLAIMS; claims++) {
      const claim = await this.#registry.claim(
        description,
        holder,
        run.runId,
        run.reservationMs,
        concurrency?.pods,
        run.agent,
      );
      if (claim.kind === "full") {
        throw new ConcurrencyReached(
          `Every pod of these settings is full, and ${claim.pods} of them run, as many as \`concurrency\` allows: no pod was created.`,
          claim.pods,
          this.#takeEvents(),
        );
      }
      if (claim.kind === "wait") {
        if (!waiting)
          log.info("Another task is creating the pod for these settings; waiting for it.");
        waiting = true;
        await this.#wait(CLAIM_POLL_MS);
        continue;
      }
      if (claim.kind === "create") {
        const handle = await this.#create(claim.pod, run, holder, token, resolution, services, log);
        if (handle) return handle;
        continue;
      }
      // Read at the join, before the pod is checked.
      const waited = waitedLine(claim.pod.pod ?? "", claim.kept, this.#now());
      try {
        const handle = await this.#attach(claim.pod, run, token, holder, claim.seat, false, log);
        if (waited) log.info(waited);
        return handle;
      } catch (error) {
        // It failed to start, or it no longer answers: no task joins it any more.
        log.warning(
          `Could not join pod ${claim.pod.pod}: ${error instanceof Error ? error.message : error}`,
        );
        const left = await this.#registry.leave(claim.pod.nonce, holder, {
          abandon: true,
          agent: run.agent,
        });
        if (left.ended && claim.pod.pod) {
          this.#events.push(
            await terminatePod(this.#host, claim.pod.pod, claim.pod, {
              reason: "no run uses it and no task keeps it",
              log,
              provider: this.#options.gpu.name,
              now: this.#now(),
            }),
          );
        }
        // Another pod of the same settings would fail the same way (choice 12), or find no room.
        if (error instanceof PodStartFailure || error instanceof PodUnavailable) throw error;
        // Its creator read the failure first, and terminated it.
        const failed = startFailure(left.pod) ?? unavailability(left.pod);
        if (failed) throw failed;
      }
    }
    throw new Error(
      `Found no pod for ${model} on ${gpuType} to join or create after ${CLAIMS} tries.`,
    );
  }

  /**
   * Creates the pod the task holds the creation lease of, and starts the run on it once it
   * serves the model. Undefined when another task took the lease meanwhile: the pod is then
   * terminated, and the task claims again.
   */
  async #create(
    record: RegisteredPod,
    run: RunRequest,
    holder: string,
    token: string,
    resolution: Resolution,
    services: Services,
    log: Log,
  ): Promise<PodHandle | undefined> {
    let launched: Launched;
    try {
      launched = await this.#launch(record, resolution, services, log);
    } catch (error) {
      await this.#registry.end(
        record.nonce,
        error instanceof PodUnavailable
          ? `${UNAVAILABLE}${error.message}`
          : error instanceof FitRefused
            ? `${START_FAILED}${error.message}`
            : "the provider did not create it",
      );
      throw error;
    }
    const { pod, listed } = launched;
    const registered = await this.#registry.register(record.nonce, {
      pod: pod.id,
      createdAt: pod.createdAt,
      pricePerSecond: pod.pricePerSecond ?? listed,
    });
    const lifeOfPod = (one: Pod, price: number) => ({
      record: record.nonce,
      provider: this.#options.gpu.name,
      from: one.createdAt.getTime(),
      pricePerSecond: one.pricePerSecond ?? price,
    });
    if (!registered) {
      this.#events.push(
        await terminatePod(this.#host, pod.id, undefined, {
          reason: "another task created the pod for these settings first",
          log,
          life: { ...lifeOfPod(pod, listed), to: this.#now().getTime() },
        }),
      );
      return undefined;
    }
    // The pod of the start now: a slow one's replacement, on a provider that cannot move it.
    let current = { pod, listed };
    /** Each pod's listed price, by ID. */
    const prices = new Map([[pod.id, listed]]);
    const replace = {
      create: async (old: Pod): Promise<Pod> => {
        const price = old.pricePerSecond ?? prices.get(old.id) ?? listed;
        // No sweep ends the new pod before the registry names it, nor the old one meanwhile.
        if (!(await this.#registry.replacing(record.nonce, old.id))) {
          throw new Error("the pod registry no longer holds it as serving");
        }
        let next: { pod: Pod; listed: number };
        try {
          next = await launched.again();
        } catch (error) {
          await this.#registry.register(record.nonce, {
            pod: old.id,
            createdAt: old.createdAt,
            pricePerSecond: price,
          });
          throw error;
        }
        prices.set(next.pod.id, next.listed);
        const named = await this.#registry.register(record.nonce, {
          pod: next.pod.id,
          createdAt: next.pod.createdAt,
          pricePerSecond: next.pod.pricePerSecond ?? next.listed,
        });
        if (!named) {
          this.#events.push(
            await terminatePod(this.#host, next.pod.id, undefined, {
              reason: "the pod registry no longer holds the pod it was to replace",
              log,
              life: { ...lifeOfPod(next.pod, next.listed), to: this.#now().getTime() },
            }),
          );
          throw new Error("the pod registry ended it meanwhile");
        }
        current = next;
        return next.pod;
      },
      retire: async (old: Pod, next: Pod, why: string): Promise<void> => {
        const life = {
          ...lifeOfPod(old, prices.get(old.id) ?? listed),
          to: this.#now().getTime(),
        };
        const cost = usd(podCost(new Date(life.from), new Date(life.to), life.pricePerSecond));
        try {
          this.#events.push(
            await terminatePod(this.#host, old.id, undefined, {
              reason: `${why}; pod ${next.id} replaces it; it cost about ${cost}`,
              log,
              // Its own document in the ledger: the registry's names the new pod now.
              life: { ...life, record: `${record.nonce}-${old.id}` },
              warning: true,
            }),
          );
        } catch (error) {
          log.warning(
            `Could not terminate pod ${old.id}, which pod ${next.id} replaces (${error instanceof Error ? error.message : error}); it ends itself at its start's limit, and the next sweep terminates it.`,
          );
        }
      },
    };
    try {
      return await this.#attach(registered, run, token, holder, 1, true, log, replace);
    } catch (error) {
      // The tasks that joined the pod and find it gone read why there (choice 12).
      await this.#registry.end(
        record.nonce,
        error instanceof PodStartFailure
          ? `${START_FAILED}${error.message}`
          : error instanceof PodUnavailable
            ? `${UNAVAILABLE}${error.message}`
            : `it did not serve ${this.#settings.model}`,
      );
      const last = current.pod;
      const life = lifeOfPod(last, current.listed);
      // Before its end, while the provider still lists its instance.
      const from = (await billedSince(this.#host, last.id, life.from, this.#now())) ?? life.from;
      this.#events.push(
        await terminatePod(this.#host, last.id, undefined, {
          reason: `it did not serve ${this.#settings.model}; it cost about ${usd(podCost(new Date(from), this.#now(), life.pricePerSecond))}`,
          log,
          life: { ...life, from, to: this.#now().getTime() },
          warning: true,
        }),
      );
      throw error;
    }
  }

  /**
   * Starts the run on a pod of the registry, once it serves the model. A run that waited for the
   * pod's start shares it: its cost starts with the pod; one that joins a pod already serving
   * starts then. A pod whose image is not known to serve one run at a time must serve several.
   */
  async #attach(
    record: RegisteredPod,
    run: RunRequest,
    token: string,
    holder: string,
    seat: number,
    own: boolean,
    log: Log,
    replace?: NonNullable<NonNullable<Parameters<typeof waitUntilReady>[3]["nodes"]>["replace"]>,
  ): Promise<PodHandle> {
    const { model, image } = this.#settings;
    const first = record.pod;
    if (!first) throw new Error("The pod registry holds no pod ID for these settings.");
    // Read once the pod runs: some providers give its URL only after creating it.
    const target: GatewayTarget & { pod: string } = { url: "", nonce: record.nonce, pod: first };
    const firstCreated = record.createdAt?.getTime() ?? this.#now().getTime();
    let checks = 0;
    let startedBefore = false;
    const sizes = this.#options.imageSizes;
    const running = await waitUntilReady(
      this.#host,
      first,
      async (pod) => {
        const podId = pod.id;
        // A pod that replaced a slow one has its own address.
        if (target.pod !== podId) target.url = "";
        target.pod = podId;
        target.url ||= await this.#host.url(podId, GATEWAY_PORT);
        const response = await (this.#options.fetch ?? fetch)(`${target.url}/health`);
        const health = (response.ok ? await response.json() : {}) as {
          ready?: unknown;
          failed?: boolean;
        };
        if (health.failed) {
          // Only the admin route says why: `/health` takes no token.
          const status = (await this.#admin(target, "GET", "/admin/status").catch(
            () => ({}),
          )) as GatewayStatus;
          throw new PodStartFailure(
            `Pod ${podId} did not serve ${model}: ${status.failure ?? "its gateway reported a failure"}`,
            status.failureCode,
          );
        }
        const ready = health.ready === true;
        if (checks++ === 0) startedBefore = ready;
        // Only the gateway itself says whether it is ready: a provider's proxy answering for a
        // container not listening yet, as Runpod's, is no answer (decision 32 of the plan for
        // generators).
        return ready || (typeof health.ready === "boolean" ? "answered" : false);
      },
      {
        timeoutMs: Math.max(0, firstCreated + START_MINUTES * 60_000 - this.#now().getTime()),
        allocationMs: Math.max(
          0,
          firstCreated + ALLOCATION_MINUTES * 60_000 - this.#now().getTime(),
        ),
        wait: this.#options.wait,
        // Each change of the pod's phase and its image's progress, where the provider says them,
        // and each move to another node or new pod.
        log: (message) => log.info(message),
        now: () => this.#now(),
        // Only the pod's creator moves it off a slow node, or replaces it with a new pod where the
        // provider cannot move it; the deadlines count again from a move or a new pod, which
        // another task's wait follows through the registry.
        nodes: {
          moves: own,
          imageBytes: sizes ? sizes[image] : imageBytes(image),
          timeoutMs: START_MINUTES * 60_000,
          allocationMs: ALLOCATION_MINUTES * 60_000,
          ...(own && replace && this.#host.replacesSlowPods ? { replace } : {}),
          ...(own || !this.#host.replacesSlowPods
            ? {}
            : {
                follow: async (gone: string) => {
                  const now = await this.#registry.pod(record.nonce).catch(() => undefined);
                  return now?.live && now.status === "serving" && now.pod && now.pod !== gone
                    ? await this.#host.get(now.pod)
                    : undefined;
                },
              }),
        },
      },
    );
    const podId = running.id;
    const created = podId === first ? firstCreated : running.createdAt.getTime();
    if (running.cudaVersion && (own || onVllm(this.#settings))) {
      log.info(`Pod ${podId} runs on a host with CUDA ${running.cudaVersion}.`);
    }
    const shared = !servesOneRun(image);
    const ollama = this.#settings.ollama ?? {};
    const vllm = onVllm(this.#settings);
    const configured = Object.keys(ollama).length > 0;
    const { generatorsOnly } = this.#settings;
    const fits = !generatorsOnly && fitsTheGpu(image);
    if (vllm && !generatorsOnly) {
      const status = (await this.#admin(target, "GET", "/admin/status")) as GatewayStatus;
      if (!sameVariables(status.vllm, this.#settings.vllm ?? {})) {
        throw new Error(
          `Pod ${podId}'s gateway did not apply the vLLM settings (${quotedValues(this.#settings)}): its image cannot.`,
        );
      }
      if (status.fit?.engine !== "vllm") {
        throw new Error(
          `Pod ${podId}'s gateway did not report how vLLM serves ${model}: its image cannot.`,
        );
      }
      await this.#reportVllm(status.fit, podId, own, log);
    } else if (shared || configured || fits) {
      const status = (await this.#admin(target, "GET", "/admin/status")) as GatewayStatus;
      if (shared && (status.version ?? 1) < GATEWAY_VERSION) {
        throw new Error(
          `Pod ${podId}'s gateway serves one run at a time: list its image in SINGLE_RUN_IMAGES (src/inference/ollama.ts) to give each task a pod of its own on it.`,
        );
      }
      if (configured && !sameVariables(status.ollama, ollama)) {
        throw new Error(
          `Pod ${podId}'s gateway did not apply the Ollama settings (${quotedVariables(this.#settings)}): its image cannot. List the image in IMAGES_WITHOUT_OLLAMA_SETTINGS (src/inference/ollama.ts), or use one built since Ollama settings.`,
        );
      }
      if (fits && !status.fit) {
        throw new Error(
          `Pod ${podId}'s gateway did not report how ${model} fits the GPU: its image cannot check it. List the image in IMAGES_WITHOUT_OLLAMA_SETTINGS (src/inference/ollama.ts), or use one built since the fit to the GPU.`,
        );
      }
      if (fits && status.fit && status.fit.engine !== "vllm") {
        await this.#reportFit(status.fit, podId, own, log);
      }
    }
    const billedFrom = await billedSince(this.#host, podId, created, this.#now());
    const handle: PodHandle = {
      mode: "pod",
      podId,
      nonce: record.nonce,
      url: target.url,
      // One that joins a pod already serving counts from now, as on any provider.
      start: startedBefore && !own ? this.#now().getTime() : created,
      created,
      ...(billedFrom !== undefined ? { billedFrom } : {}),
      pricePerSecond:
        running.pricePerSecond ??
        record.pricePerSecond ??
        (await this.#host.price(
          this.#settings.gpuType,
          running.host ?? this.#hosts[0],
          this.#settings.priority,
        )),
      limit: run.limit,
      reuse: this.#settings.reuse,
      holder,
      ...(run.agent === undefined ? {} : { agent: run.agent }),
      ...(shared ? { shared: { task: String(seat), tokenSha256: sha256(token) } } : {}),
    };
    // The gateway counts the run's limit from when the provider began billing the pod, when that
    // is later: the minutes before are credited back, and `close` takes them back when the
    // provider then tells another time (decision 1 of the plan to count Salad pods as Salad bills
    // them). Any gateway takes it, since `start` is only where its count begins.
    await this.#admin(handle, "POST", "/admin/run", {
      tokenSha256: sha256(token),
      limit: run.limit,
      start: Math.max(handle.start, handle.billedFrom ?? 0),
      pricePerSecond: handle.pricePerSecond,
      ...(handle.shared ? { task: handle.shared.task } : {}),
      ...(handle.shared && handle.agent ? { agent: handle.agent } : {}),
      // Older gateways ignore it, and keep the minutes without a request.
      ...(run.alive ? { alive: true } : {}),
      // A group's pod prepares these generators for the run; older gateways prepared them all.
      ...(this.#settings.generators?.length && run.generatorKinds?.length
        ? { generatorKinds: run.generatorKinds }
        : {}),
    });
    const served = generatorsOnly ? `its generators (${generatorsOf(this.#settings)})` : model;
    const how = own
      ? `Pod ${podId} serves ${served} after ${((this.#now().getTime() - handle.start) / 60_000).toFixed(1)} minutes`
      : !shared
        ? `Reusing pod ${podId}, kept from the task's last run`
        : startedBefore
          ? `Sharing pod ${podId}, already serving ${served}`
          : `Sharing pod ${podId}, from its start`;
    const among = shared ? ", with the organization's tasks on the same settings" : "";
    log.info(`${how}${among}, for up to ${usd(run.limit)}.`);
    if (handle.billedFrom !== undefined && handle.billedFrom > handle.start) {
      const minutes = ((handle.billedFrom - handle.start) / 60_000).toFixed(1);
      log.info(
        `The provider began billing pod ${podId} ${minutes} minutes after its creation: the run counts from then.`,
      );
    }
    return handle;
  }

  #wait(ms: number): Promise<void> {
    return (this.#options.wait ?? ((delay) => new Promise((done) => setTimeout(done, delay))))(ms);
  }

  /**
   * Creates the pod of a creation lease, named by its nonce, with its settings in its environment.
   * Its command is the bootstrap, which downloads Node.js and the gateway, checks them, and runs
   * the gateway, which starts the image's engine.
   */
  async #launch(
    record: RegisteredPod,
    resolution: Resolution,
    services: Services,
    log: Log,
  ): Promise<Launched> {
    const { swaps, peakBytes } = services;
    const { model, gpuType, image, engine, priority, generatorsOnly } = this.#settings;
    if (!image) throw new Error("No pod image is pinned; see docs/installation/runpod.md#pods.");
    const bootstrap = podBootstrap(resolution.artifacts);
    const hosts = this.#hosts;
    const prices = await this.#prices(gpuType, hosts, priority);
    // vLLM's image and the generators' torch each need a host with a recent CUDA (decision 20 of
    // the plan for generators), which the pod asks for, and which a host must offer now.
    const needsCuda = [
      ...(onVllm(this.#settings) && !generatorsOnly
        ? [{ version: VLLM_MIN_CUDA, what: "vLLM's image" }]
        : []),
      ...(resolution.generators
        ? [{ version: GENERATORS_MIN_CUDA, what: "the generators' torch" }]
        : []),
    ];
    const minCuda = needsCuda
      .map(({ version }) => version)
      .sort(compareCuda)
      .at(-1);
    if (minCuda)
      await this.#checkCuda(
        minCuda,
        needsCuda.map(({ what }) => what),
      );
    // A pod of generators only starts no engine: nothing of the engine's is fitted.
    const vllm =
      onVllm(this.#settings) && !generatorsOnly ? await this.#prepareVllm(log) : undefined;
    const hostMemory = resolution.generators
      ? podHostMemory(resolution.generators, await this.#hostEngine(vllm?.weightsBytes), {
          swaps,
          vllmSwap: this.#settings.vllmSwap,
        })
      : undefined;
    if (hostMemory) {
      log.info(`The pod asks for a host with ${hostMemory.gb} GB of memory: ${hostMemory.why}.`);
      await this.#checkHostMemory(hostMemory.gb, minCuda);
    }
    const fits = !vllm && !generatorsOnly && fitsTheGpu(image);
    const gpuMemory =
      vllm || fits ? await this.#host.memory?.(gpuType).catch(() => undefined) : undefined;
    const memory = fits ? gpuMemory : undefined;
    if (vllm || fits) await this.#estimate(vllm?.weightsBytes, gpuMemory, log);
    const cached = vllm ? vllm.cached : fits ? await this.#cachedFit(log) : undefined;
    const owner = this.#options.repository.owner.toLowerCase();
    const spec = (now: Date): PodSpec => ({
      name: `codeman-${owner}-${record.settings}`.slice(0, 100),
      image,
      command: bootstrap.command,
      env: {
        ...bootstrap.env,
        ...(Object.keys(this.#settings.ollama ?? {}).length > 0
          ? { CODEMAN_OLLAMA: JSON.stringify(this.#settings.ollama) }
          : {}),
        ...(vllm ? { CODEMAN_VLLM: JSON.stringify(this.#settings.vllm) } : {}),
        ...(memory ? { CODEMAN_GPU_MEMORY_GB: String(memory) } : {}),
        ...(cached ? { CODEMAN_FIT: JSON.stringify(cached) } : {}),
        ...(resolution.generators
          ? {
              [GENERATORS_VARIABLE]: resolution.generators.variable,
              [GENERATORS_SWAP_VARIABLE]: swaps ? "1" : "0",
              // What the gateway keeps free of its engine for the generators (step 26).
              ...(!swaps && peakBytes !== undefined && !generatorsOnly
                ? { [GENERATORS_PEAK_VARIABLE]: String(peakBytes) }
                : {}),
              ...(vllm && this.#settings.vllmSwap
                ? { [VLLM_SWAP_VARIABLE]: this.#settings.vllmSwap }
                : {}),
              // What the gateway checks the host's memory holds before vLLM sleeps (step 19).
              ...(vllm ? { [VLLM_WEIGHTS_VARIABLE]: String(vllm.weightsBytes) } : {}),
              // Whose fault a generator the host's memory killed is (step 41).
              ...(hostMemory ? { [HOST_MEMORY_VARIABLE]: String(hostMemory.gb) } : {}),
            }
          : {}),
        CODEMAN_ORGANIZATION: owner,
        CODEMAN_POOL: this.#pool.id,
        CODEMAN_ACCOUNT: this.#account,
        CODEMAN_POD_SETTINGS: record.settings,
        CODEMAN_NONCE: record.nonce,
        CODEMAN_MODEL: model,
        CODEMAN_ENGINE: generatorsOnly ? NO_ENGINE : engine.name,
        CODEMAN_ADMIN_SHA256: sha256(adminToken(this.#options.account.key, record.nonce)),
        CODEMAN_START_BY: new Date(
          now.getTime() + startByMinutes(this.#host) * 60_000,
        ).toISOString(),
        // Salad bills from the container's start: a pod Codeman lost bills one start at most.
        ...(this.#host.reallocate ? { CODEMAN_START_WITHIN_MINUTES: String(START_MINUTES) } : {}),
        CODEMAN_KEPT_IDLE_MINUTES: String(KEPT_IDLE_MINUTES),
        CODEMAN_RUN_IDLE_MINUTES: String(RUN_IDLE_MINUTES),
      },
      port: GATEWAY_PORT,
      gpuType,
      diskGb: (vllm?.diskGb ?? DISK_GB) + generatorsDiskGb(resolution.generators),
      ...(minCuda ? { minCudaVersion: minCuda } : {}),
      ...(hostMemory ? { hostMemoryGb: hostMemory.gb } : {}),
      ...(vllm ? { sharedMemoryGb: VLLM_SHARED_MEMORY_GB } : {}),
      ...(this.#settings.hosts ? { hosts } : {}),
      ...(priority ? { priority } : {}),
    });
    // Each pod of the start, a slow one's replacement too, gets its own limit from its creation.
    const create = async (): Promise<{ pod: Pod; listed: number }> => {
      const pod = await this.#host.create(spec(this.#now()));
      this.#events.push({ pod: pod.id, event: "created" });
      // The price on the kind of host the provider placed it on; the first offered when it says
      // none.
      const host = pod.host && prices.has(pod.host) ? pod.host : [...prices.keys()][0];
      const listed =
        (host && prices.get(host)) || (await this.#host.price(gpuType, host, priority));
      const on = hosts.length > 1 || hosts[0] !== "secure" ? ` on ${host ?? hosts[0]} hosts` : "";
      const waited = generatorsOnly ? `its generators (${generatorsOf(this.#settings)})` : model;
      log.info(
        `Created pod ${pod.id} with ${gpuType}${on}, at ${usd(listed * 3600)} per hour; waiting for ${waited}.`,
      );
      return { pod, listed };
    };
    return { ...(await create()), again: create };
  }

  /** The kinds of host the pod may run on, by preference. */
  get #hosts(): readonly HostKind[] {
    return this.#settings.hosts ?? DEFAULT_HOSTS;
  }

  /**
   * The GPU type's price on each kind of host that offers it, in the settings' order. Throws the
   * first kind's reason when none does, before any pod is created.
   */
  async #prices(
    gpuType: string,
    hosts: readonly HostKind[],
    priority: string | undefined,
  ): Promise<Map<HostKind, number>> {
    const prices = new Map<HostKind, number>();
    let first: unknown;
    for (const host of hosts) {
      try {
        prices.set(host, await this.#host.price(gpuType, host, priority));
      } catch (error) {
        first ??= error;
      }
    }
    if (prices.size === 0) throw first;
    return prices;
  }

  /**
   * Before creating a pod that needs a recent CUDA, at no cost: a host of the GPU type must offer
   * it now, on a provider that tells (decision 2 of the plan for vLLM on pods; decision 20 of the
   * plan for generators). `what` names what needs it, for the refusal.
   */
  async #checkCuda(version: string, what: readonly string[]): Promise<void> {
    if (!this.#host.cudaVersions) return;
    const { gpuType } = this.#settings;
    // Any kind of host the pod may run on will do: the provider places it on one with room.
    const offered = (
      await Promise.all(
        this.#hosts.map((host) => this.#host.cudaVersions?.(gpuType, version, host) ?? []),
      )
    ).flat();
    if (offered.some(({ available }) => available)) return;
    const versions = [...new Set(offered.map(({ version }) => version))];
    const on = this.#hosts.length > 1 ? ` on ${this.#hosts.join(" or ")} hosts` : "";
    const provider = displayName(this.#options.gpu.name);
    const needs = `which ${what.join(" and ")} ${what.length > 1 ? "need" : "needs"}`;
    if (versions.length === 0) {
      // Ollama's image needs none: only a pod without generators may change to it.
      const ollama = what.length === 1 && what[0] === "vLLM's image" ? ", or `engine: ollama`" : "";
      throw new Error(
        `${provider} offers no host${on} with ${gpuType} and CUDA ${version} or newer, ${needs}, so no pod was created: use another GPU type${ollama}.`,
      );
    }
    throw new PodUnavailable(
      `No host${on} with ${gpuType} and CUDA ${version} or newer has room now (${provider} offers ${versions.join(", ")}), ${needs}, so no pod was created: try again later, or use another GPU type.`,
    );
  }

  /**
   * The pod's engine, for its host memory: whether vLLM serves a vision tower, from the model's
   * configuration, which counts when it cannot be read. Undefined on a pod of generators only.
   */
  async #hostEngine(weightsBytes: number | undefined): Promise<HostEngine | undefined> {
    if (this.#settings.generatorsOnly) return undefined;
    if (!onVllm(this.#settings)) return { name: "ollama" };
    const hub = this.#options.hub ?? new HuggingFace(this.#options.fetch);
    const images =
      this.#settings.vllm?.["language-model-only"] !== "true" &&
      (await hub.vision(this.#settings.model).catch(() => true));
    return { name: "vllm", weightsBytes, images };
  }

  /**
   * Before creating a group's pod, at no cost, on a provider that places pods by their host's
   * memory: a host of the GPU type with `gb` of memory, and CUDA `minCuda` or newer, must have
   * room now, on a kind of host the pod may run on (decision 23 of the plan for generators).
   * Otherwise the profile is unavailable, as for no room.
   */
  async #checkHostMemory(gb: number, minCuda: string | undefined): Promise<void> {
    if (!this.#host.hostMemoryRoom) return;
    const { gpuType } = this.#settings;
    const found = await Promise.all(
      this.#hosts.map((host) => this.#host.hostMemoryRoom?.(gpuType, gb, host, minCuda) ?? false),
    );
    if (found.some(Boolean)) return;
    const on = this.#hosts.length > 1 ? ` on ${this.#hosts.join(" or ")} hosts` : "";
    const cuda = minCuda ? `, CUDA ${minCuda} or newer` : "";
    throw new PodUnavailable(
      `No host${on} with ${gpuType}${cuda} and ${gb} GB of memory has room now on ${displayName(this.#options.gpu.name)}, which the pod's generators need, so no pod was created: try again later, or use another GPU type.`,
    );
  }

  /**
   * Before creating a vLLM pod, at no cost: the model, and its draft model, must be public on
   * Hugging Face with safetensors weights, whose size sets the pod's disk (decision 10 of the plan
   * for vLLM on pods). Gives the disk and the cached context.
   */
  async #prepareVllm(log: Log): Promise<{
    diskGb: number;
    weightsBytes: number;
    cached: { contextLength: number } | undefined;
  }> {
    const { model } = this.#settings;
    const hub = this.#options.hub ?? new HuggingFace(this.#options.fetch);
    const draft = this.#settings.vllm?.["speculative-model"];
    const models = await Promise.all([model, ...(draft ? [draft] : [])].map((id) => hub.model(id)));
    const weights = models.reduce((total, { weightsBytes }) => total + weightsBytes, 0);
    const diskGb = vllmDiskGb(weights);
    log.info(
      `Hugging Face serves ${models.map(({ id }) => id).join(" and ")}: ${(weights / 1e9).toFixed(1)} GB of weights, so the pod gets ${diskGb} GB of disk.`,
    );
    return { diskGb, weightsBytes: weights, cached: await this.#cachedContext(log) };
  }

  /**
   * Whether the pod's services coexist or swap (decision 6 of the plan for generators), before
   * any pod: from each generator's peak, its family (`families`), the GPU's memory and Codeman's estimate of the primary's
   * fit, which alone may refuse the pod (`FitRefused`).
   */
  async #services(families: Readonly<Record<string, string>>, log: Log): Promise<Services> {
    const generators = manifestOf(this.#settings);
    if (generators.length === 0) return { swaps: false };
    const peaks = this.#options.generatorPeaks ?? GENERATOR_PEAKS;
    const idle = this.#options.generatorIdle ?? GENERATOR_IDLE;
    if (this.#settings.generatorsOnly) {
      const gpuMemoryGb = await this.#host.memory?.(this.#settings.gpuType).catch(() => undefined);
      const fit = generatorsAlone({
        generators,
        peaks,
        idle,
        families,
        gpuMemory: gpuMemoryGb ? gpuMemoryGb * 2 ** 30 : undefined,
      });
      log.info(
        fit.swaps
          ? `The pod serves generators only, which take turns on the GPU, since ${fit.why}.`
          : `The pod serves generators only, together, since ${fit.why}.`,
      );
      return { swaps: fit.swaps };
    }
    const measured = generators.every(({ model }) => peaks[model] !== undefined);
    const gpuMemoryGb = measured
      ? await this.#host.memory?.(this.#settings.gpuType).catch(() => undefined)
      : undefined;
    const vllmWeights =
      measured && onVllm(this.#settings)
        ? await (this.#options.hub ?? new HuggingFace(this.#options.fetch))
            .model(this.#settings.model)
            .then(({ weightsBytes }) => weightsBytes)
            .catch(() => undefined)
        : undefined;
    const estimate =
      measured && gpuMemoryGb && (vllmWeights !== undefined || !onVllm(this.#settings))
        ? await this.#estimate(vllmWeights, gpuMemoryGb, log)
        : undefined;
    const fit = servicesFit({
      generators,
      peaks,
      idle,
      families,
      primary: estimate,
    });
    log.info(
      fit.swaps
        ? `The pod's generators swap with its model, since ${fit.why}: it serves one task at a time.`
        : `The pod's generators run beside its model, since ${fit.why}.`,
    );
    return fit.peakBytes === undefined
      ? { swaps: fit.swaps }
      : { swaps: fit.swaps, peakBytes: fit.peakBytes };
  }

  /**
   * Before creating a pod, at no cost: Codeman's estimate of the fit (the plan of 2026-11-23),
   * from the model's `config.json` on Hugging Face for vLLM, or its manifest and GGUF header in
   * Ollama's registry for Ollama, and the GPU's memory. Throws `FitRefused` when even its
   * optimistic bound falls short; logs and goes on when it cannot tell, since the gateway's fit
   * decides anyway.
   */
  async #estimate(
    vllmWeightsBytes: number | undefined,
    gpuMemoryGb: number | undefined,
    log: Log,
  ): Promise<FitEstimate | undefined> {
    const { model } = this.#settings;
    const skip = (why: string): undefined => {
      log.info(
        `Codeman cannot estimate how ${model} fits the GPU (${why}); the pod's gateway fits it.`,
      );
      return undefined;
    };
    if (!gpuMemoryGb) return skip("the provider does not give the GPU's memory");
    let estimate: FitEstimate | undefined;
    if (vllmWeightsBytes !== undefined) {
      const hub = this.#options.hub ?? new HuggingFace(this.#options.fetch);
      if (!hub.config) return skip("no configuration of the model");
      let config: Readonly<Record<string, unknown>>;
      try {
        config = await hub.config(model);
      } catch (error) {
        return skip(`its config.json: ${error instanceof Error ? error.message : error}`);
      }
      estimate = estimateVllm({
        config,
        weightsBytes: vllmWeightsBytes,
        gpuMemoryGb,
        settings: this.#settings.vllm ?? {},
      });
    } else {
      const registry = this.#options.ollamaModels ?? new OllamaRegistry(this.#options.fetch);
      const facts = await registry.model(model);
      if ("unknown" in facts) return skip(facts.unknown);
      estimate = estimateOllama({
        info: facts.info,
        weightsBytes: facts.weightsBytes,
        gpuMemoryGb,
        variables: this.#settings.ollama ?? {},
      });
    }
    if (!estimate) return skip("its architecture is not one the estimate counts");
    if (!estimate.fits) throw new FitRefused(estimateMessage(model, gpuMemoryGb, estimate));
    const gib = (bytes: number) => (bytes / 2 ** 30).toFixed(2);
    log.info(
      `By Codeman's estimate, ${model}'s K/V cache needs ${gib(estimate.needed)} GiB for ${estimate.parallel} parallel request(s) of ${estimate.context} tokens, of the ${gib(estimate.room)} GiB at most that the GPU leaves it; the pod's gateway fits it.`,
    );
    return estimate;
  }

  /**
   * The context a vLLM pod starts with from the cache of fits: the one that served its settings
   * before, less the margin.
   */
  async #cachedContext(log: Log): Promise<{ contextLength: number } | undefined> {
    if (this.#settings.vllm?.["max-model-len"]) return undefined;
    const path = LAYOUT.context(fitKey(this.#settings, this.#coexistPeakBytes));
    try {
      const fields = (await this.#options.store.get(path))?.fields;
      const contextLength = fields?.contextLength;
      if (!Number.isSafeInteger(contextLength)) return undefined;
      return { contextLength: this.#withMargin(contextLength as number, fields, log) };
    } catch (error) {
      log.warning(
        `Could not read the cache of fits (${error instanceof Error ? error.message : error}); the pod fits the context itself.`,
      );
      return undefined;
    }
  }

  /**
   * Logs how vLLM serves the pod's model, and records in the cache of fits what the pod this
   * task created found from vLLM's measures.
   */
  async #reportVllm(fit: VllmFitReport, podId: string, own: boolean, log: Log): Promise<void> {
    const { model, image, gpuType } = this.#settings;
    const how =
      fit.source === "settings"
        ? "from the settings"
        : fit.source === "cache"
          ? "from the cache of fits"
          : `found in ${fit.loads} start(s)`;
    const theirs = fit.modelContextLength ? ` (the model's own is ${fit.modelContextLength})` : "";
    log.info(
      `Pod ${podId} serves ${model} with vLLM, ${fit.parallel} parallel request(s) and a context of ${fit.contextLength} tokens${theirs}, wholly on the GPU: its K/V cache holds ${fit.concurrency.toFixed(2)} requests of it (${Math.round(fit.cacheTokens)} tokens); ${how}. Its tool calls work with the parser ${fit.toolCallParser}.`,
    );
    if (!own || fit.source !== "search") return;
    const values = Object.fromEntries(
      Object.entries(this.#settings.vllm ?? {}).filter(([key]) => key !== "max-model-len"),
    );
    const path = LAYOUT.context(fitKey(this.#settings, this.#coexistPeakBytes));
    try {
      // A search that started from the cache has no auto-fit to tell the model's own context:
      // the record before it does, for the same model.
      const theirs =
        fit.modelContextLength ?? (await this.#recordedModelContext(path).catch(() => undefined));
      await this.#options.store.write([
        {
          op: "set",
          path,
          fields: {
            engine: "vllm",
            image,
            model,
            gpuType,
            vllm: values,
            contextLength: fit.contextLength,
            ...(theirs ? { modelContextLength: theirs } : {}),
            parallel: fit.parallel,
            concurrency: fit.concurrency,
            cacheTokens: fit.cacheTokens,
            loads: fit.loads,
            pod: podId,
            recordedAt: this.#now(),
          },
        },
      ]);
    } catch (error) {
      log.warning(
        `Could not record the fit in the cache of fits (${error instanceof Error ? error.message : error}); the next pod fits it again.`,
      );
    }
  }

  /** A cached context less the pod's margin (`marginContext`), logged. */
  #withMargin(cached: number, fields: Readonly<Record<string, unknown>> | undefined, log: Log) {
    const own = fields?.modelContextLength;
    const modelContext =
      Number.isSafeInteger(own) && (own as number) > 0 ? (own as number) : undefined;
    const margin = this.#settings.fitMargin ?? DEFAULT_FIT_MARGIN;
    const start = marginContext(cached, modelContext, margin);
    const given = `The cache of fits gives these settings a context of ${cached} tokens`;
    log.info(
      start < cached
        ? `${given}; with the margin of ${margin}% (\`fit-margin\`), the pod starts with ${start}${start === FLOOR_CONTEXT ? ", the floor" : ""}.`
        : modelContext !== undefined && cached >= modelContext && margin > 0
          ? `${given}, the model's own: the pod starts with it.`
          : `${given}.`,
    );
    return start;
  }

  /** The model's own context that a record of the cache of fits holds; undefined without one. */
  async #recordedModelContext(path: string): Promise<number | undefined> {
    const value = (await this.#options.store.get(path))?.fields.modelContextLength;
    return Number.isSafeInteger(value) && (value as number) > 0 ? (value as number) : undefined;
  }

  /**
   * The context an Ollama pod tries first from the cache of fits: the one that fitted these
   * settings before, less the margin, with its model's digest; none with a context length in the
   * settings, or when the cache cannot be read.
   */
  async #cachedFit(log: Log): Promise<{ contextLength: number; digest: string } | undefined> {
    if (this.#settings.ollama?.OLLAMA_CONTEXT_LENGTH) return undefined;
    const path = LAYOUT.context(fitKey(this.#settings, this.#coexistPeakBytes));
    try {
      const fields = (await this.#options.store.get(path))?.fields;
      const { contextLength, digest } = fields ?? {};
      if (!Number.isSafeInteger(contextLength) || typeof digest !== "string") return undefined;
      return { contextLength: this.#withMargin(contextLength as number, fields, log), digest };
    } catch (error) {
      log.warning(
        `Could not read the cache of fits (${error instanceof Error ? error.message : error}); the pod searches for the context that fits.`,
      );
      return undefined;
    }
  }

  /**
   * Logs how the pod's model fits its GPU, warns when Ollama serves fewer requests at once than
   * asked, and records in the cache of fits what the pod that this task created found by
   * searching.
   */
  async #reportFit(fit: FitReport, podId: string, own: boolean, log: Log): Promise<void> {
    const { model } = this.#settings;
    const how =
      fit.source === "settings"
        ? "from the settings"
        : fit.source === "cache"
          ? "from the cache of fits"
          : `found in ${fit.loads} load(s)`;
    const theirs = fit.modelContextLength ? ` (the model's own is ${fit.modelContextLength})` : "";
    log.info(
      `Pod ${podId} serves ${model} with ${fit.parallel} parallel request(s) and a context of ${fit.contextLength} tokens${theirs}, wholly on the GPU; ${how}.`,
    );
    if (fit.parallel < fit.requestedParallel) {
      log.warning(
        `Ollama ${OLLAMA_VERSION} serves ${model}'s family (${fit.family ?? "unknown"}) one request at a time, whatever num-parallel says: the runs that share pod ${podId} wait for each other's requests.`,
      );
    }
    if (!own || fit.source !== "search" || !fit.digest) return;
    const variables = Object.fromEntries(
      Object.entries(this.#settings.ollama ?? {}).filter(
        ([name]) => name !== "OLLAMA_CONTEXT_LENGTH",
      ),
    );
    const { image, gpuType } = this.#settings;
    try {
      await this.#options.store.write([
        {
          op: "set",
          path: LAYOUT.context(fitKey(this.#settings, this.#coexistPeakBytes)),
          fields: {
            image,
            model,
            digest: fit.digest,
            gpuType,
            ollama: variables,
            contextLength: fit.contextLength,
            ...(fit.modelContextLength ? { modelContextLength: fit.modelContextLength } : {}),
            parallel: fit.parallel,
            loads: fit.loads,
            pod: podId,
            recordedAt: this.#now(),
          },
        },
      ]);
    } catch (error) {
      log.warning(
        `Could not record the fit in the cache of fits (${error instanceof Error ? error.message : error}); the next pod searches again.`,
      );
    }
  }

  #admin(target: GatewayTarget, method: string, path: string, body?: unknown): Promise<unknown> {
    const { fetch: fetchFn = fetch, account } = this.#options;
    return callGateway(fetchFn, account.key, target, method, path, body);
  }
}

/** The failed start a pod ended with, for the tasks that joined it to fail with. */
function startFailure(pod: RegisteredPod | undefined): PodStartFailure | undefined {
  const reason = pod?.status === "ended" ? pod.reason : undefined;
  if (!reason?.startsWith(START_FAILED)) return undefined;
  return new PodStartFailure(reason.slice(START_FAILED.length));
}

/** The lack of room a pod ended with, for the tasks that joined it to fall back with. */
function unavailability(pod: RegisteredPod | undefined): PodUnavailable | undefined {
  const reason = pod?.status === "ended" ? pod.reason : undefined;
  if (!reason?.startsWith(UNAVAILABLE)) return undefined;
  return new PodUnavailable(reason.slice(UNAVAILABLE.length));
}

/** The vLLM settings of pod settings, for messages: `` `max-num-seqs=4` ``. */
function quotedValues(settings: Pick<PodSettings, "vllm">): string {
  return vllmValues(settings)
    .map((value) => `\`${value}\``)
    .join(", ");
}

/** Whether a gateway reported exactly the Ollama variables requested. */
function sameVariables(
  reported: Record<string, unknown> | undefined,
  requested: Readonly<Record<string, string>>,
): boolean {
  if (typeof reported !== "object" || reported === null) return false;
  const names = Object.keys(requested);
  return (
    Object.keys(reported).length === names.length &&
    names.every((name) => reported[name] === requested[name])
  );
}

/**
 * What the sweep changes in a live pod of the registry: ends a creation lease that expired, a
 * pod whose own pod no longer runs, and a pod no unexpired lease holds; and drops the task's keep
 * lease on a pod of other settings, which its runs no longer use.
 */
export function sweepChange(
  pod: RegisteredPod,
  context: {
    now: Date;
    holder: string;
    settings: string;
    /**
     * Whether a team's agent sweeps: its task's keep leases stay, for its other agents, whose
     * profiles may resolve to them (decision 37 of the team mode plan).
     */
    team?: boolean | undefined;
    /** What the provider says of the registry's pod; undefined when not known. */
    status: PodStatus | "missing" | undefined;
  },
): Change | undefined {
  const { now, status } = context;
  if (pod.status === "creating") {
    return (pod.creatingUntil ?? now) > now ? undefined : { end: "its creation lease expired" };
  }
  if (status === "missing" || status === "terminated") return { end: "it no longer exists" };
  if (status === "stopped" || status === "failed") return { end: `it ${status}` };
  const leases =
    pod.settings === context.settings || context.team
      ? pod.leases
      : pod.leases.filter((one) => one.holder !== context.holder || one.kind !== "keep");
  const dropped = leases.length < pod.leases.length;
  if (heldBy(leases, now).length === 0) {
    return {
      leases,
      end: dropped ? "the task that kept it runs on other settings now" : "its leases all expired",
    };
  }
  return dropped ? { leases } : undefined;
}

/**
 * Terminates a pod, and says what the ledger records of it: the event, with its reason, and its
 * life, from the registry's record or as given, when known. A pod that stopped on its own before,
 * as a Salad pod whose gateway exited, ends its life at its stop, when the provider tells it
 * (decision 2 of the plan to count Salad pods as Salad bills them); it is read before the
 * termination, which would stop it then.
 */
async function terminatePod(
  host: Pick<PodHost, "terminate" | "billedUntil">,
  id: string,
  record: RegisteredPod | undefined,
  options: {
    reason: string;
    log: Log;
    life?: PodLife | undefined;
    provider?: string;
    now?: Date;
    warning?: boolean;
  },
): Promise<PodEvent> {
  const given =
    options.life ??
    (record?.createdAt && record.pricePerSecond && options.provider && options.now
      ? {
          record: record.nonce,
          provider: options.provider,
          from: record.createdAt.getTime(),
          to: options.now.getTime(),
          pricePerSecond: record.pricePerSecond,
        }
      : undefined);
  const stop = given ? await billedUntil(host, id, given) : undefined;
  await host.terminate(id);
  const stopped = stop === undefined ? "" : ` It had stopped at ${new Date(stop).toISOString()}.`;
  const message = `Terminated pod ${id}: ${options.reason}.${stopped}`;
  if (options.warning) options.log.warning(message);
  else options.log.info(message);
  const life = given && stop !== undefined ? { ...given, to: stop } : given;
  return { pod: id, event: "terminated", reason: options.reason, ...(life ? { life } : {}) };
}

/**
 * When the provider stopped billing a pod that stopped on its own, in ms, for a provider that says
 * (`billedUntil`): undefined when it does not, cannot tell, or tells a time outside the pod's life.
 */
async function billedUntil(
  host: Pick<PodHost, "billedUntil">,
  id: string,
  life: PodLife,
): Promise<number | undefined> {
  const until = await host.billedUntil?.(id).catch(() => undefined);
  const at = until?.getTime();
  return at !== undefined && Number.isFinite(at) && at >= life.from && at < life.to
    ? at
    : undefined;
}

/**
 * A pod's life as a run's handle knows it, ending at `now`: from `billed`, when the provider
 * began billing it, if known, else from its creation.
 */
function lifeOf(handle: PodHandle, provider: string, now: Date, billed?: number): PodLife {
  return {
    record: handle.nonce,
    provider,
    from: billed ?? handle.created ?? handle.start,
    to: now.getTime(),
    pricePerSecond: handle.pricePerSecond,
  };
}

/**
 * When the provider began billing a pod, in ms, for a provider that says (`billedSince`):
 * undefined when it does not, cannot tell, or tells a time before `created` or after `now`.
 */
async function billedSince(
  host: Pick<PodHost, "billedSince">,
  id: string,
  created: number,
  now: Date,
): Promise<number | undefined> {
  const since = await host.billedSince?.(id).catch(() => undefined);
  const at = since?.getTime();
  return at !== undefined && Number.isFinite(at) && at >= created && at <= now.getTime()
    ? at
    : undefined;
}

/**
 * When the provider began billing a run's pod, as the handle recorded it, once the provider still
 * tells the same time: the pod has run on one instance since. Undefined otherwise, and the pod
 * then counts from its creation (decision 5 of the plan for Salad pods).
 */
async function billedFromHandle(
  host: Pick<PodHost, "billedSince">,
  handle: PodHandle,
  now: Date,
): Promise<number | undefined> {
  if (handle.billedFrom === undefined) return undefined;
  const created = handle.created ?? handle.start;
  const since = await billedSince(host, handle.podId, created, now);
  return since === handle.billedFrom ? since : undefined;
}

/**
 * What the gateway was told not to count of a run: the pod's time from the run's start to when the
 * provider began billing the pod, when later (`PodHandle.billedFrom`), in USD.
 */
function credited(handle: PodHandle): number {
  return handle.billedFrom !== undefined && handle.billedFrom > handle.start
    ? podCost(new Date(handle.start), new Date(handle.billedFrom), handle.pricePerSecond)
    : 0;
}

/**
 * A shared pod's run without the gateway's figure: the pod's time since the run started, or since
 * the provider began billing it when it still tells the same time (`billed`), capped at the run's
 * limit, since the gateway never lets a run's share pass it. Warns that it is an estimate.
 */
function estimatedShare(handle: PodHandle, now: Date, log: Log, billed?: number): number {
  const elapsed = podCost(
    new Date(Math.max(handle.start, billed ?? 0)),
    now,
    handle.pricePerSecond,
  );
  const capped = handle.limit !== undefined && handle.limit < elapsed;
  const cost = capped ? (handle.limit as number) : elapsed;
  log.warning(
    `The run's cost is an estimate, since its pod's gateway did not report it: the pod's time since the run started, ${usd(elapsed)}${capped ? `, capped at the run's limit, ${usd(cost)}` : ""}.`,
  );
  return cost;
}

/**
 * How long a pod waited for the run that joins it now, since the keep lease the join replaced
 * began: the close of the task's run that kept it, or the pool's hand-over (decision 5 of the plan
 * to stop pods nobody uses sooner). Undefined without such a lease, or one from before its start
 * was recorded.
 */
export function waitedLine(pod: string, kept: Lease | undefined, now: Date): string | undefined {
  if (!kept?.from) return undefined;
  const minutes = (Math.max(0, now.getTime() - kept.from.getTime()) / 60_000).toFixed(1);
  const since =
    kept.holder === POOL_HOLDER
      ? "release-pod handed it over to the pool's ready tasks"
      : "the task's run that kept it closed";
  return `Pod ${pod} waited ${minutes} minutes for this run since ${since}.`;
}

/** The tasks that still use or keep a pod, for the logs. */
function tasksOn(holders: readonly string[]): string {
  return `the tasks that still use or keep it (${holders.join(", ")})`;
}

/** A gateway's usage, in a run's terms. */
function tokens(usage: GatewayUsage | undefined): Omit<RunUsage, "cost"> {
  return {
    inputTokens: usage?.inputTokens,
    outputTokens: usage?.outputTokens,
    requests: usage?.requests,
    maxInputTokens: usage?.maxInputTokens,
    tokensPerSecond: usage?.tokensPerSecond,
  };
}

/** The ready tasks of the pool a released pod is handed over to, and the profile of their batch. */
export interface PodTakers {
  /** `owner/name#7`, in priority order. */
  tasks: string[];
  profile?: string | undefined;
}

/** What `releasePod` did: the pods it terminated, and to whom it handed the pod over, if it did. */
export interface Released {
  pods: PodEvent[];
  handedOver?: PodTakers | undefined;
}

/**
 * Releases the task's keep lease on the pod that `close` kept, once the task does not go on to
 * another run now, and terminates the pod when no other lease holds it. A shared pod first
 * releases the task on its gateway, so its idle time no longer goes to the task. A serving pod the
 * release would end goes instead to the pool's ready tasks that `takers` finds, with a pool keep
 * lease of `KEPT_IDLE_MINUTES`, whose time no task counts (decision 1 of the plan for keeping pods
 * only for runs that will use them).
 */
export async function releasePod(
  host: Pick<PodHost, "terminate" | "billedSince" | "billedUntil">,
  registry: PodRegistry,
  text: string,
  log: Log,
  options: {
    provider: string;
    now?: () => Date;
    gateway?: { accountKey: string; fetch?: typeof fetch };
    /** The ready tasks a batch on the pod's key would take now; none when undefined or empty. */
    takers?: (pod: RegisteredPod) => Promise<PodTakers | undefined>;
  },
): Promise<Released> {
  const handle = parseHandle(text);
  if (handle.mode !== "pod") return { pods: [] };
  const { gateway } = options;
  if (handle.shared && gateway) {
    await callGateway(
      gateway.fetch ?? fetch,
      gateway.accountKey,
      handle,
      "POST",
      "/admin/release",
      {
        task: handle.shared.task,
      },
    ).catch(() => undefined);
  }
  const takers = await handOverTo(registry, handle, log, options);
  const poolKeepUntil = takers
    ? new Date((options.now?.() ?? new Date()).getTime() + KEPT_IDLE_MINUTES * 60_000)
    : undefined;
  const left = await registry.leave(handle.nonce, handle.holder, { onlyKeep: true, poolKeepUntil });
  if (left.handedOver && takers) {
    const batch =
      takers.profile === undefined ? "the top-level settings" : `profile \`${takers.profile}\``;
    log.info(
      `Handed pod ${handle.podId} to ${takers.tasks.join(", ")} of ${batch}: their batch takes it now. The pool keeps it for ${KEPT_IDLE_MINUTES} minutes at most, a time no task counts.`,
    );
    return { pods: [], handedOver: takers };
  }
  if (!left.ended) {
    log.info(
      left.holders.length > 0
        ? `Released pod ${handle.podId} for this task; it stays for ${tasksOn(left.holders)}.`
        : `Pod ${handle.podId} had already left the pod registry.`,
    );
    return { pods: [] };
  }
  const now = options.now?.() ?? new Date();
  const billed = await billedFromHandle(host, handle, now);
  const none = options.takers
    ? ", no other task uses or keeps it, and no ready task takes it"
    : ", and no other task uses or keeps it";
  return {
    pods: [
      await terminatePod(host, handle.podId, undefined, {
        reason: `the task does not go on to another run now${none}`,
        log,
        life: lifeOf(handle, options.provider, now, billed),
      }),
    ],
  };
}

/**
 * The ready tasks to hand the pod over to, when the task's release would end it: it serves, and
 * no other unexpired lease holds it. Undefined otherwise, or when none takes it; a failure to find
 * them only warns, and the pod ends as before.
 */
async function handOverTo(
  registry: PodRegistry,
  handle: PodHandle,
  log: Log,
  options: { now?: () => Date; takers?: (pod: RegisteredPod) => Promise<PodTakers | undefined> },
): Promise<PodTakers | undefined> {
  const { takers } = options;
  if (!takers) return undefined;
  try {
    const pod = await registry.pod(handle.nonce);
    if (!pod?.live || pod.status !== "serving") return undefined;
    const others = pod.leases.filter(
      (one) => !(one.holder === handle.holder && one.kind === "keep"),
    );
    if (heldBy(others, options.now?.() ?? new Date()).length > 0) return undefined;
    const found = await takers(pod);
    return found && found.tasks.length > 0 ? found : undefined;
  } catch (error) {
    log.warning(
      `Could not read whether a ready task takes pod ${handle.podId} (${error instanceof Error ? error.message : error}): it is released as before.`,
    );
    return undefined;
  }
}

export function parseHandle(text: string): PodHandle | ServerlessHandle {
  const handle = JSON.parse(text) as PodHandle | ServerlessHandle;
  if (handle.mode !== "pod" && handle.mode !== "serverless") {
    throw new Error("The handle is not a self-hosted run's.");
  }
  return handle;
}

/**
 * What the agent job's gateway needs to serve a Serverless run, and `close` to cost it. Holds no
 * secret: the endpoint's key reaches only the agent job's own step.
 */
export interface ServerlessHandle {
  mode: "serverless";
  endpoint: string;
  /** The endpoint's job queue. */
  url: string;
  pricePerSecond: number;
  idleSeconds: number;
  limit: number;
  contextLength?: number | undefined;
}

export interface ServerlessSettings extends SelfHostedSettings {
  endpoint: string;
  /** Checks the endpoint's environment for serving `model`; empty when it can. */
  engineProblems(env: Record<string, string>, model: string): string[];
  contextLength(env: Record<string, string>): number | undefined;
}

/**
 * Self-hosted inference on a Serverless endpoint a maintainer created: the agent job runs the
 * gateway outside the sandbox, with the endpoint's key, and gives the agent a local URL and the
 * run's token. A run's cost is estimated from the gateway's measures, since the provider bills
 * endpoints by the hour. See docs/inference/serverless.md.
 */
export class ServerlessInference implements InferenceProvider {
  readonly name: string;
  readonly #settings: ServerlessSettings;
  readonly #host: ServerlessHost;
  readonly #usage: string;

  /** `usage` is what the agent job's gateway reported, as JSON; empty when it reported nothing. */
  constructor(settings: ServerlessSettings, gpu: GpuProvider, options: { usage?: string } = {}) {
    if (!gpu.serverless) throw new Error(`${gpu.name} has no Serverless endpoints.`);
    this.name = `${gpu.name} Serverless`;
    this.#settings = settings;
    this.#host = gpu.serverless;
    this.#usage = options.usage ?? "";
  }

  /** Checks the endpoint (decision 10 of the plan) and prices its workers. */
  async open(run: RunRequest, log: Log): Promise<OpenedRun> {
    const { endpoint: id, model } = this.#settings;
    const endpoint = await this.#host.endpoint(id);
    const problems = [
      ...endpointProblems(endpoint),
      ...this.#settings.engineProblems(endpoint.env, model),
    ];
    if (problems.length > 0) {
      throw new Error(`Serverless endpoint ${id} cannot serve this run: ${problems.join("; ")}.`);
    }
    const handle: ServerlessHandle = {
      mode: "serverless",
      endpoint: id,
      url: this.#host.queueUrl(id),
      pricePerSecond: await this.#host.price(id),
      idleSeconds: endpoint.idleTimeoutSeconds ?? 0,
      limit: run.limit,
      contextLength: this.#settings.contextLength(endpoint.env),
    };
    log.info(
      `Endpoint ${id} serves ${model}, at up to ${usd(handle.pricePerSecond * 3600)} per worker-hour; the run may use ${usd(run.limit)}.`,
    );
    return {
      handle: JSON.stringify(handle),
      // The agent's token for the agent job's gateway, which holds the endpoint's key.
      credential: randomBytes(32).toString("base64url"),
      contextLength: handle.contextLength,
    };
  }

  /**
   * Costs the run from what the agent job's gateway measured: its workers' busy time at the
   * endpoint's price. Without a report, such as after a cancelled job, the run counts its whole
   * limit, so the task's budget never counts less than was spent.
   */
  async close(text: string, log: Log): Promise<RunUsage> {
    const handle = parseHandle(text);
    if (handle.mode !== "serverless") throw new Error("The handle is not a Serverless run's.");
    const usage = parseUsage(this.#usage);
    if (!usage) {
      log.warning(
        `The agent job reported no usage; the run counts its whole limit, ${usd(handle.limit)}.`,
      );
      return { cost: handle.limit };
    }
    return {
      cost: usage.cost,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      requests: usage.requests,
      maxInputTokens: usage.maxInputTokens,
      tokensPerSecond: usage.tokensPerSecond,
      ...(usage.busy
        ? {
            busy: {
              endpoint: handle.endpoint,
              pricePerSecond: handle.pricePerSecond,
              spans: usage.busy,
            },
          }
        : {}),
    };
  }
}

/**
 * Characters of the agent job's usage report at most: GitHub keeps 1 MB of a job's outputs,
 * counted in UTF-16, and 50 MB of a workflow run's, which ten parallel tasks stay far below.
 */
export const MAX_USAGE_CHARS = 200_000;

/**
 * The gateway's usage as the agent job outputs it. A report too large for GitHub's outputs leaves
 * out the run's billed times: the run then counts its own estimate, and takes no part in the
 * split with the endpoint's other runs, whose shared time with it counts whole.
 */
export function usageReport(usage: GatewayUsage, warn: (message: string) => void): string {
  const text = JSON.stringify(usage);
  if (text.length <= MAX_USAGE_CHARS) return text;
  const { busy, ...rest } = usage;
  warn(
    `The run's ${busy?.length ?? 0} billed time span(s) do not fit in the job's output; the run counts its own estimate, unsplit.`,
  );
  return JSON.stringify(rest);
}

/** The gateway's usage report, as the agent job outputs it; undefined when missing or invalid. */
export function parseUsage(text: string): GatewayUsage | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  const usage = value as Partial<GatewayUsage> | null;
  const finite = (field: unknown) =>
    typeof field === "number" && Number.isFinite(field) && field >= 0;
  if (!usage || !finite(usage.cost) || !finite(usage.requests)) return undefined;
  if (!finite(usage.inputTokens) || !finite(usage.outputTokens)) return undefined;
  // Billed times that are not in order, or not numbers, are left out: the run is not split.
  const { busy, ...rest } = usage as GatewayUsage;
  return spansInOrder(busy) ? { ...rest, busy } : rest;
}

/** Whether `value` holds spans in milliseconds, each after the one before it. */
function spansInOrder(value: unknown): value is Span[] {
  if (!Array.isArray(value)) return false;
  let last = Number.NEGATIVE_INFINITY;
  for (const span of value as unknown[]) {
    if (!Array.isArray(span) || span.length !== 2) return false;
    const [from, to] = span as unknown[];
    if (typeof from !== "number" || typeof to !== "number") return false;
    if (!Number.isFinite(from) || !Number.isFinite(to) || from < last || to < from) return false;
    last = to;
  }
  return true;
}

/** A GPU provider's name as messages write it, such as `Runpod` for `runpod`. */
function displayName(name: string): string {
  return `${name.charAt(0).toUpperCase()}${name.slice(1)}`;
}
