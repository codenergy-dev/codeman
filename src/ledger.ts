import { setTimeout as sleep } from "node:timers/promises";
import {
  type BilledHours,
  EARLY_RESERVATION_MS,
  ended,
  expired,
  type LedgerRun,
  MAX_RESERVATION_MS,
  reconciledMonth,
  reserving,
  runAmount,
  runLimit,
  shareLimit,
  spentBy,
  usd,
} from "./budget.ts";
import { busyShares, type Span } from "./gateway/usage.ts";
import type { BusyTime, PodEvent, PodLife, RunUsage } from "./inference/provider.ts";
import { accountOf, type ProviderName } from "./inference/providers.ts";
import { type Pool, soloPool } from "./pool.ts";
import type { Log, Runtime } from "./runtime/runtime.ts";
import { isLedgerRunId, LAYOUT, ledgerMonth, repositoryName } from "./store/layout.ts";
import type {
  Fields,
  Store,
  StoredDocument,
  StoreReader,
  Transaction,
  Write,
} from "./store/store.ts";
import { oneLine } from "./text.ts";

/** What can happen to a run, as its events name it. */
export type EventType =
  | "task-picked"
  | "key-opened"
  | "key-refused"
  | "key-failed"
  | "pod-created"
  | "pod-joined"
  | "pod-terminated"
  | "run-stopped"
  | "run-closed";

/** Where the ledger's writes come from: a job of a workflow run. */
export interface LedgerSource {
  runtime: Pick<Runtime, "repository" | "run">;
  /** The step the job runs, such as `open-key`. */
  job: string;
  /**
   * The pool whose pods and endpoints the job's runs use, with the members that agree on it; the
   * organization alone when undefined.
   */
  pool?: Pool | undefined;
}

/** What `select` knows of a run when it picks its task. */
export interface PickedRun {
  action: string;
  /** Its stage: `plan`, `route` or a routed stage; empty without an agent. */
  stage: string;
  /** Whether the task runs an agent, and so has a run's document. */
  agent: boolean;
  model: string;
  /** Where the model is served. */
  provider: ProviderName;
  profile: string | undefined;
  /** The batch whose pod serves it, when it has one. */
  batch?: string | undefined;
  /** Its batch key, whose open runs count together against its `concurrency`. */
  key?: string | undefined;
}

/** What `open-key` checks a run against, and what the task's record counted before the ledger. */
export interface Budgets {
  task: number;
  taskBudget: number;
  monthlyBudget: number;
  /** The organization's monthly budget; undefined when its settings set none. */
  organizationBudget?: number | undefined;
  /** The total of the task's record, which the task's first run under the ledger carries. */
  recorded: number;
  /** The hourly billing of each GPU account that reconciles the organization's month. */
  billed: ReadonlyMap<string, BilledHours>;
  /**
   * On OpenRouter and Serverless, the run's batch key, and how many of its runs may be open at
   * once in the organization: its `concurrency` times the most tasks of its profile (decision 2
   * of the plan for limiting concurrent instances of a profile). Undefined: no cap.
   */
  concurrency?: { key: string; runs: number } | undefined;
  /**
   * A team's agent: how many of the team's agents, this one included, still open their keys,
   * which share what remains of the task's budget (`shareLimit`). Undefined: 1.
   */
  share?: number | undefined;
}

/** What `reserve` found, and whether it reserved the run's limit or why not. */
export interface Reservation {
  outcome:
    | "reserved"
    | "task-budget-spent"
    | "over-budget"
    | "over-organization-budget"
    | "concurrency-reached";
  /** What the run may spend: what remains of the task's budget, when that is enough. */
  limit: number | undefined;
  /** The task's total before the run. */
  task: number;
  /** The repository's month before the run, open runs' limits included. */
  month: number;
  /** What the repository's other open runs reserve of it, and how many they are. */
  reserved: { amount: number; runs: number };
  /** The organization's month before the run, when it has a budget. */
  organization: number | undefined;
  /** With a cap, the other open runs of the run's key in the organization. */
  concurrent?: number | undefined;
}

/** Figures the providers give of a task's runs, which replace the ledger's when they differ. */
export interface Refreshed {
  /** What each run of the task spent on OpenRouter, by workflow run ID, from its keys. */
  costs?: Readonly<Record<string, number>> | undefined;
  /** What each of the task's pods cost so far, by pod ID. */
  pods?: Readonly<Record<string, number>> | undefined;
}

/** Waits between attempts to reach the store: four attempts in all. */
const RETRY_MS = [1_000, 3_000, 9_000];
/**
 * Attempts of a reservation: every `open-key` of the organization reads the month, so tasks
 * that open at once run their reservations again, one after another.
 */
const RESERVE_ATTEMPTS = 20;
/**
 * Attempts of a Serverless split: closes on one endpoint at once run theirs again, one after
 * another, and so do the reservations that read the runs it writes.
 */
const SPLIT_ATTEMPTS = 20;

