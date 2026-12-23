import { createHash, randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import {
  ACTION_ROOT,
  checkoutFiles,
  type GatewayArtifact,
  gatewayArtifact,
} from "../../src/action.ts";
import { BOOTSTRAP_VARIABLES, bootstrapCommand } from "../../src/gateway/bootstrap.ts";
import { GATEWAY_VERSION } from "../../src/gateway/gateway.ts";
import { HOST_CUDA, HOST_GPU, HOST_MEMORY, MEMORY_ESTIMATE } from "../../src/gateway/host.ts";
import { type FitReport, GATEWAY_PORT } from "../../src/gateway/pod.ts";
import type { VllmFitReport } from "../../src/gateway/vllm.ts";
import type { InferenceEngine } from "../../src/inference/engine.ts";
import { ENGINES } from "../../src/inference/engines.ts";
import {
  GENERATORS_MIN_CUDA,
  type GeneratorManifest,
  heldGeneratorBytes,
  withHelpers,
} from "../../src/inference/generator-manifest.ts";
import {
  GENERATORS_MANIFEST,
  type GeneratorFiles,
  parseManifest,
} from "../../src/inference/generator-releases.ts";
import type { PodGenerator } from "../../src/inference/generators.ts";
import {
  FitRefused,
  type GpuAccount,
  type GpuProvider,
  type PhaseLengths,
  type Pod,
  type PodHost,
  PodPhases,
  type PodSpec,
  PodStartFailure,
  PodUnavailable,
  wholePercent,
} from "../../src/inference/gpu.ts";
import { type HostEngine, podHostMemory } from "../../src/inference/host-memory.ts";
import { HuggingFace } from "../../src/inference/huggingface.ts";
import { ENGINE_RELEASES, NODE_RELEASE, podImage } from "../../src/inference/images.ts";
import { Osv } from "../../src/inference/osv.ts";
import { type OpenedRun, OpenFailure, ProfileUnavailable } from "../../src/inference/provider.ts";
import { isBlocking, MemoryReleaseCheckCache } from "../../src/inference/release-policy.ts";
import { type PodReleases, ReleaseBlocked } from "../../src/inference/resolution.ts";
import { describeProblem, type PodLogLine, PULL_LINE, Runpod } from "../../src/inference/runpod.ts";
import {
  adminToken,
  type PodHandle,
  PodInference,
  type PodSettings,
} from "../../src/inference/selfhosted.ts";
import { checkedVllm, isHuggingFaceId, VLLM_MIN_CUDA } from "../../src/inference/vllm.ts";
import type { GeneratorKind } from "../../src/kinds.ts";
import type { Pool } from "../../src/pool.ts";
import type { Log } from "../../src/runtime/runtime.ts";
import { MemoryStore } from "../../src/store/memory.ts";
import {
  type Generation,
  GenerationError,
  type GeneratorBackend,
} from "../../src/tools/generators.ts";
import { sniff } from "../../src/tools/media.ts";
import { podBackend } from "../../src/tools/pod.ts";
import { type Fields, Report } from "./report.ts";
import {
  type BilledSpan,
  NoGpuClass,
  type ProbeAnswer,
  type ProbeOutcome,
  SALAD_NAME,
  saladProvider,
} from "./salad.ts";

/**
 * The pod check (steps 3 to 5 of the plan to run the e2e suite on GitHub's runners): Codeman's real
 * self-hosted path, `PodInference` with the real `Runpod` or `Salad` and the real release policy,
 * starts a pod on a real GPU from each engine's official image through the bootstrap, checks it,
 * and terminates it. It runs from the sources with Node, so no redirect of the e2e build applies, and
 * keeps its pod registry in memory. See docs/development/e2e/suite.md#the-pod-check.
 */

/**
 * The organization the check's pods name in `CODEMAN_ORGANIZATION`, which no real organization
 * uses: Codeman's sweep and `--cleanup` touch only pods that carry it.
 */
export const OWNER = "codeman-pod-check";

/** The GPU clouds the check runs on, through Codeman's adapters. */
export const PROVIDERS = ["runpod", "salad"] as const;
export type ProviderName = (typeof PROVIDERS)[number];
export const DEFAULT_PROVIDER: ProviderName = "runpod";

/** The kinds of host a pod may run on: Codeman's (src/inference/gpu.ts), Runpod's clouds. */
export type Cloud = "secure" | "community";

/**
 * The VRAM of each GPU type the check may use, in GB, by Runpod's GPU ID
 * (docs/web/runpod/gpu-types.md): 16 to 24 GB, Ampere or Ada, enough for a 0.5B model and not
 * much more; none of 48 GB or more. An ID Runpod's catalog does not know answers 404, and is
 * skipped. Only `NVIDIA GeForce RTX 4090` is in docs/web/runpod/; `NVIDIA RTX A5000` answered the
 * catalog in a dispatch; the others follow Runpod's naming, unconfirmed.
 */
export const GPU_MEMORY_GB: Readonly<Record<string, number>> = {
  "NVIDIA RTX A4000": 16,
  "NVIDIA RTX 2000 Ada Generation": 16,
  "NVIDIA RTX A4500": 20,
  "NVIDIA RTX 4000 Ada Generation": 20,
  "NVIDIA RTX A5000": 24,
  "NVIDIA GeForce RTX 3090": 24,
  "NVIDIA L4": 24,
  "NVIDIA GeForce RTX 4090": 24,
};
const SMALL_GPUS = Object.keys(GPU_MEMORY_GB);
/**
 * The 32 GB GPU types, for the `generate` check only: a video at the generator server's defaults,
 * 1,280 x 704 and 121 frames, may need more than 24 GB. Their IDs were read on Runpod's GPU types
 * page on 2026-12-10, which docs/web/runpod/gpu-types.md does not list yet.
 */
export const LARGE_GPU_MEMORY_GB: Readonly<Record<string, number>> = {
  "NVIDIA GeForce RTX 5090": 32,
  "NVIDIA RTX 5000 Ada Generation": 32,
};
/**
 * The 96 GB GPU types, for the `generate` check only, by an explicit `--gpu`: never tried with
 * `auto`, being dear. A pod there can run its engine beside its generators (decisions 19 and 21 of
 * the plan for generators). IDs from docs/web/runpod/gpu-types.md, as refreshed on 2026-12-11.
 */
export const EXPLICIT_GPU_MEMORY_GB: Readonly<Record<string, number>> = {
  "NVIDIA RTX PRO 6000 Blackwell Server Edition": 96,
  "NVIDIA RTX PRO 6000 Blackwell Workstation Edition": 96,
};
/** The GPU memory `--generate-settings=default` prefers when it makes a video, in GB. */
export const VIDEO_DEFAULT_GB = 32;
/**
 * The GPUs of 24 GB or more, for the `generate` check: Wan2.2 TI2V-5B needs at least 24 GB with
 * offload, and FLUX.2 [klein] 4B about 13 GB (the plan for generators, "The models found for pods").
 */
const GENERATOR_GPUS = [
  ...SMALL_GPUS.filter((gpu) => (GPU_MEMORY_GB[gpu] ?? 0) >= 24),
  ...Object.keys(LARGE_GPU_MEMORY_GB),
];

/**
 * About the K/V cache `UNFIT_VLLM` asks, in GB: 256 requests of 32,768 tokens, at Qwen2.5-0.5B's
 * 12,288 bytes per token (24 layers, 2 K/V heads of 64 dimensions, 2 bytes each, keys and values).
 */
export const UNFIT_KV_GB = (256 * 32_768 * 12_288) / 1e9;
/**
 * The most VRAM the `unfit` check takes, in GB: below half of `UNFIT_KV_GB`, so the overload
 * surely does not fit. A GPU type the catalog lists with more is skipped.
 */
export const UNFIT_MAX_GB = 48;

/**
 * The GPU types each check that creates a pod tries with `--gpu=auto`, cheapest with room first,
 * on Secure Cloud, or Community Cloud too.
 */
export const CANDIDATES: Readonly<Record<PodCheck, readonly string[]>> = {
  // qwen2.5:0.5b with its 32,768-token context uses about 1.2 GB: any of them holds it.
  ollama: SMALL_GPUS,
  // Qwen/Qwen2.5-0.5B-Instruct's 1 GB of weights, and vLLM's K/V cache in 90% of the rest: any of
  // them. Their hosts must offer CUDA 13.0 (`VLLM_MIN_CUDA`), which the catalog read filters on.
  vllm: SMALL_GPUS,
  // 24 GB at most, against about 103 GB of K/V cache asked: a 24 GB GPU holds about 52 of the 256
  // requests, so the fit surely fails. Same CUDA floor as `vllm`.
  unfit: SMALL_GPUS.filter((gpu) => (GPU_MEMORY_GB[gpu] ?? Infinity) < UNFIT_MAX_GB),
  // The group's generators beside its model, which swap with it. Their torch needs CUDA 13.0
  // (`GENERATORS_MIN_CUDA`), whatever the engine, which the catalog read filters on.
  generate: GENERATOR_GPUS,
};

/** The checks that take a GPU type. */
type PodCheck = "ollama" | "vllm" | "unfit" | "generate";

/**
 * The Runpod GPU types `--gpu=<id>` may name: those of the lists, and the 96 GB ones. On Salad,
 * the check takes the classes of the same model (decision 30 of the plan for generators).
 */
export const GPU_TYPES: readonly string[] = [
  ...new Set([...Object.values(CANDIDATES).flat(), ...Object.keys(EXPLICIT_GPU_MEMORY_GB)]),
];
export const DEFAULT_GPU = "auto";
/** With `--gpu=auto`, the GPU types a check tries before it gives up for lack of room. */
export const MAX_ATTEMPTS = 3;

/** Runpod's REST API, as the adapter calls it (src/inference/runpod.ts). */
const RUNPOD_API = "https://api.runpod.io/v2";

/**
 * The most one run may cost, in USD, by default: what its pods cost so far, and the GPUs' prices
 * of the pods running and the next one for the run's remaining time. `--max-usd` raises it for one
 * dispatch, up to `MAX_RUN_USD_CEILING`, such as for an RTX PRO 6000 on Secure Cloud (decision 22
 * of the plan for generators).
 */
export const MAX_RUN_USD = 2;
/** The most `--max-usd` may ask, so that a slip of the keyboard cannot cost much. */
export const MAX_RUN_USD_CEILING = 5;
/**
 * The run's time bound, in minutes: when reached, it stops and terminates its pods. The default is
 * also the most a run may ask: 60 on Runpod, and 120 on Salad, whose nodes may download an image
 * for 18 minutes each before Codeman moves the pod to another, which Salad does not bill (decision
 * 30 of the plan for generators).
 */
export const DEFAULT_MINUTES = 60;
export const SALAD_MINUTES = 120;
const MIN_MINUTES = 15;

/**
 * What the check can run: a pod that serves on Ollama, one on vLLM, a release the policy blocks
 * (no pod), a vLLM pod whose model does not fit the GPU (step 4 of the plan), on Salad only, a
 * probe of what its API refuses in the Ollama pod's creation, which starts no instance, and a
 * group's pod whose generators make a file of each kind asked and swap with its vLLM or Ollama
 * model, measured (steps 13 and 21 of the plan for generators).
 */
export const CHECKS = ["ollama", "vllm", "blocked", "unfit", "probe", "generate"] as const;
export type CheckName = (typeof CHECKS)[number];
export const DEFAULT_CHECKS: readonly CheckName[] = ["ollama", "vllm"];

/** The kinds the `generate` check may make, each with the manifest's model of that kind. */
export const GENERATE_KINDS = ["image", "video", "speech", "music", "3d"] as const;
export type GenerateKind = (typeof GENERATE_KINDS)[number];
export const DEFAULT_GENERATE_KINDS: readonly GenerateKind[] = ["image"];
/**
 * How vLLM swaps with the generators (decision 6 of the plan for generators): put to sleep at
 * level 1, Codeman's default since step 19, when the host's memory holds it, or stopped and
 * started again, which `PodSettings.vllmSwap` asks for. Ollama always unloads with `keep_alive: 0`,
 * so the input is ignored on Ollama.
 */
export const VLLM_SWAPS = ["sleep", "restart"] as const;
export type VllmSwap = (typeof VLLM_SWAPS)[number];
export const DEFAULT_VLLM_SWAP: VllmSwap = "sleep";
/** The engine of the `generate` check's group pod, with its model of `DEFAULT_MODELS`. */
export const GENERATE_ENGINES = ["vllm", "ollama"] as const;
export type GenerateEngine = (typeof GENERATE_ENGINES)[number];
export const DEFAULT_GENERATE_ENGINE: GenerateEngine = "vllm";
/**
 * What the `generate` check asks of each generator: `cheap`, its own small settings, within the
 * cost cap; `default`, only each task's required parameters, so that the generator server's
 * defaults apply (docs/inference/generator-server.md, "A job"), the peaks decision 19 needs.
 */
export const GENERATE_SETTINGS = ["cheap", "default"] as const;
export type GenerateSettings = (typeof GENERATE_SETTINGS)[number];
export const DEFAULT_GENERATE_SETTINGS: GenerateSettings = "cheap";

/** The tiny public models of the e2e suite. */
export const DEFAULT_MODELS = { ollama: "qwen2.5:0.5b", vllm: "Qwen/Qwen2.5-0.5B-Instruct" };
/** vLLM's tool call parser for Qwen2.5, as the e2e suite's vLLM scenarios set it. */
const TOOL_CALL_PARSER = "hermes";
/**
 * vLLM settings no GPU of `CANDIDATES.unfit` holds: about `UNFIT_KV_GB` of K/V cache. Codeman's
 * estimate refuses them before creating a pod (docs/plans/2026-11-23-estimate-the-fit-before-creating-a-pod.md).
 */
const UNFIT_VLLM = { "max-model-len": "32768", "max-num-seqs": "256" };

/** Ollama's model names: `name`, `namespace/name`, each with an optional `:tag`. */
const OLLAMA_MODEL =
  /^[a-z0-9][a-z0-9._-]{0,62}(\/[a-z0-9][a-z0-9._-]{0,62})?(:[A-Za-z0-9][A-Za-z0-9._-]{0,62})?$/;
const FULL_SHA = /^[0-9a-f]{40}$/;
/** A Runpod or Salad API key, as far as the check needs to tell: printable, without spaces. */
const API_KEY = /^[\x21-\x7e]{16,512}$/;
/** The directory of the pods' logs, such as the runner's temporary directory's. */
const LOGS_DIR = /^[A-Za-z0-9._/-]{1,200}$/;
/**
 * The variables of the check's environment whose values are secret beside the providers' keys,
 * such as a token the runner adds: hidden too, so that no line and no pod's log shows one.
 */
const SECRET_NAME = /(?:^|_)(?:API_?KEY|KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIALS?)(?:_|$)/i;

/** Each option, as `--<name>=<value>` or in its environment variable; the argument wins. */
const OPTIONS = {
  provider: "CODEMAN_POD_CHECK_PROVIDER",
  gpu: "CODEMAN_POD_CHECK_GPU",
  checks: "CODEMAN_POD_CHECK_CHECKS",
  "ollama-model": "CODEMAN_POD_CHECK_OLLAMA_MODEL",
  "vllm-model": "CODEMAN_POD_CHECK_VLLM_MODEL",
  "max-minutes": "CODEMAN_POD_CHECK_MAX_MINUTES",
  "max-usd": "CODEMAN_POD_CHECK_MAX_USD",
  community: "CODEMAN_POD_CHECK_COMMUNITY",
  "generate-kinds": "CODEMAN_POD_CHECK_GENERATE_KINDS",
  "vllm-swap": "CODEMAN_POD_CHECK_VLLM_SWAP",
  "generate-engine": "CODEMAN_POD_CHECK_GENERATE_ENGINE",
  "generate-settings": "CODEMAN_POD_CHECK_GENERATE_SETTINGS",
  "logs-dir": "CODEMAN_POD_CHECK_LOGS_DIR",
} as const;
type Option = keyof typeof OPTIONS;

export interface Inputs {
  provider: ProviderName;
  /** `auto`, or one GPU type of `GPU_TYPES`: on Salad, the classes of its model. */
  gpu: string;
  /** Whether pods may run on community hosts too: Runpod's Community Cloud, or Salad's. */
  community: boolean;
  checks: CheckName[];
  ollamaModel: string;
  vllmModel: string;
  maxMinutes: number;
  /** The run's cost cap, in USD: `MAX_RUN_USD` unless `--max-usd` asks for more. */
  maxUsd: number;
  /**
   * The `generate` check's kinds, in the order it makes them, its pod's engine, its settings, and
   * vLLM's swap, which Ollama ignores.
   */
  generateKinds: GenerateKind[];
  generateEngine: GenerateEngine;
  generateSettings: GenerateSettings;
  vllmSwap: VllmSwap;
  /**
   * Where each pod's log goes, one file per pod, fetched before the pod ends (decision 26 of the
   * plan for generators); none writes no file.
   */
  logsDir?: string | undefined;
  /** Only terminate every pod that names `OWNER`, as a workflow's last step does. */
  cleanup: boolean;
}

/**
 * The check's inputs, each checked against a strict pattern before use. A problem never repeats
 * the value given: an input could hold anything, workflow commands included.
 */
export function parseInputs(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): { inputs: Inputs } | { problem: string } {
  const given = new Map<Option, string>();
  let cleanup = false;
  for (const arg of argv) {
    if (arg === "--cleanup") {
      cleanup = true;
      continue;
    }
    const match = /^--([a-z-]+)=([\s\S]*)$/.exec(arg);
    const name = match?.[1] as Option | undefined;
    if (!match || !name || !(name in OPTIONS) || given.has(name)) {
      return {
        problem: `Unknown or repeated argument; the options are --cleanup, ${Object.keys(OPTIONS)
          .map((option) => `--${option}=`)
          .join(", ")}.`,
      };
    }
    given.set(name, match[2] as string);
  }
  const value = (name: Option): string | undefined => {
    const text = given.get(name) ?? env[OPTIONS[name]];
    return text === undefined || text.trim() === "" ? undefined : text.trim();
  };
  const provider = value("provider") ?? DEFAULT_PROVIDER;
  if (!(PROVIDERS as readonly string[]).includes(provider)) {
    return { problem: `The provider must be one of: ${PROVIDERS.join(", ")}.` };
  }
  const gpu = value("gpu") ?? DEFAULT_GPU;
  if (gpu !== "auto" && !GPU_TYPES.includes(gpu)) {
    // The IDs themselves no longer fit a reason's 300 characters.
    return {
      problem: "The GPU type must be auto, or one of the Runpod IDs of GPU_TYPES in check.ts.",
    };
  }
  const community = value("community") ?? "true";
  if (community !== "true" && community !== "false") {
    return { problem: "Community must be true or false." };
  }
  if (provider === "salad" && community === "false") {
    return { problem: "On Salad, community must be true: its hosts are community ones." };
  }
  const listed = value("checks")
    ?.split(",")
    .map((check) => check.trim()) ?? [...DEFAULT_CHECKS];
  if (
    listed.length === 0 ||
    new Set(listed).size !== listed.length ||
    !listed.every((check) => (CHECKS as readonly string[]).includes(check))
  ) {
    return { problem: `The checks must be a list of ${CHECKS.join(", ")}, each once.` };
  }
  if (listed.includes("probe") && provider !== "salad") {
    return { problem: "The probe check runs on Salad only." };
  }
  const kinds = value("generate-kinds")
    ?.split(",")
    .map((kind) => kind.trim()) ?? [...DEFAULT_GENERATE_KINDS];
  if (
    kinds.length === 0 ||
    new Set(kinds).size !== kinds.length ||
    !kinds.every((kind) => (GENERATE_KINDS as readonly string[]).includes(kind))
  ) {
    return {
      problem: `The generate kinds must be a list of ${GENERATE_KINDS.join(", ")}, each once.`,
    };
  }
  const vllmSwap = value("vllm-swap") ?? DEFAULT_VLLM_SWAP;
  if (!(VLLM_SWAPS as readonly string[]).includes(vllmSwap)) {
    return { problem: `The vLLM swap must be one of: ${VLLM_SWAPS.join(", ")}.` };
  }
  const generateEngine = value("generate-engine") ?? DEFAULT_GENERATE_ENGINE;
  if (!(GENERATE_ENGINES as readonly string[]).includes(generateEngine)) {
    return { problem: `The generate engine must be one of: ${GENERATE_ENGINES.join(", ")}.` };
  }
  const generateSettings = value("generate-settings") ?? DEFAULT_GENERATE_SETTINGS;
  if (!(GENERATE_SETTINGS as readonly string[]).includes(generateSettings)) {
    return { problem: `The generate settings must be one of: ${GENERATE_SETTINGS.join(", ")}.` };
  }
  const ollamaModel = value("ollama-model") ?? DEFAULT_MODELS.ollama;
  if (!OLLAMA_MODEL.test(ollamaModel)) {
    return { problem: "The Ollama model must be an Ollama name, such as qwen2.5:0.5b." };
  }
  const vllmModel = value("vllm-model") ?? DEFAULT_MODELS.vllm;
  if (vllmModel.length > 96 || !isHuggingFaceId(vllmModel)) {
    return {
      problem: "The vLLM model must be a Hugging Face ID, such as Qwen/Qwen2.5-0.5B-Instruct.",
    };
  }
  const most = provider === "salad" ? SALAD_MINUTES : DEFAULT_MINUTES;
  const minutes = value("max-minutes") ?? String(most);
  const maxMinutes = Number(minutes);
  if (!/^\d{1,3}$/.test(minutes) || maxMinutes < MIN_MINUTES || maxMinutes > most) {
    return {
      problem: `The max minutes must be a whole number from ${MIN_MINUTES} to ${most} on ${provider === "salad" ? "Salad" : "Runpod"}.`,
    };
  }
  const logsDir = value("logs-dir");
  if (logsDir !== undefined && (!LOGS_DIR.test(logsDir) || logsDir.split("/").includes(".."))) {
    return {
      problem:
        "The logs directory must be a path of letters, digits, dots, hyphens, underscores and slashes, without `..`.",
    };
  }
  const usd = value("max-usd") ?? String(MAX_RUN_USD);
  const maxUsd = Number(usd);
  if (!/^\d(\.\d{1,2})?$/.test(usd) || maxUsd <= 0 || maxUsd > MAX_RUN_USD_CEILING) {
    return {
      problem: `The max USD must be a number above 0 and at most ${MAX_RUN_USD_CEILING}, with at most two decimals.`,
    };
  }
  return {
    inputs: {
      provider: provider as ProviderName,
      gpu,
      community: community === "true",
      checks: listed as CheckName[],
      ollamaModel,
      vllmModel,
      maxMinutes,
      maxUsd,
      generateKinds: kinds as GenerateKind[],
      generateEngine: generateEngine as GenerateEngine,
      generateSettings: generateSettings as GenerateSettings,
      vllmSwap: vllmSwap as VllmSwap,
      ...(logsDir !== undefined ? { logsDir } : {}),
      cleanup,
    },
  };
}

/**
 * The commit whose gateway the pods download: `GITHUB_SHA` in GitHub Actions, which is the commit
 * `actions/checkout` checks out, and so the one `actionCommit` reads in Codeman's own jobs; else
 * the checkout's `HEAD`. Undefined when neither is a full SHA.
 */
export function runCommit(
  env: Readonly<Record<string, string | undefined>>,
  git: () => string,
): string | undefined {
  let commit = env.GITHUB_SHA?.trim() ?? "";
  if (commit === "") {
    try {
      commit = git().trim();
    } catch {
      return undefined;
    }
  }
  return FULL_SHA.test(commit) ? commit : undefined;
}

export interface CheckOptions {
  argv: readonly string[];
  env: Readonly<Record<string, string | undefined>>;
  /** Writes one line to the standard output. */
  write: (line: string) => void;
  /** `git rev-parse HEAD`, when `GITHUB_SHA` is unset. */
  git: () => string;
  fetch?: typeof fetch;
  /** Stops the run, as SIGINT and SIGTERM do: its pods are terminated all the same. */
  signal?: AbortSignal;
  now?: () => Date;
  wait?: (ms: number) => Promise<void>;
  /** Codeman's checkout, whose `dist/gateway.js` the pods download from the commit. */
  root?: string;
  /**
   * Codeman's generator files, for the `generate` check: the checkout's, as a pod downloads them
   * from the commit, by default.
   */
  generatorFiles?: () => GeneratorFiles;
  /**
   * For tests: each generator's peak GPU memory, by model, which `open-key` reads to decide
   * whether a group's pod's services coexist; `GENERATOR_PEAKS` by default.
   */
  generatorPeaks?: Readonly<Record<string, number>>;
}

/** A GPU type on a cloud, as its provider lists it now. */
export interface Candidate {
  gpu: string;
  cloud: Cloud;
  /** USD per hour for one GPU. */
  hourly: number;
  memoryGb: number | undefined;
  /** Whether the provider lists room for one pod now. */
  room: boolean;
  /** The provider's own words on that room, printed after the price. */
  roomFields: Fields;
  /** The most disk a pod may ask on it, in GB, when the provider bounds it: Salad's classes. */
  maxDiskGb?: number | undefined;
}

/** What the check needs of a GPU cloud, beside Codeman's adapter's pods. */
export interface CheckProvider {
  name: ProviderName;
  host: PodHost;
  /** The account the adapter uses: its key derives the gateways' admin tokens. */
  account: GpuAccount;
  /** The pods' priority, as Codeman's `priority` setting names it; the provider's default if unset. */
  priority?: string;
  /** The kind of host a pod names when no GPU type is read, as for `blocked`. */
  cloud: Cloud;
  /**
   * The GPU types a check may take, read now, each on each kind of host the inputs allow;
   * undefined where the provider does not know or offer one, or could not be read. With
   * `hostMemoryGb`, the pod's host memory (step 29 of the plan for generators): a GPU type whose
   * hosts cannot give it has no room.
   */
  read(
    check: PodCheck,
    engine: "ollama" | "vllm",
    hostMemoryGb?: number,
  ): Promise<(Candidate | undefined)[]>;
  /** Records the node a pod's instance runs on, at each read of its state. */
  observe?(id: string): Promise<void>;
  /** Whether a pod moved to another node while the check watched it: the provider lost its node. */
  moved?(id: string): Promise<boolean>;
  /**
   * The time the provider bills a pod for, from what `observe` saw, when that is narrower than the
   * pod's life and known: Salad's alone, which bills only while its instance runs.
   */
  billed?(id: string): BilledSpan | undefined;
  /**
   * The last lines of a pod's system log, the host's lifecycle stream, which shows its image's
   * pull: Runpod's alone (decision 29 of the plan for generators).
   */
  systemLog?(id: string): Promise<PodLogLine[]>;
  /**
   * Sends variants of the creation's body for this pod, each stopped so that nothing is billed,
   * and deletes each group created, to find what in its command the provider refuses: Salad's
   * alone. `wait` paces the requests.
   */
  probe?(
    spec: PodSpec,
    hide: (value: string) => void,
    wait: (ms: number) => Promise<void>,
  ): Promise<ProbeOutcome>;
}

/** How a check ended: `infrastructure` when the provider lost the pod's node, not Codeman. */
type Outcome = "pass" | "fail" | "infrastructure";

/** Runs the pod check, and gives its exit code: 0 when every check and the cleanup pass. */
export async function podCheck(options: CheckOptions): Promise<number> {
  const { env } = options;
  const report = new Report(options.write, env.GITHUB_ACTIONS === "true");
  // Masked before anything else, though GitHub masks a secret already. Salad's organization and
  // project are no secret, but name the account.
  for (const name of [
    "CODEMAN_RUNPOD_API_KEY",
    "CODEMAN_SALAD_API_KEY",
    "CODEMAN_SALAD_ORGANIZATION",
    "CODEMAN_SALAD_PROJECT",
  ]) {
    report.hide(env[name]?.trim() || undefined);
  }
  for (const [name, value] of Object.entries(env)) {
    if (SECRET_NAME.test(name)) report.hide(value?.trim() || undefined);
  }
  const parsed = parseInputs(options.argv, env);
  if ("problem" in parsed) {
    report.line("inputs", { result: "fail", reason: parsed.problem });
    return 2;
  }
  const { inputs } = parsed;
  const fetchFn = options.fetch ?? fetch;
  const now = options.now ?? (() => new Date());
  const wait = options.wait ?? ((ms: number) => new Promise((done) => setTimeout(done, ms)));
  const provider = checkProvider(inputs, env, fetchFn, now);
  if ("problem" in provider) {
    report.line("inputs", { result: "fail", reason: provider.problem });
    return 2;
  }
  if (inputs.cleanup) return cleanupAll(report, provider.host);
  const key = provider.account.key;
  report.line("inputs", {
    result: "pass",
    provider: inputs.provider,
    gpu: inputs.gpu,
    community: inputs.community,
    checks: inputs.checks.join(","),
    max_minutes: inputs.maxMinutes,
    max_usd: inputs.maxUsd,
    ...(inputs.checks.includes("generate")
      ? {
          kinds: inputs.generateKinds.join(","),
          engine: inputs.generateEngine,
          settings: inputs.generateSettings,
          // Ollama unloads with `keep_alive: 0`: vLLM's swap does not apply.
          vllm_swap: inputs.generateEngine === "vllm" ? inputs.vllmSwap : "ignored",
        }
      : {}),
  });

  const commit = runCommit(env, options.git);
  if (!commit) {
    report.line("gateway", {
      result: "fail",
      reason: "The run's commit is unknown: set GITHUB_SHA, or run from a git checkout.",
    });
    return 1;
  }
  const gateway = await servedGateway(fetchFn, options.root ?? ACTION_ROOT, commit);
  report.line("gateway", { result: gateway.ok ? "pass" : "fail", commit, reason: gateway.reason });
  if (!gateway.ok) return 1;

  const started = now().getTime();
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), inputs.maxMinutes * 60_000);
  const signal = options.signal
    ? AbortSignal.any([options.signal, deadline.signal])
    : deadline.signal;
  const tag = runTag(env);
  const pods = new TrackedPods(provider, report, signal, now, wait, {
    fetch: fetchFn,
    dir: inputs.logsDir,
  });
  const context: Context = {
    report,
    say: (event, fields) => {
      if (!signal.aborted) report.line(event, fields);
    },
    key,
    provider,
    inputs,
    gateway: gateway.artifact,
    pods,
    store: new MemoryStore(),
    pool: { id: `${OWNER}-${tag}`, members: [OWNER] },
    releases: {
      gateway: () => gateway.artifact,
      osv: new Osv(fetchFn),
      cache: new MemoryReleaseCheckCache(),
      generators:
        options.generatorFiles ??
        (() => ({ ...checkoutFiles(options.root ?? ACTION_ROOT, commit), fetch: fetchFn })),
    },
    fetch: fetchFn,
    now,
    wait: options.wait,
    deadlineAt: started + inputs.maxMinutes * 60_000,
    runId: tag,
    generatorPeaks: options.generatorPeaks,
  };
  const results: Outcome[] = [];
  try {
    for (const check of inputs.checks) {
      if (signal.aborted) break;
      pods.check = check;
      try {
        results.push(await untilStopped(runCheck(context, check), signal));
      } catch (error) {
        results.push("fail");
        if (error instanceof Stopped) {
          const reason = deadline.signal.aborted
            ? "The run reached its max minutes."
            : "The run was interrupted.";
          // A start the stop cut short still gives its phases so far (decision 30 of the plan
          // for generators).
          const cut = context.starting;
          if (cut) report.line(cut.event, { result: "stopped", reason, ...cut.fields() });
          report.line(check, { result: "stopped", reason });
          break;
        }
        report.line(check, { result: "fail", ...failure(report, error) });
      }
    }
  } finally {
    clearTimeout(timer);
    const cleanup = await pods.cleanup(context.pool.id);
    report.line("cleanup", {
      result: cleanup.ok ? "pass" : "fail",
      pods: cleanup.pods,
      leftover_pods: cleanup.leftovers,
    });
    results.push(cleanup.ok ? "pass" : "fail");
  }
  const complete = results.length > inputs.checks.length;
  const passed = complete && results.every((result) => result === "pass");
  const infrastructure = complete && !passed && results.every((result) => result !== "fail");
  const end = now().getTime();
  // On Salad, which bills only while an instance runs: the run's pods for that time, where the
  // check saw it, else for their whole life.
  const billed = provider.billed ? pods.costUsd(end, provider.billed) : undefined;
  report.line("done", {
    result: passed ? "pass" : infrastructure ? "infrastructure" : "fail",
    total_s: seconds(started, end),
    ...(billed ? { cost_usd: usd(billed.usd), cost_basis: billed.basis } : {}),
    // What the run's pods cost at their listed prices over their whole life, from before their
    // creation to their termination: an upper bound, which the run's cap counts.
    pods_cost_usd: usd(pods.spentUsd(end)),
  });
  return passed ? 0 : 1;
}

