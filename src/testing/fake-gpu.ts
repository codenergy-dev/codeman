import { createHash } from "node:crypto";
import type { Server } from "node:http";
import { Gateway } from "../gateway/gateway.ts";
import { type FitReport, parseContextHint, parseFitHint } from "../gateway/pod.ts";
import type { VllmFitReport } from "../gateway/vllm.ts";
import { type InferenceEngine, openAiUsage } from "../inference/engine.ts";
import type {
  CudaVersion,
  Endpoint,
  GpuProvider,
  Pod,
  PodHost,
  PodPhaseWords,
  PodSpec,
  PodStatus,
  ServerlessHost,
} from "../inference/gpu.ts";
import { PodUnavailable } from "../inference/gpu.ts";
import { parseOllamaVariables } from "../inference/ollama.ts";
import { parseVllmSettings } from "../inference/vllm.ts";

/** A GPU cloud for tests: pods and endpoints in memory, and the calls made to it. */
export class FakeGpu implements GpuProvider {
  readonly name = "fake";
  readonly pods: PodHost;
  readonly serverless: ServerlessHost;
  /** Pods by ID; terminated ones are removed, as the provider forgets them. */
  readonly live = new Map<string, Pod>();
  readonly created: PodSpec[] = [];
  readonly terminated: string[] = [];
  /** USD per second, by GPU type; types not listed are not offered. */
  readonly prices: Record<string, number>;
  /** The same on community hosts; none is offered there unless listed. */
  readonly communityPrices: Record<string, number> = {};
  /** USD per second at a priority, by priority and GPU type, as Salad lists them; else `prices`. */
  readonly priorityPrices: Record<string, Record<string, number>> = {};
  /** GB of memory, by GPU type; types not listed do not say. */
  readonly memories: Record<string, number> = { "GPU-A": 48 };
  /** The CUDA versions hosts offer, by GPU type; types not listed offer 13.0, with room. */
  readonly cuda: Record<string, CudaVersion[]> = {};
  /** The CUDA version hosts report for the pods they run. */
  cudaVersion = "13.0";
  /** The most memory a host of each GPU type has, in GB; types not listed have any. */
  readonly hostMemories: Record<string, number> = {};
  /** What each pod was billed, by ID, terminated pods included. */
  readonly billed: Record<string, number> = {};
  readonly endpoints = new Map<string, Endpoint>();
  endpointPrice = 0.0003;
  /** What the account was billed each hour, by the hour's start. */
  readonly hours = new Map<number, number>();
  /** The status a pod has after `create`, and how many `get`s it takes to run. */
  startAfter = 0;
  /** Whether the cloud has no room: `create` throws a `PodUnavailable`. */
  full = false;
  /** Whether new pods get no machine, as on Salad: they stay starting, not allocated. */
  unallocated = false;
  /**
   * Where a starting pod is on its way to running at its `get`-th read, as Salad and Runpod say
   * (`Pod.phase`); nothing by default.
   */
  phases:
    | ((get: number, id: string) => Pick<Pod, "phase" | "phaseSince" | "pullingProgress">)
    | undefined;
  /** How many `get`s each pod takes to run, by ID, in place of `startAfter`. */
  readonly startAfterById = new Map<string, number>();
  /**
   * When each pod started running, by ID: set as a pod turns `running`, and what `billedSince`
   * reports on a cloud that bills only while a pod runs, as Salad. A test may change it, as a
   * reallocation would.
   */
  readonly runningSince = new Map<string, Date>();
  /**
   * When each pod stopped on its own, by ID, as a Salad pod whose gateway exited: what
   * `billedUntil` reports on a cloud that bills only while a pod runs. Such a cloud then no longer
   * tells when the pod began running.
   */
  readonly stoppedAt = new Map<string, Date>();
  /** Each pod Codeman moved to another node, by ID, in order, on a cloud that `reallocates`. */
  readonly reallocated: string[] = [];
  /** Whether a pod's pull is stuck, by ID, on a cloud that `replacesSlowPods`; it may throw. */
  stuckPull: (id: string) => boolean = () => false;
  /** Each pod whose pull was asked about, by ID, in order. */
  readonly pullReads: string[] = [];
  now: () => Date;
  #next = 1;
  #gets = new Map<string, number>();

