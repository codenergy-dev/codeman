import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fakeEngine } from "../testing/fake-gpu.ts";
import {
  Gateway,
  type GatewayOptions,
  gatewayBuild,
  runSettings,
  sha256,
  type Upstream,
} from "./gateway.ts";
import { PodLog, REDACTED } from "./log.ts";
import { expiry, type PodPolicy } from "./pod.ts";

/**
 * An OpenAI-compatible engine: answers each request as `respond` says, after its `delayMs` and
 * once its `hold` settles, and keeps the bodies.
 */
async function engine(
  respond: (
    body: Record<string, unknown>,
    request: IncomingMessage,
  ) => {
    status?: number;
    delayMs?: number;
    hold?: Promise<void>;
    chunks: string[];
    type?: string;
  },
): Promise<{
  url: string;
  bodies: Record<string, unknown>[];
  headers: IncomingMessage["headers"][];
}> {
  const bodies: Record<string, unknown>[] = [];
  const headers: IncomingMessage["headers"][] = [];
  const server: Server = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    const body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    bodies.push(body);
    headers.push(request.headers);
    const answer = respond(body, request);
    await new Promise((resolve) => setTimeout(resolve, answer.delayMs ?? 0));
    await answer.hold;
    response.writeHead(answer.status ?? 200, {
      "Content-Type": answer.type ?? "application/json",
    });
    for (const chunk of answer.chunks) {
      response.write(chunk);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, bodies, headers };
}

const servers: Server[] = [];
after(() => {
  for (const server of servers) server.close();
});

async function gateway(options: Partial<GatewayOptions> & { upstream: string }) {
  const instance = new Gateway({ engine: fakeEngine, adminSha256: sha256("admin"), ...options });
  instance.ready = true;
  const { server, url } = await instance.listen();
  servers.push(server);
  return { instance, url };
}

test("a gateway that cannot listen says why", async () => {
  const { url } = await gateway({ upstream: "http://127.0.0.1:1/v1" });
  const port = Number(new URL(url).port);
  const second = new Gateway({ engine: fakeEngine, adminSha256: sha256("admin"), upstream: url });
  await assert.rejects(second.listen("127.0.0.1", port), { code: "EADDRINUSE" });
});

const near = (actual: number | undefined, expected: number) =>
  assert.ok(Math.abs((actual ?? Number.NaN) - expected) < 1e-9, `${actual} is not ${expected}`);

const completion = {
  choices: [{ message: { role: "assistant", content: "Hi" } }],
  usage: { prompt_tokens: 1200, completion_tokens: 30 },
};

