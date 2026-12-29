import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { inspect } from "node:util";
import { TestKeys, temporaryPlace } from "../testing/vaults.ts";
import { passwordKeys } from "./caller-keys.ts";
import { unseal } from "./cipher.ts";
import { mustLock, VaultError } from "./errors.ts";
import { KDF_BOUNDS, newKdf } from "./kdf.ts";
import type { Place } from "./place.ts";
import { computeProof, verifyProof } from "./proof.ts";
import { type Files, moveVaultAside, removeLeftovers } from "./storage.ts";
import {
  createVault,
  newVaultId,
  type OpenVault,
  openVault,
  readVaultHeader,
  type VaultContents,
} from "./vault.ts";
import { entryAssociatedData, parseVaultFile } from "./vault-file.ts";

const CONTENTS: VaultContents = {
  credentials: {
    "github.refresh-token": `ghr_${"planted-é".repeat(5)}`,
    runpod: "rpa_PLANTEDplantedPLANTEDplanted",
  },
  settings: { "github.account": "octocat" },
};

const names = (place: Place) => fs.readdirSync(place.directory).sort();
const mode = (path: string) => fs.lstatSync(path).mode & 0o777;

/** Without waiting for the disk, which takes milliseconds a write. The first test does wait. */
const files: Files = {
  ...fs,
  openSync: ((path: string, flags: number, mode?: number) =>
    fs.openSync(path, flags & ~fs.constants.O_SYNC, mode)) as typeof fs.openSync,
};

/** A vault with both methods and some contents, at generation 3. */
function fullVault(place: Place) {
  const password = new TestKeys();
  const touchId = new TestKeys();
  const vault = createVault(place, newVaultId(), password.password(), { files });
  vault.addTouchId(touchId.given());
  vault.replaceContents(CONTENTS);
  return { vault, password, touchId };
}

test("a vault is created empty, then opens with what it was given", (t) => {
  const place = temporaryPlace(t);
  assert.throws(() => openVault(place, "password", randomBytes(32)), { code: "missing" });
  const password = new TestKeys();
  const id = newVaultId();
  const created = createVault(place, id, password.password());
  assert.deepEqual([created.id, created.generation, created.methods], [id, 1, ["password"]]);
  assert.deepEqual(created.contents, { credentials: {}, settings: {} });

  created.replaceContents(CONTENTS);
  const header = readVaultHeader(place);
  assert.equal(header?.vault, id);
  assert.deepEqual(header?.keys[0].kdf, password.kdf);
  assert.ok(header && !("body" in header));

  const opened = openVault(place, "password", password.wrapKey());
  assert.deepEqual([opened.id, opened.generation], [id, 2]);
  assert.deepEqual(opened.contents, CONTENTS);
  assert.ok(opened.proofKey("password")?.equals(password.given().proofKey));
  assert.equal(opened.proofKey("touch-id"), undefined);
  assert.throws(() => openVault(place, "touch-id", randomBytes(32)), { code: "no-entry" });
});

test("P-9: the vault checks proofs of both methods with the keys inside it", (t) => {
  const place = temporaryPlace(t);
  const { password, touchId } = fullVault(place);
  const request = Buffer.from("[]");
  for (const [method, keys] of [
    ["password", password],
    ["touch-id", touchId],
  ] as const) {
    const key = openVault(place, method, keys.wrapKey()).proofKey(method);
    assert.ok(key);
    assert.ok(verifyProof(key, request, computeProof(keys.given().proofKey, request)));
  }
});

test("a wrap key is erased whether or not it opens the vault", (t) => {
  const place = temporaryPlace(t);
  const { password } = fullVault(place);
  const right = password.wrapKey();
  openVault(place, "password", right);
  const wrong = randomBytes(32);
  assert.throws(() => openVault(place, "password", wrong), {
    code: "wrong-key",
    message: "Wrong password, or a damaged file.",
  });
  const again = new TestKeys().password();
  assert.throws(() => createVault(place, newVaultId(), again), { code: "exists" });
  for (const key of [right, wrong, again.wrapKey]) assert.ok(key.every((byte) => byte === 0));
});