/**
 * Codeman's record of its runs, in the store (step 6 of the backend plan): a document for each
 * run of a task's agent, and its events. Each job adds what it knows to the run's document and
 * says what it did; the ledger keeps it until `flush`, which a job calls after its GitHub
 * writes, so a store that fails fails the job without leaving GitHub half written. Writes are
 * idempotent, so a re-run job writes the same documents again: a run's fields are merged, and an
 * event's ID is its run and what happened. The budgets read it: `reserve` checks a run against
 * them and reserves its limit, in a transaction (docs/budget/budget.md).
 */
export class Ledger {
  readonly #store: Store;
  readonly #source: LedgerSource;
  readonly #now: () => Date;
  readonly #wait: (ms: number) => Promise<void>;
  #writes: Write[] = [];
  /** The pods the job terminated, with their lives: `flush` records their time no task counted. */
  #lives: { pod: string; life: PodLife }[] = [];
  /** The Serverless runs the job closed, with their billed times: `flush` splits them. */
  #splits: { run: string; busy: BusyTime }[] = [];

  constructor(
    store: Store,
    source: LedgerSource,
    options: { now?: () => Date; wait?: (ms: number) => Promise<void> } = {},
  ) {
    this.#store = store;
    this.#source = source;
    this.#now = options.now ?? (() => new Date());
    this.#wait = options.wait ?? ((ms) => sleep(ms));
  }

