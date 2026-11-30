import assert from "node:assert/strict";
import { test } from "node:test";
import { type BatchCandidate, formBatches, keySeats, type Offer } from "./batches.ts";

const four: Offer = { tasks: 4, profile: "four", key: "k4", pod: true };
const mig = (tasks: number): Offer => ({ tasks, profile: "mig", key: "k3", pod: true });
const planner = (tasks: number): Offer => ({ tasks, profile: "planner", key: "kp", pod: false });

function task(
  repository: string,
  number: number,
  offers: Offer[],
  options: { since?: number; own?: boolean; rank?: number } = {},
): BatchCandidate {
  return {
    repository,
    number,
    since: options.since ?? 0,
    rank: options.rank ?? number,
    offers,
    own: options.own ?? repository === "o/a",
  };
}

const unlimited = { places: 10, limit: () => 10 };

test("2 ready tasks in one repository and 2 in another form a batch of 4 on one pod", () => {
  const formed = formBatches(
    [
      task("o/a", 1, [four]),
      task("o/a", 2, [four]),
      task("o/b", 7, [four]),
      task("o/b", 8, [four]),
    ],
    unlimited,
  );
  assert.deepEqual(formed.batches, [
    {
      size: 4,
      key: "k4",
      profile: "four",
      pod: true,
      tasks: [
        { repository: "o/a", number: 1 },
        { repository: "o/a", number: 2 },
        { repository: "o/b", number: 7 },
        { repository: "o/b", number: 8 },
      ],
    },
  ]);
  assert.deepEqual([formed.waiting, formed.unserved], [[], []]);
});

test("the oldest tasks go first, across repositories", () => {
  const formed = formBatches(
    [
      task("o/a", 1, [four], { since: 50 }),
      task("o/a", 2, [four], { since: 50 }),
      task("o/b", 7, [four], { since: 10 }),
      task("o/b", 8, [four], { since: 20 }),
      task("o/c", 3, [four], { since: 30 }),
    ],
    unlimited,
  );
  assert.deepEqual(
    formed.batches[0]?.tasks.map(({ repository, number }) => `${repository}#${number}`),
    ["o/b#7", "o/b#8", "o/c#3", "o/a#1"],
  );
  // The forming repository's task left out waits for 3 more.
  assert.deepEqual(formed.waiting, [
    { number: 2, tasks: 4, profile: "four", ready: 1, repositories: 1 },
  ]);
});

test("a task takes the largest count it completes, and local offers only the repository's own tasks", () => {
  const code = [mig(1), mig(2), mig(3), four];
  const formed = formBatches(
    [
      task("o/a", 1, [planner(1), planner(2), planner(3), planner(4)]),
      task("o/a", 2, code),
      task("o/a", 3, code),
      task("o/a", 4, code),
      // Another repository's planning tasks never complete a local batch.
      task("o/b", 9, [planner(1), planner(2)], { since: -1 }),
    ],
    unlimited,
  );
  assert.deepEqual(
    formed.batches.map((batch) => [batch.profile, batch.size, batch.tasks.length]),
    [
      ["planner", 1, 1],
      ["mig", 3, 3],
    ],
  );
});

test("the run's places and other repositories' limits bound what forms", () => {
  const candidates = [1, 2, 3, 4].map((number) => task("o/a", number, [mig(1), mig(2), mig(3)]));
  const two = formBatches(candidates, { places: 2, limit: () => 10 });
  assert.deepEqual(
    two.batches.map((batch) => batch.size),
    [2],
  );
  const others = [7, 8, 9, 10].map((number) => task("o/b", number, [four]));
  const limited = formBatches(others, { places: 0, limit: () => 3 });
  assert.deepEqual(limited.batches, [], "o/b may take only 3 more tasks");
});

test("a task that no count completes waits, saying how many are ready and where", () => {
  const formed = formBatches(
    [
      task("o/a", 1, [four]),
      task("o/b", 7, [four]),
      task("o/b", 8, [four]),
      task("o/a", 2, []),
      task("o/a", 3, [{ ...four, key: "other" }]),
    ],
    unlimited,
  );
  assert.deepEqual(formed.batches, []);
  assert.deepEqual(formed.waiting, [
    { number: 1, tasks: 4, profile: "four", ready: 3, repositories: 2 },
    { number: 3, tasks: 4, profile: "four", ready: 1, repositories: 1 },
  ]);
  assert.deepEqual(formed.unserved, [2]);
});