test("V-10: the password opens its vault in another Unicode form, and no other does", async (t) => {
  const place = temporaryPlace(t);
  const id = newVaultId();
  const kdf = { ...newKdf(), memory: KDF_BOUNDS.memory[0] };
  createVault(place, id, { kdf, ...(await passwordKeys("maçã única", kdf, id)) });
  const header = readVaultHeader(place);
  assert.ok(header);
  const keys = (password: string) => passwordKeys(password, header.keys[0].kdf, header.vault);
  openVault(place, "password", (await keys("maçã única".normalize("NFD"))).wrapKey);
  const wrong = await keys("maca unica");
  assert.throws(() => openVault(place, "password", wrong.wrapKey), { code: "wrong-key" });
});

test("V-1: the file shows no credential, name, setting or proof key, in any spelling", (t) => {
  const place = temporaryPlace(t);
  const { password, touchId } = fullVault(place);
  const file = fs.readFileSync(place.vault);
  const secrets = [
    ...Object.entries({ ...CONTENTS.credentials, ...CONTENTS.settings })
      .flat()
      .map((text) => Buffer.from(text)),
    password.proofBytes(),
    touchId.proofBytes(),
    password.wrapKey(),
    touchId.wrapKey(),
  ];
  for (const secret of secrets) {
    assert.ok(!file.includes(secret));
    for (const encoding of ["hex", "base64", "base64url"] as const) {
      assert.ok(!file.includes(secret.toString(encoding).replace(/=+$/, "")));
    }
  }
});

test("V-1: printing an open vault, or an error, shows no secret", (t) => {
  const { vault } = fullVault(temporaryPlace(t));
  const shown = `${inspect(vault, { showHidden: true, depth: 9 })}${JSON.stringify(vault)}`;
  assert.ok(!shown.includes("PLANTED") && !shown.includes("planted"));
  assert.throws(
    () => vault.replaceContents({ credentials: { runpod: "planted" }, settings: {} }),
    (error: Error) =>
      !inspect(error).includes('"planted"') && /runpod has fewer/.test(error.message),
  );
});

test("V-2: a vault with any byte changed, or cut or longer, opens with neither method", (t) => {
  const place = temporaryPlace(t);
  const { password, touchId } = fullVault(place);
  const good = fs.readFileSync(place.vault);
  const refused = (bytes: Buffer, what: string) => {
    fs.writeFileSync(place.vault, bytes);
    assert.throws(() => openVault(place, "password", password.wrapKey()), VaultError, what);
    assert.throws(() => openVault(place, "touch-id", touchId.wrapKey()), VaultError, what);
  };
  for (let at = 0; at < good.length; at += 1) {
    for (const bits of [0x01, 0x20, 0x80]) {
      const bytes = Buffer.from(good);
      bytes[at] = (bytes[at] ?? 0) ^ bits;
      refused(bytes, `byte ${at}, bits ${bits}`);
    }
    refused(good.subarray(0, at), `cut at ${at}`);
  }
  refused(Buffer.concat([good, Buffer.from("\n")]), "a line break");
  fs.writeFileSync(place.vault, good);
  openVault(place, "password", password.wrapKey());
});

