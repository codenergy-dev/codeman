import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { keyOf } from "../../testing/google-service.ts";
import {
  CODEMAN_YML,
  COMMIT,
  diagnosisOf,
  findingsOf,
  olderFiles,
  organizationWith,
  PROVIDER,
  repositoryWith,
  SetupWorld,
  TASK_YML,
  template,
} from "../../testing/setup-world.ts";
import { docsAddress } from "../documentation.ts";
import { newPrivateKey, publicJwk } from "../google.ts";
import { removalOf } from "../google-setup.ts";
import { LANGUAGES, type Text } from "../sentences.ts";
import { aboutOf, CHECKS, NOTE, REASONS, type Status, sentenceOf } from "./findings.ts";

/**
 * Each row changes one thing of a setup that is right, and names what a check says then. The
 * tests below want a row for every code of the catalogue, so a check cannot lack its passing and
 * its failing case.
 */

const ALL = ["github", "google", "openrouter", "runpod", "salad"];
const OTHER = "b".repeat(40);
const API = "GET api.github.com";
const REPO = `${API}/repos/acme/app`;

interface Row {
  readonly check: string;
  readonly code: string;
  readonly change?: (world: SetupWorld) => void;
  /** The values that the finding must have. */
  readonly values?: Record<string, unknown>;
  readonly connected?: readonly string[];
  readonly scope?: { organization?: string; repository?: string };
}

const row = (
  check: string,
  code: string,
  change?: Row["change"],
  values?: Row["values"],
  more: Pick<Row, "connected" | "scope"> = {},
): Row => ({ check, code, ...(change ? { change } : {}), ...(values ? { values } : {}), ...more });

const edit =
  (path: string, from: string | RegExp, to: string): Row["change"] =>
  ({ app }) => {
    const before = app.files[path] as string;
    app.files[path] = before.replaceAll(from as string, to);
    assert.notEqual(app.files[path], before, `Nothing of ${path} changed.`);
  };
const settings =
  (text: string): Row["change"] =>
  ({ app }) => {
    app.files[".codeman/settings.yml"] = text;
  };
const shared =
  (text: string): Row["change"] =>
  ({ acme }) => {
    acme.variables.CODEMAN_SETTINGS = text;
  };
const variable =
  (name: string, value: string | undefined): Row["change"] =>
  ({ acme }) => {
    if (value === undefined) delete acme.variables[name];
    else acme.variables[name] = value;
  };
const appWith =
  (more: Record<string, unknown>): Row["change"] =>
  ({ acme }) =>
    void Object.assign(acme.apps[1] as object, more);
const fails =
  (to: string, status: number, headers: Record<string, string> = {}): Row["change"] =>
  ({ failures }) => {
    failures[to] = { status, headers, body: { message: "planted" } };
  };
const condition =
  (text: string | ((world: SetupWorld) => string)): Row["change"] =>
  (world) => {
    const attributeCondition = typeof text === "string" ? text : text(world);
    world.provider = { ...world.provider, attributeCondition };
  };
const provider =
  (more: Record<string, unknown>): Row["change"] =>
  (world) => {
    world.provider = { ...world.provider, ...more };
  };
/** A second organization of the pool, whose IDs the condition has, and which declares it. */
const pool =
  (change: (world: SetupWorld) => void = () => {}): Row["change"] =>
  (world) => {
    const { variables } = world.add("beta", organizationWith(200, ["site"]));
    for (const values of [variables, world.acme.variables]) {
      values.CODEMAN_SETTINGS = "pool: [acme, beta]";
    }
    condition(world.conditionFor("assertion.repository_owner_id in ['100', '200']"))?.(world);
    change(world);
  };
/** A setup from before Codeman's own workflows, which is right too. */
const older =
  (change: (world: SetupWorld) => void = () => {}): Row["change"] =>
  (world) => {
    Object.assign(world.app.files, olderFiles());
    world.acme.variables.CODEMAN_COMMIT_SHA = COMMIT;
    world.commits[COMMIT] = { status: "behind", template: olderFiles()[CODEMAN_YML] as string };
    condition(OLDER_CONDITION)?.(world);
    change(world);
  };
const OLDER_CONDITION = `assertion.repository_owner_id == '100' && assertion.workflow_ref == assertion.repository + '/${CODEMAN_YML}@refs/heads/main'`;
const olderRef = (ref: string, version?: number) =>
  older(({ app }) => void Object.assign(app.files, olderFiles(version, ref)));
const beta = (world: SetupWorld) => world.organizations.beta as SetupWorld["acme"];
const marked = (...names: string[]) => names.map((untrusted) => ({ untrusted }));
const SALAD = 'provider: salad-pod\ngpu: "RTX 4090 (24 GB)"\nhosts: community\nmodel: qwen3:30b\n';
const inSalad =
  (organization = "acme-corp"): Row["change"] =>
  (world) => {
    settings(SALAD)?.(world);
    world.acme.secrets.push("CODEMAN_SALAD_API_KEY");
    world.acme.variables.CODEMAN_SALAD_ORGANIZATION = organization;
    world.acme.variables.CODEMAN_SALAD_PROJECT = "codeman";
  };
