import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as net from "node:net";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { type Message, shortPlace, TestBroker } from "../testing/operator.ts";
import { MAX_LINE_BYTES } from "./messages.ts";
import { ensureDirectory, type Place, placeIn } from "./place.ts";
import {
  AnotherBroker,
  checkSocketPath,
  IDLE_CONNECTION_MS,
  MAX_CONNECTIONS,
  ownSocket,
  SocketServer,
  UNFINISHED_LINE_MS,
  UNUSED_BROKER_MS,
} from "./socket.ts";

const STATUS = '{"v":1,"id":"s","op":"status","args":{}}\n';
/** So that a check that never comes true fails, instead of waiting for ever. */
const LIMIT = { timeout: 20_000 };
const mode = (path: string) => fs.lstatSync(path).mode & 0o777;

/** A broker at a real socket, with a clock of the test's. */
async function serve(t: TestContext, stays = false) {
  const operator = new TestBroker(shortPlace(t));
  ensureDirectory(operator.place.run);
  const sockets = new SocketServer(operator.clock, stays);
  sockets.serve(operator.broker);
  const own = await ownSocket(operator.place, sockets.server);
  t.after(() => sockets.close());
  const pass = (ms: number) => {
    operator.pass(ms);
    sockets.tick();
  };
  return { operator, sockets, own, pass };
}

/** A raw connection, with what it received. */
class Raw {
  readonly socket: net.Socket;
  text = "";
  readonly ended: Promise<void>;

  constructor(t: TestContext, place: Place) {
    this.socket = net.connect(place.socket);
    t.after(() => this.socket.destroy());
    this.socket.setEncoding("utf8").on("data", (chunk) => {
      this.text += chunk;
    });
    this.socket.on("error", () => {});
    this.ended = new Promise((resolve) => this.socket.on("close", () => resolve()));
  }

  get messages(): Message[] {
    return this.text
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => JSON.parse(line));
  }

  /** Waits until it has this many answers. */
  async received(count: number): Promise<Message[]> {
    while (this.messages.length < count) {
      if (this.socket.destroyed) throw new Error(`closed after ${this.messages.length} answers`);
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    return this.messages;
  }
}

/** Fails unless the broker still answers, on a new connection. */
async function assertServes(t: TestContext, place: Place) {
  const caller = new Raw(t, place);
  caller.socket.write(STATUS);
  const [answer] = await caller.received(1);
  assert.equal(answer?.result?.state, "locked");
  caller.socket.destroy();
}

test(
  "B-2: the socket is 0600 in a directory 0700, from the moment it is at its path",
  LIMIT,
  async (t) => {
    const umask = process.umask(0);
    t.after(() => process.umask(umask));
    const { operator, own } = await serve(t);
    const { run, socket } = operator.place;
    assert.deepEqual([mode(run), mode(socket)], [0o700, 0o600]);
    assert.deepEqual(fs.readdirSync(run), ["broker.sock"]);
    assert.ok(own.isOwn());
  },
);

test("B-2: nothing listens when a directory fails its check", LIMIT, async (t) => {
  const place = shortPlace(t);
  ensureDirectory(place.run);
  const attempt = () => ownSocket(place, net.createServer());
  for (const directory of [place.run, place.directory]) {
    fs.chmodSync(directory, 0o750);
    await assert.rejects(attempt, { code: "unsafe-place" });
    fs.chmodSync(directory, 0o700);
  }
  const real = join(place.directory, "real");
  fs.renameSync(place.run, real);
  fs.symlinkSync(real, place.run);
  await assert.rejects(attempt, { code: "unsafe-place", message: /symbolic link/ });
  assert.deepEqual(fs.readdirSync(real), []);
});

test("a socket's path that is too long is refused, with its length", LIMIT, async (t) => {
  checkSocketPath("x".repeat(103), "darwin");
  assert.throws(() => checkSocketPath("x".repeat(104), "darwin"), /104 bytes.*takes 103/);
  checkSocketPath("é".repeat(53), "linux");
  assert.throws(() => checkSocketPath("é".repeat(54), "linux"), /108 bytes.*takes 107/);
  const place = placeIn(join(shortPlace(t).directory, "x".repeat(100)));
  ensureDirectory(place.run);
  await assert.rejects(ownSocket(place, net.createServer()), { code: "unsupported" });
});

