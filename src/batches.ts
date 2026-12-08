/**
 * How tasks form batches (decisions 10 and 12 of the plan for GPU batches across repositories): a
 * batch is the tasks that run at once with the same resolved settings, as many as the count at
 * which their profile serves them. On a pod, a batch may take tasks of the pool's repositories;
 * on other providers, only the forming repository's. Pure: `src/board.ts` reads and writes what
 * it needs. See docs/runs/batches.md.
 */

/** A count at which a task is served, with the batch key of what serves it there. */
export interface Offer {
  tasks: number;
  /** Undefined when the top level serves it. */
  profile?: string | undefined;
  key: string;
  /**
   * Its profile's place in the list, which a task tries before its count (decision 1 of the plan
   * for falling back to the next profile); absent from older snapshots, which keep the count order.
   */
  place?: number | undefined;
  /** Whether a pod serves it: then tasks of other repositories may complete its batch. */
  pod: boolean;
  /**
   * How many instances of what serves it run at once, and the most tasks one serves; absent from
   * older snapshots, which no cap holds back.
   */
  concurrency?: { instances: number; tasks: number } | undefined;
}

/** A ready task that may join a batch. */
export interface BatchCandidate {
  /** `owner/name`, lowercase. */
  repository: string;
  number: number;
  /** When the board first listed it ready, in milliseconds; this `select`'s time when new. */
  since: number;
  /** Its place in its repository's own order of priority. */
  rank: number;
  offers: readonly Offer[];
  /** Whether it is a task of the forming repository. */
  own: boolean;
}

/** Why an offer that a task tried did not serve it, with the figures that held it back. */
export type SkipReason =
  /** Fewer ready tasks offer its count and key than it takes. */
  | { reason: "ready"; ready: number }
  /** Its key has fewer free seats than it takes (`concurrency`). */
  | { reason: "busy"; instances: number; free: number }
  /** Its provider had no room for a pod lately, and its live pods' seats are too few. */
  | { reason: "unavailable"; until: Date }
  /** It takes more of the forming repository's tasks than the run has places left. */
  | { reason: "places"; places: number }
  /** It takes more of another repository's tasks than that repository may take now. */
  | { reason: "limit"; repository: string; left: number }
  /**
   * The later profile `warm` (undefined: the top level) has a live pod with a free seat, which
   * comes before this one: the first that formed needed a new pod (decision 2 of the plan for
   * keeping pods only for runs that will use them).
   */
  | { reason: "cold"; warm: string | undefined };

/** A profile, or the top level, that a batch's first task passed over, at its smallest count. */
export type Skipped = { tasks: number; profile?: string | undefined } & SkipReason;

/** A batch that formed: its count, key and tasks, in priority order. */
export interface FormedBatch {
  size: number;
  key: string;
  profile?: string | undefined;
  pod: boolean;
  tasks: { repository: string; number: number }[];
  /**
   * The profiles, or the top level, that its first task tried before its own and why each did not
   * serve it, in the order it tried them; absent when none. A larger count of its own profile is
   * left out: a smaller batch is not a fallback.
   */
  skipped?: Skipped[] | undefined;
}

/** A task of the forming repository that no batch can take now, and why. */
export interface Waiting {
  number: number;
  /** The smallest count that serves it, and the profile that does. */
  tasks: number;
  profile?: string | undefined;
  /** How many ready tasks that count and key serve, itself included, and in how many repositories. */
  ready: number;
  repositories: number;
  /**
   * When enough tasks are ready, but the instances of what serves it are all busy: how many it
   * has (`concurrency`).
   */
  busy?: number | undefined;
  /**
   * When enough tasks are ready, but its provider had no room for a pod lately: until when it is
   * set aside (decision 4 of the plan for falling back to the next profile). Then `busy` is absent.
   */
  unavailableUntil?: Date | undefined;
  /**
   * How many other profiles, or the top level, could serve it after that one, and cannot now
   * either (decision 2 of the plan for falling back to the next profile); absent when none.
   */
  others?: number | undefined;
}

export interface Formation {
  batches: FormedBatch[];
  /** The forming repository's tasks that wait for more ready tasks. */
  waiting: Waiting[];
  /** The forming repository's tasks whose stage nothing serves at any count. */
  unserved: number[];
}

/** The live pods of a batch key, as the pod registry counts them (`KeyInstances`). */
export interface KeyPods {
  pods: number;
  /** Their free seats in all. */
  free: number;
  /** Until when the key's provider is taken to have no room for another pod. */
  unavailableUntil?: Date | undefined;
}

/**
 * The free seats of each key, as `formBatches` takes them: on a pod, its live pods' free seats and
 * the pods its `concurrency` still allows, or only the live pods' while its provider had no room
 * lately (decision 4 of the plan for falling back to the next profile); off a pod, its places less
 * its open runs (`open`); unlimited without a cap. With `warmFirst`, also the live pods' free seats
 * alone (`warm`), which a later profile's warm pod is chosen by.
 */
