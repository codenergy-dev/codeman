import assert from "node:assert/strict";
import { test } from "node:test";
import { type Claim, claimFields, claimPath, claimsOf, endClaim, parseClaim } from "./claims.ts";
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
