import assert from "node:assert/strict";
import { test } from "node:test";
import { FakeGpu } from "../testing/fake-gpu.ts";
import {
  deadline,
  type Endpoint,
  endpointProblems,
  type Pod,
  PodPhases,
  PodUnavailable,
  podCost,
  waitUntilReady,
} from "./gpu.ts";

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