  /**
   * Reads the organization's document, to fail before anything else when the store cannot be
   * reached: the job's identity is refused, the service account lacks its role, or there is no
   * database.
   */
  async check(log: Log): Promise<void> {
    await this.#retry(log, "read Codeman's store", () =>
      this.#store.get(LAYOUT.organization(this.#source.runtime.repository.owner)),
    );
  }

  /** `select` picked the run's task: the run's document, for an agent, and the event. */
  pick(run: string, picked: PickedRun): void {
    const at = this.#now();
    if (picked.agent) {
      this.#update(run, {
        repository: repositoryName(this.#source.runtime.repository),
        task: taskOf(run),
        workflowRun: this.#source.runtime.run.id,
        attempt: this.#source.runtime.run.attempt,
        // The month the run counts in, for the budgets' queries.
        month: ledgerMonth(at),
        status: "picked",
        pickedAt: at,
        stage: picked.stage,
        model: picked.model,
        provider: picked.provider,
        profile: picked.profile ?? null,
        ...(picked.batch ? { batch: picked.batch } : {}),
        ...(picked.key ? { key: picked.key } : {}),
      });
    }
    this.#event(run, "task-picked", { action: picked.action, stage: picked.stage });
  }

  /**
   * `open-key` adds a run of the task for a tool's pod beside the agent's run, `agentRun`
   * (decision 4 of the plan for generators): the fields `pick` gives an agent's run, with the
   * agent's run, its stage and its tools' profiles. Its reservation, opening and close follow, as
   * an agent's run's. Flush it before `reserve`, so that the budgets count it.
   */
  pickTool(
    run: string,
    agentRun: string,
    picked: { model: string; provider: ProviderName; profile: string; tools: readonly string[] },
  ): void {
    const at = this.#now();
    this.#update(run, {
      repository: repositoryName(this.#source.runtime.repository),
      task: taskOf(run),
      workflowRun: this.#source.runtime.run.id,
      attempt: this.#source.runtime.run.attempt,
      month: ledgerMonth(at),
      status: "picked",
      pickedAt: at,
      stage: "",
      model: picked.model,
      provider: picked.provider,
      profile: picked.profile,
      agentRun,
      tools: [...picked.tools],
    });
  }

  /** The runs of the task of `run`, in every month. */
  async taskRuns(run: string, log: Log): Promise<LedgerRun[]> {
    const { owner } = this.#source.runtime.repository;
    return this.#retry(log, "read Codeman's ledger", async () =>
      ledgerRuns(await taskQuery(this.#store, owner, this.#repository(), taskOf(run))),
    );
  }

  /**
   * The organization's runs this month, of every repository, and its pods' time that no task
   * counted.
   */
  async monthRuns(log: Log): Promise<LedgerRun[]> {
    const { owner } = this.#source.runtime.repository;
    const month = ledgerMonth(this.#now());
    return this.#retry(log, "read Codeman's ledger", async () => [
      ...ledgerRuns(await monthQuery(this.#store, owner, month)),
      ...(await untrackedQuery(this.#store, this.#pool(), owner, month)),
    ]);
  }

  /**
   * How many tasks of each batch key hold a reservation now, in the organization: those a
   * `concurrency` caps on OpenRouter and Serverless. A task counts once, however many of its runs
   * are open, as a team's agents are (decision 35 of the team mode plan); outside teams, a task
   * has one run open at a time, so this counts its runs.
   */
  async openRuns(keys: readonly string[], log: Log): Promise<Map<string, number>> {
    const { owner } = this.#source.runtime.repository;
    const counts = new Map<string, number>();
    await this.#retry(log, "read Codeman's ledger", async () => {
      for (const key of new Set(keys)) {
        const now = this.#now();
        const runs = ledgerRuns(await openQuery(this.#store, owner, key));
        counts.set(key, openTasks(runs.filter((run) => reserving(run, now))).size);
      }
    });
    return counts;
  }

  /**
   * Replaces the costs of a task's `runs` with what the providers say now: OpenRouter's keys,
   * for each run that closed or expired and whose workflow run has no other run of the task (an
   * expired run then counts its cost, not its limit); and each pod's cost, on the task's last
   * run on it, when higher. Writes at once, and returns the runs as they are now.
   */
  async refresh(runs: readonly LedgerRun[], figures: Refreshed, log: Log): Promise<LedgerRun[]> {
    const now = this.#now();
    const writes: Write[] = [];
    const next = runs.map((run) => ({ ...run }));
    const change = (run: LedgerRun, fields: Partial<LedgerRun> & Fields) => {
      Object.assign(run, fields);
      writes.push({
        op: "set",
        path: LAYOUT.run(this.#source.runtime.repository.owner, run.id),
        fields,
        merge: true,
      });
    };
    for (const [workflowRun, figure] of Object.entries(figures.costs ?? {})) {
      const same = next.filter((run) => run.workflowRun === workflowRun);
      const [run] = same;
      if (same.length !== 1 || !run || run.account !== "openrouter" || !ended(run, now)) continue;
      const cost = Math.max(0, figure - (run.spentBefore ?? 0));
      if (run.cost !== undefined && Math.abs(run.cost - cost) < 0.0001) continue;
      change(run, expired(run, now) ? { cost, status: "expired" } : { cost });
    }
    for (const [pod, figure] of Object.entries(figures.pods ?? {})) {
      const on = next.filter((run) => run.pod === pod && !reserving(run, now));
      const last = on.at(-1);
      if (!last || figure <= Math.max(0, ...on.map((run) => run.podCost ?? 0))) continue;
      change(last, { podCost: figure });
    }
    if (writes.length > 0) {
      await this.#retry(log, "write to Codeman's ledger", () => this.#store.write(writes));
      log.info(`Refreshed ${writes.length} of the task's run(s) in Codeman's ledger.`);
    }
    return next;
  }

  /**
   * Reserves the run's limit (decision 1 of the ledger budgets plan): in one transaction, reads
   * the task's runs and the month's, and when what remains of the task's budget fits in the
   * repository's month and the organization's, writes it as the run's limit, open. Tasks and
   * repositories that open at once each see the others' reservations, or run again once they
   * are written, so together they never pass a budget. Writes nothing when it refuses. The
   * reservation expires after `lastsMs` (`reservationMs`).
   */
  async reserve(run: string, budgets: Budgets, lastsMs: number): Promise<Reservation> {
    const { owner } = this.#source.runtime.repository;
    const repository = this.#repository();
    const path = LAYOUT.run(owner, run);
    const now = this.#now();
    return this.#store.transaction(
      async (tx) => {
        const organization = budgets.organizationBudget !== undefined;
        const pool = this.#pool();
        const otherMembers = pool.members.filter((member) => member !== owner.toLowerCase());
        const [task, month, untracked, poolRuns, keyRuns] = await Promise.all([
          taskQuery(tx, owner, repository, budgets.task).then(ledgerRuns),
          monthQuery(tx, owner, ledgerMonth(now), organization ? undefined : repository).then(
            ledgerRuns,
          ),
          // Pods' time no task counted belongs to the organization's month alone (decision 4 of
          // the pod registry plan).
          organization ? untrackedQuery(tx, pool, owner, ledgerMonth(now)) : Promise.resolve([]),
          // With a pool on one GPU account, its other members' runs share each billed hour
          // (decision 14 of the plan for GPU batches across repositories).
          organization && budgets.billed.size > 0
            ? Promise.all(
                otherMembers.map(async (member) => [
                  ...ledgerRuns(await monthQuery(tx, member, ledgerMonth(now))),
                  ...(await untrackedQuery(tx, pool, member, ledgerMonth(now))),
                ]),
              ).then((lists) => lists.flat())
            : Promise.resolve([]),
          budgets.concurrency
            ? openQuery(tx, owner, budgets.concurrency.key).then(ledgerRuns)
            : Promise.resolve([]),
        ]);
        const own = task.find((other) => other.id === run);
        // What an earlier attempt of this run spent, when it closed; a reservation replaces the
        // run's own limit.
        const before = own && own.status !== "open" ? runAmount(own) : 0;
        const others = task.filter((other) => other.id !== run);
        const carries = task.some((other) => other.carried !== undefined);
        const carried = carries ? undefined : Math.max(0, budgets.recorded - spentBy(others));
        const spent =
          spentBy(others) +
          task.reduce((sum, other) => sum + (other.carried ?? 0), 0) +
          (carried ?? 0) +
          before;
        const monthRuns = month.filter((other) => other.id !== run);
        const ours = monthRuns.filter((other) => other.repository === repository);
        const open = ours.filter((other) => reserving(other, now));
        const reservation: Reservation = {
          outcome: "reserved",
          limit: shareLimit(runLimit(budgets.taskBudget, spent), budgets.share),
          task: spent,
          month: spentBy(ours) + before,
          reserved: { amount: spentBy(open), runs: open.length },
          organization:
            budgets.organizationBudget === undefined
              ? undefined
              : reconciledMonth([...monthRuns, ...untracked], budgets.billed, now, {
                  others: poolRuns,
                  members: pool.members.length,
                }) + before,
        };
        const { limit } = reservation;
        if (limit === undefined) return { ...reservation, outcome: "task-budget-spent" };
        if (reservation.month + limit > budgets.monthlyBudget) {
          return { ...reservation, outcome: "over-budget" };
        }
        if (
          reservation.organization !== undefined &&
          budgets.organizationBudget !== undefined &&
          reservation.organization + limit > budgets.organizationBudget
        ) {
          return { ...reservation, outcome: "over-organization-budget" };
        }
        if (budgets.concurrency) {
          // Tasks, not runs: a task with another run of the key open, as a team's earlier agent,
          // holds its place already (decision 35 of the team mode plan).
          const tasks = openTasks(
            keyRuns.filter((other) => other.id !== run && reserving(other, now)),
          );
          const concurrent = tasks.size;
          const holds = tasks.has(taskName(repository, budgets.task));
          if (!holds && concurrent >= budgets.concurrency.runs) {
            return { ...reservation, concurrent, outcome: "concurrency-reached" };
          }
          reservation.concurrent = concurrent;
        }
        tx.write({
          op: "set",
          path,
          fields: {
            status: "open",
            reservedAt: now,
            expiresAt: new Date(now.getTime() + lastsMs),
            limit,
            ...(carried === undefined ? {} : { carried }),
            // An earlier attempt's figures give way to this one's, and count as spent before.
            ...(own?.cost === undefined && own?.spentBefore === undefined
              ? {}
              : { spentBefore: before, cost: null, closedAt: null, podCost: null }),
          },
          merge: true,
        });
        return reservation;
      },
      { attempts: RESERVE_ATTEMPTS },
    );
  }

  /** `open-key` gave the run its access, limited to `limit` USD. */
  open(run: string, limit: number, pods: readonly PodEvent[] | undefined): void {
    this.#update(run, { openedAt: this.#now() });
    this.#event(run, "key-opened", { limit });
    this.#pods(run, pods);
  }

  /**
   * `open-key` could not open the run it reserved: it spent nothing that the budgets can tell,
   * and its reservation ends.
   */
  fail(run: string, reason: string, pods?: readonly PodEvent[] | undefined): void {
    this.#update(run, { status: "failed", failedAt: this.#now(), cost: 0, reason });
    this.#event(run, "key-failed", { reason });
    this.#pods(run, pods);
  }

  /** `open-key` refused the run: `status` is its output, `reason` why. */
  refuse(run: string, status: string, reason: string, pods?: readonly PodEvent[]): void {
    this.#update(run, { status: "refused", refusedAt: this.#now(), refusal: status, reason });
    this.#event(run, "key-refused", { status, reason });
    this.#pods(run, pods);
  }

  /**
   * `close-key` ended the run's access and read what it used; `agentJob` is the agent job's
   * result, and a run whose agent job did not succeed also stopped.
   */
  close(run: string, usage: RunUsage, agentJob: string): void {
    // Unknown figures are left out, as in the spend table.
    const figures: Record<string, number> = {};
    for (const [name, value] of Object.entries({
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      requests: usage.requests,
      maxInputTokens: usage.maxInputTokens,
      tokensPerSecond: usage.tokensPerSecond,
    })) {
      if (value !== undefined) figures[name] = value;
    }
    // A pod run's parts, which add up to its cost (the plan to count a pod's cost by its requests).
    if (usage.podTime) {
      figures.processingCost = usage.podTime.processing;
      figures.idleCost = usage.podTime.idle;
      figures.startCost = usage.podTime.start;
    }
    const podCost = usage.pod === undefined ? undefined : usage.podCosts?.[usage.pod];
    this.#update(run, {
      status: "closed",
      closedAt: this.#now(),
      cost: usage.cost,
      ...figures,
      ...(usage.pod ? { pod: usage.pod } : {}),
      ...(podCost === undefined ? {} : { podCost }),
      ...(usage.busy ? { endpoint: usage.busy.endpoint } : {}),
    });
    if (usage.busy) this.#splits.push({ run, busy: usage.busy });
    if (agentJob !== "" && agentJob !== "success") {
      this.#event(run, "run-stopped", { result: agentJob });
    }
    this.#event(run, "run-closed", { cost: usage.cost });
    this.#pods(run, usage.pods);
  }

  /** `release-pod` released the run's kept pod. */
  release(run: string, pods: readonly PodEvent[]): void {
    this.#pods(run, pods);
  }

  /**
   * Writes what the job recorded, at once, trying again on failure; throws when it still fails,
   * which fails the job.
   */
  async flush(log: Log): Promise<void> {
    const writes = this.#writes;
    if (writes.length === 0) return;
    // A commit takes at most 500 writes.
    for (let start = 0; start < writes.length; start += 500) {
      const batch = writes.slice(start, start + 500);
      await this.#retry(log, "write to Codeman's ledger", () => this.#store.write(batch));
    }
    this.#writes = [];
    log.info(`Recorded ${writes.length} document(s) in Codeman's ledger.`);
    const lives = this.#lives;
    this.#lives = [];
    for (const { pod, life } of lives) await this.#untracked(pod, life, log);
    const splits = this.#splits;
    this.#splits = [];
    for (const { run, busy } of splits) await this.#split(run, busy, log);
  }

  /**
   * Splits the time a Serverless endpoint's worker was billed for a run with the endpoint's other
   * runs, of any repository of the organization, that used it at the same times (decision 1 of
   * the Serverless split plan). In one transaction, writes the run's billed times under the
   * endpoint, and the share of each run that overlaps it as that run's cost, when the run is
   * closed and the times are of its current reservation. Each later close on the endpoint does the
   * same, so a run's cost only goes down as overlaps appear, and never below its share. Runs after
   * the job's own writes, so the run is closed.
   */
  async #split(run: string, busy: BusyTime, log: Log): Promise<void> {
    const { owner } = this.#source.runtime.repository;
    const pool = this.#pool().id;
    const [first] = busy.spans;
    const last = busy.spans.at(-1);
    if (!first || !last) return;
    const now = this.#now();
    const split = await this.#retry(log, "split the endpoint's time in Codeman's ledger", () =>
      this.#store.transaction(
        async (tx) => {
          const own = await tx.get(LAYOUT.run(owner, run));
          const reservedAt = reservationOf(own);
          const mine: EndpointRun = {
            id: `${run}-${reservedAt}`,
            run,
            repository: this.#repository(),
            reservedAt,
            busy: busy.spans,
            pricePerSecond: busy.pricePerSecond,
          };
          // A run's billed times lie within its agent job, which ends before its reservation
          // does: every run that overlaps one that overlaps this run ends after this.
          const since = new Date(first[0] - MAX_RESERVATION_MS);
          const found = endpointRuns(
            await tx.query(LAYOUT.endpointRuns(pool, busy.endpoint), {
              where: [{ field: "to", op: ">=", value: since }],
            }),
          );
          const runs = [...found.filter((other) => other.id !== mine.id), mine];
          const shares = busyShares(runs);
          const others = runs.filter((other) => other !== mine && overlaps(other.busy, mine.busy));
          // The pool's organizations share the endpoint: each run is under its own.
          const documents = await Promise.all(
            others.map((other) =>
              tx.get(LAYOUT.run(ownerOf(other.repository) ?? owner, other.run)),
            ),
          );
          const share = (one: EndpointRun) => round(shares.get(one.id) ?? 0);
          const estimate = round(
            (busy.spans.reduce((sum, [from, to]) => sum + to - from, 0) / 1000) *
              busy.pricePerSecond,
          );
          tx.write({
            op: "set",
            path: LAYOUT.endpointRun(pool, busy.endpoint, mine.id),
            fields: {
              run,
              repository: this.#repository(),
              task: taskOf(run),
              reservedAt: reservedAt === 0 ? null : new Date(reservedAt),
              from: new Date(first[0]),
              to: new Date(last[1]),
              pricePerSecond: busy.pricePerSecond,
              busy: JSON.stringify(busy.spans),
              estimate,
              share: share(mine),
              splitAt: now,
            },
          });
          let lowered = 0;
          for (const [i, other] of others.entries()) {
            if (other.share === undefined || Math.abs(other.share - share(other)) >= 1e-6) {
              tx.write({
                op: "set",
                path: LAYOUT.endpointRun(pool, busy.endpoint, other.id),
                fields: { share: share(other), splitAt: now },
                merge: true,
              });
            }
            if (this.#cost(tx, documents[i], other, share(other))) lowered++;
          }
          this.#cost(tx, own, mine, share(mine));
          return { share: share(mine), estimate, others: others.length, lowered };
        },
        { attempts: SPLIT_ATTEMPTS },
      ),
    );
    log.info(
      split.others === 0
        ? `Recorded the run's time on endpoint ${busy.endpoint}'s worker in Codeman's ledger; no other run used it at the same time so far.`
        : `The run shared endpoint ${busy.endpoint}'s worker with ${split.others} other run(s) of the organization: it counts ${usd(split.share)} of its ${usd(split.estimate)} estimate, and ${split.lowered} other run(s) count less now.`,
    );
  }

  /**
   * Writes a run's share of an endpoint's worker as its cost, when the run is closed and its
   * billed times are of its current reservation: an open run counts its limit, and a reopened
   * run's earlier attempt counts in `spentBefore`. Tells whether it wrote.
   */
  #cost(
    tx: Transaction,
    document: StoredDocument | undefined,
    run: EndpointRun,
    share: number,
  ): boolean {
    if (document?.fields.status !== "closed") return false;
    if (reservationOf(document) !== run.reservedAt) return false;
    const { cost } = document.fields;
    if (typeof cost === "number" && Math.abs(cost - share) < 1e-6) return false;
    tx.write({ op: "set", path: document.path, fields: { cost: share }, merge: true });
    return true;
  }

  /**
   * Records on a terminated pod's document its time that no task counted (decision 4 of the pod
   * registry plan): its life at its price, less what the ledger's runs on it count, as the
   * budgets count them. It counts in the organization's month of the pod's end. Runs after the
   * job's own runs are written, so they count.
   */
  async #untracked(pod: string, life: PodLife, log: Log): Promise<void> {
    const { owner } = this.#source.runtime.repository;
    const pool = this.#pool();
    const path = LAYOUT.pod(pool.id, life.record);
    await this.#retry(log, "write to Codeman's ledger", async () => {
      // The pool's organizations may all have runs on it, each under its own.
      const members = [...new Set([owner.toLowerCase(), ...pool.members])];
      const byMember = await Promise.all(
        members.map(async (member) =>
          spentBy(
            ledgerRuns(
              await this.#store.query(LAYOUT.runs(member), {
                where: [{ field: "pod", op: "==", value: pod }],
              }),
            ),
          ),
        ),
      );
      const lifeCost = (Math.max(0, life.to - life.from) / 1000) * life.pricePerSecond;
      const counted = byMember.reduce((sum, amount) => sum + amount, 0);
      const untracked = Math.max(0, lifeCost - counted);
      const creator = (await this.#store.get(path))?.fields.organization;
      const shares = untrackedShares(
        members,
        byMember,
        untracked,
        typeof creator === "string" ? creator : owner.toLowerCase(),
      );
      await this.#store.write([
        {
          op: "set",
          path,
          fields: {
            pod,
            provider: life.provider,
            createdAt: new Date(life.from),
            pricePerSecond: life.pricePerSecond,
            terminatedAt: new Date(life.to),
            month: ledgerMonth(new Date(life.to)),
            lifeCost: round(lifeCost),
            counted: round(counted),
            untracked: round(untracked),
            untrackedBy: Object.fromEntries(
              Object.entries(shares).map(([member, share]) => [member, round(share)]),
            ),
          },
          merge: true,
        },
      ]);
      log.info(
        `Pod ${pod} cost about ${usd(lifeCost)}, of which its tasks count ${usd(counted)}; the organization's month counts the other ${usd(untracked)}.`,
      );
    });
  }

  #repository(): string {
    return repositoryName(this.#source.runtime.repository);
  }

  #pool(): Pool {
    return this.#source.pool ?? soloPool(this.#source.runtime.repository.owner);
  }

  /** Adds fields to a run's document, which replace those of the same name. */
  #update(run: string, fields: Fields): void {
    this.#writes.push({
      op: "set",
      path: LAYOUT.run(this.#source.runtime.repository.owner, run),
      fields,
      merge: true,
    });
  }

  /** What happened to a run; `subject` tells apart events of one type, such as each pod's. */
  #event(run: string, type: EventType, fields: Fields, subject?: string): void {
    const { repository, run: workflowRun } = this.#source.runtime;
    this.#writes.push({
      op: "set",
      path: LAYOUT.event(repository.owner, `${run}-${type}${subject ? `-${subject}` : ""}`),
      fields: {
        type,
        repository: repositoryName(repository),
        task: taskOf(run),
        run,
        workflowRun: workflowRun.id,
        attempt: workflowRun.attempt,
        job: this.#source.job,
        at: this.#now(),
        ...fields,
      },
    });
  }

  #pods(run: string, events: readonly PodEvent[] | undefined): void {
    for (const { pod, event, reason, life } of events ?? []) {
      this.#event(run, `pod-${event}`, { pod, ...(reason ? { reason } : {}) }, pod);
      if (event === "terminated" && life) this.#lives.push({ pod, life });
    }
  }

  async #retry<T>(log: Log, what: string, call: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await call();
      } catch (error) {
        const message = oneLine(error instanceof Error ? error.message : String(error));
        const wait = RETRY_MS[attempt];
        if (wait === undefined) {
          throw new Error(`Could not ${what} after ${attempt + 1} attempts: ${message}`);
        }
        log.warning(`Could not ${what} (${message}); trying again in ${wait / 1000} s.`);
        await this.#wait(wait);
      }
    }
  }
}

