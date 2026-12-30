import { readFileSync } from "node:fs";
import type { TestContext } from "node:test";
import { diagnose, type Received, type Report, type Scope } from "../operator/doctor/diagnosis.ts";
import { APP_PERMISSIONS } from "../operator/doctor/repository.ts";
import { newPrivateKey, publicJwk } from "../operator/google.ts";
import type { Operation } from "../operator/operations.ts";
import { Refusal, type RefusalCode } from "../operator/refusal.ts";
import type { VaultContents } from "../operator/vault.ts";
import { GitHubService } from "./github-service.ts";
import { GoogleService } from "./google-service.ts";
import { ServiceBroker, type ServiceReply, type ServiceRequest } from "./services.ts";

/**
 * Organizations where Codeman is set up as docs/installation/setup.md says, at the services of a
 * test: every check of `doctor` that can be good is, until a test changes something.
 */

export const COMMIT = "a".repeat(40);
const PROJECT = "codeman-ops";
const NUMBER = "123456789012";
export const PROVIDER = `projects/${NUMBER}/locations/global/workloadIdentityPools/codeman/providers/github`;
const OPERATOR_PROVIDER = `projects/${NUMBER}/locations/global/workloadIdentityPools/codeman-operator/providers/vault`;
const POOL = PROVIDER.replace(/\/providers\/.*/, "");
const ACCOUNT = `codeman@${PROJECT}.iam.gserviceaccount.com`;
export const CLIENT = "Iv23liCodemanPlanted";
const CODEMAN = "codenergy-dev/codeman";

export const template = (name: string, commit = COMMIT) =>
  readFileSync(new URL(`../../templates/${name}`, import.meta.url), "utf8").replaceAll(
    "<codeman-commit-sha>",
    commit,
  );
export const CODEMAN_YML = ".github/workflows/codeman.yml";
export const TASK_YML = ".github/workflows/codeman-task.yml";
const SETTINGS_YML = ".codeman/settings.yml";

/**
 * The two files as Codeman's templates were before its own workflows, cut to what `doctor` reads:
 * their jobs check Codeman out at a commit, which a variable has.
 */
export function olderFiles(
  version: number | undefined = 4,
  // biome-ignore lint/suspicious/noTemplateCurlyInString: an expression of GitHub Actions.
  ref = "${{ vars.CODEMAN_COMMIT_SHA }}",
) {
  const steps = [
    "    steps:",
    "      - uses: actions/checkout@v7",
    "        with:",
    "          repository: codenergy-dev/codeman",
    `          ref: ${ref}`,
    "      - uses: ./.codeman/action",
    "        with:",
    "          step: select",
    ...(version === undefined ? [] : [`          template-version: ${version}`]),
  ];
  const codeman = ["name: Codeman", "jobs:", "  select:", "    runs-on: ubuntu-26.04", ...steps];
  codeman.push("  task:", "    needs: select", `    uses: ./${TASK_YML}`, "    secrets: inherit");
  const task = [
    "name: Codeman task",
    "jobs:",
    "  open-key:",
    "    runs-on: ubuntu-26.04",
    ...steps,
  ];
  return { [CODEMAN_YML]: codeman.join("\n"), [TASK_YML]: task.join("\n") };
}

export interface FakeRepository {
  id: number;
  isPrivate: boolean;
  branch: string;
  files: Record<string, string>;
  variables: Record<string, string>;
  secrets: string[];
}

export interface FakeOrganization {
  id: number;
  variables: Record<string, string>;
  secrets: string[];
  apps: Record<string, unknown>[];
  repositories: Record<string, FakeRepository>;
}

const app = () => ({
  id: 77,
  app_id: 4242,
  client_id: CLIENT as string | undefined,
  repository_selection: "all",
  suspended_at: null as string | null,
  permissions: { ...APP_PERMISSIONS } as Record<string, string>,
});

export function repositoryWith(id: number): FakeRepository {
  return {
    id,
    isPrivate: false,
    branch: "main",
    files: {
      [CODEMAN_YML]: template("codeman.yml"),
      [TASK_YML]: template("codeman-task.yml"),
      [SETTINGS_YML]: "model: anthropic/claude-sonnet-4.5\n",
    },
    variables: {},
    secrets: [],
  };
}