export function keySeats(
  instances: ReadonlyMap<string, KeyPods>,
  now: Date,
  options: { open?: ReadonlyMap<string, number> | undefined; warmFirst: boolean },
): {
  seats: (offer: Offer) => number;
  unavailable: (offer: Offer) => Date | undefined;
  warm?: (offer: Offer) => number;
} {
  const unavailable = (offer: Offer): Date | undefined => {
    const until = offer.pod ? instances.get(offer.key)?.unavailableUntil : undefined;
    return until && until > now ? until : undefined;
  };
  const seats = (offer: Offer): number => {
    const live = instances.get(offer.key) ?? { pods: 0, free: 0 };
    if (offer.pod && unavailable(offer)) return live.free;
    if (!offer.concurrency) return Number.POSITIVE_INFINITY;
    const { instances: most, tasks } = offer.concurrency;
    if (!offer.pod) return most * tasks - (options.open?.get(offer.key) ?? 0);
    return live.free + Math.max(0, most - live.pods) * tasks;
  };
  if (!options.warmFirst) return { seats, unavailable };
  const warm = (offer: Offer): number => (offer.pod ? (instances.get(offer.key)?.free ?? 0) : 0);
  return { seats, unavailable, warm };
}

/**
 * A task's offers in the order it tries them (decision 1 of the plan for falling back to the next
 * profile): by its profile's place in the list, then from the largest count down. Offers without a
 * place, from older snapshots, keep the count order.
 */
export function byPreference(a: Offer, b: Offer): number {
  return (a.place ?? 0) - (b.place ?? 0) || b.tasks - a.tasks;
}

/** Candidates in priority order: oldest `since` first, then by repository, then by rank. */
export function byPriority(a: BatchCandidate, b: BatchCandidate): number {
  return (
    a.since - b.since ||
    (a.repository < b.repository ? -1 : a.repository > b.repository ? 1 : 0) ||
    a.rank - b.rank
  );
}

/**
 * Forms batches: in priority order, the first task that some offer completes takes the first such
 * offer, by its profile's place and then its largest count n (`byPreference`), with the first n
 * tasks that offer the same count and key (choice 25); then the next. A local offer (not on a pod)
 * is completed only by the forming repository's own tasks. The forming repository takes at most
 * `places` tasks in all, and another repository at most `limit(repository)`. A batch of n takes n
 * of its key's free seats, `seats(offer)` before any batch forms, and none forms without them
 * (decision 5 of the plan for limiting concurrent instances of a profile). With `warm`, the free
 * seats of a key's live pods: when the offer a task would take needs a new pod, the first offer of
 * a later profile that its live pods' seats serve comes first (decision 2 of the plan for keeping
 * pods only for runs that will use them). Each batch says why its first task passed over the
 * profiles before its own (`skipped`). Then says which of the forming repository's other tasks
 * wait, or are served by nothing.
 */