/**
 * The run's ID in the ledger, from `select` through the step's `ledger-run` input; it ends with
 * the step's `task`, when it has one.
 */
export function ledgerRun(runtime: Pick<Runtime, "input">): string {
  const run = runtime.input("ledger-run");
  if (!isLedgerRunId(run)) {
    throw new Error(
      "Input ledger-run must be the run's ID in the ledger, from select; copy the workflow templates again if yours do not pass it.",
    );
  }
  const task = runtime.input("task");
  if (task !== "" && String(taskOf(run)) !== task) {
    throw new Error(`Input ledger-run names a run of #${taskOf(run)}, not of #${task}.`);
  }
  return run;
}

/** The task of a run's ID: its last part. */
function taskOf(run: string): number {
  return Number(run.slice(run.lastIndexOf("-") + 1));
}

/** A repository's runs of one task. */
function taskQuery(
  store: StoreReader,
  owner: string,
  repository: string,
  task: number,
): Promise<StoredDocument[]> {
  return store.query(LAYOUT.runs(owner), {
    where: [
      { field: "repository", op: "==", value: repository },
      { field: "task", op: "==", value: task },
    ],
  });
}

/** The organization's open runs of a batch key, expired ones included. */
/** A run's task, as the open runs of a key count it: its repository and issue. */
function taskName(repository: string, task: number): string {
  return `${repository}#${task}`;
}

