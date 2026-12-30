import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { DEVELOPMENT, identifierOf } from "../src/app-build/builds.ts";
import { entitlementsOf, plistOf, sign } from "../src/app-build/signing.ts";
import { appPlaceIn } from "../src/operator/app/place.ts";
import { type BrokerConnection, connectWithin } from "../src/operator/connection.ts";
import type { LogEntry } from "../src/operator/log.ts";
import { newVaultId } from "../src/operator/vault.ts";
import { passwordArguments } from "../src/testing/operator.ts";
import { TestKeys } from "../src/testing/vaults.ts";

// Tries the development build of the Mac app, as the system runs it: its processes, its broker and
// its CLI. See docs/operator/mac-app-build.md#trying-it.
//
//   node scripts/try-app.ts [rounds]
//
// It knows only the development build's places, and only with no vault there: it makes a false one,
// and deletes it at the end.

/** How many times the app is killed while it writes. */
const ROUNDS = Number(process.argv[2] ?? 10);
/** B-17. */
const LIMIT_MS = 15_000;

const app = fileURLToPath(
  new URL(`../app/build/development/${DEVELOPMENT.name}.app`, import.meta.url),
);
const programs = join(app, "Contents", "MacOS");
const entry = join(programs, "codeman-cli");
const node = join(programs, "node");
const place = appPlaceIn(homedir(), DEVELOPMENT);
const work = mkdtempSync(join(tmpdir(), "codeman-app-"));

/** What this script starts by itself, and not through the system. */
const started: ChildProcess[] = [];

/** What the app's child answers to the window. */
interface Answer {
  readonly result?: object;
  readonly request?: string;
  readonly error?: { readonly code: string };
}

interface Process {
  readonly pid: number;
  readonly parent: number;
  readonly command: string;
}

/** Every process of this build. */
function processes(): Process[] {
  const listed = execFileSync("/bin/ps", ["-axww", "-o", "pid=,ppid=,command="], {
    encoding: "utf8",
  });
  return listed.split("\n").flatMap((line) => {
    const [, pid, parent, command = ""] = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line) ?? [];
    return command.startsWith(`${programs}/`)
      ? [{ pid: Number(pid), parent: Number(parent), command }]
      : [];
  });
}

const named = (program: string) =>
  processes().find(({ command }) => command.startsWith(join(programs, program)));
const appPid = () => named("Codeman")?.pid ?? 0;
const brokerPid = () =>
  processes().find(({ command }) => command.includes("/core/broker.mjs"))?.pid ?? 0;

async function connected(): Promise<BrokerConnection> {
  const connection = await connectWithin(place, 10_000);
  assert.ok(connection, "no broker answers");
  return connection;
}

/** Opens the app as the Finder does, and gives a connection to its broker. */
function openApp(): Promise<BrokerConnection> {
  execFileSync("/usr/bin/open", ["-g", app]);
  return connected();
}

/** Waits until no process of the app runs, and gives how long it took. */
async function gone(limit = LIMIT_MS): Promise<number> {
  const since = Date.now();
  while (processes().length > 0) {
    assert.ok(Date.now() - since < limit, `still running: ${JSON.stringify(processes())}`);
    await sleep(20);
  }
  return Date.now() - since;
}

/** Quits as the menu does: this sends the same event. */
function quit(): void {
  const code =
    'ObjC.import("AppKit"); function run([pid]) { return $.NSRunningApplication.runningApplicationWithProcessIdentifier(Number(pid)).terminate; }';
  execFileSync("/usr/bin/osascript", ["-l", "JavaScript", "-e", code, String(appPid())]);
}

async function run(connection: BrokerConnection, keys: TestKeys, operation: string, args = {}) {
  const answer = await connection.ask(operation, args);
  assert.ok("request" in answer, `${operation} asks for no proof`);
  return connection.confirm(answer.request, "password", keys.given());
}

async function stateOf(connection: BrokerConnection): Promise<string> {
  const answer = await connection.ask("status");
  return "result" in answer ? (answer.result as { state: string }).state : "";
}

