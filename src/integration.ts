import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { SAFE_GIT_ARGS, SAFE_GIT_ENV } from "./checks.ts";
import type { Change } from "./collect.ts";
import { hasConflictMarker } from "./merge.ts";
import { program } from "./sandbox.ts";

/**
 * A team's integration branch (docs/tasks/teams.md): a repository of Codeman's, outside every
 * jail, where each member's work lands as one commit, merged with `git merge` as the member
 * ends. Only Codeman runs git here, with git's trusted configuration; the agents read it,
 * mounted read-only. A conflict leaves the repository mid-merge until the merge agent resolves
 * it; Codeman then commits the merge with both parents. `commits` hands the history to `apply`,
 * which replays it on the task branch.
 */

/** The branch the integration repository works on. */
export const INTEGRATION_BRANCH = "codeman-team";

/** The longest commit message, in characters; the first line holds at most `MAX_SUBJECT`. */
export const MAX_MESSAGE_CHARS = 4000;
export const MAX_SUBJECT = 72;

/** A path of an integration commit, against its first parent. */
export interface IntegrationChange {
  path: string;
  status: Change["status"];
  mode?: "100644" | "100755";
  /** The file's blob, in the result's blob directory; none for a deleted path. */
  blob?: string;
  /** A merge's path whose content is its second parent's: the merged member's own. */
  theirs?: boolean;
}

/** A commit of the integration branch, as `apply` replays it. */
export interface IntegrationCommit {
  sha: string;
  /** The task branch's head, or earlier integration commits. */
  parents: string[];
  message: string;
  /** The member's stage whose work it is, or `merge` for a merge commit. */
  author: string;
  changes: IntegrationChange[];
}

/** What merging a member's commit did. */
export type Merged =
  | { kind: "fast-forward" | "merged"; head: string }
  | { kind: "conflict"; paths: string[] };

/** Why a commit message cannot be used, or undefined when it can. */
export function messageProblem(message: string): string | undefined {
  if (message.trim() === "") return "The commit message is empty.";
  if ([...message].length > MAX_MESSAGE_CHARS) {
    return `The commit message is longer than ${MAX_MESSAGE_CHARS} characters.`;
  }
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it finds.
  if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(message)) {
    return "The commit message holds control characters.";
  }
  const subject = message.split("\n")[0] ?? "";
  if ([...subject].length > MAX_SUBJECT) {
    return `The commit message's first line is longer than ${MAX_SUBJECT} characters.`;
  }
  return undefined;
}

export class Integration {
  readonly dir: string;
  readonly base: string;
  #pending: { stage: string; sha: string; paths: string[] } | undefined;

