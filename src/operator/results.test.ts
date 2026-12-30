import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { appendFileSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { GitHubService, PEM, WEBHOOK_SECRET } from "../testing/github-service.ts";
import { GoogleService, keyOf } from "../testing/google-service.ts";
import { keyArguments, type Message, passwordArguments, TestBroker } from "../testing/operator.ts";
import { PLANTED } from "../testing/operator-operations.ts";
import { holdsPiece, SPELLINGS, SPLITTERS, split } from "../testing/planted.ts";
import { ServiceBroker, type ServiceReply, visit } from "../testing/services.ts";
import { SetupWorld } from "../testing/setup-world.ts";
import { TestKeys, temporaryPlace } from "../testing/vaults.ts";
import { REASONS } from "./doctor/findings.ts";
import { DOCTOR_OPERATIONS } from "./doctor/operations.ts";
import { ServiceError, VaultError } from "./errors.ts";
import type { Form, Value } from "./forms.ts";
import type { Operation } from "./operations.ts";
import { Refusal } from "./refusal.ts";
import { SERVICE_OPERATIONS } from "./service-operations.ts";
import type { VaultContents } from "./vault.ts";
import { newVaultId } from "./vault.ts";
import { VAULT_OPERATIONS } from "./vault-operations.ts";

/**
 * Every operation of the broker, against answers full of planted credentials. An operation that is
 * added without a run of its own here fails the first test.
 */

const OPERATIONS: readonly Operation[] = [
  ...VAULT_OPERATIONS,
  ...SERVICE_OPERATIONS,
  ...DOCTOR_OPERATIONS,
];

const KEYS = {
  openrouter: `sk-or-v1-planted${"0a1b2c3d".repeat(6)}`,
  runpod: `rpa_PLANTED${"0A1B2C3D".repeat(4)}`,
  salad: `salad_cloud_user_planted${"9z8y7x6w".repeat(4)}`,
};
/** The keys that take the place of those. */
const NEXT = {
  openrouter: `sk-or-v1-second${"f0e1d2c3".repeat(6)}`,
  runpod: `rpa_SECOND${"F0E1D2C3".repeat(4)}`,
  salad: `salad_cloud_user_second${"q1w2e3r4".repeat(4)}`,
};
const PROJECT = "my-project-1";
const ORGANIZATION = "acme-corp";
const ID = "Iv23liPLANTEDclient1";
/** Longer than the least piece, so that what the search ignores in it does not matter. */
const PIECE = 20;

/** A broker with what a run needs, and every secret that was ever in it. */
class Stage {
  readonly broker: ServiceBroker;
  readonly github: GitHubService;
  readonly google: GoogleService;
  /** What a page of the broker's own listener said to the browser. */
  readonly pages: string[] = [];
  readonly #held = new Set<string>();

  private constructor(broker: ServiceBroker, github: GitHubService, google: GoogleService) {
    this.broker = broker;
    this.github = github;
    this.google = google;
  }

  static async open(
    t: TestContext,
    contents: VaultContents,
    operations: readonly Operation[] = [],
  ): Promise<Stage> {
    const broker = await ServiceBroker.start(t, { contents, operations });
    const { services } = broker;
    services.on("GET openrouter.ai/api/v1/key", {
      body: { data: { label: "a key", is_management_key: true, usage: 12.5 } },
    });
    services.on("GET api.runpod.io/v2/account", { body: { id: "user_2abc123", email: "a@b.c" } });
    services.on("GET api.salad.com/", { body: { container_groups_quotas: { used: 1 } } });
    return new Stage(broker, new GitHubService(services), new GoogleService(broker, PROJECT));
  }

  /** One where every service is connected, and where Codeman is set up. */
  static async setUp(t: TestContext, contents: VaultContents): Promise<Stage> {
    const { broker, github, google } = await SetupWorld.start(t, undefined, contents);
    return new Stage(broker, github, google);
  }

  /** Every value that must not come out, those of a moment ago included. */
  get secrets(): string[] {
    const { github, google } = this;
    try {
      for (const value of Object.values(this.broker.file.credentials)) this.#held.add(value);
    } catch {
      // The vault is gone, or has another password.
    }
    // The other parts of a signed token say who it is for, which is public.
    const signed = google.signed.map((token) => token.slice(token.lastIndexOf(".") + 1));
    return [
      ...this.#held,
      ...Object.values(KEYS),
      ...Object.values(NEXT),
      ...github.given,
      github.client.secret,
      ...google.given,
      ...signed,
      WEBHOOK_SECRET,
    ];
  }

  async do(op: string, args: Record<string, unknown>): Promise<Message> {
    const answer = await this.broker.do(op, args);
    assert.ok(answer.result, answer.error?.message);
    return answer;
  }

  async signUp(): Promise<void> {
    const { result } = await this.do("service.connect", REGISTER);
    const { back } = this.github.register((await visit(String(result?.address))).body);
    await this.visit(back);
  }

  async signIn(op = "service.connect"): Promise<void> {
    const { result } = await this.do(op, SIGN_IN);
    await this.visit(this.github.signIn(String(result?.address)));
  }

  async visit(address: string): Promise<void> {
    const { headers, body } = await visit(address);
    this.pages.push(`${JSON.stringify(headers)}${body}`);
    await this.settled();
  }

  /** Until no sign-in is under way: what goes on after an answer has a line of its own. */
  async settled(): Promise<void> {
    await this.broker.wait(() => {
      let isUnderWay = false;
      for (const { operation = "", target, outcome } of this.broker.lines()) {
        if (target !== "github" || !/connect$|replace$/.test(operation) || !outcome) continue;
        if (operation === "service.disconnect") isUnderWay = false;
        else isUnderWay = !isUnderWay && outcome === "done";
      }
      return !isUnderWay || this.broker.hasEnded;
    });
  }

  async connectGoogle(op = "service.connect"): Promise<void> {
    await this.script(op);
    await this.do(op, FINISH);
  }

  async script(op = "service.connect"): Promise<void> {
    this.google.keys.push(keyOf((await this.do(op, SCRIPT)).result));
  }
}

const REGISTER = {
  service: "github",
  how: "register",
  owner: "acme",
  kind: "organization",
  pool: true,
};
const SIGN_IN = { service: "github", how: "sign-in" };
const CODE = { service: "github", how: "code", "client-id": ID };
const SCRIPT = { service: "google", how: "script", project: PROJECT };
const FINISH = { service: "google", how: "finish", "project-number": "123456789012" };
const connectWith = (service: keyof typeof KEYS, keys = KEYS) => ({
  service,
  key: keys[service],
  ...(service === "salad" ? { organization: ORGANIZATION } : {}),
});

interface Run {
  /** Whether it starts with Codeman set up, and every service connected. */
  readonly isSetUp?: true;
  /** Makes the vault as the operation needs it, before anything is planted. */
  readonly before?: (stage: Stage) => Promise<unknown>;
  /** Uses the operation. It works even when what is planted is only in unknown fields. */
  readonly run: (stage: Stage) => Promise<unknown>;
}

const PROVIDERS = ["openrouter", "runpod", "salad"] as const;
const check =
  (service: string) =>
  async ({ broker }: Stage) => {
    // Again after a while: the broker keeps what a check found for 30 seconds.
    broker.pass(60_000);
    return broker.check(service);
  };
const withPassword = (op: string, args: () => Record<string, unknown> = () => ({})): Run => ({
  run: (stage) => stage.do(op, args()),
});

/** A read of `doctor`, where no check may lack its answer because of what was planted. */
const read =
  (op: string, args: Record<string, unknown> = {}) =>
  async ({ broker }: Stage) => {
    const { result, error } = await broker.me.ask(op, args);
    assert.ok(result, error?.message);
    const findings = result.findings as { status: string; code: string }[];
    const isRight = findings.every(({ status, code }) => status !== "problem" && !REASONS[code]);
    assert.ok(isRight, JSON.stringify(findings));
  };
const ACME = { service: "github", organization: "acme" };
const APP = { ...ACME, repository: "app" };
/** Each one reads what the ones before it listed. */
const listing = async (stage: Stage) => {
  await read("doctor.organizations", { service: "github" })(stage);
  await read("doctor.organization", ACME)(stage);
};

/** By `keyOfRun`: the operation, with its service and its way when it has them. */
const RUNS: Readonly<Record<string, Run>> = {
  status: { run: ({ broker }) => broker.me.ask("status") },
  log: {
    run: async ({ broker }) => {
      // Any program of the user can write in the file.
      const line = { time: "2027-01-04T12:00:00.000Z", event: "operation", outcome: "done" };
      const planted = Object.values(broker.file.credentials);
      for (const secret of planted) {
        for (const field of ["operation", "class", "target", "code", "unknown", secret]) {
          const text = `${JSON.stringify({ ...line, [field]: secret })}\n`;
          appendFileSync(join(broker.place.log, "broker.jsonl"), text);
        }
      }
      return broker.me.ask("log");
    },
  },
  "vault.lock": { run: ({ broker }) => broker.me.ask("vault.lock") },
  "vault.create": {
    before: ({ broker }) => broker.me.ask("vault.reset"),
    run: async ({ broker }) => {
      await broker.ended;
      const next = new TestBroker(broker.place, { vault: false });
      const caller = next.caller();
      const args = { vault: newVaultId(), ...passwordArguments(new TestKeys()) };
      const answer = await caller.ask("vault.create", args);
      assert.ok(answer.result, answer.error?.message);
      broker.me.answers.push(...caller.answers);
    },
  },
  "vault.unlock": {
    run: async ({ broker }) => {
      await broker.me.ask("vault.lock");
      await broker.ended;
      const next = new TestBroker(broker.place, { vault: false });
      const caller = next.caller();
      const answer = await caller.unlock("password", broker.password.given());
      assert.ok(answer.result, answer.error?.message);
      broker.me.answers.push(...caller.answers);
    },
  },
  "vault.change-password": withPassword("vault.change-password", () =>
    passwordArguments(new TestKeys()),
  ),
  "vault.add-touch-id": {
    before: (stage) => stage.do("vault.remove-touch-id", {}),
    ...withPassword("vault.add-touch-id", () => keyArguments(new TestKeys())),
  },
  "vault.remove-touch-id": withPassword("vault.remove-touch-id"),
  "vault.reset": { run: ({ broker }) => broker.me.ask("vault.reset") },

  "service.check github": {
    before: async (stage) => {
      await stage.signUp();
      await stage.signIn();
    },
    run: check("github"),
  },
  "service.check google": { before: (stage) => stage.connectGoogle(), run: check("google") },
  ...Object.fromEntries(
    PROVIDERS.flatMap((service): [string, Run][] => {
      const connect = (stage: Stage) => stage.do("service.connect", connectWith(service));
      const disconnect = { service };
      return [
        [`service.check ${service}`, { before: connect, run: check(service) }],
        [`service.connect ${service}`, { run: connect }],
        [
          `service.replace ${service}`,
          {
            before: connect,
            run: (stage) => stage.do("service.replace", connectWith(service, NEXT)),
          },
        ],
        [
          `service.disconnect ${service}`,
          { before: connect, run: (stage) => stage.do("service.disconnect", disconnect) },
        ],
      ];
    }),
  ),
  "service.connect github register": { run: (stage) => stage.signUp() },
  "service.connect github sign-in": {
    before: (stage) => stage.signUp(),
    run: (stage) => stage.signIn(),
  },
  "service.replace github sign-in": {
    before: async (stage) => {
      await stage.signUp();
      await stage.signIn();
    },
    run: (stage) => stage.signIn("service.replace"),
  },
  "service.connect github code": {
    run: async (stage) => {
      await stage.do("service.connect", CODE);
      await stage.settled();
    },
  },
  "service.replace github code": {
    before: async (stage) => {
      await stage.do("service.connect", CODE);
      await stage.settled();
    },
    run: async (stage) => {
      await stage.do("service.replace", CODE);
      await stage.settled();
    },
  },
  "service.connect google script": { run: (stage) => stage.script() },
  "service.replace google script": {
    before: (stage) => stage.connectGoogle(),
    run: (stage) => stage.script("service.replace"),
  },
  "service.connect google finish": {
    before: (stage) => stage.script(),
    run: (stage) => stage.do("service.connect", FINISH),
  },
  "service.replace google finish": {
    before: async (stage) => {
      await stage.connectGoogle();
      await stage.script("service.replace");
    },
    run: (stage) => stage.do("service.replace", FINISH),
  },
  "service.disconnect github": {
    before: async (stage) => {
      await stage.signUp();
      await stage.signIn();
    },
    run: (stage) => stage.do("service.disconnect", { service: "github" }),
  },
  "service.disconnect google": {
    before: (stage) => stage.connectGoogle(),
    run: (stage) => stage.do("service.disconnect", { service: "google" }),
  },

  "doctor.organizations github": {
    isSetUp: true,
    run: read("doctor.organizations", { service: "github" }),
  },
  "doctor.organization github": {
    isSetUp: true,
    before: read("doctor.organizations", { service: "github" }),
    run: read("doctor.organization", ACME),
  },
  "doctor.repository github": {
    isSetUp: true,
    before: listing,
    run: read("doctor.repository", APP),
  },
  "doctor.backend google": {
    isSetUp: true,
    before: async (stage) => {
      await listing(stage);
      await read("doctor.repository", APP)(stage);
    },
    run: read("doctor.backend", { service: "google" }),
  },
  ...Object.fromEntries(
    PROVIDERS.map((service): [string, Run] => [
      `doctor.provider ${service}`,
      { isSetUp: true, run: read("doctor.provider", { service }) },
    ]),
  ),
  "doctor.pools": { isSetUp: true, before: listing, run: read("doctor.pools") },
};

/** One key for each service and each way that the declarations of an operation take. */
function keysOfRuns({ name, arguments: declared }: Operation): string[] {
  let keys = [name];
  for (const argument of ["service", "how"]) {
    const form = declared[argument]?.form;
    if (form?.type !== "choice") continue;
    keys = keys.flatMap((key) => form.of.map((choice) => `${key} ${choice}`));
  }
  return keys;
}

/** The value of each secret in one form, or in every one. */
type Spell = (secret: string) => string[];

/** An answer with planted fields in each of its objects, beside those that it had. */
function withUnknown(body: unknown, secrets: string[], spell: Spell): unknown {
  if (Array.isArray(body)) return body.map((item) => withUnknown(item, secrets, spell));
  if (typeof body !== "object" || body === null) return body;
  const planted = secrets.flatMap(spell);
  return {
    ...Object.fromEntries(
      Object.entries(body).map(([name, item]) => [name, withUnknown(item, secrets, spell)]),
    ),
    planted,
    token: planted[0],
    message: `failed with ${planted[0]}`,
    deeper: [{ planted: Object.fromEntries(planted.map((text) => [text, { text }])) }],
  };
}

/** An answer whose every text is a secret. */
function withTexts(body: unknown, secrets: string[], spell: Spell): unknown {
  let next = 0;
  const change = (item: unknown): unknown => {
    if (typeof item === "string") {
      next += 1;
      return spell(secrets[next % secrets.length] as string)[0];
    }
    if (Array.isArray(item)) return item.map(change);
    if (typeof item !== "object" || item === null) return item;
    return Object.fromEntries(Object.entries(item).map(([name, one]) => [name, change(one)]));
  };
  return change(body);
}

type Plant = (reply: ServiceReply, secrets: string[]) => ServiceReply;

const all: Spell = (secret) => Object.values(SPELLINGS).map((spell) => spell(secret));
const one =
  (name: string, by = ""): Spell =>
  (secret) => {
    const written = SPELLINGS[name]?.(secret) as string;
    return [by ? split(written, by, 9) : written];
  };

const error = (status: number, spell: Spell): Plant => {
  return (_, secrets) => {
    const text = secrets.flatMap(spell).join(" ");
    return {
      status,
      headers: {
        "X-Planted": encodeURIComponent(secrets[0] as string),
        "Retry-After": text.slice(0, 9),
      },
      body: {
        error: { code: status, status: text, message: `it failed: ${text}` },
        error_description: text,
        error_uri: `https://example.com/${text}`,
        message: text,
        errors: [{ message: text, [text]: text }],
      },
    };
  };
};

const PLANTS: Record<string, Plant> = {
  "unknown fields": (reply, secrets) => ({
    ...reply,
    headers: { ...reply.headers, "X-Planted": encodeURIComponent(secrets[0] as string) },
    body: withUnknown(reply.body, secrets, all),
  }),
  "every text": (reply, secrets) => ({
    ...reply,
    body: withTexts(reply.body, secrets, one("as it is")),
  }),
  "every text, broken": (reply, secrets) => ({
    ...reply,
    body: withTexts(reply.body, secrets, one("as it is", SPLITTERS["a color"])),
  }),
  "every text, in hexadecimal": (reply, secrets) => ({
    ...reply,
    body: withTexts(reply.body, secrets, one("hexadecimal")),
  }),
  "every text, in base64": (reply, secrets) => ({
    ...reply,
    body: withTexts(reply.body, secrets, one("base64url after 1 bytes")),
  }),
  "an error 401": error(401, all),
  "an error 403": error(403, all),
  "an error 500": error(500, one("as it is")),
  "an error in text": (_, secrets) => ({ status: 400, body: secrets.join("\n") }),
};

/** Everything that left the broker: its answers, the requests read, its log and its pages. */
function left({ broker, pages }: Stage): string {
  const answers = broker.me.answers.map(({ request, ...answer }) => [
    answer,
    // As the person reads it. Its base64url may have a piece of a signed token's public part.
    request === undefined ? "" : Buffer.from(request, "base64url").toString("utf8"),
  ]);
  return `${JSON.stringify(answers)}${pages.join("\n")}`;
}

test("R-1, R-3, R-5: every operation has a run here", () => {
  // When this fails, add the operation to `RUNS`: nothing else proves what it lets out.
  assert.deepEqual(Object.keys(RUNS).sort(), OPERATIONS.flatMap(keysOfRuns).sort());
});

for (const [name, { isSetUp, before, run }] of Object.entries(RUNS)) {
  test(`R-1, R-3, R-5, L-2: ${name} lets nothing out of hostile answers`, async (t) => {
    await Promise.all(
      Object.entries(PLANTS).map(async ([where, plant]) => {
        // A vault that also holds what the operation has nothing to do with.
        const contents = {
          credentials: { planted: PLANTED, "other.key": randomBytes(48).toString("base64") },
          settings: {},
        };
        const stage = await (isSetUp ? Stage.setUp(t, contents) : Stage.open(t, contents));
        await before?.(stage);
        const { services } = stage.broker;
        const calls = services.requests.length;
        services.change = (reply) => plant(reply, [...new Set(stage.secrets)]);
        let failure: unknown;
        // Only an unknown field leaves an operation as it was.
        await run(stage).catch((reason) => {
          failure = reason;
        });
        if (where === "unknown fields") assert.ifError(failure);
        await stage.settled().catch(() => {});
        const text = left(stage);
        assert.ok(text.length > 50 && stage.broker.me.answers.length > 1, `${name}, ${where}`);
        const secrets = [...stage.secrets, PLANTED, PEM];
        const about = `${name}, ${where}, after ${services.requests.length - calls} calls`;
        assert.ok(!holdsPiece(text, secrets), `${about}: ${text}`);
        if (name !== "log") {
          const log = readdirSync(stage.broker.place.log)
            .map((file) => readFileSync(join(stage.broker.place.log, file), "utf8"))
            .join("");
          assert.ok(log.length > 100 && !holdsPiece(log, secrets), `${about}, in the log: ${log}`);
        }
      }),
    );
  });
}

/** A stage with an operation that returns whatever text the test gives. */
async function echoing(t: TestContext) {
  let text = "";
  const echo: Operation = {
    name: "test.echo",
    class: "safe-read",
    arguments: {},
    facts: [],
    returns: { text: { type: "text", max: 5000 } },
    run: () => ({ text }),
  };
  const stage = await Stage.open(t, { credentials: {}, settings: {} }, [echo]);
  const said = async (given: string) => {
    text = given;
    return (await stage.broker.me.ask("test.echo")).result?.text;
  };
  return { stage, said };
}

test("R-5: a token that could not be saved is replaced too", async (t) => {
  const { stage, said } = await echoing(t);
  await stage.signUp();
  stage.github.onTokens = (tokens) => ({ body: { ...tokens, expires_in: "soon" } });
  await stage.signIn();
  assert.deepEqual(Object.keys(stage.broker.file.credentials), ["github.client-secret"]);
  const [access = "", refresh = ""] = stage.github.given;
  assert.equal(
    await said(`${access} ${refresh}`),
    "[vault: github.access-token] [vault: github.refresh-token]",
  );
});

test("R-5: every token since the unlock is replaced by its name, those already renewed included", async (t) => {
  const { stage, said } = await echoing(t);
  const { broker, github, google } = stage;
  await stage.signUp();
  await stage.signIn();
  await stage.connectGoogle();
  await stage.do("service.connect", connectWith("runpod"));
  await stage.do("service.replace", connectWith("runpod", NEXT));
  // Long enough for GitHub's tokens to be renewed, and for new ones of Google.
  const [first] = github.given;
  for (let left = 9 * 60; left > 0; left -= 10) {
    broker.pass(10 * 60_000);
    // A proof keeps the vault open.
    await broker.me.unlock("password", broker.password.given());
    if (left % 60 === 0) await Promise.all([broker.check("github"), broker.check("google")]);
  }
  const { credentials } = broker.file;
  assert.ok(github.given.length >= 4 && !Object.values(credentials).includes(first as string));
  assert.ok(google.given.every((token) => !Object.values(credentials).includes(token)));
  const names: [string, readonly string[]][] = [
    ["github.access-token", github.given.filter((token) => token.startsWith("ghu_"))],
    ["github.refresh-token", github.given.filter((token) => token.startsWith("ghr_"))],
    ["google.token", [...google.given, ...google.signed]],
    ["runpod", [KEYS.runpod, NEXT.runpod]],
  ];
  for (const [name, tokens] of names) {
    assert.ok(tokens.length >= 2, name);
    for (const token of tokens) {
      for (const written of [token, token.slice(-PIECE), Buffer.from(token).toString("hex")]) {
        assert.equal(await said(`it is (${written})`), `it is ([vault: ${name}])`);
      }
    }
  }
});

/** Values for the texts that have a pattern. One of them fits each pattern of the operations. */
const SAMPLES = [
  "octocat",
  "2027-01-04T12:00:00.000Z",
  "2027-01-04T12:00:00Z",
  "https://github.com/acme",
  "WDJB-MJHT",
  "my-project-1",
  "Iv23liPLANTEDclient1",
  "0a1b2c3d".repeat(5),
];

function sampleOf(form: Form): Value {
  switch (form.type) {
    case "boolean":
      return true;
    case "integer":
      return form.least;
    case "choice":
      return form.of[0] as string;
    case "bytes":
      return Buffer.alloc(form.length).toString("base64url");
    case "list":
      return [sampleOf(form.of), sampleOf(form.of)];
    case "object":
      return Object.fromEntries(
        Object.entries(form.fields).map(([name, field]) => [name, sampleOf(field)]),
      );
    case "hidden":
      return PLANTED;
    case "text":
    case "untrusted": {
      const { pattern } = form;
      const found = SAMPLES.find(
        (one) => !pattern || new RegExp(`^(?:${pattern.source})$`, "u").test(one),
      );
      assert.ok(found, `Add to SAMPLES a text that fits ${pattern}.`);
      return found;
    }
  }
}

/** The same value once for each of its texts, with that one planted. */
function* planted(value: Value, text: string): Generator<Value> {
  if (typeof value === "string") yield text;
  else if (Array.isArray(value)) {
    for (const [at, item] of value.entries()) {
      for (const other of planted(item, text)) yield value.with(at, other);
    }
  } else if (typeof value === "object") {
    for (const [name, item] of Object.entries(value)) {
      for (const other of planted(item, text)) yield { ...value, [name]: other };
    }
  }
}

test("R-1, R-3: no field that an operation declares lets out what a service puts in it", async (t) => {
  let answer: () => unknown = () => ({});
  // The real declarations, each with an answer that the test gives.
  const operations = OPERATIONS.map(
    ({ returns }, at): Operation => ({
      name: `test.n${at}`,
      class: "safe-read",
      arguments: {},
      facts: [],
      returns,
      run: () => answer(),
    }),
  );
  const operator = new TestBroker(temporaryPlace(t), {
    operations: [...VAULT_OPERATIONS, ...operations],
  });
  const caller = await operator.unlocked();
  const written = [
    ...Object.entries(SPELLINGS),
    ...Object.entries(SPLITTERS).map(
      ([name, by]) => [name, (value: string) => split(value, by, 6)] as const,
    ),
    ["a piece", (value: string) => value.slice(3, 23)] as const,
  ];
  let cleaned = 0;
  for (const [at, { name, returns }] of OPERATIONS.entries()) {
    const sample = sampleOf({ type: "object", fields: returns });
    const ask = async (about: string) => {
      const { result, error: failure } = await caller.ask(`test.n${at}`);
      const text = JSON.stringify([result, failure]);
      assert.ok(!holdsPiece(text, [PLANTED]), `${name}, ${about}: ${text}`);
      return { result, failure };
    };
    answer = () => sample;
    assert.ok((await ask("as it is")).result, `${name}: ${JSON.stringify(sample)}`);
    for (const [spelling, spell] of written) {
      const text = spell(PLANTED);
      // Beside each declared field, whatever a service adds, at every depth.
      answer = () => withUnknown(sample, [PLANTED], () => [text]);
      const { result } = await ask(`${spelling}, in unknown fields`);
      const known = await (async () => {
        answer = () => sample;
        return ask("again");
      })();
      assert.deepEqual(result, known.result);
      for (const value of planted(sample, `it is ${text}!`)) {
        answer = () => value;
        const { result: found } = await ask(
          `${spelling}, in ${JSON.stringify(value).slice(0, 300)}`,
        );
        if (found) {
          cleaned += 1;
          assert.match(JSON.stringify(found), /\[vault: planted\]/, `${name}, ${spelling}`);
        }
      }
      for (const thrown of [
        new Error(text),
        new Refusal("failed", text),
        new VaultError("bad-input", text),
        Object.assign(new ServiceError("refused", text), { code: text }),
        text,
      ]) {
        answer = () => {
          throw thrown;
        };
        assert.ok((await ask(`${spelling}, in an error`)).failure);
      }
    }
  }
  // Those whose form takes any text were cleaned, and not only refused.
  assert.ok(cleaned > 500, `${cleaned}`);
  const log = readFileSync(join(operator.place.log, "broker.jsonl"), "utf8");
  assert.ok(!holdsPiece(log, [PLANTED]));
});
