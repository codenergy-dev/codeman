import type { Change } from "./collect.ts";
import { type IntegrationCommit, messageProblem, readBlob } from "./integration.ts";
import { hasConflictMarker } from "./merge.ts";
import type { WorkflowConventions } from "./platform/conventions.ts";
import type { FileChange } from "./platform/types.ts";
import { checkChanges, type DropReason, type Policy, stagedPath } from "./policy.ts";
import { oneLine } from "./text.ts";

/**
 * `apply`'s replay of a team's integration branch on the task branch (docs/tasks/teams.md): each
 * commit again, merges included, with its message, and its changes as the change policy keeps
 * them, so the task branch gets every commit and squashes nothing.
 *
 * - A member's commit goes through its stage's policy: workflows are staged, and a path the
 *   policy drops keeps its earlier content.
 * - A merge's path whose content is its second parent's takes that parent's replayed content.
 *   Any other path is the merge's resolution: it goes through the merge stage's policy, holds no
 *   conflict marker, is no workflow, and is no path a member's policy dropped.
 * - Every message is one to 4,000 characters, without control characters but newlines and tabs,
 *   with a first line of at most 72.
 */

/** A commit to create, as `Platform.commitHistory` takes it. */
export interface ReplayCommit {
  /** The task branch's head, as a SHA, or an earlier commit of the list, by its index. */
  parents: (string | number)[];
  changes: FileChange[];
  message: string;
}

/** What a path holds in a replayed commit, against the task branch's head. */
type Entry = { blob: string; mode: "100644" | "100755" } | null;

interface Replayed {
  /** The paths it changes against the task branch's head; a missing one is the head's. */
  overlay: Map<string, Entry>;
  /** For each path the original commit changed, the paths its replay changed. */
  origin: Map<string, string[]>;
}

export type ReplayResult =
  | {
      ok: true;
      commits: ReplayCommit[];
      /** Every path the replay changes, for a branch that moved. */
      paths: string[];
      /** Paths a member's policy dropped, by member. */
      dropped: { stage: string; path: string; reason: DropReason }[];
    }
  | { ok: false; error: string };

