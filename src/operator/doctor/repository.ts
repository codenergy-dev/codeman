import { TEMPLATE_VERSION } from "../../action.ts";
import { ACCOUNTS } from "../../inference/providers.ts";
import { SETTINGS_FILE } from "../../settings.ts";
import { BACKEND_SETTINGS } from "../../store/backend.ts";
import { identityProblem } from "../../store/google.ts";
import { CLIENT_ID } from "../github.ts";
import type { Context } from "../operations.ts";
import type { ServiceName } from "../service-names.ts";
import { CHECKS, type Finding, finding, type Values } from "./findings.ts";
import { file, type Listed, pinnedCommit, secrets, variables } from "./github-reads.ts";
import { type Reading, reading } from "./reasons.ts";
import {
  type App,
  type Backend,
  type Organization,
  type PinnedCommit,
  Records,
  type Repository,
  type Setup,
} from "./records.ts";
import { readSettings, type SettingsFacts } from "./settings.ts";
import {
  CODEMAN_FILE,
  PIPELINE_FILE,
  type Pipeline,
  pipelineOf,
  readWorkflows,
  type Variable,
  type WorkflowFacts,
} from "./workflows.ts";

/** The checks of one repository: its files, its secrets and variables, and Codeman's App. */

/** The most calls that a repository takes, so that the minute has room for them all. */
export const REPOSITORY_CALLS = 20;

const CLIENT = "CODEMAN_GITHUB_APP_CLIENT_ID";
const SETTINGS = "CODEMAN_SETTINGS";
const ALWAYS_SECRETS = ["CODEMAN_GITHUB_APP_PRIVATE_KEY", "CODEMAN_KEY_ENCRYPTION_SECRET"];
const ALWAYS_VARIABLES = [CLIENT, ...BACKEND_SETTINGS.map(({ variable }) => variable)];
/** The same form as `src/store/firestore.ts` asks for. */
const PROJECT = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;

/** What docs/installation/setup.md#1-register-the-github-app asks of the App. */
export const APP_PERMISSIONS: Readonly<Record<string, "read" | "write">> = {
  contents: "write",
  issues: "write",
  pull_requests: "write",
  workflows: "write",
  actions: "write",
  metadata: "read",
};

/** The checks that need more than one file of the repository to be there. */
const IN_REPOSITORY = Object.keys(CHECKS).filter((name) =>
  /^(?:app|secrets|variables|credentials|workflow|settings)\./.test(name),
);

type Named = readonly [name: string, value: string];
/** The two lists that reach a repository: its own, and what the organization shares with it. */
export interface Lists {
  readonly own: Reading<Listed<Named>>;
  readonly shared: Reading<Listed<Named>>;
}

/** Everything that was read of a repository with at least one of the two files. */
export interface RepositoryFacts {
  readonly repository: Repository;
  readonly organization: Pick<Organization, "apps" | "isUser">;
  readonly codeman: string | undefined;
  readonly pipeline: Pipeline;
  readonly settings: Reading<string | undefined>;
  readonly secrets: Lists;
  readonly variables: Lists;
  /** What GitHub says of the commit that the files pin. */
  readonly commitOf: (commit: string) => Promise<Reading<PinnedCommit>>;
}

export interface Checked {
  /** Whether the repository has a file of Codeman; undefined when that could not be read. */
  readonly codeman?: boolean;
  readonly uses?: readonly ServiceName[];
  readonly findings: readonly Finding[];
}

/** Reads and checks a repository that the operator lists, and keeps what other checks compare. */
export async function checkRepository(
  context: Context,
  organization: Organization,
  repository: Repository,
): Promise<Checked> {
  const { services } = context;
  const records = Records.of(context);
  const read = (path: string) => reading(() => file(context, repository, path));
  const codeman = await read(CODEMAN_FILE);
  if ("reason" in codeman) return { findings: cannotTell(codeman.reason) };
  const named = codeman.value === undefined ? { file: PIPELINE_FILE } : pipelineOf(codeman.value);
  const pipeline = named.elsewhere ? { value: undefined } : await read(named.file);
  if ("reason" in pipeline) return { findings: cannotTell(pipeline.reason) };
  if (codeman.value === undefined && pipeline.value === undefined) {
    records.keepSetup(services, repository);
    const missing = finding("workflow.files", "missing-both");
    return { codeman: false, findings: [missing] };
  }
  const both = async (list: typeof variables): Promise<Lists> => {
    const [own, shared] = await Promise.all([
      reading(() => list(context, repository, "own")),
      // A person's own account shares nothing with its repositories.
      organization.isUser
        ? { value: { items: [], total: 0 } }
        : reading(() => list(context, repository, "organization")),
    ]);
    return { own, shared };
  };
  const [settings, ofVariables, ofSecrets] = await Promise.all([
    read(SETTINGS_FILE),
    both(variables),
    both(secrets),
  ]);
  const { findings, setup } = await repositoryFindings({
    repository,
    organization,
    codeman: codeman.value,
    pipeline: pipeline.value === undefined ? named : { ...named, text: pipeline.value },
    settings,
    variables: ofVariables,
    secrets: ofSecrets,
    commitOf: (commit) =>
      reading(async () => {
        const known = records.commit(commit) ?? (await pinnedCommit(context, commit));
        records.keepCommit(commit, known);
        return known;
      }),
  });
  records.keepSetup(services, repository, setup);
  return { codeman: true, findings, ...(setup.uses ? { uses: setup.uses } : {}) };
}