test("V-2: entries, parameters and bodies of other copies do not mix", (t) => {
  const place = temporaryPlace(t);
  const { vault, password, touchId } = fullVault(place);
  const read = () => JSON.parse(fs.readFileSync(place.vault, "utf8"));
  const older = read();
  vault.replaceContents({ ...CONTENTS, settings: {} });
  const newer = read();
  const other = temporaryPlace(t);
  createVault(other, newVaultId(), password.password());
  const stranger = JSON.parse(fs.readFileSync(other.vault, "utf8"));
  const [entry, touch] = newer.keys;
  const mixes = {
    "an older body": { ...newer, body: older.body },
    "a generation": { ...newer, generation: 5 },
    "no Touch ID": { ...newer, keys: [entry] },
    "another vault's entry": { ...newer, keys: [stranger.keys[0], touch] },
    "another vault's ID": { ...newer, vault: stranger.vault },
    "more passes": { ...newer, keys: [{ ...entry, kdf: { ...entry.kdf, passes: 4 } }, touch] },
    "one entry's key in the other": {
      ...newer,
      keys: [{ ...entry, ...{ wrapped: touch.wrapped, nonce: touch.nonce } }, touch],
    },
  };
  const sorted = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(sorted)
      : typeof value === "object" && value
        ? Object.fromEntries(
            Object.entries(value)
              .sort(([a], [b]) => (a < b ? -1 : 1))
              .map(([key, item]) => [key, sorted(item)]),
          )
        : value;
  for (const [name, mix] of Object.entries(mixes)) {
    fs.writeFileSync(place.vault, JSON.stringify(sorted(mix)));
    // The form is right, so it is the encryption that refuses.
    assert.ok(readVaultHeader(place), name);
    const code = (error: VaultError) => error.code === "changed" || error.code === "wrong-key";
    assert.throws(() => openVault(place, "password", password.wrapKey()), code, name);
    if (name === "no Touch ID") continue;
    assert.throws(() => openVault(place, "touch-id", touchId.wrapKey()), code, name);
  }
});

test("V-4: each write has a new nonce and the next generation", (t) => {
  const place = temporaryPlace(t);
  const { vault } = fullVault(place);
  const nonces = new Set<string>();
  for (let generation = 4; generation < 14; generation += 1) {
    vault.replaceContents(CONTENTS);
    const file = JSON.parse(fs.readFileSync(place.vault, "utf8"));
    assert.equal(file.generation, generation);
    nonces.add(file.body.nonce);
  }
  assert.equal(nonces.size, 10);
});

test("V-4, V-7: a new password has a new salt and data key, and removes Touch ID", (t) => {
  const place = temporaryPlace(t);
  const { vault, password, touchId } = fullVault(place);
  const older = fs.readFileSync(place.vault);
  const next = new TestKeys();
  assert.throws(() => vault.changePassword({ ...next.password(), kdf: password.kdf }), {
    code: "bad-input",
    message: /new salt/,
  });
  vault.changePassword(next.password());
  assert.deepEqual(vault.methods, ["password"]);
  assert.equal(vault.proofKey("touch-id"), undefined);
  assert.ok(vault.proofKey("password")?.equals(next.given().proofKey));
  assert.throws(() => openVault(place, "password", password.wrapKey()), { code: "wrong-key" });
  assert.throws(() => openVault(place, "touch-id", touchId.wrapKey()), { code: "no-entry" });
  assert.deepEqual(openVault(place, "password", next.wrapKey()).contents, CONTENTS);

  // The old password still opens the old file, but not with the key of the new body.
  const dataKey = (bytes: Buffer, wrapKey: Buffer) => {
    const { vault: id, keys } = parseVaultFile(bytes);
    const sealed = {
      nonce: Buffer.from(keys[0].nonce, "base64url"),
      data: Buffer.from(keys[0].wrapped, "base64url"),
    };
    return unseal(wrapKey, entryAssociatedData(id, keys[0]), sealed);
  };
  const oldKey = dataKey(older, password.wrapKey());
  const newKey = dataKey(fs.readFileSync(place.vault), next.wrapKey());
  assert.ok(oldKey && newKey && !oldKey.equals(newKey), "the data key did not change");
  fs.writeFileSync(place.vault, older);
  assert.deepEqual(openVault(place, "password", password.wrapKey()).contents, CONTENTS);
});

