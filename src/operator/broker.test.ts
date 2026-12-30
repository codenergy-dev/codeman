import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import {
  CONTENTS,
  keyArguments,
  type Message,
  passwordArguments,
  TestBroker,
  type TestBrokerOptions,
} from "../testing/operator.ts";
import { PLANTED } from "../testing/operator-operations.ts";
import { SPELLINGS } from "../testing/planted.ts";
import { TestKeys, temporaryPlace } from "../testing/vaults.ts";
import { encodeBase64url } from "./base64url.ts";
import { GRACE_MS } from "./broker.ts";
import { VaultError } from "./errors.ts";
import type { LogFiles } from "./log.ts";
import type { Arguments, Context } from "./operations.ts";
import { computeProof, proofKeyFrom } from "./proof.ts";
import { createVault, newVaultId, openVault } from "./vault.ts";
import { pipesCoreDumps, VAULT_OPERATIONS } from "./vault-operations.ts";

const start = (t: TestContext, options?: TestBrokerOptions) =>
  new TestBroker(temporaryPlace(t), options);
const code = ({ error }: Message) => error?.code;
const READ = { repository: ["one", "two"], run: "17" };
const KEY = "rpa_another-planted-credential";
const MINUTE = 60_000;

test("O-2: while the vault is locked, only status and log are read", async (t) => {
  const operator = start(t);
  const caller = operator.caller();
  const { result } = await caller.ask("status");
  const header = JSON.parse(fs.readFileSync(operator.place.vault, "utf8"));
  assert.deepEqual(result, {
    state: "locked",
    vault: header.vault,
    generation: 3,
    kdf: operator.password.kdf,
    methods: ["password", "touch-id"],
    dumps: pipesCoreDumps(),
  });
  assert.ok((await caller.ask("log")).result);
  assert.equal(code(await caller.ask("test.safe")), "locked");
  assert.equal(code(await caller.ask("test.read", READ)), "locked");
  assert.equal(code(await caller.ask("vault.remove-touch-id")), "locked");
  assert.deepEqual(operator.world.runs, {});

  const { error, result: opened } = await caller.unlock("password", operator.password.given());
  assert.equal(error, undefined);
  assert.deepEqual(opened, { generation: 3, older: false });
  assert.deepEqual((await caller.ask("test.safe")).result, { text: "3" });
  // An unlock opens the safe reads for every connection, as its text says.
  assert.ok((await operator.caller().ask("test.safe")).result);
  assert.equal((await caller.ask("status")).result?.state, "unlocked");
});

test("status says that there is no vault, or that it cannot be used", async (t) => {
  const operator = start(t, { vault: false });
  const caller = operator.caller();
  assert.deepEqual((await caller.ask("status")).result, {
    state: "missing",
    dumps: pipesCoreDumps(),
  });
  assert.equal(code(await caller.ask("vault.unlock")), "failed");
  fs.writeFileSync(operator.place.vault, "damaged", { mode: 0o600 });
  const { result } = await caller.ask("status");
  assert.equal(result?.state, "unusable");
  assert.match(String(result?.problem), /cannot be read/);
  assert.equal(result?.code, "unreadable");
  fs.chmodSync(operator.place.vault, 0o644);
  assert.equal((await caller.ask("status")).result?.code, "unsafe-place");
});

test("T-12: status says when the vault locks, and only a proof makes it later", async (t) => {
  const operator = start(t);
  let changes = 0;
  operator.changed = () => {
    changes += 1;
  };
  const caller = await operator.unlocked();
  const locksAt = async () => (await caller.ask("status")).result?.["locks-at"];
  assert.equal(await locksAt(), "2027-01-04T12:15:00Z");
  operator.pass(5 * MINUTE + 300);
  await caller.ask("test.safe");
  assert.equal(await locksAt(), "2027-01-04T12:15:00Z");
  assert.equal(changes, 1);
  // It wrote nothing, and yet the app has another time to show.
  await caller.run("test.read", READ, operator.password.given());
  assert.equal(await locksAt(), "2027-01-04T12:20:00Z");
  assert.equal(changes, 2);
  operator.pass(15 * MINUTE - 1000);
  assert.equal(operator.hasEnded, false);
  operator.pass(1000);
  await operator.ended;
});

test("B-8: status says how long to wait after wrong proofs", async (t) => {
  const operator = start(t);
  const caller = operator.caller();
  const wait = async () => (await caller.ask("status")).result?.wait;
  for (let tries = 0; tries < 4; tries += 1) {
    await caller.unlock("password", new TestKeys().given());
    assert.equal(await wait(), undefined);
  }
  for (const seconds of [1, 2, 4]) {
    await caller.unlock("password", new TestKeys().given());
    assert.equal(await wait(), seconds);
    operator.pass(seconds * 1000);
    assert.equal(await wait(), undefined);
  }
  await caller.unlock("password", operator.password.given());
  assert.equal(await wait(), undefined);
});

test("status knows when Linux gives core dumps to a program", () => {
  assert.equal(
    pipesCoreDumps(() => "|/usr/share/apport/apport %p"),
    true,
  );
  assert.equal(
    pipesCoreDumps(() => "core\n"),
    false,
  );
  assert.equal(
    pipesCoreDumps(() => {
      throw new Error("no such file");
    }),
    false,
  );
});