/** The distinct tasks of `runs`. */
function openTasks(runs: readonly LedgerRun[]): Set<string> {
  return new Set(runs.map((one) => taskName(one.repository, one.task)));
}

function openQuery(store: StoreReader, owner: string, key: string): Promise<StoredDocument[]> {
  return store.query(LAYOUT.runs(owner), {
    where: [
      { field: "key", op: "==", value: key },
      { field: "status", op: "==", value: "open" },
    ],
  });
}

/** The organization's runs of a month, or one repository's. */
function monthQuery(
  store: StoreReader,
  owner: string,
  month: string,
  repository?: string,
): Promise<StoredDocument[]> {
  return store.query(LAYOUT.runs(owner), {
    where: [
      { field: "month", op: "==", value: month },
      ...(repository === undefined
        ? []
        : [{ field: "repository", op: "==" as const, value: repository }]),
    ],
  });
}

/** Runs as the budgets read them, in the order they started; documents without a run's fields are left out. */
export function ledgerRuns(documents: readonly StoredDocument[]): LedgerRun[] {
  const runs = documents.flatMap((document): LedgerRun[] => {
    const { fields } = document;
    const id = document.path.slice(document.path.lastIndexOf("/") + 1);
    const text = (value: unknown) => (typeof value === "string" ? value : undefined);
    const amount = (value: unknown) =>
      typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
    const date = (value: unknown) => (value instanceof Date ? value : undefined);
    const repository = text(fields.repository);
    const task = fields.task;
    const start = date(fields.reservedAt) ?? date(fields.openedAt) ?? date(fields.pickedAt);
    if (!repository || typeof task !== "number" || !start) return [];
    return [
      {
        id,
        repository,
        task,
        workflowRun: text(fields.workflowRun) ?? "",
        status: text(fields.status) ?? "",
        // Runs picked before providers name the account (`openrouter`, `runpod`) instead.
        account: accountOf(text(fields.provider) ?? ""),
        limit: amount(fields.limit),
        cost: amount(fields.cost),
        spentBefore: amount(fields.spentBefore),
        carried: amount(fields.carried),
        pod: text(fields.pod),
        podCost: amount(fields.podCost),
        // Runs closed before the split by requests have none.
        processingCost: amount(fields.processingCost),
        idleCost: amount(fields.idleCost),
        startCost: amount(fields.startCost),
        start,
        // Runs opened before reservations expire as theirs would.
        expiresAt: date(fields.expiresAt) ?? new Date(start.getTime() + EARLY_RESERVATION_MS),
        closedAt: date(fields.closedAt),
      },
    ];
  });
  return runs.sort((a, b) => a.start.getTime() - b.start.getTime() || (a.id < b.id ? -1 : 1));
}

