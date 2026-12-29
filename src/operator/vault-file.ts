import { decodeBase64url } from "./base64url.ts";
import { type Canonical, canonicalJson, hasExactly, isPlainObject } from "./canonical.ts";
import { NONCE_BYTES, TAG_BYTES } from "./cipher.ts";
import { VaultError } from "./errors.ts";
import { type Kdf, kdfProblem } from "./kdf.ts";

/** The vault's file, before and after its encryption. See docs/operator/vault.md#the-file. */

export const FORMAT = "codeman-vault";
export const VERSION = 1;
export const MAX_FILE_BYTES = 1024 * 1024;
export const VAULT_ID_BYTES = 16;
export const DATA_KEY_BYTES = 32;

/** What a person confirms with, each with its own entry in the file. */
export type Method = "password" | "touch-id";

export interface PasswordEntry {
  readonly method: "password";
  readonly kdf: Kdf;
  readonly nonce: string;
  readonly wrapped: string;
}

export interface TouchIdEntry {
  readonly method: "touch-id";
  readonly nonce: string;
  readonly wrapped: string;
}

export type KeyEntry = PasswordEntry | TouchIdEntry;

/** The file but its body: what anyone who reads it sees, and what the body authenticates. */
export interface VaultHeader {
  readonly format: typeof FORMAT;
  readonly version: typeof VERSION;
  /** The vault's ID, in base64url. */
  readonly vault: string;
  /** How many times it was written. */
  readonly generation: number;
  /** The password's, then Touch ID's when it is set up. */
  readonly keys: readonly [PasswordEntry] | readonly [PasswordEntry, TouchIdEntry];
}

export interface VaultFile extends VaultHeader {
  readonly body: { readonly nonce: string; readonly data: string };
}

/** The bytes of a file: canonical JSON, so a content has only one form. */
export function vaultFileBytes({
  format,
  version,
  vault,
  generation,
  keys,
  body,
}: VaultFile): Buffer {
  const text = canonicalJson({
    ...headerFields({ format, version, vault, generation, keys }),
    body: { nonce: body.nonce, data: body.data },
  });
  return Buffer.from(text, "utf8");
}

/**
 * Reads the bytes of a file, and refuses all but exactly what `vaultFileBytes` writes. It derives
 * no key and decrypts nothing, so a file it returns may still have been changed.
 */
export function parseVaultFile(bytes: Buffer): VaultFile {
  if (bytes.length > MAX_FILE_BYTES) throw unreadable("it is larger than 1 MiB");
  const value = parseJson(bytes);
  if (!isPlainObject(value) || value.format !== FORMAT) throw unreadable("it is not a vault");
  if (typeof value.version === "number" && value.version > VERSION) {
    throw new VaultError(
      "newer",
      "A newer version of Codeman wrote the vault's file. Update Codeman to open it.",
    );
  }
  if (value.version !== VERSION) throw unreadable("its version is unknown");
  exactFields(value, ["format", "version", "vault", "generation", "keys", "body"], "the file");
  const { generation, keys, body } = value;
  if (!Number.isSafeInteger(generation) || (generation as number) < 1) {
    throw unreadable("its generation is not a positive integer");
  }
  if (!isPlainObject(body)) throw unreadable("its body is not an object");
  exactFields(body, ["nonce", "data"], "the body");
  const file: VaultFile = {
    format: FORMAT,
    version: VERSION,
    vault: base64urlField(value.vault, VAULT_ID_BYTES, "the vault's ID"),
    generation: generation as number,
    keys: readEntries(keys),
    body: {
      nonce: base64urlField(body.nonce, NONCE_BYTES, "the body's nonce"),
      data: base64urlField(body.data, undefined, "the body"),
    },
  };
  if (!vaultFileBytes(file).equals(bytes)) {
    throw unreadable("its bytes are not in the form Codeman writes");
  }
  return file;
}

/** What the encryption of the data key authenticates: the vault, and the entry's own facts. */
export function entryAssociatedData(
  vault: string,
  entry: { readonly method: Method; readonly kdf?: Kdf },
): Buffer {
  const { method, kdf } = entry;
  const facts = { format: FORMAT, version: VERSION, vault, method };
  return labelled(
    "codeman vault key v1",
    canonicalJson(kdf ? { ...facts, kdf: kdfFields(kdf) } : facts),
  );
}

/** What the encryption of the body authenticates: the whole file but the body. */
export function bodyAssociatedData(header: VaultHeader): Buffer {
  return labelled("codeman vault body v1", canonicalJson(headerFields(header)));
}

export function unreadable(why: string): VaultError {
  return new VaultError("unreadable", `The vault's file cannot be read: ${why}.`);
}

function labelled(label: string, json: string): Buffer {
  return Buffer.from(`${label}\0${json}`, "utf8");
}

function headerFields({ format, version, vault, generation, keys }: VaultHeader) {
  return { format, version, vault, generation, keys: keys.map(entryFields) };
}

function entryFields(entry: KeyEntry): Canonical {
  const { method, nonce, wrapped } = entry;
  if (entry.method === "touch-id") return { method, nonce, wrapped };
  return { method, kdf: kdfFields(entry.kdf), nonce, wrapped };
}

function kdfFields({ name, memory, passes, lanes, salt }: Kdf) {
  return { name, memory, passes, lanes, salt };
}

function parseJson(bytes: Buffer): unknown {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw unreadable("it is not UTF-8 text");
  }
  try {
    return JSON.parse(text);
  } catch {
    // The error quotes the text, so it stays here.
    throw unreadable("it is not JSON");
  }
}

function readEntries(value: unknown): VaultHeader["keys"] {
  if (!Array.isArray(value)) throw unreadable("its keys are not a list");
  const [first, second, ...rest] = value.map(readEntry);
  if (first?.method !== "password" || rest.length > 0) {
    throw unreadable("its keys are not one for the password, then at most one for Touch ID");
  }
  if (second === undefined) return [first];
  if (second.method !== "touch-id") throw unreadable("it has two keys for the password");
  return [first, second];
}

function readEntry(value: unknown): KeyEntry {
  if (!isPlainObject(value)) throw unreadable("a key is not an object");
  const { method } = value;
  if (method !== "password" && method !== "touch-id") throw unreadable("a key's method is unknown");
  exactFields(
    value,
    method === "password" ? ["method", "kdf", "nonce", "wrapped"] : ["method", "nonce", "wrapped"],
    "a key",
  );
  const sealed = {
    nonce: base64urlField(value.nonce, NONCE_BYTES, "a key's nonce"),
    wrapped: base64urlField(value.wrapped, DATA_KEY_BYTES + TAG_BYTES, "a wrapped key"),
  };
  if (method === "touch-id") return { method, ...sealed };
  const problem = kdfProblem(value.kdf);
  if (problem) throw unreadable(problem);
  return { method, kdf: value.kdf as Kdf, ...sealed };
}

function exactFields(value: Record<string, unknown>, fields: readonly string[], what: string) {
  if (!hasExactly(value, fields)) {
    throw unreadable(`${what} does not have exactly the fields ${fields.join(", ")}`);
  }
}

/** A text that is base64url for exactly `length` bytes, or for at least a tag when undefined. */
function base64urlField(value: unknown, length: number | undefined, what: string): string {
  const bytes = typeof value === "string" ? decodeBase64url(value) : undefined;
  if (!bytes) throw unreadable(`${what} is not in base64url`);
  if (length === undefined ? bytes.length < TAG_BYTES : bytes.length !== length) {
    throw unreadable(`${what} does not have its length`);
  }
  return value as string;
}
