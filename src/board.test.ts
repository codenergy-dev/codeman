import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { Offer } from "./batches.ts";
import {
  BOARD_TTL_MS,
  boardEntry,
  exchange,
  handshake,
  type OwnTask,
  RESERVATION_TTL_MS,
  readBatch,
  takers,
} from "./board.ts";
import { claimFields, claimPath, claimsOf, endClaim } from "./claims.ts";
import type { RepositoryRef } from "./platform/types.ts";
import { select } from "./steps/select.ts";
import { LAYOUT } from "./store/layout.ts";
import { MemoryStore } from "./store/memory.ts";
import type { Store } from "./store/store.ts";
import { FakePlatform, fakeServices } from "./testing/fake-platform.ts";
import { FakeRuntime } from "./testing/fake-runtime.ts";

const workdir = mkdtempSync(join(tmpdir(), "codeman-board-"));
after(() => rmSync(workdir, { recursive: true, force: true }));

const four: Offer = { tasks: 4, profile: "four", key: "k4", pod: true };
const T0 = new Date("2026-10-13T12:00:00Z");
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);
const pool = { id: "a+b", members: ["a", "b"] };

function own(numbers: number[], offers: Offer[] = [four]): OwnTask[] {
  return numbers.map((number) => ({ number, stage: "code", offers }));
}

/** An exchange of `repository`'s `select` with these ready tasks, at `now`. */
function run(
  store: Store,
  repository: string,
  tasks: OwnTask[],
  now: Date,
  options: {
    runId?: string;
    places?: number;
    members?: string[];
    others?: number[];
    wanted?: number[];
    claimUntil?: (number: number) => Date;
  } = {},
) {
  return exchange(store, {
    pool: { id: pool.id, members: options.members ?? pool.members },
    repository,
    run: { id: options.runId ?? String(now.getTime() / 60_000), attempt: 1 },
    now,
    own: tasks,
    places: options.places ?? 4,
    ...(options.others ? { others: options.others } : {}),
    ...(options.wanted ? { wanted: options.wanted } : {}),
    ...(options.claimUntil ? { claimUntil: options.claimUntil } : {}),
  });
}

async function listed(store: Store, repository: string): Promise<number[]> {
  const document = await store.get(LAYOUT.boardEntry(pool.id, repository));
  const entry = document && boardEntry(document);
  return entry ? entry.tasks.map((task) => task.number) : [];
}

test("each select rewrites its repository's snapshot whole, and keeps when a task was first listed", async () => {
  const store = new MemoryStore();
  await run(store, "a/x", own([1, 2]), at(0));
  assert.deepEqual(await listed(store, "a/x"), [1, 2]);
  // #1 closed: the next snapshot drops it; #2 keeps its `since`; #3 is new.
  await run(store, "a/x", own([2, 3]), at(10));
  assert.deepEqual(await listed(store, "a/x"), [2, 3]);
  const document = await store.get(LAYOUT.boardEntry(pool.id, "a/x"));
  const entry = document && boardEntry(document);
  assert.deepEqual(
    entry?.tasks.map((task) => task.since.toISOString()),
    [at(0).toISOString(), at(10).toISOString()],
  );
  assert.equal(entry?.expiresAt.getTime(), at(10).getTime() + BOARD_TTL_MS);
  // Tasks no pod serves are not on the board.
  await run(store, "a/x", own([4], [{ ...four, pod: false }]), at(11));
  assert.deepEqual(await listed(store, "a/x"), []);
});

