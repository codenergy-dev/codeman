/** Why the vault refused, in a form the broker and the interfaces can act on. */
export type VaultErrorCode =
  /** There is no vault. */
  | "missing"
  /** There is one already. */
  | "exists"
  /** A symbolic link, another owner or a wider mode, on a directory or a file. */
  | "unsafe-place"
  /** The file is damaged, or is not a vault. */
  | "unreadable"
  /** A newer Codeman wrote the file. */
  | "newer"
  /** Wrong password or Touch ID key, or a damaged entry: the two cannot be told apart. */
  | "wrong-key"
  /** The vault has no entry for that method. */
  | "no-entry"
  /** The data key opened, but the body did not: the file was changed. */
  | "changed"
  /** The file on disk is not the one that was opened. */
  | "replaced"
  /** The write failed, and the old file is in place. */
  | "write-failed"
  /** The new file is in place, but the system did not confirm that it is on the disk. */
  | "unflushed"
  /** The vault would pass the limit of its file. */
  | "too-large"
  /** A value the vault does not accept from its caller. */
  | "bad-input"
  /** The operating system or the version of Node.js. */
  | "unsupported";

/**
 * An error of the vault. Its message is for a person: it never quotes the file, a password, a key
 * or a credential, and it has no `cause`, since those of `JSON.parse` quote their input.
 */
export class VaultError extends Error {
  readonly code: VaultErrorCode;

  constructor(code: VaultErrorCode, message: string) {
    super(message);
    this.name = "VaultError";
    this.code = code;
  }
}

/** Whether the broker must lock after an error: what it holds may no longer be what is on disk. */
export function mustLock(error: unknown): boolean {
  return error instanceof VaultError && (error.code === "replaced" || error.code === "unflushed");
}

/** The code of a system's error, such as `ENOSPC`, without its message, which holds paths. */
export function systemCode(error: unknown): string {
  const code = (error as { code?: unknown } | undefined)?.code;
  return typeof code === "string" ? code : "unknown error";
}
