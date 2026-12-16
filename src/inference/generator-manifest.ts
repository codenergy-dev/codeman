import { type GeneratorKind, isKind } from "../kinds.ts";

// What a group's pod downloads for its generators, as Codeman's manifest and locks describe it
// (step 6 of the plan to generate images, video, audio and 3D on pods). `open-key` checks them
// (generator-releases.ts); the pod's gateway, which imports only Node's modules, reads them with
// the same parsers to download and check every file (src/gateway/generators.ts).

/** The manifest, in Codeman's checkout and at its commit on raw.githubusercontent.com. */
export const GENERATORS_MANIFEST = "generators/manifest.json";

/** The pod's variable that names the manifest and the generators it serves. */
export const GENERATORS_VARIABLE = "CODEMAN_GENERATORS";

/**
 * The pod's variable that says whether its services swap (decision 6 of the plan for
 * generators): `0` when `open-key` found that they coexist, `1` when they swap. The gateway swaps
 * unless it reads `0`, since swapping only costs time.
 */
export const GENERATORS_SWAP_VARIABLE = "CODEMAN_GENERATORS_SWAP";

/**
 * The bytes of GPU memory a group's pod keeps free for its generators when its services coexist:
 * what they need at most, one job at a time, from their measured peaks and idle memory
 * (`servicesFit` in generators.ts), as `open-key` found it to fit (decisions 21 and 36 of the plan
 * for generators, steps 26 and 48). Only such a pod gets it; the gateway caps its engine's memory by
 * it, or swaps instead when it cannot.
 */
export const GENERATORS_PEAK_VARIABLE = "CODEMAN_GENERATORS_PEAK_BYTES";

/**
 * How a group's pod swaps vLLM out (decision 6 of the plan for generators, answered on
 * 2026-12-10): `restart` stops it and starts it again; anything else, or nothing, puts it in sleep
 * mode level 1 when the host's memory holds its weights (step 19), which needs vLLM started with
 * `--enable-sleep-mode` and its development endpoints, on the loopback only. Only the live checks
 * set it, to measure the restart.
 */
export const VLLM_SWAP_VARIABLE = "CODEMAN_VLLM_SWAP";

/**
 * The bytes of a group's vLLM pod's weights, its model's and its draft model's safetensors on
 * Hugging Face, as `open-key` summed them: the gateway checks that the host's memory holds them
 * before it puts vLLM to sleep (step 19 of the plan for generators).
 */
export const VLLM_WEIGHTS_VARIABLE = "CODEMAN_VLLM_WEIGHTS_BYTES";

/**
 * The host memory a group's pod asked for, in GB (`podHostMemory` in selfhosted.ts): the gateway
 * blames Codeman's estimate, not the host, for a generator the host's memory killed at or above it
 * (step 41 of the plan for generators).
 */
export const HOST_MEMORY_VARIABLE = "CODEMAN_HOST_MEMORY_GB";

/**
 * The CUDA version the generators' torch needs of the host's driver: its `cu130` builds, on the
 * CUDA 13.0 runtime, run on CUDA 13.0 or newer (decisions 20 and 31 of the plan for generators).
 */
export const GENERATORS_MIN_CUDA = "13.0";

/**
 * The disk a family needs on a pod beside its models' files, in GB: its wheels for `cu130`,
 * downloaded then installed, which torch's CUDA libraries make the largest part of.
 */
export const FAMILY_DISK_GB = 16;

/**
 * The builds of torch a family is locked for: `cu130` on a GPU, `cpu` without one, as in the
 * e2e suite. The pod picks its own; `open-key` checks both.
 */
export const GENERATOR_VARIANTS = ["cpu", "cu130"] as const;
export type GeneratorVariant = (typeof GENERATOR_VARIANTS)[number];

/** One wheel of a lock: what pip installs, by URL and SHA-256. */
export interface LockedPackage {
  /** The project's normalized name (PEP 503). */
  name: string;
  version: string;
  url: string;
  sha256: string;
}

