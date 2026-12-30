import { setTimeout as sleep } from "node:timers/promises";
import type { BrokerConnection } from "../connection.ts";
import { diagnose, type Report, type Untrusted } from "../doctor/diagnosis.ts";
import { Refusal } from "../refusal.ts";
import { AppProblem } from "./problems.ts";

/**
 * A run of `doctor` for the app's window, on a connection of its own. It asks only for the safe
 * reads of `../doctor/diagnosis.ts`. See docs/operator/mac-app.md#a-check.
 */

/** A run of the most repositories has far less. */
export const MAX_REPORT_BYTES = 4 * 1024 * 1024;

export interface Checked {
  /** When the run ended. */
  readonly checked: string;
  readonly report: Report;
}

export interface Progress {
  readonly organization: Untrusted;
  readonly repository: number;
  readonly of: number;
}

/** What a run has of the broker and of the time. A test gives another. */
export interface Means {
  readonly connect: () => Promise<Pick<BrokerConnection, "ask" | "close">>;
  readonly pause?: (ms: number, signal: AbortSignal) => Promise<unknown>;
  readonly now?: () => number;
}

export class Checkup {
  readonly #means: Means;
  #running: { readonly stop: AbortController; readonly ended: Promise<unknown> } | undefined;

  constructor(means: Means) {
    this.#means = means;
  }

  /** Checks everything that the vault's credentials reach. Only one run goes on at a time. */
  async run(progress: (progress: Progress) => void): Promise<Checked> {
    if (this.#running) throw new Refusal("busy", "A check is running already.");
    const stop = new AbortController();
    const work = this.#check(stop.signal, progress);
    this.#running = { stop, ended: work.catch(() => {}) };
    try {
      return await work;
    } finally {
      this.#running = undefined;
    }
  }

  /** Ends the run, if there is one. It is over once this is done. */
  async stop(): Promise<void> {
    this.#running?.stop.abort();
    await this.#running?.ended;
  }

  async #check(signal: AbortSignal, progress: (progress: Progress) => void): Promise<Checked> {
    const { connect, pause = wait, now = () => performance.now() } = this.#means;
    const connection = await connect();
    // What was asked and not answered is then refused as locked, which ends the run.
    const close = () => connection.close();
    signal.addEventListener("abort", close);
    let isLocked = false;
    try {
      signal.throwIfAborted();
      const report = await diagnose({
        read: async (operation, args) => {
          if (signal.aborted) throw new Refusal("locked", "The check was stopped.");
          try {
            const answer = await connection.ask(operation, args);
            if ("result" in answer) return answer.result;
          } catch (error) {
            isLocked ||= error instanceof Refusal && error.code === "locked";
            throw error;
          }
          throw new AppProblem("different", "The broker asked for a proof of a safe read.");
        },
        pause: async (ms) => void (await pause(ms, signal)),
        now,
        progress: (organization, repository, of) =>
          progress({ organization: { untrusted: organization }, repository, of }),
      });
      signal.throwIfAborted();
      if (isLocked) throw new Refusal("locked", "The vault locked before the check ended.");
      if (Buffer.byteLength(JSON.stringify(report)) > MAX_REPORT_BYTES) {
        throw new AppProblem(
          "failed",
          "The result is too large to show. Use codeman doctor --organization in a terminal.",
        );
      }
      return { checked: new Date().toISOString(), report };
    } catch (error) {
      // A part of a check could be taken for the whole.
      if (signal.aborted) throw new AppProblem("stopped", "The check was stopped.");
      throw error;
    } finally {
      signal.removeEventListener("abort", close);
      close();
    }
  }
}

const wait = (ms: number, signal: AbortSignal) => sleep(ms, undefined, { signal }).catch(() => {});
