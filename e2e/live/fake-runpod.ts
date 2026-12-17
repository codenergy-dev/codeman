import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ACTION_ROOT } from "../../src/action.ts";
import { hostMemoryRefusal } from "../../src/gateway/host.ts";
import { NODE_RELEASE } from "../../src/inference/images.ts";
import {
  ggufHeader,
  QWEN25_05B_CONFIG,
  QWEN25_05B_INFO,
  QWEN25_05B_WEIGHTS,
} from "../../src/testing/gguf.ts";
import { type Cloud, EXPLICIT_GPU_MEMORY_GB, GPU_TYPES, LARGE_GPU_MEMORY_GB } from "./check.ts";

/**
 * Everything the pod check reaches, in memory, for its unit tests: Runpod's API and proxy, and
 * Salad's API and Container Gateway, with a gateway on each pod; OSV.dev, Hugging Face's Hub,
 * Ollama's registry and raw.githubusercontent.com. No network.
 */

/** `qwen2.5:0.5b`'s model layer in the fake registry. */
const OLLAMA_MODEL_LAYER = `sha256:${"c5".repeat(32)}`;

/** A GPU type on each cloud: its price per hour and availability; null where not offered. */
export interface FakeGpu {
  memory?: number;
  secure?: { price: number; availability: string } | null;
  community?: { price: number; availability: string } | null;
}

export interface FakePod {
  id: string;
  gpu: string;
  cloud: Cloud;
  hourly: number;
  image: string;
  command: string[];
  env: Record<string, string>;
  status: "RUNNING" | "TERMINATED";
  createdAt: string;
  /** The host memory per GPU a Runpod pod asked for (`gpu.minRamPerGpu`). */
  minRamPerGpu?: number;
  /** A Runpod pod's rank among the run's Runpod pods, from 0, which picks its timeline. */
  rank?: number;
  /**
   * A Salad container group's: its priority, the machines its instance ran on, in order, and
   * whether it started when created.
   */
  salad?: {
    priority: string;
    machines: string[];
    started?: boolean;
    /** When Codeman reallocated its instance, on the fake's clock, in ms since the epoch. */
    reallocated?: number[];
  };
}

/** A Salad GPU class, as `GET .../gpu-classes` lists it. */
export interface FakeGpuClass {
  id: string;
  name: string;
  gpu_class_type?: string;
  prices: { priority: string; price: string }[];
  /** The most disk a container on it may ask, in bytes. */
  max_storage?: number;
  /** The most memory a container on it may ask, in MB (MiB). */
  max_ram?: number;
}

/**
 * The key Runpod gives each pod in its environment, which the fake's system log prints: the check
 * cannot hide it, not knowing it, so it must leave the line out.
 */
export const POD_RUNPOD_KEY = "rpa_podkeyx9k0123";

/** The ID of each Salad group's instance, which a reallocation keeps. */
const INSTANCE_ID = "6f1c2a4e-0b7d-4c3e-9a51-2d8e7f6a1b90";

/** The Salad account the fake answers for. */
export const SALAD_ORGANIZATION = "acme-pod-check-org";
export const SALAD_PROJECT = "acme-pod-check-project";

/** Salad's classes by default: two that fit the check, and three it must skip. */
export const SALAD_CLASSES: readonly FakeGpuClass[] = [
  saladClass("a1", "RTX 4090 (24 GB)", 0.44),
  saladClass("b2", "RTX 3090 (24 GB)", 0.2),
  saladClass("c3", "RTX 5090 (32 GB)", 0.6),
  saladClass("d4", "RTX 3060 (12 GB)", 0.1),
  saladClass("e5", "Radeon RX 7900 XTX (24 GB)", 0.15),
];

function saladClass(id: string, name: string, high: number): FakeGpuClass {
  return {
    id: `0000${id}-0000-4000-8000-000000000000`,
    name,
    gpu_class_type: "community",
    prices: [
      { priority: "high", price: high.toFixed(3) },
      { priority: "batch", price: (high / 2).toFixed(3) },
    ],
  };
}

export interface FakeSaladOptions {
  classes?: readonly FakeGpuClass[];
  /** The nodes available at High priority, by class name; 5 for a class it does not name. */
  available?: Readonly<Record<string, number>>;
  /** Salad moves each pod's instance to another node at its first chat, which then fails. */
  moveAtChat?: boolean;
  /** Salad refuses a creation whose body this accepts with 400 and validation errors by field. */
  refuse?: (body: Record<string, unknown>) => boolean;
  /** Salad answers 429 to every creation after this many. */
  throttleAfter?: number;
  /** The `traceId` of a refusal's problem; a text that is not one by default. */
  traceId?: string;
  /**
   * Each instance's `update_time`, from its group's creation in ms since the epoch; the creation
   * itself by default, and none when this gives undefined.
   */
  runningSince?: (created: number) => number | undefined;
  /**
   * Each instance's way to running: each state from its `at`, in ms after its group's creation on
   * the fake's clock, with `pulling_progress` while it downloads, a fraction from 0 to 1 as Salad's
   * API gives it, and no instance listed before the first; the group runs once its instance does.
   * Running from the creation by default.
   */
  phases?: readonly FakeSaladPhase[];
  /**
   * Each node's way to running after a reallocation, in order, as `phases`, each `at` from the
   * reallocation, the last one again past them; `phases` again by default. The instance waits for
   * a machine until its node's first state.
   */
  nodes?: readonly (readonly FakeSaladPhase[])[];
  /** Salad's answer to a reallocation, with a problem's details; 202 by default. */
  reallocateStatus?: number;
}

