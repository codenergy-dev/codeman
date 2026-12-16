import type { Fetch } from "../budget.ts";
import {
  type CudaVersion,
  DEFAULT_HOSTS,
  type Endpoint,
  type GpuProvider,
  type HostKind,
  type Pod,
  type PodHost,
  type PodPhase,
  type PodSpec,
  type PodStatus,
  PodUnavailable,
  RUNPOD_PHASE_WORDS,
  type ServerlessHost,
} from "./gpu.ts";

const API = "https://api.runpod.io/v2";
const HOUR_MS = 3_600_000;

/** Pod states as Runpod names them, in Codeman's terms. */
const STATUS: Record<string, PodStatus> = {
  PROVISIONING: "starting",
  STARTING: "starting",
  RUNNING: "running",
  EXITED: "stopped",
  ERROR: "failed",
  TERMINATED: "terminated",
};

/**
 * Where a pod is on its way to running, from its state, in Runpod's words (`RUNPOD_PHASE_WORDS`):
 * `STARTING` pulls the image and starts the container.
 */
const PHASES: Record<string, PodPhase> = {
  PROVISIONING: "allocating",
  STARTING: "downloading",
  RUNNING: "running",
};

/** Runpod's clouds, by the kind of host they are (docs/web/runpod/choose-a-pod.md). */
const CLOUDS: Readonly<Record<HostKind, "SECURE" | "COMMUNITY">> = {
  secure: "SECURE",
  community: "COMMUNITY",
};

/** How messages name each cloud. */
const CLOUD_NAMES: Readonly<Record<HostKind, string>> = {
  secure: "Secure Cloud",
  community: "Community Cloud",
};

/** The priorities Runpod offers pods: its REST API has no interruptible ones. */
const PRIORITIES = ["on-demand"];

/** The fields of Runpod's `Pod` that Codeman reads. See docs/web/runpod/get-a-pod.md. */
interface RunpodPod {
  id: string;
  name: string;
  status: string;
  image?: string;
  env?: Record<string, string> | null;
  gpu?: { id?: string; count?: number } | null;
  cost?: number;
  createdAt: string;
  /** When its container started; null before. */
  startedAt?: string | null;
  cudaVersion?: string | null;
  cloud?: string | null;
}

interface RunpodGpu {
  id: string;
  /** VRAM, in GB. */
  memory?: number;
  pool?: string | null;
  secure?: boolean;
  community?: boolean;
  price?: { secure?: number; community?: number; serverless?: number };
  /** With `include=AVAILABILITY`: `NONE`, `LOW`, `MEDIUM` or `HIGH`. */
  availability?: string | null;
  cudaVersions?: { version?: unknown; available?: unknown }[];
}

interface RunpodEndpoint {
  id: string;
  type?: string;
  gpu?: { pools?: string[]; excludedTypes?: string[]; count?: number } | null;
  workers?: { min?: number; max?: number; idleTimeout?: number };
  env?: Record<string, string> | null;
}

/**
 * Runpod's REST API v2, for pods and Serverless endpoints, with an account API key. Pods are
 * created on Secure Cloud unless their `hosts` allow Community Cloud. See docs/web/runpod/.
 */
export class Runpod implements GpuProvider {
  readonly name = "runpod";
  readonly pods: Required<
    Omit<PodHost, "unservedImages" | "billedSince" | "billedUntil" | "reallocate">
  >;
  readonly serverless: ServerlessHost;
  readonly #apiKey: string;
  readonly #fetch: Fetch;
  readonly #now: () => Date;
  /** The catalog's GPU types, by ID, as read so far. */
  readonly #gpus = new Map<string, Promise<RunpodGpu | undefined>>();