test("O-3: nothing but a safe read runs without an accepted proof", async (t) => {
  const operator = start(t);
  const caller = await operator.unlocked();
  const calls: [string, Record<string, unknown>][] = [
    ["test.read", READ],
    ["test.replace", { service: "runpod", key: KEY }],
    ["test.spend", {}],
    ["vault.change-password", passwordArguments(new TestKeys())],
    ["vault.add-touch-id", keyArguments(new TestKeys())],
    ["vault.remove-touch-id", {}],
  ];
  for (const [op, args] of calls) {
    const other = operator.caller();
    const { request, result } = await other.ask(op, args);
    assert.ok(request && result === undefined, op);
    other.leave();
  }
  assert.deepEqual(operator.world.runs, {});
  assert.equal((await caller.ask("status")).result?.generation, 3);
  // With a proof, each class runs.
  for (const [op, args] of calls.slice(0, 3)) {
    assert.ok((await caller.run(op, args, operator.password.given())).result, op);
    assert.equal(operator.world.runs[op], 1);
  }
});

test("O-5, P-16: a wrong argument is refused before any request, or fact, is written", async (t) => {
  const operator = start(t);
  const caller = await operator.unlocked();
  let facts = 0;
  operator.world.onFact = () => {
    facts += 1;
  };
  const wrong: [string, Record<string, unknown>][] = [
    ["test.read", { ...READ, planted: "planted" }],
    ["test.read", { ...READ, run: 17 }],
    ["test.note", { note: "x".repeat(201) }],
    ["test.note", { note: "half of a pair: \ud800" }],
    ["test.replace", { service: "runpod", key: "\udfffplanted" }],
  ];
  for (const [op, args] of wrong) {
    const answer = await caller.ask(op, args);
    assert.equal(code(answer), "bad-arguments", op);
    assert.ok(!JSON.stringify(answer).includes("planted"));
  }
  assert.equal(facts, 0);
  assert.equal(code(await caller.ask("test.planted")), "unknown-operation");
});

test("O-6: a vault is created once, and a reset moves its file aside", async (t) => {
  const operator = start(t, { vault: false });
  const caller = operator.caller();
  const first = new TestKeys();
  const create = (keys: TestKeys) => ({ vault: newVaultId(), ...passwordArguments(keys) });
  assert.deepEqual((await caller.ask("vault.create", create(first))).result, { generation: 1 });
  // Creating it does not unlock it: only a proof does.
  assert.equal((await caller.ask("status")).result?.state, "locked");
  const bytes = fs.readFileSync(operator.place.vault);
  const again = await caller.ask("vault.create", create(new TestKeys()));
  assert.deepEqual([code(again), again.error?.message], ["failed", "There is a vault already."]);
  assert.deepEqual(fs.readFileSync(operator.place.vault), bytes);
  await caller.unlock("password", first.given());
  assert.equal(code(await caller.ask("vault.create", create(new TestKeys()))), "failed");

  const { result } = await caller.ask("vault.reset");
  assert.equal(result?.file, "vault.json.old-20270104T120000Z");
  assert.deepEqual(fs.readFileSync(join(operator.place.directory, String(result?.file))), bytes);
  assert.equal(fs.existsSync(operator.place.vault), false);
  await operator.ended;
});

test("P-1, P-2: a proof is for one operation, its arguments, its facts and its number", async (t) => {
  const operator = start(t);
  const caller = await operator.unlocked();
  const { proofKey } = operator.password.given();
  /** Sends for one request the proof of other bytes. */
  const swapped = async (bytes: (real: Buffer) => Buffer) => {
    const asked = await caller.request("test.read", READ);
    const proof = encodeBase64url(computeProof(proofKey, bytes(asked.bytes)));
    return caller.message({ confirm: asked.read.number, method: "password", proof });
  };
  const other = operator.caller();
  const spend = await other.request("test.spend");
  const changes: Record<string, (real: Buffer) => Buffer> = {
    "another operation's request": () => spend.bytes,
    "another vault": (real) => edit(real, 0, encodeBase64url(Buffer.alloc(16))),
    "another number": (real) => edit(real, 1, encodeBase64url(Buffer.alloc(32))),
    "another operation": (real) => edit(real, 2, "test.spend"),
    "another class": (real) => edit(real, 3, "safe-read"),
    "a later expiry": (real) => edit(real, 4, "2027-01-04T12:03:00Z"),
    "another argument": (real) => edit(real, 6, "three"),
    "another fact": (real) => edit(real, 8, "someone"),
  };
  for (const [name, change] of Object.entries(changes)) {
    assert.equal(code(await swapped(change)), "not-confirmed", name);
    // A right one in between, so that the attempts are not slowed down.
    assert.equal(code(await swapped((real) => real)), undefined, name);
  }
  assert.equal(operator.world.runs["test.read"], Object.keys(changes).length);
  assert.equal(operator.world.runs["test.spend"], undefined);
});

/** A request's bytes with the value of one pair changed. */
function edit(bytes: Buffer, index: number, value: string): Buffer {
  const pairs = JSON.parse(bytes.toString("utf8"));
  assert.notEqual(pairs[index][1], value);
  pairs[index][1] = value;
  return Buffer.from(JSON.stringify(pairs));
}

