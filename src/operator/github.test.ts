import assert from "node:assert/strict";
import * as fs from "node:fs";
import { type TestContext, test } from "node:test";
import { GitHubService, PEM, WEBHOOK_SECRET } from "../testing/github-service.ts";
import { adviceOf, factOf, holdPort, ServiceBroker, turn, visit } from "../testing/services.ts";
import { REUSE_MS } from "./broker.ts";
import { appAddress, PERMISSIONS } from "./github.ts";
import { RETURN_PORTS, returnAddress } from "./loopback.ts";
import type { Operation } from "./operations.ts";
import type { VaultContents } from "./vault.ts";

const REGISTER = { service: "github", how: "register", owner: "acme", kind: "organization" };
const SIGN_IN = { service: "github", how: "sign-in" };
const HOUR = 3_600_000;

type Started = { address: string; until: string; code?: string };

const startBroker = async (
  t: TestContext,
  options: Parameters<typeof ServiceBroker.start>[1] = {},
) => {
  const broker = await ServiceBroker.start(t, options);
  return { broker, github: new GitHubService(broker.services) };
};

/** A broker whose vault has the App already, and a sign-in when asked for one. */
async function withApp(t: TestContext, signedIn = false, options = {}) {
  const { broker, github } = await startBroker(t, options);
  await connectApp(broker, github);
  if (signedIn) await signIn(broker, github);
  return { broker, github };
}

async function start(broker: ServiceBroker, args: object, op = "service.connect") {
  const { result, error } = await broker.do(op, args as Record<string, unknown>);
  assert.ok(result, error?.message);
  return result as unknown as Started;
}

async function connectApp(broker: ServiceBroker, github: GitHubService, pool = false) {
  const { address } = await start(broker, { ...REGISTER, pool });
  const registration = github.register((await visit(address)).body);
  const page = await visit(registration.back);
  await broker.wait(() => hasEnded(broker), 0);
  return { ...registration, page };
}

async function signIn(broker: ServiceBroker, github: GitHubService, op = "service.connect") {
  const { address } = await start(broker, SIGN_IN, op);
  const page = await visit(github.signIn(address));
  await broker.wait(() => hasEnded(broker), 0);
  return { address, page };
}

/** Whether no attempt is under way: the log has a second line for what went on after an answer. */
function hasEnded(broker: ServiceBroker): boolean {
  const lines = broker
    .lines()
    .filter(({ operation }) => /^service\.(?:connect|replace)$/.test(operation ?? ""));
  // The start, the answer, and the end of what went on.
  return lines.length % 3 === 0;
}

const attempt = async (broker: ServiceBroker) =>
  (await broker.check("github")).attempt as { state: string; problem?: string } | undefined;

test("C-1, C-9, C-11: an App is registered, and its key and webhook secret are dropped", async (t) => {
  const { broker, github } = await startBroker(t);
  const { action, manifest, page } = await connectApp(broker, github, true);
  assert.match(
    action,
    /^https:\/\/github\.com\/organizations\/acme\/settings\/apps\/new\?state=[\w-]{43}$/,
  );
  const { name, redirect_url, ...rest } = manifest;
  assert.match(String(name), /^codeman-operator-[0-9a-f]{6}$/);
  // The one it listened on, which here is any free one.
  assert.match(String(redirect_url), /^http:\/\/127\.0\.0\.1:\d+\/github\/return$/);
  assert.deepEqual(rest, {
    url: "https://github.com/acme",
    description: rest.description,
    public: true,
    hook_attributes: { url: "https://example.com/unused", active: false },
    callback_urls: RETURN_PORTS.map(returnAddress),
    request_oauth_on_install: false,
    default_events: [],
    default_permissions: { ...PERMISSIONS },
  });
  assert.ok(Object.values(PERMISSIONS).every((level) => level === "read"));
  // The browser leaves the address that had the code.
  assert.deepEqual(
    [page.status, page.headers.location, page.body],
    [303, `https://github.com/apps/${github.slug}/installations/new`, ""],
  );
  const { credentials, settings } = broker.file;
  assert.deepEqual(credentials, { "github.client-secret": github.client.secret });
  assert.deepEqual(settings, {
    "github.app": github.slug,
    "github.client-id": github.client.id,
    "github.owner": "organization/acme",
  });
  const everything = `${JSON.stringify(broker.saved().contents)}${broker.visible}`;
  for (const secret of [PEM, "BEGIN RSA", WEBHOOK_SECRET]) assert.ok(!everything.includes(secret));
  assert.ok(!broker.visible.includes(github.client.secret));
  const { state, problem } = await broker.check("github");
  assert.equal(state, "unfinished");
  assert.match(String(problem), /Install it on each organization, then sign in/);
});