  constructor(apiKey: string, fetchFn: Fetch = fetch, now: () => Date = () => new Date()) {
    this.#apiKey = apiKey;
    this.#fetch = fetchFn;
    this.#now = now;
    this.pods = {
      phaseWords: RUNPOD_PHASE_WORDS,
      replacesSlowPods: true,
      price: (gpuType, host) => this.#podPrice(gpuType, host),
      memory: async (gpuType) => {
        const memory = (await this.#gpu(gpuType))?.memory;
        return typeof memory === "number" && memory > 0 ? memory : undefined;
      },
      cudaVersions: (gpuType, min, host) => this.#cudaVersions(gpuType, min, host),
      hostMemoryRoom: async (gpuType, hostMemoryGb, host = "secure", minCuda) => {
        const gpu = await this.#availability(gpuType, host, minCuda, hostMemoryGb);
        return !!gpu && gpu[host] !== false && hasRoom(gpu);
      },
      create: (spec) => this.#createPod(spec),
      get: (id) => this.#getPod(id),
      list: (env) => this.#listPods(env),
      terminate: (id) => this.#terminatePod(id),
      pullStuck: (id) => this.#pullStuck(id),
      url: async (id, port) => `https://${id}-${port}.proxy.runpod.net`,
      billing: (ids, since) => this.#podBilling(ids, since),
    };
    this.serverless = {
      endpoint: (id) => this.#endpoint(id),
      price: (id) => this.#serverlessPrice(id),
      queueUrl: (id) => `https://api.runpod.ai/v2/${encodeURIComponent(id)}`,
    };
  }

  /**
   * `GET /v2/billing`, by hour: the account's total for each hour from `start` (UTC). The API
   * snaps the window to whole hours, and takes `startTime` only with `endTime`.
   */
  async billedHours(start: Date, end: Date): Promise<Map<number, number>> {
    const from = new Date(start.getTime() - (start.getTime() % HOUR_MS));
    const to = new Date(Math.ceil(end.getTime() / HOUR_MS) * HOUR_MS);
    const response = (await this.#request(`/billing?bucketSize=hour&${window(from, to)}`)) as {
      records?: { startTime?: string; totalAmount?: number }[];
    };
    const hours = new Map<number, number>();
    for (const record of response.records ?? []) {
      const at = Date.parse(record.startTime ?? "");
      if (!Number.isFinite(at) || at < from.getTime()) continue;
      const hour = at - (at % HOUR_MS);
      hours.set(hour, (hours.get(hour) ?? 0) + amount(record.totalAmount));
    }
    return hours;
  }

  /**
   * The last lines of a pod's log, `GET /v2/pods/{id}/logs` (docs/web/runpod/stream-pod-logs.md):
   * `source` `system`, the host's lifecycle stream, or `container`, its output; at most `tail` past
   * lines. The stream stays open after them, so it is read until it is idle for `idleMs` or
   * `timeoutMs` passes, then closed. Throws when Runpod answers an error, or nothing within
   * `timeoutMs`; its message leaves out the pod's ID.
   */
  async podLog(id: string, options: PodLogOptions): Promise<PodLogLine[]> {
    return (await this.#readLog(id, options)).lines;
  }

  /**
   * Whether a pod's system log, read once, shows layers `Waiting` and none that progressed. Throws
   * when the log cannot be read, or not wholly: a line left out may be the progress.
   */
  async #pullStuck(id: string): Promise<boolean> {
    const { lines, whole } = await this.#readLog(id, {
      source: "system",
      tail: MAX_LOG_LINES,
      timeoutMs: PULL_LOG_MS,
      idleMs: PULL_LOG_IDLE_MS,
    });
    if (!whole) throw new Error("The pod's system log could not be read wholly.");
    return (
      lines.some(({ line }) => PULL_LINE.waiting.test(line)) &&
      !lines.some(({ line }) => PULL_LINE.progress.test(line))
    );
  }

  /**
   * `podLog`'s lines, and whether they are `whole`: read until the stream ended or was idle, not
   * cut by the time, the size or a broken connection.
   */
  async #readLog(
    id: string,
    options: PodLogOptions,
  ): Promise<{ lines: PodLogLine[]; whole: boolean }> {
    const { source, tail, timeoutMs, idleMs } = options;
    const controller = new AbortController();
    const stopped = new Promise<"stopped">((resolve) =>
      controller.signal.addEventListener("abort", () => resolve("stopped"), { once: true }),
    );
    const total = setTimeout(() => controller.abort(), timeoutMs);
    let idle: ReturnType<typeof setTimeout> | undefined;
    let idled = false;
    let whole = false;
    const lines: PodLogLine[] = [];
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      const answer = await Promise.race([
        this.#fetch(
          `${API}/pods/${encodeURIComponent(id)}/logs?source=${source}&tail=${Math.max(0, Math.min(5000, Math.floor(tail)))}`,
          {
            headers: { Authorization: `Bearer ${this.#apiKey}`, Accept: "text/event-stream" },
            signal: controller.signal,
          },
        ),
        stopped,
      ]);
      if (answer === "stopped") {
        throw new Error(
          `Runpod GET /pods/.../logs did not answer within ${Math.round(timeoutMs / 1000)} s.`,
        );
      }
      if (!answer.ok) {
        const problem = describeProblem(await answer.text().catch(() => ""));
        throw new RunpodError(
          `Runpod GET /pods/.../logs failed with ${answer.status}${problem ? `: ${problem}` : "."}`,
          answer.status,
        );
      }
      if (!answer.body) return { lines, whole: true };
      reader = answer.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let bytes = 0;
      const arm = () => {
        clearTimeout(idle);
        idle = setTimeout(() => {
          idled = true;
          controller.abort();
        }, idleMs);
      };
      arm();
      while (lines.length < MAX_LOG_LINES && bytes < MAX_LOG_BYTES) {
        const chunk = await Promise.race([reader.read(), stopped]).catch(() => "stopped" as const);
        if (chunk === "stopped" || chunk.done) {
          whole = chunk === "stopped" ? idled : true;
          break;
        }
        bytes += chunk.value.byteLength;
        buffer += decoder.decode(chunk.value, { stream: true });
        const events = buffer.split(/\r?\n\r?\n/);
        buffer = events.pop() ?? "";
        for (const event of events) lines.push(...logEvent(event));
        arm();
      }
      lines.push(...logEvent(buffer));
      return { lines: lines.slice(0, MAX_LOG_LINES), whole };
    } finally {
      clearTimeout(total);
      clearTimeout(idle);
      controller.abort();
      reader?.cancel().catch(() => undefined);
    }
  }

  /** A GPU type from Runpod's catalog, read once per type; undefined when Runpod has none. */
  #gpu(gpuType: string): Promise<RunpodGpu | undefined> {
    let gpu = this.#gpus.get(gpuType);
    if (!gpu) {
      gpu = this.#request(
        `/catalog/gpus/${encodeURIComponent(gpuType)}`,
        "GET",
        undefined,
        [404],
      ) as Promise<RunpodGpu | undefined>;
      // A failed read is not kept: the next call reads again.
      gpu.catch(() => this.#gpus.delete(gpuType));
      this.#gpus.set(gpuType, gpu);
    }
    return gpu;
  }

  async #podPrice(gpuType: string, host: HostKind = "secure"): Promise<number> {
    const gpu = await this.#gpu(gpuType);
    if (!gpu) {
      throw new Error(
        `Runpod has no GPU type "${gpuType}". \`gpu\` takes the GPU's ID, such as "NVIDIA RTX A6000", not its display name; see https://docs.runpod.io/references/gpu-types.`,
      );
    }
    const hourly = gpu.price?.[host];
    if (gpu[host] === false || typeof hourly !== "number" || !(hourly > 0)) {
      throw new Error(`Runpod does not offer ${gpuType} on ${CLOUD_NAMES[host]}.`);
    }
    return hourly / 3600;
  }

  /**
   * `GET /v2/catalog/gpus/{id}` with the pods' availability on a cloud, from a CUDA version and on
   * hosts with at least `minRamPerGpu` GB of memory per GPU when given
   * (docs/web/runpod/get-a-gpu-type.md); undefined when Runpod has no such GPU type.
   */
  #availability(
    gpuType: string,
    host: HostKind,
    minCudaVersion?: string,
    minRamPerGpu?: number,
  ): Promise<RunpodGpu | undefined> {
    const query = [
      `include=AVAILABILITY&product=POD&cloud=${CLOUDS[host]}`,
      ...(minCudaVersion ? [`minCudaVersion=${encodeURIComponent(minCudaVersion)}`] : []),
      ...(minRamPerGpu ? [`minRamPerGpu=${minRamPerGpu}`] : []),
    ].join("&");
    return this.#request(
      `/catalog/gpus/${encodeURIComponent(gpuType)}?${query}`,
      "GET",
      undefined,
      [404],
    ) as Promise<RunpodGpu | undefined>;
  }

  /** The CUDA versions a cloud offers from `min`: a missing `cudaVersions` is an empty one. */
  async #cudaVersions(
    gpuType: string,
    min: string,
    host: HostKind = "secure",
  ): Promise<CudaVersion[]> {
    const gpu = await this.#availability(gpuType, host, min);
    return (gpu?.cudaVersions ?? []).flatMap(({ version, available }) =>
      typeof version === "string" ? [{ version, available: available === true }] : [],
    );
  }

  /**
   * Creates the pod on the first cloud of its `hosts` whose hosts have room (decision 9 of the
   * plan for Salad pods). With one kind of host, the pod is created there without asking, as
   * before; with several, the clouds without room, or that do not offer the GPU type, are passed
   * over, and a creation that fails moves on to the next. A `PodUnavailable` when a cloud that
   * offers the GPU type had no room, or answered `400`, Runpod's only sign of no capacity
   * (decision 3 of the plan for falling back to the next profile).
   */
  async #createPod(spec: PodSpec): Promise<Pod> {
    if (spec.priority !== undefined && !PRIORITIES.includes(spec.priority)) {
      throw new Error(
        `Runpod offers no pod with the priority \`${spec.priority}\`; it offers ${PRIORITIES.map((p) => `\`${p}\``).join(", ")}.`,
      );
    }
    const hosts = spec.hosts ?? DEFAULT_HOSTS;
    const [only] = hosts;
    const problems: string[] = [];
    let full = false;
    const create = async (host: HostKind): Promise<Pod | undefined> => {
      try {
        return await this.#createOn(spec, host);
      } catch (error) {
        if (hosts.length === 1 && !(error instanceof RunpodError && error.status === 400)) {
          throw error;
        }
        full ||= error instanceof RunpodError && error.status === 400;
        problems.push(`${CLOUD_NAMES[host]}: ${error instanceof Error ? error.message : error}`);
        return undefined;
      }
    };
    if (hosts.length === 1 && only) {
      const pod = await create(only);
      if (pod) return pod;
    } else {
      for (const host of hosts) {
        const gpu = await this.#availability(
          spec.gpuType,
          host,
          spec.minCudaVersion,
          spec.hostMemoryGb,
        );
        if (!gpu || gpu[host] === false) {
          problems.push(`${CLOUD_NAMES[host]} does not offer it`);
          continue;
        }
        if (!hasRoom(gpu)) {
          full = true;
          problems.push(`${CLOUD_NAMES[host]} has no room`);
          continue;
        }
        const pod = await create(host);
        if (pod) return pod;
      }
    }
    const wants = [
      ...(spec.minCudaVersion ? [`CUDA ${spec.minCudaVersion} or newer`] : []),
      ...(spec.hostMemoryGb ? [`${spec.hostMemoryGb} GB of host memory`] : []),
    ];
    const message = `Runpod created no pod with ${spec.gpuType}${wants.length > 0 ? ` and ${wants.join(" and ")}` : ""}: ${problems.join("; ")}.`;
    throw full ? new PodUnavailable(message) : new Error(message);
  }

  async #createOn(spec: PodSpec, host: HostKind): Promise<Pod> {
    const pod = (await this.#request("/pods", "POST", {
      name: spec.name,
      image: spec.image,
      // The command in exec form, its program as the entry point
      // (docs/web/runpod/runpod-rest-api.md#the-containers-command).
      ...(spec.command ? { entrypoint: spec.command.slice(0, 1), cmd: spec.command.slice(1) } : {}),
      gpu: {
        id: spec.gpuType,
        count: 1,
        ...(spec.minCudaVersion ? { minCudaVersion: spec.minCudaVersion } : {}),
        // A placement filter: a host with at least this much memory per GPU
        // (docs/web/runpod/create-a-pod.md#the-hosts-memory).
        ...(spec.hostMemoryGb ? { minRamPerGpu: spec.hostMemoryGb } : {}),
      },
      // Secure Cloud unless the settings' `hosts` allow Community Cloud (decision 1 of the plan
      // for Salad pods, which made decision 6 of the self-hosted inference plan a default).
      cloud: CLOUDS[host],
      env: spec.env,
      ports: [`${spec.port}/http`],
      disk: spec.diskGb,
    })) as RunpodPod;
    return { host, ...toPod(pod) };
  }

  async #getPod(id: string): Promise<Pod | undefined> {
    const pod = (await this.#request(`/pods/${encodeURIComponent(id)}`, "GET", undefined, [404])) as
      | RunpodPod
      | undefined;
    return pod ? toPod(pod) : undefined;
  }

  async #listPods(env: Record<string, string>): Promise<Pod[]> {
    const pods: Pod[] = [];
    let cursor: string | null | undefined;
    for (let page = 0; page < 100; page++) {
      const response = (await this.#request(
        `/pods${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`,
      )) as {
        pods?: RunpodPod[];
        pagination?: { nextCursor?: string | null; hasNextPage?: boolean };
      };
      for (const pod of response.pods ?? []) {
        const found = toPod(pod);
        if (Object.entries(env).every(([name, value]) => found.env[name] === value)) {
          pods.push(found);
        }
      }
      cursor = response.pagination?.nextCursor;
      if (!response.pagination?.hasNextPage || !cursor) return pods;
    }
    throw new Error("Too many Runpod pods to list.");
  }

  async #terminatePod(id: string): Promise<void> {
    await this.#request(`/pods/${encodeURIComponent(id)}`, "DELETE", undefined, [404]);
  }

  /** `GET /v2/billing/pods`, by day, once for every pod; records are per pod per bucket. */
  async #podBilling(ids: readonly string[], since: Date): Promise<Record<string, number>> {
    if (ids.length === 0) return {};
    const start = new Date(
      Date.UTC(since.getUTCFullYear(), since.getUTCMonth(), since.getUTCDate()),
    );
    const now = this.#now();
    // Up to the end of today, a day's boundary as the bucket size asks.
    const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
    const response = (await this.#request(
      `/billing/pods?bucketSize=day&${window(start, end)}`,
    )) as {
      records?: { podId?: string; totalAmount?: number }[];
    };
    const wanted = new Set(ids);
    const billed: Record<string, number> = {};
    for (const record of response.records ?? []) {
      if (!record.podId || !wanted.has(record.podId)) continue;
      billed[record.podId] = (billed[record.podId] ?? 0) + amount(record.totalAmount);
    }
    return billed;
  }

  async #endpoint(id: string): Promise<Endpoint> {
    const endpoint = (await this.#request(
      `/serverless/${encodeURIComponent(id)}`,
    )) as RunpodEndpoint;
    return {
      id: endpoint.id,
      type: endpoint.type,
      workersMin: endpoint.workers?.min ?? 0,
      workersMax: endpoint.workers?.max ?? 0,
      idleTimeoutSeconds: endpoint.workers?.idleTimeout,
      gpuCount: endpoint.gpu?.count ?? 1,
      env: endpoint.env ?? {},
    };
  }

  /**
   * The flex price of the endpoint's dearest GPU type, times its GPUs per worker: a worker may
   * land on any type of its pools. Throws when no price is listed.
   */
  async #serverlessPrice(id: string): Promise<number> {
    const endpoint = (await this.#request(
      `/serverless/${encodeURIComponent(id)}`,
    )) as RunpodEndpoint;
    const pools = new Set(endpoint.gpu?.pools ?? []);
    const excluded = new Set(endpoint.gpu?.excludedTypes ?? []);
    const { gpus } = (await this.#request("/catalog/gpus")) as { gpus?: RunpodGpu[] };
    const prices = (gpus ?? [])
      .filter((gpu) => gpu.pool && pools.has(gpu.pool) && !excluded.has(gpu.id))
      .map((gpu) => gpu.price?.serverless)
      .filter((price): price is number => typeof price === "number" && price > 0);
    if (prices.length === 0)
      throw new Error(`Runpod lists no Serverless price for endpoint ${id}.`);
    return (Math.max(...prices) * (endpoint.gpu?.count ?? 1)) / 3600;
  }

  async #request(
    path: string,
    method = "GET",
    body?: unknown,
    absent: readonly number[] = [],
  ): Promise<unknown> {
    const response = await this.#fetch(`${API}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.#apiKey}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? null : JSON.stringify(body),
    });
    if (absent.includes(response.status)) return undefined;
    if (!response.ok) {
      const problem = describeProblem(await response.text().catch(() => ""));
      throw new RunpodError(
        `Runpod ${method} ${path.split("?")[0]} failed with ${response.status}${problem ? `: ${problem}` : "."}`,
        response.status,
      );
    }
    return response.status === 204 ? undefined : response.json();
  }
}