test("2 and 2 across two repositories form a batch of 4; the other repository's run honors it", async () => {
  const store = new MemoryStore();
  const first = await run(store, "a/x", own([1, 2]), at(0));
  assert.deepEqual(
    first.waiting.map((one) => [one.number, one.ready, one.repositories]),
    [
      [1, 2, 1],
      [2, 2, 1],
    ],
  );
  const formed = await run(store, "b/y", own([7, 8]), at(5), { runId: "200" });
  assert.deepEqual(
    formed.formed.map((task) => [task.number, task.size, task.batch]),
    [
      [7, 4, "200-1-0"],
      [8, 4, "200-1-0"],
    ],
  );
  assert.deepEqual(formed.dispatches, [{ owner: "a", repository: "x", batches: "200-1-0" }]);
  const batch = await readBatch(store, pool.id, "200-1-0");
  assert.deepEqual(
    batch?.members.map((member) => [member.repository, member.number, member.status]),
    [
      ["a/x", 1, "reserved"],
      ["a/x", 2, "reserved"],
      ["b/y", 7, "started"],
      ["b/y", 8, "started"],
    ],
  );
  assert.equal(batch?.expiresAt.getTime(), at(5).getTime() + RESERVATION_TTL_MS);
  assert.deepEqual(await listed(store, "b/y"), [], "the tasks it starts leave the board");

  // Whichever run of a/x comes first honors the reservation, not only the dispatched one.
  const honored = await run(store, "a/x", own([1, 2, 3]), at(10), { runId: "300" });
  assert.deepEqual(
    honored.honored.map((task) => [task.number, task.size, task.batch]),
    [
      [1, 4, "200-1-0"],
      [2, 4, "200-1-0"],
    ],
  );
  assert.deepEqual(await listed(store, "a/x"), [3]);
  const after = await readBatch(store, pool.id, "200-1-0");
  assert.ok(after?.members.every((member) => member.status === "started"));
  // A later run finds nothing reserved any more.
  assert.deepEqual((await run(store, "a/x", own([3]), at(12))).honored, []);
});

test("an offer's cap and place stay on the board, and a batch forms only on its key's free seats", async () => {
  const store = new MemoryStore();
  const capped: Offer = { ...four, place: 1, concurrency: { instances: 1, tasks: 4 } };
  await run(store, "a/x", own([1, 2], [capped]), at(0));
  const document = await store.get(LAYOUT.boardEntry(pool.id, "a/x"));
  const entry = document && boardEntry(document);
  assert.deepEqual(entry?.tasks[0]?.offers, [capped]);
  // b/y's 2 would complete the batch of 4, but its key's only pod has 3 seats free.
  const full = await exchange(store, {
    pool,
    repository: "b/y",
    run: { id: "200", attempt: 1 },
    now: at(5),
    own: own([7, 8], [capped]),
    places: 4,
    seats: (offer) => (offer.key === "k4" ? 3 : Number.POSITIVE_INFINITY),
  });
  assert.deepEqual([full.formed, full.dispatches], [[], []]);
  assert.deepEqual(
    full.waiting.map((one) => [one.number, one.busy]),
    [
      [7, 1],
      [8, 1],
    ],
  );
  const freed = await exchange(store, {
    pool,
    repository: "b/y",
    run: { id: "201", attempt: 1 },
    now: at(6),
    own: own([7, 8], [capped]),
    places: 4,
    seats: () => 4,
  });
  assert.deepEqual(
    freed.formed.map((task) => task.number),
    [7, 8],
  );
});

test("a reserved task no longer ready is dropped and released; an expired reservation returns its tasks", async () => {
  const store = new MemoryStore();
  await run(store, "a/x", own([1, 2]), at(0));
  await run(store, "b/y", own([7, 8]), at(1), { runId: "200" });
  // #1 was closed meanwhile: a/x's next select does not read it from GitHub.
  const next = await run(store, "a/x", own([2]), at(2));
  assert.deepEqual(next.dropped, [{ number: 1, batch: "200-1-0" }]);
  assert.deepEqual(
    next.honored.map((task) => task.number),
    [2],
  );
  const batch = await readBatch(store, pool.id, "200-1-0");
  assert.deepEqual(
    batch?.members.map((member) => member.status),
    ["dropped", "started", "started", "started"],
  );

  // Another pair, reserved but never honored within 30 minutes, returns to the board.
  await run(store, "a/x", own([3, 4]), at(40));
  const formed = await run(store, "b/y", own([9, 10]), at(41), { runId: "201" });
  assert.equal(formed.dispatches.length, 1);
  const c = await run(store, "c/z", own([], []), at(42), { members: ["a", "b", "c"] });
  assert.deepEqual(c.batches, [], "reserved tasks are not offered again");
  // b/y's tasks ran, and their jobs ended their claims.
  for (const [number, workflowRun] of [
    [7, "200"],
    [8, "200"],
    [9, "201"],
    [10, "201"],
  ] as const) {
    await endClaim(store, { repository: "b/y", number, workflowRun });
  }
  const later = await run(store, "b/y", own([11, 12]), at(41 + 31), { runId: "202" });
  assert.deepEqual(
    later.batches[0]?.tasks.map((task) => `${task.repository}#${task.number}`),
    ["a/x#3", "a/x#4", "b/y#11", "b/y#12"],
  );
});

