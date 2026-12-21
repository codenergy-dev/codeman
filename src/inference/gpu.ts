import type { BilledHours } from "../budget.ts";

/**
 * A GPU cloud that serves Codeman's models: pods (a container on a GPU, billed while it exists),
 * Serverless endpoints (workers started on demand, billed while they run), or both. Runpod is the
 * first adapter; see docs/inference/self-hosted.md.
 */
export interface GpuProvider {
  readonly name: string;
  readonly pods?: PodHost | undefined;
  readonly serverless?: ServerlessHost | undefined;
  /**
   * What the account was billed for each hour from `start` until `end`, in USD, on every kind of
   * resource. Hours not billed yet are left out. Absent when the provider has no billing API.
   */
  billedHours?(start: Date, end: Date): Promise<BilledHours>;
}

/**
 * What opens a GPU account: its key, and, for a provider whose key reaches several of them, which
 * organization and project of the account Codeman works in.
 */
export interface GpuAccount {
  key: string;
  organization?: string | undefined;
  project?: string | undefined;
}

/**
 * The kinds of host a pod may run on (decision 1 of the plan for Salad pods): `secure`, the
 * provider's own or contracted data centers, and `community`, machines third parties run, which
 * the agent's prompts, the repository's code among them, reach. The `hosts` setting lists them by
 * preference, `[secure]` by default.
 */
export const HOST_KINDS = ["secure", "community"] as const;
export type HostKind = (typeof HOST_KINDS)[number];

/** The kinds of host when no setting names them. */
export const DEFAULT_HOSTS: readonly HostKind[] = ["secure"];

export function isHostKind(text: string): text is HostKind {
  return (HOST_KINDS as readonly string[]).includes(text);
}

/** What a new pod runs. */
export interface PodSpec {
  /** For people reading the provider's console; Codeman finds its pods by `env`. */
  name: string;
  image: string;
  /**
   * What it runs in place of the image's entry point and command, in exec form: the first item is
   * the program, the others its arguments; the image's own when undefined.
   */
  command?: readonly string[] | undefined;
  env: Record<string, string>;
  /** The HTTP port the provider exposes. */
  port: number;
  gpuType: string;
  /** Container disk, in GB. */
  diskGb: number;
  /** The lowest CUDA version its host must offer, as `major.minor`; any when undefined. */
  minCudaVersion?: string | undefined;
  /**
   * The host memory it needs, in GB (10^9 bytes), for a group's pod's generators (step 29 of the
   * plan for generators): on Runpod, the least memory per GPU of the host it is placed on
   * (`minRamPerGpu`); on Salad, the least memory of its container. Any when undefined.
   */
  hostMemoryGb?: number | undefined;
  /**
   * The kinds of host it may run on, by preference: it runs on the first whose hosts have room.
   * `DEFAULT_HOSTS` when undefined.
   */
  hosts?: readonly HostKind[] | undefined;
  /** Its priority, as the provider names it; the provider's highest when undefined. */
  priority?: string | undefined;
  /**
   * The shared memory (`/dev/shm`) it needs, in GB, for a provider that sets it per container;
   * the provider's default when undefined.
   */
  sharedMemoryGb?: number | undefined;
}

/** A CUDA version that hosts of a GPU type offer, and whether one of them has room now. */
export interface CudaVersion {
  version: string;
  available: boolean;
}

export type PodStatus = "starting" | "running" | "stopped" | "failed" | "terminated";

/**
 * Where a pod is on its way to running, for a provider that says, as Salad's instance states
 * (docs/web/salad/list-container-group-instances.md): waiting for a machine, downloading its
 * image, creating its container, running it, or stopping it.
 */
export const POD_PHASES = ["allocating", "downloading", "creating", "running", "stopping"] as const;
export type PodPhase = (typeof POD_PHASES)[number];

export function isPodPhase(text: unknown): text is PodPhase {
  return (POD_PHASES as readonly unknown[]).includes(text);
}

/**
 * How a provider names a pod's phases, in Codeman's log, a failed start's message and the pod
 * check's fields, since each maps its own states onto `POD_PHASES`.
 */
export interface PodPhaseWords {
  /** The phases a pod goes through to run, in order, whose lengths `PodPhases` measures. */
  order: readonly PodPhase[];
  /** What a pod does in each phase: "Pod … is <doing>, 8 s after its creation." */
  doing: Readonly<Record<PodPhase, string>>;
  /** Each phase's name, in a pod's history and the pod check's `<name>_s` fields. */
  names: Readonly<Record<PodPhase, string>>;
  /** What a pod that never left `allocating` lacked, when that phase means it had no machine. */
  noMachine?: string | undefined;
}

/** Salad's instance states (docs/web/salad/list-container-group-instances.md), by default. */
export const SALAD_PHASE_WORDS: PodPhaseWords = {
  order: ["allocating", "downloading", "creating", "running"],
  doing: {
    allocating: "waiting for a machine",
    downloading: "downloading its image",
    creating: "creating its container",
    running: "running its container",
    stopping: "stopping its container",
  },
  names: {
    allocating: "allocating",
    downloading: "downloading",
    creating: "creating",
    running: "running",
    stopping: "stopping",
  },
  noMachine: "it got no machine",
};

/**
 * Runpod's pod states (docs/web/runpod/get-a-pod.md): `PROVISIONING` as `allocating`, `STARTING`,
 * which pulls the image and starts the container, as `downloading`, and `RUNNING`, or a container
 * that started (`startedAt`), as `running`. A Runpod pod has its host once created, and goes
 * through no state of its own for the container's creation. Runpod may say `RUNNING`, with
 * `startedAt`, from the first read while the host still pulls the image (decision 32 of the plan
 * for generators): the states are logged as given, and the start ends at the gateway's answer.
 */
