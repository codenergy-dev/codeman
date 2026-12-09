import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Change } from "./collect.ts";
import type { ChangeScope } from "./instructions.ts";
import type { Parsed } from "./output.ts";
import type { WorkflowConventions } from "./platform/conventions.ts";
import { stageChanges } from "./preview.ts";
import { isManifest } from "./validate.ts";
import { isWebPath } from "./webdocs.ts";

export const IGNORE_FILE = ".codemanignore";
/** Where apply puts the agent's workflow files until a maintainer accepts them. */
export const STAGED_WORKFLOWS_DIR = ".codeman/workflows/";

/** `.github/workflows/deploy.yml` → `.codeman/workflows/deploy.yml`, on GitHub. */
export function stagedPath(path: string, workflows: WorkflowConventions): string {
  return STAGED_WORKFLOWS_DIR + path.slice(workflows.dir.length);
}

/** `.codeman/workflows/deploy.yml` → `.github/workflows/deploy.yml`, on GitHub. */
export function workflowPath(staged: string, workflows: WorkflowConventions): string {
  return workflows.dir + staged.slice(STAGED_WORKFLOWS_DIR.length);
}

const IGNORE_HEADER = `# Paths that Codeman's agent may not change, in .gitignore syntax. \`!\` re-allows a path.
# Codeman always protects .codemanignore and .codeman/, whatever this file says.
# Codeman warns in each run's summary about the paths below that this file no longer protects.
`;

const IGNORE_RULES = `# Configuration of the agent harness.
opencode.json
opencode.jsonc
/.opencode/**

# Instructions for agents. Later runs would follow a changed version before anyone reviewed it.
AGENTS.md
CLAUDE.md
/.claude/**
/.agents/**
`;

/**
 * Proposed to repositories that have no `.codemanignore`, and used until they add one: the
 * platform's CI configuration, then the harness's and the agents' rules.
 */
export function defaultIgnore(workflows: WorkflowConventions): string {
  return `${IGNORE_HEADER}\n${workflows.protect}\n${IGNORE_RULES}`;
}

/** One path under each rule of IGNORE_RULES, to tell whether a repository still protects it. */
const PROBES = [
  "opencode.json",
  "opencode.jsonc",
  ".opencode/agent/build.md",
  "AGENTS.md",
  "CLAUDE.md",
  ".claude/settings.json",
  ".agents/skills/skill/SKILL.md",
];

/** Why apply drops a change. Rendered in the task's language. */
export type DropReason =
  | { kind: "invalid-path" }
  | { kind: "codeman-settings" }
  /** The repository's setup action, which the agent job runs outside the sandbox. */
  | { kind: "setup-action" }
  | { kind: "protected" }
  | { kind: "not-a-file" }
  | { kind: "too-large"; max: number }
  | { kind: "workflow-deletion" }
  /** The web stage changes only `docs/web/`. */
  | { kind: "web-stage-only" }
  /** Only the web stage changes `docs/web/`. */
  | { kind: "web-docs" }
  /** The stage's instructions, or its node, allow only some paths. */
  | { kind: "stage-only"; stage: string }
  /** The stage's changes are discarded, as its instructions say. */
  | { kind: "stage-changes-nothing"; stage: string }
  /** A page or tool in `docs/web/` whose front matter or name is invalid. */
  | { kind: "invalid-web-page"; problem: string };

/** Why a change is never applied, whatever `.codemanignore` says; undefined if it may be. */
function hardRule(path: string): DropReason | undefined {
  const segments = path.split("/");
  if (path.startsWith("/") || segments.some((part) => ["", ".", "..", ".git"].includes(part))) {
    return { kind: "invalid-path" };
  }
  if (path === IGNORE_FILE || segments[0] === ".codeman") return { kind: "codeman-settings" };
  return undefined;
}

/**
 * The repository's setup action (a node's `setup` input, in `stage.yml`), checked: a path of the repository,
 * without a trailing slash; undefined when there is none. The agent job runs it outside the
 * sandbox, so a value that could reach outside the repository is refused.
 */
export function setupActionPath(value: string): string | undefined {
  const path = value.trim().replace(/\/+$/, "");
  if (path === "") return undefined;
  const segments = path.split("/");
  if (
    !/^[A-Za-z0-9._/-]+$/.test(path) ||
    segments.some((part) => ["", ".", "..", ".git"].includes(part)) ||
    segments[0] === ".codeman"
  ) {
    throw new Error(
      `The setup action's path "${path}" must be a folder of the repository, such as .github/actions/codeman-setup: letters, digits, ".", "_", "-" and "/", outside .codeman/.`,
    );
  }
  return path;
}

