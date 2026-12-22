import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { cudaRefusal, type HostGpu, HostGpuUnusable } from "./host.ts";
import {
  engineRefusal,
  expiry,
  FAILURE_GRACE_MS,
  FitFailure,
  fitOptions,
  type GeneratorsOnlyGateway,
  NO_PRIMARY,
  type OllamaServer,
  ollamaBeside,
  ollamaPrimary,
  ollamaServeEnvironment,
  type PodPolicy,
  parseFitHint,
  podSettings,
  prepareOllama,
  serveGeneratorsOnly,
} from "./pod.ts";
import type { RootsEnvironment } from "./roots.ts";
import type { Primary } from "./supervisor.ts";

/** The gateway's roots, as roots.ts points an engine at them. */
const ROOTS: RootsEnvironment = {
  SSL_CERT_FILE: "/tmp/codeman/roots/roots.pem",
  SSL_CERT_DIR: "/tmp/codeman/roots",
  REQUESTS_CA_BUNDLE: "/tmp/codeman/roots/roots.pem",
  CURL_CA_BUNDLE: "/tmp/codeman/roots/roots.pem",
};

const policy: PodPolicy = {
  startBy: 1_000_000,
  keptIdleMs: 900_000,
  runIdleMs: 1_800_000,
  aliveIdleMs: 300_000,
  silentIdleMs: 300_000,
};

test("a pod that never served terminates at its start limit", () => {
  const state = { ready: false, serving: false, lastActivity: 0 };
  assert.equal(expiry(state, policy, 999_999), undefined);
  assert.match(expiry(state, policy, 1_000_000) ?? "", /not served in time/);
});

test("a Salad pod also terminates when it does not serve within its limit from the container's start", () => {
  const state = { ready: false, serving: false, lastActivity: 0 };
  // Its container started at 200,000, and has 25 minutes from then, before its start limit.
  const salad: PodPolicy = {
    ...policy,
    startBy: 9_000_000,
    startWithinMs: 1_500_000,
    startedAt: 200_000,
  };
  assert.equal(expiry(state, salad, 1_699_999), undefined);
  assert.equal(
    expiry(state, salad, 1_700_000),
    "the model was not served within 25 minutes of the container's start",
  );
  // A container that started late: its absolute limit comes first.
  const late: PodPolicy = { ...salad, startedAt: 8_000_000 };
  assert.equal(expiry(state, late, 8_999_999), undefined);
  assert.equal(expiry(state, late, 9_000_000), "the model was not served in time");
  // Served: neither limit applies.
  assert.equal(expiry({ ...state, ready: true, serving: true }, salad, 99_000_000), undefined);
});

test("a pod never terminates while it serves a run: the gateway stops spent and silent runs", () => {
  const serving = { ready: true, serving: true, lastActivity: 0 };
  assert.equal(expiry(serving, policy, 99_000_000), undefined);
});

test("a pod whose runs were stopped waits for their closes, then terminates", () => {
  // The last run stopped at 4,000,000: the pod waits its kept-idle time from then.
  const stopped = { ready: true, serving: false, lastActivity: 4_000_000, awaitingClose: true };
  assert.equal(expiry(stopped, policy, 4_899_999), undefined);
  assert.match(expiry(stopped, policy, 4_900_000) ?? "", /no key job ended them/);
});

test("a pod whose runs were all stopped for their jobs' silence waits 5 minutes for their closes", () => {
  const silent = {
    ready: true,
    serving: false,
    lastActivity: 4_000_000,
    awaitingClose: true,
    silent: true,
  };
  assert.equal(expiry(silent, policy, 4_299_999), undefined);
  assert.match(expiry(silent, policy, 4_300_000) ?? "", /gave no sign of life/);
  // A state from before the signs, or with another stop among them: the kept-idle time.
  assert.equal(expiry({ ...silent, silent: false }, policy, 4_300_000), undefined);
});

test("a kept pod waits for its task's next run up to its idle limit", () => {
  const kept = { ready: true, serving: false, lastActivity: 2_000_000 };
  assert.equal(expiry(kept, policy, 2_899_999), undefined);
  assert.match(expiry(kept, policy, 2_900_000) ?? "", /no run came/);
});

