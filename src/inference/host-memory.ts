import { HOST_MEMORY_MARGIN_BYTES } from "./generator-manifest.ts";
import type { GeneratorsResolution } from "./generator-releases.ts";

/** The engine of a group's pod, as its host memory depends on it. */
export interface HostEngine {
  name: "ollama" | "vllm";
  /** vLLM's weights, its draft model's included, which its sleep keeps in the host's memory. */
  weightsBytes?: number | undefined;
  /** Whether vLLM serves a vision tower. Count it when that cannot be read. */
  images?: boolean | undefined;
}

/** How a group's pod runs its services. */
export interface HostMode {
  /** Whether the engine unloads while a generator runs; false side by side. */
  swaps: boolean;
  /** The pod setting `vllmSwap`: `restart` stops vLLM instead of putting it to sleep. */
  vllmSwap?: string | undefined;
}

/**
 * vLLM's processes in the host's memory, its weights left out, asleep or serving. Measured on
 * 2026-12-17 (decision 38 of the plan for generators): the pod used 5,327 MiB with vLLM 0.32.0
 * asleep, some 1,000 of them Qwen2.5-0.5B's weights, the gateway and the generator server included.
 */
export const VLLM_HOST_BYTES = 4.5 * 2 ** 30;

/**
 * The processed images vLLM keeps, for a model with a vision tower: `mm_processor_cache_gb`'s
 * default, which no setting Codeman takes changes (docs/web/vllm/optimization-and-tuning.md).
 */
export const VLLM_IMAGE_CACHE_BYTES = 4 * 2 ** 30;

/**
 * The earlier prompts Ollama's `llama-server` keeps in the host's memory at most: `--cache-ram`'s
 * default, 8,192 MiB, which Ollama leaves as it is
 * (docs/web/llama-cpp/tools-server-server-task-cpp-at-b11803.md).
 */
export const OLLAMA_PROMPT_CACHE_BYTES = 8 * 2 ** 30;

/** `llama-server`'s process beside that cache: an estimate, until a live check measures it. */
export const OLLAMA_HOST_BYTES = 2 ** 30;

/**
 * What a pod's engine holds in the host's memory while a generator runs, in bytes, and its parts
 * for the log (decision 38 of the plan for generators, step 49). The only place that knows it, for
 * every engine and mode:
 * - vLLM side by side: its processes, and its image cache;
 * - vLLM asleep: the same, and its weights;
 * - vLLM that restarts: nothing, since it is stopped;
 * - Ollama side by side: `llama-server`'s prompt cache and process;
 * - Ollama that swaps: nothing, since `llama-server` exits with its model;
 * - no engine: nothing.
 */
export function engineHostMemory(
  engine: HostEngine | undefined,
  mode: HostMode,
): { bytes: number; parts: string[] } {
  const held: [what: string, bytes: number][] = [];
  if (engine?.name === "vllm" && !(mode.swaps && mode.vllmSwap === "restart")) {
    held.push(["vLLM's processes", VLLM_HOST_BYTES]);
    if (mode.swaps && engine.weightsBytes) {
      held.push(["vLLM's weights while it sleeps", engine.weightsBytes]);
    }
    if (engine.images) held.push(["vLLM's image cache", VLLM_IMAGE_CACHE_BYTES]);
  }
  if (engine?.name === "ollama" && !mode.swaps) {
    held.push(["Ollama's prompt cache", OLLAMA_PROMPT_CACHE_BYTES]);
    held.push(["Ollama's llama-server", OLLAMA_HOST_BYTES]);
  }
  return {
    bytes: held.reduce((total, [, bytes]) => total + bytes, 0),
    parts: held.map(([what, bytes]) => `${what} (${gb(bytes)} GB)`),
  };
}

/**
 * The host memory a group's pod asks of its provider, in GB (10^9 bytes), rounded up, and what it
 * holds, for the log (decisions 23 and 38 of the plan for generators):
 * - the generators' files, which diffusers' CPU offload keeps in the host's memory: the largest
 *   generator's when the services swap, or, when they coexist, the largest of each family, whose
 *   servers stay up together, each with one model at a time;
 * - the engine's part (`engineHostMemory`);
 * - `HOST_MEMORY_MARGIN_BYTES`, for what the generators take beyond their files.
 */
export function podHostMemory(
  generators: Pick<GeneratorsResolution, "largestGeneratorBytes" | "familiesGeneratorBytes">,
  engine: HostEngine | undefined,
  mode: HostMode,
): { gb: number; why: string } {
  const files = mode.swaps ? generators.largestGeneratorBytes : generators.familiesGeneratorBytes;
  const beside = engineHostMemory(engine, mode);
  return {
    gb: Math.ceil((files + beside.bytes + HOST_MEMORY_MARGIN_BYTES) / 1e9),
    why: [
      mode.swaps
        ? `its largest generator's files (${gb(files)} GB)`
        : `the largest generator's files of each family (${gb(files)} GB)`,
      ...beside.parts,
      `a margin of ${HOST_MEMORY_MARGIN_BYTES / 2 ** 30} GiB`,
    ].join(", "),
  };
}

function gb(bytes: number): string {
  return (bytes / 1e9).toFixed(1);
}