/**
 * A Runpod pod's state on its way to running, from `at` ms after its creation on the fake's clock;
 * `started`, a `STARTING` pod's container having started then, which `RUNNING` implies at its own
 * `at`.
 */
export interface FakeRunpodState {
  status: "PROVISIONING" | "STARTING" | "RUNNING";
  at: number;
  started?: boolean;
}

/** A state of a Salad instance on its way to running, from `at` ms. */
export interface FakeSaladPhase {
  state: string;
  at: number;
  progress?: number;
}

export interface FakeOptions {
  /** The clock of Salad's groups' creation times; the real one by default. */
  now?: () => Date;
  /** The chat completion's status. */
  chatStatus?: number;
  /** The gateway's start failure, such as the fit's message; it then never serves. */
  startFailure?: string;
  /** The marker of that failure's cause the gateway reports, such as `host-cuda`. */
  startFailureCode?: string;
  /** The vLLM model's `config.json` on Hugging Face; Qwen2.5-0.5B-Instruct's by default. */
  modelConfig?: Record<string, unknown>;
  /** Runpod says every pod failed once created. */
  podsFail?: boolean;
  /** Runpod refuses every termination with 500. */
  terminateFails?: boolean;
  /** Runpod creates the pod, but its answer is lost: the request fails. */
  loseCreateAnswer?: boolean;
  /** Called once a pod is created, before Runpod answers. */
  onCreate?: (pod: FakePod) => void;
  /** An advisory OSV.dev gives Ollama's release, high. */
  ollamaAdvisory?: string;
  /**
   * The catalog, by GPU ID; a GPU type it does not name answers 404. By default, every one of
   * `GPU_TYPES`, on both clouds, at `hourly` and `availability`.
   */
  catalog?: Readonly<Record<string, FakeGpu>>;
  /** The default catalog's price per hour, 0.27 USD. */
  hourly?: number;
  /** The default catalog's availability, `HIGH`. */
  availability?: string;
  /**
   * The most memory per GPU of Runpod's hosts, in GB: a catalog read with a larger `minRamPerGpu`
   * finds no room. Any by default.
   */
  hostMemoryGb?: number;
  /** Runpod refuses a creation with this status and problem `detail`, made from the request. */
  createError?: (spec: {
    env: Record<string, string>;
    gpu: string;
    cloud: Cloud;
  }) => { status: number; detail: string } | undefined;
  /** What the gateway reports it runs on: `NODE_RELEASE`'s version, and the file served. */
  node?: string;
  gatewaySha256?: string;
  salad?: FakeSaladOptions;
  /**
   * A group's pod's generators: the third stage's state, `ready` by default, why it failed and the
   * marker of that cause, and failed jobs.
   */
  generators?: {
    state?: "preparing" | "ready" | "failed";
    /**
     * What each `GET /admin/status` gives before `state`, in turn: an HTTP error, or a third stage
     * still preparing.
     */
    statuses?: (number | "preparing")[];
    failure?: string;
    failureCode?: string;
    failJobs?: boolean;
    /** Jobs fail for the host's memory, with `error_code: host-memory`. */
    hostMemoryJobs?: boolean;
    /**
     * What the supervisor did for each job's room in the host's memory. `refused` fails the jobs,
     * for Codeman's estimate with `memoryEstimateJobs`, and for the host otherwise.
     */
    hostMemoryAction?: "servers-stopped" | "engine-out" | "refused";
    /** Jobs fail for the host's GPU, with `error_code: host-gpu`. */
    hostGpuJobs?: boolean;
    /** Jobs fail for Codeman's estimate of the host memory, with `error_code: memory-estimate`. */
    memoryEstimateJobs?: boolean;
    /** The GPU's total memory the supervisor reports, in MiB; none by default. */
    gpuTotalMib?: number;
  };
  /**
   * The gateway's `GET /admin/log`: by default, lines that hold what the check must scrub, the
   * pod's ID, address and nonce and every bearer token seen so far; or this `text`, this `status`,
   * or a request that fails before any answer (`unreachable`). `busy` answers `503` to that many
   * requests first, as Salad's Container Gateway while no ready instance takes them.
   */
  podLog?: {
    text?: (pod: FakePod) => string;
    status?: number;
    unreachable?: boolean;
    busy?: number;
  };
  /**
   * Each Runpod pod's way to running, by its rank among the run's Runpod pods, the last one for
   * the pods past them; `RUNNING` from the creation by default, without `startedAt`.
   */
  runpodStates?: readonly (readonly FakeRunpodState[])[];
  /**
   * When each Runpod pod's gateway starts listening, in ms after its creation, by its rank as
   * `runpodStates`, or never (`undefined`): before it, Runpod's proxy answers for it with a `502`
   * and a page of its own (decision 32 of the plan for generators). From the creation when unset.
   */
  runpodGatewayAt?: readonly (number | undefined)[];
  /**
   * Runpod's `GET /v2/pods/{id}/logs?source=system`: by default, lines of the image's pull, one
   * with the pod's ID and one that prints an environment variable; or these `lines`, this
   * `status`, or a request that fails before any answer (`unreachable`). The stream ends after
   * them, unless `open` keeps it open, as Runpod's. A line given with its `ts` keeps it; the others
   * get one second apart, from 2026-12-12T10:00:00Z.
   */
  systemLog?: {
    lines?: (pod: FakePod) => (string | { line: string; ts: string })[];
    status?: number;
    unreachable?: boolean;
    open?: boolean;
  };
}