test("a snapshot from before dispatches took the default branch still reads, and names no workflow", async () => {
  const store = new MemoryStore();
  await run(store, "a/x", own([1, 2]), at(0));
  const path = LAYOUT.boardEntry(pool.id, "a/x");
  const written = await store.get(path);
  assert.ok(written);
  // Older snapshots also held the branch and the workflow, which a member's run could choose.
  await store.write([
    {
      op: "set",
      path,
      fields: { ...written.fields, branch: "--ref=x", workflow: "release.yml" },
    },
  ]);
  const formed = await run(store, "b/y", own([7, 8]), at(5), { runId: "200" });
  assert.deepEqual(formed.dispatches, [{ owner: "a", repository: "x", batches: "200-1-0" }]);
});

test("a snapshot expires, and a repository outside the pool is never batched nor dispatched", async () => {
  const store = new MemoryStore();
  // An entry written under the pool by an owner that is not a member.
  await run(store, "c/z", own([5, 6]), at(0), { members: ["a", "b", "c"] });
  const formed = await run(store, "b/y", own([7, 8]), at(1));
  assert.deepEqual(formed.batches, []);
  assert.deepEqual(formed.dispatches, []);
  // A member's snapshot older than its time is not read.
  await run(store, "a/x", own([1, 2]), at(2));
  const late = await run(store, "b/y", own([7, 8]), new Date(at(2).getTime() + BOARD_TTL_MS + 1));
  assert.deepEqual(late.batches, []);
});

test("two selects at once reserve each task once", async () => {
  const store = new MemoryStore();
  await run(store, "a/x", own([1, 2, 3, 4]), at(0), { places: 0 });
  const [one, two] = await Promise.all([
    run(store, "b/y", [], at(1), { runId: "500" }),
    run(store, "b/z", [], at(1), { runId: "600" }),
  ]);
  assert.equal(one.batches.length + two.batches.length, 1);
});

test("a task its repository started is formed again once its claim ended, but never twice by one run", async () => {
  const store = new MemoryStore();
  const single: Offer = { tasks: 1, profile: "single", key: "k1", pod: true };
  const first = await run(store, "a/x", own([1], [single]), at(0), { runId: "100" });
  assert.deepEqual(
    first.formed.map((task) => [task.number, task.batch]),
    [[1, "100-1-0"]],
  );
  // Its stage ran on the pod, and its jobs ended its claim; the next run, within the batch's 30
  // minutes, starts its next stage.
  await endClaim(store, { repository: "a/x", number: 1, workflowRun: "100" });
  const next = await run(store, "a/x", own([1], [single]), at(5), { runId: "101" });
  assert.deepEqual(
    next.formed.map((task) => [task.number, task.batch]),
    [[1, "101-1-0"]],
  );
  const old = await readBatch(store, pool.id, "100-1-0");
  assert.deepEqual(
    old?.members.map((member) => member.status),
    ["started"],
    "the old batch keeps its member",
  );

  // Tasks honored from another repository's batch are not formed into a second one.
  await endClaim(store, { repository: "a/x", number: 1, workflowRun: "101" });
  await run(store, "a/x", own([2, 3]), at(6), { places: 0 });
  await run(store, "b/y", own([7, 8]), at(7), { runId: "200" });
  const honored = await run(store, "a/x", own([2, 3, 4], [four, single]), at(9), {
    runId: "102",
  });
  assert.deepEqual(
    honored.honored.map((task) => task.number),
    [2, 3],
  );
  assert.deepEqual(
    honored.formed.map((task) => task.number),
    [4],
  );
});