/**
 * The provider the inputs name, with its account from the environment, each value checked against
 * a pattern; a problem never repeats one.
 */
function checkProvider(
  inputs: Inputs,
  env: Readonly<Record<string, string | undefined>>,
  fetchFn: typeof fetch,
  now: () => Date,
): CheckProvider | { problem: string } {
  if (inputs.provider === "salad") {
    const key = env.CODEMAN_SALAD_API_KEY?.trim() ?? "";
    const organization = env.CODEMAN_SALAD_ORGANIZATION?.trim() ?? "";
    const project = env.CODEMAN_SALAD_PROJECT?.trim() ?? "";
    if (!API_KEY.test(key)) {
      return { problem: "CODEMAN_SALAD_API_KEY must hold a Salad API key." };
    }
    if (!SALAD_NAME.test(organization) || !SALAD_NAME.test(project)) {
      return {
        problem:
          "CODEMAN_SALAD_ORGANIZATION and CODEMAN_SALAD_PROJECT must hold Salad's names of an organization and a project.",
      };
    }
    return saladProvider(
      { key, organization, project },
      fetchFn,
      () => now().getTime(),
      inputs.gpu,
    );
  }
  const key = env.CODEMAN_RUNPOD_API_KEY ?? "";
  if (!API_KEY.test(key)) {
    return { problem: "CODEMAN_RUNPOD_API_KEY must hold a Runpod API key." };
  }
  const runpod = new Runpod(key, fetchFn, now);
  return {
    name: "runpod",
    host: runpod.pods,
    account: { key },
    cloud: "secure",
    systemLog: (id) =>
      runpod.podLog(id, {
        source: "system",
        tail: SYSTEM_LOG_LINES,
        timeoutMs: SYSTEM_LOG_MS,
        idleMs: SYSTEM_LOG_IDLE_MS,
      }),
    read: async (check, engine, hostMemoryGb) => {
      const gpus = inputs.gpu === "auto" ? CANDIDATES[check] : [inputs.gpu];
      const clouds: Cloud[] = inputs.community ? ["secure", "community"] : ["secure"];
      const read: (Candidate | undefined)[] = [];
      // vLLM's image and the generators' torch each need CUDA 13.0, as Codeman asks of the pod.
      const cuda =
        engine === "vllm" ? VLLM_MIN_CUDA : check === "generate" ? GENERATORS_MIN_CUDA : undefined;
      for (const gpu of gpus) {
        for (const cloud of clouds) {
          read.push(await catalogRead(fetchFn, key, gpu, cloud, cuda, hostMemoryGb));
        }
      }
      return read;
    },
  };
}

