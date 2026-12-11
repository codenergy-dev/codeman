/**
 * Serving the pod's model with vLLM (plan for vLLM on pods): its arguments, its start, the context
 * it serves for the requests the pod takes at once, and a probe of its tool calls. vLLM refuses to
 * start rather than put the model or its cache off the GPU, and reports how many requests of its
 * context its cache holds (docs/web/vllm/). See docs/settings/vllm.md#memory.
 */
import { VLLM_MIN_CUDA, vllmArguments } from "../inference/vllm.ts";
import { CONTEXT_STEP, floorContext } from "./fit.ts";
import { forward } from "./gateway.ts";
import { cudaRefusal, type MemoryRoom } from "./host.ts";
import type { RootsEnvironment } from "./roots.ts";
import type { GeneratorNeed, Primary, SwapOutcome } from "./supervisor.ts";

/** The model's start failed for a reason its settings can fix; `message` says how. */
export class VllmFitFailure extends Error {}

/** vLLM stopped before it served, with the reason its output gives. */
export class VllmStopped extends Error {}

/** How the gateway served the model with vLLM, which `/admin/status` reports as `fit`. */
export interface VllmFitReport {
  engine: "vllm";
  /** One request's context, as vLLM serves it (`max_model_len`). */
  contextLength: number;
  /** The model's own context length, when vLLM's auto-fit said it; undefined otherwise. */
  modelContextLength: number | undefined;
  /** The requests at once asked (`max-num-seqs`), and those served, the same. */
  requestedParallel: number;
  parallel: number;
  /** How many requests of `contextLength` vLLM's K/V cache holds at once, and its tokens. */
  concurrency: number;
  cacheTokens: number;
  /** Where the context came from: the pod's settings, the cache of fits, or vLLM's measures. */
  source: "settings" | "cache" | "search";
  /** How many times the gateway started vLLM. */
  loads: number;
  /** The tool call parser the probe passed with. */
  toolCallParser: string;
}

/** vLLM's server as the pod runs it. */
export interface VllmServer {
  /** Its loopback URL, such as `http://127.0.0.1:8000`. */
  url: string;
  /** Starts it with a context, or `auto` for the largest that fits one request; stops it first. */
  start(maxModelLen: number | "auto"): Promise<void>;
  /** Why it stopped since its last start, from its output; undefined while it runs. */
  stopped(): string | undefined;
  /** What it wrote since its last start, its last lines at least. */
  output(): readonly string[];
  fetch?: typeof fetch;
  wait?: (ms: number) => Promise<void>;
  now?: () => number;
}

/** What the gateway serves the model with, from the pod's settings and environment. */
export interface VllmFitOptions {
  /** The `max-model-len` of the pod's settings. */
  configured?: number | undefined;
  /** `max-num-seqs`: how many requests the pod serves at once. */
  maxNumSeqs: number;
  /** A context that fitted the same settings before (`CODEMAN_FIT`). */
  hint?: number | undefined;
  toolCallParser: string;
}

/**
 * The arguments of `vllm serve` for the pod's model and settings: on the loopback, under the
 * run's model's name, with tool calls, and the context given, which replaces the settings' own.
 * `kvCacheBytes` sizes its K/V cache when its services coexist (`vllmKvCacheBytes`).
 */
export function vllmServeArguments(
  model: string,
  settings: Readonly<Record<string, string>>,
  maxModelLen: number | "auto",
  sleepMode = false,
  kvCacheBytes?: number,
): string[] {
  const { "max-model-len": _, ...rest } = settings;
  return [
    "serve",
    model,
    "--host",
    "127.0.0.1",
    "--port",
    "8000",
    "--served-model-name",
    model,
    "--enable-auto-tool-choice",
    ...vllmArguments(rest),
    "--max-model-len",
    String(maxModelLen),
    // Sleep mode, for a group's pod whose swaps put vLLM to sleep (`vllmSleeps`).
    ...(sleepMode ? ["--enable-sleep-mode"] : []),
    // `CacheConfig.kv_cache_memory_bytes`, as `EngineArgs` writes a field: kebab-case.
    ...(kvCacheBytes === undefined ? [] : ["--kv-cache-memory-bytes", String(kvCacheBytes)]),
  ];
}

