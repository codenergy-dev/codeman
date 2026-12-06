import assert from "node:assert/strict";
import { test } from "node:test";
import {
  busyMs,
  busyShares,
  busySpans,
  EventReader,
  meterCost,
  type PodRun,
  partsCost,
  podSplit,
  requestTimes,
  summarize,
  type WorkerSample,
  type Workers,
} from "./usage.ts";

test("a worker is up for the union of its requests, each followed by its idle timeout", () => {
  assert.equal(busyMs([], 5_000, 0), 0);
  assert.equal(busyMs([{ start: 0, end: 10_000 }], 5_000, 99_999), 15_000);
  // Two requests 3 seconds apart share the idle time between them.
  assert.equal(
    busyMs(
      [
        { start: 13_000, end: 20_000 },
        { start: 0, end: 10_000 },
      ],
      5_000,
      0,
    ),
    25_000,
  );
  // Far apart, each pays its own idle time; a running request counts until now.
  assert.equal(busyMs([{ start: 0, end: 10_000 }, { start: 60_000 }], 5_000, 70_000), 30_000);
});

/** Samples every 5 seconds from `from`, one per state given. */
function samples(from: number, ...states: (Workers | undefined)[]): WorkerSample[] {
  return states.map((workers, i) => ({ at: from + i * 5_000, workers }));
}

test("a cold start counts from when a worker runs: its model's load, not its pull", () => {
  // The request waits while the worker initializes, then runs from 15 to 30 seconds.
  const states = samples(
    0,
    "none",
    "starting",
    "starting",
    "running",
    "running",
    "running",
    "running",
  );
  // The 5 seconds before the first sample that saw it running count, and the idle timeout.
  assert.equal(busyMs([{ start: 0, end: 30_000 }], 5_000, 40_000, states), 25_000);
});

test("a wait without a worker counts nothing, but the idle timeout after the last sample", () => {
  const waiting = samples(0, "none", "none", "none", "none", "none");
  assert.equal(busyMs([{ start: 0 }], 0, 20_000, waiting), 0);
  // Throttled, scaled down or crashed: none is billed, and none ran for this run.
  assert.equal(busyMs([{ start: 0, end: 20_000 }], 5_000, 99_999, waiting), 5_000);
});

test("an idle timeout between requests counts only while a worker runs", () => {
  const requests = [
    { start: 0, end: 10_000 },
    { start: 20_000, end: 30_000 },
  ];
  // The worker scaled down before its idle timeout ended, and started again at 25 seconds.
  const states = samples(0, "running", "running", "running", "none", "none", "running", "running");
  assert.equal(busyMs(requests, 15_000, 99_999, states), 40_000);
  const kept = samples(0, "running", "running", "running", "running", "running", "running");
  assert.equal(busyMs(requests, 15_000, 99_999, kept), 45_000);
});

test("a worker serving another repository counts only while this run has a request open", () => {
  const busy = samples(0, ...Array<Workers>(30).fill("running"));
  assert.equal(busyMs([{ start: 50_000, end: 60_000 }], 5_000, 150_000, busy), 15_000);
});

test("time a sample could not tell counts, as without samples", () => {
  const requests = [{ start: 0, end: 30_000 }];
  const unknown = samples(0, undefined, undefined, undefined, undefined, undefined, undefined);
  assert.equal(busyMs(requests, 5_000, 99_999, unknown), busyMs(requests, 5_000, 99_999));
  const gap = samples(0, "none", "none", undefined, "none", "none", "none", "none");
  assert.equal(busyMs(requests, 5_000, 99_999, gap), 15_000);
});

test("a run's billed times are its spans after the idle timeout, less what samples saw unbilled", () => {
  const requests = [
    { start: 0, end: 10_000 },
    { start: 20_000, end: 30_000 },
  ];
  // The worker scaled down from 15 to 20 seconds, within the idle timeout after the first request.
  const states = samples(0, "running", "running", "running", "none", "none", "running", "running");
  assert.deepEqual(busySpans(requests, 15_000, 99_999, states), [
    [0, 15_000],
    [20_000, 45_000],
  ]);
  assert.equal(busyMs(requests, 15_000, 99_999, states), 40_000);
  // A wait without a worker cuts the span; unknown samples do not.
  const waits = samples(0, undefined, "none", "starting", "running", undefined);
  assert.deepEqual(busySpans([{ start: 0, end: 20_000 }], 0, 99_999, waits), [
    [0, 5_000],
    [10_000, 20_000],
  ]);
  assert.deepEqual(busySpans([], 5_000, 0, waits), []);
});

