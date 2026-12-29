import { createCipheriv, createDecipheriv, type KeyObject, randomBytes } from "node:crypto";

const ALGORITHM = "aes-256-gcm";
export const NONCE_BYTES = 12;
export const TAG_BYTES = 16;

export interface Sealed {
  /** Random, and new at each call: the caller cannot choose it, so it cannot repeat one. */
  nonce: Buffer;
  /** The ciphertext, then its tag. */
  data: Buffer;
}

/** Encrypts with AES-256-GCM, and authenticates `associated` with it. */
export function seal(key: KeyObject | Buffer, associated: Buffer, plaintext: Buffer): Sealed {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, nonce, { authTagLength: TAG_BYTES });
  cipher.setAAD(associated);
  return {
    nonce,
    data: Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]),
  };
}

/** The plaintext, which the caller erases; undefined if anything differs from what was sealed. */
export function unseal(
  key: KeyObject | Buffer,
  associated: Buffer,
  { nonce, data }: Sealed,
): Buffer | undefined {
  if (nonce.length !== NONCE_BYTES || data.length < TAG_BYTES) return undefined;
  const end = data.length - TAG_BYTES;
  const decipher = createDecipheriv(ALGORITHM, key, nonce, { authTagLength: TAG_BYTES });
  decipher.setAAD(associated);
  decipher.setAuthTag(data.subarray(end));
  const plaintext = decipher.update(data.subarray(0, end));
  try {
    decipher.final();
    return plaintext;
  } catch {
    plaintext.fill(0);
    return undefined;
  }
}
