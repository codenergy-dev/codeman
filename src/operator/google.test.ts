import assert from "node:assert/strict";
import { createPublicKey } from "node:crypto";
import { readFileSync } from "node:fs";
import { type TestContext, test } from "node:test";
import { GoogleService, keyOf, part } from "../testing/google-service.ts";
import { adviceOf, factOf, ServiceBroker, turn } from "../testing/services.ts";
import { REUSE_MS } from "./broker.ts";
import { findFormats } from "./credential-formats.ts";
import { discardedKeys, newPrivateKey, publicJwk, publicPoint, signedToken } from "./google.ts";
import { removalOf, SETUP_COMMIT, SETUP_SHA256, setupOf } from "./google-setup.ts";
import type { VaultContents } from "./vault.ts";

const PROJECT = "my-project-1";
const NUMBER = "123456789012";
const POOL = `projects/${NUMBER}/locations/global/workloadIdentityPools/codeman-operator`;
const AUDIENCE = `https://iam.googleapis.com/${POOL}/providers/vault`;
const SCRIPT = { service: "google", how: "script", project: PROJECT };
const FINISH = { service: "google", how: "finish", "project-number": NUMBER };
const start = async (t: TestContext, contents?: VaultContents) => {
  const broker = await ServiceBroker.start(t, contents ? { contents } : {});
  return { broker, google: new GoogleService(broker) };
};