export const RUNPOD_PHASE_WORDS: PodPhaseWords = {
  order: ["allocating", "downloading", "running"],
  doing: {
    allocating: "provisioning",
    downloading: "starting (pulling its image and starting its container)",
    creating: "creating its container",
    running: "running its container",
    stopping: "stopping its container",
  },
  names: {
    allocating: "provisioning",
    downloading: "starting",
    creating: "creating",
    running: "running",
    stopping: "stopping",
  },
};

export interface Pod {
  id: string;
  name: string;
  status: PodStatus;
  image: string;
  env: Record<string, string>;
  gpuType: string | undefined;
  createdAt: Date;
  /** What the provider bills for it, in USD per second; 0 or undefined when it does not say. */
  pricePerSecond: number | undefined;
  /** The CUDA version its host reports, once it has one. */
  cudaVersion?: string | undefined;
  /** The kind of host it runs on, when the provider says. */
  host?: HostKind | undefined;
  /**
   * Whether the provider has given it a machine yet; undefined when the provider does not say,
   * as Runpod, whose pods have one once created.
   */
  allocated?: boolean | undefined;
  /**
   * Where it is on its way to running, when the provider says, in `PodHost.phaseWords`' terms;
   * undefined once it stopped or failed.
   */
  phase?: PodPhase | undefined;
  /** When it entered `phase`, when the provider says. */
  phaseSince?: Date | undefined;
  /**
   * How much of its image it pulled, as a percentage from 0 to 100, while `phase` is
   * `downloading`. Salad's API gives a fraction from 0 to 1, though its docs call it a percentage
   * (0.24 on 2026-12-11, when its console had passed about 19%): its adapter converts it.
   */
  pullingProgress?: number | undefined;
}

export interface PodHost {
  /**
   * Pod images whose gateway cannot serve on this provider, which a run refuses before creating
   * a pod; none when undefined.
   */
  readonly unservedImages?: ReadonlySet<string> | undefined;
  /** How the provider names its pods' phases (`Pod.phase`); Salad's words when undefined. */
  readonly phaseWords?: PodPhaseWords | undefined;
  /**
   * Whether a pod whose gateway has not answered past its image's budget, counted from its
   * creation, is replaced with a new pod, as on Runpod, whose pod cannot move to another host and
   * whose status may say `RUNNING` while it still pulls its image (decisions 29 and 32 of the plan
   * for generators). Never when undefined.
   */
  readonly replacesSlowPods?: boolean | undefined;
  /**
   * The price of one GPU of this type on a pod, on a kind of host (`secure` by default) and at a
   * priority (the provider's highest by default), in USD per second. Throws when not offered there.
   */
  price(gpuType: string, host?: HostKind, priority?: string): Promise<number>;
  /**
   * The memory of one GPU of this type, in GB, as the provider lists it; undefined when it does
   * not say. The gateway starts its search for the context that fits from it.
   */
  memory?(gpuType: string): Promise<number | undefined>;
  /**
   * The CUDA versions, from `min` up, that the hosts of a GPU type offer pods, on a kind of host
   * (`secure` by default), each with whether one has room now; empty when none does.
   */
  cudaVersions?(gpuType: string, min: string, host?: HostKind): Promise<CudaVersion[]>;
  /**
   * Whether a host of a GPU type with `hostMemoryGb` of memory per GPU, and CUDA `minCuda` or
   * newer when given, has room for a pod now, on a kind of host (`secure` by default): false too
   * when the provider does not offer the GPU type there. For a provider that places pods by their
   * host's memory, as Runpod.
   */
  hostMemoryRoom?(
    gpuType: string,
    hostMemoryGb: number,
    host?: HostKind,
    minCuda?: string,
  ): Promise<boolean>;
  create(spec: PodSpec): Promise<Pod>;
  /** The pod, or undefined when it does not exist (terminated pods included). */
  get(id: string): Promise<Pod | undefined>;
  /** Every pod of the account whose environment has `env`'s values. */
  list(env: Record<string, string>): Promise<Pod[]>;
  /** Terminates the pod; one that no longer exists is not an error. */
  terminate(id: string): Promise<void>;
  /**
   * Where the pod's exposed `port` is reached. Some providers know it only once the pod is
   * created, so it may read the pod.
   */
  url(id: string, port: number): Promise<string>;
  /**
   * What each of these pods was billed since `since`, in USD; pods without billing are left out.
   * Absent when the provider has no billing API.
   */
  billing?(ids: readonly string[], since: Date): Promise<Record<string, number>>;
  /**
   * When the provider began billing the pod, for one that bills a pod only while it runs on a
   * machine, not while it is allocated or downloads its image, as Salad. Undefined when it cannot
   * tell: the pod does not run, moved to another machine, or its time is unreadable. Absent when
   * the provider bills a pod from its creation, as Runpod. Codeman then counts from the creation.
   */
  billedSince?(id: string): Promise<Date | undefined>;
  /**
   * When the provider stopped billing a pod that stopped on its own before its deletion, as a
   * Salad pod whose gateway exited: its instance's stop. Undefined while it runs, or when it
   * cannot tell. Absent when the provider bills a pod until its deletion, as Runpod. Codeman then
   * ends the pod's life at its deletion.
   */
  billedUntil?(id: string): Promise<Date | undefined>;
  /**
   * Moves a starting pod's instance off the machine that downloads its image, to another, as
   * Salad's reallocation (docs/web/salad/reallocate-container-group-instance.md). False when no
   * instance of the pod downloads its image any more, so nothing moved. Absent when the provider
   * cannot, as Runpod, whose slow pod's creator replaces it with a new pod instead
   * (`waitUntilReady`'s `nodes.replace`).
   */
  reallocate?(id: string): Promise<boolean>;
  /**
   * Whether the pod's host has not started downloading its image: layers wait, and none has
   * progressed (decision 33 of the plan for generators), as Runpod's system log tells. Bounded in
   * time; throws when it cannot tell. Absent when the provider has no such log.
   */
  pullStuck?(id: string): Promise<boolean>;
}

