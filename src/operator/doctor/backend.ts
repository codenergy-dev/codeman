import { CODEMAN_REPOSITORY } from "../../action.ts";
import { isPlainObject } from "../canonical.ts";
import type { Context } from "../operations.ts";
import { type Claims, type Condition, readCondition, refusedBy, verdictOf } from "./condition.ts";
import { CHECKS, type Finding, finding } from "./findings.ts";
import { type Reading, reading } from "./reasons.ts";
import { type Backend, Records, type Setup } from "./records.ts";

/** The backend that the variables of the repositories name, as Google Cloud says it is. */

/** The most calls that a backend takes. */
export const BACKEND_CALLS = 6;
/** The most backends that one call checks: they share a project, so more than one is rare. */
const MOST_BACKENDS = 3;

const FIRESTORE = "https://firestore.googleapis.com/v1";
const RULES = "https://firebaserules.googleapis.com/v1";
const IAM = "https://iam.googleapis.com/v1";
const PROJECTS = "https://cloudresourcemanager.googleapis.com/v3/projects";

/** Who signs the token of a job of GitHub Actions. */
const ISSUER = "https://token.actions.githubusercontent.com";
const NEEDED_ROLE = "roles/datastore.user";
/** Other roles that also read and write Firestore's documents. */
const WIDER_ROLES = ["roles/owner", "roles/editor", "roles/datastore.owner"];

/** What was read of one backend. */
export interface BackendFacts {
  readonly database: Reading<unknown>;
  /** The text of the rules in force; undefined when none are. */
  readonly rules: Reading<string | undefined>;
  readonly policy: Reading<unknown>;
  readonly pool: Reading<unknown>;
  readonly provider: Reading<unknown>;
}

const BACKEND_CHECKS = Object.keys(CHECKS).filter((name) => name.startsWith("backend."));
const cannotTell = (reason: string, organizations?: readonly string[]) =>
  BACKEND_CHECKS.map((check) => finding(check, reason, organizations ? { organizations } : {}));

/** What reads Google Cloud with the token of this call, which its checks share. */
export type Reader = (url: string, body?: unknown) => Promise<unknown>;

/**
 * Checks each backend that the repositories read so far name. `reader` is undefined when Google
 * Cloud is not connected.
 */
export async function checkBackends(
  context: Context,
  reader: Reading<Reader> | undefined,
): Promise<Finding[]> {
  const { google, http } = context.services;
  const setups = Records.of(context).setups.filter(({ backend }) => backend);
  const own = google.connected(context);
  if (!own || !reader) return cannotTell("not-connected");
  if (setups.length === 0) return cannotTell("no-backend");
  const groups = Map.groupBy(setups, ({ backend }) => JSON.stringify(backend));
  const findings: Finding[] = [];
  let checked = 0;
  for (const group of groups.values()) {
    const backend = group[0]?.backend as Backend;
    const organizations = organizationsOf(group);
    // The service account of the operator reads one project, and its roles are there alone.
    if (backend.project !== own.project || backend.provider.split("/")[1] !== own.number) {
      findings.push(...cannotTell("other-project", organizations));
      continue;
    }
    if (checked === MOST_BACKENDS) {
      findings.push(...cannotTell("not-checked", organizations));
      continue;
    }
    checked += 1;
    http.needRoom("google", BACKEND_CALLS);
    findings.push(
      ...("reason" in reader
        ? cannotTell(reader.reason, organizations)
        : backendFindings(backend, await readBackend(reader.value, backend), group)),
    );
  }
  return findings;
}

/** What the facts of a backend say of it, and of the repositories that use it. */
export function backendFindings(
  backend: Backend,
  facts: BackendFacts,
  setups: readonly Setup[],
): Finding[] {
  const organizations = organizationsOf(setups);
  const about = (check: string, code: string) => finding(check, code, { organizations });
  return [
    about("backend.database", databaseCode(facts.database)),
    about("backend.rules", rulesCode(facts.rules)),
    about("backend.role", roleCode(facts.policy, backend.account)),
    about("backend.provider", providerCode(facts, backend)),
    ...conditionFindings(facts.provider, setups),
    // Who may act as a service account is in its own policy, which none of the operator's roles
    // reads.
    about("backend.impersonation", "needs-role"),
  ];
}

