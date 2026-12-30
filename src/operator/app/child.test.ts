import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import * as fs from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { describe, type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import { passwordArguments, shortPlace, testLaunch } from "../../testing/operator.ts";
import { TestKeys } from "../../testing/vaults.ts";
import { type BrokerConnection, connectWithin } from "../connection.ts";
import { nodeOptions } from "../launch.ts";
import type { LogEntry } from "../log.ts";
import type { Place } from "../place.ts";
import { newVaultId } from "../vault.ts";
import { serveApp } from "./child.ts";
import type { VaultState } from "./keeper.ts";

/** The child process of the Mac app, with brokers in processes of their own, tied as the real one. */

const LIMIT = { timeout: 40_000 };
const APP = fileURLToPath(new URL("../../testing/operator-app.ts", import.meta.url));

function processesAt({ directory }: Place): number[] {
  try {
    const text = execFileSync("pgrep", ["-f", directory], { encoding: "utf8" });
    return text.trim().split("\n").map(Number);
  } catch {
    return [];
  }
}

/** A place whose processes end with the test, whatever happened. */
function processPlace(t: TestContext): Place {
  let place: Place | undefined;
  t.after(() => {
    for (const pid of processesAt(place as Place)) process.kill(pid, "SIGKILL");
  });
  place = shortPlace(t);
  return place;
}

const lines = (place: Place): LogEntry[] =>
  fs
    .readFileSync(join(place.log, "broker.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
const ends = (place: Place) =>
  lines(place)
    .filter(({ event }) => event === "end")
    .map(({ code }) => code);

/** What the app sees of its child: the states, in order, and the answers. */
class Window {
  readonly states: VaultState[] = [];
  readonly #waiting: (() => void)[] = [];
  readonly answers: Record<string, unknown>[] = [];

  read(chunk: Buffer): void {
    for (const line of chunk.toString("utf8").trim().split("\n")) {
      const message = JSON.parse(line);
      if ("state" in message) this.states.push(message.state);
      else if ("progress" in message) continue;
      else this.answers.push(message);
    }
    for (const again of this.#waiting.splice(0)) again();
  }

  async until(done: () => boolean): Promise<void> {
    while (!done()) await new Promise<void>((resolve) => this.#waiting.push(resolve));
  }

  /** Waits for the next state with this name, which becomes the last one. */
  async shows(state: VaultState["state"]): Promise<VaultState> {
    await this.until(() => this.states.at(-1)?.state === state);
    return this.states.at(-1) as VaultState;
  }
}

/** The child in this process, which the test can talk to as the app does. */
function open(place: Place) {
  const [input, output, window] = [new PassThrough(), new PassThrough(), new Window()];
  output.on("data", (chunk) => window.read(chunk));
  const ended = serveApp(testLaunch(place, true), input, output);
  const say = (message: object | string) =>
    input.write(`${typeof message === "string" ? message : JSON.stringify(message)}\n`);
  return { window, say, quit: () => input.end(), ended };
}

async function caller(place: Place): Promise<BrokerConnection> {
  const connection = await connectWithin(place, 10_000);
  assert.ok(connection);
  return connection;
}

async function unlock(connection: BrokerConnection, keys: TestKeys): Promise<void> {
  const answer = await connection.ask("vault.unlock");
  assert.ok("request" in answer);
  await connection.confirm(answer.request, "password", keys.given());
}

describe("the child process of the Mac app", { concurrency: 4 }, () => {
  test(
    "B-7, B-18: it keeps a broker, tells each state, and ends with the app",
    LIMIT,
    async (t) => {
      const place = processPlace(t);
      const { window, say, quit, ended } = open(place);
      await window.shows("missing");
      const [first, ...others] = processesAt(place);
      assert.ok(first && others.length === 0);

      // What any caller does to the vault, the window shows.
      const keys = new TestKeys();
      const connection = await caller(place);
      await connection.ask("vault.create", { vault: newVaultId(), ...passwordArguments(keys) });
      await window.shows("locked");
      await unlock(connection, keys);
      await window.shows("unlocked");

      say({ v: 1, id: "a", op: "vault.lock", args: {} });
      await window.until(() => window.answers.length === 1);
      assert.deepEqual(window.answers, [{ v: 1, id: "a", result: {} }]);
      // By the answer, the broker that had the vault open is gone.
      assert.ok(!processesAt(place).includes(first));
      await window.shows("locked");
      const [second] = processesAt(place);
      assert.ok(second && second !== first);

      // It locks for another reason, and a new one takes its place too.
      await unlock(await caller(place), keys);
      await window.shows("unlocked");
      process.kill(second, "SIGTERM");
      await window.shows("starting");
      await window.shows("locked");
      assert.deepEqual(
        window.states.map(({ state }) => state),
        [
          ...["starting", "missing", "locked", "unlocked"],
          ...["starting", "locked", "unlocked", "starting", "locked"],
        ],
      );

      await unlock(await caller(place), keys);
      await window.shows("unlocked");
      quit();
      await ended;
      assert.deepEqual(processesAt(place), []);
      assert.equal(fs.existsSync(place.socket), false);
      assert.deepEqual(ends(place), ["asked", "signal", "app"]);
      const locks = lines(place).filter(({ event }) => event === "lock");
      assert.equal(locks.at(-1)?.code, "app");
    },
  );

  test("it takes only what the window may ask, each in its form", LIMIT, async (t) => {
    const place = processPlace(t);
    const { window, say, quit, ended } = open(place);
    await window.shows("missing");
    say({ v: 1, id: "a", op: "log", args: {} });
    say({ v: 1, id: "b", op: "vault.create", args: { planted: "planted" } });
    say({ v: 1, id: "c" });
    say("planted");
    say({ v: 1, id: "d", op: "confirm", args: { request: "planted" } });
    say({ v: 1, id: "e", op: "constructor", args: {} });
    await window.until(() => window.answers.length === 6);
    const codes = window.answers
      .map(({ id, error }) => [id, (error as { code: string }).code])
      .sort(([a], [b]) => String(a).localeCompare(String(b)));
    assert.deepEqual(codes, [
      ["a", "unknown-operation"],
      ["b", "bad-message"],
      ["c", "bad-message"],
      ["d", "bad-message"],
      ["e", "unknown-operation"],
      [null, "bad-message"],
    ]);
    assert.ok(!JSON.stringify(window.answers).includes("planted"));
    quit();
    await ended;
    assert.deepEqual(processesAt(place), []);
  });

  test("a check answers with a report, or why there is none", LIMIT, async (t) => {
    const place = processPlace(t);
    const { window, say, quit, ended } = open(place);
    await window.shows("missing");
    const answered = async (id: string, op: string, args = {}) => {
      say({ v: 1, id, op, args });
      await window.until(() => window.answers.some((one) => one.id === id));
      return window.answers.find((one) => one.id === id) as Record<string, unknown>;
    };
    const codeOf = ({ error }: Record<string, unknown>) => (error as { code: string }).code;
    assert.equal(codeOf(await answered("b", "doctor.check", { organization: "x" })), "bad-message");
    assert.deepEqual((await answered("c", "doctor.stop")).result, {});

    // The broker of these tests has no operation of doctor, so nothing can be told.
    const { checked, report } = (await answered("d", "doctor.check")).result as {
      checked: string;
      report: { counts: Record<string, number>; organizations: unknown[] };
    };
    assert.ok(Date.parse(checked) > 0);
    assert.deepEqual(report.organizations, []);
    assert.equal(report.counts.good, 0);
    quit();
    await ended;
    assert.deepEqual(processesAt(place), []);
  });

  for (const signal of ["SIGKILL", "SIGTERM"] as const) {
    test(`B-16, B-17: the child ends by ${signal}, and its broker locks`, LIMIT, async (t) => {
      const place = processPlace(t);
      const child: ChildProcess = spawn(process.execPath, [APP, place.directory], {
        env: {},
        stdio: ["pipe", "pipe", "ignore"],
      });
      const window = new Window();
      child.stdout?.on("data", (chunk) => window.read(chunk));
      await window.shows("missing");
      const keys = new TestKeys();
      const connection = await caller(place);
      await connection.ask("vault.create", { vault: newVaultId(), ...passwordArguments(keys) });
      await unlock(connection, keys);
      await window.shows("unlocked");
      child.kill(signal);
      await once(child, "exit");
      const since = Date.now();
      while (processesAt(place).length > 0) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      assert.ok(Date.now() - since < 15_000);
      assert.deepEqual(ends(place), ["app"]);
      await assert.rejects(connection.ask("status"), { code: "locked" });
    });
  }

  test(
    "a broker that cannot run says why, and another copy is not taken for it",
    LIMIT,
    async (t) => {
      const wide = processPlace(t);
      fs.mkdirSync(wide.log, { recursive: true, mode: 0o700 });
      fs.chmodSync(wide.log, 0o755);
      const one = open(wide);
      assert.match((await one.window.shows("failed")).problem ?? "", /Other users may open .*log/);
      one.quit();
      await one.ended;

      const place = processPlace(t);
      const first = open(place);
      await first.window.shows("missing");
      const second = open(place);
      assert.match((await second.window.shows("failed")).problem ?? "", /Another copy of this app/);
      second.quit();
      await second.ended;
      // The first goes on.
      assert.equal(first.window.states.at(-1)?.state, "missing");
      assert.equal(processesAt(place).length, 1);
      first.quit();
      await first.ended;
    },
  );

  test("B-9: the app's broker does not run without a pipe", LIMIT, async (t) => {
    const place = processPlace(t);
    fs.mkdirSync(place.directory, { mode: 0o700 });
    const launch = testLaunch(place, true);
    const command = [...nodeOptions(launch), launch.entry, ...launch.args];
    const broker = spawn(process.execPath, command, {
      env: {},
      stdio: ["ignore", "pipe", "pipe"],
    });
    let errors = "";
    broker.stderr?.on("data", (chunk) => {
      errors += chunk;
    });
    const [code] = await once(broker, "close");
    assert.equal(code, 1);
    assert.match(errors, /only inside the Mac app/);
    assert.equal(fs.existsSync(place.run), false);
  });
});