test("a batch takes its key's free seats, and a task with none waits for a busy instance", () => {
  const one: Offer = {
    tasks: 1,
    profile: "small",
    key: "k1",
    pod: false,
    concurrency: { instances: 2, tasks: 1 },
  };
  const seats = (free: number) => ({ ...unlimited, seats: () => free });
  // Two instances of one task each: two batches of one, then the third waits.
  const two = formBatches(
    [task("o/a", 1, [one]), task("o/a", 2, [one]), task("o/a", 3, [one])],
    seats(2),
  );
  assert.deepEqual(
    two.batches.map((batch) => batch.tasks.map((one) => one.number)),
    [[1], [2]],
  );
  assert.deepEqual(two.waiting, [
    { number: 3, tasks: 1, profile: "small", ready: 1, repositories: 1, busy: 2 },
  ]);
  // One seat left, as another run holds the other.
  assert.equal(
    formBatches([task("o/a", 1, [one]), task("o/a", 2, [one])], seats(1)).batches.length,
    1,
  );
  // A batch of 4 needs 4 seats: with 3, it does not form, and its tasks wait.
  const capped: Offer = { ...four, concurrency: { instances: 1, tasks: 4 } };
  const tasks = [1, 2, 3, 4].map((number) => task("o/a", number, [capped]));
  const full = formBatches(tasks, seats(3));
  assert.deepEqual(full.batches, []);
  assert.deepEqual(
    full.waiting.map((waiting) => [waiting.number, waiting.busy]),
    [
      [1, 1],
      [2, 1],
      [3, 1],
      [4, 1],
    ],
  );
  // Each key counts its own seats.
  const other: Offer = { ...one, key: "k2", profile: "other" };
  const apart = formBatches(
    [task("o/a", 1, [one]), task("o/a", 2, [other]), task("o/a", 3, [planner(1)])],
    { ...unlimited, seats: (offer) => (offer.key === "k1" ? 0 : 1) },
  );
  assert.deepEqual(
    apart.batches.map((batch) => batch.key),
    ["k2", "kp"],
  );
  assert.deepEqual(
    apart.waiting.map((waiting) => waiting.number),
    [1],
  );
});

test("a task tries its profiles in the list's order, then each one's largest count", () => {
  // `cheap` is first, at one task; `dear` after it, at up to 3; the top level last.
  const cheap: Offer = {
    tasks: 1,
    profile: "cheap",
    place: 0,
    key: "kc",
    pod: true,
    concurrency: { instances: 1, tasks: 1 },
  };
  const dear = (tasks: number): Offer => ({
    tasks,
    profile: "dear",
    place: 1,
    key: "kd",
    pod: true,
    concurrency: { instances: 1, tasks: 3 },
  });
  const top = (tasks: number): Offer => ({ tasks, place: 2, key: "kt", pod: false });
  const offers = [cheap, dear(1), dear(2), dear(3), top(1), top(2), top(3)];
  const three = [1, 2, 3].map((number) => task("o/a", number, offers));
  const seats = (free: Record<string, number>) => ({
    ...unlimited,
    seats: (offer: Offer) => free[offer.key] ?? Number.POSITIVE_INFINITY,
  });
  const shape = (formed: ReturnType<typeof formBatches>) =>
    formed.batches.map((batch) => [batch.profile ?? "top", batch.tasks.map((one) => one.number)]);
  // A free first profile is preferred over a larger batch of the next.
  assert.deepEqual(shape(formBatches(three, seats({ kc: 1, kd: 3 }))), [
    ["cheap", [1]],
    ["dear", [2, 3]],
  ]);
  // A busy first profile falls back to the next, at its largest count.
  assert.deepEqual(shape(formBatches(three, seats({ kc: 0, kd: 3 }))), [["dear", [1, 2, 3]]]);
  // Then to the top level, when every profile is busy.
  assert.deepEqual(shape(formBatches(three, seats({ kc: 0, kd: 0, kt: 1 }))), [["top", [1]]]);
  // With nothing free, a task waits for the profile it prefers, and says the others cannot either.
  const none = formBatches([task("o/a", 1, offers)], seats({ kc: 0, kd: 0, kt: 0 }));
  assert.deepEqual(none.waiting, [
    { number: 1, tasks: 1, profile: "cheap", ready: 1, repositories: 1, busy: 1, others: 2 },
  ]);
});