/**
 * The K/V cache's bytes for vLLM beside the generators (decision 21 of the plan for generators,
 * step 26): its budget, the GPU's total memory × `gpu-memory-utilization`, less its weights and
 * the generators' peaks. `open-key`'s choice to coexist used the same arithmetic, with the
 * catalog's memory (`servicesFit`). Why it cannot, when a figure is unknown or nothing is left.
 *
 * vLLM 0.32.0 sizes its cache from that budget by default: the budget less what its profile
 * measured, weights included (`determine_available_memory`, docs/web/vllm/
 * vllm-v1-worker-gpu-worker-py-at-v0-32-0.md), so it fills the GPU. With
 * `kv_cache_memory_bytes`, the cache gets that size, and `gpu_memory_utilization` is ignored
 * (docs/web/vllm/vllm-config-cache-py-at-v0-32-0.md; the profile still runs). So vLLM then takes
 * its weights, its activations and CUDA context, and this cache, which leaves the GPU's rest,
 * the peaks and the budget's unused share, to the generators. Whether the cache holds the pod's
 * requests at the floor's context is vLLM's own measure, which `prepareVllm` reads.
 */
export function vllmKvCacheBytes(facts: {
  /** The GPU's total memory, from `nvidia-smi`; undefined when unread. */
  gpuTotalBytes: number | undefined;
  utilization: number;
  /** vLLM's weights (`VLLM_WEIGHTS_VARIABLE`); undefined when unknown. */
  weightsBytes: number | undefined;
  peakBytes: number;
}): { reserve: number } | { refused: string } {
  const { gpuTotalBytes, utilization, weightsBytes, peakBytes } = facts;
  if (gpuTotalBytes === undefined) return { refused: "the GPU's memory could not be read" };
  if (weightsBytes === undefined) return { refused: "the size of vLLM's weights is unknown" };
  const budget = Math.ceil(gpuTotalBytes * utilization);
  const bytes = budget - weightsBytes - peakBytes;
  if (bytes <= 0) {
    return {
      refused: `vLLM's budget of ${gib(budget)} GiB (the GPU's ${gib(gpuTotalBytes)} GiB × ${utilization}) less its weights' ${gib(weightsBytes)} GiB and the generators' peaks' ${gib(peakBytes)} GiB leaves its K/V cache nothing`,
    };
  }
  return { reserve: Math.floor(bytes) };
}

/** A MIG partition's UUID, as `CUDA_VISIBLE_DEVICES` may hold it. */
const MIG_UUID = /^MIG-/;

/**
 * The environment of `vllm serve`: the gateway's, without the pod's Runpod key, never reporting
 * usage, with the gateway's roots for the TLS of its downloads (roots.ts), and with the GPU by
 * index when it is a MIG partition's UUID, on which vLLM 0.31.0 fails to start
 * (docs/plans/2026-10-13-vllm-on-pods.md, MIG); 0.32.0's release notes name no fix.
 */
export function vllmServeEnvironment(
  base: Readonly<Record<string, string | undefined>>,
  roots: RootsEnvironment,
  sleepMode = false,
): Record<string, string | undefined> {
  const { RUNPOD_API_KEY: _, ...rest } = base;
  return {
    ...rest,
    // Sleep mode's `/sleep` and `/wake_up` are development endpoints. vLLM listens on the
    // loopback, and the gateway forwards only `/v1/` routes, so none of them leaves the pod.
    ...(sleepMode ? { VLLM_SERVER_DEV_MODE: "1" } : {}),
    VLLM_NO_USAGE_STATS: "1",
    DO_NOT_TRACK: "1",
    ...roots,
    ...(MIG_UUID.test(base.CUDA_VISIBLE_DEVICES ?? "") ? { CUDA_VISIBLE_DEVICES: "0" } : {}),
  };
}

