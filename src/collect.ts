import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, rmSync, type Stats, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { MissingAttachment } from "./attachments.ts";
import type { HookResult } from "./hooks.ts";
import type { MergeRecord } from "./merge.ts";
import {
  AGENT_USER,
  type AgentUser,
  DEFAULT_AGENT,
  program,
  sudo,
  sudoArgs,
  sudoCapture,
} from "./sandbox.ts";
import type { MissingTools } from "./tools/agent.ts";

export interface Change {
  path: string;
  status: "added" | "modified" | "deleted";
  type?: "file" | "symlink" | "other";
  mode?: "100644" | "100755";
  size?: number;
}

/** What the agent job hands to the apply job, next to `tree/` (changed files) and `output.json`. */
export interface Manifest {
  version: 1;
  harness: string;
  exitCode: number | null;
  timedOut: boolean;
  /**
   * After a run out of time or budget, whether its wrap-up finished: its output, if valid, is the
   * wrap-up's (docs/runs/agent.md#wrap-up).
   */
  wrappedUp?: boolean;
  /**
   * Whether the run's budget stopped it: its spend reached the budget reserve, and Codeman wrapped
   * up (`reserve`), or its provider refused its requests (`spent`).
   */
  budget?: "reserve" | "spent";
  /** How long the harness ran, measured outside the sandbox. */
  durationMs?: number;
  changes: Change[];
  /** The attachments the agent did not get whole, for the run comment. */
  attachments?: MissingAttachment[];
  /** The repository's hooks that ran around the agent, in order, for the run comment. */
  hooks?: HookResult[];
  /** The resolve-conflicts stage's merge, which apply commits with two parents. */
  merge?: MergeRecord;
  /** The generator tools the agent went without, and why, for the run comment's warning. */
  missingTools?: MissingTools;
}

/**
 * Parses `git status --porcelain=v1 -z --no-renames`, comparing the work tree with the checkout.
 * Git lists an embedded repository (a directory with its own `.git`) as one entry ending in
 * `/`, without looking inside: it is returned without the slash, as `type: "other"`.
 */
export function parseStatus(output: string): Pick<Change, "path" | "status" | "type">[] {
  const changes: Pick<Change, "path" | "status" | "type">[] = [];
  for (const entry of output.split("\0")) {
    if (entry.length < 4) continue;
    const code = entry.slice(0, 2);
    const path = entry.slice(3).replace(/\/+$/, "");
    const status =
      code === "??"
        ? "added"
        : code[1] === "D"
          ? "deleted"
          : code[1] === "M" || code[1] === "T"
            ? "modified"
            : undefined;
    if (!status || path === "") continue;
    changes.push(entry.endsWith("/") ? { path, status, type: "other" } : { path, status });
  }
  return changes;
}

/**
 * The arguments of the `git status` that lists the agent's changes: the trusted `.git` against
 * the agent's work tree, with only trusted configuration. Git does not enter submodules, whose
 * repositories and configuration the agent controls; Codeman never commits a submodule change
 * anyway.
 */
export function statusArgs(gitDir: string, worktree: string): string[] {
  return [
    "--no-optional-locks",
    "-c",
    "safe.directory=*",
    "-c",
    "core.fsmonitor=false",
    `--git-dir=${gitDir}`,
    `--work-tree=${worktree}`,
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=all",
    "--ignore-submodules=all",
    "--no-renames",
  ];
}

/**
 * Lists what the agent changed and copies the changed files into `outDir/tree`.
 *
 * The agent controls its copy of the repository, including `.git`, so git runs with the
 * original checkout's `.git` (trusted) against the agent's work tree. Only regular files are
 * copied; symlinks, directories (embedded repositories) and special files are listed in the
 * manifest as changed, but not copied. A path that cannot be copied is listed the same way, so
 * one path never costs the run its result. Submodules are not listed.
 */
