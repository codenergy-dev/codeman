import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  CODEMAN_YML,
  diagnosisOf,
  findingsOf,
  organizationWith,
  repositoryWith,
  SetupWorld,
} from "../../testing/setup-world.ts";
import type { Clock } from "../clock.ts";
import type { Context, Operation } from "../operations.ts";
import { Refusal } from "../refusal.ts";
import { RULES } from "../service-http.ts";
import { SERVICES, type ServiceName } from "../service-names.ts";
import { BACKEND_CALLS } from "./backend.ts";
import { diagnose, MOST_CHECKED, RUN_MS } from "./diagnosis.ts";
import { CHECKS, MOST_ORGANIZATIONS, MOST_REPOSITORIES } from "./findings.ts";
import { DOCTOR_OPERATIONS, GOOGLE_CALLS } from "./operations.ts";
import { Records } from "./records.ts";
import { REPOSITORY_CALLS } from "./repository.ts";

const API = "GET api.github.com";

test("O-4, D-6: no operation of doctor writes, asks for a proof, or takes an address or a value", () => {
  for (const operation of DOCTOR_OPERATIONS) {
    assert.equal(operation.class, "safe-read", operation.name);
    const names = Object.keys(operation.arguments);
    for (const name of names) assert.match(name, /^(?:service|organization|repository)$/);
  }
});

test("D-3: a service that is not connected leaves the checks of the others as they were", async (t) => {
  const all: ServiceName[] = [...SERVICES];
  const whole = findingsOf(await diagnosisOf(await SetupWorld.start(t)));
  for (const without of ["google", "openrouter", "runpod", "salad"] as const) {
    const connected = all.filter((name) => name !== without);
    const found = findingsOf(await diagnosisOf(await SetupWorld.start(t, connected)));
    const prefix = { google: /^(?:backend|google)\./, openrouter: /^provider\./ };
    const isAbout = ({ check }: { check: string }) =>
      without in prefix && prefix[without as keyof typeof prefix].test(check);
    const others = (some: typeof found) => some.filter((one) => !isAbout(one));
    assert.deepEqual(others(found), others(whole), without);
    for (const { status, code } of found.filter(isAbout)) {
      assert.deepEqual([status, code], ["cannot-tell", "not-connected"]);
    }
  }
  // Without GitHub, nobody knows what the settings use, so every provider is checked.
  const world = await SetupWorld.start(t, all.slice(1));
  const found = findingsOf(await diagnosisOf(world));
  const accepted = found.filter(({ code }) => code === "accepted").map(({ service }) => service);
  assert.deepEqual(accepted, ["openrouter", "runpod", "salad"]);
  assert.ok(
    found.some(({ check, code }) => check === "github.organizations" && code === "not-connected"),
  );
  assert.equal(world.broker.services.sent("GET api.github.com").length, 0);
});

test("a repository without Codeman is listed, and is a problem only when it was asked for", async (t) => {
  const world = await SetupWorld.start(t);
  world.acme.repositories.notes = { ...repositoryWith(7), files: {} };
  const whole = await diagnosisOf(world);
  const [acme] = whole.organizations;
  assert.deepEqual(
    acme?.repositories.map(({ repository, codeman }) => [repository.untrusted, codeman]),
    [
      ["app", true],
      ["notes", false],
    ],
  );
  assert.equal(whole.counts.problem, 0);
  world.broker.pass(60_000);
  const asked = await diagnosisOf(world, { organization: "ACME", repository: "Notes" });
  assert.deepEqual(
    asked.organizations[0]?.repositories.map(({ findings }) => findings[0]?.code),
    ["missing-both"],
  );
  assert.equal(asked.counts.problem, 1);
});

test("a run waits for the limits of each minute, and never passes them", async (t) => {
  const world = await SetupWorld.start(t);
  for (let at = 0; at < 14; at += 1) world.acme.repositories[`r${at}`] = repositoryWith(at);
  const calls: number[] = [];
  const { services, clock } = world.broker;
  const report = await diagnosisOf(world, {}, () => {
    while (calls.length < services.sent(API).length) calls.push(clock.monotonic());
  });
  assert.equal(report.organizations[0]?.repositories.length, 15);
  assert.equal(report.counts["cannot-tell"], 1);
  assert.ok(calls.length > 100, `${calls.length}`);
  for (const [at, time] of calls.entries()) {
    const later = calls[at + RULES.github.perMinute];
    assert.ok(later === undefined || later - time >= 55_000, `${at}`);
  }
});