/**
 * The time no task counted of the pods that ended in a month, as the organization's month counts
 * it: of the pool's pods, and of the organization's from before pools (choice 29 of the plan for
 * GPU batches across repositories).
 */
async function untrackedQuery(
  store: StoreReader,
  pool: Pool,
  owner: string,
  month: string,
): Promise<LedgerRun[]> {
  const where = [{ field: "month", op: "==" as const, value: month }];
  const [pooled, older] = await Promise.all([
    store.query(LAYOUT.pods(pool.id), { where }),
    store.query(LAYOUT.organizationPods(owner), { where }),
  ]);
  return [...untrackedRuns(pooled, owner), ...untrackedRuns(older)];
}

/**
 * How a pod's untracked time splits among the pool's organizations (decision 14 of the plan for
 * GPU batches across repositories): in proportion to what their runs counted on it, or all to the
 * organization that created it when none did.
 */
export function untrackedShares(
  members: readonly string[],
  counted: readonly number[],
  untracked: number,
  creator: string,
): Record<string, number> {
  const total = counted.reduce((sum, amount) => sum + amount, 0);
  if (total <= 0) return { [creator.toLowerCase()]: untracked };
  const shares: Record<string, number> = {};
  for (const [index, member] of members.entries()) {
    const amount = counted[index] ?? 0;
    if (amount > 0) shares[member] = (untracked * amount) / total;
  }
  return shares;
}