/** What one check needs. */
interface Context {
  report: Report;
  /** Prints a line, unless the run was stopped: work that lost the race prints nothing. */
  say: (event: string, fields: Fields) => void;
  key: string;
  provider: CheckProvider;
  inputs: Inputs;
  gateway: GatewayArtifact;
  pods: TrackedPods;
  store: MemoryStore;
  pool: Pool;
  releases: PodReleases;
  fetch: typeof fetch;
  now: () => Date;
  wait: ((ms: number) => Promise<void>) | undefined;
  /** When the run stops at its max minutes. */
  deadlineAt: number;
  runId: string;
  generatorPeaks: Readonly<Record<string, number>> | undefined;
  /**
   * The start an attempt is making now (`startPod`): its line's event, and its fields after its
   * result, read when asked.
   */
  starting?: { event: string; fields: () => Fields } | undefined;
}

function runCheck(context: Context, check: CheckName): Promise<Outcome> {
  switch (check) {
    case "ollama":
    case "vllm":
      return serveCheck(context, check);
    case "blocked":
      return blockedCheck(context);
    case "unfit":
      return unfitCheck(context);
    case "probe":
      return probeCheck(context);
    case "generate":
      return generateCheck(context);
  }
}

/** What Codeman logs: nothing is printed, since its lines name pods. */
const SILENT: Log = { info: () => {}, warning: () => {}, error: () => {} };

/** The run each check opens: one task, with a limit the gateway will not reach. */
function runRequest(context: Context) {
  return {
    task: "1",
    runId: context.runId,
    limit: context.inputs.maxUsd,
    reservationMs: context.inputs.maxMinutes * 60_000,
  };
}

/** Codeman's self-hosted inference on a pod of the engine, as `open-key` builds it. */
function podInference(
  context: Context,
  engine: "ollama" | "vllm",
  on: { gpu: string; cloud: Cloud },
  vllm: Record<string, string> = {},
  releases: PodReleases = context.releases,
  gpu: GpuProvider = context.pods.provider,
  extra: Pick<PodSettings, "generators" | "vllmSwap"> = {},
): PodInference {
  const settings: PodSettings = {
    model: engine === "ollama" ? context.inputs.ollamaModel : context.inputs.vllmModel,
    engine: ENGINES[engine] as InferenceEngine,
    pods: [],
    gpuType: on.gpu,
    image: podImage(engine),
    reuse: "run",
    parallel: 1,
    // Codeman's `hosts` setting: the provider creates the pod on that kind of host alone.
    hosts: [on.cloud],
    ...(context.provider.priority ? { priority: context.provider.priority } : {}),
    ...(engine === "vllm"
      ? { vllm: checkedVllm({ "tool-call-parser": TOOL_CALL_PARSER, ...vllm }) }
      : {}),
    ...extra,
  };
  return new PodInference(settings, {
    repository: { owner: OWNER, name: "pod-check" },
    gpu,
    account: context.provider.account,
    store: context.store,
    pool: context.pool,
    now: context.now,
    // The check notes each gateway's first answer, which the start line gives as `gateway_s`.
    fetch: context.pods.watch(context.fetch),
    ...(context.wait ? { wait: context.wait } : {}),
    ...(context.generatorPeaks ? { generatorPeaks: context.generatorPeaks } : {}),
    releases,
  });
}

/**
 * A pod that serves: its start, then that the bootstrap verified Node.js and the gateway, the
 * gateway's health, the fit against the GPU, one chat answer through the provider's proxy (Runpod's,
 * or Salad's Container Gateway), and its end.
 */
async function serveCheck(context: Context, engine: "ollama" | "vllm"): Promise<Outcome> {
  const { say } = context;
  const model = engine === "ollama" ? context.inputs.ollamaModel : context.inputs.vllmModel;
  const before = context.pods.count;
  const started = await startPod(context, engine, engine);
  if (started.kind === "none") return "fail";
  const { candidate, start, attempt } = started;
  if (started.kind === "failed") {
    const host = hostFault(context.report, started.error);
    say(`${engine}.start`, {
      ...(host ?? startFailure(context.report, started.error, candidate)),
      ...started.fields,
    });
    if (host) return "infrastructure";
    return interrupted(context, `${engine}.start`, context.pods.idsSince(before));
  }
  const { opened, inference } = started;
  context.report.hide(opened.credential);
  const handle = JSON.parse(opened.handle) as PodHandle;
  context.report.hide(handle.podId);
  context.report.hide(handle.url);
  context.report.hide(handle.nonce);
  const serving = context.now().getTime();
  const created = context.pods.createdAt(handle.nonce) ?? start;
  say(`${engine}.start`, {
    result: "pass",
    engine,
    model,
    attempt,
    ...candidateFields(candidate),
    create_s: seconds(start, created),
    ...context.pods.phaseFields(handle.podId, false),
    serve_s: seconds(created, serving),
  });
  const results: boolean[] = [];
  let moved = false;
  const { observe } = context.provider;
  // While it serves, its instance runs: when it started running is when the provider bills from.
  if (observe) await observe(handle.podId).catch(() => undefined);
  try {
    const status = await adminStatus(context, handle).catch(() => undefined);
    const bootstrap = bootstrapFields(context, handle.nonce, engine, status);
    say(`${engine}.bootstrap`, bootstrap);
    results.push(bootstrap.result === "pass");
    const health = await healthFields(context, handle);
    say(`${engine}.health`, health);
    results.push(health.result === "pass");
    const fit = fitFields(engine, status, candidate.memoryGb);
    say(`${engine}.fit`, fit);
    results.push(fit.result === "pass");
    const chat = await chatFields(context, opened, model);
    say(`${engine}.chat`, chat);
    results.push(chat.result === "pass");
    // Before the pod ends, while the provider still lists its instance.
    if (!results.every(Boolean)) {
      moved = (await interrupted(context, engine, [handle.podId])) === "infrastructure";
    }
  } finally {
    try {
      if (observe) await observe(handle.podId).catch(() => undefined);
      const usage = await inference.close(opened.handle, SILENT);
      const billed = context.provider.billed
        ? context.pods.costUsd(context.now().getTime(), context.provider.billed, [handle.podId])
        : undefined;
      say(`${engine}.end`, {
        result: "pass",
        // Codeman's cost of the run; on Salad, what Salad bills the pod for so far, and Codeman's
        // own estimate of the run beside it, which counts from the pod's creation.
        ...endCost(context, handle.podId, usage.cost, billed),
        total_s: seconds(start, context.now().getTime()),
      });
      results.push(true);
    } catch (error) {
      say(`${engine}.end`, failure(context.report, error));
      results.push(false);
    }
  }
  return results.every(Boolean) ? "pass" : moved ? "infrastructure" : "fail";
}

/**
 * A check's end line's cost: Codeman's cost of the run; on Salad, what Salad bills the pod for so
 * far, and Codeman's own estimate of the run beside it, which counts from the pod's creation. On
 * Runpod, the pods given up for a slow start, which Runpod billed from their creation and
 * Codeman's ledger counts apart, are added, and given as `replaced_cost_usd` (decision 29 of the
 * plan for generators).
 */
function endCost(
  context: Context,
  podId: string,
  cost: number,
  billed: { usd: number; basis: string } | undefined,
): Fields {
  if (billed) return { cost_usd: usd(billed.usd), cost_basis: billed.basis, estimate_usd: cost };
  const replaced = context.pods.replacedUsd(podId, context.now().getTime());
  if (!(replaced > 0)) return { cost_usd: cost };
  return { cost_usd: usd(cost + replaced), replaced_cost_usd: usd(replaced) };
}

/** Why a check failed when the provider moved its pod to another node. */
const MOVED =
  "The provider moved the pod to another node meanwhile: its node was lost, which is the infrastructure's failure, not Codeman's.";

/**
 * A failed check's outcome: `infrastructure`, printed on `<event>.infrastructure`, when the
 * provider moved one of its pods to another node, else `fail`. Only Salad says.
 */
async function interrupted(
  context: Context,
  event: string,
  ids: readonly string[],
): Promise<Outcome> {
  const { moved } = context.provider;
  if (!moved) return "fail";
  for (const id of ids) {
    if (await moved(id).catch(() => false)) {
      context.say(`${event}.infrastructure`, { result: "infrastructure", reason: MOVED });
      return "infrastructure";
    }
  }
  return "fail";
}

/**
 * A blocked release starts no pod (step 4 of the plan): Ollama's pinned release without its
 * exceptions, which OSV.dev's advisories then block. No pod may be created meanwhile.
 */
async function blockedCheck(context: Context): Promise<Outcome> {
  const ollama = ENGINE_RELEASES.ollama;
  if (!ollama) throw new Error("The catalog pins no Ollama release.");
  const before = context.pods.count;
  // The policy blocks before anything reads the GPU type, which is any.
  const inference = podInference(
    context,
    "ollama",
    { gpu: CANDIDATES.ollama[0] as string, cloud: context.provider.cloud },
    {},
    {
      ...context.releases,
      engines: { ...ENGINE_RELEASES, ollama: { ...ollama, exceptions: [] } },
    },
  );
  let error: unknown;
  try {
    const opened = await inference.open(runRequest(context), SILENT);
    await inference.close(opened.handle, SILENT).catch(() => undefined);
  } catch (caught) {
    error = caught;
  }
  const created = context.pods.count - before;
  const blocked = causeOf(error) instanceof ReleaseBlocked;
  const passed = blocked && created === 0;
  const { result: _, ...found } =
    error === undefined ? { result: "" } : failure(context.report, error);
  context.say("blocked", {
    result: passed ? "pass" : "fail",
    ...found,
    ...(blocked ? {} : { reason: "The release policy did not block the release." }),
    pods: created,
  });
  return passed ? "pass" : "fail";
}

/**
 * A model that does not fit fails with the fit's message (step 4 of the plan): a vLLM pod whose
 * explicit settings no GPU of the list holds. Codeman's estimate refuses it before creating a
 * pod, so it costs nothing; the gateway's own fit message stays with the e2e suite's
 * `failures/fit-vllm-explicit`.
 */
async function unfitCheck(context: Context): Promise<Outcome> {
  const before = context.pods.count;
  const started = await startPod(context, "unfit", "vllm", UNFIT_VLLM);
  if (started.kind === "none") return "fail";
  const { candidate, start, attempt } = started;
  let error: unknown;
  if (started.kind === "opened") {
    await started.inference.close(started.opened.handle, SILENT).catch(() => undefined);
  } else {
    error = started.error;
  }
  const cause = causeOf(error);
  // Refused by Codeman's estimate, before any pod: no time is billed.
  const fit = cause instanceof FitRefused && /does not fit the GPU/.test(cause.message);
  const created = context.pods.count - before;
  const passed = fit && created === 0;
  const { result: _, ...found } =
    error === undefined
      ? { result: "", reason: "The pod served the model, which should not fit." }
      : startFailure(context.report, error, candidate);
  context.say("unfit", {
    result: passed ? "pass" : "fail",
    engine: "vllm",
    model: context.inputs.vllmModel,
    ...found,
    attempt,
    ...candidateFields(candidate),
    pods: created,
    total_s: seconds(start, context.now().getTime()),
  });
  if (passed) return "pass";
  return interrupted(context, "unfit", context.pods.idsSince(before));
}

/**
 * What the `generate` check asks of each kind: with `cheap` settings, the cheapest that still
 * exercise its pipeline, so that the dispatch stays within its cost cap; with `default`, only the
 * parameters the task requires (`required`), so that the generator server's defaults apply. The
 * 3D model's source image is sent either way.
 */
const GENERATIONS: Readonly<
  Record<
    GenerateKind,
    {
      params: Record<string, unknown>;
      required: readonly string[];
      format: "webp" | "mp4" | "opus" | "glb";
    }
  >
> = {
  image: {
    params: {
      prompt: "A red apple on a white table, soft studio light.",
      width: 512,
      height: 512,
      steps: 4,
      seed: 1,
    },
    required: ["prompt"],
    format: "webp",
  },
  video: {
    // 25 frames, a 4k + 1 count, at 12 fps: about two seconds.
    params: {
      prompt: "A red apple rolls slowly across a white table, soft studio light.",
      width: 640,
      height: 352,
      frames: 25,
      fps: 12,
      steps: 20,
      seed: 1,
    },
    required: ["prompt"],
    format: "mp4",
  },
  speech: {
    params: {
      text: "Codeman checks its speech generator.",
      voice: "A calm, clear voice.",
      max_seconds: 10,
      seed: 1,
    },
    required: ["text"],
    format: "opus",
  },
  music: {
    params: { prompt: "Calm solo piano, slow tempo.", seconds: 10, seed: 1 },
    required: ["prompt"],
    format: "opus",
  },
  "3d": { params: { resolution: 128, seed: 1 }, required: [], format: "glb" },
};

