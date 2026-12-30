import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as net from "node:net";
import { join } from "node:path";
import type { Broker, Caller } from "./broker.ts";
import type { Clock } from "./clock.ts";
import { systemCode, VaultError } from "./errors.ts";
import { answerLine, LineReader, MAX_LINE_BYTES, PROTOCOL } from "./messages.ts";
import { checkDirectory, type Place, userId } from "./place.ts";

/** The broker's socket and its limits. See docs/operator/broker.md#the-socket. */

export const MAX_CONNECTIONS = 32;
export const UNFINISHED_LINE_MS = 10_000;
export const IDLE_CONNECTION_MS = 60_000;
/** How long a locked broker lives without a connection. */
export const UNUSED_BROKER_MS = 60_000;
/** The longest path of a socket, in bytes, on each system. */
const MAX_PATH_BYTES = { darwin: 103, linux: 107 } as const;
const PROBE_MS = 2_000;
/** What a crash may leave in `run/`: a socket not yet in its place, or one taken out of it. */
const TEMPORARY = /^(?:new|old)-[0-9a-f]{7}$/;
/** A younger one may be of a broker that is still starting, and that takes far less than this. */
const LEFT_BEHIND_MS = 60 * 60_000;

/** Another broker serves this vault, so this one has nothing to do. */
export class AnotherBroker extends Error {}

/** What tells a socket from another one put at the same path. */
interface Identity {
  readonly device: number;
  readonly inode: number;
}

function identityOf(path: string): Identity | undefined {
  try {
    const { dev, ino } = fs.lstatSync(path);
    return { device: dev, inode: ino };
  } catch (error) {
    if (systemCode(error) === "ENOENT") return undefined;
    throw error;
  }
}

const isSame = (one: Identity | undefined, other: Identity | undefined) =>
  one !== undefined && one.device === other?.device && one.inode === other.inode;

/** The socket's path, while it is this broker's. */
export class OwnSocket {
  readonly #path: string;
  readonly #identity: Identity;

  constructor(path: string, identity: Identity) {
    this.#path = path;
    this.#identity = identity;
  }

  /** Whether the path still leads to this broker. */
  isOwn(): boolean {
    try {
      return isSame(this.#identity, identityOf(this.#path));
    } catch {
      return false;
    }
  }

  /** Removes the socket, unless another broker took the path. */
  remove(): void {
    if (this.isOwn()) fs.unlinkSync(this.#path);
  }
}

/** Refuses a path that the system would refuse, or cut, with an error that says why. */
export function checkSocketPath(path: string, platform: NodeJS.Platform = process.platform): void {
  const most = platform === "linux" ? MAX_PATH_BYTES.linux : MAX_PATH_BYTES.darwin;
  const length = Buffer.byteLength(path);
  if (length > most) {
    throw new VaultError(
      "unsupported",
      `The broker's socket would have a path of ${length} bytes, and the system takes ${most}: ${path}`,
    );
  }
}

/**
 * Makes a server listen at the socket's path, or throws `AnotherBroker` when one answers there.
 *
 * The socket is made under another name, closed to others, and only then linked to its path. So
 * it is never seen with a wider mode, two brokers cannot both take the path, and Node.js, which
 * removes the name it listened at, never removes the socket of another broker.
 */
export async function ownSocket(place: Place, server: net.Server): Promise<OwnSocket> {
  checkDirectory(place.directory);
  checkDirectory(place.run);
  const name = temporaryName("new");
  const temporary = join(place.run, name);
  checkSocketPath(temporary);
  checkSocketPath(place.socket);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(temporary, () => {
      server.off("error", reject);
      resolve();
    });
  });
  try {
    fs.chmodSync(temporary, 0o600);
    const identity = identityOf(temporary) as Identity;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const there = identityOf(place.socket);
      if (!there) {
        try {
          fs.linkSync(temporary, place.socket);
        } catch (error) {
          if (systemCode(error) === "EEXIST") continue;
          throw error;
        }
        fs.unlinkSync(temporary);
        removeTemporary(place);
        return new OwnSocket(place.socket, identity);
      }
      if (await answers(place.socket)) throw new AnotherBroker();
      takeAway(place, there);
    }
    throw new VaultError("write-failed", `The broker could not take ${place.socket}.`);
  } catch (error) {
    server.close();
    if (error instanceof AnotherBroker || error instanceof VaultError) throw error;
    throw new VaultError(
      "write-failed",
      `The broker could not make its socket at ${place.socket} (${systemCode(error)}).`,
    );
  }
}

