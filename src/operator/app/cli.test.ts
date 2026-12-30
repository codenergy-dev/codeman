import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { DirectConnection, runWith, setPassword } from "../../testing/cli.ts";
import { shortPlace } from "../../testing/operator.ts";
import { ServiceBroker } from "../../testing/services.ts";
import { APP } from "../cli/home.ts";
import type { System } from "../cli/session.ts";
import { APP_COMMANDS, connectApp } from "./cli.ts";

/** The CLI of the Mac app, on a broker of the test. Nothing may ever be asked of a person. */
async function start(t: TestContext) {
  const broker = await ServiceBroker.start(t);
  await setPassword(broker, broker.me);
  const run = (args: string[], more: Partial<System> = {}, isTTY = false) =>
    runWith(
      () => new DirectConnection(broker.caller()),
      args,
      [],
      { home: APP, person: () => assert.fail("The app's CLI asks for something."), ...more },
      { isTTY, commands: APP_COMMANDS },
    );
  return { broker, run };
}

test("T-11: the app's CLI reads, and locks the vault", async (t) => {
  const { broker, run } = await start(t);
  const status = await run(["status"]);
  assert.match(status.out, /Vault +unlocked[\s\S]*It is of +the Codeman app/);
  assert.equal((await run(["status", "--json"])).json.result.home, "app");
  const check = await run(["connect", "--check", "--json"]);
  assert.equal(check.json.result.services.length, 5);
  assert.equal((await run(["log"])).code, 0);
  assert.equal((await run(["vault", "lock"])).out, "The vault is locked.\n");
  await broker.ended;
});

test("T-11: what needs a proof fails with needs-person, and names the app's screen", async (t) => {
  const { broker, run } = await start(t);
  const before = broker.lines().length;
  const cases: [string[], RegExp][] = [
    [["connect"], /Integrations screen/],
    [["connect", "runpod"], /Integrations screen/],
    [["connect", "github", "--owner", "acme"], /Integrations screen/],
    [["connect", "google", "--disconnect"], /Integrations screen/],
    [["connect", "salad", "--organization", "acme", "--replace"], /Integrations screen/],
    ...["create", "unlock", "change-password", "reset", "touch-id"].map(
      (action): [string[], RegExp] => [["vault", action], /Vault screen/],
    ),
  ];
  for (const [args, screen] of cases) {
    for (const isTTY of [false, true]) {
      const { code, errors, out } = await run(args, {}, isTTY);
      assert.deepEqual([code, out], [3, ""], args.join(" "));
      assert.match(errors, screen);
    }
    assert.equal((await run([...args, "--json"])).json.error.code, "needs-person");
  }
  // The broker heard of none of them.
  assert.equal(broker.lines().length, before);
  const help = await run(["help"]);
  assert.match(help.out, /never asks for a password or a key/);
  for (const name of ["connect", "vault"]) {
    const { out } = await run(["help", name]);
    assert.doesNotMatch(out, /vault (?:create|unlock)|--owner|--replace|in the terminal/);
  }
  assert.equal((await run(["vault"])).code, 2);
  assert.equal((await run(["vault", "planted"])).code, 2);
});

test("T-11: at a terminal it waits for the unlock, for 2 minutes, and never elsewhere", async (t) => {
  const { broker, run } = await start(t);
  let state = "locked";
  let looks = 0;
  const connection = {
    closed: false,
    close: () => {},
    confirm: () => assert.fail("The app's CLI confirms something."),
    ask: async (operation: string) => {
      if (operation === "status") {
        looks += 1;
        return { result: { state, dumps: false } };
      }
      return { result: { service: "runpod", state: "missing" } };
    },
  };
  const paused: number[] = [];
  const more = (unlocksAfter: number): Partial<System> => ({
    connect: async () => connection,
    pause: async (ms) => {
      paused.push(ms);
      if (paused.length === unlocksAfter) state = "unlocked";
    },
  });
  const args = ["connect", "runpod", "--check"];
  const piped = await run(args, more(1));
  assert.deepEqual([piped.code, paused], [3, []]);
  assert.match(piped.errors, /The vault is locked\. Unlock it in the Codeman app/);
  const json = await run([...args, "--json"], more(1), true);
  assert.deepEqual([json.code, json.errors, json.json.error.code], [3, "", "needs-person"]);
  assert.deepEqual(paused, []);

  const waited = await run(args, more(3), true);
  assert.deepEqual([waited.code, paused], [0, [1000, 1000, 1000]]);
  assert.match(waited.errors, /with its Unlock button\. Waiting for up to 2 minutes\.\n/);
  assert.match(waited.out, /not connected/);

  state = "locked";
  paused.length = 0;
  looks = 0;
  const never = await run(args, more(Number.POSITIVE_INFINITY), true);
  assert.equal(never.code, 3);
  assert.match(never.errors, /Nobody unlocked the vault in 2 minutes/);
  assert.deepEqual([paused.length, looks], [120, 121]);
  assert.equal(broker.hasEnded, false);
});

test("B-18: with the app closed, the CLI says to open it, and starts nothing", async (t) => {
  const place = shortPlace(t);
  const { run } = await start(t);
  const closed: Partial<System> = { connect: () => connectApp(place, 50) };
  for (const args of [["status"], ["vault", "lock"], ["doctor"]]) {
    const { code, errors } = await run(args, closed, true);
    assert.equal(code, 3);
    assert.match(errors, /The Codeman app is closed\. Open it/);
  }
  assert.equal((await run(["help"], closed)).code, 0);
});