test("a new Touch ID key replaces the earlier one, and Touch ID can be removed", (t) => {
  const place = temporaryPlace(t);
  const { vault, touchId: earlier, password } = fullVault(place);
  const touchId = new TestKeys();
  vault.addTouchId(touchId.given());
  assert.equal(vault.generation, 4);
  assert.deepEqual(vault.methods, ["password", "touch-id"]);
  assert.ok(vault.proofKey("touch-id")?.equals(touchId.given().proofKey));
  assert.ok(vault.proofKey("password")?.equals(password.given().proofKey));
  assert.throws(() => openVault(place, "touch-id", earlier.wrapKey()), { code: "wrong-key" });
  assert.deepEqual(openVault(place, "touch-id", touchId.wrapKey()).contents, CONTENTS);
  vault.removeTouchId();
  assert.throws(() => vault.removeTouchId(), { code: "no-entry" });
  assert.throws(() => openVault(place, "touch-id", touchId.wrapKey()), { code: "no-entry" });
  assert.deepEqual(openVault(place, "password", password.wrapKey()).contents, CONTENTS);
});

test("the vault refuses keys, names and values without their form", (t) => {
  const place = temporaryPlace(t);
  const { vault } = fullVault(place);
  const keys = new TestKeys();
  const wrapKey = keys.wrapKey();
  const same = { wrapKey: keys.proofBytes(), proofKey: keys.given().proofKey, kdf: keys.kdf };
  for (const given of [{ ...keys.password(), wrapKey: wrapKey.subarray(1) }, same]) {
    assert.throws(() => vault.changePassword(given), { code: "bad-input" });
  }
  const secret = "x".repeat(24);
  const refused: unknown[] = [
    { credentials: { runpod: "x".repeat(23) }, settings: {} },
    { credentials: { Runpod: secret }, settings: {} },
    { credentials: { "a..b": secret }, settings: {} },
    { credentials: JSON.parse(`{"__proto__":"${secret}"}`), settings: {} },
    { credentials: { runpod: 7 }, settings: {} },
    { credentials: {}, settings: { a: "\ud800" } },
    { credentials: {} },
    { credentials: {}, settings: {}, more: {} },
  ];
  for (const contents of refused) {
    assert.throws(() => vault.replaceContents(contents as VaultContents), { code: "bad-input" });
  }
  const large = { credentials: {}, settings: { a: "x".repeat(1024 * 1024) } };
  assert.throws(() => vault.replaceContents(large), { code: "too-large" });
  assert.equal(vault.generation, 3);
  assert.deepEqual(vault.contents, CONTENTS);
  assert.throws(() => {
    (vault.contents.credentials as Record<string, string>).runpod = secret;
  }, TypeError);
});

test("V-8: the file and its directory are the user's alone, and a wider one is refused", (t) => {
  const place = temporaryPlace(t);
  const umask = process.umask(0);
  let made: ReturnType<typeof fullVault>;
  try {
    made = fullVault(place);
  } finally {
    process.umask(umask);
  }
  const { vault, password } = made;
  const open = () => openVault(place, "password", password.wrapKey());
  assert.deepEqual([mode(place.directory), mode(place.vault)], [0o700, 0o600]);
  assert.deepEqual(names(place), ["vault.json"]);

  for (const wider of [0o640, 0o604, 0o620, 0o610]) {
    fs.chmodSync(place.vault, wider);
    assert.throws(open, { code: "unsafe-place", message: /chmod 600/ });
    assert.equal(mode(place.vault), wider);
  }
  assert.throws(() => vault.replaceContents(CONTENTS), { code: "replaced" });
  fs.chmodSync(place.vault, 0o600);

  fs.chmodSync(place.directory, 0o755);
  assert.throws(open, { code: "unsafe-place" });
  assert.throws(() => vault.replaceContents(CONTENTS), { code: "replaced" });
  assert.throws(() => removeLeftovers(place), { code: "unsafe-place" });
  assert.throws(() => moveVaultAside(place, new Date()), { code: "unsafe-place" });
  fs.chmodSync(place.directory, 0o700);

  const real = join(place.directory, "real.json");
  fs.renameSync(place.vault, real);
  fs.symlinkSync(real, place.vault);
  assert.throws(open, { code: "unsafe-place", message: /symbolic link/ });
  assert.throws(() => vault.replaceContents(CONTENTS), { code: "replaced" });
  fs.unlinkSync(place.vault);
  fs.mkdirSync(place.vault);
  assert.throws(open, { code: "unsafe-place", message: /not a file/ });
});

