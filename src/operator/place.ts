import { lstatSync, mkdirSync, type Stats } from "node:fs";
import { join } from "node:path";
import { systemCode, VaultError } from "./errors.ts";

/** Where the operator keeps what is its own. See docs/operator/vault.md#where-it-is. */
export interface Place {
  /** `0700`, as are `run` and `log`. */
  readonly directory: string;
  /** `0600`. */
  readonly vault: string;
  readonly run: string;
  readonly socket: string;
  readonly log: string;
}

/** The place inside a given directory. Outside tests, use `vaultPlace` of `clone.ts`. */
export function placeIn(directory: string): Place {
  const run = join(directory, "run");
  return {
    directory,
    vault: join(directory, "vault.json"),
    run,
    socket: join(run, "broker.sock"),
    log: join(directory, "log"),
  };
}

/** The directories that hold a place: its own, and the socket's when that one is apart. */
export function rootsOf({ directory, run }: Place): readonly string[] {
  return run.startsWith(`${directory}/`) ? [directory] : [directory, run];
}

/** Refuses a directory that is missing, a symbolic link, someone else's or open to others. */
export function checkDirectory(path: string): void {
  const stats = statsOf(path);
  if (!stats) throw new VaultError("missing", `${path} does not exist.`);
  const problem = placeProblem(stats, "directory", path, userId());
  if (problem) throw new VaultError("unsafe-place", problem);
}

/** Creates a directory with mode `0700` when it is missing, then checks it. It repairs nothing. */
export function ensureDirectory(path: string): void {
  // Looking first keeps `mkdir` from following a link that is there.
  if (!statsOf(path)) {
    try {
      mkdirSync(path, { recursive: true, mode: 0o700 });
    } catch (error) {
      throw new VaultError("write-failed", `${path} cannot be created (${systemCode(error)}).`);
    }
  }
  checkDirectory(path);
}

/** What is at a path, without following a link; undefined when nothing is. */
function statsOf(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch (error) {
    if (systemCode(error) === "ENOENT") return undefined;
    throw new VaultError("unsafe-place", `${path} cannot be checked (${systemCode(error)}).`);
  }
}

/** Why a directory or a file is not the user's alone, and how to fix it; undefined if it is. */
export function placeProblem(
  stats: Pick<Stats, "mode" | "uid" | "isDirectory" | "isFile" | "isSymbolicLink">,
  kind: "directory" | "file",
  path: string,
  user: number,
): string | undefined {
  if (stats.isSymbolicLink()) {
    return `${path} is a symbolic link. Put the ${kind} itself there.`;
  }
  if (kind === "directory" ? !stats.isDirectory() : !stats.isFile()) {
    return `${path} is not a ${kind}. Move it elsewhere.`;
  }
  if (stats.uid !== user) {
    return `${path} belongs to another user. Move it elsewhere, or give it back to yours.`;
  }
  if ((stats.mode & 0o077) !== 0) {
    const mode = kind === "directory" ? "700" : "600";
    return `Other users may open ${path}. Close it with: chmod ${mode} "${path}"`;
  }
  return undefined;
}

/** The user new files belong to, who must own the old ones. */
export function userId(): number {
  const id = process.geteuid?.();
  if (id === undefined) {
    throw new VaultError("unsupported", "The vault works on macOS and Linux only.");
  }
  return id;
}