/** Calls the gateway and reads the whole answer, as a client does before its next request. */
async function call(url: string, token: string, body: unknown = { model: "m", messages: [] }) {
  const response = await fetch(`${url}/v1/chat/completions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  return {
    status: response.status,
    headers: response.headers,
    text: async () => text,
    json: async () => JSON.parse(text) as unknown,
  };
}

const run = (token: string, limit = 1) => ({
  tokenSha256: sha256(token),
  limit,
  start: Date.now(),
  meter: { kind: "time" as const, pricePerSecond: 0.0002 },
});

test("rejects a request without the run's token, and when no run is served", async () => {
  const upstream = await engine(() => ({ chunks: [JSON.stringify(completion)] }));
  const { instance, url } = await gateway({ upstream: upstream.url });
  assert.equal((await call(url, "t1")).status, 401, "no run yet");
  instance.startRun(run("t1"));
  assert.equal((await call(url, "wrong")).status, 401);
  const unauthenticated = await fetch(`${url}/v1/chat/completions`, { method: "POST", body: "{}" });
  assert.equal(unauthenticated.status, 401);
  assert.equal((await fetch(`${url}/api/pull`, { method: "POST" })).status, 404);
  assert.equal(upstream.bodies.length, 0, "nothing reached the engine");
});

test("a new run's token replaces the last one, and ending the run revokes it", async () => {
  const upstream = await engine(() => ({ chunks: [JSON.stringify(completion)] }));
  const { instance, url } = await gateway({ upstream: upstream.url });
  instance.startRun(run("first"));
  assert.equal((await call(url, "first")).status, 200);
  instance.startRun(run("second"));
  assert.equal((await call(url, "first")).status, 401);
  assert.equal((await call(url, "second")).status, 200);
  instance.endRun();
  assert.equal((await call(url, "second")).status, 401);
});

test("forwards a request with the engine's own headers, and records its usage", async () => {
  const upstream = await engine(() => ({ chunks: [JSON.stringify(completion)] }));
  const { instance, url } = await gateway({
    upstream: upstream.url,
    upstreamHeaders: { Authorization: "Bearer engine-key" },
  });
  instance.startRun(run("t"));
  const response = await call(url, "t", { model: "m", messages: [{ role: "user", content: "x" }] });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), completion);
  assert.equal(upstream.headers[0]?.authorization, "Bearer engine-key");
  assert.deepEqual(upstream.bodies[0], { model: "m", messages: [{ role: "user", content: "x" }] });
  const usage = instance.usage();
  assert.equal(usage?.requests, 1);
  assert.equal(usage?.inputTokens, 1200);
  assert.equal(usage?.outputTokens, 30);
  assert.equal(usage?.maxInputTokens, 1200);
});

test("streams a response as it comes, asking the engine for usage in its last chunk", async () => {
  const chunks = [
    `data: ${JSON.stringify({ choices: [{ delta: { content: "Hel" } }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ delta: { content: "lo" } }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 50, completion_tokens: 2 } })}\n\n`,
    "data: [DONE]\n\n",
  ];
  const upstream = await engine(() => ({ chunks, type: "text/event-stream" }));
  const { instance, url } = await gateway({ upstream: upstream.url });
  instance.startRun(run("t"));
  const response = await call(url, "t", { model: "m", messages: [], stream: true });
  assert.equal(response.headers.get("content-type"), "text/event-stream");
  assert.equal(await response.text(), chunks.join(""));
  assert.deepEqual(upstream.bodies[0]?.stream_options, { include_usage: true });
  const usage = instance.usage();
  assert.equal(usage?.inputTokens, 50);
  assert.equal(usage?.outputTokens, 2);
  assert.ok((usage?.tokensPerSecond ?? 0) > 0);
});

test("keeps a stream alive while the engine has not answered, and passes on a late error", async () => {
  const slow = await engine(() => ({
    delayMs: 120,
    chunks: [`data: ${JSON.stringify({ choices: [{ delta: { content: "ok" } }] })}\n\n`],
    type: "text/event-stream",
  }));
  const { instance, url } = await gateway({ upstream: slow.url, keepAliveMs: 30 });
  instance.startRun(run("t"));
  const text = await (await call(url, "t", { model: "m", stream: true })).text();
  assert.match(text, /^: keep-alive\n\n/);
  assert.match(text, /"content":"ok"/);

  const failing = await engine(() => ({ delayMs: 120, status: 500, chunks: ["engine broke"] }));
  const second = await gateway({ upstream: failing.url, keepAliveMs: 30 });
  second.instance.startRun(run("t"));
  const failed = await call(second.url, "t", { model: "m", stream: true });
  assert.equal(failed.status, 200, "the stream had started");
  assert.match(
    await failed.text(),
    /data: \{"error":\{"message":"Codeman gateway: engine broke","code":"upstream_500"\}\}/,
  );
});

test("stops serving once the run's budget is spent", async () => {
  const upstream = await engine(() => ({ chunks: [JSON.stringify(completion)] }));
  let now = 1_000_000;
  const { instance, url } = await gateway({ upstream: upstream.url, now: () => now });
  // US$ 0.72 per hour: US$ 0.01 lasts 50 seconds.
  instance.startRun({ ...run("t", 0.01), start: now });
  assert.equal(instance.deadline, now + 50_000);
  assert.equal((await call(url, "t")).status, 200);
  now += 50_000;
  const refused = await call(url, "t");
  assert.equal(refused.status, 402);
  assert.equal(
    ((await refused.json()) as { error: { code: string } }).error.code,
    "budget_exceeded",
  );
  assert.equal(upstream.bodies.length, 1);
});

test("a Serverless run is billed while busy, so its budget lasts through idle time", async () => {
  const upstream = await engine(() => ({ chunks: [JSON.stringify(completion)] }));
  let now = 1_000_000;
  const { instance, url } = await gateway({ upstream: upstream.url, now: () => now });
  instance.startRun({
    tokenSha256: sha256("t"),
    limit: 0.01,
    start: now,
    meter: { kind: "busy", pricePerSecond: 0.0002, idleMs: 5_000 },
  });
  assert.equal((await call(url, "t")).status, 200);
  now += 3_600_000;
  assert.equal((await call(url, "t")).status, 200, "an hour later, only 10 seconds were billed");
  assert.equal(instance.usage()?.cost, 0.002);
});

const busyRun = (start: number, limit = 1) => ({
  tokenSha256: sha256("t"),
  limit,
  start,
  meter: { kind: "busy" as const, pricePerSecond: 0.001, idleMs: 0 },
});

const answer: Upstream = async () => ({
  status: 200,
  contentType: "application/json",
  body: (async function* () {
    yield JSON.stringify(completion);
  })(),
});

test("a Serverless run's budget counts only the time a worker ran", async () => {
  let now = 1_000_000;
  // Each request waits a minute in the queue: US$ 0.06 at the price of a worker's time.
  const send: Upstream = async (request) => {
    now += 60_000;
    return answer(request);
  };
  const { instance, url } = await gateway({ upstream: "unused", send, now: () => now });
  instance.startRun(busyRun(now, 0.05));
  instance.observe({ at: now, workers: "none" });
  assert.equal((await call(url, "t")).status, 200);
  instance.observe({ at: now, workers: "none" });
  assert.equal((await call(url, "t")).status, 200, "no worker ran: nothing was spent");
  // A worker ran during the second request, so its minute counts.
  instance.observe({ at: now, workers: "running" });
  assert.equal(instance.usage()?.cost, 0.06);
  assert.equal((await call(url, "t")).status, 402);
});

/** An endpoint whose requests wait until they are aborted, as when no worker comes. */
const waiting: Upstream = (request) =>
  new Promise((_, reject) => {
    request.signal.addEventListener("abort", () => reject(request.signal.reason), { once: true });
  });

test("a request that waits with no worker for the limit stops the run", async () => {
  let now = 1_000_000;
  const stops: string[] = [];
  const { instance, url } = await gateway({
    upstream: "unused",
    send: waiting,
    now: () => now,
    noWorkerMs: 60_000,
    onStop: (reason) => stops.push(reason),
  });
  instance.startRun(busyRun(now));
  // Without a request open, no worker is needed.
  instance.observe({ at: now, workers: "none" });
  now += 60_000;
  instance.observe({ at: now, workers: "none" });
  assert.ok(instance.serving);

  const request = call(url, "t", { model: "m", stream: true });
  while (!instance.usage()?.requests) await new Promise((resolve) => setTimeout(resolve, 5));
  const sample = (workers: "running" | "starting" | "none" | undefined, after: number) => {
    now += after;
    instance.observe({ at: now, workers });
  };
  sample("none", 0);
  sample("starting", 30_000);
  sample("none", 10_000);
  sample(undefined, 30_000);
  sample("none", 20_000);
  assert.ok(instance.serving, "a starting worker counts, and an unknown sample does not end it");
  sample("none", 10_000);
  assert.ok(!instance.serving);

  const reason = /No worker of the endpoint started or ran for 1 minutes while a request waited/;
  const failed = await request;
  assert.match(await failed.text(), reason);
  assert.match(stops[0] ?? "", reason);
  const refused = await call(url, "t");
  assert.equal(refused.status, 503);
  assert.match(await refused.text(), /"code":"run_stopped"/);
  assert.equal((await call(url, "other")).status, 401);
  // No worker ran, but the 50 seconds on either side of the unknown sample count.
  assert.equal(instance.endRun()?.cost, 0.05);
});

test("reports usage and manages runs only with the admin token", async () => {
  const upstream = await engine(() => ({ chunks: [JSON.stringify(completion)] }));
  const { url } = await gateway({ upstream: upstream.url });
  const admin = (path: string, token: string, body?: unknown) =>
    fetch(`${url}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: body === undefined ? null : JSON.stringify(body),
    });
  assert.equal((await admin("/usage", "t")).status, 401);
  const started = await admin("/admin/run", "admin", {
    tokenSha256: sha256("t"),
    limit: 1,
    start: Date.now(),
    pricePerSecond: 0.0002,
  });
  assert.equal(started.status, 200);
  assert.equal((await admin("/admin/run", "admin", { limit: 1 })).status, 400);
  await call(url, "t");
  const usage = (await (await admin("/usage", "admin")).json()) as Record<string, number>;
  assert.equal(usage.requests, 1);
  assert.equal(usage.inputTokens, 1200);
  const ended = (await (await admin("/admin/end", "admin", {})).json()) as Record<string, number>;
  assert.equal(ended.outputTokens, 30);
  assert.equal((await call(url, "t")).status, 401);
  assert.deepEqual(await (await fetch(`${url}/health`)).json(), { ready: true });
});

test("a pod's gateway reports its Node.js and its own file's SHA-256 on the admin route", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "gateway-")), "gateway.mjs");
  writeFileSync(file, "console.log('the gateway');\n");
  const build = gatewayBuild(file, "v24.22.1");
  assert.deepEqual(build, {
    node: "v24.22.1",
    sha256: createHash("sha256").update("console.log('the gateway');\n").digest("hex"),
  });
  assert.equal(gatewayBuild(file).node, process.version);
  assert.deepEqual(gatewayBuild(join(file, "missing")), {
    node: process.version,
    sha256: undefined,
  });

  const upstream = await engine(() => ({ chunks: [JSON.stringify(completion)] }));
  const { url } = await gateway({ upstream: upstream.url, build });
  const status = (await (
    await fetch(`${url}/admin/status`, { headers: { Authorization: "Bearer admin" } })
  ).json()) as Record<string, unknown>;
  assert.equal(status.node, "v24.22.1");
  assert.equal(status.gatewaySha256, build.sha256);
  assert.equal(status.version, 2);
  // Only the admin route says it: `/health` takes no token.
  assert.deepEqual(await (await fetch(`${url}/health`)).json(), { ready: true });
  // A gateway outside a pod, as a Serverless agent job's, has neither.
  const { instance } = await gateway({ upstream: upstream.url });
  assert.ok(!("node" in instance.status()) && !("gatewaySha256" in instance.status()));
});