test("V-8: a file that becomes a link after its check is not followed", (t) => {
  const place = temporaryPlace(t);
  const { password } = fullVault(place);
  const real = join(place.directory, "real.json");
  const changing: Files = {
    ...files,
    openSync: ((path, ...rest) => {
      fs.renameSync(place.vault, real);
      fs.symlinkSync(real, place.vault);
      return fs.openSync(path, ...rest);
    }) as typeof fs.openSync,
  };
  assert.throws(
    () => openVault(place, "password", password.wrapKey(), { files: changing }),
    /ELOOP/,
  );
});

test("V-6: a write stops when the file on disk is not the one that was opened", (t) => {
  const place = temporaryPlace(t);
  const { vault, password } = fullVault(place);
  const good = fs.readFileSync(place.vault);
  const second = openVault(place, "password", password.wrapKey());
  second.replaceContents(CONTENTS);
  const otherPlace = temporaryPlace(t);
  fullVault(otherPlace);
  const others = {
    "a later generation": fs.readFileSync(place.vault),
    "another vault": fs.readFileSync(otherPlace.vault),
    "a damaged file": Buffer.concat([good, Buffer.from(" ")]),
    nothing: undefined,
  };
  for (const [name, bytes] of Object.entries(others)) {
    if (bytes) fs.writeFileSync(place.vault, bytes);
    else fs.unlinkSync(place.vault);
    assert.throws(
      () => vault.replaceContents(CONTENTS),
      (error: VaultError) => error.code === "replaced" && mustLock(error),
      name,
    );
    assert.deepEqual(names(place), bytes ? ["vault.json"] : [], name);
    if (bytes) assert.deepEqual(fs.readFileSync(place.vault), bytes, name);
  }
  assert.equal(vault.generation, 3);
});

test("V-6, V-11: a file put in place during a write is not overwritten", (t) => {
  const place = temporaryPlace(t);
  const { password } = fullVault(place);
  const other = Buffer.from("another program's file");
  // Writing the new file is the slow moment.
  const during = (path: string): Files => ({
    ...files,
    writeSync: ((descriptor: number, bytes: Buffer, offset: number, length: number) => {
      fs.writeFileSync(path, other, { mode: 0o600 });
      return fs.writeSync(descriptor, bytes, offset, length);
    }) as typeof fs.writeSync,
  });
  const vault = openVault(place, "password", password.wrapKey(), { files: during(place.vault) });
  assert.throws(() => vault.replaceContents(CONTENTS), { code: "replaced" });
  assert.deepEqual(fs.readFileSync(place.vault), other);

  const empty = temporaryPlace(t);
  const race = { files: during(empty.vault) };
  assert.throws(() => createVault(empty, newVaultId(), new TestKeys().password(), race), {
    code: "exists",
  });
  assert.deepEqual(fs.readFileSync(empty.vault), other);
  assert.deepEqual(names(empty), ["vault.json"]);
});

test("V-11, O-6: a file that does not open is kept, and a reset moves it aside", (t) => {
  const place = temporaryPlace(t);
  assert.throws(() => moveVaultAside(place, new Date()), { code: "missing" });
  const { password } = fullVault(place);
  const damaged = fs.readFileSync(place.vault).subarray(0, 100);
  fs.writeFileSync(place.vault, damaged);
  assert.throws(() => openVault(place, "password", password.wrapKey()), { code: "unreadable" });
  assert.throws(() => createVault(place, newVaultId(), password.password()), { code: "exists" });
  assert.deepEqual(fs.readFileSync(place.vault), damaged);

  const now = new Date("2026-12-29T17:08:52.123Z");
  const first = moveVaultAside(place, now);
  assert.equal(first, `${place.vault}.old-20261229T170852Z`);
  assert.deepEqual(fs.readFileSync(first), damaged);
  assert.equal(fs.existsSync(place.vault), false);

  // A second one in the same second does not replace the first.
  createVault(place, newVaultId(), password.password());
  const second = moveVaultAside(place, now);
  assert.equal(second, `${first}-2`);
  assert.deepEqual(fs.readFileSync(first), damaged);
  assert.throws(() => moveVaultAside(place, now), { code: "missing" });

  // Even a link to nothing is something there.
  fs.symlinkSync(join(place.directory, "nothing"), place.vault);
  assert.throws(() => createVault(place, newVaultId(), password.password()), { code: "exists" });
});