test("reads the pod's settings from its environment", () => {
  const settings = podSettings({
    CODEMAN_MODEL: "qwen3-coder:30b",
    CODEMAN_ADMIN_SHA256: "a".repeat(64),
    CODEMAN_START_BY: "2026-10-03T12:25:00Z",
    CODEMAN_KEPT_IDLE_MINUTES: "15",
  });
  assert.equal(settings.policy.startBy, Date.parse("2026-10-03T12:25:00Z"));
  assert.equal(settings.policy.keptIdleMs, 900_000);
  assert.equal(settings.policy.runIdleMs, 1_800_000);
  assert.equal(settings.policy.aliveIdleMs, 300_000, "5 minutes without a sign of life");
  assert.equal(settings.policy.silentIdleMs, 300_000);
  assert.deepEqual(settings.ollama, { ok: true, value: {} }, "no Ollama settings");
  assert.equal(settings.policy.startWithinMs, undefined, "no limit from the container's start");
  assert.equal(settings.policy.startedAt, undefined);
  assert.throws(() => podSettings({ CODEMAN_MODEL: "m" }), /required/);
});

test("reads a limit from the container's start, counted from the gateway's, and refuses a bad one", () => {
  const env = {
    CODEMAN_MODEL: "qwen3-coder:30b",
    CODEMAN_ADMIN_SHA256: "a".repeat(64),
    CODEMAN_START_BY: "2026-10-03T13:40:00Z",
  };
  const started = Date.parse("2026-10-03T12:20:00Z");
  const salad = podSettings({ ...env, CODEMAN_START_WITHIN_MINUTES: "25" }, started);
  assert.equal(salad.policy.startWithinMs, 1_500_000);
  assert.equal(salad.policy.startedAt, started);
  for (const bad of ["0", "-5", "soon", "Infinity"]) {
    assert.throws(
      () => podSettings({ ...env, CODEMAN_START_WITHIN_MINUTES: bad }),
      /CODEMAN_START_WITHIN_MINUTES must be a positive number of minutes/,
      bad,
    );
  }
});

test("reads the pod's Ollama settings, and never lets one replace the gateway's own", () => {
  const env = {
    CODEMAN_MODEL: "qwen3-coder:30b",
    CODEMAN_ADMIN_SHA256: "a".repeat(64),
    CODEMAN_START_BY: "2026-10-03T12:25:00Z",
  };
  const settings = podSettings({
    ...env,
    CODEMAN_OLLAMA: '{"OLLAMA_CONTEXT_LENGTH":"65536","OLLAMA_NUM_PARALLEL":"4"}',
  });
  assert.deepEqual(settings.ollama, {
    ok: true,
    value: { OLLAMA_CONTEXT_LENGTH: "65536", OLLAMA_NUM_PARALLEL: "4" },
  });
  assert.deepEqual(podSettings({ ...env, CODEMAN_OLLAMA: '{"OLLAMA_KEEP_ALIVE":"5m"}' }).ollama, {
    ok: false,
    error: "CODEMAN_OLLAMA sets `OLLAMA_KEEP_ALIVE`, which Codeman does not.",
  });
  const serve = ollamaServeEnvironment(
    { PATH: "/bin", OLLAMA_HOST: "0.0.0.0:11434", RUNPOD_API_KEY: "pod-scoped-key" },
    { OLLAMA_NUM_PARALLEL: "4", OLLAMA_KEEP_ALIVE: "5m", OLLAMA_CONTEXT_LENGTH: "65536" },
    undefined,
    ROOTS,
  );
  // The pod's Runpod key stays with the gateway.
  assert.deepEqual(serve, {
    PATH: "/bin",
    OLLAMA_HOST: "127.0.0.1:11434",
    OLLAMA_KEEP_ALIVE: "-1",
    OLLAMA_NUM_PARALLEL: "4",
    OLLAMA_CONTEXT_LENGTH: "65536",
    ...ROOTS,
  });
  assert.equal(
    ollamaServeEnvironment({}, {}, 262144, ROOTS).OLLAMA_CONTEXT_LENGTH,
    "262144",
    "the model's own, when restarted with it",
  );
});