/** The owner of a repository named `owner/name`. */
function ownerOf(repository: string | undefined): string | undefined {
  const owner = repository?.split("/")[0];
  return owner ? owner : undefined;
}

/**
 * An organization's share of a pool's pod's untracked time: its part of `untrackedBy`; all of it
 * when the document has no split and the organization created it, or names no creator.
 */
function shareOf(fields: Fields, owner: string): unknown {
  const own = owner.toLowerCase();
  const { untrackedBy, untracked, organization } = fields;
  if (typeof untrackedBy === "object" && untrackedBy !== null && !Array.isArray(untrackedBy)) {
    return (untrackedBy as Record<string, unknown>)[own] ?? 0;
  }
  return typeof organization !== "string" || organization === own ? untracked : 0;
}

/**
 * Pods' time no task counted, as runs of no repository or task that the organization's month
 * counts: each spreads over its pod's life.
 */
export function untrackedRuns(documents: readonly StoredDocument[], owner?: string): LedgerRun[] {
  return documents.flatMap((document): LedgerRun[] => {
    const { fields } = document;
    const { pod, provider, createdAt, terminatedAt } = fields;
    if (typeof pod !== "string" || typeof provider !== "string") return [];
    const untracked = owner === undefined ? fields.untracked : shareOf(fields, owner);
    if (typeof untracked !== "number" || !Number.isFinite(untracked) || untracked <= 0) return [];
    if (!(createdAt instanceof Date) || !(terminatedAt instanceof Date)) return [];
    return [
      {
        id: `pod-${document.path.slice(document.path.lastIndexOf("/") + 1)}`,
        repository: "",
        task: 0,
        workflowRun: "",
        status: "closed",
        account: accountOf(provider),
        cost: untracked,
        pod,
        start: createdAt,
        expiresAt: terminatedAt,
        closedAt: terminatedAt,
      },
    ];
  });
}