test("reads a run from the admin route only with every field in range", () => {
  const hash = sha256("t");
  assert.deepEqual(
    runSettings({ tokenSha256: hash, limit: 1, start: 5, pricePerSecond: 0.1 })?.meter,
    {
      kind: "time",
      pricePerSecond: 0.1,
    },
  );
  assert.deepEqual(
    runSettings({ tokenSha256: hash, limit: 1, start: 5, pricePerSecond: 0.1, idleSeconds: 5 })
      ?.meter,
    { kind: "busy", pricePerSecond: 0.1, idleMs: 5000 },
  );
  assert.equal(
    runSettings({ tokenSha256: "x", limit: 1, start: 5, pricePerSecond: 0.1 }),
    undefined,
  );
  assert.equal(
    runSettings({ tokenSha256: hash, limit: -1, start: 5, pricePerSecond: 0.1 }),
    undefined,
  );
  assert.equal(runSettings(null), undefined);
  // The kinds its tools may use, which a group's pod prepares: optional, each a generator's once.
  const base = { tokenSha256: hash, limit: 1, start: 5, pricePerSecond: 0.1 };
  assert.deepEqual(
    runSettings({ ...base, generatorKinds: ["image", "3d", "image"] })?.generatorKinds,
    ["image", "3d"],
  );
  assert.equal("generatorKinds" in (runSettings({ ...base, generatorKinds: [] }) ?? {}), false);
  for (const generatorKinds of [["text"], ["sound"], "image", [1]]) {
    assert.equal(runSettings({ ...base, generatorKinds }), undefined, String(generatorKinds));
  }
});

/** A pod's run of a task, at US$ 0.72 per hour. */
const taskRun = (token: string, task: string, start: number, limit = 1) => ({
  ...run(token, limit),
  start,
  task,
});

/** A pod's limits, as Codeman creates it. */
const POLICY: PodPolicy = {
  startBy: 0,
  keptIdleMs: 15 * 60_000,
  runIdleMs: 30 * 60_000,
  aliveIdleMs: 5 * 60_000,
  silentIdleMs: 5 * 60_000,
};

/** Reads a run's spend with its token, as the agent job's signs of life do. */
async function sign(url: string, token: string): Promise<number> {
  const response = await fetch(`${url}/run`, { headers: { Authorization: `Bearer ${token}` } });
  await response.body?.cancel();
  return response.status;
}

test("a run that asked to sign its life is stopped 5 minutes after its last sign; before its first, after 30 without a request", async () => {
  const upstream = await engine(() => ({ chunks: [JSON.stringify(completion)] }));
  let now = 1_000_000;
  const { instance, url } = await gateway({ upstream: upstream.url, now: () => now });
  const expire = () => instance.expireRuns(POLICY.runIdleMs, POLICY.aliveIdleMs);
  instance.startRun({ ...taskRun("signs", "7", now), alive: true });
  instance.startRun({ ...taskRun("stops", "8", now), alive: true });
  instance.startRun({ ...taskRun("never", "9", now), alive: true });
  instance.startRun(taskRun("old", "10", now));
  // Each minute, two of them sign; none makes a request, as an agent running a long test.
  for (let minute = 1; minute <= 4; minute++) {
    now += 60_000;
    assert.equal(await sign(url, "signs"), 200);
    assert.equal(await sign(url, "stops"), 200);
    expire();
  }
  assert.equal(instance.lastActivity, 1_000_000, "a sign is no request of the agent");
  // One stops signing, as when its job was cancelled; the other goes on for 30 minutes.
  for (let minute = 5; minute <= 31; minute++) {
    now += 60_000;
    assert.equal(await sign(url, "signs"), 200);
    expire();
    const active = instance.status().active;
    if (minute === 5) assert.deepEqual(active, ["7", "8", "9", "10"], "no sign yet is no stop");
    if (minute === 8) assert.deepEqual(active, ["7", "8", "9", "10"]);
    if (minute === 9) assert.deepEqual(active, ["7", "9", "10"], "5 minutes after its last sign");
    if (minute === 29) assert.deepEqual(active, ["7", "9", "10"]);
    if (minute === 30) assert.deepEqual(active, ["7"], "30 minutes without a request");
  }
  assert.equal((await call(url, "stops")).status, 503);
  // The run whose job never signed, as one whose agent job never started, and the run that did
  // not ask, keep the 30 minutes without a request.
  const never = await call(url, "never");
  assert.equal(never.status, 503);
  assert.match(await never.text(), /run_stopped/);
  assert.equal((await call(url, "old")).status, 503);
  assert.equal((await call(url, "signs")).status, 200, "30 minutes without a request");
  // Without the sign's limit, as from an older loop, every run gets the minutes without a request.
  instance.startRun({ ...taskRun("alone", "11", now), alive: true });
  now += 29 * 60_000;
  instance.expireRuns(POLICY.runIdleMs);
  assert.ok((instance.status().active as string[]).includes("11"));
});

test("the admin route takes a run's sign of life as a boolean; older clients send none", () => {
  const settings = { tokenSha256: sha256("x"), limit: 1, start: 1, pricePerSecond: 1 };
  assert.equal(runSettings({ ...settings, alive: true })?.alive, true);
  assert.equal(runSettings({ ...settings, alive: false })?.alive, undefined);
  assert.equal(runSettings(settings)?.alive, undefined);
  assert.equal(runSettings({ ...settings, alive: "yes" }), undefined);
});

