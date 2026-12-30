import { setTimeout as sleep } from "node:timers/promises";
import { ownLaunch } from "./clone.ts";
import { type BrokerConnection, RETRY_MS, reach } from "./connection.ts";
import { VaultError } from "./errors.ts";
import { type Launch, reasonIn, startBroker } from "./launch.ts";
import { checkDirectory, ensureDirectory } from "./place.ts";

/** How the CLI of a clone reaches its broker, and starts one when none answers. */

/** How long a broker has to start and answer. */
const PATIENCE_MS = 5_000;

/** The user's broker, started when none answers. */
export function connectBroker(): Promise<BrokerConnection> {
  return connectTo(ownLaunch());
}

/**
 * A connection to the broker of a launch. Outside tests, use `connectBroker`: nothing else in
 * `src/operator/` calls this, and a test checks it.
 */
export async function connectTo(
  launch: Launch,
  patience: number = PATIENCE_MS,
): Promise<BrokerConnection> {
  const deadline = Date.now() + patience;
  // The broker may write only in a directory that exists when it starts.
  ensureDirectory(launch.place.directory);
  let started: ReturnType<typeof watchedBroker> | undefined;
  try {
    for (;;) {
      // What is sent may open the vault, so the way there must be the user's alone.
      checkDirectory(launch.place.directory);
      const connection = await reach(launch.place, deadline);
      if (connection) return connection;
      if (started?.problem) throw new VaultError("unsupported", started.problem);
      if (Date.now() >= deadline) {
        throw new VaultError("unsupported", "The broker did not answer. Try again in a moment.");
      }
      // One that ended without a reason found another broker, which may be ending.
      if (!started || started.ended) started = watchedBroker(launch);
      await sleep(RETRY_MS);
    }
  } finally {
    started?.forget();
  }
}

/** A broker being started, with the reason it gives when it cannot run. */
function watchedBroker(launch: Launch) {
  const child = startBroker(launch);
  const state = {
    problem: undefined as string | undefined,
    ended: false,
    forget: () => {
      child.stderr?.destroy();
      child.removeAllListeners();
      child.on("error", () => {});
    },
  };
  let text = "";
  child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
    text = (text + chunk).slice(0, 10_000);
  });
  child.on("error", () => {
    state.problem = "The broker cannot be started: /bin/sh does not run.";
  });
  child.on("close", (code) => {
    state.ended = true;
    if (code !== 0) state.problem = reasonIn(text).message;
  });
  return state;
}
