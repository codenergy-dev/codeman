import assert from "node:assert/strict";
import { test } from "node:test";
import { FakeGpu } from "../testing/fake-gpu.ts";
import {
  deadline,
  downloadBudgetMs,
  type Endpoint,
  endpointProblems,
  MAX_REALLOCATIONS,
  type Pod,
  PodPhases,
  PodUnavailable,
  podCost,
  RUNPOD_PHASE_WORDS,
  SlowNodes,
  waitUntilReady,
} from "./gpu.ts";
import { ENGINE_RELEASES, imageBytes } from "./images.ts";

const fine: Endpoint = {
  id: "ep1",
  type: "QUEUE",
  workersMin: 0,
  workersMax: 1,
  idleTimeoutSeconds: 5,
  gpuCount: 1,
  env: {},
};

test("accepts an endpoint with flex workers only, one at most, and an idle timeout of 5 minutes at most", () => {
  assert.deepEqual(endpointProblems(fine), []);
  assert.deepEqual(endpointProblems({ ...fine, idleTimeoutSeconds: 300 }), []);
});

test("refuses an endpoint that bills when idle or may run several workers", () => {
  const problems = endpointProblems({
    ...fine,
    type: "LOAD_BALANCER",
    workersMin: 1,
    workersMax: 3,
    idleTimeoutSeconds: 600,
  });
  assert.equal(problems.length, 4);
  assert.match(problems[0] ?? "", /queue-based/);
  assert.match(problems[1] ?? "", /active worker/);
  assert.match(problems[2] ?? "", /set max workers to 1/);
  assert.match(problems[3] ?? "", /600 seconds; set it to 300 seconds or less/);
  assert.match(endpointProblems({ ...fine, workersMax: 0 })[0] ?? "", /7 days without requests/);
  assert.match(endpointProblems({ ...fine, idleTimeoutSeconds: undefined })[0] ?? "", /unknown/);
});

test("a run's deadline is when the pod's price adds up to its limit", () => {
  const start = new Date("2026-10-03T12:00:00Z");
  // US$ 0.72 per hour: US$ 1.80 lasts two and a half hours.
  assert.deepEqual(deadline(start, 1.8, 0.0002), new Date("2026-10-03T14:30:00Z"));
  assert.throws(() => deadline(start, 1, 0), /positive/);
  assert.ok(Math.abs(podCost(start, new Date("2026-10-03T12:30:00Z"), 0.0002) - 0.36) < 1e-12);
  assert.equal(podCost(start, new Date("2026-10-03T11:00:00Z"), 0.0002), 0);
});

const noWait = async () => undefined;

test("waits until the pod runs and its service answers", async () => {
  const gpu = new FakeGpu();
  gpu.startAfter = 2;
  const pod = await gpu.pods.create({
    name: "n",
    image: "i",
    env: {},
    port: 8080,
    gpuType: "GPU-A",
    diskGb: 1,
  });
  let asked = 0;
  const ready = await waitUntilReady(gpu.pods, pod.id, async () => ++asked > 1, {
    timeoutMs: 60_000,
    intervalMs: 10_000,
    wait: noWait,
  });
  assert.equal(ready.status, "running");
  assert.equal(asked, 2, "asked only once the pod runs");
});

test("stops waiting for a pod that fails, disappears or takes too long", async () => {
  const gpu = new FakeGpu();
  const spec = { name: "n", image: "i", env: {}, port: 8080, gpuType: "GPU-A", diskGb: 1 };
  const failed = await gpu.pods.create(spec);
  gpu.setStatus(failed.id, "failed");
  const options = { timeoutMs: 30_000, intervalMs: 10_000, wait: noWait };
  await assert.rejects(
    waitUntilReady(gpu.pods, failed.id, async () => true, options),
    /failed/,
  );
  await assert.rejects(
    waitUntilReady(gpu.pods, "gone", async () => true, options),
    /no longer/,
  );
  const slow = await gpu.pods.create(spec);
  await assert.rejects(
    waitUntilReady(gpu.pods, slow.id, async () => false, options),
    /not ready within 1 minutes/,
  );
});

const CREATED = new Date("2026-12-11T12:00:00Z");
/** `seconds` after `CREATED`. */
const after = (seconds: number) => new Date(CREATED.getTime() + seconds * 1000);
const starting: Pod = {
  id: "p1",
  name: "n",
  status: "starting",
  image: "i",
  env: {},
  gpuType: "GPU-A",
  createdAt: CREATED,
  pricePerSecond: undefined,
};

test("logs each change of a pod's phase, and its image's progress once a minute or each 10 points", () => {
  const phases = new PodPhases("p1");
  const lines: string[] = [];
  const read = (seconds: number, more: Partial<Pod>) =>
    lines.push(...phases.see({ ...starting, ...more }, after(seconds)));
  read(0, { phase: "allocating", phaseSince: after(0) });
  read(10, { phase: "downloading", phaseSince: after(8), pullingProgress: 0 });
  read(20, { phase: "downloading", phaseSince: after(8), pullingProgress: 4 });
  read(30, { phase: "downloading", phaseSince: after(8), pullingProgress: 12 });
  read(40, { phase: "downloading", phaseSince: after(8), pullingProgress: 15 });
  read(90, { phase: "downloading", phaseSince: after(8), pullingProgress: 15 });
  read(100, { phase: "downloading", phaseSince: after(8), pullingProgress: 16 });
  assert.equal(phases.pullingProgress, 16);
  read(370, { phase: "downloading", phaseSince: after(8), pullingProgress: 42.7 });
  read(630, { phase: "creating", phaseSince: after(624) });
  // A running pod whose provider gives no start: the read's time.
  read(730, { status: "running", phase: "running" });
  assert.deepEqual(lines, [
    "Pod p1 is waiting for a machine, 0 s after its creation.",
    "Pod p1 is downloading its image, 8 s after its creation.",
    "Pod p1 has pulled 12% of its image, 30 s after its creation.",
    "Pod p1 has pulled 15% of its image, 1 min 30 s after its creation.",
    "Pod p1 has pulled 42% of its image, 6 min 10 s after its creation.",
    "Pod p1 is creating its container, 10 min 24 s after its creation.",
    "Pod p1 is running its container, 12 min 10 s after its creation.",
  ]);
  assert.deepEqual(phases.lengths(), {
    allocating: 8_000,
    downloading: 616_000,
    creating: 106_000,
  });
  assert.equal(phases.pullingProgress, undefined, "only while it downloads");
});

