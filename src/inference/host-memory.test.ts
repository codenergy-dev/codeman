import assert from "node:assert/strict";
import { test } from "node:test";
import {
  engineHostMemory,
  type HostEngine,
  OLLAMA_HOST_BYTES,
  OLLAMA_PROMPT_CACHE_BYTES,
  podHostMemory,
  VLLM_HOST_BYTES,
  VLLM_IMAGE_CACHE_BYTES,
} from "./host-memory.ts";

const WEIGHTS = 10e9;
const vllm: HostEngine = { name: "vllm", weightsBytes: WEIGHTS };
const vision: HostEngine = { ...vllm, images: true };
const ollama: HostEngine = { name: "ollama" };
const asleep = { swaps: true };
const restarts = { swaps: true, vllmSwap: "restart" };
const beside = { swaps: false };

test("an engine's host memory while a generator runs, for each engine and mode", () => {
  const bytes = (engine: HostEngine | undefined, mode: Parameters<typeof engineHostMemory>[1]) =>
    engineHostMemory(engine, mode).bytes;
  assert.equal(bytes(vllm, asleep), VLLM_HOST_BYTES + WEIGHTS);
  assert.equal(bytes(vision, asleep), VLLM_HOST_BYTES + WEIGHTS + VLLM_IMAGE_CACHE_BYTES);
  assert.equal(bytes(vllm, beside), VLLM_HOST_BYTES, "its weights are on the GPU");
  assert.equal(bytes(vision, beside), VLLM_HOST_BYTES + VLLM_IMAGE_CACHE_BYTES);
  // `vllmSwap` says how it swaps, so it changes nothing side by side.
  assert.equal(bytes(vllm, { swaps: false, vllmSwap: "restart" }), VLLM_HOST_BYTES);
  assert.equal(bytes(vision, restarts), 0, "it is stopped");
  assert.equal(bytes(ollama, asleep), 0, "llama-server exits with its model");
  assert.equal(bytes(ollama, beside), OLLAMA_PROMPT_CACHE_BYTES + OLLAMA_HOST_BYTES);
  for (const mode of [asleep, restarts, beside]) assert.equal(bytes(undefined, mode), 0);
  // Weights that Hugging Face did not give leave the rest.
  assert.equal(bytes({ name: "vllm" }, asleep), VLLM_HOST_BYTES);
});

test("a pod's host memory: its generators' files, its engine's part and the margin", () => {
  const files = { largestGeneratorBytes: 30e9, familiesGeneratorBytes: 45e9 };
  // 30 GB of files and 2 GiB (2.147 GB): 32.15 GB, rounded up.
  assert.deepEqual(podHostMemory(files, ollama, asleep), {
    gb: 33,
    why: "its largest generator's files (30.0 GB), a margin of 2 GiB",
  });
  assert.deepEqual(podHostMemory(files, vision, asleep), {
    gb: 52,
    why: "its largest generator's files (30.0 GB), vLLM's processes (4.8 GB), vLLM's weights while it sleeps (10.0 GB), vLLM's image cache (4.3 GB), a margin of 2 GiB",
  });
  assert.deepEqual(podHostMemory(files, ollama, beside), {
    gb: 57,
    why: "the largest generator's files of each family (45.0 GB), Ollama's prompt cache (8.6 GB), Ollama's llama-server (1.1 GB), a margin of 2 GiB",
  });
  assert.equal(podHostMemory(files, undefined, beside).gb, 48, "generators only, together");
  const none = { largestGeneratorBytes: 0, familiesGeneratorBytes: 0 };
  assert.equal(podHostMemory(none, undefined, asleep).gb, 3);
});

test("the manifest's five generators beside a model of 1 GB", () => {
  // Wan2.2's files, and TripoSR's with BiRefNet's.
  const files = {
    largestGeneratorBytes: 34_201_418_400,
    familiesGeneratorBytes: 36_323_232_324,
  };
  const gb = (engine: HostEngine, mode: Parameters<typeof engineHostMemory>[1]) =>
    podHostMemory(files, engine, mode).gb;
  const small: HostEngine = { name: "vllm", weightsBytes: 988_097_824 };
  assert.deepEqual([gb(small, asleep), gb(small, beside), gb(small, restarts)], [43, 44, 37]);
  const images = { ...small, images: true };
  assert.deepEqual([gb(images, asleep), gb(images, beside)], [47, 48]);
  assert.deepEqual([gb(ollama, asleep), gb(ollama, beside)], [37, 49]);
});