export function collectChanges(options: {
  gitDir: string;
  worktree: string;
  outDir: string;
  exclude: readonly string[];
}): Change[] {
  // The agent owns its home, so the work tree may be a symlink it put there to send root out of
  // the sandbox. `sealAgentSandbox` has taken the paths away from the agent; refuse one anyway.
  requireRealDirectory(options.worktree);

  const status = sudo("git", statusArgs(options.gitDir, options.worktree));
  const changes = parseStatus(status).filter(
    ({ path }) =>
      !options.exclude.some((prefix) => path === prefix || path.startsWith(`${prefix}/`)),
  );

  const tree = join(options.outDir, "tree");
  mkdirSync(tree, { recursive: true });
  // Classify before copying: only regular files are copied. A symlink, a FIFO or any other
  // special file is listed but never opened, so `cp` cannot follow it out or block on a pipe.
  const candidates = changes.filter(
    (change) => change.status !== "deleted" && change.type === undefined,
  );
  const kinds = classifyPaths(
    options.worktree,
    candidates.map(({ path }) => path),
  );
  const copies = candidates
    .filter(({ path }) => kinds.get(path) === "file")
    .map(({ path }) => path);
  const failed = copyPaths(options.worktree, tree, copies);
  if (copies.length > 0) {
    sudo("chown", ["-R", `${process.getuid?.()}:${process.getgid?.()}`, tree]);
  }

  return changes.map((change): Change => {
    if (change.status === "deleted" || change.type !== undefined) return change;
    if (kinds.get(change.path) !== "file" || failed.has(change.path)) {
      return { ...change, type: kinds.get(change.path) === "symlink" ? "symlink" : "other" };
    }
    const copy = join(tree, change.path);
    const stats = lstatOrUndefined(copy);
    if (!stats?.isFile()) {
      // Keep only the fact that it changed: the artifact upload would follow a symlink.
      rmSync(copy, { recursive: true, force: true });
      return { ...change, type: stats?.isSymbolicLink() ? "symlink" : "other" };
    }
    return {
      ...change,
      type: "file",
      mode: stats.mode & 0o111 ? "100755" : "100644",
      size: stats.size,
    };
  });
}

/**
 * What `git status` needs of the checkout to list the agent's changes while the sandbox is live
 * (`listChangesAsAgent`): root writes it before the agent runs, and the agent may read it but not
 * change it. The checkout's own `.git` is in the runner's home, which the agent cannot read, and
 * its configuration may hold the job's credentials.
 */
export const BASELINE_DIR = "/opt/codeman/baseline.git";

/** Runs a program, with its trusted path, and returns its stdout; throws if it fails. */
export type RunProgram = (name: string, args: readonly string[], input?: string) => string;

/**
 * Writes a git directory with only the checkout's index and `info/exclude`, an unborn `HEAD`, and
 * no configuration, objects or hooks: `git status` then compares the work tree with the index, as
 * `collectChanges` does, and lists every file of the index as staged, which `parseStatus` skips.
 * Run as root (`run` defaults to `sudo`), into a directory only root writes.
 */
export function writeBaseline(
  gitDir: string,
  target: string = BASELINE_DIR,
  run: RunProgram = sudo,
  group: string = AGENT_USER,
): void {
  run("rm", ["-rf", "--", target]);
  run("mkdir", ["-p", "--", `${target}/objects`, `${target}/refs`, `${target}/info`]);
  run("cp", ["--", `${gitDir}/index`, `${target}/index`]);
  if (existsSync(`${gitDir}/info/exclude`)) {
    run("cp", ["--", `${gitDir}/info/exclude`, `${target}/info/exclude`]);
  }
  run("tee", [`${target}/HEAD`], "ref: refs/heads/codeman-baseline\n");
  // The agent's group may read it; other users of a self-hosted runner may not.
  run("chown", ["-R", `root:${group}`, "--", target]);
  run("chmod", ["-R", "u=rwX,g=rX,o=", "--", target]);
}

/** Removes the baseline once the fix pass no longer needs it. Best-effort: the next run replaces it. */
export function removeBaseline(target: string = BASELINE_DIR): void {
  sudoCapture("rm", ["-rf", "--", target]);
}

/**
 * The whole environment of git and find run as the agent: no configuration but the command line's,
 * so neither reads the agent's home, where a filter or a monitor would run its code outside the jail.
 */
export const AGENT_GIT_ENV: Readonly<Record<string, string>> = {
  HOME: "/nonexistent",
  LC_ALL: "C",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
};

/** Runs git or find as the agent, and returns its status and stdout. */
export type AgentExec = (
  name: "git" | "find",
  args: readonly string[],
) => { status: number | null; stdout: string };

/** Runs a trusted program as the agent, outside the jail, in AGENT_GIT_ENV alone, for a minute at most. */
export function execAs(user: AgentUser): AgentExec {
  return (name, args) => {
    const env = Object.entries(AGENT_GIT_ENV).map(([key, value]) => `${key}=${value}`);
    const result = spawnSync(
      program("sudo"),
      sudoArgs("env", ["-i", "--chdir=/", ...env, program(name), ...args], user.name),
      { encoding: "utf8", timeout: 60_000, maxBuffer: 64 * 1024 * 1024 },
    );
    return { status: result.status, stdout: result.stdout ?? "" };
  };
}

