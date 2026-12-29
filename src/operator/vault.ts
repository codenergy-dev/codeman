import { createSecretKey, type KeyObject, randomBytes } from "node:crypto";
import { decodeBase64url, encodeBase64url } from "./base64url.ts";
import { canonicalJson, hasExactly, isPlainObject } from "./canonical.ts";
import { type Sealed, seal, unseal } from "./cipher.ts";
import { drawn } from "./credential-formats.ts";
import { VaultError } from "./errors.ts";
import { type Kdf, kdfProblem } from "./kdf.ts";
import { ensureDirectory, type Place } from "./place.ts";
import { PROOF_KEY_BYTES, proofKeyFrom } from "./proof.ts";
import { type Files, readVaultBytes, replaceVault } from "./storage.ts";
import {
  bodyAssociatedData,
  DATA_KEY_BYTES,
  entryAssociatedData,
  FORMAT,
  type KeyEntry,
  MAX_FILE_BYTES,
  type Method,
  type PasswordEntry,
  parseVaultFile,
  type TouchIdEntry,
  unreadable,
  VAULT_ID_BYTES,
  type VaultFile,
  type VaultHeader,
  VERSION,
  vaultFileBytes,
} from "./vault-file.ts";

/**
 * The side of the broker: the vault opened with a wrap key. Nothing here takes a password, or the
 * key made from one: `caller-keys.ts` turns it into the keys below, in another process.
 */

const WRAP_KEY_BYTES = 32;
/** The least characters of a credential. See docs/operator/results.md#why-16-characters. */
export const MIN_CREDENTIAL_LENGTH = 24;
const NAME = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;
const MAX_NAME_LENGTH = 64;

/** What the vault keeps for the services, each value by a name such as `github.refresh-token`. */
export interface VaultContents {
  /** Values that no operation may return. */
  readonly credentials: Readonly<Record<string, string>>;
  /** Names, IDs and addresses, which an operation may return. */
  readonly settings: Readonly<Record<string, string>>;
}

/** The two keys of a method, as the broker receives them. */
export interface GivenKeys {
  /** Erased as soon as it was used, whatever happens. */
  wrapKey: Buffer;
  proofKey: KeyObject;
}

/** The keys of a new password, with how they were made. */
export interface GivenPassword extends GivenKeys {
  kdf: Kdf;
}

export interface VaultOptions {
  /** For tests: the calls to the file system. */
  files?: Files | undefined;
}

/** What is on the disk and what it holds, which change together. */
interface State {
  readonly bytes: Buffer;
  readonly file: VaultFile;
  readonly dataKey: KeyObject;
  /** One for each entry of the file's keys, in their order. */
  readonly proofKeys: readonly KeyObject[];
  readonly contents: VaultContents;
}

/** A new vault's ID. It is made before the vault, since the keys depend on it. */
export function newVaultId(): string {
  // It is in every request for a proof, and one that looks like a credential would stop them all.
  return drawn(() => encodeBase64url(randomBytes(VAULT_ID_BYTES)), String);
}

/**
 * What the file says without a key: enough to derive one, and to write the request of an unlock.
 * None of it is proven until the vault opens. Undefined when there is no vault.
 */
export function readVaultHeader(place: Place, options: VaultOptions = {}): VaultHeader | undefined {
  const bytes = readVaultBytes(place, options.files);
  if (!bytes) return undefined;
  const { body: _, ...header } = parseVaultFile(bytes);
  return header;
}

/** Creates an empty vault, and its directory. It is refused when there is one. */
export function createVault(
  place: Place,
  vault: string,
  password: GivenPassword,
  options: VaultOptions = {},
): OpenVault {
  try {
    checkGiven(password);
    checkKdf(password.kdf);
    if (decodeBase64url(vault)?.length !== VAULT_ID_BYTES) {
      throw new VaultError(
        "bad-input",
        `The vault's ID is not ${VAULT_ID_BYTES} bytes in base64url.`,
      );
    }
    ensureDirectory(place.directory);
    const dataKey = newDataKey();
    const state = write(place, options.files, undefined, {
      vault,
      generation: 1,
      keys: [wrapForPassword(vault, dataKey, password)],
      dataKey,
      proofKeys: [password.proofKey],
      contents: { credentials: {}, settings: {} },
      added: password.wrapKey,
    });
    return new OpenVault(place, options.files, state);
  } finally {
    password.wrapKey.fill(0);
  }
}

