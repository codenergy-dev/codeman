import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { REQUIRED_PROGRAMS } from "../sandbox.ts";
import { FakePlatform, fakeServices } from "../testing/fake-platform.ts";
import { FakeRuntime } from "../testing/fake-runtime.ts";
import { readTask, taskFile } from "./common.ts";
import { checkRunner, jailProblems, type RunnerProbe } from "./runner.ts";

/** A runner with every program and a working sudo, unless the options take some away. */
function probe(
  options: {
    platform?: NodeJS.Platform;
    missing?: string[];
    refuse?: (argv: string[]) => string;
  } = {},
): RunnerProbe & { ran: string[][] } {
  const ran: string[][] = [];
  return {
    ran,
    platform: options.platform ?? "linux",
    program(name) {
      if (options.missing?.includes(name)) throw new Error(`no ${name}`);
      return `/usr/bin/${name}`;
    },
    run(argv) {
      ran.push([...argv]);
      const error = options.refuse?.([...argv]) ?? "";
      return error ? { status: 1, stderr: `${error}\n` } : { status: 0, stderr: "" };
    },
  };
}

test("a runner that holds the jail passes, after sudo, useradd and a jail of namespaces", async () => {
  const runner = probe();
  assert.deepEqual(jailProblems(runner), []);
  assert.deepEqual(runner.ran[0], ["/usr/bin/sudo", "-n", "true"]);
  assert.ok(runner.ran.some((argv) => argv.includes("/usr/bin/useradd")));
  const jail = runner.ran.find((argv) => argv.includes("/usr/bin/unshare")) ?? [];
  for (const flag of ["--mount", "--pid", "--ipc", "--fork"]) assert.ok(jail.includes(flag), flag);
  const runtime = new FakeRuntime({});
  await checkRunner(fakeServices(new FakePlatform({}), runtime), runner);
  assert.ok(
    runtime.logged("info").some((line) => line.startsWith("The runner holds the agent's jail")),
  );
});

test("a runner that lacks a prerequisite fails, naming each one", async () => {
  assert.match(
    jailProblems(probe({ platform: "darwin" }))[0] ?? "",
    /needs a Linux runner, but this one is darwin/,
  );
  const missing = jailProblems(probe({ missing: ["unshare", "setpriv"] }));
  assert.equal(missing.length, 1);
  assert.match(missing[0] ?? "", /: unshare, setpriv\.$/);
  assert.ok(REQUIRED_PROGRAMS.includes("setpriv"));

  const password = jailProblems(
    probe({ refuse: (argv) => (argv.at(-1) === "true" ? "sudo: a password is required" : "") }),
  );
  assert.deepEqual(password, [
    "The runner's user cannot run sudo without a password (sudo: a password is required): Codeman creates the agent's user and its jail as root.",
  ]);

  const namespaces = jailProblems(
    probe({
      refuse: (argv) =>
        argv.includes("/usr/bin/unshare") ? "unshare: Operation not permitted" : "",
    }),
  );
  assert.equal(namespaces.length, 1);
  assert.match(
    namespaces[0] ?? "",
    /cannot create mount, PID and IPC namespaces .*Operation not permitted/,
  );

  const runner = probe({ missing: ["sudo"], platform: "linux" });
  await assert.rejects(
    checkRunner(fakeServices(new FakePlatform({}), new FakeRuntime({})), runner),
    (error: Error) =>
      error.message.startsWith("This runner cannot hold the agent's jail") &&
      /\n- These programs are missing.*: sudo\.$/.test(error.message),
  );
  assert.deepEqual(runner.ran, [], "nothing runs without sudo");
});

test("the agent and apply steps read the setup action's folder, checked, into the task", () => {
  const workdir = mkdtempSync(join(tmpdir(), "codeman-setup-"));
  const runtime = (setup: string) =>
    new FakeRuntime({ inputs: { workdir, task: "1", "setup-action": setup } });
  mkdirSync(join(workdir, "task"), { recursive: true });
  writeFileSync(taskFile(runtime(""), 1), JSON.stringify({ version: 1, number: 1 }));
  assert.equal(readTask(runtime("")).setupAction, undefined);
  assert.equal(
    readTask(runtime(".github/actions/codeman-setup/")).setupAction,
    ".github/actions/codeman-setup",
  );
  assert.throws(() => readTask(runtime("../outside")), /must be a folder of the repository/);
});