  /** Clones the trusted checkout's `base` into `dir`, on `INTEGRATION_BRANCH`. */
  constructor(dir: string, source: string, base: string) {
    this.dir = dir;
    this.base = base;
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dirname(dir), { recursive: true });
    run(dirname(dir), ["clone", "--quiet", "--no-checkout", source, dir]);
    this.#git(["checkout", "--quiet", "-B", INTEGRATION_BRANCH, base]);
  }

  /** The integration branch's head. */
  head(): string {
    return this.#git(["rev-parse", "HEAD"]);
  }

  /** The conflict that waits for the merge agent, if any. */
  get pending(): { stage: string; paths: readonly string[] } | undefined {
    return this.#pending;
  }

  /**
   * A member's work as one commit on the task branch's head, from the changes collected from its
   * jail (`tree` holds their files), with git's own index, never the member's.
   */
  commitMember(stage: string, tree: string, changes: readonly Change[], message: string): string {
    const index = join(this.dir, ".git", `codeman-index-${stage}`);
    const env = { GIT_INDEX_FILE: index };
    try {
      this.#git(["read-tree", this.base], env);
      for (const change of changes) {
        if (change.status === "deleted") {
          this.#git(["update-index", "--force-remove", "--", change.path], env);
          continue;
        }
        const file = join(tree, change.path);
        if (change.type !== "file" || !lstatSync(file, { throwIfNoEntry: false })?.isFile()) {
          continue;
        }
        const blob = this.#git(["hash-object", "-w", "--no-filters", "--", file]);
        this.#git(
          [
            "update-index",
            "--add",
            "--cacheinfo",
            `${change.mode ?? "100644"},${blob},${change.path}`,
          ],
          env,
        );
      }
      const written = this.#git(["write-tree"], env);
      return this.#git(
        ["commit-tree", written, "-p", this.base, "-F", "-"],
        authored(stage),
        message,
      );
    } finally {
      rmSync(index, { force: true });
    }
  }

  /**
   * Merges a member's commit into the integration branch: a fast-forward, git's own merge commit,
   * or a conflict, which leaves the repository mid-merge for the merge agent.
   */
  merge(stage: string, sha: string): Merged {
    if (this.#pending) throw new Error("A conflict is pending: resolve it first.");
    const head = this.head();
    if (head === this.base) {
      this.#git(["merge", "--quiet", "--ff-only", sha]);
      return { kind: "fast-forward", head: this.head() };
    }
    const merged = git(
      this.dir,
      ["merge", "--quiet", "--no-ff", "--no-edit", "-m", `Merge the ${stage} member's work`, sha],
      authored("merge"),
    );
    if (merged.status === 0) return { kind: "merged", head: this.head() };
    const paths = this.#git(["diff", "--name-only", "--diff-filter=U", "-z"])
      .split("\0")
      .filter((path) => path !== "");
    if (paths.length === 0) throw new Error(`git merge failed on the ${stage} member's commit.`);
    this.#pending = { stage, sha, paths };
    return { kind: "conflict", paths };
  }

  /**
   * Commits the pending merge with the merge agent's resolution: each conflicted path's content
   * from `read`, which gives undefined for a path the agent deleted. Refuses, leaving the merge
   * pending, a message git or `apply` would refuse, or a path that still holds a conflict marker.
   */
  resolve(
    read: (path: string) => Buffer | undefined,
    message: string,
  ): { ok: true; head: string } | { ok: false; error: string } {
    const pending = this.#pending;
    if (!pending) return { ok: false, error: "No conflict is pending." };
    const problem = messageProblem(message);
    if (problem) return { ok: false, error: problem };
    const contents = new Map<string, Buffer | undefined>();
    for (const path of pending.paths) {
      const content = read(path);
      if (content && hasConflictMarker(content.toString("utf8"))) {
        return { ok: false, error: `\`${path}\` still holds a conflict marker.` };
      }
      contents.set(path, content);
    }
    for (const [path, content] of contents) {
      const file = join(this.dir, path);
      if (content === undefined) {
        this.#git(["rm", "--quiet", "--cached", "--ignore-unmatch", "--", path]);
        rmSync(file, { force: true });
      } else {
        mkdirSync(dirname(file), { recursive: true });
        rmSync(file, { force: true });
        writeFileSync(file, content);
        this.#git(["add", "--", path]);
      }
    }
    this.#git(["commit", "--quiet", "--no-verify", "-F", "-"], authored("merge"), message);
    this.#pending = undefined;
    return { ok: true, head: this.head() };
  }

  /** Gives up the pending merge: its member's work stays out of the integration branch. */
  abort(): void {
    if (!this.#pending) return;
    git(this.dir, ["merge", "--abort"]);
    this.#git(["reset", "--quiet", "--hard", "HEAD"]);
    this.#pending = undefined;
  }

  /**
   * The integration branch's commits since the task branch's head, oldest first, each with its
   * changes against its first parent, whose files it copies into `blobs` by blob SHA.
   */
  commits(blobs: string): IntegrationCommit[] {
    mkdirSync(blobs, { recursive: true });
    const listed = this.#git([
      "rev-list",
      "--reverse",
      "--topo-order",
      "--parents",
      `${this.base}..HEAD`,
    ]);
    return listed
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => {
        const [sha = "", ...parents] = line.split(" ");
        const message = this.#git(["log", "-1", "--format=%B", sha]).replace(/\n+$/, "");
        const author = this.#git(["log", "-1", "--format=%an", sha]).replace(
          /^Codeman \((.+)\)$/,
          "$1",
        );
        const changes = this.#changes(sha, parents, blobs);
        return { sha, parents, message, author, changes };
      });
  }

  #changes(sha: string, parents: readonly string[], blobs: string): IntegrationChange[] {
    const first = parents[0] ?? this.base;
    const raw = this.#git(["diff-tree", "-r", "-z", "--no-renames", "--no-commit-id", first, sha]);
    const fields = raw.split("\0");
    const changes: IntegrationChange[] = [];
    for (let at = 0; at + 1 < fields.length; at += 2) {
      const meta = /^:(\d+) (\d+) [0-9a-f]+ ([0-9a-f]+) ([AMDT])$/.exec(fields[at] ?? "");
      const path = fields[at + 1];
      if (!meta || path === undefined) continue;
      const [, , mode = "", blob = "", kind] = meta;
      if (kind === "D") {
        changes.push({ path, status: "deleted", ...this.#theirs(parents, path, undefined) });
        continue;
      }
      // Only regular files: the members' changes hold no others.
      if (mode !== "100644" && mode !== "100755") continue;
      const file = join(blobs, blob);
      if (!existsSync(file)) {
        writeFileSync(file, this.#blob(blob));
      }
      changes.push({
        path,
        status: kind === "A" ? "added" : "modified",
        mode,
        blob,
        ...this.#theirs(parents, path, blob),
      });
    }
    return changes;
  }

  /** For a merge commit, whether a path's blob is its second parent's. */
  #theirs(parents: readonly string[], path: string, blob: string | undefined): { theirs?: true } {
    const second = parents[1];
    if (!second) return {};
    const found = git(this.dir, ["rev-parse", "--verify", "--quiet", `${second}:${path}`]);
    const theirs = found.status === 0 ? found.stdout.trim() : undefined;
    return theirs === blob ? { theirs: true } : {};
  }

  #blob(sha: string): Buffer {
    const result = spawnSync(program("git"), [...SAFE_GIT_ARGS, "cat-file", "blob", sha], {
      cwd: this.dir,
      env: gitEnv(),
      maxBuffer: 256 * 1024 * 1024,
    });
    if (result.status !== 0) throw new Error(`git cat-file failed on ${sha}.`);
    return result.stdout;
  }

  #git(args: readonly string[], env: Record<string, string> = {}, input?: string): string {
    const result = git(this.dir, args, env, input);
    if (result.status !== 0) {
      throw new Error(
        `git ${args[0]} failed in the integration repository: ${result.stderr.trim()}`,
      );
    }
    return result.stdout.trim();
  }
}

