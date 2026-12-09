import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The generator server's Python sources, by their paths under `generators/server/`: `main.py` and
 * its package. `scripts/build.ts` puts them in the gateway's bundle, so a pod runs the server of
 * the gateway's own commit, which the bootstrap checked by SHA-256: no other download, and no
 * other digest to carry. Undefined when Node runs the sources, as the unit tests do.
 */
declare const __CODEMAN_GENERATOR_SERVER__: Record<string, string> | undefined;

/** The files of `generators/server/` that a pod runs. */
export function serverSourcePaths(root: string): string[] {
  const package_ = readdirSync(join(root, "codeman_generators"))
    .filter((name) => name.endsWith(".py"))
    .sort()
    .map((name) => `codeman_generators/${name}`);
  return ["main.py", ...package_];
}

/** The generator server's sources, from the bundle, or from the checkout when unbundled. */
export function generatorServerFiles(): Record<string, string> {
  if (typeof __CODEMAN_GENERATOR_SERVER__ !== "undefined") return __CODEMAN_GENERATOR_SERVER__;
  return readServerSources(fileURLToPath(new URL("../../generators/server/", import.meta.url)));
}

/** The sources of the server at `root`, as the build bundles them. */
export function readServerSources(root: string): Record<string, string> {
  return Object.fromEntries(
    serverSourcePaths(root).map((path) => [path, readFileSync(join(root, path), "utf8")]),
  );
}
