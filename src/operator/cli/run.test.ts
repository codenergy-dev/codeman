import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { type TestContext, test } from "node:test";
import {
  DirectConnection,
  flat,
  PASSWORD,
  quickKdf,
  runWith,
  setPassword,
  stored,
  type TestPerson,
} from "../../testing/cli.ts";
import { GitHubService } from "../../testing/github-service.ts";
import { GoogleService, keyOf } from "../../testing/google-service.ts";
import { shortPlace, TestBroker } from "../../testing/operator.ts";
import { ServiceBroker, turn, visit } from "../../testing/services.ts";
import { docsAddress } from "../documentation.ts";
import { removalOf, SETUP_COMMIT } from "../google-setup.ts";
import { registry } from "../operations.ts";
import { sentences } from "../sentences.ts";
import { SERVICE_OPERATIONS } from "../service-operations.ts";
import { VAULT_OPERATIONS } from "../vault-operations.ts";
import { COMMANDS } from "./commands.ts";
import { bullets, indented, styleFor, table } from "./output.ts";
import type { System } from "./session.ts";

const KEY = "rpa_PLANTED0123456789ABCDEF0123456789abcdef";
const SALAD_KEY = "salad_cloud_user_planted0123456789abcdef0123456789";

/** A broker with an open vault, whose password a person can type, and services of the test. */
async function start(t: TestContext) {
  const broker = await ServiceBroker.start(t);
  await setPassword(broker, broker.me);
  broker.services.on("GET api.runpod.io/v2/account", ({ headers }) =>
    headers.authorization?.startsWith("Bearer rpa_")
      ? { body: { id: "user_2abc123" } }
      : { status: 401 },
  );
  broker.services.on("GET api.salad.com/api/public/organizations/acme/quotas", { body: {} });
  const connections: DirectConnection[] = [];
  const connect = (change?: (bytes: Buffer) => Buffer) => {
    const connection = new DirectConnection(broker.caller(), change);
    connections.push(connection);
    return connection;
  };
  const run = (args: string[], answers: string[] = [], more: Partial<System> = {}) =>
    runWith(() => connect(), args, answers, more);
  return { broker, connect, connections, run };
}

/** A broker without a vault. */
function empty(t: TestContext) {
  const broker = new TestBroker(shortPlace(t), { vault: false });
  const run = (args: string[], answers: string[] = []) =>
    runWith(() => new DirectConnection(broker.caller()), args, answers);
  return { broker, run };
}

const passwords = ({ asked }: TestPerson) =>
  asked.filter((label) => label === "Vault password: (hidden)").length;

test("a vault is created, unlocked, shown and locked, each with what comes next", async (t) => {
  const { broker, run } = empty(t);
  const missing = await run(["status"]);
  assert.match(missing.out, /there is none yet[\s\S]*codeman vault create/);
  const early = await run(["connect", "--check"]);
  assert.deepEqual([early.code, early.person.asked], [1, []]);
  assert.match(early.errors, /There is no vault yet/);

  const created = await run(["vault", "create"], [PASSWORD, PASSWORD]);
  assert.equal(created.code, 0, created.errors);
  assert.match(created.out, /locked. Unlock it with: codeman vault unlock/);
  assert.match(created.person.screen, /15 characters or more are recommended/);
  assert.match((await run(["vault", "create"])).errors, /There is a vault already/);

  const unlocked = await run(["vault", "unlock"], [PASSWORD]);
  assert.equal(unlocked.code, 0, unlocked.errors);
  assert.match(unlocked.person.screen, /every program of your user can make safe reads/);
  assert.match((await run(["vault", "unlock"])).out, /unlocked already/);
  assert.match((await run(["status"])).out, /unlocked, until 15 minutes/);
  const { json } = await run(["status", "--json"]);
  assert.deepEqual(
    [json.version, json.command, json.result.state, json.result.methods],
    [2, "status", "unlocked", ["password"]],
  );
  assert.match(
    (await run(["log"])).out,
    /vault\.create {2}done\n[\s\S]*unlock {2}done {2}by password/,
  );
  assert.equal((await run(["log", "--lines", "1", "--json"])).json.result.lines.length, 1);
  assert.equal((await run(["vault", "lock"])).out, "The vault is locked.\n");
  await broker.ended;
});