/** Every member of a pool on Salad. */
const poolInSalad = (change?: (world: SetupWorld) => void) =>
  pool((world) => {
    inSalad()?.(world);
    const { variables, secrets, repositories } = beta(world);
    Object.assign(variables, { ...world.acme.variables });
    secrets.push("CODEMAN_SALAD_API_KEY");
    (repositories.site as SetupWorld["app"]).files[".codeman/settings.yml"] = SALAD;
    change?.(world);
  });

/** A key that the vault of each world gave up, and those of other computers. */
const [GIVEN_UP, STRANGER, STRANGER_TOO] = [1, 2, 3].map(() => publicJwk(newPrivateKey())) as [
  ReturnType<typeof publicJwk>,
  ReturnType<typeof publicJwk>,
  ReturnType<typeof publicJwk>,
];
const DISCARDED = {
  credentials: {},
  settings: {
    // The second is in a project that nothing here reads.
    "google.discarded-keys": `codeman-ops/${GIVEN_UP.kid} another-project/${STRANGER.kid}`,
  },
};
const accepting =
  (keys: ReturnType<typeof publicJwk>[]): Row["change"] =>
  ({ google }) =>
    void google.keys.push(...keys);

const ROWS: readonly Row[] = [
  row("github.organizations", "listed", undefined, { read: 1, total: 1 }),
  row("github.organizations", "none", (world) => {
    world.github.organizations = [];
  }),
  row(
    "github.organizations",
    "cut",
    (world) => {
      const more = Array.from({ length: 120 }, (_, at) => [`org-${at}`, organizationWith(at, [])]);
      Object.assign(world.organizations, Object.fromEntries(more));
      world.github.organizations = Object.keys(world.organizations);
      world.failures[`${API}/user/installations/`] = { status: 500 };
    },
    { read: 100, total: 121 },
  ),
  row("github.organizations", "not-connected", undefined, {}, { connected: ["google"] }),
  row("github.organizations", "refused", (world) => {
    world.github.pair = undefined;
  }),

  row("github.repositories", "listed", undefined, { organizations: marked("acme"), total: 1 }),
  row("github.repositories", "none", ({ acme }) => {
    acme.repositories = {};
  }),
  row(
    "github.repositories",
    "cut",
    ({ acme }) => {
      for (let at = 0; at < 205; at += 1) {
        acme.repositories[`r${at}`] = { ...repositoryWith(at), files: {} };
      }
    },
    { read: 200, total: 206 },
  ),
  row("github.repositories", "unreachable", ({ failures }) => {
    failures[`${API}/user/installations/`] = "cut";
  }),
  row(
    "github.repositories",
    "unseen-organization",
    undefined,
    { organizations: marked("gamma") },
    { scope: { organization: "gamma" } },
  ),
  row(
    "github.repositories",
    "unseen-repository",
    undefined,
    { repositories: marked("acme/other") },
    { scope: { organization: "acme", repository: "other" } },
  ),

  row("app.installed", "installed"),
  row("app.installed", "installed", variable("CODEMAN_GITHUB_APP_CLIENT_ID", "4242")),
  row("app.installed", "not-installed", ({ acme }) => void acme.apps.pop()),
  row("app.installed", "not-installed", appWith({ client_id: "Iv23liSomeOtherApp123" })),
  row("app.installed", "suspended", appWith({ suspended_at: "2027-01-01T00:00:00Z" })),
  row("app.installed", "selected", appWith({ repository_selection: "selected" })),
  row("app.installed", "user-account", ({ github }) => github.users.push("acme")),
  row("app.installed", "no-permission", fails(`${API}/orgs/acme`, 403)),
  row("app.installed", "variables-missing", variable("CODEMAN_GITHUB_APP_CLIENT_ID", undefined)),
  row("app.permissions", "enough"),
  row(
    "app.permissions",
    "lacking",
    appWith({
      permissions: {
        contents: "write",
        issues: "read",
        metadata: "read",
        actions: "write",
        workflows: "write",
      },
    }),
    { names: ["issues", "pull_requests"] },
  ),
  row("app.permissions", "no-app", ({ acme }) => void acme.apps.pop()),
  row("app.permissions", "user-account", ({ github }) => github.users.push("acme")),

  row("secrets.present", "present"),
  row("secrets.present", "missing", ({ acme }) => void acme.secrets.splice(0, 1), {
    names: ["CODEMAN_GITHUB_APP_PRIVATE_KEY"],
  }),
  row("secrets.present", "no-permission", ({ acme, failures }) => {
    acme.secrets = [];
    failures[`${REPO}/actions/organization-secrets`] = { status: 403 };
  }),
  row("secrets.present", "cut", ({ acme }) => {
    acme.secrets.unshift(...Array.from({ length: 320 }, (_, at) => `OTHER_${at}`));
  }),
  row("secrets.provider", "present", undefined, { names: ["CODEMAN_OPENROUTER_MANAGEMENT_KEY"] }),
  row("secrets.provider", "missing", ({ acme }) => void acme.secrets.pop()),
  row(
    "secrets.provider",
    "missing",
    settings("provider: runpod-serverless\nendpoint: abc123xyz\nmodel: qwen3\n"),
    { names: ["CODEMAN_RUNPOD_API_KEY", "CODEMAN_RUNPOD_SERVERLESS_KEY"] },
  ),
  row("secrets.provider", "settings-wrong", settings("models: x\n")),

  row("variables.present", "present"),
  row("variables.present", "missing", variable("CODEMAN_SERVICE_ACCOUNT", " "), {
    names: ["CODEMAN_SERVICE_ACCOUNT"],
  }),
  row("variables.present", "missing", ({ app }) => {
    // The repository's own counts, although the organization's is right.
    app.variables.CODEMAN_FIREBASE_PROJECT = "";
  }),
  row("variables.present", "unreachable", ({ acme, failures }) => {
    acme.variables = {};
    failures[`${REPO}/actions/organization-variables`] = "cut";
  }),
  row("variables.provider", "none-needed"),
  row("variables.provider", "present", inSalad()),
  row("variables.provider", "missing", settings(SALAD), {
    names: ["CODEMAN_SALAD_ORGANIZATION", "CODEMAN_SALAD_PROJECT"],
  }),
  row("variables.provider", "settings-wrong", settings("models: x\n")),
  row("variables.form", "well-formed"),
  row("variables.form", "malformed", variable("CODEMAN_WORKLOAD_IDENTITY_PROVIDER", "github"), {
    names: ["CODEMAN_WORKLOAD_IDENTITY_PROVIDER"],
  }),
  row("variables.form", "malformed", variable("CODEMAN_FIREBASE_PROJECT", "Codeman Ops")),
  row("variables.form", "malformed", variable("CODEMAN_SERVICE_ACCOUNT", "codeman")),
  row("variables.form", "malformed", variable("CODEMAN_GITHUB_APP_CLIENT_ID", "my app")),
  row("variables.form", "variables-missing", ({ acme }) => {
    acme.variables = {};
  }),
  row("credentials.plan", "not-affected"),
  row("credentials.plan", "not-affected", ({ app, acme }) => {
    Object.assign(app, { isPrivate: true, secrets: acme.secrets, variables: acme.variables });
  }),
  row("credentials.plan", "plan-unknown", ({ app }) => {
    app.isPrivate = true;
  }),

  row("workflow.files", "present"),
  row("workflow.files", "missing", ({ app }) => void delete app.files[TASK_YML], {
    file: { untrusted: TASK_YML },
  }),
  row("workflow.files", "missing", ({ app }) => void delete app.files[CODEMAN_YML], {
    file: { untrusted: CODEMAN_YML },
  }),
  row(
    "workflow.files",
    "missing-both",
    ({ app }) => {
      app.files = {};
    },
    {},
    { scope: { organization: "acme", repository: "app" } },
  ),
  row("workflow.files", "no-permission", fails(`${REPO}/contents/`, 403)),
  row("workflow.select", "calls-codeman"),
  row("workflow.select", "not-codeman", edit(CODEMAN_YML, "codenergy-dev/codeman/", "acme/copy/")),
  row("workflow.select", "malformed", edit(CODEMAN_YML, "name: Codeman\n", "name: [Codeman\n")),
  row("workflow.select", "older-files", older()),
  row("workflow.select", "older-files", olderRef(COMMIT)),
  row("workflow.pin", "commit", older()),
  row(
    "workflow.pin",
    "no-variable",
    older(({ acme }) => void delete acme.variables.CODEMAN_COMMIT_SHA),
    { names: ["CODEMAN_COMMIT_SHA"] },
  ),
  row("workflow.pin", "variable-ref", older(variable("CODEMAN_COMMIT_SHA", "main"))),
  row("workflow.pin", "ref", olderRef("main"), { ref: { untrusted: "main" } }),
  row(
    "workflow.pin",
    "no-permission",
    older((world) => {
      delete world.acme.variables.CODEMAN_COMMIT_SHA;
      fails(`${REPO}/actions/organization-variables`, 403)?.(world);
    }),
  ),
  row("workflow.same-commit", "same", older()),
  row(
    "workflow.same-commit",
    "different",
    older(({ app }) => {
      app.files[TASK_YML] = olderFiles(4, OTHER)[TASK_YML] as string;
    }),
  ),
  row("workflow.on-main", "on-main", older(), { commit: COMMIT }),
  row("workflow.template", "same", older(), { version: 4, expected: 4 }),
  row(
    "workflow.template",
    "different",
    older(({ commits }) => {
      commits[COMMIT] = { status: "behind", template: template("codeman.yml") };
    }),
    { version: 4, expected: 7 },
  ),
  row(
    "workflow.template",
    "older-files",
    older(({ app, commits }) => {
      const files = Object.fromEntries(
        Object.entries(olderFiles()).map(([name, text]) => [
          name,
          text.replace(/\n +template-version: 4/, ""),
        ]),
      );
      Object.assign(app.files, files);
      commits[COMMIT] = { status: "behind", template: files[CODEMAN_YML] as string };
    }),
  ),
  row("workflow.token", "older-files", older()),
  row("workflow.pipeline", "older-files", older()),
  row("workflow.select", "files-wrong", ({ app }) => void delete app.files[CODEMAN_YML]),
  row("workflow.pin", "commit"),
  row("workflow.pin", "placeholder", edit(TASK_YML, COMMIT, "<codeman-commit-sha>")),
  row("workflow.pin", "pipeline-ref", edit(TASK_YML, COMMIT, "main"), {
    ref: { untrusted: "main" },
  }),
  row("workflow.pin", "ref", edit(CODEMAN_YML, COMMIT, "v1")),
  row("workflow.pin", "files-wrong", ({ app }) => void delete app.files[CODEMAN_YML]),
  row("workflow.same-commit", "same"),
  row("workflow.same-commit", "different", edit(CODEMAN_YML, COMMIT, OTHER)),
  row(
    "workflow.same-commit",
    "elsewhere",
    edit(CODEMAN_YML, "./.github/workflows/codeman-task.yml", `acme/flows/${TASK_YML}@${OTHER}`),
  ),
  row("workflow.on-main", "on-main", undefined, { commit: COMMIT }),
  row("workflow.on-main", "on-main", ({ commits }) => {
    commits[COMMIT] = { status: "identical", template: template("codeman.yml") };
  }),
  ...["ahead", "diverged"].map((status) =>
    row("workflow.on-main", "not-on-main", ({ commits }) => {
      commits[COMMIT] = { status, template: template("codeman.yml") };
    }),
  ),
  row("workflow.on-main", "not-found", ({ commits }) => void delete commits[COMMIT]),
  row("workflow.on-main", "no-commit", edit(CODEMAN_YML, COMMIT, "v1")),
  row(
    "workflow.on-main",
    "limited",
    fails(`${API}/repos/codenergy-dev/codeman/compare/`, 403, { "retry-after": "60" }),
  ),
  row("workflow.template", "same", undefined, { version: 7, expected: 7 }),
  row("workflow.template", "different", edit(CODEMAN_YML, 'version: "7"', 'version: "6"'), {
    version: 6,
    expected: 7,
  }),
  row("workflow.template", "no-version", edit(CODEMAN_YML, 'template-version: "7"', 'x: "7"')),
  row("workflow.template", "unexpected", ({ commits }) => {
    commits[COMMIT] = { status: "behind" };
  }),
  row("workflow.token", "asked"),
  row("workflow.token", "not-asked", edit(CODEMAN_YML, "  id-token: write\n", "")),
  row("workflow.token", "not-asked", edit(CODEMAN_YML, "id-token: write", "id-token: read")),
  row("workflow.token", "not-asked", edit(TASK_YML, "      id-token: write\n", ""), {
    file: { untrusted: TASK_YML },
  }),
  row("workflow.token", "files-wrong", ({ app }) => void delete app.files[CODEMAN_YML]),
  row("workflow.pipeline", "valid"),
  row("workflow.pipeline", "invalid", edit(TASK_YML, "stage: plan", "stage: planned")),
  row(
    "workflow.pipeline",
    "not-called",
    edit(CODEMAN_YML, "./.github/workflows/codeman-task.yml", "./codeman-task.yml"),
  ),
  row(
    "workflow.pipeline",
    "elsewhere",
    edit(CODEMAN_YML, "./.github/workflows/codeman-task.yml", `acme/flows/${TASK_YML}@${OTHER}`),
  ),
  row("workflow.pipeline", "other-version", (world) => {
    edit(TASK_YML, "stage: plan", "stage: planned")?.(world);
    const next = template("codeman.yml").replace('version: "7"', 'version: "8"');
    world.commits[COMMIT] = { status: "behind", template: next };
  }),

  row("settings.organization", "none"),
  row("settings.organization", "valid", shared("max-runs: 3\n")),
  row("settings.organization", "malformed", shared("max-runs: 3\nnothing: here\n"), { line: 2 }),
  row(
    "settings.organization",
    "no-permission",
    fails(`${REPO}/actions/organization-variables`, 403),
  ),
  row("settings.repository", "valid"),
  row("settings.repository", "none", ({ app, acme }) => {
    delete app.files[".codeman/settings.yml"];
    acme.variables.CODEMAN_SETTINGS = "model: anthropic/claude-sonnet-4.5\n";
  }),
  row("settings.repository", "malformed", settings("model: a/b\npool: [acme]\n"), { line: 2 }),
  row("settings.repository", "no-permission", fails(`${REPO}/contents/.codeman/`, 403)),
  row("settings.model", "complete"),
  row("settings.model", "no-model", settings("max-runs: 3\n")),
  row("settings.model", "do-not-fit", settings("model: a/b\nprovider: runpod-pod\n")),
  row("settings.model", "settings-wrong", settings("models: x\n")),
  row("settings.pool", "valid"),
  row("settings.pool", "itself-missing", shared("pool: [beta, gamma]\n")),
  row("settings.pool", "settings-wrong", shared("nothing: here\n")),

  row("backend.database", "ready", undefined, { organizations: marked("acme") }),
  row("backend.database", "missing", (world) => {
    world.database = undefined;
  }),
  row("backend.database", "not-native", (world) => {
    world.database = { type: "DATASTORE_MODE" };
  }),
  row("backend.database", "other-edition", (world) => {
    world.database = { type: "FIRESTORE_NATIVE", databaseEdition: "ENTERPRISE" };
  }),
  row("backend.database", "not-connected", undefined, {}, { connected: ["github"] }),
  row("backend.database", "no-backend", variable("CODEMAN_FIREBASE_PROJECT", undefined)),
  row("backend.database", "other-project", variable("CODEMAN_FIREBASE_PROJECT", "another-project")),
  row(
    "backend.database",
    "other-project",
    variable("CODEMAN_WORKLOAD_IDENTITY_PROVIDER", PROVIDER.replace(/\d+/, "210987654321")),
  ),
  row("backend.database", "refused", ({ google }) => void google.keys.pop()),
  row("backend.rules", "closed"),
  row("backend.rules", "closed", (world) => {
    world.rules =
      "service cloud.firestore { match /a { allow read: if false; /* allow read; */ } }";
  }),
  row("backend.rules", "open", (world) => {
    world.rules = (world.rules as string).replace("if false", "if request.auth != null");
  }),
  row("backend.rules", "open", (world) => {
    world.rules = "service cloud.firestore { match /a { allow read: if false; allow write; } }";
  }),
  row("backend.rules", "open", (world) => {
    // What looks like a comment is in a text, and what follows it is a rule.
    world.rules = "service cloud.firestore { let a = 'https://a'; allow read: if true; }";
  }),
  row("backend.rules", "none", (world) => {
    world.rules = undefined;
  }),
  row("backend.rules", "no-permission", fails("GET firebaserules.googleapis.com", 403)),
  row("backend.role", "only-needed"),
  row("backend.role", "more-roles", (world) => {
    world.bindings[1] = { role: "roles/owner", members: world.bindings[0]?.members };
  }),
  row("backend.role", "more-roles", (world) => {
    world.bindings = [{ role: "roles/editor", members: world.bindings[0]?.members }];
  }),
  row("backend.role", "missing", (world) => void world.bindings.shift()),
  row("backend.role", "other-roles", ({ bindings }) => {
    Object.assign(bindings[0] as object, { condition: { expression: "request.time < x" } });
  }),
  row("backend.role", "no-permission", fails("POST cloudresourcemanager.googleapis.com", 403)),
  row("backend.provider", "ready"),
  row(
    "backend.provider",
    "ready",
    provider({
      oidc: {
        issuerUri: "https://token.actions.githubusercontent.com",
        allowedAudiences: ["other", `https://iam.googleapis.com/${PROVIDER}`],
      },
    }),
  ),
  row("backend.provider", "missing", (world) => {
    world.provider = undefined;
  }),
  row("backend.provider", "missing", (world) => {
    world.pool = undefined;
  }),
  row("backend.provider", "disabled", provider({ disabled: true })),
  row("backend.provider", "disabled", (world) => {
    world.pool = { state: "DELETED" };
  }),
  row("backend.provider", "other-issuer", provider({ oidc: { issuerUri: "https://other" } })),
  row(
    "backend.provider",
    "other-audience",
    provider({
      oidc: {
        issuerUri: "https://token.actions.githubusercontent.com",
        allowedAudiences: ["other"],
      },
    }),
  ),
  row("backend.provider", "unexpected", provider({ state: undefined })),
  row("backend.condition", "admits", undefined, { repositories: marked("acme/app") }),
  row("backend.condition", "none", condition("")),
  row(
    "backend.condition",
    "admits-anyone",
    condition("assertion.job_workflow_ref.startsWith('codenergy-dev/codeman/')"),
  ),
  row(
    "backend.condition",
    "admits-other-jobs",
    condition("assertion.repository_owner_id == '100'"),
  ),
  // The right workflow file, and any job that it calls.
  row(
    "backend.condition",
    "admits-other-jobs",
    condition((world) =>
      world
        .conditionFor("assertion.repository_owner_id == '100'")
        .replace(/ && assertion\.job_workflow_ref.*/, ""),
    ),
  ),
  row(
    "backend.condition",
    "refuses-owner",
    condition((world) => world.conditionFor("assertion.repository_owner_id == '101'")),
  ),
  row(
    "backend.condition",
    "refuses-repository",
    condition((world) =>
      world.conditionFor(
        "assertion.repository_owner_id == '100' && assertion.repository_id in ['1', '2']",
      ),
    ),
  ),
  row("backend.condition", "refuses-workflow", ({ app }) => {
    app.branch = "trunk";
  }),
  row(
    "backend.condition",
    "refuses-job",
    condition(
      "assertion.repository_owner_id == '100' && assertion.job_workflow_ref.startsWith('acme/')",
    ),
  ),
  row("backend.condition", "admits", older()),
  row(
    "backend.condition",
    "admits-other-jobs",
    older(condition("assertion.repository_owner_id == '100'")),
  ),
  row(
    "backend.condition",
    "refuses-older-files",
    older((world) => {
      condition(world.conditionFor("assertion.repository_owner_id == '100'"))?.(world);
    }),
  ),
  row("backend.condition", "files-wrong", ({ app }) => void delete app.files[CODEMAN_YML]),
  row("backend.condition", "refuses", condition("assertion.iss == 'https://other'")),
  row("backend.condition", "unknown-form", condition("assertion.sub.matches('repo:acme/.*')")),
  row("backend.impersonation", "needs-role"),

  row("google.keys", "only-own"),
  row("google.keys", "given-up", accepting([GIVEN_UP]), {
    total: 1,
    ...removalOf("codeman-ops", [GIVEN_UP.kid]),
  }),
  row("google.keys", "others", accepting([STRANGER, STRANGER_TOO]), { total: 2 }),
  row("google.keys", "others", accepting([GIVEN_UP, STRANGER]), { total: 1 }),
  row("google.keys", "not-connected", undefined, {}, { connected: ["github"] }),
  row("google.keys", "refused", ({ google }) => void google.keys.pop()),
  row("google.keys", "no-permission", fails("GET iam.googleapis.com", 403)),
  row(
    "google.keys",
    "unexpected",
    ({ operatorProvider }) => void Object.assign(operatorProvider, { oidc: {} }),
  ),

  row("provider.key", "accepted", undefined, { service: "openrouter" }),
  row("provider.key", "refused", ({ broker }) => {
    broker.services.on("GET openrouter.ai/api/v1/key", { status: 401 });
  }),
  row("provider.key", "not-connected", undefined, {}, { connected: ["github"] }),
  row("provider.key", "other-account", inSalad("other-corp"), { service: "salad" }),
  row("provider.credits", "left"),
  row("provider.credits", "low", (world) => {
    world.credits = { total_credits: 10, total_usage: 9.5 };
  }),
  row("provider.credits", "none", (world) => {
    world.credits = { total_credits: 10, total_usage: 10.2 };
  }),
  row("provider.credits", "none", (world) => {
    world.credits = { total_credits: 10, total_usage: 10 };
  }),
  row("provider.credits", "other-account", inSalad("other-corp")),
  row("provider.credits", "not-visible", inSalad(), { service: "salad" }),
  row("provider.credits", "unexpected", (world) => {
    world.credits = {};
  }),

  ...["pool.list", "pool.app", "pool.backend", "pool.commit"].map((check) =>
    row(check, "same", pool(), { organizations: marked("acme", "beta") }),
  ),
  ...["pool.list", "pool.app", "pool.backend", "pool.commit"].map((check) =>
    row(
      check,
      "not-seen",
      pool(({ github }) => void github.organizations.pop()),
      { organizations: marked("beta") },
    ),
  ),
  row(
    "pool.list",
    "different",
    pool((world) => {
      beta(world).variables.CODEMAN_SETTINGS = "pool: [beta, gamma]";
    }),
  ),
  row(
    "pool.list",
    "different",
    pool((world) => void delete beta(world).variables.CODEMAN_SETTINGS),
  ),
  row(
    "pool.app",
    "different",
    pool((world) => {
      beta(world).variables.CODEMAN_GITHUB_APP_CLIENT_ID = "Iv23liAnotherApp1234";
    }),
  ),
  row(
    "pool.app",
    "same",
    pool((world) => {
      beta(world).variables.CODEMAN_GITHUB_APP_CLIENT_ID = "4242";
    }),
  ),
  row(
    "pool.app",
    "not-everywhere",
    pool((world) => void delete beta(world).variables.CODEMAN_GITHUB_APP_CLIENT_ID),
  ),
  row(
    "pool.backend",
    "different",
    pool((world) => {
      beta(world).variables.CODEMAN_FIREBASE_PROJECT = "another-project";
    }),
  ),
  row(
    "pool.backend",
    "not-everywhere",
    pool((world) => void delete beta(world).variables.CODEMAN_FIREBASE_PROJECT),
  ),
  row(
    "pool.commit",
    "different",
    pool((world) => {
      const files = (beta(world).repositories.site as SetupWorld["app"]).files;
      files[CODEMAN_YML] = template("codeman.yml", OTHER);
    }),
  ),
  row(
    "pool.commit",
    "not-everywhere",
    pool((world) => {
      const files = (beta(world).repositories.site as SetupWorld["app"]).files;
      files[CODEMAN_YML] = template("codeman.yml", "v1");
    }),
  ),
  row("pool.salad", "same", poolInSalad()),
  row(
    "pool.salad",
    "different",
    poolInSalad((world) => {
      beta(world).variables.CODEMAN_SALAD_PROJECT = "other";
    }),
  ),
  row(
    "pool.salad",
    "not-seen",
    poolInSalad(({ github }) => void github.organizations.pop()),
  ),
  row(
    "pool.salad",
    "not-everywhere",
    poolInSalad((world) => void delete beta(world).variables.CODEMAN_SALAD_PROJECT),
  ),
  row("pool.keys", "not-visible", pool()),
];