test("a pod whose runs were all stopped for their silence waits 5 minutes for their key jobs; 15 otherwise", async () => {
  let now = 1_000_000;
  const { instance, url } = await gateway({ upstream: "unused", now: () => now });
  const expire = () => instance.expireRuns(POLICY.runIdleMs, POLICY.aliveIdleMs);
  instance.startRun({ ...taskRun("a", "7", now), alive: true });
  instance.startRun({ ...taskRun("b", "8", now), alive: true });
  assert.equal(await sign(url, "a"), 200);
  assert.equal(await sign(url, "b"), 200);
  now += 5 * 60_000;
  expire();
  assert.equal(instance.serving, false);
  assert.equal(instance.silent, true);
  const stoppedAt = now;
  assert.equal(expiry(instance, POLICY, stoppedAt + 5 * 60_000 - 1), undefined);
  assert.match(expiry(instance, POLICY, stoppedAt + 5 * 60_000) ?? "", /no sign of life/);
  // A key job that comes keeps the pod for its task's next run, for the kept-idle time.
  now += 60_000;
  instance.endRun({ tokenSha256: sha256("a"), keep: true });
  assert.equal(instance.silent, false);
  assert.equal(expiry(instance, POLICY, now + 15 * 60_000 - 1), undefined);
  assert.match(expiry(instance, POLICY, now + 15 * 60_000) ?? "", /no key job ended them/);

  // A run stopped for its budget, or for no request, beside it: 15 minutes.
  const other = await gateway({ upstream: "unused", now: () => now });
  other.instance.startRun({ ...taskRun("c", "7", now), alive: true });
  other.instance.startRun(taskRun("d", "8", now, 0.01));
  assert.equal(await sign(other.url, "c"), 200);
  now += 5 * 60_000;
  other.instance.expireRuns(POLICY.runIdleMs, POLICY.aliveIdleMs);
  assert.equal(other.instance.serving, false);
  assert.equal(other.instance.silent, false, "run d spent its budget");
  assert.equal(expiry(other.instance, POLICY, now + 5 * 60_000), undefined);
  assert.match(expiry(other.instance, POLICY, now + 15 * 60_000) ?? "", /no key job ended them/);
});

test("serves several runs at once, each to its own token, and ending one leaves the others", async () => {
  const upstream = await engine(() => ({ chunks: [JSON.stringify(completion)] }));
  const { instance, url } = await gateway({ upstream: upstream.url });
  instance.startRun(taskRun("a", "7", Date.now()));
  instance.startRun(taskRun("b", "8", Date.now()));
  assert.equal((await call(url, "a")).status, 200);
  assert.equal((await call(url, "b")).status, 200);
  assert.equal((await call(url, "b")).status, 200);
  assert.equal(instance.usage(sha256("a"))?.requests, 1, "each run counts its own requests");
  assert.equal(instance.usage(sha256("b"))?.requests, 2);
  instance.endRun({ tokenSha256: sha256("a") });
  assert.equal((await call(url, "a")).status, 401);
  assert.equal((await call(url, "b")).status, 200);
  assert.ok(instance.serving);
  // A task's new run replaces its own last one only.
  instance.startRun(taskRun("c", "8", Date.now()));
  assert.equal((await call(url, "b")).status, 401);
  assert.equal((await call(url, "c")).status, 200);
  assert.deepEqual(instance.status().active, ["8"]);
});

test("a team's agents run at once under their task's seat, each with its own token", async () => {
  const upstream = await engine(() => ({ chunks: [JSON.stringify(completion)] }));
  const { instance, url } = await gateway({ upstream: upstream.url });
  // A run of task 7 that names no agent, as an earlier node's left open, is replaced.
  instance.startRun(taskRun("old", "7", Date.now()));
  instance.startRun({ ...taskRun("merge", "7", Date.now(), 0.5), agent: "build" });
  instance.startRun({ ...taskRun("code", "7", Date.now(), 0.3), agent: "code" });
  instance.startRun(taskRun("other", "8", Date.now()));
  assert.equal((await call(url, "old")).status, 401);
  assert.equal((await call(url, "merge")).status, 200);
  assert.equal((await call(url, "code")).status, 200);
  assert.equal((await call(url, "code")).status, 200);
  assert.equal(instance.usage(sha256("merge"))?.requests, 1, "each counts its own requests");
  assert.equal(instance.usage(sha256("code"))?.requests, 2);
  // An agent's new run replaces its own agent's only.
  instance.startRun({ ...taskRun("code2", "7", Date.now()), agent: "code" });
  assert.equal((await call(url, "code")).status, 401);
  assert.equal((await call(url, "merge")).status, 200);
  assert.equal((await call(url, "code2")).status, 200);
  // Ending one leaves the others.
  instance.endRun({ tokenSha256: sha256("merge") });
  assert.equal((await call(url, "merge")).status, 401);
  assert.equal((await call(url, "code2")).status, 200);
  assert.deepEqual(instance.status().active, ["8", "7"]);
  // The admin route takes an agent only with a task, and by a stage's name.
  const settings = { tokenSha256: sha256("x"), limit: 1, start: 1, pricePerSecond: 1 };
  assert.equal(runSettings({ ...settings, task: "7", agent: "code" })?.agent, "code");
  assert.equal(runSettings({ ...settings, agent: "code" }), undefined);
  assert.equal(runSettings({ ...settings, task: "7", agent: "../x" }), undefined);
});

test("splits each second of the pod among the runs on it, so a run that ends first pays less", async () => {
  let now = 1_000_000;
  const { instance } = await gateway({ upstream: "unused", now: () => now });
  instance.startRun(taskRun("a", "7", now));
  instance.startRun(taskRun("b", "8", now));
  now += 60_000;
  // A minute shared by two: 30 seconds each, US$ 0.006.
  const first = instance.endRun({ tokenSha256: sha256("a") });
  assert.ok(Math.abs((first?.cost ?? 0) - 0.006) < 1e-12);
  now += 60_000;
  const second = instance.endRun({ tokenSha256: sha256("b") });
  assert.ok(
    Math.abs((second?.cost ?? 0) - 0.018) < 1e-12,
    "half the first minute, the second whole",
  );
  assert.deepEqual(second?.share?.tasks, ["7", "8"]);
  assert.deepEqual(second?.share?.active, []);
  // Together, the pod's two minutes.
  assert.ok(Math.abs((first?.cost ?? 0) + (second?.cost ?? 0) - 0.024) < 1e-12);
  assert.ok(
    Math.abs((instance.usage(sha256("a"))?.cost ?? 0) - 0.006) < 1e-12,
    "an ended run's cost no longer grows",
  );
});

test("the pod's time between runs goes to the tasks that keep it, until each one's next run or release", async () => {
  let now = 1_000_000;
  const { instance } = await gateway({ upstream: "unused", now: () => now });
  instance.startRun(taskRun("a", "7", now));
  instance.startRun(taskRun("b", "8", now));
  now += 100_000;
  instance.endRun({ tokenSha256: sha256("a"), keep: true });
  // Task 8's run still uses the pod: task 7 keeps it for nothing meanwhile.
  now += 100_000;
  const b = instance.endRun({ tokenSha256: sha256("b"), keep: true });
  assert.deepEqual(b?.share?.keepers, ["7", "8"]);
  assert.ok(Math.abs((b?.share?.taskCost ?? 0) - 0.03) < 1e-12, "50 seconds, then 100");
  now += 100_000;
  instance.release("8");
  assert.deepEqual(instance.status().keepers, ["7"]);
  now += 100_000;
  instance.startRun(taskRun("c", "7", now));
  now += 100_000;
  const c = instance.endRun({ tokenSha256: sha256("c") });
  assert.ok(Math.abs((c?.cost ?? 0) - 0.02) < 1e-12, "its run alone");
  // Task 7: 50 seconds of its first run, 50 kept with task 8, 100 kept alone, and its new run.
  assert.ok(Math.abs((c?.share?.taskCost ?? 0) - 0.06) < 1e-12);
  assert.deepEqual(c?.share?.keepers, [], "a run that does not keep the pod gives it up");
});

