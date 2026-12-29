import type { Clock } from "./clock.ts";

const FREE = 4;
const MOST_SECONDS = 60;

/** The wrong proofs in a row, over every connection. See docs/operator/broker.md#wrong-proofs. */
export class Attempts {
  readonly #clock: Clock;
  #wrong = 0;
  #until = 0;

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  /** The whole seconds left before an attempt is looked at; 0 when it is. */
  get secondsLeft(): number {
    if (this.#wrong <= FREE) return 0;
    return Math.max(0, Math.ceil((this.#until - this.#clock.monotonic()) / 1000));
  }

  wrong(): void {
    this.#wrong += 1;
    const seconds = Math.min(MOST_SECONDS, 2 ** (this.#wrong - FREE - 1));
    this.#until = this.#clock.monotonic() + seconds * 1000;
  }

  accepted(): void {
    this.#wrong = 0;
  }
}
