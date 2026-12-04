import {
  builtInStages,
  commits,
  type NodeInstructions,
  type StageInstructions,
} from "./instructions.ts";
import { isStage, STAGE_NAME, STAGES, type Stage } from "./stages.ts";
import { parseYaml, type YamlEntry, type YamlMap, type YamlNode } from "./yaml.ts";

/**
 * The pipeline: the repository's `codeman-task.yml`, a GitHub Actions workflow whose jobs are the
 * nodes Codeman runs, each a call to one of Codeman's node workflows, and the repository's own
 * jobs. `select` reads it from the default branch, checks what Codeman's machinery needs, and
 * carries what it learned in each task's context as a `Flow`. See docs/tasks/pipeline.md.
 */

/** What starts the pipeline at a node: that node's `entry`. */
export const TRIGGERS = ["new", "replan", "decisions", "fix", "changes"] as const;
export type Trigger = (typeof TRIGGERS)[number];

/** Where Codeman's reusable workflows are, as a `uses:` names them. */
export const CODEMAN_WORKFLOWS = "codenergy-dev/codeman/.github/workflows/";

/** Codeman's node workflows: a stage's, a check's, and team mode's, reserved for later. */
const NODE_WORKFLOWS = { "stage.yml": "stage", "team.yml": "team", "check.yml": "check" } as const;

/** What a check node checks (docs/tasks/checks-and-hooks.md). */
export const CHECKS = ["merge", "ci", "run"] as const;
export type CheckKind = (typeof CHECKS)[number];

/** A check node: a job that calls `check.yml`. It is no stage, and legs pass through it. */
export interface CheckNode {
  /** Its job's id. */
  id: string;
  check: CheckKind;
  /** The pipeline's file and the node's line. */
  at: string;
}

/** What `codeman.yml`'s pipeline job calls: a file of the repository, or of another one. */
export type PipelineCall =
  | { kind: "local"; path: string; line: number }
  | { kind: "remote"; owner: string; repo: string; path: string; ref: string; line: number };

/** The pipeline's graph, as `readPipeline` reads it from the file. */
export interface Graph {
  /** Codeman's nodes, named by their stage, in an order that respects every job's `needs`. */
  order: Stage[];
  /** Each trigger's entry node. */
  entries: Record<Trigger, Stage>;
  /** Each node's Codeman nodes after it in the graph, through any job, in `order`. */
  after: Partial<Record<Stage, Stage[]>>;
}

/**
 * The pipeline as Codeman runs it, what each task's context carries: its graph, and each node's
 * instructions, resolved by `select` (docs/tasks/stage-instructions.md).
 */
export interface Flow extends Graph {
  stages: Record<Stage, StageInstructions>;
}

export type Read<T> = { ok: true; value: T; warnings: string[] } | { ok: false; errors: string[] };

const FULL_SHA = /^[0-9a-f]{40}$/;
const WORKFLOW_FILE = /^[A-Za-z0-9._-]+\.ya?ml$/;

/**
 * The pipeline `codeman.yml` calls: the one job that calls a workflow other than Codeman's
 * `select.yml`, as `./<workflows dir><file>` or `owner/repo/<workflows dir><file>@<ref>`.
 */
