import assert from "node:assert/strict";
import { test } from "node:test";
import { hasGit } from "../../fakes/github/git.ts";
import { type Command, RecordingExecutor } from "./executor.ts";
import type { SimRun } from "./simulator.ts";
import { setup } from "./testing.ts";

const skip = hasGit() ? false : "git is not on the PATH";

/** Steps that wait at a gate, one per run, until the test opens it or the run is cancelled. */
function gates() {
  const open = new Map<number, () => void>();
  const arrived = new Map<number, () => void>();
  const arrivals = new Map<number, Promise<void>>();
  const arrival = (runId: number) => {
    let promise = arrivals.get(runId);
    if (!promise) {
      promise = new Promise((resolve) => arrived.set(runId, resolve));
      arrivals.set(runId, promise);
    }
    return promise;
  };
  const executor = new RecordingExecutor(async (command: Command, job) => {
    arrival(job.runId);
    arrived.get(job.runId)?.();
    await new Promise<void>((resolve) => {
      open.set(job.runId, resolve);
      command.signal.addEventListener("abort", () => resolve(), { once: true });
    });
    return { exitCode: command.signal.aborted ? 143 : 0, output: "" };
  });
  return {
    executor,
    /** Resolves when the run's job is at its gate. */
    arrival,
    open: (run: SimRun) => open.get(run.id)?.(),
  };
}

const QUEUED = `on:
  workflow_dispatch:
    inputs:
      group: { type: string }
      cancel: { type: string }
concurrency:
  group: g-\${{ inputs.group }}
  cancel-in-progress: \${{ inputs.cancel == 'true' }}
jobs:
  work:
    runs-on: ubuntu-latest
    steps:
      - run: gate
`;

test("a concurrency group runs one run and keeps one pending; a newer pending run replaces it", {
  skip,
}, async () => {
  const gate = gates();
  const { simulator, fake } = await setup({ ".github/workflows/main.yml": QUEUED }, gate.executor);
  const start = (group: string, cancel = "false") =>
    simulator.start({
      repository: "acme/app",
      workflow: ".github/workflows/main.yml",
      event: "workflow_dispatch",
      inputs: { group, cancel },
    });
  const a = await start("x");
  await gate.arrival(a.id);
  const b = await start("X");
  const other = await start("y");
  await gate.arrival(other.id);
  assert.equal(b.status, "pending", "the group's name ignores case");
  assert.equal(fake.world.run(b.id).status, "pending");
  assert.equal(fake.world.run(b.id).concurrency, "g-X");

  const c = await start("x");
  const replaced = await b.finished;
  assert.equal(replaced.conclusion, "cancelled");
  assert.deepEqual(replaced.jobs, []);
  assert.equal(fake.world.run(b.id).conclusion, "cancelled");
  assert.equal(c.status, "pending");
  assert.equal(a.status, "in_progress");

  gate.open(a);
  assert.equal((await a.finished).conclusion, "success");
  await gate.arrival(c.id);
  assert.equal(c.status, "in_progress");
  gate.open(c);
  gate.open(other);
  assert.equal((await c.finished).conclusion, "success");
  assert.equal((await other.finished).conclusion, "success");

  // cancel-in-progress cancels the running run, and the new one runs after it.
  const d = await start("z", "true");
  await gate.arrival(d.id);
  const e = await start("z", "true");
  const cancelled = await d.finished;
  assert.equal(cancelled.conclusion, "cancelled");
  assert.equal(cancelled.jobs[0]?.result, "cancelled");
  await gate.arrival(e.id);
  gate.open(e);
  assert.equal((await e.finished).conclusion, "success");
  await simulator.idle();
});

const CHAIN = `name: Chain
on:
  schedule:
    - cron: "0 9 * * *"
  workflow_dispatch:
    inputs:
      hop: { type: string }
concurrency:
  group: chain
  cancel-in-progress: false
jobs:
  hop:
    runs-on: ubuntu-latest
    steps:
      - run: hop \${{ inputs.hop }}
`;

