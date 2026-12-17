import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { HOST_MEMORY_MARGIN_BYTES } from "../inference/generator-manifest.ts";
import { startBeside } from "./generators.ts";
import { driverCudaVersion, HostCudaTooOld, type MemoryRoom } from "./host.ts";
import { podSettings } from "./pod.ts";
import type { RootsEnvironment } from "./roots.ts";
import {
  autoFitModelContext,
  cacheCapacity,
  checkDriverCuda,
  nextContext,
  prepareVllm,
  probe,
  servedContext,
  VllmFitFailure,
  type VllmServer,
  vllmError,
  vllmKvCacheBytes,
  vllmPrimary,
  vllmServeArguments,
  vllmServeEnvironment,
} from "./vllm.ts";

const MODEL = "unsloth/Qwen3.8-27B-NVFP4";

/** The gateway's roots, as roots.ts points an engine at them. */
const ROOTS: RootsEnvironment = {
  SSL_CERT_FILE: "/tmp/codeman/roots/roots.pem",
  SSL_CERT_DIR: "/tmp/codeman/roots",
  REQUESTS_CA_BUNDLE: "/tmp/codeman/roots/roots.pem",
  CURL_CA_BUNDLE: "/tmp/codeman/roots/roots.pem",
};
const metrics = (tokens: number, concurrency: number) =>
  [
    "# HELP vllm:cache_config_info Information of the LLMEngine CacheConfig",
    "# TYPE vllm:cache_config_info gauge",
    `vllm:cache_config_info{block_size="16",cache_dtype="fp8",engine="0",gpu_memory_utilization="0.92",kv_cache_max_concurrency="${concurrency}",kv_cache_size_tokens="${tokens}",num_gpu_blocks="1000"} 1.0`,
    "vllm:num_requests_running 0.0",
  ].join("\n");

/**
 * A fake vLLM on a GPU whose K/V cache holds `available` tokens, each request taking its context
 * plus `fixed` tokens' worth of linear-attention state, for a model of `own` tokens. Like vLLM, it
 * refuses a context whose cache cannot hold one request, and auto-fits the largest that can.
 */
function fakeVllm(options: {
  available: number;
  fixed?: number;
  own?: number;
  toolCalls?: boolean;
}): VllmServer & { starts: (number | "auto")[]; probes: number; maxTokens: number[] } {
  const { available, fixed = 0, own = 262_144 } = options;
  let served: { context: number; concurrency: number } | undefined;
  let reason: string | undefined;
  let output: string[] = [];
  const server = {
    url: "http://127.0.0.1:8000",
    starts: [] as (number | "auto")[],
    probes: 0,
    maxTokens: [] as number[],
    start: async (context: number | "auto") => {
      server.starts.push(context);
      served = undefined;
      reason = undefined;
      output = ["INFO Starting vLLM."];
      const fits = (length: number) => available / (length + fixed) >= 1;
      let length: number;
      if (context === "auto") {
        length = Math.min(own, available - fixed);
        if (length <= 0) {
          reason =
            "ValueError: Cannot auto-fit max_model_len: not enough GPU memory available to serve even a single token";
          return;
        }
        output.push(
          length === own
            ? `INFO Auto-fit max_model_len: full model context length ${own} fits in available KV cache memory (9.5 GiB GPU)`
            : `INFO Auto-fit max_model_len: reduced from ${own} to ${length} to fit in available KV cache memory (9.5 GiB GPU)`,
        );
      } else if (!fits(context)) {
        reason = `ValueError: To serve at least one request with the model's max seq len (${context}), (8.50 GiB KV cache is needed, which is larger than the available KV cache memory (4.0 GiB). Based on the available memory, the estimated maximum model length is ${available - fixed}.`;
        return;
      } else length = context;
      served = { context: length, concurrency: available / (length + fixed) };
    },
    stopped: () => reason,
    output: () => output,
    wait: async () => {},
    fetch: (async (url: string, init?: RequestInit) => {
      const path = new URL(url).pathname;
      if (!served) throw new Error("connection refused");
      if (path === "/health") return new Response("", { status: 200 });
      if (path === "/v1/models") {
        return Response.json({ data: [{ id: MODEL, max_model_len: served.context }] });
      }
      if (path === "/metrics") {
        return new Response(metrics(served.concurrency * served.context, served.concurrency));
      }
      if (path === "/v1/chat/completions") {
        server.probes++;
        const body = JSON.parse(String(init?.body));
        assert.equal(body.tools[0].function.name, "ping");
        assert.equal(body.tool_choice, "auto");
        server.maxTokens.push(body.max_tokens);
        // Like vLLM, it refuses a prompt, here of about 300 tokens, and max_tokens beyond the context.
        if (body.max_tokens + 300 > served.context) {
          const message = `This model's maximum context length is ${served.context} tokens. However, you requested ${body.max_tokens + 300} tokens.`;
          return Response.json({ error: { message } }, { status: 400 });
        }
        const message =
          options.toolCalls === false
            ? { content: "<tool_call>ping</tool_call>", tool_calls: [] }
            : {
                tool_calls: [
                  { id: "1", type: "function", function: { name: "ping", arguments: "{}" } },
                ],
              };
        return Response.json({ choices: [{ message }] });
      }
      return new Response("", { status: 404 });
    }) as typeof fetch,
  };
  return server;
}

