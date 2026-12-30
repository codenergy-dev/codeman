import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as net from "node:net";
import { type TestContext, test } from "node:test";
import { shortPlace, testLaunch } from "../testing/operator.ts";
import { TestKeys } from "../testing/vaults.ts";
import { encodeBase64url } from "./base64url.ts";
import { connectTo } from "./client.ts";
import { BrokerConnection } from "./connection.ts";
import { ensureDirectory } from "./place.ts";
import { computeProof } from "./proof.ts";
import { readRequest } from "./request-reader.ts";

const VAULT = encodeBase64url(Buffer.alloc(16, 1));
const NUMBER = encodeBase64url(Buffer.alloc(32, 2));
const HEAD: [string, unknown][] = [
  ["vault", VAULT],
  ["request", NUMBER],
  ["operation", "test.read"],
  ["class", "sensitive-read"],
  ["expires", "2027-01-04T12:02:00Z"],
];
const bytesOf = (value: unknown) => Buffer.from(JSON.stringify(value));

test("a request is read only when it is a list of pairs of strings, in its order", () => {
  const rest: [string, string][] = [
    ["arg.run", "17"],
    ["fact.account", "octocat"],
  ];
  assert.deepEqual(readRequest(bytesOf([...HEAD, ...rest])), {
    vault: VAULT,
    number: NUMBER,
    operation: "test.read",
    class: "sensitive-read",
    expires: "2027-01-04T12:02:00Z",
    rest,
  });
  const [vault, number, operation, ...others] = HEAD;
  const bad: Record<string, Buffer> = {
    "not UTF-8": Buffer.concat([bytesOf(HEAD), Buffer.from([0xff])]),
    "a mark of byte order": Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), bytesOf(HEAD)]),
    "not JSON": Buffer.from("["),
    "an object": bytesOf(Object.fromEntries(HEAD)),
    "a number": bytesOf([...HEAD, ["arg.run", 17]]),
    "three items": bytesOf([...HEAD, ["arg.run", "17", "18"]]),
    "a name twice": bytesOf([...HEAD, ["arg.run", "17"], ["arg.run", "18"]]),
    "another order": bytesOf([number, vault, operation, ...others]),
    "a missing pair": bytesOf([vault, number, ...others]),
    "an unknown name": bytesOf([...HEAD, ["note", "x"]]),
    "half of a pair": Buffer.from(`${JSON.stringify(HEAD).slice(0, -1)},["arg.run","\\ud800"]]`),
    "a short number": bytesOf([vault, ["request", "AAAA"], operation, ...others]),
  };
  for (const [name, bytes] of Object.entries(bad)) {
    assert.throws(() => readRequest(bytes), { code: "bad-input" }, name);
  }
});

/** A server in the broker's place, which answers each message as the test says. */
async function pretend(t: TestContext, answer: (message: Record<string, unknown>) => unknown) {
  const place = shortPlace(t);
  ensureDirectory(place.run);
  const received: Record<string, unknown>[] = [];
  const server = net.createServer((socket) => {
    socket.on("error", () => {});
    socket.on("data", (chunk) => {
      for (const line of chunk.toString("utf8").trim().split("\n")) {
        const message = JSON.parse(line);
        received.push(message);
        const text = answer(message);
        socket.write(typeof text === "string" ? text : `${JSON.stringify(text)}\n`);
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(place.socket, resolve));
  const connection = await BrokerConnection.open(place.socket);
  assert.ok(connection);
  t.after(() => {
    connection.close();
    server.close();
  });
  return { place, connection, received };
}

test("the client proves the bytes it received, and sends the wrap key only to unlock", async (t) => {
  let operation = "test.read";
  const { connection, received } = await pretend(t, ({ id, op }) => {
    const pairs = HEAD.map(([name, value]) => [name, name === "operation" ? operation : value]);
    return op ? { v: 1, id, request: encodeBase64url(bytesOf(pairs)) } : { v: 1, id, result: {} };
  });
  for (const op of ["test.read", "vault.unlock"]) {
    operation = op;
    const answer = await connection.ask(op);
    assert.ok("request" in answer);
    const keys = new TestKeys();
    const given = keys.given();
    await connection.confirm(answer.request, "password", given);
    const { v: _, id: __, ...sent } = received.at(-1) as Record<string, unknown>;
    assert.deepEqual(sent, {
      confirm: NUMBER,
      method: "password",
      proof: encodeBase64url(computeProof(keys.given().proofKey, answer.request.bytes)),
      ...(op === "vault.unlock" ? { key: encodeBase64url(keys.wrapKey()) } : {}),
    });
    assert.ok(given.wrapKey.every((byte) => byte === 0));
  }
  // A request for something else than what was asked is refused before anyone reads it.
  await assert.rejects(connection.ask("test.spend"), { code: "bad-input" });
});

test("the client ends when the broker's answers are not messages", async (t) => {
  for (const text of ["planted\n", '{"v":2,"id":"1","result":{}}\n', "x".repeat(2 * 1024 * 1024)]) {
    const { connection } = await pretend(t, () => text);
    await assert.rejects(connection.ask("status"), { code: "locked" });
    assert.equal(connection.closed, true);
    await assert.rejects(connection.ask("status"), { code: "locked" });
  }
  const busy = { v: 1, id: null, error: { code: "busy", message: "The broker has too many." } };
  const { connection } = await pretend(t, () => busy);
  await assert.rejects(connection.ask("status"), { code: "busy" });
});

test("B-2: the client sends nothing through a directory that others may open", async (t) => {
  const { place, received } = await pretend(t, ({ id }) => ({ v: 1, id, result: {} }));
  fs.chmodSync(place.run, 0o755);
  const attempt = async () => (await connectTo(testLaunch(place), 1000)).close();
  await assert.rejects(attempt, { code: "unsafe-place" });
  assert.deepEqual(received, []);
});