test("a Serverless run reports its billed times, whose length at the price is its cost; a pod's does not", () => {
  const records = [
    { start: 0, end: 4_000 },
    { start: 20_000, end: 22_000 },
  ];
  const busy = summarize(records, { kind: "busy", pricePerSecond: 0.5, idleMs: 1_000 }, 0, 30_000);
  assert.deepEqual(busy.busy, [
    [0, 5_000],
    [20_000, 23_000],
  ]);
  assert.equal(busy.cost, 4);
  const pod = summarize(records, { kind: "time", pricePerSecond: 0.5 }, 0, 30_000);
  assert.equal(pod.busy, undefined);
  assert.equal("busy" in pod, false, "a pod's usage is as before");
});

test("splits a worker's billed time among the runs that used it at once, each at its price", () => {
  const shares = busyShares([
    // 10 seconds alone, then 10 with run b, then 10 with b and c.
    { id: "a", busy: [[0, 30_000]], pricePerSecond: 1 },
    {
      id: "b",
      busy: [
        [10_000, 30_000],
        [40_000, 50_000],
      ],
      pricePerSecond: 1,
    },
    { id: "c", busy: [[20_000, 30_000]], pricePerSecond: 0.6 },
    // Touching another run's time is not sharing it.
    { id: "d", busy: [[50_000, 60_000]], pricePerSecond: 1 },
    { id: "e", busy: [], pricePerSecond: 1 },
  ]);
  const rounded = Object.fromEntries(
    [...shares].map(([id, cost]) => [id, Number(cost.toFixed(6))]),
  );
  assert.deepEqual(rounded, { a: 18.333333, b: 18.333333, c: 2, d: 10, e: 0 });
  // Alone, a run owes its billed time whole.
  assert.deepEqual(
    [...busyShares([{ id: "a", busy: [[0, 30_000]], pricePerSecond: 1 }])],
    [["a", 30]],
  );
});

/** A run on a pod at a price of 1 per second, open on the gateway from its start unless told. */
function podRun(
  id: number,
  task: string,
  start: number,
  end: number | undefined,
  requests: [number, number?][] = [],
  opened = start,
): PodRun {
  return {
    id,
    task,
    start,
    opened,
    end,
    pricePerSecond: 1,
    requests: requests.map(([from, to]) => ({ from, to })),
  };
}

/** Rounds every part, so float sums compare. */
function rounded(split: ReturnType<typeof podSplit>) {
  const round = (value: number) => Math.round(value * 1e9) / 1e9;
  return {
    runs: Object.fromEntries(
      [...split.runs].map(([id, parts]) => [
        id,
        { processing: round(parts.processing), idle: round(parts.idle), start: round(parts.start) },
      ]),
    ),
    kept: Object.fromEntries([...split.kept].map(([task, cost]) => [task, round(cost)])),
  };
}

/** Asserts that two splits' parts are equal, to within float error. */
function assertSplit(actual: unknown, expected: unknown): void {
  const round = (value: unknown): unknown =>
    typeof value === "number"
      ? Math.round(value * 1e6) / 1e6
      : typeof value === "object" && value !== null
        ? Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, round(inner)]))
        : value;
  assert.deepEqual(round(actual), round(expected));
}

/** What every run and keeper owes together. */
function total(split: ReturnType<typeof podSplit>): number {
  let sum = 0;
  for (const parts of split.runs.values()) sum += partsCost(parts);
  for (const cost of split.kept.values()) sum += cost;
  return Math.round(sum * 1e9) / 1e9;
}

test("a run alone pays its requests' processing and the idle seconds between them", () => {
  // Open from 0 to 60 s; requests from 10 to 20 s and from 30 to 45 s.
  const split = podSplit(
    [
      podRun(1, "7", 0, 60_000, [
        [10_000, 20_000],
        [30_000, 45_000],
      ]),
    ],
    [],
    100_000,
    1,
  );
  assertSplit(rounded(split).runs, { 1: { processing: 25, idle: 35, start: 0 } });
  assert.equal(total(split), 60);
});

test("a second processed in parallel splits evenly among its requests, each to its run", () => {
  // Two tasks' runs, open from 0 to 40 s. Run 1's request from 0 to 20 s; run 2's two requests
  // from 10 to 30 s each, as a team's agent may send.
  const split = podSplit(
    [
      podRun(1, "7", 0, 40_000, [[0, 20_000]]),
      podRun(2, "8", 0, 40_000, [
        [10_000, 30_000],
        [10_000, 30_000],
      ]),
    ],
    [],
    40_000,
    1,
  );
  // 0-10 s: run 1 alone. 10-20 s: three requests, one of run 1's. 20-30 s: run 2's two.
  // 30-40 s: idle, split between the two tasks.
  assertSplit(rounded(split).runs, {
    1: { processing: 10 + 10 / 3, idle: 5, start: 0 },
    2: { processing: 20 / 3 + 10, idle: 5, start: 0 },
  });
  assert.equal(total(split), 40);
});

