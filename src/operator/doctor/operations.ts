import type { Fields, Form } from "../forms.ts";
import { LOGIN, pairIn } from "../github.ts";
import type { Argument, Context, Operation } from "../operations.ts";
import { PROVIDERS, type ProviderName } from "../provider-keys.ts";
import { Refusal } from "../refusal.ts";
import type { ServiceName } from "../service-names.ts";
import { checkAccount } from "./accounts.ts";
import { BACKEND_CALLS, checkBackends } from "./backend.ts";
import {
  ACCOUNT,
  FINDINGS,
  type Finding,
  finding,
  MOST_ORGANIZATIONS,
  MOST_REPOSITORIES,
  REPOSITORY,
} from "./findings.ts";
import { appsOf, installations, repositories } from "./github-reads.ts";
import { checkKeys } from "./operator-keys.ts";
import { poolFindings } from "./pools.ts";
import { reading } from "./reasons.ts";
import { Records } from "./records.ts";
import { checkRepository, REPOSITORY_CALLS } from "./repository.ts";

/**
 * The reads of `doctor`. They are safe reads: each reads values, and returns only its verdict on
 * them, with names, counts, versions and commits. One call reads a part, so that a run says how
 * far it went, and `diagnosis.ts` puts them in order. See docs/operator/doctor.md#operations.
 */

const only = (service: ServiceName): Argument => ({ form: { type: "choice", of: [service] } });
const LOGIN_FORM: Argument = { form: { type: "text", max: 100, pattern: LOGIN } };
const NAME_FORM: Argument = { form: { type: "text", max: 100, pattern: /[A-Za-z0-9._-]+/ } };
const list = (of: Form, max: number): Form => ({ type: "list", of, max });
const RETURNS: Fields = { findings: FINDINGS };

function read(
  name: string,
  service: ServiceName | undefined,
  more: Pick<Operation, "arguments" | "returns" | "run">,
): Operation {
  return {
    name,
    class: "safe-read",
    facts: [],
    ...more,
    arguments: { ...(service ? { service: only(service) } : {}), ...more.arguments },
    ...(service ? { target: { service: "service" } } : {}),
  };
}

/** Says whether a whole list was read. */
function listFinding(
  check: string,
  { items, total }: { readonly items: readonly unknown[]; readonly total: number },
  about: Pick<Finding, "organizations"> = {},
): Finding {
  const counts = { read: items.length, total, ...about };
  if (total > items.length) return finding(check, "cut", counts);
  return finding(check, total === 0 ? "none" : "listed", counts);
}

const ORGANIZATIONS = read("doctor.organizations", "github", {
  arguments: {},
  returns: { organizations: list(ACCOUNT, MOST_ORGANIZATIONS), ...RETURNS },
  run: async (context) => {
    const check = "github.organizations";
    if (!pairIn(context.vault.contents)) {
      return { organizations: [], findings: [finding(check, "not-connected")] };
    }
    const listed = await reading(() => installations(context));
    if ("reason" in listed) {
      return { organizations: [], findings: [finding(check, listed.reason)] };
    }
    const records = Records.of(context);
    const { items } = listed.value;
    for (const one of items) records.keepInstallation(one);
    return {
      organizations: items.map(({ login }) => login),
      findings: [listFinding(check, listed.value)],
    };
  },
});

const ORGANIZATION = read("doctor.organization", "github", {
  arguments: { organization: LOGIN_FORM },
  returns: { repositories: list(REPOSITORY, MOST_REPOSITORIES), ...RETURNS },
  run: async (context, args) => {
    const records = Records.of(context);
    const known = records.installation(args.text("organization"));
    if (!known) throw unknownTo("organization", "doctor.organizations");
    const { login } = known;
    context.services.http.needRoom("github", 6);
    const [listed, apps] = await Promise.all([
      reading(() => repositories(context, login, known.installation)),
      known.isUser ? { value: [] } : reading(() => appsOf(context, login)),
    ]);
    const check = "github.repositories";
    const organizations = [login];
    if ("reason" in listed) {
      const findings = [finding(check, listed.reason, { organizations })];
      return { repositories: [], findings };
    }
    const { items } = listed.value;
    records.keepOrganization(context.services, { ...known, apps, repositories: items });
    return {
      repositories: items.map(({ name }) => name),
      findings: [listFinding(check, listed.value, { organizations })],
    };
  },
});

const ONE_REPOSITORY = read("doctor.repository", "github", {
  arguments: { organization: LOGIN_FORM, repository: NAME_FORM },
  returns: {
    /** Missing when it could not be read. */
    codeman: { type: "boolean", optional: true },
    /** The providers that the settings use. Missing when the settings are wrong. */
    uses: { type: "list", of: { type: "choice", of: PROVIDERS }, max: 3, optional: true },
    ...RETURNS,
  },
  run: (context, args) => {
    const records = Records.of(context);
    const organization = records.organization(args.text("organization"));
    const repository = records.repository(args.text("organization"), args.text("repository"));
    if (!organization || !repository) throw unknownTo("repository", "doctor.organization");
    context.services.http.needRoom("github", REPOSITORY_CALLS);
    return checkRepository(context, organization, repository);
  },
});

/** The calls of `doctor.backend` before any backend: two for the token, and one for the keys. */
export const GOOGLE_CALLS = 3;

const BACKEND = read("doctor.backend", "google", {
  arguments: {},
  returns: RETURNS,
  run: async (context) => {
    const { google, http } = context.services;
    const isConnected = google.connected(context) !== undefined;
    if (isConnected) http.needRoom("google", GOOGLE_CALLS + BACKEND_CALLS);
    const reader = isConnected ? await reading(() => google.reader(context)) : undefined;
    const backends = await checkBackends(context, reader);
    return { findings: [...backends, ...(await checkKeys(context, reader))] };
  },
});

const ACCOUNTS: readonly Operation[] = PROVIDERS.map((service: ProviderName) =>
  read("doctor.provider", service, {
    arguments: {},
    returns: RETURNS,
    run: async (context) => ({ findings: await checkAccount(context, service) }),
  }),
);

const POOLS = read("doctor.pools", undefined, {
  arguments: {},
  returns: RETURNS,
  run: (context: Context) => {
    const records = Records.of(context);
    return { findings: poolFindings(records.setups, (login) => records.organization(login)) };
  },
});

function unknownTo(what: string, operation: string): Refusal {
  return new Refusal("failed", `Nothing listed that ${what} lately. Run ${operation} first.`);
}

export const DOCTOR_OPERATIONS: readonly Operation[] = [
  ORGANIZATIONS,
  ORGANIZATION,
  ONE_REPOSITORY,
  BACKEND,
  ...ACCOUNTS,
  POOLS,
];