test("D-4: what a run had no time or no room for is named, and not left out", async (t) => {
  const world = await SetupWorld.start(t);
  for (let at = 0; at < 30; at += 1) world.acme.repositories[`r${at}`] = repositoryWith(at);
  const { broker } = world;
  const start = broker.clock.monotonic();
  let reads = 0;
  const report = await diagnosisOf(world, {}, (operation) => {
    if (operation !== "doctor.repository") return;
    reads += 1;
    // The person confirms something, so that the vault stays open.
    if (reads === 4) broker.pass(start + RUN_MS - broker.clock.monotonic());
  });
  const cut = findingsOf(report).filter(({ code }) => code === "not-checked");
  assert.deepEqual(
    cut.map(({ check }) => check),
    ["backend.database", "provider.key", "pool.list", "github.repositories"],
  );
  const unread = cut.at(-1)?.repositories?.map(({ untrusted }) => untrusted) ?? [];
  const read = report.organizations[0]?.repositories.map(({ repository }) => repository.untrusted);
  assert.deepEqual([...(read ?? []), ...unread], Object.keys(world.acme.repositories));
  assert.ok(unread.length > 20);
});

test("D-4: a run reads so many repositories at most, and says which ones it left", async () => {
  const names = Array.from({ length: MOST_CHECKED + 5 }, (_, at) => ({ untrusted: `r${at}` }));
  let read = 0;
  const report = await diagnose({
    now: () => 0,
    pause: async () => {},
    read: async (operation) => {
      if (operation === "doctor.organizations") {
        return { organizations: [{ untrusted: "acme" }], findings: [] };
      }
      if (operation === "doctor.organization") return { repositories: names, findings: [] };
      if (operation === "doctor.repository") read += 1;
      return { codeman: false, findings: [] };
    },
  });
  assert.equal(read, MOST_CHECKED);
  assert.deepEqual(report.organizations[0]?.findings, [
    {
      check: "github.repositories",
      status: "cannot-tell",
      code: "not-checked",
      organizations: [{ untrusted: "acme" }],
      repositories: names.slice(MOST_CHECKED),
    },
  ]);
});

test("D-2: a vault that locks in the middle leaves the rest without an answer, and nothing good", async (t) => {
  const world = await SetupWorld.start(t);
  world.acme.repositories.web = repositoryWith(7);
  const { broker } = world;
  let reads = 0;
  const report = await diagnosisOf(world, {}, async (operation) => {
    if (operation === "doctor.repository") reads += 1;
    if (reads === 2) await broker.me.ask("vault.lock");
  });
  const locked = findingsOf(report).filter(({ code }) => code === "locked");
  assert.deepEqual(
    locked.map(({ check, status }) => [check, status]),
    [
      ["backend.database", "cannot-tell"],
      ["provider.key", "cannot-tell"],
      ["pool.list", "cannot-tell"],
      ["github.repositories", "cannot-tell"],
    ],
  );
  assert.deepEqual(locked.at(-1)?.repositories, [{ untrusted: "web" }]);
});

test("O-4, D-7: an operation reads only the organizations and repositories that GitHub listed", async (t) => {
  const { broker, organizations, github } = await SetupWorld.start(t);
  organizations.beta = organizationWith(200, ["site"]);
  const { me, services } = broker;
  const ask = (op: string, args: object) => me.ask(op, { service: "github", ...args });
  const refused = async (op: string, args: object, code: string) => {
    const calls = services.requests.length;
    const { error, result } = await ask(op, args);
    assert.deepEqual([error?.code, result], [code, undefined], JSON.stringify(args));
    assert.equal(services.requests.length, calls);
  };
  const app = { organization: "acme", repository: "app" };
  await refused("doctor.organization", { organization: "acme" }, "failed");
  await ask("doctor.organizations", {});
  await refused("doctor.organization", { organization: "beta" }, "failed");
  await refused("doctor.repository", app, "failed");
  await ask("doctor.organization", { organization: "acme" });
  await refused("doctor.repository", { ...app, repository: "site" }, "failed");
  await refused("doctor.repository", { ...app, repository: ".." }, "failed");
  for (const wrong of ["app/../x", "app?x=1", "a b", ""]) {
    await refused("doctor.repository", { ...app, repository: wrong }, "bad-arguments");
  }
  await refused("doctor.repository", { ...app, path: "README.md" }, "bad-arguments");
  assert.ok((await ask("doctor.repository", app)).result);
  // Another sign-in may see other repositories, so what this one saw does not count.
  github.login = "someone-else";
  await broker.do("service.disconnect", { service: "github" });
  await refused("doctor.repository", app, "failed");
});