test("a request pays from its forward: its wait in the queue costs its run nothing", () => {
  // Run 2's request reached the gateway at 0 s but waited for run 1's to end, at 10 s.
  const split = podSplit(
    [podRun(1, "7", 0, 20_000, [[0, 10_000]]), podRun(2, "8", 0, 20_000, [[10_000, 20_000]])],
    [],
    20_000,
    1,
  );
  assertSplit(rounded(split).runs, {
    1: { processing: 10, idle: 0, start: 0 },
    2: { processing: 10, idle: 0, start: 0 },
  });
  // Waiting is reported, not charged.
  assert.deepEqual(
    requestTimes([{ start: 0, forwarded: 10_000, end: 20_000 }, { start: 25_000 }], 30_000),
    { processingMs: 10_000, waitingMs: 15_000 },
  );
  // A request cancelled while waiting was never processed; one forwarded at once never waited.
  assert.deepEqual(
    requestTimes(
      [
        { start: 0, end: 4_000 },
        { start: 5_000, forwarded: 5_000 },
      ],
      8_000,
    ),
    { processingMs: 3_000, waitingMs: 4_000 },
  );
});

test("an idle second splits among the tasks with a run open, then among each task's runs", () => {
  // Task 7 runs a team of three agents, task 8 one agent; nothing is processed.
  const split = podSplit(
    [
      podRun(1, "7", 0, 30_000),
      podRun(2, "7", 0, 30_000),
      podRun(3, "7", 0, 30_000),
      podRun(4, "8", 0, 30_000),
    ],
    [],
    30_000,
    1,
  );
  // Each task pays half, 15; task 7's three agents 5 each.
  assertSplit(rounded(split).runs, {
    1: { processing: 0, idle: 5, start: 0 },
    2: { processing: 0, idle: 5, start: 0 },
    3: { processing: 0, idle: 5, start: 0 },
    4: { processing: 0, idle: 15, start: 0 },
  });
  assert.equal(total(split), 30);
});

test("a team's agents on one pod pay their own requests, and their task's idle time", () => {
  // Task 7's merge agent and two members, alone on the pod for 60 s.
  const split = podSplit(
    [
      podRun(1, "7", 0, 60_000, [[0, 10_000]]),
      podRun(2, "7", 0, 60_000, [[10_000, 40_000]]),
      podRun(3, "7", 0, 60_000, [[20_000, 40_000]]),
    ],
    [],
    60_000,
    1,
  );
  // 0-10 s: the merge agent's request. 10-20 s: member 2's. 20-40 s: both members'. 40-60 s
  // idle, among the task's three runs.
  assertSplit(rounded(split).runs, {
    1: { processing: 10, idle: 20 / 3, start: 0 },
    2: { processing: 20, idle: 20 / 3, start: 0 },
    3: { processing: 10, idle: 20 / 3, start: 0 },
  });
  assert.equal(total(split), 60);
});

test("the pod's start goes to the runs that waited for it, as its own figure", () => {
  // The pod was created at 0. Runs 1 and 2 waited for it, and started on the gateway at 100 and
  // 102 s; run 3 joined later, already serving, at 150 s.
  const split = podSplit(
    [
      podRun(1, "7", 0, 200_000, [], 100_000),
      podRun(2, "8", 0, 200_000, [], 102_000),
      podRun(3, "9", 150_000, 200_000),
    ],
    [],
    200_000,
    1,
  );
  // 0-100 s: start, between runs 1 and 2. 100-102 s: run 1 open alone, idle. 102-150 s: idle
  // between two tasks; 150-200 s among three.
  assertSplit(rounded(split).runs, {
    1: { processing: 0, idle: 2 + 24 + 50 / 3, start: 50 },
    2: { processing: 0, idle: 24 + 50 / 3, start: 50 },
    3: { processing: 0, idle: 50 / 3, start: 0 },
  });
  assert.equal(total(split), 200);
});

test("kept time goes to the keepers, and a request after its run's end costs nothing more", () => {
  const split = podSplit(
    [
      // Its request goes on after its end at 40 s: only the 10 s before count.
      podRun(1, "7", 0, 40_000, [[30_000, 50_000]]),
      podRun(2, "8", 20_000, 60_000),
      // Still on the pod: counts until now.
      podRun(3, "9", 100_000, undefined, [[110_000]]),
    ],
    [
      { task: "7", from: 40_000, to: 100_000 },
      { task: "8", from: 60_000 },
    ],
    120_000,
    1,
  );
  // 0-20 s: run 1 idle alone. 20-30 s: idle, runs 1 and 2. 30-40 s: run 1's request. 40-60 s:
  // run 2 idle alone. 60-100 s: kept by tasks 7 and 8. 100-110 s: run 3 idle; 110-120 s, its
  // request, still going.
  assertSplit(rounded(split), {
    runs: {
      1: { processing: 10, idle: 25, start: 0 },
      2: { processing: 0, idle: 25, start: 0 },
      3: { processing: 10, idle: 10, start: 0 },
    },
    kept: { 7: 20, 8: 20 },
  });
  assert.equal(total(split), 120);
});

