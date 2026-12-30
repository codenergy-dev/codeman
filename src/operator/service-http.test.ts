import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { type TestContext, test } from "node:test";
import { ManualClock } from "../testing/operator.ts";
import { FakeServices, turn } from "../testing/services.ts";
import { ServiceError } from "./errors.ts";
import { RULES, SERVICE_TIMEOUT_MS, ServiceHttp } from "./service-http.ts";
import { SERVICES, type ServiceName } from "./service-names.ts";
import { Timers } from "./timers.ts";

const TOKEN = "planted-credential-of-the-other-service";
const RUNPOD = "https://api.runpod.io/v2/account";

async function start(t: TestContext) {
  const services = await FakeServices.start(t);
  const clock = new ManualClock();
  const timers = new Timers(clock);
  const http = new ServiceHttp(services.network.fetch, clock, timers, (service) =>
    service === "salad" ? [] : [TOKEN],
  );
  return { services, clock, timers, http };
}

const kind = (expected: string) => (error: Error) =>
  error instanceof ServiceError && error.kind === expected && !/planted/.test(error.message);

test("B-12: each service has its own whole hosts, and no two share one", () => {
  const hosts = Object.fromEntries(SERVICES.map((name) => [name, RULES[name].hosts]));
  assert.deepEqual(hosts, {
    github: ["github.com", "api.github.com"],
    google: [
      "sts.googleapis.com",
      "iamcredentials.googleapis.com",
      "firestore.googleapis.com",
      "firebaserules.googleapis.com",
      "iam.googleapis.com",
      "cloudresourcemanager.googleapis.com",
    ],
    openrouter: ["openrouter.ai"],
    runpod: ["api.runpod.io"],
    salad: ["api.salad.com"],
  });
});

test("B-12: nothing is sent but over HTTPS, to a host of the service itself", async (t) => {
  const { services, http } = await start(t);
  const wrong: [ServiceName, string][] = [
    ["runpod", "http://api.runpod.io/v2/account"],
    ["runpod", "https://api.salad.com/v2/account"],
    ["runpod", "https://api.runpod.io.example.com/v2/account"],
    ["runpod", "https://example.com/api.runpod.io"],
    ["runpod", "https://api.runpod.io:8443/v2/account"],
    ["runpod", "https://api.runpod.io@example.com/"],
    ["runpod", "https://user:password@api.runpod.io/"],
    ["runpod", "https://api.runpod.io./v2/account"],
    ["runpod", "https://rest.runpod.io/v1/pods"],
    ["runpod", "https://api.runpod.io/v2/../account"],
    ["runpod", "https://API.runpod.io/v2/account"],
    ["github", "https://uploads.github.com/"],
    ["google", "https://storage.googleapis.com/"],
    ["salad", "https://api.runpod.io/"],
  ];
  for (const [service, url] of wrong) {
    await assert.rejects(http.bytes(service, url), TypeError, url);
  }
  assert.equal(services.requests.length, 0);
});

test("B-12: a credential of another service stays, wherever it was put", async (t) => {
  const { services, http } = await start(t);
  for (const call of [
    { headers: { Authorization: `Bearer ${TOKEN}` } },
    { headers: { Authorization: `Basic ${Buffer.from(`x:${TOKEN}`).toString("base64")}` } },
  ]) {
    await assert.rejects(http.bytes("runpod", RUNPOD, call), TypeError);
  }
  await assert.rejects(http.bytes("runpod", `${RUNPOD}?key=${TOKEN}`), TypeError);
  const revoke = { method: "POST", body: JSON.stringify({ credentials: [TOKEN] }) } as const;
  const address = "https://api.github.com/credentials/revoke";
  await assert.rejects(http.bytes("github", address, revoke), TypeError);
  assert.equal(services.requests.length, 0);
  services.on("GET api.salad.com/", { body: {} });
  // It is Salad's own.
  await http.json("salad", "https://api.salad.com/", { headers: { "Salad-Api-Key": TOKEN } });
  assert.equal(services.requests[0]?.headers["salad-api-key"], TOKEN);
});

test("B-12: a redirect fails the call, and nobody follows it", async (t) => {
  const { services, http } = await start(t);
  for (const status of [301, 302, 303, 307, 308]) {
    for (const to of ["https://example.com/planted", "/v2/other", RUNPOD]) {
      services.on("GET api.runpod.io", { status, headers: { Location: to } });
      await assert.rejects(http.json("runpod", RUNPOD), kind("redirect"));
    }
  }
  assert.equal(services.requests.length, 15);
  assert.ok(services.requests.every(({ to }) => to === "GET api.runpod.io/v2/account"));
});

test("C-7: only the listed addresses take a POST, and none of OpenRouter, Runpod or Salad", async (t) => {
  const { services, http } = await start(t);
  assert.deepEqual(
    [RULES.openrouter, RULES.runpod, RULES.salad].map(({ posts }) => posts),
    [[], [], []],
  );
  const wrong: [ServiceName, string][] = [
    ["openrouter", "https://openrouter.ai/api/v1/keys"],
    ["runpod", "https://api.runpod.io/v2/pods"],
    ["salad", "https://api.salad.com/api/public/organizations/acme/projects"],
    ["github", "https://api.github.com/repos/acme/app/issues"],
    ["github", "https://api.github.com/login/oauth/access_token"],
    ["github", "https://api.github.com/app-manifests/a/b/conversions"],
    ["google", "https://sts.googleapis.com/v1/token/more"],
    ["google", "https://cloudresourcemanager.googleapis.com/v3/projects/a-project:setIamPolicy"],
    ["google", "https://cloudresourcemanager.googleapis.com/v3/folders/1:getIamPolicy"],
    [
      "google",
      "https://firestore.googleapis.com/v1/projects/a/databases/(default)/documents:commit",
    ],
    ["google", "https://iam.googleapis.com/v1/projects/a/serviceAccounts"],
    ["google", "https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/a@b:signBlob"],
  ];
  for (const [service, url] of wrong) {
    await assert.rejects(http.bytes(service, url, { method: "POST" }), TypeError, url);
  }
  assert.equal(services.requests.length, 0);
});