/** Everything that the facts of a repository say, without any call but the commit's. */
export async function repositoryFindings(
  facts: RepositoryFacts,
): Promise<{ findings: Finding[]; setup: Setup }> {
  const { repository, codeman, pipeline, organization } = facts;
  const values = valuesOf(facts.variables);
  const value = (name: string) => values.get(name)?.trim() || undefined;
  const listed = "reason" in facts.variables.own ? facts.variables.own : facts.variables.shared;
  const shared: Reading<string | undefined> =
    value(SETTINGS) !== undefined || !("reason" in listed) ? { value: value(SETTINGS) } : listed;

  const lookup: Variable = (name) =>
    value(name) === undefined && "reason" in listed ? listed : { value: value(name) };
  const workflows = codeman === undefined ? undefined : readWorkflows(codeman, pipeline, lookup);
  const commit = workflows?.commit;
  const pinned = commit === undefined ? undefined : await facts.commitOf(commit);
  const expected = pinned && "value" in pinned ? pinned.value.version : undefined;
  const settings = readSettings(repository.organization, shared, facts.settings);
  const client = value(CLIENT);
  const backend = backendIn(value);
  const salad = saladIn(value);
  const findings = [
    ...appFindings(organization, client, listed),
    present("secrets.present", ALWAYS_SECRETS, facts.secrets),
    settings.uses
      ? present("secrets.provider", settings.secrets, facts.secrets)
      : finding("secrets.provider", "settings-wrong"),
    present("variables.present", ALWAYS_VARIABLES, facts.variables),
    settings.uses
      ? present("variables.provider", settings.variables, facts.variables)
      : finding("variables.provider", "settings-wrong"),
    formFinding(value),
    planFinding(facts, settings),
    filesFinding(codeman, pipeline),
    ...byOwnCode(expected, [...workflowFindings(workflows, pinned), ...settings.findings]),
  ];
  const setup: Setup = {
    ...repository,
    client,
    backend,
    salad,
    uses: settings.uses,
    pool: settings.pool,
    commit,
    workflows: workflows?.workflows ?? [],
    isOlder: workflows?.isOlder ?? false,
  };
  return { findings, setup };
}

const cannotTell = (reason: string) => IN_REPOSITORY.map((check) => finding(check, reason));

/** The values by name. The repository's own takes the place of the organization's. */
function valuesOf({ own, shared }: Lists): Map<string, string> {
  return new Map([shared, own].flatMap((list) => ("value" in list ? list.value.items : [])));
}

/** Whether every name reaches the repository. A list that was not read in full cannot say no. */
function present(check: string, names: readonly string[], lists: Lists): Finding {
  if (names.length === 0) return finding(check, "none-needed");
  const isSecret = check.startsWith("secrets.");
  const values = valuesOf(lists);
  const missing = names.filter((name) =>
    // GitHub does not say whether a secret is empty.
    isSecret ? !values.has(name) : !values.get(name)?.trim(),
  );
  if (missing.length === 0) return finding(check, "present", { names });
  for (const list of [lists.own, lists.shared]) {
    if ("reason" in list) return finding(check, list.reason, { names: missing });
    const { items, total } = list.value;
    if (total > items.length) {
      return finding(check, "cut", { names: missing, read: items.length, total });
    }
  }
  return finding(check, "missing", { names: missing });
}

function appFindings(
  { apps, isUser }: RepositoryFacts["organization"],
  client: string | undefined,
  variablesRead: Reading<unknown>,
): Finding[] {
  const both = (code: string) => [finding("app.installed", code), finding("app.permissions", code)];
  if (isUser) return both("user-account");
  if ("reason" in apps) return both(apps.reason);
  if (client === undefined) {
    return both("reason" in variablesRead ? variablesRead.reason : "variables-missing");
  }
  const app = appOf(apps.value, client);
  if (!app)
    return [finding("app.installed", "not-installed"), finding("app.permissions", "no-app")];
  const names = Object.entries(APP_PERMISSIONS)
    .filter(([name, access]) => {
      const given = app.permissions[name];
      return given !== "write" && given !== access;
    })
    .map(([name]) => name);
  const installed = app.suspended ? "suspended" : app.onAll ? "installed" : "selected";
  return [
    finding("app.installed", installed),
    names.length > 0
      ? finding("app.permissions", "lacking", { names })
      : finding("app.permissions", "enough"),
  ];
}

/** The App of a variable, which GitHub also accepts by the App's number. */
export function appOf(apps: readonly App[], client: string): App | undefined {
  return apps.find((app) => app.client === client || app.id === client);
}

type Lookup = (name: string) => string | undefined;