/** The parameters the `generate` check sends for `kind` with `settings`. */
export function generationParams(
  kind: GenerateKind,
  settings: GenerateSettings,
): Record<string, unknown> {
  const { params, required } = GENERATIONS[kind];
  if (settings === "cheap") return { ...params };
  return Object.fromEntries(Object.entries(params).filter(([name]) => required.includes(name)));
}

/**
 * Whether the `generate` check prefers GPUs of `VIDEO_DEFAULT_GB` or more: a video at the
 * generator server's defaults may not fit 24 GB.
 */
export function prefersLargeGpu(inputs: Inputs): boolean {
  return inputs.generateSettings === "default" && inputs.generateKinds.includes("video");
}

/** The kinds the generators' manifest knows, by the check's name for each. */
const MANIFEST_KINDS: Readonly<Record<GenerateKind, GeneratorKind>> = {
  image: "image",
  video: "video",
  speech: "speech",
  music: "music",
  "3d": "3d",
};

/** How often the check reads whether the pod's third stage is done. */
const INSTALL_POLL_MS = 30_000;

/**
 * A group's pod (steps 13, 21 and 27 of the plan for generators): Codeman's vLLM or Ollama pod
 * with the manifest's model of each kind asked. It waits for the third stage, then makes one file
 * of each kind through the tools' own pod client and checks its format from its bytes. When the
 * pod's services swap, as the supervisor says, it asks one chat after each job, which waits for
 * the engine to come back; when they coexist, one chat while each job runs. Prints the
 * supervisor's measures: each generator's load, run and peak GPU memory, and the engine's unload
 * and load, in vLLM's swap mode asked, which answer decision 6. A host whose CUDA is too old for
 * vLLM or the generators, or whose memory ran out while a generator loaded or ran, ends it as
 * `infrastructure`. Its GPU types are read on hosts with the memory the pod asks for (step 29).
 */
async function generateCheck(context: Context): Promise<Outcome> {
  const { say, inputs } = context;
  const generators = manifestGenerators(context.releases, inputs.generateKinds);
  if (typeof generators === "string") {
    say("generate.start", { result: "fail", reason: generators });
    return "fail";
  }
  const engine = inputs.generateEngine;
  const model = engine === "ollama" ? inputs.ollamaModel : inputs.vllmModel;
  const swap = engine === "vllm" ? { vllm_swap: inputs.vllmSwap } : {};
  const before = context.pods.count;
  const hostMemoryGb = await generateHostMemory(
    context,
    generators.map(({ generator }) => generator.model),
  );
  const started = await startPod(
    context,
    "generate",
    engine,
    {},
    {
      generators: generators.map(({ generator }) => generator),
      ...(engine === "vllm" && inputs.vllmSwap === "restart"
        ? { vllmSwap: "restart" as const }
        : {}),
    },
    hostMemoryGb,
  );
  if (started.kind === "none") return "fail";
  const { candidate, start, attempt } = started;
  if (started.kind === "failed") {
    const host = hostFault(context.report, started.error);
    say("generate.start", {
      ...(host ?? startFailure(context.report, started.error, candidate)),
      ...started.fields,
    });
    if (host) return "infrastructure";
    return interrupted(context, "generate.start", context.pods.idsSince(before));
  }
  const { opened, inference } = started;
  context.report.hide(opened.credential);
  const handle = JSON.parse(opened.handle) as PodHandle;
  context.report.hide(handle.podId);
  context.report.hide(handle.url);
  context.report.hide(handle.nonce);
  const created = context.pods.createdAt(handle.nonce) ?? start;
  const serving = context.now().getTime();
  say("generate.start", {
    result: "pass",
    engine,
    model,
    settings: inputs.generateSettings,
    ...swap,
    attempt,
    ...candidateFields(candidate),
    // The pod's disk and host memory, which Codeman sizes for the generators asked.
    disk_gb: context.pods.spec(handle.nonce)?.diskGb,
    host_memory_gb: context.pods.spec(handle.nonce)?.hostMemoryGb,
    create_s: seconds(start, created),
    ...context.pods.phaseFields(handle.podId, false),
    serve_s: seconds(created, serving),
  });
  const { observe } = context.provider;
  if (observe) await observe(handle.podId).catch(() => undefined);
  const results: boolean[] = [];
  let infrastructure = false;
  /** A job its host failed, which ends the check as `infrastructure` if all else passes. */
  let hostFailed = false;
  try {
    const install = await untilInstalled(context, handle);
    say("generate.install", { ...install, install_s: seconds(serving, context.now().getTime()) });
    if (install.result === "infrastructure") infrastructure = true;
    else results.push(install.result === "pass");
    if (install.result === "pass") {
      // The supervisor says whether the services swap: `open-key` decided, and the gateway swaps
      // instead when its engine cannot start beside the generators (step 26).
      const status = await adminStatus(context, handle).catch(() => undefined);
      const swaps = status?.generators?.swaps !== false;
      // The engine's first prompt on the pod, before any job: the loads before it run none, so
      // a cost paid once, such as CUDA compiling an engine's kernels, shows here and not in the
      // first job's chat (decision 25 of the plan for generators).
      const warm = await chatFields(context, opened, model);
      say("generate.warm", { ...warm, engine });
      results.push(warm.result === "pass");
      let image: Buffer | undefined;
      for (const { kind, generator } of generators) {
        const made = await generateOne(context, opened, handle, kind, generator.model, image, {
          swaps,
          memoryGb: candidate.memoryGb,
        });
        if (kind === "image" && made.bytes) image = made.bytes;
        say(`generate.${kind}`, made.fields);
        if (made.fields.result === "infrastructure") hostFailed = true;
        else results.push(made.fields.result === "pass");
      }
    }
    // Before the pod ends, while the provider still lists its instance.
    if (!results.every(Boolean) && !infrastructure) {
      infrastructure =
        (await interrupted(context, "generate", [handle.podId])) === "infrastructure";
    }
  } finally {
    try {
      if (observe) await observe(handle.podId).catch(() => undefined);
      const usage = await inference.close(opened.handle, SILENT);
      const billed = context.provider.billed
        ? context.pods.costUsd(context.now().getTime(), context.provider.billed, [handle.podId])
        : undefined;
      say("generate.end", {
        result: "pass",
        ...endCost(context, handle.podId, usage.cost, billed),
        total_s: seconds(start, context.now().getTime()),
      });
      results.push(true);
    } catch (error) {
      say("generate.end", failure(context.report, error));
      results.push(false);
    }
  }
  if (infrastructure) return "infrastructure";
  if (!results.every(Boolean)) return "fail";
  return hostFailed ? "infrastructure" : "pass";
}

/**
 * The host memory the `generate` check's pod asks for at least, in GB, as `open-key` sizes it
 * (`podHostMemory` in src/inference/host-memory.ts): the check reads the GPU types whose hosts give
 * it. Whether the services swap or run side by side depends on each GPU type's memory, so this is
 * the smaller of the two asks, which leaves out no GPU type that could serve; `open-key` reads the
 * room again for the exact one, before any pod. Undefined when the manifest cannot be read; without
 * vLLM's weights when Hugging Face cannot be.
 */
async function generateHostMemory(
  context: Context,
  served: readonly string[],
): Promise<number | undefined> {
  let manifest: GeneratorManifest;
  try {
    const files = context.releases.generators?.();
    if (!files) return undefined;
    manifest = parseManifest(JSON.parse(files.read(GENERATORS_MANIFEST).toString("utf8")));
  } catch {
    return undefined;
  }
  const models = withHelpers(manifest, served);
  const { inputs } = context;
  const hub = new HuggingFace(context.fetch);
  const engine: HostEngine =
    inputs.generateEngine === "vllm"
      ? {
          name: "vllm",
          weightsBytes: await hub
            .model(inputs.vllmModel)
            .then(({ weightsBytes }) => weightsBytes)
            .catch(() => undefined),
          images: await hub.vision(inputs.vllmModel).catch(() => true),
        }
      : { name: "ollama" };
  const held = heldGeneratorBytes(manifest, models);
  return Math.min(
    ...[true, false].map(
      (swaps) => podHostMemory(held, engine, { swaps, vllmSwap: inputs.vllmSwap }).gb,
    ),
  );
}

/** The words of `hostMemoryBlame` and `hostMemoryRefusal` (src/gateway/host.ts) that name the pod's limit. */
const HOST_MEMORY_TEXT = /ran out of memory \(its limit: (\d{1,6}(?:\.\d)?) GiB\)/;

/** Their words that name the limit and the ask. */
const MEMORY_ESTIMATE_TEXT =
  /ran out of memory at its limit of (\d{1,6}(?:\.\d)?) GiB, (?:above|at) the (\d{1,6}) GB Codeman asked for/;

/** The words of `HostCudaTooOld`'s message (src/gateway/host.ts) that name both versions. */
const HOST_CUDA_TEXT = /supports CUDA (\d{1,3}\.\d{1,3}), older than the (\d{1,3}\.\d{1,3}) that/;

/**
 * A refusal for the host's CUDA (decision 20 of the plan for generators), from a pod's start
 * failure with its code, or the generators' failure with theirs: `infrastructure`, naming the
 * host's CUDA and the one needed. Undefined for any other failure.
 */
function hostCuda(
  report: Report,
  error: unknown,
  code?: unknown,
  text?: unknown,
): Fields | undefined {
  const cause = causeOf(error);
  const message =
    cause instanceof PodStartFailure && cause.code === HOST_CUDA
      ? cause.message
      : code === HOST_CUDA
        ? typeof text === "string"
          ? text
          : ""
        : undefined;
  if (message === undefined) return undefined;
  const [, host, needed] = HOST_CUDA_TEXT.exec(message) ?? [];
  return {
    result: "infrastructure",
    error: "HostCudaTooOld",
    host_cuda: host,
    needed_cuda: needed,
    message:
      message === ""
        ? undefined
        : report.cleanMessage(message.replace(/^Pod \S+ did not serve \S+: /, "")),
    reason: `The host's driver supports CUDA ${host ?? "unknown"}, older than the ${needed ?? "unknown"} needed: the host's fault, not Codeman's.`,
  };
}

/**
 * A GPU Ollama could not use (decision 24 of the plan for generators), from a pod's start failure
 * with its code: `infrastructure`, the host's fault. Undefined for any other failure.
 */
function unusableGpu(report: Report, error: unknown): Fields | undefined {
  const cause = causeOf(error);
  if (!(cause instanceof PodStartFailure) || cause.code !== HOST_GPU) return undefined;
  return {
    result: "infrastructure",
    error: "HostGpuUnusable",
    message: report.cleanMessage(cause.message.replace(/^Pod \S+ did not serve \S+: /, "")),
    reason: "Ollama found no GPU it could use on the host: the host's fault, not Codeman's.",
  };
}

/** A pod's start failure for its host (`hostCuda`, `unusableGpu`); undefined for any other. */
function hostFault(report: Report, error: unknown): Fields | undefined {
  return hostCuda(report, error) ?? unusableGpu(report, error);
}

/** The manifest's model of each kind asked, the first it lists; or why one has none. */
function manifestGenerators(
  releases: PodReleases,
  kinds: readonly GenerateKind[],
): { kind: GenerateKind; generator: PodGenerator }[] | string {
  let models: Record<string, { kind?: GeneratorKind }>;
  try {
    const files = releases.generators?.();
    if (!files) return "Codeman cannot read its generators' manifest here.";
    models = parseManifest(JSON.parse(files.read(GENERATORS_MANIFEST).toString("utf8"))).models;
  } catch {
    return "Codeman's generators' manifest could not be read.";
  }
  const found: { kind: GenerateKind; generator: PodGenerator }[] = [];
  for (const kind of kinds) {
    const entry = Object.entries(models).find(([, one]) => one.kind === MANIFEST_KINDS[kind]);
    if (!entry) return `The generators' manifest has no model of kind ${kind}.`;
    found.push({ kind, generator: { kind: MANIFEST_KINDS[kind], model: entry[0] } });
  }
  return found;
}

/**
 * Waits for the pod's third stage to end, reading the gateway's status, until the deadline: its
 * generators known, and each family and model its run's kinds asked for prepared. A
 * gateway that gives none 5 times in a row ends the wait with its last HTTP status and what the
 * provider says of the pod: `stopped` is a pod that ended on its own, as when the provider's
 * credits run out.
 */
async function untilInstalled(context: Context, handle: PodHandle): Promise<Fields> {
  const wait = context.wait ?? ((ms: number) => new Promise((done) => setTimeout(done, ms)));
  let failures = 0;
  for (;;) {
    let http: number | undefined;
    const status = await adminStatus(context, handle, (code) => {
      http = code;
    }).catch(() => undefined);
    const state = status?.generators?.state;
    if (state === "ready") {
      // Each family and model the run asked for prepared, or one failed.
      const { preparation, failedFamilies, failedModels } = status?.generators ?? {};
      const parts = [
        ...Object.values(preparation?.families ?? {}),
        ...Object.values(preparation?.models ?? {}),
      ];
      if (parts.includes("failed")) {
        const failed = Object.keys({ ...failedFamilies, ...failedModels }).join(", ");
        return {
          result: "fail",
          reason: `The pod's third stage failed for ${failed || "a generator"}: see the pod's log.`,
        };
      }
      if (parts.every((part) => part === "prepared")) return { result: "pass" };
    }
    if (state === "failed") {
      const { failureCode, failure } = status?.generators ?? {};
      return (
        hostCuda(context.report, undefined, failureCode, failure) ?? {
          result: "fail",
          reason: "The pod's third stage failed: see the pod's log.",
        }
      );
    }
    failures = status === undefined ? failures + 1 : 0;
    if (failures >= 5) {
      const pod = await context.pods.provider.pods
        ?.get(handle.podId)
        .then((found) => found?.status ?? "gone")
        .catch(() => undefined);
      return {
        result: "fail",
        reason: "The gateway did not answer its status 5 times in a row.",
        http_status: http,
        pod_status: pod,
      };
    }
    if (status !== undefined && !status.generators) {
      return { result: "fail", reason: "The gateway reported no generators." };
    }
    if (context.now().getTime() + INSTALL_POLL_MS >= context.deadlineAt) {
      return { result: "fail", reason: "The third stage did not end before the run's deadline." };
    }
    await wait(INSTALL_POLL_MS);
  }
}

/**
 * One file of `kind`, through the tools' pod client with the run's token, its format checked from
 * its bytes; then the supervisor's measures, a failed job's too. When the services swap, one chat
 * after a job that gave its file, which waits for the engine to load again. When they coexist (step
 * 27 of the plan for generators), one chat sent as soon as the gateway queued the job, which runs
 * beside it at once: the engine must answer while the generator loads and runs. `memoryGb`: the
 * catalog's memory of the GPU, when the gateway does not report it.
 */