/** A family's wheels for one variant, which the pod installs with `--require-hashes --no-deps`. */
export interface GeneratorLock {
  version: 1;
  family: string;
  variant: GeneratorVariant;
  requirements: string[];
  /** Requirements resolved without their own dependencies (decision 18). */
  noDeps?: string[];
  /** How pip resolved it, for people re-locking. */
  resolvedWith: string;
  packages: LockedPackage[];
}

/** A file the pod downloads and checks: a model's weights, or a family's source. */
export interface ModelFile {
  path: string;
  url: string;
  size?: number;
  sha256: string;
}

export interface GeneratorManifest {
  version: 1;
  /** python-build-standalone's CPython, which the pod's virtual environments run on. */
  python: {
    version: string;
    release: string;
    publishedAt: string;
    url: string;
    sha256: string;
  };
  /** Each family's locks, by variant, as paths in Codeman's repository; and its own code. */
  families: Record<
    string,
    {
      locks: Partial<Record<GeneratorVariant, { path: string; sha256: string }>>;
      sources?: ModelFile[];
    }
  >;
  /**
   * The models, by Hub ID, at a pinned revision. A model without `kind` is a family's helper,
   * such as TripoSR's background removal, which its family's pod downloads too.
   */
  models: Record<
    string,
    { kind?: GeneratorKind; family: string; revision: string; files: ModelFile[] }
  >;
}

/**
 * Room kept in the host's memory beyond the files a generator loads, and vLLM's weights while it
 * sleeps: for the generator server's Python, torch and its buffers, which the files do not count.
 * The gateway keeps it before vLLM sleeps (step 19 of the plan for generators), and `open-key`
 * adds it to the host memory a group's pod asks for (step 29).
 */
export const HOST_MEMORY_MARGIN_BYTES = 2 * 2 ** 30;

/**
 * The models a pod downloads for the `served` generators: them, and their families' helpers,
 * sorted, as `GENERATORS_VARIABLE` lists them.
 */
export function withHelpers(manifest: GeneratorManifest, served: readonly string[]): string[] {
  const families = new Set(served.map((model) => manifest.models[model]?.family));
  const helpers = Object.entries(manifest.models)
    .filter(([, one]) => one.kind === undefined && families.has(one.family))
    .map(([id]) => id);
  return [...new Set([...served, ...helpers])].sort();
}

/**
 * The bytes each generator of `models` may hold in the host's memory as it loads, from the
 * manifest's sizes: its files and its family's helpers' among `models`. Helpers and models the
 * manifest does not know are left out.
 */
export function generatorBytes(
  manifest: GeneratorManifest,
  models: readonly string[],
): Map<string, number> {
  const size = (model: string) =>
    (manifest.models[model]?.files ?? []).reduce((total, one) => total + (one.size ?? 0), 0);
  const bytes = new Map<string, number>();
  for (const model of models) {
    const entry = manifest.models[model];
    if (!entry || entry.kind === undefined) continue;
    const helpers = models.filter(
      (one) =>
        manifest.models[one]?.kind === undefined && manifest.models[one]?.family === entry.family,
    );
    bytes.set(
      model,
      [model, ...helpers].reduce((total, one) => total + size(one), 0),
    );
  }
  return bytes;
}

/**
 * What the generators of `models` may hold in the host's memory at once, in bytes: the largest one,
 * as on a pod whose services swap; and the largest of each family, summed, as when they coexist,
 * since the families' servers stay up together, each with one model (step 48 of the plan for
 * generators).
 */