/** The setup action is the maintainers' alone: the agent never changes it, nor its folder. */
function setupRule(path: string, setup: string | undefined): DropReason | undefined {
  if (setup && (path === setup || path.startsWith(`${setup}/`))) return { kind: "setup-action" };
  return undefined;
}

/** Who may change third-party documentation: the web stage, and only it. */
function webRule(path: string, policy: Policy): DropReason | undefined {
  if (policy.webDocs === "only" && path !== policy.planPath && !isWebPath(path)) {
    return { kind: "web-stage-only" };
  }
  if (policy.webDocs === "never" && isWebPath(path)) return { kind: "web-docs" };
  return undefined;
}

/**
 * Which paths `.codemanignore` matches, with git's own `.gitignore` rules. Runs in an empty
 * repository with no global or system configuration, so only the given rules apply.
 */
export function ignoredPaths(rules: string, paths: readonly string[]): Set<string> {
  if (paths.length === 0) return new Set();
  const dir = mkdtempSync(join(tmpdir(), "codeman-ignore-"));
  try {
    const env = {
      PATH: process.env.PATH ?? "",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
    };
    const init = spawnSync("git", ["init", "-q", dir], { env, encoding: "utf8" });
    if (init.status !== 0) throw new Error(`git init failed: ${init.stderr.trim()}`);
    writeFileSync(join(dir, ".git", "info", "exclude"), rules);
    const result = spawnSync(
      "git",
      [
        "-c",
        "core.excludesFile=/dev/null",
        // `git init` turns this on for case-insensitive file systems, such as macOS's.
        "-c",
        "core.ignoreCase=false",
        "check-ignore",
        "--no-index",
        "--stdin",
        "-z",
        "-v",
        "-n",
      ],
      {
        cwd: dir,
        env,
        encoding: "utf8",
        input: `${paths.join("\0")}\0`,
        maxBuffer: 64 * 1024 * 1024,
      },
    );
    // 0: some paths match, 1: none do.
    if (result.status !== 0 && result.status !== 1) {
      throw new Error(`git check-ignore failed: ${result.stderr.trim()}`);
    }
    // Each path yields four fields: source, line, pattern and path. A `!` pattern re-allows.
    const fields = result.stdout.split("\0");
    const ignored = new Set<string>();
    for (let index = 0; index + 3 < fields.length; index += 4) {
      const pattern = fields[index + 2] ?? "";
      if (pattern !== "" && !pattern.startsWith("!")) ignored.add(fields[index + 3] ?? "");
    }
    return ignored;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Paths that `defaultIgnore` protects and the repository's own rules no longer do. */
export function unprotected(rules: string, workflows: WorkflowConventions): string[] {
  const probes = [...workflows.probes, ...PROBES];
  const ignored = ignoredPaths(rules, probes);
  return probes.filter((probe) => !ignored.has(probe));
}

export interface Policy {
  /** The repository's `.codemanignore`; null uses `defaultIgnore`. */
  ignore: string | null;
  workflows: WorkflowConventions;
  maxFiles: number;
  maxFileBytes: number;
  /** The task's plan, which the agent keeps current whatever the rules say. */
  planPath: string;
  /**
   * Third-party documentation: `only` for the web stage, which changes nothing else but the
   * plan; `never` for the other stages, which read it as data.
   */
  webDocs?: "only" | "never" | undefined;
  /** The repository's setup action, whose folder no change reaches, whatever the rules say. */
  setupAction?: string | undefined;
  /**
   * What the stage's contract lets it change, besides the plan: every layer's `.gitignore`
   * patterns must match a path (docs/runs/changes.md). Undefined allows what the rules allow.
   */
  only?: { stage: string; layers: string[][] } | undefined;
  /** The stage's changes are all discarded, as its contract says. */
  nothing?: { stage: string } | undefined;
  /** The most bytes the kept files may hold together, the plan aside: the contract's `max-bytes`. */
  maxBytes?: { stage: string; bytes: number } | undefined;
}

/**
 * apply's rules for the changes of a stage's run: its contract's `changes`, narrowed to the task's
 * folder for the preview stage, its `max-bytes`, and its `max-file-bytes`, which replaces the
 * setting.
 */
export function stagePolicy(
  task: {
    ignore: string | null;
    planPath: string;
    settings: { "max-files": number; "max-file-bytes": number };
    setupAction?: string | undefined;
  },
  stage: string,
  workflows: WorkflowConventions,
  scope: ChangeScope = { kind: "all" },
  maxBytes?: number | undefined,
  maxFileBytes?: number | undefined,
): Policy {
  const changes = stageChanges(stage, scope, task.planPath);
  return {
    ignore: task.ignore,
    workflows,
    maxFiles: task.settings["max-files"],
    maxFileBytes: maxFileBytes ?? task.settings["max-file-bytes"],
    planPath: task.planPath,
    webDocs: stage === "web" ? "only" : "never",
    setupAction: task.setupAction,
    ...(changes.kind === "only" ? { only: { stage, layers: changes.layers } } : {}),
    ...(changes.kind === "none" ? { nothing: { stage } } : {}),
    ...(maxBytes !== undefined ? { maxBytes: { stage, bytes: maxBytes } } : {}),
  };
}

/**
 * The changed paths the stage's contract does not allow: those some layer of its patterns does
 * not match. The plan is always allowed, for its progress notes.
 */
function outsideStage(policy: Policy, changes: readonly Change[]): Set<string> {
  const outside = new Set<string>();
  if (!policy.only) return outside;
  const paths = changes
    .map((change) => change.path)
    .filter((path) => path !== policy.planPath && hardRule(path) === undefined);
  for (const layer of policy.only.layers) {
    const allowed = ignoredPaths(`${layer.join("\n")}\n`, paths);
    for (const path of paths) if (!allowed.has(path)) outside.add(path);
  }
  return outside;
}

export interface CheckedChanges {
  accepted: Change[];
  /**
   * Workflow files, committed to STAGED_WORKFLOWS_DIR instead: a workflow on the branch would
   * run, with the repository's secrets, before anyone read it.
   */
  staged: Change[];
  dropped: { path: string; reason: DropReason }[];
}

/**
 * Splits the agent's changes into those apply commits and those it drops, with the reason.
 * Fails when the accepted changes exceed the file limit: part of a change set is not safe to
 * commit.
 */
export function checkChanges(manifest: unknown, policy: Policy): Parsed<CheckedChanges> {
  if (!isManifest(manifest)) return { ok: false, error: "The agent's manifest is malformed." };
  const dropped: CheckedChanges["dropped"] = [];
  const candidates: Change[] = [];
  const outside = outsideStage(policy, manifest.changes);
  for (const change of manifest.changes) {
    const reason =
      hardRule(change.path) ??
      setupRule(change.path, policy.setupAction) ??
      webRule(change.path, policy) ??
      (policy.nothing
        ? { kind: "stage-changes-nothing" as const, stage: policy.nothing.stage }
        : undefined) ??
      (outside.has(change.path) && policy.only
        ? { kind: "stage-only" as const, stage: policy.only.stage }
        : undefined);
    if (reason) dropped.push({ path: change.path, reason });
    else candidates.push(change);
  }

  const ignored = ignoredPaths(
    policy.ignore ?? defaultIgnore(policy.workflows),
    candidates.filter((change) => change.path !== policy.planPath).map((change) => change.path),
  );
  const accepted: Change[] = [];
  const staged: Change[] = [];
  for (const change of candidates) {
    const workflow = change.path.startsWith(policy.workflows.dir);
    const reason: DropReason | undefined = ignored.has(change.path)
      ? { kind: "protected" }
      : change.status !== "deleted" && change.type !== "file"
        ? { kind: "not-a-file" }
        : (change.size ?? 0) > policy.maxFileBytes
          ? { kind: "too-large", max: policy.maxFileBytes }
          : workflow && change.status === "deleted"
            ? { kind: "workflow-deletion" }
            : undefined;
    if (reason) dropped.push({ path: change.path, reason });
    else if (workflow) staged.push(change);
    else accepted.push(change);
  }

  const count = accepted.length + staged.length;
  if (count > policy.maxFiles) {
    return {
      ok: false,
      error: `The agent changed ${count} files; the limit is ${policy.maxFiles} per run (\`max-files\`).`,
    };
  }
  if (policy.maxBytes) {
    const bytes = [...accepted, ...staged]
      .filter((change) => change.status !== "deleted" && change.path !== policy.planPath)
      .reduce((sum, change) => sum + (change.size ?? 0), 0);
    if (bytes > policy.maxBytes.bytes) {
      return {
        ok: false,
        error: `The agent's files hold ${bytes} bytes together; the ${policy.maxBytes.stage} stage commits at most ${policy.maxBytes.bytes} per run (\`max-bytes\`). Make them smaller, or remove some.`,
      };
    }
  }
  return { ok: true, value: { accepted, staged, dropped } };
}

/**
 * The paths of `paths` a stage's run may commit, whatever their sizes and count: those its
 * contract's `changes` allow, which no rule of the policy drops.
 */
export function allowedPaths(policy: Policy, paths: readonly string[]): Set<string> {
  const checked = checkChanges(
    {
      version: 1,
      harness: "",
      exitCode: 0,
      timedOut: false,
      changes: paths.map((path) => ({ path, status: "added", type: "file", size: 0 })),
    },
    { ...policy, maxFiles: Number.POSITIVE_INFINITY, maxBytes: undefined },
  );
  return new Set(checked.ok ? checked.value.accepted.map((change) => change.path) : []);
}