/** A model as the fake Ollama shows it: 48 layers, 4 K/V heads of 128, 96 KiB a token in f16. */
const MODEL = "qwen3-coder:30b";
const DIGEST = "d1".repeat(32);
const SHOW = {
  details: { family: "qwen3moe" },
  model_info: {
    "general.architecture": "qwen3moe",
    "qwen3moe.context_length": 262144,
    "qwen3moe.block_count": 48,
    "qwen3moe.attention.head_count": 32,
    "qwen3moe.attention.head_count_kv": 4,
    "qwen3moe.attention.key_length": 128,
    "qwen3moe.attention.value_length": 128,
  },
};
const SIZE = 18_000_000_000;

/**
 * Ollama for the gateway's start: it pulls, shows the model, lists it, and loads it with the
 * context it was restarted with, wholly on the GPU only when `fits` says so, or wholly off it with
 * `offGpu`, as when it finds no GPU it can use. `calls` lists the routes it answered, `prompts`
 * the bodies of the `/api/generate` that hold a prompt, and `restarts` each context the gateway
 * restarted it with. `promptFails` answers a prompt with 500.
 */
async function fakeOllama(options: {
  fits: (context: number) => boolean;
  show?: unknown;
  configured?: number;
  offGpu?: boolean;
  promptFails?: boolean;
}) {
  const calls: string[] = [];
  const prompts: unknown[] = [];
  const restarts: (number | undefined)[] = [];
  let context = options.configured;
  let loaded = false;
  const server: Server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    calls.push(`${request.method} ${request.url}`);
    if (request.url === "/api/generate" && body.includes('"prompt"')) {
      prompts.push(JSON.parse(body));
      if (options.promptFails) {
        response.writeHead(500, { "Content-Type": "application/json" });
        return response.end('{"error":"CUDA error: out of memory"}');
      }
    }
    response.writeHead(200, { "Content-Type": "application/json" });
    if (request.url === "/api/pull") return response.end('{"status":"success"}\n');
    if (request.url === "/api/show") return response.end(JSON.stringify(options.show ?? SHOW));
    if (request.url === "/api/tags") {
      return response.end(
        JSON.stringify({ models: [{ name: MODEL, digest: DIGEST, size: SIZE }] }),
      );
    }
    if (request.url === "/api/generate") {
      loaded = true;
      return response.end("{}");
    }
    if (request.url === "/api/ps") {
      const size = SIZE + (context ?? 0) * 400_000;
      const fits = context !== undefined && options.fits(context);
      const models = loaded
        ? [
            {
              name: MODEL,
              model: MODEL,
              digest: DIGEST,
              size,
              size_vram: options.offGpu ? 0 : fits ? size : size - 3_200_000_000,
              context_length: context,
            },
          ]
        : [];
      return response.end(JSON.stringify({ models }));
    }
    response.end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const ollama: OllamaServer = {
    url,
    restart: async (length) => {
      restarts.push(length);
      context = length;
      loaded = false;
    },
  };
  return { ollama, calls, prompts, restarts, close: () => server.close() };
}

test("with a context in the pod's settings, it loads once and checks the GPU", async () => {
  const fake = await fakeOllama({ fits: (context) => context <= 65536, configured: 65536 });
  const logs: string[] = [];
  const fit = await prepareOllama(fake.ollama, MODEL, (message) => logs.push(message), {
    configured: 65536,
    parallel: 4,
  });
  fake.close();
  assert.deepEqual(fake.restarts, [], "Ollama started with it");
  assert.deepEqual(fake.calls, [
    "GET /api/version",
    "POST /api/pull",
    "POST /api/show",
    "GET /api/tags",
    "POST /api/generate",
    "GET /api/ps",
    // The first prompt, once loaded (decision 25 of the plan for generators).
    "POST /api/generate",
  ]);
  assert.deepEqual(fake.prompts, [
    { model: MODEL, prompt: "Hi", stream: false, keep_alive: -1, options: { num_predict: 2 } },
  ]);
  assert.deepEqual(fit, {
    contextLength: 65536,
    modelContextLength: 262144,
    requestedParallel: 4,
    parallel: 4,
    source: "settings",
    loads: 1,
    digest: DIGEST,
    size: SIZE + 65536 * 400_000,
    sizeVram: SIZE + 65536 * 400_000,
    family: "qwen3moe",
    vision: false,
  });
  assert.ok(
    logs.includes(`Serving ${MODEL} with a context length of 65536, from the pod's settings.`),
  );
  const last = logs.at(-1) ?? "";
  assert.match(last, /^Ollama ran its first prompt in \d+\.\d s\.$/);
});