test("the fake's dispatches start runs, which wait for the running one; schedules run on demand", {
  skip,
}, async () => {
  let fakeRef: Awaited<ReturnType<typeof setup>>["fake"] | undefined;
  let running = 0;
  let peak = 0;
  const executor = new RecordingExecutor(async (command) => {
    running++;
    peak = Math.max(peak, running);
    if (command.kind === "run" && fakeRef) {
      const hop = Number(command.script.replace("hop", "").trim() || "0");
      if (hop < 2) {
        const world = fakeRef.world;
        // As `gh workflow run` does, through the fake's dispatch.
        await world.dispatch(
          world.repository("acme/app"),
          { id: 1, path: ".github/workflows/main.yml", name: "Chain" },
          "main",
          { hop: String(hop + 1) },
          world.user("alice"),
        );
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
    running--;
    return undefined;
  });
  const { simulator, fake } = await setup({ ".github/workflows/main.yml": CHAIN }, executor);
  fakeRef = fake;
  const stop = simulator.listen();
  const [scheduled] = await simulator.schedule("acme/app");
  assert.ok(scheduled);
  await simulator.idle();
  stop();
  assert.equal(simulator.runs.length, 3);
  assert.deepEqual(
    simulator.runs.map((run) => [run.request.event, run.request.inputs?.hop ?? ""]),
    [
      ["schedule", ""],
      ["workflow_dispatch", "1"],
      ["workflow_dispatch", "2"],
    ],
  );
  // The dispatched runs are the ones the fake made.
  assert.deepEqual(
    simulator.runs.slice(1).map((run) => run.id),
    fake.dispatches.map((entry) => entry.runId),
  );
  assert.equal(peak, 1, "one run at a time in the group");
  for (const run of simulator.runs) assert.equal((await run.finished).conclusion, "success");
  assert.equal(executor.commands[1]?.env.GITHUB_EVENT_NAME, "workflow_dispatch");
  assert.equal(executor.commands[1]?.env.GITHUB_ACTOR, "alice");
});

test("events start the workflows whose on: matches, and none for GITHUB_TOKEN's events", {
  skip,
}, async () => {
  const executor = new RecordingExecutor();
  const { simulator } = await setup(
    {
      ".github/workflows/main.yml": `on:
  issues:
    types: [labeled]
jobs:
  a:
    runs-on: ubuntu-latest
    steps:
      - run: echo \${{ github.event.label.name }}
`,
    },
    executor,
  );
  const event = (action: string, triggers = true) => ({
    name: "issues",
    repository: "acme/app",
    payload: { action, label: { name: "codeman" } },
    triggers,
  });
  assert.equal((await simulator.trigger(event("unlabeled"))).length, 0);
  assert.equal((await simulator.trigger(event("labeled", false))).length, 0);
  const [run] = await simulator.trigger(event("labeled"));
  assert.equal((await run?.finished)?.conclusion, "success");
  assert.equal(executor.commands[0]?.script, "echo codeman");
});

/** Steps that wait at a gate, one per run and script, until the test opens it. */
function namedGates() {
  const open = new Map<string, () => void>();
  const arrived = new Map<string, () => void>();
  const arrivals = new Map<string, Promise<void>>();
  const order: string[] = [];
  const arrival = (key: string) => {
    let promise = arrivals.get(key);
    if (!promise) {
      promise = new Promise((resolve) => arrived.set(key, resolve));
      arrivals.set(key, promise);
    }
    return promise;
  };
  const executor = new RecordingExecutor(async (command: Command, job) => {
    if (command.kind !== "run") return undefined;
    const key = `${job.runId}:${command.script.trim()}`;
    order.push(key);
    arrival(key);
    arrived.get(key)?.();
    await new Promise<void>((resolve) => {
      open.set(key, resolve);
      command.signal.addEventListener("abort", () => resolve(), { once: true });
    });
    return { exitCode: command.signal.aborted ? 143 : 0, output: "" };
  });
  return {
    executor,
    order,
    arrival: (run: SimRun, script: string) => arrival(`${run.id}:${script}`),
    open: (run: SimRun, script: string) => open.get(`${run.id}:${script}`)?.(),
  };
}

const JOB_GROUPS = `on:
  workflow_dispatch:
    inputs:
      queue: { type: string }
jobs:
  pick:
    runs-on: ubuntu-latest
    concurrency:
      group: pick
      cancel-in-progress: false
    steps:
      - run: pick
  free:
    runs-on: ubuntu-latest
    steps:
      - run: free
  task:
    needs: pick
    strategy:
      matrix:
        include: [{ n: 1 }]
    concurrency:
      group: task-\${{ matrix.n }}
      queue: \${{ inputs.queue }}
    uses: ./.github/workflows/task.yml
`;

const TASK = `on:
  workflow_call:
jobs:
  first:
    runs-on: ubuntu-latest
    steps:
      - run: first
  second:
    needs: first
    runs-on: ubuntu-latest
    steps:
      - run: second
`;

test("a job's group runs one leg and keeps one pending; other jobs of the runs go on", {
  skip,
}, async () => {
  const gate = namedGates();
  const { simulator, fake } = await setup(
    { ".github/workflows/main.yml": JOB_GROUPS, ".github/workflows/task.yml": TASK },
    gate.executor,
  );
  const start = () =>
    simulator.start({
      repository: "acme/app",
      workflow: ".github/workflows/main.yml",
      event: "workflow_dispatch",
      inputs: { queue: "single" },
    });
  const a = await start();
  await gate.arrival(a, "pick");
  const b = await start();
  // b's other job runs while its pick waits for a's.
  await gate.arrival(b, "free");
  const members = () =>
    [...fake.world.jobGroups.values()]
      .filter((member) => member.group === "pick")
      .map((member) => [member.run.id, member.status]);
  assert.deepEqual(members(), [
    [a.id, "in_progress"],
    [b.id, "pending"],
  ]);
  const c = await start();
  await gate.arrival(c, "free");
  // c's pick replaces b's, which never runs.
  gate.open(b, "free");
  const replaced = await b.finished;
  assert.equal(replaced.conclusion, "cancelled");
  assert.equal(replaced.jobs.find((job) => job.id === "pick")?.result, "cancelled");
  assert.ok(!gate.order.includes(`${b.id}:pick`));

  gate.open(a, "pick");
  gate.open(a, "free");
  await gate.arrival(c, "pick");
  assert.deepEqual(members(), [[c.id, "in_progress"]]);
  gate.open(c, "pick");
  gate.open(c, "free");
  // Each run's task leg holds task-1 for its whole called workflow: c's waits for a's second job.
  await gate.arrival(a, "first");
  gate.open(a, "first");
  await gate.arrival(a, "second");
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(!gate.order.includes(`${c.id}:first`), "c's task waits for a's called workflow");
  gate.open(a, "second");
  await gate.arrival(c, "first");
  gate.open(c, "first");
  await gate.arrival(c, "second");
  gate.open(c, "second");
  assert.equal((await a.finished).conclusion, "success");
  assert.equal((await c.finished).conclusion, "success");
  await simulator.idle();
  assert.deepEqual([...fake.world.jobGroups.values()], []);
});

test("a job's group with queue: max keeps every pending leg, in order", { skip }, async () => {
  const gate = namedGates();
  const { simulator } = await setup(
    { ".github/workflows/main.yml": JOB_GROUPS, ".github/workflows/task.yml": TASK },
    gate.executor,
  );
  const runs: SimRun[] = [];
  for (let index = 0; index < 3; index++) {
    const run = await simulator.start({
      repository: "acme/app",
      workflow: ".github/workflows/main.yml",
      event: "workflow_dispatch",
      inputs: { queue: "max" },
    });
    runs.push(run);
    // One pick at a time; each run's task waits for the one before it.
    await gate.arrival(run, "pick");
    gate.open(run, "pick");
    gate.open(run, "free");
  }
  for (const run of runs) {
    await gate.arrival(run, "first");
    gate.open(run, "first");
    await gate.arrival(run, "second");
    gate.open(run, "second");
  }
  for (const run of runs) assert.equal((await run.finished).conclusion, "success");
  const firsts = gate.order.filter((key) => key.endsWith(":first"));
  assert.deepEqual(
    firsts,
    runs.map((run) => `${run.id}:first`),
  );
});