for (const { check, code, change, values = {}, connected = ALL, scope } of ROWS) {
  const at = ROWS.filter((one) => one.check === check && one.code === code);
  const which = at.length > 1 ? `, ${at.findIndex((one) => one.change === change) + 1}` : "";
  test(`${check}: ${code}${which}`, async (t) => {
    const world = await SetupWorld.start(t, connected, DISCARDED);
    change?.(world);
    const report = await diagnosisOf(world, scope);
    const found = findingsOf(report).filter((one) => one.check === check);
    const match = found.find((one) => one.code === code && hasValues(one, values));
    assert.ok(match, `${check} says ${JSON.stringify(found)}`);
    assert.equal(match.status, CHECKS[check]?.codes[code]?.status ?? "cannot-tell");
    // Its sentence names nothing that the finding lacks.
    for (const [, name = ""] of sentenceOf(match).matchAll(/\{([^}]*)\}/g)) {
      assert.ok(name in match, `${name} is missing in ${JSON.stringify(match)}`);
    }
  });
}

function hasValues(finding: object, values: Record<string, unknown>): boolean {
  return Object.entries(values).every(
    ([name, value]) =>
      JSON.stringify((finding as Record<string, unknown>)[name]) === JSON.stringify(value),
  );
}

const statusOf = ({ check, code }: Row): Status =>
  CHECKS[check]?.codes[code]?.status ?? "cannot-tell";

