import { createHash, randomBytes } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rm, stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { HOST_MEMORY_MARGIN_BYTES } from "../inference/generator-manifest.ts";
import type { GeneratorKind } from "../kinds.ts";
import { type FamilyProcess, killed, type Launch, lastOutput, readJson } from "./family.ts";
import type { ServedGenerator } from "./generators.ts";
import {
  cudaFailed,
  gibText,
  HOST_GPU,
  HOST_MEMORY,
  hostGpuText,
  hostMemoryBlame,
  hostMemoryRefusal,
  MEMORY_ESTIMATE,
  type MemoryRoom,
  roomText,
} from "./host.ts";
import type { RequestRecord } from "./usage.ts";

// Step 9 of the plan to generate images, video, audio and 3D on pods: the supervisor in the
// gateway. It takes the generators' jobs under the run token, holds them in one queue, runs them
// one at a time whatever their family (decision 36), starts each family's generator server on
// demand, and, when the pod's services swap, unloads the primary engine while a generator runs
// (decision 6). Each job is a request of its run, which the pod's split prices as today. See
// docs/inference/pods.md#generators-on-the-pod.

/** The generator a swap makes room for: its model, and the bytes of its files in the manifest. */
export interface GeneratorNeed {
  model: string;
  bytes: number;
}

/**
 * How a swap went, for an engine with more than one way (step 19 of the plan for generators):
 * vLLM sleeps, or stops and starts again; `reason` says why it restarted, when a rule or a failure
 * chose it.
 */
export interface SwapOutcome {
  way: "sleep" | "restart";
  reason?: string | undefined;
}

/** The pod's primary engine, as the supervisor swaps it out and back in. */
export interface Primary {
  /**
   * Frees the GPU for `next`: Ollama unloads its model, vLLM sleeps or stops. Called again before
   * a job of a larger generator while the primary is out, which only vLLM's sleep checks again.
   */
  unload(next?: GeneratorNeed): Promise<SwapOutcome | undefined> | Promise<void>;
  /** Serves the model again, as it did before. */
  load(): Promise<SwapOutcome | undefined> | Promise<void>;
  /**
   * Frees what it still holds of the host's memory while it is out, as a sleeping vLLM does;
   * undefined when it holds nothing. `load` starts it again.
   */
  stop?(reason: string): Promise<SwapOutcome | undefined>;
  /** Whether the pod has none, as one of generators only: there is nothing to swap out. */
  absent?: true;
}

/** The gateway's queue of completions, which waits while the generators have the GPU. */
export interface PrimaryQueue {
  /** Resolves once no completion is at the engine; completions wait from the call on. */
  hold(): Promise<void>;
  /** Completions go to the engine again. */
  release(): void;
}

/** The run a job's request came with, as the gateway authorized it. */
export interface GeneratorCaller {
  run: number;
  /** A new request record of the run, which the job's times fill in for the pod's split. */
  record(): RequestRecord;
}

/** The generator server's tasks, by the kind of model that serves each. */
const TASKS: Readonly<Record<string, GeneratorKind>> = {
  image: "image",
  edit: "image",
  video: "video",
  speech: "speech",
  music: "music",
  "3d": "3d",
};

/** The generator server's cap of each task's `timeout`, in seconds (its `tasks.TIMEOUTS`). */
const TIMEOUTS: Readonly<Record<string, number>> = {
  image: 600,
  edit: 600,
  video: 3600,
  speech: 900,
  music: 1800,
  "3d": 900,
};

/** The generator server's cap of a request, with its images in base64. */
const MAX_BODY_BYTES = 24 * 1024 * 1024;
/** The largest output the gateway keeps: a stage contract's `max-file-bytes` cap (decision 9). */
export const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
/** Jobs of one run that may be queued or running at once. */
export const RUN_PENDING = 4;
/** Jobs that may wait across the pod. */
export const MAX_QUEUED = 16;
/** Finished jobs a run keeps, its oldest deleted first, and how long each is kept. */
export const RUN_KEPT = 16;
export const KEEP_MS = 60 * 60_000;
/** Beyond its own timeout, the time a job's swap and its model's load may take. */
const LOAD_GRACE_MS = 20 * 60_000;
/** A family whose server stops this many times in `CRASH_WINDOW_MS` serves no more jobs. */
const CRASHES = 3;
const CRASH_WINDOW_MS = 30 * 60_000;
/** How long a family's server may take to stop before its GPU is asked again. */
const STOP_MS = 35_000;
/** How long a job waits for the reading of the memory before it, which its measures start from. */
const BEFORE_MS = 1_000;
/**
 * How long a cancelled or late job may go on in its server, up to its pipeline's next step, before
 * the server is stopped so that the next job starts, when the services coexist.
 */
const SETTLE_MS = 60_000;
/** Polls of a running job that may fail in a row before the job fails. */
const POLL_FAILURES = 5;

const JOB_PATH = /^\/generators\/jobs\/([0-9a-f]{32})(\/output)?$/;

type JobState = "queued" | "running" | "succeeded" | "failed" | "cancelled";
const FINAL = new Set<JobState>(["succeeded", "failed", "cancelled"]);

interface Job {
  id: string;
  run: number;
  model: string;
  task: string;
  family: string;
  /** The request's JSON, as the generator server validated it. */
  body: string;
  /** Its `timeout`, in seconds, as asked or the task's cap. */
  timeout: number;
  state: JobState;
  /**
   * A marker of its failure's cause: `host-memory` when the host's memory killed its server,
   * `host-gpu` when the host's GPU failed it.
   */
  errorCode?: string | undefined;
  created: number;
  started?: number | undefined;
  finished?: number | undefined;
  progress?: unknown;
  error?: string | undefined;
  output?: Record<string, unknown> | undefined;
  /** Where the gateway keeps its output, once it succeeded. */
  file?: string | undefined;
  record: RequestRecord;
  /** What the live checks read of it (`Measured`). */
  measured: JobMeasures;
  /** Aborted when it is deleted, or its run ends. */
  cancel: AbortController;
  /** Deleted: no route finds it, and its output goes once it ends. */
  deleted: boolean;
  /**
   * Waits for its generator's preparation, then for its family's server to check it: no job takes
   * its place before (`#next`).
   */
  preparing?: true | undefined;
}

/**
 * What the supervisor measures of a job, for the live checks (step 13 of the plan for generators):
 * the primary's unload it waited for, its server's start, its model's load as the generator server
 * reports it, its run, and the GPU's memory in use before it and at its peak, sampled at each poll;
 * then PyTorch's own peaks in the generator server, of the memory its tensors took and of what it
 * reserved for them (decision 35).
 *
 * `gpu_idle_mib` is what the family's process still holds on the GPU once the job ended and gave
 * its cache back (step 48): the GPU's memory then, less what others had before the job, which is
 * the memory before it less what the process held from its last job. So it is the process's whole
 * holding, whatever else is on the GPU, whether the job kept the model loaded before it or
 * unloaded it for its own; none when one of these is not known, as after a cancelled job. A failed
 * job's model is unloaded, so its figure is the process's without one. `host_memory_before_mib` and `host_memory_peak_mib` are the pod's host memory,
 * every process's, without the files' cache (`hostMemoryUsed` in host.ts), sampled with the GPU's.
 *
 * `host_memory_need_mib` and `host_memory_room_mib` are the last check of the host's memory before
 * the job (`#roomFor`), and `host_memory_action` the furthest it went to make room, when there was
 * none at first: idle servers stopped, the primary taken out, or the job refused.
 *
 * Times in seconds, memory in MiB.
 */