test("a task another run claims is neither formed, honored nor listed, and counts against the cap", async () => {
  const store = new MemoryStore();
  const single: Offer = { tasks: 1, profile: "single", key: "k1", pod: true };
  const first = await run(store, "a/x", own([1], [single]), at(0), {
    runId: "100",
    claimUntil: () => at(120),
  });
  assert.deepEqual(
    first.formed.map((task) => task.number),
    [1],
  );
  const written = await claimsOf(store, "a/x", at(0));
  assert.deepEqual(
    written.map((claim) => [claim.number, claim.workflowRun, claim.expiresAt.toISOString()]),
    [[1, "100", at(120).toISOString()]],
  );

  // A run of the same repository while #1's jobs run: #1 is left to its run, out of the board,
  // and holds one of the run's 2 places.
  const second = await run(store, "a/x", own([1, 2, 3], [single]), at(5), {
    runId: "101",
    places: 2,
  });
  assert.deepEqual(
    second.claimed.map((claim) => [claim.number, claim.workflowRun]),
    [[1, "100"]],
  );
  assert.deepEqual(
    second.formed.map((task) => task.number),
    [2],
  );
  assert.deepEqual(await listed(store, "a/x"), [3], "neither the claimed nor the started task");

  // Another repository's batch cannot reserve the claimed tasks: they are not on the board.
  const four2: Offer = { tasks: 2, profile: "two", key: "k2", pod: true };
  await run(store, "a/x", own([1, 2, 3], [four2]), at(6), { runId: "102", places: 0 });
  assert.deepEqual(await listed(store, "a/x"), [3]);
  const other = await run(store, "b/y", own([7], [four2]), at(7), { runId: "200" });
  assert.deepEqual(
    other.batches.map((batch) => batch.tasks.map((task) => `${task.repository}#${task.number}`)),
    [["a/x#3", "b/y#7"]],
  );

  // Its jobs end, and the next run starts its next stage.
  await endClaim(store, { repository: "a/x", number: 1, workflowRun: "100" });
  const third = await run(store, "a/x", own([1], [single]), at(10), { runId: "103", places: 2 });
  assert.deepEqual(
    third.formed.map((task) => task.number),
    [1],
  );
  assert.deepEqual(third.claimed, []);
});

test("a run claims its tasks without an agent, and leaves out those another run claims", async () => {
  const store = new MemoryStore();
  const first = await run(store, "a/x", [], at(0), { runId: "100", others: [5, 6] });
  assert.deepEqual(first.others, [5, 6]);
  const second = await run(store, "a/x", own([1]), at(1), { runId: "101", others: [6, 7] });
  assert.deepEqual(second.others, [7]);
  assert.deepEqual(
    second.claimed.map((claim) => claim.number),
    [6],
  );
  assert.deepEqual(
    (await claimsOf(store, "a/x", at(1))).map((claim) => [claim.number, claim.workflowRun]),
    [
      [5, "100"],
      [6, "100"],
      [7, "101"],
    ],
  );
});

test("a claimed task with new commands is wanted, and expired claims go", async () => {
  const store = new MemoryStore();
  const single: Offer = { tasks: 1, profile: "single", key: "k1", pod: false };
  await run(store, "a/x", own([1, 2], [single]), at(0), {
    runId: "100",
    claimUntil: (number) => at(number === 1 ? 60 : 5),
  });
  // At 10 minutes, #2's claim expired: the run deletes it, and may start #2 again; #1's holds
  // one of its 2 places.
  const next = await run(store, "a/x", own([1, 2], [single]), at(10), {
    runId: "101",
    places: 2,
    wanted: [1],
  });
  assert.deepEqual(
    next.formed.map((task) => task.number),
    [2],
  );
  const claims = await claimsOf(store, "a/x", at(0));
  assert.deepEqual(
    claims.map((claim) => [claim.number, claim.workflowRun, claim.wanted]),
    [
      [1, "100", true],
      [2, "101", false],
    ],
  );
  const ended = await endClaim(store, { repository: "a/x", number: 1, workflowRun: "100" });
  assert.equal(ended.status === "ended" && ended.claim.wanted, true);
});