const lines = (): LogEntry[] =>
  readFileSync(join(place.log, "broker.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
const lastLock = () => lines().findLast(({ event }) => event === "lock")?.code;

function cli(args: readonly string[], environment: NodeJS.ProcessEnv = {}, program = entry) {
  const { status, stdout, stderr } = spawnSync(program, args, {
    env: environment,
    encoding: "utf8",
    timeout: 60_000,
  });
  return { status, stdout, stderr };
}

function passed(what: string): void {
  process.stdout.write(`passed  ${what}\n`);
}

async function main(): Promise<void> {
  const keys = new TestKeys();
  const first = await openApp();
  assert.equal(await stateOf(first), "missing");
  const family = ["Codeman", "node"].map((name) => named(name)?.pid);
  assert.equal(processes().find(({ pid }) => pid === brokerPid())?.parent, family[1]);
  assert.equal(processes().length, 3);
  passed("the app starts its child, and the child the broker");
  quit();
  await gone();

  await tryPassword();

  const second = await openApp();
  assert.equal(await stateOf(second), "missing");
  await second.ask("vault.create", { vault: newVaultId(), ...passwordArguments(keys) });
  await tryCli(keys);

  // The three ends, each with an open vault.
  for (const [how, end] of [
    ["Quit", quit],
    ["a crash", () => process.kill(appPid(), "SIGABRT")],
    ["kill -9", () => process.kill(appPid(), "SIGKILL")],
    ["kill -9 of its child", () => process.kill(named("node")?.pid ?? 0, "SIGKILL")],
  ] as const) {
    const connection = await openApp();
    await run(connection, keys, "vault.unlock");
    assert.equal(await stateOf(connection), "unlocked");
    const broker = brokerPid();
    end();
    if (how.endsWith("child")) {
      const since = Date.now();
      while (brokerPid() === broker) {
        assert.ok(Date.now() - since < LIMIT_MS, "the broker still runs");
        await sleep(20);
      }
      passed(`B-16: the broker ends after ${how}, with the reason ${lastLock()}`);
      quit();
      await gone();
      continue;
    }
    const took = await gone();
    assert.equal(lastLock(), "app");
    assert.equal(existsSync(place.socket), false);
    passed(`B-16, B-17: nothing runs ${took} ms after ${how}, and the log says "app"`);
  }

  await tryWrites(keys);
  await tryClosed();
}

/**
 * What a person does with a password, through the app's own child process. The window cannot be
 * driven from here without a permission over the whole Mac, and the app has no door for a trial.
 * So this copies the app, and puts a small program in the place of the window: see
 * app/macos/Trial/main.swift. The rest is the app's, with the same signature and sandbox.
 */
async function tryPassword(): Promise<void> {
  const copy = join(work, `${DEVELOPMENT.name}.app`);
  execFileSync("/bin/cp", ["-Rc", app, copy]);
  const program = join(copy, "Contents", "MacOS", "Codeman");
  const macos = fileURLToPath(new URL("../app/macos/", import.meta.url));
  execFileSync("/usr/bin/xcrun", [
    ...["--sdk", "macosx", "swiftc", "-o", program],
    ...["Trial/main.swift", "Runner/Core.swift", "Shared/Places.swift"].map((file) =>
      join(macos, file),
    ),
  ]);
  const processor = process.arch === "x64" ? "x64" : "arm64";
  const entitlements = join(work, "trial.entitlements");
  writeFileSync(entitlements, plistOf(entitlementsOf(DEVELOPMENT, "app", processor)));
  sign(copy, DEVELOPMENT, { identifier: DEVELOPMENT.id, entitlements, hardened: false });

  const relay = spawn(program, [], { env: {}, stdio: ["pipe", "pipe", "ignore"] });
  started.push(relay);
  const ended = new Promise((resolve) => relay.once("close", resolve));
  let output = "";
  const answers = new Map<string, (answer: Answer) => void>();
  let state: { state?: string; "locks-at"?: string } = {};
  relay.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    const lines = (output + chunk).split("\n");
    output = lines.pop() ?? "";
    for (const message of lines.map((line) => JSON.parse(line))) {
      if (message.state) state = message.state;
      else answers.get(message.id)?.(message);
    }
  });
  let count = 0;
  const ask = (op: string, args: object = {}): Promise<Answer> => {
    count += 1;
    const id = `trial-${count}`;
    relay.stdin.write(`${JSON.stringify({ v: 1, id, op, args })}\n`);
    return new Promise((resolve) => answers.set(id, resolve));
  };
  const until = async (wanted: string) => {
    const since = Date.now();
    while (state.state !== wanted) {
      assert.ok(Date.now() - since < LIMIT_MS, `${JSON.stringify(state)}, and not ${wanted}`);
      await sleep(20);
    }
  };
  const confirm = async (request: string | undefined, password: string) =>
    ask("confirm", { request, password });

  await until("missing");
  const [short, long, next] = ["a7 lamps", "a sentence of the trial", "another sentence of it"];
  const refused = await ask("vault.create", { password: short, "accepts-short": false });
  assert.equal(refused.error?.code, "short-password");
  const made = await ask("vault.create", { password: long, "accepts-short": false });
  assert.deepEqual(made.result, {}, JSON.stringify(made.error));
  await until("locked");

  const first = await ask("vault.unlock");
  const wrong = await confirm(first.request, short);
  assert.equal(wrong.error?.code, "not-confirmed");
  const again = await ask("again");
  assert.notEqual(again.request, first.request);
  const since = Date.now();
  const opened = await confirm(again.request, long);
  assert.ok(opened.result, JSON.stringify(opened.error));
  const took = Date.now() - since;
  await until("unlocked");
  assert.ok(Date.parse(state["locks-at"] ?? "") > Date.now() + 14 * 60_000);
  assert.equal(await stateOf(await connected()), "unlocked");

  const change = await ask("vault.change-password", { password: next, "accepts-short": false });
  const changed = await confirm(change.request, long);
  assert.ok(changed.result, JSON.stringify(changed.error));
  await ask("vault.lock");
  await until("locked");
  const old = await ask("vault.unlock");
  assert.equal((await confirm(old.request, long)).error?.code, "not-confirmed");
  assert.ok((await confirm((await ask("again")).request, next)).result);
  const kept = readFileSync(join(place.log, "broker.jsonl"), "utf8");
  for (const password of [short, long, next]) assert.ok(!kept.includes(password));

  relay.stdin.end();
  await ended;
  assert.equal(lastLock(), "app");
  rmSync(place.directory, { recursive: true, force: true });
  passed(
    `V-13, P-13: create, a wrong password, unlock in ${took} ms and a new password, by the app's child`,
  );
}

