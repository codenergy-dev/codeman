import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  AGENT_GIT_ENV,
  listChangesAsAgent,
  liveReadCommand,
  parseFindStats,
  parseFindTypes,
  parseStatus,
  statusArgs,
  writeBaseline,
} from "./collect.ts";

/**
 * A PATH whose `dd` is GNU's, or the uutils' that Ubuntu 26.04 may ship, as on Linux runners: `gdd`
 * on macOS, if installed.
 */
function gnuDdPath(dir: string): string | undefined {
  const path = process.env.PATH ?? "";
  const version = spawnSync("dd", ["--version"], { encoding: "utf8" }).stdout ?? "";
  if (/GNU|uutils/.test(version)) return path;
  const gdd = spawnSync("sh", ["-c", "command -v gdd"], { encoding: "utf8" }).stdout.trim();
  if (!gdd) return undefined;
  mkdirSync(join(dir, "bin"), { recursive: true });
  symlinkSync(gdd, join(dir, "bin", "dd"));
  return `${join(dir, "bin")}:${path}`;
}

test("the live read takes only a regular file, within the limit, and never blocks", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "codeman-live-"));
  try {
    const path = gnuDdPath(dir);
    if (!path) return t.skip("needs GNU or uutils dd");
    writeFileSync(join(dir, "ok.json"), '{"ok":1}\n');
    writeFileSync(join(dir, "secret"), "secret\n");
    symlinkSync(join(dir, "secret"), join(dir, "link.json"));
    spawnSync("mkfifo", [join(dir, "pipe.json")]);
    const read = (name: string, max = 1024) => {
      const [file = "", ...args] = liveReadCommand(join(dir, name), max);
      return spawnSync(file, args, { env: { PATH: path }, timeout: 10_000 });
    };
    const ok = read("ok.json");
    assert.equal(ok.status, 0);
    assert.equal(ok.stdout.toString(), '{"ok":1}\n');
    assert.equal(read("ok.json", 4).stdout.length, 5, "one byte over the limit, so it is refused");
    assert.notEqual(read("link.json").status, 0, "a symlink is refused");
    const pipe = read("pipe.json");
    assert.equal(pipe.error, undefined, "a pipe does not block");
    assert.notEqual(pipe.status, 0, "a pipe is refused");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("classifies find's output, and treats a path find did not report as other", () => {
  const output = "f\t./src/a.ts\0l\t./link\0p\t./pipe\0d\t./dir\0";
  const kinds = parseFindTypes(output, ["src/a.ts", "link", "pipe", "dir", "gone"]);
  assert.deepEqual(Object.fromEntries(kinds), {
    "src/a.ts": "file",
    link: "symlink",
    pipe: "other",
    dir: "other",
    gone: "other",
  });
});

test("the status command stays out of submodules, whose configuration the agent controls", () => {
  const root = mkdtempSync(join(tmpdir(), "codeman-status-"));
  try {
    const env = {
      PATH: process.env.PATH ?? "",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
    };
    const git = (cwd: string, ...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
        cwd,
        env,
        encoding: "utf8",
      });
    // The checkout, with a submodule, and the agent's copy of its work tree.
    const repo = join(root, "repo");
    git(root, "init", "-q", repo);
    writeFileSync(join(repo, "README.md"), "hello\n");
    git(repo, "add", ".");
    git(repo, "commit", "-qm", "init");
    const head = git(repo, "rev-parse", "HEAD").trim();
    git(repo, "update-index", "--add", "--cacheinfo", `160000,${head},vendor/lib`);
    git(repo, "commit", "-qm", "submodule");
    const work = join(root, "work");
    cpSync(repo, work, { recursive: true, filter: (path) => !path.includes("/.git") });

    // The agent's submodule: a changed file, and a clean filter that leaves a marker if run.
    const lib = join(work, "vendor", "lib");
    git(root, "init", "-q", lib);
    writeFileSync(join(lib, "f"), "a\n");
    git(lib, "add", "f");
    git(lib, "commit", "-qm", "x");
    writeFileSync(join(lib, ".gitattributes"), "* filter=probe\n");
    const entered = join(root, "entered");
    git(lib, "config", "filter.probe.clean", `touch '${entered}'; cat`);
    const later = new Date(Date.now() + 5_000);
    utimesSync(join(lib, "f"), later, later);

    const command = statusArgs(join(repo, ".git"), work);
    const run = (args: string[]) => {
      const result = spawnSync("git", args, { env, encoding: "utf8" });
      assert.equal(result.status, 0, result.stderr);
      return parseStatus(result.stdout);
    };
    // Without the option, git enters the submodule: the probe works.
    assert.deepEqual(run(command.filter((arg) => arg !== "--ignore-submodules=all")), [
      { path: "vendor/lib", status: "modified" },
    ]);
    assert.ok(existsSync(entered));
    rmSync(entered);

    assert.deepEqual(run(command), []);
    assert.ok(!existsSync(entered), "git did not enter the submodule");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("reads find's kinds and sizes, and treats a path find did not report as other", () => {
  const output = "f\t12\t/w/src/a.ts\0l\t9\t/w/link\0p\t0\t/w/pipe\0f\t3\t/w/tab\there\0";
  const stats = parseFindStats(output, "/w", ["src/a.ts", "link", "pipe", "tab\there", "gone"]);
  assert.deepEqual(Object.fromEntries(stats), {
    "src/a.ts": { kind: "file", size: 12 },
    link: { kind: "symlink", size: 9 },
    pipe: { kind: "other", size: 0 },
    "tab\there": { kind: "file", size: 3 },
    gone: { kind: "other", size: 0 },
  });
});

/** GNU find, or the uutils' that Ubuntu 26.04 may ship, as on Linux runners: `gfind` on macOS. */
function gnuFind(): string | undefined {
  for (const name of ["find", "gfind"]) {
    const version = spawnSync(name, ["--version"], { encoding: "utf8" }).stdout ?? "";
    if (/GNU|uutils/.test(version)) return name;
  }
  return undefined;
}

test("lists the agent's changes before the seal against a baseline of the checkout", (t) => {
  const find = gnuFind();
  if (!find) return t.skip("needs GNU or uutils find");
  const root = mkdtempSync(join(tmpdir(), "codeman-live-status-"));
  try {
    const env = { ...AGENT_GIT_ENV, PATH: process.env.PATH ?? "" };
    const git = (cwd: string, ...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
        cwd,
        env,
        encoding: "utf8",
      });
    const repo = join(root, "repo");
    git(root, "init", "-q", repo);
    mkdirSync(join(repo, "src"));
    writeFileSync(join(repo, "src", "a.ts"), "a\n");
    writeFileSync(join(repo, "gone.txt"), "gone\n");
    writeFileSync(join(repo, ".gitignore"), "*.log\n");
    git(repo, "add", ".");
    git(repo, "commit", "-qm", "init");
    writeFileSync(join(repo, ".git", "info", "exclude"), "secret.env\n");

    // The checkout's files that git status needs, and nothing else: no config, no objects.
    const baseline = join(root, "baseline.git");
    // As a user that cannot give the files to the agent's group.
    writeBaseline(join(repo, ".git"), baseline, (name, args, input) =>
      name === "chown" ? "" : execFileSync(name, args, { encoding: "utf8", input }),
    );
    assert.equal(
      readFileSync(join(baseline, "HEAD"), "utf8"),
      "ref: refs/heads/codeman-baseline\n",
    );
    assert.ok(!existsSync(join(baseline, "config")), "no configuration of the checkout");
    assert.equal(statSync(join(baseline, "index")).mode & 0o777, 0o640, "no other user reads it");

    // The agent's copy: a change, a deletion, new files, a link, a nested repository, ignored
    // files, and Codeman's own directory.
    const work = join(root, "work");
    cpSync(repo, work, { recursive: true });
    writeFileSync(join(work, "src", "a.ts"), "changed\n");
    rmSync(join(work, "gone.txt"));
    mkdirSync(join(work, ".github", "workflows"), { recursive: true });
    writeFileSync(join(work, ".github", "workflows", "ci.yml"), "name: CI\n");
    symlinkSync("/etc/hosts", join(work, "link"));
    git(root, "init", "-q", join(work, "clone"));
    writeFileSync(join(work, "clone", "f"), "x\n");
    writeFileSync(join(work, "debug.log"), "ignored\n");
    writeFileSync(join(work, "secret.env"), "excluded\n");
    mkdirSync(join(work, ".codeman"));
    writeFileSync(join(work, ".codeman", "output.json"), "{}\n");

    const changes = listChangesAsAgent({
      gitDir: baseline,
      worktree: work,
      exclude: [".codeman"],
      exec: (name, args) => {
        const result = spawnSync(name === "find" ? find : name, args, { env, encoding: "utf8" });
        return { status: result.status, stdout: result.stdout };
      },
    });
    assert.deepEqual(
      [...changes].sort((a, b) => a.path.localeCompare(b.path)),
      [
        { path: ".github/workflows/ci.yml", status: "added", type: "file", size: 9 },
        { path: "clone", status: "added", type: "other" },
        { path: "gone.txt", status: "deleted" },
        { path: "link", status: "added", type: "symlink" },
        { path: "src/a.ts", status: "modified", type: "file", size: 8 },
      ],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("listing the changes fails when git does, so the fix pass goes on without them", () => {
  assert.throws(
    () =>
      listChangesAsAgent({
        gitDir: "/nowhere",
        worktree: "/nowhere",
        exclude: [],
        exec: () => ({ status: 128, stdout: "" }),
      }),
    /git status failed/,
  );
});