async function readBackend(reader: Reader, { project, provider }: Backend): Promise<BackendFacts> {
  const read = (url: string, body?: unknown) => reading(() => reader(url, body));
  const pool = provider.replace(/\/providers\/.*$/, "");
  const rules = async (): Promise<Reading<string | undefined>> => {
    const release = await read(`${RULES}/projects/${project}/releases/cloud.firestore`);
    if ("reason" in release) {
      return release.reason === "not-found" ? { value: undefined } : release;
    }
    const name = isPlainObject(release.value) ? release.value.rulesetName : undefined;
    // Google gives the name, which becomes a part of an address.
    const known = new RegExp(`^projects/${project}/rulesets/[A-Za-z0-9-]+$`);
    if (typeof name !== "string" || !known.test(name)) return { reason: "unexpected" };
    const ruleset = await read(`${RULES}/${name}`);
    if ("reason" in ruleset) return ruleset;
    const source = isPlainObject(ruleset.value) ? ruleset.value.source : undefined;
    const files = isPlainObject(source) ? source.files : undefined;
    if (!Array.isArray(files) || !files.every((one) => typeof one?.content === "string")) {
      return { reason: "unexpected" };
    }
    return { value: files.map((one) => one.content).join("\n") };
  };
  const [database, inForce, policy, ofPool, ofProvider] = await Promise.all([
    read(`${FIRESTORE}/projects/${project}/databases/(default)`),
    rules(),
    // The version that shows the conditions of the roles.
    read(`${PROJECTS}/${project}:getIamPolicy`, { options: { requestedPolicyVersion: 3 } }),
    read(`${IAM}/${pool}`),
    read(`${IAM}/${provider}`),
  ]);
  return { database, rules: inForce, policy, pool: ofPool, provider: ofProvider };
}

function databaseCode(database: Reading<unknown>): string {
  if ("reason" in database) return database.reason === "not-found" ? "missing" : database.reason;
  if (!isPlainObject(database.value)) return "unexpected";
  const { type, databaseEdition = "STANDARD" } = database.value;
  if (type !== "FIRESTORE_NATIVE") return typeof type === "string" ? "not-native" : "unexpected";
  return databaseEdition === "STANDARD" ? "ready" : "other-edition";
}

/** Whether any statement of the rules may let a client in. */
function rulesCode(rules: Reading<string | undefined>): string {
  if ("reason" in rules) return rules.reason;
  if (rules.value === undefined) return "none";
  // Texts between quotes go with the comments, since one may look like the other.
  const text = rules.value.replace(
    /'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,
    " ",
  );
  if (!/\bservice\s+cloud\.firestore\b/.test(text)) return "unexpected";
  const allowed = [...text.matchAll(/\ballow\b([^;]*)(?:;|$)/g)].map(([, rest = ""]) => rest);
  return allowed.every((rest) => /^[\sa-z,]*:\s*if\s+false\s*$/.test(rest)) ? "closed" : "open";
}

function roleCode(policy: Reading<unknown>, account: string): string {
  if ("reason" in policy) return policy.reason;
  const bindings = isPlainObject(policy.value) ? (policy.value.bindings ?? []) : undefined;
  if (!Array.isArray(bindings) || !bindings.every(isPlainObject)) return "unexpected";
  const member = `serviceAccount:${account}`.toLowerCase();
  const own = bindings.filter(
    ({ members }) =>
      Array.isArray(members) && members.some((one) => String(one).toLowerCase() === member),
  );
  const always = own.filter(({ condition }) => condition === undefined).map(({ role }) => role);
  const isWider = always.some((role) => role !== NEEDED_ROLE);
  if (always.includes(NEEDED_ROLE)) return isWider ? "more-roles" : "only-needed";
  if (always.some((role) => WIDER_ROLES.includes(String(role)))) return "more-roles";
  // A role with a condition, or one of the project's own, may be enough or not.
  return own.length > 0 ? "other-roles" : "missing";
}

function providerCode(
  { pool, provider }: Pick<BackendFacts, "pool" | "provider">,
  backend: Backend,
): string {
  for (const one of [pool, provider]) {
    if ("reason" in one) return one.reason === "not-found" ? "missing" : one.reason;
    if (!isPlainObject(one.value) || typeof one.value.state !== "string") return "unexpected";
    if (one.value.state !== "ACTIVE" || one.value.disabled === true) return "disabled";
  }
  const { oidc } = (provider as { value: Record<string, unknown> }).value;
  if (!isPlainObject(oidc) || oidc.issuerUri !== ISSUER) return "other-issuer";
  const audiences = oidc.allowedAudiences ?? [];
  if (!Array.isArray(audiences)) return "unexpected";
  // Codeman's jobs ask for a token for the provider's own name, the default.
  const own = `https://iam.googleapis.com/${backend.provider}`;
  return audiences.length === 0 || audiences.includes(own) ? "ready" : "other-audience";
}

