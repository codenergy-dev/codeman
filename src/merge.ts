import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SAFE_GIT_ARGS, SAFE_GIT_ENV } from "./checks.ts";
import type { Change } from "./collect.ts";
import { program } from "./sandbox.ts";

/**
 * The merge of the default branch into the task branch, for the `resolve-conflicts` stage
 * (docs/tasks/checks-and-hooks.md). Codeman, not the agent, starts it in the agent job's checkout,
 * so it knows which commit is merged; the agent resolves the conflicts in its copy; `apply`
 * commits the result with two parents, after checking it.
 */

/** The merge as the agent job records it in its manifest. */
export interface MergeRecord {
  /** The task branch's head the merge starts from: the commit's first parent. */
  base: string;
  /** The default branch's head the job saw: the commit's second parent. */
  parent: string;
  /** The default branch's head is already in the task branch: nothing to merge. */
  nothing?: boolean;
  /** The paths git could not merge, which the agent resolves. */
  conflicts: string[];
  /** The paths the merge changes, conflicted or not. */
  merged: string[];
  /** Changed paths whose content is the default branch's head's: they come from the merge. */
  fromDefault: string[];
  /** Conflicted paths that still hold a conflict marker. */
  markers: string[];
}

/** The most conflicted paths a merge lists, and the most paths it records as merged. */
const MAX_CONFLICTS = 200;
const MAX_MERGED = 5000;

/** Runs git, as the job's user, on the trusted checkout, with no hooks and no outside configuration. */
function git(cwd: string, args: readonly string[]): { status: number | null; stdout: string } {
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
      ...args,
    ],
    {
      cwd,
      encoding: "utf8",
      env: { ...SAFE_GIT_ENV, PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "/" },
      maxBuffer: 256 * 1024 * 1024,
    },
  );
  return { status: result.status, stdout: result.stdout ?? "" };
}

function checked(cwd: string, args: readonly string[]): string {
  const result = git(cwd, args);
  if (result.status !== 0) throw new Error(`git ${args[0]} failed in the checkout.`);
  return result.stdout.trim();
}

/**
 * Starts the merge of `origin/<defaultBranch>` into the checkout's `HEAD`, without committing,
 * leaving conflict markers in the files git could not merge. The checkout is the trusted one,
 * before the agent's copy is made; `abortMerge` puts it back once the copy is made.
 */
export function startMerge(
  workspace: string,
  defaultBranch: string,
): Omit<MergeRecord, "fromDefault" | "markers"> {
  const base = checked(workspace, ["rev-parse", "--verify", "HEAD^{commit}"]);
  const parent = checked(workspace, [
    "rev-parse",
    "--verify",
    `refs/remotes/origin/${defaultBranch}^{commit}`,
  ]);
  if (git(workspace, ["merge-base", "--is-ancestor", parent, base]).status === 0) {
    return { base, parent, nothing: true, conflicts: [], merged: [] };
  }
  const started = git(workspace, ["merge", "--no-ff", "--no-commit", "--no-verify", parent]);
  if (started.status !== 0 && started.status !== 1) {
    throw new Error(`git merge could not start the merge of ${parent} into ${base}.`);
  }
  const names = (args: string[]) =>
    git(workspace, ["diff", "--name-only", "-z", ...args])
      .stdout.split("\0")
      .filter((path) => path !== "");
  const conflicts = [...new Set(names(["--diff-filter=U"]))];
  const merged = [...new Set([...names(["--cached", "HEAD"]), ...conflicts])];
  return {
    base,
    parent,
    conflicts: conflicts.slice(0, MAX_CONFLICTS),
    merged: merged.slice(0, MAX_MERGED),
  };
}

/** Puts the trusted checkout back at its `HEAD`, once the agent's copy holds the merge. */
export function abortMerge(workspace: string): void {
  git(workspace, ["merge", "--abort"]);
  checked(workspace, ["reset", "--hard", "--quiet", "HEAD"]);
}

/** Whether a text still holds a line of a conflict marker. */
export function hasConflictMarker(text: string): boolean {
  return /^(<{7}|>{7})( |$)|^={7}$/m.test(text);
}

/** git's blob SHA of a file's bytes. */
export function gitBlobSha(content: Buffer): string {
  return createHash("sha1").update(`blob ${content.length}\0`).update(content).digest("hex");
}

/**
 * The entries of `commit`'s tree, by path: their mode and blob, from `git ls-tree -r -z`, read in
 * the trusted checkout.
 */
export function treeEntries(
  workspace: string,
  commit: string,
): Map<string, { mode: string; sha: string }> {
  const listed = git(workspace, ["ls-tree", "-r", "-z", "--full-tree", commit]);
  if (listed.status !== 0) throw new Error(`git ls-tree failed on ${commit}.`);
  const entries = new Map<string, { mode: string; sha: string }>();
  for (const line of listed.stdout.split("\0")) {
    const match = /^(\d+) \w+ ([0-9a-f]{40})\t(.+)$/s.exec(line);
    if (match?.[1] && match[2] && match[3])
      entries.set(match[3], { mode: match[1], sha: match[2] });
  }
  return entries;
}

/**
 * What the agent job records of the merge, from the changes it collected after the seal: which
 * changed paths are the default branch's head's, and which conflicted paths still hold markers.
 */
export function mergeRecord(
  started: Omit<MergeRecord, "fromDefault" | "markers">,
  changes: readonly Change[],
  tree: string,
  entries: ReadonlyMap<string, { mode: string; sha: string }>,
): MergeRecord {
  const fromDefault: string[] = [];
  const markers: string[] = [];
  for (const change of changes) {
    const entry = entries.get(change.path);
    if (change.status === "deleted") {
      if (!entry) fromDefault.push(change.path);
      continue;
    }
    if (change.type !== "file") continue;
    const file = join(tree, change.path);
    if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) continue;
    const content = readFileSync(file);
    if (entry && entry.mode === change.mode && entry.sha === gitBlobSha(content)) {
      fromDefault.push(change.path);
    }
    if (started.conflicts.includes(change.path) && hasConflictMarker(content.toString("utf8"))) {
      markers.push(change.path);
    }
  }
  return { ...started, fromDefault, markers };
}

/** The section of the task file that says what Codeman merged, and what conflicts. */
export function mergeSection(merge: Omit<MergeRecord, "fromDefault" | "markers">): string {
  if (merge.nothing) {
    return `## The merge

There is nothing to merge: the default branch's head, ${merge.parent}, is already in the task branch.`;
  }
  const listed =
    merge.conflicts.length > 0
      ? `These paths conflict, with markers left in the text files:\n\n${merge.conflicts.map((path) => `- \`${path.replace(/[`\r\n]+/g, " ")}\``).join("\n")}`
      : "git merged every path without conflicts; check that the result builds and passes its tests.";
  return `## The merge

Codeman started the merge of the default branch's head, ${merge.parent}, into the task branch's head, ${merge.base}. Your working copy holds its result. ${listed}`;
}
