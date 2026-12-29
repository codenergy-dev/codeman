import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { testOperations, World } from "../testing/operator-operations.ts";
import { type Form, takeForm } from "./forms.ts";
import {
  Arguments,
  CLASSES,
  needOf,
  type Operation,
  readArguments,
  registry,
} from "./operations.ts";
import { VAULT_OPERATIONS } from "./vault-operations.ts";

const GOOD: Operation = {
  name: "test.good",
  class: "sensitive-read",
  arguments: { name: { form: { type: "text", max: 20 } } },
  facts: [{ name: "account", read: () => "octocat" }],
  returns: { text: { type: "text", max: 20 } },
  run: () => ({ text: "x" }),
};

const refuses = (change: Record<string, unknown>, message: RegExp) =>
  assert.throws(() => registry([{ ...GOOD, ...change } as Operation]), message);

test("O-1: the broker does not start with an operation that lacks something", () => {
  assert.equal(registry([...VAULT_OPERATIONS, GOOD]).size, VAULT_OPERATIONS.length + 1);
  for (const missing of ["name", "class", "arguments", "facts", "returns", "run"]) {
    const { [missing as "name"]: _, ...rest } = GOOD;
    assert.throws(() => registry([rest as Operation]), TypeError, missing);
  }
  refuses({ class: "read" }, /no known class/);
  refuses({ class: undefined }, /no known class/);
  refuses({ arguments: { name: {} } }, /does not declare exactly its form/);
  refuses({ arguments: { name: { form: { type: "text" } } } }, /properties of its form/);
  refuses({ arguments: { name: { form: { type: "any" } } } }, /no known form/);
  refuses({ arguments: { name: { form: { type: "text", max: 201 } } } }, /longer than 200/);
  refuses({ arguments: { "a.b": { form: { type: "boolean" } } } }, /name of the right form/);
  refuses({ returns: { text: { type: "text" } } }, /returns something/);
  refuses({ returns: { list: { type: "list", of: { type: "text" }, max: 3 } } }, /returns/);
  refuses({ facts: [{ name: "account" }] }, /malformed fact/);
  refuses({ class: "safe-read" }, /facts, and asks for no proof/);
  refuses({ more: true }, /does not declare exactly/);
  refuses({ name: "__proto__" }, /name of the right form/);
  assert.throws(() => registry([GOOD, GOOD]), /declared twice/);
});

test("O-4: an operation cannot be declared to return a secret", () => {
  for (const name of ["secret", "returns-a-secret", "returns-secret"]) {
    refuses({ class: name }, /no known class/);
  }
  refuses({ returns: { key: { type: "text", max: 9, secret: true } } }, /returns something/);
  const inside = { type: "object", fields: { key: { type: "text", max: 9, secret: true } } };
  refuses({ returns: { list: { type: "list", of: inside, max: 2 } } }, /returns something/);
});

test("O-4: no argument takes a URL, a header or a query", () => {
  for (const operation of VAULT_OPERATIONS) {
    for (const [name, { form, secret }] of Object.entries(operation.arguments)) {
      assert.doesNotMatch(name, /url|uri|host|header|query|path|body/);
      if (secret && form.type === "text") continue;
      for (const text of ["https://example.com/?a=b", "X-Header: 1", "a=b&c=d", "/v1/keys"]) {
        assert.equal(takeForm(form, text), undefined, `${operation.name} ${name}`);
      }
    }
  }
});

test("O-3: only the operations of the security page need something else than their class", () => {
  const needs = Object.fromEntries(VAULT_OPERATIONS.map((one) => [one.name, needOf(one)]));
  assert.deepEqual(needs, {
    status: "nothing",
    log: "nothing",
    "vault.lock": "nothing",
    "vault.create": "nothing",
    "vault.unlock": "unlock",
    "vault.change-password": "password-proof",
    "vault.add-touch-id": "password-proof",
    "vault.remove-touch-id": "proof",
    "vault.reset": "nothing",
  });
  const others = CLASSES.map((one) => needOf({ name: "other", class: one }));
  assert.deepEqual(others, ["unlocked", "proof", "proof", "proof"]);
  // Taking the name of an exception with another class does not take what it is allowed.
  refuses({ name: "status", class: "write" }, /is not declared as a safe-read/);
});

test("O-5: arguments are taken only as declared, and an error quotes none", () => {
  const { arguments: declared } = testOperations(new World())[1] as Operation;
  const operation = { ...GOOD, arguments: declared };
  const good = { repository: ["one", "two"], run: "17" };
  assert.ok(readArguments(operation, good) instanceof Arguments);
  const wrong: Record<string, unknown>[] = [
    {},
    { run: "17" },
    { ...good, planted: 1 },
    JSON.parse('{"repository":["one"],"run":"17","__proto__":"planted"}'),
    { ...good, run: 17 },
    { ...good, run: "planted".repeat(20) },
    { ...good, run: "planted planted" },
    { ...good, run: "\ud800" },
    { ...good, repository: [] },
    { ...good, repository: "planted" },
    { ...good, repository: ["a", "b", "c", "d"] },
    { ...good, repository: ["a", null] },
  ];
  for (const given of wrong) {
    assert.throws(
      () => readArguments(operation, given),
      (error: Error & { code: string }) =>
        error.code === "bad-arguments" && !error.message.includes("planted"),
      JSON.stringify(given),
    );
  }
});

test("a form takes exactly its values", () => {
  const cases: [Form, unknown[], unknown[]][] = [
    [{ type: "text", max: 2 }, ["", "ab", "é😀"], ["abc", 1, null, "\udc00", ["a"]]],
    [{ type: "text", max: 9, pattern: /a|ab/ }, ["a", "ab"], ["abc", "xa", "a\n"]],
    [{ type: "integer", least: 1, most: 3 }, [1, 3], [0, 4, 1.5, "1", Number.NaN]],
    [{ type: "bytes", length: 2 }, ["AAA"], ["AA", "AAAA", "AAA=", "AAB"]],
    [{ type: "choice", of: ["a"] }, ["a"], ["b", ["a"]]],
    [{ type: "boolean" }, [true, false], ["true", 1]],
    [{ type: "list", of: { type: "boolean" }, max: 2 }, [[], [true]], [[1], [true, true, true]]],
  ];
  for (const [form, good, bad] of cases) {
    for (const value of good) assert.deepEqual(takeForm(form, value), value);
    for (const value of bad) assert.equal(takeForm(form, value), undefined, JSON.stringify(value));
  }
});

test("V-9, O-3: the broker's own code cannot reach a test's operation or place", () => {
  const directory = new URL("./", import.meta.url);
  const main = readFileSync(new URL("broker-main.ts", directory), "utf8");
  assert.match(main, /^await runBroker\(ownLaunch\(\), VAULT_OPERATIONS\);$/m);
  assert.doesNotMatch(main, /process\.(?:argv|env)/);
  for (const name of readdirSync(directory).filter((file) => !file.endsWith(".test.ts"))) {
    const source = readFileSync(new URL(name, directory), "utf8");
    assert.doesNotMatch(source, /testing\//, name);
    // A place or a launch of one's own choice is only for tests.
    if (name !== "place.ts") assert.doesNotMatch(source, /\bplaceIn\b/, name);
    if (name !== "client.ts") assert.doesNotMatch(source, /\bconnectTo\b/, name);
    if (name !== "self-check.ts")
      assert.doesNotMatch(source, /process\.env\.\w|process\.env\[/, name);
  }
});