export interface JobMeasures {
  unload_s?: number;
  server_start_s?: number;
  load_s?: number;
  run_s?: number;
  gpu_before_mib?: number;
  gpu_peak_mib?: number;
  gpu_allocated_peak_mib?: number;
  gpu_reserved_peak_mib?: number;
  gpu_idle_mib?: number;
  host_memory_before_mib?: number;
  host_memory_peak_mib?: number;
  host_memory_need_mib?: number;
  host_memory_room_mib?: number;
  host_memory_action?: "servers-stopped" | "engine-out" | "refused";
}

/**
 * The last swap's measures: its way and why, for vLLM, the primary's unload and load, and the
 * GPU's memory after each.
 */
export interface SwapMeasures {
  way?: SwapOutcome["way"];
  reason?: string;
  unload_s?: number;
  gpu_after_unload_mib?: number;
  load_s?: number;
  gpu_after_load_mib?: number;
}

/** The `503`'s code of a failed family, by its failure's marker. */
const FAILED_CODES: Readonly<Record<string, string>> = {
  [HOST_MEMORY]: "host_memory",
  [MEMORY_ESTIMATE]: "memory_estimate",
};

/** The measured jobs `/admin/status` lists, the newest last. */
const MEASURED_JOBS = 16;

/**
 * What tells a generator server killed for the host's memory (decision 23 of the plan for
 * generators): the cgroup's OOM kills (`oomKills` in host.ts), read before each server starts
 * and after it is killed, and the pod's memory limit (`memoryLimit`), which the jobs' error names.
 * `askedGb`, the host memory the pod asked for (`hostMemoryAskGb`), tells whose fault it is: at or
 * above it, Codeman's estimate's (`hostMemoryBlame`).
 */
export interface HostMemoryReaders {
  kills: () => Promise<number | undefined>;
  limit: () => Promise<number | undefined>;
  askedGb?: number | undefined;
  /** What the pod may still take (`memoryRoom`), which each job is checked against. */
  room?: (() => Promise<MemoryRoom | undefined>) | undefined;
}

/** Why a server stopped, for its jobs and its family, and the cause's marker when one is known. */
interface Stopped {
  text: string;
  code?: string | undefined;
}

/**
 * Runs a family's GPU check again, in a new process (`recheckGeneratorsGpu` in generators.ts), and
 * gives why it failed; undefined when it passed.
 */
export type GpuCheck = (family: string) => Promise<string | undefined>;

/**
 * The pod's preparation of its generators, per run (`GeneratorsPreparation` in generators.ts):
 * what a run's kinds need downloads and installs once, in the background.
 */
export interface Preparer {
  /** Prepares what the generators of `kinds` need, unless a run asked for it already. */
  request(kinds: readonly string[]): unknown;
  /** Whether `model`'s generator may run now. */
  isReady(model: string): boolean;
  /**
   * Resolves once `model`'s generator is prepared, preparing it when no run asked for it; rejects
   * with why it cannot be, and its `code` when it has one.
   */
  ready(model: string): Promise<void>;
  /** Where each part stands, for `/admin/status`. */
  status(): Record<string, unknown>;
}

export interface SupervisorOptions {
  /** Whether the services swap: the primary unloads while a generator runs (decision 6). */
  swaps: boolean;
  /** How the supervisor tells that the host's memory killed a server; it cannot without. */
  hostMemory?: HostMemoryReaders | undefined;
  /** The GPU's memory in use, in MiB; undefined when it cannot be read, as without a GPU. */
  gpuMemory?: () => Promise<number | undefined>;
  /** The host's memory the pod uses, in bytes (`hostMemoryUsed`); undefined when unreadable. */
  hostMemoryUsed?: () => Promise<number | undefined>;
  /** Where the gateway keeps the jobs' outputs. */
  outputs: string;
  queue: PrimaryQueue;
  log: (message: string) => void;
  now?: () => number;
  pollMs?: number;
  settleMs?: number;
  wait?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

/** The generators' supervisor: see the comment at the top of this module. */
export class Supervisor {
  readonly #options: SupervisorOptions;
  readonly #now: () => number;
  #state: "preparing" | "ready" | "failed" = "preparing";
  #step = "starting";
  #failure: string | undefined;
  /** A marker of the failure's cause: `host-cuda` for the host's driver (decision 20). */
  #failureCode: string | undefined;
  #served: ServedGenerator[] = [];
  #launch: Launch | undefined;
  #gpuCheck: GpuCheck | undefined;
  /** What prepares the generators per run; without one, every generator is prepared. */
  #preparer: Preparer | undefined;
  /** The kinds the runs asked for before the generators were known. */
  readonly #requested = new Set<string>();
  #primary: Primary | undefined;
  /** Who has the GPU, when the services swap. */
  #gpu: "primary" | "generators" = "primary";
  /** Whether the services swap: the options', unless the primary could not start beside them. */
  #swaps: boolean;
  /** The GPU's total memory, in MiB, for the live checks; undefined until read. */
  #gpuTotalMib: number | undefined;
  readonly #jobs = new Map<string, Job>();
  /** The jobs waiting, of every family, oldest first. */
  readonly #queue: Job[] = [];
  readonly #processes = new Map<string, Promise<FamilyProcess>>();
  readonly #stopped = new WeakSet<FamilyProcess>();
  /**
   * The servers that ran a job, and so may hold GPU memory until they exit; one started only to
   * check jobs holds none, and a swap leaves it up.
   */
  readonly #used = new WeakSet<FamilyProcess>();
  readonly #crashes = new Map<string, number[]>();
  readonly #failedFamilies = new Map<string, string>();
  /** The cause's marker of a family's failure, when known: `host-memory`. */
  readonly #failedCodes = new Map<string, string>();
  /** The models whose files could not be prepared, each with why. */
  readonly #failedModels = new Map<string, string>();
  /** Each server's OOM kills before it started, and the model of its last job. */
  readonly #oomBefore = new WeakMap<FamilyProcess, Promise<number | undefined>>();
  readonly #serving = new WeakMap<FamilyProcess, string>();
  /** The model each server keeps loaded, from its last job when that succeeded. */
  readonly #loaded = new WeakMap<FamilyProcess, string>();
  /** Why each server stopped, worked out once. */
  readonly #whyStopped = new WeakMap<FamilyProcess, Promise<Stopped>>();
  /** The jobs taken from the queue whose servers are not done with them (`#next`). */
  readonly #active = new Set<Job>();
  /** Whether the primary is out, or on its way out or back, for jobs (`#swapWorker`). */
  #swapping = false;
  /**
   * What each server held on the GPU once its last job ended, in MiB; undefined when it is not
   * known. A server without an entry ran no job, and holds nothing.
   */
  readonly #held = new WeakMap<FamilyProcess, number | undefined>();
  /** The jobs measured, the newest last, and the last swap's measures. */
  readonly #measured: (JobMeasures & { model: string; task: string })[] = [];
  #swap: SwapMeasures = {};
  /** The generator's bytes the primary's unload made room for, during a swap. */
  #madeRoom = 0;

