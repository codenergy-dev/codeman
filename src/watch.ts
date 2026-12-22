import { setTimeout as sleep } from "node:timers/promises";
import type { Fetch } from "./budget.ts";
import { RUN_ROUTE, type RunSpend } from "./gateway/gateway.ts";

/**
 * The agent job's watch over a run while its agent works: the time left of `agent-minutes`, and
 * the run's spend as its provider tells it. It decides when Codeman gives the agent its notice,
 * and when it stops the agent for the wrap-up (docs/runs/agent.md#wrap-up). It runs in Codeman's
 * step, outside the sandbox, with the run's own credential, which the agent already holds.
 */

/** What a run spent of its limit, in USD, as its provider tells it. */
export interface Spend {
  spent: number;
  limit: number;
  /** Whether the provider refuses the run's requests for its budget. */
  refused: boolean;
}

/** Reads a run's spend; throws `Unsupported` when its provider can never tell. */
export type SpendSource = (signal: AbortSignal) => Promise<Spend>;

/** A provider that cannot tell a run's spend, such as a gateway from before `GET /run`. */
export class Unsupported extends Error {}

/** How often the watch reads the spend while the agent works. */
export const WATCH_MS = 30_000;
/** The part of the time or the budget at which the agent gets its notice. */
export const NOTICE = 0.8;
/** How long one read of the spend may take. */
const READ_MS = 10_000;
/** The largest answer a source reads: its fields are a few numbers. */
const MAX_ANSWER_BYTES = 64 * 1024;

/** Why Codeman interrupts the agent: its notice, or the wrap-up once the reserve is reached. */
export type Alarm =
  | { kind: "notice"; reason: "time" | "budget"; spent?: Spend | undefined }
  | { kind: "wrap-up"; spent: Spend };

export interface WatchOptions {
  /** When the agent's time ends, in milliseconds since the epoch. */
  deadline: number;
  /** The agent's time, in milliseconds: the notice comes after `NOTICE` of it. */
  agentMs: number;
  /** The run's spend; none watches the time alone. */
  spend?: SpendSource | undefined;
  /** Whether to give the notice: only a harness that resumes its session can take it. */
  notice: boolean;
  /** The whole percentage of the limit held back for the wrap-up; 0: no wrap-up for the budget. */
  reserve: number;
  now?: () => number;
  log?: (message: string) => void;
}

export class Watch {
  readonly #options: WatchOptions;
  readonly #now: () => number;
  #spend: SpendSource | undefined;
  #noticed = false;
  #wrapped = false;
  #failed = false;
  /** The last spend read, if any. */
  last: Spend | undefined;

  constructor(options: WatchOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
    this.#spend = options.spend;
  }

  /** The part of the run's limit spent at the wrap-up: `1 - reserve / 100`; none without one. */
  get wrapUpAt(): number | undefined {
    return this.#options.reserve > 0 ? 1 - this.#options.reserve / 100 : undefined;
  }

