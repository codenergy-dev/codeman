import assert from "node:assert/strict";
import { createPublicKey, verify } from "node:crypto";
import { type TestContext, test } from "node:test";
import { adviceOf, factOf, ServiceBroker, type ServiceRequest, turn } from "../testing/services.ts";
import { REUSE_MS } from "./broker.ts";
import { newPrivateKey, publicJwk, setupScript, signedToken } from "./google.ts";
import type { VaultContents } from "./vault.ts";

const PROJECT = "my-project-1";
const NUMBER = "123456789012";
const POOL = `projects/${NUMBER}/locations/global/workloadIdentityPools/codeman-operator`;
const AUDIENCE = `https://iam.googleapis.com/${POOL}/providers/vault`;
const ACCOUNT = `codeman-operator@${PROJECT}.iam.gserviceaccount.com`;
const SCRIPT = { service: "google", how: "script", project: PROJECT };
const FINISH = { service: "google", how: "finish", "project-number": NUMBER };
const DENIED = {
  status: 403,
  body: { error: { code: 403, status: "PERMISSION_DENIED", message: "planted" } },
};

const part = (token: string, index: number) =>
  JSON.parse(Buffer.from(token.split(".")[index] as string, "base64url").toString());

/** Google's side: the keys that the provider has, and how long it refuses the new account. */
class Google {
  keys: ReturnType<typeof publicJwk>[] = [];
  refusals = 0;
  readonly signed: string[] = [];
  readonly given: string[] = [];