/** One line of a pod's log: its text, and its time as Runpod gives it, when it does. */
export interface PodLogLine {
  line: string;
  ts?: string | undefined;
}

/** What `podLog` reads of a pod's log, and for how long. */
export interface PodLogOptions {
  source: "system" | "container";
  tail: number;
  timeoutMs: number;
  idleMs: number;
}

/** The most lines `podLog` keeps from one stream, Runpod's own limit, and the most it reads. */
const MAX_LOG_LINES = 5000;
const MAX_LOG_BYTES = 4 * 2 ** 20;
/** How long `pullStuck` reads a system log at most, and after its last line. */
const PULL_LOG_MS = 10_000;
const PULL_LOG_IDLE_MS = 2_000;

/**
 * The system log's lines of a pull, as Runpod printed them on 2026-12-14 and 2026-12-15 (decisions
 * 32 and 33 of the plan for generators).
 */
export const PULL_LINE = {
  /** A layer that waits for its download, as `f2b4ef06ff01 Waiting`. */
  waiting: /\b[0-9a-f]{12}:? Waiting\s*$/,
  /**
   * A layer past its wait, the pull's end, or the container's start. Not `Already exists`: a layer
   * the host had from another image says nothing of this pull.
   */
  progress:
    /\b(?:Downloading|Verifying Checksum|Download complete|Extracting|Pull complete|start container)\b|\bStatus:/,
  /** A layer's download, as `e21023191ed2 Downloading`: the pull's start, at the first. */
  downloading: /\bDownloading\b/,
  /** A layer pulled, as `e21023191ed2 Pull complete`: the pull's end, at the last. */
  complete: /\bPull complete\b/,
  /** Runpod waiting for the pull before it creates the container. */
  fetching: /\bstill fetching image\b/,
  /** The container's start, as `start container for docker.io/...: begin`. */
  start: /\bstart container\b.*:\s*begin\b/,
};

