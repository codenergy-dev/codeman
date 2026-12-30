import assert from "node:assert/strict";
import { argon2Sync, createHmac, createSecretKey, hkdfSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { inspect } from "node:util";
import { argon2Of, methodKeys, passwordKeys } from "./caller-keys.ts";
import { seal, unseal } from "./cipher.ts";
import { VaultError } from "./errors.ts";
import { DEFAULT_KDF, KDF_BOUNDS, type Kdf, kdfProblem, newKdf } from "./kdf.ts";
import { computeProof, proofKeyFrom, verifyProof } from "./proof.ts";

const hex = (text: string) => Buffer.from(text.replaceAll(" ", ""), "hex");
const VAULT = "AAECAwQFBgcICQoLDA0ODw";
/** The cheapest parameters the core accepts: about 0.1 s. There is no way below them. */
const LEAST: Kdf = { ...newKdf(), memory: KDF_BOUNDS.memory[0], passes: KDF_BOUNDS.passes[0] };

test("Argon2id gives the published tag (RFC 9106, section 5.3)", () => {
  const tag = argon2Sync("argon2id", {
    message: Buffer.alloc(32, 1),
    nonce: Buffer.alloc(16, 2),
    secret: Buffer.alloc(8, 3),
    associatedData: Buffer.alloc(12, 4),
    memory: 32,
    passes: 3,
    parallelism: 4,
    tagLength: 32,
  });
  assert.deepEqual(tag, hex("0d640df58d78766c08c037a34a8b53c9d01ef0452d75b65eb52520e96b01e659"));
});

test("HKDF-SHA256 gives the published key (RFC 5869, appendix A.1)", () => {
  const key = hkdfSync(
    "sha256",
    Buffer.alloc(22, 0x0b),
    hex("000102030405060708090a0b0c"),
    hex("f0f1f2f3f4f5f6f7f8f9"),
    42,
  );
  assert.deepEqual(
    Buffer.from(key),
    hex("3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865"),
  );
});

test("HMAC-SHA256 gives the published code (RFC 4231, section 4.3)", () => {
  const code = createHmac("sha256", createSecretKey(Buffer.from("Jefe")))
    .update("what do ya want for nothing?")
    .digest();
  assert.deepEqual(code, hex("5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"));
});

test("AES-256-GCM opens the published ciphertext (McGrew and Viega, test case 16)", () => {
  const key = hex("feffe9928665731c6d6a8f9467308308".repeat(2));
  const associated = hex("feedfacedeadbeeffeedfacedeadbeefabaddad2");
  const sealed = {
    nonce: hex("cafebabefacedbaddecaf888"),
    data: hex(
      "522dc1f099567d07f47f37a32a84427d643a8cdcbfe5c0c97598a2bd2555d1aa" +
        "8cb08e48590dbb3da7b08b1056828838c5f61e6393ba7a0abcc9f662" +
        "76fc6ece0f4e1768cddf8853bb2d551b",
    ),
  };
  assert.deepEqual(
    unseal(key, associated, sealed),
    hex(
      "d9313225f88406e5a55909c5aff5269a86a7a9531534f7da2e4c303d8a318a72" +
        "1c3c0c95956809532fcf0e2449a6b525b16aedf5aa0de657ba637b39",
    ),
  );
});

test("V-3, V-4: a sealed text has a new nonce, and opens only whole", () => {
  const key = Buffer.alloc(32, 7);
  const associated = Buffer.from("facts");
  const plaintext = Buffer.from("a credential");
  const sealed = seal(key, associated, plaintext);
  assert.notDeepEqual(seal(key, associated, plaintext).nonce, sealed.nonce);
  assert.deepEqual(unseal(key, associated, sealed), plaintext);
  assert.equal(sealed.data.length, plaintext.length + 16);
  assert.equal(unseal(Buffer.alloc(32, 8), associated, sealed), undefined);
  assert.equal(unseal(key, Buffer.from("other"), sealed), undefined);
  // A tag cut short, down to none.
  for (let cut = 1; cut <= sealed.data.length; cut += 1) {
    const data = sealed.data.subarray(0, sealed.data.length - cut);
    assert.equal(unseal(key, associated, { ...sealed, data }), undefined);
  }
});

test("the keys of a method follow the design, as another implementation computed them", () => {
  // Computed with Python's hmac, so that Swift and TypeScript can be checked against the same.
  const expected = {
    password: {
      wrap: "4be28fcc44ec4080a331c48246a42a5f9040cc1d70733a3c8c4bd66fbf6f9b13",
      proofKey: "ead51737b442e952ea7c9586a7399288a63918afe20f8c2ac7e2a5ed001b3c3b",
      proof: "4b23f98815a60ce0f1832bd099ea21cbdea7aa53fde22fb1da58262f77190874",
    },
    "touch-id": {
      wrap: "a6fe53a3df8185002ce5a3079852d8c5e96ea8902d248f48e63622cfaaaa86c2",
      proofKey: "2ae1768d1e43c54c396d14890d7a138e6b7355b58a3d92746fdaeb8e489fa268",
      proof: "e23e94af3fff294f04d01bac8121ab5f06f51edcc8e01700ab383ef95afc5aba",
    },
  };
  const request = Buffer.from(`[["vault","${VAULT}"]]`);
  for (const method of ["password", "touch-id"] as const) {
    const key = Buffer.from(Array.from({ length: 32 }, (_, index) => index));
    const { wrapKey, proofKey } = methodKeys(key, method, VAULT);
    assert.equal(wrapKey.toString("hex"), expected[method].wrap);
    assert.equal(proofKey.export().toString("hex"), expected[method].proofKey);
    assert.equal(computeProof(proofKey, request).toString("hex"), expected[method].proof);
    assert.ok(
      key.every((byte) => byte === 0),
      "the key was not erased",
    );
  }
});

test("a key of another length is refused, and erased", () => {
  const key = Buffer.alloc(31, 1);
  assert.throws(() => methodKeys(key, "password", VAULT), VaultError);
  assert.ok(key.every((byte) => byte === 0));
  const proof = Buffer.alloc(33, 1);
  assert.throws(() => proofKeyFrom(proof), VaultError);
  assert.ok(proof.every((byte) => byte === 0));
  assert.throws(() => methodKeys(Buffer.alloc(32), "password", "AAEC"), /vault's ID/);
});

test("V-10: a password in another Unicode form gives the same keys", async () => {
  const composed = "uma maçã é boa";
  const decomposed = composed.normalize("NFD");
  assert.notEqual(composed, decomposed);
  const one = await passwordKeys(composed, LEAST, VAULT);
  const other = await passwordKeys(decomposed, LEAST, VAULT);
  assert.deepEqual(one.wrapKey, other.wrapKey);
  assert.ok(one.proofKey.equals(other.proofKey));

  const key = argon2Sync("argon2id", {
    message: Buffer.from(composed),
    nonce: Buffer.from(LEAST.salt, "base64url"),
    memory: LEAST.memory,
    passes: LEAST.passes,
    parallelism: LEAST.lanes,
    tagLength: 32,
  });
  assert.deepEqual(methodKeys(key, "password", VAULT).wrapKey, one.wrapKey);

  const upper = await passwordKeys(composed.toUpperCase(), LEAST, VAULT);
  assert.notDeepEqual(upper.wrapKey, one.wrapKey);
  await assert.rejects(passwordKeys("half a pair \ud800", LEAST, VAULT), /not valid Unicode/);
});

test("the vault's own parameters of Argon2id are the design's, and work", async () => {
  assert.deepEqual(DEFAULT_KDF, { name: "argon2id", memory: 524288, passes: 3, lanes: 4 });
  const kdf = newKdf();
  assert.notEqual(kdf.salt, newKdf().salt);
  assert.equal(kdfProblem(kdf), undefined);
  const { wrapKey } = await passwordKeys("a sentence only I know", kdf, VAULT);
  assert.equal(wrapKey.length, 32);
});

test("V-3: parameters of Argon2id out of bounds are refused before any memory is spent", async () => {
  const kdf = newKdf();
  const least = { ...kdf, memory: 65536, passes: 3, lanes: 1 };
  const most = { ...kdf, memory: 2097152, passes: 10, lanes: 8 };
  assert.equal(kdfProblem(least), undefined);
  assert.equal(kdfProblem(most), undefined);
  const refused: unknown[] = [
    { ...least, memory: 65535 },
    { ...least, passes: 2 },
    { ...least, lanes: 0 },
    { ...most, memory: 2097153 },
    { ...most, passes: 11 },
    { ...most, lanes: 9 },
    { ...kdf, memory: 524288.5 },
    { ...kdf, memory: "524288" },
    { ...kdf, name: "argon2i" },
    { ...kdf, salt: "AAEC" },
    { ...kdf, salt: `${kdf.salt}==` },
    { ...kdf, secret: "x" },
    { name: "argon2id", memory: 524288, passes: 3, lanes: 4 },
    null,
    [],
  ];
  for (const value of refused) {
    assert.notEqual(kdfProblem(value), undefined, JSON.stringify(value));
    await assert.rejects(passwordKeys("a password", value as Kdf, VAULT), /was not used/);
  }
});

test("an older Node.js is refused with what to do", () => {
  assert.throws(() => argon2Of({}, "v24.6.0"), {
    code: "unsupported",
    message: /Node\.js 24\.7 or later.*v24\.6\.0/,
  });
});

test("P-2, P-9: a proof is for one key and one request, to the byte", () => {
  const key = Buffer.alloc(32, 9);
  const { wrapKey, proofKey } = methodKeys(Buffer.from(key), "password", VAULT);
  const touchId = methodKeys(Buffer.from(key), "touch-id", VAULT);
  const request = Buffer.from(
    '[["vault","v"],["request","r"],["operation","vault.lock"],["class","write"],["expires","2027-01-04T12:02:00Z"]]',
  );
  const proof = computeProof(proofKey, request);
  assert.equal(verifyProof(proofKey, request, proof), true);
  for (let at = 0; at < request.length; at += 1) {
    const other = Buffer.from(request);
    other[at] = (other[at] ?? 0) ^ 1;
    assert.equal(verifyProof(proofKey, other, proof), false);
  }
  for (let at = 0; at < proof.length; at += 1) {
    const other = Buffer.from(proof);
    other[at] = (other[at] ?? 0) ^ 1;
    assert.equal(verifyProof(proofKey, request, other), false);
  }
  assert.equal(verifyProof(proofKey, request, Buffer.alloc(0)), false);
  assert.equal(verifyProof(proofKey, request, proof.subarray(0, 31)), false);
  assert.equal(verifyProof(proofKey, request, Buffer.concat([proof, Buffer.alloc(1)])), false);
  assert.equal(verifyProof(touchId.proofKey, request, proof), false);
  assert.equal(
    verifyProof(proofKey, request, computeProof(createSecretKey(wrapKey), request)),
    false,
  );
  // Without the label, the same key and bytes prove nothing.
  const bare = createHmac("sha256", proofKey).update(request).digest();
  assert.equal(verifyProof(proofKey, request, bare), false);
});

test("printing a proof key shows none of it", () => {
  const { proofKey } = methodKeys(Buffer.alloc(32, 9), "password", VAULT);
  const bytes = proofKey.export();
  const shown = `${inspect(proofKey, { showHidden: true, depth: 9 })}${JSON.stringify(proofKey)}`;
  assert.ok(!shown.includes(bytes.toString("hex")) && !shown.includes(bytes.toString("base64")));
});

test("the broker's side cannot reach the code that takes a password", () => {
  const reached = new Set<string>();
  const here = new URL("./", import.meta.url).href;
  const follow = (path: string, from = here) => {
    const { href } = new URL(path, from);
    const file = href.startsWith(here) ? `./${href.slice(here.length)}` : href;
    if (reached.has(file)) return;
    reached.add(file);
    const source = readFileSync(new URL(href), "utf8");
    // An import of types only is erased, and brings no code.
    for (const match of source.matchAll(
      /^(?:import|export)\s(?!type\b)(?:[^;]*?\sfrom\s)?"(\.[^"]+)"/gm,
    )) {
      follow(match[1] ?? "", href);
    }
  };
  follow("./broker-main.ts");
  for (const file of ["run", "broker", "vault", "storage", "proof", "doctor/operations"]) {
    assert.ok(reached.has(`./${file}.ts`), [...reached].join());
  }
  // Nor the interfaces' side, which computes proofs.
  for (const file of ["caller-keys", "password", "client", "request-reader"]) {
    assert.ok(!reached.has(`./${file}.ts`), file);
  }
  assert.ok(![...reached].some((file) => file.includes("cli/") || file.includes("sentences")));
});