  constructor(broker: ServiceBroker) {
    broker.services.on("POST sts.googleapis.com/v1/token", (call) => this.#exchange(call));
    broker.services.on("POST iamcredentials.googleapis.com/", ({ to, headers, body }) => {
      if (this.refusals > 0) {
        this.refusals -= 1;
        return DENIED;
      }
      const path = decodeURIComponent(to);
      assert.ok(path.endsWith(`/v1/projects/-/serviceAccounts/${ACCOUNT}:generateAccessToken`), to);
      assert.equal(headers.authorization, `Bearer ${this.given.at(-1)}`);
      const { lifetime } = JSON.parse(body);
      assert.match(lifetime, /^\d+s$/);
      const expireTime = new Date(broker.clock.wall() + 3_600_000).toISOString();
      return { body: { accessToken: this.#give("ya29.access"), expireTime } };
    });
  }

  #give(start: string): string {
    this.given.push(`${start}-${newPrivateKey()}`);
    return this.given.at(-1) as string;
  }

  #exchange({ body }: ServiceRequest) {
    const form = body.startsWith("{")
      ? new Map<string, string>(Object.entries(JSON.parse(body)))
      : new Map(new URLSearchParams(body));
    const token = [...form.values()].find((value) => /^eyJ/.test(value)) as string;
    this.signed.push(token);
    const { kid, alg } = part(token, 0);
    const key = this.keys.find((one) => one.kid === kid);
    const [text, signature] = [token.slice(0, token.lastIndexOf(".")), token.split(".")[2]];
    const good =
      key &&
      alg === "ES256" &&
      verify(
        "sha256",
        Buffer.from(text),
        { key: createPublicKey({ format: "jwk", key: { ...key } }), dsaEncoding: "ieee-p1363" },
        Buffer.from(signature as string, "base64url"),
      );
    if (!good) return { status: 400, body: { error: "invalid_grant", error_description: token } };
    return { body: { access_token: this.#give("federated"), expires_in: 3600 } };
  }
}

const start = async (t: TestContext, contents?: VaultContents) => {
  const broker = await ServiceBroker.start(t, contents ? { contents } : {});
  return { broker, google: new Google(broker) };
};

/** The public key of a script, as the person's Cloud Shell gets it. */
function keyOf(answer: Record<string, unknown> | undefined) {
  const [, key] = /^key='(.*)'$/m.exec(String(answer?.script)) ?? [];
  return JSON.parse(key as string) as ReturnType<typeof publicJwk>;
}

test("C-4: the broker makes the key, and only its public half leaves, in the script", async (t) => {
  const { broker, google } = await start(t);
  const { result, error } = await broker.do("service.connect", SCRIPT);
  assert.ok(result, error?.message);
  const { "google.next-key": secret, ...others } = broker.file.credentials;
  assert.deepEqual(others, {});
  const jwk = keyOf(result);
  assert.deepEqual(jwk, publicJwk(secret as string));
  // Without `d`, which is the private half, and without the fields that Google does not list.
  assert.deepEqual(Object.keys(jwk).sort(), ["alg", "crv", "kid", "kty", "use", "x", "y"]);
  assert.match(String(result.script), new RegExp(`^project='${PROJECT}'$`, "m"));
  assert.doesNotMatch(String(result.script), /@(?:PROJECT|KEY)@/);
  // Asked again, it is the same key: a script that already ran stays good.
  const again = await broker.do("service.connect", SCRIPT);
  assert.equal(again.result?.script, result.script);
  assert.match(
    String((await broker.check("google")).problem),
    /Run the script in the project my-project-1/,
  );
  assert.ok(!broker.visible.includes(secret as string));
  const { d: _, ...point } = { d: "", ...jwk };
  assert.ok(createPublicKey({ format: "jwk", key: point }));
  assert.equal(google.signed.length, 0);
});

test("C-4: each vault has a key of its own", () => {
  const keys = new Set(Array.from({ length: 50 }, newPrivateKey));
  assert.equal(keys.size, 50);
  for (const key of keys) assert.equal(Buffer.from(key, "base64url").length, 32);
});

test("C-6: a token lasts 5 minutes in all, for one audience and one subject", () => {
  const key = newPrivateKey();
  const now = Date.UTC(2027, 0, 4, 12, 0, 0, 999);
  const token = signedToken(key, AUDIENCE, now);
  const { iss, sub, aud, iat, exp, ...rest } = part(token, 1);
  assert.deepEqual(
    [iss, sub, aud, rest],
    ["https://operator.codeman.invalid", "codeman-operator", AUDIENCE, {}],
  );
  assert.equal(exp - iat, 300);
  assert.ok(iat * 1000 <= now && exp * 1000 - now <= 300_000);
  assert.deepEqual(part(token, 0), { alg: "ES256", kid: publicJwk(key).kid, typ: "JWT" });
});

test("C-6: connecting trades a token of the vault, waits while Google refuses the new access", async (t) => {
  const { broker, google } = await start(t);
  const { result } = await broker.do("service.connect", SCRIPT);
  google.keys = [keyOf(result)];
  google.refusals = 3;
  const asked = await broker.me.request("service.connect", FINISH);
  assert.equal(factOf(asked, "project"), PROJECT);
  const answer = broker.me.confirm(asked, "password", broker.password.given());
  const began = broker.clock.monotonic();
  await broker.wait(() => google.refusals === 0 && google.given.some((one) => /^ya29/.test(one)));
  assert.deepEqual((await answer).result, { project: PROJECT, advice: [] });
  const seconds = (broker.clock.monotonic() - began) / 1000;
  assert.ok(seconds >= 45 && seconds < 120, `${seconds} s`);
  assert.ok(
    google.signed.length === 4 && google.signed.every((one) => part(one, 1).aud === AUDIENCE),
  );
  const { credentials, settings } = broker.file;
  assert.deepEqual(Object.keys(credentials), ["google.key"]);
  assert.deepEqual(settings, { "google.project": PROJECT, "google.project-number": NUMBER });
  const { state, account } = await broker.check("google");
  assert.deepEqual([state, account], ["connected", PROJECT]);
  // Someone removes the key at Google.
  google.keys = [];
  broker.pass(REUSE_MS);
  assert.equal((await broker.check("google")).state, "refused");
  for (const secret of [...google.signed, ...google.given, credentials["google.key"] as string]) {
    assert.ok(!broker.visible.includes(secret));
  }
  assert.equal(broker.services.sent("GET").length, 0);
});

test("only the refusal of new access is tried again, and not for ever", async (t) => {
  const { broker, google } = await start(t);
  const { result } = await broker.do("service.connect", SCRIPT);
  // The script did not run: Google does not know the key.
  const { error } = await broker.do("service.connect", FINISH);
  assert.match(String(error?.message), /does not accept the vault's key.*script ran to its end/);
  assert.equal(google.signed.length, 1);
  assert.deepEqual(Object.keys(broker.file.credentials), ["google.next-key"]);
  google.keys = [keyOf(result)];
  google.refusals = Number.POSITIVE_INFINITY;
  const answer = broker.do("service.connect", FINISH);
  let done = false;
  void answer.finally(() => {
    done = true;
  });
  const began = broker.clock.monotonic();
  await broker.wait(() => done, 5000);
  assert.ok(broker.clock.monotonic() - began <= 9 * 60_000);
  assert.match(String((await answer).error?.message), /still refuses.*after 8 minutes/);
  // What the person ran is still good, so they only try again.
  google.refusals = 0;
  assert.ok((await broker.do("service.connect", FINISH)).result);
});

test("a lock ends the wait for Google", async (t) => {
  const { broker, google } = await start(t);
  google.keys = [keyOf((await broker.do("service.connect", SCRIPT)).result)];
  google.refusals = Number.POSITIVE_INFINITY;
  const answer = broker.do("service.connect", FINISH);
  await broker.wait(() => google.signed.length > 0, 0);
  await turn();
  broker.broker.lock("asked");
  assert.equal((await answer).error?.code, "locked");
  await broker.ended;
});

test("C-8: a new key takes the place of the earlier one, which is named for its removal", async (t) => {
  const { broker, google } = await start(t);
  google.keys = [keyOf((await broker.do("service.connect", SCRIPT)).result)];
  await broker.do("service.connect", FINISH);
  const earlier = google.keys[0]?.kid as string;
  google.keys.push(keyOf((await broker.do("service.replace", SCRIPT)).result));
  // Until the new one works, the earlier one is in use.
  broker.pass(REUSE_MS);
  assert.equal((await broker.check("google")).state, "connected");
  assert.equal(part(google.signed.at(-1) as string, 0).kid, earlier);
  const { result } = await broker.do("service.replace", FINISH);
  assert.match(JSON.stringify(result?.advice), new RegExp(`remove-google-key.*${earlier}`));
  const kid = google.keys[1]?.kid as string;
  const asked = await broker.me.request("service.disconnect", { service: "google" });
  assert.match(factOf(asked, "left"), new RegExp(`${kid}.*pool codeman-operator`));
  const gone = await broker.me.confirm(asked, "password", broker.password.given());
  assert.deepEqual(adviceOf(gone), ["remove-google-key"]);
  assert.deepEqual(broker.file, { credentials: {}, settings: {} });
});

test("L-2: hostile answers of Google leave nothing in an answer or the log", async (t) => {
  const key = newPrivateKey();
  const { broker, google } = await start(t, {
    credentials: { "google.key": key },
    settings: { "google.project": PROJECT, "google.project-number": NUMBER },
  });
  google.keys = [publicJwk(key)];
  const answers = [
    { status: 200, body: { error: "planted", error_description: `planted ${key}` } },
    { status: 200, body: "planted" },
    { status: 400, body: { error: "invalid_grant", error_description: `planted ${key}` } },
    { status: 200, body: { access_token: 7 } },
    { status: 403, body: { error: { status: "PERMISSION_DENIED", message: "planted" } } },
    { status: 302, headers: { Location: "https://example.com/planted" } },
  ];
  for (const answer of answers) {
    broker.services.on("POST iamcredentials.googleapis.com/", answer);
    broker.pass(REUSE_MS);
    const { state, problem } = await broker.check("google");
    assert.match(String(state), /^(?:refused|unreachable)$/);
    assert.match(String(problem), /^Google Cloud /);
  }
  assert.doesNotMatch(broker.visible, /planted/);
  assert.ok(!broker.visible.includes(key));
});

test("nothing leaves the single quotes of the script", () => {
  assert.throws(() => setupScript("a'; rm -rf x; '", newPrivateKey()), TypeError);
});