/** Removes a socket that nobody answers at, if it is still the one that was tried. */
function takeAway(place: Place, tried: Identity): void {
  const stats = fs.lstatSync(place.socket, { throwIfNoEntry: false });
  if (!stats || !isSame(tried, { device: stats.dev, inode: stats.ino })) return;
  if (!stats.isSocket() || stats.uid !== userId()) {
    throw new VaultError(
      "unsafe-place",
      `${place.socket} is not a socket of yours. Move it elsewhere.`,
    );
  }
  const aside = join(place.run, temporaryName("old"));
  try {
    fs.renameSync(place.socket, aside);
  } catch (error) {
    // Another broker that is starting took it away first.
    if (systemCode(error) === "ENOENT") return;
    throw error;
  }
  fs.rmSync(aside, { force: true });
}

/** Removes what a crash left in `run/`, and nothing of a broker that is starting now. */
function removeTemporary(place: Place): void {
  for (const name of fs.readdirSync(place.run)) {
    if (!TEMPORARY.test(name)) continue;
    const path = join(place.run, name);
    const made = fs.lstatSync(path, { throwIfNoEntry: false })?.mtimeMs;
    if (made !== undefined && Date.now() - made >= LEFT_BEHIND_MS) fs.rmSync(path, { force: true });
  }
}

/** A name in `run/` that is not longer than the socket's own. */
function temporaryName(kind: "new" | "old"): string {
  return `${kind}-${randomBytes(4).toString("hex").slice(0, 7)}`;
}

/** Whether a broker answers at a path. One that accepts and says nothing does not count. */
async function answers(path: string): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const outcome = await probe(path);
    if (outcome !== "closed") return outcome === "answered";
    // It may be ending: its socket goes away soon.
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

function probe(path: string): Promise<"answered" | "closed" | "nobody"> {
  return new Promise((resolve) => {
    const socket = net.connect(path);
    let connected = false;
    const done = (outcome: "answered" | "closed" | "nobody") => {
      clearTimeout(timer);
      socket.destroy();
      resolve(outcome);
    };
    const timer = setTimeout(() => done("nobody"), PROBE_MS);
    socket.on("connect", () => {
      connected = true;
      socket.write(`${JSON.stringify({ v: PROTOCOL, id: "probe", op: "status", args: {} })}\n`);
    });
    // A refusal is an answer too: a broker is there.
    socket.on("data", () => done("answered"));
    socket.on("error", () => done(connected ? "closed" : "nobody"));
    socket.on("close", () => done(connected ? "closed" : "nobody"));
  });
}

/** Turns connections into callers of the broker, and holds each one to the limits. */
export class SocketServer {
  readonly server: net.Server;
  readonly #clock: Clock;
  /** Whether the broker lives on without a connection. */
  readonly #stays: boolean;
  readonly #connections = new Set<Connection>();
  #broker: Broker | undefined;
  #unusedSince: number;

