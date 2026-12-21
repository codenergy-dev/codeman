import { readdirSync, readFileSync } from "node:fs";
import { request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { request as httpsRequest } from "node:https";
import { type FakeRequest, FakeServer, HttpError, json, type Reply } from "../http.ts";
import type { ChatRequest } from "../openrouter/chat.ts";
import { forward } from "../runpod/proxy.ts";
import { fromAgent, identify } from "./identify.ts";
import { ScriptedModel } from "./model.ts";
import { reply, sendReply, type WireReply } from "./openai.ts";
import { isScenarioName, scriptOf } from "./script.ts";

/**
 * The tee of an e2e pod image: it takes the engine's port (Ollama's 11434, vLLM's 8000), in
 * front of the real engine moved one port up, so Codeman's gateway runs on a CPU with the
 * scripted model's replies (decision 3 and spike 0.1 of
 * docs/plans/2026-10-20-end-to-end-test-suite.md). The gateway is its e2e bundle,
 * `e2e/.build/gateway.js`: the code of `dist/gateway.js`, with the e2e build's redirects
 * (decision 11).
 *
 * - **Chat from the agent** (`POST /v1/chat/completions` whose user messages hold Codeman's
 *   harness prompt): the engine gets a short fixed prompt instead, with `temperature: 0`,
 *   `max_tokens` capped and the same model, plus a `ping` tool when the agent offered tools. Once
 *   the engine's reply has ended, the agent gets the scripted reply, streamed or whole as it asked.
 *   An engine error goes back unchanged instead.
 * - **Other chat**, such as the gateway's probe of tool calls (src/gateway/vllm.ts), goes to the
 *   engine unchanged: the probe needs the engine's own parsed tool call.
 * - **`GET /api/ps`** (Ollama): `size_vram` is rewritten against a virtual VRAM budget, so the
 *   gateway's fit (src/gateway/pod.ts, `prepareOllama`; fit.ts, `onGpu`) searches on the engine's
 *   real sizes. On a CPU, Ollama reports `size_vram: 0`.
 * - **`POST /api/pull`** (Ollama): answered without a registry, from the engine's `/api/tags`.
 *   Offline, a real pull fails or hangs even when the model is present (spike 0.1).
 * - **Every other route** goes to the engine unchanged: those the gateway calls are Ollama's
 *   `/api/version`, `/api/show`, `/api/tags`, `/api/generate` (the load, `keep_alive: -1`, and the
 *   first prompt), and vLLM's `/health`, `/v1/models` and `/metrics`; the agent's `/v1/models`
 *   and `/v1/completions` too.
 *
 * Its inspection API, `/_fake/tee/` on its own port and on the engine's:
 *
 * - `GET /requests`: each chat request, with what the scripted model takes it for, and when the
 *   engine started and ended it, its status, usage and error, so a scenario can count how many ran
 *   at once;
 * - `DELETE /requests`;
 * - `GET /runners`: the engine's runner processes in the pod, such as Ollama's `llama-server`,
 *   with their arguments, and the context (`-c`) and parallel requests (`-np`) they name;
 * - `GET /slots`: the runners' slots (llama-server's `/slots`), each with its context, and the
 *   most that processed at once, sampled while agents' requests were at the engine; for vLLM,
 *   which has no runner, the most requests its `/metrics` said were running, and waiting;
 * - `PUT /vram` `{ bytes }`: the virtual VRAM, or null to leave `/api/ps` as the engine says.
 *
 * With `meet`, the agents' turns wait before the engine until turns of that many issues wait
 * together, or each one's timeout passes; the first meet releases them at once, and ends the
 * holding. So a scenario's agents, which start seconds apart, are certain to meet at the engine.
 */

/** Where the scripted replies come from: the scripted model's server, or one in this process. */
export type ScriptSource = (request: ChatRequest, signal: AbortSignal) => Promise<WireReply>;

/** The short prompt the engine gets in place of the agent's. */
export const ENGINE_PROMPT = "Reply with the single word OK.";

/** The tool the engine gets when the agent offered tools, so its tool-call parser runs. */
export const PING_TOOL = {
  type: "function",
  function: {
    name: "ping",
    description: "Checks that tools work. Takes no arguments.",
    parameters: { type: "object", properties: {} },
  },
};

export interface TeeSetup {
  /** The real engine's origin, such as `http://127.0.0.1:11435`. */
  engine: string;
  script: ScriptSource;
  /** The virtual VRAM for `/api/ps`, in bytes; undefined leaves it as the engine says. */
  vramBytes?: number | undefined;
  /** The engine's `max_tokens` for an agent's request: 8 by default. */
  maxTokens?: number;
  /** Where the pod's processes are listed: `/proc` by default. */
  proc?: string;
  /** How often the runners' slots are sampled while agents' requests are at the engine. */
  slotsIntervalMs?: number;
  /**
   * Whether the engine is vLLM, whose `/metrics` gauges `vllm:num_requests_running` and
   * `vllm:num_requests_waiting` are sampled in place of slots.
   */
  vllm?: boolean;
  /**
   * Holds the agents' turns (the requests the scripted model tells the issue of) before the
   * engine until turns of `issues` issues are held together, then sends them to the engine at
   * once; a turn held `timeoutMs` goes on alone. Holding ends with the first meet.
   */
  meet?: { issues: number; timeoutMs: number } | undefined;
}

/** The runners' slots, as `GET /_fake/tee/slots` gives them. */
export interface TeeSlots {
  /** Each slot of the runners now, with its context (`n_ctx`). */
  slots: { id: unknown; n_ctx: unknown }[];
  /**
   * The most slots processing at once in a sample (for vLLM, its running requests), and how many
   * samples were taken.
   */
  busiest: number;
  /** The most requests vLLM said were waiting in a sample; 0 for Ollama, whose queue is hidden. */
  waiting: number;
  samples: number;
}

/** A runner process of the engine, as `GET /_fake/tee/runners` gives it. */
export interface TeeRunner {
  pid: number;
  /** Its command line, the program first. */
  args: string[];
  /** Its `-c` (`--ctx-size`): the context of all its parallel requests together. */
  context?: number;
  /** Its `-np` (`--parallel`): the requests it serves at once. */
  parallel?: number;
}

/** The programs that serve an engine's requests in a pod: Ollama's, from 0.35.1 to 0.40.10. */
const RUNNERS = new Set(["llama-server"]);

/** What the tee saw of one chat request. */
export interface TeeRecord {
  id: number;
  /** `agent`: the engine got the short prompt; `passthrough`: the request as it came. */
  kind: "agent" | "passthrough";
  model: string;
  stream: boolean;
  /** When the request arrived, and when its reply ended, in milliseconds since the epoch. */
  at: number;
  end?: number;
  /** What the scripted model takes the request for, as far as its content tells. */
  identified?: Record<string, unknown>;
  /** How long the request was held before the engine, waiting for other issues' (`meet`). */
  heldMs?: number;
  engine: {
    start: number;
    end?: number;
    status?: number;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
    error?: string;
  };
}

export class Tee {
  readonly server: FakeServer;
  /** The inspection API alone, for its own port. */
  readonly inspection: FakeServer;
  readonly records: TeeRecord[] = [];
  vramBytes: number | undefined;
  readonly #setup: TeeSetup;
  readonly #now: () => number;
  #next = 1;
  /** Agents' requests at the engine now, which keep the slots' sampler going. */
  #atEngine = 0;
  #sampling: Promise<void> | undefined;
  #busiest = 0;
  #waiting = 0;
  #samples = 0;
  /** The agents' turns held before the engine, by issue, until a meet (`TeeSetup.meet`). */
  readonly #held: { issue: string; release: () => void }[] = [];
  #met = false;

  constructor(setup: TeeSetup, options: { now?: () => number } = {}) {
    this.#setup = setup;
    this.#now = options.now ?? Date.now;
    this.vramBytes = setup.vramBytes;
    const server = new FakeServer("tee");
    this.server = server;
    this.inspection = new FakeServer("tee-inspection");
    for (const fake of [server, this.inspection]) this.#control(fake);

    server.route("POST", "/v1/chat/completions", (request, response) =>
      this.#chat(request, response),
    );
    server.route("GET", "/api/ps", (request, response) => this.#ps(request, response));
    server.route("POST", "/api/pull", (request) => this.#pull(request));
    const pass = (request: FakeRequest, response: ServerResponse) =>
      forward(`${setup.engine}${request.path}`, request, response).then(() => undefined);
    for (const method of ["GET", "HEAD", "POST", "PUT", "DELETE", "PATCH"]) {
      server.route(method, "/", pass);
      server.route(method, "/{path*}", pass);
    }
  }

  #control(fake: FakeServer): void {
    fake.control("GET", "/tee/requests", () => json(this.records));
    fake.control("DELETE", "/tee/requests", () => {
      this.records.length = 0;
      return { status: 204 };
    });
    fake.control("GET", "/tee/runners", () => json(runners(this.#setup.proc ?? "/proc")));
    fake.control("GET", "/tee/slots", async () => {
      const slots = (await this.#slots()).map(({ id, n_ctx }) => ({ id, n_ctx }));
      return json({
        slots,
        busiest: this.#busiest,
        waiting: this.#waiting,
        samples: this.#samples,
      } satisfies TeeSlots);
    });
    fake.control("PUT", "/tee/vram", (request) => {
      const { bytes } = (request.json() ?? {}) as { bytes?: unknown };
      if (bytes !== null && !(Number.isInteger(bytes) && (bytes as number) >= 0)) {
        throw new HttpError(400, { message: "The body is { bytes }, a count or null." });
      }
      this.vramBytes = bytes === null ? undefined : (bytes as number);
      return { status: 204 };
    });
    fake.onReset(() => {
      this.records.length = 0;
      this.vramBytes = this.#setup.vramBytes;
      this.#busiest = 0;
      this.#waiting = 0;
      this.#samples = 0;
      this.#met = false;
      for (const held of this.#held.splice(0)) held.release();
    });
  }

  async #chat(request: FakeRequest, response: ServerResponse): Promise<undefined> {
    const body = request.json() as ChatRequest;
    if (typeof body?.model !== "string" || !Array.isArray(body.messages)) {
      throw new HttpError(400, { error: { message: "model and messages are required." } });
    }
    const record: TeeRecord = {
      id: this.#next++,
      kind: fromAgent(body) ? "agent" : "passthrough",
      model: body.model,
      stream: body.stream === true,
      at: this.#now(),
      engine: { start: this.#now() },
    };
    this.records.push(record);
    if (record.kind === "passthrough") {
      await forward(`${this.#setup.engine}${request.path}`, request, response);
      record.engine.end = record.end = this.#now();
      record.engine.status = response.headersSent ? response.statusCode : 502;
      return undefined;
    }
    const found = identify(body);
    const { kind, ...fields } = found;
    record.identified = { kind, ...fields };
    const abort = new AbortController();
    response.once("close", () => {
      if (!response.writableFinished) abort.abort();
    });

    const stream = body.stream === true;
    const engineBody = {
      model: body.model,
      messages: [{ role: "user", content: ENGINE_PROMPT }],
      temperature: 0,
      max_tokens: this.#setup.maxTokens ?? 8,
      stream,
      ...(stream ? { stream_options: { include_usage: true } } : {}),
      ...(Array.isArray(body.tools) && body.tools.length > 0
        ? { tools: [PING_TOOL], tool_choice: "auto" }
        : {}),
    };
    // Only a turn the meet holds gets `heldMs`: the clock may tick while a turn goes on at once.
    const hold = found.kind === "turn" ? this.#meet(found.issue, abort.signal) : undefined;
    if (hold) {
      const heldMs = await hold;
      if (abort.signal.aborted) {
        record.end = this.#now();
        return undefined;
      }
      record.heldMs = heldMs;
      record.engine.start = this.#now();
    }
    let answer: { status: number; contentType: string; text: string };
    this.#atEngine++;
    this.#sampling ??= this.#sample();
    try {
      const message = await call(`${this.#setup.engine}/v1/chat/completions`, {
        method: "POST",
        body: JSON.stringify(engineBody),
        signal: abort.signal,
      });
      answer = {
        status: message.statusCode ?? 502,
        contentType: header(message.headers["content-type"]) ?? "application/json",
        text: await text(message),
      };
      this.#atEngine--;
    } catch (error) {
      this.#atEngine--;
      record.engine.end = record.end = this.#now();
      record.engine.error = error instanceof Error ? error.message : String(error);
      if (abort.signal.aborted) return undefined;
      throw new HttpError(502, { error: { message: "The engine did not answer." } });
    }
    record.engine.end = this.#now();
    record.engine.status = answer.status;
    const outcome = engineOutcome(answer.text, answer.contentType);
    if (outcome.usage) record.engine.usage = outcome.usage;
    if (answer.status < 200 || answer.status >= 300 || outcome.error) {
      // The gateway's handling of an engine's error runs on the engine's own answer.
      record.engine.error = outcome.error ?? answer.text.slice(0, 2000);
      response.writeHead(answer.status, { "content-type": answer.contentType }).end(answer.text);
      record.end = this.#now();
      return undefined;
    }
    if (abort.signal.aborted) return undefined;
    await sendReply(response, await this.#setup.script(body, abort.signal));
    record.end = this.#now();
    return undefined;
  }

  /**
   * Holds an agent's turn of `issue` until turns of `meet.issues` issues are held, which it then
   * releases together, or until `meet.timeoutMs` passes; resolves to how long it held the turn.
   * Returns undefined for a turn that goes on at once: without `meet`, after a meet, or the turn
   * that completes the meet.
   */
  #meet(issue: string, signal: AbortSignal): Promise<number> | undefined {
    const meet = this.#setup.meet;
    if (!meet || this.#met) return undefined;
    const issues = new Set(this.#held.map((one) => one.issue)).add(issue);
    if (issues.size >= meet.issues) {
      this.#met = true;
      for (const held of [...this.#held]) held.release();
      return undefined;
    }
    const since = this.#now();
    return new Promise((resolve) => {
      const entry = {
        issue,
        release: () => {
          clearTimeout(timer);
          signal.removeEventListener("abort", entry.release);
          const at = this.#held.indexOf(entry);
          if (at >= 0) this.#held.splice(at, 1);
          resolve(this.#now() - since);
        },
      };
      // The timeout counts on the tee's clock, which `heldMs` reports. Timers run on the event
      // loop's own clock, and may fire before the tee's has moved `timeoutMs`.
      const expire = () => {
        const left = meet.timeoutMs - (this.#now() - since);
        if (left > 0) timer = setTimeout(expire, left);
        else entry.release();
      };
      let timer = setTimeout(expire, meet.timeoutMs);
      signal.addEventListener("abort", entry.release, { once: true });
      this.#held.push(entry);
    });
  }

  /**
   * Samples the runners' slots, or vLLM's gauges, while agents' requests are at the engine,
   * keeping the most that processed at once: the engine's own count of the requests it ran
   * together.
   */
  async #sample(): Promise<void> {
    try {
      while (this.#atEngine > 0) {
        const busy = this.#setup.vllm
          ? await this.#gauges()
          : {
              running: (await this.#slots()).filter((slot) => slot.is_processing === true).length,
              waiting: 0,
            };
        this.#samples++;
        this.#busiest = Math.max(this.#busiest, busy.running);
        this.#waiting = Math.max(this.#waiting, busy.waiting);
        await new Promise((done) => setTimeout(done, this.#setup.slotsIntervalMs ?? 100));
      }
    } finally {
      this.#sampling = undefined;
    }
  }

  /**
   * vLLM's requests running and waiting now, from its `/metrics`
   * (docs/web/vllm/vllm-v1-metrics-loggers-py-at-v0-32-0.md); none on a failure.
   */
  async #gauges(): Promise<{ running: number; waiting: number }> {
    try {
      const message = await call(`${this.#setup.engine}/metrics`, {
        method: "GET",
        signal: AbortSignal.timeout(2000),
      });
      return vllmGauges(await text(message));
    } catch {
      return { running: 0, waiting: 0 };
    }
  }

  /** The slots of each runner that listens on a port, from its `/slots`; none on a failure. */
  async #slots(): Promise<{ id: unknown; n_ctx: unknown; is_processing?: unknown }[]> {
    const slots: { id: unknown; n_ctx: unknown; is_processing?: unknown }[] = [];
    for (const runner of runners(this.#setup.proc ?? "/proc")) {
      const option = (name: string) => runner.args[runner.args.indexOf(name) + 1];
      const port = runner.args.includes("--port") ? option("--port") : undefined;
      if (!port) continue;
      const host = runner.args.includes("--host") ? option("--host") : "127.0.0.1";
      try {
        const response = await fetch(`http://${host}:${port}/slots`, {
          signal: AbortSignal.timeout(2000),
        });
        const body = (await response.json()) as unknown;
        if (response.ok && Array.isArray(body)) slots.push(...body);
      } catch {
        // A runner that restarts, or still loads its model, has no slots to read.
      }
    }
    return slots;
  }

  /** `/api/ps` with each model's `size_vram` taken from the virtual VRAM, in order. */
  async #ps(request: FakeRequest, response: ServerResponse): Promise<Reply | undefined> {
    const budget = this.vramBytes;
    if (budget === undefined) {
      await forward(`${this.#setup.engine}${request.path}`, request, response);
      return undefined;
    }
    const message = await call(`${this.#setup.engine}/api/ps`, { method: "GET" });
    const body = await text(message);
    if (message.statusCode !== 200) {
      return {
        status: message.statusCode ?? 502,
        body,
        headers: { "content-type": "application/json" },
      };
    }
    const ps = JSON.parse(body) as { models?: { size?: unknown; size_vram?: unknown }[] };
    let left = budget;
    for (const model of ps.models ?? []) {
      if (typeof model.size !== "number") continue;
      const vram = Math.max(0, Math.min(model.size, left));
      model.size_vram = vram;
      left -= vram;
    }
    return json(ps);
  }

  /**
   * Ollama's pull answer for a model the engine has, without a registry; for one it lacks, the
   * error a pull without the network ends with.
   */
  async #pull(request: FakeRequest): Promise<Reply> {
    const body = (request.json() ?? {}) as { model?: unknown; name?: unknown; stream?: unknown };
    const model = typeof body.model === "string" ? body.model : body.name;
    if (typeof model !== "string" || model === "") {
      return json({ error: "model is required" }, 400);
    }
    const stream = body.stream !== false;
    const ndjson = { "content-type": "application/x-ndjson" };
    const lines = (items: unknown[]) => items.map((item) => `${JSON.stringify(item)}\n`).join("");
    const tags = await call(`${this.#setup.engine}/api/tags`, { method: "GET" }).then(
      async (message) => ({ status: message.statusCode ?? 502, text: await text(message) }),
      (error: unknown) => ({ status: 502, text: String(error) }),
    );
    if (tags.status !== 200) {
      return json({ error: `the e2e tee could not list the engine's models: ${tags.text}` }, 500);
    }
    const names = [model, model.includes(":") ? model : `${model}:latest`];
    const entry = (
      (JSON.parse(tags.text) as { models?: unknown }).models as
        | { name?: unknown; model?: unknown; digest?: unknown; size?: unknown }[]
        | undefined
    )?.find((one) => names.includes(one.name as string) || names.includes(one.model as string));
    if (!entry) {
      const error = `pull model manifest: the e2e tee pulls no model, and the engine has no ${model}`;
      if (!stream) return json({ error }, 500);
      return {
        status: 200,
        headers: ndjson,
        body: lines([{ status: "pulling manifest" }, { error }]),
      };
    }
    if (!stream) return json({ status: "success" });
    const size = typeof entry.size === "number" ? entry.size : 0;
    return {
      status: 200,
      headers: ndjson,
      body: lines([
        { status: "pulling manifest" },
        ...(typeof entry.digest === "string"
          ? [
              {
                status: `pulling ${entry.digest.slice(0, 12)}`,
                digest: `sha256:${entry.digest}`,
                total: size,
                completed: size,
              },
            ]
          : []),
        { status: "verifying sha256 digest" },
        { status: "writing manifest" },
        { status: "success" },
      ]),
    };
  }
}

/**
 * The engine's runner processes, from `proc`'s command lines: Ollama starts one `llama-server`
 * for the loaded model, with the context and parallel requests the gateway's settings gave it.
 */
export function runners(proc: string): TeeRunner[] {
  const found: TeeRunner[] = [];
  let entries: string[];
  try {
    entries = readdirSync(proc);
  } catch {
    return found;
  }
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    let args: string[];
    try {
      args = readFileSync(`${proc}/${entry}/cmdline`, "utf8").split("\0").filter(Boolean);
    } catch {
      continue;
    }
    if (!RUNNERS.has(args[0]?.split("/").at(-1) ?? "")) continue;
    const option = (...names: string[]) => {
      const index = args.findIndex((arg) => names.includes(arg));
      const value = index < 0 ? undefined : Number(args[index + 1]);
      return value !== undefined && Number.isSafeInteger(value) ? value : undefined;
    };
    const context = option("-c", "--ctx-size");
    const parallel = option("-np", "--parallel");
    found.push({
      pid: Number(entry),
      args,
      ...(context !== undefined ? { context } : {}),
      ...(parallel !== undefined ? { parallel } : {}),
    });
  }
  return found.sort((a, b) => a.pid - b.pid);
}

/**
 * `vllm:num_requests_running` and `vllm:num_requests_waiting` in vLLM's Prometheus text, summed
 * over their engines; `vllm:num_requests_waiting_by_reason` is another metric, not counted.
 */
export function vllmGauges(metrics: string): { running: number; waiting: number } {
  const gauges = { running: 0, waiting: 0 };
  for (const line of metrics.split("\n")) {
    const found = /^vllm:num_requests_(running|waiting)(?:\{[^}]*\})? (\S+)/.exec(line.trim());
    const value = Number(found?.[2]);
    if (found && Number.isFinite(value)) gauges[found[1] as "running" | "waiting"] += value;
  }
  return gauges;
}

/** The scripted model's server at `origin` as the replies' source. */
export function remoteScripts(origin: string): ScriptSource {
  return async (request, signal) => {
    const message = await call(`${origin}/v1/chat/completions`, {
      method: "POST",
      body: JSON.stringify(request),
      signal,
    });
    return {
      status: message.statusCode ?? 502,
      headers: { "content-type": header(message.headers["content-type"]) ?? "application/json" },
      body: (async function* () {
        const decoder = new TextDecoder();
        for await (const chunk of message as AsyncIterable<Buffer>) {
          yield decoder.decode(chunk, { stream: true });
        }
      })(),
    };
  };
}

/** A scripted model in this process as the replies' source. */
export function localScripts(model: ScriptedModel): ScriptSource {
  return async (request, signal) => reply(model, request, "tee", signal);
}

/** What the engine's answer said: its usage, and an error inside a 200, as a stream may end. */
function engineOutcome(
  body: string,
  contentType: string,
): { usage?: TeeRecord["engine"]["usage"]; error?: string } {
  const parse = (data: string): Record<string, unknown> | undefined => {
    try {
      const value: unknown = JSON.parse(data);
      return typeof value === "object" && value !== null
        ? (value as Record<string, unknown>)
        : undefined;
    } catch {
      return undefined;
    }
  };
  const objects = contentType.startsWith("text/event-stream")
    ? body
        .replaceAll("\r\n", "\n")
        .split("\n\n")
        .map((block) =>
          block
            .split("\n")
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice("data:".length).trim())
            .join("\n"),
        )
        .filter((data) => data !== "" && data !== "[DONE]")
        .map(parse)
    : [parse(body)];
  const outcome: { usage?: TeeRecord["engine"]["usage"]; error?: string } = {};
  for (const object of objects) {
    if (object?.usage) outcome.usage = object.usage as TeeRecord["engine"]["usage"];
    if (object?.error) outcome.error = JSON.stringify(object.error);
  }
  return outcome;
}

/**
 * A request with `node:http`, which, unlike `fetch`, never gives up on an answer that takes
 * minutes, such as vLLM's first one on a CPU, or a scripted `hang`.
 */
function call(
  url: string,
  options: { method: string; body?: string; signal?: AbortSignal },
): Promise<IncomingMessage> {
  const send = url.startsWith("https:") ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const outgoing = send(
      url,
      {
        method: options.method,
        headers: options.body === undefined ? {} : { "content-type": "application/json" },
        ...(options.signal ? { signal: options.signal } : {}),
      },
      resolve,
    );
    outgoing.once("error", reject);
    outgoing.end(options.body);
  });
}

async function text(message: IncomingMessage): Promise<string> {
  let body = "";
  for await (const chunk of message as AsyncIterable<Buffer>) body += chunk.toString("utf8");
  return body;
}

function header(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * The tee for e2e/fakes/main.ts, on `PORT` (the engine's: 11434 or 8000), from:
 *
 * - `TEE_ENGINE`: the real engine's origin, such as `http://127.0.0.1:11435`;
 * - `TEE_MODEL`: the scripted model's origin (e2e/fakes/llm/llm.ts), or `TEE_SCRIPTS`: a JSON
 *   file of scripts by scenario, played in this process;
 * - `TEE_VRAM_BYTES`: the virtual VRAM for Ollama's `/api/ps`; without it, `/api/ps` passes;
 * - `TEE_MAX_TOKENS`: the engine's `max_tokens` for an agent's request, 8 by default;
 * - `TEE_CONTROL_PORT`: the inspection API's own port, 9091 by default, on `HOST`;
 * - `CODEMAN_ENGINE`: the pod's engine, which Codeman gives it; `vllm` samples vLLM's gauges,
 *   not slots;
 * - `TEE_MEET_ISSUES`: hold the agents' turns until that many issues' meet (`TeeSetup.meet`),
 *   each for at most `TEE_MEET_TIMEOUT_MS`, 120000 by default.
 */
export async function fromEnv(env: NodeJS.ProcessEnv): Promise<FakeServer> {
  const origin = (name: string, value: string | undefined) => {
    if (value === undefined || URL.parse(value)?.origin !== value) {
      throw new Error(`${name} must be an origin, such as http://127.0.0.1:11435.`);
    }
    return value;
  };
  const count = (name: string, value: string | undefined, fallback?: number) => {
    if (value === undefined || value === "") return fallback;
    const number = Number(value);
    if (!Number.isSafeInteger(number) || number < 0) throw new Error(`${name} must be a count.`);
    return number;
  };
  if (!env.TEE_MODEL === !env.TEE_SCRIPTS) {
    throw new Error(
      "The tee needs one of TEE_MODEL, the scripted model's origin, and TEE_SCRIPTS.",
    );
  }
  let script: ScriptSource;
  if (env.TEE_MODEL) script = remoteScripts(origin("TEE_MODEL", env.TEE_MODEL));
  else {
    const model = new ScriptedModel();
    const scripts = JSON.parse(readFileSync(env.TEE_SCRIPTS as string, "utf8")) as Record<
      string,
      unknown
    >;
    for (const [scenario, value] of Object.entries(scripts)) {
      if (!isScenarioName(scenario)) throw new Error(`TEE_SCRIPTS: "${scenario}" is not a name.`);
      model.load(scenario, scriptOf(value));
    }
    script = localScripts(model);
  }
  const meetIssues = count("TEE_MEET_ISSUES", env.TEE_MEET_ISSUES);
  const tee = new Tee({
    engine: origin("TEE_ENGINE", env.TEE_ENGINE),
    meet:
      meetIssues === undefined || meetIssues < 2
        ? undefined
        : {
            issues: meetIssues,
            timeoutMs: count("TEE_MEET_TIMEOUT_MS", env.TEE_MEET_TIMEOUT_MS, 120_000) as number,
          },
    script,
    vramBytes: count("TEE_VRAM_BYTES", env.TEE_VRAM_BYTES),
    maxTokens: count("TEE_MAX_TOKENS", env.TEE_MAX_TOKENS, 8) as number,
    vllm: env.CODEMAN_ENGINE === "vllm",
  });
  const inspection = await tee.inspection.listen({
    host: env.HOST ?? "0.0.0.0",
    port: count("TEE_CONTROL_PORT", env.TEE_CONTROL_PORT, 9091) as number,
    controlToken: env.FAKE_CONTROL_TOKEN || undefined,
  });
  console.log(`The tee's inspection API listens on ${inspection}.`);
  return tee.server;
}
