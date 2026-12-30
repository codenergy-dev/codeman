import type { Fetch } from "../budget.ts";
import type { Clock } from "./clock.ts";
import { ServiceError, type ServiceErrorKind } from "./errors.ts";
import { Refusal } from "./refusal.ts";
import { holdsSecret } from "./secrets.ts";
import { type ServiceName, TITLES } from "./service-names.ts";
import type { Timers } from "./timers.ts";

/**
 * The only way from the broker to a service. What may be sent, where to and how often is in the
 * table below, not in the callers. See docs/operator/broker.md#network.
 */

interface Rules {
  /** Whole hosts, without a port: HTTPS's own is the only one. */
  readonly hosts: readonly string[];
  /** The addresses that take a `POST`, by host and path. Everything else is a `GET`. */
  readonly posts: readonly RegExp[];
  readonly perMinute: number;
}

export const RULES: Readonly<Record<ServiceName, Rules>> = {
  github: {
    hosts: ["github.com", "api.github.com"],
    posts: [
      /^github\.com\/login\/oauth\/access_token$/,
      /^github\.com\/login\/device\/code$/,
      /^api\.github\.com\/app-manifests\/[^/]+\/conversions$/,
      /^api\.github\.com\/credentials\/revoke$/,
    ],
    perMinute: 60,
  },
  google: {
    hosts: [
      "sts.googleapis.com",
      "iamcredentials.googleapis.com",
      "firestore.googleapis.com",
      "firebaserules.googleapis.com",
      "iam.googleapis.com",
      "cloudresourcemanager.googleapis.com",
    ],
    posts: [
      /^sts\.googleapis\.com\/v1\/token$/,
      /^iamcredentials\.googleapis\.com\/v1\/projects\/-\/serviceAccounts\/[^/]+:generateAccessToken$/,
      // A read, which Google serves only as a POST.
      /^cloudresourcemanager\.googleapis\.com\/v3\/projects\/[a-z0-9-]+:getIamPolicy$/,
    ],
    perMinute: 60,
  },
  openrouter: { hosts: ["openrouter.ai"], posts: [], perMinute: 60 },
  runpod: { hosts: ["api.runpod.io"], posts: [], perMinute: 60 },
  // Codeman's jobs may share the key, and its 240 requests a minute.
  salad: { hosts: ["api.salad.com"], posts: [], perMinute: 20 },
};

export const MAX_SERVICE_ANSWER_BYTES = 1024 * 1024;
/** Under the 10 seconds that a lock waits for a renewal, so that its write still fits. */
export const SERVICE_TIMEOUT_MS = 8_000;
const MINUTE_MS = 60_000;

/** What the broker reaches the network with. Only tests give another. */
export interface Network {
  readonly fetch: Fetch;
  /** Where the browser may come back to, in the order in which they are tried. */
  readonly ports: readonly number[];
}

export interface ServiceCall {
  readonly method?: "GET" | "POST";
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
  /** The task's own, unless the call must not be cut when the vault locks. */
  readonly signal?: AbortSignal | undefined;
  /** The reasons that the caller tells apart, among those the service gives with a failure. */
  readonly reasons?: readonly string[];
}

export class ServiceHttp {
  readonly #fetch: Fetch;
  readonly #clock: Clock;
  readonly #timers: Timers;
  /** The credentials of every other service, which a call must not carry. */
  readonly #foreign: (service: ServiceName) => readonly string[];
  readonly #calls = new Map<ServiceName, number[]>();

  constructor(
    fetch: Fetch,
    clock: Clock,
    timers: Timers,
    foreign: (service: ServiceName) => readonly string[],
  ) {
    this.#fetch = fetch;
    this.#clock = clock;
    this.#timers = timers;
    this.#foreign = foreign;
  }

  /** The JSON of an answer. The bytes it came in are erased: they may hold a credential. */
  async json(service: ServiceName, url: string, call: ServiceCall = {}): Promise<unknown> {
    const bytes = await this.bytes(service, url, call);
    try {
      return JSON.parse(bytes.toString("utf8"));
    } catch {
      // The error of `JSON.parse` quotes its input.
      throw failure(service, "unreadable");
    } finally {
      bytes.fill(0);
    }
  }

