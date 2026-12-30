import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { DirectConnection, flat, runWith } from "../../testing/cli.ts";
import {
  CODEMAN_YML,
  organizationWith,
  repositoryWith,
  SetupWorld,
  TASK_YML,
  template,
} from "../../testing/setup-world.ts";
import { docsAddress } from "../documentation.ts";
import { VaultError } from "../errors.ts";
import { newPrivateKey, publicJwk } from "../google.ts";
import { removalOf } from "../google-setup.ts";
import type { VaultContents } from "../vault.ts";
import { Problem } from "./problem.ts";
import type { System } from "./session.ts";

/** A world, and the CLI on its broker. No command here may ask a person for anything. */
async function start(t: TestContext, connected?: readonly string[], contents?: VaultContents) {
  const world = await SetupWorld.start(t, connected, contents);
  const { broker } = world;
  const more: Partial<System> = { pause: async (ms) => broker.pass(ms) };
  const doctor = (...args: string[]) =>
    runWith(() => new DirectConnection(broker.caller()), ["doctor", ...args], [], more);
  return { world, doctor };
}

test("a setup that is right gives 0, and says what a secret's check does not", async (t) => {
  const { world, doctor } = await start(t);
  const { code, out, errors, person } = await doctor();
  assert.deepEqual([code, errors, person.asked], [0, "", []]);
  assert.match(out, /^acme\n {2}1 repository with Codeman\.\n/);
  assert.match(out, /\n0 problems, 0 warnings, 1 without an answer, 30 good\n/);
  assert.match(flat(out), /says that a secret exists, and not that it is right/);
  assert.match(out, /docs\/installation\/setup\.md#6-check-the-setup/);
  // It proved nothing about the person, so it did nothing that needs them.
  const lines = world.broker.lines().filter(({ operation }) => operation?.startsWith("doctor."));
  assert.ok(lines.length > 5);
  assert.ok(lines.every((line) => line.class === "safe-read"));
});

test("a problem gives 4, with what is wrong, what it causes and where the fix is", async (t) => {
  const { world, doctor } = await start(t);
  world.acme.secrets = world.acme.secrets.filter((name) => !name.includes("ENCRYPTION"));
  world.app.files[CODEMAN_YML] = template("codeman.yml", "v1");
  const { code, out } = await doctor();
  assert.equal(code, 4);
  assert.match(
    flat(out),
    /Problem: Secrets that every run needs \(secrets\.present\) In app\. These secrets do not reach the repository: CODEMAN_KEY_ENCRYPTION_SECRET\. Causes: .*? Fix: https:\/\/github\.com\/codenergy-dev\/codeman\/blob\/main\/docs\/installation\/setup\.md#secrets /,
  );
  assert.match(
    flat(out),
    /Warning: Commit of Codeman that the files pin \(workflow\.pin\).*? pins v1,/,
  );

  world.broker.pass(60_000);
  const { code: again, json } = await doctor("--json");
  assert.equal(again, 4);
  const { counts, organizations, note } = json.result;
  // The other: the two files do not pin the same.
  assert.equal(counts.problem, 2);
  assert.equal(note.docs, docsAddress("docs/installation/setup.md#6-check-the-setup"));
  // The whole address, never cut in two lines.
  assert.match(out, /\nSee:\nhttps:\S+\/docs\/installation\/setup\.md#6-check-the-setup\n$/);
  const [{ repository, findings }] = organizations[0].repositories;
  assert.deepEqual(repository, { untrusted: "app" });
  const problem = findings.find(({ check }: { check: string }) => check === "secrets.present");
  assert.deepEqual(problem, {
    check: "secrets.present",
    status: "problem",
    code: "missing",
    names: ["CODEMAN_KEY_ENCRYPTION_SECRET"],
    title: "Secrets that every run needs",
    text: "These secrets do not reach the repository: {names}.",
    causes: problem.causes,
    docs: docsAddress("docs/installation/setup.md#secrets"),
  });
  assert.ok(problem.causes.length > 20);
});

test("a warning alone, or a check without an answer, gives 0", async (t) => {
  const { world, doctor } = await start(t, ["github"]);
  world.app.files[TASK_YML] = "name: x\n";
  world.credits = { total_credits: 1, total_usage: 0.5 };
  const { code, out } = await doctor();
  assert.equal(code, 4);
  assert.match(flat(out), /Cannot tell: 7 checks The service is not connected/);

  const second = await start(t);
  second.world.credits = { total_credits: 1, total_usage: 0.5 };
  const warned = await second.doctor();
  assert.equal(warned.code, 0, warned.out);
  assert.match(flat(warned.out), /Warning: Credits of the account, OpenRouter/);
  assert.doesNotMatch(warned.out, /0\.5/);
});

test("D-9: a key that the vault gave up comes with the command that removes it, whole", async (t) => {
  const { kid, ...key } = publicJwk(newPrivateKey());
  const settings = { "google.discarded-keys": `codeman-ops/${kid}` };
  const { world, doctor } = await start(t, undefined, { credentials: {}, settings });
  world.google.keys.push({ kid, ...key });
  const { code, out } = await doctor();
  assert.equal(code, 0);
  assert.match(
    flat(out),
    /Warning: Keys of the operator's vaults at Google \(google\.keys\) Google still accepts keys that this vault gave up: 1\. .*Causes: .*Fix: https:\S+#removing-a-key Its script: https:\S+google-setup\.sh curl /,
  );
  const { command, source } = removalOf("codeman-ops", [kid]);
  assert.ok(out.includes(`\n${command}\n`));
  world.broker.pass(60_000);
  const { json } = await doctor("--json");
  const found = json.result.findings.find(
    ({ check }: { check: string }) => check === "google.keys",
  );
  assert.deepEqual([found.command, found.source, found.total], [command, source, 1]);
});

test("one organization or one repository can be asked for, in any case", async (t) => {
  const { world, doctor } = await start(t);
  const beta = world.add("beta", organizationWith(200, ["site", "shop"]));
  beta.repositories.plain = { ...repositoryWith(9), files: {} };
  const names = ({ json }: Awaited<ReturnType<typeof doctor>>) =>
    json.result.organizations.map((one: Record<string, unknown>) => [
      (one.organization as { untrusted: string }).untrusted,
      (one.repositories as { repository: { untrusted: string } }[]).map(
        ({ repository }) => repository.untrusted,
      ),
    ]);
  assert.deepEqual(names(await doctor("--json", "--organization", "BETA")), [
    ["beta", ["site", "shop", "plain"]],
  ]);
  assert.deepEqual(names(await doctor("--json", "--repository", "beta/shop")), [
    ["beta", ["shop"]],
  ]);
  world.broker.pass(60_000);
  const both = await doctor("--organization", "beta");
  assert.match(both.out, /^beta\n {2}2 repositories with Codeman\. 1 without it: plain\.\n/);
  // What is not there is no problem of a setup, but it is not good either.
  world.broker.pass(60_000);
  const missing = await doctor("--repository", "acme/missing");
  assert.match(flat(missing.out), /Cannot tell: .*? does not reach acme\/missing/);
});

test("the same finding of many repositories is shown once, and the names that are left out counted", async (t) => {
  const { world, doctor } = await start(t);
  for (let at = 0; at < 11; at += 1) {
    world.acme.repositories[`r${at}`] = {
      ...repositoryWith(at),
      files: { ...repositoryWith(at).files, ".codeman/settings.yml": "model: [x\n" },
    };
  }
  const { out } = await doctor();
  assert.equal(out.split("(settings.repository)").length - 1, 1);
  assert.match(flat(out), /In r0, r1, r2, r3, r4, r5, r6, r7 and 3 more\./);
});

test("T-7: a wrong option asks the broker for nothing, and is not repeated", async (t) => {
  const { world, doctor } = await start(t);
  const before = world.broker.lines().length;
  const wrong = [
    ["planted"],
    ["--repository", "planted"],
    ["--repository", "planted/x/y"],
    ["--repository", "planted/"],
    ["--repository", "planted/a b"],
    ["--organization", "planted/x"],
    ["--organization", ""],
    ["--organization", "planted", "--repository", "planted/x"],
    ["--planted"],
  ];
  for (const args of wrong) {
    for (const more of [[], ["--json"]]) {
      const { code, out, errors, person } = await doctor(...args, ...more);
      assert.equal(code, 2, args.join(" "));
      assert.doesNotMatch(`${out}${errors}${person.screen}`, /planted/);
    }
  }
  assert.equal(world.broker.lines().length, before);
});

test("a terminal sees how far it is, on a line that is gone at the end", async (t) => {
  const { broker, acme } = await SetupWorld.start(t);
  acme.repositories.site = repositoryWith(9);
  const run = (isTTY: boolean, ...more: string[]) => {
    broker.pass(60_000);
    const system = { pause: async (ms: number) => broker.pass(ms) };
    const connect = () => new DirectConnection(broker.caller());
    return runWith(connect, ["doctor", ...more], [], system, { isTTY });
  };
  const { errors, out } = await run(true);
  assert.deepEqual(errors.split("\r\x1b[K"), [
    "",
    "Reading acme: repository 1 of 2",
    "Reading acme: repository 2 of 2",
    "",
  ]);
  assert.doesNotMatch(out, /Reading/);
  assert.equal((await run(false)).errors, "");
  assert.equal((await run(true, "--json")).json.command, "doctor");
});

test("without a terminal, a locked vault needs a person", async (t) => {
  const { broker } = await SetupWorld.start(t);
  const connection = new DirectConnection(broker.caller());
  connection.ask = async () => ({ result: { state: "locked", dumps: false } });
  const { code, json } = await runWith(() => connection, ["doctor", "--json"], [], {
    person: () => {
      throw new Problem("needs-person", "There is no terminal.");
    },
  });
  assert.deepEqual([code, json.error.code], [3, "needs-person"]);
});

test("R-9: a terminal obeys nothing of what a service wrote, and JSON keeps the marks", async (t) => {
  const { broker } = await SetupWorld.start(t);
  const evil = { untrusted: "a\x1b[2Jb\u202e\nc" };
  const pin = {
    check: "workflow.pin",
    status: "warning",
    code: "ref",
    file: evil,
    line: 3,
    ref: evil,
  };
  const pool = {
    check: "pool.list",
    status: "problem",
    code: "different",
    organizations: [evil, evil],
  };
  const answers: Record<string, unknown> = {
    status: { state: "unlocked" },
    "doctor.organizations": { organizations: [evil], findings: [] },
    "doctor.organization": { repositories: [evil], findings: [] },
    "doctor.repository": { codeman: true, uses: [], findings: [pin] },
    "doctor.backend": { findings: [] },
    "doctor.pools": { findings: [pool] },
  };
  const run = (...args: string[]) => {
    const connection = new DirectConnection(broker.caller());
    connection.ask = async (operation) => ({ result: answers[operation] });
    return runWith(() => connection, ["doctor", ...args]);
  };
  const { code, out } = await run();
  assert.equal(code, 4);
  assert.equal(out.split("\\u{1b}[2Jb\\u{202e}\\u{a}c").length - 1, 6, out);
  // biome-ignore lint/suspicious/noControlCharactersInRegex: these are what must not be there.
  assert.doesNotMatch(out, /[\x00-\x09\x0b-\x1f\u202e]/);
  const { out: raw, json } = await run("--json");
  assert.match(raw, /\\u202e/);
  const [found] = json.result.organizations[0].repositories[0].findings;
  assert.deepEqual([found.ref, found.file], [evil, evil]);
  // The sentence keeps its places, so that no text of a service is outside its mark.
  assert.match(found.text, /\{file\}.*\{ref\}/);
});

test("an error of the broker that is no refusal of a read ends the command with 1", async (t) => {
  const { broker } = await SetupWorld.start(t);
  const connection = new DirectConnection(broker.caller());
  connection.ask = async (operation) => {
    if (operation === "status") return { result: { state: "unlocked" } };
    throw new VaultError("bad-input", "The broker answered something else.");
  };
  const { code, out, errors } = await runWith(() => connection, ["doctor"]);
  assert.deepEqual([code, out], [1, ""]);
  assert.match(errors, /something else/);
});