/** What vLLM's cache holds, from the labels of `vllm:cache_config_info` on `/metrics`. */
export function cacheCapacity(
  metrics: string,
): { cacheTokens: number; concurrency: number } | undefined {
  const line = metrics.split("\n").find((one) => one.startsWith("vllm:cache_config_info{"));
  if (!line) return undefined;
  const labels = new Map(
    [...line.matchAll(/([A-Za-z_][A-Za-z0-9_]*)="((?:[^"\\]|\\.)*)"/g)].map((match) => [
      match[1],
      match[2],
    ]),
  );
  const cacheTokens = Number(labels.get("kv_cache_size_tokens"));
  const concurrency = Number(labels.get("kv_cache_max_concurrency"));
  return Number.isFinite(cacheTokens) && cacheTokens > 0 && Number.isFinite(concurrency)
    ? { cacheTokens, concurrency }
    : undefined;
}

/** The context vLLM serves the model with, from `GET /v1/models`'s `max_model_len`. */
export function servedContext(models: unknown, model: string): number | undefined {
  const data = (models as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) return undefined;
  const entries = data as { id?: unknown; max_model_len?: unknown }[];
  const entry = entries.find((one) => one.id === model) ?? entries[0];
  const length = entry?.max_model_len;
  return typeof length === "number" && Number.isSafeInteger(length) && length > 0
    ? length
    : undefined;
}

/**
 * The model's own context, from vLLM's auto-fit lines: "full model context length N fits", or
 * "reduced from N to M", whose ends changed in vLLM 0.32.0
 * (docs/web/vllm/vllm-v1-core-kv-cache-utils-py-at-v0-32-0.md).
 */
export function autoFitModelContext(lines: readonly string[]): number | undefined {
  for (const line of [...lines].reverse()) {
    const match =
      /Auto-fit max_model_len: full model context length (\d+) fits/.exec(line) ??
      /Auto-fit max_model_len: reduced from (\d+) to \d+/.exec(line);
    if (match) return Number(match[1]);
  }
  return undefined;
}

/**
 * Why vLLM stopped, from its last lines: its last error, else its exit. The engine's process
 * reports the cause, and the server's then a generic failure that points to it, which is skipped.
 */
export function vllmError(lines: readonly string[], exit: string): string {
  const errors = lines
    .filter((line) => /\b[A-Za-z]*(Error|Exception):/.test(line))
    .map((line) => line.replace(/^.*?\b([A-Za-z]*(Error|Exception):)/, "$1").trim());
  const text =
    errors.findLast((error) => !/root cause above|initialization failed/i.test(error)) ??
    errors.at(-1);
  return text ? (text.length > 600 ? `${text.slice(0, 599)}…` : text) : exit;
}

/** The CUDA version the GPU's driver supports, from `nvidia-smi`'s header: `CUDA Version: 13.0`. */
export function driverCudaVersion(output: string): string | undefined {
  return /CUDA Version:\s*(\d+\.\d+)/.exec(output)?.[1];
}

/**
 * Fails vLLM's start when the host's driver supports a CUDA older than vLLM's image needs: some
 * providers cannot choose a host by its CUDA version (decision 3 of the plan for Salad pods). The
 * error is a `HostCudaTooOld`, which names both versions and blames the host (decision 20 of the
 * plan for generators). A version that cannot be read does not stop the start.
 */