/** The end of the process at one call: from then on, no call does anything but free a descriptor. */
class Crash extends Error {}

/**
 * The calls to the file system, which stop at the `at`th since `armed`: before it, after it, or
 * halfway through a write.
 */
function crashing(at: number, moment: "before" | "half" | "after") {
  const state = { armed: false, count: 0, dead: false };
  const stopping = new Proxy(files, {
    get: (target, name: keyof Files) => {
      const call = target[name] as (...args: unknown[]) => unknown;
      return (...args: unknown[]) => {
        // A process that ends closes what it had open.
        if (state.dead && name === "closeSync") call(...args);
        if (state.dead) throw new Crash();
        if (state.armed) state.count += 1;
        if (!state.armed || state.count !== at) return call(...args);
        state.dead = true;
        if (moment === "after" || name === "closeSync") call(...args);
        else if (moment === "half" && name === "writeSync") {
          const [descriptor, bytes, offset, length] = args as [number, Buffer, number, number];
          call(descriptor, bytes, offset, Math.floor(length / 2));
        }
        throw new Crash();
      };
    },
  });
  return { stopping, state };
}

test("V-5: a write stopped at any call leaves the old file or the new one, whole", (t) => {
  const next = new TestKeys();
  const writes: Record<string, (vault: OpenVault) => void> = {
    contents: (vault) => vault.replaceContents({ ...CONTENTS, settings: { a: "new" } }),
    password: (vault) => vault.changePassword(next.password()),
    "Touch ID": (vault) => vault.removeTouchId(),
  };
  for (const [name, change] of Object.entries(writes)) {
    for (const moment of ["before", "half", "after"] as const) {
      const outcomes = new Set<string>();
      let finished = false;
      for (let at = 1; !finished; at += 1) {
        const place = temporaryPlace(t);
        const { password } = fullVault(place);
        const old = fs.readFileSync(place.vault);
        const { stopping, state } = crashing(at, moment);
        const what = `${name}, ${moment} call ${at}`;
        const opened = openVault(place, "password", password.wrapKey(), { files: stopping });
        state.armed = true;
        try {
          change(opened);
        } catch (error) {
          assert.ok(error instanceof VaultError, `${what}: ${error}`);
        }
        finished = !state.dead;

        const isOld = fs.readFileSync(place.vault).equals(old);
        outcomes.add(isOld ? "old" : "new");
        if (finished) assert.equal(isOld, false, what);
        const keys = !isOld && name === "password" ? next : password;
        removeLeftovers(place);
        assert.deepEqual(names(place), ["vault.json"], what);
        const after = openVault(place, "password", keys.wrapKey(), { files });
        assert.equal(after.generation, isOld ? 3 : 4, what);
        after.replaceContents(CONTENTS);
        assert.ok(at < 100, "the write never ends");
      }
      assert.deepEqual([...outcomes].sort(), ["new", "old"], `${name}, ${moment}`);
    }
  }
});

