import type { Clock } from "../clock.ts";
import type { Context } from "../operations.ts";
import type { ServiceName } from "../service-names.ts";
import type { Services } from "../services.ts";
import type { Reading } from "./reasons.ts";

/**
 * What the reads of GitHub found, for the checks that compare several repositories: the backend,
 * the pools and the providers. It holds values of variables, so it stays in the broker's memory,
 * and an operation returns only what it concludes from them.
 */

/** Longer than a run of `doctor`, which the vault's lock ends in any case. */
const KEPT_MS = 15 * 60_000;

/** A GitHub App installed on an organization. */
export interface App {
  readonly client: string;
  readonly id: string;
  readonly onAll: boolean;
  readonly suspended: boolean;
  readonly permissions: Readonly<Record<string, string>>;
}

export interface Repository {
  readonly organization: string;
  readonly name: string;
  readonly id: string;
  readonly ownerId: string;
  readonly branch: string;
  readonly isPrivate: boolean;
}

/** Where the operator's own App is installed. */
export interface Installation {
  /** As GitHub writes it, which the backend's condition may compare. */
  readonly login: string;
  readonly installation: number;
  readonly isUser: boolean;
}

export interface Organization extends Installation {
  readonly apps: Reading<readonly App[]>;
  readonly repositories: readonly Repository[];
}

export interface Backend {
  readonly project: string;
  readonly provider: string;
  readonly account: string;
}

/** A repository that uses Codeman. What it lacks, or could not be read, is undefined. */
export interface Setup extends Repository {
  readonly client?: string | undefined;
  readonly backend?: Backend | undefined;
  readonly salad?: { readonly organization: string; readonly project: string } | undefined;
  readonly uses?: readonly ServiceName[] | undefined;
  readonly pool?: readonly string[] | undefined;
  readonly commit?: string | undefined;
  /** Whose jobs reach the backend: Codeman's own workflows, or the repository's when older. */
  readonly workflows: readonly string[];
  readonly isOlder: boolean;
}

/** What GitHub says of a commit of Codeman that a repository pins. */
export interface PinnedCommit {
  readonly place: "on-main" | "not-on-main" | "not-found";
  /** The version of the templates at that commit. */
  readonly version?: number | undefined;
}

type Kept<T> = Map<string, { readonly since: number; readonly value: T }>;

export class Records {
  readonly #clock: Clock;
  /** Whose accounts they are of. Another sign-in, or another project, starts again. */
  #of = "";
  #installations: Kept<Installation> = new Map();
  #organizations: Kept<Organization> = new Map();
  #setups: Kept<Setup> = new Map();
  #commits: Kept<PinnedCommit> = new Map();

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  /** The records of the accounts that the vault reaches now. */
  static of({ vault, services }: Pick<Context, "vault" | "services">): Records {
    const { settings } = vault.contents;
    const names = ["github.client-id", "github.account", "google.project", "google.project-number"];
    services.records.#keepFor(JSON.stringify(names.map((name) => settings[name])));
    return services.records;
  }

  #keepFor(accounts: string): void {
    if (this.#of === accounts) return;
    this.#of = accounts;
    this.#installations = new Map();
    this.#organizations = new Map();
    this.#setups = new Map();
    this.#commits = new Map();
  }

  installation(login: string) {
    return this.#get(this.#installations, login);
  }

  keepInstallation(value: Installation): void {
    this.#put(this.#installations, value.login, value);
  }

  organization(login: string): Organization | undefined {
    return this.#get(this.#organizations, login);
  }

  keepOrganization(services: Services, organization: Organization): void {
    const earlier = this.organization(organization.login);
    this.#put(this.#organizations, organization.login, organization);
    changed(services, earlier, organization);
  }

  repository(organization: string, name: string): Repository | undefined {
    const all = this.organization(organization)?.repositories ?? [];
    return all.find((one) => sameName(one.name, name));
  }

  /** Keeps the setup of a repository, or forgets it when it does not use Codeman anymore. */
  keepSetup(services: Services, { organization, name }: Repository, setup?: Setup): void {
    const key = `${organization}/${name}`;
    const earlier = this.#get(this.#setups, key);
    if (setup) this.#put(this.#setups, key, setup);
    else this.#setups.delete(key.toLowerCase());
    changed(services, earlier, setup);
  }

  /** Every repository read that uses Codeman, and that the operator still sees. */
  get setups(): readonly Setup[] {
    return [...this.#setups.keys()]
      .flatMap((key) => this.#get(this.#setups, key) ?? [])
      .filter(({ organization, name }) => this.repository(organization, name));
  }

  commit(commit: string): PinnedCommit | undefined {
    return this.#get(this.#commits, commit);
  }

  keepCommit(commit: string, value: PinnedCommit): void {
    this.#put(this.#commits, commit, value);
  }

  #get<T>(kept: Kept<T>, name: string): T | undefined {
    const found = kept.get(name.toLowerCase());
    return found && this.#clock.monotonic() - found.since < KEPT_MS ? found.value : undefined;
  }

  #put<T>(kept: Kept<T>, name: string, value: T): void {
    kept.set(name.toLowerCase(), { since: this.#clock.monotonic(), value });
  }
}

/** The checks that compare repositories answer something else then, so no answer is given again. */
function changed(services: Services, earlier: unknown, now: unknown): void {
  if (JSON.stringify(earlier) !== JSON.stringify(now)) services.version += 1;
}

/** GitHub's names are the same in any case. */
export function sameName(one: string, other: string): boolean {
  return one.toLowerCase() === other.toLowerCase();
}