export interface Endpoint {
  id: string;
  /** `QUEUE` or `LOAD_BALANCER`, as the provider names them. */
  type: string | undefined;
  /** Workers that run all the time. */
  workersMin: number;
  workersMax: number;
  /** How long a worker stays up, and billed, after its last request. */
  idleTimeoutSeconds: number | undefined;
  gpuCount: number;
  env: Record<string, string>;
}

export interface ServerlessHost {
  endpoint(id: string): Promise<Endpoint>;
  /** What one worker of the endpoint costs, in USD per second: its dearest GPU type. */
  price(endpoint: string): Promise<number>;
  /** The endpoint's job queue, which the agent job's gateway sends requests through. */
  queueUrl(endpoint: string): string;
}

/** Codeman's own limits on a Serverless endpoint; see docs/installation/runpod.md#serverless. */
export const MAX_IDLE_TIMEOUT_SECONDS = 300;

/**
 * Why Codeman refuses a Serverless endpoint: it must start workers only on demand (no active
 * worker), one at most, stopping them soon after their last request. Empty when it is fine.
 */
export function endpointProblems(endpoint: Endpoint): string[] {
  const problems: string[] = [];
  if (endpoint.type !== undefined && endpoint.type !== "QUEUE") {
    problems.push(`it is a ${endpoint.type} endpoint; the vLLM worker needs a queue-based one`);
  }
  if (endpoint.workersMin !== 0) {
    problems.push(
      `it keeps ${endpoint.workersMin} active worker(s), billed all the time; set active workers to 0`,
    );
  }
  if (endpoint.workersMax === 0) {
    problems.push(
      "its max workers is 0, as the provider sets it after 7 days without requests; set it to 1",
    );
  } else if (endpoint.workersMax !== 1) {
    problems.push(`it may run ${endpoint.workersMax} workers at once; set max workers to 1`);
  }
  const idle = endpoint.idleTimeoutSeconds;
  if (idle === undefined || idle > MAX_IDLE_TIMEOUT_SECONDS) {
    problems.push(
      `its idle timeout is ${idle === undefined ? "unknown" : `${idle} seconds`}; set it to ${MAX_IDLE_TIMEOUT_SECONDS} seconds or less`,
    );
  }
  return problems;
}

/**
 * When a run's budget is spent: what the pod costs per second, from `start`, adds up to
 * `limit`. A pod costs the same whether or not the agent is generating.
 */
export function deadline(start: Date, limit: number, pricePerSecond: number): Date {
  if (!(pricePerSecond > 0)) throw new Error("A pod's price must be positive.");
  return new Date(start.getTime() + Math.floor((limit / pricePerSecond) * 1000));
}

/** What a pod costs from `start` to `end`, in USD. */
export function podCost(start: Date, end: Date, pricePerSecond: number): number {
  return (Math.max(0, end.getTime() - start.getTime()) / 1000) * pricePerSecond;
}

/** CUDA versions as `major.minor`, compared numerically, so 12.11 is above 12.2. */
export function compareCuda(a: string, b: string): number {
  const [aMajor = 0, aMinor = 0] = a.split(".").map(Number);
  const [bMajor = 0, bMinor = 0] = b.split(".").map(Number);
  return aMajor - bMajor || aMinor - bMinor;
}

/**
 * A pod's gateway says its model could not be served, and why, such as a model that does not fit
 * the GPU: waiting longer would not help, and another pod of the same settings would fail the
 * same way. `code` marks a cause the gateway named: `host-cuda` when the host's driver is older
 * than the pod needs, `host-gpu` when Ollama found no GPU it could use on the host, each a fault
 * of that host, which another attempt may not meet (decisions 20 and 24 of the plan for
 * generators).
 */
export class PodStartFailure extends Error {
  readonly code: string | undefined;

  constructor(message: string, code?: string) {
    super(message);
    this.code = code;
  }
}

/**
 * Codeman's estimate, before it creates a pod, says the model cannot fit the GPU with the pod's
 * settings: no pod is created, and another pod of the same settings would fail the same way, as
 * a start failure (docs/plans/2026-11-23-estimate-the-fit-before-creating-a-pod.md).
 */
export class FitRefused extends PodStartFailure {}

/**
 * The provider has no room for the pod now: no GPU of its type on the hosts it may use, or no
 * machine allocated in time (decision 3 of the plan for falling back to the next profile). Not a
 * mistake in the settings: the run falls back to the next profile.
 */
export class PodUnavailable extends Error {}

/**
 * How long a node may download a pod's image, in minutes per GB (10^9 bytes) of its compressed
 * size: Salad's advice for a node stuck downloading
 * (docs/web/salad/troubleshooting-salad-container-engine-workloads.md#my-container-group-is-stuck-downloading).
 */
export const DOWNLOAD_MINUTES_PER_GB = 2;
/** How long a node downloads before its pace is judged. */
export const PACE_MINUTES = 5;
/**
 * How long after a pod's creation its creator asks whether its image's download started
 * (`PodHost.pullStuck`), once, when its gateway has not answered.
 */
export const PULL_CHECK_MINUTES = 2;
/**
 * How many times a pod moves to another node at most, or its creator replaces it with a new pod on
 * a provider that cannot move it: 4 nodes or pods in all (decisions 27 and 29 of the plan for
 * generators).
 */
export const MAX_REALLOCATIONS = 3;

/** How long a node may download an image of `imageBytes`, in ms. */
export function downloadBudgetMs(imageBytes: number): number {
  return (imageBytes / 1e9) * DOWNLOAD_MINUTES_PER_GB * 60_000;
}

