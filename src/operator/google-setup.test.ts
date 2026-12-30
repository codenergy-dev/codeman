import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, type TestContext, test } from "node:test";
import { CloudShell, type ScriptRun, SETUP_SCRIPT } from "../testing/gcloud.ts";
import { newPrivateKey, publicJwk, publicPoint } from "./google.ts";
import { removalOf, SETUP_COMMIT, SETUP_SHA256, setupOf } from "./google-setup.ts";

const PROJECT = "my-project-1";
const SCRIPT = readFileSync(SETUP_SCRIPT, "utf8");
const other = () => ({ ...publicJwk(newPrivateKey()) });

function setup(t: TestContext) {
  const key = newPrivateKey();
  return { shell: new CloudShell(t), args: [PROJECT, publicPoint(key)], jwk: publicJwk(key) };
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

/** The next character of base64url, which changes only a bit that no byte has. */
const after = (character: string) => String.fromCharCode(character.charCodeAt(0) + 1);

describe("the setup script of Google Cloud", { concurrency: 4 }, () => {
  test("C-4, C-5: it gives one key a read-only account, and touches nothing of the jobs", async (t) => {
    const { shell, args, jwk } = setup(t);
    done(await shell.run(args));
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
    // Again, it changes nothing.
    const before = shell.state;
    done(await shell.run(args));
    assert.deepEqual(shell.state, before);
  });

  test("it changes nothing until the person agrees", async (t) => {
    const { shell, args } = setup(t);
    for (const answer of ["", "n", "yes please"]) {
      stopped(await shell.run(args, {}, answer), /Nothing was changed/);
    }
    assert.deepEqual(shell.state, {});
    assert.deepEqual([...new Set(shell.calls)], ["config get-value account"]);
  });

  test("C-5: it adds its key, and keeps those of the other vaults", async (t) => {
    const { shell, args, jwk } = setup(t);
    const others = Array.from({ length: 3 }, other);
    for (const one of others) {
      done(await shell.run([PROJECT, `${one.x}.${one.y}`]));
    }
    done(await shell.run(args));
    assert.deepEqual(shell.keys, [...others, jwk]);
    const updates = shell.calls.filter((call) => call.includes("update-oidc")).length;
    done(await shell.run(args));
    assert.equal(shell.calls.filter((call) => call.includes("update-oidc")).length, updates);
  });

  test("C-5: it never makes room by removing a key", async (t) => {
    const { shell, args } = setup(t);
    done(await shell.run(args));
    const full = Array.from({ length: 8 }, other);
    shell.set("keys", JSON.stringify({ keys: full }));
    stopped(await shell.run(args), new RegExp(`has 8 keys.*${full[7]?.kid}`));
    assert.deepEqual(shell.keys, full);
  });

  test("C-5: a key that another script uploads at the same time stays", async (t) => {
    const { shell, args, jwk } = setup(t);
    const [one, two] = [other(), other()];
    done(await shell.run(args));
    // It appears as this script reads the keys.
    shell.set("keys", JSON.stringify({ keys: [one] }));
    shell.set("race", JSON.stringify({ keys: [one, two] }));
    done(await shell.run(args));
    assert.deepEqual(shell.keys, [one, two, jwk]);
    // It overwrites what this script just uploaded, so this one uploads again.
    shell.set("keys", JSON.stringify({ keys: [one] }));
    shell.set("late", JSON.stringify({ keys: [one, two] }));
    done(await shell.run(args));
    assert.deepEqual(shell.keys, [one, two, jwk]);
  });

  test("it leaves alone what is not as it made it", async (t) => {
    const { shell, args } = setup(t);
    done(await shell.run(args));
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
      stopped(await shell.run(args), why);
      assert.deepEqual(shell.state, before, name);
      shell.set(name, good[name] as string);
    }
    const [key] = shell.keys;
    shell.set("keys", JSON.stringify({ keys: [{ ...key, x: "planted" }] }));
    stopped(await shell.run(args), /another key with the ID of this one/);
  });

  test("it waits for new access, and only for that", async (t) => {
    const { shell, args } = setup(t);
    shell.set("deny", "4");
    const run = await shell.run(args);
    done(run);
    assert.equal(run.output.match(/Not allowed yet/g)?.length, 4);
    shell.set("deny", "2");
    const text = "The caller does not have permission";
    done(await shell.run(args, { DENY_TEXT: text }));
    // Any other reason stops it at the first time, and is shown.
    shell.set("deny", "1");
    const before = shell.calls.length;
    stopped(
      await shell.run(args, { DENY_TEXT: "FAILED_PRECONDITION: planted" }),
      /FAILED_PRECONDITION: planted[\s\S]*run this script again/,
    );
    assert.equal(shell.calls.length - before, 3);
  });

  test("it gives up on access that never comes, with Google's reason", async (t) => {
    const { shell, args } = setup(t);
    shell.set("deny", "1000000");
    stopped(
      await shell.run(args, { CODEMAN_WAIT: "1" }),
      /PERMISSION_DENIED[\s\S]*still does not allow a step/,
    );
    shell.set("deny", "0");
    done(await shell.run(args));
  });

  test("it asks for what the command line does not have", async (t) => {
    const { shell, args, jwk } = setup(t);
    const [project, point] = args as [string, string];
    const asked = await shell.run([], {}, `${project}\n${point}\ny`);
    done(asked);
    assert.match(asked.output, /`codeman connect google --project my-project-1` shows a command/);
    assert.deepEqual(shell.keys, [jwk]);
    const before = shell.state;
    done(await shell.run([project], {}, `${point}\ny`));
    done(await shell.run(["", point], {}, `${project}\ny`));
    assert.deepEqual(shell.state, before);
    // Nobody answers.
    stopped(await shell.run([], {}, ""), /not the ID of a project/);
    stopped(await shell.run([project], {}, ""), /not the vault's public key/);
  });

  test("a wrong project or key stops it before any use of them, typed or given", async (t) => {
    const { shell, args } = setup(t);
    const [project, point] = args as [string, string];
    const [x, y] = point.split(".") as [string, string];
    const run = "$(touch planted)";
    const projects = [
      ...[
        "short",
        "a".repeat(31),
        "My-project-1",
        "1-project",
        "my-project-",
        "my_project",
        "mý-project",
      ],
      ...[
        "my-project-1 x",
        "my-project-1\nx",
        "--project=other",
        "';touch planted;'",
        run,
        "a[$(touch planted)]",
      ],
      ...[
        "`touch planted`",
        "my-project-1;touch planted",
        "my-project-1&&touch planted",
        "*",
        "../../x",
      ],
    ];
    for (const wrong of projects) {
      stopped(await shell.run([wrong, point]), /not the ID of a project/);
      if (!wrong.includes("\n")) {
        stopped(await shell.run([], {}, `${wrong}\n${point}\ny`), /not the ID of a project/);
      }
    }
    const key = newPrivateKey();
    const jwk = { ...publicJwk(key) };
    const whole = /not the vault's public key/;
    const part = /A part of that public key is wrong/;
    const other = x.startsWith("A") ? "B" : "A";
    const keys: [string, RegExp][] = [
      // The private half, alone, in a JWK or after the public one.
      [key, whole],
      [JSON.stringify({ ...jwk, d: key }), whole],
      [`${jwk.x}.${jwk.y}.${key}`, whole],
      [JSON.stringify(jwk), whole],
      ...[x, `${x}.`, `${x}${y}`, `${x}.${y}=`, `${x}.${y.slice(1)}`, `${x}+${y}`].map(
        (one): [string, RegExp] => [one, whole],
      ),
      ...[run, "';touch planted;'", `${x}.${run}`, `${point};touch planted`, `${point}\nx`].map(
        (one): [string, RegExp] => [one, whole],
      ),
      // Not on the curve: another character, the numbers exchanged, zeros, or bits left over.
      [`${other}${point.slice(1)}`, part],
      [`${y}.${x}`, part],
      [`${"A".repeat(43)}.${"A".repeat(43)}`, part],
      [`${"_".repeat(42)}8.${"_".repeat(42)}8`, part],
      [`${x.slice(0, -1)}${after(x.at(-1) as string)}.${y}`, part],
    ];
    for (const [wrong, why] of keys) {
      const { output, errors, ...rest } = await shell.run([project, wrong]);
      stopped({ output, errors, ...rest }, why);
      assert.ok(!`${output}${errors}`.includes(key));
      if (!wrong.includes("\n")) stopped(await shell.run([project], {}, `${wrong}\ny`), why);
    }
    stopped(await shell.run([project, point, "more"]), /and nothing else/);
    // Nothing ran: neither `gcloud`, nor what was in an argument.
    assert.deepEqual([shell.calls, shell.state, shell.leftovers], [[], {}, []]);
  });

  // Each command of a run fails once, in the first run and in one that finds things made.
  for (const part of [0, 1, 2, 3]) {
    test(`run again after any failure, it ends with the same setup (${part + 1} of 4)`, async (t) => {
      const { args } = setup(t);
      const clean = new CloudShell(t);
      done(await clean.run(args));
      const commands = clean.calls.length;
      assert.ok(commands >= 14, `${commands} commands`);
      for (let at = 1 + part; at <= commands; at += 4) {
        const shell = new CloudShell(t);
        const failed = await shell.run(args, { FAIL_AT: String(at) });
        const name = clean.calls[at - 1];
        // The account's name is only shown. A failed look at what does not exist is the same.
        if (failed.code === 0) assert.match(String(name), /^config|\bdescribe\b/);
        else assert.match(failed.errors, /planted failure|STOPPED/, name);
        done(await shell.run(args));
        assert.deepEqual(shell.state, clean.state, name);
        // Of what is there already, no failure makes another, nor loses anything.
        const again = await shell.run(args, { FAIL_AT: String(at) });
        if (again.code !== 0) assert.match(again.errors, /planted failure|STOPPED/, name);
        assert.deepEqual(shell.state, clean.state, name);
        assert.deepEqual(shell.leftovers, []);
      }
    });
  }
});

/** A project whose provider has the key of a vault, and those of others. */
async function connected(t: TestContext, others = 0) {
  const { shell, args, jwk } = setup(t);
  done(await shell.run(args));
  const more = Array.from({ length: others }, other);
  shell.set("keys", JSON.stringify({ keys: [jwk, ...more] }));
  const next = publicJwk(newPrivateKey());
  return {
    shell,
    args,
    old: jwk,
    more,
    next: { ...next },
    remove: [PROJECT, "--remove", jwk.kid],
    replace: [PROJECT, `${next.x}.${next.y}`, "--remove", jwk.kid],
    /** What a run called, from here on. */
    since: () => {
      const { length } = shell.calls;
      return () => shell.calls.slice(length);
    },
  };
}
const well = ({ code, output, errors }: ScriptRun, says: RegExp) => {
  assert.equal(code, 0, `${output}${errors}`);
  assert.match(output, says);
  assert.doesNotMatch(output, /PROJECT_NUMBER/);
};
const NOTHING = /Done\. There was nothing to remove\.\n$/;
const REMOVED = /Done\. Google no longer accepts them\./;

describe("the setup script of Google Cloud, as it removes keys", { concurrency: 4 }, () => {
  test("C-15: it removes only the keys that it is given, and changes nothing else", async (t) => {
    const { shell, old, more, remove, since } = await connected(t, 3);
    const { keys: _, ...before } = shell.state;
    const calls = since();
    // It says what it removes, and does nothing until the person agrees.
    for (const answer of ["", "n", "yes"]) {
      const run = await shell.run(remove, {}, answer);
      stopped(run, /Nothing was changed/);
      assert.match(
        run.output,
        new RegExp(`removes from the project ${PROJECT}[\\s\\S]*  ${old.kid}\n`),
      );
      assert.match(run.output, /The keys of other vaults stay/);
    }
    assert.deepEqual(shell.keys, [old, ...more]);
    assert.ok(calls().every((call) => /^config|\bdescribe\b/.test(call)));
    well(await shell.run(remove), REMOVED);
    assert.deepEqual(shell.keys, more);
    const changes = calls().filter((call) => !/^config|\bdescribe\b/.test(call));
    assert.equal(changes.length, 1);
    assert.match(String(changes[0]), /providers update-oidc vault .*--jwk-json-path=\S+$/);
    const { keys: __, ...after } = shell.state;
    assert.deepEqual(after, before);
    // Again, it asks nothing and changes nothing.
    well(await shell.run(remove, {}, ""), NOTHING);
    assert.deepEqual(shell.keys, more);
    // Two at once, of which one is gone.
    const [first] = more as [(typeof more)[number]];
    well(await shell.run([...remove, first.kid]), REMOVED);
    assert.deepEqual(shell.keys, more.slice(1));
    assert.deepEqual(shell.leftovers, []);
  });

  test("C-17: without its last key the provider stays, and takes a key again", async (t) => {
    const { shell, args, old, remove, since } = await connected(t);
    const before = shell.state;
    const calls = since();
    const run = await shell.run(remove);
    well(run, REMOVED);
    assert.match(run.output, /No other key is left, so Google then accepts none/);
    assert.deepEqual(shell.keys, []);
    // As docs/web/google-cloud/ says: an empty file, with the issuer that nobody can register.
    const [update = "", ...others] = calls().filter((call) => call.includes("update-oidc"));
    assert.match(update, /--issuer-uri=https:\/\/operator\.codeman\.invalid$/);
    assert.deepEqual(others, []);
    assert.ok(!calls().some((call) => /\bdelete\b|--disabled/.test(call)));
    const { keys: _, ...rest } = before;
    assert.deepEqual(shell.state, { ...rest, keys: "" });
    well(await shell.run(remove, {}, ""), NOTHING);
    // A later `codeman connect google`, with a new key or with the same one.
    const [key, again] = [other(), old];
    done(await shell.run([PROJECT, `${key.x}.${key.y}`]));
    assert.deepEqual(shell.keys, [key]);
    done(await shell.run(args));
    assert.deepEqual(shell.keys, [key, again]);
  });

  test("C-16: a replaced key stays until the person says that the new one is in use", async (t) => {
    const { shell, old, more, next, replace } = await connected(t, 1);
    // Whoever never goes back, or says no, still has both.
    for (const answers of ["y", "y\nn", "y\nyes"]) {
      const { code, output, errors } = await shell.run(replace, {}, answers);
      assert.equal(code, 0, errors);
      assert.match(
        output,
        /\nPROJECT_NUMBER=123456789012\n[\s\S]*Done\. That key stays, and still works/,
      );
      assert.deepEqual(shell.keys, [old, ...more, next]);
    }
    const { code, output } = await shell.run(replace, {}, "y\ny");
    assert.equal(code, 0);
    assert.match(output, new RegExp(`  ${old.kid}\n[\\s\\S]*wait until your computer says`));
    assert.match(output, /Done\. Google no longer accepts it/);
    assert.deepEqual(shell.keys, [...more, next]);
    // Again, there is nothing left to ask.
    const again = await shell.run(replace);
    assert.match(again.output, /Done\. Google already refuses it/);
    assert.deepEqual([again.code, shell.keys], [0, [...more, next]]);
  });

  test("C-16: a provider with no room for the new key loses none", async (t) => {
    const { shell, replace, remove } = await connected(t, 7);
    const before = shell.keys;
    stopped(await shell.run(replace, {}, "y\ny"), /has 8 keys, the most/);
    assert.deepEqual(shell.keys, before);
    well(await shell.run(remove), REMOVED);
    done({ ...(await shell.run(replace.slice(0, 2))) });
    assert.equal(shell.keys.length, 8);
  });

  test("C-15: a key that another vault uploads meanwhile stays, and one put back goes", async (t) => {
    const { shell, old, remove } = await connected(t);
    const [one, two] = [other(), other()];
    shell.set("race", JSON.stringify({ keys: [old, one, two] }));
    well(await shell.run(remove), REMOVED);
    assert.deepEqual(shell.keys, [one, two]);
    // Another script had read the old keys, and uploads them after this one.
    shell.set("keys", JSON.stringify({ keys: [old, one] }));
    shell.set("late", JSON.stringify({ keys: [old, one, two] }));
    well(await shell.run(remove), REMOVED);
    assert.deepEqual(shell.keys, [one, two]);
  });

  test("C-15: it removes nothing from a provider that is not as it made it", async (t) => {
    const { shell, remove } = await connected(t, 1);
    const good = shell.state;
    const changes: [string, string, RegExp][] = [
      ["state", "DELETED", /was deleted or disabled[\s\S]*accepts no key there now/],
      ["disabled", "true", /was deleted or disabled[\s\S]*accepts no key there now/],
      ["condition", "true", /not as this script makes it/],
      ["issuer", "https://example.com", /not as this script makes it/],
    ];
    for (const [name, value, why] of changes) {
      shell.set(name, value);
      const before = shell.state;
      stopped(await shell.run(remove), why);
      assert.deepEqual(shell.state, before, name);
      shell.set(name, good[name] as string);
    }
    // One that cannot be read is not one that has nothing.
    const denied = await shell.run(remove, {
      FAIL_AT: "2",
      FAIL_TEXT: "PERMISSION_DENIED: planted",
    });
    stopped(denied, /PERMISSION_DENIED: planted[\s\S]*could not be read/);
    assert.deepEqual(shell.state, good);
    // In a project where the script never ran, there is nothing to remove, and nothing is made.
    const empty = new CloudShell(t);
    well(await empty.run(remove, {}, ""), NOTHING);
    assert.deepEqual(empty.state, {});
  });

  test("C-15: only the ID of a key is taken, before anything runs", async (t) => {
    const { shell, args } = setup(t);
    const [, point] = args as [string, string];
    const kid = "0123456789abcdef".repeat(2);
    const run = "$(touch planted)";
    const wrong = [
      ...["", kid.slice(1), `${kid}0`, kid.toUpperCase(), `${kid.slice(1)}g`, ` ${kid}`, "*"],
      ...[`${kid}\n`, `${kid}\n${kid}`, run, `${kid};touch planted`, `a[${run}]`, "--remove"],
      ...["é".repeat(32), newPrivateKey(), point],
    ];
    for (const one of wrong) {
      for (const before of [[PROJECT], args]) {
        for (const kids of [[one], [kid, one]]) {
          const { output, errors, code } = await shell.run([...before, "--remove", ...kids]);
          stopped({ output, errors, code }, /not the ID of a key/);
          // What was given may be a private key.
          if (one.length > 32) assert.ok(!errors.includes(one));
        }
      }
    }
    stopped(await shell.run([PROJECT, "--remove"]), /IDs of the keys to remove are missing/);
    stopped(await shell.run([...args, "--remove"]), /IDs of the keys to remove are missing/);
    stopped(await shell.run([...args, kid]), /and nothing else/);
    stopped(await shell.run(["--remove", kid]), /and nothing else|not the ID/);
    const own = publicJwk(newPrivateKey());
    stopped(
      await shell.run([PROJECT, `${own.x}.${own.y}`, "--remove", kid, own.kid]),
      /key to add is among those to remove/,
    );
    assert.deepEqual([shell.calls, shell.state, shell.leftovers], [[], {}, []]);
  });

  for (const what of ["remove", "replace"] as const) {
    test(`C-15, C-16: run again after any failure, to ${what}, it ends the same`, async (t) => {
      const clean = await connected(t, 1);
      const calls = clean.since();
      assert.equal((await clean.shell.run(clean[what], {}, "y\ny")).code, 0);
      const names = calls();
      const commands = names.length;
      // What comes before the keys is in the test above.
      const first = names.findIndex((name) => name.includes("providers describe"));
      const wanted = what === "remove" ? clean.more : [...clean.more, clean.next];
      assert.deepEqual(clean.shell.keys, wanted);
      for (let at = first + 1; at <= commands; at += 1) {
        clean.shell.set("keys", JSON.stringify({ keys: [clean.old, ...clean.more] }));
        await clean.shell.run(clean[what], { FAIL_AT: String(at) }, "y\ny");
        // At no moment is the provider without a key that the vault can use.
        const kids = clean.shell.keys.map(({ kid }) => kid);
        if (what === "replace") {
          assert.ok(kids.includes(clean.old.kid) || kids.includes(clean.next.kid));
        }
        assert.ok(kids.includes(clean.more[0]?.kid as string));
        assert.equal((await clean.shell.run(clean[what], {}, "y\ny")).code, 0);
        assert.deepEqual(clean.shell.keys, wanted, `failure ${at} of ${commands}`);
        assert.deepEqual(clean.shell.leftovers, []);
      }
    });
  }
});

describe("the command that downloads the setup script", () => {
  test("the pinned SHA-256 is the script's, and so is the script of the pinned commit", (t) => {
    const hash = createHash("sha256").update(SCRIPT).digest("hex");
    assert.equal(
      SETUP_SHA256,
      hash,
      `google-setup.sh changed, so it must be pinned again, in src/operator/google-setup.ts:
1. Set SETUP_SHA256 to ${hash}, and SETUP_COMMIT to 40 zeros. Commit them with the script.
2. Set SETUP_COMMIT to the full SHA of that commit, and commit again. Push both together.`,
    );
    assert.match(SETUP_COMMIT, /^[0-9a-f]{40}$/);
    const git = (...args: string[]) =>
      spawnSync("git", args, { cwd: import.meta.dirname, encoding: "utf8" });
    if (git("cat-file", "-e", `${SETUP_COMMIT}^{commit}`).status !== 0) {
      // Between the two commits, in a checkout of CI, which has one commit, or outside of git.
      const isWhole = git("rev-parse", "--is-shallow-repository").stdout?.trim() === "false";
      assert.ok(!isWhole || /^0+$/.test(SETUP_COMMIT), "SETUP_COMMIT is no commit of Codeman.");
      return t.skip("git does not have the pinned commit");
    }
    const pinned = git("show", `${SETUP_COMMIT}:src/operator/google-setup.sh`);
    assert.equal(pinned.stdout, SCRIPT, "The script at SETUP_COMMIT is another. Pin it again.");
  });

  test("pasted, it downloads the script of the pinned commit, checks it and runs it", async (t) => {
    const { shell, args, jwk } = setup(t);
    const { command } = setupOf(...(args as [string, string]));
    const first = await shell.paste(command, SCRIPT);
    done(first);
    assert.match(first.output, /^codeman-operator\.sh: OK$/m);
    assert.deepEqual(shell.keys, [jwk]);
    assert.deepEqual(shell.curls, [
      `-fsSL -o codeman-operator.sh https://raw.githubusercontent.com/codenergy-dev/codeman/${SETUP_COMMIT}/src/operator/google-setup.sh`,
    ]);
    const before = shell.state;
    done(await shell.paste(command, SCRIPT));
    assert.deepEqual(shell.state, before);
    // One key in 64 starts as an option would.
    let key = newPrivateKey();
    while (!publicPoint(key).startsWith("-")) key = newPrivateKey();
    done(await shell.paste(setupOf(PROJECT, publicPoint(key)).command));
    assert.deepEqual(shell.keys, [jwk, publicJwk(key)]);
  });

  test("C-15, C-16: pasted, the commands of the vault replace a key, or only remove it", async (t) => {
    const { shell, old, more, next } = await connected(t, 1);
    const point = `${next.x}.${next.y}`;
    const { command, source } = setupOf(PROJECT, point, [old.kid]);
    assert.ok(
      command.endsWith(` && bash codeman-operator.sh ${PROJECT} ${point} --remove ${old.kid}`),
    );
    const run = await shell.paste(command, SCRIPT, "y\ny");
    assert.equal(run.code, 0, run.errors);
    assert.deepEqual(shell.keys, [...more, next]);
    const removal = removalOf(PROJECT, [next.kid]);
    assert.equal(removal.source, source);
    assert.ok(removal.command.endsWith(` ${PROJECT} --remove ${next.kid}`));
    well(await shell.paste(removal.command), REMOVED);
    assert.deepEqual(shell.keys, more);
    for (const wrong of [[], ["planted"], [old.kid, `${old.kid}; x`], [old.kid.toUpperCase()]]) {
      assert.throws(() => removalOf(PROJECT, wrong), TypeError);
      if (wrong.length > 0) assert.throws(() => setupOf(PROJECT, point, wrong), TypeError);
    }
  });

  test("a script that is not the pinned one, or that does not come, never runs", async (t) => {
    const { shell, args } = setup(t);
    const { command } = setupOf(...(args as [string, string]));
    const planted = `${SCRIPT}\ntouch planted\n`;
    for (const served of [planted, `touch planted\n${SCRIPT}`, SCRIPT.slice(0, -1), ""]) {
      const run = await shell.paste(command, served);
      stopped(run, /did NOT match/);
      assert.match(run.output, /^codeman-operator\.sh: FAILED$/m);
    }
    assert.deepEqual([shell.calls, shell.state], [[], {}]);
    // A good copy of before does not run in the place of one that did not come.
    const other = new CloudShell(t);
    done(await other.paste(command, SCRIPT));
    const { length } = other.calls;
    other.remove("served");
    assert.equal((await other.paste(command)).code, 22);
    assert.equal(other.calls.length, length);
    assert.deepEqual(shell.leftovers, ["codeman-operator.sh"]);
  });
});