async function generateOne(
  context: Context,
  opened: OpenedRun,
  handle: PodHandle,
  kind: GenerateKind,
  model: string,
  image: Buffer | undefined,
  pod: { swaps: boolean; memoryGb: number | undefined },
): Promise<{ fields: Fields; bytes?: Buffer }> {
  const wait = context.wait;
  const { inputs } = context;
  const primaryModel = inputs.generateEngine === "ollama" ? inputs.ollamaModel : inputs.vllmModel;
  // Beside the job: the chat starts once the gateway answered its submission.
  let during: Promise<Fields> | undefined;
  const fetchFn: typeof fetch = async (input, init) => {
    const response = await context.fetch(input, init);
    const url = input instanceof Request ? input.url : String(input);
    if (
      !pod.swaps &&
      during === undefined &&
      (init?.method ?? "GET").toUpperCase() === "POST" &&
      url.endsWith("/generators/jobs") &&
      response.status === 202
    ) {
      during = chatFields(context, opened, primaryModel);
    }
    return response;
  };
  const backend: GeneratorBackend = podBackend(
    {
      gateway: handle.url,
      token: opened.credential,
      fetch: fetchFn,
      ...(wait ? { wait: (ms: number) => wait(ms) } : {}),
    },
    MANIFEST_KINDS[kind],
    model,
  );
  const [tool] = backend.tools;
  if (!tool) return { fields: { result: "fail", reason: "The pod client offers no tool." } };
  const { format } = GENERATIONS[kind];
  const generation: Generation = {
    tool: tool.name,
    params: generationParams(kind, inputs.generateSettings),
    images: kind === "3d" ? { image: image ?? objectPng() } : {},
    format,
    waitMs: tool.waitMs,
    signal: AbortSignal.timeout(Math.max(0, context.deadlineAt - context.now().getTime())),
  };
  const start = context.now().getTime();
  // The chat beside the job, as the line gives it.
  const duringFields = async (): Promise<Fields> => {
    if (pod.swaps) return { swaps: true };
    const chat: Fields = (await during) ?? {
      result: "fail",
      reason: "The gateway did not queue the job.",
    };
    return {
      swaps: false,
      chat_during_job_s: chat.chat_s,
      chat_during_job_http_status: chat.http_status,
      chatPassed: chat.result === "pass",
    };
  };
  let bytes: Buffer;
  try {
    bytes = (await backend.generate(generation)).bytes;
  } catch (error) {
    const { chatPassed: _, ...chat } = await duringFields();
    const beside = { ...chat, ...(await measuredFields(context, handle, model, pod.memoryGb)) };
    // Refused by the check before each job, or killed as it went.
    const when =
      beside.host_memory_action === "refused"
        ? "before the generator loaded"
        : "while the generator loaded or ran";
    // The host's memory killed the generator: the host's fault (decision 23 of the plan for
    // generators), as a host's CUDA.
    if (error instanceof GenerationError && error.code === HOST_MEMORY) {
      const limit = Number(HOST_MEMORY_TEXT.exec(error.message)?.[1]);
      return {
        fields: {
          result: "infrastructure",
          kind,
          model,
          error: "HostMemory",
          host_memory_limit_gib: Number.isFinite(limit) ? limit : undefined,
          message: context.report.cleanMessage(error.message),
          generate_s: seconds(start, context.now().getTime()),
          ...beside,
          reason: `The host ran out of memory ${when}: the host's fault, not Codeman's.`,
        },
      };
    }
    // The GPU failed the job, then its check (decision 34 of the plan for generators).
    if (error instanceof GenerationError && error.code === HOST_GPU) {
      return {
        fields: {
          result: "infrastructure",
          kind,
          model,
          error: "HostGpuUnusable",
          message: context.report.cleanMessage(error.message),
          generate_s: seconds(start, context.now().getTime()),
          ...beside,
          reason:
            "The GPU failed the job, then a check in a new process: the host's fault, not Codeman's.",
        },
      };
    }
    // The host gave what Codeman asked, and ran out of it: Codeman's estimate (step 41).
    if (error instanceof GenerationError && error.code === MEMORY_ESTIMATE) {
      const said = MEMORY_ESTIMATE_TEXT.exec(error.message);
      return {
        fields: {
          result: "fail",
          kind,
          model,
          error: "MemoryEstimate",
          host_memory_limit_gib: said ? Number(said[1]) : undefined,
          host_memory_asked_gb: said ? Number(said[2]) : undefined,
          message: context.report.cleanMessage(error.message),
          generate_s: seconds(start, context.now().getTime()),
          ...beside,
          reason: `The host ran out of the memory Codeman asked for ${when}: Codeman's estimate falls short, not the host's fault.`,
        },
      };
    }
    return {
      fields: {
        result: "fail",
        kind,
        model,
        error:
          error instanceof Error && /^[A-Za-z]{1,40}$/.test(error.constructor.name)
            ? error.constructor.name
            : "Error",
        message: error instanceof Error ? context.report.cleanMessage(error.message) : undefined,
        generate_s: seconds(start, context.now().getTime()),
        ...beside,
      },
    };
  }
  const generated = context.now().getTime();
  const found = sniff(bytes);
  const { chatPassed, ...beside } = await duringFields();
  // When the services swap, a chat after the job waits for the engine to load again.
  const after = pod.swaps ? await chatFields(context, opened, primaryModel) : undefined;
  const chatted = pod.swaps ? after?.result === "pass" : chatPassed === true;
  const measured = await measuredFields(context, handle, model, pod.memoryGb);
  return {
    bytes,
    fields: {
      result: found === format && chatted ? "pass" : "fail",
      kind,
      model,
      format: found ?? "unknown",
      bytes: bytes.length,
      generate_s: seconds(start, generated),
      ...beside,
      ...measured,
      chat_http_status: after?.http_status,
      chat_s: after?.chat_s,
      reason:
        found !== format
          ? `The file is not ${format}.`
          : chatted
            ? undefined
            : pod.swaps
              ? "The engine did not answer a chat after the job."
              : "The engine did not answer a chat during the job.",
    },
  };
}

/**
 * The supervisor's measures of the last job of `model`, passed or failed, and of its swap, each
 * left out when the gateway does not give it. `memoryGb`: as `generateOne` takes it.
 */
async function measuredFields(
  context: Context,
  handle: PodHandle,
  model: string,
  memoryGb: number | undefined,
): Promise<Fields> {
  const status = await adminStatus(context, handle).catch(() => undefined);
  const measured = status?.generators?.measured;
  const job = [...(measured?.jobs ?? [])].reverse().find((one) => one.model === model);
  // The last swap is this job's only when the job ran.
  const swap = (job && measured?.swap) ?? {};
  const number = (value: unknown) => (typeof value === "number" ? value : undefined);
  const action = job?.host_memory_action;
  return {
    // The job's: the engine's unload it waited for, its family's server's start, its model's load,
    // its run, and the GPU's memory before it and at its peak, with PyTorch's own peaks and what
    // its family's process keeps once it ended, against its total, as nvidia-smi gives it, else as
    // the catalog lists it; then the pod's host memory before it and at its peak.
    unload_s: number(job?.unload_s),
    server_start_s: number(job?.server_start_s),
    load_s: number(job?.load_s),
    run_s: number(job?.run_s),
    gpu_before_mib: number(job?.gpu_before_mib),
    gpu_peak_mib: number(job?.gpu_peak_mib),
    gpu_allocated_peak_mib: number(job?.gpu_allocated_peak_mib),
    gpu_reserved_peak_mib: number(job?.gpu_reserved_peak_mib),
    gpu_idle_mib: number(job?.gpu_idle_mib),
    gpu_memory_mib:
      number(measured?.gpu_total_mib) ?? (memoryGb === undefined ? undefined : memoryGb * 1024),
    host_memory_before_mib: number(job?.host_memory_before_mib),
    host_memory_peak_mib: number(job?.host_memory_peak_mib),
    // Its last check against the host's memory before it loaded, and what it took to make room.
    host_memory_need_mib: number(job?.host_memory_need_mib),
    host_memory_room_mib: number(job?.host_memory_room_mib),
    host_memory_action: typeof action === "string" ? action : undefined,
    // The engine's swap: vLLM's way (a sleep may turn into a restart), the GPU's memory once
    // it unloaded, its load again and the memory after.
    vllm_swap_way: swap.way === "sleep" || swap.way === "restart" ? swap.way : undefined,
    gpu_after_unload_mib: number(swap.gpu_after_unload_mib),
    engine_load_s: number(swap.load_s),
    gpu_after_load_mib: number(swap.gpu_after_load_mib),
  };
}

