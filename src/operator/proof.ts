import { createHmac, createSecretKey, type KeyObject, timingSafeEqual } from "node:crypto";
import { VaultError } from "./errors.ts";

/** What a proof covers, before the request's bytes. See docs/operator/security.md#what-a-proof-covers. */
const LABEL = Buffer.from("codeman proof v1\0", "utf8");
export const PROOF_KEY_BYTES = 32;

/**
 * The proof key in some bytes, which it erases: from then on the key is outside JavaScript's
 * memory, and printing it shows nothing.
 */
export function proofKeyFrom(bytes: Buffer): KeyObject {
  try {
    if (bytes.length !== PROOF_KEY_BYTES) {
      throw new VaultError("bad-input", `A proof key has ${PROOF_KEY_BYTES} bytes.`);
    }
    return createSecretKey(bytes);
  } finally {
    bytes.fill(0);
  }
}

/** The proof that the person agreed to a request: over its bytes as they were received. */
export function computeProof(proofKey: KeyObject, request: Uint8Array): Buffer {
  return createHmac("sha256", proofKey).update(LABEL).update(request).digest();
}

/** Whether a proof is the one for those bytes. Its time does not depend on where it differs. */
export function verifyProof(proofKey: KeyObject, request: Uint8Array, proof: Uint8Array): boolean {
  const expected = computeProof(proofKey, request);
  // Every proof has the same length, so telling a wrong length apart gives nothing away.
  return proof.length === expected.length && timingSafeEqual(proof, expected);
}