test("a phase never starts before the last read that showed the phase before it", () => {
  // Salad's RTX 5090 of 2026-12-14: its instance's `update_time` did not move from downloading
  // to creating, which gave `downloading_s=0 creating_s=483.9`.
  const phases = new PodPhases("p1");
  const lines: string[] = [];
  const read = (seconds: number, more: Partial<Pod>) =>
    lines.push(...phases.see({ ...starting, ...more }, after(seconds)));
  read(10, { phase: "allocating", phaseSince: after(0) });
  read(45, { phase: "downloading", phaseSince: after(45), pullingProgress: 0 });
  read(200, { phase: "downloading", phaseSince: after(45), pullingProgress: 50 });
  read(365, { phase: "downloading", phaseSince: after(45), pullingProgress: 100 });
  read(398, { phase: "creating", phaseSince: after(45) });
  read(460, { phase: "creating", phaseSince: after(45) });
  // A running group's instances are not read: the read's time.
  read(531, { status: "running", phase: "running" });
  assert.deepEqual(lines, [
    "Pod p1 is waiting for a machine, 0 s after its creation.",
    "Pod p1 is downloading its image, 45 s after its creation.",
    "Pod p1 has pulled 50% of its image, 3 min 20 s after its creation.",
    "Pod p1 has pulled 100% of its image, 6 min 5 s after its creation.",
    "Pod p1 is creating its container, 6 min 5 s after its creation.",
    "Pod p1 is running its container, 8 min 51 s after its creation.",
  ]);
  assert.deepEqual(phases.lengths(), {
    allocating: 45_000,
    downloading: 320_000,
    creating: 166_000,
  });
  assert.deepEqual(phases.history(), [
    "      10 s  allocating",
    "      45 s  downloading 0%",
    "3 min 20 s  downloading 50%",
    " 6 min 5 s  downloading 100%",
    "6 min 38 s  creating",
    "8 min 51 s  running",
  ]);
  // On Runpod, a `startedAt` older than the last read that still said `STARTING` starts the
  // container at that read; one after it is kept.
  const runpod = new PodPhases("p2", RUNPOD_PHASE_WORDS);
  runpod.see({ ...starting, phase: "allocating", phaseSince: CREATED }, after(2));
  runpod.see({ ...starting, phase: "downloading" }, after(40));
  runpod.see({ ...starting, phase: "downloading" }, after(530));
  const running = runpod.see(
    { ...starting, status: "running", phase: "running", phaseSince: after(520) },
    after(545),
  );
  assert.deepEqual(running, ["Pod p2 is running its container, 8 min 50 s after its creation."]);
  assert.deepEqual(runpod.lengths(), { allocating: 40_000, downloading: 490_000 });
});

test("a pod's history lists each read that changed its phase or progress, from its creation", () => {
  const phases = new PodPhases("p1");
  const read = (seconds: number, more: Partial<Pod>) =>
    phases.see({ ...starting, ...more }, after(seconds));
  read(23, { phase: "allocating" });
  read(33, { phase: "allocating" });
  read(41, { phase: "downloading", pullingProgress: 0 });
  read(51, { phase: "downloading", pullingProgress: 0.4 });
  read(61, { phase: "downloading", pullingProgress: 12.3 });
  read(370, { phase: "downloading", pullingProgress: 12.9 });
  read(380, { phase: "downloading" });
  read(400, { phase: "creating" });
  read(410, { phase: "creating" });
  // A provider that says no phase: nothing.
  read(420, {});
  assert.deepEqual(phases.history(), [
    "      23 s  allocating",
    "      41 s  downloading 0%",
    " 1 min 1 s  downloading 12%",
    "6 min 20 s  downloading",
    "6 min 40 s  creating",
  ]);
  assert.deepEqual(new PodPhases("p1").history(), []);
});

test("a pod's history keeps its first reads and its last ones, and says how many it left out", () => {
  const phases = new PodPhases("p1");
  // 250 reads, each a change: a machine lost and found again at each read.
  for (let index = 0; index < 250; index++) {
    const pod: Partial<Pod> =
      index % 2 === 0
        ? { phase: "allocating" }
        : { phase: "downloading", pullingProgress: index / 2.5 };
    phases.see({ ...starting, ...pod }, after(index));
  }
  const history = phases.history();
  assert.equal(history.length, 201);
  assert.equal(history[0], "       0 s  allocating");
  assert.equal(history[99], "1 min 39 s  downloading 39%");
  assert.equal(history[100], "... 50 reads left out");
  assert.equal(history[101], "2 min 30 s  allocating");
  assert.equal(history.at(-1), " 4 min 9 s  downloading 99%");
});

test("a phase's length needs its end: the next phase's start, or the last read for the current one", () => {
  // First seen downloading: allocating ends at its start; downloading lasts to the last read.
  const downloading = new PodPhases("p1");
  downloading.see({ ...starting, phase: "downloading", phaseSince: after(8) }, after(10));
  downloading.see({ ...starting, phase: "downloading", pullingProgress: 63 }, after(1500));
  assert.deepEqual(downloading.lengths(), { allocating: 8_000, downloading: 1_492_000 });
  // Creating seen without downloading: neither allocating nor downloading is measured.
  const skipped = new PodPhases("p1");
  skipped.see({ ...starting, phase: "allocating" }, after(0));
  skipped.see({ ...starting, phase: "creating", phaseSince: after(40) }, after(50));
  skipped.see({ ...starting, phase: "running", phaseSince: after(70) }, after(80));
  assert.deepEqual(skipped.lengths(), { creating: 30_000 });
});

test("a pod first seen running, or whose provider says no phase, logs and measures nothing", () => {
  const running = new PodPhases("p1");
  assert.deepEqual(running.see({ ...starting, status: "running", phase: "running" }, after(9)), []);
  const runpod = new PodPhases("p1");
  assert.deepEqual(runpod.see(starting, after(0)), []);
  assert.deepEqual(runpod.see({ ...starting, status: "running" }, after(30)), []);
  assert.deepEqual(runpod.lengths(), {});
  assert.equal(runpod.ending("still"), "");
  assert.equal(runpod.ending("last"), "");
});