  /** Reads the spend, unless the source cannot tell; undefined, with one warning, if it fails. */
  async read(signal?: AbortSignal): Promise<Spend | undefined> {
    const source = this.#spend;
    if (!source) return undefined;
    try {
      const timeout = AbortSignal.timeout(READ_MS);
      this.last = await source(signal ? AbortSignal.any([signal, timeout]) : timeout);
      return this.last;
    } catch (error) {
      if (error instanceof Unsupported) {
        this.#spend = undefined;
        this.#log(`${error.message} Codeman watches the agent's time alone.`);
      } else if (!this.#failed && !signal?.aborted) {
        this.#failed = true;
        this.#log(
          `Could not read the run's spend: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      return undefined;
    }
  }

  /**
   * What to do now, once: the wrap-up when the spend reaches the reserve, else the notice when
   * `NOTICE` of the time or of the budget is used. Each comes at most once, and the notice never
   * after the wrap-up.
   */
  async check(signal?: AbortSignal): Promise<Alarm | undefined> {
    if (this.#wrapped) return undefined;
    const spent = await this.read(signal);
    const part = spent ? spent.spent / spent.limit : undefined;
    const wrapUpAt = this.wrapUpAt;
    if (spent && part !== undefined && wrapUpAt !== undefined && part >= wrapUpAt) {
      this.#wrapped = true;
      this.#noticed = true;
      return { kind: "wrap-up", spent };
    }
    if (this.#noticed || !this.#options.notice) return undefined;
    const { deadline, agentMs } = this.#options;
    const used = 1 - (deadline - this.#now()) / agentMs;
    if (part !== undefined && part >= NOTICE) {
      this.#noticed = true;
      return { kind: "notice", reason: "budget", spent };
    }
    if (used >= NOTICE) {
      this.#noticed = true;
      return { kind: "notice", reason: "time", spent };
    }
    return undefined;
  }

  /** Whether the run's provider refuses it for its budget, as far as it tells. */
  async refused(): Promise<boolean> {
    const spent = await this.read();
    return spent !== undefined && (spent.refused || spent.spent >= spent.limit);
  }

  /**
   * Checks every `everyMs`, the first at once, and calls `onAlarm` with each alarm, until the
   * returned function stops it.
   */
  start(
    onAlarm: (alarm: Alarm) => void,
    everyMs = WATCH_MS,
    wait: (ms: number, signal: AbortSignal) => Promise<void> = pause,
  ): () => Promise<void> {
    const stop = new AbortController();
    const loop = (async () => {
      while (!stop.signal.aborted) {
        const alarm = await this.check(stop.signal);
        if (stop.signal.aborted) return;
        if (alarm) onAlarm(alarm);
        await wait(everyMs, stop.signal);
      }
    })();
    return async () => {
      stop.abort();
      await loop;
    };
  }

  #log(message: string): void {
    this.#options.log?.(message);
  }
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return sleep(ms, undefined, { signal }).catch(() => undefined);
}

/**
 * How often the agent step signs the life of each of its pod runs, by reading its spend on the
 * pod's gateway (docs/inference/pods.md#signs-of-life).
 */
export const ALIVE_MS = 60_000;

/** A pod run whose life the agent step signs: a name for the logs, and the read of its spend. */
export interface SignedRun {
  name: string;
  read: SpendSource;
}

/**
 * The agent step's signs of life to its pod runs' gateways (decision 1 of the plan to stop pods
 * nobody uses sooner): from `start` to `stop`, the step's whole length, hooks and wrap-up
 * included, it reads each run's `GET /run` every `everyMs`, the first at once, whatever the
 * `Watch` reads besides. A gateway that stops hearing them stops the run, then its pod. A failed
 * read is logged once per run and tried again at the next sign; a gateway from before `GET /run`
 * is not read again: it never stops a run for its silence.
 */
export class LifeSigns {
  readonly #everyMs: number;
  readonly #wait: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly #log: (message: string) => void;
  readonly #stop = new AbortController();
  #loop: Promise<void> | undefined;

  constructor(
    options: {
      everyMs?: number;
      wait?: (ms: number, signal: AbortSignal) => Promise<void>;
      log?: (message: string) => void;
    } = {},
  ) {
    this.#everyMs = options.everyMs ?? ALIVE_MS;
    this.#wait = options.wait ?? pause;
    this.#log = options.log ?? (() => undefined);
  }

  /** Starts signing for `runs`, once; nothing to sign when none. */
  start(runs: readonly SignedRun[]): void {
    if (this.#loop || runs.length === 0 || this.#stop.signal.aborted) return;
    const signal = this.#stop.signal;
    const failed = new Set<string>();
    let live = [...runs];
    this.#loop = (async () => {
      while (!signal.aborted && live.length > 0) {
        const outcomes = await Promise.all(
          live.map(async (run) => {
            try {
              await run.read(AbortSignal.any([signal, AbortSignal.timeout(READ_MS)]));
              return true;
            } catch (error) {
              if (error instanceof Unsupported) return false;
              if (!failed.has(run.name) && !signal.aborted) {
                failed.add(run.name);
                this.#log(
                  `Could not sign the life of ${run.name} on its pod's gateway (${error instanceof Error ? error.message : String(error)}); trying again every ${Math.round(this.#everyMs / 1000)} seconds.`,
                );
              }
              return true;
            }
          }),
        );
        live = live.filter((_, index) => outcomes[index]);
        if (signal.aborted || live.length === 0) return;
        await this.#wait(this.#everyMs, signal);
      }
    })();
  }

  /** Stops signing, at the step's end. */
  async stop(): Promise<void> {
    this.#stop.abort();
    await this.#loop;
  }
}

/**
 * A run's spend from its gateway, on a pod or in the agent job for Serverless, with the run's
 * token. A gateway from before `GET /run` answers 404: it cannot tell.
 */
export function gatewaySpend(baseUrl: string, token: string, fetchFn: Fetch = fetch): SpendSource {
  const url = `${baseUrl.replace(/\/v1\/?$/, "")}${RUN_ROUTE}`;
  return async (signal) => {
    const response = await fetchFn(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal,
    });
    if (response.status === 404) {
      await response.body?.cancel();
      throw new Unsupported("The pod's gateway does not report the run's spend.");
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`The gateway answered ${response.status}.`);
    }
    const body = (await answer(response)) as Partial<RunSpend>;
    if (!amount(body.cost) || !positive(body.limit) || typeof body.spent !== "boolean") {
      throw new Error("The gateway's answer has no spend.");
    }
    return { spent: body.cost, limit: body.limit, refused: body.spent };
  };
}

/**
 * A run's spend from its OpenRouter key: the key's own usage and limit (`GET /api/v1/key`,
 * docs/web/openrouter/get-current-api-key.md). A key without a limit cannot tell.
 */
export function openRouterSpend(key: string, fetchFn: Fetch = fetch): SpendSource {
  return async (signal) => {
    const response = await fetchFn("https://openrouter.ai/api/v1/key", {
      headers: { Authorization: `Bearer ${key}` },
      signal,
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`OpenRouter answered ${response.status}.`);
    }
    const { data } = ((await answer(response)) ?? {}) as { data?: Record<string, unknown> };
    if (data?.limit === null) throw new Unsupported("The run's OpenRouter key has no limit.");
    if (!amount(data?.usage) || !positive(data?.limit)) {
      throw new Error("OpenRouter's answer has no usage and limit.");
    }
    const remaining = data.limit_remaining;
    return {
      spent: data.usage,
      limit: data.limit,
      refused: typeof remaining === "number" && remaining <= 0,
    };
  };
}

/** A response's JSON, read up to `MAX_ANSWER_BYTES`. */
async function answer(response: Response): Promise<unknown> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (response.body) {
    for await (const chunk of response.body) {
      size += chunk.length;
      // Leaving the loop cancels the rest of the body.
      if (size > MAX_ANSWER_BYTES) throw new Error("The answer is too large.");
      chunks.push(chunk);
    }
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
}

function amount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function positive(value: unknown): value is number {
  return amount(value) && value > 0;
}
