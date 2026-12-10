import { createHash, randomBytes } from "node:crypto";
import type { ServerResponse } from "node:http";
import { type FakeRequest, FakeServer, HttpError, json, type Reply } from "../http.ts";
import { remoteCompletions } from "../llm/openai.ts";
import { type Generation, meta, orError, query, SECONDS_UTC } from "./analytics.ts";
import {
  type ChatRequest,
  type Completions,
  fixedText,
  sendJson,
  sendStream,
  type Tokens,
} from "./chat.ts";
import {
  CATALOGS,
  catalogEntry,
  DEFAULT_PLANS,
  GENERATOR_KINDS,
  GENERATOR_PATHS,
  type GeneratorKind,
  type JobPlan,
  type MediaName,
  mediaBytes,
  mediaType,
  modelRecord,
  planOf,
} from "./generators.ts";

/**
 * A fake of OpenRouter for the e2e suite: the management API Codeman calls
 * (src/inference/openrouter.ts), the inference API OpenCode calls with a run's key, a model's
 * public record, the generators' catalogs and jobs the tools call with the same key
 * (src/tools/openrouter.ts, and ./generators.ts), and a control API under `/_fake/openrouter`.
 * Shapes follow docs/web/openrouter/.
 *
 * A generator's job is billed to its key when it completes, as a request is. A video holds its
 * cost against the key's limit from its submission to its end. The key's limit counts what it
 * spent and what its running videos hold: a spent key's job answers `403` with `limit_source`
 * `openrouter_key_limit`, and a video whose hold the limit cannot cover `402`. Polling URLs,
 * download URLs and the signed links of results are on `https://openrouter.ai`, which the e2e
 * build sends here.
 *
 * A request is billed when it finishes, but the key's `usage` and analytics see it only after
 * their lags, as OpenRouter's do: the 0-cost bug of
 * docs/plans/2026-10-15-refresh-openrouter-costs-from-any-run.md. A lag of null holds them
 * until the scenario settles. A key's limit is enforced on what it really spent, whatever the
 * lags.
 *
 * Control API, under `/_fake/openrouter`:
 *
 * - `GET /keys`: every key, with its secret, its `usage` as shown and its real `spend`;
 * - `PUT /keys/{hash}/usage` `{ usage }`: sets what a key spent, shown at once;
 * - `PUT /lags` `{ usageMs?, analyticsMs? }`: milliseconds, or null to hold until settled;
 * - `POST /settle` `{ hash? }`: shows now what the lags hold, for one key or all;
 * - `PUT /prices` `{ prompt, completion }`: USD per token;
 * - `PUT /completions` `{ name?, text }`: a fixed reply for the keys named `name`, or for all;
 * - `GET /generations`: every request billed, with its tokens, cost and times;
 * - `PUT /jobs/{kind}` `{ outcome, polls, cost, hold?, error? }`: how the next jobs of `image`,
 *   `video` or `speech` end (`JobPlan`), until the next reset;
 * - `GET /jobs`: every generator's job, with its key's hash, status, cost and hold.
 */

const API = "/api/v1";
const PAGE_SIZE = 100;

/** USD per token. */
export interface Prices {
  prompt: number;
  completion: number;
}

/** Lags in milliseconds; null holds until `settle`. */
export interface Lags {
  usageMs: number | null;
  analyticsMs: number | null;
}

export interface OpenRouterSetup {
  /** The management key's secret, which the management API requires. */
  managementKey: string;
  /** The account's credits, in USD: 100 by default. */
  credits?: number;
  prices?: Prices;
  lags?: Partial<Lags>;
  /** What answers chat completions by default, and again after each reset: `fixedText()` if absent. */
  completions?: Completions;
}

const DEFAULT_PRICES: Prices = { prompt: 0.000001, completion: 0.000004 };

interface Key {
  hash: string;
  secret: string;
  name: string;
  label: string;
  limit: number | null;
  limitReset: string | null;
  includeByokInLimit: boolean;
  disabled: boolean;
  createdAt: string;
  updatedAt: string | null;
  expiresAt: string | null;
  deleted: boolean;
  /** Added to what its generations cost, so a scenario can set its usage. */
  adjustment: number;
}

/** A key as the control API lists it, with what it really spent and what OpenRouter shows. */
export interface KeyState {
  hash: string;
  key: string;
  name: string;
  label: string;
  limit: number | null;
  disabled: boolean;
  deleted: boolean;
  expires_at: string | null;
  /** What the key's `usage` shows now. */
  usage: number;
  /** What it really spent: what its `usage` shows once billing has caught up. */
  spend: number;
  requests: number;
}

/** Where the jobs' polling and download URLs point: OpenRouter's, which the e2e build sends here. */
const ORIGIN = "https://openrouter.ai";

