import * as crypto from "node:crypto";
import { decodeBase64url, encodeBase64url } from "./base64url.ts";
import { systemCode, VaultError } from "./errors.ts";
import { type Kdf, kdfProblem } from "./kdf.ts";
import { proofKeyFrom } from "./proof.ts";
import type { Method } from "./vault-file.ts";

/**
 * The side that has the password: the CLI and the app's child process. The broker never imports
 * this module, nor `password.ts`; a test checks it. It gets a wrap key and a proof key, and has
 * no use for what they come from. See docs/operator/security.md#from-the-password.
 */

const KEY_BYTES = 32;

/** What a password or a Touch ID key gives for one vault. */
export interface MethodKeys {
  /** Opens the vault's file. Erase it once it is sent. */
  wrapKey: Buffer;
  /** Makes proofs, and opens nothing. */
  proofKey: crypto.KeyObject;
}

/**
 * The keys of a password, by Argon2id. It takes the memory `kdf` says, after checking its bounds.
 * The rules for a new password are not checked here, since an old one must still open its vault.
 * A string cannot be erased: the caller drops the password as soon as this returns.
 */
export async function passwordKeys(password: string, kdf: Kdf, vault: string): Promise<MethodKeys> {
  const problem = kdfProblem(kdf);
  if (problem) throw new VaultError("bad-input", `The password was not used: ${problem}.`);
  if (!password.isWellFormed()) {
    throw new VaultError("bad-input", "The password is not valid Unicode text.");
  }
  vaultBytes(vault);
  const argon2 = argon2Of(crypto, process.version);
  const message = Buffer.from(password.normalize("NFC"), "utf8");
  try {
    const key = await new Promise<Buffer>((resolve, reject) => {
      const parameters = {
        message,
        nonce: decodeBase64url(kdf.salt) as Buffer,
        memory: kdf.memory,
        passes: kdf.passes,
        parallelism: kdf.lanes,
        tagLength: KEY_BYTES,
      };
      argon2("argon2id", parameters, (error, derived) => {
        if (error) reject(argon2Failed(error, kdf));
        else resolve(derived);
      });
    });
    return methodKeys(key, "password", vault);
  } finally {
    message.fill(0);
  }
}

/**
 * The wrap key and the proof key of a password key or a Touch ID key, by HKDF-SHA256. It erases
 * the key it is given. In the Mac app, Swift does this for Touch ID; this is the form it follows.
 */
export function methodKeys(key: Buffer, method: Method, vault: string): MethodKeys {
  try {
    if (key.length !== KEY_BYTES) {
      throw new VaultError("bad-input", `A key of the vault has ${KEY_BYTES} bytes.`);
    }
    const salt = vaultBytes(vault);
    const derive = (use: "wrap" | "proof") =>
      Buffer.from(
        crypto.hkdfSync("sha256", key, salt, `codeman vault ${use} v1 ${method}`, KEY_BYTES),
      );
    return { wrapKey: derive("wrap"), proofKey: proofKeyFrom(derive("proof")) };
  } finally {
    key.fill(0);
  }
}

/** The arguments that give the broker the keys of a new password, and not the password. */
export async function newPasswordArguments(
  password: string,
  kdf: Kdf,
  vault: string,
): Promise<Record<string, string | number>> {
  const { wrapKey, proofKey } = await passwordKeys(password, kdf, vault);
  const proof = proofKey.export();
  try {
    return {
      "kdf-memory": kdf.memory,
      "kdf-passes": kdf.passes,
      "kdf-lanes": kdf.lanes,
      "kdf-salt": kdf.salt,
      "wrap-key": encodeBase64url(wrapKey),
      "proof-key": encodeBase64url(proof),
    };
  } finally {
    wrapKey.fill(0);
    proof.fill(0);
  }
}

/** Node.js's Argon2, or an error that says what is missing. Node.js 24 has it since 24.7. */
export function argon2Of(
  module: { argon2?: typeof crypto.argon2 },
  version: string,
): typeof crypto.argon2 {
  if (typeof module.argon2 === "function") return module.argon2;
  throw new VaultError(
    "unsupported",
    `The vault needs Node.js 24.7 or later, for Argon2. This is Node.js ${version}.`,
  );
}

function argon2Failed(error: Error, kdf: Kdf): VaultError {
  return new VaultError(
    "unsupported",
    `Argon2id failed (${systemCode(error)}). It needs ${kdf.memory / 1024} MiB of free memory, and a Node.js built with it.`,
  );
}

function vaultBytes(vault: string): Buffer {
  const bytes = decodeBase64url(vault);
  if (bytes?.length !== 16) {
    throw new VaultError("bad-input", "The vault's ID is not 16 bytes in base64url.");
  }
  return bytes;
}