test("a re-run of the whole workflow takes over its earlier attempt's claims", async () => {
  const store = new MemoryStore();
  const local: Offer = { tasks: 1, profile: "single", key: "k1", pod: false };
  await run(store, "a/x", own([1], [local]), at(0), { runId: "100" });
  const again = await exchange(store, {
    pool,
    repository: "a/x",
    run: { id: "100", attempt: 2 },
    now: at(5),
    own: own([1], [local]),
    places: 1,
  });
  assert.deepEqual(
    again.formed.map((task) => task.number),
    [1],
  );
  assert.deepEqual(
    (await claimsOf(store, "a/x", at(5))).map((claim) => [claim.workflowRun, claim.attempt]),
    [["100", 2]],
  );
});

test("two selects of one repository at once claim a task once", async () => {
  const store = new MemoryStore();
  const local: Offer = { tasks: 1, profile: "single", key: "k1", pod: false };
  const results = await Promise.all([
    run(store, "a/x", own([1], [local]), at(0), { runId: "100" }),
    run(store, "a/x", own([1], [local]), at(0), { runId: "101" }),
  ]);
  const formed = results.flatMap((result) => result.formed.map((task) => task.number));
  assert.deepEqual(formed, [1]);
  const claimed = results.flatMap((result) => result.claimed.map((claim) => claim.number));
  assert.deepEqual(claimed, [1], "the other run found the claim");
  const without = await Promise.all([
    run(store, "a/x", [], at(1), { runId: "102", others: [9] }),
    run(store, "a/x", [], at(1), { runId: "103", others: [9] }),
  ]);
  assert.deepEqual(
    without.flatMap((result) => result.others),
    [9],
  );
});

test("an organization batches only with members that declare the same pool", async () => {
  const store = new MemoryStore();
  const both = { id: "a+b", members: ["a", "b"] };
  let agreed = await handshake(store, "A", both, at(0));
  assert.deepEqual(agreed.pool, { id: "a+b", members: ["a"] });
  assert.deepEqual(agreed.notes, [
    "Organization b has declared no pool yet (none of its repositories ran this version of Codeman): its repositories are not batched with this one's.",
  ]);
  assert.deepEqual((await store.get(LAYOUT.organization("a")))?.fields, {
    pool: "a+b",
    members: ["a", "b"],
    declaredAt: at(0),
  });
  // b declares itself alone.
  await handshake(store, "b", { id: "b", members: ["b"] }, at(1));
  agreed = await handshake(store, "a", both, at(2));
  assert.deepEqual(agreed.notes, [
    "Organization b declares pool `b`, not `a+b`: its repositories are not batched with this one's.",
  ]);
  // Its declaration does not change: the document keeps its time.
  assert.deepEqual((await store.get(LAYOUT.organization("a")))?.fields.declaredAt, at(0));
  await handshake(store, "b", both, at(3));
  agreed = await handshake(store, "a", both, at(4));
  assert.deepEqual(agreed, { pool: both, notes: [] });
});

const SETTINGS = [
  "profiles:",
  "  - name: planner",
  "    stages: [plan]",
  "    model: a/b",
  "  - name: four",
  "    stages: [route, web, design, code, test, review]",
  "    tasks: 4",
  "    provider: runpod-pod",
  '    gpu: "GPU A"',
  "    model: qwen3-coder:30b",
].join("\n");

function repository(repository: RepositoryRef, count: number): FakePlatform {
  const platform = new FakePlatform({ ".codeman/settings.yml": SETTINGS }, repository);
  platform.maintainers.add("alice");
  for (let index = 0; index < count; index++) {
    platform.openIssue("alice", `Task ${index + 1}`, "Do it.", ["codeman", "codeman:ready"]);
  }
  return platform;
}

