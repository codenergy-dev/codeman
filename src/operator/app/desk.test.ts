import assert from "node:assert/strict";
import * as fs from "node:fs";
import { PassThrough } from "node:stream";
import { describe, type TestContext, test } from "node:test";
import { shortPlace, testLaunch } from "../../testing/operator.ts";
import { decodeBase64url, encodeBase64url } from "../base64url.ts";
import { type BrokerConnection, connectWithin } from "../connection.ts";
import { newKdf } from "../kdf.ts";
import type { Place } from "../place.ts";
import { readRequest } from "../request-reader.ts";
import { serveApp } from "./child.ts";

/** What the window asks of the app's child process, with a real broker and real passwords. */

const LIMIT = { timeout: 60_000 };
const PASSWORD = "planted sentence of a test";
const SHORT = "planted-9x";
const WRONG = "planted wrong password";

interface Answer {
  readonly id?: string;
  readonly result?: Record<string, unknown>;
  readonly request?: string;
  readonly error?: { readonly code: string; readonly message: string; readonly wait?: number };
  readonly state?: Record<string, string>;
}

/** The child in this process, as the window sees it. */
class Window {
  readonly place: Place;
  readonly #input = new PassThrough();
  readonly #waiting = new Map<string, (answer: Answer) => void>();
  readonly #looks: (() => void)[] = [];
  readonly #ended: Promise<void>;
  state: Record<string, string> = {};
  /** Everything that the child wrote. */
  output = "";
  #last = 0;

  constructor(t: TestContext) {
    this.place = shortPlace(t);
    const output = new PassThrough();
    let rest = "";
    output.on("data", (chunk) => {
      this.output += chunk;
      const lines = (rest + chunk).split("\n");
      rest = lines.pop() ?? "";
      for (const line of lines) this.#read(JSON.parse(line));
    });
    // Weaker than the vault's own parameters, so that the tests take less time.
    const kdf = () => ({ ...newKdf(), memory: 64 * 1024 });
    this.#ended = serveApp(testLaunch(this.place, true), this.#input, output, kdf);
    t.after(() => this.quit());
  }

  #read(message: Answer): void {
    if (message.state) this.state = message.state;
    else this.#waiting.get(String(message.id))?.(message);
    for (const look of this.#looks.splice(0)) look();
  }

  ask(op: string, args: Record<string, unknown> = {}): Promise<Answer> {
    this.#last += 1;
    const id = `w${this.#last}`;
    return new Promise((resolve) => {
      this.#waiting.set(id, resolve);
      this.#input.write(`${JSON.stringify({ v: 1, id, op, args })}\n`);
    });
  }

  async request(op: string, args: Record<string, unknown> = {}): Promise<string> {
    const { request, error } = await this.ask(op, args);
    assert.ok(request, error?.message);
    return request;
  }

