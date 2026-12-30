import assert from "node:assert/strict";
import { type ChildProcess, execFile, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import * as fs from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { describe, type TestContext, test } from "node:test";
import { promisify } from "node:util";
import { passwordArguments, shortPlace, testLaunch } from "../testing/operator.ts";
import { PLANTED } from "../testing/operator-operations.ts";
import { visit } from "../testing/services.ts";
import { TestKeys } from "../testing/vaults.ts";
import { type MethodKeys, passwordKeys } from "./caller-keys.ts";
import { connectTo } from "./client.ts";
import { SHARED_CODE } from "./clone.ts";
import type { BrokerConnection } from "./connection.ts";
import { KDF_BOUNDS, newKdf } from "./kdf.ts";
import { nodeOptions, startBroker } from "./launch.ts";
import type { LogEntry } from "./log.ts";
import { RETURN_PORTS } from "./loopback.ts";
import type { Place } from "./place.ts";
import { newVaultId, openVault } from "./vault.ts";

/**
 * Brokers in processes of their own, started as the real one is, with the same options. Only their
 * entry differs: `src/testing/operator-process.ts` takes a directory, which `broker-main.ts` never
 * does.
 */

/** A place whose brokers end with the test, whatever happened. */
function processPlace(t: TestContext): Place {
  let place: Place | undefined;
  // Hooks run in order: the processes end before their directory goes.
  t.after(() => {
    for (const pid of brokersAt(place as Place)) process.kill(pid, "SIGKILL");
  });
  place = shortPlace(t);
  fs.mkdirSync(place.directory, { mode: 0o700 });
  return place;
}

/** The processes with this test's own directory in their command line. */
function brokersAt({ directory }: Place): number[] {
  try {
    const text = execFileSync("pgrep", ["-f", directory], { encoding: "utf8" });
    return text.trim().split("\n").map(Number);
  } catch {
    return [];
  }
}

/** So that a check that never comes true fails, instead of waiting for ever. */
const LIMIT = { timeout: 30_000 };

const start = (place: Place) => startBroker(testLaunch(place));
/** Starts a broker and waits until it listens, so that no other one is started. */
async function started(place: Place): Promise<ChildProcess> {
  const child = start(place);
  while (!fs.existsSync(place.socket)) {
    assert.equal(child.exitCode, null, "the broker ended as it started");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return child;
}

const connect = (place: Place) => connectTo(testLaunch(place), 15_000);

async function ending(child: ChildProcess): Promise<{ code: number | null; errors: string }> {
  let errors = "";
  child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
    errors += chunk;
  });
  await once(child, "close");
  return { code: child.exitCode, errors };
}

async function ask(connection: BrokerConnection, op: string, args = {}) {
  const answer = await connection.ask(op, args);
  assert.ok("result" in answer, `${op} asked for a proof`);
  return answer.result as Record<string, unknown>;
}

async function prove(connection: BrokerConnection, op: string, args: object, keys: MethodKeys) {
  const answer = await connection.ask(op, args as Record<string, unknown>);
  assert.ok("request" in answer, `${op} asked for no proof`);
  return connection.confirm(answer.request, "password", keys);
}

/** A connection to a new broker, with a vault open. */
async function unlocked(place: Place) {
  const keys = new TestKeys();
  const connection = await connect(place);
  await ask(connection, "vault.create", { vault: newVaultId(), ...passwordArguments(keys) });
  await prove(connection, "vault.unlock", {}, keys.given());
  return { connection, keys };
}

function logLines(place: Place): LogEntry[] {
  const text = fs.readFileSync(join(place.log, "broker.jsonl"), "utf8");
  return text
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
}