  /** The bytes of a successful answer. Anything else is an error that quotes nothing of it. */
  async bytes(service: ServiceName, url: string, call: ServiceCall = {}): Promise<Buffer> {
    const { method = "GET", headers = {}, body, signal, reasons = [] } = call;
    this.#check(service, url, method, [...Object.values(headers), body ?? ""]);
    this.#count(service);
    const limit = this.#timers.limit(SERVICE_TIMEOUT_MS, signal);
    try {
      const response = await this.#fetch(url, {
        method,
        headers: { Accept: "application/json", "User-Agent": "codeman-operator", ...headers },
        ...(body === undefined ? {} : { body }),
        redirect: "manual",
        signal: limit.signal,
      });
      if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
        await response.body?.cancel().catch(() => {});
        throw failure(service, "redirect");
      }
      const bytes = await read(service, response);
      if (response.ok) return bytes;
      const about = { status: response.status, reason: reasonIn(bytes, reasons) };
      bytes.fill(0);
      throw failure(service, kindOf(response), about);
    } catch (error) {
      if (error instanceof ServiceError) throw error;
      // The message and the cause of `fetch`'s own errors may quote an address.
      if (limit.passed) throw failure(service, "slow");
      throw failure(service, signal?.aborted ? "cancelled" : "unreachable");
    } finally {
      limit.end();
    }
  }

  /** `fetch` for code that takes one, such as `src/store/google.ts`, by the same way. */
  fetchFor(service: ServiceName, about: Pick<ServiceCall, "signal" | "reasons">): Fetch {
    return async (input, init = {}) => {
      const { method, headers, body } = init;
      if (typeof input !== "string" || (body !== undefined && typeof body !== "string")) {
        throw new TypeError("Only an address and a text are sent to a service.");
      }
      const value = await this.json(service, input, {
        ...about,
        method: method === "POST" ? "POST" : "GET",
        headers: headers as Record<string, string>,
        ...(body === undefined ? {} : { body: body as string }),
      });
      return Response.json(value);
    };
  }

  /** What is wrong here is a mistake in the broker's code, so nothing is sent. */
  #check(service: ServiceName, url: string, method: string, sent: readonly string[]): void {
    const { hosts, posts } = RULES[service];
    const { protocol, host, pathname, href, username, password, hash } = new URL(url);
    if (
      protocol !== "https:" ||
      !hosts.includes(host) ||
      `${username}${password}${hash}` !== "" ||
      // An address that a URL's rules would change, such as one with `..`, is not the one meant.
      href !== url
    ) {
      throw new TypeError(`That is not an address of ${TITLES[service]}.`);
    }
    if (method === "POST" && !posts.some((post) => post.test(`${host}${pathname}`))) {
      throw new TypeError(`The broker sends no POST to that address of ${TITLES[service]}.`);
    }
    if (holdsSecret([url, ...sent].join("\n"), this.#foreign(service))) {
      throw new TypeError(`A credential of another service is not for ${TITLES[service]}.`);
    }
  }

  /**
   * Refuses work that makes many calls when the minute has no room for them, so that it does not
   * stop in the middle and make the first ones again.
   */
  needRoom(service: ServiceName, calls: number): void {
    const { perMinute } = RULES[service];
    const recent = this.#recent(service);
    const over = recent.length + calls - perMinute;
    if (over > 0) throw this.#busy(service, recent[over - 1] as number);
  }

  /** Counts a call, or refuses it when the last minute had as many as the service may get. */
  #count(service: ServiceName): void {
    this.needRoom(service, 1);
    this.#calls.set(service, [...this.#recent(service), this.#clock.monotonic()]);
  }

  /** When each call of the last minute was made. */
  #recent(service: ServiceName): number[] {
    const now = this.#clock.monotonic();
    return (this.#calls.get(service) ?? []).filter((at) => now - at < MINUTE_MS);
  }

  /** There is room once this call is a minute old. */
  #busy(service: ServiceName, at: number): Refusal {
    const seconds = Math.ceil((at + MINUTE_MS - this.#clock.monotonic()) / 1000);
    return new Refusal(
      "busy",
      `The operator calls ${TITLES[service]} at most ${RULES[service].perMinute} times a minute. Try again in ${seconds} s.`,
    );
  }
}

/** See docs/web/github/rate-limits-for-the-rest-api.md#exceeding-the-rate-limit. */
function kindOf({ status, headers }: Response): ServiceErrorKind {
  const paused = headers.has("retry-after") || headers.get("x-ratelimit-remaining") === "0";
  if (status === 429 || (status === 403 && paused)) return "limited";
  return status === 401 || status === 403 ? "refused" : "answered";
}

async function read(service: ServiceName, response: Response): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (response.body) {
    for await (const chunk of response.body as AsyncIterable<Uint8Array>) {
      size += chunk.length;
      // Leaving the loop cancels the rest.
      if (size > MAX_SERVICE_ANSWER_BYTES) throw failure(service, "unreadable");
      chunks.push(chunk);
    }
  }
  return Buffer.concat(chunks);
}

/**
 * The reason of a failure, when it is one of those asked for: OAuth's `error`, or the `status` of
 * Google's error object. Nothing else of the answer is looked at.
 */
function reasonIn(bytes: Buffer, reasons: readonly string[]): string | undefined {
  if (reasons.length === 0) return undefined;
  try {
    const { error } = JSON.parse(bytes.toString("utf8"));
    const given: unknown = typeof error === "string" ? error : error?.status;
    return reasons.find((reason) => reason === given);
  } catch {
    return undefined;
  }
}

/** An error in this code's own words. */
export function failure(
  service: ServiceName,
  kind: ServiceErrorKind,
  about: { status?: number; reason?: string | undefined } = {},
): ServiceError {
  const title = TITLES[service];
  const messages: Record<ServiceErrorKind, string> = {
    unreachable: `${title} could not be reached.`,
    slow: `${title} did not answer in time.`,
    cancelled: `The call to ${title} was cancelled.`,
    redirect: `${title} sent the broker to another address, which it does not follow.`,
    unreadable: `${title} answered something that the broker cannot read.`,
    refused: `${title} refused the credential${about.status ? ` (status ${about.status})` : ""}.`,
    limited: `${title} asks for a pause, after too many calls. Try again in a few minutes.`,
    answered: `${title} answered with the status ${about.status}.`,
  };
  return new ServiceError(kind, messages[kind], about);
}
