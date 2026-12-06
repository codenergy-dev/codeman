import assert from "node:assert/strict";
import { test } from "node:test";
import { admitMembers, admitNode, nodeSkipLines, type Seats } from "./admission.ts";
import { keySeats, type Offer } from "./batches.ts";

const NOW = new Date("2026-12-01T12:00:00Z");

/** The seats of live pods by key, and of open runs off pods, as `readSeats` gives them. */
function seats(
  pods: Record<string, { pods: number; free: number; unavailableUntil?: Date }> = {},
  open: Record<string, number> = {},
  warmFirst = true,
): Seats {
  const instances = new Map(Object.entries(pods));
  return {
    pods: instances,
    ...keySeats(instances, NOW, { open: new Map(Object.entries(open)), warmFirst }),
  };
}

const one = (profile: string, place: number, more: Partial<Offer> = {}): Offer => ({
  tasks: 1,
  profile,
  key: `${profile}-1`,
  place,
  pod: false,
  concurrency: { instances: 1, tasks: 1 },
  ...more,
});

test("a node takes the first offer with a seat for it, in the profiles' order", () => {
  const admitted = admitNode(1, [one("cheap", 0), one("dear", 1)], seats());
  assert.ok(admitted.admitted);
  assert.deepEqual(admitted.started, { number: 1, size: 1, key: "cheap-1", profile: "cheap" });
  assert.deepEqual(admitted.skipped, []);

  // The first is busy: it falls back to the next, and says why it passed over the first.
  const fallback = admitNode(1, [one("cheap", 0), one("dear", 1)], seats({}, { "cheap-1": 1 }));
  assert.ok(fallback.admitted && fallback.started.profile === "dear");
  assert.deepEqual(fallback.skipped, [
    { tasks: 1, profile: "cheap", reason: "busy", instances: 1 },
  ]);
});

test("a task arriving alone joins a live pod of a larger count, and forms no batch alone", () => {
  const four: Offer = {
    tasks: 4,
    profile: "gpu",
    key: "gpu-4",
    place: 0,
    pod: true,
    concurrency: { instances: 1, tasks: 4 },
  };
  // A live pod with a free seat takes it, at the batch's count, which its settings resolve with.
  const joined = admitNode(1, [four], seats({ "gpu-4": { pods: 1, free: 2 } }));
  assert.ok(joined.admitted);
  assert.deepEqual(joined.started, { number: 1, size: 4, key: "gpu-4", profile: "gpu" });

  // No live pod: the leg stops, even though `concurrency` would allow a pod.
  const stopped = admitNode(1, [four], seats());
  assert.ok(!stopped.admitted);
  assert.deepEqual(stopped.skipped, [{ tasks: 4, profile: "gpu", reason: "batch" }]);
  assert.deepEqual(nodeSkipLines("#1", "code", stopped.skipped), [
    "#1's code node skipped profile `gpu` at 4 task(s): it serves 4 tasks at once, and no live pod of its key has a free seat; a task arriving mid-run joins one, and forms no batch alone.",
  ]);
});

test("warm-pods: a later profile's live pod comes before a new pod; a set-aside provider waits", () => {
  const cold = one("first", 0, { pod: true, key: "first-1" });
  const warm = one("second", 1, { pod: true, key: "second-1" });
  const pods = { "second-1": { pods: 1, free: 1 } };
  const chosen = admitNode(1, [cold, warm], seats(pods));
  assert.ok(chosen.admitted && chosen.started.profile === "second");
  assert.deepEqual(chosen.skipped, [
    { tasks: 1, profile: "first", reason: "cold", warm: "second" },
  ]);
  // In order, the first profile's new pod.
  const inOrder = admitNode(1, [cold, warm], seats(pods, {}, false));
  assert.ok(inOrder.admitted && inOrder.started.profile === "first");

  // The top level off pods, after a profile on pods, has no warm pod: the new pod comes first.
  const top = one("top", 1, { profile: undefined, key: "top" });
  const offPods = admitNode(1, [cold, top], seats());
  assert.ok(offPods.admitted && offPods.started.profile === "first");
  assert.deepEqual(offPods.skipped, []);

  const until = new Date(NOW.getTime() + 600_000);
  const aside = admitNode(
    1,
    [cold],
    seats({ "first-1": { pods: 0, free: 0, unavailableUntil: until } }),
  );
  assert.ok(!aside.admitted);
  assert.deepEqual(aside.skipped, [{ tasks: 1, profile: "first", reason: "unavailable", until }]);
});