const execAsAgent: AgentExec = execAs(DEFAULT_AGENT);

/**
 * Lists what the agent changed while its sandbox is live, before the fix pass, so the agent can
 * learn which changes `apply` would drop. Everything runs as the agent, never as root: a process
 * it left may swap a path for a link meanwhile, and what comes back is then only ever what the
 * agent could read itself. Git compares the work tree with `gitDir`, a baseline that
 * `writeBaseline` wrote; the agent's `.git` and configuration are never used. Kinds and sizes come
 * from one `find` that opens nothing. Nothing is copied: `collectChanges` collects after the seal.
 */
export function listChangesAsAgent(options: {
  gitDir: string;
  worktree: string;
  exclude: readonly string[];
  exec?: AgentExec;
}): Change[] {
  const exec = options.exec ?? execAsAgent;
  const status = exec("git", statusArgs(options.gitDir, options.worktree));
  if (status.status !== 0) throw new Error("git status failed as the agent.");
  const changes = parseStatus(status.stdout).filter(
    ({ path }) =>
      !options.exclude.some((prefix) => path === prefix || path.startsWith(`${prefix}/`)),
  );
  const paths = changes
    .filter((change) => change.status !== "deleted" && change.type === undefined)
    .map(({ path }) => path);
  const stats =
    paths.length === 0
      ? new Map<string, FoundStats>()
      : parseFindStats(
          exec("find", [
            ...paths.map((path) => `${options.worktree}/${path}`),
            "-maxdepth",
            "0",
            "-printf",
            "%y\\t%s\\t%p\\0",
          ]).stdout,
          options.worktree,
          paths,
        );
  return changes.map((change): Change => {
    if (change.status === "deleted" || change.type !== undefined) return change;
    const found = stats.get(change.path);
    if (found?.kind === "file") return { ...change, type: "file", size: found.size };
    return { ...change, type: found?.kind === "symlink" ? "symlink" : "other" };
  });
}

interface FoundStats {
  kind: "file" | "symlink" | "other";
  size: number;
}

/**
 * Parses `find -printf "%y\\t%s\\t%p\\0"` on paths under `worktree` into a kind and a size per
 * path; a path `find` did not report is `other`.
 */
export function parseFindStats(
  output: string,
  worktree: string,
  paths: readonly string[],
): Map<string, FoundStats> {
  const found = new Map<string, FoundStats>();
  for (const entry of output.split("\0")) {
    const [letter = "", size = "", ...rest] = entry.split("\t");
    const path = rest.join("\t");
    if (!path.startsWith(`${worktree}/`)) continue;
    const kind = letter === "f" ? "file" : letter === "l" ? "symlink" : "other";
    found.set(path.slice(worktree.length + 1), { kind, size: Number(size) || 0 });
  }
  return new Map(paths.map((path) => [path, found.get(path) ?? { kind: "other", size: 0 }]));
}

/** Fails collection if the work tree is a symlink or not a directory, so root reads nothing else. */
function requireRealDirectory(path: string): void {
  if (sudoCapture("test", ["-h", path]).status === 0) {
    throw new Error(`The work tree ${path} is a symbolic link; refusing to collect through it.`);
  }
  if (sudoCapture("test", ["-d", path]).status !== 0) {
    throw new Error(`The work tree ${path} is not a directory; refusing to collect.`);
  }
}

/**
 * The kind of each path, from one `find` that opens nothing (it only stats): a regular file,
 * a symlink, or `other` (a FIFO, a socket, a directory, or a path that is gone). Paths are given
 * as `./path` so a name that starts with `-` is never read as an option.
 */
export function classifyPaths(
  worktree: string,
  paths: readonly string[],
): Map<string, "file" | "symlink" | "other"> {
  if (paths.length === 0) return new Map();
  const { stdout } = sudoCapture("env", [
    `--chdir=${worktree}`,
    program("find"),
    ...paths.map((path) => `./${path}`),
    "-maxdepth",
    "0",
    "-printf",
    // Backslash escapes for find to expand: a tab between the type letter and the path, NUL after.
    "%y\\t%p\\0",
  ]);
  return parseFindTypes(stdout, paths);
}

