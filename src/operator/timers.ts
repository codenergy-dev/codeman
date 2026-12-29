import type { Clock } from "./clock.ts";

/** A limit of time on some work. Whoever makes one ends it. */
export interface Limit {
  /** Aborted when the time passes, or with the signal that the limit was made from. */
  readonly signal: AbortSignal;
  /** Whether the time passed. */
  readonly passed: boolean;
  end(): void;
}

/**
 * The broker's waits: how long a service has to answer, a sign-in to end, or a new try to start.
 * They follow the broker's own clock, looked at by `tick` each second, so tests wait for nothing.
 */
export class Timers {
  readonly #clock: Clock;
  readonly #waits = new Set<{ readonly at: number; readonly ring: () => void }>();

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  /** Ends the waits whose time has come. */
  tick(): void {
    for (const wait of this.#waits) {
      if (wait.at > this.#clock.monotonic()) continue;
      this.#waits.delete(wait);
      wait.ring();
    }
  }

  limit(ms: number, parent?: AbortSignal): Limit {
    const time = new AbortController();
    const wait = { at: this.#clock.monotonic() + ms, ring: () => time.abort() };
    this.#waits.add(wait);
    return {
      signal: parent ? AbortSignal.any([time.signal, parent]) : time.signal,
      get passed() {
        return time.signal.aborted;
      },
      end: () => {
        this.#waits.delete(wait);
      },
    };
  }

  /** Waits, unless the signal is aborted first. The caller looks at the signal. */
  async pause(ms: number, signal: AbortSignal): Promise<void> {
    const limit = this.limit(ms, signal);
    try {
      await aborted(limit.signal);
    } finally {
      limit.end();
    }
  }
}

export function aborted(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) resolve();
    else signal.addEventListener("abort", () => resolve(), { once: true });
  });
}
