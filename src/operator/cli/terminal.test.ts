import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import { join } from "node:path";
import { describe, type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import { shortPlace } from "../../testing/operator.ts";
import { TestTerminal } from "../../testing/terminal.ts";
import type { Place } from "../place.ts";

/** The CLI in a real terminal, with a broker and a vault of the test's own. */

const CLI = fileURLToPath(new URL("../../testing/operator-cli.ts", import.meta.url));
const LAUNCHER = fileURLToPath(new URL("./codeman", import.meta.url));
const TERMINAL = new URL("./terminal.ts", import.meta.url).href;
const PASSWORD = "planted sécret of the terminal";
const LIMIT = { timeout: 60_000 };

/** A place whose broker ends with the test, whatever happened. */
function cliPlace(t: TestContext): Place {
  let place: Place | undefined;
  // Hooks run in order: the processes end before their directory goes.
  t.after(() => {
    const { stdout } = spawnSync("pgrep", ["-f", (place as Place).directory], { encoding: "utf8" });
    for (const pid of stdout.split("\n").filter(Boolean)) {
      try {
        process.kill(Number(pid), "SIGKILL");
      } catch {
        // It ended by itself.
      }
    }
  });
  place = shortPlace(t);
  return place;
}

const cli = (t: TestContext, { directory }: Place, ...args: string[]) =>
  new TestTerminal(t, [process.execPath, CLI, directory, ...args]);

/** A program that asks one thing at the terminal, and prints what it got as JSON. */
function asking(t: TestContext, how: "secret" | "line", more = ""): TestTerminal {
  const code = `
    const { Terminal } = await import(${JSON.stringify(TERMINAL)});
    const { problemOf } = await import(${JSON.stringify(new URL("./problem.ts", import.meta.url).href)});
    const terminal = new Terminal();
    ${more}
    // The person types before the question, a line and a half.
    await new Promise((resolve) => setTimeout(resolve, 300));
    try {
      console.log("GOT " + JSON.stringify(await terminal.${how}("Question: ")) + " END");
    } catch (error) {
      console.log(problemOf(error).message);
      process.exitCode = problemOf(error).exit;
    }`;
  const command = [process.execPath, "--input-type=module", "-e", code];
  return new TestTerminal(t, command);
}

/** Checks that the terminal is as the program found it. */
async function restored(terminal: TestTerminal): Promise<void> {
  assert.equal(terminal.before.echo, true);
  assert.deepEqual(await terminal.state(), terminal.before);
}

describe("the CLI at a terminal", { concurrency: 4 }, () => {
  test(
    "T-6: nothing typed shows, and what came before the question is dropped",
    LIMIT,
    async (t) => {
      const terminal = asking(t, "secret");
      terminal.type("typed early\nand half");
      await terminal.shows("Question: ");
      const during = await terminal.state();
      assert.deepEqual([during.echo, during.lines], [false, false]);
      terminal.type(PASSWORD.slice(0, 9));
      terminal.type(`${PASSWORD.slice(9)}\rand after`);
      await terminal.shows(`GOT ${JSON.stringify(PASSWORD)} END`);
      assert.equal(await terminal.ends(), 0);
      await restored(terminal);
      // Only once, where this program printed it on purpose.
      assert.equal(terminal.screen.split("planted").length, 2);
      // The rest of a text that was pasted does not reach the shell, nor shows.
      assert.ok(!terminal.screen.includes("and after"));
    },
  );

  test(
    "T-6: a mistake can be corrected, and a key that is not text is not used",
    LIMIT,
    async (t) => {
      const cases: [string[], string][] = [
        // Backspace takes a whole character, and Ctrl+U the line.
        [["plané\x7f\x7fnted 😀\x7f!\r"], "planted !"],
        [["wrong\x15planted\r"], "planted"],
        [["planted\n"], "planted"],
        // An arrow would leave `[D` in the password, so it is typed again.
        [["plan\x1b[Dted\r", "planted\r"], "planted"],
        [["\r", "planted\r"], "planted"],
        [["planted\t\r", "planted\r"], "planted"],
      ];
      await Promise.all(
        cases.map(async ([typed, expected]) => {
          const terminal = asking(t, "secret");
          for (const text of typed) {
            await terminal.shows("Question: ");
            terminal.type(text);
          }
          await terminal.shows(`GOT ${JSON.stringify(expected)} END`);
          assert.equal(await terminal.ends(), 0);
          await restored(terminal);
        }),
      );
    },
  );

  test("T-6: on every way out, the terminal is as it was", LIMIT, async (t) => {
    const ways: [string, (terminal: TestTerminal) => void, number, string?][] = [
      ["Ctrl+C", (one) => one.type("half\x03"), 130],
      ["Ctrl+D", (one) => one.type("half\x04"), 130],
      ["Ctrl+\\", (one) => one.type("half\x1c"), 130],
      ["SIGINT", (one) => one.signal("SIGINT"), 130],
      ["SIGTERM", (one) => one.signal("SIGTERM"), -15],
      ["SIGHUP", (one) => one.signal("SIGHUP"), -1],
      ["SIGQUIT", (one) => one.signal("SIGQUIT"), 130],
      ["an error", () => {}, 1, 'setTimeout(() => { throw new Error("x"); }, 1500);'],
      ["the end", () => {}, 7, "setTimeout(() => process.exit(7), 1500);"],
    ];
    await Promise.all(
      ways.map(async ([name, leave, code, more]) => {
        const terminal = asking(t, "secret", more);
        await terminal.shows("Question: ");
        assert.equal((await terminal.state()).echo, false, name);
        leave(terminal);
        assert.equal(await terminal.ends(), code, `${name}: ${terminal.screen}`);
        assert.deepEqual(await terminal.state(), terminal.before, name);
        assert.ok(!terminal.screen.includes("half"), name);
      }),
    );
  });

  test("T-6: a line that shows also drops what came before it", LIMIT, async (t) => {
    const terminal = asking(t, "line");
    terminal.type("reset\n");
    await terminal.shows("Question: ");
    assert.equal((await terminal.state()).echo, true);
    terminal.type("no\r");
    await terminal.shows('GOT "no" END');
    await terminal.ends();
    await restored(terminal);
    const left = asking(t, "line");
    await left.shows("Question: ");
    left.type("\x03");
    assert.equal(await left.ends(), 130);
    await restored(left);
  });

  test(
    "T-6, T-7: without a terminal it needs a person, whatever its input has",
    LIMIT,
    async (t) => {
      const place = cliPlace(t);
      const file = join(place.directory, "..", "password");
      fs.writeFileSync(file, `${PASSWORD}\n${PASSWORD}\n`);
      const run = (...args: string[]) =>
        new Promise<{ code: number | null; out: string }>((resolve) => {
          // Detached, it has no terminal, even when who runs the tests has one.
          const child = spawn(process.execPath, [CLI, place.directory, ...args], {
            detached: true,
            env: { CODEMAN_PASSWORD: PASSWORD },
            stdio: [fs.openSync(file, "r"), "pipe", "pipe"],
          });
          let out = "";
          for (const stream of [child.stdout, child.stderr]) {
            stream?.on("data", (chunk) => {
              out += chunk;
            });
          }
          child.on("close", (code) => resolve({ code, out }));
        });
      const created = await run("vault", "create", "--json");
      assert.equal(created.code, 3);
      assert.equal(JSON.parse(created.out).error.code, "needs-person");
      assert.equal(fs.existsSync(place.vault), false);

      const terminal = cli(t, place, "vault", "create");
      await terminal.answers("New password: ", PASSWORD);
      await terminal.answers("again: ", PASSWORD);
      assert.equal(await terminal.ends(), 0, terminal.screen);
      for (const args of [
        ["vault", "unlock"],
        ["vault", "change-password"],
        ["vault", "reset"],
        ["connect", "--check"],
        ["connect", "runpod"],
        ["connect", "runpod", "--disconnect"],
      ]) {
        const { code, out } = await run(...args);
        assert.equal(code, 3, out);
        assert.match(out, /in a terminal that you opened yourself/);
      }
      // What needs nobody works, and the vault is as it was.
      const { code, out } = await run("status", "--json");
      assert.deepEqual([code, JSON.parse(out).result.state], [0, "locked"]);
    },
  );

  test(
    "T-4, T-6, L-2: no secret is on the screen, in a file or in a process's arguments",
    LIMIT,
    async (t) => {
      const place = cliPlace(t);
      // What only this run of the test has, since other programs of the computer are looked at too.
      const mark = randomBytes(6).toString("hex");
      const password = `${mark} sécret`;
      const next = `${mark} another one, longer`;
      const key = `${mark}-key`;
      const processes: string[] = [];
      const look = () =>
        processes.push(execFileSync("ps", ["-axww", "-o", "args="], { encoding: "utf8" }));
      const screens: string[] = [];
      const session = async (args: string[], answers: [string, string][], code = 0) => {
        const terminal = cli(t, place, ...args);
        for (const [question, answer] of answers) {
          await terminal.answers(question, answer);
          look();
        }
        assert.equal(await terminal.ends(), code, terminal.screen);
        await restored(terminal);
        screens.push(terminal.screen);
        return terminal.screen;
      };
      const confirm = (typed: string): [string, string] => ["Vault password: ", typed];
      await session(
        ["vault", "create"],
        [
          ["New password: ", password],
          ["again: ", password],
        ],
      );
      // The wrong one first. Then a change, which takes the current password once more.
      await session(["vault", "unlock"], [confirm(`${mark} wrong`), confirm(password)]);
      await session(
        ["vault", "change-password"],
        [["New password: ", next], ["again: ", next], confirm(password)],
      );
      // It is too short for a key, so nothing is sent to the service.
      const typed = cli(t, place, "connect", "runpod");
      await typed.answers("Key: ", key);
      look();
      await typed.shows("not a whole key");
      // Before the question is back, Ctrl+C ends the program as it does any other.
      await typed.shows("Key: ");
      typed.type("\x03");
      assert.equal(await typed.ends(), 130);
      await restored(typed);
      screens.push(typed.screen);
      const script = join(place.directory, "..", "result.json");
      const google = `exec "$0" "$@" --json > '${script}'`;
      const redirected = new TestTerminal(t, [
        ...["/bin/sh", "-c", google, process.execPath, CLI, place.directory],
        ...["connect", "google", "--project", "my-project-1"],
      ]);
      // The question is at the terminal, and the result where the output goes.
      await redirected.answers("Vault password: ", next);
      assert.equal(await redirected.ends(), 0, redirected.screen);
      screens.push(redirected.screen);
      assert.match(JSON.parse(fs.readFileSync(script, "utf8")).result.command, /^curl -fsSL -o /);
      assert.match(await session(["log"], []), /wrong-proof[\s\S]*vault\.change-password/);
      await session(["vault", "lock"], []);

      assert.ok(processes.some((list) => list.includes(place.directory)));
      const files = fs
        .readdirSync(join(place.directory, ".."), { recursive: true, withFileTypes: true })
        .filter((file) => file.isFile())
        .map(({ parentPath, name }) => fs.readFileSync(join(parentPath, name), "utf8"));
      assert.ok(files.some((text) => text.includes('"wrong-proof"')));
      // Not `doesNotMatch`, which would print every process of the computer.
      const shown = [...screens, ...files, ...processes].filter((text) => text.includes(mark));
      assert.equal(shown.length, 0);
    },
  );

  test(
    "T-6: Ctrl+C at the password leaves the vault locked and the terminal as it was",
    LIMIT,
    async (t) => {
      const place = cliPlace(t);
      const create = cli(t, place, "vault", "create");
      await create.answers("New password: ", PASSWORD);
      await create.answers("again: ", PASSWORD);
      await create.ends();
      const unlock = cli(t, place, "vault", "unlock");
      await unlock.shows("Vault password: ");
      unlock.type(`${PASSWORD.slice(0, 9)}\x03`);
      assert.equal(await unlock.ends(), 130);
      await restored(unlock);
      assert.match(unlock.screen, /Cancelled: this was not confirmed/);
      const status = cli(t, place, "status");
      await status.ends();
      assert.match(status.screen, /Vault +locked/);
    },
  );
});

test("B-15: the launcher keeps only what the CLI needs of the environment", (t) => {
  const { directory } = shortPlace(t);
  fs.mkdirSync(directory, { recursive: true });
  // In the place of Node.js: it says its version and where it is, or what it was started with.
  const node = join(directory, "node");
  const version = (text: string) =>
    fs.writeFileSync(
      node,
      `#!/bin/sh\ncase $1 in -p) echo '${node}' ;; --version) echo '${text}' ;; *) /usr/bin/env; echo "dump: $(ulimit -c)"; echo "arguments: $*" ;; esac\n`,
      { mode: 0o755 },
    );
  const link = join(directory, "codeman");
  fs.symlinkSync(LAUNCHER, link);
  const environment = {
    PATH: `${directory}:/usr/bin:/bin`,
    TERM: "xterm",
    LANG: "pt_BR.UTF-8",
    LC_ALL: "C with 'quotes' $(planted)",
    NO_COLOR: "1",
    NODE_OPTIONS: "--require=planted",
    HTTPS_PROXY: "planted",
    CODEMAN_PASSWORD: "planted",
    HOME: "/planted",
  };
  // The limit goes up first, where the system lets it, since it is often 0 already.
  const raised = 'ulimit -S -c 8 2>/dev/null || :; exec "$0" "$@"';
  const start = () =>
    spawnSync("/bin/sh", ["-c", raised, link, "vault", "two words", ""], {
      env: environment,
      encoding: "utf8",
    });
  for (const good of ["v24.7.0", "v24.21.0", "v25.0.0", "v26.1.0"]) {
    version(good);
    const { status, stdout } = start();
    assert.equal(status, 0, good);
    const lines = stdout.trimEnd().split("\n");
    const main = fileURLToPath(new URL("./main.ts", import.meta.url));
    assert.equal(lines.pop(), `arguments: --disable-sigusr1 ${main} vault two words `.trimEnd());
    assert.equal(lines.pop(), "dump: 0");
    // The shell in the place of Node.js, or macOS, adds these to any program.
    const own = lines.filter((line) => !/^(?:PWD|SHLVL|OLDPWD|_|__CF_\w+)=/.test(line));
    assert.deepEqual(own.sort(), [
      `LANG=${environment.LANG}`,
      `LC_ALL=${environment.LC_ALL}`,
      "NO_COLOR=1",
      "TERM=xterm",
    ]);
  }
  for (const old of ["v22.20.0", "v24.6.0", "v24.0.1", "v9.0.0"]) {
    version(old);
    const { status, stderr } = start();
    assert.deepEqual(
      [status, stdout(stderr)],
      [1, `needs Node.js 24.7 or later, and the PATH has ${old}`],
    );
  }
});

const stdout = (text: string) => /needs Node\.js.*has v[\d.]+\d/.exec(text)?.[0];

test("the launcher starts the real CLI, which can say how to use it", () => {
  const { status, stdout } = spawnSync(LAUNCHER, ["help", "--json"], { encoding: "utf8" });
  assert.equal(status, 0);
  assert.equal(JSON.parse(stdout).command, "help");
  assert.equal(fs.statSync(LAUNCHER).mode & 0o111, 0o111);
});