describe("a broker in its own process", { concurrency: 4 }, () => {
  test(
    "B-7: it starts, creates, opens and saves a vault with a password, and ends",
    LIMIT,
    async (t) => {
      const place = processPlace(t);
      const connection = await connect(place);
      const [pid, ...others] = brokersAt(place);
      assert.ok(pid && others.length === 0);
      const vault = newVaultId();
      const kdf = { ...newKdf(), memory: KDF_BOUNDS.memory[0] };
      const keys = () => passwordKeys("a password of the test", kdf, vault);
      const given = { ...(await keys()), kdf };
      const args = {
        "kdf-memory": kdf.memory,
        "kdf-passes": kdf.passes,
        "kdf-lanes": kdf.lanes,
        "kdf-salt": kdf.salt,
        "wrap-key": given.wrapKey.toString("base64url"),
        "proof-key": given.proofKey.export().toString("base64url"),
      };
      assert.deepEqual(await ask(connection, "vault.create", { vault, ...args }), {
        generation: 1,
      });

      const status = await ask(connection, "status");
      assert.deepEqual([status.vault, status.kdf, status.state], [vault, kdf, "locked"]);
      const wrapKey = given.wrapKey;
      assert.deepEqual(await prove(connection, "vault.unlock", {}, given), {
        generation: 1,
        older: false,
      });
      assert.ok(wrapKey.every((byte) => byte === 0));
      const write = { service: "runpod", key: PLANTED };
      assert.deepEqual(await prove(connection, "test.replace", write, await keys()), {
        generation: 2,
      });
      await assert.rejects(prove(connection, "test.replace", write, new TestKeys().given()), {
        code: "not-confirmed",
      });
      assert.deepEqual(fs.readdirSync(place.directory).sort(), ["log", "run", "vault.json"]);
      assert.equal(fs.lstatSync(place.socket).mode & 0o777, 0o600);

      // A second caller finds the same broker.
      const second = await connect(place);
      assert.deepEqual(brokersAt(place), [pid]);
      assert.deepEqual(await ask(second, "vault.lock"), {});
      while (brokersAt(place).length > 0) await new Promise((resolve) => setTimeout(resolve, 20));
      await assert.rejects(connection.ask("status"), { code: "locked" });
      assert.equal(fs.existsSync(place.socket), false);
      const { contents } = openVault(place, "password", (await keys()).wrapKey);
      assert.equal(contents.credentials.runpod, PLANTED);
      const text = JSON.stringify(logLines(place));
      assert.ok(!text.includes("planted"));
    },
  );

  test(
    "C-4, C-10, C-11: under the broker's own permissions, it gives the command and listens",
    LIMIT,
    async (t) => {
      const place = processPlace(t);
      const { connection, keys } = await unlocked(place);
      assert.equal(
        (await ask(connection, "service.check", { service: "google" })).state,
        "missing",
      );
      const google = { service: "google", how: "script", project: "my-project-1" };
      const setup = await prove(connection, "service.connect", google, keys.given());
      assert.match(
        (setup as { command: string }).command,
        /^curl .* bash codeman-operator\.sh my-project-1 [\w-]{43}\.[\w-]{43}$/,
      );
      // This broker has the real ports, and calls nobody before the browser comes back.
      const register = {
        ...{ service: "github", how: "register", owner: "octocat" },
        ...{ kind: "user", pool: false },
      };
      const started = await prove(connection, "service.connect", register, keys.given());
      const { port, href } = new URL((started as { address: string }).address);
      assert.ok(RETURN_PORTS.some((known) => String(known) === port));
      assert.match((await visit(href)).body, /github\.com\/settings\/apps\/new\?state=/);
      assert.equal(
        (await ask(connection, "service.check", { service: "github" })).state,
        "waiting",
      );
      // A port that listens does not keep the process.
      await ask(connection, "vault.lock");
      while (brokersAt(place).length > 0) await new Promise((resolve) => setTimeout(resolve, 20));
      await assert.rejects(visit(href));
    },
  );

  test("B-1: brokers started at once end as one, which every caller reaches", LIMIT, async (t) => {
    const place = processPlace(t);
    const children = [start(place), start(place), start(place)];
    const endings = children.map(ending);
    const connections = await Promise.all([connect(place), connect(place)]);
    const first = await Promise.race(endings);
    assert.deepEqual(first, { code: 0, errors: "" });
    while (brokersAt(place).length > 1) await new Promise((resolve) => setTimeout(resolve, 20));
    for (const connection of connections) {
      assert.equal((await ask(connection, "status")).state, "missing");
    }
    const starts = logLines(place).filter(({ event }) => event === "start");
    assert.equal(starts.length, 1);

    // Without its socket nobody can reach it, so it ends, and the next caller starts another.
    fs.unlinkSync(place.socket);
    while (brokersAt(place).length > 0) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(logLines(place).at(-1)?.code, "socket");
    await ask(await connect(place), "vault.lock");
  });

  test(
    "B-1: a broker that was killed leaves a socket, which the next one takes",
    LIMIT,
    async (t) => {
      const place = processPlace(t);
      const killed = await started(place);
      await connect(place);
      fs.writeFileSync(`${place.vault}.new-${"0".repeat(32)}`, "x", { mode: 0o600 });
      const closed = once(killed, "exit");
      process.kill(killed.pid as number, "SIGKILL");
      await closed;
      assert.ok(fs.existsSync(place.socket));
      const connection = await connect(place);
      assert.equal((await ask(connection, "status")).state, "missing");
      // It deletes what a write left, too.
      assert.deepEqual(fs.readdirSync(place.directory).sort(), ["log", "run"]);
      await ask(connection, "vault.lock");
    },
  );

  test(
    "B-2, B-9: it ends with a reason, and does not listen, when a check fails",
    LIMIT,
    async (t) => {
      const place = processPlace(t);
      const launch = testLaunch(place);
      const options = nodeOptions(launch);
      const { entry, args } = launch;
      const run = async (env: Record<string, string>, command: string[]) => {
        const child = spawn(process.execPath, command, { env, stdio: ["ignore", "pipe", "pipe"] });
        let output = "";
        child.stdout?.on("data", (chunk) => {
          output += chunk;
        });
        const { code, errors } = await ending(child);
        assert.deepEqual([code, output], [1, ""], errors);
        assert.equal(fs.existsSync(place.run), false);
        return errors;
      };
      const command = [...options, entry, ...args];
      const [proxy, trusted, inspected, unlimited, argument, real] = await Promise.all([
        run({ HTTPS_PROXY: "http://planted" }, command),
        run({ NODE_USE_SYSTEM_CA: "1" }, command),
        run({}, ["--inspect=0", ...command]),
        run({}, options.slice(2).length > 0 ? [entry, ...args] : []),
        run({}, [...command, "planted"]),
        // The real entry, which may write nowhere here, whatever its checks do.
        run({}, [
          "--permission",
          `--allow-fs-read=${join(import.meta.dirname, "/")}`,
          ...SHARED_CODE.map((path) => `--allow-fs-read=${path}`),
          join(import.meta.dirname, "broker-main.ts"),
        ]),
      ]);
      assert.deepEqual(JSON.parse(proxy), {
        code: "unsupported",
        message: "The broker does not run with the variable HTTPS_PROXY.",
      });
      assert.match(trusted, /NODE_USE_SYSTEM_CA/);
      // Node.js itself says that the inspector listens; the broker then ends.
      assert.match(inspected, /other options of Node\.js/);
      for (const errors of [unlimited, real]) assert.match(errors, /other options of Node\.js/);
      assert.match(argument, /takes no argument/);

      fs.chmodSync(place.directory, 0o755);
      const { code, errors } = await ending(start(place));
      assert.equal(code, 1);
      assert.match(errors, /Other users may open/);
      await assert.rejects(connect(place), { code: "unsafe-place" });
      fs.chmodSync(place.directory, 0o700);
      // The caller gets the reason of a broker that could not start.
      fs.mkdirSync(place.log, { mode: 0o755 });
      fs.chmodSync(place.log, 0o755);
      await assert.rejects(connect(place), /Other users may open .*log/);
    },
  );

  test(
    "B-10, B-13: it has no variable, core dump, program, worker, addon or inspector",
    LIMIT,
    async (t) => {
      const place = processPlace(t);
      const child = await started(place);
      const { connection } = await unlocked(place);
      const expected = {
        "core-limit": "0",
        spawn: "ERR_ACCESS_DENIED",
        worker: "ERR_ACCESS_DENIED",
        addon: "ERR_DLOPEN_DISABLED",
        "own-inspector": "ERR_ACCESS_DENIED",
        inspector: false,
        outside: "ERR_ACCESS_DENIED",
        "own-roots-only": true,
      };
      const { variables, ...found } = await ask(connection, "test.process");
      assert.deepEqual(found, expected);
      // macOS gives this one to every process.
      assert.deepEqual(
        (variables as string[]).filter((name) => name !== "__CF_USER_TEXT_ENCODING"),
        [],
      );

      // Without the option, the signal opens the inspector.
      const open = spawn(
        process.execPath,
        ["-e", "setInterval(() => {}, 1000); console.log('on')"],
        {
          env: { NODE_OPTIONS: "--inspect-port=0" },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      await once(open.stdout, "data");
      open.kill("SIGUSR1");
      const [said] = await once(open.stderr, "data");
      open.kill("SIGKILL");
      assert.match(String(said), /Debugger listening/);

      let errors = "";
      child.stderr?.on("data", (chunk) => {
        errors += chunk;
      });
      child.kill("SIGUSR1");
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal(errors, "");
      assert.deepEqual([child.exitCode, child.signalCode], [null, null]);
      assert.equal((await ask(connection, "test.process")).inspector, false);
    },
  );

  test("B-11, B-13: it trusts only Node.js's own list, and uses no proxy", LIMIT, async (t) => {
    const place = processPlace(t);
    const directory = join(place.directory, "..");
    const [key, certificate] = [join(directory, "key.pem"), join(directory, "cert.pem")];
    await promisify(execFile)("openssl", [
      ...["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes"],
      ...["-keyout", key, "-out", certificate, "-days", "2", "-subj", "/CN=localhost"],
      ...["-addext", "subjectAltName=DNS:localhost"],
    ]);
    let proxied = 0;
    const proxy = createHttpServer((_, response) => {
      proxied += 1;
      response.end("the proxy");
    });
    proxy.on("connect", (_, socket) => {
      proxied += 1;
      socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
    });
    const plain = createHttpServer((_, response) => response.end("the service"));
    const secure = createHttpsServer(
      { key: fs.readFileSync(key), cert: fs.readFileSync(certificate) },
      (_, response) => response.end("the service"),
    );
    const servers = [proxy, plain, secure];
    t.after(() => {
      for (const server of servers) {
        server.closeAllConnections();
        server.close();
      }
    });
    const ports = await Promise.all(
      servers.map(async (server) => {
        server.listen(0, "localhost");
        await once(server, "listening");
        return (server.address() as AddressInfo).port;
      }),
    );
    const [proxyPort, plainPort, securePort] = ports as [number, number, number];

    // The caller has these, as a shell may. It starts the broker, which must have none of them.
    const environment = {
      NODE_EXTRA_CA_CERTS: certificate,
      NODE_USE_SYSTEM_CA: "1",
      NODE_USE_ENV_PROXY: "1",
      HTTP_PROXY: `http://localhost:${proxyPort}`,
      HTTPS_PROXY: `http://localhost:${proxyPort}`,
      SSL_CERT_FILE: certificate,
    };
    const caller = `
      const { connectTo } = await import(${JSON.stringify(new URL("./client.ts", import.meta.url))});
      const { testLaunch } = await import(${JSON.stringify(new URL("../testing/operator.ts", import.meta.url))});
      const { placeIn } = await import(${JSON.stringify(new URL("./place.ts", import.meta.url))});
      (await connectTo(testLaunch(placeIn(${JSON.stringify(place.directory)})), 15000)).close();
      const outcome = await fetch("https://localhost:${securePort}/").then((r) => r.text(), (e) => String(e.cause?.code));
      console.log(outcome);
      process.exit(0);`;
    // It also allows core dumps, where the system lets it.
    const script = 'ulimit -S -c unlimited 2>/dev/null; exec "$0" "$@"';
    const { stdout } = await promisify(execFile)(
      "/bin/sh",
      ["-c", script, process.execPath, "--input-type=module", "-e", caller],
      { env: environment },
    );
    // The variables do work for a program that keeps them: its request went to the proxy.
    assert.notEqual(stdout.trim(), "the service");
    assert.ok(proxied > 0);
    proxied = 0;

    const { connection } = await unlocked(place);
    assert.equal(brokersAt(place).length, 1);
    const fetched = (port: number, tls: boolean) => ask(connection, "test.fetch", { port, tls });
    assert.deepEqual(await fetched(plainPort, false), { outcome: "the service" });
    assert.deepEqual(await fetched(securePort, true), { outcome: "DEPTH_ZERO_SELF_SIGNED_CERT" });
    assert.equal(proxied, 0);
    assert.equal((await ask(connection, "test.process"))["core-limit"], "0");
    await ask(connection, "vault.lock");
  });

  test("B-13: an uncaught error leaves its code in the log, and nothing else", LIMIT, async (t) => {
    for (const how of ["error", "rejection"]) {
      const place = processPlace(t);
      const child = await started(place);
      const ended = ending(child);
      const { connection } = await unlocked(place);
      const before = fs.readdirSync("/").length;
      await assert.rejects(connection.ask("test.crash", { how }), { code: "locked" });
      assert.deepEqual(await ended, { code: 1, errors: "" });
      const { event, code, outcome } = logLines(place).at(-1) as LogEntry;
      assert.deepEqual([event, code, outcome], ["end", "uncaught", "failed"]);
      assert.deepEqual(fs.readdirSync(place.directory).sort(), ["log", "run", "vault.json"]);
      assert.deepEqual(fs.readdirSync(place.run), []);
      assert.equal(fs.readdirSync("/").length, before);
      assert.ok(!fs.readFileSync(join(place.log, "broker.jsonl"), "utf8").includes("planted"));
    }
  });

  test("B-7: a signal that ends it locks the vault first", LIMIT, async (t) => {
    const place = processPlace(t);
    const child = await started(place);
    const ended = ending(child);
    await unlocked(place);
    child.kill("SIGTERM");
    assert.deepEqual(await ended, { code: 0, errors: "" });
    const lines = logLines(place).filter(({ event }) => event === "lock" || event === "end");
    assert.deepEqual(
      lines.map(({ event, code }) => [event, code]),
      [
        ["lock", "signal"],
        ["end", "signal"],
      ],
    );
    assert.equal(fs.existsSync(place.socket), false);
  });
});
