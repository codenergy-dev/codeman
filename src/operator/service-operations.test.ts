import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { adviceOf, factOf, type Handler, ServiceBroker } from "../testing/services.ts";
import { REUSE_MS } from "./broker.ts";
import { docsAddress } from "./documentation.ts";
import type { Operation } from "./operations.ts";
import { PROVIDERS, type ProviderName } from "./provider-keys.ts";
import { SERVICES } from "./service-names.ts";

const KEYS: Record<ProviderName, string> = {
  openrouter: "sk-or-v1-planted-0123456789abcdef0123456789abcdef",
  runpod: "rpa_PLANTED0123456789ABCDEF0123456789abcdef",
  salad: "salad_cloud_user_planted0123456789abcdef0123456789",
};
const ARGS: Record<ProviderName, Record<string, string>> = {
  openrouter: { service: "openrouter", key: KEYS.openrouter },
  runpod: { service: "runpod", key: KEYS.runpod },
  salad: { service: "salad", organization: "acme-corp", key: KEYS.salad },
};
const READS: Record<ProviderName, string> = {
  openrouter: "GET openrouter.ai/api/v1/key",
  runpod: "GET api.runpod.io/v2/account",
  salad: "GET api.salad.com/api/public/organizations/acme-corp/quotas",
};

/** The providers, which accept the keys above and hold more than the operator may show. */
async function start(
  t: TestContext,
  operations: readonly Operation[] = [],
): Promise<ServiceBroker> {
  const broker = await ServiceBroker.start(t, { operations });
  const { services } = broker;
  const bearer = (key: string, body: unknown): Handler => {
    return ({ headers }) =>
      headers.authorization === `Bearer ${key}` && !headers["salad-api-key"]
        ? { body }
        : { status: 401, body: `planted ${headers.authorization}` };
  };
  services.on(
    READS.openrouter,
    bearer(KEYS.openrouter, {
      data: { label: "sk-or-v1-pla...def", is_management_key: true, usage: 12.5 },
    }),
  );
  services.on(
    READS.runpod,
    bearer(KEYS.runpod, { id: "user_2abc123", email: "planted@example.com" }),
  );
  services.on(READS.salad, ({ headers }) =>
    headers["salad-api-key"] === KEYS.salad && !headers.authorization
      ? { body: { container_groups_quotas: { max_created_container_groups: 9 } } }
      : { status: 401, body: "planted" },
  );
  return broker;
}

const wrongKey = (service: ProviderName) => `${KEYS[service].slice(0, -4)}0000`;

test("C-7: a key is checked by one GET before the person confirms, and again after", async (t) => {
  const broker = await start(t);
  for (const service of PROVIDERS) {
    const { sent } = { sent: () => broker.services.sent(READS[service]).length };
    const asked = await broker.me.request("service.connect", ARGS[service]);
    assert.equal(sent(), 1);
    assert.deepEqual(broker.file.credentials[service], undefined);
    assert.ok(!asked.bytes.includes(KEYS[service]));
    const answer = await broker.me.confirm(asked, "password", broker.password.given());
    assert.deepEqual(answer.result, { advice: [] });
    assert.equal(sent(), 2);
    assert.equal(broker.file.credentials[service], KEYS[service]);
    const { state } = await broker.check(service);
    assert.equal(state, "connected");
  }
  // Every call of the test: only reads, each with its own key, to its own host.
  assert.equal(broker.services.requests.length, 9);
  for (const { to, headers, url } of broker.services.requests) {
    const service = PROVIDERS.find((name) => to === READS[name]);
    assert.ok(service, to);
    const text = JSON.stringify([headers, url]);
    for (const name of PROVIDERS) assert.equal(text.includes(KEYS[name]), name === service);
  }
});

test("C-7: what a key may do is said as far as its provider says it", async (t) => {
  const broker = await start(t);
  const facts = async (service: ProviderName) => {
    const caller = broker.caller();
    const asked = await caller.request("service.connect", ARGS[service]);
    return [factOf(asked, "account"), factOf(asked, "permission"), factOf(asked, "warning")];
  };
  const [none, unsaid, level] = await facts("openrouter");
  assert.deepEqual([none], ["not reported"]);
  assert.match(String(unsaid), /does not report whether it is read only/);
  assert.match(String(level), /Read only access level, for the whole organization/);
  const [account, unknown, readOnly] = await facts("runpod");
  assert.deepEqual([account, unknown], ["user_2abc123", "not reported by Runpod"]);
  assert.match(String(readOnly), /Read Only/);
  const [organization, everything] = await facts("salad");
  assert.equal(organization, "acme-corp");
  assert.match(String(everything), /everything that its Salad user can do/);
});

