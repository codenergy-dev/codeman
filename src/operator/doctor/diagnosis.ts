import type { ProviderName } from "../provider-keys.ts";
import { PROVIDERS } from "../provider-keys.ts";
import { Refusal } from "../refusal.ts";
import type { ServiceName } from "../service-names.ts";
import { type Finding, finding, STATUSES, type Status } from "./findings.ts";

/**
 * A whole run of `doctor`: which operations to ask the broker for, in which order, and when to
 * stop. It has no text of its own, so the CLI and the app show the same report. See
 * docs/operator/doctor.md#limits.
 */

/** The most repositories of a run. */
export const MOST_CHECKED = 100;
/** Under the 15 minutes after which the vault locks, which safe reads do not put off. */
export const RUN_MS = 10 * 60_000;
/** A pause before asking again for what the broker had no room for in the minute. */
export const RETRY_MS = 5_000;

/** Text that a service gave, as the broker marks it. */
export interface Untrusted {
  readonly untrusted: string;
}

/** A finding as the broker returns it, with the marks of its texts. */
export type Received = Omit<Finding, "file" | "ref" | "organizations" | "repositories"> & {
  readonly file?: Untrusted;
  readonly ref?: Untrusted;
  readonly organizations?: readonly Untrusted[];
  readonly repositories?: readonly Untrusted[];
};

export interface RepositoryReport {
  readonly repository: Untrusted;
  /** Whether it has a file of Codeman; undefined when that could not be read. */
  readonly codeman?: boolean;
  readonly findings: readonly Received[];
}

export interface OrganizationReport {
  readonly organization: Untrusted;
  readonly findings: readonly Received[];
  readonly repositories: readonly RepositoryReport[];
}

export interface Report {
  readonly counts: Readonly<Record<Status, number>>;
  /** What is not of one organization: the backends, the providers and the pools. */
  readonly findings: readonly Received[];
  readonly organizations: readonly OrganizationReport[];
}

/** What a run may be limited to. A repository has its organization too. */
export interface Scope {
  readonly organization?: string | undefined;
  readonly repository?: string | undefined;
}

type Args = Readonly<Record<string, string>>;

export interface Broker {
  /** Asks for a safe read. It throws a `Refusal`. */
  readonly read: (operation: string, args: Args) => Promise<unknown>;
  readonly pause: (ms: number) => Promise<void>;
  /** Milliseconds, by a clock that never goes back. */
  readonly now: () => number;
  /** Hears of each repository before it is read, since many take minutes. */
  readonly progress?: (organization: string, repository: number, of: number) => void;
}

type OfService = { readonly service?: ServiceName };

interface Listed {
  readonly organizations: readonly Untrusted[];
  readonly findings: readonly Received[];
}

interface OfOrganization {
  readonly repositories: readonly Untrusted[];
  readonly findings: readonly Received[];
}

interface OfRepository {
  readonly codeman?: boolean;
  readonly uses?: readonly ProviderName[];
  readonly findings: readonly Received[];
}

type Answer<T> = { readonly value: T } | { readonly reason: string };

export async function diagnose(broker: Broker, scope: Scope = {}): Promise<Report> {
  const asker = new Asker(broker);
  const findings: Received[] = [];
  const organizations: OrganizationReport[] = [];
  const uses = new Set<ProviderName>();
  const listed = await asker.ask<Listed>("doctor.organizations", { service: "github" });
  const seen = "value" in listed ? listed.value.organizations : [];
  // Without GitHub, nobody knows which providers the settings use, so each is checked.
  const isBlind = "reason" in listed || listed.value.findings.some(isUntold);
  if ("reason" in listed) findings.push(made("github.organizations", listed.reason));
  else findings.push(...listed.value.findings);
  if (isBlind) for (const name of PROVIDERS) uses.add(name);

  const wanted = seen.filter(({ untrusted }) => isSame(untrusted, scope.organization));
  if (wanted.length === 0 && scope.organization !== undefined && !isBlind) {
    const about = { organizations: [marked(scope.organization)] };
    findings.push(made("github.repositories", "unseen-organization", about));
  }
  let left = MOST_CHECKED;
  for (const organization of wanted) {
    const report = await oneOrganization(asker, organization, scope, left);
    left -= report.checked;
    for (const name of report.uses) uses.add(name);
    organizations.push(report.report);
  }

  // These compare the repositories that were read.
  const rest: [check: string, operation: string, args: OfService][] = [
    ["backend.database", "doctor.backend", { service: "google" }],
    ...[...uses].map((service): [string, string, OfService] => [
      "provider.key",
      "doctor.provider",
      { service },
    ]),
    ["pool.list", "doctor.pools", {}],
  ];
  for (const [check, operation, args] of rest) {
    const answer = await asker.ask<Pick<Listed, "findings">>(operation, args);
    if ("value" in answer) findings.push(...answer.value.findings);
    else findings.push(made(check, answer.reason, args));
  }
  return { counts: countsOf(findings, organizations), findings, organizations };
}

