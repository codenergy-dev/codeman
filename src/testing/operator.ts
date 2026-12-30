import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { encodeBase64url } from "../operator/base64url.ts";
import { Broker, type Caller } from "../operator/broker.ts";
import type { MethodKeys } from "../operator/caller-keys.ts";
import type { Clock } from "../operator/clock.ts";
import { SHARED_CODE } from "../operator/clone.ts";
import type { Launch } from "../operator/launch.ts";
import { Log, type LogEntry, type LogFiles } from "../operator/log.ts";
import type { Operation } from "../operator/operations.ts";
import { ensureDirectory, type Place, placeIn } from "../operator/place.ts";
import { computeProof } from "../operator/proof.ts";
import { type ReadRequest, readRequest } from "../operator/request-reader.ts";
import type { Network } from "../operator/service-http.ts";
import {
  createVault,
  newVaultId,
  type VaultContents,
  type VaultOptions,
} from "../operator/vault.ts";
import type { Method } from "../operator/vault-file.ts";
import { VAULT_OPERATIONS } from "../operator/vault-operations.ts";
import { PLANTED, testOperations, World } from "./operator-operations.ts";
import { TestKeys } from "./vaults.ts";

/** The broker for tests: in this process with a clock of the test's, or in one of its own. */

export const CONTENTS: VaultContents = {
  credentials: { planted: PLANTED },
  settings: { "github.account": "octocat" },
};

/** A place in a short temporary directory, since the path of a socket has a limit. */
export function shortPlace(t: TestContext): Place {
  // `realpath`, since the permission model compares paths, and `/tmp` is a link on a Mac.
  const parent = mkdtempSync(join(realpathSync(shortest()), "cm-"));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  return placeIn(join(parent, "Codeman"));
}

function shortest(): string {
  return tmpdir().length <= 50 ? tmpdir() : "/tmp";
}

/** What starts `operator-process.ts` for a place. No code of `src/operator/` can make one. */
export function testLaunch(place: Place, tied = false): Launch {
  const here = fileURLToPath(new URL(".", import.meta.url));
  return {
    place,
    entry: join(here, "operator-process.ts"),
    code: [here, fileURLToPath(new URL("../operator/", import.meta.url)), ...SHARED_CODE],
    args: [place.directory, ...(tied ? ["tied"] : [])],
    tied,
  };
}

export class ManualClock implements Clock {
  #monotonic = 1_000_000;
  #wall = Date.UTC(2027, 0, 4, 12);

  monotonic(): number {
    return this.#monotonic;
  }

  wall(): number {
    return this.#wall;
  }

  pass(ms: number): void {
    this.#monotonic += ms;
    this.#wall += ms;
  }

  /** As while the computer sleeps, on the systems where one of the clocks stops. */
  passOnly(which: "monotonic" | "wall", ms: number): void {
    if (which === "monotonic") this.#monotonic += ms;
    else this.#wall += ms;
  }
}

export interface Message {
  v: number;
  id: string | null;
  result?: Record<string, unknown>;
  request?: string;
  error?: { code: string; message: string };
}

/** A connection without a socket. */
export class TestCaller implements Caller {
  readonly #broker: Broker;
  readonly answers: Message[] = [];
  readonly #waiting = new Map<string, (message: Message) => void>();
  closed = false;
  #last = 0;

  constructor(broker: Broker) {
    this.#broker = broker;
    broker.connected(this);
  }

  send(line: string): void {
    const message = JSON.parse(line) as Message;
    this.answers.push(message);
    this.#waiting.get(String(message.id))?.(message);
  }

  close(): void {
    this.closed = true;
  }

  leave(): void {
    this.#broker.disconnected(this);
  }

  /** Sends the text of a line, as it is. */
  write(line: string | Buffer): void {
    this.#broker.receive(this, Buffer.from(line as string));
  }

  /** Sends a message with these fields, and gives its answer. */
  message(fields: Record<string, unknown>): Promise<Message> {
    this.#last += 1;
    const id = `m${this.#last}`;
    return new Promise((resolve) => {
      this.#waiting.set(id, resolve);
      this.write(JSON.stringify({ v: 1, id, ...fields }));
    });
  }

  ask(op: string, args: Record<string, unknown> = {}): Promise<Message> {
    return this.message({ op, args });
  }