test("a run's budget is its share; a spent run stops alone while the others go on", async () => {
  const upstream = await engine(() => ({ chunks: [JSON.stringify(completion)] }));
  let now = 1_000_000;
  const { instance, url } = await gateway({ upstream: upstream.url, now: () => now });
  // US$ 0.01 lasts 50 seconds alone, 100 when shared.
  instance.startRun(taskRun("a", "7", now, 0.01));
  instance.startRun(taskRun("b", "8", now));
  assert.equal(instance.runs[0]?.deadline, now + 50_000, "as if alone from now");
  now += 60_000;
  assert.equal((await call(url, "a")).status, 200);
  assert.equal(instance.runs[0]?.deadline, now + 20_000, "US$ 0.004 left, 20 seconds alone");
  now += 40_000;
  assert.equal((await call(url, "a")).status, 402);
  instance.expireRuns(30 * 60_000);
  assert.deepEqual(instance.status().active, ["8"]);
  assert.equal((await call(url, "a")).status, 402, "still spent once stopped");
  assert.equal((await call(url, "b")).status, 200);
  assert.ok(Math.abs((instance.usage(sha256("a"))?.cost ?? 0) - 0.01) < 1e-12);
});

test("a team agent's spent run stops alone; its task's other agents go on", async () => {
  const upstream = await engine(() => ({ chunks: [JSON.stringify(completion)] }));
  let now = 1_000_000;
  const { instance, url } = await gateway({ upstream: upstream.url, now: () => now });
  // Two agents of task 7, each with its own limit: US$ 0.01 lasts 100 seconds when shared.
  instance.startRun({ ...taskRun("a", "7", now, 0.01), agent: "build" });
  instance.startRun({ ...taskRun("b", "7", now), agent: "code" });
  now += 100_000;
  assert.equal((await call(url, "a")).status, 402);
  assert.equal((await call(url, "b")).status, 200);
  assert.ok(Math.abs((instance.usage(sha256("a"))?.cost ?? 0) - 0.01) < 1e-12);
  assert.ok(Math.abs((instance.usage(sha256("b"))?.cost ?? 0) - 0.01) < 1e-12, "its own half");
});

test("a lone spent run stops and takes no more of the pod; the pod waits for its close", async () => {
  const upstream = await engine(() => ({ chunks: [JSON.stringify(completion)] }));
  let now = 1_000_000;
  const { instance, url } = await gateway({ upstream: upstream.url, now: () => now });
  const policy: PodPolicy = { ...POLICY, startBy: 0 };
  // US$ 0.01 lasts 50 seconds alone.
  instance.startRun(taskRun("a", "7", now, 0.01));
  now += 50_000;
  assert.equal((await call(url, "a")).status, 402);
  instance.expireRuns(policy.runIdleMs);
  assert.equal(instance.serving, false);
  assert.equal(instance.awaitingClose, true);
  assert.equal(instance.deadline, undefined, "a stopped run has no deadline");
  assert.equal(expiry(instance, policy, now), undefined, "the pod waits for the run's close");
  // Ten minutes later, its share is still its limit: the pod's time since went to nobody.
  now += 10 * 60_000;
  assert.equal(expiry(instance, policy, now), undefined);
  near(instance.usage(sha256("a"))?.cost, 0.01);
  const ended = instance.endRun({ tokenSha256: sha256("a"), keep: true });
  near(ended?.cost, 0.01);
  near(ended?.share?.taskCost, 0.01);
  assert.equal(instance.awaitingClose, false);
  // A key job that retries gets the same usage, and keeps the pod once.
  const again = instance.endRun({ tokenSha256: sha256("a"), keep: true });
  near(again?.cost, 0.01);
  assert.equal(again?.requests, ended?.requests);
  assert.deepEqual(instance.status().keepers, ["7"]);
  // Without a next run, the kept-idle time counts from the close.
  now += 15 * 60_000 - 1;
  assert.equal(expiry(instance, policy, now), undefined);
  now += 1;
  assert.match(expiry(instance, policy, now) ?? "", /no run came/);
});

test("a run stopped for its budget answers 402, which agents do not retry; one stopped for its silence 503", async () => {
  // The engine answers only once the run has stopped, however long the test takes to stop it.
  let answer = () => {};
  const hold = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const upstream = await engine(() => ({ hold, chunks: [JSON.stringify(completion)] }));
  let now = 1_000_000;
  const { instance, url } = await gateway({ upstream: upstream.url, now: () => now });
  const spent = (answer: { status: number; json: () => Promise<unknown> }) => ({
    status: answer.status,
    code: answer.json().then((body) => (body as { error: { code?: string } }).error.code),
  });
  // US$ 0.01 lasts 100 seconds shared; run b goes on and then goes silent.
  instance.startRun(taskRun("a", "7", now, 0.01));
  instance.startRun(taskRun("b", "8", now));
  const inFlight = call(url, "a");
  while (!instance.usage(sha256("a"))?.requests) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  now += 100_000;
  instance.expireRuns(30 * 60_000);
  answer();
  assert.deepEqual(instance.status().active, ["8"]);
  const aborted = spent(await inFlight);
  assert.equal(aborted.status, 402, "the request in flight when the run stopped");
  assert.equal(await aborted.code, "budget_exceeded");
  const refused = spent(await call(url, "a"));
  assert.equal(refused.status, 402, "a request after the stop");
  assert.equal(await refused.code, "budget_exceeded");
  instance.endRun({ tokenSha256: sha256("a") });
  assert.equal((await call(url, "a")).status, 402, "and after its close");

  now += 30 * 60_000;
  instance.expireRuns(30 * 60_000);
  const silent = spent(await call(url, "b"));
  assert.equal(silent.status, 503);
  assert.equal(await silent.code, "run_stopped");
});

test("a pod whose stopped runs no key job ends terminates after its kept-idle time", async () => {
  let now = 1_000_000;
  const { instance } = await gateway({ upstream: "unused", now: () => now });
  const policy: PodPolicy = { ...POLICY, startBy: 0 };
  instance.startRun(taskRun("a", "7", now));
  instance.startRun(taskRun("b", "8", now, 0.01));
  // Shared, run b's US$ 0.01 lasts 100 seconds; run a goes on, then goes silent.
  now += 100_000;
  instance.expireRuns(policy.runIdleMs);
  assert.deepEqual(instance.status().active, ["7"]);
  now += 30 * 60_000 - 100_000;
  instance.expireRuns(policy.runIdleMs);
  assert.equal(instance.serving, false);
  const stoppedAt = now;
  // Run a stopped for its silence: half the first 100 seconds, then the pod alone.
  near(instance.usage(sha256("a"))?.cost, (50 + 30 * 60 - 100) * 0.0002);
  now += 10 * 60_000;
  near(instance.usage(sha256("a"))?.cost, (50 + 30 * 60 - 100) * 0.0002);
  near(instance.usage(sha256("b"))?.cost, 0.01);
  assert.equal(expiry(instance, policy, stoppedAt + 15 * 60_000 - 1), undefined);
  assert.match(
    expiry(instance, policy, stoppedAt + 15 * 60_000) ?? "",
    /no key job ended them in time/,
  );
});

