import { randomBytes } from "node:crypto";
import { type StoredBatch, storedBatch } from "../board.ts";
import { LAYOUT } from "../store/layout.ts";
import type { Fields, Store, StoredDocument, Value } from "../store/store.ts";

/**
 * How long a task holds the right to create the pod of its settings: the provider's call to
 * create it, and the registry's write of its ID. Others wait as long before they take it over.
 */
export const CREATE_LEASE_MS = 5 * 60_000;
/**
 * Attempts of a registry transaction: every task of the organization on the same settings
 * queries the same pods, so tasks that claim at once run theirs again, one after another.
 */
const ATTEMPTS = 20;

/**
 * Where a pod is in the registry: being created (no ID yet), serving its settings' tasks, still
 * held by runs but closed to new ones, or ended.
 */
export type RegistryStatus = "creating" | "serving" | "abandoned" | "ended";

/**
 * The holder of a pool keep lease: no task, but the pool's ready tasks that a batch on the pod's
 * key would take, to which `release-pod` handed the pod over (decision 1 of the plan for keeping
 * pods only for runs that will use them). The first task that joins the pod drops it.
 */
export const POOL_HOLDER = "pool";

/**
 * A task's hold on a pod: `run` while a run of the task is open on it, `keep` while the task
 * keeps it for its next run. It ends at `until`, unless renewed. A pool keep lease is a `keep`
 * lease of `POOL_HOLDER`.
 */
export interface Lease {
  /** The task: `owner/name#7`, lowercase; or `POOL_HOLDER`. */
  holder: string;
  /** The workflow run that took or renewed it. */
  run: string;
  kind: "run" | "keep";
  until: Date;
  /**
   * When a keep lease began: the close of the run that kept the pod, from which `open-key` tells
   * how long the pod waited for the next run (decision 5 of the plan to stop pods nobody uses
   * sooner). Absent from run leases and from older documents.
   */
  from?: Date | undefined;
  /**
   * A team's agent that holds the run lease, by its stage: the agents of one task, in one
   * workflow run, each hold their own, under the task's one seat (decision 35 of the team mode
   * plan). Absent outside teams.
   */
  agent?: string | undefined;
}

/** A pod as the registry holds it (docs/inference/pods.md). */
export interface RegisteredPod {
  /** The document's ID: the nonce of the pod's admin token, drawn before the pod exists. */
  nonce: string;
  /** The hash of the settings it serves; tasks with the same share it. */
  settings: string;
  status: RegistryStatus;
  /** Whether the registry holds it: until it ends. */
  live: boolean;
  /** The provider's ID of the pod, once created. */
  pod: string | undefined;
  createdAt: Date | undefined;
  pricePerSecond: number | undefined;
  /** While creating: when the creator's lease ends. */
  creatingUntil: Date | undefined;
  /** Every task's lease, expired ones included, until the pod ends. */
  leases: Lease[];
  /** The tasks that joined the pod, in order: a task's seat is its position, from 1. */
  seats: string[];
  /** The fingerprint of the GPU account that runs it; undefined in tests and older documents. */
  account: string | undefined;
  /** How many runs it serves at once; undefined: no limit, as before batches. */
  capacity: number | undefined;
  /** The batch of the task that created it, whose tasks it waits for. */
  batch: string | undefined;
  /**
   * The batch key of the task that created it, whose instances count together; undefined on
   * older documents, which no cap counts.
   */
  key: string | undefined;
  /** Why it ended, and when, once it did. */
  reason: string | undefined;
  endedAt?: Date | undefined;
}

