import { type ChildProcess, spawn } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { VaultError } from "./errors.ts";
import { type Place, vaultPlace } from "./place.ts";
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
}

/**
 * The files that the broker shares with Codeman's jobs: how Google trades a token, and how
 * `doctor` reads settings, pipelines and variables by the jobs' own rules. A file that one of
 * these imports is here too, which a test checks. Each only defines things when it is loaded.
 */
export const SHARED_CODE: readonly string[] = [
  "action.ts",
  "e2e.ts",
  "gateway/bootstrap.ts",
  "inference/engine.ts",
  "inference/engines.ts",
  "inference/gpu.ts",
  "inference/images.ts",
  "inference/ollama.ts",
  "inference/providers.ts",
  "inference/runpod.ts",
  "inference/salad.ts",
  "inference/vllm.ts",
  "instructions.ts",
  "kinds.ts",
  "pipeline.ts",
  "pool.ts",
  "settings.ts",
  "stages.ts",
  "state.ts",
  "store/backend.ts",
  "store/firestore.ts",
  "store/google.ts",
  "store/store.ts",
  "yaml.ts",
].map((name) => fileURLToPath(new URL(`../${name}`, import.meta.url)));

/**
 * The user's own broker. It takes nothing: the place comes from the system's list of users, so no
 * argument, variable or file of a caller can lead a broker elsewhere.
 */
export function ownLaunch(): Launch {
  const entry = fileURLToPath(new URL("./broker-main.ts", import.meta.url));
  return { place: vaultPlace(), entry, code: [dirname(entry), ...SHARED_CODE], args: [] };
}

/** The options of Node.js for a broker: without them, or with any other, it does not run. */
export function nodeOptions({ place, code }: Launch, platform = process.platform): string[] {
  const read = [...code, place.directory];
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
    `--allow-fs-write=${place.directory}`,
  ];
}

/** No core dumps, and an environment that is empty even of what the shell itself adds. */
const SCRIPT = 'ulimit -c 0 && exec /usr/bin/env -i "$0" "$@"';

/**
 * Starts a broker that outlives its caller. It says why it cannot run on its standard error, and
 * nothing else there or on its standard output.
 */
export function startBroker(launch: Launch): ChildProcess {
  const { entry, args } = launch;
  const command = [process.execPath, ...nodeOptions(launch), entry, ...args];
  const child = spawn("/bin/sh", ["-c", SCRIPT, ...command], {
    cwd: "/",
    detached: true,
    env: {},
    stdio: ["ignore", "ignore", "pipe"],
  });
  child.unref();
  return child;
}