export function pipelineCall(text: string, file: string, workflowsDir: string): Read<PipelineCall> {
  const parsed = parseYaml(text);
  if (!parsed.ok) return fail(`${file}, line ${parsed.line}: ${parsed.error}`);
  const jobs = mapOf(entry(parsed.value, "jobs"));
  if (!jobs) return fail(`${file}: it has no \`jobs\`.`);
  const calls = jobs.entries.flatMap((job) => {
    const uses = scalarOf(entry(mapOf(job.value), "uses"));
    if (uses === undefined) return [];
    if (uses.toLowerCase().startsWith(`${CODEMAN_WORKFLOWS}select.yml@`)) return [];
    return [{ job, uses }];
  });
  const [call, extra] = calls;
  if (!call) {
    return fail(
      `${file}, line ${jobs.line}: no job calls the pipeline, such as \`uses: ./${workflowsDir}codeman-task.yml\`.`,
    );
  }
  if (extra) {
    return fail(
      `${file}, line ${extra.job.line}: jobs \`${call.job.key}\` and \`${extra.job.key}\` both call a workflow; only the pipeline may, besides Codeman's select.yml.`,
    );
  }
  const line = call.job.line;
  const local = new RegExp(`^\\./${escapeRegExp(workflowsDir)}([^/@]+)$`).exec(call.uses);
  if (local?.[1] && WORKFLOW_FILE.test(local[1])) {
    return {
      ok: true,
      value: { kind: "local", path: `${workflowsDir}${local[1]}`, line },
      warnings: [],
    };
  }
  const remote = new RegExp(
    `^([A-Za-z0-9-]+)/([A-Za-z0-9._-]+)/${escapeRegExp(workflowsDir)}([^/@]+)@([^\\s@]+)$`,
  ).exec(call.uses);
  const [, owner, repo, name, ref] = remote ?? [];
  if (!owner || !repo || !name || !ref || !WORKFLOW_FILE.test(name)) {
    return fail(
      `${file}, line ${line}: job \`${call.job.key}\` calls \`${call.uses}\`, which is neither \`./${workflowsDir}<file>\` nor \`<owner>/<repository>/${workflowsDir}<file>@<commit>\`.`,
    );
  }
  const warnings = FULL_SHA.test(ref)
    ? []
    : [
        `${file}, line ${line}: the pipeline ${owner}/${repo}/${workflowsDir}${name} is pinned to \`${ref}\`, not to a full commit SHA: whoever can push to it can change what runs with your secrets.`,
      ];
  return {
    ok: true,
    value: { kind: "remote", owner, repo, path: `${workflowsDir}${name}`, ref, line },
    warnings,
  };
}

/** A node of the pipeline as the file has it. */
interface Node {
  id: string;
  line: number;
  stage: Stage;
  entry: Trigger[];
  instructions?: { value: string; line: number } | undefined;
  changes?: { value: string; line: number } | undefined;
  after?: { value: string; line: number } | undefined;
}

/**
 * Reads the pipeline and checks what Codeman's machinery needs (docs/tasks/pipeline.md, what
 * Codeman enforces). `commit` is the commit of Codeman that reads it, which every node must pin,
 * when it is known.
 */