/**
 * The lines of one Server-Sent Event of a pod's log: its `data`, a JSON object with `line` and
 * `ts`, or the text itself when it is not one. A comment or an event without data gives none.
 */
function logEvent(event: string): PodLogLine[] {
  const data = event
    .split(/\r?\n/)
    .filter((field) => field.startsWith("data:"))
    .map((field) => field.slice(5).replace(/^ /, ""))
    .join("\n");
  if (data === "") return [];
  try {
    const parsed = JSON.parse(data) as { line?: unknown; ts?: unknown };
    if (typeof parsed === "object" && parsed !== null && typeof parsed.line === "string") {
      return [{ line: parsed.line, ...(typeof parsed.ts === "string" ? { ts: parsed.ts } : {}) }];
    }
  } catch {
    // Not JSON: the text itself.
  }
  return [{ line: data }];
}

/** A request Runpod answered with an error status. */
class RunpodError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/** Whether the catalog lists room for a pod: an availability of `LOW` or more. */
function hasRoom(gpu: RunpodGpu): boolean {
  return !!gpu.availability && gpu.availability !== "NONE";
}

function toPod(pod: RunpodPod): Pod {
  const createdAt = new Date(pod.createdAt);
  const started = typeof pod.startedAt === "string" ? Date.parse(pod.startedAt) : Number.NaN;
  // A container that started is past its image's pull, though Runpod may still say `STARTING`.
  const phase =
    PHASES[pod.status] === "downloading" && Number.isFinite(started)
      ? "running"
      : PHASES[pod.status];
  const phaseSince =
    phase === "allocating"
      ? createdAt
      : phase === "running" && Number.isFinite(started)
        ? new Date(started)
        : undefined;
  return {
    id: pod.id,
    name: pod.name,
    status: STATUS[pod.status] ?? "starting",
    image: pod.image ?? "",
    env: pod.env ?? {},
    gpuType: pod.gpu?.id,
    createdAt,
    pricePerSecond: typeof pod.cost === "number" && pod.cost > 0 ? pod.cost / 3600 : undefined,
    ...(phase ? { phase } : {}),
    ...(phaseSince ? { phaseSince } : {}),
    ...(typeof pod.cudaVersion === "string" && pod.cudaVersion !== ""
      ? { cudaVersion: pod.cudaVersion }
      : {}),
    ...(pod.cloud === "SECURE" ? { host: "secure" as const } : {}),
    ...(pod.cloud === "COMMUNITY" ? { host: "community" as const } : {}),
  };
}