export async function checkDriverCuda(
  read: () => Promise<string>,
  log: (message: string) => void,
): Promise<void> {
  const output = await read().catch((error: unknown) => {
    log(
      `Could not read the driver's CUDA version (${error instanceof Error ? error.message : error}); starting vLLM anyway.`,
    );
    return undefined;
  });
  if (output === undefined) return;
  const version = driverCudaVersion(output);
  if (!version) {
    log("The driver reported no CUDA version; starting vLLM anyway.");
    return;
  }
  const refusal = cudaRefusal(version, VLLM_MIN_CUDA, "vLLM's image");
  if (refusal) throw refusal;
  log(`The host's driver supports CUDA ${version}.`);
}

/**
 * Restarts after vLLM's first measure, each with a smaller context: the first from the cache's
 * tokens, the second from the two measures.
 */
const MAX_RESTARTS = 2;

/** What one start of vLLM served. */
interface Measure {
  contextLength: number;
  cacheTokens: number;
  concurrency: number;
}

/**
 * The next context to try, a multiple of 4096 below the last one, whose cache should hold `n`
 * requests. From one measure, the cache's tokens divided among them; from two, the line through
 * the two measures of the cache's share per request, which a hybrid model's fixed state per
 * request bends.
 */
export function nextContext(measures: readonly Measure[], n: number): number {
  const last = measures.at(-1) as Measure;
  const step = (tokens: number) => Math.floor(tokens / CONTEXT_STEP) * CONTEXT_STEP;
  let target = step(last.cacheTokens / n);
  const before = measures.at(-2);
  if (before && before.contextLength !== last.contextLength) {
    // The share of the cache one request takes, 1 / concurrency, grows linearly with its length.
    const slope =
      (1 / last.concurrency - 1 / before.concurrency) / (last.contextLength - before.contextLength);
    const base = 1 / last.concurrency - slope * last.contextLength;
    if (slope > 0) target = step((1 / n - base) / slope);
  }
  return Math.min(target, last.contextLength - CONTEXT_STEP);
}

/** "4 parallel requests", "1 parallel request". */
function requests(n: number): string {
  return `${n} parallel request${n === 1 ? "" : "s"}`;
}

/** What vLLM's cache holds, for the messages. */
function holds(measure: Measure): string {
  return `vLLM's K/V cache holds ${measure.concurrency.toFixed(2)} of them (${Math.round(measure.cacheTokens)} tokens)`;
}

/** Why the pod does not serve an explicit `max-model-len` for its requests. */
export function vllmExplicitMessage(model: string, n: number, measure: Measure): string {
  return `\`${model}\` does not fit the GPU with ${requests(n)} and a context of ${measure.contextLength} tokens: ${holds(measure)}. Lower \`max-model-len\` or \`max-num-seqs\` in the \`vllm\` settings, set \`kv-cache-dtype: fp8\` or \`language-model-only: true\`, or use a GPU with more memory.`;
}

/** Why the pod does not serve even the floor. */
export function vllmFloorMessage(
  model: string,
  n: number,
  floor: number,
  measure: Measure,
): string {
  return `\`${model}\` does not fit the GPU with ${requests(n)} and a context of ${floor} tokens, the least Codeman gives an agent: with a context of ${measure.contextLength} tokens, ${holds(measure)}. Give the profile fewer tasks (\`tasks\` or \`max-tasks\`) or set a smaller \`max-num-seqs\`, set \`kv-cache-dtype: fp8\` or \`language-model-only: true\` in the \`vllm\` settings, or use a GPU with more memory.`;
}

/** Why the pod found no context for its requests in the starts it allows itself. */
export function vllmUnfitMessage(
  model: string,
  n: number,
  loads: number,
  measure: Measure,
): string {
  return `vLLM found no context of \`${model}\` for ${requests(n)} in ${loads} starts: with a context of ${measure.contextLength} tokens, ${holds(measure)}. Set \`max-model-len\` in the \`vllm\` settings, give the profile fewer tasks, or use a GPU with more memory.`;
}