const options = { maxNumSeqs: 4, toolCallParser: "qwen3_xml" };

test("vLLM serves on the loopback, under the run's model, with tool calls and the context given", () => {
  assert.deepEqual(
    vllmServeArguments(
      MODEL,
      { "max-model-len": "65536", "max-num-seqs": "4", "tool-call-parser": "qwen3_xml" },
      "auto",
    ),
    [
      "serve",
      MODEL,
      "--host",
      "127.0.0.1",
      "--port",
      "8000",
      "--served-model-name",
      MODEL,
      "--enable-auto-tool-choice",
      "--max-num-seqs",
      "4",
      "--tool-call-parser",
      "qwen3_xml",
      "--max-model-len",
      "auto",
    ],
  );
  assert.throws(() => vllmServeArguments(MODEL, { host: "0.0.0.0" }, 4096), /cannot set `host`/);
  const env = vllmServeEnvironment(
    {
      PATH: "/bin",
      RUNPOD_API_KEY: "secret",
      CUDA_VISIBLE_DEVICES: "MIG-1b2c3d4e-0000-1111-2222-333344445555",
    },
    ROOTS,
  );
  assert.deepEqual(env, {
    PATH: "/bin",
    CUDA_VISIBLE_DEVICES: "0",
    VLLM_NO_USAGE_STATS: "1",
    DO_NOT_TRACK: "1",
    ...ROOTS,
  });
  assert.equal(
    vllmServeEnvironment({ CUDA_VISIBLE_DEVICES: "1" }, ROOTS).CUDA_VISIBLE_DEVICES,
    "1",
  );
});

test("vLLM's sleep mode, for a group's pod's swaps, enables its endpoints on the loopback", () => {
  assert.deepEqual(vllmServeArguments(MODEL, {}, 4096, true).slice(-1), ["--enable-sleep-mode"]);
  assert.equal(vllmServeArguments(MODEL, {}, 4096).includes("--enable-sleep-mode"), false);
  assert.equal(vllmServeEnvironment({}, ROOTS, true).VLLM_SERVER_DEV_MODE, "1");
  assert.equal(vllmServeEnvironment({}, ROOTS).VLLM_SERVER_DEV_MODE, undefined);
});

