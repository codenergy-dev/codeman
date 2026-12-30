import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { organizationWith, SetupWorld } from "../../testing/setup-world.ts";
import { DOCTOR_OPERATIONS } from "../doctor/operations.ts";
import { Refusal, type RefusalCode } from "../refusal.ts";
import { Checkup, MAX_REPORT_BYTES, type Progress } from "./checkup.ts";

// What the window gets of a run of doctor, from false services.

/** A run on the broker of a world. `onAsk` may do something before each question. */
async function checkupOf(t: TestContext, onAsk: (operation: string) => unknown = () => {}) {
  const world = await SetupWorld.start(t);
  const { broker } = world;
  const asked: string[] = [];
  let isClosed = false;
  const checkup = new Checkup({
    connect: async () => {
      isClosed = false;
      return {
        ask: async (operation, args = {}) => {
          asked.push(operation);
          await onAsk(operation);
          if (isClosed) throw new Refusal("locked", "The connection ended.");
          const { result, error } = await broker.me.ask(operation, args);
          if (error) throw new Refusal(error.code as RefusalCode, error.message);
          return { result };
        },
        close: () => {
          isClosed = true;
        },
      };
    },
    pause: async (ms) => broker.pass(ms),
    now: () => broker.clock.monotonic(),
  });
  return { world, checkup, asked, isClosed: () => isClosed };
}

test("a check asks only for doctor's safe reads, and tells how far it went", async (t) => {
  const { world, checkup, asked, isClosed } = await checkupOf(t);
  world.add("acme-labs", organizationWith(200, ["web", "api"]));
  const told: Progress[] = [];
  const { checked, report } = await checkup.run((progress) => told.push(progress));
  assert.ok(Date.now() - Date.parse(checked) < 60_000);
  assert.deepEqual(
    report.organizations.map(({ organization }) => organization),
    [{ untrusted: "acme" }, { untrusted: "acme-labs" }],
  );
  assert.deepEqual(told, [
    { organization: { untrusted: "acme" }, repository: 1, of: 1 },
    { organization: { untrusted: "acme-labs" }, repository: 1, of: 2 },
    { organization: { untrusted: "acme-labs" }, repository: 2, of: 2 },
  ]);
  // The window keeps this while the vault is locked.
  // Every credential of the false vault has the word, or is a private key.
  assert.doesNotMatch(JSON.stringify(report), /planted|private key/i);
  const reads = DOCTOR_OPERATIONS.map(({ name }) => name);
  assert.deepEqual(
    asked.filter((name) => !reads.includes(name)),
    [],
  );
  assert.ok(isClosed());
});

test("a check that is stopped, or whose vault locks, gives nothing of what it read", async (t) => {
  let act = () => {};
  const { world, checkup, asked } = await checkupOf(t, (operation) => {
    if (operation === "doctor.repository") act();
  });
  let stopped: Promise<void> | undefined;
  act = () => {
    stopped = checkup.stop();
  };
  await assert.rejects(
    checkup.run(() => {}),
    { code: "stopped" },
  );
  await stopped;
  assert.equal(asked.at(-1), "doctor.repository");
  // Nothing runs, so there is nothing to stop.
  await checkup.stop();

  act = () => world.broker.broker.lock("asked");
  await assert.rejects(
    checkup.run(() => {}),
    { code: "locked" },
  );
});

test("a check that waits for a busy broker can be stopped", async () => {
  const checkup = new Checkup({
    connect: async () => ({
      ask: async () => {
        throw new Refusal("busy", "No room in this minute.");
      },
      close: () => {},
    }),
  });
  const run = checkup.run(() => {});
  await turn();
  await assert.rejects(
    checkup.run(() => {}),
    { code: "busy" },
  );
  const since = Date.now();
  await Promise.all([checkup.stop(), assert.rejects(run, { code: "stopped" })]);
  assert.ok(Date.now() - since < 2_000);
});

test("the result of the most repositories is far under the limit, and a larger one is refused", async (t) => {
  const { checkup } = await checkupOf(t);
  const { report } = await checkup.run(() => {});
  const one = report.organizations[0]?.repositories[0];
  assert.ok(JSON.stringify(one).length * 100 < MAX_REPORT_BYTES / 8);

  const findings = Array.from({ length: 5 }, () => ({ file: "x".repeat(MAX_REPORT_BYTES / 4) }));
  const large = new Checkup({
    connect: async () => ({
      ask: async () => ({ result: { organizations: [], findings } }),
      close: () => {},
    }),
  });
  await assert.rejects(
    large.run(() => {}),
    { code: "failed", message: /too large/ },
  );
});