  /** Asks for an operation that needs a proof, and gives its request. */
  async request(op: string, args: Record<string, unknown> = {}): Promise<Asked> {
    const { request, error } = await this.ask(op, args);
    if (!request) throw new Error(`${op} gave no request: ${error?.code} ${error?.message}`);
    const bytes = Buffer.from(request, "base64url");
    return { bytes, read: readRequest(bytes) };
  }

  confirm(asked: Asked, method: Method, keys: MethodKeys, more = {}): Promise<Message> {
    const proof = encodeBase64url(computeProof(keys.proofKey, asked.bytes));
    return this.message({ confirm: asked.read.number, method, proof, ...more });
  }

  async unlock(method: Method, keys: MethodKeys): Promise<Message> {
    const key = encodeBase64url(keys.wrapKey);
    return this.confirm(await this.request("vault.unlock"), method, keys, { key });
  }

  /** An operation with its proof, by the password. */
  async run(op: string, args: Record<string, unknown>, keys: MethodKeys): Promise<Message> {
    return this.confirm(await this.request(op, args), "password", keys);
  }
}

export interface Asked {
  readonly bytes: Buffer;
  readonly read: ReadRequest;
}

export interface TestBrokerOptions {
  operations?: readonly Operation[];
  options?: VaultOptions;
  logFiles?: LogFiles;
  /** False leaves the place without a vault. */
  vault?: boolean;
  contents?: VaultContents;
  /** Where the broker finds the services, in place of the real ones. */
  network?: Network;
}

/** A broker with a vault that has both methods and a planted credential. */
export class TestBroker {
  readonly clock = new ManualClock();
  readonly world = new World();
  readonly password = new TestKeys();
  readonly touchId = new TestKeys();
  readonly place: Place;
  readonly log: Log;
  readonly broker: Broker;
  readonly ended: Promise<void>;
  hasEnded = false;
  changed: () => void = () => {};
  ownsSocket = true;

  constructor(place: Place, setup: TestBrokerOptions = {}) {
    this.place = place;
    if (setup.vault ?? true) {
      const vault = createVault(place, newVaultId(), this.password.password());
      vault.addTouchId(this.touchId.given());
      vault.replaceContents(setup.contents ?? CONTENTS);
    }
    ensureDirectory(place.directory);
    this.log = new Log(place, this.clock, setup.logFiles);
    let end = () => {};
    this.ended = new Promise((resolve) => {
      end = resolve;
    });
    this.broker = new Broker({
      place,
      operations: setup.operations ?? [...VAULT_OPERATIONS, ...testOperations(this.world)],
      clock: this.clock,
      log: this.log,
      ownsSocket: () => this.ownsSocket,
      changed: () => this.changed(),
      end: () => {
        this.hasEnded = true;
        end();
      },
      ...(setup.options ? { options: setup.options } : {}),
      ...(setup.network ? { network: setup.network } : {}),
    });
  }

  caller(): TestCaller {
    return new TestCaller(this.broker);
  }

  /** A caller for which the vault was just unlocked, with the password. */
  async unlocked(): Promise<TestCaller> {
    const caller = this.caller();
    const { error } = await caller.unlock("password", this.password.given());
    if (error) throw new Error(`The vault did not open: ${error.message}`);
    return caller;
  }

  /** Lets time pass as it does while the computer is awake: with a tick each second. */
  pass(ms: number): void {
    for (let left = ms; left > 0; left -= 1000) {
      this.clock.pass(Math.min(left, 1000));
      this.broker.tick();
    }
  }

  /** The lines of the log, the first one first. */
  lines(): LogEntry[] {
    return this.log.recent().reverse();
  }
}

/** The arguments that give a new password's keys, or a new Touch ID key's. */
export function keyArguments(keys: TestKeys): Record<string, string> {
  return {
    "wrap-key": encodeBase64url(keys.wrapKey()),
    "proof-key": encodeBase64url(keys.proofBytes()),
  };
}

export function passwordArguments(keys: TestKeys): Record<string, string | number> {
  const { memory, passes, lanes, salt } = keys.kdf;
  return {
    "kdf-memory": memory,
    "kdf-passes": passes,
    "kdf-lanes": lanes,
    "kdf-salt": salt,
    ...keyArguments(keys),
  };
}