async function selectIn(
  platform: FakePlatform,
  store: Store,
  runId: string,
  settings = "pool: [org-a, org-b]",
) {
  const runtime = new FakeRuntime({
    inputs: { workdir, settings },
    runId,
    repository: platform.repository,
  });
  await select(fakeServices(platform, runtime, undefined, undefined, undefined, store));
  return runtime;
}

function picked(runtime: FakeRuntime): [string, string, string | undefined][] {
  const tasks = JSON.parse(runtime.outputs.tasks ?? "[]") as Record<string, string>[];
  return tasks.map((task) => {
    const choice = JSON.parse(task.inference ?? "{}");
    return [task.number ?? "", choice.profile, choice.batch];
  });
}

test("select: tasks of two organizations of a pool form a batch, which the other's run starts", async () => {
  const store = new MemoryStore();
  const a = repository({ owner: "org-a", name: "x" }, 2);
  const b = repository({ owner: "org-b", name: "y" }, 2);
  // org-b has not run yet: org-a's tasks wait alone, and the log says why.
  const first = await selectIn(a, store, "100");
  assert.equal(first.outputs.action, "none");
  assert.equal(first.outputs.dispatches, "[]");
  assert.ok(first.logged("warning").some((line) => line.startsWith("Organization org-b has")));
  assert.match(
    a.botComments(1)[0] ?? "",
    /Waiting for 4 tasks ready for profile `four`; 2 are, in 1 repository\./,
  );
  // org-b's run forms the batch: its 2 tasks start, and it wakes org-a's repository.
  const second = await selectIn(b, store, "200");
  assert.deepEqual(picked(second), [
    ["1", "four", "200-1-0"],
    ["2", "four", "200-1-0"],
  ]);
  assert.deepEqual(JSON.parse(second.outputs.dispatches ?? ""), [
    { owner: "org-a", repository: "x", batches: "200-1-0" },
  ]);
  const choice = JSON.parse(JSON.parse(second.outputs.tasks ?? "")[0].inference);
  assert.deepEqual(choice.pool, { id: "org-a+org-b", members: ["org-a", "org-b"] });
  // org-a's next run, dispatched or not, starts its reserved tasks with the batch's count.
  const third = await selectIn(a, store, "101");
  assert.deepEqual(picked(third), [
    ["1", "four", "200-1-0"],
    ["2", "four", "200-1-0"],
  ]);
  assert.ok(
    third
      .logged("info")
      .includes(
        "#1 was reserved by batch 200-1-0, of 4 task(s) for profile `four`; it starts now.",
      ),
  );
});

test("select: a reserved task closed before its repository's run is dropped and released", async () => {
  const store = new MemoryStore();
  const a = repository({ owner: "org-a", name: "x" }, 2);
  const b = repository({ owner: "org-a", name: "y" }, 2);
  await selectIn(a, store, "100", "");
  const formed = await selectIn(b, store, "200", "");
  assert.equal(JSON.parse(formed.outputs.dispatches ?? "").length, 1);
  a.issues.get(1)?.labels.splice(0, 1);
  const next = await selectIn(a, store, "101", "");
  assert.deepEqual(picked(next), [["2", "four", "200-1-0"]]);
  assert.ok(
    next
      .logged("info")
      .includes("#1 was reserved by batch 200-1-0, but is no longer ready for it; released."),
  );
  const batch = await readBatch(store, "org-a", "200-1-0");
  assert.deepEqual(
    batch?.members.map((member) => member.status),
    ["dropped", "started", "started", "started"],
  );
});

test("select: a `pool` without the organization stops the run before any task", async () => {
  const a = repository({ owner: "org-a", name: "x" }, 1);
  await assert.rejects(
    selectIn(a, new MemoryStore(), "1", "pool: [org-b]"),
    /must include the organization itself, `org-a`/,
  );
  assert.deepEqual(a.botComments(1), []);
});