test("C-1: nothing of the App's private key is written, not even for a moment", async (t) => {
  const written: Buffer[] = [];
  const files = {
    ...fs,
    writeSync: ((descriptor: number, bytes: Buffer, ...rest: number[]) => {
      written.push(Buffer.from(bytes));
      return fs.writeSync(descriptor, bytes, ...(rest as [number, number]));
    }) as typeof fs.writeSync,
  };
  const { broker, github } = await startBroker(t, { options: { files } });
  await connectApp(broker, github);
  assert.ok(written.length > 0);
  // The vault's file is encrypted, so this looks at what the broker ever put in the vault too.
  assert.ok(!Buffer.concat(written).includes("planted"));
  assert.deepEqual(Object.keys(broker.file.credentials), ["github.client-secret"]);
});

test("C-9, C-11: a sign-in names the port that listens, and shows no secret", async (t) => {
  const { broker, github } = await withApp(t);
  const { address, until } = await start(broker, SIGN_IN);
  const { origin, pathname, searchParams } = new URL(address);
  assert.equal(`${origin}${pathname}`, "https://github.com/login/oauth/authorize");
  assert.equal(Date.parse(until) - broker.clock.wall(), 600_000);
  const { state, code_challenge, redirect_uri, ...rest } = Object.fromEntries(searchParams);
  assert.deepEqual(rest, {
    client_id: github.client.id,
    code_challenge_method: "S256",
    prompt: "select_account",
  });
  assert.match(`${state} ${code_challenge}`, /^[\w-]{43} [\w-]{43}$/);
  // It listens already: a request there gets an answer.
  assert.equal((await visit(redirect_uri as string)).status, 404);
  assert.equal((await broker.check("github")).state, "waiting");

  const page = await visit(github.signIn(address));
  assert.match(page.body, /You are signed in/);
  await broker.wait(() => hasEnded(broker), 0);
  const { service, checked: _, ...found } = await broker.check("github");
  assert.deepEqual(found, {
    state: "connected",
    account: { untrusted: "octocat" },
    organizations: [{ untrusted: "acme" }],
    permission: "read only",
    "client-id": github.client.id,
    install: `https://github.com/apps/${github.slug}/installations/new`,
  });
  assert.equal(service, "github");
  const trade = broker.services.sent("POST github.com/login/oauth/access_token")[0];
  const form = new URLSearchParams(trade?.body);
  assert.equal(form.get("redirect_uri"), redirect_uri);
  const secrets = [form.get("code_verifier"), form.get("code"), ...github.given];
  for (const secret of [...secrets, github.client.secret]) {
    assert.ok(secret && !`${broker.visible}${page.body}`.includes(secret));
  }
  // Nobody listens anymore.
  await assert.rejects(visit(redirect_uri as string));
  const sent = broker.services.requests.filter(({ headers }) => headers.authorization);
  assert.ok(sent.length > 0 && sent.every(({ to }) => to.startsWith("GET api.github.com/")));
});