/** A run's billed times on a Serverless endpoint's worker, as the ledger keeps them. */
interface EndpointRun {
  /** The document's ID: the run's, and its reservation's time. */
  id: string;
  run: string;
  /** The run's repository, `owner/name`, under whose organization its document is. */
  repository?: string | undefined;
  /** When the run's reservation was made, in milliseconds since the epoch; 0 when unknown. */
  reservedAt: number;
  busy: readonly Span[];
  pricePerSecond: number;
  /** Its share as the last split computed it. */
  share?: number | undefined;
}

/** The runs on an endpoint's worker; documents without valid billed times are left out. */
function endpointRuns(documents: readonly StoredDocument[]): EndpointRun[] {
  return documents.flatMap((document): EndpointRun[] => {
    const { run, pricePerSecond, busy, share, repository } = document.fields;
    if (typeof run !== "string" || typeof pricePerSecond !== "number") return [];
    if (typeof busy !== "string") return [];
    let spans: unknown;
    try {
      spans = JSON.parse(busy);
    } catch {
      return [];
    }
    const valid = (span: unknown): span is Span =>
      Array.isArray(span) &&
      span.length === 2 &&
      span.every((time) => typeof time === "number" && Number.isFinite(time));
    if (!Array.isArray(spans) || !spans.every(valid)) return [];
    return [
      {
        id: document.path.slice(document.path.lastIndexOf("/") + 1),
        run,
        repository: typeof repository === "string" ? repository : undefined,
        reservedAt: reservationOf(document),
        busy: spans,
        pricePerSecond,
        share: typeof share === "number" ? share : undefined,
      },
    ];
  });
}

/** When a document's reservation was made, in milliseconds since the epoch; 0 when it has none. */
function reservationOf(document: StoredDocument | undefined): number {
  const at = document?.fields.reservedAt;
  return at instanceof Date ? at.getTime() : 0;
}

/** Whether two runs' billed times, each in order, share any time. */
function overlaps(a: readonly Span[], b: readonly Span[]): boolean {
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const [aFrom, aTo] = a[i] as Span;
    const [bFrom, bTo] = b[j] as Span;
    if (Math.max(aFrom, bFrom) < Math.min(aTo, bTo)) return true;
    if (aTo <= bTo) i++;
    else j++;
  }
  return false;
}

/** Rounds an amount in USD as the ledger keeps it. */
function round(amount: number): number {
  return Number(amount.toFixed(6));
}