test("D-1: every code of the catalogue has a case, and so has every reason", () => {
  const cases = new Set(ROWS.map(({ check, code }) => `${check} ${code}`));
  const codes = Object.entries(CHECKS).flatMap(([check, { codes }]) =>
    Object.keys(codes).map((code) => `${check} ${code}`),
  );
  assert.deepEqual(
    codes.filter((code) => !cases.has(code)),
    [],
  );
  const elsewhere = ["locked", "not-checked", "not-found"];
  const reasons = new Set([...ROWS.map(({ code }) => code), ...elsewhere]);
  assert.deepEqual(
    Object.keys(REASONS).filter((reason) => !reasons.has(reason)),
    [],
  );
});

test("D-1: every check has a case that passes, one that fails, and one that cannot tell", () => {
  // What GitHub, Google or a provider shows to nobody, or that has nothing to fail.
  const never: Record<string, readonly Status[]> = {
    "backend.impersonation": ["good", "problem"],
    "pool.keys": ["good", "problem"],
    "credentials.plan": ["problem"],
  };
  for (const check of Object.keys(CHECKS)) {
    const seen = new Set(
      ROWS.filter((one) => one.check === check).map((one) => {
        const status = statusOf(one);
        return status === "warning" ? "problem" : status;
      }),
    );
    const wanted = (["good", "problem", "cannot-tell"] as const).filter(
      (status) => !never[check]?.includes(status),
    );
    assert.deepEqual([...seen].sort(), [...wanted].sort(), check);
  }
});