test("C-4: the broker makes the key, and only its public half leaves, in the command", async (t) => {
  const { broker, google } = await start(t);
  const { result, error } = await broker.do("service.connect", SCRIPT);
  assert.ok(result, error?.message);
  const { "google.next-key": secret, ...others } = broker.file.credentials;
  assert.deepEqual(others, {});
  const jwk = keyOf(result);
  assert.deepEqual(jwk, publicJwk(secret as string));
  // Exactly this comes out of the layers: a hash, a commit and a public key are no credential.
  const path = "src/operator/google-setup.sh";
  const raw = `https://raw.githubusercontent.com/codenergy-dev/codeman/${SETUP_COMMIT}/${path}`;
  assert.equal(
    result.command,
    `curl -fsSL -o codeman-operator.sh ${raw} && echo '${SETUP_SHA256}  codeman-operator.sh' | sha256sum -c && bash codeman-operator.sh ${PROJECT} ${jwk.x}.${jwk.y}`,
  );
  assert.equal(
    result.source,
    `https://github.com/codenergy-dev/codeman/blob/${SETUP_COMMIT}/${path}`,
  );
  // Asked again, it is the same key: a command that already ran stays good.
  const again = await broker.do("service.connect", SCRIPT);
  assert.equal(again.result?.command, result.command);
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

test("C-4: a key whose public half looks like a credential is not used", () => {
  // Made for this test. Its public half has `ghr_` and 16 letters and digits.
  const unlucky = "8UJGFHebZQCC_O_g93Fz8OOggUYF-BivkPIkxNQsFMw";
  assert.equal(findFormats(setupOf(PROJECT, publicPoint(unlucky)).command).length, 1);
  const good = newPrivateKey();
  const draws = [unlucky, good];
  assert.equal(
    newPrivateKey(() => draws.shift() as string),
    good,
  );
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
  assert.deepEqual([state, account], ["connected", { untrusted: PROJECT }]);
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
  // Of the keys, only their public IDs stay.
  assert.deepEqual(broker.file, {
    credentials: {},
    settings: { "google.discarded-keys": `${PROJECT}/${earlier} ${PROJECT}/${kid}` },
  });
});

/** What an answer advises about keys to remove, with its command. */
function removals({ result }: { result?: Record<string, unknown> }) {
  const all = (result?.advice ?? []) as {
    code: string;
    text: string;
    command?: string;
    source?: string;
  }[];
  return all.filter(({ code }) => code === "remove-google-key");
}

test("C-16: a new key of the same project comes with the removal of the earlier one", async (t) => {
  const { broker, google } = await start(t);
  const first = await broker.do("service.connect", SCRIPT);
  assert.doesNotMatch(String(first.result?.command), /--remove/);
  google.keys = [keyOf(first.result)];
  await broker.do("service.connect", FINISH);
  const { kid } = google.keys[0] as { kid: string };
  const { result } = await broker.do("service.replace", SCRIPT);
  assert.match(String(result?.command), new RegExp(` --remove ${kid}$`));
  const advice = result?.advice as { code: string; text: string }[];
  const last = advice.find(({ code }) => code === "replace-google-key");
  assert.match(String(last?.text), new RegExp(`${kid}.*do not answer before`));
  // It is given up only once the new key works, and in the same write.
  assert.deepEqual(discardedKeys(broker.file), []);
  google.keys.push(keyOf(result));
  const generation = broker.saved().generation;
  const [removal] = removals(await broker.do("service.replace", FINISH));
  assert.equal(broker.saved().generation, generation + 1);
  assert.deepEqual(discardedKeys(broker.file), [{ project: PROJECT, kid }]);
  const { command, source } = removalOf(PROJECT, [kid]);
  assert.deepEqual([removal?.command, removal?.source], [command, source]);
  assert.match(String(removal?.text), /still waits in Cloud Shell, go back there and answer y/);
});

test("C-15: each command names only keys that this vault gave up, in their own project", async (t) => {
  const { broker, google } = await start(t);
  google.keys = [keyOf((await broker.do("service.connect", SCRIPT)).result)];
  await broker.do("service.connect", FINISH);
  const used = google.keys[0]?.kid as string;
  const script = (project: string) => broker.do("service.replace", { ...SCRIPT, project });
  // Another project's script has nothing to remove there.
  const other = await script("my-project-2");
  assert.doesNotMatch(String(other.result?.command), /--remove/);
  assert.deepEqual(removals(other), []);
  const second = keyOf(other.result).kid;
  // The unfinished key gives its place to one of a third project, and may be at Google.
  const third = await script("my-project-3");
  const [dropped] = removals(third);
  assert.equal(dropped?.command, removalOf("my-project-2", [second]).command);
  assert.match(String(dropped?.text), /gave up the unfinished key of the project my-project-2/);
  assert.deepEqual(removals(await script("my-project-3")), []);
  const unfinished = keyOf(third.result).kid;
  // Disconnecting ends both keys that it holds, each where it is.
  const asked = await broker.me.request("service.disconnect", { service: "google" });
  assert.match(factOf(asked, "vault"), /deleted from this computer, except the public IDs/);
  const left = factOf(asked, "left");
  assert.match(
    left,
    new RegExp(`${used}.*project ${PROJECT} .*${unfinished}.*project my-project-3 `),
  );
  assert.match(left, /Once you confirm, Codeman gives the command/);
  const gone = await broker.me.confirm(asked, "password", broker.password.given());
  assert.deepEqual(
    removals(gone).map(({ command }) => command),
    [removalOf(PROJECT, [used]).command, removalOf("my-project-3", [unfinished]).command],
  );
  assert.deepEqual(discardedKeys(broker.file), [
    { project: "my-project-2", kid: second },
    { project: PROJECT, kid: used },
    { project: "my-project-3", kid: unfinished },
  ]);
  // Of one project, both are in one command.
  google.keys = [keyOf((await broker.do("service.connect", SCRIPT)).result)];
  await broker.do("service.connect", FINISH);
  const next = keyOf((await broker.do("service.replace", SCRIPT)).result).kid;
  const both = removals(await broker.do("service.disconnect", { service: "google" }));
  assert.deepEqual(
    both.map(({ command }) => command),
    [removalOf(PROJECT, [google.keys[0]?.kid as string, next]).command],
  );
});

test("C-18: with only the IDs of what it gave up, the vault holds nothing of Google", async (t) => {
  const { broker, google } = await start(t);
  google.keys = [keyOf((await broker.do("service.connect", SCRIPT)).result)];
  await broker.do("service.connect", FINISH);
  const secret = broker.file.credentials["google.key"] as string;
  await broker.do("service.disconnect", { service: "google" });
  assert.equal((await broker.check("google")).state, "missing");
  const again = await broker.me.ask("service.disconnect", { service: "google" });
  assert.match(String(again.error?.message), /holds nothing of Google Cloud/);
  assert.ok(!JSON.stringify(broker.file).includes(secret));
  // Connecting again is the first time, and it forgets no earlier key.
  google.keys = [keyOf((await broker.do("service.connect", SCRIPT)).result)];
  assert.ok((await broker.do("service.connect", FINISH)).result);
  assert.equal(discardedKeys(broker.file).length, 1);
});

test("C-18: a vault from before opens as it is, and what it does not know in the list stays", async (t) => {
  const key = newPrivateKey();
  const settings = { "google.project": PROJECT, "google.project-number": NUMBER };
  const old = await start(t, { credentials: { "google.key": key }, settings });
  old.google.keys = [publicJwk(key)];
  const bytes = readFileSync(old.broker.place.vault);
  assert.equal((await old.broker.check("google")).state, "connected");
  await old.broker.me.ask("doctor.backend", { service: "google" });
  assert.deepEqual(readFileSync(old.broker.place.vault), bytes);
  assert.deepEqual(old.broker.file.settings, settings);

  const odd = `later:form ${PROJECT}/planted;x`;
  const { broker } = await start(t, {
    credentials: { "google.key": key },
    settings: { ...settings, "google.discarded-keys": odd },
  });
  assert.deepEqual(discardedKeys(broker.file), []);
  await broker.do("service.disconnect", { service: "google" });
  const { kid } = publicJwk(key);
  assert.equal(broker.file.settings["google.discarded-keys"], `${odd} ${PROJECT}/${kid}`);
  assert.deepEqual(discardedKeys(broker.file), [{ project: PROJECT, kid }]);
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

test("nothing that a shell reads goes in the command", () => {
  const point = publicPoint(newPrivateKey());
  for (const wrong of ["a'; touch x; '", "a b", "$(x)", "a\n", "a;b", "a*", "~", ""]) {
    assert.throws(() => setupOf(wrong, point), TypeError);
    assert.throws(() => setupOf(PROJECT, wrong), TypeError);
  }
});