interface Job {
  id: string;
  kind: GeneratorKind;
  model: string;
  keyHash: string;
  status: "pending" | "in_progress" | JobPlan["outcome"];
  plan: JobPlan;
  /** Polls answered so far. */
  polls: number;
  /** USD billed when it completes, and held against the key's limit until it ends. */
  cost: number;
  hold: number;
  billed: boolean;
  format: MediaName;
  generationId: string;
  createdAt: number;
  /** The signed link to its result, once completed. */
  signed?: string;
}

/** A generator's job, as the control API lists it. */
export interface JobState {
  id: string;
  kind: GeneratorKind;
  model: string;
  keyHash: string;
  status: Job["status"];
  polls: number;
  hold: number;
  cost: number;
  billed: boolean;
  format: MediaName;
  createdAt: string;
}

export class OpenRouterFake {
  readonly server: FakeServer;
  readonly #setup: OpenRouterSetup;
  readonly #now: () => number;
  readonly #keys: Key[] = [];
  readonly #generations: Generation[] = [];
  readonly #completions = new Map<string, Completions>();
  #fallback: Completions = fixedText();
  #lags: Lags = { usageMs: 0, analyticsMs: 0 };
  #prices: Prices = DEFAULT_PRICES;
  /** The account's credits a scenario set, until the next reset; the setup's otherwise. */
  #creditsSet: number | undefined;
  readonly #jobs: Job[] = [];
  readonly #plans = new Map<GeneratorKind, JobPlan>();
  /** The signed links of completed jobs' results, by their token: they open without a key. */
  readonly #signed = new Map<string, { bytes: Buffer; type: string }>();