  /** The Mac app's broker stays: it is what tells the app's CLI that the vault is locked. */
  constructor(clock: Clock, stays = false) {
    this.#clock = clock;
    this.#stays = stays;
    this.#unusedSince = clock.monotonic();
    this.server = net.createServer((socket) => this.#accept(socket));
  }

  /** Before the server listens at the socket's path. */
  serve(broker: Broker): void {
    this.#broker = broker;
  }

  /** Each second: closes what is unfinished or idle. */
  tick(): void {
    for (const connection of this.#connections) connection.tick();
    if (this.#stays || this.#connections.size > 0 || this.#broker?.unlocked) {
      this.#unusedSince = this.#clock.monotonic();
    } else if (this.#clock.monotonic() - this.#unusedSince >= UNUSED_BROKER_MS) {
      this.#broker?.lock("unused");
    }
  }

  /** Closes every connection once its answers are out, or after a second. */
  async close(): Promise<void> {
    this.server.close();
    await Promise.race([
      Promise.all([...this.#connections].map((connection) => connection.closed())),
      new Promise((resolve) => setTimeout(resolve, 1000)),
    ]);
    for (const connection of this.#connections) connection.destroy();
  }

  #accept(socket: net.Socket): void {
    const broker = this.#broker;
    if (!broker || this.#connections.size >= MAX_CONNECTIONS) {
      socket.on("error", () => {});
      const message = `The broker has ${MAX_CONNECTIONS} connections already.`;
      socket.end(answerLine(null, { error: { code: "busy", message } }), () => socket.destroy());
      return;
    }
    const connection = new Connection(socket, broker, this.#clock);
    this.#connections.add(connection);
    socket.on("close", () => {
      this.#connections.delete(connection);
      this.#unusedSince = this.#clock.monotonic();
      broker.disconnected(connection);
    });
  }
}

class Connection implements Caller {
  readonly #socket: net.Socket;
  readonly #broker: Broker;
  readonly #clock: Clock;
  readonly #lines = new LineReader(MAX_LINE_BYTES);
  /** When the line that has not ended began. */
  #unfinishedSince = 0;
  #lastActive: number;
  /** Set once it closes: what still arrives is not read. */
  #closing = false;

  constructor(socket: net.Socket, broker: Broker, clock: Clock) {
    this.#socket = socket;
    this.#broker = broker;
    this.#clock = clock;
    this.#lastActive = clock.monotonic();
    broker.connected(this);
    // The other end left, or does not read. `close` always follows.
    socket.on("error", () => {});
    socket.on("data", (chunk) => this.#read(chunk));
    socket.on("drain", () => socket.resume());
  }

  send(line: string): void {
    this.#lastActive = this.#clock.monotonic();
    if (this.#socket.destroyed || this.#socket.writableEnded) return;
    // A caller that does not read its answers sends no more messages, so they do not pile up.
    if (!this.#socket.write(line)) this.#socket.pause();
  }

  close(): void {
    this.#closing = true;
    this.#socket.end();
    // What the other end still sends is dropped, or the end would never come.
    this.#socket.resume();
  }

  closed(): Promise<void> {
    return new Promise((resolve) => {
      if (this.#socket.destroyed) return resolve();
      this.#socket.on("close", () => resolve());
      this.#closing = true;
      this.#socket.end(() => this.#socket.destroy());
    });
  }

  destroy(): void {
    this.#socket.destroy();
  }

  tick(): void {
    const now = this.#clock.monotonic();
    if (this.#closing) {
      this.destroy();
    } else if (this.#lines.unfinished && now - this.#unfinishedSince >= UNFINISHED_LINE_MS) {
      this.#broker.refuseLine(this, { id: null, why: "A line did not end.", fatal: true });
    } else if (this.#broker.isIdle(this) && now - this.#lastActive >= IDLE_CONNECTION_MS) {
      this.close();
    }
  }

  #read(chunk: Buffer): void {
    if (this.#closing) return;
    const wasUnfinished = this.#lines.unfinished;
    const { lines, tooLong } = this.#lines.push(chunk);
    for (const line of lines) {
      this.#lastActive = this.#clock.monotonic();
      this.#broker.receive(this, line);
      // A line that is not a message closes the connection, with what came after it.
      if (this.#closing) return;
    }
    if (tooLong) {
      const why = `A line is longer than ${MAX_LINE_BYTES / 1024} KiB.`;
      this.#broker.refuseLine(this, { id: null, why, fatal: true });
    } else if (this.#lines.unfinished && (!wasUnfinished || lines.length > 0)) {
      this.#unfinishedSince = this.#clock.monotonic();
    }
  }
}
