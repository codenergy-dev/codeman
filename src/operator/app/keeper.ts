import type { ChildProcess } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { connectWithin } from "../connection.ts";
import { placeCode, VaultError } from "../errors.ts";
import { type Launch, reasonIn, startBroker } from "../launch.ts";
import { ensureDirectory, rootsOf } from "../place.ts";
import { Refusal } from "../refusal.ts";
import type { StateCode } from "./problems.ts";

/**
 * Keeps a broker running while the Mac app is open: when the vault locks, which ends the broker,
 * it starts another one, locked. See docs/operator/mac-app.md#the-life-of-the-broker.
 */

/** What the app's window shows of the vault. */
export interface VaultState {
  readonly state: "starting" | "missing" | "locked" | "unlocked" | "unusable" | "failed";
  /** Which vault it is, to compare with what the person confirms. */
  readonly vault?: string;
  /** When it locks if the person confirms nothing else. */
  readonly "locks-at"?: string;
  /** For a person, in English: why the vault cannot be used, or why no broker runs. */
  readonly problem?: string;
  /** The same reason, for the window to say in its language. */
  readonly code?: StateCode;
}

type Problem = Pick<VaultState, "problem" | "code">;
/** What the window gets of a broker's status. */
const SHOWN = ["state", "vault", "locks-at", "code", "problem"] as const;

/** How long a broker has to start and answer. */
const PATIENCE_MS = 5_000;
/** How long one has to end. It lets a write or the renewal of a sign-in finish, for 10 seconds. */
const END_MS = 12_000;
/** Before another try, when a broker could not run. The person may be fixing what it said. */
const RETRY_MS = 5_000;
/** A broker that ended sooner is not one that locked, so the next one waits as long. */
const TOO_SOON_MS = 1_000;

export class Keeper {
  readonly #launch: Launch;
  readonly #tell: (state: VaultState) => void;
  readonly #ending = new AbortController();
  #broker: ChildProcess | undefined;
  /** Settles when the broker that runs has ended. */
  #gone: Promise<unknown> = Promise.resolve();
  #told = "";

  constructor(launch: Launch, tell: (state: VaultState) => void) {
    this.#launch = launch;
    this.#tell = tell;
  }

  /** Runs one broker after another, until `end` is called. */
  async run(): Promise<void> {
    const { signal } = this.#ending;
    while (!signal.aborted) {
      this.#say({ state: "starting" });
      const since = Date.now();
      const problem = await this.#serve();
      if (signal.aborted) return;
      if (problem !== undefined) this.#say({ state: "failed", ...problem });
      const pause = problem !== undefined ? RETRY_MS : Date.now() - since < TOO_SOON_MS ? 1_000 : 0;
      if (pause > 0) await sleep(pause, undefined, { signal }).catch(() => {});
    }
  }

  /** Locks the vault. It is done once the broker, and what it had in memory, is gone. */
  async lock(): Promise<void> {
    const gone = this.#gone;
    const broker = this.#broker;
    try {
      const connection = await connectWithin(this.#launch.place, PATIENCE_MS);
      // One that does not answer cannot be asked, and its end locks the vault as well.
      if (!connection) broker?.kill("SIGKILL");
      await connection?.ask("vault.lock");
    } catch (error) {
      // It is locking already, for another reason.
      if (!(error instanceof Refusal && error.code === "locked")) throw error;
    }
    await this.#orKill(gone);
  }

  /** Ends the broker, and starts no other. The end of its pipe is what tells it. */
  async end(): Promise<void> {
    this.#ending.abort();
    this.#broker?.stdin?.end();
    await this.#orKill(this.#gone);
  }

  /** One broker, from its start to its end. Gives the reason when it could not run. */
  async #serve(): Promise<Problem | undefined> {
    try {
      // The broker may write only in directories that exist when it starts.
      for (const directory of rootsOf(this.#launch.place)) ensureDirectory(directory);
    } catch (error) {
      const problem =
        error instanceof VaultError ? error.message : "The app's directory cannot be used.";
      return { code: placeCode(error) ?? "not-started", problem };
    }
    const broker = startBroker(this.#launch);
    let errors = "";
    let ended = false;
    let answered = false;
    broker.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
      errors = (errors + chunk).slice(0, 10_000);
    });
    // It may end before it reads the end of its pipe.
    broker.stdin?.on("error", () => {});
    const gone = new Promise<number | null>((resolve) => {
      broker.on("error", () => resolve(1));
      broker.on("close", (code) => resolve(code));
    }).then((code) => {
      ended = true;
      return code;
    });
    this.#broker = broker;
    this.#gone = gone;
    const look = async () => {
      const connection = await connectWithin(this.#launch.place, PATIENCE_MS, () => ended);
      try {
        const answer = await connection?.ask("status");
        if (ended || !answer || !("result" in answer)) return;
        answered = true;
        const status = answer.result as VaultState;
        const known = SHOWN.filter((name) => status[name] !== undefined);
        this.#say(
          Object.fromEntries(known.map((name) => [name, status[name]])) as unknown as VaultState,
        );
      } catch {
        // It ended meanwhile, which `gone` tells.
      } finally {
        connection?.close();
      }
    };
    // The first line comes once it listens, so what answers is this broker and no other.
    broker.stdout?.on("data", () => void look());
    const code = await gone;
    this.#broker = undefined;
    if (answered || this.#ending.signal.aborted) return undefined;
    if (code === 0) {
      const problem = "Another copy of this app is open, or is still closing. Use only one.";
      return { code: "another-copy", problem };
    }
    const reason = reasonIn(errors);
    return { code: reason.code ?? "not-started", problem: reason.message };
  }

  /** A broker that does not end in its time is killed, which locks the vault as well. */
  async #orKill(gone: Promise<unknown>): Promise<void> {
    const broker = this.#broker;
    const timer = setTimeout(() => broker?.kill("SIGKILL"), END_MS);
    await gone;
    clearTimeout(timer);
  }

  #say(state: VaultState): void {
    const text = JSON.stringify(state);
    if (text === this.#told) return;
    this.#told = text;
    this.#tell(state);
  }
}