test("C-10: with every port taken, no address is given, and the text names them", async (t) => {
  const ports = [await holdPort(t), await holdPort(t)];
  const { broker } = await startBroker(t, { ports });
  const { error } = await broker.do("service.connect", { ...REGISTER, pool: false });
  for (const port of ports) assert.match(String(error?.message), new RegExp(`\\b${port}\\b`));
  assert.deepEqual(broker.file, { credentials: {}, settings: {} });
  assert.equal((await broker.check("github")).state, "missing");
});

test("C-2: a return after 10 minutes finds nobody, and the check says why", async (t) => {
  const { broker, github } = await withApp(t);
  const { address } = await start(broker, SIGN_IN);
  const back = github.signIn(address);
  broker.pass(599_000);
  assert.equal((await visit(back.replace(/state=.*/, "state=wrong"))).status, 404);
  assert.equal((await broker.check("github")).state, "waiting");
  // Its time passed, and the tick that closes the listener did not come yet.
  broker.clock.pass(1000);
  assert.equal((await visit(back)).status, 404);
  broker.pass(1000);
  await broker.wait(() => hasEnded(broker), 0);
  await assert.rejects(visit(back));
  const { state, problem } = (await attempt(broker)) as { state: string; problem?: string };
  assert.deepEqual([state, problem], ["failed", "Nobody came back from GitHub in 10 minutes."]);
  assert.equal(broker.services.sent("POST github.com").length, 0);
});

test("C-12: a registration that does not end says which App to delete, even later", async (t) => {
  const { broker, github } = await startBroker(t);
  const failures: [string, () => void, (back: string) => string][] = [
    ["another owner", () => Object.assign(github, { owner: "mallory" }), (back) => back],
    [
      "a permission to write",
      () => Object.assign(github, { owner: "acme", permissions: { contents: "write" } }),
      (back) => back,
    ],
    ["no code", () => {}, (back) => back.replace(/code=\w+/, "error=planted")],
    ["an unknown code", () => {}, (back) => back.replace(/code=\w+/, "code=planted")],
  ];
  for (const [name, change, going] of failures) {
    change();
    const { address } = await start(broker, { ...REGISTER, pool: false });
    const { back, manifest } = github.register((await visit(address)).body);
    const page = await visit(going(back));
    assert.deepEqual(
      [page.status, page.headers.location],
      [303, "https://github.com/organizations/acme/settings/apps"],
      name,
    );
    await broker.wait(() => hasEnded(broker), 0);
    const { state, problem, attempt: last } = await broker.check("github");
    const delete_ = `If GitHub lists it in https://github.com/organizations/acme/settings/apps, delete it there`;
    assert.equal(state, "unfinished", name);
    for (const text of [problem, (last as { problem: string }).problem]) {
      assert.ok(String(text).includes(delete_) && String(text).includes(String(manifest.name)));
      assert.doesNotMatch(String(text), /planted/);
    }
    assert.deepEqual(broker.file.credentials, {});
  }
  // The next registration tells it before the person confirms, and so does disconnecting.
  const next = await broker.me.request("service.connect", { ...REGISTER, pool: false });
  assert.match(factOf(next, "earlier"), /delete it there/);
  const other = broker.caller();
  const asked = await other.request("service.disconnect", { service: "github" });
  assert.match(factOf(asked, "left"), /delete it there/);
});

test("C-12: a crash during a registration leaves in the vault what the person must hear", async (t) => {
  const { broker, github } = await startBroker(t);
  await start(broker, { ...REGISTER, kind: "user", owner: "octocat", pool: false });
  // What the next broker finds, as if this one had just stopped.
  const next = await startBroker(t, { contents: broker.file });
  const { state, problem } = await next.broker.check("github");
  assert.equal(state, "unfinished");
  assert.match(
    String(problem),
    /codeman-operator-\w{6} did not end.*github\.com\/settings\/apps, delete/,
  );
  assert.equal(github.given.length, 0);
});