test("a start that ends names the phase the pod was in, and its image's progress", async () => {
  const options = { timeoutMs: 60_000, intervalMs: 10_000, wait: noWait };
  const host = (...reads: Partial<Pod>[]) => {
    let index = 0;
    return {
      get: async () => ({ ...starting, ...reads[Math.min(index++, reads.length - 1)] }),
    };
  };
  const ending = async (...reads: Partial<Pod>[]) =>
    waitUntilReady(host(...reads), "p1", async () => false, options).then(
      () => assert.fail("it served"),
      (error: Error) => error,
    );
  assert.equal(
    (await ending({ phase: "allocating" }, { phase: "downloading", pullingProgress: 63.4 }))
      .message,
    "Pod p1 was not ready within 1 minutes: it was still downloading its image (63%).",
  );
  assert.equal(
    (await ending({ phase: "creating" })).message,
    "Pod p1 was not ready within 1 minutes: it was still creating its container.",
  );
  assert.equal(
    (await ending({ status: "running", phase: "running" })).message,
    "Pod p1 was not ready within 1 minutes: its container was running but did not serve yet.",
  );
  assert.equal(
    (await ending({ phase: "downloading", pullingProgress: 20 }, { status: "failed" })).message,
    "Pod p1 is failed: it was last seen downloading its image (20%).",
  );
  // Still waiting for a machine once the allocation's time passed: unavailable, as before.
  const unallocated = await waitUntilReady(
    host({ phase: "allocating", allocated: false }),
    "p1",
    async () => false,
    { ...options, allocationMs: 30_000 },
  ).catch((error: unknown) => error);
  assert.ok(unallocated instanceof PodUnavailable);
  assert.equal(unallocated.message, "Pod p1 got no machine within 1 minutes.");
});

test("waiting logs the pod's phases on the given clock, and a provider without phases as before", async () => {
  const gpu = new FakeGpu({ now: () => CREATED });
  gpu.startAfter = 3;
  gpu.phases = (get) =>
    get === 1
      ? { phase: "downloading", phaseSince: after(8), pullingProgress: 0 }
      : get === 2
        ? { phase: "downloading", pullingProgress: 50 }
        : { phase: "creating", phaseSince: after(25) };
  const spec = { name: "n", image: "i", env: {}, port: 8080, gpuType: "GPU-A", diskGb: 1 };
  const pod = await gpu.pods.create(spec);
  let clock = after(10).getTime();
  const lines: string[] = [];
  await waitUntilReady(gpu.pods, pod.id, async () => true, {
    timeoutMs: 60_000,
    wait: async (ms) => {
      clock += ms;
    },
    now: () => new Date(clock),
    log: (line) => lines.push(line),
  });
  assert.deepEqual(lines, [
    "Pod pod1 is downloading its image, 8 s after its creation.",
    "Pod pod1 has pulled 50% of its image, 20 s after its creation.",
    "Pod pod1 is creating its container, 25 s after its creation.",
  ]);

  // Runpod says no phase: no line, and its messages as before.
  const runpod = new FakeGpu();
  const failed = await runpod.pods.create(spec);
  runpod.setStatus(failed.id, "failed");
  const quiet: string[] = [];
  const options = {
    timeoutMs: 30_000,
    intervalMs: 10_000,
    wait: noWait,
    log: (line: string) => quiet.push(line),
  };
  const message = (id: string, ready = async () => true) =>
    waitUntilReady(runpod.pods, id, ready, options).then(
      () => "",
      (error: Error) => error.message,
    );
  assert.equal(await message(failed.id), "Pod pod1 is failed.");
  assert.equal(await message("gone"), "Pod gone no longer exists.");
  const slow = await runpod.pods.create(spec);
  assert.equal(
    await message(slow.id, async () => false),
    "Pod pod2 was not ready within 1 minutes.",
  );
  assert.deepEqual(quiet, []);
});

const VLLM_BYTES = 9.21e9;
const MINUTE = 60_000;

test("a node may download for 2 minutes per GB of the image's compressed size, recorded by its digest", () => {
  assert.equal(imageBytes(ENGINE_RELEASES.vllm?.image ?? ""), 9.21e9);
  assert.equal(imageBytes(ENGINE_RELEASES.ollama?.image ?? ""), 3.37e9);
  assert.equal(imageBytes("docker.io/someone/else@sha256:1"), undefined);
  assert.equal(downloadBudgetMs(9.21e9), 18.42 * MINUTE);
  assert.equal(Math.round(downloadBudgetMs(3.37e9)), 6.74 * MINUTE);
  assert.equal(MAX_REALLOCATIONS, 3);
});

/** A read of a pod downloading since `since` seconds after `CREATED`, at `progress` percent. */
const downloading = (since: number, progress?: number): Pod => ({
  ...starting,
  phase: "downloading",
  phaseSince: after(since),
  ...(progress === undefined ? {} : { pullingProgress: progress }),
});

test("a node that downloads for the whole budget is too slow, whatever its pace", () => {
  const nodes = new SlowNodes("p1", VLLM_BYTES);
  // 18 min 25 s for 9.21 GB; downloading since 8 s, at a pace that would finish in time.
  assert.equal(nodes.see(downloading(8, 10), after(10)), undefined);
  assert.equal(nodes.see(downloading(8, 60), after(8 + 1105)), undefined, "a second short");
  const slow = nodes.see(downloading(8, 61), after(8 + 1106));
  assert.equal(slow?.why, "budget");
  assert.equal(slow?.downloadedMs, 1106_000);
  assert.equal(
    slow && nodes.moveLine(slow),
    "Pod p1 moves to another node (2 of 4): it pulled 61% of its image in 18 min 26 s, past the 18 min 25 s allowed for 9.2 GB.",
  );
  // A provider that gives no progress: the budget alone judges.
  const blind = new SlowNodes("p1", VLLM_BYTES);
  assert.equal(blind.see(downloading(0), after(17 * 60)), undefined);
  const cut = blind.see(downloading(0), after(19 * 60));
  assert.equal(cut?.why, "budget");
  assert.equal(
    cut && blind.moveLine(cut),
    "Pod p1 moves to another node (2 of 4): it downloaded its image for 19 min, past the 18 min 25 s allowed for 9.2 GB.",
  );
});

test("once a node has downloaded for 5 minutes, a pace over twice the budget is too slow", () => {
  // 4% in 5 min: 2 h 5 min for the whole, over twice 18 min 25 s.
  const slow = new SlowNodes("p1", VLLM_BYTES);
  assert.equal(slow.see(downloading(0, 1), after(4 * 60 + 50)), undefined, "not before 5 min");
  const paced = slow.see(downloading(0, 4), after(5 * 60));
  assert.equal(paced?.why, "pace");
  assert.equal(paced?.projectedMs, 125 * MINUTE);
  assert.equal(
    paced && slow.moveLine(paced),
    "Pod p1 moves to another node (2 of 4): it pulled 4% of its image in 5 min, a pace of 2 h 5 min for 9.2 GB, over twice the 18 min 25 s allowed.",
  );
  // No progress after 5 minutes counts as too slow.
  const stalled = new SlowNodes("p1", VLLM_BYTES);
  const none = stalled.see(downloading(0, 0), after(5 * 60));
  assert.equal(none?.why, "pace");
  assert.equal(none?.projectedMs, Number.POSITIVE_INFINITY);
  assert.equal(
    none && stalled.moveLine(none),
    "Pod p1 moves to another node (2 of 4): it pulled 0% of its image in 5 min: no progress, against the 18 min 25 s allowed for 9.2 GB.",
  );
  // A node on its way: 14% in 5 min takes 35 min 43 s, within twice the budget.
  const fast = new SlowNodes("p1", VLLM_BYTES);
  assert.equal(fast.see(downloading(0, 14), after(5 * 60)), undefined);
  assert.equal(fast.see(downloading(0, 40), after(12 * 60)), undefined);
  // The pod moved on to creating its container: nothing to judge.
  assert.equal(fast.see({ ...starting, phase: "creating" }, after(30 * 60)), undefined);
});