/** Why vLLM did not start with a context. */
export function vllmStartMessage(
  model: string,
  context: number | "auto",
  reason: string,
  explicit: boolean,
): string {
  const with_ = context === "auto" ? "" : ` with a context of ${context} tokens`;
  const fix = explicit
    ? " Lower `max-model-len` in the `vllm` settings, set `kv-cache-dtype: fp8` or `language-model-only: true`, or use a GPU with more memory."
    : "";
  return `vLLM did not start \`${model}\`${with_}: ${reason}${fix}`;
}

/** Why the probe failed: the parser does not match the model's tool calls. */
export function vllmProbeMessage(model: string, parser: string, detail: string): string {
  return `vLLM did not return a tool call with the parser \`${parser}\`: it may not match \`${model}\` (${detail}). Set the \`tool-call-parser\` that the model's card or vLLM's recipe gives in the \`vllm\` settings.`;
}

/**
 * Starts vLLM and serves the model with a context whose cache holds `maxNumSeqs` requests at once
 * (decision 4 of the plan for vLLM on pods): the configured one, which must; else the cached one
 * when it does; else vLLM's auto-fit, then, when its cache holds fewer, at most two restarts with
 * smaller contexts, down to the floor. Then probes a tool call (decision 5). Throws
 * `VllmFitFailure` when the settings must change.
 */
export async function prepareVllm(
  server: VllmServer,
  model: string,
  log: (message: string) => void,
  options: VllmFitOptions,
): Promise<VllmFitReport> {
  const fetchFn = server.fetch ?? fetch;
  const now = server.now ?? Date.now;
  const n = options.maxNumSeqs;
  let loads = 0;

  const get = async (path: string): Promise<Response> => {
    const response = await fetchFn(`${server.url}${path}`);
    if (!response.ok) throw new Error(`vLLM ${path} answered ${response.status}.`);
    return response;
  };
  /** Starts vLLM with a context and waits until it serves; throws `VllmStopped` if it stops. */
  const launch = async (context: number | "auto"): Promise<Measure> => {
    loads++;
    const started = now();
    log(
      context === "auto"
        ? `Starting vLLM for ${model}, with the largest context that fits the GPU for one request.`
        : `Starting vLLM for ${model}, with a context of ${context} tokens.`,
    );
    await server.start(context);
    await untilVllmServes(server);
    const contextLength = servedContext(await (await get("/v1/models")).json(), model);
    const capacity = cacheCapacity(await (await get("/metrics")).text());
    if (contextLength === undefined || capacity === undefined) {
      throw new Error("vLLM did not report its context and its cache's capacity.");
    }
    const measure = { contextLength, ...capacity };
    log(
      `vLLM serves ${model} after ${((now() - started) / 1000).toFixed(0)} s, with a context of ${contextLength} tokens: its K/V cache holds ${capacity.concurrency.toFixed(2)} requests of it (${Math.round(capacity.cacheTokens)} tokens).`,
    );
    return measure;
  };
  const failed = (error: unknown, context: number | "auto", explicit: boolean): never => {
    if (error instanceof VllmStopped) {
      throw new VllmFitFailure(vllmStartMessage(model, context, error.message, explicit));
    }
    throw error;
  };

  let measure: Measure | undefined;
  let source: VllmFitReport["source"];
  let modelContext: number | undefined;
  if (options.configured) {
    const context = options.configured;
    measure = await launch(context).catch((error) => failed(error, context, true));
    if (measure.concurrency < n) throw new VllmFitFailure(vllmExplicitMessage(model, n, measure));
    source = "settings";
  } else {
    const measures: Measure[] = [];
    if (options.hint) {
      const hint = options.hint;
      log(`Trying the context that fitted these settings before: ${hint} tokens.`);
      try {
        measures.push(await launch(hint));
      } catch (error) {
        if (!(error instanceof VllmStopped)) throw error;
        log(`vLLM did not start with the cached context (${error.message}); fitting again.`);
      }
    }
    if (measures.length === 0) {
      measures.push(await launch("auto").catch((error) => failed(error, "auto", false)));
      modelContext = autoFitModelContext(server.output());
    }
    measure = measures.at(-1) as Measure;
    source = options.hint && measures.length === 1 && loads === 1 ? "cache" : "search";
    const floor = floorContext(modelContext);
    for (let restarts = 0; measure.concurrency < n; restarts++) {
      const target = nextContext(measures, n);
      if (target < floor) throw new VllmFitFailure(vllmFloorMessage(model, n, floor, measure));
      if (restarts === MAX_RESTARTS) {
        throw new VllmFitFailure(vllmUnfitMessage(model, n, loads, measure));
      }
      log(
        `vLLM's cache holds ${measure.concurrency.toFixed(2)} requests of ${measure.contextLength} tokens, fewer than ${n}: restarting it with ${target}.`,
      );
      measure = await launch(target).catch((error) => failed(error, target, false));
      measures.push(measure);
      source = "search";
    }
    if (measure.contextLength < floor) {
      throw new VllmFitFailure(vllmFloorMessage(model, n, floor, measure));
    }
  }
  await probe(server, model, options.toolCallParser, log, measure.contextLength);
  return {
    engine: "vllm",
    contextLength: measure.contextLength,
    modelContextLength: modelContext,
    requestedParallel: n,
    parallel: n,
    concurrency: measure.concurrency,
    cacheTokens: measure.cacheTokens,
    source,
    loads,
    toolCallParser: options.toolCallParser,
  };
}

