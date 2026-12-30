import { userInfo } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { VaultError } from "./errors.ts";
import type { Launch } from "./launch.ts";
import { type Place, placeIn } from "./place.ts";

/**
 * What only a clone has: where its vault is, and how its broker starts. The Mac app has its own in
 * `app/`. Neither ever loads the other's, which a test checks.
 */

/**
 * The place of this user. The home directory comes from the system's list of users, so neither
 * `HOME` nor `XDG_DATA_HOME` can point the CLI at another vault.
 */
export function vaultPlace(): Place {
  return placeIn(directoryFor(process.platform, userInfo().homedir));
}

/** The operator's directory in a home directory, on the systems of this delivery. */
export function directoryFor(platform: NodeJS.Platform, home: string): string {
  if (!isAbsolute(home)) {
    throw new VaultError("unsupported", "The system gives this user no home directory.");
  }
  if (platform === "darwin") return join(home, "Library", "Application Support", "Codeman");
  if (platform === "linux") return join(home, ".local", "share", "codeman");
  throw new VaultError("unsupported", "The vault works on macOS and Linux only.");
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
  return {
    place: vaultPlace(),
    entry,
    code: [dirname(entry), ...SHARED_CODE],
    args: [],
    tied: false,
  };
}