  constructor(setup: OpenRouterSetup, options: { now?: () => number } = {}) {
    this.#setup = setup;
    this.#now = options.now ?? Date.now;
    this.#defaults();
    const server = new FakeServer("openrouter");
    this.server = server;

    server.route("GET", `${API}/keys`, (request) => this.#listKeys(request));
    server.route("POST", `${API}/keys`, (request) => this.#createKey(request));
    server.route("GET", `${API}/keys/{hash}`, (request) => {
      this.#management(request);
      return json({ data: this.#view(this.#managed(request.params.hash)) });
    });
    server.route("PATCH", `${API}/keys/{hash}`, (request) => this.#updateKey(request));
    server.route("DELETE", `${API}/keys/{hash}`, (request) => {
      this.#management(request);
      this.#managed(request.params.hash).deleted = true;
      return json({ deleted: true });
    });
    server.route("GET", `${API}/key`, (request) => this.#currentKey(request));
    server.route("GET", `${API}/credits`, (request) => {
      this.#management(request);
      const usage = this.#keys.reduce((total, key) => total + this.#usage(key), 0);
      return json({ data: { total_credits: this.#credits(), total_usage: usage } });
    });
    server.route("POST", `${API}/analytics/query`, (request) => {
      this.#management(request);
      return json(query(request.json(), this.#generations, this.#now()));
    });
    server.route("GET", `${API}/analytics/meta`, (request) => {
      this.#management(request);
      return json(meta());
    });
    server.route("POST", `${API}/chat/completions`, (request, response) =>
      this.#chat(request, response),
    );
    // A model's record, public: a generator's for a model of the generators' catalogs, else a
    // language model's on chat completions, as the fake serves every model there
    // (docs/web/openrouter/get-a-model-by-its-slug.md).
    server.route("GET", `${API}/model/{author}/{slug}`, (request) =>
      json({ data: modelRecord(`${request.params.author}/${request.params.slug}`) }),
    );
    for (const kind of GENERATOR_KINDS) this.#generatorRoutes(server, kind);
    // A signed link to a result, which opens it without a key, until it expires.
    server.route("GET", "/signed/{token}", (request) => {
      const found = this.#signed.get(request.params.token ?? "");
      if (!found) throw orError(404, "Not found");
      return { status: 200, body: found.bytes, headers: { "content-type": found.type } };
    });

    server.control("GET", "/openrouter/keys", () => json(this.keys()));
    server.control("PUT", "/openrouter/keys/{hash}/usage", (request) => {
      const { usage } = (request.json() ?? {}) as { usage?: unknown };
      if (typeof usage !== "number" || !(usage >= 0)) {
        throw new HttpError(400, { message: "The body is { usage }, in USD." });
      }
      this.setUsage(request.params.hash ?? "", usage);
      return { status: 204 };
    });
    server.control("PUT", "/openrouter/lags", (request) => {
      this.lags(lagsOf(request.json()));
      return { status: 204 };
    });
    server.control("POST", "/openrouter/settle", (request) => {
      const { hash } = (request.body.length > 0 ? request.json() : {}) as { hash?: unknown };
      this.settle(typeof hash === "string" ? hash : undefined);
      return { status: 204 };
    });
    server.control("PUT", "/openrouter/credits", (request) => {
      const { credits } = (request.json() ?? {}) as { credits?: unknown };
      if (typeof credits !== "number" || !(credits >= 0)) {
        throw new HttpError(400, { message: "The body is { credits }, in USD." });
      }
      this.credits(credits);
      return { status: 204 };
    });
    server.control("PUT", "/openrouter/prices", (request) => {
      this.prices(pricesOf(request.json()));
      return { status: 204 };
    });
    server.control("PUT", "/openrouter/completions", (request) => {
      const { name, text } = (request.json() ?? {}) as { name?: unknown; text?: unknown };
      if ((name !== undefined && typeof name !== "string") || typeof text !== "string") {
        throw new HttpError(400, { message: "The body is { text } and an optional key name." });
      }
      this.completions(name, fixedText(text));
      return { status: 204 };
    });
    server.control("GET", "/openrouter/generations", () => json(this.#generations));
    server.control("PUT", "/openrouter/jobs/{kind}", (request) => {
      const kind = request.params.kind as GeneratorKind;
      if (!GENERATOR_KINDS.includes(kind)) {
        throw new HttpError(404, { message: `Jobs are ${GENERATOR_KINDS.join(", ")}.` });
      }
      this.plan(kind, planOf(request.json()));
      return { status: 204 };
    });
    server.control("GET", "/openrouter/jobs", () => json(this.jobs()));
    server.onReset(() => {
      this.#keys.length = 0;
      this.#generations.length = 0;
      this.#completions.clear();
      this.#jobs.length = 0;
      this.#signed.clear();
      this.#defaults();
    });
  }

  /** Every key, deleted ones included, with what it spent. */
  keys(): KeyState[] {
    return this.#keys.map((key) => ({
      hash: key.hash,
      key: key.secret,
      name: key.name,
      label: key.label,
      limit: key.limit,
      disabled: key.disabled,
      deleted: key.deleted,
      expires_at: key.expiresAt,
      usage: this.#usage(key),
      spend: this.#spend(key),
      requests: this.#generations.filter((g) => g.keyHash === key.hash).length,
    }));
  }

  /** How the next jobs of `kind` end, until the next reset. */
  plan(kind: GeneratorKind, plan: JobPlan): void {
    this.#plans.set(kind, plan);
  }

  /** Every generator's job, oldest first. */
  jobs(): JobState[] {
    return this.#jobs.map((job) => ({
      id: job.id,
      kind: job.kind,
      model: job.model,
      keyHash: job.keyHash,
      status: job.status,
      polls: job.polls,
      hold: job.hold,
      cost: job.cost,
      billed: job.billed,
      format: job.format,
      createdAt: new Date(job.createdAt).toISOString(),
    }));
  }

  /** Answers the chat completions of the keys named `name`, or of every other key without one. */
  completions(name: string | undefined, completions: Completions): void {
    if (name === undefined) this.#fallback = completions;
    else this.#completions.set(name, completions);
  }

  /** Changes the lags given; what is already billed or counted stays so. */
  lags(lags: Partial<Lags>): void {
    this.#lags = { ...this.#lags, ...lags };
    for (const generation of this.#generations) {
      if (generation.billedAt > this.#now() && lags.usageMs !== undefined) {
        generation.billedAt = after(generation.at, lags.usageMs);
      }
      if (generation.countedAt > this.#now() && lags.analyticsMs !== undefined) {
        generation.countedAt = after(generation.at, lags.analyticsMs);
      }
    }
  }

  /** Bills and counts now what the lags still hold, for one key or every key. */
  settle(hash?: string): void {
    const now = this.#now();
    for (const generation of this.#generations) {
      if (hash !== undefined && generation.keyHash !== hash) continue;
      generation.billedAt = Math.min(generation.billedAt, now);
      generation.countedAt = Math.min(generation.countedAt, now);
    }
  }

  /** Sets the account's credits, in USD, until the next reset. */
  credits(credits: number): void {
    this.#creditsSet = credits;
  }

  prices(prices: Prices): void {
    this.#prices = prices;
  }

  /** Sets what a key spent, in USD, and shows it at once in the key's usage. */
  setUsage(hash: string, usage: number): void {
    const key = this.#keys.find((candidate) => candidate.hash === hash);
    if (!key) throw new HttpError(404, { message: `No key ${hash}.` });
    const now = this.#now();
    let billed = 0;
    for (const generation of this.#generations) {
      if (generation.keyHash !== hash) continue;
      generation.billedAt = Math.min(generation.billedAt, now);
      billed += generation.cost;
    }
    key.adjustment = usage - billed;
  }

  #defaults(): void {
    this.#plans.clear();
    this.#fallback = this.#setup.completions ?? fixedText();
    this.#lags = { usageMs: 0, analyticsMs: 0, ...this.#setup.lags };
    this.#prices = this.#setup.prices ?? DEFAULT_PRICES;
    this.#creditsSet = undefined;
  }

  #credits(): number {
    return this.#creditsSet ?? this.#setup.credits ?? 100;
  }

  /** What the key's usage shows now. */
  #usage(key: Key): number {
    const now = this.#now();
    return this.#generations.reduce(
      (total, g) => (g.keyHash === key.hash && g.billedAt <= now ? total + g.cost : total),
      key.adjustment,
    );
  }

  /** What the key really spent. */
  #spend(key: Key): number {
    return this.#generations.reduce(
      (total, g) => (g.keyHash === key.hash ? total + g.cost : total),
      key.adjustment,
    );
  }

  /** What the key's running videos hold against its limit ("Holds and charges"). */
  #held(key: Key): number {
    return this.#jobs.reduce(
      (total, job) => (job.keyHash === key.hash && running(job) ? total + job.hold : total),
      0,
    );
  }

  /** What remains of the key's limit, holds included; undefined without a limit. */
  #remaining(key: Key): number | undefined {
    return key.limit === null
      ? undefined
      : Math.max(0, key.limit - this.#spend(key) - this.#held(key));
  }

  /** Requires the management key (errors-and-debugging.md and get-remaining-credits.md). */
  #management(request: FakeRequest): void {
    if (!request.bearer) throw orError(401, "Missing Authentication header");
    if (request.bearer === this.#setup.managementKey) return;
    if (this.#keys.some((key) => key.secret === request.bearer && !key.deleted)) {
      throw orError(403, "Only management keys can perform this operation");
    }
    throw orError(401, "User not found.");
  }

  /** A key of the account by hash; deleted keys are gone. */
  #managed(hash: string | undefined): Key {
    const key = this.#keys.find((candidate) => candidate.hash === hash && !candidate.deleted);
    if (!key) throw orError(404, "Key not found");
    return key;
  }

  /** A key's details, as list-api-keys.md lists them. */
  #view(key: Key) {
    const usage = this.#usage(key);
    return {
      hash: key.hash,
      name: key.name,
      label: key.label,
      disabled: key.disabled,
      limit: key.limit,
      limit_remaining: key.limit === null ? null : Math.max(0, key.limit - usage),
      limit_reset: key.limitReset,
      include_byok_in_limit: key.includeByokInLimit,
      // An e2e run's keys live less than a day: each window holds all their usage.
      usage,
      usage_daily: usage,
      usage_weekly: usage,
      usage_monthly: usage,
      byok_usage: 0,
      byok_usage_daily: 0,
      byok_usage_weekly: 0,
      byok_usage_monthly: 0,
      created_at: key.createdAt,
      updated_at: key.updatedAt,
      expires_at: key.expiresAt,
      workspace_id: null,
      creator_user_id: null,
    };
  }

  #listKeys(request: FakeRequest): Reply {
    this.#management(request);
    const disabled = request.query.get("include_disabled") === "true";
    const offset = Number(request.query.get("offset") ?? 0);
    if (!Number.isInteger(offset) || offset < 0) {
      throw orError(400, "offset must be a non-negative integer.");
    }
    const keys = this.#keys.filter((key) => !key.deleted && (disabled || !key.disabled));
    return json({
      data: keys.slice(offset, offset + PAGE_SIZE).map((key) => this.#view(key)),
    });
  }

  /** create-a-new-api-key.md: `name`, and optional `limit`, `limit_reset` and `expires_at`. */
  #createKey(request: FakeRequest): Reply {
    this.#management(request);
    const body = (request.json() ?? {}) as Record<string, unknown>;
    if (typeof body.name !== "string" || body.name === "") throw orError(400, "name is required.");
    const limit = optionalLimit(body.limit);
    const expiresAt = body.expires_at ?? null;
    if (expiresAt !== null) {
      if (typeof expiresAt !== "string" || !SECONDS_UTC.test(expiresAt)) {
        throw orError(400, "expires_at must be ISO 8601 UTC with seconds.");
      }
      if (Date.parse(expiresAt) <= this.#now()) throw orError(400, "expires_at is in the past.");
    }
    const secret = `sk-or-v1-${randomBytes(32).toString("hex")}`;
    const key: Key = {
      hash: createHash("sha256").update(secret).digest("hex"),
      secret,
      name: body.name,
      label: `${secret.slice(0, 12)}...${secret.slice(-3)}`,
      limit,
      limitReset: limitResetOf(body.limit_reset),
      includeByokInLimit: body.include_byok_in_limit === true,
      disabled: false,
      createdAt: new Date(this.#now()).toISOString(),
      updatedAt: null,
      expiresAt: expiresAt as string | null,
      deleted: false,
      adjustment: 0,
    };
    this.#keys.push(key);
    return json({ data: this.#view(key), key: secret }, 201);
  }

  /** update-an-api-key.md: `disabled`, `name`, `limit`, `limit_reset`, `include_byok_in_limit`. */
  #updateKey(request: FakeRequest): Reply {
    this.#management(request);
    const key = this.#managed(request.params.hash);
    const body = (request.json() ?? {}) as Record<string, unknown>;
    if (body.disabled !== undefined && typeof body.disabled !== "boolean") {
      throw orError(400, "disabled must be a boolean.");
    }
    if (body.name !== undefined && (typeof body.name !== "string" || body.name === "")) {
      throw orError(400, "name must be a non-empty string.");
    }
    const limit = body.limit === undefined ? key.limit : optionalLimit(body.limit);
    const limitReset =
      body.limit_reset === undefined ? key.limitReset : limitResetOf(body.limit_reset);
    if (body.disabled !== undefined) key.disabled = body.disabled as boolean;
    if (body.name !== undefined) key.name = body.name as string;
    if (body.include_byok_in_limit !== undefined) {
      key.includeByokInLimit = body.include_byok_in_limit === true;
    }
    key.limit = limit;
    key.limitReset = limitReset;
    key.updatedAt = new Date(this.#now()).toISOString();
    return json({ data: this.#view(key) });
  }

  /** The key a request authenticates with, for inference: 401 unless it is live. */
  #inferenceKey(request: FakeRequest): Key {
    if (!request.bearer) throw orError(401, "Missing Authentication header");
    if (request.bearer === this.#setup.managementKey) {
      throw orError(403, "Management keys cannot be used for inference.");
    }
    const key = this.#keys.find((candidate) => candidate.secret === request.bearer);
    if (!key || key.deleted) throw orError(401, "User not found.");
    if (key.disabled) throw orError(401, "This API key is disabled.");
    if (key.expiresAt !== null && Date.parse(key.expiresAt) <= this.#now()) {
      throw orError(401, "This API key has expired.");
    }
    return key;
  }

  /** get-current-api-key.md, from limits.md's "Checking your limits". */
  #currentKey(request: FakeRequest): Reply {
    if (request.bearer && request.bearer === this.#setup.managementKey) {
      return json({
        data: {
          label: `${request.bearer.slice(0, 12)}...${request.bearer.slice(-3)}`,
          limit: null,
          limit_remaining: null,
          limit_reset: null,
          include_byok_in_limit: false,
          usage: 0,
          usage_daily: 0,
          usage_weekly: 0,
          usage_monthly: 0,
          is_free_tier: false,
          is_management_key: true,
          is_provisioning_key: true,
          expires_at: null,
          budgets: [],
          effective_budget: null,
        },
      });
    }
    const view = this.#view(this.#inferenceKey(request));
    return json({
      data: {
        label: view.label,
        limit: view.limit,
        limit_remaining: view.limit_remaining,
        limit_reset: view.limit_reset,
        include_byok_in_limit: view.include_byok_in_limit,
        usage: view.usage,
        usage_daily: view.usage_daily,
        usage_weekly: view.usage_weekly,
        usage_monthly: view.usage_monthly,
        byok_usage: 0,
        byok_usage_daily: 0,
        byok_usage_weekly: 0,
        byok_usage_monthly: 0,
        is_free_tier: false,
        is_management_key: false,
        is_provisioning_key: false,
        expires_at: view.expires_at,
        budgets: [],
        effective_budget: null,
      },
    });
  }

  async #chat(request: FakeRequest, response: ServerResponse): Promise<undefined> {
    const key = this.#inferenceKey(request);
    const body = request.json() as ChatRequest;
    if (typeof body?.model !== "string" || !Array.isArray(body.messages)) {
      throw orError(400, "model and messages are required.");
    }
    // limits.md, "Handling 402 errors": the key's limit, then the account's credits.
    if (key.limit !== null && this.#spend(key) + this.#held(key) >= key.limit) {
      throw orError(402, "Key limit exceeded. Raise the key's credit limit to continue.", {
        limit_source: "openrouter_key_limit",
        remedy_hint: "Raise the key's credit limit or wait for it to reset.",
      });
    }
    const spent = this.#keys.reduce((total, candidate) => total + this.#spend(candidate), 0);
    if (spent >= this.#credits()) {
      throw orError(402, "Insufficient credits. Add more using https://openrouter.ai/credits", {
        limit_source: "openrouter_credits",
        remedy_hint: "Add credits at https://openrouter.ai/settings/credits.",
      });
    }
    const completions = this.#completions.get(key.name) ?? this.#fallback;
    const started = this.#now();
    const reply = await completions(body, {
      keyHash: key.hash,
      keyName: key.name,
      keyLabel: key.label,
    });
    const id = `gen-${Math.floor(started / 1000)}-${randomBytes(10).toString("base64url")}`;
    const envelope = {
      id,
      created: Math.floor(started / 1000),
      model: body.model,
      price: (tokens: Tokens) => this.#price(tokens),
    };
    const served = body.stream
      ? await sendStream(response, reply, body, envelope)
      : await sendJson(response, reply, body, envelope);
    this.#record(id, key, body.model, started, served.tokens);
    return undefined;
  }

  /**
   * A kind's catalog, public; its jobs' submission and polls, with a run's key; and a video's
   * content, with the same key (docs/web/openrouter/).
   */
  #generatorRoutes(server: FakeServer, kind: GeneratorKind): void {
    const paths = GENERATOR_PATHS[kind];
    server.route("GET", `${API}${paths.catalog}`, () => json({ data: CATALOGS[kind] }));
    if (kind === "image") {
      // "Per-Endpoint Records", public: one provider, which takes what the model lists.
      server.route("GET", `${API}${paths.catalog}/{author}/{slug}/endpoints`, (request) => {
        const id = `${request.params.author}/${request.params.slug}`;
        const found = catalogEntry(id);
        if (found?.kind !== "image") throw orError(404, `Unknown image model: ${id}.`);
        return json({
          id,
          endpoints: [
            {
              provider_name: "E2E",
              provider_slug: "e2e",
              supported_parameters: found.entry.supported_parameters,
            },
          ],
        });
      });
    }
    server.route("POST", `${API}${paths.jobs}`, (request) => this.#submit(request, kind));
    server.route("GET", `${API}${paths.jobs}/{id}`, (request) => this.#poll(request, kind));
    if (kind === "video") {
      server.route("GET", `${API}${paths.jobs}/{id}/content`, (request) => {
        const job = this.#job(request, kind);
        if (job.status !== "completed") throw orError(404, "The video is not ready.");
        return { status: 200, body: mediaBytes("mp4"), headers: { "content-type": "video/mp4" } };
      });
    }
  }

  #submit(request: FakeRequest, kind: GeneratorKind): Reply {
    const key = this.#inferenceKey(request);
    const body = (request.json() ?? {}) as Record<string, unknown>;
    const format = checkedJob(kind, body);
    const plan = this.#plans.get(kind) ?? DEFAULT_PLANS[kind];
    const remaining = this.#remaining(key);
    // "Budget limits": a spent key's request fails before it reaches a provider.
    if (remaining !== undefined && remaining <= 0) throw keyLimit(key, this.#spend(key));
    const cost = plan.cost === "remaining" ? (remaining ?? 0) : plan.cost;
    const hold =
      kind !== "video" ? 0 : plan.hold === "remaining" ? (remaining ?? 0) : (plan.hold ?? cost);
    // "Errors from POST /api/v1/videos": a key limit short of the hold.
    if (remaining !== undefined && hold > remaining) {
      throw orError(402, "The key's limit does not cover this video's hold.", {
        limit_source: "openrouter_key_limit",
        remedy_hint: "Raise the key's credit limit, or wait for running jobs to finish.",
      });
    }
    const spent = this.#keys.reduce((total, one) => total + this.#spend(one) + this.#held(one), 0);
    if (spent + hold >= this.#credits()) {
      throw orError(402, "Insufficient credits. Add more using https://openrouter.ai/credits", {
        limit_source: "openrouter_credits",
        remedy_hint: "Add credits at https://openrouter.ai/settings/credits.",
      });
    }
    const id = `${kind.slice(0, 3)}-${randomBytes(9).toString("base64url")}`;
    const job: Job = {
      id,
      kind,
      model: String(body.model),
      keyHash: key.hash,
      status: "pending",
      plan,
      polls: 0,
      cost,
      hold,
      billed: false,
      format,
      generationId: `gen-${kind === "speech" ? "tts" : kind.slice(0, 3)}-${randomBytes(9).toString("base64url")}`,
      createdAt: this.#now(),
    };
    this.#jobs.push(job);
    return json(
      {
        id,
        ...(kind === "video" ? {} : { generation_id: job.generationId }),
        polling_url: `${ORIGIN}${API}${GENERATOR_PATHS[kind].jobs}/${id}`,
        status: "pending",
      },
      202,
    );
  }

  #poll(request: FakeRequest, kind: GeneratorKind): Reply {
    const job = this.#job(request, kind);
    if (running(job)) {
      job.polls++;
      if (job.polls <= job.plan.polls) job.status = "in_progress";
      else this.#finish(job);
    }
    return json(this.#jobView(job));
  }

  /** The job of a poll, for its own key only. */
  #job(request: FakeRequest, kind: GeneratorKind): Job {
    const key = this.#inferenceKey(request);
    const job = this.#jobs.find(
      (one) => one.id === request.params.id && one.kind === kind && one.keyHash === key.hash,
    );
    if (!job) throw orError(404, "Job not found");
    return job;
  }

  /** Ends a job as its plan says: billed to its key when it completes, its hold released. */
  #finish(job: Job): void {
    job.status = job.plan.outcome;
    if (job.status !== "completed") return;
    const key = this.#keys.find((one) => one.hash === job.keyHash) as Key;
    const at = this.#now();
    this.#generations.push({
      id: job.generationId,
      keyHash: key.hash,
      model: job.model,
      at,
      billedAt: after(at, this.#lags.usageMs),
      countedAt: after(at, this.#lags.analyticsMs),
      promptTokens: 0,
      completionTokens: 0,
      cachedTokens: 0,
      cost: job.cost,
      throughput: null,
    });
    job.billed = true;
    const token = randomBytes(18).toString("base64url");
    this.#signed.set(token, { bytes: mediaBytes(job.format), type: mediaType(job.format) });
    job.signed = `${ORIGIN}/signed/${token}?expires=86400`;
  }

  /** A job as its poll answers it. */
  #jobView(job: Job): Record<string, unknown> {
    const answer: Record<string, unknown> = { id: job.id, status: job.status };
    if (job.kind !== "video" || job.status === "completed") {
      answer.generation_id = job.generationId;
    }
    if (job.status === "failed") {
      answer.error = job.plan.error ?? "The provider failed to generate the output.";
    }
    if (job.status !== "completed" || !job.signed) return answer;
    const expires = new Date(this.#now() + 86_400_000).toISOString();
    if (job.kind === "image") {
      return { ...answer, urls: [job.signed], expires_at: expires, usage: { cost: job.cost } };
    }
    if (job.kind === "speech") {
      return { ...answer, url: job.signed, media_type: mediaType(job.format), expires_at: expires };
    }
    return {
      ...answer,
      unsigned_urls: [`${ORIGIN}${API}/videos/${job.id}/content`],
      urls: [job.signed],
      expires_at: expires,
      usage: { cost: job.cost, is_byok: false },
    };
  }

  #price(tokens: Tokens): number {
    return (
      tokens.prompt_tokens * this.#prices.prompt +
      tokens.completion_tokens * this.#prices.completion
    );
  }

  /** Bills a finished request, seen by usage and analytics after their lags. */
  #record(id: string, key: Key, model: string, started: number, tokens: Tokens): void {
    const at = this.#now();
    const ms = tokens.generationMs ?? at - started;
    this.#generations.push({
      id,
      keyHash: key.hash,
      model,
      at,
      billedAt: after(at, this.#lags.usageMs),
      countedAt: after(at, this.#lags.analyticsMs),
      promptTokens: tokens.prompt_tokens,
      completionTokens: tokens.completion_tokens,
      cachedTokens: tokens.cached_tokens ?? 0,
      cost: this.#price(tokens),
      throughput:
        tokens.completion_tokens > 0 && ms > 0 ? tokens.completion_tokens / (ms / 1000) : null,
    });
  }
}