test("Ollama's first prompt runs once the fitted context is served, and its failure is a warning", async () => {
  // A search: the prompt comes after the last load, at the context served, with no restart after.
  const fake = await fakeOllama({ fits: (context) => context <= 65536 });
  const logs: string[] = [];
  const fit = await prepareOllama(fake.ollama, MODEL, (message) => logs.push(message), {
    parallel: 4,
    gpuMemoryGb: 48,
  });
  fake.close();
  assert.equal(fake.prompts.length, 1);
  assert.equal(fake.calls.at(-1), "POST /api/generate");
  assert.equal(fake.restarts.at(-1), fit.contextLength);
  const serving = logs.findIndex((line) => line.startsWith(`Serving ${MODEL}`));
  assert.ok(serving >= 0);
  assert.match(logs[serving + 1] ?? "", /^Ollama ran its first prompt in \d+\.\d s\.$/);

  // A prompt that fails leaves the start serving, with a warning.
  const failing = await fakeOllama({ fits: () => true, configured: 65536, promptFails: true });
  const warned: string[] = [];
  const served = await prepareOllama(failing.ollama, MODEL, (message) => warned.push(message), {
    configured: 65536,
    parallel: 1,
  });
  failing.close();
  assert.equal(served.contextLength, 65536);
  assert.equal(failing.prompts.length, 1);
  assert.match(
    warned.at(-1) ?? "",
    /^Warning: Ollama's first prompt failed after \d+\.\d s \(it answered 500: CUDA error: out of memory\); the pod serves anyway, and its first request may be slower\.$/,
  );
  // A start whose model does not fit sends no prompt.
  const unfit = await fakeOllama({ fits: () => false, configured: 262144 });
  await assert.rejects(
    prepareOllama(unfit.ollama, MODEL, () => undefined, { configured: 262144, parallel: 4 }),
    FitFailure,
  );
  unfit.close();
  assert.deepEqual(unfit.prompts, []);
});

test("the fit says the model reads images when Ollama lists its vision capability", async () => {
  const show = { ...SHOW, capabilities: ["completion", "tools", "vision"] };
  const fake = await fakeOllama({ fits: () => true, show, configured: 65536 });
  const fit = await prepareOllama(fake.ollama, MODEL, () => undefined, {
    configured: 65536,
    parallel: 1,
  });
  fake.close();
  assert.equal(fit.vision, true);
});

test("a context in the settings that puts part of the model off the GPU stops the start", async () => {
  const fake = await fakeOllama({ fits: () => false, configured: 262144 });
  await assert.rejects(
    prepareOllama(fake.ollama, MODEL, () => undefined, { configured: 262144, parallel: 4 }),
    (error: Error) => {
      assert.ok(error instanceof FitFailure);
      assert.equal(
        error.message,
        "`qwen3-coder:30b` does not fit the GPU with 4 parallel requests and a context of 262144 tokens: Ollama put 3.2 of its 122.9 GB off the GPU, which runs much slower. Lower `context-length` or `num-parallel` in the `ollama` settings, set `kv-cache-type: q8_0`, or use a GPU with more memory.",
      );
      return true;
    },
  );
  fake.close();
  assert.deepEqual(fake.restarts, []);
});

test("without a context, the estimate is kept when the model fits with it", async () => {
  // 96 GB less the weights and the margin hold 213,636 tokens of 4 requests' cache: 52 × 4096.
  const fake = await fakeOllama({ fits: (context) => context <= 213_000 });
  const fit = await prepareOllama(fake.ollama, MODEL, () => undefined, {
    parallel: 4,
    gpuMemoryGb: 96,
  });
  fake.close();
  assert.deepEqual(fake.restarts, [212992]);
  assert.equal(fit.contextLength, 212992);
  assert.equal(fit.source, "search");
  assert.equal(fit.loads, 1);
});