test("a key that does not work is refused before the person confirms, and nothing is kept", async (t) => {
  const broker = await start(t);
  const { services } = broker;
  const cases: [ProviderName, Handler | undefined, Record<string, string>, RegExp][] = [
    ["openrouter", undefined, { key: wrongKey("openrouter") }, /OpenRouter refused.*401/],
    ["runpod", undefined, { key: wrongKey("runpod") }, /Runpod refused.*401/],
    ["salad", undefined, { key: wrongKey("salad") }, /Salad refused.*401/],
    [
      "openrouter",
      () => ({ body: { data: { is_management_key: false, label: "planted" } } }),
      {},
      /not a management key/,
    ],
    ["openrouter", () => ({ body: { data: {} } }), {}, /cannot read/],
    ["runpod", () => ({ status: 403, body: "planted" }), {}, /refused.*403/],
    ["runpod", () => ({ body: { id: `planted ${KEYS.runpod}` } }), {}, /cannot read/],
    ["salad", () => ({ status: 404 }), {}, /does not reach the organization acme-corp/],
    ["salad", () => ({ body: "planted" }), {}, /cannot read/],
  ];
  for (const [service, handler, more, why] of cases) {
    if (handler) services.on(READS[service], handler);
    const { error, request } = await broker.me.ask("service.connect", {
      ...ARGS[service],
      ...more,
    });
    assert.equal(request, undefined);
    assert.match(String(error?.message), why);
  }
  assert.deepEqual(broker.file, { credentials: {}, settings: {} });
  assert.doesNotMatch(broker.visible, /planted/i);
});

test("a key that stops working while the person reads is not saved", async (t) => {
  const broker = await start(t);
  const asked = await broker.me.request("service.connect", ARGS.runpod);
  broker.services.on(READS.runpod, { body: { id: "user_another" } });
  const changed = await broker.me.confirm(asked, "password", broker.password.given());
  assert.equal(changed.error?.code, "changed");
  assert.deepEqual(broker.file.credentials, {});
});

test("B-12: another service's key is refused before it is sent anywhere", async (t) => {
  const broker = await start(t);
  const cases: [ProviderName, string][] = [
    ["runpod", KEYS.openrouter],
    ["salad", KEYS.openrouter],
    ["openrouter", KEYS.runpod],
    ["runpod", `ghu_${"a".repeat(30)}`],
    ["salad", `github_pat_${"a".repeat(30)}`],
    ["runpod", `eyJ${"a".repeat(30)}`],
  ];
  for (const [service, key] of cases) {
    const { error } = await broker.me.ask("service.connect", { ...ARGS[service], key });
    assert.equal(error?.code, "bad-arguments", key);
  }
  // Without a known form, it is known because the vault holds it.
  await broker.do("service.connect", ARGS.salad);
  const { error } = await broker.me.ask("service.connect", { ...ARGS.runpod, key: KEYS.salad });
  assert.equal(error?.code, "failed");
  assert.equal(broker.services.sent("GET api.runpod.io").length, 0);
  // A key that went to the wrong service first, and was refused there, can still go to its own.
  await broker.me.ask("service.replace", { ...ARGS.salad, key: KEYS.runpod });
  assert.ok((await broker.do("service.connect", ARGS.runpod)).result);
});

test("C-14: connecting Salad warns not to change the key; the rest says what it also stops", async (t) => {
  const broker = await start(t);
  const connect = await broker.me.request("service.connect", ARGS.salad);
  const copy = /Copy the current key.*Do not choose Change API Key.*Codeman's jobs/;
  assert.match(factOf(connect, "warning"), copy);
  await broker.me.confirm(connect, "password", broker.password.given());
  const shared = /If Codeman's jobs use this Salad user too.*stops their new runs.*ends the runs/;
  const replace = await broker.me.request("service.replace", ARGS.salad);
  assert.match(factOf(replace, "warning"), copy);
  assert.match(factOf(replace, "left"), shared);
  const steps = docsAddress("docs/operator/credentials.md#sharing-the-jobs-user");
  assert.ok(factOf(replace, "left").includes(` Follow ${steps} to change it`));
  const replaced = await broker.me.confirm(replace, "password", broker.password.given());
  assert.deepEqual(adviceOf(replaced), ["change-salad-key", "shared-salad-key"]);
  const disconnect = await broker.me.request("service.disconnect", { service: "salad" });
  assert.match(factOf(disconnect, "left"), shared);
  const gone = await broker.me.confirm(disconnect, "password", broker.password.given());
  assert.deepEqual(adviceOf(gone), ["change-salad-key", "shared-salad-key"]);
});

