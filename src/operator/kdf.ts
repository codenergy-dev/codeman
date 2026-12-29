import { randomBytes } from "node:crypto";
import { decodeBase64url, encodeBase64url } from "./base64url.ts";
import { hasExactly, isPlainObject } from "./canonical.ts";

/** How a password becomes a key, as the vault's file and the broker's messages write it. */
export interface Kdf {
  readonly name: "argon2id";
  /** In blocks of 1 KiB. */
  readonly memory: number;
  readonly passes: number;
  readonly lanes: number;
  /** 16 random bytes, in base64url. */
  readonly salt: string;
}

export const SALT_BYTES = 16;

/** The vault's parameters for a new password. See docs/operator/vault.md#guessing-the-password. */
export const DEFAULT_KDF = { name: "argon2id", memory: 512 * 1024, passes: 3, lanes: 4 } as const;

/** What the core accepts, so that a changed file can neither weaken a key nor exhaust a computer. */
export const KDF_BOUNDS = {
  memory: [64 * 1024, 2 * 1024 * 1024],
  passes: [3, 10],
  lanes: [1, 8],
} as const;

/** The parameters for a new password, with a salt of its own. */
export function newKdf(): Kdf {
  return { ...DEFAULT_KDF, salt: encodeBase64url(randomBytes(SALT_BYTES)) };
}

/** Why a value is not a `Kdf` the core accepts; undefined if it is. It spends no memory. */
export function kdfProblem(value: unknown): string | undefined {
  if (!isPlainObject(value)) return "the parameters of Argon2id are not an object";
  if (!hasExactly(value, ["name", "memory", "passes", "lanes", "salt"])) {
    return "the parameters of Argon2id are not exactly name, memory, passes, lanes and salt";
  }
  if (value.name !== "argon2id") return "the key derivation is not argon2id";
  for (const name of ["memory", "passes", "lanes"] as const) {
    const [least, most] = KDF_BOUNDS[name];
    const number = value[name];
    if (!Number.isInteger(number) || (number as number) < least || (number as number) > most) {
      return `Argon2id's ${name} is not an integer from ${least} to ${most}`;
    }
  }
  if (typeof value.salt !== "string" || decodeBase64url(value.salt)?.length !== SALT_BYTES) {
    return `Argon2id's salt is not ${SALT_BYTES} bytes in base64url`;
  }
  return undefined;
}