/** A file of the result's blob directory, copied to `target`. */
export function copyBlob(blobs: string, blob: string, target: string): void {
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(join(blobs, blob), target);
}

/** A blob of the result, if its name is a blob SHA and it is there. */
export function readBlob(blobs: string, blob: string): Buffer | undefined {
  if (!/^[0-9a-f]{40}$/.test(blob)) return undefined;
  const file = join(blobs, blob);
  return lstatSync(file, { throwIfNoEntry: false })?.isFile() ? readFileSync(file) : undefined;
}

function authored(name: string): Record<string, string> {
  const who = `Codeman (${name})`;
  return {
    GIT_AUTHOR_NAME: who,
    GIT_AUTHOR_EMAIL: "codeman@invalid",
    GIT_COMMITTER_NAME: "Codeman",
    GIT_COMMITTER_EMAIL: "codeman@invalid",
  };
}

function gitEnv(): Record<string, string> {
  return { ...SAFE_GIT_ENV, PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "/" };
}

function git(
  cwd: string,
  args: readonly string[],
  env: Record<string, string> = {},
  input?: string,
): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(
    program("git"),
    [
      ...SAFE_GIT_ARGS,
      "-c",
      "user.name=Codeman",
      "-c",
      "user.email=codeman@invalid",
      "-c",
      "core.fsmonitor=false",
      "-c",
      "commit.gpgSign=false",
      ...args,
    ],
    {
      cwd,
      encoding: "utf8",
      env: { ...gitEnv(), ...authored("merge"), ...env },
      input,
      maxBuffer: 256 * 1024 * 1024,
    },
  );
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

function run(cwd: string, args: readonly string[]): void {
  const result = git(cwd, args);
  if (result.status !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr.trim()}`);
}
