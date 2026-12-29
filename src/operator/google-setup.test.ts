import assert from "node:assert/strict";
import { describe, type TestContext, test } from "node:test";
import { CloudShell, type ScriptRun } from "../testing/gcloud.ts";
import { newPrivateKey, publicJwk, setupScript } from "./google.ts";

const PROJECT = "my-project-1";
const other = () => ({ ...publicJwk(newPrivateKey()) });

function setup(t: TestContext) {
  const key = newPrivateKey();
  return { shell: new CloudShell(t), script: setupScript(PROJECT, key), jwk: publicJwk(key) };
}

const done = ({ code, output, errors }: ScriptRun) => {
  assert.equal(code, 0, `${output}${errors}`);
  assert.match(output, /\nPROJECT_NUMBER=123456789012\n$/);
};

const stopped = ({ code, output, errors }: ScriptRun, why: RegExp) => {
  assert.notEqual(code, 0, output);
  assert.match(errors, why);
  assert.doesNotMatch(output, /PROJECT_NUMBER/);
};

describe("the setup script of Google Cloud", { concurrency: 4 }, () => {
  test("C-4, C-5: it gives one key a read-only account, and touches nothing of the jobs", async (t) => {
    const { shell, script, jwk } = setup(t);
    done(await shell.run(script));
    const { apis, ...state } = shell.state;
    assert.match(String(apis), /^sts\.googleapis\.com$/m);
    const pool = "projects/123456789012/locations/global/workloadIdentityPools/codeman-operator";
    assert.deepEqual(state, {
      account: "\n",
      roles: [
        "roles/datastore.viewer",
        "roles/firebaserules.viewer",
        "roles/iam.workloadIdentityPoolViewer",
        "roles/browser\n",
      ].join("\n"),
      pool: "ACTIVE\n",
      state: "ACTIVE\n",
      disabled: "false\n",
      condition: "assertion.sub == 'codeman-operator'\n",
      mapping: "assertion.sub\n",
      issuer: "https://operator.codeman.invalid\n",
      keys: JSON.stringify({ keys: [jwk] }).replace('{"keys":[', '{"keys": ['),
      binding: `roles/iam.workloadIdentityUser principal://iam.googleapis.com/${pool}/subject/codeman-operator\n`,
    });
    // The names of the jobs' own setup: docs/installation/setup.md.
    for (const call of shell.calls) {
      assert.doesNotMatch(call, /(?:^|[\s=:/])codeman(?:@|\s|$|\/)|\bgithub\b|principalSet|delete/);
    }
    assert.deepEqual(shell.leftovers, []);
    assert.ok(!script.includes('"d"'));
    // Again, it changes nothing.
    const before = shell.state;
    done(await shell.run(script));
    assert.deepEqual(shell.state, before);
  });

  test("it changes nothing until the person agrees", async (t) => {
    const { shell, script } = setup(t);
    for (const answer of ["", "n", "yes please"]) {
      stopped(await shell.run(script, {}, answer), /Nothing was changed/);
    }
    assert.deepEqual(shell.state, {});
    assert.deepEqual([...new Set(shell.calls)], ["config get-value account"]);
  });

  test("C-5: it adds its key, and keeps those of the other vaults", async (t) => {
    const { shell, script, jwk } = setup(t);
    const others = Array.from({ length: 3 }, other);
    for (const one of others) {
      const text = script.replace(/^key='.*'$/m, `key='${JSON.stringify(one)}'`);
      done(await shell.run(text));
    }
    done(await shell.run(script));
    assert.deepEqual(shell.keys, [...others, jwk]);
    const updates = shell.calls.filter((call) => call.includes("update-oidc")).length;
    done(await shell.run(script));
    assert.equal(shell.calls.filter((call) => call.includes("update-oidc")).length, updates);
  });

  test("C-5: it never makes room by removing a key", async (t) => {
    const { shell, script } = setup(t);
    done(await shell.run(script));
    const full = Array.from({ length: 8 }, other);
    shell.set("keys", JSON.stringify({ keys: full }));
    stopped(await shell.run(script), new RegExp(`has 8 keys.*${full[7]?.kid}`));
    assert.deepEqual(shell.keys, full);
  });

  test("C-5: a key that another script uploads at the same time stays", async (t) => {
    const { shell, script, jwk } = setup(t);
    const [one, two] = [other(), other()];
    done(await shell.run(script));
    // It appears as this script reads the keys.
    shell.set("keys", JSON.stringify({ keys: [one] }));
    shell.set("race", JSON.stringify({ keys: [one, two] }));
    done(await shell.run(script));
    assert.deepEqual(shell.keys, [one, two, jwk]);
    // It overwrites what this script just uploaded, so this one uploads again.
    shell.set("keys", JSON.stringify({ keys: [one] }));
    shell.set("late", JSON.stringify({ keys: [one, two] }));
    done(await shell.run(script));
    assert.deepEqual(shell.keys, [one, two, jwk]);
  });

  test("it leaves alone what is not as it made it", async (t) => {
    const { shell, script } = setup(t);
    done(await shell.run(script));
    const good = shell.state;
    const changes: [string, string, RegExp][] = [
      ["account", "True", /account .* was disabled/],
      ["pool", "DELETED", /pool .* was deleted or disabled/],
      ["pool", "ACTIVE\tTrue", /pool .* was deleted or disabled/],
      ["state", "DELETED", /provider `vault` was deleted or disabled/],
      ["disabled", "true", /provider `vault` was deleted or disabled/],
      ["condition", "true", /not as this script makes it/],
      ["mapping", "assertion.email", /not as this script makes it/],
      ["issuer", "https://example.com", /not as this script makes it/],
    ];
    for (const [name, value, why] of changes) {
      shell.set(name, value);
      const before = shell.state;
      stopped(await shell.run(script), why);
      assert.deepEqual(shell.state, before, name);
      shell.set(name, good[name] as string);
    }
    const [key] = shell.keys;
    shell.set("keys", JSON.stringify({ keys: [{ ...key, x: "planted" }] }));
    stopped(await shell.run(script), /another key with the ID of this one/);
  });

  test("it waits for new access, and only for that", async (t) => {
    const { shell, script } = setup(t);
    shell.set("deny", "4");
    const run = await shell.run(script);
    done(run);
    assert.equal(run.output.match(/Not allowed yet/g)?.length, 4);
    shell.set("deny", "2");
    const text = "The caller does not have permission";
    done(await shell.run(script, { DENY_TEXT: text }));
    // Any other reason stops it at the first time, and is shown.
    shell.set("deny", "1");
    const before = shell.calls.length;
    stopped(
      await shell.run(script, { DENY_TEXT: "FAILED_PRECONDITION: planted" }),
      /FAILED_PRECONDITION: planted[\s\S]*run this script again/,
    );
    assert.equal(shell.calls.length - before, 3);
  });

  test("it gives up on access that never comes, with Google's reason", async (t) => {
    const { shell, script } = setup(t);
    shell.set("deny", "1000000");
    stopped(
      await shell.run(script, { CODEMAN_WAIT: "1" }),
      /PERMISSION_DENIED[\s\S]*still does not allow a step/,
    );
    shell.set("deny", "0");
    done(await shell.run(script));
  });

  // Each command of a run fails once, in the first run and in one that finds things made.
  for (const part of [0, 1, 2, 3]) {
    test(`run again after any failure, it ends with the same setup (${part + 1} of 4)`, async (t) => {
      const { script } = setup(t);
      const clean = new CloudShell(t);
      done(await clean.run(script));
      const commands = clean.calls.length;
      assert.ok(commands >= 14, `${commands} commands`);
      for (let at = 1 + part; at <= commands; at += 4) {
        const shell = new CloudShell(t);
        const failed = await shell.run(script, { FAIL_AT: String(at) });
        const name = clean.calls[at - 1];
        // The account's name is only shown. A failed look at what does not exist is the same.
        if (failed.code === 0) assert.match(String(name), /^config|\bdescribe\b/);
        else assert.match(failed.errors, /planted failure|STOPPED/, name);
        done(await shell.run(script));
        assert.deepEqual(shell.state, clean.state, name);
        // Of what is there already, no failure makes another, nor loses anything.
        const again = await shell.run(script, { FAIL_AT: String(at) });
        if (again.code !== 0) assert.match(again.errors, /planted failure|STOPPED/, name);
        assert.deepEqual(shell.state, clean.state, name);
        assert.deepEqual(shell.leftovers, []);
      }
    });
  }
});