test("V-5: a creation stopped at any call leaves no vault, or a whole one", (t) => {
  for (const moment of ["before", "half", "after"] as const) {
    const outcomes = new Set<boolean>();
    let finished = false;
    for (let at = 1; !finished; at += 1) {
      const place = temporaryPlace(t);
      const password = new TestKeys();
      const { stopping, state } = crashing(at, moment);
      state.armed = true;
      try {
        createVault(place, newVaultId(), password.password(), { files: stopping });
      } catch (error) {
        assert.ok(error instanceof VaultError, `${moment} call ${at}: ${error}`);
      }
      finished = !state.dead;
      removeLeftovers(place);
      const created = fs.existsSync(place.vault);
      outcomes.add(created);
      if (!created) createVault(place, newVaultId(), password.password(), { files });
      assert.deepEqual(names(place), ["vault.json"]);
      openVault(place, "password", password.wrapKey());
    }
    assert.deepEqual([...outcomes].sort(), [false, true], moment);
  }
});

test("V-5: a write the system refuses leaves the vault usable, and no file behind", (t) => {
  const place = temporaryPlace(t);
  const { password } = fullVault(place);
  for (const name of ["openSync", "writeSync", "renameSync"] as const) {
    let full = false;
    const failing = {
      ...files,
      [name]: (...args: unknown[]) => {
        // The file on the disk still opens to be read.
        const reads = name === "openSync" && !((args[1] as number) & fs.constants.O_CREAT);
        if (full && !reads) throw Object.assign(new Error("planted"), { code: "ENOSPC" });
        return (files[name] as (...args: unknown[]) => unknown)(...args);
      },
    } as Files;
    const vault = openVault(place, "password", password.wrapKey(), { files: failing });
    const { generation } = vault;
    full = true;
    assert.throws(
      () => vault.replaceContents(CONTENTS),
      (error: VaultError) =>
        error.code === "write-failed" && !mustLock(error) && /ENOSPC/.test(error.message),
      name,
    );
    assert.deepEqual(names(place), ["vault.json"]);
    assert.equal(vault.generation, generation);
    full = false;
    vault.replaceContents(CONTENTS);
    assert.equal(vault.generation, generation + 1);
  }
});

test("V-5: a new file that does not read back as written never replaces the old one", (t) => {
  const place = temporaryPlace(t);
  const { password } = fullVault(place);
  const old = fs.readFileSync(place.vault);
  const changing: Files = {
    ...files,
    writeSync: ((descriptor: number, bytes: Buffer, offset: number, length: number) => {
      const damaged = Buffer.from(bytes);
      damaged[300] = (damaged[300] ?? 0) ^ 1;
      return fs.writeSync(descriptor, damaged, offset, length);
    }) as typeof fs.writeSync,
  };
  const vault = openVault(place, "password", password.wrapKey(), { files: changing });
  assert.throws(() => vault.replaceContents(CONTENTS), { code: "write-failed" });
  assert.deepEqual(fs.readFileSync(place.vault), old);
  assert.deepEqual(names(place), ["vault.json"]);
});

test("V-5: the new file is opened so that each write waits for the disk", (t) => {
  const place = temporaryPlace(t);
  const { password } = fullVault(place);
  const created: number[] = [];
  const watching: Files = {
    ...files,
    openSync: ((path: string, flags: number, mode?: number) => {
      if (flags & fs.constants.O_CREAT) created.push(flags);
      return files.openSync(path, flags, mode);
    }) as typeof fs.openSync,
  };
  openVault(place, "password", password.wrapKey(), { files: watching }).replaceContents(CONTENTS);
  assert.equal(created.length, 1);
  const { O_SYNC, O_EXCL, O_NOFOLLOW } = fs.constants;
  for (const flag of [O_SYNC, O_EXCL, O_NOFOLLOW]) assert.ok((created[0] ?? 0) & flag);
});

test("leftovers of a write are deleted, and nothing else is", (t) => {
  const place = temporaryPlace(t);
  fullVault(place);
  const leftover = `vault.json.new-${"0".repeat(32)}`;
  const kept = ["vault.json", "vault.json.new-mine", "vault.json.old-20261229T170852Z"];
  for (const name of [leftover, ...kept.slice(1)]) {
    fs.writeFileSync(join(place.directory, name), "x", { mode: 0o600 });
  }
  removeLeftovers(place);
  assert.deepEqual(names(place), kept);
});
