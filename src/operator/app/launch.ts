import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Launch } from "../launch.ts";
import { appPlace } from "./place.ts";

/**
 * The Mac app's broker. The build puts each program of the core in one file, all in one directory
 * with the data they read, so this file's own directory is all the code there is.
 */
export function appLaunch(): Launch {
  const core = dirname(fileURLToPath(import.meta.url));
  return { place: appPlace(), entry: join(core, "broker.mjs"), code: [core], args: [], tied: true };
}
