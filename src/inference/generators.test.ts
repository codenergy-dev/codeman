import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseManifest } from "./generator-manifest.ts";
import {
  GENERATOR_IDLE,
  GENERATOR_PEAKS,
  generatorCaps,
  generatorsAlone,
  OUTSIDE_PYTORCH_BYTES,
  type ServicesFit,
  servicesFit,
} from "./generators.ts";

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

const MIB = 2 ** 20;
const manifest = parseManifest(
  JSON.parse(readFileSync(new URL("../../generators/manifest.json", import.meta.url), "utf8")),
);
/** The manifest's generators, without the e2e suite's tiny ones. */
const real = Object.entries(manifest.models).flatMap(([model, { kind, family }]) =>
  kind && !/tiny/.test(model) ? [{ model, kind, family }] : [],
);
const realFamilies = Object.fromEntries(real.map(({ model, family }) => [model, family]));

test("every generator Codeman serves is measured, at its peak and idle", () => {
  const models = real.map(({ model }) => model).sort();
  assert.equal(models.length, 5);
  assert.deepEqual(Object.keys(GENERATOR_PEAKS).sort(), models);
  assert.deepEqual(Object.keys(GENERATOR_IDLE).sort(), models);
});

test("the measured figures: which groups coexist with a small model, by the GPU", () => {
  /** A GPU whose engine takes 92%, beside 1,000 MiB of weights and 4 GiB of K/V cache. */
  const fit = (gpuMib: number, kinds: string) =>
    servicesFit({
      generators: real.filter(({ kind }) => kinds.split(" ").includes(kind)),
      peaks: GENERATOR_PEAKS,
      idle: GENERATOR_IDLE,
      families: realFamilies,
      primary: { needed: 4 * GIB, room: gpuMib * 0.92 * MIB - 1_000 * MIB },
    });
  const all = "image video speech music 3d";
  // The video at its peak beside an idle TripoSR.
  assert.equal(fit(97_887, all).peakBytes, 30_673 * MIB);
  assert.equal(fit(49_140, all).swaps, false, "48 GB");
  assert.equal(fit(32_607, all).swaps, true, "32 GB");
  assert.equal(fit(32_607, "video").swaps, true, "the video alone, on 32 GB");
  // Without the video: the music beside an idle TripoSR.
  assert.equal(fit(24_564, "image speech music 3d").peakBytes, 13_749 * MIB);
  assert.equal(fit(16_380, "image speech music 3d").swaps, true, "16 GB");
  assert.equal(fit(16_380, "speech").swaps, false);
});

test("a cap for each family: what is kept free, less the others' idle memory and what PyTorch does not count", () => {
  const caps = (kinds: string, keptMib: number) =>
    Object.fromEntries(
      [
        ...generatorCaps({
          generators: real.filter(({ kind }) => kinds.split(" ").includes(kind)),
          keptBytes: keptMib * MIB,
        }),
      ].map(([family, bytes]) => [family, bytes / MIB]),
    );
  assert.equal(OUTSIDE_PYTORCH_BYTES, 768 * MIB);
  assert.deepEqual(caps("image video speech music 3d", 30_673), {
    // TripoSR holds 3,957 idle; the diffusers family 7,057, its speech.
    diffusers: 30_673 - 3_957 - 768,
    triposr: 30_673 - 7_057 - 768,
  });
  // Above what each measured job allocated: 23,548 MiB for the video, 8,020 for the image.
  assert.deepEqual(caps("video", 26_716), { diffusers: 25_948 });
  assert.deepEqual(caps("image", 9_735), { diffusers: 8_967 });
  assert.deepEqual(caps("image", 700), {}, "none rather than one no job fits");
  // A family whose idle memory is not known counts at its peak.
  assert.deepEqual(
    [
      ...generatorCaps({
        generators: [
          { model: "a/image", family: "diffusers" },
          { model: "a/mesh", family: "triposr" },
        ],
        keptBytes: 20 * GIB,
        peaks: { "a/image": 13 * GIB, "a/mesh": 6 * GIB },
        idle: { "a/image": GIB },
      }),
    ],
    [
      ["diffusers", 14 * GIB - 768 * MIB],
      ["triposr", 19 * GIB - 768 * MIB],
    ],
  );
});