/**
 * Opens the vault with the wrap key of a method, which it erases. The caller then checks the
 * proof of the unlock with `proofKey`, and drops the vault if it is wrong.
 */
export function openVault(
  place: Place,
  method: Method,
  wrapKey: Buffer,
  options: VaultOptions = {},
): OpenVault {
  try {
    checkWrapKey(wrapKey);
    const bytes = readVaultBytes(place, options.files);
    if (!bytes) throw new VaultError("missing", "There is no vault yet.");
    const file = parseVaultFile(bytes);
    const entry = file.keys.find((key) => key.method === method);
    if (!entry) throw new VaultError("no-entry", "Touch ID is not set up for this vault.");
    const dataKey = unwrap(file.vault, entry, wrapKey);
    if (!dataKey) {
      throw new VaultError(
        "wrong-key",
        method === "password"
          ? "Wrong password, or a damaged file."
          : "The Touch ID key does not open this vault, or the file is damaged.",
      );
    }
    return new OpenVault(place, options.files, {
      bytes,
      file,
      dataKey,
      ...openBody(file, dataKey),
    });
  } finally {
    wrapKey.fill(0);
  }
}

/**
 * The vault while it is unlocked. Each change is a write: when one fails, what this holds stays
 * as it was, and is still what is on the disk unless `mustLock` says otherwise. Printing it shows
 * no secret.
 */
export class OpenVault {
  readonly #place: Place;
  readonly #files: Files | undefined;
  #state: State;

  /** Use `createVault` or `openVault`. */
  constructor(place: Place, files: Files | undefined, state: State) {
    this.#place = place;
    this.#files = files;
    this.#state = state;
  }

  get id(): string {
    return this.#state.file.vault;
  }

  get generation(): number {
    return this.#state.file.generation;
  }

  get methods(): readonly Method[] {
    return this.#state.file.keys.map((key) => key.method);
  }

  /** The credentials and settings, which cannot be changed in place. */
  get contents(): VaultContents {
    return this.#state.contents;
  }

  /** The key that checks a method's proofs; undefined when the method is not set up. */
  proofKey(method: Method): KeyObject | undefined {
    return this.#state.proofKeys[this.methods.indexOf(method)];
  }

  /** Replaces the credentials and settings. */
  replaceContents(contents: VaultContents): void {
    this.#write({ contents: checkedContents(contents) });
  }

  /** Lets a Touch ID key open the vault, in the place of an earlier one. */
  addTouchId(touchId: GivenKeys): void {
    const { file, dataKey, proofKeys } = this.#state;
    const [password] = file.keys;
    const [passwordProofKey] = proofKeys as readonly [KeyObject];
    try {
      checkGiven(touchId);
      const entry: TouchIdEntry = {
        method: "touch-id",
        ...wrap(file.vault, dataKey, { method: "touch-id" }, touchId.wrapKey),
      };
      this.#write({
        keys: [password, entry],
        proofKeys: [passwordProofKey, touchId.proofKey],
        added: touchId.wrapKey,
      });
    } finally {
      touchId.wrapKey.fill(0);
    }
  }

  removeTouchId(): void {
    const { file, proofKeys } = this.#state;
    if (file.keys.length === 1) throw new VaultError("no-entry", "Touch ID is not set up.");
    this.#write({ keys: [file.keys[0]], proofKeys: proofKeys.slice(0, 1) });
  }

  /**
   * Changes the password, with a new data key. Touch ID is removed: its key is not here to
   * encrypt the new one with.
   */
  changePassword(password: GivenPassword): void {
    const { file } = this.#state;
    try {
      checkGiven(password);
      checkKdf(password.kdf);
      if (password.kdf.salt === file.keys[0].kdf.salt) {
        throw new VaultError("bad-input", "A new password needs a new salt.");
      }
      const dataKey = newDataKey();
      this.#write({
        keys: [wrapForPassword(file.vault, dataKey, password)],
        dataKey,
        proofKeys: [password.proofKey],
        added: password.wrapKey,
      });
    } finally {
      password.wrapKey.fill(0);
    }
  }

  #write(change: Partial<Next>): void {
    const { bytes, file, dataKey, proofKeys, contents } = this.#state;
    const { vault, generation, keys } = file;
    const next = { vault, keys, dataKey, proofKeys, contents, ...change };
    this.#state = write(this.#place, this.#files, bytes, { ...next, generation: generation + 1 });
  }
}