  constructor(
    options: {
      prices?: Record<string, number>;
      now?: () => Date;
      /** Images whose gateway cannot serve on this cloud, as Salad lists them. */
      unservedImages?: ReadonlySet<string>;
      /** A cloud without pod billing, as Salad: `pods.billing` is left out. */
      noBilling?: boolean;
      /**
       * A cloud that bills a pod only while it runs, as Salad: `pods.billedSince` and
       * `pods.billedUntil` are set.
       */
      billsWhileRunning?: boolean;
      /** A cloud that moves a pod to another node, as Salad: `pods.reallocate` is set. */
      reallocates?: boolean;
      /** A cloud whose slow pod is replaced with a new one, as Runpod, in its words. */
      replacesSlowPods?: boolean;
      phaseWords?: PodPhaseWords;
    } = {},
  ) {
    this.prices = options.prices ?? { "GPU-A": 0.0002 };
    this.now = options.now ?? (() => new Date("2026-10-03T12:00:00Z"));
    this.pods = {
      unservedImages: options.unservedImages,
      ...(options.replacesSlowPods
        ? {
            replacesSlowPods: true,
            pullStuck: async (id: string) => {
              this.pullReads.push(id);
              return this.stuckPull(id);
            },
          }
        : {}),
      ...(options.phaseWords ? { phaseWords: options.phaseWords } : {}),
      price: async (gpuType, host = "secure", priority) => {
        const price =
          (priority === undefined ? undefined : this.priorityPrices[priority]?.[gpuType]) ??
          (host === "community" ? this.communityPrices : this.prices)[gpuType];
        if (price === undefined) throw new Error(`No ${gpuType} on ${host} hosts.`);
        return price;
      },
      memory: async (gpuType) => this.memories[gpuType],
      cudaVersions: async (gpuType, min) =>
        (this.cuda[gpuType] ?? [{ version: "13.0", available: true }]).filter(
          ({ version }) => Number(version) >= Number(min),
        ),
      hostMemoryRoom: async (gpuType, hostMemoryGb) =>
        hostMemoryGb <= (this.hostMemories[gpuType] ?? Infinity),
      create: async (spec) => {
        if (this.full) throw new PodUnavailable(`No ${spec.gpuType} has room.`);
        this.created.push(spec);
        // On the first kind of host of its list that offers the GPU type.
        const host =
          (spec.hosts ?? ["secure"]).find(
            (kind) =>
              (kind === "community" ? this.communityPrices : this.prices)[spec.gpuType] !==
              undefined,
          ) ?? "secure";
        const prices = host === "community" ? this.communityPrices : this.prices;
        const pod: Pod = {
          id: `pod${this.#next++}`,
          name: spec.name,
          status: "starting",
          image: spec.image,
          env: { ...spec.env },
          gpuType: spec.gpuType,
          createdAt: this.now(),
          pricePerSecond:
            (spec.priority === undefined
              ? undefined
              : this.priorityPrices[spec.priority]?.[spec.gpuType]) ?? prices[spec.gpuType],
          host,
        };
        this.live.set(pod.id, pod);
        return { ...pod };
      },
      get: async (id) => {
        const pod = this.live.get(id);
        if (!pod) return undefined;
        const gets = (this.#gets.get(id) ?? 0) + 1;
        this.#gets.set(id, gets);
        const phase = pod.status === "starting" ? this.phases?.(gets, id) : undefined;
        if (pod.status === "starting" && this.unallocated) {
          return { ...pod, allocated: false, ...phase };
        }
        if (pod.status === "starting" && gets > (this.startAfterById.get(id) ?? this.startAfter)) {
          pod.status = "running";
          pod.cudaVersion = this.cudaVersion;
          this.runningSince.set(id, this.now());
        }
        return pod.status === "starting" ? { ...pod, ...phase } : { ...pod };
      },
      list: async (env) =>
        [...this.live.values()]
          .filter((pod) => Object.entries(env).every(([name, value]) => pod.env[name] === value))
          .map((pod) => ({ ...pod })),
      terminate: async (id) => {
        this.terminated.push(id);
        this.live.delete(id);
      },
      url: async (id, port) => `https://${id}-${port}.pods.test`,
      ...(options.billsWhileRunning
        ? {
            billedSince: async (id: string) =>
              this.live.has(id) && !this.stoppedAt.has(id) ? this.runningSince.get(id) : undefined,
            billedUntil: async (id: string) =>
              this.live.has(id) ? this.stoppedAt.get(id) : undefined,
          }
        : {}),
      ...(options.reallocates
        ? {
            reallocate: async (id: string) => {
              if (!this.live.has(id)) return false;
              this.reallocated.push(id);
              return true;
            },
          }
        : {}),
      ...(options.noBilling
        ? {}
        : {
            billing: async (ids: readonly string[]) => {
              const billed: Record<string, number> = {};
              for (const id of ids) {
                const amount = this.billed[id];
                if (amount !== undefined) billed[id] = amount;
              }
              return billed;
            },
          }),
    };
    this.serverless = {
      endpoint: async (id) => {
        const endpoint = this.endpoints.get(id);
        if (!endpoint) throw new Error(`No endpoint ${id}.`);
        return { ...endpoint };
      },
      price: async () => this.endpointPrice,
      queueUrl: (id) => `https://serverless.test/${id}`,
    };
  }

  async billedHours(): Promise<Map<number, number>> {
    return new Map(this.hours);
  }

  /** Sets a pod's status, as the provider would. */
  setStatus(id: string, status: PodStatus): void {
    const pod = this.live.get(id);
    if (pod) pod.status = status;
  }
}

/** An engine for tests: any model name without spaces, and OpenAI's usage. */
export const fakeEngine: InferenceEngine = {
  name: "fake",
  example: "model",
  isModel: (model) => /^\S+$/.test(model),
  usage: (body) => openAiUsage(body),
};

/** A pod's gateway, as the fake answers for it. */
export interface FakeGatewayState {
  ready: boolean;
  serving: boolean;
  lastActivity: number;
  contextLength?: number | undefined;
  /** The admin API's version it reports; none, as gateways that serve one run at a time. */
  version?: number | undefined;
  /** Whether it answers at all. */
  reachable: boolean;
  /**
   * Whether the provider's proxy answers for it while it does not (`reachable` false), with a
   * `502` and a page of its own, not the gateway's JSON.
   */
  proxied?: boolean | undefined;
  /** The last run it was given, and the usage `/admin/end` reports. */
  run?: Record<string, unknown> | undefined;
  usage: Record<string, unknown>;
  /** Why the model could not be served, as a real gateway reports it, and its marker. */
  failure?: string | undefined;
  failureCode?: string | undefined;
}

/**
 * The gateways of a FakeGpu's pods, answering `fetch` at their URLs: `/health` and the admin
 * routes, which take only the token whose hash the pod was created with. By default each one
 * answers as a gateway that serves one run at a time; with `real`, Codeman's own gateway answers,
 * on the loopback, on the GPU's clock.
 */
export class FakeGateways {
  readonly gpu: FakeGpu;
  readonly states = new Map<string, FakeGatewayState>();
  readonly calls: string[] = [];
  /**
   * For tests: changes how a pod's gateway reports its fit, such as a cached start that restarted
   * and so searched.
   */
  adjustFit?: (fit: FitReport | VllmFitReport, pod: Pod) => FitReport | VllmFitReport;
  readonly #real: boolean;
  readonly #gateways = new Map<string, { gateway: Gateway; url: string; server: Server }>();

