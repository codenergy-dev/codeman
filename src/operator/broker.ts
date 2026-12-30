import { Attempts } from "./attempts.ts";
import { encodeBase64url } from "./base64url.ts";
import type { Clock } from "./clock.ts";
import { mustLock, ServiceError, systemCode, VaultError } from "./errors.ts";
import { takeFields, type Value } from "./forms.ts";
import type { Log, LogEntry, Outcome } from "./log.ts";
import {
  type AnswerBody,
  answerLine,
  type BadMessage,
  type ConfirmationMessage,
  MAX_ANSWER_BYTES,
  type OperationMessage,
  readMessage,
} from "./messages.ts";
import {
  type Arguments,
  type Context,
  findOperation,
  needOf,
  type Operation,
  type Registry,
  readArguments,
  registry,
  secretArguments,
  targetOf,
} from "./operations.ts";
import type { Place } from "./place.ts";
import { verifyProof } from "./proof.ts";
import { Protection, withFieldLimits } from "./protection.ts";
import { Refusal, refusalFrom } from "./refusal.ts";
import { MAX_REQUEST_BYTES, newRequestNumber, REQUEST_LIFE_MS, requestBytes } from "./request.ts";
import { type Secret, SecretIndex } from "./secrets.ts";
import type { Network } from "./service-http.ts";
import { Services } from "./services.ts";
import { type OpenVault, openVault, readVaultHeader, type VaultOptions } from "./vault.ts";

/**
 * The broker's decisions: what runs, after which proof, and when the vault locks. It knows no
 * socket and no timer. `socket.ts` gives it lines and `run.ts` calls `tick` each second, so tests
 * need neither. See docs/operator/broker.md and docs/operator/security.md#proofs.
 */

/** Only an accepted proof counts as use. */
export const LOCK_AFTER_MS = 15 * 60_000;
export const BEAT_MS = 5_000;
/** A longer time between two beats means that the computer slept. */
export const SLEEP_MS = 30_000;
/** How long a lock waits for a write or a renewal under way. */
export const GRACE_MS = 10_000;
export const MAX_PENDING = 16;
/** The same safe read of a service, asked again within this time, gets the earlier answer. */
export const REUSE_MS = 30_000;

export type LockReason =
  | "idle"
  | "sleep"
  | "asked"
  | "reset"
  | "socket"
  | "file"
  | "signal"
  /** The Mac app ended, or its child process did. */
  | "app"
  /** Locked, and with no connection for a minute. */
  | "unused";

/** A connection, as the broker sees it. It never knows which program is at the other end. */
export interface Caller {
  send(line: string): void;
  /** Closes the connection once what was sent is out. */
  close(): void;
}

export interface BrokerSetup {
  readonly place: Place;
  readonly operations: readonly Operation[];
  readonly clock: Clock;
  readonly log: Log;
  readonly options?: VaultOptions;
  /** Only tests give one: `run.ts`, which starts every broker process, has no way to. */
  readonly network?: Network;
  /** Whether the socket's path still leads to this broker. */
  readonly ownsSocket: () => boolean;
  /** Called once, when nothing is left to answer: closes the socket and ends the process. */
  readonly end: () => void;
  /** Called when `status` may have another answer: after an accepted proof, or a write. */
  readonly changed?: () => void;
}

/** A request that waits for its proof, with what will run if one comes. */
interface Waiting {
  readonly number: string;
  readonly operation: Operation;
  readonly args: Arguments;
  readonly facts: readonly string[];
  readonly bytes: Buffer;
  readonly vault: string;
  /** By the monotonic clock. */
  readonly since: number;
}

interface CallerState {
  pending: number;
  waiting: Waiting | undefined;
  /** While the facts of a request are read, it takes the place of the request. */
  writing: boolean;
}

const lockedError = () => new Refusal("locked", "The vault is locked.");
const goneError = () =>
  new Refusal("expired", "That request is gone: it was answered, dropped, or is too old.");