/** The settings a pod serves, as its document shows them; `settings` is their hash. */
export interface PodDescription {
  settings: string;
  model: string;
  gpuType: string;
  image: string;
  reuse: string;
  /** The GPU cloud that runs and bills the pod: `runpod`. */
  provider: string;
  /**
   * The fingerprint of the GPU account (decision 15 of the plan for GPU batches across
   * repositories): a task joins only pods of its own account.
   */
  account?: string;
  /** The organization of the task that creates it. */
  organization?: string;
  /** How many runs it serves at once: its parallel requests (decision 13). */
  capacity?: number;
  /** The task's batch. */
  batch?: string;
  /** The task's batch key (decision 3 of the plan for limiting concurrent instances of a profile). */
  key?: string;
  /**
   * The manifest of the services it runs beside its model: its group's generators, and whether
   * they swap with the model (decisions 5 and 6 of the plan for generators); absent without any.
   * Its settings hash covers the generators; it is for audits, and never read back.
   */
  manifest?: Fields;
  /**
   * What the pod runs, by URL and digest, and the release policy's check of it (decision 6 of the
   * plan to start pods from official engine images); absent from older documents, and never read
   * back: it is for audits.
   */
  resolution?: Fields;
}

/**
 * What a claim found: a pod to join, with the task's lease and seat written; another task's
 * creation lease to wait for; the creation lease, now the task's; or no room, with as many live
 * pods of the task's key as its `concurrency` allows.
 */
export type Claim =
  | {
      kind: "join";
      pod: RegisteredPod;
      seat: number;
      /**
       * The keep lease the join replaced: the task's own, else the pool's that it dropped; none
       * when neither held the pod.
       */
      kept?: Lease | undefined;
    }
  | { kind: "wait"; pod: RegisteredPod }
  | { kind: "create"; pod: RegisteredPod; seat: number }
  | { kind: "full"; pods: number };

/** The live pods of a batch key, and their free seats in all. */
export interface KeyInstances {
  pods: number;
  /** Infinite when one of them has no capacity, as before batches. */
  free: number;
  /**
   * Until when the provider is taken to have no room for another pod of the key: a pod of it
   * ended unavailable within `UNAVAILABLE_MINUTES` (decision 4 of the plan for falling back to the
   * next profile). Its live pods' seats stay free.
   */
  unavailableUntil?: Date | undefined;
  /** The provider's IDs of its live pods that have a free seat, for the logs; absent when none. */
  warmPods?: string[] | undefined;
  /**
   * Whether the task `instances` was asked about holds a seat on a serving pod of the key, which
   * it joins without another (`claim`): as a team's later agents do (decision 37 of the team
   * mode plan).
   */
  held?: boolean | undefined;
}

/**
 * The start of the registry's reason for a pod the provider had no room for, before why: `select`
 * creates no other pod of its key for `UNAVAILABLE_MINUTES`, and the tasks that joined it fall
 * back too (decision 4 of the plan for falling back to the next profile).
 */
export const UNAVAILABLE = "unavailable: ";
/** How long a key stays without new pods once one ended unavailable. */
export const UNAVAILABLE_MINUTES = 15;

/** What a transaction changes in a live pod: its leases, its status, or its end, and why. */
export interface Change {
  leases?: Lease[];
  status?: "abandoned";
  end?: string;
}

/**
 * What a task's leave left: whether it ended the pod, or handed it over to the pool with a pool
 * keep lease, and the tasks that still hold it.
 */
export interface Left {
  ended: boolean;
  handedOver: boolean;
  holders: string[];
  pod: RegisteredPod | undefined;
}

/**
 * Codeman's pod registry, in the store (decision 1 of the pod registry plan): a document per pod,
 * which the tasks of a pool's repositories with the same settings find, join or create in
 * transactions, and on which each holds a lease. A pod no lease holds is ended; the job that
 * ends it terminates it. See docs/inference/pods.md.
 */
export class PodRegistry {
  readonly #store: Store;
  /** The pool's ID, whose registry this is. */
  readonly #pool: string;
  readonly #now: () => Date;

  constructor(store: Store, pool: string, now: () => Date = () => new Date()) {
    this.#store = store;
    this.#pool = pool;
    this.#now = now;
  }