test("C-3: a renewed pair is in the file before its token is used, once for all calls", async (t) => {
  const { broker, github } = await withApp(t, true);
  const first = github.pair;
  const seen: VaultContents[] = [];
  broker.services.on("GET api.github.com/user", ({ headers, to }) => {
    if (headers.authorization === `Bearer ${github.pair?.access}`) seen.push(broker.file);
    else return { status: 401 };
    return {
      body: to.endsWith("installations") ? { installations: [] } : { login: "octocat" },
    };
  });
  const count = () => broker.services.sent("POST github.com/login/oauth/access_token").length;
  const before = count();
  // Later than the 15 minutes that the vault stays open without a proof.
  await keepOpen(broker, 8 * HOUR - 5 * 60_000 - 1000);
  await broker.check("github");
  assert.equal(count(), before, "a token that lasts is not renewed");
  await keepOpen(broker, REUSE_MS + 1000);
  seen.length = 0;
  const callers = [broker.me, broker.caller(), broker.caller()];
  const answers = await Promise.all(
    callers.map((caller) => caller.ask("service.check", { service: "github" })),
  );
  assert.ok(answers.every(({ result }) => result?.state === "connected"));
  assert.equal(count(), before + 1);
  assert.notEqual(github.pair?.refresh, first?.refresh);
  assert.equal(seen[0]?.credentials["github.refresh-token"], github.pair?.refresh);
  assert.equal(seen[0]?.credentials["github.access-token"], github.pair?.access);
  const form = new URLSearchParams(
    broker.services.sent("POST github.com/login/oauth/access_token").at(-1)?.body,
  );
  assert.equal(form.get("client_secret"), github.client.secret);
});

/** Lets hours pass with a proof now and then, so that the vault stays open. */
async function keepOpen(broker: ServiceBroker, ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= 600_000) {
    broker.clock.pass(0);
    for (let step = Math.min(left, 600_000); step > 0; step -= 20_000) {
      broker.clock.pass(Math.min(step, 20_000));
      broker.broker.tick();
    }
    await broker.me.unlock("password", broker.password.given());
  }
}

test("C-3: calls that need a token at the same time share one renewal", async (t) => {
  // As the reads of a longer operation will: each asks for the token by itself.
  const reads: Operation = {
    name: "test.reads",
    class: "safe-read",
    arguments: {},
    facts: [],
    returns: { same: { type: "boolean" } },
    run: async (context) => {
      const tokens = Array.from({ length: 5 }, () => context.services.github.token(context));
      return { same: new Set(await Promise.all(tokens)).size === 1 };
    },
  };
  const { broker } = await withApp(t, true, { operations: [reads] });
  await keepOpen(broker, 8 * HOUR);
  const before = broker.services.sent("POST").length;
  const callers = [broker.me, broker.caller()];
  for (const { result } of await Promise.all(callers.map((one) => one.ask("test.reads")))) {
    assert.deepEqual(result, { same: true });
  }
  assert.equal(broker.services.sent("POST").length, before + 1);
});

test("C-3: a pair that cannot be saved is not used, and is saved before the next use", async (t) => {
  let full = false;
  const files = {
    ...fs,
    writeSync: ((...args: Parameters<typeof fs.writeSync>) => {
      if (full) throw Object.assign(new Error("full"), { code: "ENOSPC" });
      return fs.writeSync(...args);
    }) as typeof fs.writeSync,
  };
  const { broker, github } = await withApp(t, true, { options: { files } });
  const first = github.pair;
  await keepOpen(broker, 8 * HOUR);
  full = true;
  const reads = broker.services.sent("GET").length;
  const { error } = await broker.me.ask("service.check", { service: "github" });
  assert.equal(error?.code, "failed");
  assert.notEqual(github.pair?.refresh, first?.refresh);
  assert.equal(broker.services.sent("GET").length, reads, "the new token was used");
  assert.equal(broker.file.credentials["github.refresh-token"], first?.refresh);
  full = false;
  const trades = broker.services.sent("POST").length;
  assert.equal((await broker.check("github")).state, "connected");
  assert.equal(broker.services.sent("POST").length, trades, "it asked for another pair");
  assert.equal(broker.file.credentials["github.refresh-token"], github.pair?.refresh);
});