/** Waits until vLLM's `/health` answers; throws `VllmStopped` when it stops first. */
export async function untilVllmServes(server: VllmServer): Promise<void> {
  const fetchFn = server.fetch ?? fetch;
  const wait = server.wait ?? ((ms) => new Promise<void>((done) => setTimeout(done, ms)));
  for (;;) {
    const reason = server.stopped();
    if (reason !== undefined) throw new VllmStopped(reason);
    const healthy = await fetchFn(`${server.url}/health`)
      .then((response) => response.ok)
      .catch(() => false);
    if (healthy) return;
    await wait(2_000);
  }
}

/** Tries of the probe before it fails the start. */
const PROBE_TRIES = 2;

/**
 * How long a try waits for vLLM's answer. The probe is the engine's first request, the slowest it
 * serves: on the e2e suite's CPU, 176 to 233 s on vLLM 0.31.0 and about 6 minutes on 0.32.0. A try
 * that ends before it does counts as a failed try, though the engine still works on the answer.
 */
const PROBE_TRY_MS = 10 * 60_000;

/** The probe's request, whose answer is read whole. */
type ProbePost = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body: string;
    signal: AbortSignal;
  },
) => Promise<Response>;

/**
 * Posts with `node:http`: `fetch` gives up on an answer whose headers take 5 minutes, whatever the
 * request's signal says, and vLLM sends a whole answer's headers with its end.
 */
const postPatiently: ProbePost = async (url, init) => {
  const answer = await forward(url, init);
  const chunks: Buffer[] = [];
  for await (const chunk of answer as AsyncIterable<Buffer>) chunks.push(chunk);
  return new Response(Buffer.concat(chunks), { status: answer.statusCode ?? 502 });
};

/** The most tokens the probe lets the model write: room for a reasoning model to think first. */
const PROBE_MAX_TOKENS = 4096;

/**
 * The probe's `max_tokens` for the context vLLM serves: 4096, or half the context when that is
 * less. vLLM 0.31.0 refused a request whose prompt and `max_tokens` exceed its context, so a fixed
 * 4096 failed the start of a pod whose `max-model-len` was below about 4,300 tokens, blaming the
 * parser (E1 of the investigation of multi-service pods). vLLM 0.32.0 takes `max_tokens` as an
 * upper bound only (docs/web/vllm/v0-32-0.md); the cap stays, and costs nothing.
 */
export function probeMaxTokens(contextLength: number): number {
  return Math.max(1, Math.min(PROBE_MAX_TOKENS, Math.floor(contextLength / 2)));
}