/** A PNG of a red disc on white, 128 pixels square: the 3D generator's object without an image. */
export function objectPng(): Buffer {
  const size = 128;
  const rows: Buffer[] = [];
  for (let y = 0; y < size; y++) {
    const row = Buffer.alloc(1 + size * 3, 0xff);
    row[0] = 0;
    for (let x = 0; x < size; x++) {
      if ((x - size / 2) ** 2 + (y - size / 2) ** 2 <= (size * 0.35) ** 2) {
        row[1 + x * 3 + 1] = 0x20;
        row[1 + x * 3 + 2] = 0x20;
      }
    }
    rows.push(row);
  }
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([head, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from("\x89PNG\r\n\x1a\n", "latin1"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** The pod's spec reached the provider's `create`, which the probe stops there. */
class SpecCaught extends Error {}

/**
 * Salad's probe: the Ollama pod's spec as Codeman makes it, on the GPU class the `ollama` check
 * would take, stopped before its creation; then the variants of its body (`probeBodies` in
 * e2e/live/salad.ts), each stopped and deleted, with what Salad answered to each. Passes when
 * Salad accepts the whole body.
 */
async function probeCheck(context: Context): Promise<Outcome> {
  const { say, provider } = context;
  if (!provider.probe) throw new Error("The probe check runs on Salad only.");
  const [candidate] = await rankedCandidates(context, "ollama", "ollama", "probe");
  if (!candidate) return "fail";
  let caught: PodSpec | undefined;
  const catching: GpuProvider = {
    name: provider.name,
    pods: {
      ...(context.pods.provider.pods as PodHost),
      create: async (spec) => {
        const nonce = spec.env.CODEMAN_NONCE ?? "";
        context.report.hide(adminToken(context.key, nonce));
        context.report.hide(nonce);
        caught = spec;
        throw new SpecCaught("The probe stops before the creation.");
      },
    },
  };
  const inference = podInference(context, "ollama", candidate, {}, context.releases, catching);
  try {
    await inference.open(runRequest(context), SILENT);
  } catch (error) {
    if (!caught) {
      say("probe.spec", { result: "fail", ...failure(context.report, error) });
      return "fail";
    }
  }
  if (!caught) throw new Error("The probe's pod was created.");
  const { answers, cause, capped } = await provider.probe(
    caught,
    (value) => context.report.hide(value),
    context.wait ?? ((ms) => new Promise((done) => setTimeout(done, ms))),
  );
  for (const answer of answers) say(`probe.${answer.variant}`, probeFields(context.report, answer));
  const accepted = answers.filter((answer) => isAccepted(answer.status)).length;
  const leftovers = answers.filter((answer) => answer.deleted === false).length;
  const full = answers.find((answer) => answer.variant === "full");
  const passed = isAccepted(full?.status) && leftovers === 0;
  say("probe", {
    result: passed ? "pass" : "fail",
    accepted,
    rejected: answers.length - accepted,
    undeleted: leftovers,
    ...cause,
    capped: capped || undefined,
    reason: passed
      ? undefined
      : leftovers > 0
        ? "A probe's group could not be deleted: the cleanup deletes it."
        : CAUSES[cause.cause],
  });
  return passed ? "pass" : "fail";
}

/** What each cause of the probe means, for its summary line. */
const CAUSES: Readonly<Record<ProbeOutcome["cause"]["cause"], string>> = {
  none: "Salad took the whole body.",
  unknown: "Salad refused the creation, and the probe could not tell what in it.",
  "any-command": "Salad refused every command, even /bin/sh -c :.",
  "item-content":
    "Salad refused command items alone: the items, their tokens and the words it refused are named.",
  "total-chars": "Salad refused a command above a total size: the limit lies in the range.",
  "item-count": "Salad refused a command of 60 items.",
  "item-length": "Salad refused a command item of 1,000 characters.",
  throttled: "Salad answered 429: the probe stopped.",
};

function isAccepted(status: number | undefined): boolean {
  return status !== undefined && status >= 200 && status < 300;
}

/** A top-level key of a problem's body: a name, never a value. */
const PROBLEM_KEY = /^[A-Za-z_][A-Za-z0-9_-]{0,40}$/;
/**
 * A problem's `traceId`: an opaque trace of Salad's servers, which its support can look up. Only
 * a W3C `traceparent` or a run of hexadecimal digits and hyphens prints; anything else is withheld.
 */
const TRACE_ID = /^([0-9a-f]{2}-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}|[0-9a-f-]{16,64})$/;

/**
 * What a probe's answer may print: its status, the problem's text as `describeProblem` reads it,
 * cleaned, the names of the body's top-level keys, its `type` when that is a URL, its `traceId`
 * when that is one, its media type and size. Never another value of the body: `instance`, for one, names the organization and the
 * project.
 */
function probeFields(report: Report, answer: ProbeAnswer): Fields {
  if (answer.status === undefined) {
    return { result: "fail", error: "Error", reason: "The request failed before an answer." };
  }
  const facts = answer.facts ?? {};
  if (isAccepted(answer.status)) {
    return { result: "pass", ...facts, http_status: answer.status, deleted: answer.deleted };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(answer.body);
  } catch {
    parsed = undefined;
  }
  const problem =
    typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  const described = describeProblem(answer.body);
  const keys = problem ? Object.keys(problem).filter((key) => PROBLEM_KEY.test(key)) : [];
  return {
    result: "fail",
    ...facts,
    http_status: answer.status,
    message: described ? report.cleanMessage(described) : undefined,
    keys: keys.length > 0 ? keys.slice(0, 20).join(",") : undefined,
    type: typeof problem?.type === "string" ? problem.type : undefined,
    trace_id:
      typeof problem?.traceId === "string"
        ? TRACE_ID.test(problem.traceId)
          ? problem.traceId
          : "withheld"
        : undefined,
    content_type: answer.contentType?.split(";")[0]?.trim().toLowerCase(),
    body_bytes: Buffer.byteLength(answer.body),
  };
}

function candidateFields(candidate: Candidate): Fields {
  return {
    gpu: candidate.gpu,
    cloud: candidate.cloud,
    price_per_hour_usd: candidate.hourly,
    memory_gb: candidate.memoryGb,
    ...candidate.roomFields,
  };
}

/** What `startPod` gives: a pod that serves, a start that failed, or no GPU to try. */
type Started =
  | {
      kind: "opened";
      opened: OpenedRun;
      inference: PodInference;
      candidate: Candidate;
      start: number;
      attempt: number;
    }
  | {
      kind: "failed";
      error: unknown;
      candidate: Candidate;
      start: number;
      attempt: number;
      /** The pod the attempt created, if any. */
      pod: string | undefined;
      /** The start line's fields after its result (`attemptFields`), read when it failed. */
      fields: Fields;
    }
  | { kind: "none" };

/**
 * Starts the check's pod on the cheapest GPU type and cloud with room within the run's cost cap,
 * and, with `--gpu=auto`, on the next ones when Runpod has no room after all, `MAX_ATTEMPTS` at
 * most. Prints the choice, and each attempt that found no room; the caller prints the last one.
 * While an attempt runs, `Context.starting` gives its start line's fields, for the line the run's
 * stop prints in its place (decision 30 of the plan for generators).
 */
async function startPod(
  context: Context,
  check: PodCheck,
  engine: "ollama" | "vllm",
  vllm: Record<string, string> = {},
  extra: Pick<PodSettings, "generators" | "vllmSwap"> = {},
  hostMemoryGb?: number,
): Promise<Started> {
  const { say } = context;
  const ranked = await rankedCandidates(context, check, engine, check, hostMemoryGb);
  const attempts = context.inputs.gpu === "auto" ? MAX_ATTEMPTS : 1;
  let attempt = 0;
  for (const candidate of ranked) {
    if (attempt >= attempts) break;
    if (!withinCap(context, candidate.hourly)) continue;
    attempt++;
    const inference = podInference(
      context,
      engine,
      candidate,
      vllm,
      context.releases,
      context.pods.provider,
      extra,
    );
    const start = context.now().getTime();
    const before = context.pods.count;
    const fields = () =>
      attemptFields(
        context,
        check,
        engine,
        attempt,
        candidate,
        context.pods.idsSince(before).at(-1),
      );
    context.pods.allowCreate = true;
    context.pods.pendingHourly = candidate.hourly;
    context.pods.pendingMaxDiskGb = candidate.maxDiskGb;
    context.starting = { event: `${check}.start`, fields };
    try {
      // A group's pod prepares the generators of the kinds its run asks for.
      const kinds = [...new Set((extra.generators ?? []).map(({ kind }) => kind))];
      const opened = await inference.open(
        { ...runRequest(context), ...(kinds.length > 0 ? { generatorKinds: kinds } : {}) },
        SILENT,
      );
      return { kind: "opened", opened, inference, candidate, start, attempt };
    } catch (error) {
      const found = startFailure(context.report, error, candidate);
      const pod = context.pods.idsSince(before).at(-1);
      if (found.result !== "unavailable") {
        return { kind: "failed", error, candidate, start, attempt, pod, fields: fields() };
      }
      say(`${check}.start`, { ...found, ...fields() });
    } finally {
      context.pods.allowCreate = false;
      context.starting = undefined;
    }
  }
  if (attempt === 0 && ranked.length > 0) {
    say(`${check}.start`, {
      result: "fail",
      reason: `No GPU type with room fits the run's cost cap of ${context.inputs.maxUsd} USD any more.`,
    });
  }
  return { kind: "none" };
}

/**
 * The fields of a start line that did not serve, after its result: the engine, its model and, for
 * `generate`, its settings; the attempt and its GPU type; the pods the run created; and the phases
 * of the attempt's last pod so far, as for a start that ended in its last one. Failed, unavailable
 * and stopped starts give the same.
 */
function attemptFields(
  context: Context,
  check: PodCheck,
  engine: "ollama" | "vllm",
  attempt: number,
  candidate: Candidate,
  pod: string | undefined,
): Fields {
  const { inputs } = context;
  return {
    engine,
    model: engine === "ollama" ? inputs.ollamaModel : inputs.vllmModel,
    settings: check === "generate" ? inputs.generateSettings : undefined,
    attempt,
    ...candidateFields(candidate),
    pods: context.pods.count,
    ...context.pods.phaseFields(pod, true),
  };
}

/**
 * The check's GPU types on each allowed kind of host, as the provider lists them now: those with
 * room within the run's cost cap, cheapest first, ties in the provider's order; for a video at
 * the generator server's defaults, those of `VIDEO_DEFAULT_GB` or more before the others. Prints the
 * cheapest, and how many were considered and skipped, on `<check>.gpu`.
 */
async function rankedCandidates(
  context: Context,
  check: PodCheck,
  engine: "ollama" | "vllm",
  label: string = check,
  hostMemoryGb?: number,
): Promise<Candidate[]> {
  let read: (Candidate | undefined)[];
  try {
    read = await context.provider.read(check, engine, hostMemoryGb);
  } catch (error) {
    context.say(
      `${label}.gpu`,
      // The GPU type comes from `GPU_TYPES`: its sentence names nothing else.
      error instanceof NoGpuClass
        ? { result: "fail", reason: error.message }
        : { ...failure(context.report, error), result: "fail" },
    );
    return [];
  }
  let missing = 0;
  let noRoom = 0;
  let overCap = 0;
  let tooLarge = 0;
  const eligible: Candidate[] = [];
  for (const candidate of read) {
    if (!candidate) missing++;
    else if (check === "unfit" && !((candidate.memoryGb ?? Infinity) < UNFIT_MAX_GB)) tooLarge++;
    else if (!candidate.room) noRoom++;
    else if (!withinCap(context, candidate.hourly)) overCap++;
    else eligible.push(candidate);
  }
  // A video at the generator server's defaults: GPUs of `VIDEO_DEFAULT_GB` or more first.
  const large = check === "generate" && prefersLargeGpu(context.inputs);
  const rank = (candidate: Candidate) =>
    large && (candidate.memoryGb ?? 0) >= VIDEO_DEFAULT_GB ? 0 : 1;
  // Stable: ties keep the list's order, Secure Cloud first.
  eligible.sort((a, b) => rank(a) - rank(b) || a.hourly - b.hourly);
  const [first] = eligible;
  // On Salad, the classes an explicit GPU type took: those of its model.
  const classes =
    context.provider.name === "salad" && context.inputs.gpu !== "auto"
      ? [...new Set(read.flatMap((candidate) => (candidate ? [candidate.gpu] : [])))].join(",")
      : undefined;
  context.say(`${label}.gpu`, {
    result: first ? "pass" : overCap > 0 ? "fail" : "unavailable",
    ...(first ? candidateFields(first) : {}),
    classes: classes || undefined,
    candidates: read.length,
    eligible: eligible.length,
    no_room: noRoom,
    missing,
    over_cap: overCap,
    too_large: check === "unfit" ? tooLarge : undefined,
    preferred_memory_gb: large ? VIDEO_DEFAULT_GB : undefined,
    // The pod's host memory, which `no_room` counts the GPU types without hosts of.
    host_memory_gb: hostMemoryGb,
    reason: first
      ? undefined
      : overCap > 0
        ? `No GPU type with room fits the run's cost cap of ${context.inputs.maxUsd} USD: lower the max minutes, or raise the max USD.`
        : `No GPU type of the list has room now${hostMemoryGb ? ` on hosts with ${hostMemoryGb} GB of memory` : ""}.`,
  });
  return eligible;
}

/**
 * Whether a pod at `hourly` keeps the run within its cost cap (`Inputs.maxUsd`): what its pods cost so far, and
 * the pods still running and this one for the run's remaining time, its worst case.
 */
function withinCap(context: Context, hourly: number): boolean {
  const now = context.now().getTime();
  const hours = Math.max(0, context.deadlineAt - now) / 3_600_000;
  const worst = context.pods.spentUsd(now) + (context.pods.runningHourly() + hourly) * hours;
  return worst <= context.inputs.maxUsd + 1e-9;
}

/** What the gateway says of itself, from `/admin/status` (src/gateway/gateway.ts). */
interface GatewayStatus {
  version?: unknown;
  engine?: unknown;
  ready?: unknown;
  /** The Node.js the gateway runs on, and its own file's SHA-256: from pod gateways that say. */
  node?: unknown;
  gatewaySha256?: unknown;
  fit?: FitReport | VllmFitReport;
  /** A group's pod's generators (`status` in src/gateway/supervisor.ts). */
  generators?: {
    state?: unknown;
    /** Why the third stage failed, and a marker of its cause: `host-cuda` (decision 20). */
    failure?: unknown;
    failureCode?: unknown;
    /** Whether the services swap, or coexist (step 26 of the plan for generators). */
    swaps?: unknown;
    measured?: { jobs?: MeasuredJob[]; swap?: Record<string, unknown>; gpu_total_mib?: unknown };
    /**
     * Where each family and model stands in the pod's preparation, which the run's kinds asked
     * for (decision 5 of the plan for media stages in teams); absent from older gateways.
     */
    preparation?: { families?: Record<string, unknown>; models?: Record<string, unknown> };
    failedFamilies?: Record<string, unknown>;
    failedModels?: Record<string, unknown>;
  };
}

/** A job the supervisor measured (`JobMeasures` in src/gateway/supervisor.ts). */
type MeasuredJob = Record<string, unknown> & { model?: unknown };

/**
 * The gateway's status, with the admin token the account key derives for the pod. `answered` gets
 * its HTTP status, when it answers at all.
 */
async function adminStatus(
  context: Context,
  handle: PodHandle,
  answered?: (status: number) => void,
): Promise<GatewayStatus> {
  const response = await context.fetch(`${handle.url}/admin/status`, {
    headers: { Authorization: `Bearer ${adminToken(context.key, handle.nonce)}` },
    signal: AbortSignal.timeout(30_000),
  });
  answered?.(response.status);
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`The gateway answered ${response.status}.`);
  }
  return (await response.json()) as GatewayStatus;
}

/**
 * That the bootstrap verified Node.js and the gateway: the gateway reports the Node.js it runs on
 * and its own file's SHA-256 (`gatewayBuild` in src/gateway/gateway.ts), which must be
 * `NODE_RELEASE`'s version and the gateway's at the run's commit. The bootstrap runs nothing
 * whose SHA-256 differs, so they prove what it checked. Also checked: the pod was created with
 * the bootstrap as its command, on the catalog's image, with `NODE_RELEASE`'s URL and SHA-256 and
 * the gateway's at the run's commit; and the gateway answers with its version and engine.
 */
function bootstrapFields(
  context: Context,
  nonce: string,
  engine: "ollama" | "vllm",
  status: GatewayStatus | undefined,
): Fields {
  const spec = context.pods.spec(nonce);
  const env = spec?.env ?? {};
  const command = JSON.stringify(spec?.command) === JSON.stringify(bootstrapCommand());
  const image = spec?.image === podImage(engine);
  const nodeSpec =
    env[BOOTSTRAP_VARIABLES.nodeUrl] === NODE_RELEASE.url &&
    env[BOOTSTRAP_VARIABLES.nodeSha256] === NODE_RELEASE.sha256;
  const gatewaySpec =
    env[BOOTSTRAP_VARIABLES.gatewayUrl] === context.gateway.url &&
    env[BOOTSTRAP_VARIABLES.gatewaySha256] === context.gateway.sha256;
  const answered = status?.version === GATEWAY_VERSION && status.engine === engine;
  const node = typeof status?.node === "string" ? status.node : undefined;
  const nodeMatch = node === `v${NODE_RELEASE.release.version}`;
  const gatewayMatch = status?.gatewaySha256 === context.gateway.sha256;
  const passed = command && image && nodeSpec && gatewaySpec && answered && nodeMatch;
  return {
    result: passed && gatewayMatch ? "pass" : "fail",
    node,
    node_match: nodeMatch,
    gateway_sha256_match: gatewayMatch,
    command,
    image,
    node_spec: nodeSpec,
    gateway_spec: gatewaySpec,
    gateway_answered: answered,
    gateway_version: typeof status?.version === "number" ? status.version : undefined,
  };
}

/** `/health` through Runpod's proxy: ready. */
async function healthFields(context: Context, handle: PodHandle): Promise<Fields> {
  try {
    const response = await context.fetch(`${handle.url}/health`, {
      signal: AbortSignal.timeout(30_000),
    });
    const body = await jsonBody<{ ready?: unknown }>(response);
    const ready = body?.ready === true;
    return { result: ready ? "pass" : "fail", http_status: response.status, ready };
  } catch (error) {
    return { result: "fail", ...failure(context.report, error) };
  }
}

/**
 * How the model fits the GPU, from the gateway's status, against the GPU's memory as Runpod lists
 * it. Ollama reports the bytes its model uses on the GPU (`/api/ps`'s `size_vram`); vLLM, the
 * tokens its K/V cache holds.
 */
function fitFields(
  engine: "ollama" | "vllm",
  status: GatewayStatus | undefined,
  gpu: number | undefined,
): Fields {
  const fit = status?.fit;
  if (engine === "ollama") {
    if (!fit || fit.engine !== undefined) {
      return { result: "fail", reason: "The gateway reported no fit.", gpu_memory_gb: gpu };
    }
    const onGpu = fit.size > 0 && fit.sizeVram >= fit.size;
    const within = gpu === undefined || fit.sizeVram <= gpu * 1e9;
    return {
      result: onGpu && within ? "pass" : "fail",
      gpu_memory_gb: gpu,
      size_gb: fit.size / 1e9,
      vram_gb: fit.sizeVram / 1e9,
      context: fit.contextLength,
      parallel: fit.parallel,
      requested_parallel: fit.requestedParallel,
      source: fit.source,
      loads: fit.loads,
    };
  }
  if (fit?.engine !== "vllm") {
    return { result: "fail", reason: "The gateway reported no fit.", gpu_memory_gb: gpu };
  }
  return {
    result:
      fit.concurrency >= fit.parallel && fit.cacheTokens >= fit.contextLength ? "pass" : "fail",
    gpu_memory_gb: gpu,
    context: fit.contextLength,
    model_context: fit.modelContextLength,
    cache_tokens: fit.cacheTokens,
    concurrency: fit.concurrency,
    parallel: fit.parallel,
    source: fit.source,
    loads: fit.loads,
  };
}

/** A successful response's JSON body, never printed; undefined for another status. */
async function jsonBody<T>(response: Response): Promise<T | undefined> {
  if (!response.ok) {
    await response.body?.cancel();
    return undefined;
  }
  return (await response.json().catch(() => undefined)) as T | undefined;
}

/** One chat completion through Runpod's proxy, with the run's token: a status, never the body. */
async function chatFields(context: Context, opened: OpenedRun, model: string): Promise<Fields> {
  const start = context.now().getTime();
  try {
    const response = await context.fetch(`${opened.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${opened.credential}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: "Reply with one word: ready." }],
        max_tokens: 16,
      }),
      // Runpod's proxy cuts a request at 100 seconds.
      signal: AbortSignal.timeout(120_000),
    });
    const body = await jsonBody<{
      choices?: { message?: { content?: unknown } }[];
      usage?: { completion_tokens?: unknown };
    }>(response);
    const content = body?.choices?.[0]?.message?.content;
    const answered = typeof content === "string" && content.trim() !== "";
    const tokens = body?.usage?.completion_tokens;
    return {
      result: response.ok && answered ? "pass" : "fail",
      http_status: response.status,
      answered,
      completion_tokens: typeof tokens === "number" ? tokens : undefined,
      chat_s: seconds(start, context.now().getTime()),
    };
  } catch (error) {
    return { result: "fail", ...failure(context.report, error) };
  }
}

/**
 * The gateway the pods download, checked before any pod: `gatewayArtifact`, as `open-key` gives
 * it, at the run's commit, and its file on raw.githubusercontent.com, whose SHA-256 must be that
 * of the checkout's `dist/gateway.js`. A commit not pushed, or a `dist/` changed since it, would
 * fail every pod's bootstrap.
 */
async function servedGateway(
  fetchFn: typeof fetch,
  root: string,
  commit: string,
): Promise<
  { ok: true; artifact: GatewayArtifact; reason?: undefined } | { ok: false; reason: string }
> {
  let artifact: GatewayArtifact;
  try {
    artifact = gatewayArtifact(root, commit);
  } catch {
    return { ok: false, reason: "The checkout has no dist/gateway.js to give the pods." };
  }
  try {
    const response = await fetchFn(artifact.url, { signal: AbortSignal.timeout(60_000) });
    if (!response.ok) {
      await response.body?.cancel();
      return {
        ok: false,
        reason: `raw.githubusercontent.com answered ${response.status} for the commit's dist/gateway.js: push the commit first.`,
      };
    }
    const body = Buffer.from(await response.arrayBuffer());
    if (createHash("sha256").update(body).digest("hex") !== artifact.sha256) {
      return {
        ok: false,
        reason:
          "The commit's dist/gateway.js differs from the checkout's: run from a clean checkout of the commit.",
      };
    }
  } catch {
    return { ok: false, reason: "raw.githubusercontent.com could not be reached." };
  }
  return { ok: true, artifact };
}

/** How long the check waits for a pod's log before it terminates the pod all the same. */
const LOG_FETCH_MS = 20_000;
/**
 * How often, and for how long at most, the check asks again for a pod's log its gateway's address
 * answered with `503`: Salad's Container Gateway does so while no ready instance takes the request
 * (docs/web/salad/troubleshooting-salad-container-engine-workloads.md), as after the run's stop
 * cut a start short (decision 30 of the plan for generators).
 */
const LOG_RETRY_MS = 10_000;
const LOG_RETRIES = 6;
/** How many of a Runpod pod's system log's last lines the check asks for. */
const SYSTEM_LOG_LINES = 500;
/** How long the check reads a Runpod pod's system log at most, and after its last line. */
const SYSTEM_LOG_MS = 15_000;
const SYSTEM_LOG_IDLE_MS = 2_000;
/**
 * A system log's line that looks like it prints environment variables, or a key or token: left
 * out of the file, since the pod's environment holds Runpod's own key for it, which the check
 * cannot hide, not knowing it.
 */