/** RFC 3339 in UTC, to the second, as Runpod's examples write it: `2026-10-01T00:00:00Z`. */
function timestamp(date: Date): string {
  return `${date.toISOString().slice(0, 19)}Z`;
}

/** A billing query's window: Runpod refuses `startTime` without `endTime` (400). */
function window(start: Date, end: Date): string {
  return `startTime=${encodeURIComponent(timestamp(start))}&endTime=${encodeURIComponent(timestamp(end))}`;
}

/**
 * What an RFC 9457 error says: its title, detail and validation errors, on one line. Validation
 * errors come as a list, or as messages by field (`{"container.image": ["..."]}`, as Salad's
 * 400s may give them), each then named by its field. Runpod's requests carry no secret (pods'
 * environments hold only hashes and public values), and other bodies are left out.
 */
export function describeProblem(body: string): string | undefined {
  let problem: unknown;
  try {
    problem = JSON.parse(body);
  } catch {
    return undefined;
  }
  if (typeof problem !== "object" || problem === null) return undefined;
  const { title, detail, errors } = problem as Record<string, unknown>;
  const parts = [title, detail, ...validationErrors(errors)].filter(
    (part): part is string => typeof part === "string" && part.trim() !== "",
  );
  if (parts.length === 0) return undefined;
  const text = parts.join(" — ").replace(/\s+/g, " ").trim();
  return text.length > 500 ? `${text.slice(0, 499)}…` : text;
}

/** A problem's `errors`: a list of messages, or messages by field, each as `field: message`. */
function validationErrors(errors: unknown): unknown[] {
  if (Array.isArray(errors)) return errors;
  if (typeof errors !== "object" || errors === null) return [];
  return Object.entries(errors).flatMap(([field, messages]) =>
    (Array.isArray(messages) ? messages : [messages])
      .filter((message): message is string => typeof message === "string")
      .map((message) => (field ? `${field}: ${message}` : message)),
  );
}

function amount(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}