export function readPipeline(
  text: string,
  file: string,
  commit: string | undefined,
): Read<Graph & { nodes: NodeInstructions[]; checks: CheckNode[] }> {
  const parsed = parseYaml(text);
  if (!parsed.ok) return fail(`${file}, line ${parsed.line}: ${parsed.error}`);
  const at = (line: number) => `${file}, line ${line}`;
  const jobsEntry = parsed.value.entries.find((one) => one.key === "jobs");
  const jobs = mapOf(jobsEntry?.value);
  if (!jobsEntry || !jobs || jobs.entries.length === 0) return fail(`${file}: it has no \`jobs\`.`);
  const errors: string[] = [];
  const ids = new Set(jobs.entries.map((job) => job.key));

  // Each job's `needs`, which must name jobs of the pipeline.
  const needs = new Map<string, string[]>();
  for (const job of jobs.entries) {
    const value = entry(mapOf(job.value), "needs");
    const named =
      value === undefined
        ? []
        : value.kind === "scalar"
          ? [value.text]
          : value.kind === "list"
            ? value.items.map((item) => (item.kind === "scalar" ? item.text : ""))
            : [""];
    for (const name of named) {
      if (!ids.has(name)) {
        errors.push(
          `${at(value?.line ?? job.line)}: \`${job.key}\` needs \`${name}\`, which is no job of the pipeline.`,
        );
      }
    }
    needs.set(
      job.key,
      named.filter((name) => ids.has(name)),
    );
  }
  const order = topological(jobs.entries, needs);
  if (!order) {
    errors.push(`${at(jobsEntry.line)}: the jobs' \`needs\` make a cycle.`);
    return { ok: false, errors };
  }

  // Codeman's nodes: their workflow, its commit, their stage and their entries.
  const nodes: Node[] = [];
  const checks: CheckNode[] = [];
  const pins = new Map<string, number>();
  for (const job of jobs.entries) {
    const map = mapOf(job.value);
    const usesNode = entry(map, "uses");
    const uses = scalarOf(usesNode);
    if (uses === undefined || !uses.toLowerCase().startsWith(CODEMAN_WORKFLOWS)) continue;
    const line = usesNode?.line ?? job.line;
    const [name = "", ref, ...rest] = uses.slice(CODEMAN_WORKFLOWS.length).split("@");
    const kind = NODE_WORKFLOWS[name as keyof typeof NODE_WORKFLOWS];
    if (!kind) {
      errors.push(
        `${at(line)}: \`${job.key}\` calls Codeman's \`${name}\`, which is no node: a node calls stage.yml.`,
      );
      continue;
    }
    if (kind === "team") {
      errors.push(
        `${at(line)}: \`${job.key}\` calls Codeman's \`${name}\`, whose ${kind} nodes are not available yet: use stage.yml nodes.`,
      );
      continue;
    }
    if (ref === undefined || rest.length > 0 || !FULL_SHA.test(ref)) {
      errors.push(
        `${at(line)}: \`${job.key}\` calls Codeman at \`${ref ?? "no ref"}\`: pin a full commit SHA of codenergy-dev/codeman's main.`,
      );
    } else if (!pins.has(ref)) {
      pins.set(ref, line);
    }
    const options = mapOf(entry(map, "with"));
    if (kind === "check") {
      const check = readCheck(job.key, options, job.line, at);
      if (typeof check === "string") errors.push(check);
      else checks.push(check);
      continue;
    }
    const stageNode = entry(options, "stage");
    const stage = scalarOf(stageNode);
    if (stage === undefined || stage === "") {
      errors.push(`${at(job.line)}: \`${job.key}\` has no \`with.stage\`.`);
      continue;
    }
    if (!STAGE_NAME.test(stage)) {
      errors.push(
        `${at(stageNode?.line ?? job.line)}: \`${job.key}\` names the stage \`${stage}\`: a stage's name is lowercase letters, digits and hyphens, such as one of Codeman's, ${STAGES.join(", ")}, or one of the repository's own.`,
      );
      continue;
    }
    const twin = nodes.find((node) => node.stage === stage);
    if (twin) {
      errors.push(
        `${at(stageNode?.line ?? job.line)}: \`${job.key}\` and \`${twin.id}\` are both the ${stage} stage; a stage is one node.`,
      );
      continue;
    }
    const entryNode = entry(options, "entry");
    const listed = (scalarOf(entryNode) ?? "").split(/\s+/).filter((word) => word !== "");
    const triggers: Trigger[] = [];
    for (const word of listed) {
      if (!(TRIGGERS as readonly string[]).includes(word)) {
        errors.push(
          `${at(entryNode?.line ?? job.line)}: \`${job.key}\`'s entry \`${word}\` is not a trigger: ${TRIGGERS.join(", ")}.`,
        );
      } else if (triggers.includes(word as Trigger)) {
        errors.push(`${at(entryNode?.line ?? job.line)}: \`${job.key}\` lists \`${word}\` twice.`);
      } else {
        triggers.push(word as Trigger);
      }
    }
    const input = (key: string) => {
      const node = entry(options, key);
      const value = scalarOf(node);
      return value === undefined || value.trim() === ""
        ? undefined
        : { value, line: node?.line ?? job.line };
    };
    // A skip would lose the trigger that starts the leg at this node.
    const when = input("when");
    if (when && triggers.length > 0) {
      errors.push(
        `${at(when.line)}: \`${job.key}\` lists an \`entry\` and has a \`when\`: a trigger's entry node always works, so put the \`when\` on a node after it.`,
      );
    }
    nodes.push({
      id: job.key,
      line: job.line,
      stage,
      entry: triggers,
      instructions: input("instructions"),
      changes: input("changes"),
      after: input("after"),
    });
  }

  // One commit of Codeman per run.
  const refs = [...pins.keys()];
  if (refs.length > 1) {
    const [, second] = refs;
    errors.push(
      `${at(pins.get(second ?? "") ?? jobsEntry.line)}: the nodes pin ${refs.length} commits of Codeman (${refs.join(", ")}); pin one, the one codeman.yml's select pins.`,
    );
  } else if (commit && refs[0] && refs[0] !== commit) {
    errors.push(
      `${at(pins.get(refs[0]) ?? jobsEntry.line)}: the nodes pin Codeman at ${refs[0]}, but select runs ${commit}; pin the same commit in codeman.yml and the pipeline.`,
    );
  }
  if (nodes.length === 0 && errors.length === 0) {
    errors.push(
      `${at(jobsEntry.line)}: no job is a stage node of Codeman's: a stage node calls ${CODEMAN_WORKFLOWS}stage.yml.`,
    );
  }
  if (errors.length > 0) return { ok: false, errors };

  // Each node's Codeman nodes after it, through any job.
  const index = new Map(order.map((id, position) => [id, position]));
  const sorted = [...nodes].sort((a, b) => (index.get(a.id) ?? 0) - (index.get(b.id) ?? 0));
  const descendants = (id: string): Set<string> => {
    const seen = new Set<string>();
    const visit = (from: string) => {
      for (const [job, required] of needs) {
        if (required.includes(from) && !seen.has(job)) {
          seen.add(job);
          visit(job);
        }
      }
    };
    visit(id);
    return seen;
  };
  const after: Partial<Record<Stage, Stage[]>> = {};
  for (const node of sorted) {
    const later = descendants(node.id);
    after[node.stage] = sorted.filter((other) => later.has(other.id)).map((other) => other.stage);
  }

  // Each trigger has one entry node.
  const entries: Partial<Record<Trigger, Stage>> = {};
  for (const trigger of TRIGGERS) {
    const holders = sorted.filter((node) => node.entry.includes(trigger));
    const [first, second] = holders;
    if (!first) {
      errors.push(
        `${at(jobsEntry.line)}: no node lists \`${trigger}\` in its \`entry\`; each trigger needs one.`,
      );
    } else if (second) {
      errors.push(
        `${at(second.line)}: \`${first.id}\` and \`${second.id}\` both list \`${trigger}\` in their \`entry\`; a trigger has one entry node.`,
      );
    } else {
      entries[trigger] = first.stage;
    }
  }

  // What the built-in stages need: plan starts a task, and review has the last word.
  const plan = sorted.find((node) => node.stage === "plan");
  const review = sorted.find((node) => node.stage === "review");
  if (!plan) errors.push(`${at(jobsEntry.line)}: no node is the plan stage, which starts a task.`);
  if (!review) {
    errors.push(`${at(jobsEntry.line)}: no node is the review stage, which has the last word.`);
  }
  for (const trigger of ["new", "replan"] as const) {
    const node = byStage(sorted, entries[trigger]);
    if (node && node.stage !== "plan") {
      errors.push(
        `${at(node.line)}: \`${node.id}\` lists \`${trigger}\` in its entry, which belongs to the plan stage: a task without a plan starts there.`,
      );
    }
  }
  for (const trigger of ["decisions", "fix", "changes"] as const) {
    const node = byStage(sorted, entries[trigger]);
    if (node && (node.stage === "plan" || node.stage === "review")) {
      errors.push(
        `${at(node.line)}: \`${node.id}\` lists \`${trigger}\` in its entry, which needs a node between the plan and review, such as route or code.`,
      );
    }
  }
  if (plan) {
    for (const node of sorted.filter((other) => (after[other.stage] ?? []).includes("plan"))) {
      errors.push(
        `${at(plan.line)}: \`${plan.id}\` comes after \`${node.id}\`: the plan stage comes first, since every other stage works from its plan.`,
      );
    }
  }
  if (review) {
    // The repository's own stages may come after review; they cannot ask it for changes.
    const later = sorted.filter((node) => descendants(review.id).has(node.id));
    for (const node of sorted) {
      if (node === review || node === plan || later.includes(node)) continue;
      if (!descendants(node.id).has(review.id)) {
        errors.push(
          `${at(node.line)}: \`${node.id}\` does not come before \`${review.id}\`: review comes after every stage but the plan, to have the last word.`,
        );
      }
    }
    for (const node of later.filter((one) => isStage(one.stage))) {
      errors.push(
        `${at(node.line)}: \`${node.id}\` comes after \`${review.id}\`: none of Codeman's stages comes after review, which has the last word.`,
      );
    }
  }
  const starts = new Set(Object.values(entries));
  for (const node of sorted) {
    const reached =
      starts.has(node.stage) ||
      sorted.some(
        (other) => starts.has(other.stage) && (after[other.stage] ?? []).includes(node.stage),
      );
    if (!reached) {
      errors.push(
        `${at(node.line)}: \`${node.id}\` is after no entry node, so it would never work: put it after one, or list a trigger in its \`entry\`.`,
      );
    }
  }
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      order: sorted.map((node) => node.stage),
      entries: entries as Record<Trigger, Stage>,
      after,
      nodes: sorted.map((node) => ({
        stage: node.stage,
        at: at(node.line),
        ...(node.instructions
          ? { instructions: { value: node.instructions.value, at: at(node.instructions.line) } }
          : {}),
        ...(node.changes
          ? { changes: { value: node.changes.value, at: at(node.changes.line) } }
          : {}),
        ...(node.after ? { after: at(node.after.line) } : {}),
      })),
      checks,
    },
    warnings: [],
  };
}