function after(at: number, lag: number | null): number {
  return lag === null ? Number.POSITIVE_INFINITY : at + lag;
}

function running(job: Job): boolean {
  return job.status === "pending" || job.status === "in_progress";
}

/** A spent key limit's `403` ("Handling 403 budget errors" in limits.md). */
function keyLimit(key: Key, spent: number): HttpError {
  return orError(403, "Key limit exceeded. Raise the key's credit limit to continue.", {
    limit_source: "openrouter_key_limit",
    scope: "key_limit",
    limit_usd: key.limit,
    spend_usd: spent,
    remedy_hint: "Raise the key's credit limit or wait for it to reset.",
  });
}

/**
 * Checks a job's body against its model's catalog entry, as OpenRouter answers `400` for a value
 * the model does not support; returns the format of the result it makes.
 */
function checkedJob(kind: GeneratorKind, body: Record<string, unknown>): MediaName {
  const model = typeof body.model === "string" ? body.model : "";
  const found = catalogEntry(model);
  if (!found || found.kind !== kind) throw orError(400, `Unknown ${kind} model: ${model}.`);
  const entry = found.entry;
  const text = kind === "speech" ? body.input : body.prompt;
  if (typeof text !== "string" || text.trim() === "") {
    throw orError(400, `${kind === "speech" ? "input" : "prompt"} is required.`);
  }
  const among = (field: string, allowed: unknown) => {
    const value = body[field];
    const values = Array.isArray(allowed)
      ? allowed
      : ((allowed as { values?: unknown[] } | undefined)?.values ?? []);
    if (value !== undefined && !values.includes(value)) {
      throw orError(400, `${field} must be one of ${values.join(", ")}.`);
    }
  };
  const images = (field: string, max: number) => {
    const value = body[field];
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > max) {
      throw orError(400, `${field} takes at most ${max} images.`);
    }
    for (const one of value) {
      const url = (one as { image_url?: { url?: unknown } })?.image_url?.url;
      if (
        (one as { type?: unknown })?.type !== "image_url" ||
        typeof url !== "string" ||
        !(url.startsWith("data:image/") || url.startsWith("https://"))
      ) {
        throw orError(400, `${field} holds image_url entries, each a data URL or an HTTPS URL.`);
      }
    }
    return value as { frame_type?: unknown }[];
  };
  if (kind === "image") {
    const params = entry.supported_parameters as Record<string, { max?: number }>;
    among("aspect_ratio", params.aspect_ratio);
    among("resolution", params.resolution);
    among("output_format", params.output_format);
    images("input_references", params.input_references?.max ?? 0);
    const format = body.output_format;
    return format === "webp" || format === "jpeg" ? format : "png";
  }
  if (kind === "video") {
    among("duration", entry.supported_durations);
    among("resolution", entry.supported_resolutions);
    among("aspect_ratio", entry.supported_aspect_ratios);
    for (const frame of images("frame_images", 2)) {
      if (!(entry.supported_frame_images as unknown[]).includes(frame.frame_type)) {
        throw orError(400, "frame_type is not one this model takes.");
      }
    }
    return "mp4";
  }
  const params = (entry.output_modalities as { supported_parameters: Record<string, unknown> }[])[0]
    ?.supported_parameters;
  among("voice", params?.voice);
  among("response_format", params?.response_format);
  const format = body.response_format;
  return format === "mp3" || format === "wav" ? format : "pcm";
}

