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
  /** Where it is on its way to running, when the provider says, as Salad; undefined on Runpod. */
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
   * cannot, as Runpod.
   */
  reallocate?(id: string): Promise<boolean>;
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
/** How many times a pod moves to another node at most: 4 nodes in all (decision 27 of the plan for generators). */
export const MAX_REALLOCATIONS = 3;

/** How long a node may download an image of `imageBytes`, in ms. */
export function downloadBudgetMs(imageBytes: number): number {
  return (imageBytes / 1e9) * DOWNLOAD_MINUTES_PER_GB * 60_000;
}

/** Why a node is too slow, as `SlowNodes` found it. */
export interface SlowNode {
  /** `budget`: it downloaded for the whole budget; `pace`: its pace would take over twice it. */
  why: "budget" | "pace";
  /** How long the node has downloaded, in ms. */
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
 */
export class SlowNodes {
  readonly budgetMs: number;
  readonly #id: string;
  readonly #imageBytes: number;
  #reallocations = 0;
  #phase: PodPhase | undefined;
  /** When the current node started downloading, as the reads show it, in ms. */
  #start: number | undefined;
  #movedAt = Number.NEGATIVE_INFINITY;
  #retryAt = Number.NEGATIVE_INFINITY;

  constructor(id: string, imageBytes: number) {
    this.#id = id;
    this.#imageBytes = imageBytes;
    this.budgetMs = downloadBudgetMs(imageBytes);
  }

  /** How many times the pod moved. */
  get reallocations(): number {
    return this.#reallocations;
  }