test("the takers of a pod's key: the board's ready tasks that a batch on that key takes now", async () => {
  const store = new MemoryStore();
  const solo: Offer = {
    tasks: 1,
    profile: "solo",
    place: 0,
    key: "k1",
    pod: true,
    concurrency: { instances: 1, tasks: 1 },
  };
  const other: Offer = { ...solo, profile: "other", key: "k2" };
  // a/x's #1 and #2 wait for k1's one busy seat; b/y's #7 for k2's.
  await exchange(store, {
    pool,
    repository: "a/x",
    run: { id: "100", attempt: 1 },
    now: at(0),
    own: own([1, 2], [solo]),
    places: 4,
    seats: () => 0,
  });
  await exchange(store, {
    pool,
    repository: "b/y",
    run: { id: "101", attempt: 1 },
    now: at(1),
    own: own([7], [other]),
    places: 4,
    seats: () => 0,
  });
  assert.deepEqual(await listed(store, "a/x"), [1, 2]);
  // The released pod's seat is free again: the oldest of a/x's tasks takes it.
  const seats = (offer: Offer) => (offer.key === "k1" ? 1 : 0);
  const batch = await takers(store, { pool, key: "k1", now: at(2), seats });
  assert.deepEqual(batch?.tasks, [{ repository: "a/x", number: 1 }]);
  assert.equal(batch?.profile, "solo");
  // No ready task on another key takes it.
  assert.equal(await takers(store, { pool, key: "k3", now: at(2), seats: () => 1 }), undefined);
  // A key with no free seat forms nothing.
  assert.equal(await takers(store, { pool, key: "k1", now: at(2), seats: () => 0 }), undefined);
  // A task that is claimed is no taker: another run works on it.
  for (const number of [1, 2]) {
    await store.write([
      {
        op: "set",
        path: claimPath("a/x", number),
        fields: claimFields({
          repository: "a/x",
          number,
          workflowRun: "102",
          attempt: 1,
          claimedAt: at(2),
          expiresAt: at(60),
          wanted: false,
        }),
      },
    ]);
  }
  assert.equal(await takers(store, { pool, key: "k1", now: at(3), seats }), undefined);
  // An expired claim holds nothing.
  assert.deepEqual((await takers(store, { pool, key: "k1", now: at(61), seats }))?.tasks, [
    { repository: "a/x", number: 1 },
  ]);
  // A member outside the pool's members that agree is not read.
  assert.deepEqual(
    (
      await takers(store, {
        pool: { id: pool.id, members: ["b"] },
        key: "k2",
        now: at(3),
        seats: () => 1,
      })
    )?.tasks,
    [{ repository: "b/y", number: 7 }],
  );
  assert.equal(
    await takers(store, {
      pool: { id: pool.id, members: ["b"] },
      key: "k1",
      now: at(61),
      seats,
    }),
    undefined,
  );
});

test("the takers leave out tasks that an unexpired batch holds, and prefer a warm pod", async () => {
  const store = new MemoryStore();
  const pair: Offer = { ...four, tasks: 2, profile: "pair", key: "kp", place: 0 };
  // a/x's #1 and #2 are reserved by b/y's batch.
  await run(store, "a/x", own([1, 2], [pair]), at(0), { places: 0 });
  await run(store, "b/y", own([], [pair]), at(1));
  assert.equal(await takers(store, { pool, key: "kp", now: at(2), seats: () => 2 }), undefined);
  // A task that prefers a profile with a new pod comes to the warm pod of a later one.
  const cold: Offer = { tasks: 1, profile: "cold", place: 0, key: "kc", pod: true };
  const warm: Offer = { tasks: 1, profile: "warm", place: 1, key: "kw", pod: true };
  await exchange(store, {
    pool,
    repository: "b/y",
    run: { id: "300", attempt: 1 },
    now: at(3),
    own: own([9], [cold, warm]),
    places: 0,
  });
  const options = { pool, now: at(4), seats: () => 1 };
  assert.equal(await takers(store, { ...options, key: "kw" }), undefined);
  assert.deepEqual(
    (await takers(store, { ...options, key: "kw", warm: (offer) => (offer.key === "kw" ? 1 : 0) }))
      ?.tasks,
    [{ repository: "b/y", number: 9 }],
  );
});