test("a batch says why its first task passed over the profiles before its own, with figures", () => {
  const offer = (profile: string, place: number, tasks: number, extra: Partial<Offer> = {}) =>
    ({
      tasks,
      profile,
      place,
      key: `k-${profile}`,
      pod: true,
      concurrency: { instances: 1, tasks: 4 },
      ...extra,
    }) satisfies Offer;
  const until = new Date("2026-11-26T19:40:00Z");
  const options = {
    ...unlimited,
    seats: (one: Offer) => ({ busy: 0, aside: 0, few: 1 })[one.profile ?? ""] ?? 4,
    unavailable: (one: Offer) => (one.profile === "aside" ? until : undefined),
  };
  // `busy` has no free seat, `aside` is set aside, `pair` serves only 2 and one is ready, and
  // `few` has 1 seat of the 2 its smaller count needs; `last` serves the task.
  const formed = formBatches(
    [
      task("o/a", 1, [
        offer("busy", 0, 1),
        offer("aside", 1, 1),
        offer("pair", 2, 2),
        offer("few", 3, 3),
        offer("few", 3, 2),
        offer("last", 4, 1),
      ]),
      task("o/a", 2, [offer("few", 3, 2)]),
    ],
    options,
  );
  assert.deepEqual(formed.batches[0]?.profile, "last");
  assert.deepEqual(formed.batches[0]?.skipped, [
    { profile: "busy", tasks: 1, reason: "busy", instances: 1, free: 0 },
    { profile: "aside", tasks: 1, reason: "unavailable", until },
    { profile: "pair", tasks: 2, reason: "ready", ready: 1 },
    // Of a profile tried at several counts, its smallest says why.
    { profile: "few", tasks: 2, reason: "busy", instances: 1, free: 1 },
  ]);
});

test("a batch says when the run's places or another repository's limit held a profile back", () => {
  const pair: Offer = { tasks: 2, profile: "pair", place: 0, key: "kp2", pod: true };
  const top: Offer = { tasks: 1, place: 1, key: "kt", pod: false };
  const places = formBatches([task("o/a", 1, [pair, top]), task("o/a", 2, [pair])], {
    places: 1,
    limit: () => 10,
  });
  assert.deepEqual(places.batches[0]?.skipped, [
    { profile: "pair", tasks: 2, reason: "places", places: 1 },
  ]);
  const limited = formBatches([task("o/a", 1, [pair, top]), task("o/b", 7, [pair])], {
    places: 10,
    limit: () => 0,
  });
  assert.deepEqual(limited.batches[0]?.skipped, [
    { profile: "pair", tasks: 2, reason: "limit", repository: "o/b", left: 0 },
  ]);
  assert.equal(limited.batches[0]?.profile, undefined, "the top level serves it");
});

test("a batch that its first choice serves, or a smaller count of it, says nothing skipped", () => {
  const formed = formBatches([task("o/a", 1, [mig(3), mig(2), mig(1)])], unlimited);
  assert.deepEqual(
    formed.batches.map((batch) => [batch.size, batch.skipped]),
    [[1, undefined]],
  );
  assert.equal("skipped" in (formed.batches[0] ?? {}), false);
});

test("a warm pod of a later profile comes before a new pod of an earlier one", () => {
  // `cold` comes first, and would need a new pod; `warm`'s live pod has a free seat.
  const cold: Offer = {
    tasks: 1,
    profile: "cold",
    place: 0,
    key: "kc",
    pod: true,
    concurrency: { instances: 1, tasks: 1 },
  };
  const warm: Offer = {
    tasks: 1,
    profile: "warm",
    place: 1,
    key: "kw",
    pod: true,
    concurrency: { instances: 1, tasks: 2 },
  };
  const live: Record<string, number> = { kw: 1 };
  const options = {
    ...unlimited,
    seats: (offer: Offer) => ({ kc: 1, kw: 1 })[offer.key] ?? 0,
    warm: (offer: Offer) => live[offer.key] ?? 0,
  };
  const shape = (formed: ReturnType<typeof formBatches>) =>
    formed.batches.map((batch) => [batch.profile, batch.tasks.map((one) => one.number)]);
  const one = formBatches([task("o/a", 1, [cold, warm])], options);
  assert.deepEqual(shape(one), [["warm", [1]]]);
  assert.deepEqual(one.batches[0]?.skipped, [
    { profile: "cold", tasks: 1, reason: "cold", warm: "warm" },
  ]);
  // The warm seat taken, the next task creates the earlier profile's pod.
  const two = formBatches([task("o/a", 1, [cold, warm]), task("o/a", 2, [cold, warm])], options);
  assert.deepEqual(shape(two), [
    ["warm", [1]],
    ["cold", [2]],
  ]);
  assert.equal(two.batches[1]?.skipped, undefined);
  // Without live seats to weigh (`warm-pods: in-order`), the list's order holds.
  const { warm: _warm, ...inOrder } = options;
  assert.deepEqual(shape(formBatches([task("o/a", 1, [cold, warm])], inOrder)), [["cold", [1]]]);
});

