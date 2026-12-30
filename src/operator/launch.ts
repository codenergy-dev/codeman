import { type ChildProcess, spawn } from "node:child_process";
import { PLACE_CODES, type PlaceCode, VaultError } from "./errors.ts";
import { type Place, rootsOf } from "./place.ts";
import { CORE_PATTERN } from "./vault-operations.ts";

/** How a broker starts: see docs/operator/broker.md#starting. */

/** What a broker process is started with. It compares its own command line with this. */
export interface Launch {
  readonly place: Place;
  /** The file that Node.js runs. */
  readonly entry: string;
  /** Files and directories with the broker's code, the only ones it reads besides its own place. */
  readonly code: readonly string[];
  /** What follows the entry on the command line. */
  readonly args: readonly string[];
  /**
   * Whether it ends with the program that starts it, whose pipe is its standard input. Only the
   * Mac app's does. See docs/operator/mac-app.md#the-life-of-the-broker.
   */
  readonly tied: boolean;
}

/** The options of Node.js for a broker: without them, or with any other, it does not run. */
export function nodeOptions({ place, code }: Launch, platform = process.platform): string[] {
  const roots = rootsOf(place);
  const read = [...code, ...roots];
  if (platform === "linux") read.push(CORE_PATTERN);
  for (const path of read) {
    // The permission model reads an asterisk as "anything", in the middle of a name too.
    if (path.includes("*")) {
      throw new VaultError("unsupported", `The broker cannot run with an asterisk in ${path}.`);
    }
  }
  return [
    "--disable-sigusr1",
    "--permission",
    ...read.map((path) => `--allow-fs-read=${path}`),
    ...roots.map((path) => `--allow-fs-write=${path}`),
  ];
}

/** No core dumps, and an environment that is empty even of what the shell itself adds. */
const SCRIPT = 'ulimit -c 0 && exec /usr/bin/env -i "$0" "$@"';

/**
 * Starts a broker. It says why it cannot run on its standard error, and nothing else there.
 *
 * One that is not tied outlives its caller. For one that is, the caller keeps the standard input
 * open. It gets a line on the standard output once the broker listens, and at each change of the
 * vault: the status is then worth asking for.
 */
export function startBroker(launch: Launch): ChildProcess {
  const { entry, args, tied } = launch;
  const command = [process.execPath, ...nodeOptions(launch), entry, ...args];
  const child = spawn("/bin/sh", ["-c", SCRIPT, ...command], {
    cwd: "/",
    detached: !tied,
    env: {},
    stdio: tied ? ["pipe", "pipe", "pipe"] : ["ignore", "ignore", "pipe"],
  });
  if (!tied) child.unref();
  return child;
}

/** Why a broker ended as it started, for a person. The code is there when it is a known one. */
export interface Reason {
  readonly code?: PlaceCode;
  readonly message: string;
}

/** The reason that a broker gave on its standard error when it ended as it started. */
export function reasonIn(text: string): Reason {
  try {
    const { code, message } = JSON.parse(text);
    if (typeof message === "string") {
      return PLACE_CODES.includes(code) ? { code, message } : { message };
    }
  } catch {
    // Node.js or the shell wrote something else, which is not for a person.
  }
  return { message: "The broker ended as it started, without a reason." };
}