function optionalLimit(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw orError(400, "limit must be a non-negative number of USD.");
  }
  return value;
}

function limitResetOf(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (value !== "daily" && value !== "weekly" && value !== "monthly") {
    throw orError(400, "limit_reset is daily, weekly, monthly or null.");
  }
  return value;
}

function lagsOf(value: unknown): Partial<Lags> {
  const body = (typeof value === "object" && value !== null ? value : {}) as Record<
    string,
    unknown
  >;
  const lag = (field: unknown) =>
    field === undefined || field === null || (typeof field === "number" && field >= 0);
  if (!lag(body.usageMs) || !lag(body.analyticsMs)) {
    throw new HttpError(400, {
      message: "Lags are usageMs and analyticsMs: milliseconds, or null to hold until settled.",
    });
  }
  const lags: Partial<Lags> = {};
  if (body.usageMs !== undefined) lags.usageMs = body.usageMs as number | null;
  if (body.analyticsMs !== undefined) lags.analyticsMs = body.analyticsMs as number | null;
  return lags;
}

function pricesOf(value: unknown): Prices {
  const body = (typeof value === "object" && value !== null ? value : {}) as Record<
    string,
    unknown
  >;
  const price = (field: unknown) => typeof field === "number" && field >= 0;
  if (!price(body.prompt) || !price(body.completion)) {
    throw new HttpError(400, { message: "Prices are prompt and completion, in USD per token." });
  }
  return { prompt: body.prompt as number, completion: body.completion as number };
}