/**
 * What the nodes' contracts need of their places in the graph, once their instructions are
 * resolved (docs/tasks/stage-instructions.md): a label per stage; routed nodes between the route
 * and review; after review, only the repository's own stages, unrouted, which never wait for
 * workflows that review would have to see first.
 */
export function checkStages(
  graph: Graph,
  nodes: readonly NodeInstructions[],
  stages: Readonly<Record<Stage, StageInstructions>>,
): string[] {
  const errors: string[] = [];
  const at = (stage: Stage) => nodes.find((node) => node.stage === stage)?.at ?? stage;
  const labels = new Map<string, Stage>();
  for (const stage of graph.order) {
    const contract = stages[stage]?.contract;
    if (!contract) continue;
    const twin = labels.get(contract.label);
    if (twin) {
      errors.push(
        `${at(stage)}: the ${stage} and ${twin} stages both have the label \`${contract.label}\`; give each stage its own.`,
      );
    }
    labels.set(contract.label, stage);
    const afterReview = (graph.after.review ?? []).includes(stage);
    if (afterReview && contract.routed) {
      errors.push(
        `${at(stage)}: the ${stage} stage is routed, but comes after review: the route ends with review, so a routed node comes before it.`,
      );
    }
    const after = nodes.find((node) => node.stage === stage)?.after;
    if (after && (contract.kind !== "work" || stage === "review" || !commits(contract))) {
      errors.push(
        `${after}: the ${stage} node has \`after\` hooks, but its stage commits no change, so the fix pass they feed could change nothing: give them to a stage that commits its work.`,
      );
    }
    if (afterReview && contract.statuses.includes("awaiting-workflow")) {
      errors.push(
        `${at(stage)}: the ${stage} stage may report \`awaiting-workflow\`, but comes after review, which would have to see the workflows first: leave it out of its \`statuses\`.`,
      );
    }
  }
  return errors;
}