const ENVIRONMENT_LINE: readonly RegExp[] = [
  /\b[A-Z][A-Z0-9_]{2,}=/,
  /"[A-Z][A-Z0-9_]{2,}"\s*:/,
  /\b(?:api[_-]?key|token|secret|password|credentials?)\b\s*[=:]/i,
];
/** The most characters of a pod's log the check writes: the gateway keeps about 4 MiB. */
const LOG_FILE_CHARS = 8 * 2 ** 20;

/** A system log's line that starts with its time, when the stream gave none apart. */
const TIMED_LINE = /^(\d{4}-\d{2}-\d{2}T\S+)\s+(.*)$/;

/**
 * What a Runpod pod's system log tells of its start, in seconds from the pod's creation as Runpod
 * gives it (`createdAt`, the clock of the log's times): `pull_start_s`, its first layer's
 * download; `pull_s`, the end of its pull, its last `Pull complete`, else the container's start
 * after a pull; and `container_start_s`, the first `start container ...: begin`. A field whose
 * lines the log lacks, as for an image the host had already, or past its last lines, is left
 * out. Only times and the fixed words above are read, never a line's text.
 */
export function pullFields(lines: readonly PodLogLine[], createdAt: number): Fields {
  let first: number | undefined;
  let complete: number | undefined;
  let start: number | undefined;
  let pulled = false;
  for (const { line, ts } of lines) {
    const timed = ts === undefined ? TIMED_LINE.exec(line) : undefined;
    const at = Date.parse(ts ?? timed?.[1] ?? "");
    if (!Number.isFinite(at)) continue;
    const text = timed?.[2] ?? line;
    if (PULL_LINE.downloading.test(text)) {
      pulled = true;
      first ??= at;
    } else if (PULL_LINE.complete.test(text)) {
      pulled = true;
      complete = Math.max(complete ?? at, at);
    } else if (PULL_LINE.fetching.test(text)) {
      pulled = true;
    } else if (PULL_LINE.start.test(text)) {
      start ??= at;
    }
  }
  const since = (at: number | undefined) =>
    at === undefined ? undefined : Math.round((at - createdAt) / 100) / 10;
  return {
    pull_start_s: since(first),
    pull_s: since(complete ?? (pulled ? start : undefined)),
    container_start_s: since(start),
  };
}

/**
 * The provider's pods, as the check gives them to Codeman: it records every pod created, with the
 * spec it was created with, refuses to create one outside a check that may, and registers each
 * pod's ID, URL, nonce and admin token as hidden as soon as it exists. Each read of a pod's state
 * also lets the provider see its node (`observe`). Before a pod of the run is terminated, its log
 * is fetched and written, scrubbed, in the logs directory, if the run has one.
 */
class TrackedPods {
  readonly provider: GpuProvider;
  /** Whether a check may create a pod now. */
  allowCreate = false;
  /** The check running, which names the files of the pods it creates. */
  check = "pod";
  /** The listed price of the GPU the next pod is created on, in USD per hour. */
  pendingHourly = 0;
  /** The most disk the next pod's GPU allows, in GB, when its provider bounds it. */
  pendingMaxDiskGb: number | undefined;
  /** Each pod this run created: its price per hour, and when it started and ended. */
  readonly #costs = new Map<string, { hourly: number; from: number; to?: number }>();
  readonly #host: PodHost;
  readonly #report: Report;
  readonly #key: string;
  readonly #signal: AbortSignal;
  readonly #now: () => Date;
  readonly #wait: (ms: number) => Promise<void>;
  readonly #systemLog: CheckProvider["systemLog"];
  /**
   * The pods this run created, by ID, in order: their nonce, shared by a pod and those that
   * replaced it, when, and by which check.
   */
  readonly #created = new Map<
    string,
    { nonce: string; at: number; check: string; createdAt: number }
  >();
  /** When each pod's gateway first answered `/health` as itself, ready or not, by ID. */
  readonly #answers = new Map<string, number>();
  /** Each pod's gateway's URL, once read. */
  readonly #urls = new Map<string, string>();
  /** The pods whose log was fetched or tried. */
  readonly #logged = new Set<string>();
  readonly #logs: { fetch: typeof fetch; dir: string | undefined };
  readonly #specs = new Map<string, PodSpec>();
  /** Pods Codeman terminated that this run did not create: earlier runs' leftovers. */
  readonly #leftovers = new Set<string>();
  /** What the reads of each pod showed of its way to running, by ID. */
  readonly #phases = new Map<string, PodPhases>();
  #closed = false;

  constructor(
    provider: CheckProvider,
    report: Report,
    signal: AbortSignal,
    now: () => Date,
    wait: (ms: number) => Promise<void>,
    logs: { fetch: typeof fetch; dir?: string | undefined } = { fetch },
  ) {
    const { host } = provider;
    this.#logs = { fetch: logs.fetch, dir: logs.dir };
    this.#host = host;
    this.#report = report;
    this.#key = provider.account.key;
    this.#signal = signal;
    this.#now = now;
    this.#wait = wait;
    this.#systemLog = provider.systemLog?.bind(provider);
    this.provider = {
      name: provider.name,
      pods: {
        ...host,
        get: async (id) => {
          const pod = await host.get(id);
          if (pod && provider.observe) await provider.observe(id).catch(() => undefined);
          if (pod) this.#see(pod, provider.billed?.(id));
          return pod;
        },
        create: (spec) => this.#create(spec),
        // Codeman's move of a pod off a slow node, which its history lists.
        ...(host.reallocate
          ? {
              reallocate: async (id: string) => {
                const moved = await (host.reallocate as (id: string) => Promise<boolean>)(id);
                if (moved) this.#phases.get(id)?.reallocated(this.#now());
                return moved;
              },
            }
          : {}),
        terminate: async (id) => {
          this.#report.hide(id);
          if (!this.#created.has(id)) this.#leftovers.add(id);
          await this.#terminate(id);
        },
        url: async (id, port) => {
          const url = await host.url(id, port);
          this.#report.hide(url);
          if (port === GATEWAY_PORT) this.#urls.set(id, url);
          return url;
        },
      },
    };
  }

  /** How many pods this run created. */
  get count(): number {
    return this.#created.size;
  }

  /** The IDs of the pods this run created after its first `count`, in order. */
  idsSince(count: number): string[] {
    return [...this.#created.keys()].slice(count);
  }

  /**
   * `fetchFn`, also noting when each pod's gateway first answers `GET /health` as itself: its own
   * JSON with `ready`, whether true or not, which ends a Runpod pod's start (decision 32 of the plan
   * for generators); a provider's proxy answering for it is no answer.
   */
  watch(fetchFn: typeof fetch): typeof fetch {
    return async (input, init) => {
      const response = await fetchFn(input, init);
      const url = input instanceof Request ? input.url : String(input);
      if (!response.ok || (init?.method ?? "GET").toUpperCase() !== "GET") return response;
      const id = [...this.#urls].find(([, base]) => url === `${base}/health`)?.[0];
      if (id === undefined || this.#answers.has(id)) return response;
      const body = (await response
        .clone()
        .json()
        .catch(() => undefined)) as { ready?: unknown } | undefined;
      if (typeof body?.ready === "boolean") this.#answers.set(id, this.#now().getTime());
      return response;
    };
  }

  /** When the first pod of a nonce was created: a start's, before any pod replaced it. */
  createdAt(nonce: string): number | undefined {
    for (const pod of this.#created.values()) if (pod.nonce === nonce) return pod.at;
    return undefined;
  }

  /** The pods of the start a pod is of, in order: those it replaced, then itself and the next. */
  #startOf(id: string): string[] {
    const nonce = this.#created.get(id)?.nonce;
    if (nonce === undefined) return [id];
    return [...this.#created].filter(([, pod]) => pod.nonce === nonce).map(([one]) => one);
  }

  /** What the reads of a pod showed, kept from its first. */
  #phasesOf(id: string): PodPhases {
    let phases = this.#phases.get(id);
    if (!phases) {
      phases = new PodPhases(id, this.#host.phaseWords);
      this.#phases.set(id, phases);
    }
    return phases;
  }

  /**
   * What the pods replaced on the way to `id` cost, at their prices over their life, in USD: on
   * Runpod, which bills each from its creation (decision 29 of the plan for generators).
   */
  replacedUsd(id: string, now: number): number {
    let spent = 0;
    for (const one of this.#startOf(id)) {
      const cost = this.#costs.get(one);
      if (one === id || !cost) continue;
      spent += (cost.hourly * Math.max(0, (cost.to ?? now) - cost.from)) / 3_600_000;
    }
    return spent;
  }

  spec(nonce: string): PodSpec | undefined {
    return this.#specs.get(nonce);
  }

  /**
   * Records a read of a pod on its way to running. A running pod whose provider gives no start of
   * that phase, as Salad's running group, takes the start of its billing, which `observe` read
   * from its instance's `update_time`.
   */
  #see(pod: Pod, billed: BilledSpan | undefined): void {
    const phases = this.#phasesOf(pod.id);
    const since =
      pod.phase === "running" && pod.phaseSince === undefined && billed
        ? { phaseSince: new Date(billed.from) }
        : {};
    phases.see({ ...pod, ...since }, this.#now());
  }

  /**
   * The start line's fields for a pod's phases on its way to running, where its provider says
   * them, as Salad and Runpod (decisions 27 and 29 of the plan for generators), named in the
   * provider's words (`PodPhaseWords.names`): each phase's length, added up over the nodes it went
   * through, and over the pods it replaced; for a start that `failed` while the pod downloaded
   * its image, its last progress, as a percentage in whole points, as the log says it; on a
   * provider that moves a pod off a slow node, how many times Codeman moved it, and on one that
   * replaces a slow pod, how many pods it replaced; and, once the pod's gateway answered, when it
   * first did, in seconds from the pod's creation as the check saw it (`gateway_s`, from `watch`).
   */
  phaseFields(id: string | undefined, failed: boolean): Fields {
    if (id === undefined) return {};
    const start = this.#startOf(id);
    const replacements = this.#host.replacesSlowPods ? start.length - 1 : undefined;
    const answered = this.#answers.get(id);
    const created = this.#created.get(id)?.at;
    const gateway =
      answered === undefined || created === undefined
        ? undefined
        : Math.round((answered - created) / 100) / 10;
    const phases = this.#phases.get(id);
    if (!phases) return { replacements, gateway_s: gateway };
    const lengths: PhaseLengths = {};
    for (const one of start) {
      for (const [phase, ms] of Object.entries(this.#phases.get(one)?.lengths() ?? {})) {
        const key = phase as keyof PhaseLengths;
        lengths[key] = (lengths[key] ?? 0) + ms;
      }
    }
    const progress = failed ? phases.pullingProgress : undefined;
    const inSeconds = (ms: number | undefined) =>
      ms === undefined ? undefined : Math.round(ms / 100) / 10;
    const { names } = phases.words;
    return {
      [`${names.allocating}_s`]: inSeconds(lengths.allocating),
      [`${names.downloading}_s`]: inSeconds(lengths.downloading),
      [`${names.creating}_s`]: inSeconds(lengths.creating),
      pulling_progress: progress === undefined ? undefined : wholePercent(progress),
      reallocations: this.#host.reallocate ? phases.reallocations : undefined,
      replacements,
      gateway_s: gateway,
    };
  }

  async #create(spec: PodSpec): Promise<Pod> {
    if (this.#closed || !this.allowCreate || this.#signal.aborted) {
      throw new Error("The pod check creates no pod now.");
    }
    // Salad's adapter keeps a pod's disk within its class's bounds: a pod whose generators need
    // more would run out of room, so it is not created.
    if (this.pendingMaxDiskGb !== undefined && spec.diskGb > this.pendingMaxDiskGb) {
      throw new Error(
        `Salad offers at most ${this.pendingMaxDiskGb} GB of disk on this GPU class, and the pod needs ${spec.diskGb} GB.`,
      );
    }
    const nonce = spec.env.CODEMAN_NONCE ?? "";
    // Before the pod exists, and so before any request carries it.
    this.#report.hide(adminToken(this.#key, nonce));
    this.#report.hide(nonce);
    this.#specs.set(nonce, spec);
    // Counted from before its creation: it may be billed even when the answer is lost.
    const from = this.#now().getTime();
    const pending = `pending:${nonce}`;
    this.#costs.set(pending, { hourly: this.pendingHourly, from });
    let pod: Pod;
    try {
      pod = await this.#host.create(spec);
    } catch (error) {
      // Refused (4xx): no pod. Another failure, such as a lost answer, may hide one, whose cost
      // then counts until the run's end.
      if (error instanceof Error && /failed with 4\d\d/.test(error.message)) {
        this.#costs.delete(pending);
      }
      throw error;
    }
    this.#costs.delete(pending);
    this.#costs.set(pod.id, {
      hourly: pod.pricePerSecond ? pod.pricePerSecond * 3600 : this.pendingHourly,
      from,
    });
    this.#report.hide(pod.id);
    const before = [...this.#created].filter(([, one]) => one.nonce === nonce).map(([id]) => id);
    this.#created.set(pod.id, {
      nonce,
      at: this.#now().getTime(),
      check: this.check,
      createdAt: pod.createdAt.getTime(),
    });
    // A pod of the same nonce replaces a slow one, as on Runpod: the slow one's history says so.
    const replaced = before.at(-1);
    if (replaced !== undefined) {
      this.#phasesOf(replaced).replacedBy(this.#now(), before.length + 1);
    }
    if (this.#closed || this.#signal.aborted) {
      // Just created, it has no log yet.
      this.#logged.add(pod.id);
      await this.#terminate(pod.id).catch(() => undefined);
      throw new Error("The pod check stopped.");
    }
    return pod;
  }

  /** What this run's pods cost so far, at their prices, in USD. */
  spentUsd(now: number): number {
    let spent = 0;
    for (const { hourly, from, to } of this.#costs.values()) {
      spent += (hourly * Math.max(0, (to ?? now) - from)) / 3_600_000;
    }
    return spent;
  }

  /**
   * What this run's pods cost, in USD: each for the time `billed` gives, within its life, else for
   * its whole life. `basis` says which: `billed` when every pod's time is known, `upper_bound` when
   * none is, `mixed` otherwise. `ids` limits it to those pods.
   */
  costUsd(
    now: number,
    billed: (id: string) => BilledSpan | undefined,
    ids?: readonly string[],
  ): { usd: number; basis: "billed" | "upper_bound" | "mixed" } {
    let usd = 0;
    let known = 0;
    let unknown = 0;
    for (const [id, { hourly, from, to }] of this.#costs) {
      if (ids && !ids.includes(id)) continue;
      const end = to ?? now;
      const span = id.startsWith("pending:") ? undefined : billed(id);
      const start = span ? Math.max(from, span.from) : from;
      const stop = span ? Math.min(end, span.to ?? end) : end;
      usd += (hourly * Math.max(0, stop - start)) / 3_600_000;
      if (span) known++;
      else unknown++;
    }
    return { usd, basis: unknown === 0 ? "billed" : known === 0 ? "upper_bound" : "mixed" };
  }

  /** The prices per hour of this run's pods still running, or maybe running. */
  runningHourly(): number {
    let hourly = 0;
    for (const cost of this.#costs.values()) if (cost.to === undefined) hourly += cost.hourly;
    return hourly;
  }

  /** Terminates a pod, after keeping its log, and stops counting its cost. */
  async #terminate(id: string): Promise<void> {
    // A log never keeps a pod from its end.
    await this.#keepLog(id).catch(() => undefined);
    await this.#host.terminate(id);
    const cost = this.#costs.get(id);
    if (cost && cost.to === undefined) cost.to = this.#now().getTime();
  }

  /**
   * Fetches a pod's log from its gateway's `GET /admin/log`, once, asked again for a minute at
   * most while the answer is `503` (`LOG_RETRIES`), and writes it as `<check>-<n>.log`, `n` the
   * pod's rank in the run, with every value the report hides replaced again: the gateway replaced
   * its own secrets, and the run's tokens, keys, pods' IDs, URLs and nonces are the check's. A log
   * it cannot fetch writes why; a pod the reads never saw running, on a provider that says where
   * its pods are (`PodPhases`), is not asked, and its file says so, with the phase it was last
   * seen in. Each file then lists each read that changed the pod's phase or progress
   * (`PodPhases.history`), whether the pod ran or not, and, on Runpod, the pod's system log
   * (`#systemLogSection`). Only a line with the file's name and its counts of lines is printed:
   * the job's log never shows the pod's. Nothing without a logs directory, nor for a pod this run
   * did not create.
   */
  async #keepLog(id: string): Promise<void> {
    const { dir, fetch: fetchFn } = this.#logs;
    if (dir === undefined || this.#logged.has(id)) return;
    const created = [...this.#created.entries()];
    const rank = created.findIndex(([one]) => one === id);
    const found = created[rank];
    if (!found) return;
    this.#logged.add(id);
    const [, { nonce, check, createdAt }] = found;
    const file = `${check}-${rank + 1}.log`;
    // Where the provider says where its pods are, the reads that changed its phase or progress.
    const phases = this.#phases.get(id);
    const history =
      phases?.phase === undefined
        ? ""
        : [
            "\nEach read that changed its phase or progress, timed from its creation:\n",
            ...phases.history().map((read) => `  ${read}\n`),
          ].join("");
    // A pod whose provider says it never ran, as one Salad gave no machine, has no gateway.
    if (phases?.phase !== undefined && !phases.ran) {
      const system = await this.#systemLogSection(id, createdAt);
      const text = [`This pod never ran${phases.neverRan()}.\n`, history, system.text].join("");
      await this.#writeLog(check, file, this.#report.scrub(text), {
        result: "unavailable",
        file,
        reason: "never-ran",
        system_lines: system.lines,
        ...system.pull,
      });
      return;
    }
    let text: string;
    let status: number | undefined;
    let fetched = false;
    try {
      let url = this.#urls.get(id);
      if (url === undefined) {
        url = await this.#host.url(id, GATEWAY_PORT);
        this.#report.hide(url);
      }
      const ask = () =>
        fetchFn(`${url}/admin/log`, {
          headers: { Authorization: `Bearer ${adminToken(this.#key, nonce)}` },
          signal: AbortSignal.timeout(LOG_FETCH_MS),
        });
      const first = this.#now().getTime();
      let response = await ask();
      let tries = 1;
      // Within a minute of the first answer, however long each one took.
      while (
        response.status === 503 &&
        tries <= LOG_RETRIES &&
        this.#now().getTime() - first < LOG_RETRIES * LOG_RETRY_MS
      ) {
        await response.body?.cancel().catch(() => undefined);
        await this.#wait(LOG_RETRY_MS);
        response = await ask();
        tries++;
      }
      status = response.status;
      if (response.ok) {
        text = await response.text();
        if (text.length > LOG_FILE_CHARS) text = text.slice(-LOG_FILE_CHARS);
        fetched = true;
      } else {
        await response.body?.cancel().catch(() => undefined);
        const asked = tries > 1 ? `, asked ${tries} times ${LOG_RETRY_MS / 1000} s apart` : "";
        text = `The pod check could not fetch this pod's log: its gateway answered ${status}${asked}.\n`;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      text = `The pod check could not fetch this pod's log: ${this.#report.cleanMessage(message)}\n`;
    }
    const lines = this.#report
      .scrub(text)
      .split("\n")
      .filter((line) => line !== "").length;
    if (history !== "" && !text.endsWith("\n")) text += "\n";
    const system = await this.#systemLogSection(id, createdAt);
    await this.#writeLog(check, file, this.#report.scrub(text + history + system.text), {
      result: fetched ? "pass" : "unavailable",
      file,
      lines: fetched ? lines : undefined,
      http_status: fetched ? undefined : status,
      system_lines: system.lines,
      ...system.pull,
    });
  }

