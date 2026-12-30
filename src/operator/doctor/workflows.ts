import { CODEMAN_REPOSITORY, COMMIT_PLACEHOLDER } from "../../action.ts";
import { CODEMAN_WORKFLOWS, pipelineCall, readPipeline } from "../../pipeline.ts";
import { parseYaml, type YamlMap, type YamlNode } from "../../yaml.ts";
import { type Finding, finding } from "./findings.ts";
import type { Reading } from "./reasons.ts";

/** The two workflow files of a repository, compared with what Codeman's own workflows need. */

export const WORKFLOWS = ".github/workflows/";
export const CODEMAN_FILE = `${WORKFLOWS}codeman.yml`;
export const PIPELINE_FILE = `${WORKFLOWS}codeman-task.yml`;
const FULL_SHA = /^[0-9a-f]{40}$/;
/** A call to Codeman, whose ref gives way to a commit so that the rest of the file is checked. */
const CALL = /(uses:\s*["']?codenergy-dev\/codeman\/\.github\/workflows\/[^@\s]+@)[^\s"'#]+/gi;

/** In the older templates: the variable that has the commit, or the step that has it. */
const VARIABLE = /^\$\{\{\s*vars\.([A-Za-z_][A-Za-z0-9_]*)\s*\}\}$/;

/** The pipeline's file: its text, or only its name when it is missing or cannot be read. */
export interface Pipeline {
  readonly file: string;
  readonly text?: string;
  /** It is in another repository, which the operator does not read. */
  readonly elsewhere?: true;
  readonly missing?: true;
}

/** A job that calls a workflow of Codeman. */
interface Call {
  readonly file: string;
  readonly line: number;
  readonly workflow: string;
  readonly ref: string;
  /** Whether the job may ask for GitHub's OIDC token; undefined when its file does not say. */
  readonly token: boolean | undefined;
  readonly version: string | undefined;
}

export interface WorkflowFacts {
  readonly findings: readonly Finding[];
  /** The commit that both files pin, when it is one. */
  readonly commit?: string;
  /** What `codeman.yml` says that its template's version is. */
  readonly version?: number;
  /**
   * The workflows whose jobs reach the backend, such as `stage.yml` of Codeman. With `isOlder`,
   * they are the repository's own.
   */
  readonly workflows: readonly string[];
  /** Whether they are templates from before Codeman's own workflows, which check Codeman out. */
  readonly isOlder?: true;
}

/** Gives the value of a variable, or why it cannot be said that there is none. */
export type Variable = (name: string) => Reading<string | undefined>;

/** Where the pipeline is, as `codeman.yml` calls it. */
export function pipelineOf(codeman: string): Pipeline {
  const call = pipelineCall(codeman, CODEMAN_FILE, WORKFLOWS);
  if (!call.ok) return { file: PIPELINE_FILE };
  if (call.value.kind === "remote") return { file: call.value.path, elsewhere: true };
  return { file: call.value.path };
}

export function readWorkflows(
  codeman: string,
  pipeline: Pipeline,
  variable: Variable,
): WorkflowFacts {
  const findings: Finding[] = [];
  const add = (...args: Parameters<typeof finding>) => void findings.push(finding(...args));
  const own = callsIn(codeman, CODEMAN_FILE);
  const nodes = pipeline.text === undefined ? { calls: [] } : callsIn(pipeline.text, pipeline.file);

  const selects = own.calls.filter(({ workflow }) => workflow === "select.yml");
  const [select] = selects;
  const older = stepsIn(codeman, CODEMAN_FILE);
  if (!select && older.length > 0) return olderWorkflows(older, pipeline, variable);
  if (own.wrong !== undefined) add("workflow.select", "malformed", at(CODEMAN_FILE, own.wrong));
  else add("workflow.select", select ? "calls-codeman" : "not-codeman");

  const calls = [...selects, ...nodes.calls];
  const placeholder = calls.find(({ ref }) => ref === COMMIT_PLACEHOLDER);
  const loose = (some: readonly Call[]) => some.find(({ ref }) => !FULL_SHA.test(ref));
  const node = loose(nodes.calls);
  const tag = loose(selects);
  if (placeholder) add("workflow.pin", "placeholder", at(placeholder.file, placeholder.line));
  else if (node)
    add("workflow.pin", "pipeline-ref", { ...at(node.file, node.line), ref: node.ref });
  else if (tag) add("workflow.pin", "ref", { ...at(tag.file, tag.line), ref: tag.ref });
  else add("workflow.pin", select ? "commit" : "files-wrong");

  const refs = new Set(calls.map(({ ref }) => ref));
  if (refs.size > 1) add("workflow.same-commit", "different");
  else if (pipeline.elsewhere) add("workflow.same-commit", "elsewhere");
  else add("workflow.same-commit", select && nodes.calls.length > 0 ? "same" : "files-wrong");

  // A file that says nothing keeps what its caller gives, and the first of them gives nothing.
  const given = pipelineToken(codeman);
  const silent = calls.find(({ file, token }) => !(token ?? (file !== CODEMAN_FILE && given)));
  if (silent) add("workflow.token", "not-asked", at(silent.file, silent.line));
  else add("workflow.token", select ? "asked" : "files-wrong");

  findings.push(pipelineFinding(codeman, pipeline));

  const commit = select && FULL_SHA.test(select.ref) ? { commit: select.ref } : {};
  const version = select?.version !== undefined && /^\d{1,5}$/.test(select.version);
  return {
    findings,
    ...commit,
    ...(version ? { version: Number(select.version) } : {}),
    workflows: [...new Set(["select.yml", ...nodes.calls.map(({ workflow }) => workflow)])],
  };
}

/** The template's version that `codeman.yml` has at a commit of Codeman. */
export function templateVersion(template: string): number | undefined {
  const select = callsIn(template, CODEMAN_FILE).calls.find(({ workflow }) => {
    return workflow === "select.yml";
  });
  return versionOf(select ? [select] : stepsIn(template, CODEMAN_FILE));
}

function versionOf(some: readonly { readonly version: string | undefined }[]): number | undefined {
  const version = some.find((one) => one.version !== undefined)?.version;
  return /^\d{1,5}$/.test(version ?? "") ? Number(version) : undefined;
}

/**
 * Files from before Codeman's own workflows, which are right for the commit that they pin. Only
 * the pin is checked: the rest has the rules of that commit. See
 * docs/installation/upgrading.md#find-your-version.
 */
function olderWorkflows(
  own: readonly Step[],
  pipeline: Pipeline,
  variable: Variable,
): WorkflowFacts {
  const steps = [...own, ...(pipeline.text ? stepsIn(pipeline.text, pipeline.file) : [])];
  const refs = new Set<string>();
  let pin: Finding | undefined;
  for (const { ref, file, line } of steps) {
    if (ref === undefined) continue;
    const name = VARIABLE.exec(ref)?.[1];
    if (name === undefined) {
      refs.add(ref);
      if (!FULL_SHA.test(ref)) pin ??= finding("workflow.pin", "ref", { ...at(file, line), ref });
      continue;
    }
    const read = variable(name);
    const names = [name];
    if ("reason" in read) pin ??= finding("workflow.pin", read.reason);
    else if (read.value === undefined) pin ??= finding("workflow.pin", "no-variable", { names });
    else if (!FULL_SHA.test(read.value)) {
      pin ??= finding("workflow.pin", "variable-ref", { names });
    } else refs.add(read.value);
  }
  const [commit] = refs;
  const isOne = !pin && refs.size === 1;
  const same = isOne ? "same" : refs.size > 1 ? "different" : "no-commit";
  const version = versionOf(own);
  return {
    findings: [
      finding("workflow.select", "older-files"),
      pin ?? finding("workflow.pin", "commit"),
      finding("workflow.same-commit", same),
      finding("workflow.token", "older-files"),
      finding("workflow.pipeline", "older-files"),
    ],
    ...(isOne && commit ? { commit } : {}),
    ...(version === undefined ? {} : { version }),
    workflows: [CODEMAN_FILE, pipeline.file],
    isOlder: true,
  };
}

/** By the rules that `select` applies, except the pins, which have a check of their own. */
function pipelineFinding(codeman: string, pipeline: Pipeline): Finding {
  const call = pipelineCall(codeman, CODEMAN_FILE, WORKFLOWS);
  if (!call.ok)
    return finding("workflow.pipeline", "not-called", at(CODEMAN_FILE, lineOf(call.errors)));
  if (pipeline.elsewhere) return finding("workflow.pipeline", "elsewhere");
  if (pipeline.text === undefined) return finding("workflow.pipeline", "files-wrong");
  const text = pipeline.text.replace(CALL, `$1${"0".repeat(40)}`);
  const read = readPipeline(text, pipeline.file, undefined);
  if (read.ok) return finding("workflow.pipeline", "valid");
  // The errors quote the file, so only the place of the first leaves the broker.
  return finding("workflow.pipeline", "invalid", at(pipeline.file, lineOf(read.errors)));
}

function lineOf([first = ""]: readonly string[]): number {
  return Number(/, line (\d+)/.exec(first)?.[1] ?? 1);
}

const at = (file: string, line: number) => ({ file, line });

/** The jobs of a file that call Codeman's workflows, or the line where it cannot be read. */
function callsIn(text: string, file: string): { calls: Call[]; wrong?: number } {
  const parsed = parseYaml(text);
  if (!parsed.ok) return { calls: [], wrong: parsed.line };
  const fromTop = mayAskToken(field(parsed.value, "permissions"));
  const jobs = mapOf(field(parsed.value, "jobs"));
  if (!jobs) return { calls: [], wrong: 1 };
  const calls = jobs.entries.flatMap(({ value, line }): Call[] => {
    const job = mapOf(value);
    const [, workflow, ref] = /^([^@]*)@(.*)$/.exec(textOf(field(job, "uses")) ?? "") ?? [];
    if (!workflow?.toLowerCase().startsWith(CODEMAN_WORKFLOWS)) return [];
    const version = textOf(field(mapOf(field(job, "with")), "template-version"));
    return [
      {
        file,
        line,
        workflow: workflow.slice(CODEMAN_WORKFLOWS.length).toLowerCase(),
        ref: ref ?? "",
        token: mayAskToken(field(job, "permissions")) ?? fromTop,
        version,
      },
    ];
  });
  return { calls };
}

/** A step of an older file that checks Codeman out, or that runs it. */
interface Step {
  readonly file: string;
  readonly line: number;
  /** The commit that it takes, or the expression that gives it. */
  readonly ref: string | undefined;
  readonly version: string | undefined;
}

function stepsIn(text: string, file: string): Step[] {
  const parsed = parseYaml(text);
  if (!parsed.ok) return [];
  const steps = (mapOf(field(parsed.value, "jobs"))?.entries ?? []).flatMap(({ value }) => {
    const list = field(mapOf(value), "steps");
    return list?.kind === "list" ? list.items : [];
  });
  const found = steps.flatMap((node): Step[] => {
    const step = mapOf(node);
    const uses = textOf(field(step, "uses")) ?? "";
    const given = mapOf(field(step, "with"));
    const version = textOf(field(given, "template-version"));
    const [, action, ref] = /^([^@]*)@(.*)$/.exec(uses) ?? [];
    const isCodeman = (name: string | undefined) => name?.toLowerCase() === CODEMAN_REPOSITORY;
    const about = { file, line: node.line, version };
    if (isCodeman(action)) return [{ ...about, ref }];
    if (isCodeman(textOf(field(given, "repository")))) {
      return [{ ...about, ref: textOf(field(given, "ref")) ?? "" }];
    }
    return version === undefined ? [] : [{ ...about, ref: undefined }];
  });
  // A step with a version alone may be of anything.
  return found.some(({ ref }) => ref !== undefined) ? found : [];
}

/** Whether `codeman.yml` lets the pipeline ask for the token. */
function pipelineToken(codeman: string): boolean {
  const parsed = parseYaml(codeman);
  if (!parsed.ok) return false;
  const jobs = mapOf(field(parsed.value, "jobs"))?.entries ?? [];
  const job = jobs
    .map(({ value }) => mapOf(value))
    .find((one) => {
      const uses = textOf(field(one, "uses"));
      return uses !== undefined && !uses.toLowerCase().startsWith(CODEMAN_WORKFLOWS);
    });
  const permissions = field(job, "permissions") ?? field(parsed.value, "permissions");
  return mayAskToken(permissions) ?? false;
}

function mayAskToken(permissions: YamlNode | undefined): boolean | undefined {
  if (!permissions) return undefined;
  if (permissions.kind === "scalar") return permissions.text === "write-all";
  return textOf(field(mapOf(permissions), "id-token")) === "write";
}

function field(map: YamlMap | undefined, key: string): YamlNode | undefined {
  return map?.entries.find((entry) => entry.key === key)?.value;
}

function mapOf(node: YamlNode | undefined): YamlMap | undefined {
  return node?.kind === "map" ? node : undefined;
}

function textOf(node: YamlNode | undefined): string | undefined {
  return node?.kind === "scalar" ? node.text : undefined;
}
