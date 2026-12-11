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
 * filled by the live checks' measurements (step 13). A generator without one makes its pod swap.
 */
export const GENERATOR_PEAKS: Readonly<Record<string, number>> = {};

/** The primary engine's need, from Codeman's estimate of its fit (`FitEstimate`). */
export interface PrimaryNeed {
  /** Bytes its K/V cache needs at the context it starts with, the floor without the settings'. */
  needed: number;
  /** The most its K/V cache can have: the engine's budget less its weights. */
  room: number;
}

/** Whether a pod's services coexist or swap, and why. */
export type ServicesFit =
  /**
   * `peakBytes`: when a primary coexists with generators, the sum of their peaks, which the pod's
   * gateway keeps free of its engine's memory (`GENERATORS_PEAK_VARIABLE`).
   */
  | { swaps: boolean; why: string; peakBytes?: number }
  /** A generator does not fit the GPU even alone: no pod is created. */
  | { refused: string };

/**
 * Decision 6 of the plan for generators: a pod's services coexist when the primary at its floor
 * context and every generator at its peak fit the GPU together; otherwise they swap, and the pod
 * takes one task at a time. A generator whose peak is not known swaps; one that does not fit even
 * alone refuses the pod.
 *
 * The arithmetic is the gateway's when it caps its engine for coexisting services (step 26): the
 * engine's budget less its weights and the peaks must leave its K/V cache's floor. So `open-key`
 * never asks a pod to coexist where its own estimate shows the floor short; the gateway checks
 * again with what it measures, and swaps instead when it falls short (docs/inference/pods.md).
 */
export function servicesFit(facts: {
  generators: readonly PodGenerator[];
  peaks: Readonly<Record<string, number>>;
  /** The GPU's memory, in bytes; undefined when the provider does not give it. */
  gpuMemory?: number | undefined;
  /** The primary's need; undefined when Codeman cannot estimate it. */
  primary?: PrimaryNeed | undefined;
}): ServicesFit {
  const { generators, peaks, gpuMemory, primary } = facts;
  if (generators.length === 0) return { swaps: false, why: "the pod serves no generator" };
  const unknown = generators.filter(({ model }) => !(peaks[model] !== undefined));
  if (unknown.length > 0) {
    return {
      swaps: true,
      why: `the peak memory of ${list(unknown.map(({ model }) => model))} is not measured yet`,
    };
  }
  const peakOf = (model: string) => peaks[model] ?? 0;
  if (gpuMemory !== undefined) {
    const over = generators.find(({ model }) => peakOf(model) > gpuMemory);
    if (over) {
      return {
        refused: `${over.model} needs ${gib(peakOf(over.model))} GiB of GPU memory at its peak, more than the GPU's ${gib(gpuMemory)} GiB, even alone: choose a GPU with more memory.`,
      };
    }
  }
  if (!primary) {
    return { swaps: true, why: "Codeman cannot estimate how the pod's model fits the GPU" };
  }
  const peaksTotal = generators.reduce((total, { model }) => total + peakOf(model), 0);
  const fits = primary.needed + peaksTotal <= primary.room;
  return {
    swaps: !fits,
    why: `its model's K/V cache needs ${gib(primary.needed)} GiB and its generators ${gib(peaksTotal)} GiB at their peaks, of the ${gib(primary.room)} GiB the GPU leaves beside the model's weights`,
    ...(fits ? { peakBytes: peaksTotal } : {}),
  };
}

/**
 * How a pod of generators only runs them (decision 4 of the plan for generators): one generator
 * keeps its server up; several take turns on the GPU unless their measured peaks fit it together.
 * One that does not fit even alone refuses the pod, as `servicesFit` does.
 */
export function generatorsAlone(facts: {
  generators: readonly PodGenerator[];
  peaks: Readonly<Record<string, number>>;
  gpuMemory?: number | undefined;
}): ServicesFit {
  const { generators, peaks, gpuMemory } = facts;
  const peakOf = (model: string) => peaks[model];
  if (gpuMemory !== undefined) {
    const over = generators.find(({ model }) => (peakOf(model) ?? 0) > gpuMemory);
    if (over) {
      return {
        refused: `${over.model} needs ${gib(peakOf(over.model) ?? 0)} GiB of GPU memory at its peak, more than the GPU's ${gib(gpuMemory)} GiB, even alone: choose a GPU with more memory.`,
      };
    }
  }
  if (generators.length <= 1) return { swaps: false, why: "it serves one generator" };
  const unknown = generators.filter(({ model }) => peakOf(model) === undefined);
  if (unknown.length > 0) {
    return {
      swaps: true,
      why: `the peak memory of ${list(unknown.map(({ model }) => model))} is not measured yet`,
    };
  }
  const total = generators.reduce((sum, { model }) => sum + (peakOf(model) ?? 0), 0);
  if (gpuMemory === undefined) {
    return { swaps: true, why: "the provider does not give the GPU's memory" };
  }
  return {
    swaps: total > gpuMemory,
    why: `their peaks need ${gib(total)} GiB of the GPU's ${gib(gpuMemory)} GiB`,
  };
}

function gib(bytes: number): string {
  return (bytes / 2 ** 30).toFixed(2);
}

function list(items: readonly string[]): string {
  return items.map((item) => `\`${item}\``).join(", ");
}