/** What a write puts in the file. */
interface Next extends Pick<State, "dataKey" | "proofKeys" | "contents"> {
  vault: string;
  generation: number;
  keys: VaultHeader["keys"];
  /** The wrap key of the last entry, when it is new, to try it before the old file is gone. */
  added?: Buffer | undefined;
}

function write(
  place: Place,
  files: Files | undefined,
  expected: Buffer | undefined,
  next: Next,
): State {
  const { vault, generation, keys, dataKey, proofKeys, contents, added } = next;
  const header: VaultHeader = { format: FORMAT, version: VERSION, vault, generation, keys };
  const file: VaultFile = { ...header, body: sealBody(header, dataKey, proofKeys, contents) };
  const bytes = vaultFileBytes(file);
  if (bytes.length > MAX_FILE_BYTES) {
    throw new VaultError("too-large", "The vault's file would be larger than 1 MiB.");
  }
  const verify = (written: Buffer) => {
    const back = parseVaultFile(written);
    openBody(back, dataKey);
    const entry = back.keys.at(-1) as KeyEntry;
    if (added && !unwrap(vault, entry, added)?.equals(dataKey)) {
      throw new VaultError("write-failed", "The new vault's file did not open with its new key.");
    }
  };
  replaceVault(place, { expected, bytes, verify }, files);
  return { bytes, file, dataKey, proofKeys, contents };
}

function newDataKey(): KeyObject {
  const bytes = randomBytes(DATA_KEY_BYTES);
  try {
    return createSecretKey(bytes);
  } finally {
    bytes.fill(0);
  }
}

function wrapForPassword(
  vault: string,
  dataKey: KeyObject,
  { kdf, wrapKey }: GivenPassword,
): PasswordEntry {
  const facts = { method: "password", kdf } as const;
  return { ...facts, ...wrap(vault, dataKey, facts, wrapKey) };
}

function wrap(
  vault: string,
  dataKey: KeyObject,
  facts: { method: Method; kdf?: Kdf },
  wrapKey: Buffer,
): { nonce: string; wrapped: string } {
  const plaintext = dataKey.export();
  try {
    const { nonce, data } = seal(wrapKey, entryAssociatedData(vault, facts), plaintext);
    return { nonce: encodeBase64url(nonce), wrapped: encodeBase64url(data) };
  } finally {
    plaintext.fill(0);
  }
}

function unwrap(vault: string, entry: KeyEntry, wrapKey: Buffer): KeyObject | undefined {
  const sealed = sealedFrom(entry.nonce, entry.wrapped);
  const bytes = unseal(wrapKey, entryAssociatedData(vault, entry), sealed);
  if (!bytes) return undefined;
  try {
    return createSecretKey(bytes);
  } finally {
    bytes.fill(0);
  }
}

/**
 * The body is the proof keys, 32 bytes each in the order of the file's `keys`, then the contents
 * in canonical JSON. The proof keys stay out of the JSON so that opening makes no string of them.
 */