  async shows(state: string): Promise<Record<string, string>> {
    while (this.state.state !== state) {
      await new Promise<void>((resolve) => this.#looks.push(resolve));
    }
    return this.state;
  }

  async create(password = PASSWORD): Promise<void> {
    await this.shows("missing");
    const { error } = await this.ask("vault.create", { password, "accepts-short": false });
    assert.equal(error, undefined);
    await this.shows("locked");
  }

  async unlock(password = PASSWORD): Promise<Answer> {
    return this.ask("confirm", { request: await this.request("vault.unlock"), password });
  }

  quit(): Promise<void> {
    this.#input.end();
    return this.#ended;
  }
}

const codeOf = ({ error }: Answer) => error?.code;

async function broker(place: Place): Promise<BrokerConnection> {
  const connection = await connectWithin(place, 10_000);
  assert.ok(connection);
  return connection;
}

const logOf = (place: Place) => fs.readFileSync(`${place.log}/broker.jsonl`, "utf8");

describe("the vault, from the app's window", { concurrency: 3 }, () => {
  test("V-13: a new password follows the rules, and a short one needs a yes", LIMIT, async (t) => {
    const window = new Window(t);
    await window.shows("missing");
    const create = (password: string, short = false) =>
      window.ask("vault.create", { password, "accepts-short": short });
    assert.equal(codeOf(await window.ask("vault.unlock")), "missing");
    assert.equal(codeOf(await create("planted")), "too-short");
    // The yes is for the length alone.
    assert.equal(codeOf(await create("12345678", true)), "run");
    assert.equal(codeOf(await create(SHORT)), "short-password");
    assert.equal(fs.existsSync(window.place.vault), false);
    assert.deepEqual((await create(SHORT, true)).result, {});
    const { vault } = await window.shows("locked");
    assert.equal(decodeBase64url(vault ?? "")?.length, 16);
    assert.equal(codeOf(await create(PASSWORD)), "exists");
    assert.deepEqual((await window.unlock(SHORT)).result, { generation: 1, older: false });
  });

  test("P-13, T-12: an unlock is proven over the bytes that the window read", LIMIT, async (t) => {
    const window = new Window(t);
    await window.create();
    const request = await window.request("vault.unlock");
    const read = readRequest(decodeBase64url(request) as Buffer);
    assert.equal(read.operation, "vault.unlock");
    assert.equal(read.vault, window.state.vault);
    // Other bytes, even with the same meaning, are not what the broker wrote.
    const other = Buffer.from(` ${decodeBase64url(request)?.toString("utf8")}`);
    for (const wrong of [encodeBase64url(other), "", "planted!"]) {
      const answer = await window.ask("confirm", { request: wrong, password: PASSWORD });
      assert.equal(codeOf(answer), "different");
    }
    const before = Date.now();
    assert.ok((await window.ask("confirm", { request, password: PASSWORD })).result);
    const { "locks-at": locksAt = "" } = await window.shows("unlocked");
    const minutes = (Date.parse(locksAt) - before) / 60_000;
    assert.ok(minutes > 14.9 && minutes < 15.2, locksAt);
    // Answered, so it is worth nothing more.
    assert.equal(codeOf(await window.ask("confirm", { request, password: PASSWORD })), "expired");
    assert.equal(codeOf(await window.ask("again")), "expired");
  });

  test("B-8: wrong passwords are slowed down, and it says for how long", LIMIT, async (t) => {
    const window = new Window(t);
    await window.create();
    let request = await window.request("vault.unlock");
    const wrong = async () => {
      const { error } = await window.ask("confirm", { request, password: WRONG });
      request = await window.request("again");
      return error;
    };
    for (let tries = 0; tries < 4; tries += 1) {
      const error = await wrong();
      assert.deepEqual([error?.code, error?.wait], ["not-confirmed", undefined]);
    }
    const fifth = await wrong();
    assert.deepEqual([fifth?.code, fifth?.wait], ["not-confirmed", 1]);
    const early = await window.ask("confirm", { request, password: PASSWORD });
    assert.equal(codeOf(early), "slow-down");
    assert.equal(early.error?.wait, 1);
    await new Promise((resolve) => setTimeout(resolve, 1100));
    request = await window.request("again");
    assert.ok((await window.ask("confirm", { request, password: PASSWORD })).result);
  });

  test(
    "a new password needs the current one, and then the old one opens nothing",
    LIMIT,
    async (t) => {
      const window = new Window(t);
      await window.create();
      const next = { password: "another planted sentence", "accepts-short": false };
      assert.equal(codeOf(await window.ask("vault.change-password", next)), "locked");
      await window.unlock();
      assert.equal(
        codeOf(await window.ask("vault.change-password", { ...next, password: SHORT })),
        "short-password",
      );
      let request = await window.request("vault.change-password", next);
      // The new password does not confirm itself.
      const own = await window.ask("confirm", { request, password: next.password });
      assert.equal(codeOf(own), "not-confirmed");
      request = await window.request("again");
      const done = await window.ask("confirm", { request, password: PASSWORD });
      assert.deepEqual(done.result, { generation: 2 });
      await window.ask("vault.lock");
      await window.shows("locked");
      assert.equal(codeOf(await window.unlock()), "not-confirmed");
      assert.ok((await window.unlock(next.password)).result);
    },
  );

  test("what waits ends when the person gives up, or when the vault locks", LIMIT, async (t) => {
    const window = new Window(t);
    await window.create();
    const request = await window.request("vault.unlock");
    assert.deepEqual((await window.ask("cancel")).result, {});
    assert.equal(codeOf(await window.ask("confirm", { request, password: PASSWORD })), "expired");
    await window.unlock();
    await window.shows("unlocked");
    const change = await window.request("vault.change-password", {
      password: "another planted sentence",
      "accepts-short": false,
    });
    await (await broker(window.place)).ask("vault.lock");
    await window.shows("locked");
    assert.equal(
      codeOf(await window.ask("confirm", { request: change, password: PASSWORD })),
      "locked",
    );
  });

  test("O-6: a reset moves the vault aside, and says where", LIMIT, async (t) => {
    const window = new Window(t);
    await window.create();
    const { result } = await window.ask("vault.reset");
    const path = String(result?.path);
    assert.ok(path.startsWith(`${window.place.vault}.old-`));
    assert.ok(fs.existsSync(path));
    await window.shows("missing");
    assert.equal(codeOf(await window.ask("vault.reset")), "failed");
  });

  test(
    "L-2: no password is in an answer, a state, the log or the vault's file",
    LIMIT,
    async (t) => {
      const window = new Window(t);
      await window.create();
      await window.unlock(WRONG);
      await window.ask("vault.unlock", { password: PASSWORD });
      await window.ask(PASSWORD);
      await window.unlock();
      const vault = fs.readFileSync(window.place.vault, "utf8");
      for (const text of [window.output, logOf(window.place), vault]) {
        assert.ok(!text.includes("planted"), text);
      }
    },
  );

  test("a damaged file is a state with a code, and only a reset works", LIMIT, async (t) => {
    const window = new Window(t);
    await window.create();
    fs.writeFileSync(window.place.vault, "damaged");
    await window.ask("vault.lock");
    const { code, problem } = await window.shows("unusable");
    assert.equal(code, "unreadable");
    assert.match(String(problem), /cannot be read/);
    assert.equal(codeOf(await window.ask("vault.unlock")), "failed");
    assert.ok((await window.ask("vault.reset")).result);
    await window.shows("missing");
  });
});