test("beside generators, vLLM's K/V cache is its budget less its weights and their peaks", () => {
  const GIB = 2 ** 30;
  // An RTX PRO 6000 as nvidia-smi reads it, 20 GiB of weights, and 30 GiB of peaks.
  const gpuTotalBytes = 97_887 * 2 ** 20;
  const facts = { gpuTotalBytes, utilization: 0.92, weightsBytes: 20 * GIB, peakBytes: 30 * GIB };
  assert.deepEqual(vllmKvCacheBytes(facts), {
    reserve: Math.ceil(gpuTotalBytes * 0.92) - 50 * GIB,
  });
  assert.deepEqual(vllmKvCacheBytes({ ...facts, utilization: 0.8 }), {
    reserve: Math.ceil(gpuTotalBytes * 0.8) - 50 * GIB,
  });
  assert.deepEqual(vllmServeArguments(MODEL, {}, "auto", false, 123_456).slice(-2), [
    "--kv-cache-memory-bytes",
    "123456",
  ]);
  assert.equal(vllmServeArguments(MODEL, {}, "auto").includes("--kv-cache-memory-bytes"), false);
  // When it cannot tell, or nothing is left, it says why: the pod then swaps.
  assert.deepEqual(vllmKvCacheBytes({ ...facts, gpuTotalBytes: undefined }), {
    refused: "the GPU's memory could not be read",
  });
  assert.deepEqual(vllmKvCacheBytes({ ...facts, weightsBytes: undefined }), {
    refused: "the size of vLLM's weights is unknown",
  });
  const none = vllmKvCacheBytes({ ...facts, peakBytes: 80 * GIB });
  assert.ok(
    "refused" in none &&
      none.refused.startsWith("vLLM's budget of 87.9 GiB (the GPU's 95.6 GiB × 0.92) less"),
    JSON.stringify(none),
  );
});

test("beside generators, a K/V cache below the floor makes the pod swap, on vLLM's whole budget", async () => {
  // 200,000 tokens beside the generators hold 4 requests of 50,000 tokens, below the floor.
  const servers: ReturnType<typeof fakeVllm>[] = [];
  const logs: string[] = [];
  const { served, swaps } = await startBeside({
    beside: { reserve: 1 },
    start: (reserve) => {
      const server = fakeVllm({ available: reserve === undefined ? 1_700_000 : 200_000 });
      servers.push(server);
      return prepareVllm(server, MODEL, () => {}, options);
    },
    fitFailure: (error) => error instanceof VllmFitFailure,
    log: (line) => logs.push(line),
  });
  assert.equal(swaps, true);
  assert.equal(servers.length, 2);
  assert.equal(servers[0]?.probes, 0);
  assert.equal(served.contextLength, 262_144);
  assert.match(
    logs[0] ?? "",
    /^Generators: the generators swap with the model instead of running beside it, since the model does not fit beside them: `unsloth\/Qwen3.8-27B-NVFP4` does not fit the GPU with 4 parallel requests and a context of 64000 tokens/,
  );
  // A cache that holds them: the services coexist, with the context it holds.
  const beside = await startBeside({
    beside: { reserve: 1 },
    start: () => prepareVllm(fakeVllm({ available: 400_000 }), MODEL, () => {}, options),
    fitFailure: (error) => error instanceof VllmFitFailure,
    log: () => {},
  });
  assert.equal(beside.swaps, false);
  assert.ok(beside.served.contextLength >= 64_000 && beside.served.concurrency >= 4);
});

test("reads vLLM's served context, its cache's capacity, its auto-fit and its errors", () => {
  assert.deepEqual(cacheCapacity(metrics(1_700_000, 6.48)), {
    cacheTokens: 1_700_000,
    concurrency: 6.48,
  });
  assert.equal(cacheCapacity("vllm:num_requests_running 0.0"), undefined);
  assert.equal(cacheCapacity('vllm:cache_config_info{kv_cache_size_tokens="None"} 1.0'), undefined);
  assert.equal(servedContext({ data: [{ id: MODEL, max_model_len: 131072 }] }, MODEL), 131072);
  assert.equal(servedContext({ data: [] }, MODEL), undefined);
  // vLLM 0.32.0's lines, then 0.31.0's, whose ends differ.
  assert.equal(
    autoFitModelContext([
      "INFO Auto-fit max_model_len: reduced from 262144 to 190000 to fit in available KV cache memory (61.2 GiB GPU)",
    ]),
    262144,
  );
  assert.equal(
    autoFitModelContext([
      "INFO Auto-fit max_model_len: full model context length 32768 fits in available KV cache memory (1.0 GiB CPU)",
    ]),
    32768,
  );
  assert.equal(
    autoFitModelContext([
      "INFO Auto-fit max_model_len: reduced from 262144 to 190000 to fit in available GPU memory (61.2 GiB available for KV cache)",
    ]),
    262144,
  );
  assert.equal(autoFitModelContext(["INFO nothing"]), undefined);
  assert.equal(
    vllmError(
      [
        "(EngineCore_DP0 pid=80) ERROR Traceback (most recent call last):",
        "(EngineCore_DP0 pid=80) ERROR ValueError: To serve at least one request with the model's max seq len (262144), (8.50 GiB KV cache is needed",
        "RuntimeError: Engine core initialization failed. See root cause above. Failed core proc(s): {}",
      ],
      "it exited with code 1",
    ),
    "ValueError: To serve at least one request with the model's max seq len (262144), (8.50 GiB KV cache is needed",
  );
  assert.equal(vllmError(["INFO bye"], "it exited with code 1"), "it exited with code 1");
});