function sealBody(
  header: VaultHeader,
  dataKey: KeyObject,
  proofKeys: readonly KeyObject[],
  { credentials, settings }: VaultContents,
): VaultFile["body"] {
  const parts = [
    ...proofKeys.map((key) => key.export()),
    Buffer.from(canonicalJson({ credentials, settings }), "utf8"),
  ];
  const plaintext = Buffer.concat(parts);
  try {
    const { nonce, data } = seal(dataKey, bodyAssociatedData(header), plaintext);
    return { nonce: encodeBase64url(nonce), data: encodeBase64url(data) };
  } finally {
    for (const secret of [...parts, plaintext]) secret.fill(0);
  }
}

function openBody(file: VaultFile, dataKey: KeyObject): Pick<State, "proofKeys" | "contents"> {
  const sealed = sealedFrom(file.body.nonce, file.body.data);
  const plaintext = unseal(dataKey, bodyAssociatedData(file), sealed);
  if (!plaintext) {
    throw new VaultError(
      "changed",
      "The vault's file was changed or damaged since it was written.",
    );
  }
  try {
    const start = file.keys.length * PROOF_KEY_BYTES;
    if (plaintext.length < start) throw unreadable("its body is too short");
    const proofKeys = file.keys.map((_, index) =>
      proofKeyFrom(plaintext.subarray(index * PROOF_KEY_BYTES, (index + 1) * PROOF_KEY_BYTES)),
    );
    try {
      const contents = checkedContents(JSON.parse(plaintext.toString("utf8", start)));
      return { proofKeys, contents };
    } catch {
      // An error of `JSON.parse` quotes the text, which holds credentials, so it stays here.
      throw unreadable("its body does not have the form of one");
    }
  } finally {
    plaintext.fill(0);
  }
}

function sealedFrom(nonce: string, data: string): Sealed {
  return { nonce: Buffer.from(nonce, "base64url"), data: Buffer.from(data, "base64url") };
}

/** A copy of the contents that cannot be changed, or an error that names no value. */
function checkedContents(value: unknown): VaultContents {
  if (!isPlainObject(value) || !hasExactly(value, ["credentials", "settings"])) {
    throw new VaultError("bad-input", "The vault holds credentials and settings, and only them.");
  }
  return Object.freeze({
    credentials: checkedValues(value.credentials, MIN_CREDENTIAL_LENGTH),
    settings: checkedValues(value.settings, 0),
  });
}

function checkedValues(value: unknown, least: number): Readonly<Record<string, string>> {
  if (!isPlainObject(value)) throw new VaultError("bad-input", "The vault's values have names.");
  const entries = Object.entries(value).map(([name, text]) => {
    if (!NAME.test(name) || name.length > MAX_NAME_LENGTH) {
      throw new VaultError("bad-input", "A name in the vault does not have the form of one.");
    }
    if (typeof text !== "string" || !text.isWellFormed()) {
      throw new VaultError("bad-input", `The value of ${name} is not text.`);
    }
    if ([...text].length < least) {
      throw new VaultError("bad-input", `The value of ${name} has fewer than ${least} characters.`);
    }
    return [name, text] as const;
  });
  return Object.freeze(Object.fromEntries(entries));
}

function checkGiven({ wrapKey, proofKey }: GivenKeys): void {
  checkWrapKey(wrapKey);
  if (proofKey.type !== "secret" || proofKey.symmetricKeySize !== PROOF_KEY_BYTES) {
    throw new VaultError("bad-input", `A proof key has ${PROOF_KEY_BYTES} bytes.`);
  }
  const bytes = proofKey.export();
  const same = bytes.equals(wrapKey);
  bytes.fill(0);
  // The proof key stays in memory while the vault is unlocked, so it must not open the file.
  if (same) throw new VaultError("bad-input", "The wrap key and the proof key are the same.");
}

function checkWrapKey(wrapKey: Buffer): void {
  if (wrapKey.length !== WRAP_KEY_BYTES) {
    throw new VaultError("bad-input", `A wrap key has ${WRAP_KEY_BYTES} bytes.`);
  }
}

function checkKdf(kdf: Kdf): void {
  const problem = kdfProblem(kdf);
  if (problem) throw new VaultError("bad-input", `The vault was not written: ${problem}.`);
}