  /**
   * Finds the pod of `description`'s settings for the task `holder` of workflow run `run`: joins
   * the oldest serving one that has room, with a run lease; waits for another task's unexpired
   * creation lease on a pod that will have room; or takes the creation lease, with a run lease. A
   * creation lease that expired ends, so the task takes it over. A pod has room while its
   * unexpired run leases and the tasks its batch reserved that have not joined are fewer than
   * its capacity; a task of its batch always has room (decision 13 of the plan for GPU batches
   * across repositories). The run lease lasts `leaseMs`, as long as the run's reservation. With
   * `instances`, it creates no pod while the live pods of `description.key` are that many
   * (decision 4 of the plan for limiting concurrent instances of a profile): it finds them full.
   */
  claim(
    description: PodDescription,
    holder: string,
    run: string,
    leaseMs: number,
  ): Promise<Exclude<Claim, { kind: "full" }>>;
  claim(
    description: PodDescription,
    holder: string,
    run: string,
    leaseMs: number,
    instances: number | undefined,
    agent?: string,
  ): Promise<Claim>;
  claim(
    description: PodDescription,
    holder: string,
    run: string,
    leaseMs: number,
    instances?: number,
    agent?: string,
  ): Promise<Claim> {
    return this.#store.transaction(
      async (tx) => {
        const now = this.#now();
        const pods = (
          await tx.query(LAYOUT.pods(this.#pool), {
            where: [
              { field: "settings", op: "==", value: description.settings },
              { field: "live", op: "==", value: true },
            ],
          })
        )
          .map(registered)
          .filter((pod) => sameAccount(pod.account, description.account))
          .sort(byAge);
        const hasRoom = async (pod: RegisteredPod): Promise<boolean> => {
          if (pod.capacity === undefined || pod.seats.includes(holder)) return true;
          if (description.batch !== undefined && pod.batch === description.batch) return true;
          const document = pod.batch
            ? await tx.get(LAYOUT.batch(this.#pool, pod.batch))
            : undefined;
          return seatsLeft(pod, document ? storedBatch(document) : undefined, now, holder) > 0;
        };
        const lease: Lease = {
          holder,
          run,
          kind: "run",
          until: new Date(now.getTime() + leaseMs),
          ...(agent === undefined ? {} : { agent }),
        };
        for (const stale of pods) {
          if (stale.status !== "creating" || (stale.creatingUntil ?? now) > now) continue;
          tx.write({
            op: "set",
            path: this.#path(stale.nonce),
            fields: ended(now, "its creation lease expired"),
            merge: true,
          });
        }
        let serving: RegisteredPod | undefined;
        for (const pod of pods) {
          if (pod.status === "serving" && (await hasRoom(pod))) {
            serving = pod;
            break;
          }
        }
        if (serving) {
          const seats = serving.seats.includes(holder) ? serving.seats : [...serving.seats, holder];
          // A task that joins drops the pool's keep lease: the pod waits for a taker no more. Its
          // own lease is replaced, but for its team's other agents' in this workflow run.
          const keeps = serving.leases.filter((one) => one.kind === "keep");
          const kept =
            keeps.find((one) => one.holder === holder) ??
            keeps.find((one) => one.holder === POOL_HOLDER);
          const leases = [
            ...serving.leases.filter(
              (one) =>
                one.holder !== POOL_HOLDER && (one.holder !== holder || sibling(one, run, agent)),
            ),
            lease,
          ];
          tx.write({
            op: "set",
            path: this.#path(serving.nonce),
            fields: { leases: leases.map(leaseFields), seats },
            merge: true,
          });
          return {
            kind: "join",
            pod: { ...serving, leases, seats },
            seat: seats.indexOf(holder) + 1,
            ...(kept ? { kept } : {}),
          };
        }
        for (const pod of pods) {
          if (pod.status !== "creating" || (pod.creatingUntil ?? now) <= now) continue;
          if (await hasRoom(pod)) return { kind: "wait", pod };
        }
        if (instances !== undefined && description.key !== undefined) {
          const ofKey = (
            await tx.query(LAYOUT.pods(this.#pool), {
              where: [
                { field: "key", op: "==", value: description.key },
                { field: "live", op: "==", value: true },
              ],
            })
          )
            .map(registered)
            .filter((pod) => sameAccount(pod.account, description.account) && holds(pod, now));
          if (ofKey.length >= instances) return { kind: "full", pods: ofKey.length };
        }
        const pod: RegisteredPod = {
          nonce: randomBytes(16).toString("hex"),
          settings: description.settings,
          status: "creating",
          live: true,
          pod: undefined,
          createdAt: undefined,
          pricePerSecond: undefined,
          creatingUntil: new Date(now.getTime() + CREATE_LEASE_MS),
          leases: [lease],
          seats: [holder],
          account: description.account,
          capacity: description.capacity,
          batch: description.batch,
          key: description.key,
          reason: undefined,
        };
        tx.write({
          op: "create",
          path: this.#path(pod.nonce),
          fields: {
            ...description,
            status: pod.status,
            live: true,
            claimedAt: now,
            claimedBy: holder,
            creatingUntil: pod.creatingUntil ?? null,
            leases: pod.leases.map(leaseFields),
            seats: pod.seats,
          },
        });
        return { kind: "create", pod, seat: 1 };
      },
      { attempts: ATTEMPTS },
    );
  }

  /**
   * The creator's pod exists: it serves its settings' tasks from now on. Undefined when the
   * creation lease ended meanwhile, and another task took it: the creator's pod is then extra.
   */
  register(
    nonce: string,
    created: { pod: string; createdAt: Date; pricePerSecond: number },
  ): Promise<RegisteredPod | undefined> {
    return this.#store.transaction(
      async (tx) => {
        const document = await tx.get(this.#path(nonce));
        const pod = document && registered(document);
        if (!pod?.live || pod.status !== "creating") return undefined;
        tx.write({
          op: "set",
          path: this.#path(nonce),
          fields: { status: "serving", ...created, creatingUntil: null },
          merge: true,
        });
        return { ...pod, status: "serving" as const, ...created, creatingUntil: undefined };
      },
      { attempts: ATTEMPTS },
    );
  }

  /**
   * The creator replaces its serving pod `pod`, whose gateway has not answered in time, with a new
   * one (decisions 29 and 32 of the plan for generators): the pod is being created again, under a new creation lease, so
   * no sweep terminates the new pod before `register` names it, nor the old one meanwhile, and new
   * tasks wait for it; its leases and seats stay. False when the pod is no longer live and serving
   * with that ID.
   */
  replacing(nonce: string, pod: string): Promise<boolean> {
    return this.#store.transaction(
      async (tx) => {
        const document = await tx.get(this.#path(nonce));
        const current = document && registered(document);
        if (!current?.live || current.status !== "serving" || current.pod !== pod) return false;
        tx.write({
          op: "set",
          path: this.#path(nonce),
          fields: {
            status: "creating",
            creatingUntil: new Date(this.#now().getTime() + CREATE_LEASE_MS),
          },
          merge: true,
        });
        return true;
      },
      { attempts: ATTEMPTS },
    );
  }

  /**
   * The task leaves the pod: its lease becomes a keep lease until `keepUntil`, or ends; with
   * `onlyKeep`, only a keep lease ends, never a run's. With `abandon`, no task joins the pod any
   * more. When no unexpired lease remains, the pod ends, and the caller terminates it; unless
   * `poolKeepUntil` hands a serving pod over to the pool's ready tasks, with a pool keep lease
   * until then (decision 1 of the plan for keeping pods only for runs that will use them).
   */
  async leave(
    nonce: string,
    holder: string,
    options: {
      keepUntil?: Date | undefined;
      abandon?: boolean;
      onlyKeep?: boolean;
      poolKeepUntil?: Date | undefined;
      /** A team's agent, whose run lease alone ends: its task's other agents keep theirs. */
      agent?: string | undefined;
    } = {},
  ): Promise<Left> {
    let handedOver = false;
    const { pod, change } = await this.change(nonce, (current, now) => {
      handedOver = false;
      const mine =
        current.leases.find((one) => one.holder === holder && one.agent === options.agent) ??
        current.leases.find((one) => one.holder === holder);
      let leases = current.leases;
      if (options.onlyKeep) {
        leases = leases.filter((one) => one.holder !== holder || one.kind !== "keep");
      } else {
        // A team's agent leaves its own run lease; its task's other agents still run. Outside
        // teams, a task holds one lease, which ends.
        const others = leases.filter(
          (one) =>
            one.holder === holder &&
            one.kind === "run" &&
            options.agent !== undefined &&
            one.agent !== undefined &&
            one.agent !== options.agent,
        );
        leases = [...leases.filter((one) => one.holder !== holder), ...others];
        if (options.keepUntil) {
          leases.push({
            holder,
            run: mine?.run ?? "",
            kind: "keep",
            until: options.keepUntil,
            from: now,
          });
        } else if (options.agent !== undefined) {
          // The task's keep lease, from an agent of its team that left before, stays.
          leases.push(
            ...current.leases.filter((one) => one.holder === holder && one.kind === "keep"),
          );
        }
      }
      if (current.status !== "creating" && heldBy(leases, now).length === 0) {
        if (current.status === "serving" && options.poolKeepUntil) {
          handedOver = true;
          const kept: Lease = {
            holder: POOL_HOLDER,
            run: mine?.run ?? "",
            kind: "keep",
            until: options.poolKeepUntil,
            from: now,
          };
          return { leases: [...leases.filter((one) => one.holder !== POOL_HOLDER), kept] };
        }
        return { leases, end: "no run uses it and no task keeps it" };
      }
      return {
        leases,
        ...(options.abandon && current.status === "serving"
          ? { status: "abandoned" as const }
          : {}),
      };
    });
    return {
      ended: change?.end !== undefined,
      handedOver: handedOver && change !== undefined,
      holders: pod?.live ? heldBy(pod.leases, this.#now()) : [],
      pod,
    };
  }

  /** A pod of the registry, live or not; undefined when it has no document. */
  async pod(nonce: string): Promise<RegisteredPod | undefined> {
    const document = await this.#store.get(this.#path(nonce));
    return document ? registered(document) : undefined;
  }

  /** Ends the pod, such as one that did not serve its model: no task holds it any more. */
  async end(nonce: string, reason: string): Promise<void> {
    await this.change(nonce, () => ({ end: reason }));
  }

  /**
   * The pool's pods that the registry holds, oldest first; with `account`, only that GPU
   * account's, which its key can see and terminate.
   */
  async live(account?: string): Promise<RegisteredPod[]> {
    const documents = await this.#store.query(LAYOUT.pods(this.#pool), {
      where: [{ field: "live", op: "==", value: true }],
    });
    return documents
      .map(registered)
      .filter((pod) => sameAccount(pod.account, account))
      .sort(byAge);
  }

  /**
   * The live pods of each batch key, of every account, and their free seats (decision 5 of the
   * plan for limiting concurrent instances of a profile): what `select` holds tasks back by; and
   * the keys whose provider had no room lately (decision 4 of the plan for falling back to the
   * next profile). A pod whose leases all expired counts for nothing: the next `open-key`'s
   * sweep ends it (decision 4 of the plan for keeping pods only for runs that will use them). A
   * read, not a claim: `open-key` checks again. With `holder`, also the keys of the pods where
   * that task holds a seat (`held`).
   */
  async instances(holder?: string): Promise<Map<string, KeyInstances>> {
    const now = this.#now();
    const counted = new Map<string, KeyInstances>();
    const batches = new Map<string, Promise<StoredBatch | undefined>>();
    const batchOf = (id: string) => {
      let read = batches.get(id);
      if (!read) {
        read = this.#store
          .get(LAYOUT.batch(this.#pool, id))
          .then((document) => (document ? storedBatch(document) : undefined));
        batches.set(id, read);
      }
      return read;
    };
    for (const pod of await this.live()) {
      if (pod.key === undefined || !holds(pod, now)) continue;
      if (pod.status !== "creating" && heldBy(pod.leases, now).length === 0) continue;
      const free =
        pod.status === "abandoned"
          ? 0
          : seatsLeft(pod, pod.batch ? await batchOf(pod.batch) : undefined, now);
      const before = counted.get(pod.key) ?? { pods: 0, free: 0 };
      const warmPods = [...(before.warmPods ?? []), ...(free > 0 && pod.pod ? [pod.pod] : [])];
      // As `claim` lets a task join: a serving pod whose seats name it.
      const held = holder !== undefined && pod.status === "serving" && pod.seats.includes(holder);
      counted.set(pod.key, {
        ...before,
        pods: before.pods + 1,
        free: before.free + free,
        ...(warmPods.length > 0 ? { warmPods } : {}),
        ...(before.held || held ? { held: true } : {}),
      });
    }
    const since = new Date(now.getTime() - UNAVAILABLE_MINUTES * 60_000);
    const ended = await this.#store.query(LAYOUT.pods(this.#pool), {
      where: [{ field: "endedAt", op: ">", value: since }],
    });
    for (const pod of ended.map(registered)) {
      if (pod.key === undefined || !pod.endedAt || !pod.reason?.startsWith(UNAVAILABLE)) continue;
      const until = new Date(pod.endedAt.getTime() + UNAVAILABLE_MINUTES * 60_000);
      const before = counted.get(pod.key) ?? { pods: 0, free: 0 };
      if (before.unavailableUntil && before.unavailableUntil >= until) continue;
      counted.set(pod.key, { ...before, unavailableUntil: until });
    }
    return counted;
  }

  /**
   * Changes a live pod as `decide` says, in a transaction that reads it again: nothing when it
   * returns undefined, or when the pod is no longer live. Returns the pod as it is now.
   */
  change(
    nonce: string,
    decide: (pod: RegisteredPod, now: Date) => Change | undefined,
  ): Promise<{ pod: RegisteredPod | undefined; change: Change | undefined }> {
    return this.#store.transaction(
      async (tx) => {
        const document = await tx.get(this.#path(nonce));
        const pod = document && registered(document);
        if (!pod?.live) return { pod, change: undefined };
        const now = this.#now();
        const change = decide(pod, now);
        if (!change) return { pod, change };
        const leases = change.leases ?? pod.leases;
        const status = change.end ? "ended" : (change.status ?? pod.status);
        tx.write({
          op: "set",
          path: this.#path(nonce),
          fields: {
            leases: leases.map(leaseFields),
            ...(change.end ? ended(now, change.end) : { status }),
          },
          merge: true,
        });
        return { pod: { ...pod, leases, status, live: !change.end }, change };
      },
      { attempts: ATTEMPTS },
    );
  }

  #path(nonce: string): string {
    return LAYOUT.pod(this.#pool, nonce);
  }
}

/**
 * Whether a pod runs on the account: documents always name it, but tests may leave it out on
 * either side.
 */
function sameAccount(pod: string | undefined, account: string | undefined): boolean {
  return pod === undefined || account === undefined || pod === account;
}

/**
 * Whether a live pod counts as an instance at `now`: serving, abandoned, which still bills, or
 * being created under a creation lease that has not expired.
 */
function holds(pod: RegisteredPod, now: Date): boolean {
  return pod.status !== "creating" || (pod.creatingUntil ?? now) > now;
}

/**
 * The runs a pod can still take: its capacity, less its unexpired run leases and the tasks its
 * batch reserved that have not joined, other than `holder`'s. Infinite without a capacity.
 */
export function seatsLeft(
  pod: RegisteredPod,
  batch: StoredBatch | undefined,
  now: Date,
  holder?: string,
): number {
  if (pod.capacity === undefined) return Number.POSITIVE_INFINITY;
  const runs = new Set(
    pod.leases
      .filter((one) => one.kind === "run" && one.until > now && one.holder !== holder)
      .map((one) => one.holder),
  );
  let pending = 0;
  for (const member of batch?.members ?? []) {
    const of = `${member.repository}#${member.number}`;
    if (member.status === "dropped" || of === holder) continue;
    if (!pod.seats.includes(of) && !runs.has(of)) pending++;
  }
  return Math.max(0, pod.capacity - runs.size - pending);
}

/** The holders of the leases that have not expired at `now`. */
export function heldBy(leases: readonly Lease[], now: Date): string[] {
  return [...new Set(leases.filter((one) => one.until > now).map((one) => one.holder))];
}

/** The fields of a pod that ends now. */
function ended(now: Date, reason: string): Fields {
  return { status: "ended", live: false, endedAt: now, reason, creatingUntil: null };
}

function leaseFields(lease: Lease): Value {
  return {
    holder: lease.holder,
    run: lease.run,
    kind: lease.kind,
    until: lease.until,
    ...(lease.from === undefined ? {} : { from: lease.from }),
    ...(lease.agent === undefined ? {} : { agent: lease.agent }),
  };
}

/**
 * Whether `lease` is the run lease of another agent of the same team as `agent`, in workflow run
 * `run`: one the claim keeps, so the task's agents each hold their own under its one seat.
 */
function sibling(lease: Lease, run: string, agent: string | undefined): boolean {
  return (
    agent !== undefined &&
    lease.kind === "run" &&
    lease.run === run &&
    lease.agent !== undefined &&
    lease.agent !== agent
  );
}

/** Pods from the oldest: by creation, then by claim; every task picks the same first. */
function byAge(a: RegisteredPod, b: RegisteredPod): number {
  const time = (pod: RegisteredPod) => pod.createdAt?.getTime() ?? Number.POSITIVE_INFINITY;
  return time(a) - time(b) || (a.nonce < b.nonce ? -1 : a.nonce > b.nonce ? 1 : 0);
}

/** A pod's document as the registry reads it; missing fields read as empty. */
export function registered(document: StoredDocument): RegisteredPod {
  const { fields } = document;
  const text = (value: unknown) => (typeof value === "string" && value !== "" ? value : undefined);
  const date = (value: unknown) => (value instanceof Date ? value : undefined);
  const statuses: readonly string[] = ["creating", "serving", "abandoned", "ended"];
  const status = text(fields.status) ?? "ended";
  const leases = (Array.isArray(fields.leases) ? fields.leases : []).flatMap((value): Lease[] => {
    const lease = value as Record<string, unknown> | null;
    const holder = text(lease?.holder);
    const until = date(lease?.until);
    if (!holder || !until) return [];
    const agent = text(lease?.agent);
    const from = date(lease?.from);
    return [
      {
        holder,
        run: text(lease?.run) ?? "",
        kind: lease?.kind === "keep" ? "keep" : "run",
        until,
        ...(from === undefined ? {} : { from }),
        ...(agent === undefined ? {} : { agent }),
      },
    ];
  });
  const price = fields.pricePerSecond;
  const capacity = fields.capacity;
  return {
    nonce: document.path.slice(document.path.lastIndexOf("/") + 1),
    settings: text(fields.settings) ?? "",
    status: statuses.includes(status) ? (status as RegistryStatus) : "ended",
    live: fields.live === true,
    pod: text(fields.pod),
    createdAt: date(fields.createdAt),
    pricePerSecond: typeof price === "number" && price > 0 ? price : undefined,
    creatingUntil: date(fields.creatingUntil),
    leases,
    seats: (Array.isArray(fields.seats) ? fields.seats : []).filter(
      (seat): seat is string => typeof seat === "string",
    ),
    account: text(fields.account),
    capacity:
      typeof capacity === "number" && Number.isInteger(capacity) && capacity > 0
        ? capacity
        : undefined,
    batch: text(fields.batch),
    key: text(fields.key),
    reason: text(fields.reason),
    endedAt: date(fields.endedAt),
  };
}