test("without an estimate, it searches down from the model's own for the largest that fits", async () => {
  const fake = await fakeOllama({ fits: (context) => context <= 100_000 });
  const logs: string[] = [];
  const fit = await prepareOllama(fake.ollama, MODEL, (message) => logs.push(message), {
    parallel: 4,
  });
  fake.close();
  assert.equal(fit.contextLength, 98304, "24 × 4096");
  assert.equal(fake.restarts[0], 262144, "the model's own first");
  assert.equal(fake.restarts.at(-1), 98304, "served last");
  assert.ok(fake.restarts.every((context) => context === 98304 || (context ?? 0) >= 64000));
  assert.ok(fit.loads <= 9, `${fit.loads} loads`);
  assert.equal(fit.loads, fake.restarts.length);
  assert.ok(logs.includes(`Serving ${MODEL} with a context length of 98304.`));
  assert.ok(
    logs.some((line) => line.endsWith("a context of 262144 tokens: 3.2 GB off the GPU.")),
    "each load says where the model went",
  );
});

test("when even the floor does not fit, the start fails saying what to change", async () => {
  const fake = await fakeOllama({ fits: () => false });
  await assert.rejects(
    prepareOllama(fake.ollama, MODEL, () => undefined, { parallel: 10, gpuMemoryGb: 48 }),
    (error: Error) => {
      assert.ok(error instanceof FitFailure);
      assert.equal(
        error.message,
        "`qwen3-coder:30b` does not fit the GPU with 10 parallel requests and a context of 64000 tokens, the least Codeman gives an agent: Ollama put 3.2 of its 43.6 GB off the GPU, which runs much slower. Give the profile fewer tasks (`tasks` or `max-tasks`) or set a smaller `num-parallel`, set `kv-cache-type: q8_0` in the `ollama` settings, or use a GPU with more memory.",
      );
      return true;
    },
  );
  fake.close();
  assert.deepEqual(fake.restarts, [64000], "the estimate is below the floor: one load");
});

/** What `nvidia-smi` says of a 48 GB GPU, and how many times the gateway asked. */
function readGpu(
  said = "nvidia-smi: NVIDIA RTX 6000 Ada Generation, driver 550.127.05, CUDA 12.4",
) {
  const reads: number[] = [];
  const read = async (): Promise<HostGpu> => {
    reads.push(1);
    return { totalBytes: 49140 * 2 ** 20, said };
  };
  return { read, reads };
}

test("a model with no byte on a GPU it fits fails the start as the host's fault, at once", async () => {
  // 18 GB of weights and 26.2 GB of cache: 44.2 GB, on a GPU of 51.5 GB.
  const fake = await fakeOllama({ fits: () => true, configured: 65536, offGpu: true });
  const gpu = readGpu();
  const logs: string[] = [];
  await assert.rejects(
    prepareOllama(fake.ollama, MODEL, (message) => logs.push(message), {
      configured: 65536,
      parallel: 4,
      gpuMemoryGb: 48,
      gpuOverhead: 2 ** 30,
      gpu: gpu.read,
    }),
    (error: unknown) => {
      assert.ok(error instanceof HostGpuUnusable);
      assert.equal(error.code, "host-gpu");
      assert.equal(
        error.message,
        "Ollama found no GPU it could use on this host and loaded `qwen3-coder:30b` (44.2 GB) in the host's memory instead, though the GPU has 51.5 GB (nvidia-smi: NVIDIA RTX 6000 Ada Generation, driver 550.127.05, CUDA 12.4): a fault of this host, not of the settings, so another attempt may land on a working host.",
      );
      return true;
    },
  );
  fake.close();
  assert.deepEqual(fake.restarts, [], "no other context is tried");
  assert.equal(gpu.reads.length, 1);
  assert.ok(logs.some((line) => line.endsWith("a context of 65536 tokens: 44.2 GB off the GPU.")));

  // Searching, without nvidia-smi: the provider's GB, of 10^9 bytes. A context too large for the
  // GPU is the fit's, and the search goes on; the first that fits fails as the host's.
  const search = await fakeOllama({ fits: () => true, offGpu: true });
  await assert.rejects(
    prepareOllama(search.ollama, MODEL, () => undefined, { parallel: 4, gpuMemoryGb: 48 }),
    (error: unknown) => {
      assert.ok(error instanceof HostGpuUnusable);
      assert.match(
        error.message,
        /\(45\.9 GB\) .* the GPU has 48\.0 GB \(nvidia-smi was not read\)/,
      );
      return true;
    },
  );
  search.close();
  assert.equal(search.restarts[0], 81920, "the estimate, 50.8 GB, is the fit's");
  assert.equal(search.restarts.at(-1), 69632, "the first below 48 GB, 45.9 GB, is the host's");
});