  constructor(gpu: FakeGpu, options: { real?: boolean } = {}) {
    this.gpu = gpu;
    this.#real = options.real === true;
  }

  /** The real gateway of a pod, in `real` mode. */
  gateway(id: string): Gateway | undefined {
    return this.#gateways.get(id)?.gateway;
  }

  /** Stops the real gateways' servers. */
  close(): void {
    for (const { server } of this.#gateways.values()) server.close();
  }

  async #serve(id: string, pod: Pod) {
    let served = this.#gateways.get(id);
    if (!served) {
      const adminSha256 = pod.env.CODEMAN_ADMIN_SHA256;
      const gateway = new Gateway({
        upstream: "http://127.0.0.1:9/v1",
        engine: fakeEngine,
        adminSha256,
        now: () => this.gpu.now().getTime(),
      });
      // As the pod's gateway applies them (src/gateway/main.ts), and fits the model to the GPU.
      const ollama = parseOllamaVariables(pod.env.CODEMAN_OLLAMA);
      if (ollama.ok) gateway.ollama = ollama.value;
      const vllm = parseVllmSettings(pod.env.CODEMAN_VLLM);
      if (pod.env.CODEMAN_ENGINE === "vllm" && vllm.ok) gateway.vllm = vllm.value;
      const fit = gateway.vllm ? fakeVllmFit(gateway.vllm, pod) : fakeFit(gateway.ollama, pod);
      gateway.fit = this.adjustFit ? this.adjustFit(fit, pod) : fit;
      gateway.contextLength = gateway.fit.contextLength;
      const { server, url } = await gateway.listen();
      served = { gateway, url, server };
      this.#gateways.set(id, served);
    }
    return served;
  }