test("P-2, P-15: the request says exactly what the security page says", async (t) => {
  const operator = start(t);
  const caller = await operator.unlocked();
  const { bytes } = await caller.request("test.read", READ);
  const pairs = JSON.parse(bytes.toString("utf8"));
  const { vault } = JSON.parse(fs.readFileSync(operator.place.vault, "utf8"));
  assert.match(pairs[1][1], /^[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(pairs, [
    ["vault", vault],
    ["request", pairs[1][1]],
    ["operation", "test.read"],
    ["class", "sensitive-read"],
    ["expires", "2027-01-04T12:02:00Z"],
    ["arg.repository.1", "one"],
    ["arg.repository.2", "two"],
    ["arg.run", "17"],
    ["fact.account", "octocat"],
  ]);

  const key = "é😀-planted-credential-0123456789";
  const other = operator.caller();
  const secret = await other.request("test.replace", { key, service: "runpod" });
  assert.ok(!secret.bytes.includes("planted"));
  assert.deepEqual(secret.read.rest, [
    ["arg.service", "runpod"],
    ["arg.key.length", String([...key].length)],
    ["arg.key.sha256", createHash("sha256").update(key).digest("base64url")],
    ["fact.account", "octocat"],
  ]);
  // Another value has other bytes, so a proof for one is not good for the other.
  const changed = await operator.caller().request("test.replace", { key: `${key}!`, service: "a" });
  assert.notDeepEqual(changed.read.rest[2], secret.read.rest[2]);
  assert.ok((await other.confirm(secret, "password", operator.password.given())).result);
  assert.equal(operator.world.last, key);
});

test("P-3: a request is spent by its first answer, right or wrong", async (t) => {
  const operator = start(t);
  const caller = await operator.unlocked();
  const keys = operator.password;
  const twice = await caller.request("test.read", READ);
  const answers = await Promise.all([
    caller.confirm(twice, "password", keys.given()),
    caller.confirm(twice, "password", keys.given()),
  ]);
  assert.deepEqual(answers.map(code), [undefined, "expired"]);
  assert.equal(operator.world.runs["test.read"], 1);
  assert.equal(code(await caller.confirm(twice, "password", keys.given())), "expired");

  const wrong = await caller.request("test.read", READ);
  assert.equal(
    code(await caller.confirm(wrong, "password", new TestKeys().given())),
    "not-confirmed",
  );
  assert.equal(code(await caller.confirm(wrong, "password", keys.given())), "expired");
  assert.equal(operator.world.runs["test.read"], 1);
});

test("P-4: a request lasts two minutes, by the clock that nobody can set", async (t) => {
  const operator = start(t);
  const caller = await operator.unlocked();
  const inTime = await caller.request("test.read", READ);
  operator.pass(2 * MINUTE);
  assert.ok((await caller.confirm(inTime, "password", operator.password.given())).result);
  const late = await caller.request("test.read", READ);
  operator.pass(2 * MINUTE - 1000);
  // Between two ticks, so the confirmation itself must notice.
  operator.clock.pass(1001);
  assert.equal(code(await caller.confirm(late, "password", operator.password.given())), "expired");
  // An old one no longer keeps its place, and setting the clock back revives none.
  const old = await caller.request("test.read", READ);
  operator.pass(2 * MINUTE);
  operator.clock.pass(1);
  operator.clock.passOnly("wall", -10 * MINUTE);
  await caller.request("test.read", READ);
  assert.equal(code(await caller.confirm(old, "password", operator.password.given())), "expired");
  assert.equal(operator.world.runs["test.read"], 1);
});

test("P-5: only the connection that asked can answer, and its requests end with it", async (t) => {
  const operator = start(t);
  const caller = await operator.unlocked();
  const other = operator.caller();
  const asked = await caller.request("test.read", READ);
  const { password } = operator;
  assert.equal(code(await other.confirm(asked, "password", password.given())), "expired");
  // The attempt of the other did not spend it.
  assert.ok((await caller.confirm(asked, "password", password.given())).result);

  const left = await caller.request("test.read", READ);
  caller.leave();
  assert.equal(code(await other.confirm(left, "password", password.given())), "expired");
  assert.equal(operator.world.runs["test.read"], 1);
  assert.deepEqual(
    operator
      .lines()
      .filter(({ outcome }) => outcome === "cancelled")
      .map((line) => [line.operation, line.code]),
    [["test.read", "closed"]],
  );
});

test("P-5: a connection has one request at a time", async (t) => {
  const operator = start(t);
  const caller = await operator.unlocked();
  const [first, second] = await Promise.all([
    caller.ask("test.read", READ),
    caller.ask("test.spend"),
  ]);
  assert.ok(first.request);
  assert.equal(code(second), "busy");
  assert.equal(code(await caller.ask("test.spend")), "busy");
  // Safe reads go on, and so do the other connections.
  assert.ok((await caller.ask("test.safe")).result);
  assert.ok((await operator.caller().ask("test.spend")).request);
});

test("P-6: a new password or a replaced credential drops every waiting request", async (t) => {
  const operator = start(t);
  const caller = await operator.unlocked();
  const others = [operator.caller(), operator.caller()] as const;
  const { password } = operator;
  const waiting = async () => [
    await others[0].request("test.read", READ),
    await others[1].request("test.spend"),
  ];
  const next = new TestKeys();
  const changes: [string, Record<string, unknown>, TestKeys][] = [
    ["test.replace", { service: "runpod", key: KEY }, password],
    ["vault.remove-touch-id", {}, password],
    ["vault.change-password", passwordArguments(next), password],
  ];
  for (const [op, args, keys] of changes) {
    const requests = await waiting();
    assert.ok((await caller.run(op, args, keys.given())).result, op);
    for (const [index, asked] of requests.entries()) {
      const other = others[index] as (typeof others)[0];
      const after = op === "vault.change-password" ? next : keys;
      assert.equal(code(await other.confirm(asked, "password", after.given())), "expired", op);
    }
  }
  assert.equal(operator.world.runs["test.read"], undefined);
  // A request whose facts are read while the vault changes is not written either.
  operator.world.onFact = async () => {
    operator.world.onFact = () => {};
    const change = { service: "runpod", key: `${KEY}-2` };
    assert.ok((await caller.run("test.replace", change, next.given())).result);
  };
  assert.equal(code(await others[0].ask("test.read", READ)), "changed");
});

test("P-6: locking drops every waiting request, that of an unlock included", async (t) => {
  const operator = start(t);
  const caller = await operator.unlocked();
  const other = operator.caller();
  const asked = await other.request("test.read", READ);
  const unlock = await caller.request("vault.unlock");
  assert.deepEqual((await operator.caller().ask("vault.lock")).result, {});
  assert.equal(code(await other.confirm(asked, "password", operator.password.given())), "locked");
  const key = encodeBase64url(operator.password.wrapKey());
  const answer = await caller.confirm(unlock, "password", operator.password.given(), { key });
  assert.equal(code(answer), "locked");
  await operator.ended;
  assert.deepEqual(operator.world.runs, {});
});

test("P-7: a confirmation that carries anything more is refused, and spends nothing", async (t) => {
  const operator = start(t);
  const caller = await operator.unlocked();
  const asked = await caller.request("test.read", READ);
  const { password } = operator;
  const extras = [
    { op: "test.spend" },
    { args: { ...READ, run: "18" } },
    { request: encodeBase64url(asked.bytes) },
    { operation: "test.read" },
  ];
  for (const extra of extras) {
    const answer = await caller.confirm(asked, "password", password.given(), extra);
    assert.equal(code(answer), "bad-message", JSON.stringify(extra));
  }
  // What runs is what the broker kept.
  assert.ok((await caller.confirm(asked, "password", password.given())).result);
  assert.deepEqual(operator.world.last, [["one", "two"], "17"]);
  // The key of the file is only for an unlock, and an unlock needs it.
  const key = encodeBase64url(password.wrapKey());
  const read = await caller.request("test.read", READ);
  assert.equal(
    code(await caller.confirm(read, "password", password.given(), { key })),
    "bad-message",
  );
  const unlock = await caller.request("vault.unlock");
  assert.equal(code(await caller.confirm(unlock, "password", password.given())), "bad-message");
  assert.equal(operator.world.runs["test.read"], 1);
});

test("P-8: a fact that changed since the request makes the broker refuse", async (t) => {
  const operator = start(t);
  const caller = await operator.unlocked();
  const args = { service: "runpod", key: KEY };
  const asked = await caller.request("test.replace", args);
  operator.world.account = "someone-else";
  const answer = await caller.confirm(asked, "password", operator.password.given());
  assert.equal(code(answer), "changed");
  assert.equal(operator.world.runs["test.replace"], undefined);
  const again = await caller.request("test.replace", args);
  assert.deepEqual(again.read.rest.at(-1), ["fact.account", "someone-else"]);
  assert.ok((await caller.confirm(again, "password", operator.password.given())).result);
});

test("P-9: the proof keys of both methods prove, and the wrap keys do not", async (t) => {
  const operator = start(t);
  const caller = await operator.unlocked();
  for (const [method, keys] of [
    ["password", operator.password],
    ["touch-id", operator.touchId],
  ] as const) {
    const right = await caller.request("test.read", READ);
    assert.ok((await caller.confirm(right, method, keys.given())).result, method);
    const wrapped = { wrapKey: keys.wrapKey(), proofKey: proofKeyFrom(keys.wrapKey()) };
    const wrong = await caller.request("test.read", READ);
    assert.equal(code(await caller.confirm(wrong, method, wrapped)), "not-confirmed", method);
    // Each key is of its own method.
    const other = method === "password" ? "touch-id" : "password";
    const mixed = await caller.request("test.read", READ);
    assert.equal(code(await caller.confirm(mixed, other, keys.given())), "not-confirmed", method);
    assert.ok((await caller.run("test.read", READ, operator.password.given())).result);
  }
});

test("P-9: an unlock needs the right key and the right proof", async (t) => {
  const operator = start(t);
  const caller = operator.caller();
  const { password, touchId } = operator;
  const stranger = new TestKeys();
  const wrong = [
    ["password", { ...password.given(), wrapKey: stranger.wrapKey() }],
    ["password", { ...password.given(), proofKey: stranger.given().proofKey }],
    ["password", touchId.given()],
  ] as const;
  for (const [method, keys] of wrong) {
    assert.equal(code(await caller.unlock(method, keys)), "not-confirmed");
    assert.equal((await caller.ask("status")).result?.state, "locked");
  }
  assert.ok((await caller.unlock("touch-id", touchId.given())).result);
  // Unlocking again is one more proof that the person is there.
  operator.pass(10 * MINUTE);
  assert.ok((await caller.unlock("password", password.given())).result);
  operator.pass(10 * MINUTE);
  assert.ok((await caller.ask("test.safe")).result);
});

test("P-10: a new password and Touch ID need the password", async (t) => {
  const operator = start(t);
  const caller = await operator.unlocked();
  const next = new TestKeys();
  const touchId = new TestKeys();
  const calls = [
    ["vault.add-touch-id", keyArguments(touchId)],
    ["vault.change-password", passwordArguments(next)],
  ] as const;
  for (const [op, args] of calls) {
    const asked = await caller.request(op, args);
    const refused = await caller.confirm(asked, "touch-id", operator.touchId.given());
    assert.deepEqual([code(refused)], ["not-confirmed"]);
    assert.match(refused.error?.message ?? "", /needs the vault's password/);
  }
  assert.equal((await caller.ask("status")).result?.generation, 3);
  for (const [op, args] of calls) {
    assert.ok((await caller.run(op, args, operator.password.given())).result, op);
  }
  assert.deepEqual((await caller.ask("status")).result?.methods, ["password"]);
  const opened = openVault(operator.place, "password", next.wrapKey());
  assert.deepEqual([opened.generation, opened.contents], [5, CONTENTS]);
  // The new password's proof key is the one that counts now.
  assert.ok((await caller.run("test.spend", {}, next.given())).result);
  const old = await caller.request("test.spend");
  assert.equal(
    code(await caller.confirm(old, "password", operator.password.given())),
    "not-confirmed",
  );
});

test("Touch ID is removed with a proof of either method", async (t) => {
  const operator = start(t);
  const caller = await operator.unlocked();
  const asked = await caller.request("vault.remove-touch-id");
  const answer = await caller.confirm(asked, "touch-id", operator.touchId.given());
  assert.deepEqual(answer.result, { generation: 4 });
  assert.deepEqual((await caller.ask("status")).result?.methods, ["password"]);
});

test("B-3, B-4: a line or a message without its form is refused, and quoted nowhere", async (t) => {
  const operator = start(t);
  const caller = operator.caller();
  const operation = { v: 1, id: "a", op: "status", args: {} };
  const bytes32 = encodeBase64url(Buffer.alloc(32));
  const confirmation = { v: 1, id: "a", confirm: bytes32, method: "password", proof: bytes32 };
  const open = [
    { ...operation, v: 2 },
    { ...operation, v: "1" },
    { ...operation, id: undefined },
    { ...operation, id: 7 },
    { ...operation, id: "planted planted" },
    { ...operation, op: 7 },
    { ...operation, args: [] },
    { ...operation, args: null },
    { ...operation, planted: 1 },
    { ...confirmation, method: "planted" },
    { ...confirmation, proof: "planted" },
    { ...confirmation, proof: `${bytes32}=` },
    { ...confirmation, confirm: 1 },
    { ...confirmation, key: null },
    { ...confirmation, key: "" },
    { ...confirmation, op: "status" },
    {},
  ].map((message) => JSON.stringify(message));
  open.push('{"v":1,"id":"a","op":"status","args":{},"__proto__":{"planted":1}}');
  for (const line of open) {
    caller.write(line);
    assert.equal(caller.answers.at(-1)?.error?.code, "bad-message", line);
    assert.equal(caller.closed, false, line);
  }
  // What follows is still served.
  assert.ok((await caller.ask("status")).result);
  const inArguments = '{"v":1,"id":"b","op":"status","args":{"__proto__":{"planted":1}}}';
  const answered = operator.caller();
  answered.write(inArguments);
  await new Promise(setImmediate);
  assert.equal(answered.answers[0]?.error?.code, "bad-arguments");

  const closing = [
    "",
    "planted",
    "[]",
    "null",
    '"x"',
    "{}{}",
    `\ufeff${JSON.stringify(operation)}`,
  ];
  for (const line of [
    ...closing.map((text) => Buffer.from(text)),
    Buffer.from([0x7b, 0xff, 0x7d]),
  ]) {
    const other = operator.caller();
    other.write(line);
    assert.deepEqual([other.answers[0]?.error?.code, other.closed], ["bad-message", true]);
  }
  assert.ok(!JSON.stringify(caller.answers).includes("planted"));
  assert.ok(!fs.readFileSync(join(operator.place.log, "broker.jsonl")).includes("planted"));
});

test("B-3: a connection has at most 16 messages without an answer", async (t) => {
  const operator = start(t);
  const caller = await operator.unlocked();
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  operator.world.work = () => released.then(() => ({}));
  const answers = Array.from({ length: 17 }, () => caller.ask("test.work"));
  assert.equal(code((await answers[16]) as Message), "busy");
  assert.ok((await operator.caller().ask("test.safe")).result);
  release();
  for (const answer of await Promise.all(answers.slice(0, 16))) assert.ok(answer.result);
  assert.ok((await caller.ask("test.safe")).result);
});

test("B-5: the vault locks 15 minutes after the last proof, however many reads arrive", async (t) => {
  const operator = start(t);
  const caller = await operator.unlocked();
  for (let minute = 0; minute < 14; minute += 1) {
    operator.pass(MINUTE);
    assert.ok((await caller.ask("test.safe")).result);
    // A request, or a wrong proof, is not a sign of the person either.
    const asked = await caller.request("test.spend");
    const keys = minute % 5 === 0 ? new TestKeys() : undefined;
    if (keys) await caller.confirm(asked, "password", keys.given());
    else {
      caller.leave();
      operator.broker.connected(caller);
    }
  }
  operator.pass(MINUTE - 1000);
  assert.ok((await caller.ask("test.safe")).result);
  // No tick comes in between: the read itself notices.
  operator.clock.pass(1000);
  assert.equal(code(await caller.ask("test.safe")), "locked");
  await operator.ended;
  assert.equal(operator.broker.unlocked, false);

  const second = start(t);
  const other = await second.unlocked();
  second.pass(14 * MINUTE);
  assert.ok((await other.run("test.spend", {}, second.password.given())).result);
  second.pass(14 * MINUTE);
  assert.ok((await other.ask("test.safe")).result);
  second.pass(MINUTE);
  await second.ended;
  const last = second.lines().slice(-2);
  assert.deepEqual(
    last.map((line) => [line.event, line.code]),
    [
      ["lock", "idle"],
      ["end", "idle"],
    ],
  );
});

test("B-6: after a gap of 30 seconds by either clock, nothing is answered but locked", async (t) => {
  for (const clock of ["monotonic", "wall"] as const) {
    const operator = start(t);
    const caller = await operator.unlocked();
    const asked = await caller.request("test.spend");
    let release = () => {};
    operator.world.work = () =>
      new Promise((resolve) => {
        release = () => resolve({ text: "read before the sleep" });
      });
    const slow = caller.ask("test.work");
    await new Promise(setImmediate);
    operator.clock.passOnly(clock, 30_000);
    assert.ok((await operator.caller().ask("test.safe")).result, clock);
    operator.broker.tick();
    operator.clock.passOnly(clock, 30_001);
    if (clock === "wall") {
      // The answer of what ran comes first.
      release();
      assert.equal(code(await slow), "locked");
    }
    const { password } = operator;
    assert.equal(code(await caller.confirm(asked, "password", password.given())), "locked", clock);
    assert.equal(code(await slow), "locked");
    await operator.ended;
    assert.equal(operator.world.runs["test.spend"], undefined);
    assert.equal(operator.lines().at(-1)?.code, "sleep");
  }
});

test("B-7: locking stops what runs, and waits up to 10 seconds for what must finish", async (t) => {
  for (const finishes of [true, false]) {
    const operator = start(t);
    const caller = await operator.unlocked();
    let release = () => {};
    let aborted = false;
    operator.world.work = async ({ signal, finish, vault }) => {
      signal.addEventListener("abort", () => {
        aborted = true;
      });
      await finish(async () => {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        vault.replaceContents({ ...CONTENTS, settings: { renewed: "yes" } });
      });
      return { text: "renewed" };
    };
    const renewal = caller.ask("test.work");
    await new Promise(setImmediate);
    operator.world.work = () => new Promise(() => {});
    const stuck = operator.caller().ask("test.work");
    await new Promise(setImmediate);
    const lock = operator.caller().ask("vault.lock");
    assert.equal(code(await stuck), "locked");
    assert.equal(aborted, true);
    assert.equal(code(await operator.caller().ask("status")), "locked");
    operator.clock.pass(GRACE_MS - 1);
    operator.broker.tick();
    await new Promise(setImmediate);
    assert.equal(operator.hasEnded, false);
    if (finishes) release();
    else {
      operator.clock.pass(1);
      operator.broker.tick();
    }
    assert.equal(code(await renewal), "locked");
    assert.deepEqual((await lock).result, {});
    await operator.ended;
    const { generation, contents } = openVault(
      operator.place,
      "password",
      operator.password.wrapKey(),
    );
    assert.deepEqual(
      [generation, contents.settings.renewed],
      finishes ? [4, "yes"] : [3, undefined],
    );
  }
});

test("B-7: a confirmed write whose lock comes in the middle still says that it was done", async (t) => {
  const operation = {
    name: "test.slow-write",
    class: "write",
    arguments: {},
    facts: [],
    returns: {},
    run: ({ finish }: { finish: (work: () => Promise<void>) => Promise<void> }) =>
      finish(() => new Promise((resolve) => setTimeout(resolve, 20))).then(() => ({})),
  } as const;
  const operator = start(t, { operations: [...VAULT_OPERATIONS, operation] });
  const caller = await operator.unlocked();
  const write = caller.run("test.slow-write", {}, operator.password.given());
  await new Promise((resolve) => setTimeout(resolve, 5));
  operator.broker.lock("signal");
  assert.deepEqual((await write).result, {});
  await operator.ended;
});

test("the vault locks when the socket, or the file, is no longer the broker's", async (t) => {
  const lost = start(t);
  const caller = await lost.unlocked();
  lost.ownsSocket = false;
  assert.equal(code(await caller.ask("test.safe")), "locked");
  await lost.ended;

  const operator = start(t);
  const other = await operator.unlocked();
  const second = openVault(operator.place, "password", operator.password.wrapKey());
  second.replaceContents(CONTENTS);
  const bytes = fs.readFileSync(operator.place.vault);
  const args = { service: "runpod", key: KEY };
  assert.equal(code(await other.run("test.replace", args, operator.password.given())), "failed");
  await operator.ended;
  assert.deepEqual(fs.readFileSync(operator.place.vault), bytes);
  assert.equal(operator.lines().at(-1)?.code, "file");
});

test("B-8: from the fifth wrong proof, attempts wait longer and longer, on any connection", async (t) => {
  const operator = start(t);
  const { password } = operator;
  const wrong = () => operator.caller().unlock("password", new TestKeys().given());
  const right = () => operator.caller().unlock("password", password.given());
  for (let attempt = 1; attempt <= 4; attempt += 1)
    assert.equal(code(await wrong()), "not-confirmed");
  for (const seconds of [1, 2, 4, 8, 16, 32, 60, 60]) {
    assert.equal(code(await wrong()), "not-confirmed", `${seconds}`);
    operator.pass(seconds * 1000 - 1);
    const early = await right();
    assert.equal(code(early), "slow-down", `${seconds}`);
    assert.match(early.error?.message ?? "", /Try again in 1 s\./);
    operator.clock.pass(1);
  }
  assert.ok((await right()).result);
  // The count began again.
  for (let attempt = 1; attempt <= 4; attempt += 1)
    assert.equal(code(await wrong()), "not-confirmed");
  assert.ok((await right()).result);
});

test("V-12: an unlock warns when the log knows a later generation", async (t) => {
  const operator = start(t);
  const older = fs.readFileSync(operator.place.vault);
  const caller = await operator.unlocked();
  const args = { service: "runpod", key: KEY };
  assert.ok((await caller.run("test.replace", args, operator.password.given())).result);
  await caller.ask("vault.lock");
  await operator.ended;

  fs.writeFileSync(operator.place.vault, older);
  const again = new TestBroker(operator.place, { vault: false });
  const { result } = await again.caller().unlock("password", operator.password.given());
  assert.deepEqual(result, { generation: 3, older: true });

  // A new vault begins at 1, which is no reason to warn.
  const reset = new TestBroker(operator.place, { vault: false });
  await reset.caller().ask("vault.reset");
  const created = new TestBroker(operator.place, { vault: false });
  const keys = new TestKeys();
  const fresh = created.caller();
  await fresh.ask("vault.create", { vault: newVaultId(), ...passwordArguments(keys) });
  assert.deepEqual((await fresh.unlock("password", keys.given())).result, {
    generation: 1,
    older: false,
  });
});

test("R-3: no answer, error or log line holds a value of the vault, in any spelling", async (t) => {
  const operator = start(t);
  const caller = await operator.unlocked();
  for (const [name, spell] of Object.entries(SPELLINGS)) {
    const text = `before ${spell(PLANTED)} after`;
    const thrown = Object.assign(new Error(text), { code: text });
    const works = {
      "a field": () => ({ text }),
      "a field, deeper": () => ({ items: [{ name: "x" }, { name: text }] }),
      "an undeclared field": () => ({ items: [], [text]: text, more: text }),
      "an error": () => Promise.reject(thrown),
      "an error for the caller": () => Promise.reject(new VaultError("bad-input", text)),
      "an error's code": () => Promise.reject(Object.assign(new Error("x"), { code: PLANTED })),
    };
    for (const [where, work] of Object.entries(works)) {
      operator.world.work = work;
      const answer = await caller.ask("test.work");
      if (where === "an undeclared field") assert.deepEqual(answer.result, { items: [] });
      else if (where.startsWith("a field")) assert.ok(answer.result, `${name}, ${where}`);
      else assert.ok(answer.error && !answer.result, `${name}, ${where}`);
      const seen = JSON.stringify(answer);
      if (/^(?:a field|an error for)/.test(where)) {
        assert.match(seen, /before .*\[vault: planted\].* after/, `${name}, ${where}`);
      }
      const rest = seen.replaceAll("[vault: planted]", "");
      assert.ok(!rest.includes(spell(PLANTED)) && !rest.includes("planted"), `${name}, ${where}`);
    }
  }
  // A value that could pass for an error's code stays out of the log too.
  const { password } = operator;
  assert.ok(
    (await caller.run("test.replace", { service: "a", key: KEY }, password.given())).result,
  );
  operator.world.work = () => Promise.reject(Object.assign(new Error("x"), { code: KEY }));
  assert.equal(code(await caller.ask("test.work")), "failed");
  assert.equal(operator.lines().at(-1)?.code, "[vault: a]");
  // Nor does the request for a proof, by its facts.
  // It is refused and not cleaned: the person would confirm something else than what they read.
  for (const secret of [PLANTED, PLANTED.slice(3, 23), `ghp_${"A1".repeat(18)}`]) {
    operator.world.account = `account ${secret}`;
    const { error, request } = await caller.ask("test.read", READ);
    assert.deepEqual([error?.code, request], ["failed", undefined]);
  }
  // The vault's own operations return none of it.
  for (const { name } of VAULT_OPERATIONS) {
    const answer = await operator.caller().ask(name);
    assert.ok(!JSON.stringify(answer).includes("planted"), name);
    if (name === "vault.lock") break;
  }
  const log = fs.readFileSync(join(operator.place.log, "broker.jsonl"), "utf8");
  assert.ok(
    !log.includes("planted") && !log.includes(KEY) && !log.includes(encodeURIComponent(PLANTED)),
  );
});

test("R-3: a secret argument does not come back, even one that the vault does not hold", async (t) => {
  const echo = {
    name: "test.echo",
    class: "sensitive-read",
    arguments: { key: { form: { type: "text", max: 100 }, secret: true } },
    facts: [],
    returns: { text: { type: "text", max: 200 } },
    run: (_: Context, args: Arguments) => ({ text: `the service refused ${args.text("key")}` }),
  } as const;
  const operator = start(t, { operations: [...VAULT_OPERATIONS, echo] });
  const caller = await operator.unlocked();
  const answer = await caller.run("test.echo", { key: KEY }, operator.password.given());
  assert.deepEqual(answer.result, { text: "the service refused [vault: key]" });
  assert.ok(!JSON.stringify(caller.answers).includes(KEY));
});

test("L-1, L-2: every call leaves a line, without what was sent or returned", async (t) => {
  const operator = start(t);
  const caller = await operator.unlocked();
  const { password } = operator;
  await caller.ask("test.safe");
  await caller.ask("planted-operation");
  await caller.ask("test.note", { note: 7 });
  caller.write('{"v":9,"id":"planted"}');
  await caller.run("test.replace", { service: "planted-service", key: KEY }, password.given());
  const wrong = await caller.request("test.read", { ...READ, run: "planted-run" });
  await caller.confirm(wrong, "touch-id", new TestKeys().given());
  const old = await caller.request("test.spend");
  operator.pass(2 * MINUTE + 1000);
  await caller.confirm(old, "password", password.given());
  operator.world.work = () => Promise.reject(Object.assign(new Error(KEY), { code: "ENOTFOUND" }));
  await caller.ask("test.work");
  await caller.ask("vault.lock");
  await operator.ended;

  const lines = operator.lines().map((line) => {
    assert.match(line.time, /^2027-01-04T12:\d\d:\d\d\.\d{3}Z$/);
    const { time: _, duration, ...rest } = line;
    assert.ok(duration === undefined || Number.isInteger(duration));
    return Object.values(rest).join(" ");
  });
  assert.deepEqual(lines, [
    // Each confirmed operation leaves a line as it starts, and one as it ends.
    "operation vault.unlock write password",
    "unlock vault.unlock write done password 3",
    "operation test.safe safe-read done",
    "operation unknown refused unknown-operation",
    "operation test.note sensitive-read refused bad-arguments",
    "operation refused bad-message",
    "operation test.replace write password",
    "operation test.replace write done password 4",
    "wrong-proof test.read sensitive-read not-confirmed touch-id not-confirmed",
    "operation test.spend costs-money expired expired",
    "operation unknown expired expired",
    "operation test.work safe-read failed ENOTFOUND",
    "operation vault.lock write done",
    "lock asked 4",
    "end asked",
  ]);
  const text = fs.readFileSync(join(operator.place.log, "broker.jsonl"), "utf8");
  for (const secret of ["planted", KEY, "octocat", encodeBase64url(password.wrapKey())]) {
    assert.ok(!text.includes(secret), secret);
  }
});

test("L-1: what repeats without a proof does not push the rest of the log out", async (t) => {
  const operator = start(t);
  const caller = await operator.unlocked();
  const keys = { vault: newVaultId(), ...passwordArguments(new TestKeys()) };
  for (let time = 0; time < 50; time += 1) {
    caller.write('{"v":9,"id":"other"}');
    await caller.ask("no-such-operation");
    await caller.ask("test.note", { note: 7 });
    await caller.ask("vault.create", keys);
    const leaving = operator.caller();
    await leaving.request("test.spend");
    leaving.leave();
  }
  const repeated = () =>
    operator.lines().map(({ operation, code: why, count }) => [operation, why, count]);
  const once = [
    [undefined, "bad-message"],
    ["unknown", "unknown-operation"],
    ["test.note", "bad-arguments"],
    ["vault.create", "exists"],
    ["test.spend", "closed"],
  ];
  assert.deepEqual(
    repeated().slice(2),
    once.map((line) => [...line, undefined]),
  );
  operator.pass(MINUTE + 1000);
  assert.deepEqual(
    repeated().slice(7),
    once.map((line) => [...line, 49]),
  );
});

test("L-4: when the log cannot be written, only status and vault.lock work", async (t) => {
  let full = false;
  const logFiles: LogFiles = {
    ...fs,
    writeSync: ((...args: Parameters<typeof fs.writeSync>) => {
      if (full) throw Object.assign(new Error("full"), { code: "ENOSPC" });
      return fs.writeSync(...args);
    }) as typeof fs.writeSync,
  };
  const operator = start(t, { logFiles });
  const caller = await operator.unlocked();
  const asked = await caller.request("test.spend");
  // The disk is full: the file still opens, so only the writing fails.
  full = true;
  assert.equal(code(await caller.confirm(asked, "password", operator.password.given())), "failed");
  assert.equal(code(await caller.ask("test.safe")), "failed");
  assert.equal(operator.world.runs["test.spend"], undefined);
  full = false;
  fs.chmodSync(operator.place.log, 0o755);
  for (const [op, args] of [
    ["test.safe", {}],
    ["log", {}],
    ["test.spend", {}],
    ["vault.unlock", {}],
    ["vault.reset", {}],
  ] as const) {
    const answer = await caller.ask(op, args);
    assert.deepEqual([code(answer)], ["failed"], op);
    assert.match(answer.error?.message ?? "", /log cannot be written/);
  }
  assert.ok(fs.existsSync(operator.place.vault));
  assert.equal((await caller.ask("status")).result?.state, "unlocked");
  assert.deepEqual((await caller.ask("vault.lock")).result, {});
  await operator.ended;
});

test("L-4: an unlock that cannot be logged leaves the vault locked", async (t) => {
  let full = false;
  const logFiles: LogFiles = {
    ...fs,
    writeSync: ((...args: Parameters<typeof fs.writeSync>) => {
      if (full) throw Object.assign(new Error("full"), { code: "ENOSPC" });
      return fs.writeSync(...args);
    }) as typeof fs.writeSync,
  };
  const operator = start(t, { logFiles });
  const caller = operator.caller();
  const asked = await caller.request("vault.unlock");
  full = true;
  const key = encodeBase64url(operator.password.wrapKey());
  const answer = await caller.confirm(asked, "password", operator.password.given(), { key });
  assert.equal(code(answer), "failed");
  assert.equal(operator.broker.unlocked, false);
});

test("a vault put in the place of the one that was asked about does not open", async (t) => {
  const operator = start(t);
  const caller = operator.caller();
  const asked = await caller.request("vault.unlock");
  fs.unlinkSync(operator.place.vault);
  createVault(operator.place, newVaultId(), operator.password.password());
  const key = encodeBase64url(operator.password.wrapKey());
  const answer = await caller.confirm(asked, "password", operator.password.given(), { key });
  assert.equal(code(answer), "changed");
  assert.equal(operator.broker.unlocked, false);
});
