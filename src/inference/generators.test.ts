import assert from "node:assert/strict";
import { test } from "node:test";
import { type ServicesFit, servicesFit } from "./generators.ts";

const swaps = (fit: ServicesFit) => ("swaps" in fit ? fit.swaps : undefined);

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
  assert.equal("peakBytes" in beside ? beside.peakBytes : undefined, 18 * GIB);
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
  assert.ok("swaps" in short && short.peakBytes === undefined);
  // Without an estimate of the primary, they swap.
  assert.equal(swaps(servicesFit({ generators: [image], peaks })), true);
});

test("a generator that does not fit the GPU even alone is refused", () => {
  const fit = servicesFit({
    generators: [image],
    peaks: { [image.model]: 30 * GIB },
    gpuMemory: 24 * GIB,
  });
  assert.ok(
    "refused" in fit && fit.refused.startsWith("black-forest-labs/FLUX.2-klein-4B needs 30.00 GiB"),
  );
});