/** One finding for each thing that the condition does to the repositories. */
function conditionFindings(provider: Reading<unknown>, setups: readonly Setup[]): Finding[] {
  const check = "backend.condition";
  const names = (some: readonly Setup[]) => ({
    repositories: some.map(({ organization, name }) => `${organization}/${name}`),
  });
  const all = (code: string) => [finding(check, code, names(setups))];
  if ("reason" in provider) return all(provider.reason);
  if (!isPlainObject(provider.value)) return all("unexpected");
  const { attributeCondition: text = "", attributeMapping: mapping = {} } = provider.value;
  if (typeof text !== "string" || !isPlainObject(mapping)) return all("unexpected");
  if (text.trim() === "") return all("none");
  const condition = readCondition(text, mapping as Claims);
  if (!condition) return all("unknown-form");
  const byCode = Map.groupBy(setups, (setup) => conditionCode(condition, setup));
  return [...byCode].map(([code, some]) => finding(check, code, names(some)));
}

function conditionCode(condition: Condition, setup: Setup): string {
  const { workflows, isOlder } = setup;
  if (workflows.length === 0) return "files-wrong";
  const own = workflows.map((workflow) => claimsOf(setup, workflow));
  const refused = own.find((claims) => verdictOf(condition, claims) === "refuses");
  if (refused) {
    const code = whatRefuses(refusedBy(condition, refused));
    return isOlder && code === "refuses-job" ? "refuses-older-files" : code;
  }
  if (own.some((claims) => verdictOf(condition, claims) !== "admits")) return "unknown-form";
  const [claims = {}] = own;
  // The numbers of nobody: a condition that admits them admits anyone.
  const stranger = { ...claims, ...strangers(claims) };
  if (verdictOf(condition, stranger) !== "refuses") return "admits-anyone";
  const branch = {
    ...claims,
    workflow_ref: `${claims.repository}/.github/workflows/other.yml@refs/heads/other`,
  };
  const job = {
    ...claims,
    job_workflow_ref: `${claims.repository}/.github/workflows/other.yml@refs/heads/other`,
  };
  // The condition can ask for Codeman's own workflows only once no repository has older files.
  return (isOlder ? [branch] : [branch, job]).some((one) => verdictOf(condition, one) !== "refuses")
    ? "admits-other-jobs"
    : "admits";
}

/** The token of the jobs of a repository, by docs/web/github/openid-connect-reference.md. */
function claimsOf(setup: Setup, workflow: string): Claims {
  const { organization, name, id, ownerId, branch, commit, isOlder } = setup;
  const repository = `${organization}/${name}`;
  const ref = `refs/heads/${branch}`;
  return {
    iss: ISSUER,
    repository,
    repository_id: id,
    repository_owner: organization,
    repository_owner_id: ownerId,
    ref,
    ref_type: "branch",
    workflow_ref: `${repository}/.github/workflows/codeman.yml@${ref}`,
    job_workflow_ref: isOlder
      ? `${repository}/${workflow}@${ref}`
      : `${CODEMAN_REPOSITORY}/.github/workflows/${workflow}@${commit ?? "main"}`,
  };
}

function strangers(claims: Claims): Claims {
  const repository = "somebody/something";
  return {
    repository,
    repository_id: "1",
    repository_owner: "somebody",
    repository_owner_id: "1",
    workflow_ref: (claims.workflow_ref ?? "").replace(/^[^/]+\/[^/]+/, repository),
  };
}

function whatRefuses(claims: readonly string[]): string {
  if (claims.includes("job_workflow_ref")) return "refuses-job";
  if (claims.some((name) => name === "workflow_ref" || name.startsWith("ref"))) {
    return "refuses-workflow";
  }
  if (claims.some((name) => name.startsWith("repository_owner"))) return "refuses-owner";
  return claims.some((name) => name.startsWith("repository")) ? "refuses-repository" : "refuses";
}

function organizationsOf(setups: readonly Setup[]): string[] {
  return [...new Set(setups.map(({ organization }) => organization))].sort();
}