/**
 * The fake for e2e/fakes/main.ts. `FAKE_OPENROUTER` holds its setup as JSON:
 * `{ managementKey, credits?, prices?: { prompt, completion }, lags?: { usageMs, analyticsMs } }`;
 * without it, the management key is `FAKE_OPENROUTER_MANAGEMENT_KEY`. `FAKE_OPENROUTER_COMPLETIONS`,
 * the scripted model's origin, answers chat completions from it (e2e/fakes/llm/).
 */
export function fromEnv(env: NodeJS.ProcessEnv): FakeServer {
  const setup = (env.FAKE_OPENROUTER ? JSON.parse(env.FAKE_OPENROUTER) : {}) as Record<
    string,
    unknown
  >;
  const managementKey = setup.managementKey ?? env.FAKE_OPENROUTER_MANAGEMENT_KEY;
  if (typeof managementKey !== "string" || managementKey === "") {
    throw new Error("The fake OpenRouter needs a management key: FAKE_OPENROUTER_MANAGEMENT_KEY.");
  }
  if (setup.credits !== undefined && typeof setup.credits !== "number") {
    throw new Error("FAKE_OPENROUTER's credits must be a number.");
  }
  const model = env.FAKE_OPENROUTER_COMPLETIONS;
  if (model !== undefined && URL.parse(model)?.origin !== model) {
    throw new Error("FAKE_OPENROUTER_COMPLETIONS must be an origin, such as http://llm:8080.");
  }
  try {
    return new OpenRouterFake({
      managementKey,
      credits: setup.credits as number | undefined,
      prices: setup.prices === undefined ? undefined : pricesOf(setup.prices),
      lags: setup.lags === undefined ? undefined : lagsOf(setup.lags),
      completions: model === undefined ? undefined : remoteCompletions(model),
    }).server;
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    throw new Error(`FAKE_OPENROUTER: ${(error.body as { message: string }).message}`);
  }
}