test("D-5: no value that doctor reads leaves the broker, only what it says of it", async (t) => {
  const world = await SetupWorld.start(t);
  const { app, acme, broker } = world;
  acme.variables.CODEMAN_SETTINGS = "model: planted/secret-model\nplanted-setting: 1\n";
  acme.variables.OTHER = "planted-value-of-another-variable";
  app.files[CODEMAN_YML] = `${app.files[CODEMAN_YML]}# planted-comment\n`;
  app.files[".codeman/settings.yml"] = "model: [planted\n";
  world.rules = "service cloud.firestore { allow read: if planted(); }";
  world.credits = { total_credits: 1234.56, total_usage: 1000.01 };
  world.provider = { ...world.provider, attributeCondition: "assertion.planted == 'planted'" };
  await diagnosisOf(world);
  const said = JSON.stringify(broker.me.answers);
  assert.ok(said.includes("malformed") && said.includes("CODEMAN_KEY_ENCRYPTION_SECRET"));
  for (const value of ["planted", "1234", "234.5", "codeman-ops", "123456789012", "OTHER"]) {
    assert.ok(!said.includes(value), value);
  }
});

test("D-8: Google gives doctor a token of its own scopes, and the check of the service the usual one", async (t) => {
  const { broker, google } = await SetupWorld.start(t);
  await broker.check("google");
  assert.deepEqual(google.scopes, [["https://www.googleapis.com/auth/datastore"]]);
  const world = await SetupWorld.start(t);
  await diagnosisOf(world);
  assert.deepEqual(world.google.scopes, [
    [
      "https://www.googleapis.com/auth/datastore",
      "https://www.googleapis.com/auth/firebase.readonly",
      "https://www.googleapis.com/auth/cloudplatformprojects.readonly",
      "https://www.googleapis.com/auth/iam",
    ],
  ]);
});

test("D-6: every call is a read, and the one POST besides the tokens' is of the policy", async (t) => {
  const world = await SetupWorld.start(t);
  await diagnosisOf(world);
  const posts = world.broker.services.requests.filter(({ to }) => !to.startsWith("GET "));
  assert.deepEqual(
    posts.map(({ to }) => to.replace(/\/serviceAccounts\/[^:]*/, "/serviceAccounts/x")),
    [
      "POST sts.googleapis.com/v1/token",
      "POST iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/x:generateAccessToken",
      "POST cloudresourcemanager.googleapis.com/v3/projects/codeman-ops:getIamPolicy",
    ],
  );
});

test("a repository that changed is read again, and so are the checks that compare it", async (t) => {
  const world = await SetupWorld.start(t);
  const { me } = world.broker;
  const app = { service: "github", organization: "acme", repository: "app" };
  await diagnosisOf(world);
  const backend = async () => {
    const { result } = await me.ask("doctor.backend", { service: "google" });
    return (result?.findings as { code: string }[] | undefined)?.[0]?.code;
  };
  assert.equal(await backend(), "ready");
  world.acme.variables.CODEMAN_FIREBASE_PROJECT = "another-project";
  world.broker.pass(30_000);
  // Asked a moment ago, but the broker does not give that answer again.
  assert.equal(await backend(), "ready");
  await me.ask("doctor.repository", app);
  assert.equal(await backend(), "other-project");
  // One that left Codeman counts no more.
  world.app.files = {};
  world.broker.pass(30_000);
  await me.ask("doctor.repository", app);
  assert.equal(await backend(), "no-backend");
});

