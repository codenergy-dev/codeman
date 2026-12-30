import {
  diagnose,
  type OrganizationReport,
  type Received,
  type Report,
  type Scope,
  type Untrusted,
} from "../doctor/diagnosis.ts";
import { aboutOf, NOTE, type Status, sentenceOf } from "../doctor/findings.ts";
import { shownText } from "../sentences.ts";
import { TITLES } from "../service-names.ts";
import type { Command, Invocation } from "./command.ts";
import { indented, type Style, sections } from "./output.ts";
import { EXIT, Problem } from "./problem.ts";
import { copied } from "./services.ts";

/** `codeman doctor`: the report of `../doctor/diagnosis.ts`, as text or as JSON. */

const LABELS: Readonly<Record<Status, string>> = {
  problem: "Problem",
  warning: "Warning",
  "cannot-tell": "Cannot tell",
  good: "Good",
};
const NAME = /^[A-Za-z0-9._-]{1,100}$/;
/** How many names a line shows before it says how many more there are. */
const MOST_NAMES = 8;

/** The same finding in one or more repositories. */
interface Group {
  readonly finding: Received;
  readonly where: readonly string[];
}

export const DOCTOR: Command = {
  name: "doctor",
  summary: "Check how Codeman is set up, and say how to fix what is wrong",
  usage: [
    ["codeman doctor", "Every organization that the operator's App reaches"],
    ["codeman doctor --organization <name>", "One organization"],
    ["codeman doctor --repository <organization>/<name>", "One repository"],
  ],
  options: { organization: { type: "string" }, repository: { type: "string" } },
  remarks: [
    "It only reads, and needs an unlocked vault. A service that is not connected leaves its checks without an answer.",
    "It ends with the code 4 when it finds a problem, and 0 otherwise.",
  ],
  run: async ({ session, options, progress }) => {
    const scope = scopeOf(options);
    await session.open();
    const report = await diagnose(
      {
        read: (operation, args) => session.result(operation, args),
        pause: session.system.pause,
        now: () => performance.now(),
        progress: (organization, at, of) =>
          progress(`Reading ${shownText(organization)}: repository ${at} of ${of}`),
      },
      scope,
    );
    return {
      result: { ...explained(report), note: NOTE },
      text: textOf(report, session.style),
      exit: report.counts.problem > 0 ? EXIT.problems : EXIT.done,
    };
  },
};

/** What the options ask for. A wrong one is not repeated, since it may be a key. */
function scopeOf({ organization, repository }: Invocation["options"]): Scope {
  if (organization === undefined && repository === undefined) return {};
  const wrong = (option: string, form: string) =>
    new Problem("usage", `What was given with --${option} is not one. It has the form ${form}.`);
  if (organization !== undefined && repository !== undefined) {
    throw new Problem("usage", "Give --organization or --repository, and not both.");
  }
  if (repository === undefined) {
    if (!NAME.test(String(organization))) throw wrong("organization", "acme");
    return { organization: String(organization) };
  }
  const [owner = "", name = "", ...more] = String(repository).split("/");
  if (!NAME.test(owner) || !NAME.test(name) || more.length > 0)
    throw wrong("repository", "acme/app");
  return { organization: owner, repository: name };
}

/** The report with the sentences of each finding, for a program that has no catalogue. */
function explained(report: Report) {
  const all = (findings: readonly Received[]) =>
    findings.map((finding) => {
      const { title, ...about } = aboutOf(finding);
      const more = finding.status === "good" ? {} : about;
      // The names between braces stay, so that no text of a service is outside its mark.
      return { ...finding, title, text: sentenceOf(finding), ...more };
    });
  return {
    ...report,
    findings: all(report.findings),
    organizations: report.organizations.map((one) => ({
      ...one,
      findings: all(one.findings),
      repositories: one.repositories.map((repository) => ({
        ...repository,
        findings: all(repository.findings),
      })),
    })),
  };
}

function textOf(report: Report, style: Style): string {
  const shared = report.findings.map((finding) => ({ finding, where: [] }));
  return sections(
    ...report.organizations.map((one) => organizationText(one, style)),
    groupsText("Services, backend and pools", shared, style),
    totalText(report),
    `${indented(NOTE.text, 0)}\n${indented(`See: ${NOTE.docs}`, 0)}`,
  );
}