/**
 * Asks vLLM for a call of a `ping` tool, as an agent's request would offer one; fails the start
 * when no try returns a parsed tool call, which a parser that does not match the model gives.
 */
export async function probe(
  server: Pick<VllmServer, "url" | "fetch">,
  model: string,
  parser: string,
  log: (message: string) => void,
  contextLength: number,
): Promise<void> {
  const post: ProbePost = server.fetch ?? postPatiently;
  let detail = "no answer";
  for (let attempt = 1; attempt <= PROBE_TRIES; attempt++) {
    try {
      const response = await post(`${server.url}/v1/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          messages: [{ role: "user", content: "Call the ping tool now, with no arguments." }],
          tools: [
            {
              type: "function",
              function: {
                name: "ping",
                description: "Checks that tools work. Takes no arguments.",
                parameters: { type: "object", properties: {} },
              },
            },
          ],
          tool_choice: "auto",
          max_tokens: probeMaxTokens(contextLength),
          temperature: 0,
        }),
        signal: AbortSignal.timeout(PROBE_TRY_MS),
      });
      const text = await response.text();
      const body = (() => {
        try {
          return JSON.parse(text);
        } catch {
          return {};
        }
      })() as {
        choices?: { message?: { tool_calls?: { function?: { name?: unknown } }[] | null } }[];
      };
      const calls = body.choices?.[0]?.message?.tool_calls ?? [];
      if (response.ok && calls.some((call) => call.function?.name === "ping")) {
        log(`vLLM returned a tool call with the parser ${parser}.`);
        return;
      }
      // A refusal says why, which may not be the parser.
      detail = response.ok
        ? "it answered without a parsed tool call"
        : `it answered ${response.status}${text.trim() ? `: ${text.trim().slice(0, 300)}` : ""}`;
    } catch (error) {
      detail = error instanceof Error ? error.message : String(error);
    }
    log(`The probe of tool calls failed (try ${attempt} of ${PROBE_TRIES}): ${detail}.`);
  }
  throw new VllmFitFailure(vllmProbeMessage(model, parser, detail));
}

/** Calls one of vLLM's sleep mode routes on the loopback; throws unless it answers 2xx. */
export async function vllmControl(server: Pick<VllmServer, "url" | "fetch">, path: string) {
  const response = await (server.fetch ?? fetch)(`${server.url}${path}`, {
    method: "POST",
    signal: AbortSignal.timeout(10 * 60_000),
  });
  await response.body?.cancel();
  if (!response.ok) throw new Error(`vLLM answered ${response.status} to ${path}`);
}

/**
 * Room kept in the host's memory beyond vLLM's weights and the generator's files before vLLM
 * sleeps: for the generator server's Python, torch and its buffers, which the files do not count.
 */
export const SLEEP_MARGIN_BYTES = 2 * 2 ** 30;

export interface VllmPrimaryOptions {
  server: VllmServer;
  /** The context vLLM was fitted with, which a restart serves again without a new fit. */
  contextLength: number;
  /** Whether vLLM started with sleep mode; without it, every swap stops it. */
  sleepMode: boolean;
  /** The bytes of its weights (`VLLM_WEIGHTS_VARIABLE`); undefined when unknown. */
  weightsBytes: number | undefined;
  /** Stops vLLM's processes, asleep or not. */
  stop: () => Promise<void>;
  /** What the pod may still take of the host's memory (`memoryRoom` in host.ts). */
  room: () => Promise<MemoryRoom | undefined>;
  log: (message: string) => void;
}

function gib(bytes: number): string {
  return (bytes / 2 ** 30).toFixed(1);
}

/**
 * vLLM as the supervisor swaps it (step 19 of the plan for generators). With sleep mode, each
 * unload sleeps at level 1, its weights kept in the host's memory, when that memory holds them
 * beside the generator's files and `SLEEP_MARGIN_BYTES`; otherwise it stops vLLM, and says why.
 * A failed sleep stops it too; a failed wake-up, or vLLM's exit while asleep, starts it again
 * with its fitted context. Each swap's outcome names its way, and the reason of a restart.
 */
export function vllmPrimary(options: VllmPrimaryOptions): Primary {
  const { server, log } = options;
  let state: "serving" | "asleep" | "stopped" = "serving";
  /** The generator's bytes a sleep was admitted for, which a larger one checks again. */
  let admitted = 0;

  /** Why vLLM may not sleep, or keep sleeping, beside `next`; undefined when it may. */
  const sleepRefusal = async (next: GeneratorNeed | undefined): Promise<string | undefined> => {
    const weights = options.weightsBytes;
    if (weights === undefined) return "the size of vLLM's weights is unknown";
    const room = await options.room().catch(() => undefined);
    if (!room) return "the host's free memory could not be read";
    const files = next?.bytes ?? 0;
    // Asleep, its weights are in the host's memory already, so the room counts them.
    const need = (state === "asleep" ? 0 : weights) + files + SLEEP_MARGIN_BYTES;
    const parts = [
      ...(state === "asleep" ? [] : [`vLLM's weights (${gib(weights)} GiB)`]),
      `${next ? `${next.model}'s files` : "the generator's files"} (${gib(files)} GiB)`,
      `a margin of ${gib(SLEEP_MARGIN_BYTES)} GiB`,
    ];
    const bounds = [
      ...(room.available === undefined ? [] : [`MemAvailable ${gib(room.available)} GiB`]),
      ...(room.cgroup === undefined ? [] : [`the cgroup's room ${gib(room.cgroup)} GiB`]),
    ];
    const sum = `${parts.join(", ")} take ${gib(need)} GiB, and the pod may use ${gib(room.bytes)} GiB more (${bounds.join(", ")})`;
    if (need > room.bytes) return sum;
    log(`vLLM may sleep: ${sum}.`);
    return undefined;
  };
  const stopFor = async (reason: string): Promise<SwapOutcome> => {
    log(`Stopping vLLM for the generators instead of putting it to sleep: ${reason}.`);
    state = "stopped";
    await options.stop();
    return { way: "restart", reason };
  };
  const restartFor = async (reason: string): Promise<SwapOutcome> => {
    log(`Starting vLLM again instead of waking it up: ${reason}.`);
    state = "stopped";
    await options.stop();
    await server.start(options.contextLength);
    await untilVllmServes(server);
    state = "serving";
    return { way: "restart", reason };
  };
  return {
    // Called again before a job of a larger generator while vLLM is out: it then checks again.
    unload: async (next) => {
      if (state === "stopped") return undefined;
      if (!options.sleepMode) {
        state = "stopped";
        await options.stop();
        return { way: "restart" };
      }
      if (state === "asleep" && (next?.bytes ?? 0) <= admitted) return undefined;
      const refusal = await sleepRefusal(next);
      if (refusal) return stopFor(refusal);
      admitted = next?.bytes ?? 0;
      if (state === "asleep") return undefined;
      try {
        await vllmControl(server, "/sleep?level=1");
      } catch (error) {
        return stopFor(`its sleep failed: ${error instanceof Error ? error.message : error}`);
      }
      state = "asleep";
      return { way: "sleep" };
    },
    load: async () => {
      if (state === "serving") return undefined;
      if (state === "stopped") {
        await server.start(options.contextLength);
        await untilVllmServes(server);
        state = "serving";
        return undefined;
      }
      const exited = server.stopped();
      if (exited !== undefined) return restartFor(`it exited while asleep: ${exited}`);
      try {
        await vllmControl(server, "/wake_up");
        await untilVllmServes(server);
      } catch (error) {
        return restartFor(`its wake-up failed: ${error instanceof Error ? error.message : error}`);
      }
      state = "serving";
      return { way: "sleep" };
    },
  };
}