  state(id: string): FakeGatewayState {
    let state = this.states.get(id);
    if (!state) {
      state = {
        ready: true,
        serving: false,
        lastActivity: this.gpu.now().getTime(),
        contextLength: 65536,
        reachable: true,
        usage: { requests: 2, inputTokens: 3000, outputTokens: 120, maxInputTokens: 2000 },
      };
      this.states.set(id, state);
    }
    return state;
  }

  readonly fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const id = /^(\w+)-\d+\.pods\.test$/.exec(url.host)?.[1] ?? "";
    const pod = this.gpu.live.get(id);
    this.calls.push(`${init?.method ?? "GET"} ${id} ${url.pathname}`);
    const state = this.state(id);
    if (pod && !state.reachable && state.proxied) {
      return new Response("<html><body>502 Bad Gateway</body></html>", {
        status: 502,
        headers: { "Content-Type": "text/html" },
      });
    }
    if (!pod || !state.reachable) throw new TypeError("fetch failed");
    if (this.#real) {
      const { gateway, url: base } = await this.#serve(id, pod);
      gateway.ready = state.ready;
      gateway.failure = state.failure;
      gateway.failureCode = state.failureCode;
      return fetch(`${base}${url.pathname}`, init);
    }
    const json = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    if (url.pathname === "/health") return json(200, { ready: state.ready });
    const token = new Headers(init?.headers).get("authorization")?.replace(/^Bearer /, "") ?? "";
    const hash = createHash("sha256").update(token).digest("hex");
    if (hash !== pod.env.CODEMAN_ADMIN_SHA256) return json(401, {});
    if (url.pathname === "/admin/status") {
      return json(200, {
        version: state.version,
        ready: state.ready,
        serving: state.serving,
        lastActivity: state.lastActivity,
        contextLength: state.contextLength,
      });
    }
    if (url.pathname === "/admin/run") {
      state.run = JSON.parse(String(init?.body)) as Record<string, unknown>;
      state.serving = true;
      return json(200, {});
    }
    if (url.pathname === "/admin/end") {
      state.serving = false;
      state.lastActivity = this.gpu.now().getTime();
      return json(200, state.usage);
    }
    return json(404, {});
  }) as typeof fetch;
}

/**
 * How a pod's real gateway would fit the model, for tests: the settings' context, else the cached
 * one, else 65536 tokens found by a search of 5 loads; for the parallel requests asked.
 */
export function fakeFit(variables: Readonly<Record<string, string>>, pod: Pod): FitReport {
  const configured = Number(variables.OLLAMA_CONTEXT_LENGTH) || undefined;
  const hint = parseFitHint(pod.env.CODEMAN_FIT);
  const parallel = Number(variables.OLLAMA_NUM_PARALLEL) || 1;
  return {
    contextLength: configured ?? hint?.contextLength ?? 65536,
    modelContextLength: 262144,
    requestedParallel: parallel,
    parallel,
    source: configured ? "settings" : hint ? "cache" : "search",
    loads: configured || hint ? 1 : 5,
    digest: "digest-1",
    size: 30_000_000_000,
    sizeVram: 30_000_000_000,
    family: "qwen3moe",
    vision: false,
  };
}

/**
 * How a pod's real gateway would serve the model with vLLM, for tests: the settings' context,
 * else the cached one, else 131072 tokens found in 2 starts; for `max-num-seqs` requests.
 */
export function fakeVllmFit(settings: Readonly<Record<string, string>>, pod: Pod): VllmFitReport {
  const configured = Number(settings["max-model-len"]) || undefined;
  const hint = parseContextHint(pod.env.CODEMAN_FIT);
  const parallel = Number(settings["max-num-seqs"]) || 1;
  const contextLength = configured ?? hint ?? 131072;
  return {
    engine: "vllm",
    contextLength,
    modelContextLength: configured || hint ? undefined : 262144,
    requestedParallel: parallel,
    parallel,
    concurrency: parallel + 0.5,
    cacheTokens: (parallel + 0.5) * contextLength,
    source: configured ? "settings" : hint ? "cache" : "search",
    loads: configured || hint ? 1 : 2,
    toolCallParser: settings["tool-call-parser"] ?? "",
  };
}