test("each check names a section of the documentation that exists, and words of a finding", () => {
  const names =
    "names service file line commit ref version expected organizations repositories read total";
  for (const [check, { docs, codes, title, causes }] of Object.entries(CHECKS)) {
    sectionOf(docs);
    assert.ok(title.en && causes.en.endsWith("."), check);
    for (const one of Object.values(codes)) {
      assertNames(one.text.en);
      if (one.docs) sectionOf(one.docs);
      assert.ok(one.causes?.en.endsWith(".") ?? true, check);
    }
  }
  for (const { en } of Object.values(REASONS)) assertNames(en);
  const [start, path = ""] = NOTE.docs.split(/(?=docs\/)/);
  assert.equal(start, "https://github.com/codenergy-dev/codeman/blob/main/");
  sectionOf(path);
  function assertNames(text: string) {
    for (const [, name = ""] of text.matchAll(/\{([^}]*)\}/g)) {
      assert.ok(names.split(" ").includes(name), text);
    }
  }
});

function sectionOf(docs: string): void {
  const [file = "", anchor] = docs.split("#");
  assert.ok(existsSync(file), docs);
  const headings = [...readFileSync(file, "utf8").matchAll(/^#+ (.*)$/gm)].map(([, text = ""]) =>
    text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, "")
      .replaceAll(" ", "-"),
  );
  assert.ok(headings.includes(anchor ?? ""), docs);
}