test("a node's download is timed from its own start, and from the move at the latest", () => {
  const nodes = new SlowNodes("p1", VLLM_BYTES);
  assert.equal(nodes.see(downloading(0, 0), after(5 * 60))?.why, "pace");
  nodes.moved(after(5 * 60));
  assert.equal(nodes.reallocations, 1);
  // The provider still shows the first node's download: timed from the move, so not cut again.
  assert.equal(nodes.see(downloading(0, 0), after(5 * 60 + 10)), undefined);
  // The next node downloads from 6 min, as its `phaseSince` says.
  assert.equal(nodes.see({ ...starting, phase: "allocating" }, after(5 * 60 + 20)), undefined);
  assert.equal(nodes.see(downloading(6 * 60, 2), after(10 * 60 + 50)), undefined);
  const second = nodes.see(downloading(6 * 60, 3), after(11 * 60));
  assert.equal(second?.downloadedMs, 5 * MINUTE);
  assert.equal(
    second && nodes.moveLine(second),
    "Pod p1 moves to another node (3 of 4): it pulled 3% of its image in 5 min, a pace of 2 h 46 min for 9.2 GB, over twice the 18 min 25 s allowed.",
  );
  assert.equal(
    second && nodes.exhausted(second),
    "Pod p1 found no node that downloads its image fast enough: 2 nodes, the last at 3% after 5 min.",
  );
  // A move that failed is tried again a minute later.
  nodes.failed(after(11 * 60));
  assert.equal(nodes.see(downloading(6 * 60, 3), after(11 * 60 + 50)), undefined);
  assert.equal(nodes.see(downloading(6 * 60, 3), after(12 * 60))?.why, "pace");
});

/** A clock that `wait` moves, from `CREATED`. */
function testClock() {
  let at = CREATED.getTime();
  return {
    now: () => new Date(at),
    wait: async (ms: number) => {
      at += ms;
    },
    at: () => at,
  };
}

/** Each node's reads, from the ms since it started (the creation, or its move) and its start. */
type NodeReads = (ms: number, start: number) => Partial<Pod>;

/**
 * A provider whose pod goes through `nodes` in turn, the last one again, each from its move: as
 * Salad's instance, reallocated. Each move is recorded; `refuse` makes the next ones fail.
 */
function movingHost(clock: ReturnType<typeof testClock>, nodes: readonly NodeReads[]) {
  let start = CREATED.getTime();
  const moves: number[] = [];
  const host = {
    moves,
    refuse: 0,
    get: async (): Promise<Pod> => {
      const node = nodes[Math.min(moves.length, nodes.length - 1)] as NodeReads;
      return { ...starting, ...node(clock.at() - start, start) };
    },
    reallocate: async () => {
      if (host.refuse > 0) {
        host.refuse--;
        throw new Error("Salad POST .../reallocate failed with 429: Too Many Requests");
      }
      moves.push(clock.at() - CREATED.getTime());
      start = clock.at();
      return true;
    },
  };
  return host;
}

/** A node that waits `wait` s for a machine, then downloads at `perMinute` points a minute. */
const node =
  (perMinute: number, wait = 0, serves?: number): NodeReads =>
  (ms, start) => {
    if (ms < wait * 1000) {
      return { phase: "allocating", phaseSince: new Date(start), allocated: false };
    }
    if (serves !== undefined && ms >= serves * 1000) {
      return { status: "running", phase: "running", allocated: true };
    }
    const downloaded = ms - wait * 1000;
    return {
      phase: "downloading",
      phaseSince: new Date(start + wait * 1000),
      pullingProgress: Math.min(99, (perMinute * downloaded) / MINUTE),
      allocated: true,
    };
  };

/** What `waitUntilReady` takes for a Salad pod's creator, as `open-key` gives it. */
const creator = (clock: ReturnType<typeof testClock>, lines: string[]) => ({
  timeoutMs: 25 * MINUTE,
  allocationMs: 10 * MINUTE,
  wait: clock.wait,
  now: clock.now,
  log: (line: string) => lines.push(line),
  nodes: { moves: true, imageBytes: VLLM_BYTES, timeoutMs: 25 * MINUTE, allocationMs: 10 * MINUTE },
});

test("a pod moves off a slow node, and the next one serves", async () => {
  const clock = testClock();
  const lines: string[] = [];
  // 1 point a minute; then a node that serves after 8 minutes.
  const host = movingHost(clock, [node(1), node(15, 20, 8 * 60)]);
  const pod = await waitUntilReady(host, "p1", async () => true, creator(clock, lines));
  assert.equal(pod.status, "running");
  assert.deepEqual(host.moves, [5 * MINUTE]);
  assert.ok(
    lines.includes(
      "Pod p1 moves to another node (2 of 4): it pulled 5% of its image in 5 min, a pace of 1 h 40 min for 9.2 GB, over twice the 18 min 25 s allowed.",
    ),
    lines.join("\n"),
  );
  assert.ok(lines.includes("Pod p1 is waiting for a machine, 5 min after its creation."));
});

test("a pod that found no fast node after 3 moves is unavailable", async () => {
  const clock = testClock();
  const lines: string[] = [];
  const host = movingHost(clock, [node(0)]);
  const error = await waitUntilReady(host, "p1", async () => true, creator(clock, lines)).catch(
    (caught: unknown) => caught,
  );
  assert.ok(error instanceof PodUnavailable);
  assert.equal(
    error.message,
    "Pod p1 found no node that downloads its image fast enough: 4 nodes, the last at 0% after 5 min.",
  );
  assert.deepEqual(host.moves, [5 * MINUTE, 10 * MINUTE, 15 * MINUTE]);
  assert.equal(lines.filter((line) => line.includes(" moves to another node ")).length, 3);
  assert.ok(lines.some((line) => line.includes("(4 of 4)")));
});