test("a team's agents take one seat per key: the first takes it, the others join it", () => {
  const roles = (offers: Offer[], stages = ["merge", "code", "test"]) =>
    stages.map((stage) => ({ stage, offers }));
  const profiles = (admitted: ReturnType<typeof admitMembers>) =>
    admitted.map(({ stage, admission }) => [
      stage,
      admission.admitted ? admission.started.profile : undefined,
    ]);
  // Three agents on one pod profile of capacity 1, with `concurrency: 1`: one new pod, joined by
  // all three, since the task holds one seat however many of its agents it serves.
  const gpu = one("gpu", 0, { pod: true, key: "gpu-1" });
  const onePod = admitMembers(1, roles([gpu]), seats());
  assert.deepEqual(profiles(onePod), [
    ["merge", "gpu"],
    ["code", "gpu"],
    ["test", "gpu"],
  ]);
  // On OpenRouter with `concurrency: 1`: the task counts once among the key's open tasks.
  const openRouter = admitMembers(1, roles([one("cheap", 0)]), seats());
  assert.ok(openRouter.every(({ admission }) => admission.admitted));
  // Another task holds the only place: none of the team's agents is admitted.
  const busy = admitMembers(1, roles([one("cheap", 0)]), seats({}, { "cheap-1": 1 }));
  assert.ok(busy.every(({ admission }) => !admission.admitted));

  // Members on two profiles: each profile counts the task once. The merge agent and code take
  // `cheap`'s one place; test's own profile, `dear`, takes its own.
  const cheap = one("cheap", 0);
  const dear = one("dear", 0);
  const two = admitMembers(
    1,
    [
      { stage: "merge", offers: [cheap] },
      { stage: "code", offers: [cheap] },
      { stage: "test", offers: [dear] },
    ],
    seats({}, { "dear-1": 1 }),
  );
  // `dear` is busy with another task: test waits for a later run, and the others work.
  assert.deepEqual(profiles(two), [
    ["merge", "cheap"],
    ["code", "cheap"],
    ["test", undefined],
  ]);

  // A pod that already seats the task, as one it kept, is joined without a seat, even full.
  const held: Seats = {
    ...seats({ "gpu-1": { pods: 1, free: 0 } }),
    held: (offer) => offer.key === "gpu-1",
  };
  assert.ok(admitMembers(1, roles([gpu]), held).every(({ admission }) => admission.admitted));
  assert.ok(
    admitMembers(1, roles([gpu]), seats({ "gpu-1": { pods: 1, free: 0 } })).every(
      ({ admission }) => !admission.admitted,
    ),
  );

  // An offer of a larger count takes a live pod's free seat, and the other agents join it.
  const pod = one("gpu", 0, { tasks: 2, pod: true, key: "gpu-2" });
  const onPods = admitMembers(1, roles([pod]), seats({ "gpu-2": { pods: 1, free: 1 } }));
  assert.ok(onPods.every(({ admission }) => admission.admitted));
});

test("outside teams, a node's seats are as before: each open run of a key counts", () => {
  // `readSeats` gives no `held` without a team's holder, and a node takes a seat as it did.
  const cheap = one("cheap", 0, { concurrency: { instances: 2, tasks: 1 } });
  assert.ok(admitNode(1, [cheap], seats({}, { "cheap-1": 1 })).admitted);
  assert.ok(!admitNode(1, [cheap], seats({}, { "cheap-1": 2 })).admitted);
});