export function formBatches(
  candidates: readonly BatchCandidate[],
  options: {
    places: number;
    limit: (repository: string) => number;
    seats?: (offer: Offer) => number;
    /** Until when an offer's provider has no room for a new pod; undefined when it may. */
    unavailable?: (offer: Offer) => Date | undefined;
    /**
     * The free seats of the live pods of an offer's key, before any batch forms; without it, the
     * profiles' order holds whatever pods are live (`warm-pods: in-order`).
     */
    warm?: (offer: Offer) => number;
  },
): Formation {
  const ordered = [...candidates].sort(byPriority);
  const taken = new Set<BatchCandidate>();
  const used = new Map<string, number>();
  const seated = new Map<string, number>();
  const free = (offer: Offer) =>
    (options.seats?.(offer) ?? Number.POSITIVE_INFINITY) - (seated.get(offer.key) ?? 0);
  // The batches formed this time take the live pods' seats first, as `open-key` joins before it
  // creates.
  const warm = options.warm;
  const warmFree = (offer: Offer) =>
    offer.pod && warm ? warm(offer) - (seated.get(offer.key) ?? 0) : 0;
  let places = options.places;
  const offering = (offer: Offer, from: BatchCandidate) =>
    ordered.filter(
      (other) =>
        !taken.has(other) &&
        (offer.pod || (from.own && other.own)) &&
        other.offers.some((one) => one.tasks === offer.tasks && one.key === offer.key),
    );
  /** The tasks an offer takes for a candidate, or why it cannot. */
  const fit = (
    offer: Offer,
    candidate: BatchCandidate,
  ):
    | { tasks: BatchCandidate[]; own: number; counts: Map<string, number> }
    | { why: SkipReason } => {
    const eligible = offering(offer, candidate);
    if (eligible.length < offer.tasks) return { why: { reason: "ready", ready: eligible.length } };
    if (free(offer) < offer.tasks) {
      const until = options.unavailable?.(offer);
      return {
        why: until
          ? { reason: "unavailable", until }
          : {
              reason: "busy",
              instances: offer.concurrency?.instances ?? 0,
              free: Math.max(0, free(offer)),
            },
      };
    }
    const tasks = eligible.slice(0, offer.tasks);
    const own = tasks.filter((task) => task.own).length;
    if (own > places) return { why: { reason: "places", places } };
    const counts = new Map<string, number>();
    for (const task of tasks) {
      if (!task.own) counts.set(task.repository, (counts.get(task.repository) ?? 0) + 1);
    }
    const over = [...counts].find(
      ([repository, count]) => (used.get(repository) ?? 0) + count > options.limit(repository),
    );
    if (over) {
      const [repository] = over;
      const left = Math.max(0, options.limit(repository) - (used.get(repository) ?? 0));
      return { why: { reason: "limit", repository, left } };
    }
    return { tasks, own, counts };
  };
  const batches: FormedBatch[] = [];
  for (const candidate of ordered) {
    if (taken.has(candidate)) continue;
    const offers = [...candidate.offers].sort(byPreference);
    // Why each profile it tried did not serve it: the last, its smallest count, says why.
    const skipped = new Map<string | undefined, Skipped>();
    const skip = (offer: Offer, why: SkipReason) =>
      skipped.set(offer.profile, { profile: offer.profile, tasks: offer.tasks, ...why });
    // The first offer that forms but needs a new pod, while a later profile may have a warm one;
    // and why the profiles after it did not serve, kept only when a warm one does.
    type Fitted = { offer: Offer; fitted: Exclude<ReturnType<typeof fit>, { why: SkipReason }> };
    let cold: Fitted | undefined;
    const after: [Offer, SkipReason][] = [];
    let chosen: Fitted | undefined;
    for (const offer of offers) {
      if (!offer.pod && !candidate.own) continue;
      // Once an offer forms cold, only later profiles may take its place: a smaller count of its
      // own profile is not a fallback.
      if (cold && (offer.place ?? 0) <= (cold.offer.place ?? 0)) continue;
      const fitted = fit(offer, candidate);
      if ("why" in fitted) {
        if (cold) after.push([offer, fitted.why]);
        else skip(offer, fitted.why);
        continue;
      }
      // Only an offer on a pod needs a new one: an earlier profile off pods keeps its place.
      if (warm && warmFree(offer) < offer.tasks && (cold || offer.pod)) {
        if (cold) after.push([offer, { reason: "cold", warm: undefined }]);
        else cold = { offer, fitted };
        continue;
      }
      chosen = { offer, fitted };
      break;
    }
    if (cold && chosen) {
      const profile = chosen.offer.profile;
      skip(cold.offer, { reason: "cold", warm: profile });
      for (const [offer, why] of after) {
        skip(offer, why.reason === "cold" ? { reason: "cold", warm: profile } : why);
      }
    } else if (cold) chosen = cold;
    if (!chosen) continue;
    const { offer } = chosen;
    const { tasks, own, counts } = chosen.fitted;
    for (const task of tasks) taken.add(task);
    for (const [repository, count] of counts) {
      used.set(repository, (used.get(repository) ?? 0) + count);
    }
    places -= own;
    seated.set(offer.key, (seated.get(offer.key) ?? 0) + offer.tasks);
    skipped.delete(offer.profile);
    const passed = [...skipped.values()];
    batches.push({
      size: offer.tasks,
      key: offer.key,
      profile: offer.profile,
      pod: offer.pod,
      tasks: tasks.map(({ repository, number }) => ({ repository, number })),
      ...(passed.length > 0 ? { skipped: passed } : {}),
    });
  }
  const waiting: Waiting[] = [];
  const unserved: number[] = [];
  for (const candidate of ordered) {
    if (!candidate.own || taken.has(candidate)) continue;
    if (candidate.offers.length === 0) {
      unserved.push(candidate.number);
      continue;
    }
    // By place, then from the smallest count up.
    const offers = [...candidate.offers].sort(
      (a, b) => (a.place ?? 0) - (b.place ?? 0) || a.tasks - b.tasks,
    );
    const ready = offers.map((offer) => offering(offer, candidate));
    const complete = offers.flatMap((offer, index) =>
      (ready[index]?.length ?? 0) >= offer.tasks ? [{ offer, index }] : [],
    );
    // A count it could complete now, with free seats, is left for a later run, without a message.
    if (complete.some(({ offer }) => free(offer) >= offer.tasks)) continue;
    const [first] = offers;
    if (!first) continue;
    // Why the profile it prefers cannot serve it, and how many after it cannot either.
    const others = new Set(offers.map((offer) => offer.place)).size - 1;
    const also = others > 0 ? { others } : {};
    const full = complete.find(({ offer }) => offer.place === first.place);
    if (full) {
      const those = ready[full.index] ?? [];
      const until = options.unavailable?.(full.offer);
      waiting.push({
        number: candidate.number,
        tasks: full.offer.tasks,
        profile: full.offer.profile,
        ready: those.length,
        repositories: new Set(those.map((task) => task.repository)).size,
        ...(until ? { unavailableUntil: until } : { busy: full.offer.concurrency?.instances ?? 0 }),
        ...also,
      });
      continue;
    }
    const those = ready[0] ?? [];
    waiting.push({
      number: candidate.number,
      tasks: first.tasks,
      profile: first.profile,
      ready: those.length,
      repositories: new Set(those.map((task) => task.repository)).size,
      ...also,
    });
  }
  return { batches, waiting, unserved };
}