test("C-3, B-7: a lock waits for a renewal under way, and its pair is saved", async (t) => {
  const { broker, github } = await withApp(t, true);
  await keepOpen(broker, 8 * HOUR);
  let give = () => {};
  const waits = new Promise<void>((resolve) => {
    give = resolve;
  });
  let asked = false;
  broker.services.on("POST github.com/login/oauth/access_token", async () => {
    asked = true;
    await waits;
    const { access, refresh } = github.newPair();
    const times = { expires_in: 28_800, refresh_token_expires_in: 15_897_600 };
    return { body: { access_token: access, refresh_token: refresh, ...times } };
  });
  const check = broker.me.ask("service.check", { service: "github" });
  await broker.wait(() => asked, 0);
  broker.broker.lock("sleep");
  for (let turns = 0; turns < 10; turns += 1) await turn();
  assert.equal(broker.hasEnded, false, "the lock did not wait");
  give();
  assert.equal((await check).error?.code, "locked");
  await broker.ended;
  assert.equal(broker.file.credentials["github.refresh-token"], github.pair?.refresh);
});

test("C-3: when a crash loses a pair, the check says to sign in again", async (t) => {
  const { broker, github } = await withApp(t, true);
  // GitHub gave a pair, and the broker ended before writing it.
  github.newPair();
  await keepOpen(broker, 8 * HOUR);
  const { state, problem } = await broker.check("github");
  assert.deepEqual([state, problem], ["refused", "The sign-in to GitHub ended. Sign in again."]);
  // It is refused as a connection, and replaced as one.
  const { error } = await broker.me.ask("service.connect", SIGN_IN);
  assert.match(String(error?.message), /Use service\.replace/);
  await signIn(broker, github, "service.replace");
  assert.equal((await broker.check("github")).state, "connected");
});