async function oneOrganization(
  asker: Asker,
  organization: Untrusted,
  scope: Scope,
  most: number,
): Promise<{ report: OrganizationReport; checked: number; uses: readonly ProviderName[] }> {
  const { untrusted: login } = organization;
  const about = { organizations: [organization] };
  const answer = await asker.ask<OfOrganization>("doctor.organization", {
    service: "github",
    organization: login,
  });
  if ("reason" in answer) {
    const failed = made("github.repositories", answer.reason, about);
    const report = { organization, findings: [failed], repositories: [] };
    return { report, checked: 0, uses: [] };
  }
  const findings = [...answer.value.findings];
  const { repositories: all } = answer.value;
  const wanted = all.filter(({ untrusted }) => isSame(untrusted, scope.repository));
  if (wanted.length === 0 && scope.repository !== undefined && !findings.some(isUntold)) {
    const missing = { ...about, repositories: [marked(`${login}/${scope.repository}`)] };
    findings.push(made("github.repositories", "unseen-repository", missing));
  }
  const repositories: RepositoryReport[] = [];
  const uses: ProviderName[] = [];
  /** Those that nobody read, by the reason. */
  const unread = new Map<string, Untrusted[]>();
  for (const [at, repository] of wanted.entries()) {
    asker.progress(login, at + 1, wanted.length);
    const one =
      at < most
        ? await asker.ask<OfRepository>("doctor.repository", {
            service: "github",
            organization: login,
            repository: repository.untrusted,
          })
        : { reason: "not-checked" };
    if ("reason" in one) {
      unread.set(one.reason, [...(unread.get(one.reason) ?? []), repository]);
      continue;
    }
    const { uses: used = [], codeman, findings: found } = one.value;
    uses.push(...used);
    repositories.push({
      repository,
      ...(codeman === undefined ? {} : { codeman }),
      // A repository without Codeman is not a problem, unless it was asked for.
      findings: codeman === false && scope.repository === undefined ? [] : found,
    });
  }
  for (const [reason, some] of unread) {
    findings.push(made("github.repositories", reason, { ...about, repositories: some }));
  }
  return { report: { organization, findings, repositories }, checked: wanted.length, uses };
}

/** Asks the broker, waiting while it is busy, until the vault locks or the time ends. */
class Asker {
  readonly #broker: Broker;
  readonly #ends: number;
  /** Why nothing more is asked. */
  #stopped: string | undefined;

  constructor(broker: Broker) {
    this.#broker = broker;
    this.#ends = broker.now() + RUN_MS;
  }

  progress(organization: string, repository: number, of: number): void {
    if (!this.#stopped) this.#broker.progress?.(organization, repository, of);
  }

  async ask<T>(operation: string, args: Args): Promise<Answer<T>> {
    for (;;) {
      if (this.#broker.now() >= this.#ends) this.#stopped ??= "not-checked";
      if (this.#stopped) return { reason: this.#stopped };
      try {
        return { value: (await this.#broker.read(operation, args)) as T };
      } catch (error) {
        if (!(error instanceof Refusal)) throw error;
        // `changed` is a sign-in that was renewed or replaced meanwhile.
        if (error.code === "busy" || error.code === "changed") {
          await this.#broker.pause(RETRY_MS);
        } else if (error.code === "locked") {
          this.#stopped = "locked";
        } else {
          return { reason: "unexpected" };
        }
      }
    }
  }
}

const isUntold = ({ status }: Received) => status === "cannot-tell";
/** A finding of the run itself, about names that the broker returned or the person gave. */
function made(
  check: string,
  code: string,
  about: Partial<Pick<Received, "service" | "organizations" | "repositories">> = {},
): Received {
  const { status } = finding(check, code);
  return { check, status, code, ...about };
}

const marked = (untrusted: string): Untrusted => ({ untrusted });

/** Whether a name is the one that was asked for, in GitHub's way. Without one, each is. */
function isSame(name: string, asked: string | undefined): boolean {
  return asked === undefined || name.toLowerCase() === asked.toLowerCase();
}

function countsOf(
  findings: readonly Received[],
  organizations: readonly OrganizationReport[],
): Record<Status, number> {
  const all = [
    ...findings,
    ...organizations.flatMap((one) => [
      ...one.findings,
      ...one.repositories.flatMap((repository) => repository.findings),
    ]),
  ];
  const counted = STATUSES.map((status) => [
    status,
    all.filter((one) => one.status === status).length,
  ]);
  return Object.fromEntries(counted) as Record<Status, number>;
}
