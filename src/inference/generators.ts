import type { GeneratorKind } from "../settings.ts";

/**
 * The generators a pod serves beside its primary engine: its group's, by kind and model
 * (decisions 4 and 5 of the plan for generators). The pod's manifest of services lists them.
 */
export interface PodGenerator {
  kind: GeneratorKind;
  model: string;
}

/**
 * Each generator's peak GPU memory, in bytes, by model (decision 6 of the plan for generators):
 * filled by the live checks' measurements (steps 24 and 25): PyTorch's own peak, plus what the
 * process holds outside it and a margin (decision 35). A generator without one makes its pod swap.
 */
export const GENERATOR_PEAKS: Readonly<Record<string, number>> = {};

/**
 * Each generator's idle GPU memory, in bytes, by model (decision 36 of the plan for generators):
 * what its family's process still holds once its job ended and gave PyTorch's cache back, its CUDA
 * context included. Filled by the live checks' measurements (`gpu_idle_mib`), with a margin, as the
 * peaks. A generator without one makes its family count at its largest peak.
 */
export const GENERATOR_IDLE: Readonly<Record<string, number>> = {};

/**
 * The GPU memory the generators of a pod need when its services coexist, in bytes: one job runs at
 * a time (decision 36), and each family's process holds one model at a time. So for each family,
 * its largest peak plus the largest idle memory of every other one; the largest of these sums. A
 * family with a generator whose idle memory is not known counts at its largest peak while idle.
 * `families` gives each model's, from the generators manifest; one it does not give counts alone.
 */
function generatorsNeed(
  generators: readonly PodGenerator[],
  peaks: Readonly<Record<string, number>>,
  idle: Readonly<Record<string, number>>,
  families: Readonly<Record<string, string>>,
): number {
  const models = new Map<string, string[]>();
  for (const { model } of generators) {
    const family = families[model] ?? model;
    models.set(family, [...(models.get(family) ?? []), model]);
  }
  const held = [...models.values()].map((own) => {
    const peak = Math.max(...own.map((model) => peaks[model] ?? 0));
    const known = own.every((model) => idle[model] !== undefined);
    return { peak, idle: known ? Math.max(...own.map((model) => idle[model] ?? 0)) : peak };
  });
  const allIdle = held.reduce((total, family) => total + family.idle, 0);
  return Math.max(0, ...held.map((family) => allIdle - family.idle + family.peak));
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