/** Why a node is too slow, as `SlowNodes` found it. */
export interface SlowNode {
  /**
   * `budget`: it downloaded for the whole budget, or a host's gateway did not answer within it;
   * `pace`: its pace would take over twice it; `pull`: a host had not started the download.
   */
  why: "budget" | "pace" | "pull";
  /**
   * How long the node has downloaded, in ms; for a `host`, how long since the pod's creation its
   * gateway has not answered.
   */
  downloadedMs: number;
  /** Its last progress, from 0 to 100; undefined when the provider gave none. */
  progress: number | undefined;
  /** How long the whole download would take at its pace, in ms; infinite without progress. */
  projectedMs: number | undefined;
}

/**
 * When a node downloads a pod's image too slowly (decision 27 of the plan for generators): it
 * may download for `downloadBudgetMs` of the image, and, once it has downloaded for
 * `PACE_MINUTES`, its pace so far, the time it downloaded over the share of the image it pulled,
 * may not take more than twice that. A progress of 0 then counts as too slow; a provider that
 * gives no progress leaves the budget alone to judge.
 *
 * A node's download starts when the reads first show the pod downloading, at `Pod.phaseSince`
 * when the provider gives it, else at that read; a later `phaseSince`, as a new node's, starts it
 * again, and so does a move, for a provider still showing the old node's download.
 *
 * A `host` is a Runpod pod's (decisions 29 and 32): it cannot move, so its creator replaces it
 * with a new pod, whose ID the reads then follow (`moved`). Its start ends at its gateway's first
 * answer, since Runpod's status may say `RUNNING` from the first read while the host still pulls
 * the image: the pod may go without one for the budget from its creation, whatever its phase. A
 * host that has not started the download `PULL_CHECK_MINUTES` after the creation is too slow at
 * once (decision 33): the wait asks the provider once per pod (`asksPull`), but not for the last
 * pod, which no other would replace.
 */
export class SlowNodes {
  readonly budgetMs: number;
  readonly kind: "node" | "host";
  #id: string;
  readonly #imageBytes: number;
  #reallocations = 0;
  #phase: PodPhase | undefined;
  /** When the current node started downloading, as the reads show it, in ms. */
  #start: number | undefined;
  #movedAt = Number.NEGATIVE_INFINITY;
  #retryAt = Number.NEGATIVE_INFINITY;
  /** Whether the current pod's pull was asked about. */
  #pullAsked = false;
  /** How long after its creation the current pod's pull was found stuck, in ms. */
  #stuckMs: number | undefined;

  constructor(id: string, imageBytes: number, kind: "node" | "host" = "node") {
    this.#id = id;
    this.#imageBytes = imageBytes;
    this.kind = kind;
    this.budgetMs = downloadBudgetMs(imageBytes);
  }

  /** How many times the pod moved, or was replaced. */
  get reallocations(): number {
    return this.#reallocations;
  }