/** A leg: the node `from` and the nodes after it, in order. */
export function leg(flow: Flow, from: Stage): Stage[] {
  return [from, ...(flow.after[from] ?? [])];
}

/** The leg a trigger starts, at its entry node. */
export function legOf(flow: Flow, trigger: Trigger): Stage[] {
  return leg(flow, flow.entries[trigger]);
}

/**
 * The default pipeline's flow: the built-in stages in their order, `new` and `replan` on plan,
 * the others on route, with Codeman's own instructions, read when first needed. Tests use it.
 */
export const DEFAULT_FLOW: Flow = {
  order: [...STAGES],
  entries: { new: "plan", replan: "plan", decisions: "route", fix: "route", changes: "route" },
  after: Object.fromEntries(STAGES.map((stage, index) => [stage, STAGES.slice(index + 1)])),
  get stages() {
    return builtInStages();
  },
};

/** A check node's `with`, or why it is wrong. */
function readCheck(
  id: string,
  options: YamlMap | undefined,
  line: number,
  at: (line: number) => string,
): CheckNode | string {
  const checkNode = entry(options, "check");
  const check = scalarOf(checkNode);
  if (!(CHECKS as readonly string[]).includes(check ?? "")) {
    return `${at(checkNode?.line ?? line)}: \`${id}\` calls check.yml with \`check: ${check ?? ""}\`: a check is ${CHECKS.join(", ")}.`;
  }
  const run = entry(options, "run");
  const command = scalarOf(run)?.trim() ?? "";
  if (check === "run" && command === "") {
    return `${at(run?.line ?? line)}: \`${id}\` is a \`run\` check without a command: give it in \`with.run\`.`;
  }
  if (check !== "run" && run !== undefined) {
    return `${at(run.line)}: \`${id}\` is a \`${check}\` check, which runs no command: \`with.run\` belongs to \`check: run\`.`;
  }
  for (const [key, least] of [
    ["timeout-minutes", 1],
    ["wait-minutes", 0],
  ] as const) {
    const node = entry(options, key);
    const value = scalarOf(node);
    if (value === undefined || value.includes("${{")) continue;
    if (!/^\d+$/.test(value) || Number(value) < least || Number(value) > 60) {
      return `${at(node?.line ?? line)}: \`${id}\`'s \`${key}\` is ${value}: a whole number of minutes from ${least} to 60.`;
    }
  }
  const entryNode = entry(options, "entry");
  if (entryNode !== undefined) {
    return `${at(entryNode.line)}: \`${id}\` is a check, which is no entry: list triggers on a stage node.`;
  }
  return { id, check: check as CheckKind, at: at(line) };
}