/** A message being handled, which a lock can stop. */
class Task {
  /** The secret arguments of its operation, which no answer to it may hold. */
  secrets: readonly Secret[] = [];
  readonly #controller = new AbortController();
  readonly #stopped: Promise<never>;
  #stop: () => void = () => {};
  #finishing = 0;

  constructor() {
    this.#stopped = new Promise((_, reject) => {
      this.#stop = () => reject(lockedError());
    });
    // It may be stopped when nothing waits for it.
    this.#stopped.catch(() => {});
  }

  get signal(): AbortSignal {
    return this.#controller.signal;
  }

  /** The value of some work, or a refusal as soon as the task is stopped. */
  race<T>(work: () => T | Promise<T>): Promise<T> {
    const started = Promise.resolve().then(() => {
      if (this.signal.aborted) throw lockedError();
      return work();
    });
    return Promise.race([started, this.#stopped]);
  }

  async finish<T>(work: () => Promise<T>): Promise<T> {
    if (this.signal.aborted) throw lockedError();
    this.#finishing += 1;
    try {
      return await work();
    } finally {
      this.#finishing -= 1;
      // What the work leads to, such as the answer that it was done, still comes out.
      if (this.signal.aborted && this.#finishing === 0) setImmediate(this.#stop);
    }
  }

  /** Stops at once, or after the work that must finish. */
  cancel(): void {
    this.#controller.abort();
    if (this.#finishing === 0) this.#stop();
  }

  cut(): void {
    this.#stop();
  }
}

export class Broker {
  readonly #setup: BrokerSetup;
  readonly #operations: Registry;
  readonly #services: Services;
  /** The answers of safe reads of services, the ones on their way included. */
  readonly #recent = new Map<
    string,
    { readonly since: number; readonly value: Promise<unknown> }
  >();
  readonly #attempts: Attempts;
  readonly #callers = new Map<Caller, CallerState>();
  readonly #tasks = new Set<Task>();
  /** Every value of the vault and of the services since the unlock, to look for them. */
  readonly #known = new SecretIndex();
  #vault: OpenVault | undefined;
  #lastProof = 0;
  #lastBeat: { monotonic: number; wall: number };
  /** Changes with whatever makes the waiting requests worthless. */
  #epoch = 0;
  #closing: Promise<void> | undefined;
  #settled: () => void = () => {};
  #graceEnds = 0;
  #ended = false;

  /** Throws when an operation is not declared as it must be. */
  constructor(setup: BrokerSetup) {
    this.#setup = setup;
    this.#operations = registry(setup.operations);
    this.#attempts = new Attempts(setup.clock);
    this.#services = new Services(setup.clock, () => this.#vault?.contents, setup.network);
    this.#lastBeat = this.#clocks();
  }

  get unlocked(): boolean {
    return this.#vault !== undefined;
  }

  connected(caller: Caller): void {
    this.#callers.set(caller, { pending: 0, waiting: undefined, writing: false });
  }

  /** Whether nothing of a connection is pending: no message, and no request for a proof. */
  isIdle(caller: Caller): boolean {
    const state = this.#callers.get(caller);
    return !state || (state.pending === 0 && !state.waiting);
  }

  /** The requests of a connection end with it. What already runs goes on. */
  disconnected(caller: Caller): void {
    const state = this.#callers.get(caller);
    this.#callers.delete(caller);
    if (state) this.#drop(state, "cancelled", "closed");
  }

  /** Handles a line from a connection, and erases it: it may hold a key. */
  receive(caller: Caller, line: Buffer): void {
    const message = readMessage(line);
    line.fill(0);
    this.#lockIfDue();
    const state = this.#callers.get(caller);
    if (!state) return;
    if (this.#closing) {
      this.#send(caller, message.id, { error: asBody(lockedError()) });
      return;
    }
    if (message.kind === "bad") {
      this.refuseLine(caller, message);
      return;
    }
    if (state.pending >= MAX_PENDING) {
      const refusal = new Refusal("busy", `A connection has at most ${MAX_PENDING} messages.`);
      this.#logRefused(message, refusal);
      this.#send(caller, message.id, { error: asBody(refusal) });
      return;
    }
    void this.#handle(caller, state, message);
  }

  /** Answers a line that is not a message, and closes the connection when nothing can follow it. */
  refuseLine(caller: Caller, { id, why, fatal }: Omit<BadMessage, "kind">): void {
    const refusal = new Refusal("bad-message", why);
    this.#record({ event: "operation", outcome: "refused", code: refusal.code }, undefined, true);
    this.#send(caller, id, { error: asBody(refusal) });
    if (fatal) caller.close();
  }

  /** Each second: locks when it is time to, and drops what is too old. */
  tick(): void {
    // Also while it locks: what must finish still has its limits of time.
    this.#services.timers.tick();
    this.#lockIfDue();
    if (this.#closing) {
      if (this.#now() >= this.#graceEnds) for (const task of this.#tasks) task.cut();
      return;
    }
    if (this.#now() - this.#lastBeat.monotonic >= BEAT_MS) this.#lastBeat = this.#clocks();
    for (const state of this.#callers.values()) {
      if (state.waiting && this.#isOld(state.waiting)) this.#drop(state, "expired", "expired");
    }
    this.#setup.log.flushRepeats();
  }

  /** Locks the vault, which ends the process, even when it was locked already. */
  lock(reason: LockReason): void {
    void this.#shutDown(reason).then(() => this.#end());
  }

  #now(): number {
    return this.#setup.clock.monotonic();
  }

  #clocks() {
    return { monotonic: this.#setup.clock.monotonic(), wall: this.#setup.clock.wall() };
  }

  /**
   * Looks for every reason to lock that comes from outside. It runs before each message, each
   * answer and each tick, since after a sleep any of them may be the first to come.
   */
  #lockIfDue(): void {
    if (this.#closing) return;
    const { monotonic, wall } = this.#clocks();
    if (monotonic - this.#lastBeat.monotonic > SLEEP_MS || wall - this.#lastBeat.wall > SLEEP_MS) {
      this.lock("sleep");
    } else if (this.#vault && monotonic - this.#lastProof >= LOCK_AFTER_MS) {
      this.lock("idle");
    } else if (!this.#setup.ownsSocket()) {
      this.lock("socket");
    }
  }

  #isOld(waiting: Waiting): boolean {
    return this.#now() - waiting.since > REQUEST_LIFE_MS;
  }

  async #handle(
    caller: Caller,
    state: CallerState,
    message: OperationMessage | ConfirmationMessage,
  ): Promise<void> {
    const task = new Task();
    this.#tasks.add(task);
    state.pending += 1;
    let body: AnswerBody;
    let lock: LockReason | undefined;
    try {
      const done = await (message.kind === "operation"
        ? this.#operation(caller, state, message, task)
        : this.#confirmation(state, message, task));
      ({ body, lock } = done);
    } catch (error) {
      body = { error: asBody(refusalFrom(error)) };
      if (mustLock(error)) lock = "file";
    } finally {
      if (message.kind === "confirmation") message.key?.fill(0);
    }
    if (lock) {
      // The lock waits for the other tasks, not for the one that asked for it.
      this.#leave(task);
      await this.#shutDown(lock);
    }
    this.#send(caller, message.id, body, task);
    state.pending -= 1;
    this.#leave(task);
    if (lock) this.#end();
  }

  #leave(task: Task): void {
    this.#tasks.delete(task);
    if (this.#tasks.size === 0) this.#settled();
  }

  async #operation(
    caller: Caller,
    state: CallerState,
    message: OperationMessage,
    task: Task,
  ): Promise<Done> {
    let operation: Operation;
    let args: Arguments;
    try {
      operation = findOperation(this.#operations, message.op, message.args);
      this.#checkLog(operation);
      args = readArguments(operation, message.args);
      task.secrets = secretArguments(operation, args);
      const need = needOf(operation);
      if (need !== "nothing" && need !== "unlock" && !this.#vault) throw lockedError();
      if (need !== "nothing" && need !== "unlocked" && (state.waiting || state.writing)) {
        if (state.waiting && this.#isOld(state.waiting)) this.#drop(state, "expired", "expired");
        else throw new Refusal("busy", "This connection has a request that waits for a proof.");
      }
      if (need === "nothing" || need === "unlocked") {
        return await this.#run(operation, args, task);
      }
    } catch (error) {
      if (!(error instanceof Logged)) this.#logRefused(message, refusalFrom(error));
      throw error instanceof Logged ? error.cause : error;
    }
    state.writing = true;
    try {
      const request = await this.#request(operation, args, task);
      // The caller may have left while the facts were read.
      if (!this.#callers.has(caller)) throw goneError();
      state.waiting = request;
      return { body: { request: encodeBase64url(request.bytes) } };
    } catch (error) {
      this.#logRefused(message, refusalFrom(error), targetOf(operation, args, false));
      throw error;
    } finally {
      state.writing = false;
    }
  }

  /** Writes a request, once: from here on, these bytes and these arguments are what counts. */
  async #request(operation: Operation, args: Arguments, task: Task): Promise<Waiting> {
    const epoch = this.#epoch;
    const vault = this.#vaultId(operation);
    const facts = await this.#facts(operation, args, task);
    if (epoch !== this.#epoch) throw changedError();
    const number = newRequestNumber();
    const expires = new Date(this.#setup.clock.wall() + REQUEST_LIFE_MS);
    const bytes = requestBytes({ vault, number, operation, expires, args, facts });
    if (bytes.length > MAX_REQUEST_BYTES) {
      throw new Refusal("failed", "The request for a proof would be larger than 16 KiB.");
    }
    // The person must read exactly what the proof covers, so this is refused and never cleaned.
    if (this.#protection(task).stillHolds(bytes.toString("utf8"))) throw leakError();
    return { number, operation, args, facts, bytes, vault, since: this.#now() };
  }

  /** The vault a request is for. Only an unlock is asked while it is closed. */
  #vaultId(operation: Operation): string {
    if (needOf(operation) !== "unlock") return this.#openVault().id;
    const header = readVaultHeader(this.#setup.place, this.#setup.options);
    if (!header) throw new VaultError("missing", "There is no vault yet.");
    return header.vault;
  }

  async #facts(operation: Operation, args: Arguments, task: Task): Promise<string[]> {
    const context = this.#context(task, {});
    const values: string[] = [];
    for (const { read } of operation.facts) {
      const value = await task.race(() => read(context, args));
      if (typeof value !== "string" || !value.isWellFormed()) {
        throw new TypeError("A fact is not text.");
      }
      values.push(value);
    }
    // The computer may have slept while they were read.
    this.#lockIfDue();
    if (task.signal.aborted) throw lockedError();
    return values;
  }

  async #confirmation(state: CallerState, message: ConfirmationMessage, task: Task): Promise<Done> {
    const { waiting } = state;
    if (!waiting || waiting.number !== message.confirm) {
      this.#logRefused(message, goneError());
      throw goneError();
    }
    // Spent, whatever comes next: a second answer finds nothing.
    state.waiting = undefined;
    const { operation, args } = waiting;
    task.secrets = secretArguments(operation, args);
    const { method } = message;
    const target = targetOf(operation, args, false);
    const about = { operation: operation.name, class: operation.class, target, method };
    let olderCopy = false;
    const proofBefore = this.#lastProof;
    try {
      if (this.#isOld(waiting)) throw goneError();
      const { secondsLeft } = this.#attempts;
      if (secondsLeft > 0) {
        throw new Refusal(
          "slow-down",
          `Too many wrong proofs in a row. Try again in ${secondsLeft} s.`,
        );
      }
      this.#checkLog(operation);
      const unlock = needOf(operation) === "unlock";
      if (unlock !== (message.key !== undefined)) {
        throw new Refusal("bad-message", "Only an unlock comes with the key of the vault's file.");
      }
      const opened = unlock ? this.#unlock(waiting, message) : this.#openVault();
      if (!unlock) this.#checkProof(waiting, message);
      this.#attempts.accepted();
      if (this.#vault) this.#lastProof = this.#now();
      if (!unlock) await this.#checkFacts(waiting, task);
      const whole = targetOf(operation, args, true);
      if (!this.#record({ event: "operation", ...about, target: whole }, task)) throw logError();
      if (!this.#vault) {
        olderCopy = opened.generation < (this.#setup.log.lastGeneration() ?? 0);
        this.#vault = opened;
        this.#lastProof = this.#now();
      }
    } catch (error) {
      const refusal = refusalFrom(error);
      const wrong = refusal.code === "not-confirmed";
      if (wrong) this.#attempts.wrong();
      this.#record(
        {
          event: wrong ? "wrong-proof" : "operation",
          ...about,
          outcome: outcomeOf(refusal),
          code: codeOf(error),
        },
        task,
        // Wrong proofs are slowed down, so each keeps its line. What is refused meanwhile is not.
        refusal.code === "slow-down",
      );
      // The proof was right, and something else stopped it: the vault locks later all the same.
      if (this.#lastProof !== proofBefore) this.#setup.changed?.();
      throw error;
    }
    try {
      return await this.#run(operation, args, task, method, olderCopy);
    } catch (error) {
      throw error instanceof Logged ? error.cause : error;
    }
  }

  /** Checks a proof with the key inside the open vault. A wrong one is not told from another. */
  #checkProof({ operation, bytes }: Waiting, { method, proof }: ConfirmationMessage): void {
    const allowed = method === "password" || needOf(operation) !== "password-proof";
    const key = this.#openVault().proofKey(method);
    if (!key || !verifyProof(key, bytes, proof) || !allowed) {
      throw notConfirmedError(
        allowed ? undefined : "This operation needs the vault's password. Touch ID is not enough.",
      );
    }
  }

  /**
   * Opens the vault with the key that came with the proof, then checks the proof with the key
   * inside. When the vault is open already, that one stays.
   */
  #unlock({ bytes, vault }: Waiting, { method, proof, key }: ConfirmationMessage): OpenVault {
    const { place, options } = this.#setup;
    let opened: OpenVault;
    try {
      opened = openVault(place, method, key as Buffer, options);
    } catch (error) {
      if (
        error instanceof VaultError &&
        (error.code === "wrong-key" || error.code === "no-entry")
      ) {
        throw notConfirmedError(error.message);
      }
      throw error;
    }
    const proofKey = opened.proofKey(method);
    if (!proofKey || !verifyProof(proofKey, bytes, proof)) throw notConfirmedError();
    if (opened.id !== vault) throw changedError();
    if (!this.#vault) return opened;
    const { id, generation } = this.#vault;
    if (opened.id !== id || opened.generation !== generation) {
      throw new VaultError("replaced", "The vault's file changed on the disk while it was open.");
    }
    return this.#vault;
  }

  /** Reads the facts again. What the person agreed to must still be true. */
  async #checkFacts({ operation, args, facts }: Waiting, task: Task): Promise<void> {
    const epoch = this.#epoch;
    const again = await this.#facts(operation, args, task);
    if (epoch !== this.#epoch || again.some((value, index) => value !== facts[index])) {
      throw changedError();
    }
  }

  /** Runs an operation that has what it needs, and logs how it ended. */
  async #run(
    operation: Operation,
    args: Arguments,
    task: Task,
    method?: string,
    olderCopy = false,
  ): Promise<Done> {
    const started = this.#now();
    // Without a proof, any program could make lines that differ, and push the rest out.
    const target = targetOf(operation, args, method !== undefined);
    const before = this.#vault?.generation;
    const extra: Extra = { olderCopy, written: undefined };
    let answer: AnswerBody | undefined;
    let failure: unknown;
    try {
      const value = await task.race(() =>
        operation.class === "safe-read" && operation.target
          ? this.#reused(operation, args, task, extra)
          : operation.run(this.#context(task, extra, operation, target), args),
      );
      // The computer may have slept while it ran.
      this.#lockIfDue();
      if (task.signal.aborted && isRead(operation)) throw lockedError();
      answer = this.#answer(operation, value, task);
    } catch (error) {
      failure = stoppedBy(task, error);
    }
    const after = this.#vault?.generation;
    // A password or a credential may have changed, so what the person read may not hold anymore.
    const wrote = extra.written ?? (after === before ? undefined : after);
    if (wrote !== undefined && !isRead(operation)) this.#dropAll("changed");
    const refusal = answer ? undefined : refusalFrom(failure);
    const unlocked = needOf(operation) === "unlock" && answer !== undefined;
    const logged = this.#record(
      {
        event: unlocked ? "unlock" : "operation",
        operation: operation.name,
        class: operation.class,
        target,
        method,
        outcome: refusal ? outcomeOf(refusal, task.signal.aborted) : "done",
        code: refusal && codeOf(failure),
        duration: Math.max(0, Math.round(this.#now() - started)),
        generation: unlocked ? after : wrote,
      },
      task,
      wrote === undefined && (operation.class === "safe-read" || (!answer && !method)),
    );
    if (method !== undefined || wrote !== undefined) this.#setup.changed?.();
    if (!answer) throw new Logged(failure);
    // Nothing happened yet for a read, so it can still be refused.
    if (!logged && isRead(operation) && !worksWithoutLog(operation)) {
      throw new Logged(logError());
    }
    return { body: answer, lock: operation.thenLock };
  }

  /**
   * The earlier value of the same safe read, or a new one, which calls at the same time share. A
   * failure is not kept, and neither is what was read before the vault or a sign-in changed.
   */
  async #reused(operation: Operation, args: Arguments, task: Task, extra: Extra): Promise<unknown> {
    const now = this.#now();
    for (const [key, { since }] of this.#recent) {
      if (now - since >= REUSE_MS) this.#recent.delete(key);
    }
    const values = Object.keys(operation.arguments).map((name) => args.get(name));
    const { generation } = this.#openVault();
    const key = JSON.stringify([operation.name, generation, this.#services.version, values]);
    const earlier = this.#recent.get(key);
    if (earlier) return earlier.value;
    const value = Promise.resolve(operation.run(this.#context(task, extra), args));
    this.#recent.set(key, { since: now, value });
    value.catch(() => this.#recent.delete(key));
    return value;
  }

  /**
   * Goes on with some work of an operation that already answered. It is a task like the others, so
   * a lock stops it, or waits for what it must finish.
   */
  #background(operation: Operation, target: string | undefined, work: Work): void {
    if (this.#closing) return;
    const task = new Task();
    this.#tasks.add(task);
    void this.#goOn(operation, target, work, task);
  }

  async #goOn(
    operation: Operation,
    target: string | undefined,
    work: Work,
    task: Task,
  ): Promise<void> {
    const started = this.#now();
    const extra: Extra = { olderCopy: false, written: undefined };
    let failure: unknown;
    try {
      await task.race(() => work(this.#context(task, extra, operation, target)));
    } catch (error) {
      failure = stoppedBy(task, error);
    }
    if (extra.written !== undefined) this.#dropAll("changed");
    const refusal = failure === undefined ? undefined : refusalFrom(failure);
    this.#record(
      {
        event: "operation",
        operation: operation.name,
        class: operation.class,
        target,
        outcome: refusal ? outcomeOf(refusal, task.signal.aborted) : "done",
        code: refusal && codeOf(failure),
        duration: Math.max(0, Math.round(this.#now() - started)),
        generation: extra.written,
      },
      task,
    );
    if (extra.written !== undefined) this.#setup.changed?.();
    this.#leave(task);
    if (mustLock(failure)) this.lock("file");
  }

  /**
   * The answer, through the four layers of docs/operator/results.md and the last look. An error in
   * any of them is the operation's own, so nothing of the answer goes out.
   */
  #answer(operation: Operation, value: unknown, task: Task): AnswerBody {
    const declared = takeFields(operation.returns, value);
    if (!declared) throw new TypeError("An operation returned something that it does not declare.");
    const protection = this.#protection(task);
    const result = withFieldLimits(operation.returns, protection.value(declared));
    const text = JSON.stringify(result);
    // Leaves room for the message around it.
    if (Buffer.byteLength(text) > MAX_ANSWER_BYTES - 1024) {
      throw new Refusal("failed", "The answer would be larger than 1 MiB.");
    }
    if (protection.stillHolds(text)) throw leakError();
    return { result };
  }

  /**
   * What looks for the values that must not leave: the vault's credentials, those that a service
   * gave since the unlock, and the secret arguments of a call.
   */
  #protection(task?: Task): Protection {
    const credentials = Object.entries(this.#vault?.contents.credentials ?? {});
    const held = credentials.map(([name, value]) => ({ name, value }));
    for (const secret of [...held, ...this.#services.passing]) this.#known.add(secret);
    return new Protection(this.#known, held, task?.secrets);
  }

  #context(
    task: Task,
    extra: Partial<Extra>,
    operation?: Operation,
    target?: string | undefined,
  ): Context {
    const { place, options = {}, clock, log } = this.#setup;
    const open = () => this.#openVault();
    return {
      place,
      options,
      get vault() {
        return open();
      },
      unlocked: this.unlocked,
      locksAt:
        this.#vault && new Date(clock.wall() + this.#lastProof + LOCK_AFTER_MS - this.#now()),
      wait: this.#attempts.secondsLeft,
      signal: task.signal,
      now: () => new Date(clock.wall()),
      recentLog: () => log.recent(),
      olderCopy: extra.olderCopy ?? false,
      services: this.#services,
      background: (work) => {
        if (!operation) throw new TypeError("Only an operation that runs leaves work behind.");
        this.#background(operation, target, work);
      },
      finish: (work) => task.finish(work),
      wrote: (generation) => {
        extra.written = generation;
      },
    };
  }

  #openVault(): OpenVault {
    if (!this.#vault) throw lockedError();
    return this.#vault;
  }

  /** Without a log, nothing runs but what shows the state and what takes access away. */
  #checkLog(operation: Operation): void {
    if (!worksWithoutLog(operation) && !this.#setup.log.writable()) throw logError();
  }

  #dropAll(code: string): void {
    this.#epoch += 1;
    for (const state of this.#callers.values()) this.#drop(state, "cancelled", code);
  }

  #drop(state: CallerState, outcome: Outcome, code: string): void {
    const { waiting } = state;
    if (!waiting) return;
    state.waiting = undefined;
    const { operation, args } = waiting;
    const { name, class: ofClass } = operation;
    const target = targetOf(operation, args, false);
    this.#record(
      { event: "operation", operation: name, class: ofClass, target, outcome, code },
      undefined,
      true,
    );
  }

  #logRefused(
    message: OperationMessage | ConfirmationMessage,
    refusal: Refusal,
    target?: string,
  ): void {
    const operation =
      message.kind === "operation" ? this.#operations.get(message.op)?.[0] : undefined;
    this.#record(
      {
        event: "operation",
        operation: operation?.name ?? "unknown",
        class: operation?.class,
        target,
        outcome: outcomeOf(refusal),
        code: refusal.code,
      },
      undefined,
      true,
    );
  }

  /** Writes a line of the log, through layers 3 and 4. False when it is not written. */
  #record(entry: Omit<LogEntry, "time">, task?: Task, repeats = false): boolean {
    const { log } = this.#setup;
    const safe = this.#safeEntry(entry, task);
    return repeats ? log.writeRepeated(safe) : log.write(safe);
  }

  #safeEntry(entry: Omit<LogEntry, "time">, task?: Task): Omit<LogEntry, "time"> {
    try {
      const protection = this.#protection(task);
      const given = Object.entries(entry).filter(([, value]) => value !== undefined);
      const safe = protection.value(Object.fromEntries(given) as Value);
      if (!protection.stillHolds(JSON.stringify(safe))) return safe as unknown as typeof entry;
    } catch {
      // As below: the line says that there was one, and nothing else.
    }
    return { event: entry.event, outcome: "failed", code: "leak" };
  }

  /** The last step of every answer. Whatever happened before, this one holds no credential. */
  #send(caller: Caller, id: string | null, body: AnswerBody, task?: Task): void {
    let line: string;
    try {
      line = this.#safeLine(id, body, task);
    } catch {
      // Not even the caller's own `id` was looked at.
      line = answerLine(null, { error: asBody(unprotectedError()) });
    }
    caller.send(line);
  }

  #safeLine(id: string | null, body: AnswerBody, task?: Task): string {
    const protection = this.#protection(task);
    const own = id !== null && protection.stillHolds(id) ? null : id;
    const leak = answerLine(own, { error: asBody(leakError()) });
    if ("request" in body) {
      // Its bytes are what is searched. Their base64url may hold a piece of a signed token by
      // coincidence, since both encode the same public names.
      const line = answerLine(own, body);
      const bytes = Buffer.from(body.request, "base64url").toString("utf8");
      return protection.stillHolds(bytes) || protection.holdsWhole(line) ? leak : line;
    }
    const safe =
      "error" in body ? { error: protection.value(body.error) as typeof body.error } : body;
    const line = answerLine(own, safe);
    return protection.stillHolds(line) ? leak : line;
  }

  #shutDown(reason: LockReason): Promise<void> {
    this.#closing ??= this.#close(reason);
    return this.#closing;
  }

  /** Refuses what is new, stops what runs, and waits for what must finish. */
  async #close(reason: LockReason): Promise<void> {
    this.#dropAll("locked");
    if (this.#vault) {
      this.#record({ event: "lock", code: reason, generation: this.#vault.generation });
    }
    this.#graceEnds = this.#now() + GRACE_MS;
    const settled = new Promise<void>((resolve) => {
      this.#settled = resolve;
    });
    for (const task of this.#tasks) task.cancel();
    if (this.#tasks.size > 0) await settled;
    this.#setup.log.flushRepeats(true);
    this.#setup.log.write({ event: "end", code: reason });
  }

  #end(): void {
    if (this.#ended) return;
    this.#ended = true;
    // After this turn, in which other answers may still be on their way.
    setImmediate(() => {
      this.#vault = undefined;
      this.#setup.end();
    });
  }
}

/** What a message leads to: its answer, and a lock when the operation asks for one. */
interface Done {
  readonly body: AnswerBody;
  readonly lock?: LockReason | undefined;
}

interface Extra {
  olderCopy: boolean;
  written: number | undefined;
}

type Work = (context: Context) => Promise<void>;

/** Wraps an error whose line is in the log already. */
class Logged extends Error {
  constructor(cause: unknown) {
    super("Logged", { cause });
  }
}

const changedError = () =>
  new Refusal("changed", "Something changed since the request was made. Look at it again.");
const leakError = () => new Refusal("failed", "The answer held a credential, so it was not sent.");
const unprotectedError = () =>
  new Refusal("failed", "The answer could not be checked for credentials, so it was not sent.");
const logError = () =>
  new Refusal("failed", "The log cannot be written, so only status and vault.lock work.");
const notConfirmedError = (message = "The proof is wrong.") =>
  new Refusal("not-confirmed", message);

/** A call that a lock cut fails as the lock says, whichever of the two comes first. */
function stoppedBy(task: Task, error: unknown): unknown {
  const cut = error instanceof ServiceError && error.kind === "cancelled";
  return cut && task.signal.aborted ? lockedError() : error;
}

function isRead(operation: Operation): boolean {
  return operation.class === "safe-read" || operation.class === "sensitive-read";
}

function worksWithoutLog({ name }: Operation): boolean {
  return name === "status" || name === "vault.lock";
}

function asBody({ code, message }: Refusal): { code: Refusal["code"]; message: string } {
  return { code, message };
}

/** The error's own code for the log, such as `write-failed` or `ENOSPC`, never its message. */
function codeOf(error: unknown): string {
  const code = systemCode(error);
  return /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(code) ? code : "failed";
}

function outcomeOf({ code }: Refusal, cancelled = false): Outcome {
  if (cancelled && code === "locked") return "cancelled";
  if (code === "failed") return "failed";
  if (code === "expired") return "expired";
  if (code === "not-confirmed") return "not-confirmed";
  return "refused";
}