test("a new sign-in ends the earlier one, before it asks for the new pair", async (t) => {
  const { broker, github } = await withApp(t, true);
  const first = github.pair as { access: string; refresh: string };
  await signIn(broker, github, "service.replace");
  assert.deepEqual(github.revoked, [first.access, first.refresh]);
  const order = broker.services.sent("POST").map(({ to }) => to.replace(/.*\//, ""));
  assert.deepEqual(order.slice(-2), ["revoke", "access_token"]);
  assert.equal((await broker.check("github")).state, "connected");
});

test("C-8: disconnecting revokes both tokens, and leaves nothing in the file", async (t) => {
  const { broker, github } = await withApp(t, true);
  const { access, refresh } = github.pair as { access: string; refresh: string };
  const asked = await broker.me.request("service.disconnect", { service: "github" });
  assert.match(factOf(asked, "left"), /Authorized GitHub Apps\) and revoke the operator App/);
  const settings = `https://github.com/organizations/acme/settings/apps/${github.slug}`;
  assert.ok(
    factOf(asked, "left").includes(` open ${settings}/advanced and choose Delete GitHub App`),
  );
  const answer = await broker.me.confirm(asked, "password", broker.password.given());
  assert.deepEqual(adviceOf(answer), ["revoke-github", "delete-github-app"]);
  assert.ok(JSON.stringify(answer.result).includes(`${settings}/advanced `));
  assert.deepEqual(github.revoked, [access, refresh]);
  const [call] = broker.services.sent("POST api.github.com/credentials/revoke");
  assert.equal(call?.headers.authorization, undefined);
  assert.deepEqual(broker.file, { credentials: {}, settings: {} });
  assert.equal((await broker.check("github")).state, "missing");
});

test("C-8: disconnecting forgets the sign-in even when GitHub does not answer", async (t) => {
  const { broker } = await withApp(t, true);
  broker.services.on("POST api.github.com/credentials/revoke", { status: 500, body: "planted" });
  const answer = await broker.do("service.disconnect", { service: "github" });
  assert.equal(adviceOf(answer)[0], "github-not-asked");
  assert.deepEqual(broker.file, { credentials: {}, settings: {} });
});

test("disconnecting ends a sign-in under way, and its return finds nobody", async (t) => {
  const { broker, github } = await withApp(t);
  const { address } = await start(broker, SIGN_IN);
  await broker.do("service.disconnect", { service: "github" });
  await turn();
  await assert.rejects(visit(github.signIn(address)));
  assert.deepEqual(broker.file.credentials, {});
  assert.equal((await broker.check("github")).attempt, undefined);
});

test("of two sign-ins, only the last one goes on", async (t) => {
  const { broker, github } = await withApp(t);
  const first = await start(broker, SIGN_IN);
  const second = await start(broker, SIGN_IN);
  await turn();
  await assert.rejects(visit(github.signIn(first.address)));
  await visit(github.signIn(second.address));
  await broker.wait(async () => (await broker.check("github")).state === "connected", 0);
});

test("a lock ends a sign-in under way, and closes its port", async (t) => {
  const { broker, github } = await withApp(t);
  const { address } = await start(broker, SIGN_IN);
  broker.broker.lock("asked");
  await broker.ended;
  await assert.rejects(visit(github.signIn(address)));
  const ended = broker.lines().filter(({ operation }) => operation === "service.connect");
  assert.deepEqual([ended.at(-1)?.outcome, ended.at(-1)?.code], ["cancelled", "locked"]);
});

test("the device flow signs in without a client secret, and renews without one", async (t) => {
  const { broker, github } = await startBroker(t);
  github.waiting = [
    { error: "authorization_pending" },
    { error: "slow_down", interval: 10 },
    { error: "authorization_pending" },
  ];
  const args = { service: "github", how: "code", "client-id": github.client.id };
  const { address, code } = await start(broker, args);
  // Never the address that the answer gives.
  assert.deepEqual([address, code], ["https://github.com/login/device", "WDJB-MJHT"]);
  const polls = () => broker.services.sent("POST github.com/login/oauth/access_token").length;
  const times: number[] = [];
  const began = broker.clock.monotonic();
  await broker.wait(() => {
    if (polls() > times.length) times.push((broker.clock.monotonic() - began) / 1000);
    return hasEnded(broker);
  });
  assert.equal(times.length, 4);
  const gaps = times.map((at, index) => at - (times[index - 1] ?? 0));
  // Never sooner than GitHub asked for, and slower once it said so.
  assert.ok((gaps[0] as number) >= 5 && (gaps[1] as number) >= 5, String(gaps));
  assert.ok((gaps[2] as number) >= 10 && (gaps[3] as number) >= 10, String(gaps));
  const { credentials, settings } = broker.file;
  assert.deepEqual(Object.keys(credentials).sort(), [
    "github.access-token",
    "github.refresh-token",
  ]);
  assert.equal(settings["github.via"], "code");
  await keepOpen(broker, 8 * HOUR);
  assert.equal((await broker.check("github")).state, "connected");
  for (const { body } of broker.services.sent("POST github.com")) {
    assert.ok(!body.includes("client_secret"), body);
  }
});

test("the device flow says why it ended, and quotes nothing", async (t) => {
  const { broker, github } = await startBroker(t);
  const args = { service: "github", how: "code", "client-id": github.client.id };
  const cases: [Record<string, unknown>, RegExp][] = [
    [{ error: "access_denied" }, /cancelled on GitHub/],
    [{ error: "expired_token" }, /not typed in time/],
    [{ error: "planted", error_description: "planted" }, /^GitHub refused the sign-in/],
    [{ error: { planted: 1 } }, /^GitHub refused the sign-in/],
    [{ access_token: "planted" }, /cannot read/],
  ];
  for (const [answer, text] of cases) {
    github.waiting = [answer];
    await start(broker, args);
    await broker.wait(() => hasEnded(broker));
    const { problem } = (await attempt(broker)) as { problem?: string };
    assert.match(String(problem), text);
    assert.doesNotMatch(broker.visible, /planted(?!client)/i);
  }
  broker.services.on("POST github.com/login/device/code", {
    body: { error: "device_flow_disabled", error_description: "planted" },
  });
  const { error } = await broker.do("service.connect", args);
  // Of another computer's App, only the client ID is known.
  assert.match(String(error?.message), /turns on Enable Device Flow in its settings on GitHub and/);
  assert.equal((await attempt(broker))?.state, undefined);
  assert.deepEqual(broker.file, { credentials: {}, settings: {} });
});

test("the device flow of the vault's own App names the page of its settings", async (t) => {
  const { broker, github } = await withApp(t);
  const settings = `https://github.com/organizations/acme/settings/apps/${github.slug}`;
  const args = { service: "github", how: "code", "client-id": github.client.id };
  const { result } = await broker.do("service.connect", args);
  assert.ok(
    JSON.stringify(result?.advice).includes(` opens ${settings} on GitHub, and turns off `),
  );
  broker.services.on("POST github.com/login/device/code", {
    body: { error: "device_flow_disabled" },
  });
  const { error } = await broker.do("service.connect", args);
  assert.ok(error?.message.includes(` turns on Enable Device Flow in ${settings} and `));
});

test("the address of an App is of its owner, and nothing in a name leaves its place", () => {
  const of = (settings: Record<string, string>) => appAddress({ credentials: {}, settings });
  assert.equal(
    of({ "github.owner": "user/octocat", "github.app": "codeman-operator-abc123" }),
    "https://github.com/settings/apps/codeman-operator-abc123",
  );
  assert.equal(
    of({ "github.owner": "organization/a?b", "github.app": "../x#y" }),
    "https://github.com/organizations/a%3Fb/settings/apps/..%2Fx%23y",
  );
  assert.equal(of({ "github.owner": "user/octocat" }), undefined);
  assert.equal(of({ "github.app": "x" }), undefined);
});

test("a sign-in that never ends is refused", async (t) => {
  const { broker, github } = await withApp(t);
  github.onTokens = ({ access_token }) => ({ body: { access_token, token_type: "bearer" } });
  await signIn(broker, github);
  assert.match(String((await attempt(broker))?.problem), /never end/);
  assert.deepEqual(Object.keys(broker.file.credentials), ["github.client-secret"]);
});

test("L-2: hostile answers of GitHub leave nothing in an answer or the log", async (t) => {
  const { broker, github } = await withApp(t, true);
  const pass = () => broker.pass(REUSE_MS);
  const { access, refresh } = github.pair as { access: string; refresh: string };
  // An account named after a token, which has the form of a name.
  github.login = access.replace("ghu_", "");
  pass();
  const { account } = await broker.check("github");
  assert.deepEqual(account, { untrusted: "[vault: github.access-token]" });
  github.login = refresh;
  pass();
  const named = { untrusted: "[vault: github.refresh-token]" };
  assert.deepEqual((await broker.check("github")).account, named);
  for (const login of ["a b", "\u202eevil", "a".repeat(101), 7, null, { login: access }]) {
    pass();
    github.organizations = [login as string];
    github.login = "octocat";
    assert.equal((await broker.check("github")).state, "unreachable", String(login));
  }
  broker.services.on("GET api.github.com/user", { status: 401, body: `planted ${access}` });
  pass();
  const { state, problem } = await broker.check("github");
  assert.deepEqual([state, problem], ["refused", "GitHub refused the credential (status 401)."]);
  for (const secret of [refresh, access]) assert.ok(!broker.visible.includes(secret));
});