test("a model partly off the GPU, or wholly off a GPU it does not fit, keeps the fit's message", async () => {
  const partly = await fakeOllama({ fits: () => false, configured: 65536 });
  const gpu = readGpu();
  await assert.rejects(
    prepareOllama(partly.ollama, MODEL, () => undefined, {
      configured: 65536,
      parallel: 4,
      gpuMemoryGb: 48,
      gpu: gpu.read,
    }),
    (error: unknown) =>
      error instanceof FitFailure &&
      /Ollama put 3\.2 of its 44\.2 GB off the GPU/.test(error.message),
  );
  partly.close();
  assert.equal(gpu.reads.length, 0, "nvidia-smi is read only for a model wholly off the GPU");

  // An overhead that leaves the model no room: the settings', or the generators' beside it.
  const overhead = await fakeOllama({ fits: () => true, configured: 65536, offGpu: true });
  await assert.rejects(
    prepareOllama(overhead.ollama, MODEL, () => undefined, {
      configured: 65536,
      parallel: 4,
      gpuMemoryGb: 48,
      gpuOverhead: 10e9,
      gpu: gpu.read,
    }),
    (error: unknown) =>
      error instanceof FitFailure &&
      /Ollama put 44\.2 of its 44\.2 GB off the GPU/.test(error.message),
  );
  overhead.close();

  // nvidia-smi's total wins over the provider's: 40 GiB is less than the model.
  const smaller = await fakeOllama({ fits: () => true, configured: 65536, offGpu: true });
  await assert.rejects(
    prepareOllama(smaller.ollama, MODEL, () => undefined, {
      configured: 65536,
      parallel: 4,
      gpuMemoryGb: 96,
      gpu: async () => ({ totalBytes: 40 * 2 ** 30, said: "nvidia-smi: a 40 GiB GPU" }),
    }),
    FitFailure,
  );
  smaller.close();

  // The GPU's memory unknown: nothing says the host is at fault.
  const unknown = await fakeOllama({ fits: () => true, configured: 65536, offGpu: true });
  await assert.rejects(
    prepareOllama(unknown.ollama, MODEL, () => undefined, { configured: 65536, parallel: 4 }),
    FitFailure,
  );
  unknown.close();
});

test("a cached context is tried first when its model's digest matches", async () => {
  const cached = await fakeOllama({ fits: (context) => context <= 150_000 });
  const fit = await prepareOllama(cached.ollama, MODEL, () => undefined, {
    parallel: 4,
    gpuMemoryGb: 96,
    hint: { contextLength: 147456, digest: DIGEST },
  });
  cached.close();
  assert.deepEqual(cached.restarts, [147456]);
  assert.equal(fit.source, "cache");

  // Another digest: the model changed under its name, so the estimate comes first.
  const other = await fakeOllama({ fits: (context) => context <= 213_000 });
  const fresh = await prepareOllama(other.ollama, MODEL, () => undefined, {
    parallel: 4,
    gpuMemoryGb: 96,
    hint: { contextLength: 147456, digest: "other" },
  });
  other.close();
  assert.deepEqual(other.restarts, [212992]);
  assert.equal(fresh.source, "search");

  // A cached context that no longer fits is searched below.
  const smaller = await fakeOllama({ fits: (context) => context <= 100_000 });
  const searched = await prepareOllama(smaller.ollama, MODEL, () => undefined, {
    parallel: 4,
    hint: { contextLength: 147456, digest: DIGEST },
  });
  smaller.close();
  assert.equal(smaller.restarts[0], 147456);
  assert.equal(searched.contextLength, 98304);
  assert.equal(searched.source, "search");
});

