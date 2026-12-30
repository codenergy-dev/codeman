import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Processor } from "./builds.ts";

/** The Node.js inside the Mac app: the official binaries. See docs/operator/mac-app-build.md. */

export const NODE_VERSION = "24.24.0";
/** From https://nodejs.org/dist/v24.24.0/SHASUMS256.txt. A new version has new ones. */
export const NODE_SHA256: Readonly<Record<Processor, string>> = {
  x64: "584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272",
  arm64: "a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14",
};

export interface NodeFiles {
  readonly program: string;
  readonly license: string;
}

/**
 * Node.js for one processor, downloaded into a directory that keeps the archive. The digest of the
 * archive is checked each time, and nothing is unpacked or run before it.
 */
export async function nodeFor(processor: Processor, directory: string): Promise<NodeFiles> {
  const name = `node-v${NODE_VERSION}-darwin-${processor}`;
  const archive = join(directory, `${name}.tar.gz`);
  mkdirSync(directory, { recursive: true });
  if (!existsSync(archive)) {
    const response = await fetch(`https://nodejs.org/dist/v${NODE_VERSION}/${name}.tar.gz`, {
      redirect: "error",
    });
    if (!response.ok) throw new Error(`nodejs.org answered ${response.status} for ${name}.`);
    writeFileSync(`${archive}.new`, Buffer.from(await response.arrayBuffer()));
    renameSync(`${archive}.new`, archive);
  }
  const digest = createHash("sha256").update(readFileSync(archive)).digest("hex");
  if (digest !== NODE_SHA256[processor]) {
    throw new Error(`${archive} is not the pinned one: its SHA-256 is ${digest}. Delete it.`);
  }
  const files = [`${name}/bin/node`, `${name}/LICENSE`];
  execFileSync("/usr/bin/tar", ["-xzf", archive, "-C", directory, ...files]);
  const [program = "", license = ""] = files.map((file) => join(directory, file));
  return { program, license };
}
