import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { request as httpsRequest } from "node:https";
import type { AddressInfo } from "node:net";
import type { InferenceEngine } from "../inference/engine.ts";
import { type GeneratorKind, isKind } from "../kinds.ts";
import type { PodLog } from "./log.ts";
import type { FitReport } from "./pod.ts";
import type { PrimaryQueue, Supervisor } from "./supervisor.ts";
import {
  EventReader,
  type GatewayUsage,
  type KeptSpan,
  type Meter,
  meterCost,
  type PodRun,
  type PodSplit,
  type PodTime,
  partsCost,
  podSplit,
  type RequestRecord,
  requestTimes,
  summarize,
  type WorkerSample,
} from "./usage.ts";
import type { VllmFitReport } from "./vllm.ts";

/** The OpenAI-compatible routes the agent may call; nothing else reaches the engine. */
const ROUTES = new Set(["POST /v1/chat/completions", "POST /v1/completions", "GET /v1/models"]);
/** The routes whose requests the engine processes, which wait in the gateway's queue. */
const COMPLETIONS = new Set(["POST /v1/chat/completions", "POST /v1/completions"]);
/**
 * The route where a run's token reads its run's spend and limit (`RunSpend`), which the agent job
 * watches. Gateways from before it answer 404.
 */
export const RUN_ROUTE = "/run";
/**
 * The generators' routes, under a run's token, which the supervisor serves on a group's pod
 * (supervisor.ts); a pod without generators answers 404.
 */
const GENERATORS = /^\/generators(?:\/|$)/;
/** A task's issue number, as runs and releases name it. */
const TASK = /^\d{1,12}$/;
/** A group of runs that share a pod: the workflow run's ID and a hash of their settings. */
const GROUP = /^[\w.-]{1,100}$/;
/** A team's agent, by its stage's name. */
const AGENT = /^[a-z][a-z0-9-]{0,63}$/;
/** A prompt of a few hundred thousand tokens is a few megabytes of JSON. */
const MAX_BODY_BYTES = 32 * 1024 * 1024;
/** Below the 100 seconds after which Runpod's proxy drops a request that got no response. */
const KEEP_ALIVE_MS = 20_000;

export function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/**
 * What a pod's gateway runs as, which `/admin/status` reports: the Node.js version it runs on,
 * and the SHA-256 of the file it was started from. They prove what the bootstrap checked: Node.js
 * against `NODE_RELEASE`, and the gateway against its commit's (src/gateway/bootstrap.ts).
 */
export interface GatewayBuild {
  /** `process.version`, such as `v24.22.1`. */
  node: string;
  /** In hex; undefined when the file could not be read. */
  sha256: string | undefined;
}

/** The build of the gateway in `file`, hashed once, on Node.js `node`. */
export function gatewayBuild(file: string, node: string = process.version): GatewayBuild {
  try {
    return { node, sha256: createHash("sha256").update(readFileSync(file)).digest("hex") };
  } catch {
    return { node, sha256: undefined };
  }
}