function backendIn(value: Lookup): Backend | undefined {
  const [project, provider, account] = BACKEND_SETTINGS.map(({ variable }) => value(variable));
  return project && provider && account && backendProblems(value).length === 0
    ? { project, provider, account }
    : undefined;
}

/** The variables of the backend that do not have the form that Codeman's jobs ask for. */
function backendProblems(value: Lookup): string[] {
  const provider = "projects/1/locations/global/workloadIdentityPools/a/providers/b";
  const serviceAccount = "a@b.iam.gserviceaccount.com";
  const isWrong = {
    "firebase-project": (given: string) => !PROJECT.test(given),
    "workload-identity-provider": (given: string) =>
      identityProblem({ provider: given, serviceAccount }) !== undefined,
    "service-account": (given: string) =>
      identityProblem({ provider, serviceAccount: given }) !== undefined,
  };
  return BACKEND_SETTINGS.flatMap(({ input, variable }) => {
    const given = value(variable);
    return given !== undefined && isWrong[input](given) ? [variable] : [];
  });
}

function saladIn(value: Lookup) {
  const [organization, project] = (ACCOUNTS.salad?.variables ?? []).map(({ variable }) =>
    value(variable),
  );
  return organization && project ? { organization, project } : undefined;
}

function formFinding(value: Lookup): Finding {
  const client = value(CLIENT);
  const isClient = new RegExp(`^(?:${CLIENT_ID.source}|\\d+)$`);
  const names = [
    ...(client !== undefined && !isClient.test(client) ? [CLIENT] : []),
    ...backendProblems(value),
  ];
  if (names.length > 0) return finding("variables.form", "malformed", { names });
  const some = ALWAYS_VARIABLES.some((name) => value(name) !== undefined);
  return finding("variables.form", some ? "well-formed" : "variables-missing");
}

/** On GitHub Free, a private repository does not get what only the organization has. */
function planFinding(facts: RepositoryFacts, settings: SettingsFacts): Finding {
  const { repository } = facts;
  const onlyShared = (names: readonly string[], { own, shared }: Lists) => {
    const has = (list: Reading<Listed<Named>>, name: string) =>
      "value" in list && list.value.items.some(([one]) => one === name);
    return names.filter((name) => has(shared, name) && !has(own, name));
  };
  const names = [
    ...onlyShared([...ALWAYS_SECRETS, ...settings.secrets], facts.secrets),
    ...onlyShared([...ALWAYS_VARIABLES, ...settings.variables], facts.variables),
  ];
  return repository.isPrivate && names.length > 0
    ? finding("credentials.plan", "plan-unknown", { names })
    : finding("credentials.plan", "not-affected");
}

function filesFinding(codeman: string | undefined, pipeline: Pipeline): Finding {
  if (codeman === undefined) return finding("workflow.files", "missing", { file: CODEMAN_FILE });
  return pipeline.text === undefined && !pipeline.elsewhere
    ? finding("workflow.files", "missing", { file: pipeline.file })
    : finding("workflow.files", "present");
}

function workflowFindings(
  workflows: WorkflowFacts | undefined,
  pinned: Reading<PinnedCommit> | undefined,
): Finding[] {
  if (!workflows) {
    const all = Object.keys(CHECKS).filter((name) => name.startsWith("workflow."));
    return all.flatMap((name) => (name === "workflow.files" ? [] : finding(name, "files-wrong")));
  }
  const { commit } = workflows;
  const about: Values = commit === undefined ? {} : { commit };
  if (!pinned) {
    return [
      ...workflows.findings,
      finding("workflow.on-main", "no-commit"),
      finding("workflow.template", "no-commit"),
    ];
  }
  if ("reason" in pinned) {
    return [
      ...workflows.findings,
      finding("workflow.on-main", pinned.reason, about),
      finding("workflow.template", pinned.reason, about),
    ];
  }
  const { place, version: expected } = pinned.value;
  const { version } = workflows;
  const template = () => {
    if (place === "not-found") return finding("workflow.template", "no-commit");
    // The first templates had no version, and neither did the commits of their time.
    if (workflows.isOlder && version === undefined && expected === undefined) {
      return finding("workflow.template", "older-files");
    }
    if (expected === undefined) return finding("workflow.template", "unexpected");
    if (version === undefined) return finding("workflow.template", "no-version", { expected });
    const code = version === expected ? "same" : "different";
    return finding("workflow.template", code, { version, expected });
  };
  return [...workflows.findings, finding("workflow.on-main", place, about), template()];
}

/**
 * The settings and the pipeline were read by this clone's code. When the repository runs a Codeman
 * of other templates, what this code refuses may be right there.
 */
function byOwnCode(expected: number | undefined, findings: readonly Finding[]): Finding[] {
  if (expected === undefined || expected === TEMPLATE_VERSION) return [...findings];
  return findings.map((one) =>
    one.status === "problem" && /^(?:settings\.|workflow\.pipeline$)/.test(one.check)
      ? finding(one.check, "other-version", { version: expected, expected: TEMPLATE_VERSION })
      : one,
  );
}