test(
  "B-1: a socket that a crash left is taken, and a live one or a file is not",
  LIMIT,
  async (t) => {
    const place = shortPlace(t);
    ensureDirectory(place.run);
    // A server that ends without closing leaves its socket.
    const crashed = net.createServer();
    await new Promise<void>((resolve) => crashed.listen(join(place.run, "gone"), resolve));
    fs.linkSync(join(place.run, "gone"), place.socket);
    await new Promise((resolve) => crashed.close(resolve));
    const left = join(place.run, "new-0123abc");
    fs.writeFileSync(left, "");
    const hoursAgo = new Date(Date.now() - 2 * 60 * 60_000);
    fs.utimesSync(left, hoursAgo, hoursAgo);
    const stale = fs.lstatSync(place.socket).ino;

    const first = net.createServer((socket) => socket.end("{}\n"));
    t.after(() => first.close());
    const own = await ownSocket(place, first);
    assert.notEqual(fs.lstatSync(place.socket).ino, stale);
    assert.deepEqual(fs.readdirSync(place.run), ["broker.sock"]);

    await assert.rejects(ownSocket(place, net.createServer()), AnotherBroker);
    assert.ok(own.isOwn());
    assert.deepEqual(fs.readdirSync(place.run), ["broker.sock"]);

    own.remove();
    fs.writeFileSync(place.socket, "a file");
    await assert.rejects(ownSocket(place, net.createServer()), { code: "unsafe-place" });
    assert.equal(fs.readFileSync(place.socket, "utf8"), "a file");
    // It is not this broker's anymore, so ending does not remove it.
    own.remove();
    assert.ok(fs.existsSync(place.socket));
  },
);

test("B-1: a broker leaves the socket of another that is still starting", LIMIT, async (t) => {
  const place = shortPlace(t);
  ensureDirectory(place.run);
  const starting = join(place.run, "new-0123abc");
  fs.writeFileSync(starting, "");
  const server = net.createServer();
  t.after(() => server.close());
  await ownSocket(place, server);
  assert.ok(fs.existsSync(starting));
});

test(
  "B-1: many brokers that start at once, over a crashed one's socket, end as one",
  LIMIT,
  async (t) => {
    const place = shortPlace(t);
    ensureDirectory(place.run);
    for (let round = 0; round < 5; round += 1) {
      const crashed = net.createServer();
      const name = join(place.run, `gone-${round}`);
      await new Promise<void>((resolve) => crashed.listen(name, resolve));
      fs.linkSync(name, place.socket);
      await new Promise((resolve) => crashed.close(resolve));
      const servers = Array.from({ length: 6 }, () => net.createServer((one) => one.end("{}\n")));
      const outcomes = await Promise.allSettled(servers.map((server) => ownSocket(place, server)));
      const owners = outcomes.flatMap((one) => (one.status === "fulfilled" ? [one.value] : []));
      assert.equal(owners.filter((own) => own.isOwn()).length, 1);
      assert.equal(owners.length, 1);
      for (const one of outcomes) {
        if (one.status === "rejected") assert.ok(one.reason instanceof AnotherBroker, one.reason);
      }
      owners[0]?.remove();
      for (const server of servers) server.close();
    }
  },
);

test(
  "B-3: a line that is too long, unfinished or not UTF-8 closes only its connection",
  LIMIT,
  async (t) => {
    const { operator, pass } = await serve(t);
    const { place } = operator;
    const witness = new Raw(t, place);
    witness.socket.write(STATUS);
    await witness.received(1);

    const exact = `${STATUS.slice(0, -2)}${" ".repeat(MAX_LINE_BYTES - STATUS.length + 1)}}\n`;
    assert.equal(Buffer.byteLength(exact), MAX_LINE_BYTES + 1);
    const fits = new Raw(t, place);
    fits.socket.write(exact);
    assert.ok((await fits.received(1))[0]?.result);
    fits.socket.destroy();

    const bad = [
      Buffer.from(exact.replace(" ", "  ")),
      Buffer.alloc(5 * 1024 * 1024, "x"),
      Buffer.from([0xff, 0xfe, 0x0a]),
      Buffer.concat([Buffer.from("planted\n"), Buffer.from(STATUS)]),
    ];
    for (const bytes of bad) {
      const caller = new Raw(t, place);
      caller.socket.write(bytes);
      await caller.ended;
      // The system may cut a connection whose bytes nobody reads, and the answer with it.
      const answers = caller.messages;
      assert.ok(answers.length <= 1);
      for (const { error } of answers) assert.equal(error?.code, "bad-message");
      assert.ok(!caller.text.includes("planted"));
    }

    const slow = new Raw(t, place);
    slow.socket.write(STATUS.slice(0, 10));
    await new Promise((resolve) => setTimeout(resolve, 20));
    pass(UNFINISHED_LINE_MS / 2);
    // More bytes do not give more time.
    slow.socket.write("  ");
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(slow.text, "");
    pass(UNFINISHED_LINE_MS / 2);
    await slow.ended;
    assert.equal(slow.messages[0]?.error?.code, "bad-message");

    witness.socket.write(STATUS);
    assert.equal((await witness.received(2)).length, 2);
    witness.socket.destroy();
  },
);