/** Whether `token` hashes to `hash`, in constant time. */
export function matches(token: string | undefined, hash: string | undefined): boolean {
  if (!token || !hash) return false;
  const given = Buffer.from(sha256(token), "hex");
  const expected = Buffer.from(hash, "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** A run the gateway serves: who may call it, and what it may spend. */
export interface RunSettings {
  /** SHA-256, in hex, of the run's token. */
  tokenSha256: string;
  /** What the run may spend, in USD. */
  limit: number;
  meter: Meter;
  /** When the run's cost starts, in milliseconds since the epoch: a new pod's creation. */
  start: number;
  /** The task it works on, on a pod that serves several; none replaces every other run. */
  task?: string | undefined;
  /**
   * A team's agent, by its stage: the agents of one task run at once, each its own run, and a
   * run replaces only its own agent's, or a run of its task that names no agent (decision 35 of
   * the team mode plan). Absent outside teams.
   */
  agent?: string | undefined;
  /** The runs that share the pod, for those that come later to find it. */
  group?: string | undefined;
  /**
   * Whether the run's job signs its life with `GET /run`: once it signed, the gateway stops the run
   * after `aliveIdleMs` without a sign, instead of `runIdleMs` without a request (decisions 3 and
   * 7 of the plan to stop pods nobody uses sooner). Absent from older clients.
   */
  alive?: true | undefined;
  /**
   * The kinds of the generators the run's tools may use on the pod: a group's pod prepares them
   * once, in the background (decision 5 of the plan for media stages in teams). Absent from older
   * clients and from runs without tools there: nothing downloads for the run.
   */
  generatorKinds?: GeneratorKind[] | undefined;
}

/** A request on its way to the engine: an OpenAI-compatible route, such as `/v1/models`. */
export interface UpstreamRequest {
  method: string;
  path: string;
  body: string | undefined;
  /** Aborted when the agent stops waiting. */
  signal: AbortSignal;
}

/** The engine's answer; the gateway waits for it, and keeps a stream alive meanwhile. */
export interface UpstreamResponse {
  status: number;
  contentType: string | undefined;
  body: AsyncIterable<Uint8Array | string>;
}

/** How the gateway reaches the engine, when not by plain HTTP. */
export type Upstream = (request: UpstreamRequest) => Promise<UpstreamResponse>;

export interface GatewayOptions {
  /** The engine's OpenAI-compatible API, such as `http://127.0.0.1:11434/v1`. */
  upstream: string;
  /** Headers for the engine, such as a Serverless key. Never shown to the agent. */
  upstreamHeaders?: Record<string, string>;
  /** Reaches the engine instead of HTTP to `upstream`, such as through a provider's job queue. */
  send?: Upstream;
  engine: InferenceEngine;
  /** SHA-256, in hex, of the token that may manage runs over HTTP; none disables those routes. */
  adminSha256?: string | undefined;
  /** What a pod's gateway runs as, which the status reports; none outside a pod. */
  build?: GatewayBuild | undefined;
  /**
   * With worker samples: how long a request may wait while no worker starts or runs before
   * the run stops. Without it, a request waits as long as it takes.
   */
  noWorkerMs?: number | undefined;
  /** Told why, when the gateway stops serving the run before its end. */
  onStop?: (reason: string) => void;
  now?: () => number;
  keepAliveMs?: number;
  log?: (message: string) => void;
  /**
   * The pod's log, which `GET /admin/log` serves to the admin credential (log.ts); none outside a
   * pod, where the route answers 404. Each token the gateway matches is added to its secrets.
   */
  podLog?: Pick<PodLog, "text" | "addSecret"> | undefined;
}

/** How the gateway answers the requests of a run it stopped, from its stop on. */
interface Stop {
  status: number;
  code: string;
  message: string;
}

/** A spent run's answer: 402, which agents do not retry (docs/inference/self-hosted.md). */
const SPENT: Stop = {
  status: 402,
  code: "budget_exceeded",
  message: "This run's budget is spent.",
};

/** A run stopped for another reason: its silence, or no worker. */
function otherStop(message: string): Stop {
  return { status: 503, code: "run_stopped", message };
}

/** A run whose job gave no sign of life for `aliveIdleMs`: it has likely lost its job. */
const SILENT: Stop = otherStop("This run's job gave no sign of life for too long.");

/** Why the gateway stopped a run, as the reason its open requests are aborted with. */
class RunStopped extends Error {
  readonly stop: Stop;

  constructor(stop: Stop) {
    super(stop.message);
    this.stop = stop;
  }
}

/** A run as the gateway keeps it; ended runs stay, for the pod's split. */
interface Run extends RunSettings {
  id: number;
  task: string;
  /** When it started on the gateway; from `start` until then, it waited for the pod. */
  opened: number;
  active: boolean;
  /** When it ended or was stopped. */
  end?: number | undefined;
  stopped?: Stop | undefined;
  /** Whether its key job ended it (`endRun`), or a later run of its task replaced it. */
  closed?: boolean | undefined;
  records: RequestRecord[];
  /** Its worker samples, in order. */
  samples: WorkerSample[];
  /** Since when samples have seen no worker starting or running while a request waited. */
  noWorkerSince?: number | undefined;
  /** When it started, or its last request arrived or ended. */
  lastActivity: number;
  /** For a run that signs its life: when its job last read `GET /run`. */
  lastSign?: number | undefined;
  /** Its requests being forwarded, to abort when it stops. */
  open: Set<AbortController>;
}

/** A task's part of a pod, and who else is on it, as one of its runs ends. */
export interface PodShare {
  /** What the task's runs and the kept time it was given cost so far, in USD. */
  taskCost: number;
  /** Every task the pod served. */
  tasks: string[];
  /** The tasks with a run on the pod now, and those that keep it for their next run. */
  active: string[];
  keepers: string[];
}

/** What `GET /run` reports to the run's token: what the run spent of its limit, in USD. */
export interface RunSpend {
  cost: number;
  limit: number;
  /** Whether the gateway refuses the run's requests for its budget. */
  spent: boolean;
}

/** What `endRun` reports: the run's usage, and its task's part of the pod when it named one. */
export type EndedRun = GatewayUsage & { share?: PodShare | undefined };

/** A request waiting in the gateway's queue for a place at the engine. */
interface Waiter {
  /** Gives it its place: it is forwarded now. */
  grant: () => void;
}

/** The admin API's version, in `/admin/status`: 2 serves several runs at once; 1 lacks it. */
export const GATEWAY_VERSION = 2;

/**
 * Codeman's gateway, in front of an engine: it serves runs, each to whoever holds its token,
 * records each request, and stops serving a run once its budget is spent. In a pod it is reached
 * through the provider's public proxy, and serves the runs of several tasks at once, splitting
 * the pod's time among them; for Serverless the agent job runs it on the loopback, outside the
 * sandbox, for its one run. See docs/inference/self-hosted.md#the-gateway.
 */
export class Gateway {
  readonly #options: GatewayOptions;
  readonly #now: () => number;
  /** Every run, in the order they started. */
  readonly #runs: Run[] = [];
  /** When each task kept the pod between its runs. */
  readonly #kept: KeptSpan[] = [];
  #nextId = 1;
  /** The requests forwarded to the engine and not ended yet, which hold a place each. */
  #atEngine = 0;
  /** The requests waiting for a place, first come, first served. */
  readonly #queue: Waiter[] = [];
  #parallel: number | undefined;
  /**
   * The supervisor's hold on the engine while the generators have the GPU: completions wait in
   * the queue from its request on, and it is granted once none is at the engine.
   */
  #hold: { granted: boolean; grant: () => void } | undefined;
  /** The supervisor of a group's pod's generators; none on other pods. */
  generators: Supervisor | undefined;
  /** The group of runs that share the pod, as the last run that named one gave it. */
  group: string | undefined;
  /** The last time a request arrived or a run started or ended. */
  lastActivity: number;
  ready = false;
  contextLength: number | undefined;
  /** The Ollama variables from the pod's settings that it gave Ollama, which the status reports. */
  ollama: Readonly<Record<string, string>> = {};
  /** The vLLM settings of the pod that it gave vLLM, by key, which the status reports. */
  vllm: Readonly<Record<string, string>> | undefined;
  /** How the pod's model was fitted to its GPU, once it serves; the status reports it. */
  fit: FitReport | VllmFitReport | undefined;
  /**
   * Why the model could not be served, which `/admin/status` reports; `/health` says only that
   * it failed, since it takes no token.
   */
  failure: string | undefined;
  /**
   * A marker of the failure's cause, which the status reports: `host-cuda` (decision 20) or
   * `host-gpu` (decision 24 of the plan for generators).
   */
  failureCode: string | undefined;

  constructor(options: GatewayOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
    this.lastActivity = this.#now();
  }

  /**
   * The requests the engine processes at once, its parallel requests as the fit served them
   * (the plan to count a pod's cost by its requests, decision 1): completions beyond them wait in
   * the gateway's queue, so that a request's processing starts when the gateway forwards it.
   * Undefined forwards every request at once, as the agent job's gateway for Serverless does.
   */
  get parallel(): number | undefined {
    return this.#parallel;
  }

  set parallel(value: number | undefined) {
    this.#parallel = value === undefined ? undefined : Math.max(1, Math.floor(value));
    this.#drain();
  }

  /** How many completions wait in the queue now. */
  get queued(): number {
    return this.#queue.length;
  }

  /**
   * Takes a place at the engine for a completion, at once when one is free and nothing waits,
   * else once the requests before it took theirs and one ended. Rejects with the signal's reason
   * when it is aborted first, as when its agent stops waiting or its run stops: it then leaves the
   * queue, and takes no place.
   */
  #take(signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.reject(signal.reason);
    if (this.#queue.length === 0 && this.#free()) {
      this.#atEngine++;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        grant: () => {
          signal.removeEventListener("abort", leave);
          this.#atEngine++;
          resolve();
        },
      };
      const leave = () => {
        const index = this.#queue.indexOf(waiter);
        if (index >= 0) this.#queue.splice(index, 1);
        reject(signal.reason);
      };
      signal.addEventListener("abort", leave, { once: true });
      this.#queue.push(waiter);
    });
  }

  /** Frees a place at the engine, and gives it to the first request waiting. */
  #leave(): void {
    this.#atEngine--;
    this.#grantHold();
    this.#drain();
  }

  #free(): boolean {
    if (this.#hold) return false;
    return this.#parallel === undefined || this.#atEngine < this.#parallel;
  }

  /**
   * The queue as the supervisor holds it while the generators have the GPU (decision 6 of the
   * plan for generators): `hold` resolves once no completion is at the engine, and completions
   * wait from its call on; `release` lets them go to the engine again.
   */
  readonly primaryQueue: PrimaryQueue = {
    hold: () => {
      if (this.#hold) return Promise.reject(new Error("The engine is already held."));
      return new Promise<void>((resolve) => {
        this.#hold = { granted: false, grant: resolve };
        this.#grantHold();
      });
    },
    release: () => {
      this.#hold = undefined;
      this.#drain();
    },
  };

  #grantHold(): void {
    if (this.#hold && !this.#hold.granted && this.#atEngine === 0) {
      this.#hold.granted = true;
      this.#hold.grant();
    }
  }

  #drain(): void {
    while (this.#queue.length > 0 && this.#free()) (this.#queue.shift() as Waiter).grant();
  }

  /**
   * Starts a run. A run of a task replaces that task's earlier one; a run that names no task
   * replaces every run, as when the gateway served one at a time. A team's agents, which name
   * themselves, run at once: each replaces only its own agent's earlier run, and its task's runs
   * that name no agent.
   */
  startRun(settings: RunSettings): void {
    const now = this.#now();
    this.#options.podLog?.addSecret(settings.tokenSha256);
    const task = settings.task ?? "";
    const replaces = (run: Run) =>
      task === "" ||
      (run.task === task &&
        (settings.agent === undefined || run.agent === undefined || run.agent === settings.agent));
    for (const run of this.#runs) {
      if (!run.closed && replaces(run)) {
        this.#end(run, now);
        run.closed = true;
      }
    }
    this.release(task);
    this.#runs.push({
      ...settings,
      id: this.#nextId++,
      task,
      opened: now,
      active: true,
      records: [],
      samples: [],
      lastActivity: now,
      open: new Set(),
    });
    if (settings.group) this.group = settings.group;
    this.lastActivity = now;
  }

  /**
   * Records what the provider said of the workers, for each run's busy meter. A request that
   * waits `noWorkerMs` while every sample sees no worker starting or running stops its run;
   * unknown samples neither prove a worker nor its absence.
   */
  observe(sample: WorkerSample): void {
    for (const run of this.#runs.filter((one) => one.active)) {
      run.samples.push(sample);
      const limit = this.#options.noWorkerMs;
      const waiting = run.records.some((record) => record.end === undefined);
      if (limit === undefined || sample.workers === undefined) continue;
      if (!waiting || sample.workers !== "none") {
        run.noWorkerSince = undefined;
        continue;
      }
      run.noWorkerSince ??= sample.at;
      if (sample.at - run.noWorkerSince >= limit) {
        const minutes = Math.round(limit / 60_000);
        this.#stop(
          run,
          otherStop(
            `No worker of the endpoint started or ran for ${minutes} minutes while a request ` +
              "waited, as when it has no GPU.",
          ),
        );
      }
    }
  }

  /** Stops serving a run: its waiting requests get `stop`'s answer, and so do new ones. */
  #stop(run: Run, stop: Stop): void {
    if (!run.active) return;
    this.#end(run, this.#now());
    run.stopped = stop;
    this.#log(stop.message);
    for (const abort of run.open) abort.abort(new RunStopped(stop));
    this.#options.onStop?.(stop.message);
  }

  #end(run: Run, now: number): void {
    run.active = false;
    run.end ??= now;
    this.lastActivity = now;
    // Its jobs stop, and their outputs go: its token opens nothing now.
    this.generators?.endRun(run.id);
  }

  /**
   * Ends a run, by its token's hash, or the last one: its token stops working. With `keep`, its
   * task keeps the pod for its next run, and is given the pod's time while no run uses it.
   * Returns what the run used. A run already ended or stopped keeps its end, so calling it again,
   * as a key job that retries does, returns the same usage.
   */
  endRun(options: { tokenSha256?: string | undefined; keep?: boolean } = {}): EndedRun | undefined {
    const run = this.#find(options.tokenSha256);
    if (!run) return undefined;
    const now = this.#now();
    this.#end(run, now);
    run.closed = true;
    if (options.keep && run.task && !this.#keepers().includes(run.task)) {
      this.#kept.push({ task: run.task, from: now });
    }
    const usage = this.usage(run.tokenSha256) as GatewayUsage;
    return run.task ? { ...usage, share: this.#share(run.task, now) } : usage;
  }

  /** The task no longer keeps the pod: it does not go on to another run now. */
  release(task: string): void {
    const now = this.#now();
    for (const span of this.#kept) if (span.task === task && span.to === undefined) span.to = now;
  }

  /**
   * What a run, by its token's hash, or the last one, used so far. On a pod, also its processing,
   * idle and start costs, which add up to its cost, and its requests' processing and waiting times.
   */
  usage(tokenSha256?: string): GatewayUsage | undefined {
    const run = this.#find(tokenSha256);
    if (!run) return undefined;
    const now = run.end ?? this.#now();
    const usage = summarize(run.records, run.meter, run.start, now, run.samples);
    if (run.meter.kind !== "time") return { ...usage, cost: this.#cost(run) };
    const parts = this.#split(this.#now()).runs.get(run.id) ?? { processing: 0, idle: 0, start: 0 };
    const podTime: PodTime = { ...parts, ...requestTimes(run.records, now) };
    return { ...usage, cost: partsCost(parts), podTime };
  }

  #find(tokenSha256: string | undefined): Run | undefined {
    if (tokenSha256 === undefined) return this.#runs.at(-1);
    return this.#runs.findLast((run) => run.tokenSha256 === tokenSha256);
  }

  /** Whether a run is being served. */
  get serving(): boolean {
    return this.#runs.some((run) => run.active);
  }

  /** Whether a run the gateway stopped, for its budget or its silence, waits for its key job. */
  get awaitingClose(): boolean {
    return this.#runs.some((run) => run.stopped !== undefined && !run.closed);
  }

  /**
   * Whether every run the pod served was stopped for its job's silence, one of them still waits
   * for its key job, and no task keeps the pod: the pod then waits less for those key jobs
   * (decision 4 of the plan to stop pods nobody uses sooner).
   */
  get silent(): boolean {
    return (
      this.awaitingClose &&
      this.#runs.every((run) => run.stopped === SILENT) &&
      this.#keepers().length === 0
    );
  }

  /** The runs being served, for the pod's limits. */
  get runs(): { deadline: number | undefined; lastActivity: number }[] {
    return this.#runs
      .filter((run) => run.active)
      .map((run) => ({ deadline: this.#deadline(run), lastActivity: run.lastActivity }));
  }

  /** When the first of the runs' budgets is spent, for a meter that knows in advance. */
  get deadline(): number | undefined {
    const deadlines = this.runs.flatMap((run) =>
      run.deadline === undefined ? [] : [run.deadline],
    );
    return deadlines.length > 0 ? Math.min(...deadlines) : undefined;
  }

  /**
   * When a pod's run would spend its budget, were it alone from now on: other runs only make it
   * later, so the pod checks again.
   */
  #deadline(run: Run): number | undefined {
    if (!run.active || run.meter.kind !== "time") return undefined;
    const now = this.#now();
    return now + Math.floor(((run.limit - this.#cost(run)) / run.meter.pricePerSecond) * 1000);
  }

  /**
   * Stops the runs whose budget is spent, those whose job signed its life and then gave no sign
   * for `aliveIdleMs`, and the others whose agent made no request for `runIdleMs`, a signing run
   * before its first sign included (decision 7 of the plan to stop pods nobody uses sooner), alone
   * or all together: from then on they take none of the pod's time. Their key jobs still end them
   * and read their usage; a pod left without a run waits for them (`expiry`). Without
   * `aliveIdleMs`, every run gets `runIdleMs`.
   */
  expireRuns(runIdleMs: number, aliveIdleMs?: number): void {
    const now = this.#now();
    for (const run of this.#runs.filter((one) => one.active)) {
      if (!this.#withinBudget(run)) this.#stop(run, SPENT);
      else if (run.lastSign !== undefined && aliveIdleMs !== undefined) {
        if (now - run.lastSign >= aliveIdleMs) this.#stop(run, SILENT);
      } else if (now - run.lastActivity >= runIdleMs) {
        this.#stop(run, otherStop("This run made no request for too long."));
      }
    }
  }

  /**
   * What a run cost so far: on a pod, its processing, idle and start together; on Serverless,
   * its workers' busy time.
   */
  #cost(run: Run): number {
    const now = this.#now();
    if (run.meter.kind === "busy") {
      return meterCost(run.meter, run.start, run.records, run.end ?? now, run.samples);
    }
    return partsCost(this.#split(now).runs.get(run.id));
  }

  /** The pod's split among its runs, by their requests, and the tasks that keep it. */
  #split(now: number): PodSplit {
    const runs: PodRun[] = [];
    for (const run of this.#runs) {
      if (run.meter.kind !== "time") continue;
      runs.push({
        id: run.id,
        task: run.task,
        start: run.start,
        opened: run.opened,
        end: run.end,
        pricePerSecond: run.meter.pricePerSecond,
        requests: run.records.flatMap((record) =>
          record.forwarded === undefined ? [] : [{ from: record.forwarded, to: record.end }],
        ),
      });
    }
    return podSplit(runs, this.#kept, now, runs.at(-1)?.pricePerSecond ?? 0);
  }

  #share(task: string, now: number): PodShare {
    const split = this.#split(now);
    let taskCost = split.kept.get(task) ?? 0;
    for (const run of this.#runs) {
      if (run.task === task) taskCost += partsCost(split.runs.get(run.id));
    }
    const tasks = (runs: readonly Run[]) => [
      ...new Set(runs.map((run) => run.task).filter((one) => one !== "")),
    ];
    return {
      taskCost,
      tasks: tasks(this.#runs),
      active: tasks(this.#runs.filter((run) => run.active)),
      keepers: this.#keepers(),
    };
  }

  #keepers(): string[] {
    return [...new Set(this.#kept.filter((span) => span.to === undefined).map((s) => s.task))];
  }

  /** Whether a run may still spend. */
  #withinBudget(run: Run): boolean {
    return this.#cost(run) < run.limit;
  }

  status(): Record<string, unknown> {
    const active = this.#runs.filter((run) => run.active);
    return {
      version: GATEWAY_VERSION,
      engine: this.#options.engine.name,
      // Optional fields: Codeman reads neither, so older gateways' lack of them changes nothing.
      ...(this.#options.build
        ? { node: this.#options.build.node, gatewaySha256: this.#options.build.sha256 }
        : {}),
      ready: this.ready,
      contextLength: this.contextLength,
      ollama: this.ollama,
      vllm: this.vllm,
      fit: this.fit,
      failure: this.failure,
      // Optional: the host failed the start (`HOST_CUDA` or `HOST_GPU` in host.ts).
      ...(this.failureCode ? { failureCode: this.failureCode } : {}),
      // Optional: a group's pod's generators (supervisor.ts).
      ...(this.generators ? { generators: this.generators.status() } : {}),
      serving: this.serving,
      deadline: this.deadline,
      // Optional too: the queue's width and its length now.
      ...(this.#parallel === undefined ? {} : { parallel: this.#parallel, queued: this.queued }),
      lastActivity: this.lastActivity,
      group: this.group,
      tasks: [...new Set(this.#runs.map((run) => run.task).filter((task) => task !== ""))],
      active: [...new Set(active.map((run) => run.task).filter((task) => task !== ""))],
      keepers: this.#keepers(),
    };
  }

  /** Listens on `host` (the loopback by default) and a free port unless one is given. */
  async listen(host = "127.0.0.1", port = 0): Promise<{ server: Server; url: string }> {
    const server = createServer((request, response) => {
      this.handle(request, response).catch((error: unknown) => {
        this.#log(`Request failed: ${error instanceof Error ? error.message : String(error)}`);
        if (!response.headersSent) send(response, 500, { error: { message: "Gateway error." } });
        else response.end();
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, host, () => {
        server.off("error", reject);
        resolve();
      });
    });
    const address = server.address() as AddressInfo;
    return { server, url: `http://${host}:${address.port}` };
  }

  async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const path = (request.url ?? "/").split("?")[0] ?? "/";
    const route = `${request.method} ${path}`;
    if (route === "GET /health") {
      return send(response, 200, { ready: this.ready, ...(this.failure ? { failed: true } : {}) });
    }
    if (path.startsWith("/admin/") || path === "/usage")
      return this.#admin(route, request, response);
    if (route === `GET ${RUN_ROUTE}`) return this.#spend(request, response);
    const generators = GENERATORS.test(path);
    if (!ROUTES.has(route) && !(generators && this.generators)) {
      return send(response, 404, error("Not found."));
    }

    // Each token opens only its own run, the last one it was given to.
    const token = bearer(request);
    const run = this.#runs.findLast((one) => matches(token, one.tokenSha256));
    // Only a token that matched: any other would let a caller hide words of the pod's log.
    if (run) this.#options.podLog?.addSecret(token);
    if (run?.stopped) return answer(response, run.stopped);
    if (!run?.active) return send(response, 401, error("Invalid token."));
    this.lastActivity = run.lastActivity = this.#now();
    if (!this.#withinBudget(run)) return answer(response, SPENT);
    if (generators && this.generators) {
      // Each job is a request of its run, which the pod's split prices as a completion.
      const caller = {
        run: run.id,
        record: () => {
          const record: RequestRecord = { start: this.#now() };
          run.records.push(record);
          return record;
        },
      };
      await this.generators.handle(caller, request, response, path);
      this.lastActivity = run.lastActivity = this.#now();
      return;
    }
    if (!this.ready) return send(response, 503, error("The model is not loaded yet."));
    await this.#forward(run, request, response, path);
  }

  /**
   * A run's spend, to its own token, until its key job ends it. A read is not the agent's
   * activity: the agent job watches a silent run too, which must still stop. It is the sign of
   * life of a run that signs its own.
   */
  #spend(request: IncomingMessage, response: ServerResponse): void {
    const token = bearer(request);
    const run = this.#runs.findLast((one) => matches(token, one.tokenSha256));
    if (run) this.#options.podLog?.addSecret(token);
    if (!run || run.closed) {
      send(response, 401, error("Invalid token."));
      return;
    }
    if (run.active && run.alive) run.lastSign = this.#now();
    const cost = this.#cost(run);
    const spent = run.stopped === SPENT || cost >= run.limit;
    send(response, 200, { cost, limit: run.limit, spent } satisfies RunSpend);
  }

  async #admin(route: string, request: IncomingMessage, response: ServerResponse): Promise<void> {
    const token = bearer(request);
    if (!matches(token, this.#options.adminSha256)) {
      return send(response, 401, error("Invalid token."));
    }
    const { podLog } = this.#options;
    podLog?.addSecret(token);
    if (route === "GET /usage") return send(response, 200, this.usage() ?? null);
    if (route === "GET /admin/status") return send(response, 200, this.status());
    if (route === "GET /admin/log" && podLog) {
      response.writeHead(200, {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      response.end(podLog.text());
      return;
    }
    if (route === "POST /admin/run") {
      const body = parseJson(await readBody(request, 64 * 1024));
      const run = runSettings(body);
      if (!run) return send(response, 400, error("Invalid run."));
      this.startRun(run);
      if (run.generatorKinds) this.generators?.prepare(run.generatorKinds);
      return send(response, 200, this.status());
    }
    if (route === "POST /admin/end") {
      // Clients from before several runs at once send no fields, and end the last run.
      const body = (parseJson(await readBody(request, 64 * 1024)) ?? {}) as Record<string, unknown>;
      const tokenSha256 = typeof body.tokenSha256 === "string" ? body.tokenSha256 : undefined;
      return send(response, 200, this.endRun({ tokenSha256, keep: body.keep === true }) ?? null);
    }
    if (route === "POST /admin/release") {
      const body = (parseJson(await readBody(request, 64 * 1024)) ?? {}) as Record<string, unknown>;
      if (typeof body.task !== "string" || !TASK.test(body.task)) {
        return send(response, 400, error("Invalid task."));
      }
      this.release(body.task);
      return send(response, 200, this.status());
    }
    return send(response, 404, error("Not found."));
  }
  async #forward(
    run: Run,
    request: IncomingMessage,
    response: ServerResponse,
    path: string,
  ): Promise<void> {
    let body: string | undefined;
    let stream = false;
    if (request.method === "POST") {
      const json = parseJson(await readBody(request, MAX_BODY_BYTES));
      if (typeof json !== "object" || json === null) {
        return send(response, 400, error("The body must be a JSON object."));
      }
      const payload = json as Record<string, unknown>;
      stream = payload.stream === true;
      // Ask for usage in the stream's last chunk, so the run's tokens are known.
      if (stream) {
        const options = typeof payload.stream_options === "object" ? payload.stream_options : {};
        payload.stream_options = { ...options, include_usage: true };
      }
      body = JSON.stringify(payload);
    }
    const record: RequestRecord = { start: this.#now(), streamed: stream };
    run.records.push(record);
    const queued = COMPLETIONS.has(`${request.method} ${path}`);
    let placed = false;
    const abort = new AbortController();
    run.open.add(abort);
    response.on("close", () => {
      if (!response.writableFinished) abort.abort();
    });

    // A streamed response starts at once and stays alive while the engine is silent.
    let lastWrite = this.#now();
    const reader = new EventReader((data) => {
      const usage = this.#options.engine.usage(data);
      if (usage) Object.assign(record, usage);
    });
    const keepAlive = stream
      ? setInterval(
          () => {
            if (this.#now() - lastWrite < (this.#options.keepAliveMs ?? KEEP_ALIVE_MS)) return;
            if (!response.headersSent) response.writeHead(200, SSE_HEADERS);
            if (reader.atBoundary) response.write(": keep-alive\n\n");
            lastWrite = this.#now();
          },
          Math.max(1, Math.floor((this.#options.keepAliveMs ?? KEEP_ALIVE_MS) / 2)),
        )
      : undefined;

    try {
      // A completion waits for a place at the engine; a streamed one is kept alive meanwhile.
      if (queued) {
        await this.#take(abort.signal);
        placed = true;
        // Its key job ended the run, or a later run replaced it, while the request waited.
        if (!run.active) {
          record.end = this.#now();
          const stop = run.stopped;
          const body = stop ? error(stop.message, stop.code) : error("Invalid token.");
          if (!response.headersSent) send(response, stop ? stop.status : 401, body);
          else response.end(`data: ${JSON.stringify(body)}\n\n`);
          return;
        }
      }
      record.forwarded = this.#now();
      const reach = this.#options.send ?? this.#http;
      const upstream = await reach({
        method: request.method ?? "GET",
        path,
        body,
        signal: abort.signal,
      });
      const contentType = upstream.contentType ?? "application/json";
      const status = upstream.status;
      const decoder = new TextDecoder();
      const decode = (chunk: Uint8Array | string) =>
        typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
      if (status < 200 || status >= 300) {
        let text = "";
        for await (const chunk of upstream.body) {
          if (text.length < 4000) text += decode(chunk);
        }
        text = text.slice(0, 4000);
        record.end = this.#now();
        if (response.headersSent) {
          // The stream already started: the error becomes its only event.
          response.end(
            `data: ${JSON.stringify(error(text || "Engine error.", `upstream_${status}`))}\n\n`,
          );
        } else {
          response.writeHead(status, { "Content-Type": contentType });
          response.end(text);
        }
        return;
      }
      if (!response.headersSent) {
        response.writeHead(status, { "Content-Type": contentType, "Cache-Control": "no-cache" });
      }
      let text = "";
      for await (const chunk of upstream.body) {
        record.firstByte ??= this.#now();
        const part = decode(chunk);
        if (stream) reader.feed(part);
        else text += part;
        response.write(chunk);
        lastWrite = this.#now();
      }
      record.end = this.#now();
      if (!stream) {
        const usage = this.#options.engine.usage(parseJson(text));
        if (usage) Object.assign(record, usage);
      }
      response.end();
    } catch (failure) {
      record.end ??= this.#now();
      const reason: unknown = abort.signal.reason;
      const stop = reason instanceof RunStopped ? reason.stop : undefined;
      if (abort.signal.aborted && !stop) return;
      if (!stop) {
        this.#log(
          `The engine failed: ${failure instanceof Error ? failure.message : String(failure)}`,
        );
      }
      const body = stop ? error(stop.message, stop.code) : error("The engine did not answer.");
      if (!response.headersSent) send(response, stop ? stop.status : 502, body);
      else response.end(`data: ${JSON.stringify(body)}\n\n`);
    } finally {
      if (placed) this.#leave();
      run.open.delete(abort);
      clearInterval(keepAlive);
      this.lastActivity = run.lastActivity = this.#now();
    }
  }

  /** The engine at `upstream`, over HTTP. */
  readonly #http: Upstream = async (request) => {
    const response = await forward(`${this.#options.upstream}${request.path.slice("/v1".length)}`, {
      method: request.method,
      headers: {
        ...(request.body === undefined ? {} : { "Content-Type": "application/json" }),
        ...this.#options.upstreamHeaders,
      },
      body: request.body,
      signal: request.signal,
    });
    return {
      status: response.statusCode ?? 502,
      contentType: header(response.headers["content-type"]),
      body: response as AsyncIterable<Buffer>,
    };
  };

  #log(message: string): void {
    this.#options.log?.(message);
  }
}

/**
 * Sends a request to the engine with `node:http`, which, unlike `fetch`, does not give up on a
 * response that takes minutes to start, such as a long prompt or a worker's cold start.
 */
export function forward(
  url: string,
  options: {
    method: string;
    headers: Record<string, string>;
    body: string | undefined;
    signal: AbortSignal;
  },
): Promise<IncomingMessage> {
  const request = url.startsWith("https:") ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const outgoing = request(url, {
      method: options.method,
      headers: options.headers,
      signal: options.signal,
    });
    outgoing.on("response", resolve);
    outgoing.on("error", reject);
    outgoing.end(options.body);
  });
}

function header(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

const SSE_HEADERS = {
  "Content-Type": "text/event-stream",
  "Cache-Control": "no-cache",
  Connection: "keep-alive",
};

function error(message: string, code?: string): { error: { message: string; code?: string } } {
  return { error: { message: `Codeman gateway: ${message}`, ...(code ? { code } : {}) } };
}

/** Answers a request of a stopped or spent run. */
function answer(response: ServerResponse, stop: Stop): void {
  send(response, stop.status, error(stop.message, stop.code));
}

function send(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(JSON.stringify(body));
}

function bearer(request: IncomingMessage): string | undefined {
  const header = request.headers.authorization ?? "";
  return /^Bearer (\S+)$/.exec(header)?.[1];
}

async function readBody(request: IncomingMessage, max: number): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > max) throw new Error("The request body is too large.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** A run from `POST /admin/run`; undefined when a field is missing or out of range. */
export function runSettings(body: unknown): RunSettings | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  const {
    tokenSha256,
    limit,
    start,
    pricePerSecond,
    idleSeconds,
    task,
    group,
    agent,
    alive,
    generatorKinds,
  } = body as Record<string, unknown>;
  const positive = (value: unknown): value is number =>
    typeof value === "number" && Number.isFinite(value) && value > 0;
  if (typeof tokenSha256 !== "string" || !/^[0-9a-f]{64}$/.test(tokenSha256)) return undefined;
  if (!positive(limit) || !positive(start) || !positive(pricePerSecond)) return undefined;
  if (task !== undefined && (typeof task !== "string" || !TASK.test(task))) return undefined;
  if (group !== undefined && (typeof group !== "string" || !GROUP.test(group))) return undefined;
  if (agent !== undefined && (typeof agent !== "string" || !AGENT.test(agent) || !task)) {
    return undefined;
  }
  if (alive !== undefined && typeof alive !== "boolean") return undefined;
  if (
    generatorKinds !== undefined &&
    (!Array.isArray(generatorKinds) ||
      generatorKinds.length > 16 ||
      !generatorKinds.every((kind) => typeof kind === "string" && isKind(kind) && kind !== "text"))
  ) {
    return undefined;
  }
  const kinds = [...new Set(generatorKinds as GeneratorKind[] | undefined)];
  const named = {
    ...(task ? { task } : {}),
    ...(group ? { group } : {}),
    ...(agent ? { agent } : {}),
    ...(alive ? { alive: true as const } : {}),
    ...(kinds.length > 0 ? { generatorKinds: kinds } : {}),
  };
  if (idleSeconds === undefined) {
    return { tokenSha256, limit, start, meter: { kind: "time", pricePerSecond }, ...named };
  }
  if (typeof idleSeconds !== "number" || !Number.isFinite(idleSeconds) || idleSeconds < 0) {
    return undefined;
  }
  return {
    tokenSha256,
    limit,
    start,
    meter: { kind: "busy", pricePerSecond, idleMs: idleSeconds * 1000 },
    ...named,
  };
}