  constructor(options: SupervisorOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
    this.#swaps = options.swaps;
  }

  /**
   * Whether the services swap. Set before the primary serves: the gateway swaps instead when the
   * primary cannot start beside the generators (step 26 of the plan for generators).
   */
  get swaps(): boolean {
    return this.#swaps;
  }

  set swaps(swaps: boolean) {
    if (this.#primary) throw new Error("The services' sharing is set before the primary serves.");
    this.#swaps = swaps;
  }

  /** The GPU's total memory, in MiB, which `/admin/status` reports with the measures. */
  set gpuTotalMib(mib: number) {
    this.#gpuTotalMib = mib;
  }

  /** What the third stage is doing, for the status. */
  set step(text: string) {
    this.#step = text;
  }

  /**
   * The generators are known: jobs are taken, each family's server starts on demand. `gpuCheck`,
   * on a GPU only, is asked after a job's CUDA error. With `preparer`, each generator downloads
   * once a run asks for its kind, and its jobs wait for it; without, all are prepared already.
   */
  ready(
    served: readonly ServedGenerator[],
    launch: Launch,
    gpuCheck?: GpuCheck,
    preparer?: Preparer,
  ): void {
    this.#served = [...served];
    this.#launch = launch;
    this.#gpuCheck = gpuCheck;
    this.#preparer = preparer;
    this.#state = "ready";
    this.#step = "ready";
    if (preparer && this.#requested.size > 0) preparer.request([...this.#requested]);
    this.#requested.clear();
    this.#pump();
  }

  /**
   * A run opened that may use the generators of `kinds` (decision 5 of the plan for media stages
   * in teams): what they need starts preparing, in the background, unless a run asked for it.
   */
  prepare(kinds: readonly string[]): void {
    if (kinds.length === 0 || this.#state === "failed") return;
    if (this.#preparer) this.#preparer.request(kinds);
    else if (this.#state === "preparing") for (const kind of kinds) this.#requested.add(kind);
  }

  /** A model's files could not be prepared: its jobs fail, and new ones get `503`. */
  failModel(model: string, failure: string): void {
    this.#failedModels.set(model, failure);
    this.#options.log(`${model} serves no jobs: ${failure}`);
    for (const job of this.#queue.filter((one) => one.model === model)) {
      this.#queue.splice(this.#queue.indexOf(job), 1);
      this.#finish(job, "failed", `${model} failed: ${failure}`);
    }
  }

  /**
   * The third stage failed: the generators never serve, and the primary goes on. `code` marks a
   * cause the callers tell apart: `host-cuda` when the host's driver is too old.
   */
  fail(reason: string, code?: string): void {
    this.#state = "failed";
    this.#failure = reason;
    this.#failureCode = code;
    this.#options.log(`The generators will not serve: ${reason}`);
    for (const job of this.#queue.splice(0)) this.#finish(job, "failed", reason, code);
  }

  /** The primary serves: jobs may run, and swap it out when the services swap. */
  set primary(primary: Primary) {
    this.#primary = primary;
    this.#pump();
  }

  /** The supervisor's state, for `/admin/status`. */
  status(): Record<string, unknown> {
    const jobs = [...this.#jobs.values()];
    return {
      state: this.#state,
      step: this.#step,
      ...(this.#failure ? { failure: this.#failure } : {}),
      ...(this.#failureCode ? { failureCode: this.#failureCode } : {}),
      swaps: this.#swaps,
      ...(this.#swaps || this.#gpu === "generators" ? { gpu: this.#gpu } : {}),
      models: this.#served.map(({ model, kind, family }) => ({ model, kind, family })),
      families: [...this.#processes.keys()],
      ...(this.#failedFamilies.size > 0
        ? { failedFamilies: Object.fromEntries(this.#failedFamilies) }
        : {}),
      ...(this.#failedModels.size > 0
        ? { failedModels: Object.fromEntries(this.#failedModels) }
        : {}),
      ...(this.#preparer ? { preparation: this.#preparer.status() } : {}),
      queued: this.#queue.length,
      running: jobs.filter((job) => job.state === "running").length,
      measured: {
        jobs: [...this.#measured],
        swap: { ...this.#swap },
        ...(this.#gpuTotalMib === undefined ? {} : { gpu_total_mib: this.#gpuTotalMib }),
      },
    };
  }

  /** Stops every family's server, as when the pod terminates. */
  async stop(): Promise<void> {
    for (const job of [...this.#jobs.values()]) this.#delete(job);
    await Promise.all([...this.#processes.keys()].map((family) => this.#stopFamily(family)));
  }

  /** Cancels and deletes the jobs of a run that ended or stopped: its token opens nothing now. */
  endRun(run: number): void {
    for (const job of [...this.#jobs.values()]) if (job.run === run) this.#delete(job);
  }

  /**
   * Serves a generators route for an authorized run:
   *
   * - `GET /generators`: the state and the models served;
   * - `POST /generators/jobs`: a job, checked by the family's server, then queued;
   * - `GET /generators/jobs/<id>` and `DELETE /generators/jobs/<id>`;
   * - `GET /generators/jobs/<id>/output`: the output, streamed from the gateway's copy.
   */
  async handle(
    caller: GeneratorCaller,
    request: IncomingMessage,
    response: ServerResponse,
    path: string,
  ): Promise<void> {
    this.#sweep();
    const method = request.method ?? "GET";
    if (path === "/generators" && method === "GET") {
      return send(response, 200, {
        state: this.#state,
        ...(this.#state === "ready" ? {} : { step: this.#step }),
        ...(this.#failure ? { failure: this.#failure } : {}),
        ...(this.#failureCode ? { failureCode: this.#failureCode } : {}),
        swaps: this.#swaps,
        models: this.#served.map(({ model, kind }) => ({ model, kind })),
      });
    }
    if (path === "/generators/jobs" && method === "POST")
      return this.#submit(caller, request, response);
    const match = JOB_PATH.exec(path);
    const job = match ? this.#jobs.get(match[1] as string) : undefined;
    if (!match) return send(response, 404, error("Not found."));
    if (!job || job.run !== caller.run) return send(response, 404, error("No such job."));
    if (match[2]) {
      if (method !== "GET") return send(response, 405, error("Method not allowed."));
      return this.#output(job, response);
    }
    if (method === "GET") return send(response, 200, describe(job));
    if (method === "DELETE") {
      this.#delete(job);
      return send(response, 200, { deleted: job.id });
    }
    return send(response, 405, error("Method not allowed."));
  }

  async #submit(
    caller: GeneratorCaller,
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    if (this.#state !== "ready") {
      const preparing = this.#state === "preparing";
      return send(
        response,
        503,
        error(
          preparing
            ? `The generators are not ready yet: ${this.#step}.`
            : `The generators failed: ${this.#failure}`,
          preparing
            ? "generators_preparing"
            : this.#failureCode === "host-cuda"
              ? "host_cuda"
              : "generators_failed",
        ),
      );
    }
    const text = await readBody(request, MAX_BODY_BYTES);
    if (text === undefined) {
      return send(response, 413, error(`The body is larger than ${MAX_BODY_BYTES} bytes.`));
    }
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      body = undefined;
    }
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return send(response, 400, error("The body must be a JSON object."));
    }
    const { model, task, timeout } = body as Record<string, unknown>;
    const served = this.#served.find((one) => one.model === model);
    if (!served) {
      const names = this.#served.map((one) => one.model).join(", ");
      return send(response, 404, error(`\`model\` is not served here; it serves ${names}.`));
    }
    if (typeof task !== "string" || TASKS[task] !== served.kind) {
      const tasks = Object.keys(TASKS).filter((one) => TASKS[one] === served.kind);
      return send(response, 400, error(`\`task\` must be ${tasks.join(" or ")} for this model.`));
    }
    const failed = this.#failedFamilies.get(served.family);
    if (failed) {
      return send(
        response,
        503,
        error(
          `The ${served.family} generators failed: ${failed}`,
          FAILED_CODES[this.#failedCodes.get(served.family) ?? ""],
        ),
      );
    }
    const failedModel = this.#failedModels.get(served.model);
    if (failedModel) {
      return send(
        response,
        503,
        error(`${served.model} failed: ${failedModel}`, "generators_failed"),
      );
    }
    const pending = [...this.#jobs.values()].filter(
      (job) => job.run === caller.run && !FINAL.has(job.state),
    );
    if (pending.length >= RUN_PENDING) {
      return send(
        response,
        429,
        error(`This run has ${RUN_PENDING} jobs queued or running already.`),
      );
    }
    if (this.#queue.length >= MAX_QUEUED) {
      return send(response, 429, error(`${MAX_QUEUED} jobs wait already; try again later.`));
    }
    // A generator no run prepared yet: the job waits for it, and is checked then (`#prepared`).
    const preparing = this.#preparer !== undefined && !this.#preparer.isReady(served.model);
    if (!preparing) {
      // The family's server checks the parameters now, so a bad one never waits for a swap.
      const refused = await this.#check(served.family, text);
      if (refused) {
        return send(response, refused.status, error(refused.reason));
      }
    }
    const now = this.#now();
    const record = caller.record();
    record.start = now;
    const job: Job = {
      id: randomBytes(16).toString("hex"),
      run: caller.run,
      model: served.model,
      task,
      family: served.family,
      body: text,
      timeout: typeof timeout === "number" ? timeout : (TIMEOUTS[task] ?? 600),
      state: "queued",
      created: now,
      record,
      measured: {},
      cancel: new AbortController(),
      deleted: false,
      ...(preparing ? { preparing: true as const } : {}),
    };
    this.#jobs.set(job.id, job);
    this.#queue.push(job);
    if (preparing) void this.#prepared(job);
    this.#pump();
    response.writeHead(202, {
      "Content-Type": "application/json",
      Location: `/generators/jobs/${job.id}`,
    });
    response.end(JSON.stringify(describe(job)));
  }

  /**
   * Has the family's server check a job's parameters (`POST /validate`), twice at most, since a swap
   * may stop the server between its start and the check. Gives the refusal's status and reason, or
   * undefined when the job may run.
   */
  async #check(
    family: string,
    text: string,
  ): Promise<{ status: number; reason: string } | undefined> {
    let checked: { status: number; value: unknown } | undefined;
    for (let attempt = 1; !checked; attempt++) {
      try {
        const server = await this.#process(family);
        checked = await readJson(await server.request("POST", "/validate", text));
      } catch (failure) {
        if (attempt < 2) continue;
        return {
          status: 503,
          reason: `The ${family} generator server could not check the job: ${message(failure)}`,
        };
      }
    }
    if (checked.status === 200) return undefined;
    const reason = (checked.value as { error?: unknown } | null)?.error;
    return {
      status: checked.status >= 400 && checked.status < 500 ? checked.status : 502,
      reason: typeof reason === "string" ? reason : "The generator server refused the job.",
    };
  }

  /**
   * Waits for a job's generator to be prepared, which asks for it when no run did, then has its
   * family's server check it; the job then takes its place in the queue, or fails with why.
   */
  async #prepared(job: Job): Promise<void> {
    try {
      await this.#preparer?.ready(job.model);
    } catch (failure) {
      const code = (failure as { code?: unknown }).code;
      this.#unqueue(job);
      return this.#finish(
        job,
        "failed",
        `${job.model} could not be prepared: ${message(failure)}`,
        typeof code === "string" ? code : undefined,
      );
    }
    if (FINAL.has(job.state)) return;
    const refused = await this.#check(job.family, job.body);
    if (FINAL.has(job.state)) return;
    if (refused) {
      this.#unqueue(job);
      return this.#finish(job, "failed", refused.reason);
    }
    job.preparing = undefined;
    this.#pump();
  }

  /** Takes a job from the queue, when it is there. */
  #unqueue(job: Job): void {
    const at = this.#queue.indexOf(job);
    if (at >= 0) this.#queue.splice(at, 1);
  }

  /** Whether a job waits that may take its place now. */
  #waiting(): Job[] {
    return this.#queue.filter((job) => !job.preparing);
  }

  /** Streams a succeeded job's output from the gateway's copy. */
  async #output(job: Job, response: ServerResponse): Promise<void> {
    if (job.state !== "succeeded" || !job.file) {
      return send(response, 409, error(`The job is ${job.state}.`));
    }
    const size = (await stat(job.file)).size;
    response.writeHead(200, {
      "Content-Type": String(job.output?.media_type ?? "application/octet-stream"),
      "Content-Length": String(size),
      "Cache-Control": "no-store",
    });
    await new Promise<void>((resolve, reject) => {
      const stream = createReadStream(job.file as string);
      stream.once("error", reject);
      response.once("close", resolve);
      stream.pipe(response);
    });
  }

  /** Starts the jobs that may run now, beside the primary or in its place. */
  #pump(): void {
    if (this.#state !== "ready" || !this.#primary) return;
    if (this.#swaps) {
      void this.#swapWorker();
      return;
    }
    for (let job = this.#next(); job; job = this.#next()) void this.#runBeside(job);
  }

  /**
   * Takes the next job from the queue, or nothing while none may start: the only place that
   * decides whether a job starts now. One runs at a time on the pod, whatever its family, the
   * oldest first (decision 36): PyTorch's cache in one family's process may grow into all the
   * memory left, which another's job could not take back. Whoever takes a job removes it from
   * `#active` once its server is done with it.
   */
  #next(): Job | undefined {
    if (this.#active.size > 0) return undefined;
    // A job that waits for its generator's preparation keeps its place, and lets the others by.
    const job = this.#waiting()[0];
    if (!job) return undefined;
    this.#unqueue(job);
    this.#active.add(job);
    return job;
  }

  /**
   * Runs a job beside the primary, then lets the next one start, however it ended. The primary
   * serves again first when the host's memory had no room for both (`#roomFor`).
   */
  async #runBeside(job: Job): Promise<void> {
    try {
      await this.#run(job);
      await this.#settle(job.family);
    } finally {
      if (this.#gpu === "generators") await this.#toPrimary();
      this.#active.delete(job);
      this.#pump();
    }
  }

  /**
   * Waits until a family's server runs no job: a cancelled or late one, finished for its caller,
   * goes on until its pipeline's next step, with its memory. One that goes on too long loses its
   * server, which the family's next job starts again.
   */
  async #settle(family: string): Promise<void> {
    const started = this.#processes.get(family);
    const server = await started?.catch(() => undefined);
    if (!server) return;
    let gone = false;
    void server.exited.then(() => {
      gone = true;
    });
    const never = new AbortController().signal;
    const limit = this.#options.settleMs ?? SETTLE_MS;
    const deadline = this.#now() + limit;
    for (;;) {
      const health = await server
        .request("GET", "/health", undefined, AbortSignal.timeout(limit))
        .then(readJson)
        .catch(() => undefined);
      if (gone) {
        // The next job starts a new one.
        if (this.#processes.get(family) === started) this.#processes.delete(family);
        return;
      }
      const jobs = (health?.value as { jobs?: { queued?: unknown; running?: unknown } } | undefined)
        ?.jobs;
      if (health?.status === 200 && jobs?.queued === 0 && jobs.running === 0) return;
      if (this.#now() >= deadline) break;
      await this.#wait(this.#options.pollMs ?? 1_000, never, server);
    }
    this.#options.log(
      `The ${family} generator server still runs a job that ended ${limit / 1000} s ago: it stops, for the next job.`,
    );
    await this.#stopFamily(family);
  }

  /**
   * Runs the jobs one at a time, the oldest first, with the GPU to themselves: the primary
   * unloads before the first, each family's server stops before another's job and after the
   * last, and the primary loads again once none waits.
   */
  async #swapWorker(): Promise<void> {
    if (this.#swapping) return;
    this.#swapping = true;
    try {
      for (let job = this.#next(); job; job = this.#next()) {
        try {
          await this.#runSwapped(job);
        } finally {
          this.#active.delete(job);
        }
      }
      if (this.#gpu === "generators") await this.#toPrimary();
    } finally {
      this.#swapping = false;
    }
    // A job that came while the primary loaded again.
    if (this.#waiting().length > 0) this.#pump();
  }

  /** Runs a job with the GPU to itself, the primary and the other families' servers out of it. */
  async #runSwapped(job: Job): Promise<void> {
    // The job that needs the GPU pays for the swap.
    job.record.forwarded ??= this.#now();
    if (this.#gpu === "primary") {
      const unload = await this.#toGenerators(job);
      if (unload !== undefined) job.measured.unload_s = unload;
    }
    for (const family of [...this.#processes.keys()]) {
      if (family !== job.family) await this.#stopFamily(family, true);
    }
    const need = this.#need([job]);
    if (need && need.bytes > this.#madeRoom) await this.#moreRoom(need);
    await this.#run(job);
    if (this.#waiting()[0]?.family !== job.family) await this.#stopFamily(job.family, true);
  }

  /**
   * Makes sure that the host's memory holds a job's generator before its server gets the job, in
   * every mode and beside any engine (decision 39 of the plan for generators), so that no job
   * loads into a memory the kernel would then take back by killing a process. The need is its
   * files and `HOST_MEMORY_MARGIN_BYTES`, or the margin alone when its server has it loaded.
   *
   * Without room, it frees what it can and reads the room again after each, so nothing is counted
   * by guess: its family's server when that holds another model, which would be unloaded anyway;
   * the other families' idle servers; then the primary, taken out for this job when the services
   * coexist, or stopped when it sleeps. Gives why the job must fail when the room still falls
   * short, and undefined when the job may go on, as when the room cannot be read.
   */
  async #roomFor(job: Job): Promise<Stopped | undefined> {
    const readers = this.#options.hostMemory;
    if (!readers?.room) return undefined;
    const { model, family } = job;
    const files = this.#served.find((one) => one.model === model)?.bytes ?? 0;
    const serverOf = async (one: string) => this.#processes.get(one)?.catch(() => undefined);
    const loadedBy = async (one: string) => {
      const server = await serverOf(one);
      return server && this.#loaded.get(server);
    };
    /** What the job needs against the room, when it falls short. */
    const short = async (): Promise<string | undefined> => {
      const room = await readers.room?.().catch(() => undefined);
      if (!room) {
        this.#options.log(`The host's free memory could not be read: ${model} runs unchecked.`);
        return undefined;
      }
      const loaded = (await loadedBy(family)) === model;
      const need = (loaded ? 0 : files) + HOST_MEMORY_MARGIN_BYTES;
      job.measured.host_memory_need_mib = mib(need) as number;
      job.measured.host_memory_room_mib = mib(room.bytes) as number;
      const margin = `a margin of ${gibText(HOST_MEMORY_MARGIN_BYTES)} GiB`;
      const what = loaded
        ? `it is loaded, and ${margin} takes ${gibText(need)} GiB`
        : `its files (${gibText(files)} GiB) and ${margin} take ${gibText(need)} GiB`;
      const sum = `${what}, and ${roomText(room)}`;
      if (need > room.bytes) return sum;
      this.#options.log(`The host's memory holds ${model}: ${sum}.`);
      return undefined;
    };
    let sum = await short();
    if (sum === undefined) return undefined;
    const others = [...this.#processes.keys()].filter((one) => one !== family);
    const own = (await loadedBy(family)) === model ? [] : [family];
    for (const one of [...own, ...others]) {
      const server = await serverOf(one);
      // One that only checked jobs holds no model.
      if (!server || !this.#used.has(server)) continue;
      this.#options.log(
        `The host's memory has no room for ${model}: ${sum}. The idle ${one} generator server stops.`,
      );
      await this.#stopFamily(one, true);
      job.measured.host_memory_action = "servers-stopped";
      sum = await short();
      if (sum === undefined) return undefined;
    }
    const primary = this.#primary;
    if (primary && !primary.absent) {
      if (this.#gpu === "primary") {
        this.#options.log(
          `The host's memory has no room for ${model} beside the primary: ${sum}. The primary goes out for this job.`,
        );
        const unload = await this.#toGenerators(job);
        if (unload !== undefined) job.measured.unload_s = unload;
        job.measured.host_memory_action = "engine-out";
        sum = await short();
        if (sum === undefined) return undefined;
      }
      const stopped = await primary
        .stop?.(`the host's memory has no room for ${model}: ${sum}`)
        .catch((failure: unknown) => {
          this.#options.log(`Could not stop the primary: ${message(failure)}.`);
          return undefined;
        });
      if (stopped) {
        this.#swap = { ...this.#swap, ...wayOf(stopped) };
        job.measured.host_memory_action = "engine-out";
        sum = await short();
        if (sum === undefined) return undefined;
      }
    }
    job.measured.host_memory_action = "refused";
    const limit = await readers.limit().catch(() => undefined);
    return hostMemoryRefusal(model, sum, limit, readers.askedGb);
  }

  /** The largest generator of `jobs`, by its files' bytes. */
  #need(jobs: readonly Job[]): GeneratorNeed | undefined {
    let need: GeneratorNeed | undefined;
    for (const job of jobs) {
      const bytes = this.#served.find((one) => one.model === job.model)?.bytes ?? 0;
      if (!need || bytes > need.bytes) need = { model: job.model, bytes };
    }
    return need;
  }

  /** Swaps the primary out for `job`, and gives the seconds its unload took. */
  async #toGenerators(job: Job): Promise<number | undefined> {
    const started = this.#now();
    await this.#options.queue.hold();
    this.#gpu = "generators";
    // Room for the largest generator waiting once the completions ended; a larger one that comes
    // later asks again (`#moreRoom`).
    const next = this.#need([job, ...this.#waiting()]);
    this.#madeRoom = next?.bytes ?? 0;
    try {
      const unloading = this.#now();
      const outcome = (await this.#primary?.unload(next)) ?? undefined;
      const unload = seconds(unloading, this.#now());
      this.#swap = {
        ...wayOf(outcome),
        unload_s: unload,
        gpu_after_unload_mib: await this.#gpuMemory(),
      };
      this.#options.log(
        `Unloaded the primary for the generators in ${((this.#now() - started) / 1000).toFixed(0)} s${outcome ? `, by ${outcome.way === "sleep" ? "sleeping" : "stopping it"}` : ""}.`,
      );
      return unload;
    } catch (failure) {
      this.#options.log(
        `Could not unload the primary: ${message(failure)}; the generators run anyway.`,
      );
      return undefined;
    }
  }

  /** Asks the primary, out already, for room for a larger generator than its unload made. */
  async #moreRoom(next: GeneratorNeed): Promise<void> {
    this.#madeRoom = next.bytes;
    try {
      const outcome = (await this.#primary?.unload(next)) ?? undefined;
      if (outcome) this.#swap = { ...this.#swap, ...wayOf(outcome) };
    } catch (failure) {
      this.#options.log(`Could not make more room for ${next.model}: ${message(failure)}.`);
    }
  }

  /** The GPU's memory in use, in MiB, or undefined when it cannot be read. */
  async #gpuMemory(): Promise<number | undefined> {
    try {
      return (await this.#options.gpuMemory?.()) ?? undefined;
    } catch {
      return undefined;
    }
  }

  /** The GPU's memory in use and the host's the pod uses, in MiB, each undefined when unread. */
  async #memory(): Promise<{ gpu: number | undefined; host: number | undefined }> {
    const host = async () => mib(await this.#options.hostMemoryUsed?.());
    const [gpu, used] = await Promise.all([this.#gpuMemory(), host().catch(() => undefined)]);
    return { gpu, host: used };
  }

  async #toPrimary(): Promise<void> {
    await Promise.all([...this.#processes.keys()].map((family) => this.#stopFamily(family, true)));
    const started = this.#now();
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const outcome = (await this.#primary?.load()) ?? undefined;
        // A restart instead of a wake-up names its way and its reason.
        if (outcome?.way === "restart") this.#swap = { ...this.#swap, ...wayOf(outcome) };
        this.#swap.load_s = seconds(started, this.#now());
        this.#swap.gpu_after_load_mib = await this.#gpuMemory();
        this.#options.log(
          `Loaded the primary again in ${((this.#now() - started) / 1000).toFixed(0)} s.`,
        );
        break;
      } catch (failure) {
        this.#options.log(`Could not load the primary again (try ${attempt}): ${message(failure)}`);
      }
    }
    this.#gpu = "primary";
    this.#options.queue.release();
  }

  /** A family's server, started when it is not running. */
  #process(family: string): Promise<FamilyProcess> {
    let started = this.#processes.get(family);
    if (started) return started;
    const launch = this.#launch;
    if (!launch) return Promise.reject(new Error("the generators are not ready"));
    // Read before the server starts: a count that rises by its end tells the OOM killer killed it.
    const before = this.#options.hostMemory?.kills().catch(() => undefined);
    started = launch(family);
    this.#processes.set(family, started);
    started.then(
      (server) => {
        if (before) this.#oomBefore.set(server, before);
        void server.exited.then(async () => this.#exited(family, server, await this.#why(server)));
      },
      (failure: unknown) => {
        if (this.#processes.get(family) === started) this.#processes.delete(family);
        this.#crashed(family, message(failure));
      },
    );
    return started;
  }

  #exited(family: string, server: FamilyProcess, why: Stopped): void {
    const current = this.#processes.get(family);
    void current?.then((one) => {
      if (one === server && this.#processes.get(family) === current) this.#processes.delete(family);
    });
    if (this.#stopped.has(server)) return;
    this.#options.log(why.text);
    this.#crashed(family, why.text, why.code);
  }

  /**
   * Why a server stopped, once it did: when it was killed (`killed` in family.ts) and the cgroup's
   * OOM kills rose since it started, the host's memory, marked `HOST_MEMORY` (decision 23 of the
   * plan for generators), or `MEMORY_ESTIMATE` when the host gave what the pod asked for (step
   * 41). Otherwise its end, its signal first and, when killed, a short excerpt
   * of its output rather than its last lines, which loading fills with progress bars.
   */
  #why(server: FamilyProcess): Promise<Stopped> {
    let why = this.#whyStopped.get(server);
    if (!why) {
      why = (async (): Promise<Stopped> => {
        const end = await server.ended;
        const { family } = server;
        if (!killed(end)) return { text: `The ${family} generator server stopped: ${end.reason}` };
        const model = this.#serving.get(server);
        const readers = this.#options.hostMemory;
        const before = await this.#oomBefore.get(server);
        const after = await readers?.kills().catch(() => undefined);
        if (before !== undefined && after !== undefined && after > before) {
          const limit = await readers?.limit().catch(() => undefined);
          return hostMemoryBlame(model ?? `the ${family} generators`, limit, readers?.askedGb);
        }
        const how = end.signal ?? `code ${end.code}`;
        const output = lastOutput(end.lines);
        return {
          text: `The ${family} generator server was killed with ${how}${model ? ` while ${model} loaded or ran` : ""}${output ? `; its last output: ${output}` : "."}`,
        };
      })();
      this.#whyStopped.set(server, why);
    }
    return why;
  }

  /** Counts a server's unexpected end; too many in a while fail the family's jobs. */
  #crashed(family: string, reason: string, code?: string): void {
    const now = this.#now();
    const recent = [...(this.#crashes.get(family) ?? []), now].filter(
      (at) => now - at < CRASH_WINDOW_MS,
    );
    this.#crashes.set(family, recent);
    if (recent.length < CRASHES) return;
    this.retire(
      family,
      `its server stopped ${recent.length} times in ${CRASH_WINDOW_MS / 60_000} minutes, the last: ${reason}`,
      code,
    );
  }

  /**
   * A family serves no more jobs, for `failure`: its queued jobs fail with it, and new ones get
   * `503`. The others and the primary go on. A family whose server stops too often is retired so,
   * and one whose GPU check failed (`checkGeneratorsGpu` in generators.ts), before it serves.
   */
  retire(family: string, failure: string, code?: string): void {
    this.#failedFamilies.set(family, failure);
    if (code) this.#failedCodes.set(family, code);
    this.#options.log(`The ${family} generators serve no more jobs: ${failure}`);
    for (const job of this.#queue.filter((one) => one.family === family)) {
      this.#queue.splice(this.#queue.indexOf(job), 1);
      this.#finish(job, "failed", `The ${family} generators failed: ${failure}`, code);
    }
  }

  /** Stops a family's server; with `used`, only one that ran a job, which may hold the GPU. */
  async #stopFamily(family: string, used = false): Promise<void> {
    const started = this.#processes.get(family);
    if (!started) return;
    const server = await started.catch(() => undefined);
    if (!server || (used && !this.#used.has(server))) return;
    if (this.#processes.get(family) === started) this.#processes.delete(family);
    this.#stopped.add(server);
    await server.stop();
  }

  /** Runs a job on its family's server, from its submission to its output, or its end. */
  async #run(job: Job): Promise<void> {
    const signal = job.cancel.signal;
    if (signal.aborted) return this.#finish(job, "cancelled");
    if (this.#failedFamilies.has(job.family)) {
      return this.#finish(
        job,
        "failed",
        `The ${job.family} generators failed: ${this.#failedFamilies.get(job.family)}`,
        this.#failedCodes.get(job.family),
      );
    }
    job.record.forwarded ??= this.#now();
    const refused = await this.#roomFor(job);
    if (refused) return this.#finish(job, "failed", refused.text, refused.code);
    if (signal.aborted) return this.#finish(job, "cancelled");
    let server: FamilyProcess;
    try {
      const starting = this.#now();
      server = await this.#process(job.family);
      job.measured.server_start_s = seconds(starting, this.#now());
      this.#used.add(server);
    } catch (failure) {
      return this.#finish(
        job,
        "failed",
        `The ${job.family} generator server did not start: ${message(failure)}`,
      );
    }
    let ended: Stopped | undefined;
    void server.exited.then(async () => {
      ended = await this.#why(server);
    });
    // What the server loads now, which its end names.
    this.#serving.set(server, job.model);
    this.#loaded.delete(server);
    // Before the server has the job, which may take the GPU at once when its model is loaded; a
    // slow reading does not hold it.
    const reading = this.#memory();
    await Promise.race([
      reading,
      new Promise<void>((resolve) => setTimeout(resolve, BEFORE_MS).unref()),
    ]);
    let id: string;
    try {
      const submitted = await readJson(await server.request("POST", "/jobs", job.body));
      const value = submitted.value as { id?: unknown; error?: unknown } | null;
      if (submitted.status !== 202 || typeof value?.id !== "string") {
        const reason =
          typeof value?.error === "string" ? value.error : `it answered ${submitted.status}`;
        return this.#finish(job, "failed", `The generator server refused the job: ${reason}`);
      }
      id = value.id;
    } catch (failure) {
      const stopped = await this.#stoppedSoon(server);
      return stopped
        ? this.#finish(job, "failed", stopped.text, stopped.code)
        : this.#finish(
            job,
            "failed",
            `The generator server did not take the job: ${message(failure)}`,
          );
    }
    job.state = "running";
    job.started = this.#now();
    const before = await reading;
    if (before.gpu !== undefined) {
      job.measured.gpu_before_mib = job.measured.gpu_peak_mib = before.gpu;
    }
    if (before.host !== undefined) {
      job.measured.host_memory_before_mib = job.measured.host_memory_peak_mib = before.host;
    }
    // What the server held before this job; unknown from now on, until the job's end is read.
    const held = this.#held.has(server) ? this.#held.get(server) : 0;
    this.#held.set(server, undefined);
    const deadline = job.started + job.timeout * 1000 + LOAD_GRACE_MS;
    const forget = () =>
      server
        .request("DELETE", `/jobs/${id}`)
        .then(readJson)
        .catch(() => undefined);
    let failures = 0;
    for (;;) {
      if (ended !== undefined) return this.#finish(job, "failed", ended.text, ended.code);
      if (signal.aborted) {
        await forget();
        return this.#finish(job, "cancelled");
      }
      if (this.#now() > deadline) {
        await forget();
        return this.#finish(
          job,
          "failed",
          `The job ran past its ${job.timeout} s and the load's grace.`,
        );
      }
      let polled: Record<string, unknown> | undefined;
      try {
        const answer = await readJson(await server.request("GET", `/jobs/${id}`));
        if (answer.status !== 200) throw new Error(`it answered ${answer.status}`);
        polled = answer.value as Record<string, unknown>;
        failures = 0;
      } catch (failure) {
        if (++failures >= POLL_FAILURES && ended === undefined) {
          const stopped = await this.#stoppedSoon(server);
          if (stopped) return this.#finish(job, "failed", stopped.text, stopped.code);
          await forget();
          return this.#finish(
            job,
            "failed",
            `The generator server did not answer: ${message(failure)}`,
          );
        }
      }
      const used = await this.#memory();
      if (used.gpu !== undefined) {
        job.measured.gpu_peak_mib = Math.max(job.measured.gpu_peak_mib ?? 0, used.gpu);
      }
      if (used.host !== undefined) {
        job.measured.host_memory_peak_mib = Math.max(
          job.measured.host_memory_peak_mib ?? 0,
          used.host,
        );
      }
      if (polled) {
        // The server gives its cache back before it says that a job ended: this reading, after
        // its answer, is of what its process keeps.
        if (
          FINAL.has(polled.state as JobState) &&
          used.gpu !== undefined &&
          before.gpu !== undefined &&
          held !== undefined
        ) {
          const idle = Math.max(0, used.gpu - before.gpu + held);
          job.measured.gpu_idle_mib = idle;
          this.#held.set(server, idle);
        }
        job.progress = polled.progress;
        if (typeof polled.load_seconds === "number") job.measured.load_s = polled.load_seconds;
        const allocated = mib(polled.gpu_allocated_peak_bytes);
        if (allocated !== undefined) job.measured.gpu_allocated_peak_mib = allocated;
        const reserved = mib(polled.gpu_reserved_peak_bytes);
        if (reserved !== undefined) job.measured.gpu_reserved_peak_mib = reserved;
        const state = polled.state;
        if (state === "succeeded") {
          this.#loaded.set(server, job.model);
          try {
            await this.#keep(job, server, id, polled.output as Record<string, unknown>);
          } catch (failure) {
            await forget();
            return this.#finish(job, "failed", `Its output could not be kept: ${message(failure)}`);
          }
          await forget();
          return this.#finish(job, "succeeded");
        }
        if (state === "failed" || state === "cancelled") {
          await forget();
          const reason = typeof polled.error === "string" ? polled.error : undefined;
          if (state === "failed" && reason !== undefined && cudaFailed(reason)) {
            job.measured.run_s = seconds(job.started, this.#now());
            const failure = await this.#gpuFailure(job.family);
            if (failure !== undefined) {
              this.#options.log(`Job ${job.id} of ${job.model} failed with: ${reason}`);
              const text = hostGpuText(job.model, reason, failure);
              return this.#finish(job, "failed", text, HOST_GPU);
            }
          }
          return this.#finish(job, state, reason);
        }
      }
      await this.#wait(this.#options.pollMs ?? 1_000, signal, server);
    }
  }

  /**
   * Why the GPU fails after a job's CUDA error, or undefined when it works, or cannot be asked
   * (decision 34 of the plan for generators). The family's server stops first: CUDA serves nothing
   * more to a process it failed, and its memory could starve the check.
   */
  async #gpuFailure(family: string): Promise<string | undefined> {
    const check = this.#gpuCheck;
    if (!check) return undefined;
    try {
      // A process stuck in the driver may never end.
      await Promise.race([
        this.#stopFamily(family),
        new Promise<void>((resolve) => setTimeout(resolve, STOP_MS).unref()),
      ]);
      return await check(family);
    } catch (failure) {
      this.#options.log(`The GPU could not be asked again: ${message(failure)}`);
      return undefined;
    }
  }

  /** Why a server stopped, when it ends within a second, as after a failed request. */
  async #stoppedSoon(server: FamilyProcess): Promise<Stopped | undefined> {
    const ended = await Promise.race([
      server.exited.then(() => true),
      new Promise<false>((resolve) => setTimeout(() => resolve(false), 1_000).unref()),
    ]);
    return ended ? this.#why(server) : undefined;
  }

  /** Waits between polls, waking at once when the job is cancelled or its server stops. */
  async #wait(ms: number, signal: AbortSignal, server: FamilyProcess): Promise<void> {
    const wait =
      this.#options.wait ??
      ((delay: number, abort?: AbortSignal) =>
        new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, delay);
          abort?.addEventListener("abort", () => {
            clearTimeout(timer);
            resolve();
          });
        }));
    await Promise.race([wait(ms, signal), server.exited]);
  }

  /** Copies a succeeded job's output from its server, checking its size and SHA-256. */
  async #keep(
    job: Job,
    server: FamilyProcess,
    id: string,
    output: Record<string, unknown>,
  ): Promise<void> {
    const bytes = Number(output?.bytes);
    if (!Number.isSafeInteger(bytes) || bytes > MAX_OUTPUT_BYTES) {
      throw new Error(`it has ${output?.bytes} bytes, more than ${MAX_OUTPUT_BYTES}`);
    }
    const answer = await server.request("GET", `/jobs/${id}/output`);
    if (answer.statusCode !== 200) {
      answer.resume();
      throw new Error(`the server answered ${answer.statusCode}`);
    }
    await mkdir(this.#options.outputs, { recursive: true, mode: 0o700 });
    const file = join(this.#options.outputs, job.id);
    const hash = createHash("sha256");
    let size = 0;
    const out = createWriteStream(file, { mode: 0o600 });
    const closed = new Promise<void>((resolve, reject) => {
      out.once("close", resolve);
      out.once("error", reject);
    });
    try {
      for await (const chunk of answer as AsyncIterable<Buffer>) {
        size += chunk.length;
        if (size > MAX_OUTPUT_BYTES) throw new Error(`it is larger than ${MAX_OUTPUT_BYTES} bytes`);
        hash.update(chunk);
        if (!out.write(chunk))
          await new Promise<void>((resolve) => out.once("drain", () => resolve()));
      }
    } catch (failure) {
      answer.destroy();
      out.end();
      await closed.catch(() => {});
      await rm(file, { force: true });
      throw failure;
    }
    out.end();
    await closed;
    if (size !== bytes || hash.digest("hex") !== output.sha256) {
      await rm(file, { force: true });
      throw new Error("its bytes are not the ones the server described");
    }
    job.file = file;
    job.output = output;
  }

  #finish(job: Job, state: JobState, reason?: string | undefined, code?: string | undefined): void {
    if (FINAL.has(job.state)) return;
    job.state = state;
    job.error = state === "failed" ? (reason ?? "The job failed.").slice(0, 500) : undefined;
    job.errorCode = state === "failed" ? code : undefined;
    job.finished = this.#now();
    job.record.end ??= job.finished;
    if (job.started !== undefined) job.measured.run_s ??= seconds(job.started, job.finished);
    if (job.started !== undefined || job.measured.host_memory_action === "refused") {
      this.#measured.push({ model: job.model, task: job.task, ...job.measured });
      this.#measured.splice(0, Math.max(0, this.#measured.length - MEASURED_JOBS));
    }
    if (state === "failed") this.#options.log(`Job ${job.id} of ${job.model} failed: ${job.error}`);
    if (job.deleted) void this.#discard(job);
  }

  /** Deletes a job: no route finds it again; it is cancelled if it has not ended. */
  #delete(job: Job): void {
    job.deleted = true;
    this.#jobs.delete(job.id);
    const queued = this.#queue.indexOf(job);
    if (queued >= 0) {
      this.#queue.splice(queued, 1);
      this.#finish(job, "cancelled");
    } else if (!FINAL.has(job.state)) {
      job.cancel.abort();
    } else {
      void this.#discard(job);
    }
  }

  async #discard(job: Job): Promise<void> {
    if (job.file) await rm(job.file, { force: true });
    job.file = undefined;
  }

  /** Deletes the finished jobs past their hour, and those beyond each run's count. */
  #sweep(): void {
    const now = this.#now();
    const finished = [...this.#jobs.values()].filter((job) => FINAL.has(job.state));
    const byRun = new Map<number, Job[]>();
    for (const job of finished) {
      if (now - (job.finished ?? now) >= KEEP_MS) this.#delete(job);
      else byRun.set(job.run, [...(byRun.get(job.run) ?? []), job]);
    }
    for (const jobs of byRun.values()) {
      for (const job of jobs.slice(0, Math.max(0, jobs.length - RUN_KEPT))) this.#delete(job);
    }
  }
}

/** A job as its routes answer it, in the generator server's shape. */
function describe(job: Job): Record<string, unknown> {
  const at = (time: number | undefined) =>
    time === undefined ? null : new Date(time).toISOString();
  return {
    id: job.id,
    model: job.model,
    task: job.task,
    state: job.state,
    created_at: at(job.created),
    started_at: at(job.started),
    finished_at: at(job.finished),
    progress: job.progress ?? null,
    error: job.error ?? null,
    // The host, not the job, when `host-memory` or `host-gpu` (decisions 23 and 34 of the plan for
    // generators).
    ...(job.errorCode ? { error_code: job.errorCode } : {}),
    // Its generator downloads first: once a run asks for its kind, or its first job comes.
    ...(job.preparing ? { preparing: true } : {}),
    output: job.state === "succeeded" ? (job.output ?? null) : null,
  };
}

/**
 * The request's body, or undefined when it is larger than `max`: the rest is read and dropped up
 * to twice `max`, so that the caller gets its 413, and the connection is cut beyond.
 */
async function readBody(request: IncomingMessage, max: number): Promise<string | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > 2 * max) {
      request.destroy();
      return undefined;
    }
    if (size <= max) chunks.push(chunk);
  }
  return size > max ? undefined : Buffer.concat(chunks).toString("utf8");
}

function send(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  response.end(JSON.stringify(body));
}

function error(text: string, code?: string): { error: { message: string; code?: string } } {
  return { error: { message: `Codeman gateway: ${text}`, ...(code ? { code } : {}) } };
}

/** A swap's way and its reason, for its measures; nothing for a primary with one way. */
function wayOf(outcome: SwapOutcome | undefined): Pick<SwapMeasures, "way" | "reason"> {
  if (!outcome) return {};
  return { way: outcome.way, ...(outcome.reason ? { reason: outcome.reason } : {}) };
}

/** Bytes of the generator server's status, in MiB; undefined when it gives none. */
function mib(bytes: unknown): number | undefined {
  return typeof bytes === "number" ? Math.ceil(bytes / 2 ** 20) : undefined;
}

/** The seconds from `from` to `to`, in milliseconds, to the tenth. */
function seconds(from: number, to: number): number {
  return Math.round((to - from) / 100) / 10;
}

function message(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}
