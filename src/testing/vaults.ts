import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { type Kdf, newKdf } from "../operator/kdf.ts";
import { type Place, placeIn } from "../operator/place.ts";
import { proofKeyFrom } from "../operator/proof.ts";
import type { GivenKeys, GivenPassword } from "../operator/vault.ts";

/**
 * A place for a vault in a temporary directory, deleted when the test ends. The operator's own
 * directory does not exist yet, as on a new computer. No test uses the user's real one.
 */
export function temporaryPlace(t: TestContext): Place {
  const parent = mkdtempSync(join(tmpdir(), "codeman-vault-"));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  return placeIn(join(parent, "Codeman"));
}

/** A method's keys that no password made. `wrapKey` is a new copy each time: the vault erases it. */
export class TestKeys {
  readonly #wrapKey = randomBytes(32);
  readonly #proofKey = randomBytes(32);
  readonly kdf: Kdf = newKdf();

  wrapKey(): Buffer {
    return Buffer.from(this.#wrapKey);
  }

  given(): GivenKeys {
    return { wrapKey: this.wrapKey(), proofKey: proofKeyFrom(Buffer.from(this.#proofKey)) };
  }

  password(): GivenPassword {
    return { ...this.given(), kdf: this.kdf };
  }

  /** The proof key's bytes, to look for them in a file. */
  proofBytes(): Buffer {
    return Buffer.from(this.#proofKey);
  }
}
