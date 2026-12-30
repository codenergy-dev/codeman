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
  /** The vault would pass the limit of its file. */
  | "too-large"
  /** A value the vault does not accept from its caller. */
  | "bad-input"
  /** The operating system or the version of Node.js. */
  | "unsupported";

/** What may keep a vault from being used before anyone opens it. The app has words for each. */
export const PLACE_CODES = [
  "unsafe-place",
  "unreadable",
  "newer",
  "write-failed",
  "unsupported",
] as const satisfies readonly VaultErrorCode[];
export type PlaceCode = (typeof PLACE_CODES)[number];

/** The code of an error that keeps a vault from being used; undefined for any other. */
export function placeCode(error: unknown): PlaceCode | undefined {
  return error instanceof VaultError ? PLACE_CODES.find((code) => code === error.code) : undefined;
}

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
  return error instanceof VaultError && error.code === "replaced";
}

/** The code of a system's error, such as `ENOSPC`, without its message, which holds paths. */
export function systemCode(error: unknown): string {
  const code = (error as { code?: unknown } | undefined)?.code;
  return typeof code === "string" ? code : "unknown error";
}

export type ServiceErrorKind =
  /** No connection, or one that broke. */
  | "unreachable"
  /** No answer in time. */
  | "slow"
  /** The vault locked, or another attempt took the place of this one. */
  | "cancelled"
  /** An answer that sends the broker to another address. */
  | "redirect"
  /** An answer over the limit, or not in the form that the service documents. */
  | "unreadable"
  /** The credential is not accepted, or is not the kind that the operator needs. */
  | "refused"
  /** Too many calls: the service asks for a pause. */
  | "limited"
  /** Any other failure that the service reports. */
  | "answered";

/**
 * An error of a call to a service. Its message is this code's own: it never quotes what the
 * service said, which may hold a credential or text that someone else wrote.
 */
export class ServiceError extends Error {
  readonly kind: ServiceErrorKind;
  /** For the log. */
  readonly code: string;
  readonly status: number | undefined;
  /** What the service gave as its reason, when it is one that the call declared to know. */
  readonly reason: string | undefined;

  constructor(
    kind: ServiceErrorKind,
    message: string,
    about: { status?: number; reason?: string | undefined } = {},
  ) {
    super(message);
    this.name = "ServiceError";
    this.kind = kind;
    this.code = `service-${kind}`;
    this.status = about.status;
    this.reason = about.reason;
  }
}