/** Ends the app at a random moment of many writes. The next start must find a whole vault. */
async function tryWrites(keys: TestKeys): Promise<void> {
  let longest = 0;
  let last = 0;
  const under: string[] = [];
  for (let round = 0; round < ROUNDS; round += 1) {
    const connection = await openApp();
    const opened = (await run(connection, keys, "vault.unlock")) as { generation: number };
    assert.ok(opened.generation >= last, "the vault went back");
    last = opened.generation;
    // On odd rounds, the broker itself is killed, which leaves it no time to end the write.
    const target = round % 2 === 0 ? appPid() : brokerPid();
    setTimeout(() => process.kill(target, "SIGKILL"), 50 + Math.random() * 150);
    try {
      for (;;) {
        const touchId = passwordArguments(new TestKeys());
        const written = (await run(connection, keys, "vault.add-touch-id", {
          "wrap-key": touchId["wrap-key"],
          "proof-key": touchId["proof-key"],
        })) as { generation: number };
        last = written.generation;
      }
    } catch (error) {
      under.push((error as Error).message);
    }
    if (round % 2 === 1) quit();
    longest = Math.max(longest, await gone());
  }
  const connection = await openApp();
  const { generation } = (await run(connection, keys, "vault.unlock")) as { generation: number };
  assert.ok(generation >= last, "a write that was answered is lost");
  quit();
  await gone();
  assert.equal(under.length, ROUNDS);
  passed(
    `V-5: whole after ${ROUNDS} kills during ${generation} writes, gone in at most ${longest} ms`,
  );
}

