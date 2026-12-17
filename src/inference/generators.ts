import type { GeneratorKind } from "../settings.ts";

/**
 * The generators a pod serves beside its primary engine: its group's, by kind and model
 * (decisions 4 and 5 of the plan for generators). The pod's manifest of services lists them.
 */
export interface PodGenerator {
  kind: GeneratorKind;
  model: string;
}

const MIB = 2 ** 20;

/**
 * Each generator's peak GPU memory, in bytes, by model (decision 6 of the plan for generators):
 * PyTorch's own peak, plus what the process holds outside it, plus 10% or 1 GiB, the larger
 * (decision 35, step 25). Measured at the generator server's defaults by the live check of
 * 2026-12-17 on an RTX PRO 6000. A generator without one makes its pod swap.
 */
export const GENERATOR_PEAKS: Readonly<Record<string, number>> = {
  "black-forest-labs/FLUX.2-klein-4B": 9_735 * MIB,
  "Wan-AI/Wan2.2-TI2V-5B-Diffusers": 26_716 * MIB,
  "openbmb/VoxCPM2": 6_943 * MIB,
  "ACE-Music/acestep-v15-xl-turbo-diffusers": 9_792 * MIB,
  "stabilityai/TripoSR": 4_750 * MIB,
};

/**
 * Each generator's idle GPU memory, in bytes, by model (decision 36 of the plan for generators):
 * what its family's process still holds once its job ended and gave PyTorch's cache back, its CUDA
 * context included, with the peaks' margin. Measured by the same check (`gpu_idle_mib`). A
 * generator without one makes its family count at its largest peak.
 */
export const GENERATOR_IDLE: Readonly<Record<string, number>> = {
  "black-forest-labs/FLUX.2-klein-4B": 1_757 * MIB,
  "Wan-AI/Wan2.2-TI2V-5B-Diffusers": 2_129 * MIB,
  "openbmb/VoxCPM2": 7_057 * MIB,
  "ACE-Music/acestep-v15-xl-turbo-diffusers": 2_313 * MIB,
  "stabilityai/TripoSR": 3_957 * MIB,
};

/**
 * What a family's process holds on the GPU outside PyTorch, its CUDA context above all, rounded
 * up: the same check measured 473 to 739 MiB. PyTorch's cap does not count it (`generatorCaps`).
 */
export const OUTSIDE_PYTORCH_BYTES = 768 * MIB;

/**
 * Each family's largest peak and largest idle memory, in bytes, since its process holds one model
 * at a time. A family with a generator whose idle memory is not known counts at its largest peak
 * while idle. `familyOf` gives each model's, from the generators manifest.
 */
function heldByFamily(
  models: readonly string[],
  peaks: Readonly<Record<string, number>>,
  idle: Readonly<Record<string, number>>,
  familyOf: (model: string) => string,
): Map<string, { peak: number; idle: number }> {
  const families = new Map<string, string[]>();
  for (const model of models) {
    const family = familyOf(model);
    families.set(family, [...(families.get(family) ?? []), model]);
  }
  return new Map(
    [...families].map(([family, own]) => {
      const peak = Math.max(...own.map((model) => peaks[model] ?? 0));
      const known = own.every((model) => idle[model] !== undefined);
      return [
        family,
        { peak, idle: known ? Math.max(...own.map((model) => idle[model] ?? 0)) : peak },
      ];
    }),
  );
}

/**
 * The GPU memory the generators of a pod need when its services coexist, in bytes: one job runs at
 * a time (decision 36). So for each family, its largest peak plus the largest idle memory of every
 * other one; the largest of these sums (`heldByFamily`). A model `families` does not give counts
 * alone.
 */
function generatorsNeed(
  generators: readonly PodGenerator[],
  peaks: Readonly<Record<string, number>>,
  idle: Readonly<Record<string, number>>,
  families: Readonly<Record<string, string>>,
): number {
  const models = generators.map(({ model }) => model);
  const held = [...heldByFamily(models, peaks, idle, (model) => families[model] ?? model).values()];
  const allIdle = held.reduce((total, family) => total + family.idle, 0);
  return Math.max(0, ...held.map((family) => allIdle - family.idle + family.peak));
}

/**
 * The most PyTorch may reserve in each family's process, in bytes, when a pod's services coexist
 * beside a primary (decision 37 of the plan for generators, step 50): the memory kept free for the
 * generators (`keptBytes`, `generatorsNeed`'s), less what every other family holds while idle and
 * what the process holds outside PyTorch. Without it, PyTorch's cache would grow past the kept
 * memory, into what the engine needs. A family the kept memory leaves nothing for gets no cap.
 */