test("older files that are right give one warning, which says how to upgrade", async (t) => {
  const world = await SetupWorld.start(t);
  older()?.(world);
  const { counts, ...report } = await diagnosisOf(world);
  const others = findingsOf({ counts, ...report }).filter(({ status }) => status !== "good");
  assert.deepEqual(
    others.map(({ check, status }) => `${check} ${status}`),
    [
      "backend.impersonation cannot-tell",
      "workflow.select warning",
      "workflow.token cannot-tell",
      "workflow.pipeline cannot-tell",
    ],
  );
  const { causes, docs } = aboutOf({ check: "workflow.select", code: "older-files" });
  assert.match(causes, /^Nothing fails now/);
  assert.equal(docs, docsAddress("docs/installation/upgrading.md#how-to-upgrade"));
  assert.match(aboutOf({ check: "workflow.select", code: "not-codeman" }).docs, /setup\.md/);
});

test("D-9: a key that this vault gave up is a warning until it is gone, and no other key is", async (t) => {
  const world = await SetupWorld.start(t, undefined, DISCARDED);
  const { google, broker } = world;
  const check = async () => {
    broker.pass(60_000);
    const { result } = await broker.me.ask("doctor.backend", { service: "google" });
    const found = result?.findings as { check: string; code: string; status: string }[];
    return found.filter((one) => one.check === "google.keys");
  };
  google.keys.push(GIVEN_UP, STRANGER);
  const [warning, others, ...more] = await check();
  assert.deepEqual([warning?.status, warning?.code, more], ["warning", "given-up", []]);
  assert.deepEqual(others, {
    check: "google.keys",
    status: "cannot-tell",
    code: "others",
    total: 1,
  });
  // It names no key that the vault never held, and asks Google for nothing but one more read.
  assert.ok(!broker.visible.includes(STRANGER.kid));
  assert.equal(world.google.scopes.length, 1);
  assert.equal(world.google.scopes[0]?.length, 4);
  google.keys.splice(1);
  assert.deepEqual(
    (await check()).map(({ status, code }) => `${status} ${code}`),
    ["good only-own"],
  );
  // The unfinished key is the vault's own too.
  const asked = { service: "google", how: "script", project: "codeman-ops" };
  const { result } = await broker.do("service.replace", asked);
  google.keys.push(keyOf(result));
  assert.deepEqual(
    (await check()).map(({ code }) => code),
    ["only-own"],
  );
});

