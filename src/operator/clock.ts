import { performance } from "node:perf_hooks";

/** The broker's two clocks. Tests give their own, instead of waiting. */
export interface Clock {
  /** In milliseconds, and never set back. It stops while the computer sleeps. */
  monotonic(): number;
  /** In milliseconds since 1970. It goes on while the computer sleeps, and a person may set it. */
  wall(): number;
}

export const systemClock: Clock = {
  monotonic: () => performance.now(),
  wall: () => Date.now(),
};