test("a family Ollama serves one request at a time is fitted for one, with a warning", async () => {
  const show = { ...SHOW, details: { family: "qwen35" } };
  const fake = await fakeOllama({ fits: () => true, show });
  const logs: string[] = [];
  const fit = await prepareOllama(fake.ollama, MODEL, (message) => logs.push(message), {
    parallel: 4,
    gpuMemoryGb: 96,
  });
  fake.close();
  assert.equal(fit.parallel, 1);
  assert.equal(fit.requestedParallel, 4);
  assert.equal(fit.contextLength, 262144, "one request's cache fits the model's own");
  assert.ok(logs.some((line) => line.includes("serves the qwen35 family one request at a time")));
});

test("a pull that reports an error stops the pod's start", async () => {
  const server: Server = createServer((request, response) => {
    response.writeHead(200);
    response.end(
      request.url === "/api/pull" ? '{"error":"pull model manifest: file does not exist"}\n' : "{}",
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await assert.rejects(
    prepareOllama({ url, restart: async () => undefined }, "nope", () => undefined),
    /could not pull nope: pull model manifest/,
  );
  server.close();
});

test("reads a cached fit and the GPU's memory from the pod's environment, ignoring bad ones", () => {
  const env = {
    CODEMAN_MODEL: "qwen3-coder:30b",
    CODEMAN_ADMIN_SHA256: "a".repeat(64),
    CODEMAN_START_BY: "2026-10-03T12:25:00Z",
  };
  const settings = podSettings({
    ...env,
    CODEMAN_FIT: '{"contextLength":131072,"digest":"abc"}',
    CODEMAN_GPU_MEMORY_GB: "96",
  });
  assert.deepEqual(settings.fitHint, { contextLength: 131072, digest: "abc" });
  assert.equal(settings.gpuMemoryGb, 96);
  assert.equal(podSettings(env).fitHint, undefined);
  for (const bad of ["{", '{"contextLength":0,"digest":"abc"}', '{"contextLength":131072}']) {
    assert.equal(parseFitHint(bad), undefined, bad);
  }
  assert.equal(podSettings({ ...env, CODEMAN_GPU_MEMORY_GB: "x" }).gpuMemoryGb, undefined);
  assert.deepEqual(
    fitOptions(
      { OLLAMA_NUM_PARALLEL: "4", OLLAMA_KV_CACHE_TYPE: "q8_0", OLLAMA_GPU_OVERHEAD: "1000" },
      settings,
    ),
    {
      configured: undefined,
      parallel: 4,
      kvCacheType: "q8_0",
      gpuOverhead: 1000,
      gpuMemoryGb: 96,
      hint: { contextLength: 131072, digest: "abc" },
    },
  );
  assert.equal(fitOptions({}, settings).parallel, 1, "Ollama's default");
  // Beside generators, Ollama keeps their peaks free, and its fit counts them.
  const beside = ollamaBeside({ OLLAMA_NUM_PARALLEL: "4", OLLAMA_GPU_OVERHEAD: "1000" }, 2 ** 33);
  assert.deepEqual(beside, {
    OLLAMA_NUM_PARALLEL: "4",
    OLLAMA_GPU_OVERHEAD: String(2 ** 33 + 1000),
  });
  assert.equal(fitOptions(beside, settings).gpuOverhead, 2 ** 33 + 1000);
  assert.equal(ollamaBeside({}, 2 ** 33).OLLAMA_GPU_OVERHEAD, String(2 ** 33));
  assert.equal(fitOptions({ OLLAMA_CONTEXT_LENGTH: "65536" }, settings).configured, 65536);
});

test("a swap unloads Ollama's model with keep_alive 0, and loads it again kept", async () => {
  const calls: unknown[] = [];
  let loaded = true;
  let polls = 0;
  const fetchFn = (async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    if (path === "/api/generate") {
      const body = JSON.parse(String(init?.body)) as { keep_alive: number };
      calls.push(body);
      // Ollama unloads in the background: `/api/ps` lists the model a moment longer.
      if (body.keep_alive === -1) loaded = true;
      return new Response("{}");
    }
    if (path === "/api/ps") {
      polls++;
      if (polls === 2) loaded = false;
      const size = 100;
      return Response.json({
        models: loaded ? [{ name: "qwen3:8b", size, size_vram: calls.length > 1 ? 90 : size }] : [],
      });
    }
    return new Response("", { status: 404 });
  }) as typeof fetch;
  const log: string[] = [];
  const primary = ollamaPrimary(
    { url: "http://ollama", fetch: fetchFn, wait: async () => {} },
    "qwen3:8b",
    (line) => log.push(line),
  );
  await primary.unload();
  assert.deepEqual(calls, [{ model: "qwen3:8b", keep_alive: 0 }]);
  assert.equal(polls, 2);
  // Asked again in the same swap, for a larger generator, it asks Ollama nothing.
  await primary.unload({ model: "org/video", bytes: 1 });
  assert.equal(calls.length, 1);
  await primary.load();
  assert.deepEqual(calls.at(-1), { model: "qwen3:8b", keep_alive: -1 });
  // Loaded again partly off the GPU: it serves, slower, and the log says so.
  assert.match(log[0] ?? "", /not wholly on the GPU/);
});

test("a pod starts with an engine the gateway serves, or none with generators", () => {
  const served = ["ollama", "vllm"];
  assert.equal(engineRefusal("ollama", served, false), undefined);
  assert.equal(engineRefusal("vllm", served, true), undefined);
  assert.equal(engineRefusal("none", served, true), undefined);
  assert.equal(
    engineRefusal("none", served, false),
    "it serves generators only, and its environment names none",
  );
  assert.equal(
    engineRefusal("sglang", served, true),
    "it was created for the engine sglang, which the gateway does not serve",
  );
});

test("a pod of generators only serves once they do, with no primary to swap", async () => {
  const gateway = { ready: false, lastActivity: 0, failure: undefined as string | undefined };
  const supervisor: { primary: Primary | undefined } = { primary: undefined };
  const logged: string[] = [];
  let ready: () => void = () => undefined;
  const prepared = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const serving = serveGeneratorsOnly(prepared, gateway, supervisor as { primary: Primary }, {
    log: (message) => logged.push(message),
    terminate: async () => assert.fail("a pod whose generators serve is not terminated"),
    now: () => 42,
  });
  await new Promise((resolve) => setImmediate(resolve));
  // While its third stage runs, the gateway answers that it is not ready.
  assert.equal(gateway.ready, false);
  ready();
  await serving;
  assert.deepEqual(gateway, { ready: true, lastActivity: 42, failure: undefined });
  assert.equal(supervisor.primary, NO_PRIMARY);
  await NO_PRIMARY.unload();
  await NO_PRIMARY.load();
  assert.deepEqual(logged, ["Ready: the pod serves its generators only."]);
});

test("a pod of generators only reports their failure, then terminates", async () => {
  const gateway = { ready: false, lastActivity: 0, failure: undefined as string | undefined };
  const supervisor: { primary: Primary | undefined } = { primary: undefined };
  const waited: number[] = [];
  const reasons: string[] = [];
  await serveGeneratorsOnly(
    Promise.reject(new Error("a wheel's digest does not match the lock")),
    gateway,
    supervisor as { primary: Primary },
    {
      log: () => undefined,
      wait: async (ms) => {
        // The key jobs read why from the status during the grace.
        assert.equal(gateway.failure, "a wheel's digest does not match the lock");
        waited.push(ms);
      },
      terminate: async (reason) => reasons.push(reason),
    },
  );
  assert.equal(gateway.ready, false);
  assert.equal(supervisor.primary, undefined);
  assert.deepEqual(waited, [FAILURE_GRACE_MS]);
  assert.deepEqual(reasons, [
    "its generators could not be served: a wheel's digest does not match the lock",
  ]);
  // A host too old for the generators marks the failure (decision 20 of the plan for generators).
  const old: { ready: boolean; lastActivity: number; failure?: string; failureCode?: string } = {
    ready: false,
    lastActivity: 0,
  };
  await serveGeneratorsOnly(
    Promise.reject(cudaRefusal("12.8", "13.0", "the generators' torch")),
    old as GeneratorsOnlyGateway,
    undefined,
    { log: () => undefined, wait: async () => {}, terminate: async () => {} },
  );
  assert.equal(old.failureCode, "host-cuda");
  assert.match(old.failure ?? "", /CUDA 12\.8, older than the 13\.0/);
});
