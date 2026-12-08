import { byPreference, type KeyPods, keySeats, type Offer } from "./batches.ts";
import type { Started } from "./board.ts";
import { PodRegistry } from "./inference/registry.ts";
import type { Ledger } from "./ledger.ts";
import type { Pool } from "./pool.ts";
import type { Log } from "./runtime/runtime.ts";
import type { WarmPods } from "./settings.ts";
import type { Store } from "./store/store.ts";

/**
 * Admission: what serves a task's run, with the rules `select` forms batches by (docs/runs/
 * batches.md): the offers in the profiles' order, fallback, `warm-pods`, free seats from live
 * pods, the pods `concurrency` still allows and open runs, set-aside providers. `select` admits
 * the first node of each leg as it forms its batches (`exchange` in `board.ts`); a later node of
 * the same run is admitted on demand by its `start` (decision 1 of the plan to run several stages
 * per run), alone. Both read the seats here.
 */

/** The seats of each offer's key, as `select` and a node's `start` read them, at `now`. */
export interface Seats {
  /** The live pods of each key, from the pool's pod registry. */
  pods: ReadonlyMap<
    string,
    KeyPods & { warmPods?: string[] | undefined; held?: boolean | undefined }
  >;
  seats: (offer: Offer) => number;
  unavailable: (offer: Offer) => Date | undefined;
  /** With `warm-pods: first`: the free seats of a key's live pods alone. */
  warm?: (offer: Offer) => number;
  /**
   * Whether the task read for holds a seat on a serving pod of the offer's key, which it joins
   * without another; read only for a team (decision 37 of the team mode plan).
   */
  held?: (offer: Offer) => boolean;
}

/**
 * Reads the seats of `offers`' keys: the pool's live pods, and the organization's open runs of the
 * keys off pods (decision 5 of the plan for limiting concurrent instances of a profile).
 */
export async function readSeats(
  store: Store,
  ledger: Ledger,
  input: {
    pool: Pool;
    offers: readonly Offer[];
    warmPods: WarmPods;
    now: Date;
    log: Log;
    /** A team's task, as the pod registry names its holder: also reads the pods it holds. */
    holder?: string | undefined;
  },
): Promise<Seats> {
  const pods = await new PodRegistry(store, input.pool.id).instances(input.holder);
  const open = await ledger.openRuns(
    input.offers.filter((offer) => !offer.pod).map((offer) => offer.key),
    input.log,
  );
  // A key whose provider had no room lately takes only its live pods' seats (decision 4 of the
  // plan for falling back to the next profile). With `warm-pods: first`, the default, a later
  // profile's live pod with a free seat comes before a new pod of an earlier one (decision 2 of
  // the plan for keeping pods only for runs that will use them).
  const seats = keySeats(pods, input.now, { open, warmFirst: input.warmPods === "first" });
  if (input.holder === undefined) return { pods, ...seats };
  return { pods, ...seats, held: (offer) => offer.pod && pods.get(offer.key)?.held === true };
}

/** Why an offer could not take a task that arrives alone, mid-run. */
export type NodeSkip = { tasks: number; profile?: string | undefined } & (
  | /** It serves several tasks at once, and no live pod of its key has a free seat. */
  { reason: "batch" }
  /** Its key has no free seat (`concurrency`). */
  | { reason: "busy"; instances: number }
  /** Its provider had no room for a pod lately, and its live pods have no free seat. */
  | { reason: "unavailable"; until: Date }
  /**
   * A later profile, `warm`, has a live pod with a free seat, which comes before a new pod of
   * this one (`warm-pods: first`).
   */
  | { reason: "cold"; warm: string | undefined }
);

export type NodeAdmission =
  | { admitted: true; started: Started; pod: boolean; skipped: NodeSkip[] }
  | { admitted: false; skipped: NodeSkip[] };

/**
 * Admits one task, alone, for a node that is due after the first of its leg: the first of its
 * offers, in the profiles' order and from the largest count down, that has a seat for it.
 * - An offer of a count of 1 takes a free seat: of a live pod, or one its `concurrency` allows.
 * - An offer of a larger count takes only a free seat of a live pod of its key: a task arriving
 *   mid-run never forms a new batch alone.
 * - With `warm`, an offer that needs a new pod gives way to a later profile's live pod.
 * Undefined `started.batch`: `open-key` joins a live pod of the key, or creates one.
 */