test("the start's and the allocation's deadlines count again from each move", async () => {
  // A node that uses its whole budget at 12 points a minute is cut at 18 min 30 s; the next one
  // waits 9 minutes for a machine, past the creation's 25 minutes, then serves.
  const clock = testClock();
  const host = movingHost(clock, [node(3), node(30, 9 * 60, 14 * 60)]);
  const pod = await waitUntilReady(host, "p1", async () => true, creator(clock, []));
  assert.equal(pod.status, "running");
  assert.deepEqual(host.moves, [18 * MINUTE + 30_000]);
  assert.ok(clock.at() - CREATED.getTime() > 32 * MINUTE);

  // A next node that gets no machine: unavailable 10 minutes after the move.
  const late = testClock();
  const stuck = movingHost(late, [node(3), node(30, 60 * 60)]);
  const unallocated = await waitUntilReady(stuck, "p1", async () => true, creator(late, [])).catch(
    (caught: unknown) => caught,
  );
  assert.ok(unallocated instanceof PodUnavailable);
  assert.equal(
    unallocated.message,
    "Pod p1 got no machine within 10 minutes of its last move to another node.",
  );
  assert.equal(late.at() - CREATED.getTime(), 28 * MINUTE + 30_000);

  // A next node whose container runs but never serves: 25 minutes after the move.
  const slow = testClock();
  const unserved = movingHost(slow, [node(3), node(30, 0, 3 * 60)]);
  const timedOut = await waitUntilReady(unserved, "p1", async () => false, creator(slow, [])).catch(
    (caught: unknown) => caught,
  );
  assert.ok(timedOut instanceof Error && !(timedOut instanceof PodUnavailable));
  assert.equal(
    timedOut.message,
    "Pod p1 was not ready within 25 minutes of its last move to another node: its container was running but did not serve yet.",
  );
  assert.equal(slow.at() - CREATED.getTime(), 43 * MINUTE + 30_000);
});

test("a move Salad refuses is logged, and tried again a minute later", async () => {
  const clock = testClock();
  const lines: string[] = [];
  const host = movingHost(clock, [node(1), node(15, 20, 8 * 60)]);
  host.refuse = 1;
  await waitUntilReady(host, "p1", async () => true, creator(clock, lines));
  assert.deepEqual(host.moves, [6 * MINUTE]);
  assert.ok(
    lines.includes(
      "Pod p1 could not move to another node, and keeps downloading on this one: Salad POST .../reallocate failed with 429: Too Many Requests",
    ),
  );
});

test("only the creator moves a pod; another task's wait counts its deadlines again from a move it sees", async () => {
  const clock = testClock();
  // The creator moves the pod at 18 min 30 s; the next node waits 9 minutes for a machine.
  const host = movingHost(clock, [node(3), node(30, 9 * 60, 14 * 60)]);
  let get = 0;
  const watched = {
    get: async () => {
      // The creator's move, as another task's reads see it.
      if (++get === 112) await host.reallocate();
      return host.get();
    },
    reallocate: async () => assert.fail("only the creator moves the pod"),
  };
  const pod = await waitUntilReady(watched, "p1", async () => true, {
    ...creator(clock, []),
    nodes: { moves: false, timeoutMs: 25 * MINUTE, allocationMs: 10 * MINUTE },
  });
  assert.equal(pod.status, "running");
  assert.equal(host.moves.length, 1);
  // Without `nodes`, as on Runpod: nothing moves, and the allocation ends the wait.
  const plain = testClock();
  const unmoved = movingHost(plain, [node(3), node(30, 9 * 60, 14 * 60)]);
  let reads = 0;
  const error = await waitUntilReady(
    {
      get: async () => {
        if (++reads === 112) await unmoved.reallocate();
        return unmoved.get();
      },
    },
    "p1",
    async () => true,
    { timeoutMs: 25 * MINUTE, allocationMs: 10 * MINUTE, wait: plain.wait, now: plain.now },
  ).catch((caught: unknown) => caught);
  assert.ok(error instanceof PodUnavailable);
});

test("a pod's history lists each move, and its phases add up over its nodes", () => {
  const phases = new PodPhases("p1");
  phases.see({ ...starting, phase: "allocating" }, after(0));
  phases.see(downloading(8, 0), after(10));
  phases.see(downloading(8, 2), after(300));
  phases.reallocated(after(308));
  assert.equal(phases.reallocations, 1);
  phases.see({ ...starting, phase: "allocating", phaseSince: after(309) }, after(310));
  assert.equal(phases.moves, 1);
  phases.see(downloading(320, 0), after(330));
  phases.see({ ...starting, phase: "creating", phaseSince: after(620) }, after(630));
  phases.see(
    { ...starting, status: "running", phase: "running", phaseSince: after(700) },
    after(710),
  );
  assert.deepEqual(phases.history(), [
    "        0 s  allocating",
    "       10 s  downloading 0%",
    "      5 min  downloading 2%",
    "  5 min 8 s  reallocated (node 2 of 4)",
    " 5 min 10 s  allocating",
    " 5 min 30 s  downloading 0%",
    "10 min 30 s  creating",
    "11 min 50 s  running",
  ]);
  // Waiting for a machine 8 s, then 11 s; downloading 5 min 1 s, then 5 min.
  assert.deepEqual(phases.lengths(), {
    allocating: 19_000,
    downloading: 601_000,
    creating: 80_000,
  });
});

test("a Runpod pod's states are logged and measured in Runpod's words, without a creating phase", () => {
  const phases = new PodPhases("p1", RUNPOD_PHASE_WORDS);
  const lines: string[] = [];
  const read = (seconds: number, more: Partial<Pod>) =>
    lines.push(...phases.see({ ...starting, ...more }, after(seconds)));
  read(2, { phase: "allocating", phaseSince: CREATED });
  read(40, { phase: "downloading" });
  read(50, { phase: "downloading" });
  assert.equal(phases.ending("still"), `: it was still ${RUNPOD_PHASE_WORDS.doing.downloading}`);
  assert.equal(phases.neverRan(), `: it was last seen ${RUNPOD_PHASE_WORDS.doing.downloading}`);
  // `startedAt`: the container started at 9 min, read at 9 min 5 s.
  read(545, { status: "running", phase: "running", phaseSince: after(540) });
  assert.deepEqual(lines, [
    "Pod p1 is provisioning, 0 s after its creation.",
    "Pod p1 is starting (pulling its image and starting its container), 40 s after its creation.",
    "Pod p1 is running its container, 9 min after its creation.",
  ]);
  assert.deepEqual(phases.lengths(), { allocating: 40_000, downloading: 500_000 });
  assert.deepEqual(phases.history(), [
    "      2 s  provisioning",
    "     40 s  starting",
    "9 min 5 s  running",
  ]);
  assert.ok(phases.ran);
  // A pod still provisioning got its host: Runpod places a pod at its creation.
  const provisioning = new PodPhases("p2", RUNPOD_PHASE_WORDS);
  provisioning.see({ ...starting, phase: "allocating", phaseSince: CREATED }, after(5));
  assert.equal(provisioning.neverRan(), ": it was last seen provisioning");
  const salad = new PodPhases("p3");
  salad.see({ ...starting, phase: "allocating", phaseSince: CREATED }, after(5));
  assert.equal(salad.neverRan(), ": it got no machine");
});