test("the admin routes start, end and release the runs of tasks, and report the pod's runs", async () => {
  let now = 1_000_000;
  const { url } = await gateway({ upstream: "unused", now: () => now });
  const admin = async (path: string, body?: unknown) => {
    const response = await fetch(`${url}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { Authorization: "Bearer admin" },
      body: body === undefined ? null : JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  const start = { limit: 1, start: now, pricePerSecond: 0.0002, group: "300.ab12" };
  await admin("/admin/run", { ...start, tokenSha256: sha256("a"), task: "7" });
  await admin("/admin/run", { ...start, tokenSha256: sha256("b"), task: "8" });
  assert.equal(
    (await admin("/admin/run", { ...start, tokenSha256: sha256("c"), task: "x" })).status,
    400,
  );
  const status = (await admin("/admin/status")).body;
  assert.equal(status.version, 2);
  assert.equal(status.group, "300.ab12");
  assert.deepEqual(status.active, ["7", "8"]);
  now += 10_000;
  const ended = (await admin("/admin/end", { tokenSha256: sha256("a"), keep: true })).body;
  assert.ok(Math.abs((ended.cost as number) - 0.001) < 1e-12);
  assert.deepEqual(ended.share, {
    taskCost: ended.cost,
    tasks: ["7", "8"],
    active: ["8"],
    keepers: ["7"],
  });
  const released = (await admin("/admin/release", { task: "7" })).body;
  assert.deepEqual(released.keepers, []);
  assert.deepEqual(released.active, ["8"]);
  assert.equal((await admin("/admin/release", { task: "../7" })).status, 400);
});

test("GET /admin/log serves the pod's log as text to the admin credential alone", async () => {
  const admin = "admin-credential-0123456789abcdef";
  const runToken = "run-token-0123456789abcdef";
  const podLog = new PodLog(["rpa_POD0SCOPED0KEY0123456789abcdef"]);
  podLog.write("stdout", "[codeman] Ready, key rpa_POD0SCOPED0KEY0123456789abcdef.\n");
  const upstream = await engine(() => ({ chunks: [JSON.stringify(completion)] }));
  const { instance, url } = await gateway({
    upstream: upstream.url,
    adminSha256: sha256(admin),
    podLog,
  });
  const read = (token?: string) =>
    fetch(`${url}/admin/log`, token ? { headers: { Authorization: `Bearer ${token}` } } : {});
  // Refused as `/admin/status` refuses: without a token, with a run's, or with a wrong one.
  instance.startRun({
    tokenSha256: sha256(runToken),
    limit: 1,
    start: 0,
    meter: { kind: "time", pricePerSecond: 0.0001 },
  });
  for (const token of [undefined, runToken, "admin", `${admin}x`]) {
    const refused = await read(token);
    assert.equal(refused.status, 401);
    assert.deepEqual(await refused.json(), {
      error: { message: "Codeman gateway: Invalid token." },
    });
    const status = await fetch(`${url}/admin/status`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    assert.equal(status.status, 401);
  }
  const served = await read(admin);
  assert.equal(served.status, 200);
  assert.equal(served.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(served.headers.get("cache-control"), "no-store");
  const text = await served.text();
  assert.match(text, /^\S+Z \[codeman\] Ready, key \[redacted\]\.\n$/);
  // The tokens it matched, and the runs' hashes, are replaced from then on.
  await fetch(`${url}/v1/chat/completions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${runToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: "m", messages: [{ role: "user", content: "hi" }] }),
  });
  podLog.write("stderr", `${admin} ${runToken} ${sha256(runToken)}\n`);
  const again = await (await read(admin)).text();
  assert.ok(again.includes(`${REDACTED} ${REDACTED} ${REDACTED}\n`), again);
  // A token that did not match is never learned: it would let a caller hide the log's words.
  const unmatched = "words-of-the-log-0123";
  assert.equal((await read(unmatched)).status, 401);
  podLog.write("stdout", `${unmatched}\n`);
  assert.ok((await (await read(admin)).text()).includes(`${unmatched}\n`));
  // Outside a pod, the gateway keeps no log.
  const { url: plain } = await gateway({ upstream: upstream.url, adminSha256: sha256(admin) });
  const none = await fetch(`${plain}/admin/log`, { headers: { Authorization: `Bearer ${admin}` } });
  assert.equal(none.status, 404);
});

test("a start that failed shows in /health without its reason, which /admin/status gives", async () => {
  const { instance, url } = await gateway({ upstream: "http://127.0.0.1:1/v1" });
  instance.ready = false;
  instance.failure =
    "`m` does not fit the GPU with 4 parallel requests and a context of 64000 tokens.";
  assert.deepEqual(await (await fetch(`${url}/health`)).json(), { ready: false, failed: true });
  const status = (await (
    await fetch(`${url}/admin/status`, { headers: { Authorization: "Bearer admin" } })
  ).json()) as Record<string, unknown>;
  assert.equal(status.failure, instance.failure);
  assert.equal(status.fit, undefined);
  instance.failure = undefined;
  instance.ready = true;
  instance.fit = {
    contextLength: 131072,
    modelContextLength: 262144,
    requestedParallel: 4,
    parallel: 4,
    source: "search",
    loads: 5,
    digest: "d",
    size: 1,
    sizeVram: 1,
    family: "qwen3moe",
  };
  const fitted = (await (
    await fetch(`${url}/admin/status`, { headers: { Authorization: "Bearer admin" } })
  ).json()) as Record<string, unknown>;
  assert.deepEqual(fitted.fit, instance.fit);
  assert.deepEqual(await (await fetch(`${url}/health`)).json(), { ready: true });
});

test("the status names the engine, and a vLLM pod's settings and fit", async () => {
  const { instance, url } = await gateway({ upstream: "http://127.0.0.1:1/v1" });
  const read = async () =>
    (await (
      await fetch(`${url}/admin/status`, { headers: { Authorization: "Bearer admin" } })
    ).json()) as Record<string, unknown>;
  assert.equal((await read()).vllm, undefined, "none on an Ollama pod");
  instance.vllm = { "max-num-seqs": "4", "tool-call-parser": "qwen3_xml" };
  instance.fit = {
    engine: "vllm",
    contextLength: 131072,
    modelContextLength: 262144,
    requestedParallel: 4,
    parallel: 4,
    concurrency: 4.5,
    cacheTokens: 589824,
    source: "search",
    loads: 2,
    toolCallParser: "qwen3_xml",
  };
  const status = await read();
  assert.equal(status.engine, "fake");
  assert.deepEqual(status.vllm, instance.vllm);
  assert.deepEqual(status.fit, instance.fit);
});