test("the parts of every second add up to the pod's price over the time it was used or kept", () => {
  // A seeded mix of tasks, runs, starts, requests and keeps, at a price of 0.0004 per second.
  let seed = 7;
  const random = () => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed / 2_147_483_648;
  };
  /** Whole seconds, in milliseconds, below `ms`. */
  const seconds = (ms: number) => Math.floor((random() * ms) / 1_000) * 1_000;
  const price = 0.0004;
  const runs: PodRun[] = [];
  for (let id = 1; id <= 12; id++) {
    const start = seconds(500_000);
    const opened = id <= 3 ? 50_000 + id * 1_000 : start;
    const end = random() < 0.8 ? Math.max(start, opened) + seconds(300_000) : undefined;
    const requests = Array.from({ length: Math.floor(random() * 8) }, () => {
      const from = start + seconds(300_000);
      return { from, to: random() < 0.9 ? from + seconds(40_000) : undefined };
    });
    runs.push({
      id,
      task: String(1 + Math.floor(random() * 4)),
      start: id <= 3 ? 0 : start,
      opened,
      end,
      pricePerSecond: price,
      requests,
    });
  }
  const kept = [
    { task: "1", from: 200_000, to: 900_000 },
    { task: "3", from: 600_000 },
  ];
  const now = 1_000_000;
  const split = podSplit(runs, kept, now, price);
  // The seconds some run's time, from its cost's start to its end, or a keep covers.
  const covered = new Set<number>();
  for (const run of runs) {
    for (let t = run.start; t < Math.min(run.end ?? now, now); t += 1_000) covered.add(t);
  }
  for (const keep of kept) {
    for (let t = keep.from; t < Math.min(keep.to ?? now, now); t += 1_000) covered.add(t);
  }
  assert.ok(covered.size > 0);
  let sum = 0;
  for (const parts of split.runs.values()) sum += partsCost(parts);
  for (const cost of split.kept.values()) sum += cost;
  assert.ok(Math.abs(sum - covered.size * price) < 1e-9, `${sum} != ${covered.size * price}`);
});

test("a pod costs its time; a worker its busy time", () => {
  assert.equal(meterCost({ kind: "time", pricePerSecond: 0.5 }, 1_000, [], 11_000), 5);
  assert.equal(
    meterCost({ kind: "busy", pricePerSecond: 0.5, idleMs: 0 }, 0, [{ start: 0, end: 4_000 }], 99),
    2,
  );
  const none = samples(0, "none", "none");
  const busy = { kind: "busy" as const, pricePerSecond: 0.5, idleMs: 0 };
  assert.equal(meterCost(busy, 0, [{ start: 0, end: 4_000 }], 99, none), 0);
});

test("sums requests as OpenRouter reports a key's: tokens, largest prompt and streamed throughput", () => {
  const usage = summarize(
    [
      { start: 0, streamed: true, firstByte: 1_000, end: 3_000, input: 1_000, output: 100 },
      { start: 5_000, streamed: true, firstByte: 5_500, end: 6_500, input: 3_000, output: 20 },
      { start: 7_000, end: 7_100 },
      // A plain response arrives whole: its tokens count, not its speed.
      { start: 8_000, firstByte: 8_900, end: 8_901, input: 10, output: 50 },
    ],
    { kind: "time", pricePerSecond: 0.001 },
    0,
    10_000,
  );
  assert.deepEqual(usage, {
    requests: 4,
    inputTokens: 4_010,
    outputTokens: 170,
    maxInputTokens: 3_000,
    tokensPerSecond: 35,
    cost: 0.01,
    start: 0,
    end: 10_000,
  });
});

test("reads JSON events across chunks, and knows when a comment may go between them", () => {
  const seen: unknown[] = [];
  const reader = new EventReader((data) => seen.push(data));
  assert.ok(reader.atBoundary);
  reader.feed('data: {"a"');
  assert.ok(!reader.atBoundary);
  reader.feed(":1}\n");
  assert.ok(!reader.atBoundary);
  reader.feed("\ndata: not json\n\ndata: [DONE]\n\n");
  assert.ok(reader.atBoundary);
  assert.deepEqual(seen, [{ a: 1 }]);
});
