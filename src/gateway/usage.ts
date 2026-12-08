/** One request the gateway forwarded, with times in milliseconds since the epoch. */
export interface RequestRecord {
  /** When it reached the gateway. */
  start: number;
  /**
   * When the gateway forwarded it to the engine: at once, or once a place in its queue was free.
   * None while it waits, and for a request cancelled while waiting.
   */
  forwarded?: number | undefined;
  /** Whether the response was streamed, token by token. */
  streamed?: boolean | undefined;
  /** When the engine's response body began: its first token, when streamed. */
  firstByte?: number | undefined;
  end?: number | undefined;
  /** Prompt tokens, cached ones included, and completion tokens, as the engine reported them. */
  input?: number | undefined;
  output?: number | undefined;
}

/**
 * How a run's cost accrues. `time`: a pod, billed every second from the run's start whether or
 * not it generates. `busy`: a Serverless worker, billed while it serves requests and for its
 * idle timeout after each, as far as samples of its state tell.
 */
export type Meter =
  | { kind: "time"; pricePerSecond: number }
  | { kind: "busy"; pricePerSecond: number; idleMs: number };

/** What a run used, in OpenRouter's terms, as the gateway measured it. */
export interface GatewayUsage {
  requests: number;
  inputTokens: number;
  outputTokens: number;
  /** The input tokens of the largest request; undefined when no request reported them. */
  maxInputTokens?: number | undefined;
  /**
   * Mean completion tokens per second over the streamed requests that generated any, from their
   * first token to their end. A plain response arrives whole, so it says nothing of speed.
   */
  tokensPerSecond?: number | undefined;
  /** The run's cost so far, in USD, as the meter estimates it. */
  cost: number;
  /** When the run started and when this was read, in milliseconds since the epoch. */
  start: number;
  end: number;
  /**
   * For a busy meter, the times a worker was billed for the run (`busySpans`): its cost is their
   * length at the meter's price.
   */
  busy?: Span[] | undefined;
  /** On a pod: the run's processing, idle and start costs, and its requests' times. */
  podTime?: PodTime | undefined;
}

/**
 * What a provider said of an endpoint's workers: one `running`, which is billed; one only
 * `starting`, which is not yet; or `none`.
 */
export type Workers = "running" | "starting" | "none";

/** The endpoint's workers at `at`, in milliseconds since the epoch; undefined when unknown. */
export interface WorkerSample {
  at: number;
  workers: Workers | undefined;
}

/**
 * The times a worker was billed for the run, in order: the union of each request's span, extended
 * by the idle timeout after it, less the time between two samples that both saw no worker
 * running. Requests still running count until `now`. Time no pair of samples covers, such as
 * after the last one, is unknown and counts: without samples, every span does.
 */
export function busySpans(
  records: readonly RequestRecord[],
  idleMs: number,
  now: number,
  samples: readonly WorkerSample[] = [],
): Span[] {
  const spans = merge(records.map((record): Span => [record.start, (record.end ?? now) + idleMs]));
  const unbilledSpans: Span[] = [];
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1] as WorkerSample;
    const b = samples[i] as WorkerSample;
    if (unbilled(a) && unbilled(b)) unbilledSpans.push([a.at, b.at]);
  }
  return subtract(spans, merge(unbilledSpans));
}

/** Milliseconds a worker was billed for the run: the length of its `busySpans`. */
export function busyMs(
  records: readonly RequestRecord[],
  idleMs: number,
  now: number,
  samples: readonly WorkerSample[] = [],
): number {
  return busySpans(records, idleMs, now, samples).reduce((sum, [from, to]) => sum + to - from, 0);
}

/** A time span, from and to, in milliseconds since the epoch. */
export type Span = readonly [number, number];

