import { type Finding, finding } from "./findings.ts";
import { type Organization, type Setup, sameName } from "./records.ts";
import { appOf } from "./repository.ts";

/**
 * What the organizations of a pool must share, by docs/installation/pool.md#add-an-organization.
 * Their IDs in the backend's condition are in `backend.condition`, which checks each repository.
 */

type OrganizationOf = (login: string) => Organization | undefined;

/** One group of findings for each pool that the organizations declare. */
export function poolFindings(setups: readonly Setup[], organizationOf: OrganizationOf): Finding[] {
  const pools = new Map<string, readonly string[]>();
  for (const { pool } of setups) if (pool && pool.length > 1) pools.set(pool.join("+"), pool);
  return [...pools].flatMap(([id, members]) => {
    const inPool = setups.filter(({ organization }) =>
      members.some((member) => sameName(member, organization)),
    );
    return onePool(id, members, inPool, organizationOf);
  });
}

function onePool(
  id: string,
  members: readonly string[],
  setups: readonly Setup[],
  organizationOf: OrganizationOf,
): Finding[] {
  const about = { organizations: members };
  const unseen = members.filter(
    (member) => !setups.some(({ organization }) => sameName(member, organization)),
  );
  /** Whether the repositories have one value. One without it has a check of its own already. */
  const shared = (check: string, some: readonly Setup[], read: (setup: Setup) => unknown) => {
    const values = new Set(
      some
        .map(read)
        .filter((value) => value !== undefined)
        .map(textOf),
    );
    if (values.size > 1) return finding(check, "different", about);
    if (unseen.length > 0) return finding(check, "not-seen", { organizations: unseen });
    const isWhole = some.every((setup) => read(setup) !== undefined);
    return finding(check, isWhole ? "same" : "not-everywhere", about);
  };
  const onSalad = setups.filter(({ uses }) => uses?.includes("salad"));
  return [
    // An undeclared pool is not the same one, so here it counts.
    shared("pool.list", setups, ({ pool }) => pool?.join("+") ?? `not ${id}`),
    shared("pool.app", setups, ({ client, organization }) => {
      const apps = organizationOf(organization)?.apps;
      const app = client && apps && "value" in apps ? appOf(apps.value, client) : undefined;
      // The variable may have the App's number instead.
      return app?.client || client;
    }),
    shared("pool.backend", setups, ({ backend }) => backend),
    shared("pool.commit", setups, ({ commit }) => commit),
    ...(onSalad.length > 0 ? [shared("pool.salad", onSalad, ({ salad }) => salad)] : []),
    finding("pool.keys", "not-visible", about),
  ];
}

const textOf = (value: unknown) => JSON.stringify(value);
