import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type Claim,
  checkWorks,
  claimFields,
  claimPath,
  claimsOf,
  decideNode,
  endClaim,
  finishNode,
  parseClaim,
  skipNode,
} from "./claims.ts";
import { MemoryStore } from "./store/memory.ts";

const T0 = new Date("2026-11-27T12:00:00Z");
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);

function claim(number: number, workflowRun: string, expiresAt = at(120)): Claim {
  return {
    repository: "acme/app",
    number,
    workflowRun,
    attempt: 1,
    claimedAt: T0,
    expiresAt,
    wanted: false,
  };
}

async function stored(...claims: Claim[]): Promise<MemoryStore> {
  const store = new MemoryStore();
  await store.write(
    claims.map((one) => ({
      op: "set" as const,
      path: claimPath(one.repository, one.number),
      fields: claimFields(one),
    })),
  );
  return store;
}

test("a claim is its organization's, and reads back as written", async () => {
  assert.equal(claimPath("Acme/App", 4), "organizations/acme/claims/acme%2Fapp#4");
  const store = await stored(claim(4, "300"));
  const document = await store.get(claimPath("acme/app", 4));
  assert.deepEqual(document && parseClaim(document), claim(4, "300"));
  assert.equal(parseClaim({ path: "x/y", fields: { number: "4" }, version: "1" }), undefined);
});

test("a repository's claims leave out the expired ones and other repositories'", async () => {
  const store = await stored(claim(1, "300"), claim(2, "300", at(-1)), {
    ...claim(3, "300"),
    repository: "acme/web",
  });
  const claims = await claimsOf(store, "acme/app", T0);
  assert.deepEqual(
    claims.map((one) => one.number),
    [1],
  );
});

test("a run ends its own claim, never another run's, and says whether a select wanted the task", async () => {
  const store = await stored(
    claim(1, "300"),
    { ...claim(2, "300"), wanted: true },
    claim(3, "400"),
  );
  const ended = await endClaim(store, { repository: "acme/app", number: 1, workflowRun: "300" });
  assert.equal(ended.status, "ended");
  assert.equal(ended.status === "ended" && ended.claim.wanted, false);
  assert.equal(await store.get(claimPath("acme/app", 1)), undefined);

  const wanted = await endClaim(store, { repository: "acme/app", number: 2, workflowRun: "300" });
  assert.equal(wanted.status === "ended" && wanted.claim.wanted, true);

  const other = await endClaim(store, { repository: "acme/app", number: 3, workflowRun: "300" });
  assert.equal(other.status, "other");
  assert.ok(await store.get(claimPath("acme/app", 3)), "another run's claim stays");

  const none = await endClaim(store, { repository: "acme/app", number: 9, workflowRun: "300" });
  assert.equal(none.status, "none");
});

test("a run's leg: the node due next works, the others are idle, and the last one ends it", async () => {
  const store = new MemoryStore();
  const now = new Date("2026-12-01T12:00:00Z");
  const task = { repository: "o/r", number: 1, workflowRun: "20" };
  await store.write([
    {
      op: "set",
      path: claimPath("o/r", 1),
      fields: claimFields({
        ...task,
        attempt: 1,
        claimedAt: now,
        expiresAt: new Date(now.getTime() + 3_600_000),
        wanted: false,
        leg: { first: "route", next: "route", settle: false, nodes: {} },
      }),
    },
  ]);
  const until = new Date(now.getTime() + 8 * 3_600_000);
  // The plan node, before the leg, is idle; the route, due, works with no admission of its own.
  assert.deepEqual((await decideNode(store, { ...task, stage: "plan", until })).works, false);
  const route = await decideNode(store, { ...task, stage: "route", until });
  assert.ok(route.works && route.first);
  assert.equal(route.works && route.claim.expiresAt.getTime() < until.getTime(), true);
  // A sibling that is not due decides idle; a second start of the same node does nothing.
  assert.equal((await decideNode(store, { ...task, stage: "web", until })).works, false);
  const again = await decideNode(store, { ...task, stage: "route", until });
  assert.ok(!again.works && again.why === "decided");
  // The route finished: code is due, and goes on; the web node decided already, so a back-edge
  // to it would end the leg.
  assert.deepEqual((await finishNode(store, { ...task, stage: "route" }, "code")).goesOn, true);
  // Code is admitted, or not: without a seat, it is not marked, and the leg is the caller's to end.
  const refused = await decideNode(store, { ...task, stage: "code", until }, async () => false);
  assert.ok(!refused.works);
  const code = await decideNode(store, { ...task, stage: "code", until }, async () => true);
  assert.ok(code.works && !code.first);
  const [claim] = await claimsOf(store, "o/r", now);
  assert.equal(claim?.expiresAt.getTime(), until.getTime(), "the claim lasts for the node");
  assert.deepEqual(claim?.leg?.nodes, {
    plan: "idle",
    route: "finished",
    web: "idle",
    code: "working",
  });
  assert.equal((await finishNode(store, { ...task, stage: "code" }, "web")).goesOn, false);
  assert.equal((await finishNode(store, { ...task, stage: "code" }, undefined)).goesOn, false);
  // Another run's claim is left alone.
  const other = await decideNode(store, { ...task, workflowRun: "21", stage: "review", until });
  assert.ok(!other.works && other.why === "other-run");
});

test("a skipped node that is due hands the leg to the next one, else stays idle", async () => {
  const task = { repository: "acme/app", number: 1, workflowRun: "r1" };
  const leg = {
    first: "route",
    next: "resolve-conflicts",
    settle: false,
    nodes: { route: "finished" as const },
  };
  const store = await stored({ ...claim(1, "r1"), leg });
  const notDue = await skipNode(store, { ...task, stage: "web" }, async () => "code");
  assert.deepEqual([notDue.skipped, !notDue.skipped && notDue.why], [false, "not-due"]);
  const skipped = await skipNode(
    store,
    { ...task, stage: "resolve-conflicts" },
    async () => "code",
  );
  assert.deepEqual(skipped.skipped && skipped.next, "code");
  assert.deepEqual(await checkWorks(store, task), { works: true });
  const after = await decideNode(
    store,
    { ...task, stage: "code", until: at(60) },
    async () => true,
  );
  assert.equal(after.works, true);

  // At the end of its leg, none is due: the caller ends the claim.
  const last = await stored({ ...claim(2, "r1"), leg: { ...leg, next: "review" } });
  const ended = await skipNode(
    last,
    { ...task, number: 2, stage: "review" },
    async () => undefined,
  );
  assert.deepEqual(ended.skipped && ended.next, undefined);
  assert.equal((await checkWorks(last, { ...task, number: 2 })).works, false);
});

test("a check works only while the run's claim holds a leg", async () => {
  const store = await stored(claim(1, "r1"), {
    ...claim(2, "r2"),
    leg: { first: "code", next: "code", settle: false, nodes: {} },
  });
  assert.equal(
    (await checkWorks(store, { repository: "acme/app", number: 2, workflowRun: "r1" })).works,
    false,
  );
  assert.equal(
    (await checkWorks(store, { repository: "acme/app", number: 2, workflowRun: "r2" })).works,
    true,
  );
  assert.equal(
    (await checkWorks(store, { repository: "acme/app", number: 1, workflowRun: "r1" })).works,
    false,
  );
  assert.equal(
    (await checkWorks(store, { repository: "acme/app", number: 3, workflowRun: "r1" })).works,
    false,
  );
});