async function tryCli(keys: TestKeys): Promise<void> {
  const connection = await connected();
  const broker = brokerPid();
  await run(connection, keys, "vault.unlock");

  const link = join(work, "codeman");
  symlinkSync(entry, link);
  const status = cli(["status", "--json"], {}, link);
  assert.equal(status.status, 0, status.stderr);
  const { home, state } = JSON.parse(status.stdout).result;
  assert.deepEqual([home, state], ["app", "unlocked"]);
  for (const args of [["log"], ["connect", "--check"], ["help"]]) {
    const { status: code, stderr } = cli(args);
    assert.equal(code, 0, `${args.join(" ")}: ${stderr}`);
  }
  for (const [args, screen] of [
    [["vault", "create"], "Vault"],
    [["vault", "unlock"], "Vault"],
    [["vault", "change-password"], "Vault"],
    [["connect", "github"], "Integrations"],
  ] as const) {
    const { status: code, stdout } = cli([...args, "--json"]);
    assert.notEqual(code, 0);
    const { error } = JSON.parse(stdout);
    assert.equal(error.code, "needs-person");
    assert.match(error.message, new RegExp(`${screen} screen`));
  }
  passed("T-11: the CLI reads, and names the screen for the rest, also through a link");

  assert.equal(cli(["vault", "lock"]).status, 0);
  const locked = await connected();
  assert.equal(await stateOf(locked), "locked");
  assert.notEqual(brokerPid(), broker);
  assert.equal(lastLock(), "asked");
  passed("the CLI locks, and a new broker takes the place of the one that ended");

  const doctor = cli(["doctor", "--json"]);
  assert.equal(JSON.parse(doctor.stdout).error.code, "needs-person");
  passed("T-11: without a terminal, doctor does not wait for the vault to open");

  // What a caller may try on the entry and on Node.js.
  const planted = join(work, "planted.txt");
  const script = `require("node:fs").writeFileSync(${JSON.stringify(planted)}, "ran")`;
  const helped = cli(["help"], {
    NODE_OPTIONS: "--no-such-option",
    NODE_REPL_EXTERNAL_MODULE: planted,
    DYLD_INSERT_LIBRARIES: join(work, "none.dylib"),
    DYLD_PRINT_LIBRARIES: "1",
  });
  assert.equal(helped.status, 0, helped.stderr);
  assert.ok(!helped.stderr.includes("dyld"), helped.stderr);
  for (const args of [
    ["--eval", script],
    ["--require", planted],
  ]) {
    assert.notEqual(cli(args).status, 0);
  }
  const alone = spawnSync(node, ["--eval", script], { env: {}, encoding: "utf8" });
  assert.ok(alone.signal !== null || alone.status !== 0);
  assert.equal(existsSync(planted), false);
  passed(`B-19: no option or variable passes the entry. Node.js alone ends by ${alone.signal}`);

  // The sandbox of the entry, with a program of the same rights: its own container, not the app's.
  assert.ok(existsSync(join(homedir(), "Library", "Containers", identifierOf(DEVELOPMENT, "cli"))));
  passed("the CLI's entry has a container of its own");
}

/** With the app closed, the CLI starts nothing, and does not wait for long. */
async function tryClosed(): Promise<void> {
  const since = Date.now();
  const seen = new Set<string>();
  const child = spawn(entry, ["status", "--json"], {
    env: {},
    stdio: ["ignore", "pipe", "ignore"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });
  const ended = new Promise((resolve) => child.once("close", resolve));
  let running = true;
  void ended.then(() => {
    running = false;
  });
  while (running) {
    for (const { pid } of processes()) seen.add(String(pid));
    await sleep(50);
  }
  assert.notEqual(await ended, 0);
  const { error } = JSON.parse(output);
  assert.equal(error.code, "needs-person");
  assert.match(error.message, /app is closed/);
  assert.deepEqual([...seen], [String(child.pid)]);
  assert.equal(processes().length, 0);
  passed(
    `B-18: with the app closed, the CLI starts nothing, and fails in ${Date.now() - since} ms`,
  );
}

assert.ok(existsSync(app), "Build the app first: node scripts/build-app.ts");
assert.equal(processes().length, 0, "The app is open. Quit it first.");
// Whatever a vault leaves, one set aside included. The log alone is not one.
const left = existsSync(place.directory) ? readdirSync(place.directory) : [];
assert.deepEqual(
  left.filter((name) => name !== "log"),
  [],
  `There is a vault in ${place.directory}. This touches nothing there.`,
);
try {
  await main();
} finally {
  // Only what this script started: it refuses to begin while any other runs.
  for (const { pid } of processes()) process.kill(pid, "SIGKILL");
  // Its child and its broker find their pipes closed.
  for (const child of started) child.kill("SIGKILL");
  rmSync(place.directory, { recursive: true, force: true });
  rmSync(work, { recursive: true, force: true });
}
