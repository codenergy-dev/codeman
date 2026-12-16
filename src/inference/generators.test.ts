import assert from "node:assert/strict";
import { test } from "node:test";
import { generatorsAlone, type ServicesFit, servicesFit } from "./generators.ts";

const swaps = (fit: ServicesFit) => fit.swaps;

const GIB = 2 ** 30;
const image = { kind: "image" as const, model: "black-forest-labs/FLUX.2-klein-4B" };
const speech = { kind: "speech" as const, model: "Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice" };

/** Each model's family, as the manifest gives it: the image's and the speech's share one. */
const families = {
  [image.model]: "diffusers",
  [speech.model]: "diffusers",
  "stabilityai/TripoSR": "triposr",
};

test("a pod without generators never swaps", () => {
  assert.equal(swaps(servicesFit({ generators: [], peaks: {}, idle: {}, families })), false);
});

test("a generator whose peak is not measured swaps", () => {
  const fit = servicesFit({
    generators: [image, speech],
    peaks: { [image.model]: GIB },
    idle: {},
    families,
  });
  assert.deepEqual(fit, {
    swaps: true,
    why: "the peak memory of `Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice` is not measured yet",
  });
});

test("services coexist when the primary at its floor and the generators' need fit; else they swap", () => {
  const peaks = { [image.model]: 13 * GIB, [speech.model]: 5 * GIB };
  const primary = { needed: 4 * GIB, room: 17 * GIB };
  const beside = servicesFit({ generators: [image, speech], peaks, idle: {}, families, primary });
  assert.equal(swaps(beside), false);
  // What the pod's gateway keeps free of its engine: their one family's largest peak.
  assert.equal(beside.peakBytes, 13 * GIB);
  assert.equal(
    swaps(
      servicesFit({
        generators: [image, speech],
        peaks,
        idle: {},
        families,
        primary: { ...primary, room: 16 * GIB },
      }),
    ),
    true,
  );
  const short = servicesFit({
    generators: [image, speech],
    peaks,
    idle: {},
    families,
    primary: { ...primary, room: 16 * GIB },
  });
  assert.equal(short.peakBytes, undefined);
  // Without an estimate of the primary, they swap.
  assert.equal(swaps(servicesFit({ generators: [image], peaks, idle: {}, families })), true);
});

test("a peak above the GPU's memory swaps, and leaves a generator alone as it is", () => {
  const peaks = { [image.model]: 30 * GIB, [speech.model]: 5 * GIB };
  // A GPU of 24 GiB: no figure of the primary's leaves room for 30.
  assert.deepEqual(
    servicesFit({
      generators: [image],
      peaks,
      idle: {},
      families,
      primary: { needed: GIB, room: 20 * GIB },
    }),
    {
      swaps: true,
      why: "its model's K/V cache needs 1.00 GiB and its generators 30.00 GiB, one job at a time, of the 20.00 GiB the GPU leaves beside the model's weights",
    },
  );
  const gpuMemory = 24 * GIB;
  assert.deepEqual(generatorsAlone({ generators: [image], peaks, idle: {}, families, gpuMemory }), {
    swaps: false,
    why: "it serves one generator",
  });
  assert.deepEqual(
    generatorsAlone({ generators: [image, speech], peaks, idle: {}, families, gpuMemory }),
    {
      swaps: true,
      why: "they need 30.00 GiB, one job at a time, of the GPU's 24.00 GiB",
    },
  );
});

test("the need of one job at a time: the largest peak beside what every other generator holds idle", () => {
  const mesh = { kind: "3d" as const, model: "stabilityai/TripoSR" };
  const peaks = { [image.model]: 13 * GIB, [speech.model]: 5 * GIB, [mesh.model]: 6 * GIB };
  const primary = { needed: GIB, room: 90 * GIB };
  const need = (generators: (typeof image | typeof speech | typeof mesh)[], idle = {}) =>
    (servicesFit({ generators, peaks, idle, families, primary }).peakBytes ?? Number.NaN) / GIB;
  // One family: its one generator at its peak, whatever it holds idle.
  assert.equal(need([image]), 13);
  assert.equal(need([image], { [image.model]: GIB }), 13);
  // Two families: the image's peak beside the mesh's idle memory, its peak while unknown.
  assert.equal(need([image, mesh], { [image.model]: GIB, [mesh.model]: 3 * GIB }), 16);
  assert.equal(need([image, mesh], { [image.model]: GIB }), 19);
  assert.equal(need([image, mesh], { [mesh.model]: 3 * GIB }), 19, "the mesh beside the image");
  assert.equal(need([image, mesh]), 19);
  // The smaller peak decides when the other holds much while idle.
  assert.equal(need([image, mesh], { [image.model]: 12 * GIB, [mesh.model]: 3 * GIB }), 18);
  // One family's process holds one model at a time: its largest peak, and its largest idle beside
  // the other family.
  assert.equal(need([image, speech]), 13);
  assert.equal(need([image, speech], { [image.model]: GIB, [speech.model]: 4 * GIB }), 13);
  const all = { [image.model]: GIB, [speech.model]: 4 * GIB, [mesh.model]: 3 * GIB };
  assert.equal(need([image, speech, mesh], all), 16);
  const heavy = { ...all, [speech.model]: 11 * GIB };
  assert.equal(need([image, speech, mesh], heavy), 17, "the mesh beside the speech's model");
  // One of a family's idle figures missing: the family counts at its largest peak.
  assert.equal(
    need([image, speech, mesh], { [image.model]: GIB, [mesh.model]: 3 * GIB }),
    19,
    "the mesh beside the diffusers family at 13",
  );
  // So does a pod of generators only: 16 GiB fit it where the peaks' sum, 19, does not.
  const alone = (idle: Record<string, number>) =>
    generatorsAlone({ generators: [image, mesh], peaks, idle, families, gpuMemory: 16 * GIB })
      .swaps;
  assert.equal(alone({ [image.model]: GIB, [mesh.model]: 3 * GIB }), false);
  assert.equal(alone({}), true);
});