/** A file of each task's format, as the generator server writes it: only its signature matters. */
const GENERATED: Readonly<Record<string, Buffer>> = {
  image: Buffer.concat([Buffer.from("RIFF\x10\x00\x00\x00WEBPVP8 ", "latin1"), Buffer.alloc(64)]),
  video: Buffer.concat([Buffer.from("\x00\x00\x00\x18ftypisom", "latin1"), Buffer.alloc(64)]),
  speech: Buffer.concat([
    Buffer.from("OggS\x00\x02", "latin1"),
    Buffer.alloc(22),
    Buffer.from("OpusHead"),
  ]),
  music: Buffer.concat([
    Buffer.from("OggS\x00\x02", "latin1"),
    Buffer.alloc(22),
    Buffer.from("OpusHead"),
  ]),
  "3d": Buffer.concat([Buffer.from("glTF\x02\x00\x00\x00", "latin1"), Buffer.alloc(64)]),
};

/** A generator job on a fake pod. */
interface FakeJob {
  pod: string;
  model: string;
  task: string;
  bytes: Buffer;
  /** Its body, without the source image. */
  body: Record<string, unknown>;
  image: boolean;
}

const GATEWAY = readFileSync(join(ACTION_ROOT, "dist/gateway.js"));
const GATEWAY_SHA256 = createHash("sha256").update(GATEWAY).digest("hex");

export class FakeRunpod {
  readonly pods = new Map<string, FakePod>();
  /** Every bearer token a request carried, with the lines printed before it. */
  readonly bearers: { token: string; printed: readonly string[] }[] = [];
  /** Requests the fake did not expect. */
  readonly unexpected: string[] = [];
  /** Each catalog read, as `<GPU ID> <cloud>`. */
  readonly catalogReads: string[] = [];
  /** Each catalog read's `minCudaVersion`, or null without one, in the same order. */
  readonly catalogCudas: (string | null)[] = [];
  /** Each catalog read's `minRamPerGpu`, or null without one, in the same order. */
  readonly catalogRams: (string | null)[] = [];
  /** Each Salad availability read, by class ID. */
  readonly availabilityReads: string[] = [];
  /** Each body of a Salad container group's creation, in order. */
  readonly saladBodies: Record<string, unknown>[] = [];
  /** Each Salad reallocation asked, by the group's name, refused ones included. */
  readonly saladReallocations: string[] = [];
  /** Each Runpod system log asked, by the pod's ID. */
  readonly systemLogReads: string[] = [];
  /** How many times a pod's `GET /admin/log` was asked, by any pod. */
  podLogRequests = 0;
  /** The generator jobs submitted to the pods' gateways, by ID. */
  readonly jobs = new Map<string, FakeJob>();
  readonly options: FakeOptions;
  readonly #lines: readonly string[];
  #next = 1;
  #runpodPods = 0;

  /** `lines`: what the check has printed so far, read at each request. */
  constructor(lines: readonly string[], options: FakeOptions = {}) {
    this.#lines = lines;
    this.options = options;
  }

  /** A pod that is not the check's, which nothing may terminate. */
  addPod(env: Record<string, string>): FakePod {
    const pod: FakePod = {
      id: this.#podId(),
      gpu: "NVIDIA RTX A5000",
      cloud: "secure",
      hourly: 0.27,
      image: "docker.io/ollama/ollama@sha256:0",
      command: [],
      env,
      status: "RUNNING",
      createdAt: new Date().toISOString(),
    };
    this.pods.set(pod.id, pod);
    return pod;
  }

