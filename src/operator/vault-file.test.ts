import assert from "node:assert/strict";
import { test } from "node:test";
import { type Canonical, canonicalJson } from "./canonical.ts";
import { newKdf } from "./kdf.ts";
import {
  bodyAssociatedData,
  entryAssociatedData,
  MAX_FILE_BYTES,
  parseVaultFile,
  type VaultFile,
  vaultFileBytes,
} from "./vault-file.ts";

const bytes = (length: number) => Buffer.alloc(length, 5).toString("base64url");
const password = {
  method: "password",
  kdf: { ...newKdf(), salt: bytes(16) },
  nonce: bytes(12),
  wrapped: bytes(48),
} as const;
const touchId = { method: "touch-id", nonce: bytes(12), wrapped: bytes(48) } as const;
const file: VaultFile = {
  format: "codeman-vault",
  version: 1,
  vault: bytes(16),
  generation: 42,
  keys: [password, touchId],
  body: { nonce: bytes(12), data: bytes(90) },
};

/** The file with some fields changed, written as canonical JSON. */
function changed(fields: Record<string, unknown>): Buffer {
  return Buffer.from(canonicalJson({ ...file, ...fields } as unknown as Canonical));
}

test("V-3: a file is read back as it was written", () => {
  assert.deepEqual(parseVaultFile(vaultFileBytes(file)), file);
  const alone: VaultFile = { ...file, keys: [password] };
  assert.deepEqual(parseVaultFile(vaultFileBytes(alone)), alone);
});

test("V-3: another format, version, field, method, length or parameter is refused", () => {
  const { wrapped: _, ...withoutWrapped } = touchId;
  const { kdf: __, ...withoutKdf } = password;
  const cases: Record<string, Record<string, unknown>> = {
    format: { format: "codeman-vault2" },
    "version 0": { version: 0 },
    "version as text": { version: "1" },
    "an unknown field": { comment: "x" },
    __proto__: JSON.parse('{"__proto__":"x"}'),
    "a short ID": { vault: bytes(15) },
    "generation 0": { generation: 0 },
    "a negative generation": { generation: -1 },
    "no key": { keys: [] },
    "keys that are not a list": { keys: { password } },
    "Touch ID alone": { keys: [touchId] },
    "Touch ID first": { keys: [touchId, password] },
    "two passwords": { keys: [password, password] },
    "two Touch IDs": { keys: [password, touchId, touchId] },
    "another method": { keys: [password, { ...touchId, method: "passkey" }] },
    "a field too many in a key": { keys: [{ ...password, hint: "x" }] },
    "a kdf for Touch ID": { keys: [password, { ...touchId, kdf: password.kdf }] },
    "a key without its wrapped": { keys: [password, withoutWrapped] },
    "a password without a kdf": { keys: [withoutKdf] },
    "little memory": { keys: [{ ...password, kdf: { ...password.kdf, memory: 1024 } }] },
    "too much memory": { keys: [{ ...password, kdf: { ...password.kdf, memory: 2 ** 22 } }] },
    "another kdf": { keys: [{ ...password, kdf: { ...password.kdf, name: "scrypt" } }] },
    "a short salt": { keys: [{ ...password, kdf: { ...password.kdf, salt: bytes(8) } }] },
    "a short tag on a key": { keys: [{ ...password, wrapped: bytes(47) }] },
    "a short nonce": { body: { ...file.body, nonce: bytes(8) } },
    "a body without a tag": { body: { ...file.body, data: bytes(15) } },
    "a field too many in the body": { body: { ...file.body, tag: bytes(4) } },
    "a body that is text": { body: "x" },
  };
  for (const [name, fields] of Object.entries(cases)) {
    // Spreading would set the prototype instead of a field.
    const text =
      name === "__proto__"
        ? Buffer.from(vaultFileBytes(file).toString().replace("{", '{"__proto__":"x",'))
        : changed(fields);
    assert.throws(() => parseVaultFile(text), { code: "unreadable" }, name);
  }
});

test("V-3: a newer version says to update Codeman, whatever else it has", () => {
  for (const text of [changed({ version: 2 }), changed({ version: 2, body: "x", extra: "y" })]) {
    assert.throws(() => parseVaultFile(text), { code: "newer", message: /Update Codeman/ });
  }
});

test("V-2: only the exact bytes that Codeman writes are accepted", () => {
  const text = vaultFileBytes(file).toString();
  const others = {
    "a space": text.replace(":", ": "),
    "a line break at the end": `${text}\n`,
    "a byte order mark": `\ufeff${text}`,
    "another order": JSON.stringify(file),
    "an escape": text.replace("codeman", "\\u0063odeman"),
    "a number's other form": text.replace(":42,", ":42.0,"),
    "a key twice": text.replace('"generation":42', '"generation":41,"generation":42'),
    "stray last bits": text.replace(/(BQUFBQUFBQUFBQUFBQUFBQ)"/, (part) =>
      part.replace('Q"', 'R"'),
    ),
    "a cut": text.slice(0, -1),
    nothing: "",
    "not JSON": "vault",
    "not an object": "[]",
    null: "null",
  };
  for (const [name, other] of Object.entries(others)) {
    assert.notEqual(other, text, name);
    assert.throws(() => parseVaultFile(Buffer.from(other)), { code: "unreadable" }, name);
  }
  const notUtf8 = Buffer.concat([Buffer.from(text), Buffer.from([0xff])]);
  assert.throws(() => parseVaultFile(notUtf8), { code: "unreadable", message: /UTF-8/ });
  assert.throws(() => parseVaultFile(Buffer.alloc(MAX_FILE_BYTES + 1, 32)), /larger than 1 MiB/);
  assert.throws(() => parseVaultFile(Buffer.from("[".repeat(MAX_FILE_BYTES))), /not JSON/);
});

test("V-2: the associated data has the label, a zero byte and the facts it protects", () => {
  const { memory, passes, lanes, salt } = password.kdf;
  assert.equal(
    entryAssociatedData(file.vault, password).toString(),
    `codeman vault key v1\0{"format":"codeman-vault","kdf":{"lanes":${lanes},"memory":${memory},"name":"argon2id","passes":${passes},"salt":"${salt}"},"method":"password","vault":"${file.vault}","version":1}`,
  );
  assert.equal(
    entryAssociatedData(file.vault, touchId).toString(),
    `codeman vault key v1\0{"format":"codeman-vault","method":"touch-id","vault":"${file.vault}","version":1}`,
  );
  const { body: _, ...header } = file;
  assert.equal(
    bodyAssociatedData(file).toString(),
    `codeman vault body v1\0${canonicalJson(header as unknown as Canonical)}`,
  );
});

test("an error never quotes the file", () => {
  const planted = "planted-7d1f";
  for (const text of [planted, `{"${planted}":1}`, vaultFileBytes(file).toString() + planted]) {
    assert.throws(
      () => parseVaultFile(Buffer.from(text)),
      (error: Error) => !`${error.message}${error.stack}${error.cause}`.includes(planted),
    );
  }
});
