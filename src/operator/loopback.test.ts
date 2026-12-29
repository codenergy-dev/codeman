import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { connect } from "node:net";
import { type TestContext, test } from "node:test";
import { holdPort, visit } from "../testing/services.ts";
import { escapeHtml, RETURN_PORTS, ReturnListener, randomText, returnAddress } from "./loopback.ts";

const CODE = "a1b2c3d4e5f6a7b8c9d0";

async function open(t: TestContext, ports: readonly number[] = [0]) {
  const state = randomText();
  const time = { open: true };
  const listener = await ReturnListener.open(ports, state, () => time.open);
  t.after(() => listener.close());
  let accepted = 0;
  void listener.returned.then(({ reply }) => {
    accepted += 1;
    reply({ page: "done" });
  });
  const address = (values: Record<string, string>) =>
    `${listener.address}?${new URLSearchParams(values)}`;
  return { state, time, listener, address, accepted: () => accepted };
}

/** The status of an answer to these bytes, as they are. */
function raw(port: number, text: string): Promise<string> {
  return new Promise((resolve) => {
    const socket = connect(port, "127.0.0.1", () => socket.end(text));
    let answer = "";
    socket.setEncoding("utf8").on("data", (chunk) => {
      answer += chunk;
    });
    socket.on("error", () => {});
    socket.on("close", () => resolve(answer.split(" ")[1] ?? ""));
  });
}

test("C-9: the ports are the five of the credentials page, on 127.0.0.1", () => {
  const page = readFileSync(new URL("../../docs/operator/credentials.md", import.meta.url), "utf8");
  const listed = page.match(/^http:\/\/127\.0\.0\.1:\d+\/github\/return$/gm);
  assert.deepEqual(listed, RETURN_PORTS.map(returnAddress));
  assert.equal(new Set(RETURN_PORTS).size, 5);
  // Below what macOS (49152) and Linux (32768) give to outgoing connections.
  assert.ok(RETURN_PORTS.every((port) => port > 1024 && port < 32_768));
});

test("C-2: only the return with the state is accepted, once", async (t) => {
  const { state, listener, address, accepted } = await open(t);
  const { port, host } = new URL(listener.address);
  const good = address({ code: CODE, state });
  const path = good.slice(good.indexOf("/github"));
  const refused = [
    visit(address({ code: CODE })),
    visit(address({ code: CODE, state: `${state}x` })),
    visit(address({ code: CODE, state: state.slice(1) })),
    visit(address({ code: CODE, state: "" })),
    visit(`${good}&state=${state}`),
    visit(good.replace("/github/return", "/github/return/")),
    visit(good.replace("/github/return", "/github/../github/return2")),
    visit(good.replace("/github/return", "/")),
    visit(good, { method: "POST" }),
    visit(good, { method: "HEAD" }),
    visit(good, { method: "OPTIONS" }),
    visit(good, { host: `localhost:${port}` }),
    visit(good, { host: "127.0.0.1" }),
    visit(good, { host: "codeman.example.com" }),
    visit(good, { host: `127.0.0.1:${port}.example.com` }),
  ];
  for (const { status, body } of await Promise.all(refused)) {
    assert.deepEqual([status, body], [404, ""]);
  }
  for (const text of [
    `GET ${path} HTTP/1.1\r\n\r\n`,
    `GET ${path} HTTP/1.1\r\nHost: ${host}\r\nHost: ${host}\r\n\r\n`,
    `GET ${path} HTTP/1.1\r\nHost: ${host}\r\nHost: example.com\r\n\r\n`,
    `GET http://example.com${path} HTTP/1.1\r\nHost: ${host}\r\n\r\n`,
  ]) {
    assert.match(await raw(Number(port), text), /^40[04]$/, text);
  }
  assert.equal(accepted(), 0);
  // It went on waiting. Of two returns at once, one is accepted.
  const both = await Promise.all([visit(good), visit(good)]);
  assert.deepEqual(both.map(({ status }) => status).sort(), [200, 404]);
  assert.equal((await visit(good)).status, 404);
  assert.equal(accepted(), 1);
});

test("C-2: it listens only on 127.0.0.1, and refuses a return after its time", async (t) => {
  const { state, time, listener, address } = await open(t);
  const good = address({ code: CODE, state });
  const { port } = new URL(good);
  const other = (host: string) =>
    new Promise((resolve) => {
      const socket = connect(Number(port), host);
      socket.on("connect", () => resolve("connected")).on("error", () => resolve("refused"));
      socket.on("connect", () => socket.destroy());
    });
  assert.equal(await other("::1"), "refused");
  assert.equal(new URL(listener.address).hostname, "127.0.0.1");
  time.open = false;
  assert.equal((await visit(good)).status, 404);
});

test("a return without one good code says so, and is spent too", async (t) => {
  for (const more of ["", "&error=access_denied", "&code=a&code=b", "&code=%0d%0aX", "&code="]) {
    const { state, listener } = await open(t);
    const { status } = await visit(`${listener.address}?state=${state}${more}`);
    assert.equal(status, 200);
    assert.equal((await listener.returned).code, undefined, more);
  }
});

test("C-10: it takes the first port that is free, and shares none", async (t) => {
  const [one, two] = [await holdPort(t), await holdPort(t)];
  const { listener } = await open(t, [one, two, 0]);
  const { port } = new URL(listener.address);
  assert.ok(![one, two].includes(Number(port)));
  await assert.rejects(
    ReturnListener.open([one, two, Number(port)], randomText(), () => true),
    (error: Error) => [one, two, port].every((tried) => error.message.includes(String(tried))),
  );
});

test("the start page is given once, and only at its own address", async (t) => {
  const { listener } = await open(t);
  const start = listener.serve("<p>planted</p>");
  assert.equal((await visit(`${start}x`)).status, 404);
  assert.equal((await visit(start.replace(/\?.*/, ""))).status, 404);
  assert.equal((await visit(start, { host: "example.com" })).status, 404);
  const page = await visit(start);
  assert.deepEqual([page.status, page.body], [200, "<p>planted</p>"]);
  assert.match(String(page.headers["content-security-policy"]), /default-src 'none'/);
  assert.equal(page.headers["referrer-policy"], "no-referrer");
  assert.equal((await visit(start)).status, 404);
});

test("no text of a page is read as HTML", () => {
  assert.equal(escapeHtml(`<a b="c" d='e'>&`), "&#60;a b=&#34;c&#34; d=&#39;e&#39;&#62;&#38;");
});