export async function replayHistory(input: {
  base: string;
  commits: readonly IntegrationCommit[];
  /** The directory of the commits' blobs. */
  blobs: string;
  /** The policy of a member's stage, or of the merge stage. */
  policy: (stage: string) => Policy;
  workflows: WorkflowConventions;
  /** A path's content on the task branch's head, undefined when it has none. */
  baseContent: (path: string) => Promise<Buffer | undefined>;
}): Promise<ReplayResult> {
  const fail = (error: string): ReplayResult => ({ ok: false, error });
  const index = new Map<string, number>();
  const replayed: Replayed[] = [];
  const commits: ReplayCommit[] = [];
  const dropped: { stage: string; path: string; reason: DropReason }[] = [];
  const droppedPaths = new Set<string>();
  const sha = /^[0-9a-f]{40}$/;

  for (const [at, commit] of input.commits.entries()) {
    const name = `${commit.sha.slice(0, 12)} (${oneLine(commit.author)})`;
    const problem = messageProblem(commit.message);
    if (problem) return fail(`Commit ${name}: ${problem}`);
    if (!sha.test(commit.sha) || commit.parents.length < 1 || commit.parents.length > 2) {
      return fail(`Commit ${name} has ${commit.parents.length} parents.`);
    }
    const parents: (string | number)[] = [];
    for (const parent of commit.parents) {
      if (parent === input.base) parents.push(input.base);
      else {
        const earlier = index.get(parent);
        if (earlier === undefined)
          return fail(`Commit ${name}'s parent ${parent} is not replayed.`);
        parents.push(earlier);
      }
    }
    const of = (parent: string | number | undefined): Replayed =>
      typeof parent === "number"
        ? (replayed[parent] ?? { overlay: new Map(), origin: new Map() })
        : { overlay: new Map(), origin: new Map() };
    const first = of(parents[0]);
    const overlay = new Map(first.overlay);
    const origin = new Map(first.origin);

    for (const change of commit.changes) {
      if (change.blob !== undefined && !readBlob(input.blobs, change.blob)) {
        return fail(`Commit ${name}: the content of \`${oneLine(change.path)}\` is missing.`);
      }
    }
    if (parents.length === 1) {
      // A member's commit: its stage's policy.
      const changes: Change[] = commit.changes.map((change) =>
        change.status === "deleted"
          ? { path: change.path, status: "deleted" }
          : {
              path: change.path,
              status: change.status,
              type: "file",
              mode: change.mode ?? "100644",
              size: readBlob(input.blobs, change.blob ?? "")?.length ?? 0,
            },
      );
      const checked = checkChanges(
        { version: 1, harness: "", exitCode: 0, timedOut: false, changes },
        input.policy(commit.author),
      );
      if (!checked.ok) return fail(`Commit ${name}: ${checked.error}`);
      const blobOf = (path: string) => commit.changes.find((change) => change.path === path);
      const put = (path: string, target: string) => {
        const change = blobOf(path);
        overlay.set(
          target,
          change?.blob ? { blob: change.blob, mode: change.mode ?? "100644" } : null,
        );
        origin.set(path, [target]);
      };
      for (const change of checked.value.accepted) put(change.path, change.path);
      for (const change of checked.value.staged) {
        put(change.path, stagedPath(change.path, input.workflows));
      }
      for (const { path, reason } of checked.value.dropped) {
        dropped.push({ stage: commit.author, path, reason });
        droppedPaths.add(path);
        origin.set(path, []);
      }
    } else {
      // A merge: the second parent's paths as it was replayed, and the resolution's own.
      const second = of(parents[1]);
      const resolved: Change[] = [];
      for (const change of commit.changes) {
        if (change.theirs) {
          const targets = second.origin.get(change.path);
          for (const target of targets ?? []) {
            const entry = second.overlay.get(target);
            if (entry === undefined) overlay.delete(target);
            else overlay.set(target, entry);
          }
          if (!targets?.includes(change.path)) {
            // Dropped there, or never changed there: the path is as on the task branch's head.
            const entry = second.overlay.get(change.path);
            if (entry === undefined) overlay.delete(change.path);
            else overlay.set(change.path, entry);
          }
          origin.set(change.path, targets ?? [change.path]);
          continue;
        }
        const path = oneLine(change.path);
        if (change.path.startsWith(input.workflows.dir)) {
          return fail(
            `Merge ${name} resolves \`${path}\`, under ${input.workflows.dir}: committing it needs a permission Codeman's apply job does not hold.`,
          );
        }
        if (droppedPaths.has(change.path)) {
          return fail(`Merge ${name} changes \`${path}\`, which a member's stage may not change.`);
        }
        const content = change.blob ? readBlob(input.blobs, change.blob) : undefined;
        if (content && hasConflictMarker(content.toString("utf8"))) {
          return fail(`Merge ${name} leaves a conflict marker in \`${path}\`.`);
        }
        resolved.push(
          change.status === "deleted"
            ? { path: change.path, status: "deleted" }
            : {
                path: change.path,
                status: change.status,
                type: "file",
                mode: change.mode ?? "100644",
                size: content?.length ?? 0,
              },
        );
        overlay.set(
          change.path,
          change.blob ? { blob: change.blob, mode: change.mode ?? "100644" } : null,
        );
        origin.set(change.path, [change.path]);
      }
      if (resolved.length > 0) {
        const checked = checkChanges(
          { version: 1, harness: "", exitCode: 0, timedOut: false, changes: resolved },
          input.policy("merge"),
        );
        if (!checked.ok) return fail(`Merge ${name}: ${checked.error}`);
        const refused = [...checked.value.dropped, ...checked.value.staged];
        if (refused.length > 0) {
          const paths = refused.map((change) => `\`${oneLine(change.path)}\``).join(", ");
          return fail(`Merge ${name} resolves ${paths}, which the merge stage may not change.`);
        }
      }
    }

    // The commit's changes against its first parent's replay.
    const changes: FileChange[] = [];
    for (const path of new Set([...first.overlay.keys(), ...overlay.keys()])) {
      const before = first.overlay.get(path);
      const after = overlay.get(path);
      if (same(before, after)) continue;
      if (after === undefined) {
        const content = await input.baseContent(path);
        changes.push(content === undefined ? { path, content: null } : { path, content });
      } else if (after === null) changes.push({ path, content: null });
      else {
        const content = readBlob(input.blobs, after.blob);
        if (!content) return fail(`The content of \`${oneLine(path)}\` is missing.`);
        changes.push({ path, content, mode: after.mode });
      }
    }
    index.set(commit.sha, at);
    replayed.push({ overlay, origin });
    commits.push({ parents, changes, message: commit.message });
  }
  const paths = [...new Set(commits.flatMap((one) => one.changes.map((change) => change.path)))];
  return { ok: true, commits, paths: paths.sort(), dropped };
}

function same(a: Entry | undefined, b: Entry | undefined): boolean {
  if (a === undefined || b === undefined || a === null || b === null) return a === b;
  return a.blob === b.blob && a.mode === b.mode;
}