test(
  "B-3: random bytes, broken pieces and many connections do not stop the broker",
  LIMIT,
  async (t) => {
    const { operator } = await serve(t);
    const { place } = operator;
    for (let round = 0; round < 10; round += 1) {
      const callers = Array.from({ length: 20 }, () => new Raw(t, place));
      for (const [index, { socket }] of callers.entries()) {
        if (index % 4 === 0) socket.write(randomBytes(20_000));
        else if (index % 4 === 1) for (const byte of STATUS) socket.write(byte);
        else if (index % 4 === 2) socket.write(`${"[".repeat(60_000)}\n`);
        else
          socket.write(`{"v":1,"id":"x","op":${JSON.stringify("\u0000".repeat(500))},"args":{}}\n`);
      }
      for (const [index, caller] of callers.entries()) {
        if (index % 4 === 0 || index % 4 === 2) await caller.ended;
        else assert.ok((await caller.received(1))[0]?.id);
        caller.socket.destroy();
      }
      await Promise.all(callers.map(({ ended }) => ended));
    }
    await assertServes(t, place);
  },
);

test("B-3: at most 32 connections are served at once", LIMIT, async (t) => {
  const { operator } = await serve(t);
  const callers = Array.from({ length: MAX_CONNECTIONS }, () => new Raw(t, operator.place));
  for (const { socket } of callers) socket.write(STATUS);
  await Promise.all(callers.map((caller) => caller.received(1)));
  const refused = Array.from({ length: 50 }, () => new Raw(t, operator.place));
  for (const caller of refused) {
    await caller.ended;
    assert.equal(caller.messages[0]?.error?.code, "busy");
  }
  callers[0]?.socket.destroy();
  await callers[0]?.ended;
  await assertServes(t, operator.place);
  for (const { socket } of callers) socket.destroy();
});

test(
  "B-3: a caller that does not read its answers is cut, and the others are served",
  LIMIT,
  async (t) => {
    const { operator, pass } = await serve(t);
    const deaf = net.connect(operator.place.socket);
    deaf.on("error", () => {});
    deaf.pause();
    // Far more than the system keeps for a connection, so the broker's own memory would take it.
    for (let index = 0; index < 20_000; index += 1) deaf.write(STATUS);
    await new Promise((resolve) => setTimeout(resolve, 50));
    await assertServes(t, operator.place);
    const before = operator.lines().length;
    pass(IDLE_CONNECTION_MS);
    pass(1000);
    deaf.resume();
    await new Promise((resolve) => deaf.on("close", resolve));
    assert.ok(before > 0);
    await assertServes(t, operator.place);
  },
);

test(
  "a connection with nothing pending closes after a minute, and one that waits does not",
  LIMIT,
  async (t) => {
    const { operator, pass } = await serve(t);
    const idle = new Raw(t, operator.place);
    const asking = new Raw(t, operator.place);
    for (const { socket } of [idle, asking]) socket.write(STATUS);
    await Promise.all([idle.received(1), asking.received(1)]);
    asking.socket.write('{"v":1,"id":"u","op":"vault.unlock","args":{}}\n');
    await asking.received(2);
    pass(IDLE_CONNECTION_MS - 1000);
    assert.equal(idle.socket.destroyed, false);
    pass(1000);
    await idle.ended;
    assert.equal(asking.socket.destroyed, false);
    // Its request ends after two minutes, and it with it.
    pass(IDLE_CONNECTION_MS + 1000);
    await asking.ended;
  },
);

test(
  "a locked broker ends after a minute without a connection, and an open one does not",
  LIMIT,
  async (t) => {
    const locked = await serve(t);
    await assertServes(t, locked.operator.place);
    await new Promise((resolve) => setTimeout(resolve, 20));
    locked.pass(UNUSED_BROKER_MS - 1000);
    assert.equal(locked.operator.hasEnded, false);
    locked.pass(1000);
    await locked.operator.ended;
    assert.equal(locked.operator.lines().at(-1)?.code, "unused");

    const open = await serve(t);
    const caller = await open.operator.unlocked();
    caller.leave();
    open.pass(5 * UNUSED_BROKER_MS);
    await new Promise(setImmediate);
    assert.equal(open.operator.hasEnded, false);

    // The Mac app's stays, or its CLI could not tell that the vault is locked.
    const app = await serve(t, true);
    app.pass(5 * UNUSED_BROKER_MS);
    await new Promise(setImmediate);
    assert.equal(app.operator.hasEnded, false);
  },
);

test(
  "B-1: a broker whose socket was taken locks at its next tick, and leaves the other's",
  LIMIT,
  async (t) => {
    const { operator, own } = await serve(t);
    await operator.unlocked();
    fs.unlinkSync(operator.place.socket);
    const other = net.createServer((socket) => socket.end("{}\n"));
    t.after(() => other.close());
    const theirs = await ownSocket(operator.place, other);
    assert.equal(own.isOwn(), false);
    operator.ownsSocket = own.isOwn();
    operator.pass(1000);
    await operator.ended;
    own.remove();
    assert.ok(theirs.isOwn());
  },
);
