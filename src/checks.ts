import type { CommitCheck } from "./platform/types.ts";

/**
 * What check nodes and hooks share (docs/tasks/checks-and-hooks.md): the checks' outcomes, git's
 * environment that keeps the repository's configuration out, and how repository output is cut
 * and quoted wherever it goes.
 */

/** How a check ended in this run; `idle` is the workflow's, when it did not work. */
export type CheckStatus = "passed" | "failed" | "waiting";

export interface CheckOutcome {
  status: CheckStatus;
  result: Record<string, unknown>;
}

/**
 * git's environment when Codeman runs it on the repository's objects: no system or global
 * configuration, so no merge driver, filter or credential helper the runner's configuration names
 * runs ([git-config](../docs/web/git/git-documentation-git-config-adoc-at-566b699.md)); the
 * repository's content cannot define one ([gitattributes](../docs/web/git/git-documentation-gitattributes-adoc-at-566b699.md)).
 */
export const SAFE_GIT_ENV: Readonly<Record<string, string>> = {
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_TERMINAL_PROMPT: "0",
};

/** git's options before the command: no hooks, whatever the checkout's own configuration says. */
export const SAFE_GIT_ARGS: readonly string[] = ["-c", "core.hooksPath=/dev/null"];

/** The most paths a merge check lists. */
export const MAX_PATHS = 100;

/**
 * The outcome of `git merge-tree --write-tree --name-only -z <head> <base>`, from its exit code
 * and output ([git-merge-tree](../docs/web/git/git-documentation-git-merge-tree-adoc-at-566b699.md)):
 * 0 is clean, 1 has conflicts, whose names follow the tree's OID, each ending with a NUL; anything
 * else is an error.
 */
export function mergeTreeOutcome(
  exitCode: number | null,
  stdout: string,
): { conflicts: boolean; paths: string[] } | undefined {
  if (exitCode === 0) return { conflicts: false, paths: [] };
  if (exitCode !== 1) return undefined;
  // The tree's OID and its NUL, then the names, then an empty field and the messages.
  const [, ...fields] = stdout.split("\0");
  const end = fields.indexOf("");
  const names = end === -1 ? fields : fields.slice(0, end);
  return { conflicts: true, paths: [...new Set(names)].slice(0, MAX_PATHS) };
}

/** The most check names a CI check's result lists in each group. */
export const MAX_CHECKS = 50;

/**
 * A CI check's outcome from the checks at the branch's head: `waiting` while any is pending,
 * `failed` when any failed, `passed` otherwise, none included.
 */
export function ciOutcome(checks: readonly CommitCheck[], head: string): CheckOutcome {
  const names = (state: CommitCheck["state"]) =>
    checks
      .filter((check) => check.state === state)
      .map((check) => check.name)
      .slice(0, MAX_CHECKS);
  const pending = names("pending");
  const failed = names("failed");
  return {
    status: pending.length > 0 ? "waiting" : failed.length > 0 ? "failed" : "passed",
    result: { head, pending, failed, passed: names("passed") },
  };
}

/** What a check run's or a commit status's state means for the CI check. */
export function checkRunState(
  status: string | null,
  conclusion: string | null,
): CommitCheck["state"] {
  if (status !== "completed") return "pending";
  return ["failure", "timed_out", "cancelled", "action_required"].includes(conclusion ?? "")
    ? "failed"
    : "passed";
}

export function commitStatusState(state: string): CommitCheck["state"] {
  return state === "pending" ? "pending" : state === "success" ? "passed" : "failed";
}

/** The last `max` characters of a command's output, which say most about a failure. */
export function tail(text: string, max: number): string {
  return text.length <= max ? text : `…${text.slice(text.length - max + 1)}`;
}

/**
 * Untrusted text as a fenced code block, whose fence is longer than any run of backticks in it,
 * so the text can neither close it nor render as Markdown.
 */
export function fenced(text: string): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((run) => run[0].length));
  const fence = "`".repeat(longest + 1);
  return `${fence}text\n${text.replace(/\n$/, "")}\n${fence}`;
}