test("V-13: a password of 8 to 14 characters is kept only after the warning, and a yes", async (t) => {
  const warning =
    "Short: whoever copies the vault's file could guess it. 15 characters or more are recommended.";
  const short = "planted 14 ch.";
  const { run } = empty(t);
  const answers = [
    ...["short", "12345678", PASSWORD.repeat(10)],
    // Going back, by Enter alone or a no, and then keeping it. The first repetition is wrong.
    ...[short, "", short, "n", short, "y", "another one", short, "yes", short],
  ];
  const { code, errors, person } = await run(["vault", "create"], answers);
  assert.equal(code, 0, errors);
  assert.equal(person.screen.split(warning).length - 1, 4);
  assert.match(person.screen, /fewer than 8 characters/);
  assert.match(person.screen, /a run of the alphabet, of digits/);
  assert.match(person.screen, /more than 256 characters/);
  assert.match(person.screen, /The two are not the same/);
  assert.ok(!person.screen.includes(short));
  // With 15, nobody is warned.
  const { run: again } = empty(t);
  const long = await again(["vault", "create"], ["planted 15 char", "planted 15 char"]);
  assert.equal(long.code, 0);
  assert.ok(!long.person.screen.includes(warning));
});

test("P-17: an unlock and an operation ask for the password once each", async (t) => {
  const { run } = empty(t);
  await run(["vault", "create"], [PASSWORD, PASSWORD]);
  // The vault is locked, so the change takes an unlock, the new password twice, and its own proof.
  const next = "planted password after this one";
  const { code, errors, person } = await run(
    ["vault", "change-password"],
    [PASSWORD, next, next, PASSWORD],
  );
  assert.equal(code, 0, errors);
  assert.deepEqual(person.asked, [
    "Vault password: (hidden)",
    "New password: (hidden)",
    "The same password again: (hidden)",
    "Vault password: (hidden)",
  ]);
  assert.match(person.screen, /Unlock the vault[\s\S]*Change the vault's password/);
  // The same command again, with the vault still open, asks again.
  const second = await run(["vault", "change-password"], [PASSWORD, PASSWORD, next]);
  assert.deepEqual([second.code, passwords(second.person)], [0, 1]);
});

test("a wrong password asks again, over a new request, and three end the command", async (t) => {
  const { run, connections, broker } = await start(t);
  const { code, person } = await run(["connect", "runpod"], [KEY, "wrong", PASSWORD]);
  assert.equal(code, 0);
  assert.match(person.screen, /That is not the vault's password/);
  const [first, second] = connections[0]?.confirmed ?? [];
  assert.ok(first && second && !first.bytes.equals(second.bytes));
  const gone = await run(["connect", "runpod", "--disconnect"], ["wrong", "wrong", "wrong"]);
  assert.deepEqual([gone.code, passwords(gone.person)], [1, 3]);
  assert.deepEqual((await stored(broker)).credentials, { runpod: KEY });
});

test("P-13: the proof is over the bytes as they came, however they are spelled", async (t) => {
  const { broker, connect } = await start(t);
  // The same pairs in other bytes: a proof over a request that the CLI wrote again would differ
  // from this one, and the broker refuses this one, since its own bytes are others.
  const spaced = (bytes: Buffer) => Buffer.from(` ${bytes.toString("utf8")}`);
  let connection: DirectConnection | undefined;
  const { code } = await runWith(
    () => {
      connection = connect(spaced);
      return connection;
    },
    ["connect", "runpod"],
    [KEY, PASSWORD, PASSWORD, PASSWORD],
  );
  assert.equal(code, 1);
  assert.equal(connection?.confirmed.length, 3);
  assert.ok(connection?.confirmed.every(({ bytes }) => bytes[0] === 0x20));
  assert.deepEqual((await stored(broker)).credentials, {});
  // No code of the CLI, nor what it shares with the app, writes a request.
  const files = readdirSync(new URL("./", import.meta.url))
    .filter((name) => !name.endsWith(".test.ts"))
    .map((name) => `./${name}`);
  for (const name of [...files, "../sentences.ts", "../connection.ts", "../request-reader.ts"]) {
    const source = readFileSync(new URL(name, import.meta.url), "utf8");
    assert.doesNotMatch(source, /\brequestBytes\b|computeProof\([^)]*(?:Buffer|JSON)/, name);
  }
});

test("T-5: a request that differs in anything from what was asked gets no password", async (t) => {
  const { broker, connect } = await start(t);
  type Pairs = [string, string][];
  const changed = (change: (pairs: Pairs) => unknown) => (bytes: Buffer) => {
    const pairs = JSON.parse(bytes.toString("utf8")) as Pairs;
    return Buffer.from(JSON.stringify(change(pairs) ?? pairs));
  };
  const set = (name: string, value: string) =>
    changed((pairs) => {
      const pair = pairs.find(([one]) => one === name);
      assert.ok(pair, name);
      pair[1] = value;
    });
  const digest = Buffer.alloc(32, 7).toString("base64url");
  const salad = ["connect", "salad", "--organization", "acme"];
  const cases: [string[], string[], (bytes: Buffer) => Buffer][] = [
    [salad, [SALAD_KEY], set("operation", "service.replace")],
    [salad, [SALAD_KEY], set("class", "safe-read")],
    [salad, [SALAD_KEY], set("vault", Buffer.alloc(16, 7).toString("base64url"))],
    [salad, [SALAD_KEY], set("arg.service", "runpod")],
    [salad, [SALAD_KEY], set("arg.organization", "other")],
    [salad, [SALAD_KEY], set("arg.key.length", "51")],
    [salad, [SALAD_KEY], set("arg.key.sha256", digest)],
    [salad, [SALAD_KEY], changed((pairs) => pairs.slice(0, -1))],
    [salad, [SALAD_KEY], changed((pairs) => [...pairs, ["arg.planted", "x"]])],
    [salad, [SALAD_KEY], changed((pairs) => pairs.filter(([name]) => name !== "arg.organization"))],
    ...["kdf-memory", "kdf-passes", "kdf-lanes", "kdf-salt"].map(
      (name): [string[], string[], (bytes: Buffer) => Buffer] => [
        ["vault", "change-password"],
        [PASSWORD, PASSWORD],
        set(`arg.${name}`, "1"),
      ],
    ),
    [["vault", "change-password"], [PASSWORD, PASSWORD], set("arg.wrap-key.sha256", digest)],
    [["vault", "change-password"], [PASSWORD, PASSWORD], set("arg.proof-key.length", "1")],
  ];
  for (const [args, answers, change] of cases) {
    const connection = connect(change);
    const { code, errors, person } = await runWith(() => connection, args, answers);
    assert.equal(code, 1);
    assert.match(errors, /not what was asked|not have the form/);
    assert.equal(passwords(person), 0);
    assert.deepEqual(connection.confirmed, []);
  }
  assert.deepEqual((await stored(broker)).credentials, {});
});

test("T-2: without its sentence, an operation is not even asked for", async (t) => {
  const { broker, connections, run } = await start(t);
  const list = sentences as unknown as (typeof sentences)[number][];
  const at = list.findIndex(({ operation }) => operation === "service.disconnect");
  const taken = list.splice(at, 5);
  t.after(() => list.splice(at, 0, ...taken));
  const before = broker.lines().length;
  const { code, errors, person } = await run(["connect", "runpod", "--disconnect"]);
  assert.equal(code, 1);
  assert.match(errors, /no text for this operation/);
  assert.deepEqual([person.asked, connections.flatMap((one) => one.confirmed)], [[], []]);
  assert.equal(broker.lines().length, before);
});

test("T-4, T-7: a key is asked for in the terminal, and shows nowhere", async (t) => {
  const { broker, run } = await start(t);
  const { code, out, errors, person } = await run(["connect", "runpod"], [KEY, PASSWORD]);
  assert.equal(code, 0, errors);
  assert.equal(out, "Runpod is connected.\n");
  // What to choose at the service comes before the key, and the confirmation after it.
  assert.match(flat(person.screen), /Read Only permission[\s\S]*Key: [\s\S]*hidden, 43 characters/);
  assert.match(person.screen, /Account +user_2abc123/);
  for (const secret of [KEY, PASSWORD]) assert.ok(!`${out}${person.screen}`.includes(secret));
  assert.ok(!person.screen.includes("sha256"));

  const odd = await run(["connect", "github", "--owner", "planted/x"]);
  assert.deepEqual([odd.code, odd.person.asked], [2, []]);
  assert.match(odd.errors, /given with --owner is not one/);
  assert.ok(!odd.errors.includes("planted"));

  const again = await run(["connect", "runpod"]);
  assert.match(again.errors, /connected already\. To change its key, add --replace/);
  assert.deepEqual(again.person.asked, []);
  assert.match(
    (await run(["connect", "salad", "--organization", "acme", "--replace"])).errors,
    /not connected/,
  );

  const replaced = await run(["connect", "runpod", "--replace"], [`${KEY}0`, PASSWORD]);
  assert.match(replaced.out, /has the new key\.\n\n {2}- The key works until you disable/);
  const gone = await run(["connect", "runpod", "--disconnect", "--json"], [PASSWORD]);
  assert.equal(gone.json.result.advice[0].code, "delete-runpod-key");
  assert.deepEqual((await stored(broker)).credentials, {});
});

test("C-14: Salad's warnings come before its key, and again when it is disconnected", async (t) => {
  const { run } = await start(t);
  const connected = await run(
    ["connect", "salad", "--organization", "acme"],
    [SALAD_KEY, PASSWORD],
  );
  assert.equal(connected.code, 0, connected.errors);
  assert.match(
    flat(connected.person.screen),
    /copy the current key. Do not choose Change API Key[\s\S]*operator's own is recommended[\s\S]*Key: /,
  );
  const gone = await run(["connect", "salad", "--disconnect"], [PASSWORD]);
  assert.match(flat(gone.person.screen), /do not change it at Salad\.[\s\S]*Vault password: /);
});

test("T-7: nothing that takes a password or a key exists, and what is given is not repeated", async (t) => {
  const { broker, run } = await start(t);
  for (const { name, options = {} } of COMMANDS) {
    for (const option of Object.keys(options)) {
      assert.doesNotMatch(option, /pass|key|secret|token|pin|file|stdin/, `${name} --${option}`);
    }
  }
  const before = broker.lines().length;
  const attempts = [
    ["vault", "unlock", "--password", "planted"],
    ["vault", "unlock", "--password=planted"],
    ["vault", "unlock", "planted"],
    ["vault", "unlock", "-pplanted"],
    ["connect", "runpod", "planted"],
    ["connect", "runpod", "--key", "planted"],
    ["connect", "planted"],
    ["planted"],
    ["help", "planted"],
    ["log", "--lines", "planted"],
    ["connect", "github", "--owner", `ghp_PLANTED${"0".repeat(30)}`],
    ["connect", "runpod", "--organization", "planted"],
    ["connect", "--project", "planted"],
    ["connect", "github", "--kind", "planted", "--owner", "x"],
    ["connect", "google", "--project-number", "planted"],
  ];
  for (const args of attempts) {
    for (const more of [[], ["--json"]]) {
      const { code, out, errors, person } = await run([...args, ...more]);
      assert.equal(code, 2, args.join(" "));
      assert.doesNotMatch(`${out}${errors}${person.screen}`, /planted/i);
      assert.deepEqual(person.asked, []);
    }
  }
  assert.equal(broker.lines().length, before);
  // Nor does a variable, or a file that a variable names.
  const environment = { CODEMAN_PASSWORD: PASSWORD, CODEMAN_KEY: KEY };
  const { person } = await run(["connect", "runpod"], [KEY, PASSWORD], { environment });
  assert.deepEqual(person.asked, ["Key: (hidden)", "Vault password: (hidden)"]);
});

test("B-15: with a variable of the table, no password is asked for", async (t) => {
  const { broker, run } = await start(t);
  const commands = [
    ["vault", "create"],
    ["vault", "change-password"],
    ["vault", "reset"],
    ["connect", "runpod"],
    ["connect", "runpod", "--disconnect"],
    ["connect", "github", "--owner", "acme"],
    ["connect", "google", "--project", "my-project-1"],
    ["connect", "google", "--project-number", "123456789012"],
  ];
  for (const name of ["NODE_OPTIONS", "DYLD_INSERT_LIBRARIES", "https_proxy", "SSL_CERT_FILE"]) {
    const environment = { [name]: "planted" };
    for (const args of commands) {
      const { code, errors, json, person } = await run([...args, "--json"], [], { environment });
      assert.deepEqual([code, errors, person.asked], [1, "", []]);
      assert.equal(json.error.code, "unsafe-environment");
      assert.match(json.error.message, new RegExp(`variable ${name} is set`));
      assert.doesNotMatch(JSON.stringify(json), /planted/);
    }
    // What asks for nothing still works.
    assert.equal((await run(["status"], [], { environment })).code, 0);
    assert.equal((await run(["connect", "--check"], [], { environment })).code, 0);
  }
  assert.deepEqual((await stored(broker)).credentials, {});
  const locked = empty(t);
  await locked.run(["vault", "create"], [PASSWORD, PASSWORD]);
  const { errors, person } = await runWith(
    () => new DirectConnection(locked.broker.caller()),
    ["vault", "unlock"],
    [],
    { environment: { NODE_OPTIONS: "planted" } },
  );
  assert.match(errors, /NODE_OPTIONS/);
  assert.deepEqual(person.asked, []);
});

test("R-9: a name that a service gave stays marked in JSON, and is one clean line in text", async (t) => {
  const { broker, run } = await start(t);
  await run(["connect", "runpod"], [KEY, PASSWORD]);
  const { json } = await run(["connect", "runpod", "--check", "--json"]);
  assert.deepEqual(json.result.services[0].account, { untrusted: "user_2abc123" });
  assert.match(
    (await run(["connect", "runpod", "--check"])).out,
    /^Runpod\n {2}State +connected\n {2}Account +user_2abc123\n/,
  );
  const all = await run(["connect", "--check", "--json"]);
  assert.deepEqual(
    all.json.result.services.map(({ service, state }: Record<string, string>) => [service, state]),
    [
      ["github", "missing"],
      ["google", "missing"],
      ["openrouter", "missing"],
      ["runpod", "connected"],
      ["salad", "missing"],
    ],
  );
  // Whatever a broker sends, a terminal obeys none of it.
  const text = "a\x1b[2Jb\u202e\nc";
  const evil = {
    service: "runpod",
    state: "refused",
    account: { untrusted: text },
    organizations: [{ untrusted: text }],
    permission: text,
    "client-id": text,
    install: text,
    problem: text,
    attempt: { state: "failed", problem: text },
  };
  const answers: Record<string, unknown> = { status: { state: "unlocked" }, "service.check": evil };
  const connection = new DirectConnection(broker.caller());
  connection.ask = async (operation) => ({ result: answers[operation] });
  const shown = await runWith(() => connection, ["connect", "runpod", "--check"]);
  const lines = shown.out.trimEnd().split("\n").slice(2);
  assert.equal(lines.length, 7);
  for (const line of lines) assert.match(line, /a\\u\{1b\}\[2Jb\\u\{202e\}\\u\{a\}c$/);
  const raw = await runWith(() => connection, ["connect", "runpod", "--check", "--json"]);
  assert.match(raw.out, /\\u202e/);
  assert.equal(raw.json.result.services[0].problem, evil.problem);
});

/** Lets the broker's time pass while the CLI waits for the browser. */
const waits = (broker: ServiceBroker) => ({
  pause: async () => {
    broker.pass(2000);
    await turn();
  },
});

test("GitHub: an App is registered, then signed in to, signed in to again and disconnected", async (t) => {
  const { broker, run } = await start(t);
  const github = new GitHubService(broker.services);
  const none = await run(["connect", "github"]);
  assert.match(none.errors, /no operator App yet[\s\S]*--owner <organization>/);
  assert.deepEqual(none.person.asked, []);

  let opened = "";
  const browser = (go: (address: string) => Promise<unknown>) => ({
    ...waits(broker),
    openAddress: (address: string) => {
      opened = address;
      void go(address);
      return true;
    },
  });
  const register = browser(async (address) => {
    await visit(github.register((await visit(address)).body).back);
  });
  const args = ["connect", "github", "--owner", "acme", "--pool"];
  const registered = await run(args, [PASSWORD], register);
  assert.equal(registered.code, 0, registered.errors);
  assert.match(opened, /^http:\/\/127\.0\.0\.1:\d+\/github\/start\?once=/);
  assert.ok(registered.person.screen.includes(`\n  ${opened}\n`));
  assert.match(registered.person.screen, /For a pool +yes: the App is public/);
  assert.match(
    flat(registered.out),
    /Install it on each organization[\s\S]*`codeman connect github`/,
  );
  // GitHub installs it on one organization at a time, so the address must be easy to find again.
  const install = `https://github.com/apps/${github.slug}/installations/new`;
  assert.ok(registered.out.includes(install));
  const twice = await run(["connect", "github", "--owner", "other", "--pool"]);
  assert.equal(twice.code, 1);
  assert.ok(twice.errors.includes(install), twice.errors);
  assert.deepEqual(twice.person.asked, []);
  assert.ok((await run(["connect", "github", "--check"])).out.includes(install));

  const signIn = browser((address) => visit(github.signIn(address)));
  const signedIn = await run(["connect", "github"], [PASSWORD], signIn);
  assert.equal(signedIn.code, 0, signedIn.errors);
  assert.match(opened, /^https:\/\/github\.com\/login\/oauth\/authorize\?/);
  assert.match(
    flat(signedIn.out),
    /connected, as octocat\.[\s\S]*Check that this account is yours/,
  );
  assert.match(flat(signedIn.out), /It sees the App on: acme\./);
  assert.ok(signedIn.out.includes(install));

  const already = await run(["connect", "github"]);
  assert.match(already.errors, /--replace: it revokes the earlier sign-in first/);
  const earlier = github.pair;
  const again = await run(["connect", "github", "--replace", "--json"], [PASSWORD], signIn);
  assert.equal(again.code, 0, again.out);
  assert.match(flat(again.person.screen), /The earlier sign-in is revoked first/);
  assert.ok(earlier && github.revoked.includes(earlier.access));
  assert.deepEqual(again.json.result.check.account, { untrusted: "octocat" });

  const gone = await run(["connect", "github", "--disconnect"], [PASSWORD]);
  assert.match(
    flat(gone.person.screen),
    /forgets the App's client secret too[\s\S]*Vault password: /,
  );
  // The page of this App, whole, before the password and after it.
  const settings = `https://github.com/organizations/acme/settings/apps/${github.slug}/advanced`;
  for (const text of [gone.person.screen, gone.out]) assert.ok(wordsOf(text).includes(settings));
  assert.match(flat(gone.out), /GitHub is disconnected\.[\s\S]*revoke the operator App/);
  assert.deepEqual(await stored(broker), { credentials: {}, settings: {} });
});

test("GitHub: a code is shown with where to enter it, and a sign-in that fails says why", async (t) => {
  const { broker, run } = await start(t);
  const github = new GitHubService(broker.services);
  github.waiting = [{ error: "authorization_pending" }];
  const args = ["connect", "github", "--client-id", github.client.id];
  const { code, errors, out, person } = await run(args, [PASSWORD], waits(broker));
  assert.equal(code, 0, errors);
  assert.match(person.screen, /Code: WDJB-MJHT[\s\S]*\n {2}https:\/\/github\.com\/login\/device\n/);
  assert.match(flat(out), /turns off Enable Device Flow/);
  await run(["connect", "github", "--disconnect"], [PASSWORD]);
  github.waiting = [{ error: "access_denied" }];
  const refused = await run([...args, "--json"], [PASSWORD], waits(broker));
  assert.equal(refused.code, 1);
  assert.equal(refused.json.error.code, "failed");
  // An address that is not GitHub's or the broker's own is neither shown nor opened.
  const connection = new DirectConnection(broker.caller());
  const { confirm } = connection;
  connection.confirm = async (...given) => ({
    ...((await confirm.apply(connection, given)) as object),
    address: "https://github.com.example.com/login/device",
  });
  let opened = false;
  const wrong = await runWith(() => connection, args, [PASSWORD], {
    openAddress: () => {
      opened = true;
      return true;
    },
  });
  assert.deepEqual([wrong.code, opened], [1, false]);
  assert.ok(!`${wrong.errors}${wrong.person.screen}`.includes("example.com"));
});

/** What a text has between spaces, as a terminal shows it. */
const wordsOf = (text: string) => text.split(/\s+/);

test("Google Cloud: a command is given to copy, and the number of the script then finishes", async (t) => {
  const { broker, run } = await start(t);
  const args = ["connect", "google", "--project", "my-project-1"];
  const { code, errors, out, person } = await run(args, [PASSWORD, "planted", ""]);
  assert.equal(code, 0, errors);
  const [command = ""] = out.split("\n");
  assert.match(
    command,
    /^curl .*sha256sum -c && bash codeman-operator\.sh my-project-1 [\w.-]{87}$/,
  );
  assert.match(out, /finish with: codeman connect google --project-number <number>\n$/);
  // What it creates, where to read it and how to run it, before the command and the question.
  const source = `https://github.com/codenergy-dev/codeman/blob/${SETUP_COMMIT}/src/operator/google-setup.sh`;
  assert.match(
    flat(person.screen),
    /What the script does .*four read-only roles.* Read it first .* https:.* Then run this command Open https:\/\/shell\.cloud\.google\.com as .* Project number, or/,
  );
  assert.ok(person.screen.includes(`\n  ${source}\n`));
  assert.match(person.screen, /not a project number/);
  const { json, person: other } = await run([...args, "--json"], [PASSWORD]);
  const { command: same, source: address, advice } = json.result;
  assert.deepEqual([same, address], [command, source]);
  assert.deepEqual(
    advice.map(({ code }: { code: string }) => code),
    ["about-google-script", "read-google-script", "run-google-script"],
  );
  assert.deepEqual(other.asked, ["Vault password: (hidden)"]);
  // The number is confirmed on its own, with the project that the script was for.
  const finished = await run(args, [PASSWORD, "PROJECT_NUMBER=123456789012", "x", "x", "x"]);
  assert.match(finished.person.screen, /Project number +123456789012[\s\S]*Project +my-project-1/);
  assert.deepEqual([finished.code, passwords(finished.person)], [1, 4]);
  assert.equal((await stored(broker)).credentials["google.key"], undefined);
});

test("C-15, C-16: a replaced or disconnected key of Google comes with what removes it", async (t) => {
  const { broker, run } = await start(t);
  const google = new GoogleService(broker);
  const script = ["connect", "google", "--project", "my-project-1"];
  const finish = ["connect", "google", "--project-number", "123456789012"];
  const keyIn = (out: string) => keyOf({ command: out.split("\n")[0] });
  google.keys = [keyIn((await run(script, [PASSWORD, ""])).out)];
  assert.equal((await run(finish, [PASSWORD])).code, 0);
  const { kid: first } = google.keys[0] as { kid: string };

  const replaced = await run([...script, "--replace"], [PASSWORD, ""]);
  assert.match(replaced.out, new RegExp(`^curl .* --remove ${first}\\n`));
  // It is said before the question about the number, which comes first.
  assert.match(
    flat(replaced.person.screen),
    new RegExp(
      `Before you answer its last question Leave Cloud Shell open.*is connected, go back and answer y.*${first}.* Project number`,
    ),
  );
  google.keys.push(keyIn(replaced.out));
  const { kid: second } = google.keys[1] as { kid: string };
  const finished = await run([...finish, "--replace"], [PASSWORD]);
  assert.equal(finished.code, 0, finished.errors);
  assert.match(flat(finished.out), /^Google Cloud is connected.*still waits in Cloud Shell/);
  assert.ok(finished.out.endsWith(`\n\n${removalOf("my-project-1", [first]).command}\n`));

  // Before the password it says that a command comes, and after it, the command.
  const { code, out, person } = await run(["connect", "google", "--disconnect"], [PASSWORD]);
  assert.equal(code, 0);
  assert.match(
    flat(person.screen),
    new RegExp(`${second}.*Once you confirm, Codeman gives the command`),
  );
  assert.doesNotMatch(person.screen, /curl/);
  const { command, source } = removalOf("my-project-1", [second]);
  assert.match(flat(out), /^Google Cloud is disconnected\..*removes only what is named here/);
  assert.ok(out.endsWith(`\n\n    ${source}\n\n${command}\n`));
});

test("a reset takes a word typed at the terminal, and says where the old file is", async (t) => {
  const { broker, run } = empty(t);
  assert.match((await run(["vault", "reset"])).errors, /There is no vault to move aside/);
  await run(["vault", "create"], [PASSWORD, PASSWORD]);
  for (const answer of ["", "y", "Reset"]) {
    const { code, errors } = await run(["vault", "reset"], [answer]);
    assert.deepEqual([code, errors], [130, "Error: Cancelled: this was not confirmed.\n"]);
  }
  const { code, out, person } = await run(["vault", "reset"], ["reset"]);
  assert.equal(code, 0);
  assert.match(out, /\n {2}\/the\/vault\/vault\.json\.old-[\dTZ]+\n[\s\S]*Revoke them/);
  assert.deepEqual(person.asked, ["Type reset to go on: "]);
  await broker.ended;
});

test("Touch ID is left to the Mac app, and help has every command", async (t) => {
  const { run } = empty(t);
  const { code, errors } = await run(["vault", "touch-id"]);
  assert.equal(code, 1);
  assert.match(errors, /Touch ID belongs to the Mac app/);
  const whole = await run([]);
  assert.equal(whole.code, 0);
  for (const { name, usage } of COMMANDS) {
    assert.ok(whole.out.includes(`codeman ${name}`));
    const one = await run(["help", name]);
    for (const [line] of usage) assert.ok(one.out.includes(line));
    assert.equal((await run([name, "--help"])).out, one.out);
    assert.equal((await run([name, "--help", "--json"])).json.result.commands[0].name, name);
  }
});

test("every operation of the services can be reached from a command", () => {
  const offered = [...registry([...VAULT_OPERATIONS, ...SERVICE_OPERATIONS]).keys()];
  const code = readdirSync(new URL("./", import.meta.url))
    .filter((name) => /(?<!\.test)\.ts$/.test(name))
    .map((name) => readFileSync(new URL(name, import.meta.url), "utf8"))
    .join("\n");
  const left = offered.filter((name) => !code.includes(`"${name}"`));
  assert.deepEqual(left, [
    // The Mac app's.
    "vault.add-touch-id",
    "vault.remove-touch-id",
    // Written as `service.${verb}`.
    "service.connect",
    "service.replace",
  ]);
});

test("colors come only at a terminal that wants them, and change no word", () => {
  const plain = styleFor(false, { TERM: "xterm" });
  assert.equal(plain.problem("Error:"), "Error:");
  for (const environment of [{ NO_COLOR: "1", TERM: "xterm" }, { TERM: "dumb" }]) {
    assert.equal(styleFor(true, environment).problem("Error:"), "Error:");
  }
  // An empty NO_COLOR asks for nothing.
  const color = styleFor(true, { NO_COLOR: "", TERM: "xterm" });
  assert.equal(color.problem("Error:"), "\x1b[31mError:\x1b[39m");
});

test("a long text breaks only between words, and never inside a command", () => {
  const text = `${"word ".repeat(15)}type \`codeman connect google --project-number\` now  twice`;
  const lines = indented(text, 4).split("\n");
  assert.equal(lines.map((line) => line.slice(4)).join(" "), text);
  assert.ok(lines.length > 1 && lines.every((line) => line.startsWith("    ")));
  assert.ok(lines.some((line) => line.includes("`codeman connect google --project-number`")));
});

test("an address stays on one line, wherever it falls, so that a terminal opens it", () => {
  const address = docsAddress("docs/operator/credentials.md#sharing-the-jobs-user");
  assert.equal(
    address,
    "https://github.com/codenergy-dev/codeman/blob/main/docs/operator/credentials.md#sharing-the-jobs-user",
  );
  assert.ok(address.length > 80);
  for (let before = 0; before < 90; before += 1) {
    const text: string = `${"w ".repeat(before)}${address} and more`;
    for (const shown of [indented(text), bullets([text]), table([["Problem", text]])]) {
      assert.equal(wordsOf(shown).includes(address), true, shown);
    }
  }
});

test("no parameters of the CLI's own are weaker than the vault's", () => {
  // The tests use fewer resources; `main.ts` must not.
  const main = readFileSync(new URL("./main.ts", import.meta.url), "utf8");
  assert.match(main, /import \{ newKdf \} from "\.\.\/kdf\.ts";/);
  assert.match(main, /^ {4}newKdf,$/m);
  assert.match(main, /^ {4}connect: connectBroker,$/m);
  assert.equal(quickKdf().name, "argon2id");
});
