import type { Clock } from "./clock.ts";
import { Records } from "./doctor/records.ts";
import { GitHub } from "./github.ts";
import { GoogleCloud } from "./google.ts";
import { RETURN_PORTS } from "./loopback.ts";
import type { Context } from "./operations.ts";
import type { Secret } from "./secrets.ts";
import { type Network, ServiceHttp } from "./service-http.ts";
import type { ServiceName } from "./service-names.ts";
import { Timers } from "./timers.ts";
import type { VaultContents } from "./vault.ts";

/** What every broker uses but those of tests. Nothing in `src/operator/` gives another. */
const SYSTEM: Network = { fetch: (...args) => fetch(...args), ports: RETURN_PORTS };

/** Values of a service in the vault, by their names after the service's. Undefined removes one. */
type Values = Readonly<Record<string, string | undefined>>;

export interface Change {
  readonly credentials?: Values;
  readonly settings?: Values;
}

/** What the broker keeps of the services while the vault is unlocked, besides the vault. */
export class Services {
  readonly clock: Clock;
  readonly timers: Timers;
  readonly http: ServiceHttp;
  readonly ports: readonly number[];
  readonly github: GitHub;
  readonly google: GoogleCloud;
  /** What `doctor` read, for the checks that compare repositories. */
  readonly records: Records;
  readonly #contents: () => VaultContents | undefined;
  /** What a service gave, or the vault held, since the unlock, by its value. */
  readonly #passing = new Map<string, { readonly service: ServiceName; readonly name: string }>();
  /** Changes when a check would say something else, without any change of the vault. */
  version = 0;

  constructor(
    clock: Clock,
    contents: () => VaultContents | undefined,
    { fetch, ports }: Network = SYSTEM,
  ) {
    this.clock = clock;
    this.timers = new Timers(clock);
    this.ports = ports;
    this.#contents = contents;
    this.http = new ServiceHttp(fetch, clock, this.timers, (service) => this.#foreign(service));
    this.github = new GitHub(this);
    this.google = new GoogleCloud(this);
    this.records = new Records(clock);
  }

  /** The tokens and the credentials of a moment ago, which no answer may hold either. */
  get passing(): Secret[] {
    return [...this.#passing].map(([value, { name }]) => ({ name, value }));
  }

  /**
   * Remembers a secret that is not in the vault, before anything else is done with it. The name is
   * what takes its place in an answer.
   */
  keep(service: ServiceName, name: string, value: string): void {
    if (!this.#passing.has(value)) {
      this.#passing.set(value, { service, name: fullName(service, name) });
    }
  }

  /** Writes a service's values in the vault, or throws and leaves them as they were. */
  change(context: Context, service: ServiceName, { credentials, settings }: Change): void {
    const { vault } = context;
    const { contents } = vault;
    for (const name of Object.keys(credentials ?? {})) {
      const earlier = contents.credentials[fullName(service, name)];
      if (earlier !== undefined) this.keep(service, name, earlier);
    }
    vault.replaceContents({
      credentials: merged(service, contents.credentials, credentials),
      settings: merged(service, contents.settings, settings),
    });
    context.wrote(vault.generation);
  }

  #foreign(service: ServiceName): string[] {
    const held = Object.entries(this.#contents()?.credentials ?? {});
    return [
      ...held.filter(([name]) => !belongs(service, name)).map(([, value]) => value),
      ...[...this.#passing].filter(([, one]) => one.service !== service).map(([value]) => value),
    ];
  }
}

/** The names of the vault are the service's, or start with it. */
export function fullName(service: ServiceName, name: string): string {
  return name === "" ? service : `${service}.${name}`;
}

export function belongs(service: ServiceName, name: string): boolean {
  return name === service || name.startsWith(`${service}.`);
}

function merged(
  service: ServiceName,
  values: Readonly<Record<string, string>>,
  changes: Values = {},
): Record<string, string> {
  const all: Record<string, string | undefined> = { ...values };
  for (const [name, value] of Object.entries(changes)) all[fullName(service, name)] = value;
  return Object.fromEntries(
    Object.entries(all).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
}