/** Overlapping spans joined, in order. */
function merge(spans: Span[]): Span[] {
  const merged: [number, number][] = [];
  for (const [from, to] of [...spans].sort((a, b) => a[0] - b[0])) {
    const last = merged[merged.length - 1];
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  return merged;
}

/** What remains of `spans` outside `holes`; both in order, and neither overlapping itself. */
function subtract(spans: readonly Span[], holes: readonly Span[]): Span[] {
  const left: Span[] = [];
  let first = 0;
  for (const [from, to] of spans) {
    let start = from;
    while (first < holes.length && (holes[first] as Span)[1] <= start) first++;
    for (let i = first; i < holes.length && (holes[i] as Span)[0] < to; i++) {
      const [holeFrom, holeTo] = holes[i] as Span;
      if (holeFrom > start) left.push([start, holeFrom]);
      start = Math.max(start, holeTo);
    }
    if (start < to) left.push([start, to]);
  }
  return left;
}

/** Whether the sample saw that no worker was billed. */
function unbilled(sample: WorkerSample): boolean {
  return sample.workers === "starting" || sample.workers === "none";
}

/** The run's cost at `now`, in USD; `samples` tell a busy meter when a worker was billed. */
export function meterCost(
  meter: Meter,
  start: number,
  records: readonly RequestRecord[],
  now: number,
  samples: readonly WorkerSample[] = [],
): number {
  const ms =
    meter.kind === "time" ? Math.max(0, now - start) : busyMs(records, meter.idleMs, now, samples);
  return (ms / 1000) * meter.pricePerSecond;
}

/** A task that keeps the pod between its runs, from `from` until `to` (or now). */
export interface KeptSpan {
  task: string;
  from: number;
  to?: number | undefined;
}

/** A run on a pod, for `podSplit`, with times in milliseconds since the epoch. */
export interface PodRun {
  id: number;
  /** Its task: the runs of one task share the task's part of an idle second. */
  task: string;
  /** When its cost starts: the pod's creation, for a run that waited for the pod's start. */
  start: number;
  /** When it started on the gateway; from `start` until then it waited for the pod. */
  opened: number;
  /** When it ended or was stopped; none while it goes on. */
  end?: number | undefined;
  pricePerSecond: number;
  /** Its requests' processing: from when the gateway forwarded each to its end, or still going. */
  requests: readonly ProcessingSpan[];
}

/** A request's processing, from its forward to the engine to its end; no end while it goes on. */
export interface ProcessingSpan {
  from: number;
  to?: number | undefined;
}

/** What a run owes for a pod, in USD, by kind of second. Their sum is its cost. */
export interface RunParts {
  /** Its part of the seconds the pod processed requests: its requests' share of each. */
  processing: number;
  /** Its part of the seconds the pod had runs open and processed no request. */
  idle: number;
  /** Its part of the seconds before any run was open, while it waited for the pod's start. */
  start: number;
}

/** A run's parts of the pod, and its requests' times, as the gateway reports them on a pod. */
export interface PodTime extends RunParts {
  /** Milliseconds its requests were processed, summed over them. */
  processingMs: number;
  /** Milliseconds its requests waited in the gateway's queue before their forward, summed. */
  waitingMs: number;
}

/** What `podSplit` gives each run and each keeping task. */
export interface PodSplit {
  runs: Map<number, RunParts>;
  kept: Map<string, number>;
}

/** A run's cost: its parts together. */
export function partsCost(parts: RunParts | undefined): number {
  return parts ? parts.processing + parts.idle + parts.start : 0;
}

/**
 * What each run and each keeping task owes for a pod up to `now`, in USD (the plan to count a
 * pod's cost by its requests). Each second goes to one kind, at the run's price:
 *
 * - **processing**, when requests of open runs are processed: evenly among those requests, each
 *   one's part to its run (decisions 1 and 2);
 * - **idle**, when runs are open and none of their requests is processed: evenly among the tasks
 *   with a run open, then each task's part evenly among its open runs (decision 3);
 * - **start**, when no run is open and runs wait for their start on the gateway, as for the pod's
 *   start: evenly among them (decision 4);
 * - **kept**, when no run is open or waits: evenly among the tasks that keep the pod, at
 *   `pricePerSecond`.
 *
 * A second that nobody uses or keeps goes to no one. A request counts only while its run is open.
 * Every second some run's time covers is split whole, so the parts add up to the pod's price over
 * that time, as with the earlier split by runs.
 */
export function podSplit(
  runs: readonly PodRun[],
  kept: readonly KeptSpan[],
  now: number,
  pricePerSecond: number,
): PodSplit {
  const changes: { at: number; apply: () => void }[] = [];
  /** Adds a span's entry and exit, clamped to `now`; nothing for an empty span. */
  const span = (from: number, to: number | undefined, enter: () => void, leave: () => void) => {
    const end = Math.min(to ?? now, now);
    if (end <= from) return;
    changes.push({ at: from, apply: enter }, { at: end, apply: leave });
  };
  const waiting = new Set<PodRun>();
  const open = new Set<PodRun>();
  const openByTask = new Map<string, number>();
  const processing = new Map<PodRun, number>();
  let inProcess = 0;
  const keepers = new Map<string, number>();
  const count = <K>(map: Map<K, number>, key: K, delta: number) => {
    const value = (map.get(key) ?? 0) + delta;
    if (value > 0) map.set(key, value);
    else map.delete(key);
  };
  for (const run of runs) {
    const opened = Math.max(run.opened, run.start);
    const end = run.end === undefined ? undefined : Math.max(run.end, opened);
    span(
      run.start,
      opened,
      () => waiting.add(run),
      () => waiting.delete(run),
    );
    span(
      opened,
      end,
      () => {
        open.add(run);
        count(openByTask, run.task, 1);
      },
      () => {
        open.delete(run);
        count(openByTask, run.task, -1);
      },
    );
    const until = Math.min(end ?? now, now);
    for (const request of run.requests) {
      span(
        Math.max(request.from, opened),
        Math.min(request.to ?? until, until),
        () => {
          count(processing, run, 1);
          inProcess++;
        },
        () => {
          count(processing, run, -1);
          inProcess--;
        },
      );
    }
  }
  for (const keep of kept) {
    span(
      keep.from,
      keep.to,
      () => count(keepers, keep.task, 1),
      () => count(keepers, keep.task, -1),
    );
  }
  changes.sort((a, b) => a.at - b.at);

  const split: PodSplit = { runs: new Map(), kept: new Map() };
  for (const run of runs) split.runs.set(run.id, { processing: 0, idle: 0, start: 0 });
  const add = (run: PodRun, kind: keyof RunParts, amount: number) => {
    const parts = split.runs.get(run.id) as RunParts;
    parts[kind] += amount;
  };
  for (let i = 0; i < changes.length; ) {
    const at = (changes[i] as (typeof changes)[number]).at;
    while (i < changes.length && (changes[i] as (typeof changes)[number]).at === at) {
      (changes[i] as (typeof changes)[number]).apply();
      i++;
    }
    const next = changes[i]?.at;
    if (next === undefined) break;
    const seconds = (next - at) / 1000;
    if (inProcess > 0) {
      for (const [run, requests] of processing) {
        add(run, "processing", (seconds * run.pricePerSecond * requests) / inProcess);
      }
    } else if (open.size > 0) {
      for (const run of open) {
        const runsOfTask = openByTask.get(run.task) ?? 1;
        add(run, "idle", (seconds * run.pricePerSecond) / (openByTask.size * runsOfTask));
      }
    } else if (waiting.size > 0) {
      for (const run of waiting) add(run, "start", (seconds * run.pricePerSecond) / waiting.size);
    } else {
      for (const task of keepers.keys()) {
        split.kept.set(
          task,
          (split.kept.get(task) ?? 0) + (seconds * pricePerSecond) / keepers.size,
        );
      }
    }
  }
  return split;
}

/**
 * A run's requests' times up to `now`, in milliseconds: how long they were processed, from their
 * forward to their end, and how long they waited in the gateway's queue before it, or until their
 * end when they were never forwarded, as when cancelled while waiting.
 */
export function requestTimes(
  records: readonly RequestRecord[],
  now: number,
): { processingMs: number; waitingMs: number } {
  let processingMs = 0;
  let waitingMs = 0;
  for (const record of records) {
    const end = Math.min(record.end ?? now, now);
    if (record.forwarded !== undefined) processingMs += Math.max(0, end - record.forwarded);
    waitingMs += Math.max(0, Math.min(record.forwarded ?? end, end) - record.start);
  }
  return { processingMs, waitingMs };
}

/** A run's billed times on a Serverless worker, and its price, for `busyShares`. */
export interface BusyRun {
  id: string;
  /** In order, and not overlapping each other. */
  busy: readonly Span[];
  pricePerSecond: number;
}

/**
 * What each run owes for a worker that several runs used at once, in USD, by run ID (decision 1
 * of the Serverless split plan): each millisecond in the billed times of several runs is split
 * evenly among them, each at its own price, as a pod's seconds are among its runs. A run alone
 * owes its billed times whole.
 */
export function busyShares(runs: readonly BusyRun[]): Map<string, number> {
  const changes: { at: number; run: BusyRun; delta: number }[] = [];
  for (const run of runs) {
    for (const [from, to] of run.busy) {
      if (to <= from) continue;
      changes.push({ at: from, run, delta: 1 }, { at: to, run, delta: -1 });
    }
  }
  changes.sort((a, b) => a.at - b.at);
  const shares = new Map(runs.map((run) => [run.id, 0]));
  const on = new Map<BusyRun, number>();
  let last = 0;
  for (const change of changes) {
    if (on.size > 0 && change.at > last) {
      const seconds = (change.at - last) / 1000;
      for (const run of on.keys()) {
        shares.set(run.id, (shares.get(run.id) ?? 0) + (seconds * run.pricePerSecond) / on.size);
      }
    }
    last = change.at;
    const count = (on.get(change.run) ?? 0) + change.delta;
    if (count > 0) on.set(change.run, count);
    else on.delete(change.run);
  }
  return shares;
}

/** Sums a run's requests as OpenRouter reports a key's. */
export function summarize(
  records: readonly RequestRecord[],
  meter: Meter,
  start: number,
  now: number,
  samples: readonly WorkerSample[] = [],
): GatewayUsage {
  let inputTokens = 0;
  let outputTokens = 0;
  let maxInputTokens: number | undefined;
  let rates = 0;
  let measured = 0;
  for (const record of records) {
    inputTokens += record.input ?? 0;
    outputTokens += record.output ?? 0;
    if (record.input !== undefined) maxInputTokens = Math.max(maxInputTokens ?? 0, record.input);
    const from = record.firstByte ?? record.start;
    if (record.streamed && record.output && record.end !== undefined && record.end > from) {
      rates += record.output / ((record.end - from) / 1000);
      measured++;
    }
  }
  return {
    requests: records.length,
    inputTokens,
    outputTokens,
    maxInputTokens,
    tokensPerSecond: measured > 0 ? rates / measured : undefined,
    cost: meterCost(meter, start, records, now, samples),
    start,
    end: now,
    ...(meter.kind === "busy" ? { busy: busySpans(records, meter.idleMs, now, samples) } : {}),
  };
}

/**
 * Reads server-sent events as they pass, a chunk at a time, and hands each `data:` payload
 * that is JSON to `onData`. Tells whether the bytes so far end between two events, where a
 * comment may be added.
 */
export class EventReader {
  #buffer = "";
  #onData: (data: unknown) => void;

  constructor(onData: (data: unknown) => void) {
    this.#onData = onData;
  }

  /** Whether the text read so far ends at an event's end. */
  get atBoundary(): boolean {
    return this.#buffer === "" && this.#ended;
  }

  #ended = true;

  feed(text: string): void {
    this.#buffer += text;
    const lines = this.#buffer.split(/\r?\n/);
    this.#buffer = lines.pop() ?? "";
    for (const line of lines) {
      this.#ended = line === "";
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (payload === "" || payload === "[DONE]") continue;
      try {
        this.#onData(JSON.parse(payload));
      } catch {
        // Not JSON: forwarded as it is, and nothing to read from it.
      }
    }
    if (this.#buffer !== "") this.#ended = false;
  }
}