test("a start whose cache holds the requests serves at once, after the probe", async () => {
  const server = fakeVllm({ available: 1_700_000 });
  const logs: string[] = [];
  const fit = await prepareVllm(server, MODEL, (line) => logs.push(line), options);
  assert.deepEqual(server.starts, ["auto"]);
  assert.equal(server.probes, 1);
  assert.equal(fit.contextLength, 262_144);
  assert.equal(fit.modelContextLength, 262_144);
  assert.equal(fit.loads, 1);
  assert.equal(fit.source, "search");
  assert.ok(fit.concurrency >= 4 && fit.parallel === 4 && fit.requestedParallel === 4);
  assert.equal(fit.toolCallParser, "qwen3_xml");
  assert.ok(logs.some((line) => line.includes("its K/V cache holds 6.48 requests of it")));
});

test("a cache that holds fewer requests restarts vLLM with a context that holds them", async () => {
  // A hybrid model: each request also takes a fixed state, so the first guess falls short.
  const server = fakeVllm({ available: 500_000, fixed: 20_000 });
  const fit = await prepareVllm(server, MODEL, () => {}, { ...options, maxNumSeqs: 3 });
  assert.equal(server.starts[0], "auto");
  assert.ok(server.starts.length <= 3, String(server.starts));
  assert.ok(fit.concurrency >= 3, String(fit.concurrency));
  assert.equal(fit.contextLength % 4096, 0);
  assert.equal(fit.contextLength, Math.floor((500_000 / 3 - 20_000) / 4096) * 4096);
  assert.equal(fit.source, "search");
  assert.equal(fit.loads, server.starts.length);
});

test("the next context comes from the cache's tokens, then from two measures", () => {
  const one = { contextLength: 262_144, cacheTokens: 480_000, concurrency: 480_000 / 262_144 };
  assert.equal(nextContext([one], 3), Math.floor(160_000 / 4096) * 4096);
  const two = { contextLength: 159_744, cacheTokens: 159_744 * 2.8, concurrency: 2.8 };
  assert.ok(nextContext([one, two], 3) < two.contextLength);
});

test("below the floor, the start fails saying what to change", async () => {
  const server = fakeVllm({ available: 200_000 });
  await assert.rejects(
    prepareVllm(server, MODEL, () => {}, { ...options, maxNumSeqs: 10 }),
    (error: unknown) =>
      error instanceof VllmFitFailure &&
      error.message.startsWith(
        "`unsloth/Qwen3.8-27B-NVFP4` does not fit the GPU with 10 parallel requests and a context of 64000 tokens, the least Codeman gives an agent:",
      ) &&
      error.message.includes("set a smaller `max-num-seqs`, set `kv-cache-dtype: fp8`"),
  );
  assert.equal(server.probes, 0);
  const tiny = fakeVllm({ available: 10_000, fixed: 20_000 });
  await assert.rejects(
    prepareVllm(tiny, MODEL, () => {}, options),
    /vLLM did not start `unsloth\/Qwen3.8-27B-NVFP4`: ValueError: Cannot auto-fit max_model_len/,
  );
});