test("C-7: no other code of the operator calls the network, nor names another method", () => {
  const directory = new URL("./", import.meta.url);
  const code = readdirSync(directory, { recursive: true, encoding: "utf8" }).filter((name) =>
    /(?<!\.test)\.ts$/.test(name),
  );
  for (const name of code) {
    const source = readFileSync(new URL(name, directory), "utf8");
    assert.doesNotMatch(source, /"(?:PUT|PATCH|DELETE)"/, name);
    // `run.ts` only sets the certificates.
    if (name !== "run.ts")
      assert.doesNotMatch(source, /"node:(?:https|http2|tls|dgram|dns)"/, name);
    if (name !== "services.ts") assert.doesNotMatch(source, /(?<![.\w#])fetch\(/, name);
  }
});

test("C-14: Salad gets at most 20 requests in any minute, the failed ones included", async (t) => {
  const { services, clock, http } = await start(t);
  const call = () => http.json("salad", "https://api.salad.com/");
  for (let done = 0; done < 20; done += 1) {
    if (done === 10) {
      services.on("GET api.salad.com", { body: {} });
      clock.pass(30_000);
    }
    await call().catch(() => {});
  }
  await assert.rejects(call(), { code: "busy", message: /at most 20 times a minute.*in 30 s/ });
  clock.pass(29_999);
  await assert.rejects(call(), { code: "busy" });
  clock.pass(1);
  for (let done = 0; done < 10; done += 1) await call();
  await assert.rejects(call(), { code: "busy" });
  assert.equal(services.requests.length, 30);
  // One service at its limit does not stop the others.
  services.on("GET api.runpod.io", { body: {} });
  await http.json("runpod", RUNPOD);
});

test("C-14: work of many calls does not start when the minute has no room for them", async (t) => {
  const { services, clock, http } = await start(t);
  services.on("GET api.salad.com", { body: {} });
  const call = () => http.json("salad", "https://api.salad.com/");
  for (let done = 0; done < 15; done += 1) {
    await call();
    clock.pass(1000);
  }
  http.needRoom("salad", 5);
  // The first call is 15 seconds old, and the third one 13.
  assert.throws(() => http.needRoom("salad", 6), { code: "busy", message: /in 45 s/ });
  assert.throws(() => http.needRoom("salad", 8), { code: "busy", message: /in 47 s/ });
  http.needRoom("runpod", 60);
  clock.pass(47_000);
  http.needRoom("salad", 8);
  assert.equal(services.requests.length, 15);
});

test("a service that asks for a pause is not one that refuses the credential", async (t) => {
  const { services, http } = await start(t);
  const cases: [number, Record<string, string>, string][] = [
    [429, {}, "limited"],
    [403, { "x-ratelimit-remaining": "0" }, "limited"],
    [403, { "retry-after": "60" }, "limited"],
    [403, { "x-ratelimit-remaining": "12" }, "refused"],
    [401, { "retry-after": "60" }, "refused"],
    [503, { "retry-after": "60" }, "answered"],
  ];
  for (const [status, headers, expected] of cases) {
    services.on("GET api.runpod.io", { status, headers, body: "planted" });
    await assert.rejects(http.json("runpod", RUNPOD), kind(expected), `${status}`);
  }
});

test("L-2: a failure says what happened in this code's own words", async (t) => {
  const { services, http } = await start(t);
  const cases: [number, unknown, string][] = [
    [401, { message: "planted" }, "refused"],
    [403, "planted", "refused"],
    [404, { error: "planted" }, "answered"],
    [500, "<html>planted", "answered"],
    [200, '{"planted', "unreadable"],
    [200, `"${"planted".repeat(200_000)}"`, "unreadable"],
  ];
  for (const [status, body, expected] of cases) {
    services.on("GET api.runpod.io", { status, body });
    const failure = http.json("runpod", RUNPOD, { reasons: ["PLANTED_REASON"] });
    await assert.rejects(failure, (error: ServiceError) => {
      assert.ok(kind(expected)(error), `${status}: ${error.message}`);
      assert.deepEqual([error.cause, error.reason], [undefined, undefined]);
      return true;
    });
  }
  services.on("GET api.runpod.io", { status: 403, body: { error: { status: "KNOWN" } } });
  await assert.rejects(http.json("runpod", RUNPOD, { reasons: ["KNOWN"] }), { reason: "KNOWN" });
  services.on("GET api.runpod.io", () => "cut");
  await assert.rejects(http.json("runpod", RUNPOD), kind("unreachable"));
});

test("a call ends when its time passes, or when the vault locks", async (t) => {
  const { services, clock, timers, http } = await start(t);
  services.on("GET api.runpod.io", () => "hang");
  const slow = assert.rejects(http.json("runpod", RUNPOD), kind("slow"));
  while (services.requests.length < 1) await turn();
  clock.pass(SERVICE_TIMEOUT_MS - 1);
  timers.tick();
  await turn();
  clock.pass(1);
  timers.tick();
  await slow;
  const lock = new AbortController();
  const cut = assert.rejects(
    http.json("runpod", RUNPOD, { signal: lock.signal }),
    kind("cancelled"),
  );
  while (services.requests.length < 2) await turn();
  lock.abort();
  await cut;
});