test("a warm choice keeps the earlier profile when it is warm, or when no later one is", () => {
  const offer = (profile: string, place: number, tasks: number): Offer => ({
    tasks,
    profile,
    place,
    key: `k-${profile}`,
    pod: true,
    concurrency: { instances: 2, tasks: 2 },
  });
  const options = (live: Record<string, number>) => ({
    ...unlimited,
    seats: () => 4,
    warm: (one: Offer) => live[one.key] ?? 0,
  });
  const shape = (formed: ReturnType<typeof formBatches>) =>
    formed.batches.map((batch) => [batch.profile, batch.size, batch.skipped]);
  const both = [offer("a", 0, 1), offer("b", 1, 1)];
  // Both warm: the list's order.
  assert.deepEqual(shape(formBatches([task("o/a", 1, both)], options({ "k-a": 1, "k-b": 1 }))), [
    ["a", 1, undefined],
  ]);
  // Neither warm: the list's order, and no later profile is said to be skipped.
  assert.deepEqual(shape(formBatches([task("o/a", 1, both)], options({}))), [["a", 1, undefined]]);
  // A smaller count of the same profile on its warm pod is not a later profile: the larger count
  // creates a pod.
  const counts = [offer("p", 0, 2), { ...offer("p", 0, 1), key: "k-p" }];
  assert.deepEqual(
    shape(formBatches([task("o/a", 1, counts), task("o/a", 2, counts)], options({ "k-p": 1 }))),
    [["p", 2, undefined]],
  );
  // An earlier profile off pods needs no pod: it keeps its place.
  const local: Offer = { tasks: 1, profile: "local", place: 0, key: "k-l", pod: false };
  assert.deepEqual(
    shape(formBatches([task("o/a", 1, [local, offer("b", 1, 1)])], options({ "k-b": 1 }))),
    [["local", 1, undefined]],
  );
  // A later warm profile that too few tasks offer does not form: the earlier one serves.
  const pair = [offer("a", 0, 1), offer("b", 1, 2)];
  assert.deepEqual(shape(formBatches([task("o/a", 1, pair)], options({ "k-b": 2 }))), [
    ["a", 1, undefined],
  ]);
});

test("the seats of each key come from the registry's live pods and the profiles' concurrency", () => {
  const now = new Date("2026-11-28T12:00:00Z");
  const offer = (key: string, pod = true): Offer => ({
    tasks: 1,
    key,
    pod,
    concurrency: { instances: 2, tasks: 4 },
  });
  const instances = new Map([
    ["live", { pods: 1, free: 3 }],
    ["aside", { pods: 1, free: 1, unavailableUntil: new Date(now.getTime() + 60_000) }],
    ["past", { pods: 0, free: 0, unavailableUntil: new Date(now.getTime() - 60_000) }],
  ]);
  const { seats, unavailable, warm } = keySeats(instances, now, {
    open: new Map([["local", 3]]),
    warmFirst: true,
  });
  // Its live pods' free seats, and the pods its concurrency still allows.
  assert.equal(seats(offer("live")), 3 + 4);
  assert.equal(seats(offer("none")), 8);
  // Set aside: its live pods' seats only.
  assert.equal(seats(offer("aside")), 1);
  assert.equal(unavailable(offer("past")), undefined);
  assert.equal(seats(offer("past")), 8);
  // Off a pod: its places less its open runs.
  assert.equal(seats(offer("local", false)), 8 - 3);
  assert.equal(seats({ tasks: 1, key: "free", pod: true }), Number.POSITIVE_INFINITY);
  // The warm seats are the live pods' free seats.
  assert.equal(warm?.(offer("live")), 3);
  assert.equal(warm?.(offer("none")), 0);
  assert.equal(warm?.(offer("local", false)), 0);
  assert.equal(keySeats(instances, now, { warmFirst: false }).warm, undefined);
});