  /** Long and distinctive, so a test finds any line that prints one. */
  #podId(): string {
    return `zq${String(this.#next++).padStart(3, "0")}podidx9k`;
  }

  readonly fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = (init?.method ?? "GET").toUpperCase();
    const headers = new Headers(init?.headers);
    const auth = headers.get("authorization");
    if (auth?.startsWith("Bearer ")) {
      this.bearers.push({ token: auth.slice(7), printed: [...this.#lines] });
    }
    const saladKey = headers.get("salad-api-key");
    if (saladKey) this.bearers.push({ token: saladKey, printed: [...this.#lines] });
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    if (url.hostname === "api.runpod.io" && /^\/v2\/pods\/[^/]+\/logs$/.test(url.pathname)) {
      if (this.options.systemLog?.unreachable) throw new TypeError(`fetch failed for ${url.href}`);
      return this.#systemLog(url);
    }
    if (url.hostname === "api.runpod.io") return this.#runpod(method, url, body);
    if (url.hostname === "api.salad.com") return this.#salad(method, url.pathname, body);
    const gateway = /^(.+)\.salad\.cloud$/.exec(url.hostname);
    if (gateway) return this.#gateway(gateway[1] as string, method, url.pathname, auth, body);
    if (url.pathname === "/admin/log" && this.options.podLog?.unreachable) {
      throw new TypeError(`fetch failed for ${url.href}`);
    }
    const proxy = /^(.+)-8080\.proxy\.runpod\.net$/.exec(url.hostname);
    if (proxy) return this.#gateway(proxy[1] as string, method, url.pathname, auth, body);
    if (url.hostname === "api.osv.dev") return this.#osv(url.pathname, body);
    if (url.hostname === "huggingface.co") return this.#hub(url.pathname);
    if (url.hostname === "registry.ollama.ai") return this.#registry(url.pathname);
    if (url.hostname === "raw.githubusercontent.com") return new Response(GATEWAY);
    this.unexpected.push(`${method} ${url.hostname}`);
    return json(404, {});
  };

  #runpod(method: string, url: URL, body: Record<string, unknown> | undefined): Response {
    const path = url.pathname.replace(/^\/v2/, "");
    if (method === "GET" && path.startsWith("/catalog/gpus/")) {
      const id = decodeURIComponent(path.slice("/catalog/gpus/".length));
      const gpu = this.#gpu(id);
      if (!gpu) return json(404, { title: "Not Found", status: 404, detail: "No such GPU type." });
      const cloud = (url.searchParams.get("cloud") ?? "SECURE").toLowerCase() as Cloud;
      const offer = gpu[cloud];
      const ram = url.searchParams.get("minRamPerGpu");
      const roomy = ram === null || Number(ram) <= (this.options.hostMemoryGb ?? Infinity);
      const level = roomy ? (offer?.availability ?? "NONE") : "NONE";
      this.catalogReads.push(`${id} ${cloud}`);
      this.catalogCudas.push(url.searchParams.get("minCudaVersion"));
      this.catalogRams.push(ram);
      return json(200, {
        id,
        memory: gpu.memory ?? 24,
        secure: gpu.secure !== null && gpu.secure !== undefined,
        community: gpu.community !== null && gpu.community !== undefined,
        price: { secure: gpu.secure?.price, community: gpu.community?.price },
        ...(url.searchParams.get("include") === "AVAILABILITY"
          ? {
              availability: level,
              dataCenters: [
                { id: "EU-RO-1", availability: level },
                { id: "US-TX-3", availability: "NONE" },
              ],
              cudaVersions: [{ version: "13.0", available: level !== "NONE" }],
            }
          : {}),
      });
    }
    if (method === "GET" && path === "/pods") {
      const live = [...this.pods.values()].filter((pod) => pod.status !== "TERMINATED");
      return json(200, {
        pods: live.map((pod) => this.#runpodPod(pod)),
        pagination: { hasNextPage: false },
      });
    }
    if (method === "POST" && path === "/pods") {
      const spec = body as { image: string; entrypoint: string[]; cmd: string[] } & {
        env: Record<string, string>;
        gpu: { id: string; minRamPerGpu?: number };
        cloud: string;
      };
      const gpu = spec.gpu.id;
      const cloud = spec.cloud.toLowerCase() as Cloud;
      const refused = this.options.createError?.({ env: spec.env, gpu, cloud });
      if (refused) {
        return new Response(
          JSON.stringify({ title: "Bad Request", status: refused.status, detail: refused.detail }),
          { status: refused.status, headers: { "Content-Type": "application/problem+json" } },
        );
      }
      const pod: FakePod = {
        id: this.#podId(),
        gpu,
        cloud,
        hourly: this.#gpu(gpu)?.[cloud]?.price ?? 0,
        image: spec.image,
        command: [...spec.entrypoint, ...spec.cmd],
        env: spec.env,
        status: "RUNNING",
        createdAt: (this.options.runpodStates
          ? (this.options.now?.() ?? new Date())
          : new Date()
        ).toISOString(),
        ...(spec.gpu.minRamPerGpu ? { minRamPerGpu: spec.gpu.minRamPerGpu } : {}),
        rank: this.#runpodPods++,
      };
      this.pods.set(pod.id, pod);
      this.options.onCreate?.(pod);
      if (this.options.loseCreateAnswer) throw new TypeError("fetch failed");
      return json(200, this.#runpodPod(pod, this.options.podsFail));
    }
    const pod = this.pods.get(decodeURIComponent(path.slice("/pods/".length)));
    if (path.startsWith("/pods/") && method === "GET") {
      if (!pod || pod.status === "TERMINATED") return json(404, {});
      return json(200, this.#runpodPod(pod, this.options.podsFail));
    }
    if (path.startsWith("/pods/") && method === "DELETE") {
      if (!pod) return json(404, {});
      if (this.options.terminateFails) return json(500, { title: "Internal Server Error" });
      pod.status = "TERMINATED";
      return new Response(null, { status: 204 });
    }
    if (method === "GET" && path === "/billing/pods") return json(200, { records: [] });
    this.unexpected.push(`${method} runpod ${path}`);
    return json(404, {});
  }

  #salad(method: string, path: string, body: Record<string, unknown> | undefined): Response {
    const organization = `/api/public/organizations/${SALAD_ORGANIZATION}`;
    const containers = `${organization}/projects/${SALAD_PROJECT}/containers`;
    const classes = this.options.salad?.classes ?? SALAD_CLASSES;
    if (method === "GET" && path === `${organization}/gpu-classes`) {
      return json(200, { items: classes });
    }
    if (method === "POST" && path === `${organization}/availability/sce-gpu-availability`) {
      const [id] = (body?.gpu_classes as string[] | undefined) ?? [];
      const gpu = classes.find((one) => one.id === id);
      if (!gpu) return json(400, { title: "Bad Request", status: 400 });
      this.availabilityReads.push(gpu.id);
      const high = this.options.salad?.available?.[gpu.name] ?? 5;
      return json(200, {
        available_gpu_high: high,
        available_gpu_medium: high,
        available_gpu_low: high,
        available_gpu_batch: high,
        on_call_gpu: 0,
      });
    }
    if (method === "POST" && path === containers) {
      this.saladBodies.push(body ?? {});
      const throttleAfter = this.options.salad?.throttleAfter;
      if (throttleAfter !== undefined && this.saladBodies.length > throttleAfter) {
        return json(429, { title: "Too Many Requests", status: 429 });
      }
      if (body && this.options.salad?.refuse?.(body)) {
        return json(400, {
          type: "https://tools.ietf.org/html/rfc9110#section-15.5.1",
          title: "One or more validation errors occurred.",
          status: 400,
          instance: `${containers}`,
          errors: { "container.command": ["The command is not valid."] },
          traceId: this.options.salad?.traceId ?? "00-fake-trace-00",
        });
      }
      const spec = body as {
        name: string;
        container: {
          image: string;
          command?: string[];
          environment_variables: Record<string, string>;
          priority: string;
          resources: { gpu_classes: string[] };
        };
      };
      const gpu = classes.find((one) => one.id === spec.container.resources.gpu_classes[0]);
      const pod: FakePod = {
        id: spec.name,
        gpu: gpu?.name ?? "",
        cloud: "community",
        hourly: Number(
          gpu?.prices.find((one) => one.priority === spec.container.priority)?.price ?? 0,
        ),
        image: spec.container.image,
        command: spec.container.command ?? [],
        env: spec.container.environment_variables,
        status: "RUNNING",
        createdAt: (this.options.now?.() ?? new Date()).toISOString(),
        salad: {
          priority: spec.container.priority,
          machines: [this.#machine()],
          started: (body as { autostart_policy?: boolean }).autostart_policy !== false,
        },
      };
      this.pods.set(pod.id, pod);
      this.options.onCreate?.(pod);
      return json(201, this.#group(pod, gpu));
    }
    if (method === "GET" && path === containers) {
      const live = [...this.pods.values()].filter(
        (pod) => pod.salad && pod.status !== "TERMINATED",
      );
      return json(200, {
        items: live.map((pod) =>
          this.#group(
            pod,
            classes.find((one) => one.name === pod.gpu),
          ),
        ),
      });
    }
    const reallocation = new RegExp(`^${containers}/([^/]+)/instances/([^/]+)/reallocate$`).exec(
      path,
    );
    if (reallocation && method === "POST") {
      const moved = this.pods.get(decodeURIComponent(reallocation[1] as string));
      if (!moved?.salad || moved.status === "TERMINATED" || reallocation[2] !== INSTANCE_ID) {
        return json(404, { title: "Not Found", status: 404 });
      }
      this.saladReallocations.push(moved.id);
      const status = this.options.salad?.reallocateStatus;
      if (status !== undefined && status !== 202) {
        return json(status, { title: "Too Many Requests", status, instance: path });
      }
      moved.salad.machines.push(this.#machine());
      moved.salad.reallocated = [
        ...(moved.salad.reallocated ?? []),
        (this.options.now?.() ?? new Date()).getTime(),
      ];
      return new Response(null, { status: 202 });
    }
    const match = new RegExp(`^${containers}/([^/]+)(/instances)?$`).exec(path);
    const pod = match ? this.pods.get(decodeURIComponent(match[1] as string)) : undefined;
    if (match && (!pod?.salad || pod.status === "TERMINATED")) return json(404, {});
    if (pod?.salad && method === "GET" && match?.[2]) {
      const machine = pod.salad.machines.at(-1) as string;
      const created = Date.parse(pod.createdAt);
      const phase = this.#phase(pod);
      if (!phase) return json(200, { instances: [] });
      const since =
        phase.state === "running" && this.options.salad?.runningSince
          ? this.options.salad.runningSince(created)
          : phase.since;
      return json(200, {
        instances: [
          {
            id: INSTANCE_ID,
            machine_id: machine,
            state: phase.state,
            ready: phase.state === "running",
            ...(since === undefined ? {} : { update_time: new Date(since).toISOString() }),
            ...(phase.progress === undefined ? {} : { pulling_progress: phase.progress }),
          },
        ],
      });
    }
    if (pod?.salad && method === "GET") {
      return json(
        200,
        this.#group(
          pod,
          classes.find((one) => one.name === pod.gpu),
        ),
      );
    }
    if (pod?.salad && method === "DELETE") {
      if (this.options.terminateFails) return json(500, { title: "Internal Server Error" });
      pod.status = "TERMINATED";
      return new Response(null, { status: 202 });
    }
    this.unexpected.push(`${method} salad ${path}`);
    return json(404, {});
  }

  /**
   * A group's instance's state now, since when, in ms since the epoch, and its image's progress:
   * `FakeSaladOptions.phases`', or running since the creation; undefined before the first phase.
   * After a reallocation, its node's timeline from `FakeSaladOptions.nodes`, from the
   * reallocation, waiting for a machine before its first state.
   */
  #phase(pod: FakePod): { state: string; since: number; progress?: number } | undefined {
    const created = Date.parse(pod.createdAt);
    const salad = this.options.salad;
    if (!salad?.phases) return { state: "running", since: created };
    const moves = pod.salad?.reallocated ?? [];
    const base = moves.at(-1) ?? created;
    const phases =
      moves.length === 0
        ? salad.phases
        : (salad.nodes?.[moves.length - 1] ?? salad.nodes?.at(-1) ?? salad.phases);
    const elapsed = (this.options.now?.() ?? new Date()).getTime() - base;
    let index = -1;
    for (const [at, one] of phases.entries()) if (one.at <= elapsed) index = at;
    const current = phases[index];
    if (!current) return moves.length === 0 ? undefined : { state: "allocating", since: base };
    // The state's start: the first of its run of phases.
    let first = index;
    while (first > 0 && phases[first - 1]?.state === current.state) first--;
    return {
      state: current.state,
      since: base + (phases[first]?.at ?? current.at),
      ...(current.progress === undefined ? {} : { progress: current.progress }),
    };
  }

  /** A Salad container group, as Salad gives it. */
  #group(pod: FakePod, gpu: FakeGpuClass | undefined) {
    return {
      name: pod.id,
      display_name: "codeman-pod",
      create_time: pod.createdAt,
      priority: pod.salad?.priority,
      container: {
        image: pod.image,
        command: pod.command,
        environment_variables: pod.env,
        priority: pod.salad?.priority,
        resources: { gpu_classes: gpu ? [gpu.id] : [] },
      },
      current_state:
        pod.salad?.started === false
          ? { status: "stopped", instance_status_counts: { running_count: 0 } }
          : !this.options.podsFail && this.#phase(pod)?.state !== "running"
            ? { status: "deploying", instance_status_counts: { running_count: 0 } }
            : {
                status: this.options.podsFail ? "failed" : "running",
                instance_status_counts: { running_count: 1 },
              },
      networking: { dns: `${pod.id}.salad.cloud` },
    };
  }

  /** A Runpod pod as its API gives it: its state on its timeline, on the fake's clock. */
  #runpodPod(pod: FakePod, failed = false) {
    const states = this.options.runpodStates;
    const answer = runpodPod(pod, failed);
    if (!states || pod.status !== "RUNNING" || failed) return answer;
    const timeline = states[Math.min(pod.rank ?? 0, states.length - 1)] ?? [];
    const created = Date.parse(pod.createdAt);
    const age = (this.options.now?.() ?? new Date()).getTime() - created;
    const state = timeline.filter((one) => one.at <= age).at(-1) ?? timeline[0];
    if (!state) return answer;
    const started =
      state.status === "RUNNING" || state.started
        ? timeline.find((one) => one.status === "RUNNING" || one.started)
        : undefined;
    return {
      ...answer,
      status: state.status,
      startedAt: started ? new Date(created + started.at).toISOString() : null,
    };
  }

  /**
   * Runpod's system log of a pod, as Server-Sent Events of `{source, line, ts}`: the lines it
   * holds, then the end of the stream, or none while `open`.
   */
  #systemLog(url: URL): Response {
    const id = decodeURIComponent(url.pathname.split("/")[3] ?? "");
    const pod = this.pods.get(id);
    this.systemLogReads.push(id);
    const options = this.options.systemLog ?? {};
    if (url.searchParams.get("source") !== "system") {
      this.unexpected.push(`GET runpod logs source=${url.searchParams.get("source")}`);
    }
    if (!pod) return json(404, { title: "Not Found", status: 404, detail: "No such pod." });
    if (options.status !== undefined && options.status !== 200) {
      return json(options.status, { title: "Error", status: options.status, detail: "No logs." });
    }
    const lines = options.lines?.(pod) ?? [
      "Pulling image docker.io/vllm/vllm-openai",
      `Pod ${pod.id} placed on a host`,
      `create container with env CODEMAN_NONCE=${pod.env.CODEMAN_NONCE} RUNPOD_API_KEY=${POD_RUNPOD_KEY}`,
      "Digest: sha256:0123",
      "start container",
    ];
    const encoder = new TextEncoder();
    const events = lines.map((one, index) => {
      const { line, ts } =
        typeof one === "string" ? { line: one, ts: `2026-12-12T10:00:0${index % 10}Z` } : one;
      return `id: ${index}\ndata: ${JSON.stringify({ source: "system", line, ts })}\n\n`;
    });
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const event of events) controller.enqueue(encoder.encode(event));
        if (!options.open) controller.close();
      },
    });
    return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
  }

  /** A pod's log, which the gateway replaced none of the check's secrets in. */
  #podLog(pod: FakePod): Response {
    const options = this.options.podLog ?? {};
    if (this.podLogRequests++ < (options.busy ?? 0)) {
      return json(503, { error: { message: `no instance of ${pod.id} is ready` } });
    }
    if (options.status !== undefined && options.status !== 200) {
      return json(options.status, { error: { message: `secret body of ${pod.id}` } });
    }
    const address = pod.salad
      ? `https://${pod.id}.salad.cloud`
      : `https://${pod.id}-8080.proxy.runpod.net`;
    const text =
      options.text?.(pod) ??
      [
        "2026-12-11T22:40:00.000Z [codeman] Gateway listening on port 8080.",
        `2026-12-11T22:40:01.000Z [codeman] Pod ${pod.id} at ${address}, nonce ${pod.env.CODEMAN_NONCE}.`,
        ...this.bearers.map((bearer) => `2026-12-11T22:40:02.000Z Bearer ${bearer.token} ✓`),
        "2026-12-11T22:40:03.000Z [codeman] Ready.",
        "",
      ].join("\n");
    return new Response(text, {
      status: 200,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }

  #machine(): string {
    return `machine-${String(this.#next++).padStart(4, "0")}-x9k`;
  }

  /** A GPU type of the catalog. */
  #gpu(id: string): FakeGpu | undefined {
    if (this.options.catalog) return this.options.catalog[id];
    if (!GPU_TYPES.includes(id)) return undefined;
    const offer = {
      price: this.options.hourly ?? 0.27,
      availability: this.options.availability ?? "HIGH",
    };
    // 24 GB, as the catalog's default below, but for the 32 and 96 GB GPU types.
    const memory = LARGE_GPU_MEMORY_GB[id] ?? EXPLICIT_GPU_MEMORY_GB[id];
    return { ...(memory ? { memory } : {}), secure: offer, community: offer };
  }

  #gateway(
    id: string,
    method: string,
    path: string,
    auth: string | null,
    body?: Record<string, unknown>,
  ): Response {
    const pod = this.pods.get(id);
    if (!pod || pod.status === "TERMINATED") return json(502, {});
    const listens = this.options.runpodGatewayAt;
    if (listens && !pod.salad) {
      const at = listens[Math.min(pod.rank ?? 0, listens.length - 1)];
      const age = (this.options.now?.() ?? new Date()).getTime() - Date.parse(pod.createdAt);
      if (at === undefined || age < at) {
        return new Response("<html><body>502 Bad Gateway</body></html>", {
          status: 502,
          headers: { "Content-Type": "text/html" },
        });
      }
    }
    const failure = this.options.startFailure;
    if (path === "/health")
      return json(200, { ready: !failure, ...(failure ? { failed: true } : {}) });
    if (path.startsWith("/admin/")) {
      const token = auth?.slice(7) ?? "";
      if (sha256(token) !== pod.env.CODEMAN_ADMIN_SHA256) return json(401, {});
      if (path === "/admin/end") {
        return json(200, { cost: 0.0123, inputTokens: 20, outputTokens: 2, requests: 1 });
      }
      if (path === "/admin/log") return this.#podLog(pod);
      const next = this.options.generators?.statuses?.shift();
      if (typeof next === "number") return json(next, {});
      const engine = pod.env.CODEMAN_ENGINE;
      return json(200, {
        version: 2,
        engine,
        node: this.options.node ?? `v${NODE_RELEASE.release.version}`,
        gatewaySha256: this.options.gatewaySha256 ?? GATEWAY_SHA256,
        ready: !failure,
        failure,
        failureCode: failure ? this.options.startFailureCode : undefined,
        ...(pod.env.CODEMAN_GENERATORS
          ? { generators: this.#generators(id, engine, pod.env, next) }
          : {}),
        ollama: JSON.parse(pod.env.CODEMAN_OLLAMA ?? "{}"),
        vllm: pod.env.CODEMAN_VLLM ? JSON.parse(pod.env.CODEMAN_VLLM) : undefined,
        fit: failure
          ? undefined
          : engine === "vllm"
            ? {
                engine: "vllm",
                contextLength: 32768,
                modelContextLength: 32768,
                requestedParallel: 1,
                parallel: 1,
                concurrency: 52.4,
                cacheTokens: 1_717_000,
                source: "search",
                loads: 1,
                toolCallParser: "hermes",
              }
            : {
                contextLength: 32768,
                modelContextLength: 32768,
                requestedParallel: 1,
                parallel: 1,
                source: "search",
                loads: 1,
                digest: "a".repeat(64),
                size: 1_200_000_000,
                sizeVram: 1_200_000_000,
                family: "qwen2",
                vision: false,
              },
      });
    }
    if (path.startsWith("/generators") && pod.env.CODEMAN_GENERATORS) {
      return this.#generatorRoute(id, method, path, body);
    }
    if (method === "POST" && path === "/v1/chat/completions") {
      if (pod.salad && this.options.salad?.moveAtChat) {
        pod.salad.machines.push(this.#machine());
        return json(502, {});
      }
      const status = this.options.chatStatus ?? 200;
      return status === 200
        ? json(200, {
            choices: [{ message: { role: "assistant", content: "ready" } }],
            usage: { prompt_tokens: 20, completion_tokens: 2 },
          })
        : json(status, { error: { message: `secret body of ${id}` } });
    }
    this.unexpected.push(`${method} gateway ${path}`);
    return json(404, {});
  }

  /**
   * The supervisor's status on a group's pod, with measures of each job: its services swap unless
   * `open-key` found that they coexist, as the gateway does.
   */
  #generators(
    pod: string,
    engine: string | undefined,
    env: Record<string, string>,
    state = this.options.generators?.state ?? "ready",
  ) {
    const jobs = [...this.jobs.values()].filter((job) => job.pod === pod);
    const { failure, failureCode, gpuTotalMib } = this.options.generators ?? {};
    const swaps = env.CODEMAN_GENERATORS_SWAP !== "0";
    const vllmSwap = env.CODEMAN_VLLM_SWAP;
    return {
      state,
      ...(failure ? { failure } : {}),
      ...(failureCode ? { failureCode } : {}),
      swaps,
      measured: {
        jobs: jobs.map(({ model, task }) => ({
          model,
          task,
          ...(swaps ? { unload_s: 4.2 } : {}),
          server_start_s: 21.5,
          load_s: 35.1,
          run_s: 12.3,
          gpu_before_mib: swaps ? 900 : 21_504,
          gpu_peak_mib: swaps ? 14_336 : 35_840,
          gpu_allocated_peak_mib: 11_264,
          gpu_reserved_peak_mib: 12_800,
          gpu_idle_mib: 620,
          host_memory_before_mib: 3_072,
          host_memory_peak_mib: 19_456,
          ...(this.options.generators?.hostMemoryAction
            ? {
                host_memory_need_mib: 34_665,
                host_memory_room_mib: 33_000,
                host_memory_action: this.options.generators.hostMemoryAction,
              }
            : {}),
        })),
        ...(gpuTotalMib === undefined ? {} : { gpu_total_mib: gpuTotalMib }),
        swap:
          swaps && jobs.length > 0
            ? {
                // vLLM sleeps unless the pod asks for restarts, as the gateway's supervisor says;
                // Ollama has one way, which it does not name.
                ...(engine === "vllm" ? { way: vllmSwap === "restart" ? "restart" : "sleep" } : {}),
                unload_s: 4.2,
                gpu_after_unload_mib: 900,
                load_s: 48.7,
                gpu_after_load_mib: 21_504,
              }
            : {},
      },
    };
  }

  /** The gateway's generator routes, as `Supervisor.handle` answers them. */
  #generatorRoute(
    pod: string,
    method: string,
    path: string,
    body: Record<string, unknown> | undefined,
  ): Response {
    if (method === "POST" && path === "/generators/jobs") {
      const task = String(body?.task);
      const bytes = GENERATED[task];
      if (!bytes) return json(400, { error: { message: "Codeman gateway: no such task." } });
      const id = createHash("md5").update(`${pod}-${this.jobs.size}`).digest("hex");
      const { image, ...rest } = body ?? {};
      this.jobs.set(id, {
        pod,
        model: String(body?.model),
        task,
        bytes,
        body: rest,
        image: typeof image === "string",
      });
      return json(202, { id, state: "queued" });
    }
    const match = /^\/generators\/jobs\/([0-9a-f]{32})(\/output)?$/.exec(path);
    const job = match ? this.jobs.get(match[1] as string) : undefined;
    if (!match || !job || job.pod !== pod) return json(404, {});
    if (method === "DELETE") return json(200, {});
    if (match[2]) return new Response(job.bytes, { status: 200 });
    if (this.options.generators?.hostMemoryAction === "refused") {
      const { text, code } = hostMemoryRefusal(
        job.model,
        "its files (31.9 GiB) and a margin of 2.0 GiB take 33.9 GiB, and the pod may use 32.2 GiB more (MemAvailable 32.2 GiB)",
        (this.options.generators.memoryEstimateJobs ? 46.6 : 31.5) * 2 ** 30,
        37,
      );
      return json(200, { id: match[1], state: "failed", error: text, error_code: code });
    }
    if (this.options.generators?.hostMemoryJobs) {
      return json(200, {
        id: match[1],
        state: "failed",
        error: `The host ran out of memory (its limit: 31.5 GiB) while ${job.model} loaded or ran: a fault of this host, so another attempt may land on a host with more memory.`,
        error_code: "host-memory",
      });
    }
    if (this.options.generators?.hostGpuJobs) {
      return json(200, {
        id: match[1],
        state: "failed",
        error: `The host's GPU failed while ${job.model} loaded or ran (AcceleratorError: CUDA error: unspecified launch failure), and still fails: a fault of this host, so another attempt may land on a working host. Asked again, its GPU check exited with code 1 (nvidia-smi: failed).`,
        error_code: "host-gpu",
      });
    }
    if (this.options.generators?.memoryEstimateJobs) {
      return json(200, {
        id: match[1],
        state: "failed",
        error: `The host ran out of memory at its limit of 46.6 GiB, above the 37 GB Codeman asked for, while ${job.model} loaded or ran: Codeman's estimate of the host memory it needs falls short, not a fault of this host, so another attempt would likely fail again.`,
        error_code: "memory-estimate",
      });
    }
    if (this.options.generators?.failJobs) {
      return json(200, { id: match[1], state: "failed", error: "The pipeline ran out of memory." });
    }
    return json(200, {
      id: match[1],
      state: "succeeded",
      output: {
        media_type: "application/octet-stream",
        bytes: job.bytes.length,
        sha256: createHash("sha256").update(job.bytes).digest("hex"),
      },
    });
  }

  #osv(path: string, body: { queries?: { package: { name: string } }[] } | undefined): Response {
    const advisory = this.options.ollamaAdvisory;
    if (path === "/v1/querybatch") {
      return json(200, {
        results: (body?.queries ?? []).map((query) =>
          advisory && query.package.name === "github.com/ollama/ollama"
            ? { vulns: [{ id: advisory }] }
            : {},
        ),
      });
    }
    if (advisory && path === `/v1/vulns/${advisory}`) {
      return json(200, {
        id: advisory,
        summary: "A flaw",
        aliases: [],
        database_specific: { severity: "HIGH" },
        affected: [
          {
            package: { ecosystem: "Go", name: "github.com/ollama/ollama" },
            ranges: [{ type: "ECOSYSTEM", events: [{ introduced: "0" }] }],
          },
        ],
      });
    }
    return json(404, {});
  }

  /** Ollama's registry: `qwen2.5:0.5b`'s manifest, and its model layer's GGUF header. */
  #registry(path: string): Response {
    const base = "/v2/library/qwen2.5";
    if (path === `${base}/manifests/0.5b`) {
      return json(200, {
        schemaVersion: 2,
        mediaType: "application/vnd.docker.distribution.manifest.v2+json",
        layers: [
          {
            mediaType: "application/vnd.ollama.image.model",
            digest: OLLAMA_MODEL_LAYER,
            size: QWEN25_05B_WEIGHTS,
          },
        ],
      });
    }
    if (path === `${base}/blobs/${OLLAMA_MODEL_LAYER}`) {
      return new Response(ggufHeader(QWEN25_05B_INFO, 100), { status: 206 });
    }
    this.unexpected.push(`GET registry ${path}`);
    return json(404, {});
  }

  #hub(path: string): Response {
    if (path.startsWith("/api/models/")) {
      return json(200, { siblings: [{ rfilename: "model.safetensors", size: 988_097_824 }] });
    }
    if (path.endsWith("/resolve/main/config.json")) {
      return json(200, this.options.modelConfig ?? QWEN25_05B_CONFIG);
    }
    return json(404, {});
  }
}

function runpodPod(pod: FakePod, failed = false) {
  return {
    id: pod.id,
    name: "codeman-pod",
    status: failed && pod.status === "RUNNING" ? "ERROR" : pod.status,
    image: pod.image,
    env: pod.env,
    gpu: { id: pod.gpu, count: 1 },
    cost: pod.hourly,
    createdAt: pod.createdAt,
    cudaVersion: "13.0",
    cloud: pod.cloud.toUpperCase(),
  };
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}
