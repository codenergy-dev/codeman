import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import { join } from "node:path";
import { systemCode, VaultError } from "./errors.ts";
import { checkDirectory, type Place, placeProblem, userId } from "./place.ts";
import { MAX_FILE_BYTES, unreadable } from "./vault-file.ts";

/**
 * The calls that read and replace the vault's file. They are synchronous, so two writes of one
 * broker never mix. Tests give their own, to stop a write at each of them.
 */
export type Files = Pick<
  typeof fs,
  | "closeSync"
  | "fstatSync"
  | "fsyncSync"
  | "lstatSync"
  | "openSync"
  | "readSync"
  | "readdirSync"
  | "renameSync"
  | "unlinkSync"
  | "writeSync"
>;

const { O_CREAT, O_DIRECTORY, O_EXCL, O_NOFOLLOW, O_NONBLOCK, O_RDONLY, O_WRONLY } = fs.constants;
const LEFTOVER = /^vault\.json\.new-[0-9a-f]{32}$/;

/** The bytes of the vault's file, after checking its place; undefined when there is none. */
export function readVaultBytes(place: Place, files: Files = fs): Buffer | undefined {
  checkDirectory(place.directory);
  return readOwnFile(place.vault, files);
}

export interface Replacement {
  /** The bytes the writer believes are on the disk; undefined when it creates the vault. */
  expected: Buffer | undefined;
  bytes: Buffer;
  /** Throws unless the bytes read back open. */
  verify: (written: Buffer) => void;
}

/**
 * Puts a new file in the vault's place, whole or not at all: it writes a file beside it, reads it
 * back, and renames it. See docs/operator/vault.md#writing. It looks at the file on disk before it
 * starts and again just before the rename, since flushing takes time.
 */
export function replaceVault(place: Place, replacement: Replacement, files: Files = fs): void {
  const { expected, bytes, verify } = replacement;
  checkCurrent(place, expected, files);
  const path = `${place.vault}.new-${randomBytes(16).toString("hex")}`;
  let descriptor: number;
  try {
    descriptor = files.openSync(path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600);
  } catch (error) {
    throw writeFailed(error);
  }
  try {
    try {
      for (let at = 0; at < bytes.length; ) {
        at += files.writeSync(descriptor, bytes, at, bytes.length - at);
      }
      files.fsyncSync(descriptor);
    } finally {
      files.closeSync(descriptor);
    }
    const written = readOwnFile(path, files);
    if (!written?.equals(bytes)) {
      throw new VaultError("write-failed", "The new vault's file did not read back as written.");
    }
    verify(written);
    checkCurrent(place, expected, files);
    files.renameSync(path, place.vault);
  } catch (error) {
    try {
      files.unlinkSync(path);
    } catch {
      // The next broker deletes it.
    }
    throw error instanceof VaultError ? error : writeFailed(error);
  }
  flushDirectory(place, files);
}

/** Deletes what a crash left of a write. Only a broker that starts calls it, before any write. */
export function removeLeftovers(place: Place, files: Files = fs): void {
  checkDirectory(place.directory);
  for (const name of files.readdirSync(place.directory)) {
    if (LEFTOVER.test(name)) files.unlinkSync(join(place.directory, name));
  }
}

/**
 * Renames the vault's file, for a password nobody remembers or a file that does not open, and
 * returns its new path. It never deletes or replaces a file, so it does not matter what is there.
 */
export function moveVaultAside(place: Place, now: Date, files: Files = fs): string {
  checkDirectory(place.directory);
  if (!exists(place.vault, files)) throw new VaultError("missing", "There is no vault to reset.");
  // `20261229T170852Z`: a colon in a name confuses the Mac's Finder.
  const date = now.toISOString().replace(/\.\d+/, "").replaceAll(/[-:]/g, "");
  const base = `${place.vault}.old-${date}`;
  let path = base;
  for (let copy = 2; exists(path, files); copy += 1) path = `${base}-${copy}`;
  try {
    files.renameSync(place.vault, path);
  } catch (error) {
    throw writeFailed(error);
  }
  flushDirectory(place, files);
  return path;
}

function checkCurrent(place: Place, expected: Buffer | undefined, files: Files): void {
  if (!expected) {
    checkDirectory(place.directory);
    if (exists(place.vault, files)) throw new VaultError("exists", "There is a vault already.");
    return;
  }
  let current: Buffer | undefined;
  try {
    current = readVaultBytes(place, files);
  } catch (error) {
    throw new VaultError("replaced", (error as Error).message);
  }
  // Another vault or generation has other bytes. So has a file damaged since it was read, which
  // must not be overwritten either.
  if (!current?.equals(expected)) {
    throw new VaultError(
      "replaced",
      "The vault's file changed on the disk since it was opened. Nothing was written.",
    );
  }
}

/** Reads a file of the user's alone; undefined when it does not exist. */
function readOwnFile(path: string, files: Files): Buffer | undefined {
  let descriptor: number;
  try {
    const problem = placeProblem(files.lstatSync(path), "file", path, userId());
    if (problem) throw new VaultError("unsafe-place", problem);
    // Between the two calls the path may become a link, which is refused, or a pipe, which must
    // not make the open wait.
    descriptor = files.openSync(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  } catch (error) {
    if (systemCode(error) === "ENOENT") return undefined;
    throw error instanceof VaultError ? error : unreadable(`the system says ${systemCode(error)}`);
  }
  try {
    const stats = files.fstatSync(descriptor);
    const problem = placeProblem(stats, "file", path, userId());
    if (problem) throw new VaultError("unsafe-place", problem);
    if (stats.size > MAX_FILE_BYTES) throw unreadable("it is larger than 1 MiB");
    const bytes = Buffer.alloc(stats.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const read = files.readSync(descriptor, bytes, length, bytes.length - length, null);
      if (read === 0) break;
      length += read;
    }
    if (length !== stats.size) throw unreadable("it changed while it was read");
    return bytes.subarray(0, length);
  } catch (error) {
    throw error instanceof VaultError ? error : unreadable(`the system says ${systemCode(error)}`);
  } finally {
    files.closeSync(descriptor);
  }
}

function flushDirectory(place: Place, files: Files): void {
  try {
    const descriptor = files.openSync(place.directory, O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
    try {
      files.fsyncSync(descriptor);
    } finally {
      files.closeSync(descriptor);
    }
  } catch (error) {
    throw new VaultError(
      "unflushed",
      `The vault's file was replaced, but the system did not confirm it (${systemCode(error)}).`,
    );
  }
}

/** Whether anything is at a path, a broken link included. */
function exists(path: string, files: Files): boolean {
  try {
    files.lstatSync(path);
    return true;
  } catch (error) {
    if (systemCode(error) === "ENOENT") return false;
    throw writeFailed(error);
  }
}

function writeFailed(error: unknown): VaultError {
  return new VaultError(
    "write-failed",
    `The vault's file was not written (${systemCode(error)}). What was there did not change.`,
  );
}