function byStage(nodes: readonly Node[], stage: Stage | undefined): Node | undefined {
  return nodes.find((node) => node.stage === stage);
}

/** The jobs in an order where each comes after the jobs it needs; ties keep the file's order. */
function topological(
  jobs: readonly YamlEntry[],
  needs: ReadonlyMap<string, string[]>,
): string[] | undefined {
  const order: string[] = [];
  const left = jobs.map((job) => job.key);
  while (left.length > 0) {
    const next = left.findIndex((id) =>
      (needs.get(id) ?? []).every((need) => order.includes(need)),
    );
    if (next === -1) return undefined;
    order.push(...left.splice(next, 1));
  }
  return order;
}

function entry(map: YamlMap | undefined, key: string): YamlNode | undefined {
  return map?.entries.find((one) => one.key === key)?.value;
}

function mapOf(node: YamlNode | undefined): YamlMap | undefined {
  return node?.kind === "map" ? node : undefined;
}

function scalarOf(node: YamlNode | undefined): string | undefined {
  return node?.kind === "scalar" ? node.text : undefined;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function fail<T>(error: string): Read<T> {
  return { ok: false, errors: [error] };
}

/** Whether a node of the flow is routed: its contract says so. */
export function isRouted(flow: Pick<Flow, "stages">, stage: Stage): boolean {
  return flow.stages?.[stage]?.contract.routed ?? false;
}

/** The routed nodes a route chooses among: those after it in its leg, in order. */
export function routeChoices(flow: Pick<Flow, "stages">, leg: readonly Stage[]): Stage[] {
  return leg.slice(1).filter((stage) => isRouted(flow, stage));
}

/**
 * Whether a node's `when` holds, as GitHub gave it to the workflow: an expression's value cast to
 * a string, so `false`, `0`, `null`'s empty string and an empty input are false
 * (docs/tasks/checks-and-hooks.md). An input left out is `true`, its default.
 */
export function whenHolds(value: string): boolean {
  return !["", "false", "0", "-0", "null"].includes(value.trim().toLowerCase());
}