test("a run whose start is its pod's billed start counts its limit from then, as its token reads it", async () => {
  const upstream = await engine(() => ({ chunks: [JSON.stringify(completion)] }));
  // The group's creation; Salad began billing it 14 minutes later, once its image was downloaded.
  let now = 1_000_000;
  const billed = now + 14 * 60_000;
  now += 15 * 60_000;
  const { instance, url } = await gateway({ upstream: upstream.url, now: () => now });
  const admin = (path: string, body: unknown) =>
    fetch(`${url}${path}`, {
      method: "POST",
      headers: { Authorization: "Bearer admin" },
      body: JSON.stringify(body),
    });
  // As `open-key` gives it, US$ 0.03: 150 seconds alone.
  const started = await admin("/admin/run", {
    tokenSha256: sha256("a"),
    limit: 0.03,
    start: billed,
    pricePerSecond: 0.0002,
    task: "1",
  });
  assert.equal(started.status, 200);
  const spend = async () =>
    (await (await fetch(`${url}/run`, { headers: { Authorization: "Bearer a" } })).json()) as {
      cost: number;
      limit: number;
      spent: boolean;
    };
  // A minute since the billed start, not 15 since the creation, which would have spent it.
  near((await spend()).cost, 0.012);
  assert.ok(Math.abs((instance.runs[0]?.deadline ?? 0) - (now + 90_000)) <= 1, "90 seconds left");
  assert.equal((await call(url, "a")).status, 200);
  now += 90_000;
  instance.expireRuns(30 * 60_000);
  assert.equal((await spend()).spent, true);
  assert.equal((await call(url, "a")).status, 402);
});

test("a run's token reads its own spend and limit, which neither counts as activity nor reaches the engine", async () => {
  const upstream = await engine(() => ({ chunks: [JSON.stringify(completion)] }));
  let now = 1_000_000;
  const { instance, url } = await gateway({ upstream: upstream.url, now: () => now });
  const spend = async (token: string) => {
    const response = await fetch(`${url}/run`, { headers: { Authorization: `Bearer ${token}` } });
    return { status: response.status, body: (await response.json()) as unknown };
  };
  assert.equal((await spend("a")).status, 401, "no run yet");
  // US$ 0.01 lasts 50 seconds alone, 100 when shared.
  instance.startRun(taskRun("a", "7", now, 0.01));
  instance.startRun(taskRun("b", "8", now));
  now += 60_000;
  const read = await spend("a");
  assert.equal(read.status, 200);
  const body = read.body as { cost: number; limit: number; spent: boolean };
  near(body.cost, 0.006);
  assert.equal(body.limit, 0.01);
  assert.equal(body.spent, false);
  assert.equal(instance.lastActivity, 1_000_000, "a read is no request of the agent");
  assert.equal((await spend("other")).status, 401);
  assert.equal((await fetch(`${url}/run`)).status, 401, "a token is needed");

  now += 40_000;
  instance.expireRuns(30 * 60_000);
  const spent = (await spend("a")).body as { cost: number; spent: boolean };
  near(spent.cost, 0.01);
  assert.equal(spent.spent, true, "the gateway refuses its requests");
  instance.endRun({ tokenSha256: sha256("a") });
  assert.equal((await spend("a")).status, 401, "an ended run's token is revoked");
  assert.equal(upstream.bodies.length, 0, "nothing reached the engine");
});

/**
 * An engine that holds each request until the test releases it, by its order of arrival, and
 * counts how many it holds at once.
 */
async function heldEngine(type = "application/json") {
  const releases: (() => void)[] = [];
  let holding = 0;
  let most = 0;
  const upstream = await engine((body) => {
    let release = () => {};
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    releases.push(release);
    holding++;
    most = Math.max(most, holding);
    void hold.then(() => holding--);
    const chunks =
      type === "text/event-stream"
        ? [`data: ${JSON.stringify({ choices: [{ delta: { content: String(body.n) } }] })}\n\n`]
        : [JSON.stringify(completion)];
    return { hold, chunks, type };
  });
  return {
    ...upstream,
    release: (index: number) => (releases[index] as () => void)(),
    most: () => most,
  };
}

/** Waits until `check` holds, as for a request to reach the engine or the gateway's queue. */
async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 400 && !check(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.ok(check(), "timed out");
}

test("completions beyond the parallel requests wait in the gateway's queue, in order", async () => {
  const upstream = await heldEngine();
  const { instance, url } = await gateway({ upstream: upstream.url });
  instance.parallel = 2;
  instance.startRun(taskRun("a", "7", Date.now()));
  instance.startRun(taskRun("b", "8", Date.now()));
  const answers = [0, 1, 2, 3].map((n) => call(url, n % 2 ? "b" : "a", { model: "m", n }));
  await until(() => upstream.bodies.length === 2 && instance.queued === 2);
  assert.deepEqual(
    upstream.bodies.map((body) => body.n),
    [0, 1],
  );
  assert.equal(instance.status().queued, 2);
  assert.equal(instance.status().parallel, 2);
  // The model list never waits.
  const models = fetch(`${url}/v1/models`, { headers: { Authorization: "Bearer a" } });
  await until(() => upstream.bodies.length === 3);
  upstream.release(2);
  assert.equal((await models).status, 200);
  upstream.release(1);
  await until(() => upstream.bodies.length === 4);
  upstream.release(0);
  await until(() => upstream.bodies.length === 5);
  assert.deepEqual(
    upstream.bodies.map((body) => body.n),
    [0, 1, undefined, 2, 3],
    "the queue's first request went first",
  );
  for (const index of [3, 4]) upstream.release(index);
  for (const answer of answers) assert.equal((await answer).status, 200);
  assert.equal(upstream.most(), 3, "two completions at the engine, and the model list");
  assert.equal(instance.queued, 0);
});

test("a request cancelled while it waits leaves the queue, and never reaches the engine", async () => {
  const upstream = await heldEngine();
  let now = 1_000_000;
  const { instance, url } = await gateway({ upstream: upstream.url, now: () => now });
  instance.parallel = 1;
  instance.startRun(taskRun("a", "7", now));
  instance.startRun(taskRun("b", "8", now));
  const first = call(url, "a");
  await until(() => upstream.bodies.length === 1);
  const controller = new AbortController();
  const cancelled = fetch(`${url}/v1/chat/completions`, {
    method: "POST",
    headers: { Authorization: "Bearer b", "Content-Type": "application/json" },
    body: JSON.stringify({ model: "m", n: "cancelled" }),
    signal: controller.signal,
  }).catch((error: unknown) => error);
  await until(() => instance.queued === 1);
  now += 5_000;
  controller.abort();
  await cancelled;
  await until(() => instance.queued === 0);
  const third = call(url, "b", { model: "m", n: "third" });
  await until(() => instance.queued === 1);
  now += 5_000;
  upstream.release(0);
  await until(() => upstream.bodies.length === 2);
  assert.equal(upstream.bodies[1]?.n, "third", "the cancelled one was skipped");
  upstream.release(1);
  assert.equal((await first).status, 200);
  assert.equal((await third).status, 200);
  const b = instance.usage(sha256("b"));
  assert.equal(b?.requests, 2);
  // The cancelled request waited 5 seconds, the third 5 more; neither was processed before.
  assert.equal(b?.podTime?.waitingMs, 10_000);
  assert.equal(b?.podTime?.processingMs, 0);
  assert.equal(instance.usage(sha256("a"))?.podTime?.processingMs, 10_000);
});