test("a Runpod host whose gateway is silent past the image's budget from its creation is too slow, whatever its phase", () => {
  const hosts = new SlowNodes("p1", VLLM_BYTES, "host");
  // Runpod's status says running from the first read, while the host still pulls the image.
  const read = (seconds: number, answered = false) =>
    hosts.see({ ...starting, status: "running", phase: "running" }, after(seconds), answered);
  assert.equal(read(1), undefined);
  assert.equal(read(18 * 60), undefined);
  const slow = read(18 * 60 + 30);
  assert.equal(slow?.why, "budget");
  assert.equal(slow?.progress, undefined);
  assert.equal(
    hosts.moveLine(slow as NonNullable<typeof slow>),
    "Pod p1 is replaced by a new pod (2 of 4): its gateway had not answered after 18 min 30 s, past the 18 min 25 s allowed for 9.2 GB.",
  );
  // A gateway that answered ends the start, even one that does not serve yet.
  assert.equal(read(19 * 60, true), undefined);
  // Seen starting, as step 36 knew it, the rule is the same.
  const seenStarting = new SlowNodes("p1", VLLM_BYTES, "host");
  assert.equal(seenStarting.see({ ...starting, phase: "downloading" }, after(1000)), undefined);
  assert.equal(seenStarting.see({ ...starting, phase: "downloading" }, after(1110))?.why, "budget");
  hosts.moved(after(18 * 60 + 30), "p2");
  assert.equal(hosts.reallocations, 1);
  // The new pod's start is timed from its own creation.
  const second = { ...starting, id: "p2", createdAt: after(18 * 60 + 30) };
  assert.equal(hosts.see({ ...second, phase: "allocating" }, after(1200)), undefined);
  assert.equal(hosts.see({ ...second, phase: "downloading" }, after(1110 + 1100)), undefined);
  const again = hosts.see({ ...second, phase: "running" }, after(1110 + 1110));
  assert.equal(
    hosts.exhausted(again as NonNullable<typeof again>),
    "Pod p2 found no host that starts its image fast enough: 2 pods, the last with no answer from its gateway after 18 min 30 s.",
  );
});

/**
 * A provider whose pods each go through `reads`, by their number from 1, the last one again, from
 * their creation on the clock: as Runpod's pods, which a slow one's creator replaces. Each pod
 * created, retired, and refused is recorded; `refuse` makes the next creations fail.
 */
function replacingHost(clock: ReturnType<typeof testClock>, reads: readonly NodeReads[]) {
  const created = new Map<string, number>([["p1", CREATED.getTime()]]);
  const gone = new Set<string>();
  const host = {
    retired: [] as string[],
    why: [] as string[],
    refuse: 0,
    get: async (id: string): Promise<Pod | undefined> => {
      const at = created.get(id);
      if (at === undefined || gone.has(id)) return undefined;
      const number = Number(id.slice(1));
      const pod = reads[Math.min(number, reads.length) - 1] as NodeReads;
      return { ...starting, id, createdAt: new Date(at), ...pod(clock.at() - at, at) };
    },
    replace: {
      create: async (old: Pod): Promise<Pod> => {
        if (host.refuse > 0) {
          host.refuse--;
          throw new Error("Runpod created no pod with GPU-A: Secure Cloud has no room.");
        }
        const id = `p${created.size + 1}`;
        created.set(id, clock.at());
        assert.ok(!gone.has(old.id));
        return (await host.get(id)) as Pod;
      },
      retire: async (old: Pod, next: Pod, why: string) => {
        assert.ok(created.has(next.id));
        gone.add(old.id);
        host.retired.push(old.id);
        host.why.push(why);
      },
    },
  };
  return host;
}

/** A Runpod pod that provisions for 5 s, then starts, and runs its container at `runs` s. */
const runpodPod =
  (runs?: number): NodeReads =>
  (ms, start) => {
    if (ms < 5_000) return { phase: "allocating", phaseSince: new Date(start) };
    if (runs !== undefined && ms >= runs * 1000) {
      return { status: "running", phase: "running", phaseSince: new Date(start + runs * 1000) };
    }
    return { phase: "downloading" };
  };

/** What `waitUntilReady` takes for a Runpod pod's creator, as `open-key` gives it. */
const runpodCreator = (
  clock: ReturnType<typeof testClock>,
  lines: string[],
  host: ReturnType<typeof replacingHost>,
) => ({
  timeoutMs: 25 * MINUTE,
  allocationMs: 10 * MINUTE,
  wait: clock.wait,
  now: clock.now,
  log: (line: string) => lines.push(line),
  nodes: {
    moves: true,
    imageBytes: VLLM_BYTES,
    timeoutMs: 25 * MINUTE,
    allocationMs: 10 * MINUTE,
    replace: host.replace,
  },
});

test("a Runpod pod still starting past its budget is replaced, and the new pod serves, its deadlines from then", async () => {
  const clock = testClock();
  const lines: string[] = [];
  // The second pod runs its container 10 minutes after its creation: past the first's 25 minutes.
  const host = replacingHost(clock, [runpodPod(), runpodPod(10 * 60)]);
  const words = { phaseWords: RUNPOD_PHASE_WORDS };
  const served: string[] = [];
  const pod = await waitUntilReady(
    { ...words, get: host.get },
    "p1",
    async (ready) => {
      served.push(ready.id);
      return true;
    },
    runpodCreator(clock, lines, host),
  );
  assert.equal(pod.id, "p2");
  assert.deepEqual(served, ["p2"]);
  assert.deepEqual(host.retired, ["p1"]);
  assert.deepEqual(host.why, [
    "its gateway had not answered after 18 min 30 s, past the 18 min 25 s allowed for 9.2 GB",
  ]);
  assert.ok(clock.at() - CREATED.getTime() > 28 * MINUTE);
  assert.deepEqual(lines, [
    "Pod p1 is provisioning, 0 s after its creation.",
    "Pod p1 is starting (pulling its image and starting its container), 10 s after its creation.",
    "Pod p1 is replaced by a new pod (2 of 4): its gateway had not answered after 18 min 30 s, past the 18 min 25 s allowed for 9.2 GB.",
    // Read one interval after its creation.
    "Pod p2 is starting (pulling its image and starting its container), 10 s after its creation.",
    "Pod p2 is running its container, 10 min after its creation.",
  ]);
});