test("an explicit context: vLLM's refusal is relayed, and one too small for the requests fails", async () => {
  const refused = fakeVllm({ available: 200_000 });
  await assert.rejects(
    prepareVllm(refused, MODEL, () => {}, { ...options, configured: 262_144 }),
    (error: unknown) =>
      error instanceof VllmFitFailure &&
      error.message.startsWith(
        "vLLM did not start `unsloth/Qwen3.8-27B-NVFP4` with a context of 262144 tokens: ValueError: To serve at least one request",
      ) &&
      error.message.endsWith("or use a GPU with more memory."),
  );
  assert.deepEqual(refused.starts, [262_144], "no fit around an explicit context");
  const few = fakeVllm({ available: 500_000 });
  await assert.rejects(
    prepareVllm(few, MODEL, () => {}, { ...options, configured: 262_144, maxNumSeqs: 3 }),
    /does not fit the GPU with 3 parallel requests and a context of 262144 tokens: vLLM's K\/V cache holds 1\.91 of them/,
  );
  const fits = fakeVllm({ available: 500_000 });
  const fit = await prepareVllm(fits, MODEL, () => {}, { ...options, configured: 65_536 });
  assert.equal(fit.source, "settings");
  assert.equal(fit.contextLength, 65_536);
});

test("the cached context is used when it holds the requests, and fitted again when not", async () => {
  const cached = fakeVllm({ available: 1_700_000 });
  const fit = await prepareVllm(cached, MODEL, () => {}, { ...options, hint: 131_072 });
  assert.deepEqual(cached.starts, [131_072]);
  assert.equal(fit.source, "cache");
  assert.equal(fit.modelContextLength, undefined);
  const refused = fakeVllm({ available: 200_000 });
  const again = await prepareVllm(refused, MODEL, () => {}, {
    ...options,
    maxNumSeqs: 2,
    hint: 262_144,
  });
  assert.deepEqual(refused.starts.slice(0, 2), [262_144, "auto"]);
  assert.equal(again.source, "search");
  const short = fakeVllm({ available: 500_000 });
  const smaller = await prepareVllm(short, MODEL, () => {}, { ...options, hint: 262_144 });
  assert.equal(short.starts[0], 262_144);
  assert.ok(smaller.concurrency >= 4 && smaller.source === "search");
});

test("a probe without a parsed tool call fails the start, naming the parser", async () => {
  const server = fakeVllm({ available: 1_700_000, toolCalls: false });
  await assert.rejects(
    prepareVllm(server, MODEL, () => {}, options),
    (error: unknown) =>
      error instanceof VllmFitFailure &&
      error.message ===
        "vLLM did not return a tool call with the parser `qwen3_xml`: it may not match `unsloth/Qwen3.8-27B-NVFP4` (it answered without a parsed tool call). Set the `tool-call-parser` that the model's card or vLLM's recipe gives in the `vllm` settings.",
  );
  assert.equal(server.probes, 2);
});