test("a streamed request is kept alive while it waits in the queue", async () => {
  const upstream = await heldEngine("text/event-stream");
  const { instance, url } = await gateway({ upstream: upstream.url, keepAliveMs: 30 });
  instance.parallel = 1;
  instance.startRun(taskRun("a", "7", Date.now()));
  const first = call(url, "a", { model: "m", stream: true, n: 1 });
  await until(() => upstream.bodies.length === 1);
  const second = call(url, "a", { model: "m", stream: true, n: 2 });
  await until(() => instance.queued === 1);
  // Long enough for the waiting stream's keep-alive comments.
  await new Promise((resolve) => setTimeout(resolve, 120));
  upstream.release(0);
  await until(() => upstream.bodies.length === 2);
  upstream.release(1);
  assert.match(await (await first).text(), /"content":"1"/);
  const text = await (await second).text();
  assert.match(text, /^: keep-alive\n\n/, "it started at once, and stayed alive");
  assert.match(text, /"content":"2"/);
});

test("waiting costs nothing; a run stopped or ended while its request waits gets its answer", async () => {
  const upstream = await heldEngine();
  let now = 1_000_000;
  const { instance, url } = await gateway({ upstream: upstream.url, now: () => now });
  instance.parallel = 1;
  // US$ 0.01 lasts 50 seconds alone.
  instance.startRun(taskRun("a", "7", now));
  instance.startRun(taskRun("b", "8", now, 0.01));
  instance.startRun(taskRun("c", "9", now));
  // 30 idle seconds among three tasks: 10 for run b.
  now += 30_000;
  const first = call(url, "a");
  await until(() => upstream.bodies.length === 1);
  const spent = call(url, "b");
  const ended = call(url, "c");
  await until(() => instance.queued === 2);
  // Run a's request is processed for 300 seconds: run b, which waits, pays nothing for it.
  now += 300_000;
  instance.expireRuns(30 * 60_000);
  near(instance.usage(sha256("b"))?.cost, 0.002);
  instance.endRun({ tokenSha256: sha256("c") });
  instance.endRun({ tokenSha256: sha256("a") });
  // Run b alone now, idle while its request waits behind run a's, which goes on after its end.
  now += 40_000;
  instance.expireRuns(30 * 60_000);
  assert.equal((await spent).status, 402, "stopped for its budget while it waited");
  upstream.release(0);
  assert.equal((await first).status, 200);
  assert.equal((await ended).status, 401, "its run ended while it waited");
  assert.equal(upstream.bodies.length, 1, "neither reached the engine");
  assert.equal(instance.queued, 0);
  near(instance.usage(sha256("b"))?.cost, 0.01);
  assert.equal(instance.usage(sha256("b"))?.podTime?.waitingMs, 340_000);
});

test("a team and another task on one pod: each run pays its requests, its task's idle part and the start it waited", async () => {
  const upstream = await heldEngine();
  const created = 1_000_000;
  let now = created + 100_000;
  const { instance, url } = await gateway({ upstream: upstream.url, now: () => now });
  instance.parallel = 1;
  // Task 7's two agents waited for the pod's start; task 8 joined it serving.
  instance.startRun({ ...taskRun("a", "7", created), agent: "build" });
  instance.startRun({ ...taskRun("b", "7", created), agent: "code" });
  instance.startRun(taskRun("c", "8", now));
  const first = call(url, "a");
  await until(() => upstream.bodies.length === 1);
  const second = call(url, "c");
  await until(() => instance.queued === 1);
  now += 10_000;
  upstream.release(0);
  await until(() => upstream.bodies.length === 2);
  now += 20_000;
  upstream.release(1);
  assert.equal((await first).status, 200);
  assert.equal((await second).status, 200);
  now += 30_000;
  const a = instance.endRun({ tokenSha256: sha256("a") });
  const b = instance.endRun({ tokenSha256: sha256("b") });
  const c = instance.endRun({ tokenSha256: sha256("c") });
  // At US$ 0.0002 a second: 100 seconds of start for the two that waited; 10 seconds of a's
  // request, then 20 of c's, which waited 10; 30 idle seconds, half to each task.
  near(a?.podTime?.start, 0.01);
  near(a?.podTime?.processing, 0.002);
  near(a?.podTime?.idle, 0.0015);
  near(b?.podTime?.start, 0.01);
  near(b?.podTime?.processing, 0);
  near(b?.podTime?.idle, 0.0015);
  near(c?.podTime?.start, 0);
  near(c?.podTime?.processing, 0.004);
  near(c?.podTime?.idle, 0.003);
  assert.equal(c?.podTime?.waitingMs, 10_000);
  assert.equal(c?.podTime?.processingMs, 20_000);
  assert.equal(a?.podTime?.processingMs, 10_000);
  // Each cost is its parts, and together they are the pod's 160 seconds.
  near(a?.cost, 0.0135);
  near((a?.cost ?? 0) + (b?.cost ?? 0) + (c?.cost ?? 0), 0.032);
  near(c?.share?.taskCost, 0.007);
});

test("a run's limit bounds its processing, idle and start together", async () => {
  const upstream = await heldEngine();
  const created = 1_000_000;
  let now = created + 20_000;
  const { instance, url } = await gateway({ upstream: upstream.url, now: () => now });
  instance.parallel = 2;
  // US$ 0.01 is 50 seconds at US$ 0.0002: 20 of them went to the pod's start, which it waited.
  instance.startRun(taskRun("a", "7", created, 0.01));
  instance.startRun(taskRun("b", "8", now));
  near(instance.usage(sha256("a"))?.podTime?.start, 0.004);
  // 10 idle seconds with task 8: 5 of them.
  now += 10_000;
  // Its request is processed alone for 25 seconds: all of them, though task 8 is on the pod.
  const request = call(url, "a");
  await until(() => upstream.bodies.length === 1);
  now += 24_000;
  instance.expireRuns(30 * 60_000);
  assert.deepEqual(instance.status().active, ["7", "8"], "US$ 0.0002 left");
  now += 1_000;
  instance.expireRuns(30 * 60_000);
  assert.deepEqual(instance.status().active, ["8"]);
  upstream.release(0);
  assert.equal((await request).status, 402, "stopped in flight, for its budget");
  const usage = instance.usage(sha256("a"));
  near(usage?.cost, 0.01);
  near(usage?.podTime?.processing, 0.005);
  near(usage?.podTime?.idle, 0.001);
  near(usage?.podTime?.start, 0.004);
});