export function organizationWith(id: number, repositories: string[]): FakeOrganization {
  return {
    id,
    variables: {
      CODEMAN_GITHUB_APP_CLIENT_ID: CLIENT,
      CODEMAN_FIREBASE_PROJECT: PROJECT,
      CODEMAN_WORKLOAD_IDENTITY_PROVIDER: PROVIDER,
      CODEMAN_SERVICE_ACCOUNT: ACCOUNT,
    },
    secrets: [
      "CODEMAN_GITHUB_APP_PRIVATE_KEY",
      "CODEMAN_KEY_ENCRYPTION_SECRET",
      "CODEMAN_OPENROUTER_MANAGEMENT_KEY",
    ],
    apps: [{ ...app(), id: 1, app_id: 1, client_id: "Iv23liAnotherApp1234" }, app()],
    repositories: Object.fromEntries(
      repositories.map((name, at) => [name, repositoryWith(id * 100 + at)]),
    ),
  };
}

export const OPENROUTER_KEY = `sk-or-v1-planted${"0a1b2c3d".repeat(6)}`;
export const SALAD_KEY = `salad_cloud_user_planted${"9z8y7x6w".repeat(4)}`;
export const RUNPOD_KEY = `rpa_PLANTED${"0A1B2C3D".repeat(4)}`;

export class SetupWorld {
  readonly broker: ServiceBroker;
  readonly github: GitHubService;
  readonly google: GoogleService;
  readonly organizations: Record<string, FakeOrganization> = {
    acme: organizationWith(100, ["app"]),
  };
  /** How a commit compares with Codeman's `main`. One that is not here does not exist. */
  readonly commits: Record<string, { status: string; template?: string }> = {
    [COMMIT]: { status: "behind", template: template("codeman.yml") },
  };
  database: Record<string, unknown> | undefined = {
    name: `projects/${PROJECT}/databases/(default)`,
    type: "FIRESTORE_NATIVE",
    databaseEdition: "STANDARD",
  };
  rules: string | undefined = readFileSync(
    new URL("../../firebase/firestore.rules", import.meta.url),
    "utf8",
  );
  bindings: Record<string, unknown>[] = [
    { role: "roles/datastore.user", members: [`serviceAccount:${ACCOUNT}`] },
    { role: "roles/owner", members: ["user:planted@example.com"] },
  ];
  pool: Record<string, unknown> | undefined = { name: POOL, state: "ACTIVE" };
  provider: Record<string, unknown> | undefined;
  /** What the operator's own provider has besides its keys, which are those of `google`. */
  operatorProvider: Record<string, unknown> = {
    name: OPERATOR_PROVIDER,
    state: "ACTIVE",
    attributeCondition: "assertion.sub == 'codeman-operator'",
  };
  credits: Record<string, unknown> = { total_credits: 100, total_usage: 20 };
  /** What a call whose `to` starts with a text gets instead of its answer. */
  readonly failures: Record<string, ServiceReply | "cut"> = {};