  /**
   * Records one read of the pod, made at `at`, and says why its node is too slow, if it is;
   * `answered`: whether the pod's gateway answered since its creation, which ends a `host`'s
   * start.
   */
  see(pod: Pod, at: Date, answered = false): SlowNode | undefined {
    const now = at.getTime();
    const previous = this.#phase;
    this.#phase = pod.phase;
    if (this.kind === "host") {
      if (answered || now < this.#retryAt) return undefined;
      const silentMs = now - pod.createdAt.getTime();
      const found = { progress: undefined, projectedMs: undefined };
      if (silentMs >= this.budgetMs) return { why: "budget", downloadedMs: silentMs, ...found };
      return this.#stuckMs === undefined
        ? undefined
        : { why: "pull", downloadedMs: this.#stuckMs, ...found };
    }
    if (pod.phase !== "downloading") {
      this.#start = undefined;
      return undefined;
    }
    const since = pod.phaseSince?.getTime();
    if (previous !== "downloading" || this.#start === undefined) {
      this.#start = Math.min(now, since ?? now);
    } else if (since !== undefined && since <= now) {
      this.#start = Math.max(this.#start, since);
    }
    if (now < this.#retryAt) return undefined;
    const downloadedMs = now - Math.max(this.#start, this.#movedAt);
    const progress = pod.pullingProgress;
    const fraction =
      progress === undefined ? undefined : Math.max(0, Math.min(100, progress)) / 100;
    const projectedMs =
      fraction === undefined
        ? undefined
        : fraction > 0
          ? downloadedMs / fraction
          : Number.POSITIVE_INFINITY;
    if (downloadedMs >= this.budgetMs)
      return { why: "budget", downloadedMs, progress, projectedMs };
    if (
      downloadedMs >= PACE_MINUTES * 60_000 &&
      projectedMs !== undefined &&
      projectedMs > 2 * this.budgetMs
    ) {
      return { why: "pace", downloadedMs, progress, projectedMs };
    }
    return undefined;
  }

  /**
   * Whether to ask now, at the read of `at`, if a `host`'s pull is stuck: once per pod, and never
   * for the last one.
   */
  asksPull(pod: Pod, at: Date, answered: boolean): boolean {
    const now = at.getTime();
    if (
      this.kind !== "host" ||
      this.#pullAsked ||
      answered ||
      this.#reallocations >= MAX_REALLOCATIONS ||
      now < this.#retryAt ||
      now - pod.createdAt.getTime() < PULL_CHECK_MINUTES * 60_000
    ) {
      return false;
    }
    this.#pullAsked = true;
    return true;
  }

  /** The pod's pull was found stuck at `at`: `see` then says so until its gateway answers. */
  stuck(pod: Pod, at: Date): void {
    this.#stuckMs = at.getTime() - pod.createdAt.getTime();
  }

  /**
   * The pod moved to another node at `at`, or was replaced by the pod `id`: that node's download
   * starts then, at the latest.
   */
  moved(at: Date, id?: string): void {
    this.#reallocations++;
    this.#movedAt = at.getTime();
    this.#phase = undefined;
    this.#start = undefined;
    this.#pullAsked = false;
    this.#stuckMs = undefined;
    if (id !== undefined) this.#id = id;
  }

  /** A move failed at `at`: the next try waits a minute. */
  failed(at: Date): void {
    this.#retryAt = at.getTime() + 60_000;
  }

  /** The log's line for a move to the next node, or a new pod, before `moved` records it. */
  moveLine(slow: SlowNode): string {
    const next = `${this.#reallocations + 2} of ${MAX_REALLOCATIONS + 1}`;
    return this.kind === "host"
      ? `Pod ${this.#id} is replaced by a new pod (${next}): ${this.why(slow)}.`
      : `Pod ${this.#id} moves to another node (${next}): ${this.why(slow)}.`;
  }

  /** The message of a start that ran out of nodes, or of pods. */
  exhausted(slow: SlowNode): string {
    const tried = this.#reallocations + 1;
    if (this.kind === "host") {
      return `Pod ${this.#id} found no host that starts its image fast enough: ${tried} pods, the last with no answer from its gateway after ${elapsed(slow.downloadedMs)}.`;
    }
    const last =
      slow.progress === undefined
        ? `the last still downloading after ${elapsed(slow.downloadedMs)}`
        : `the last at ${percent(slow.progress)} after ${elapsed(slow.downloadedMs)}`;
    return `Pod ${this.#id} found no node that downloads its image fast enough: ${tried} nodes, ${last}.`;
  }

  /** Why the node, or the host, is too slow, as `it pulled 4% of its image in 5 min, …`. */
  why(slow: SlowNode): string {
    const size = `${(this.#imageBytes / 1e9).toFixed(1)} GB`;
    const allowed = elapsed(this.budgetMs);
    if (slow.why === "pull") {
      return `its image had not started downloading after ${elapsed(slow.downloadedMs)}`;
    }
    if (this.kind === "host") {
      return `its gateway had not answered after ${elapsed(slow.downloadedMs)}, past the ${allowed} allowed for ${size}`;
    }
    const pulled =
      slow.progress === undefined
        ? `it downloaded its image for ${elapsed(slow.downloadedMs)}`
        : `it pulled ${percent(slow.progress)} of its image in ${elapsed(slow.downloadedMs)}`;
    if (slow.why === "budget") return `${pulled}, past the ${allowed} allowed for ${size}`;
    if (slow.projectedMs === undefined || !Number.isFinite(slow.projectedMs)) {
      return `${pulled}: no progress, against the ${allowed} allowed for ${size}`;
    }
    return `${pulled}, a pace of ${elapsed(slow.projectedMs)} for ${size}, over twice the ${allowed} allowed`;
  }
}

/** How often the image's progress is logged at most, unless it gained `PROGRESS_LOG_POINTS`. */
const PROGRESS_LOG_MS = 60_000;
const PROGRESS_LOG_POINTS = 10;
/** How many reads a pod's history keeps at most: the first half and the last. */
const HISTORY_READS = 200;

/** One line of a pod's history: a read that changed something, or a move, its `note`. */
interface HistoryEntry {
  /** In ms since the pod's creation. */
  at: number;
  phase?: PodPhase | undefined;
  progress?: number | undefined;
  note?: string | undefined;
}

/** Each phase's length on a pod's way to running, in ms; a phase not measured is left out. */
export type PhaseLengths = Partial<Record<"allocating" | "downloading" | "creating", number>>;

/**
 * What the reads of one pod showed of its way to running, for a provider that says where it is
 * (`Pod.phase`), as Salad and Runpod (decisions 27 and 29 of the plan for generators), in its own
 * words (`PodHost.phaseWords`): the lines to log, each phase's length, and where a failed start
 * ended. A provider that says nothing leaves it empty: no line, no length, no words in a message.
 *
 * A phase starts at `Pod.phaseSince` when the provider gives it, else at the read that first
 * showed it; the first `allocating` starts at the pod's creation. A phase's length runs to the
 * start of the next one, or to the last read for the phase it is still in; a phase whose end was
 * not seen, its next phase having passed between two reads, is not measured. A pod back to
 * `allocating` left its node: the phase it was in ends there. A phase seen several times, as on
 * each node a pod moved to, adds up its lengths.
 */
export class PodPhases {
  readonly #id: string;
  readonly words: PodPhaseWords;
  #createdAt: number | undefined;
  /** Each phase the reads showed, in order, and when it started. */
  readonly #segments: { phase: PodPhase; start: number }[] = [];
  #phase: PodPhase | undefined;
  /** How many times the reads showed the pod back to `allocating`, from another phase. */
  #moves = 0;
  /** How many times Codeman moved the pod to another node. */
  #reallocations = 0;
  /** Whether Codeman replaced the pod with a new one. */
  #replaced = false;
  #progress: number | undefined;
  /** The last read, in ms. */
  #readAt: number | undefined;
  /** The last read that said a phase, in ms: a later phase never starts before it. */
  #phaseReadAt: number | undefined;
  /** When the image's progress was last logged, and at how much. */
  #logged: { at: number; progress: number } | undefined;
  /**
   * Each read that changed the phase or the progress, in ms since the creation, and each move to
   * another node, as a `note`.
   */
  readonly #history: HistoryEntry[] = [];
  /** How many reads the history left out between its first and its last ones. */
  #dropped = 0;

  constructor(id: string, words: PodPhaseWords = SALAD_PHASE_WORDS) {
    this.#id = id;
    this.words = words;
  }

  /** The phase of the last read that said one. */
  get phase(): PodPhase | undefined {
    return this.#phase;
  }

  /** Whether a read saw it running. */
  get ran(): boolean {
    return this.#segments.some((segment) => segment.phase === "running");
  }

  /** How many times the reads showed the pod back to waiting for a machine: it left its node. */
  get moves(): number {
    return this.#moves;
  }

  /** How many times Codeman moved the pod to another node (`reallocated`). */
  get reallocations(): number {
    return this.#reallocations;
  }

  /**
   * Codeman moved the pod to another node at `at`: its history says so, as
   * `5 min  reallocated (node 2 of 4)`.
   */
  reallocated(at: Date): void {
    this.#reallocations++;
    const now = at.getTime();
    this.#push({
      at: now - (this.#createdAt ?? now),
      note: `reallocated (node ${this.#reallocations + 1} of ${MAX_REALLOCATIONS + 1})`,
    });
  }

  /** Whether Codeman replaced the pod with a new one (`replaced`). */
  get replaced(): boolean {
    return this.#replaced;
  }

  /**
   * Codeman replaced the pod with a new one, the `pod`-th of the start, at `at`, as on Runpod: its
   * history says so, as `18 min 30 s  replaced (pod 2 of 4)`.
   */
  replacedBy(at: Date, pod: number): void {
    this.#replaced = true;
    const now = at.getTime();
    this.#push({
      at: now - (this.#createdAt ?? now),
      note: `replaced (pod ${pod} of ${MAX_REALLOCATIONS + 1})`,
    });
  }

  /** The image's last progress seen, while the pod downloads it. */
  get pullingProgress(): number | undefined {
    return this.#phase === "downloading" ? this.#progress : undefined;
  }

  /**
   * Records one read of the pod, made at `at`, and gives the lines to log: a change of phase,
   * with the time since the pod's creation, but not a pod first seen already running; and, while
   * it downloads its image, the progress, at most once a minute unless it gained 10 points.
   *
   * A phase starts at the provider's `phaseSince`, or the read, whichever is earlier, but never
   * before the last read that showed the phase before it: Salad's `update_time` may not move as
   * an instance goes from `downloading` to `creating` (step 38 of the plan for generators).
   */
  see(pod: Pod, at: Date): string[] {
    const now = at.getTime();
    this.#createdAt ??= pod.createdAt.getTime();
    this.#readAt = now;
    const { phase } = pod;
    if (phase === undefined) return [];
    const previous = this.#phaseReadAt;
    this.#phaseReadAt = now;
    const progress =
      phase === "downloading" && pod.pullingProgress !== undefined
        ? pod.pullingProgress
        : undefined;
    this.#record(now, phase, progress);
    if (phase !== this.#phase) {
      const first = this.#phase === undefined;
      const said = Math.min(now, pod.phaseSince?.getTime() ?? now);
      const since = first || previous === undefined ? said : Math.max(previous, said);
      if (phase === "allocating" && !first) this.#moves++;
      this.#segments.push({ phase, start: since });
      this.#phase = phase;
      this.#progress = progress;
      this.#logged = phase === "downloading" ? { at: now, progress: progress ?? 0 } : undefined;
      if (first && phase === "running") return [];
      return [`Pod ${this.#id} is ${this.words.doing[phase]}, ${this.#after(since)}.`];
    }
    if (progress === undefined) return [];
    this.#progress = progress;
    const last = this.#logged;
    if (last && now - last.at < PROGRESS_LOG_MS && progress - last.progress < PROGRESS_LOG_POINTS) {
      return [];
    }
    this.#logged = { at: now, progress };
    return [`Pod ${this.#id} has pulled ${percent(progress)} of its image, ${this.#after(now)}.`];
  }

  /**
   * Each phase's length on the way to running, as far as the reads tell, added up over the nodes
   * the pod went through.
   */
  lengths(): PhaseLengths {
    const lengths: PhaseLengths = {};
    if (this.#phase === undefined || this.#createdAt === undefined) return lengths;
    const [first, ...rest] = this.#segments;
    const segments = [
      { phase: "allocating" as PodPhase, start: this.#createdAt },
      ...(first?.phase === "allocating" ? rest : this.#segments),
    ];
    for (const [index, { phase, start }] of segments.entries()) {
      if (phase !== "allocating" && phase !== "downloading" && phase !== "creating") continue;
      const next = segments[index + 1];
      const end = next
        ? follows(this.words.order, phase, next.phase)
          ? next.start
          : undefined
        : this.#readAt;
      if (end !== undefined) lengths[phase] = (lengths[phase] ?? 0) + Math.max(0, end - start);
    }
    return lengths;
  }

  /**
   * Where a start that did not end ended, for its message: `still` for one that timed out, else
   * `last` for a pod that failed or disappeared. Empty when the provider said nothing.
   */
  ending(how: "still" | "last"): string {
    const phase = this.#phase;
    if (phase === undefined) return "";
    const progress = this.pullingProgress;
    const doing = `${this.words.doing[phase]}${progress === undefined ? "" : ` (${percent(progress)})`}`;
    if (how === "last") return `: it was last seen ${doing}`;
    return phase === "running"
      ? ": its container was running but did not serve yet"
      : `: it was still ${doing}`;
  }

  /**
   * Why a pod the reads never saw running did not run, for the pod check's file: `: it got no
   * machine` for one still waiting for a machine on a provider whose `allocating` means none, else
   * where it was last seen. Empty when the provider said nothing.
   */
  neverRan(): string {
    const { noMachine } = this.words;
    return this.#phase === "allocating" && noMachine ? `: ${noMachine}` : this.ending("last");
  }

  /**
   * Each read that changed the phase or the image's progress, in whole points, as lines such as
   * `6 min 10 s  downloading 12%`, timed from the pod's creation; at most `HISTORY_READS`, the
   * first ones and the last, with a line for those left out between.
   */
  history(): string[] {
    const times = this.#history.map((read) => elapsed(read.at));
    const width = Math.max(0, ...times.map((time) => time.length));
    const lines = this.#history.map(
      (read, index) =>
        `${(times[index] as string).padStart(width)}  ${read.note ?? (read.phase && this.words.names[read.phase])}${read.progress === undefined ? "" : ` ${percent(read.progress)}`}`,
    );
    if (this.#dropped > 0) {
      const reads = this.#dropped === 1 ? "read" : "reads";
      lines.splice(HISTORY_READS / 2, 0, `... ${this.#dropped} ${reads} left out`);
    }
    return lines;
  }

  #record(now: number, phase: PodPhase, progress: number | undefined): void {
    const last = this.#history.at(-1);
    const points = progress === undefined ? undefined : wholePercent(progress);
    const lastPoints = last?.progress === undefined ? undefined : wholePercent(last.progress);
    if (last && last.phase === phase && lastPoints === points) return;
    this.#push({ at: now - (this.#createdAt ?? now), phase, progress });
  }

  #push(entry: HistoryEntry): void {
    this.#history.push(entry);
    if (this.#history.length > HISTORY_READS) {
      // The oldest of the last half: the first half stays, as does the latest read.
      this.#history.splice(HISTORY_READS / 2, 1);
      this.#dropped++;
    }
  }

  #after(at: number): string {
    return `${elapsed(at - (this.#createdAt ?? at))} after its creation`;
  }
}

/**
 * Whether `next` ends `phase` where it starts: the phase after it on the way to running, in the
 * provider's `order`, or `allocating` again, the pod having left its node.
 */
function follows(order: readonly PodPhase[], phase: PodPhase, next: PodPhase): boolean {
  const index = order.indexOf(phase);
  return next === "allocating" || (index >= 0 && order[index + 1] === next);
}

/** A progress from 0 to 100 in whole points, never rounded up to 100. */
export function wholePercent(progress: number): number {
  return Math.max(0, Math.min(100, Math.floor(progress)));
}

function percent(progress: number): string {
  return `${wholePercent(progress)}%`;
}

/** A duration as `8 s`, `6 min 10 s` or `1 h 2 min`. */
function elapsed(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  if (seconds < 3600) {
    const rest = seconds % 60;
    return `${Math.floor(seconds / 60)} min${rest ? ` ${rest} s` : ""}`;
  }
  const minutes = Math.floor(seconds / 60);
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)} h${rest ? ` ${rest} min` : ""}`;
}

/**
 * What `waitUntilReady`'s `ready` tells of a running pod's service: `true` once it serves,
 * `"answered"` when it answered but does not serve yet, as a gateway still starting its engine,
 * and `false` when it did not answer, or not as itself (a provider's proxy answering for it).
 */
export type Readiness = boolean | "answered";

/**
 * Waits until the pod runs and `ready` says its service answers, polling every `interval`.
 * Throws when the pod fails, stops or disappears, or `timeoutMs` passes; a `PodUnavailable` when
 * the provider has allocated it no machine once `allocationMs` passes. A failure's message names
 * the phase the pod was last seen in, when the provider says (`PodPhases`), and `log` gets each
 * change of phase and the image's progress.
 *
 * With `nodes`, for a provider that moves a pod to another node (`PodHost.reallocate`), as Salad:
 * a wait that `moves` the pod, its creator's, moves it off a node that downloads its image of
 * `imageBytes` too slowly (`SlowNodes`), `MAX_REALLOCATIONS` times at most, after which the start
 * is a `PodUnavailable`; `nodes.timeoutMs` and `nodes.allocationMs` then count again from each
 * move, which `log` gets too. A move that fails is logged, and tried again a minute later. A wait
 * that does not move the pod, another task's, counts them again from each move it sees, the pod
 * back to waiting for a machine, as many times at most.
 *
 * On a provider that cannot move a pod, as Runpod (decisions 29 and 32 of the plan for
 * generators), the creator's wait replaces a pod whose service has not answered (`ready` never
 * gave `"answered"` nor `true`) past its image's budget from its creation, whatever the provider's
 * status says, with a new one instead (`nodes.replace`): it logs why, has the new pod created,
 * retires the slow one, and waits for the new one, whose deadlines count from then, as many times
 * at most. It replaces a pod sooner when the provider says, asked once `PULL_CHECK_MINUTES` after
 * its creation, that its image's download has not started (`PodHost.pullStuck`, decision 33); an
 * answer that fails leaves the budget to judge. Another task's wait follows the pod that replaced
 * its pod once that one is gone (`nodes.follow`), its deadlines counted from the new pod's
 * creation. Every wait logs the service's first answer that does not serve yet. The pod returned
 * is the one that serves.
 */
export async function waitUntilReady(
  host: Pick<PodHost, "get" | "reallocate" | "phaseWords" | "pullStuck">,
  id: string,
  ready: (pod: Pod) => Promise<Readiness>,
  options: {
    timeoutMs: number;
    allocationMs?: number | undefined;
    intervalMs?: number;
    wait?: (ms: number) => Promise<void>;
    log?: ((message: string) => void) | undefined;
    now?: (() => Date) | undefined;
    nodes?:
      | {
          moves: boolean;
          imageBytes?: number | undefined;
          timeoutMs: number;
          allocationMs?: number | undefined;
          /**
           * For the creator's wait on a provider without `reallocate`: `create` makes the pod that
           * replaces a slow one, or throws, and `retire` ends the slow one, `why` saying what made
           * it slow.
           */
          replace?:
            | {
                create(old: Pod): Promise<Pod>;
                retire(old: Pod, next: Pod, why: string): Promise<void>;
              }
            | undefined;
          /** For another task's wait: the pod that replaced the pod `id`, gone; undefined if none. */
          follow?: ((id: string) => Promise<Pod | undefined>) | undefined;
        }
      | undefined;
  },
): Promise<Pod> {
  const wait = options.wait ?? sleep;
  const now = options.now ?? (() => new Date());
  const interval = options.intervalMs ?? 10_000;
  const words = host.phaseWords;
  let phases = new PodPhases(id, words);
  const { nodes } = options;
  const reallocate = host.reallocate?.bind(host);
  const replace = reallocate ? undefined : nodes?.replace;
  const slow =
    nodes?.moves && nodes.imageBytes !== undefined && (reallocate || replace)
      ? new SlowNodes(id, nodes.imageBytes, reallocate ? "node" : "host")
      : undefined;
  let timeout = { at: options.timeoutMs, length: options.timeoutMs };
  let allocation =
    options.allocationMs === undefined
      ? undefined
      : { at: options.allocationMs, length: options.allocationMs };
  /** How many times the deadlines counted again from a move another task's wait saw. */
  let restarted = 0;
  /** What the deadlines last counted again from: a move to another node, or a new pod. */
  let restartedBy: "move" | "pod" | undefined;
  /** How many new pods another task's wait followed. */
  let followed = 0;
  /** Whether the service of the pod waited for, `id`, answered. */
  let answered = false;
  /** Counts the deadlines again from `waited`, less the `age` of a pod created before. */
  const restart = (waited: number, by: "move" | "pod", age = 0) => {
    if (!nodes) return;
    restartedBy = by;
    timeout = { at: waited + nodes.timeoutMs - age, length: nodes.timeoutMs };
    allocation =
      nodes.allocationMs === undefined
        ? undefined
        : { at: waited + nodes.allocationMs - age, length: nodes.allocationMs };
  };
  const since = () => (restartedBy === "move" ? " of its last move to another node" : "");
  for (let waited = 0; ; waited += interval) {
    const pod = await host.get(id);
    // Another task's pod, replaced by its creator: the wait goes on with the new pod.
    if ((!pod || pod.status === "terminated") && nodes?.follow && followed < MAX_REALLOCATIONS) {
      const next = await nodes.follow(id);
      if (next && next.id !== id) {
        followed++;
        options.log?.(`Pod ${id} was replaced by pod ${next.id}; waiting for it.`);
        id = next.id;
        phases = new PodPhases(id, words);
        answered = false;
        restart(waited, "pod", Math.max(0, now().getTime() - next.createdAt.getTime()));
        await wait(interval);
        continue;
      }
    }
    if (!pod) throw new Error(`Pod ${id} no longer exists${phases.ending("last")}.`);
    const at = now();
    const moves = phases.moves;
    for (const line of phases.see(pod, at)) options.log?.(line);
    if (pod.status === "failed" || pod.status === "stopped" || pod.status === "terminated") {
      throw new Error(`Pod ${id} is ${pod.status}${phases.ending("last")}.`);
    }
    // Another task's pod, moved by its creator: its deadlines count again.
    if (nodes && !slow && phases.moves > moves && restarted < MAX_REALLOCATIONS) {
      restarted++;
      restart(waited, "move");
    }
    // Before the slow pod's rule, which a first answer of its service stops.
    if (pod.status === "running") {
      const readiness = await ready(pod).catch((error: unknown) => {
        if (error instanceof PodStartFailure) throw error;
        return false;
      });
      if (readiness === true) return pod;
      if (readiness === "answered" && !answered) {
        options.log?.(
          `Pod ${id}'s gateway answered, ${elapsed(at.getTime() - pod.createdAt.getTime())} after its creation; it does not serve yet.`,
        );
      }
      answered ||= readiness === "answered";
    }
    let tooSlow = slow?.see(pod, at, answered);
    if (slow && !tooSlow && host.pullStuck && slow.asksPull(pod, at, answered)) {
      try {
        if (await host.pullStuck(id)) slow.stuck(pod, at);
      } catch {
        // Without the error, which may name the pod's address.
        options.log?.(
          `Could not read whether pod ${id}'s image is downloading; its gateway has ${elapsed(slow.budgetMs)} from its creation to answer.`,
        );
      }
      tooSlow = slow.see(pod, at, answered);
    }
    if (slow && tooSlow) {
      if (slow.reallocations >= MAX_REALLOCATIONS) {
        throw new PodUnavailable(slow.exhausted(tooSlow));
      }
      if (reallocate) {
        let moved = false;
        try {
          moved = await reallocate(id);
        } catch (error) {
          slow.failed(at);
          options.log?.(
            `Pod ${id} could not move to another node, and keeps downloading on this one: ${error instanceof Error ? error.message : error}`,
          );
        }
        if (moved) {
          options.log?.(slow.moveLine(tooSlow));
          slow.moved(at);
          phases.reallocated(at);
          restart(waited, "move");
        }
      } else if (replace) {
        options.log?.(slow.moveLine(tooSlow));
        let next: Pod | undefined;
        try {
          next = await replace.create(pod);
        } catch (error) {
          slow.failed(at);
          options.log?.(
            `Pod ${id} could not be replaced, and keeps starting: ${error instanceof Error ? error.message : error}`,
          );
        }
        if (next) {
          await replace.retire(pod, next, slow.why(tooSlow));
          slow.moved(at, next.id);
          id = next.id;
          phases = new PodPhases(id, words);
          answered = false;
          restart(waited, "pod");
          await wait(interval);
          continue;
        }
      }
    }
    if (pod.allocated === false && allocation !== undefined && waited >= allocation.at) {
      throw new PodUnavailable(
        `Pod ${id} got no machine within ${Math.round(allocation.length / 60_000)} minutes${since()}.`,
      );
    }
    if (waited >= timeout.at) {
      throw new Error(
        `Pod ${id} was not ready within ${Math.round(timeout.length / 60_000)} minutes${since()}${phases.ending("still")}.`,
      );
    }
    await wait(interval);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