function organizationText(report: OrganizationReport, style: Style): string {
  const { organization, findings, repositories } = report;
  const found = repositories.flatMap(({ repository, findings: some }) =>
    some.map((finding) => ({ finding, name: shownText(repository.untrusted) })),
  );
  const groups = Map.groupBy(found, ({ finding }) => JSON.stringify(finding));
  const inRepositories = [...groups.values()].map((some) => ({
    finding: (some[0] as { finding: Received }).finding,
    where: some.map(({ name }) => name),
  }));
  const without = repositories.filter(({ codeman }) => codeman === false);
  const using = repositories.filter(({ codeman }) => codeman).length;
  const counts = [
    `${using} ${using === 1 ? "repository" : "repositories"} with Codeman`,
    ...(without.length > 0
      ? [`${without.length} without it: ${namesText(without.map((one) => one.repository))}`]
      : []),
  ];
  const own = findings.map((finding) => ({ finding, where: [] }));
  return groupsText(
    shownText(organization.untrusted),
    [...own, ...inRepositories],
    style,
    indented(`${counts.join(". ")}.`),
  );
}

/** What is not good, the worst first, and how many checks are. */
function groupsText(title: string, groups: readonly Group[], style: Style, about?: string): string {
  if (groups.length === 0 && !about) return "";
  const of = (status: Status) => groups.filter(({ finding }) => finding.status === status);
  const shown = [...of("problem"), ...of("warning")].map((group) => groupText(group, style));
  // One reason often leaves several checks without an answer, such as a service without a key.
  const untold = Map.groupBy(of("cannot-tell"), ({ finding, where }) =>
    JSON.stringify([filled(finding), finding.service, where]),
  );
  for (const groups of untold.values()) {
    const [first] = groups as [Group];
    shown.push(groups.length === 1 ? groupText(first, style) : untoldText(groups, first));
  }
  const good = new Set(of("good").map(({ finding }) => finding.check)).size;
  return sections(
    [style.title(title), ...(about ? [about] : [])].join("\n"),
    ...shown,
    good > 0 ? `  Good: ${good} ${good === 1 ? "check" : "checks"}.` : undefined,
  );
}

function groupText({ finding, where }: Group, style: Style): string {
  const { check, status, service, command, source } = finding;
  const { title, causes, docs } = aboutOf(finding);
  const paint =
    status === "problem" ? style.problem : status === "warning" ? style.warning : String;
  const label = `${paint(`${LABELS[status]}:`)} ${title}${service ? `, ${TITLES[service]}` : ""}`;
  return [
    `  ${label} (${check})`,
    ...(where.length > 0 ? [indented(`In ${listText(where)}.`, 4)] : []),
    indented(filled(finding), 4),
    ...(status === "cannot-tell" ? [] : [indented(`Causes: ${causes}`, 4)]),
    indented(`${status === "cannot-tell" ? "See" : "Fix"}: ${docs}`, 4),
    // On a line of its own, to be copied whole.
    ...(command === undefined
      ? []
      : [indented(`Its script: ${shownText(source ?? "")}`, 4), copied(command)]),
  ].join("\n");
}

/** Several checks without an answer, for the same reason. */
function untoldText(groups: readonly Group[], { finding, where }: Group): string {
  const { service } = finding;
  const label = `${LABELS["cannot-tell"]}: ${groups.length} checks${service ? ` of ${TITLES[service]}` : ""}`;
  return [
    `  ${label}`,
    ...(where.length > 0 ? [indented(`In ${listText(where)}.`, 4)] : []),
    indented(filled(finding), 4),
    indented(groups.map((one) => one.finding.check).join(", "), 4),
  ].join("\n");
}

/** The sentence of a finding, with its names in place. */
function filled(finding: Received): string {
  return sentenceOf(finding).replace(/\{([a-z]+)\}/g, (_, name: string) => {
    const value: unknown = finding[name as keyof Received];
    if (Array.isArray(value)) {
      return typeof value[0] === "string" ? value.join(", ") : namesText(value as Untrusted[]);
    }
    const text = (value as Untrusted | undefined)?.untrusted ?? value;
    return text === undefined ? "one that is not named" : shownText(String(text));
  });
}

const namesText = (names: readonly Untrusted[]) =>
  listText(names.map(({ untrusted }) => shownText(untrusted)));

function listText(names: readonly string[]): string {
  const more = names.length - MOST_NAMES;
  return more > 1 ? `${names.slice(0, MOST_NAMES).join(", ")} and ${more} more` : names.join(", ");
}

function totalText({ counts }: Report): string {
  const some = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
  return [
    some(counts.problem, "problem", "problems"),
    some(counts.warning, "warning", "warnings"),
    `${counts["cannot-tell"]} without an answer`,
    `${counts.good} good`,
  ].join(", ");
}