  /**
   * A Runpod pod's system log, the host's lifecycle stream, as a section of its file: its last
   * lines, each with its time, without those that look like environment variables or a key
   * (`ENVIRONMENT_LINE`), and a line counting them; or one line saying why it could not be read.
   * The caller scrubs it with the rest. Empty on a provider without one. `pull`: what its lines
   * tell of the pod's pull and its container's start, from its creation at `createdAt`
   * (`pullFields`).
   */
  async #systemLogSection(
    id: string,
    createdAt: number,
  ): Promise<{ text: string; lines?: number | undefined; pull?: Fields | undefined }> {
    const read = this.#systemLog;
    if (!read) return { text: "" };
    const heading = "\n--- Runpod's system log: its last lines (source=system) ---\n";
    let found: PodLogLine[];
    try {
      found = await read(id);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        text: `${heading}The pod check could not read this pod's system log: ${this.#report.cleanMessage(message)}\n`,
      };
    }
    const kept: string[] = [];
    let dropped = 0;
    for (const { line, ts } of found) {
      if (ENVIRONMENT_LINE.some((pattern) => pattern.test(line))) dropped++;
      else kept.push(`${ts ? `${ts}  ` : ""}${line}\n`);
    }
    const left =
      dropped === 0
        ? ""
        : `(${dropped} ${dropped === 1 ? "line" : "lines"} left out: they looked like environment variables or a key.)\n`;
    const empty = found.length === 0 ? "(No line.)\n" : "";
    return {
      text: `${heading}${kept.join("")}${left}${empty}`,
      lines: kept.length,
      pull: pullFields(found, createdAt),
    };
  }

  /** Writes a pod's log file, already scrubbed, and prints `fields` as `<check>.log`, or why not. */
  async #writeLog(check: string, file: string, text: string, fields: Fields): Promise<void> {
    const dir = this.#logs.dir as string;
    try {
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, file), text, { mode: 0o600 });
    } catch {
      this.#report.line(`${check}.log`, {
        result: "fail",
        file,
        reason: "The log could not be written.",
      });
      return;
    }
    this.#report.line(`${check}.log`, fields);
  }

  /**
   * Terminates every pod of the run: those it created, and any other of its pool, such as one
   * whose creation's answer was lost; then checks that each is gone. Creates none after.
   */
  async cleanup(pool: string): Promise<{ ok: boolean; pods: number; leftovers: number }> {
    this.#closed = true;
    let ok = true;
    const ids = new Set(this.#created.keys());
    try {
      for (const pod of await this.#host.list({
        CODEMAN_ORGANIZATION: OWNER,
        CODEMAN_POOL: pool,
      })) {
        this.#report.hide(pod.id);
        ids.add(pod.id);
      }
    } catch {
      ok = false;
    }
    for (const id of ids) {
      try {
        await this.#terminate(id);
      } catch {
        ok = false;
      }
    }
    for (const id of ids) ok = (await this.#gone(id)) && ok;
    return { ok, pods: ids.size, leftovers: this.#leftovers.size };
  }

  /** Whether the provider says the pod is gone, asked up to 3 times. */
  async #gone(id: string): Promise<boolean> {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const pod = await this.#host.get(id);
        if (!pod || pod.status === "terminated") return true;
      } catch {
        // Asked again.
      }
      if (attempt < 3) await this.#wait(2_000);
    }
    return false;
  }
}

/**
 * `--cleanup`: terminates every pod of the account that names `OWNER`, as a workflow's last step,
 * `if: always()`, does after the check.
 */
async function cleanupAll(report: Report, host: PodHost): Promise<number> {
  let pods: Pod[];
  try {
    pods = await host.list({ CODEMAN_ORGANIZATION: OWNER });
  } catch (error) {
    report.line("cleanup", { result: "fail", ...failure(report, error) });
    return 1;
  }
  let ok = true;
  for (const pod of pods) {
    report.hide(pod.id);
    if (pod.status === "terminated") continue;
    try {
      await host.terminate(pod.id);
    } catch {
      ok = false;
    }
  }
  report.line("cleanup", { result: ok ? "pass" : "fail", pods: pods.length });
  return ok ? 0 : 1;
}

/** The run stopped: interrupted, or at its max minutes. */
class Stopped extends Error {}

/** `work`, or a `Stopped` as soon as the signal aborts; `work` goes on, unheard. */
function untilStopped<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  work.catch(() => undefined);
  if (signal.aborted) return Promise.reject(new Stopped());
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(new Stopped());
    signal.addEventListener("abort", stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

/** What an `open` failed with: the provider's error inside an `OpenFailure`. */
function causeOf(error: unknown): unknown {
  return error instanceof OpenFailure && error.cause !== undefined ? error.cause : error;
}

/** The levels of Runpod's availability; all but `NONE` mean some room. */
const AVAILABILITY = new Set(["NONE", "LOW", "MEDIUM", "HIGH"]);

/**
 * A GPU type on a cloud, from Runpod's catalog: its price there, its memory and its room for one
 * pod now, on hosts with `minCuda` or newer and `minRamPerGpu` GB of memory when given. The request
 * the adapter makes before a creation on several clouds (`#availability` in
 * src/inference/runpod.ts), private there, so repeated here (docs/web/runpod/get-a-gpu-type.md).
 * Undefined when the catalog does not know the GPU type (404), does not offer it on that cloud,
 * or cannot be read.
 */
async function catalogRead(
  fetchFn: typeof fetch,
  key: string,
  gpu: string,
  cloud: Cloud,
  minCuda: string | undefined,
  minRamPerGpu?: number,
): Promise<Candidate | undefined> {
  const cuda = `${minCuda ? `&minCudaVersion=${encodeURIComponent(minCuda)}` : ""}${minRamPerGpu ? `&minRamPerGpu=${minRamPerGpu}` : ""}`;
  try {
    const response = await fetchFn(
      `${RUNPOD_API}/catalog/gpus/${encodeURIComponent(gpu)}?include=AVAILABILITY&product=POD&cloud=${cloud.toUpperCase()}${cuda}`,
      {
        headers: { Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(30_000),
      },
    );
    const body = await jsonBody<{
      memory?: unknown;
      secure?: unknown;
      community?: unknown;
      price?: { secure?: unknown; community?: unknown };
      availability?: unknown;
      dataCenters?: unknown;
    }>(response);
    const hourly = body?.price?.[cloud];
    if (!body || body[cloud] === false || typeof hourly !== "number" || !(hourly > 0)) {
      return undefined;
    }
    const level = typeof body.availability === "string" ? body.availability : "";
    const centers = body.dataCenters;
    const known = centers !== undefined && centers !== null && typeof centers === "object";
    const levels = (Array.isArray(centers) ? centers : Object.values(centers ?? {})).map((one) =>
      typeof one === "string" ? one : (one as { availability?: unknown } | null)?.availability,
    );
    const availability = AVAILABILITY.has(level) ? level : "unknown";
    return {
      gpu,
      cloud,
      hourly,
      memoryGb: typeof body.memory === "number" && body.memory > 0 ? body.memory : undefined,
      room: /^(LOW|MEDIUM|HIGH)$/.test(availability),
      roomFields: {
        availability,
        data_centers: known ? levels.length : undefined,
        data_centers_with_room: known
          ? levels.filter(
              (one) => typeof one === "string" && one !== "NONE" && AVAILABILITY.has(one),
            ).length
          : undefined,
      },
    };
  } catch {
    return undefined;
  }
}

/** Runpod's detail when it has no room: "There are no [longer any] instances available …". */
const NO_INSTANCES = /\bno (longer any )?instances available\b/i;

/**
 * A start's failure, as `failure` gives it, but a creation Runpod refused with 400 while its
 * catalog listed room is a failure, not a lack of room: Runpod gives no capacity no code of its
 * own, and a request that breaks a rule answers 400 too (docs/web/runpod/create-a-pod.md#errors).
 */
function startFailure(report: Report, error: unknown, candidate: Candidate): Fields {
  const found = failure(report, error);
  if (found.result !== "unavailable" || !candidate.room || found.http_status !== 400) return found;
  // Runpod's own words for no room, which can follow a catalog read that listed it, as on
  // 2026-11-06: "There are no longer any instances available with the requested specifications."
  if (typeof found.message === "string" && NO_INSTANCES.test(found.message)) return found;
  return {
    ...found,
    result: "fail",
    reason:
      "Runpod refused the creation with 400 while its catalog listed room: likely a problem with the request.",
  };
}

/**
 * What a failure may print: its kind, an HTTP status it names, the fit's or the pod's start
 * failure cleaned of every hidden value, and a few known reasons. Never another message: it may
 * hold a pod's ID, or a response's body.
 */
function failure(report: Report, error: unknown): Fields {
  const cause = causeOf(error);
  if (cause instanceof ReleaseBlocked) {
    return { result: "blocked", error: "ReleaseBlocked", advisories: blockingAdvisories(cause) };
  }
  const message = cause instanceof Error ? cause.message : String(cause);
  const status = /\b(?:failed with|answered) (\d{3})\b/.exec(message)?.[1];
  if (cause instanceof PodUnavailable || error instanceof ProfileUnavailable) {
    return {
      result: "unavailable",
      error: "PodUnavailable",
      http_status: status === undefined ? undefined : Number(status),
      message: report.cleanMessage(message),
    };
  }
  if (cause instanceof FitRefused) {
    return { result: "fail", error: "FitRefused", message: report.cleanMessage(message) };
  }
  if (cause instanceof PodStartFailure) {
    return {
      result: "fail",
      error: "PodStartFailure",
      message: report.cleanMessage(message.replace(/^Pod \S+ did not serve \S+: /, "")),
    };
  }
  const minutes = /was not ready within (\d+) minutes/.exec(message)?.[1];
  const state = /^Pod \S+ is (failed|stopped|terminated)[.:]/.exec(message)?.[1];
  // The phase the start ended in, as `PodPhases` words it after the pod's ID: words and a
  // percentage only, cleaned all the same.
  const phase =
    /: ((?:it was (?:still|last seen)|its container was) [a-z ()]+?(?: \(\d{1,3}%\))?)\.$/.exec(
      message,
    )?.[1];
  const ending = phase === undefined ? "" : `: ${report.cleanMessage(phase)}`;
  const name = cause instanceof Error ? cause.constructor.name : "Error";
  return {
    result: "fail",
    error: /^[A-Za-z]{1,40}$/.test(name) ? name : "Error",
    http_status: status === undefined ? undefined : Number(status),
    // The provider's own text about a request, such as a 400's `detail`, cleaned of every hidden
    // value; a Salad path, which names the organization and the project, is left out.
    message: /^(Runpod|Salad) /.test(message)
      ? report.cleanMessage(message.replace(/^(Salad [A-Z]+) \/\S*/, "$1"))
      : undefined,
    reason: minutes
      ? `The pod did not serve within ${minutes} minutes${ending}.`
      : state
        ? `The pod was ${state} before it served${ending}.`
        : /no longer exists/.test(message)
          ? `The pod no longer exists${ending}.`
          : /^Runpod offers no host .* CUDA/.test(message)
            ? "Runpod offers no host of this GPU type with the CUDA version vLLM needs."
            : /^Runpod has no GPU type/.test(message)
              ? "Runpod has no such GPU type."
              : undefined,
  };
}

/** The advisories that blocked a release: blocking ones no exception accepted. */
function blockingAdvisories(blocked: ReleaseBlocked): string | undefined {
  const ids = blocked.check.artifacts.flatMap((artifact) =>
    artifact.advisories
      .filter((advisory) => isBlocking(advisory.severity) && !advisory.acceptedBecause)
      .map((advisory) => advisory.id),
  );
  return ids.length > 0 ? [...new Set(ids)].slice(0, 20).join(",") : undefined;
}

/** The run's tag in its pool's ID: GitHub's run and attempt, else random. */
function runTag(env: Readonly<Record<string, string | undefined>>): string {
  const run = env.GITHUB_RUN_ID ?? "";
  const attempt = env.GITHUB_RUN_ATTEMPT ?? "1";
  return /^\d{1,20}$/.test(run) && /^\d{1,4}$/.test(attempt)
    ? `${run}-${attempt}`
    : randomBytes(4).toString("hex");
}

/** USD, to the hundredth of a cent. */
function usd(amount: number): number {
  return Math.round(amount * 10_000) / 10_000;
}

function seconds(from: number, to: number): number {
  return Math.round((to - from) / 100) / 10;
}