test("D-7: what one sign-in saw is gone with it, and after a while", () => {
  let now = 0;
  const records = new Records({ monotonic: () => now } as Clock);
  const of = (account: string) => {
    const vault = { contents: { credentials: {}, settings: { "github.account": account } } };
    return Records.of({ vault, services: { records } } as unknown as Context);
  };
  const acme = { login: "Acme", installation: 1, isUser: false };
  of("octocat").keepInstallation(acme);
  assert.equal(of("octocat").installation("acme"), acme);
  assert.equal(of("another").installation("acme"), undefined);
  assert.equal(of("octocat").installation("acme"), undefined);
  of("octocat").keepInstallation(acme);
  now = 15 * 60_000;
  assert.equal(of("octocat").installation("acme"), undefined);
});

test("a read that has no room for all its calls makes none of them", async (t) => {
  const wanted = RULES.google.perMinute - (GOOGLE_CALLS + BACKEND_CALLS) + 1;
  const spend: Operation = {
    name: "test.spend",
    class: "safe-read",
    arguments: {},
    facts: [],
    returns: {},
    run: async ({ services: { http }, signal }) => {
      for (let at = 0; at < wanted; at += 1) {
        await http.json("google", "https://iam.googleapis.com/v1/x", { signal }).catch(() => {});
      }
      return {};
    },
  };
  const { broker } = await SetupWorld.start(t, undefined, undefined, [spend]);
  const read = async (op: string, args: object) => {
    const { error } = await broker.me.ask(op, { service: "github", ...args });
    assert.ifError(error);
  };
  await read("doctor.organizations", {});
  await read("doctor.organization", { organization: "acme" });
  await read("doctor.repository", { organization: "acme", repository: "app" });
  await broker.me.ask("test.spend");
  const google = () => broker.services.requests.filter(({ to }) => to.includes("googleapis.com"));
  assert.equal(google().length, wanted);
  const { error } = await broker.me.ask("doctor.backend", { service: "google" });
  assert.equal(error?.code, "busy");
  assert.equal(google().length, wanted);
});

test("a failure that is not the broker's own ends the run", async () => {
  const broken = { now: () => 0, pause: async () => {} };
  const failing = (error: Error) => async () => {
    throw error;
  };
  await assert.rejects(diagnose({ ...broken, read: failing(new TypeError("x")) }), TypeError);
  const refused = await diagnose({ ...broken, read: failing(new Refusal("failed", "x")) });
  assert.equal(refused.counts.good, 0);
  assert.ok(refused.counts["cannot-tell"] >= 3);
});

test("D-1: the page of doctor lists every check and every operation, and no other", () => {
  const page = readFileSync("docs/operator/doctor.md", "utf8");
  const section = (title: string) => page.split(`\n## ${title}\n`)[1]?.split("\n## ")[0] ?? "";
  const first = (text: string) => [...text.matchAll(/^\| `([^`]+)` \|/gm)].map(([, id]) => id);
  assert.deepEqual(first(section("The checks")).sort(), Object.keys(CHECKS).sort());
  const names = new Set(DOCTOR_OPERATIONS.map(({ name }) => name));
  assert.deepEqual(first(section("Operations")).sort(), [...names].sort());
  // The checks that the table of causes names exist too.
  const causes = [...section("The causes of a failed run").matchAll(/`([a-z]+\.[a-z-]+)`/g)];
  assert.ok(causes.length > 10);
  for (const [, id = ""] of causes) if (!id.startsWith("codeman")) assert.ok(CHECKS[id], id);
});

test("D-4: the page gives the limits of a run as they are", () => {
  const page = readFileSync("docs/operator/doctor.md", "utf8");
  const limits = page.split("\n## Limits\n")[1] ?? "";
  assert.ok(limits.includes(`| Time | ${RUN_MS / 60_000} minutes`));
  assert.ok(limits.includes(`| Repositories checked | ${MOST_CHECKED}.`));
  assert.ok(limits.includes(`| Organizations listed | ${MOST_ORGANIZATIONS} |`));
  assert.ok(limits.includes(`| Repositories listed | ${MOST_REPOSITORIES} of`));
  assert.ok(limits.includes(`only when ${REPOSITORY_CALLS} of GitHub's are free`));
  assert.ok(limits.includes(`| Calls to Salad | ${RULES.salad.perMinute} a minute |`));
});