test("a Runpod start that found no fast host in 4 pods is unavailable, each slow pod retired", async () => {
  const clock = testClock();
  const lines: string[] = [];
  const host = replacingHost(clock, [runpodPod()]);
  const error = await waitUntilReady(
    { phaseWords: RUNPOD_PHASE_WORDS, get: host.get },
    "p1",
    async () => true,
    runpodCreator(clock, lines, host),
  ).catch((caught: unknown) => caught);
  assert.ok(error instanceof PodUnavailable);
  assert.equal(
    error.message,
    "Pod p4 found no host that starts its image fast enough: 4 pods, the last with no answer from its gateway after 18 min 30 s.",
  );
  // The last one is its creator's to end, as any pod whose start failed.
  assert.deepEqual(host.retired, ["p1", "p2", "p3"]);
  assert.ok(lines.includes(lines.find((line) => line.includes("(4 of 4)")) ?? "missing"));
});

/** A Runpod pod whose status says running from its first read, as on 2026-12-14 (decision 32). */
const runningAtOnce: NodeReads = (_ms, start) => ({
  status: "running",
  phase: "running",
  phaseSince: new Date(start + 1000),
});

test("a Runpod pod running from its first read, its gateway silent past the budget, is replaced, and the next one serves", async () => {
  const clock = testClock();
  const lines: string[] = [];
  const host = replacingHost(clock, [runningAtOnce]);
  const asked: string[] = [];
  const pod = await waitUntilReady(
    { phaseWords: RUNPOD_PHASE_WORDS, get: host.get },
    "p1",
    async (one) => {
      asked.push(one.id);
      if (one.id === "p1") return false;
      // The second pod's gateway answers 80 s after its creation, and serves 2 minutes later.
      const age = clock.at() - one.createdAt.getTime();
      return age >= 200_000 ? true : age >= 80_000 ? "answered" : false;
    },
    runpodCreator(clock, lines, host),
  );
  assert.equal(pod.id, "p2");
  assert.deepEqual(host.retired, ["p1"]);
  assert.deepEqual(host.why, [
    "its gateway had not answered after 18 min 30 s, past the 18 min 25 s allowed for 9.2 GB",
  ]);
  // Its status said nothing of the pull: no phase but running, which a first read never logs.
  assert.deepEqual(lines, [
    "Pod p1 is replaced by a new pod (2 of 4): its gateway had not answered after 18 min 30 s, past the 18 min 25 s allowed for 9.2 GB.",
    "Pod p2's gateway answered, 1 min 20 s after its creation; it does not serve yet.",
  ]);
  assert.ok(asked.includes("p1"), "the silent pod's gateway was asked");
  // The 4th silent pod is the last.
  const late = testClock();
  const silent = replacingHost(late, [runningAtOnce]);
  const error = await waitUntilReady(
    { phaseWords: RUNPOD_PHASE_WORDS, get: silent.get },
    "p1",
    async () => false,
    runpodCreator(late, [], silent),
  ).catch((caught: unknown) => caught);
  assert.ok(error instanceof PodUnavailable);
  assert.equal(
    error.message,
    "Pod p4 found no host that starts its image fast enough: 4 pods, the last with no answer from its gateway after 18 min 30 s.",
  );
  assert.deepEqual(silent.retired, ["p1", "p2", "p3"]);
});

test("a Runpod pod whose gateway answered within the budget is not replaced, however long it takes to serve", async () => {
  const clock = testClock();
  const lines: string[] = [];
  const host = replacingHost(clock, [runningAtOnce]);
  // The gateway answers 75 s after the creation, and serves at 22 minutes, past the budget.
  const pod = await waitUntilReady(
    { phaseWords: RUNPOD_PHASE_WORDS, get: host.get },
    "p1",
    async () => {
      const age = clock.at() - CREATED.getTime();
      return age >= 22 * MINUTE ? true : age >= 75_000 ? "answered" : false;
    },
    runpodCreator(clock, lines, host),
  );
  assert.equal(pod.id, "p1");
  assert.deepEqual(host.retired, []);
  assert.deepEqual(lines, [
    "Pod p1's gateway answered, 1 min 20 s after its creation; it does not serve yet.",
  ]);
});

test("a replacement Runpod cannot create is logged, and tried again a minute later", async () => {
  const clock = testClock();
  const lines: string[] = [];
  const host = replacingHost(clock, [runpodPod(), runpodPod(60)]);
  host.refuse = 1;
  const pod = await waitUntilReady(
    { phaseWords: RUNPOD_PHASE_WORDS, get: host.get },
    "p1",
    async () => true,
    runpodCreator(clock, lines, host),
  );
  assert.equal(pod.id, "p2");
  assert.ok(
    lines.includes(
      "Pod p1 could not be replaced, and keeps starting: Runpod created no pod with GPU-A: Secure Cloud has no room.",
    ),
    lines.join("\n"),
  );
  assert.equal(
    lines.filter((line) => line.includes("is replaced by a new pod (2 of 4)")).length,
    2,
  );
  // Tried again a minute after the refusal, at 19 min 30 s.
  assert.deepEqual(host.retired, ["p1"]);
  assert.ok(lines.includes("Pod p2 is running its container, 1 min after its creation."));
});

test("another task's wait follows the pod that replaced its pod, with deadlines from its creation", async () => {
  const clock = testClock();
  const lines: string[] = [];
  const host = replacingHost(clock, [runpodPod(), runpodPod(10 * 60)]);
  let reads = 0;
  let next: Pod | undefined;
  const pod = await waitUntilReady(
    {
      phaseWords: RUNPOD_PHASE_WORDS,
      get: async (id) => {
        // The creator replaces the pod at the 112th read, 18 min 30 s after its creation.
        if (++reads === 112) {
          const old = (await host.get("p1")) as Pod;
          next = await host.replace.create(old);
          await host.replace.retire(old, next, "slow");
        }
        return host.get(id);
      },
    },
    "p1",
    async () => true,
    {
      timeoutMs: 25 * MINUTE,
      wait: clock.wait,
      now: clock.now,
      log: (line: string) => lines.push(line),
      nodes: {
        moves: false,
        timeoutMs: 25 * MINUTE,
        follow: async (gone) => (gone === "p1" && next ? next : undefined),
      },
    },
  );
  assert.equal(pod.id, "p2");
  assert.ok(lines.includes("Pod p1 was replaced by pod p2; waiting for it."), lines.join("\n"));
  // Without a pod to follow, the wait ends as before.
  const lost = testClock();
  const alone = replacingHost(lost, [runpodPod()]);
  const error = await waitUntilReady(
    {
      get: async (id) => {
        if (lost.at() - CREATED.getTime() >= 5 * MINUTE) return undefined;
        return alone.get(id);
      },
    },
    "p1",
    async () => true,
    {
      timeoutMs: 25 * MINUTE,
      wait: lost.wait,
      now: lost.now,
      nodes: { moves: false, timeoutMs: 25 * MINUTE, follow: async () => undefined },
    },
  ).catch((caught: unknown) => caught);
  assert.ok(error instanceof Error);
  assert.match(
    error.message,
    /^Pod p1 no longer exists: it was last seen downloading its image\.$/,
  );
});