test("the probe fits a small explicit context, and a refusal says why", async () => {
  const small = fakeVllm({ available: 500_000 });
  const fit = await prepareVllm(small, MODEL, () => {}, { ...options, configured: 4096 });
  assert.equal(fit.contextLength, 4096);
  assert.deepEqual(small.maxTokens, [2048], "half the context, not 4096");
  const large = fakeVllm({ available: 1_700_000 });
  await prepareVllm(large, MODEL, () => {}, options);
  assert.deepEqual(large.maxTokens, [4096]);
  const tiny = fakeVllm({ available: 500_000 });
  await assert.rejects(
    prepareVllm(tiny, MODEL, () => {}, { ...options, configured: 512 }),
    /\(it answered 400: \{"error":\{"message":"This model's maximum context length is 512 tokens\./,
  );
});

test("the probe does not use fetch, which gives up on an answer that takes 5 minutes to start", async (t) => {
  const fetchSpy = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("The probe must not use fetch.");
  });
  const answers = [
    { status: 500, body: { error: { message: "Not yet." } } },
    {
      status: 200,
      body: { choices: [{ message: { tool_calls: [{ function: { name: "ping" } }] } }] },
    },
  ];
  const engine = createServer((request, response) => {
    request.resume();
    const answer = answers.shift();
    response.writeHead(answer?.status ?? 500, { "Content-Type": "application/json" });
    response.end(JSON.stringify(answer?.body ?? {}));
  });
  await new Promise<void>((listening) => engine.listen(0, "127.0.0.1", listening));
  t.after(() => engine.close());
  const { port } = engine.address() as AddressInfo;

  const lines: string[] = [];
  await probe(
    { url: `http://127.0.0.1:${port}` },
    MODEL,
    "hermes",
    (line) => lines.push(line),
    8192,
  );

  assert.equal(fetchSpy.mock.callCount(), 0);
  assert.deepEqual(lines, [
    'The probe of tool calls failed (try 1 of 2): it answered 500: {"error":{"message":"Not yet."}}.',
    "vLLM returned a tool call with the parser hermes.",
  ]);
});

test("a pod reads its engine, its vLLM settings and its cached context", () => {
  const base = {
    CODEMAN_MODEL: MODEL,
    CODEMAN_ADMIN_SHA256: "a".repeat(64),
    CODEMAN_START_BY: "2026-10-13T12:00:00Z",
  };
  const settings = podSettings({
    ...base,
    CODEMAN_ENGINE: "vllm",
    CODEMAN_VLLM: '{"max-num-seqs":"4","tool-call-parser":"qwen3_xml"}',
    CODEMAN_FIT: '{"contextLength":131072}',
  });
  assert.equal(settings.engine, "vllm");
  assert.deepEqual(settings.vllm, {
    ok: true,
    value: { "max-num-seqs": "4", "tool-call-parser": "qwen3_xml" },
  });
  assert.equal(settings.contextHint, 131072);
  assert.equal(settings.fitHint, undefined, "an Ollama hint needs a digest");
  const old = podSettings(base);
  assert.equal(old.engine, "ollama");
  assert.deepEqual(old.vllm, { ok: true, value: {} });
  assert.equal(
    podSettings({ ...base, CODEMAN_VLLM: '{"host":"0.0.0.0"}' }).vllm.ok,
    false,
    "an argument Codeman sets itself",
  );
});

test("vLLM starts only on a driver with the CUDA its image needs, or one that does not say", async () => {
  const header = (version: string) =>
    `| NVIDIA-SMI 580.65.06   Driver Version: 580.65.06   CUDA Version: ${version}     |`;
  assert.equal(driverCudaVersion(header("13.0")), "13.0");
  assert.equal(driverCudaVersion("No devices were found"), undefined);
  // WSL2's header, on Salad's hosts, names the user-mode driver's CUDA version.
  const wsl = (version: string) =>
    `| NVIDIA-SMI 620.73.04   KMD Version: 621.40   CUDA UMD Version: ${version}     |`;
  assert.equal(driverCudaVersion(wsl("13.5")), "13.5");
  const logs: string[] = [];
  const log = (message: string) => logs.push(message);
  await checkDriverCuda(async () => header("13.1"), log);
  await checkDriverCuda(async () => header("14.0"), log);
  // The refusal names both versions and blames the host, with its marker (decision 20).
  await assert.rejects(
    checkDriverCuda(async () => header("12.8"), log),
    (error: unknown) => {
      assert.ok(error instanceof HostCudaTooOld);
      assert.equal(error.code, "host-cuda");
      assert.match(
        error.message,
        /^The host's driver supports CUDA 12\.8, older than the 13\.0 that vLLM's image needs: a fault of this host, not of the settings, so another attempt may land on a host with a newer driver\.$/,
      );
      return true;
    },
  );
  await assert.rejects(
    checkDriverCuda(async () => header("12.10"), log),
    HostCudaTooOld,
  );
  await checkDriverCuda(async () => wsl("13.5"), log);
  await assert.rejects(
    checkDriverCuda(async () => wsl("12.8"), log),
    HostCudaTooOld,
  );
  await checkDriverCuda(async () => "No devices were found", log);
  await checkDriverCuda(async () => {
    throw new Error("spawn nvidia-smi ENOENT");
  }, log);
  // The gateway's line on the driver gives its versions: vLLM's check only says a failed read.
  assert.deepEqual(logs, [
    "Could not read the driver's CUDA version (spawn nvidia-smi ENOENT); starting vLLM anyway.",
  ]);
});

const GIB = 2 ** 30;

/**
 * A vLLM that the swaps drive: it answers `/sleep`, `/wake_up` and `/health` as `answers` says,
 * records every call, start and stop, and may exit while asleep.
 */
function swappable(options: { room?: MemoryRoom | undefined; weights?: number | undefined } = {}) {
  const calls: string[] = [];
  const logs: string[] = [];
  const answers: Record<string, number> = { "/sleep?level=1": 200, "/wake_up": 200 };
  let exited: string | undefined;
  const server: VllmServer = {
    url: "http://vllm",
    start: async (context) => {
      calls.push(`start ${context}`);
      exited = undefined;
    },
    stopped: () => exited,
    output: () => [],
    fetch: (async (input: string | URL | Request) => {
      const path = String(input).slice("http://vllm".length);
      calls.push(path);
      return new Response(null, { status: path === "/health" ? 200 : (answers[path] ?? 404) });
    }) as typeof fetch,
    wait: async () => {},
  };
  const room: MemoryRoom | undefined =
    "room" in options ? options.room : { bytes: 40 * GIB, available: 40 * GIB };
  const primary = vllmPrimary({
    server,
    contextLength: 32768,
    sleepMode: true,
    weightsBytes: "weights" in options ? options.weights : 10 * GIB,
    stop: async () => {
      calls.push("stop");
    },
    room: async () => room,
    log: (message) => logs.push(message),
  });
  return {
    primary,
    calls,
    logs,
    answers,
    exit: (reason: string) => {
      exited = reason;
    },
  };
}

const VIDEO = { model: "org/video", bytes: 25 * GIB };
const IMAGE = { model: "org/image", bytes: 5 * GIB };

test("vLLM sleeps when the host's memory holds its weights, the generator's files and the margin", async () => {
  const vllm = swappable();
  assert.deepEqual(await vllm.primary.unload(VIDEO), { way: "sleep" });
  assert.deepEqual(await vllm.primary.load(), { way: "sleep" });
  assert.deepEqual(vllm.calls, ["/sleep?level=1", "/wake_up", "/health"]);
  // 10 + 25 + 2 GiB fit the 40 the pod may use.
  assert.match(vllm.logs.join("\n"), /vLLM may sleep: .*take 37\.0 GiB, and the pod may use 40\.0/);
  assert.equal(HOST_MEMORY_MARGIN_BYTES, 2 * GIB);
});

test("vLLM stops instead of sleeping when the host's memory does not hold it, and says why", async () => {
  // 10 + 25 + 2 GiB do not fit the 36 the cgroup leaves, below MemAvailable's 60.
  const vllm = swappable({ room: { bytes: 36 * GIB, available: 60 * GIB, cgroup: 36 * GIB } });
  const unloaded = await vllm.primary.unload(VIDEO);
  assert.equal(unloaded?.way, "restart");
  assert.equal(
    unloaded?.reason,
    "vLLM's weights (10.0 GiB), org/video's files (25.0 GiB), a margin of 2.0 GiB take 37.0 GiB, and the pod may use 36.0 GiB more (MemAvailable 60.0 GiB, the cgroup's room 36.0 GiB)",
  );
  assert.match(
    vllm.logs.join("\n"),
    /Stopping vLLM .* instead of putting it to sleep: vLLM's weights/,
  );
  // Stopped, it starts again with its fitted context, rather than wake up.
  assert.equal(await vllm.primary.load(), undefined);
  assert.deepEqual(vllm.calls, ["stop", "start 32768", "/health"]);
});

test("vLLM restarts when its weights' size or the host's memory is unknown", async () => {
  const unknown = swappable({ weights: undefined });
  assert.equal(
    (await unknown.primary.unload(IMAGE))?.reason,
    "the size of vLLM's weights is unknown",
  );
  const unread = swappable({ room: undefined });
  assert.equal(
    (await unread.primary.unload(IMAGE))?.reason,
    "the host's free memory could not be read",
  );
  assert.deepEqual(unread.calls, ["stop"]);
});

test("a larger generator while vLLM sleeps checks the memory again, without its weights", async () => {
  // 10 + 5 + 2 GiB fit 20; asleep, 25 + 2 do not fit 20 more.
  const vllm = swappable({ room: { bytes: 20 * GIB, available: 20 * GIB } });
  assert.deepEqual(await vllm.primary.unload(IMAGE), { way: "sleep" });
  assert.equal(await vllm.primary.unload(IMAGE), undefined, "the same need asks nothing");
  const again = await vllm.primary.unload(VIDEO);
  assert.equal(again?.way, "restart");
  assert.match(
    again?.reason ?? "",
    /^org\/video's files \(25\.0 GiB\), a margin of 2\.0 GiB take 27\.0 GiB/,
  );
  assert.equal(await vllm.primary.unload(VIDEO), undefined, "stopped, it has nothing more to free");
  await vllm.primary.load();
  assert.deepEqual(vllm.calls, ["/sleep?level=1", "stop", "start 32768", "/health"]);
});

test("a vLLM that sleeps stops when asked, to free the host's memory, and no other one does", async () => {
  const vllm = swappable();
  assert.equal(await vllm.primary.stop?.("no room"), undefined, "it serves");
  await vllm.primary.unload(IMAGE);
  assert.deepEqual(await vllm.primary.stop?.("no room"), { way: "restart", reason: "no room" });
  assert.equal(await vllm.primary.stop?.("no room"), undefined, "it is stopped already");
  await vllm.primary.load();
  assert.deepEqual(vllm.calls, ["/sleep?level=1", "stop", "start 32768", "/health"]);
});

test("a failed sleep stops vLLM; a failed wake-up, or its exit while asleep, starts it again", async () => {
  const sleepless = swappable();
  sleepless.answers["/sleep?level=1"] = 500;
  assert.deepEqual(await sleepless.primary.unload(IMAGE), {
    way: "restart",
    reason: "its sleep failed: vLLM answered 500 to /sleep?level=1",
  });
  await sleepless.primary.load();
  assert.deepEqual(sleepless.calls, ["/sleep?level=1", "stop", "start 32768", "/health"]);

  const sleepy = swappable();
  sleepy.answers["/wake_up"] = 503;
  await sleepy.primary.unload(IMAGE);
  assert.deepEqual(await sleepy.primary.load(), {
    way: "restart",
    reason: "its wake-up failed: vLLM answered 503 to /wake_up",
  });
  assert.deepEqual(sleepy.calls, ["/sleep?level=1", "/wake_up", "stop", "start 32768", "/health"]);
  assert.match(
    sleepy.logs.at(-1) ?? "",
    /Starting vLLM again instead of waking it up: its wake-up failed/,
  );

  const gone = swappable();
  await gone.primary.unload(IMAGE);
  gone.exit("it exited with SIGKILL");
  assert.deepEqual(await gone.primary.load(), {
    way: "restart",
    reason: "it exited while asleep: it exited with SIGKILL",
  });
  assert.deepEqual(gone.calls, ["/sleep?level=1", "stop", "start 32768", "/health"]);
});

test("a vLLM started without sleep mode stops for every swap", async () => {
  const calls: string[] = [];
  const primary = vllmPrimary({
    server: {
      url: "http://vllm",
      start: async (context) => void calls.push(`start ${context}`),
      stopped: () => undefined,
      output: () => [],
      fetch: (async () => new Response(null, { status: 200 })) as unknown as typeof fetch,
      wait: async () => {},
    },
    contextLength: 8192,
    sleepMode: false,
    weightsBytes: GIB,
    stop: async () => void calls.push("stop"),
    room: async () => ({ bytes: 100 * GIB }),
    log: () => {},
  });
  assert.deepEqual(await primary.unload(IMAGE), { way: "restart" });
  await primary.load();
  assert.deepEqual(calls, ["stop", "start 8192"]);
});