  private constructor(broker: ServiceBroker, key: string) {
    this.broker = broker;
    this.github = new GitHubService(broker.services);
    this.google = new GoogleService(broker, PROJECT);
    this.google.keys.push(publicJwk(key));
    this.provider = {
      name: PROVIDER,
      state: "ACTIVE",
      oidc: { issuerUri: "https://token.actions.githubusercontent.com" },
      attributeMapping: {
        "google.subject": "assertion.sub",
        "attribute.repository_owner_id": "assertion.repository_owner_id",
      },
      attributeCondition: this.conditionFor("assertion.repository_owner_id == '100'"),
    };
    const { services } = broker;
    services.on("GET api.github.com/user/installations/", (call) => this.#gitHub(call));
    services.on("GET api.github.com/orgs/", (call) => this.#gitHub(call));
    services.on("GET api.github.com/repos/", (call) => this.#gitHub(call));
    for (const host of ["firestore", "firebaserules", "iam", "cloudresourcemanager"]) {
      for (const method of ["GET", "POST"]) {
        services.on(`${method} ${host}.googleapis.com/`, (call) => this.#google(call));
      }
    }
    services.on("GET openrouter.ai/api/v1/key", {
      body: { data: { label: "a key", is_management_key: true } },
    });
    services.on("GET openrouter.ai/api/v1/credits", () => ({ body: { data: this.credits } }));
    services.on("GET api.runpod.io/v2/account", { body: { id: "user_2abc123" } });
    services.on("GET api.salad.com/", { body: { container_groups_quotas: {} } });
  }

  /** A broker whose vault has every service, or only those named. */
  static async start(
    t: TestContext,
    connected: readonly string[] = ["github", "google", "openrouter", "runpod", "salad"],
    more: VaultContents = { credentials: {}, settings: {} },
    operations: readonly Operation[] = [],
  ): Promise<SetupWorld> {
    const key = newPrivateKey();
    const later = new Date(Date.UTC(2027, 5, 1)).toISOString();
    const vaults: Record<string, VaultContents> = {
      github: {
        credentials: {
          "github.access-token": `ghu_${"planted0".repeat(5)}`,
          "github.refresh-token": `ghr_${"planted1".repeat(9)}`,
        },
        settings: {
          "github.client-id": "Iv23liPLANTEDclient1",
          "github.account": "octocat",
          "github.via": "code",
          "github.access-until": later,
          "github.refresh-until": later,
        },
      },
      google: {
        credentials: { "google.key": key },
        settings: { "google.project": PROJECT, "google.project-number": NUMBER },
      },
      openrouter: { credentials: { openrouter: OPENROUTER_KEY }, settings: {} },
      runpod: { credentials: { runpod: RUNPOD_KEY }, settings: {} },
      salad: { credentials: { salad: SALAD_KEY }, settings: { "salad.organization": "acme-corp" } },
    };
    const all = [...connected.map((name) => vaults[name] as VaultContents), more];
    const contents = {
      credentials: Object.assign({}, ...all.map(({ credentials }) => credentials)),
      settings: Object.assign({}, ...all.map(({ settings }) => settings)),
    };
    const world = new SetupWorld(await ServiceBroker.start(t, { contents, operations }), key);
    world.github.pair = {
      access: vaults.github?.credentials["github.access-token"] as string,
      refresh: vaults.github?.credentials["github.refresh-token"] as string,
    };
    return world;
  }

  /** The first repository of the first organization. */
  get app(): FakeRepository {
    return this.organizations.acme?.repositories.app as FakeRepository;
  }

  get acme(): FakeOrganization {
    return this.organizations.acme as FakeOrganization;
  }

  /** Another organization, seen by the operator. */
  add(login: string, organization: FakeOrganization): FakeOrganization {
    this.organizations[login] = organization;
    this.github.organizations = Object.keys(this.organizations);
    return organization;
  }

  /** The documented condition, with the part that says whose repositories get in. */
  conditionFor(owners: string): string {
    return `${owners} && assertion.workflow_ref == assertion.repository + '/${CODEMAN_YML}@refs/heads/main' && assertion.job_workflow_ref.startsWith('${CODEMAN}/.github/workflows/')`;
  }

  #gitHub(call: ServiceRequest): ServiceReply | "cut" {
    const refused = this.github.refusal(call) ?? this.#failure(call);
    if (refused) return refused;
    const { pathname, searchParams } = new URL(call.url);
    const page = <T>(field: string, all: readonly T[]) => {
      const size = Math.min(
        Number(searchParams.get("per_page") ?? 30),
        field === "variables" ? 30 : 100,
      );
      const from = (Number(searchParams.get("page") ?? 1) - 1) * size;
      return { body: { total_count: all.length, [field]: all.slice(from, from + size) } };
    };
    const [, what, one = "", other = "", ...rest] = pathname.split("/");
    if (what === "user") {
      const login = this.github.organizations[Number(other) - 1] ?? "";
      return page("repositories", this.#repositoriesOf(login));
    }
    if (what === "orgs") return page("installations", this.organizations[one]?.apps ?? []);
    const path = rest.join("/");
    if (`${one}/${other}` === CODEMAN) return this.#codeman(path, searchParams);
    const organization = this.organizations[one];
    const repository = organization?.repositories[other];
    if (!organization || !repository) return NOT_FOUND;
    if (path.startsWith("contents/")) {
      const text = repository.files[path.slice("contents/".length)];
      return text === undefined ? NOT_FOUND : { body: text };
    }
    const named = (values: Record<string, string>) =>
      Object.entries(values).map(([name, value]) => ({ name, value }));
    switch (path) {
      case "actions/variables":
        return page("variables", named(repository.variables));
      case "actions/organization-variables":
        return page("variables", named(organization.variables));
      case "actions/secrets":
        return page(
          "secrets",
          repository.secrets.map((name) => ({ name })),
        );
      case "actions/organization-secrets":
        return page(
          "secrets",
          organization.secrets.map((name) => ({ name })),
        );
      default:
        return NOT_FOUND;
    }
  }

  #repositoriesOf(login: string) {
    const { id, repositories } = this.organizations[login] as FakeOrganization;
    return Object.entries(repositories).map(([name, one]) => ({
      id: one.id,
      name,
      full_name: `${login}/${name}`,
      owner: { login, id },
      private: one.isPrivate,
      default_branch: one.branch,
    }));
  }

  #codeman(path: string, search: URLSearchParams): ServiceReply {
    const compared = /^compare\/main\.\.\.(.*)$/.exec(path)?.[1];
    const found = this.commits[compared ?? search.get("ref") ?? ""];
    if (!found) return NOT_FOUND;
    if (compared) return { body: { status: found.status, commits: [] } };
    return path === "contents/templates/codeman.yml" && found.template !== undefined
      ? { body: found.template }
      : NOT_FOUND;
  }

  #google(call: ServiceRequest): ServiceReply | "cut" {
    if (call.headers.authorization !== `Bearer ${this.google.given.at(-1)}`) return { status: 401 };
    const failed = this.#failure(call);
    if (failed) return failed;
    const ruleset = `projects/${PROJECT}/rulesets/0a1b-2c3d`;
    const { rules } = this;
    const answers: Record<string, unknown> = {
      [`GET firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)`]: this.database,
      [`GET firebaserules.googleapis.com/v1/projects/${PROJECT}/releases/cloud.firestore`]:
        rules === undefined ? undefined : { rulesetName: ruleset },
      [`GET firebaserules.googleapis.com/v1/${ruleset}`]: {
        name: ruleset,
        source: { files: [{ name: "firestore.rules", content: rules }] },
      },
      [`POST cloudresourcemanager.googleapis.com/v3/projects/${PROJECT}:getIamPolicy`]: {
        version: 3,
        bindings: this.bindings,
      },
      [`GET iam.googleapis.com/v1/${POOL}`]: this.pool,
      [`GET iam.googleapis.com/v1/${PROVIDER}`]: this.provider,
      [`GET iam.googleapis.com/v1/${OPERATOR_PROVIDER}`]: {
        oidc: {
          issuerUri: "https://operator.codeman.invalid",
          jwksJson: JSON.stringify({ keys: this.google.keys }),
        },
        ...this.operatorProvider,
      },
    };
    const body = answers[call.to];
    return body === undefined ? NOT_FOUND : { body };
  }

  #failure({ to }: ServiceRequest): ServiceReply | "cut" | undefined {
    const found = Object.keys(this.failures).find((start) => to.startsWith(start));
    return found === undefined ? undefined : this.failures[found];
  }
}

const NOT_FOUND: ServiceReply = { status: 404, body: { message: "Not Found" } };

/** A run of `doctor` straight on the broker of a world, whose clock moves with each pause. */
export async function diagnosisOf(
  { broker }: SetupWorld,
  scope: Scope = {},
  onRead: (operation: string) => void | Promise<void> = () => {},
): Promise<Report> {
  return diagnose(
    {
      read: async (operation, args) => {
        await onRead(operation);
        const { result, error } = await broker.me.ask(operation, args);
        if (error) throw new Refusal(error.code as RefusalCode, error.message);
        return result;
      },
      pause: async (ms) => broker.pass(ms),
      now: () => broker.clock.monotonic(),
    },
    scope,
  );
}

/** Every finding of a report, with the repository that it is of. */
export function findingsOf(report: Report): (Received & { of?: string })[] {
  return [
    ...report.findings,
    ...report.organizations.flatMap(({ findings, repositories }) => [
      ...findings,
      ...repositories.flatMap((one) =>
        one.findings.map((finding) => ({ ...finding, of: one.repository.untrusted })),
      ),
    ]),
  ];
}
