import assert from "node:assert/strict";
import { test } from "node:test";
import { generatorsAlone, type ServicesFit, servicesFit } from "./generators.ts";

const swaps = (fit: ServicesFit) => fit.swaps;

const GIB = 2 ** 30;
const image = { kind: "image" as const, model: "black-forest-labs/FLUX.2-klein-4B" };
const speech = { kind: "speech" as const, model: "Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice" };

test("a pod without generators never swaps", () => {
  assert.equal(swaps(servicesFit({ generators: [], peaks: {} })), false);
});

test("a generator whose peak is not measured swaps", () => {
  const fit = servicesFit({ generators: [image, speech], peaks: { [image.model]: GIB } });
  assert.deepEqual(fit, {
    swaps: true,
    why: "the peak memory of `Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice` is not measured yet",
  });
});

test("services coexist when the primary at its floor and every peak fit; else they swap", () => {
  const peaks = { [image.model]: 13 * GIB, [speech.model]: 5 * GIB };
  const primary = { needed: 4 * GIB, room: 22 * GIB };
  const beside = servicesFit({ generators: [image, speech], peaks, primary });
  assert.equal(swaps(beside), false);
  // The peaks' total, which the pod's gateway keeps free of its engine.
  assert.equal(beside.peakBytes, 18 * GIB);
  assert.equal(
    swaps(
      servicesFit({ generators: [image, speech], peaks, primary: { ...primary, room: 21 * GIB } }),
    ),
    true,
  );
  const short = servicesFit({
    generators: [image, speech],
    peaks,
    primary: { ...primary, room: 21 * GIB },
  });
  assert.equal(short.peakBytes, undefined);
  // Without an estimate of the primary, they swap.
  assert.equal(swaps(servicesFit({ generators: [image], peaks })), true);
});

test("a peak above the GPU's memory swaps, and leaves a generator alone as it is", () => {
  const peaks = { [image.model]: 30 * GIB, [speech.model]: 5 * GIB };
  // A GPU of 24 GiB: no figure of the primary's leaves room for 30.
  assert.deepEqual(
    servicesFit({ generators: [image], peaks, primary: { needed: GIB, room: 20 * GIB } }),
    {
      swaps: true,
      why: "its model's K/V cache needs 1.00 GiB and its generators 30.00 GiB at their peaks, of the 20.00 GiB the GPU leaves beside the model's weights",
    },
  );
  const gpuMemory = 24 * GIB;
  assert.deepEqual(generatorsAlone({ generators: [image], peaks, gpuMemory }), {
    swaps: false,
    why: "it serves one generator",
  });
  assert.deepEqual(generatorsAlone({ generators: [image, speech], peaks, gpuMemory }), {
    swaps: true,
    why: "their peaks need 35.00 GiB of the GPU's 24.00 GiB",
  });
});