test("a setup that is right has no problem and no warning, and says what nobody can see", async (t) => {
  const report = await diagnosisOf(await SetupWorld.start(t));
  const others = findingsOf(report).filter(({ status }) => status !== "good");
  assert.deepEqual(
    others.map(({ check }) => check),
    ["backend.impersonation"],
  );
  assert.deepEqual(report.counts, { good: 30, problem: 0, warning: 0, "cannot-tell": 1 });
});

test("every text of the catalogue is in each language, and names the same values", () => {
  const { note } = JSON.parse(readFileSync("src/operator/doctor/catalogue.json", "utf8"));
  const all: [name: string, text: Text | undefined][] = [
    ["note", note.text],
    ...Object.entries(REASONS),
    ...Object.entries(CHECKS).flatMap(([check, { title, causes, codes }]) => [
      [check, title] as [string, Text],
      [`${check} causes`, causes] as [string, Text],
      ...Object.entries(codes).flatMap(([code, one]): [string, Text][] => [
        [`${check} ${code}`, one.text],
        ...(one.causes ? ([[`${check} ${code} causes`, one.causes]] as [string, Text][]) : []),
      ]),
    ]),
  ];
  const names = (text: string) => [...text.matchAll(/\{[^}]*\}/g)].map(String).sort();
  for (const [name, text] of all) {
    assert.deepEqual(Object.keys(text ?? {}), LANGUAGES, name);
    for (const language of LANGUAGES) {
      const one = text?.[language] ?? "";
      assert.ok(one.trim() !== "", `${name} has no ${language}`);
      assert.deepEqual(names(one), names(text?.en ?? ""), `${name} in ${language}`);
    }
  }
});