/** A `pullStuck` that records each pod asked about and when, in s from the first creation. */
function pulls(clock: ReturnType<typeof testClock>, stuck: (id: string) => boolean) {
  const asked: [string, number][] = [];
  return {
    asked,
    pullStuck: async (id: string) => {
      asked.push([id, (clock.at() - CREATED.getTime()) / 1000]);
      return stuck(id);
    },
  };
}

test("a Runpod pod whose image had not started downloading after 2 minutes is replaced at once", async () => {
  const clock = testClock();
  const lines: string[] = [];
  const host = replacingHost(clock, [runningAtOnce]);
  const { asked, pullStuck } = pulls(clock, (id) => id === "p1");
  const pod = await waitUntilReady(
    { phaseWords: RUNPOD_PHASE_WORDS, get: host.get, pullStuck },
    "p1",
    // The second pod serves 26 minutes after the start's first creation: its deadlines are its own.
    async (one) => one.id === "p2" && clock.at() - CREATED.getTime() >= 26 * MINUTE,
    {
      ...runpodCreator(clock, lines, host),
      nodes: { ...runpodCreator(clock, lines, host).nodes, imageBytes: 13e9 },
    },
  );
  assert.equal(pod.id, "p2");
  assert.deepEqual(host.retired, ["p1"]);
  assert.deepEqual(host.why, ["its image had not started downloading after 2 min"]);
  assert.deepEqual(lines, [
    "Pod p1 is replaced by a new pod (2 of 4): its image had not started downloading after 2 min.",
  ]);
  // Once per pod, 2 minutes after its own creation.
  assert.deepEqual(asked, [
    ["p1", 120],
    ["p2", 240],
  ]);
});

test("a Runpod pod that downloads, or whose log cannot be read, has its image's whole budget", async () => {
  for (const readable of [true, false]) {
    const clock = testClock();
    const lines: string[] = [];
    const host = replacingHost(clock, [runningAtOnce]);
    const { asked, pullStuck } = pulls(clock, () => {
      if (!readable) throw new Error("fetch failed for https://p1.example/secret");
      return false;
    });
    const pod = await waitUntilReady(
      { phaseWords: RUNPOD_PHASE_WORDS, get: host.get, pullStuck },
      "p1",
      async () => clock.at() - CREATED.getTime() >= 18 * MINUTE,
      runpodCreator(clock, lines, host),
    );
    assert.equal(pod.id, "p1");
    assert.deepEqual(host.retired, []);
    assert.deepEqual(asked, [["p1", 120]], "read once");
    assert.deepEqual(
      lines,
      readable
        ? []
        : [
            "Could not read whether pod p1's image is downloading; its gateway has 18 min 25 s from its creation to answer.",
          ],
    );
  }
});

test("a Runpod pod whose gateway answered within 2 minutes has its pull never asked about", async () => {
  const clock = testClock();
  const host = replacingHost(clock, [runningAtOnce]);
  const { asked, pullStuck } = pulls(clock, () => true);
  const pod = await waitUntilReady(
    { phaseWords: RUNPOD_PHASE_WORDS, get: host.get, pullStuck },
    "p1",
    async () => (clock.at() - CREATED.getTime() >= 5 * MINUTE ? true : "answered"),
    runpodCreator(clock, [], host),
  );
  assert.equal(pod.id, "p1");
  assert.deepEqual(asked, []);
});

test("the last Runpod pod of a start is judged by its budget alone", async () => {
  const clock = testClock();
  const host = replacingHost(clock, [runningAtOnce]);
  const { asked, pullStuck } = pulls(clock, () => true);
  const error = await waitUntilReady(
    { phaseWords: RUNPOD_PHASE_WORDS, get: host.get, pullStuck },
    "p1",
    async () => false,
    runpodCreator(clock, [], host),
  ).catch((caught: unknown) => caught);
  assert.ok(error instanceof PodUnavailable);
  assert.equal(
    error.message,
    "Pod p4 found no host that starts its image fast enough: 4 pods, the last with no answer from its gateway after 18 min 30 s.",
  );
  assert.deepEqual(host.retired, ["p1", "p2", "p3"]);
  assert.deepEqual(
    asked.map(([id]) => id),
    ["p1", "p2", "p3"],
  );
});

test("a stuck pull's replacement that fails is tried again a minute later, without another read", async () => {
  const clock = testClock();
  const lines: string[] = [];
  const host = replacingHost(clock, [runningAtOnce]);
  host.refuse = 1;
  const { asked, pullStuck } = pulls(clock, (id) => id === "p1");
  const pod = await waitUntilReady(
    { phaseWords: RUNPOD_PHASE_WORDS, get: host.get, pullStuck },
    "p1",
    async (one) => one.id === "p2",
    runpodCreator(clock, lines, host),
  );
  assert.equal(pod.id, "p2");
  assert.deepEqual(asked, [["p1", 120]]);
  assert.equal(pod.createdAt.getTime() - CREATED.getTime(), 3 * MINUTE);
  const replaced =
    "Pod p1 is replaced by a new pod (2 of 4): its image had not started downloading after 2 min.";
  assert.deepEqual(lines, [
    replaced,
    "Pod p1 could not be replaced, and keeps starting: Runpod created no pod with GPU-A: Secure Cloud has no room.",
    replaced,
  ]);
});

test("a wait that moves a Salad pod, or that joined a Runpod one, never asks about a pull", async () => {
  const clock = testClock();
  const { asked, pullStuck } = pulls(clock, () => true);
  const salad = movingHost(clock, [node(15, 0, 6 * 60)]);
  await waitUntilReady(
    { get: salad.get, reallocate: salad.reallocate, pullStuck },
    "p1",
    async () => true,
    creator(clock, []),
  );
  const joined = testClock();
  const runpod = replacingHost(joined, [runningAtOnce]);
  await waitUntilReady(
    { phaseWords: RUNPOD_PHASE_WORDS, get: runpod.get, pullStuck },
    "p1",
    async () => joined.at() - CREATED.getTime() >= 10 * MINUTE,
    {
      timeoutMs: 25 * MINUTE,
      wait: joined.wait,
      now: joined.now,
      nodes: {
        moves: false,
        imageBytes: VLLM_BYTES,
        timeoutMs: 25 * MINUTE,
        follow: async () => undefined,
      },
    },
  );
  assert.deepEqual(asked, []);
});