test("C-14: whatever asks, Salad gets at most 20 requests a minute", async (t) => {
  const broker = await start(t);
  await broker.do("service.connect", ARGS.salad);
  const codes = new Set<string>();
  for (let asked = 0; asked < 30; asked += 1) {
    const key = wrongKey("salad");
    const { error } = await broker.me.ask("service.replace", { ...ARGS.salad, key });
    codes.add(String(error?.code));
  }
  assert.equal(broker.services.sent("GET api.salad.com").length, 20);
  assert.deepEqual([...codes], ["failed", "busy"]);
});

test("C-8: disconnecting deletes the credential from the file, and says what is left", async (t) => {
  const broker = await start(t);
  for (const service of PROVIDERS) await broker.do("service.connect", ARGS[service]);
  const left: Record<ProviderName, [string, RegExp]> = {
    openrouter: ["delete-openrouter-key", /until you delete it in OpenRouter's settings/],
    runpod: ["delete-runpod-key", /until you disable or delete it in Runpod's console/],
    salad: ["change-salad-key", /until it is changed at Salad/],
  };
  for (const [index, service] of PROVIDERS.entries()) {
    const asked = await broker.me.request("service.disconnect", { service });
    const [code, text] = left[service];
    assert.match(factOf(asked, "left"), text);
    const answer = await broker.me.confirm(asked, "password", broker.password.given());
    assert.equal(adviceOf(answer)[0], code);
    // Only this one is gone.
    assert.deepEqual(Object.keys(broker.file.credentials).sort(), PROVIDERS.slice(index + 1));
    assert.equal((await broker.check(service)).state, "missing");
    const { error } = await broker.me.ask("service.disconnect", { service });
    assert.match(String(error?.message), /holds nothing of/);
  }
  assert.deepEqual(broker.file, { credentials: {}, settings: {} });
  // The key of a moment ago is still held back: an answer with it is refused.
  broker.services.on(READS.runpod, { body: { id: KEYS.openrouter } });
  const { error } = await broker.me.ask("service.connect", ARGS.runpod);
  assert.match(String(error?.message), /held a credential/);
});

test("a replaced key keeps nothing of the earlier one, which is named for its removal", async (t) => {
  const broker = await start(t);
  assert.match(
    String((await broker.me.ask("service.replace", ARGS.runpod)).error?.message),
    /not connected.*Use service\.connect/,
  );
  await broker.do("service.connect", ARGS.runpod);
  const again = await broker.me.ask("service.connect", ARGS.runpod);
  assert.match(String(again.error?.message), /connected already.*Use service\.replace/);
  const key = wrongKey("runpod");
  broker.services.on(READS.runpod, { body: { id: "user_2abc123" } });
  assert.deepEqual(adviceOf(await broker.do("service.replace", { ...ARGS.runpod, key })), [
    "delete-runpod-key",
  ]);
  assert.deepEqual(broker.file.credentials, { runpod: key });
});

test("O-3: no service changes without a proof, and none is read while the vault is locked", async (t) => {
  const broker = await start(t);
  await broker.do("service.connect", ARGS.runpod);
  const calls = broker.services.requests.length;
  for (const [op, args] of [
    ["service.connect", ARGS.openrouter],
    ["service.replace", ARGS.runpod],
    ["service.disconnect", { service: "runpod" }],
  ] as const) {
    const caller = broker.caller();
    const { request, result } = await caller.ask(op, args);
    assert.ok(request && !result, op);
  }
  assert.deepEqual(Object.keys(broker.file.credentials), ["runpod"]);
  assert.equal(broker.services.sent("POST").length, 0);
  assert.equal(broker.services.requests.length, calls + 2);
  const locked = await ServiceBroker.start(t);
  locked.broker.lock("asked");
  for (const [op, args] of [
    ["service.check", { service: "runpod" }],
    ["service.connect", ARGS.runpod],
  ] as const) {
    assert.equal((await locked.me.ask(op, args)).error?.code, "locked");
  }
  assert.equal(locked.services.requests.length, 0);
});

test("O-5: an argument out of its form never reaches a service", async (t) => {
  const broker = await start(t);
  const wrong: Record<string, unknown>[] = [
    { service: "planted" },
    { service: "runpod" },
    { service: "github", how: "planted" },
    { service: "github", how: "register", owner: "a/b", kind: "user", pool: false },
    { service: "github", how: "code", "client-id": "https://example.com" },
    { service: "google", how: "script", project: "planted';x" },
    { service: "google", how: "script", project: "PROJECT" },
    { service: "google", how: "finish", "project-number": "12/../3" },
    { ...ARGS.runpod, key: "short" },
    { ...ARGS.runpod, key: `${KEYS.runpod}\r\nX-Planted: 1` },
    { ...ARGS.runpod, key: `${KEYS.runpod} ` },
    { ...ARGS.runpod, organization: "acme" },
    { ...ARGS.salad, organization: "acme/../other" },
    { ...ARGS.salad, organization: "acme?planted=1" },
    { ...ARGS.salad, url: "https://example.com" },
  ];
  for (const args of wrong) {
    const { error } = await broker.me.ask("service.connect", args);
    assert.equal(error?.code, "bad-arguments", JSON.stringify(args));
    assert.doesNotMatch(String(error?.message), /planted/i);
  }
  assert.equal(broker.services.requests.length, 0);
});

test("the same check asked again within 30 seconds is not made again", async (t) => {
  const broker = await start(t);
  await broker.do("service.connect", ARGS.runpod);
  const sent = () => broker.services.sent(READS.runpod).length;
  const before = sent();
  const others = [broker.caller(), broker.caller(), broker.me];
  const answers = await Promise.all(
    others.map((caller) => caller.ask("service.check", { service: "runpod" })),
  );
  const [first] = answers;
  for (const { result } of answers) assert.deepEqual(result, first?.result);
  assert.equal(sent(), before + 1);
  broker.pass(REUSE_MS - 1000);
  assert.deepEqual(await broker.check("runpod"), first?.result);
  // Another service is another read.
  assert.equal((await broker.check("salad")).state, "missing");
  broker.pass(1000);
  assert.notDeepEqual(await broker.check("runpod"), first?.result);
  assert.equal(sent(), before + 2);
  // After a change of the vault, the earlier answer is worth nothing.
  await broker.do("service.disconnect", { service: "runpod" });
  assert.equal((await broker.check("runpod")).state, "missing");
});

test("the check says how each service is, and when it looked", async (t) => {
  const broker = await start(t);
  for (const service of SERVICES) {
    const { checked, ...found } = await broker.check(service);
    assert.deepEqual(found, { service, state: "missing" });
    assert.equal(checked, new Date(broker.clock.wall()).toISOString());
  }
  await broker.do("service.connect", ARGS.salad);
  const states: [Handler, string, RegExp][] = [
    [() => ({ status: 401, body: "planted" }), "refused", /refused the credential/],
    [() => ({ status: 404, body: "planted" }), "refused", /does not reach/],
    [() => ({ status: 503, body: "planted" }), "unreachable", /status 503/],
    [() => "cut", "unreachable", /could not be reached/],
    [
      () => ({ status: 302, headers: { Location: "https://example.com/planted" } }),
      "unreachable",
      /another address/,
    ],
  ];
  for (const [handler, state, why] of states) {
    broker.services.on(READS.salad, handler);
    broker.pass(REUSE_MS);
    const found = await broker.check("salad");
    assert.equal(found.state, state);
    assert.match(String(found.problem), why);
  }
  assert.doesNotMatch(broker.visible, /planted/);
});

test("L-1, L-2: a line has its service, and no secret nor what was not confirmed", async (t) => {
  const name = { type: "text", max: 40, pattern: /[a-z-]+/ } as const;
  const read: Operation = {
    name: "test.read-one",
    class: "safe-read",
    arguments: {
      service: { form: { type: "choice", of: ["runpod"] } },
      name: { form: name },
    },
    facts: [],
    returns: {},
    target: { service: "service", within: "name" },
    run: () => ({}),
  };
  const broker = await start(t, [read]);
  await broker.do("service.connect", ARGS.salad);
  await broker.check("salad");
  const about = broker
    .lines()
    .filter(({ operation }) => operation?.startsWith("service."))
    .map(({ operation, target, outcome }) => [operation, target, outcome]);
  assert.deepEqual(about, [
    ["service.connect", "salad/acme-corp", undefined],
    ["service.connect", "salad/acme-corp", "done"],
    ["service.check", "salad", "done"],
  ]);
  // Without a proof, a caller cannot make lines that differ, so they share one.
  for (let made = 0; made < 40; made += 1) {
    const project = `project-number-${made}`;
    const caller = broker.caller();
    await caller.request("service.connect", { service: "google", how: "script", project });
    caller.leave();
  }
  for (const given of ["planted-one", "planted-two"]) {
    await broker.me.ask("test.read-one", { service: "runpod", name: given });
  }
  const reads = broker.lines().filter(({ operation }) => operation === "test.read-one");
  assert.deepEqual(
    reads.map(({ target }) => target),
    ["runpod"],
  );
  const cancelled = broker.lines().filter(({ outcome }) => outcome === "cancelled");
  assert.deepEqual(
    cancelled.map(({ target }) => target),
    ["google"],
  );
  assert.doesNotMatch(JSON.stringify(broker.lines()), /planted|project-number/i);
});
