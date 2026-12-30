import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import type { AppIdentity } from "../operator/app/identity.ts";

/** The core of the Mac app: one file for each of its programs, and the data that they read. */

const PROGRAMS = { broker: "broker-main.ts", child: "child-main.ts", cli: "cli-main.ts" } as const;
/** Read as the core starts, by names beside the file that reads them. */
const DATA = ["sentences.json", "doctor/catalogue.json", "google-setup.sh"];
/** What the code of a clone names, and must not be in the app. See V-15 and B-18. */
const REFUSED: Readonly<Record<keyof typeof PROGRAMS, readonly string[]>> = {
  broker: ["vaultPlace", "ownLaunch", "connectBroker"],
  child: ["vaultPlace", "ownLaunch", "connectBroker"],
  cli: ["vaultPlace", "ownLaunch", "connectBroker", "startBroker", "node:child_process"],
};

const sources = fileURLToPath(new URL("../operator/", import.meta.url));

/** Writes the core of one build of the app into a directory. */
export async function buildCore(directory: string, { id, group }: AppIdentity): Promise<void> {
  mkdirSync(directory, { recursive: true });
  await build({
    entryPoints: Object.fromEntries(
      Object.entries(PROGRAMS).map(([name, file]) => [name, join(sources, "app", file)]),
    ),
    outdir: directory,
    bundle: true,
    platform: "node",
    target: "node24",
    format: "esm",
    // Node.js reads it as a module without a package.json beside it.
    outExtension: { ".js": ".mjs" },
    define: { __CODEMAN_APP__: JSON.stringify({ id, group }) },
    logLevel: "warning",
  });
  const names = DATA.map((file) => basename(file));
  for (const file of DATA) copyFileSync(join(sources, file), join(directory, basename(file)));
  for (const [program, refused] of Object.entries(REFUSED)) {
    const code = readFileSync(join(directory, `${program}.mjs`), "utf8");
    for (const word of refused) {
      if (code.includes(word)) throw new Error(`${program}.mjs names ${word}, which it must not.`);
    }
    // What the jobs' own code names above it, with `../`, a clone's broker may not read either.
    for (const [, name = ""] of code.matchAll(
      /new URL\(\s*[`"'](\.\/[^`"']+)[`"'],\s*import\.meta/g,
    )) {
      if (!names.includes(basename(name))) throw new Error(`${program}.mjs reads ${name}.`);
    }
    for (const [, name = ""] of code.matchAll(/\bfrom\s*"([^"]+)"/g)) {
      if (!name.startsWith("node:")) throw new Error(`${program}.mjs imports ${name}.`);
    }
  }
}