/** Parses `find -printf "%y\\t%p\\0"` into a kind per path; a path `find` did not report is `other`. */
export function parseFindTypes(
  output: string,
  paths: readonly string[],
): Map<string, "file" | "symlink" | "other"> {
  const letters = new Map<string, string>();
  for (const entry of output.split("\0")) {
    const tab = entry.indexOf("\t");
    if (tab === -1) continue;
    letters.set(entry.slice(tab + 1).replace(/^\.\//, ""), entry.slice(0, tab));
  }
  const kinds = new Map<string, "file" | "symlink" | "other">();
  for (const path of paths) {
    const letter = letters.get(path);
    kinds.set(path, letter === "f" ? "file" : letter === "l" ? "symlink" : "other");
  }
  return kinds;
}

/**
 * Copies `paths` (all regular files) from `worktree` into `tree`, without following symlinks, and
 * returns those it could not copy. If one path makes the batch fail, each is copied on its own, so
 * one failure never costs the rest their copy.
 */
function copyPaths(worktree: string, tree: string, paths: readonly string[]): Set<string> {
  const copy = (list: readonly string[]) =>
    sudo("env", [
      `--chdir=${worktree}`,
      program("cp"),
      "-P",
      "--preserve=mode",
      "--parents",
      "-t",
      tree,
      "--",
      ...list,
    ]);
  const failed = new Set<string>();
  if (paths.length === 0) return failed;
  try {
    copy(paths);
  } catch {
    // Start again from an empty tree, so no copy ever lands on what the first attempt left.
    sudo("rm", ["-rf", "--", tree]);
    mkdirSync(tree, { recursive: true });
    for (const path of paths) {
      try {
        copy([path]);
      } catch {
        failed.add(path);
      }
    }
  }
  return failed;
}

function lstatOrUndefined(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch {
    return undefined;
  }
}

/**
 * Reads a file out of the agent's home as the agent, while the sandbox is live (before
 * `sealAgentSandbox`), for at most `maxBytes`: what comes back is only ever what the agent could
 * read itself, whatever it swaps meanwhile. The file must be a regular file, not a symlink;
 * `dd` opens it without following a last-component link and without blocking on a pipe.
 */
export const LIVE_READ_SCRIPT =
  '[ -f "$1" ] && [ ! -h "$1" ] || exit 3; exec dd if="$1" iflag=nofollow,nonblock,count_bytes count="$2" bs=65536 status=none';

/** The command, after `sudo -n -u <agent> --`, that reads `source` up to one byte over `maxBytes`. */
export function liveReadCommand(source: string, maxBytes: number): string[] {
  return ["/bin/sh", "-c", LIVE_READ_SCRIPT, "sh", source, String(maxBytes + 1)];
}

/** Copies a file out of the live sandbox, read as the agent; see `LIVE_READ_SCRIPT`. */
export function copyLiveAgentFile(
  source: string,
  target: string,
  maxBytes: number,
  user: AgentUser = DEFAULT_AGENT,
): boolean {
  const result = spawnSync(
    program("sudo"),
    ["-n", "-u", user.name, "--", ...liveReadCommand(source, maxBytes)],
    { timeout: 30_000, maxBuffer: maxBytes + 1024 },
  );
  if (result.status !== 0 || !result.stdout || result.stdout.length > maxBytes) return false;
  writeFileSync(target, result.stdout);
  return true;
}

/**
 * Copies a file out of the sealed sandbox (after `sealAgentSandbox`), as root, only if it is a
 * regular file of at most `maxBytes`. Nothing of the agent runs and root owns its paths, so the
 * checks hold until the copy; the symlink check is defense in depth.
 */
export function copySealedAgentFile(source: string, target: string, maxBytes: number): boolean {
  // Refuse a source reached through a symlink the agent left, so root never follows one out of the
  // sandbox: the lexical path and the fully resolved path match only when no component is a link.
  const lexical = sudoCapture("realpath", ["-s", "--", source]).stdout.trim();
  const resolved = sudoCapture("realpath", ["--", source]).stdout.trim();
  if (!lexical || lexical !== resolved) return false;
  // Only a regular file: cp would block on a named pipe.
  if (sudoCapture("test", ["-f", source]).status !== 0) return false;
  try {
    sudo("cp", ["-P", source, target]);
  } catch {
    return false;
  }
  // -h: change the link itself if the agent left a symlink, never what it points to.
  sudo("chown", ["-h", `${process.getuid?.()}:${process.getgid?.()}`, target]);
  const stats = lstatSync(target);
  return stats.isFile() && stats.size <= maxBytes;
}