export function generatorCaps(facts: {
  generators: readonly { model: string; family: string }[];
  keptBytes: number;
  peaks?: Readonly<Record<string, number>>;
  idle?: Readonly<Record<string, number>>;
}): Map<string, number> {
  const { generators, keptBytes, peaks = GENERATOR_PEAKS, idle = GENERATOR_IDLE } = facts;
  const familyOf = new Map(generators.map(({ model, family }) => [model, family]));
  const held = heldByFamily([...familyOf.keys()], peaks, idle, (one) => familyOf.get(one) ?? one);
  const allIdle = [...held.values()].reduce((total, family) => total + family.idle, 0);
  return new Map(
    [...held]
      .map(([family, own]): [string, number] => [
        family,
        Math.floor(keptBytes - (allIdle - own.idle) - OUTSIDE_PYTORCH_BYTES),
      ])
      .filter(([, cap]) => cap > 0),
  );
}

/** The primary engine's need, from Codeman's estimate of its fit (`FitEstimate`). */
export interface PrimaryNeed {
  /** Bytes its K/V cache needs at the context it starts with, the floor without the settings'. */
  needed: number;
  /** The most its K/V cache can have: the engine's budget less its weights. */
  room: number;
}

/** Whether a pod's services coexist or swap, and why. */
export interface ServicesFit {
  swaps: boolean;
  why: string;
  /**
   * When a primary coexists with generators, what they need at most, one job at a time
   * (`generatorsNeed`), which the pod's gateway keeps free of its engine's memory
   * (`GENERATORS_PEAK_VARIABLE`).
   */
  peakBytes?: number;
}

/**
 * Decision 6 of the plan for generators: a pod's services coexist when the primary at its floor
 * context and its generators, one job at a time (`generatorsNeed`), fit the GPU together; otherwise
 * they swap, and the pod takes one task at a time. A generator whose peak is not known swaps, and so does one whose peak
 * is above the GPU's memory: a peak never refuses a pod (decision 35), since a smaller job may fit.
 *
 * The arithmetic is the gateway's when it caps its engine for coexisting services (step 26): the
 * engine's budget less its weights and the generators' need must leave its K/V cache's floor. So `open-key`
 * never asks a pod to coexist where its own estimate shows the floor short; the gateway checks
 * again with what it measures, and swaps instead when it falls short (docs/inference/pods.md).
 */
export function servicesFit(facts: {
  generators: readonly PodGenerator[];
  peaks: Readonly<Record<string, number>>;
  idle: Readonly<Record<string, number>>;
  families: Readonly<Record<string, string>>;
  /** The primary's need; undefined when Codeman cannot estimate it. */
  primary?: PrimaryNeed | undefined;
}): ServicesFit {
  const { generators, peaks, idle, families, primary } = facts;
  if (generators.length === 0) return { swaps: false, why: "the pod serves no generator" };
  const unknown = generators.filter(({ model }) => !(peaks[model] !== undefined));
  if (unknown.length > 0) {
    return {
      swaps: true,
      why: `the peak memory of ${list(unknown.map(({ model }) => model))} is not measured yet`,
    };
  }
  if (!primary) {
    return { swaps: true, why: "Codeman cannot estimate how the pod's model fits the GPU" };
  }
  const need = generatorsNeed(generators, peaks, idle, families);
  const fits = primary.needed + need <= primary.room;
  return {
    swaps: !fits,
    why: `its model's K/V cache needs ${gib(primary.needed)} GiB and its generators ${gib(need)} GiB, one job at a time, of the ${gib(primary.room)} GiB the GPU leaves beside the model's weights`,
    ...(fits ? { peakBytes: need } : {}),
  };
}

/**
 * How a pod of generators only runs them (decision 4 of the plan for generators): one generator
 * keeps its server up, whatever its peak; several take turns on the GPU unless it holds one at its
 * measured peak beside the others idle (`generatorsNeed`).
 */
export function generatorsAlone(facts: {
  generators: readonly PodGenerator[];
  peaks: Readonly<Record<string, number>>;
  idle: Readonly<Record<string, number>>;
  families: Readonly<Record<string, string>>;
  gpuMemory?: number | undefined;
}): ServicesFit {
  const { generators, peaks, idle, families, gpuMemory } = facts;
  if (generators.length <= 1) return { swaps: false, why: "it serves one generator" };
  const unknown = generators.filter(({ model }) => peaks[model] === undefined);
  if (unknown.length > 0) {
    return {
      swaps: true,
      why: `the peak memory of ${list(unknown.map(({ model }) => model))} is not measured yet`,
    };
  }
  if (gpuMemory === undefined) {
    return { swaps: true, why: "the provider does not give the GPU's memory" };
  }
  const need = generatorsNeed(generators, peaks, idle, families);
  return {
    swaps: need > gpuMemory,
    why: `they need ${gib(need)} GiB, one job at a time, of the GPU's ${gib(gpuMemory)} GiB`,
  };
}

function gib(bytes: number): string {
  return (bytes / 2 ** 30).toFixed(2);
}

function list(items: readonly string[]): string {
  return items.map((item) => `\`${item}\``).join(", ");
}