  /** Records one read of the pod, made at `at`, and says why its node is too slow, if it is. */
  see(pod: Pod, at: Date): SlowNode | undefined {
    const now = at.getTime();
    const previous = this.#phase;
    this.#phase = pod.phase;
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

  /** The pod moved to another node at `at`: that node's download starts then, at the latest. */
  moved(at: Date): void {
    this.#reallocations++;
    this.#movedAt = at.getTime();
    this.#phase = undefined;
    this.#start = undefined;
  }

  /** A move failed at `at`: the next try waits a minute. */
  failed(at: Date): void {
    this.#retryAt = at.getTime() + 60_000;
  }

  /** The log's line for a move to the next node, before `moved` records it. */
  moveLine(slow: SlowNode): string {
    const node = `${this.#reallocations + 2} of ${MAX_REALLOCATIONS + 1}`;
    return `Pod ${this.#id} moves to another node (${node}): ${this.#why(slow)}.`;
  }

  /** The message of a start that ran out of nodes. */
  exhausted(slow: SlowNode): string {
    const last =
      slow.progress === undefined
        ? `the last still downloading after ${elapsed(slow.downloadedMs)}`
        : `the last at ${percent(slow.progress)} after ${elapsed(slow.downloadedMs)}`;
    return `Pod ${this.#id} found no node that downloads its image fast enough: ${this.#reallocations + 1} nodes, ${last}.`;
  }

  #why(slow: SlowNode): string {
    const size = `${(this.#imageBytes / 1e9).toFixed(1)} GB`;
    const allowed = elapsed(this.budgetMs);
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

/** What a pod does in each phase, in the log's lines and a failed start's message. */
const DOING: Record<PodPhase, string> = {
  allocating: "waiting for a machine",
  downloading: "downloading its image",
  creating: "creating its container",
  running: "running its container",
  stopping: "stopping its container",
};

/** The phases a pod goes through to run, in order, whose lengths `PodPhases` measures. */
const TO_RUNNING = ["allocating", "downloading", "creating", "running"] as const;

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
 * (`Pod.phase`), as Salad (decision 27 of the plan for generators): the lines to log, each phase's
 * length, and where a failed start ended. A provider that says nothing, as Runpod, leaves it
 * empty: no line, no length, no words in a message.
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
  #createdAt: number | undefined;
  /** Each phase the reads showed, in order, and when it started. */
  readonly #segments: { phase: PodPhase; start: number }[] = [];
  #phase: PodPhase | undefined;
  /** How many times the reads showed the pod back to `allocating`, from another phase. */
  #moves = 0;
  /** How many times Codeman moved the pod to another node. */
  #reallocations = 0;
  #progress: number | undefined;
  /** The last read, in ms. */
  #readAt: number | undefined;
  /** When the image's progress was last logged, and at how much. */
  #logged: { at: number; progress: number } | undefined;
  /**
   * Each read that changed the phase or the progress, in ms since the creation, and each move to
   * another node, as a `note`.
   */
  readonly #history: HistoryEntry[] = [];
  /** How many reads the history left out between its first and its last ones. */
  #dropped = 0;

  constructor(id: string) {
    this.#id = id;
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

  /** The image's last progress seen, while the pod downloads it. */
  get pullingProgress(): number | undefined {
    return this.#phase === "downloading" ? this.#progress : undefined;
  }

  /**
   * Records one read of the pod, made at `at`, and gives the lines to log: a change of phase,
   * with the time since the pod's creation, but not a pod first seen already running; and, while
   * it downloads its image, the progress, at most once a minute unless it gained 10 points.
   */
  see(pod: Pod, at: Date): string[] {
    const now = at.getTime();
    this.#createdAt ??= pod.createdAt.getTime();
    this.#readAt = now;
    const { phase } = pod;
    if (phase === undefined) return [];
    const progress =
      phase === "downloading" && pod.pullingProgress !== undefined
        ? pod.pullingProgress
        : undefined;
    this.#record(now, phase, progress);
    if (phase !== this.#phase) {
      const first = this.#phase === undefined;
      const since = Math.min(now, pod.phaseSince?.getTime() ?? now);
      if (phase === "allocating" && !first) this.#moves++;
      this.#segments.push({ phase, start: since });
      this.#phase = phase;
      this.#progress = progress;
      this.#logged = phase === "downloading" ? { at: now, progress: progress ?? 0 } : undefined;
      if (first && phase === "running") return [];
      return [`Pod ${this.#id} is ${DOING[phase]}, ${this.#after(since)}.`];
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
      const end = next ? (follows(phase, next.phase) ? next.start : undefined) : this.#readAt;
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
    const doing = `${DOING[phase]}${progress === undefined ? "" : ` (${percent(progress)})`}`;
    if (how === "last") return `: it was last seen ${doing}`;
    return phase === "running"
      ? ": its container was running but did not serve yet"
      : `: it was still ${doing}`;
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
        `${(times[index] as string).padStart(width)}  ${read.note ?? read.phase}${read.progress === undefined ? "" : ` ${percent(read.progress)}`}`,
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
 * Whether `next` ends `phase` where it starts: the phase after it on the way to running, or
 * `allocating` again, the pod having left its node.
 */
function follows(phase: PodPhase, next: PodPhase): boolean {
  const index = (TO_RUNNING as readonly PodPhase[]).indexOf(phase);
  return next === "allocating" || (index >= 0 && TO_RUNNING[index + 1] === next);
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
 */
export async function waitUntilReady(
  host: Pick<PodHost, "get" | "reallocate">,
  id: string,
  ready: () => Promise<boolean>,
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
        }
      | undefined;
  },
): Promise<Pod> {
  const wait = options.wait ?? sleep;
  const now = options.now ?? (() => new Date());
  const interval = options.intervalMs ?? 10_000;
  const phases = new PodPhases(id);
  const { nodes } = options;
  const reallocate = host.reallocate?.bind(host);
  const slow =
    nodes?.moves && nodes.imageBytes !== undefined && reallocate
      ? new SlowNodes(id, nodes.imageBytes)
      : undefined;
  let timeout = { at: options.timeoutMs, length: options.timeoutMs };
  let allocation =
    options.allocationMs === undefined
      ? undefined
      : { at: options.allocationMs, length: options.allocationMs };
  /** How many times the deadlines counted again from a move. */
  let restarted = 0;
  const restart = (waited: number) => {
    if (!nodes) return;
    restarted++;
    timeout = { at: waited + nodes.timeoutMs, length: nodes.timeoutMs };
    allocation =
      nodes.allocationMs === undefined
        ? undefined
        : { at: waited + nodes.allocationMs, length: nodes.allocationMs };
  };
  const since = () => (restarted > 0 ? " of its last move to another node" : "");
  for (let waited = 0; ; waited += interval) {
    const pod = await host.get(id);
    if (!pod) throw new Error(`Pod ${id} no longer exists${phases.ending("last")}.`);
    const at = now();
    const moves = phases.moves;
    for (const line of phases.see(pod, at)) options.log?.(line);
    if (pod.status === "failed" || pod.status === "stopped" || pod.status === "terminated") {
      throw new Error(`Pod ${id} is ${pod.status}${phases.ending("last")}.`);
    }
    // Another task's pod, moved by its creator: its deadlines count again.
    if (nodes && !slow && phases.moves > moves && restarted < MAX_REALLOCATIONS) restart(waited);
    const tooSlow = slow?.see(pod, at);
    if (slow && tooSlow && reallocate) {
      if (slow.reallocations >= MAX_REALLOCATIONS) {
        throw new PodUnavailable(slow.exhausted(tooSlow));
      }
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
        restart(waited);
      }
    }
    if (pod.allocated === false && allocation !== undefined && waited >= allocation.at) {
      throw new PodUnavailable(
        `Pod ${id} got no machine within ${Math.round(allocation.length / 60_000)} minutes${since()}.`,
      );
    }
    if (pod.status === "running") {
      const served = await ready().catch((error: unknown) => {
        if (error instanceof PodStartFailure) throw error;
        return false;
      });
      if (served) return pod;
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