export function heldGeneratorBytes(
  manifest: GeneratorManifest,
  models: readonly string[],
): { largestGeneratorBytes: number; familiesGeneratorBytes: number } {
  const families = new Map<string, number>();
  for (const [model, bytes] of generatorBytes(manifest, models)) {
    const family = manifest.models[model]?.family ?? model;
    families.set(family, Math.max(families.get(family) ?? 0, bytes));
  }
  const largest = [...families.values()];
  return {
    largestGeneratorBytes: Math.max(0, ...largest),
    familiesGeneratorBytes: largest.reduce((total, bytes) => total + bytes, 0),
  };
}

/**
 * The host memory a group's pod asks of its provider, in GB (10^9 bytes), rounded up (decision 23
 * of the plan for generators, step 29): the files of the generators it holds at once, which
 * diffusers' CPU offload keeps in the host's memory, plus vLLM's weights when vLLM sleeps beside
 * them, plus `HOST_MEMORY_MARGIN_BYTES`.
 */
export function hostMemoryGb(generatorsBytes: number, vllmWeightsBytes = 0): number {
  return Math.ceil((generatorsBytes + vllmWeightsBytes + HOST_MEMORY_MARGIN_BYTES) / 1e9);
}

const SHA256 = /^[0-9a-f]{64}$/;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFile(value: unknown): value is ModelFile {
  return (
    isObject(value) &&
    typeof value.path === "string" &&
    typeof value.url === "string" &&
    typeof value.sha256 === "string" &&
    SHA256.test(value.sha256)
  );
}

/** The manifest, checked for the fields `open-key` and the pod rely on. */
export function parseManifest(value: unknown): GeneratorManifest {
  const bad = (what: string) => new Error(`${GENERATORS_MANIFEST} is not valid: ${what}.`);
  if (!isObject(value) || value.version !== 1) throw bad("its version is not 1");
  const { python, families, models } = value;
  if (
    !isObject(python) ||
    typeof python.release !== "string" ||
    typeof python.publishedAt !== "string" ||
    typeof python.url !== "string" ||
    typeof python.sha256 !== "string" ||
    !SHA256.test(python.sha256)
  ) {
    throw bad("`python` needs a release, its date, a URL and a SHA-256");
  }
  if (!isObject(families) || !isObject(models)) throw bad("it needs `families` and `models`");
  for (const [name, family] of Object.entries(families)) {
    if (!isObject(family) || !isObject(family.locks)) throw bad(`family ${name} has no locks`);
    for (const lock of Object.values(family.locks)) {
      if (!isObject(lock) || typeof lock.path !== "string" || typeof lock.sha256 !== "string") {
        throw bad(`a lock of ${name} needs a path and a SHA-256`);
      }
    }
    if (
      family.sources !== undefined &&
      !(Array.isArray(family.sources) && family.sources.every(isFile))
    ) {
      throw bad(`family ${name}'s sources need a path, a URL and a SHA-256 each`);
    }
  }
  for (const [id, model] of Object.entries(models)) {
    if (
      !isObject(model) ||
      typeof model.family !== "string" ||
      !isObject(families[model.family]) ||
      typeof model.revision !== "string" ||
      !Array.isArray(model.files) ||
      !model.files.every(isFile) ||
      (model.kind !== undefined &&
        (typeof model.kind !== "string" || !isKind(model.kind) || model.kind === "text"))
    ) {
      throw bad(
        `model ${id} needs a known family, a revision and its files, and a generator's kind`,
      );
    }
  }
  return value as unknown as GeneratorManifest;
}

/** A lock, checked for its packages. */
export function parseLock(value: unknown): GeneratorLock {
  if (
    !isObject(value) ||
    value.version !== 1 ||
    !Array.isArray(value.packages) ||
    !value.packages.every(
      (one) =>
        isObject(one) &&
        typeof one.name === "string" &&
        typeof one.version === "string" &&
        typeof one.url === "string" &&
        typeof one.sha256 === "string" &&
        SHA256.test(one.sha256),
    )
  ) {
    throw new Error(
      "A generator lock is not valid: each package needs a name, a version, a URL and a SHA-256.",
    );
  }
  return value as unknown as GeneratorLock;
}
