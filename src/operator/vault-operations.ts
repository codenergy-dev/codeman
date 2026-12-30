import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { PLACE_CODES, placeCode, VaultError } from "./errors.ts";
import type { Form } from "./forms.ts";
import { KDF_BOUNDS, type Kdf, SALT_BYTES } from "./kdf.ts";
import { LOG_FIELDS, RECENT_LINES } from "./log.ts";
import type { Argument, Arguments, Context, Operation } from "./operations.ts";
import { PROOF_KEY_BYTES } from "./proof.ts";
import { moveVaultAside } from "./storage.ts";
import { createVault, type GivenKeys, type GivenPassword, readVaultHeader } from "./vault.ts";
import { VAULT_ID_BYTES } from "./vault-file.ts";

/** The operations on the vault. See docs/operator/security.md#operations-on-the-vault. */

/** Where Linux says what happens to a core dump. */
export const CORE_PATTERN = "/proc/sys/kernel/core_pattern";

const GENERATION: Form = { type: "integer", least: 1, most: Number.MAX_SAFE_INTEGER };
const ID: Form = { type: "bytes", length: VAULT_ID_BYTES };
/** Without the fraction, so what a person reads is never later than the lock. */
const TIME: Form = { type: "text", max: 20, pattern: /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ/ };
const SALT: Form = { type: "bytes", length: SALT_BYTES };
const KEY: Form = { type: "bytes", length: PROOF_KEY_BYTES };
const bounds = (name: keyof typeof KDF_BOUNDS): Form => {
  const [least, most] = KDF_BOUNDS[name];
  return { type: "integer", least, most };
};

/** The keys an interface made. They are secret: a proof covers them by their digests. */
const KEYS = {
  "wrap-key": { form: KEY, secret: true },
  "proof-key": { form: KEY, secret: true },
} as const satisfies Record<string, Argument>;

/** How a new password became those keys. */
const NEW_PASSWORD = {
  "kdf-memory": { form: bounds("memory"), technical: true },
  "kdf-passes": { form: bounds("passes"), technical: true },
  "kdf-lanes": { form: bounds("lanes"), technical: true },
  "kdf-salt": { form: SALT, technical: true },
  ...KEYS,
} as const satisfies Record<string, Argument>;

function givenKeys(args: Arguments): GivenKeys {
  return { wrapKey: args.bytes("wrap-key"), proofKey: args.proofKey("proof-key") };
}

function givenPassword(args: Arguments): GivenPassword {
  const kdf: Kdf = {
    name: "argon2id",
    memory: args.integer("kdf-memory"),
    passes: args.integer("kdf-passes"),
    lanes: args.integer("kdf-lanes"),
    salt: args.text("kdf-salt"),
  };
  return { ...givenKeys(args), kdf };
}

/** What an interface needs to make its keys, and what a person sees before unlocking. */
function status({ place, options, unlocked, locksAt, wait }: Context) {
  const dumps = pipesCoreDumps();
  try {
    const header = readVaultHeader(place, options);
    if (!header) return { state: "missing", dumps };
    const { vault, generation, keys } = header;
    return {
      state: unlocked ? "unlocked" : "locked",
      vault,
      generation,
      kdf: keys[0].kdf,
      methods: keys.map(({ method }) => method),
      ...(locksAt && { "locks-at": locksAt.toISOString().replace(/\.\d+/, "") }),
      ...(wait > 0 && { wait }),
      dumps,
    };
  } catch (error) {
    // A damaged file, or one in an unsafe place, is a state too: the person must hear of it.
    if (!(error instanceof VaultError)) throw error;
    const code = placeCode(error);
    return { state: "unusable", ...(code && { code }), problem: error.message, dumps };
  }
}

/** Whether Linux gives core dumps to a program, which `ulimit -c 0` does not stop. */
export function pipesCoreDumps(read: () => string = readCorePattern): boolean {
  try {
    return read().startsWith("|");
  } catch {
    // Only Linux has the file.
    return false;
  }
}

function readCorePattern(): string {
  return readFileSync(CORE_PATTERN, "utf8");
}

export const VAULT_OPERATIONS: readonly Operation[] = [
  {
    name: "status",
    class: "safe-read",
    arguments: {},
    facts: [],
    returns: {
      state: { type: "choice", of: ["missing", "locked", "unlocked", "unusable"] },
      code: { type: "choice", of: PLACE_CODES, optional: true },
      problem: { type: "text", max: 2000, optional: true },
      vault: { ...ID, optional: true },
      generation: { ...GENERATION, optional: true },
      kdf: {
        type: "object",
        fields: {
          name: { type: "choice", of: ["argon2id"] },
          memory: bounds("memory"),
          passes: bounds("passes"),
          lanes: bounds("lanes"),
          salt: SALT,
        },
        optional: true,
      },
      methods: {
        type: "list",
        of: { type: "choice", of: ["password", "touch-id"] },
        max: 2,
        optional: true,
      },
      "locks-at": { ...TIME, optional: true },
      wait: { type: "integer", least: 1, most: 60, optional: true },
      dumps: { type: "boolean" },
    },
    run: status,
  },
  {
    name: "log",
    class: "safe-read",
    arguments: {},
    facts: [],
    returns: {
      lines: { type: "list", of: { type: "object", fields: LOG_FIELDS }, max: RECENT_LINES },
    },
    run: ({ recentLog }) => ({ lines: recentLog() }),
  },
  {
    name: "vault.lock",
    class: "write",
    arguments: {},
    facts: [],
    returns: {},
    run: () => ({}),
    thenLock: "asked",
  },
  {
    // The vault stays locked: only a proof opens it.
    name: "vault.create",
    class: "write",
    arguments: { vault: { form: ID, technical: true }, ...NEW_PASSWORD },
    facts: [],
    returns: { generation: GENERATION },
    run: ({ place, options, unlocked, wrote }, args) => {
      // The file may be gone from the disk while its vault is still open here.
      if (unlocked) throw new VaultError("exists", "There is a vault already.");
      const { generation } = createVault(place, args.text("vault"), givenPassword(args), options);
      wrote(generation);
      return { generation };
    },
  },
  {
    // The broker opens the vault itself, since the key comes with the proof.
    name: "vault.unlock",
    class: "write",
    arguments: {},
    facts: [],
    returns: { generation: GENERATION, older: { type: "boolean" } },
    run: ({ vault, olderCopy }) => ({ generation: vault.generation, older: olderCopy }),
  },
  {
    name: "vault.change-password",
    class: "write",
    arguments: NEW_PASSWORD,
    facts: [],
    returns: { generation: GENERATION },
    run: ({ vault }, args) => {
      vault.changePassword(givenPassword(args));
      return { generation: vault.generation };
    },
  },
  {
    name: "vault.add-touch-id",
    class: "write",
    arguments: KEYS,
    facts: [],
    returns: { generation: GENERATION },
    run: ({ vault }, args) => {
      vault.addTouchId(givenKeys(args));
      return { generation: vault.generation };
    },
  },
  {
    name: "vault.remove-touch-id",
    class: "write",
    arguments: {},
    facts: [],
    returns: { generation: GENERATION },
    run: ({ vault }) => {
      vault.removeTouchId();
      return { generation: vault.generation };
    },
  },
  {
    // It only moves the file. The interface then asks for `vault.create`, with new keys.
    name: "vault.reset",
    class: "write",
    arguments: {},
    facts: [],
    returns: { file: { type: "text", max: 100 } },
    run: ({ place, options, now }) => ({
      file: basename(moveVaultAside(place, now(), options.files)),
    }),
    thenLock: "reset",
  },
];