export function admitNode(number: number, offers: readonly Offer[], seats: Seats): NodeAdmission {
  const live = (offer: Offer) => (offer.pod ? (seats.pods.get(offer.key)?.free ?? 0) : 0);
  // Each offer, in the order a task tries them: its seat, or why it has none.
  const tried = [...offers].sort(byPreference).map((offer) => {
    const at = { tasks: offer.tasks, profile: offer.profile };
    if (offer.tasks > 1) {
      return live(offer) > 0
        ? { offer, cold: false }
        : { offer, why: { ...at, reason: "batch" as const } };
    }
    if (seats.seats(offer) < 1) {
      const until = seats.unavailable(offer);
      return {
        offer,
        why: until
          ? { ...at, reason: "unavailable" as const, until }
          : { ...at, reason: "busy" as const, instances: offer.concurrency?.instances ?? 0 },
      };
    }
    return { offer, cold: offer.pod && live(offer) < 1 };
  });
  const fits = tried.filter((one) => !("why" in one));
  const [first] = fits;
  const reasons = (until: number): NodeSkip[] =>
    tried.slice(0, until).flatMap((one) => ("why" in one && one.why ? [one.why] : []));
  if (!first) return { admitted: false, skipped: reasons(tried.length) };
  // `warm-pods: first`: a fit that needs a new pod gives way to the first fit on a live pod. An
  // offer off pods is no warm pod: it keeps its place after the new pod, as in `select`.
  const warm =
    seats.warm && "cold" in first && first.cold
      ? fits.find((one) => one.offer.pod && "cold" in one && !one.cold)
      : undefined;
  const chosen = warm ?? first;
  // The profiles tried before the chosen one, and why; a larger count of its own is no fallback.
  const skipped = reasons(tried.indexOf(chosen)).filter(
    (skip) => skip.profile !== chosen.offer.profile,
  );
  if (warm) {
    skipped.push({
      tasks: first.offer.tasks,
      profile: first.offer.profile,
      reason: "cold",
      warm: warm.offer.profile,
    });
  }
  return {
    admitted: true,
    pod: chosen.offer.pod,
    started: {
      number,
      size: chosen.offer.tasks,
      key: chosen.offer.key,
      profile: chosen.offer.profile,
    },
    skipped,
  };
}

/** One line per offer a node's admission passed over, or stopped at, in the style of `select`'s. */
export function nodeSkipLines(task: string, stage: string, skipped: readonly NodeSkip[]): string[] {
  const named = (profile: string | undefined) =>
    profile === undefined ? "the top-level settings" : `profile \`${profile}\``;
  const why = (skip: NodeSkip): string => {
    if (skip.reason === "batch") {
      return `it serves ${skip.tasks} tasks at once, and no live pod of its key has a free seat; a task arriving mid-run joins one, and forms no batch alone`;
    }
    if (skip.reason === "busy")
      return `its ${skip.instances} instance(s) are busy (\`concurrency\`)`;
    if (skip.reason === "unavailable") {
      return `its provider had no room for a pod, and is set aside until ${skip.until.toISOString()}`;
    }
    return `${skip.warm === undefined ? "the top-level settings have" : `profile \`${skip.warm}\` has`} a warm pod with a free seat, which comes before a new pod (\`warm-pods\`)`;
  };
  return skipped.map(
    (skip) =>
      `${task}'s ${stage} node skipped ${named(skip.profile)} at ${skip.tasks} task(s): ${why(skip)}.`,
  );
}

/**
 * Admits a team's agents, one after another, each alone with its own stage's offers
 * (docs/tasks/teams.md). `concurrency` counts instances, never agents (decisions 35 and 37 of the
 * team mode plan): the first agent on a key takes a seat as `admitNode` gives it, and the agents
 * after it on the same key join that place, as do agents whose key's serving pod already seats
 * the task (`held`): on a pod, the task holds one seat however many of its agents it serves; off
 * pods, it counts once among the key's open tasks. An agent without a seat does not stop the
 * others.
 */
export function admitMembers(
  number: number,
  agents: readonly { stage: string; offers: readonly Offer[] }[],
  seats: Seats,
): { stage: string; admission: NodeAdmission }[] {
  const joined = new Set<string>();
  const holds = (offer: Offer) => joined.has(offer.key) || (seats.held?.(offer) ?? false);
  const left: Seats = {
    get pods() {
      return new Map(
        [...seats.pods].map(([key, pods]) => [
          key,
          joined.has(key) || pods.held ? { ...pods, free: Math.max(1, pods.free) } : pods,
        ]),
      );
    },
    seats: (offer) => (holds(offer) ? Number.POSITIVE_INFINITY : seats.seats(offer)),
    unavailable: (offer) => (holds(offer) ? undefined : seats.unavailable(offer)),
    ...(seats.warm
      ? {
          warm: (offer: Offer) =>
            holds(offer) && offer.pod ? Number.POSITIVE_INFINITY : (seats.warm?.(offer) ?? 0),
        }
      : {}),
  };
  return agents.map(({ stage, offers }) => {
    const pods = left.pods;
    const admission = admitNode(number, offers, { ...left, pods });
    if (admission.admitted) joined.add(admission.started.key);
    return { stage, admission };
  });
}
