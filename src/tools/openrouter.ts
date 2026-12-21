import { setTimeout as sleep } from "node:timers/promises";
import type { Fetch } from "../budget.ts";
import type { GeneratorKind } from "../kinds.ts";
import type { Log } from "../runtime/runtime.ts";
import {
  BUDGET_SPENT,
  type Generated,
  type Generation,
  GenerationError,
  type GeneratorBackend,
  MAX_GENERATED_BYTES,
  type Schema,
  type ToolSpec,
} from "./generators.ts";
import { FORMATS, type FormatName, providerText, sniff } from "./media.ts";
import { readCapped } from "./pod.ts";

/**
 * The generators' tools on OpenRouter (decisions 8, 12, 13 and 14 of the plan for generators):
 * image jobs and edits, the Videos API and speech jobs, under the run's task key, which the agent
 * also holds for its model. Each tool is built from the model's catalog entry; each call submits
 * once, polls, and downloads. The key goes only to OpenRouter's origin, and the signed URLs of
 * the results, which open the media without a key, never leave this module.
 * See docs/web/openrouter/: image-generation.md, create-an-image-generation-job.md,
 * video-generation.md, video-generation-api.md, text-to-speech.md,
 * create-a-speech-generation-job.md and limits.md.
 */

export const OPENROUTER_ORIGIN = "https://openrouter.ai";

export interface OpenRouterAccess {
  /** The run's task key. */
  key: string;
  fetch: Fetch;
  /** For tests: waits between polls. */
  wait?: (ms: number, signal: AbortSignal) => Promise<void>;
  now?: () => number;
}

/** Polls every 10 seconds at first, then up to every 30 ("Polling and retrieval"). */
const FIRST_POLL_MS = 10_000;
const MOST_POLL_MS = 30_000;
/** Polls that may fail in a row before the call does. */
const POLL_FAILURES = 5;
const REQUEST_MS = 90_000;
const DOWNLOAD_MS = 10 * 60_000;
/** Redirects a keyed request follows, each checked against the origin. */
const MAX_REDIRECTS = 3;
const MINUTE = 60_000;

/** Decision 8's caps on OpenRouter: a video's seconds and resolution, an image's size tier. */
const MAX_VIDEO_SECONDS = 20;
const MAX_VIDEO_LINES = 1080;
const MAX_IMAGE_TIER = 2;

/** Where each kind's catalog, jobs and polls are. Music and 3D have none (decision 13). */
const APIS = {
  image: { catalog: "/api/v1/images/models", submit: "/api/v1/images/jobs" },
  video: { catalog: "/api/v1/videos/models", submit: "/api/v1/videos" },
  speech: { catalog: "/api/v1/audio/speech/models", submit: "/api/v1/audio/speech/jobs" },
} as const;

type ApiKind = keyof typeof APIS;

/**
 * Whether the key may go to `url`: HTTPS on OpenRouter's host or one of its subdomains, such as a
 * job's regional host, on the default port ("End-to-end workflow" of the Video Generation API).
 */
export function onOrigin(url: string): boolean {
  const parsed = URL.parse(url);
  const host = new URL(OPENROUTER_ORIGIN).hostname;
  return (
    parsed !== null &&
    parsed.protocol === "https:" &&
    parsed.port === "" &&
    parsed.username === "" &&
    parsed.password === "" &&
    (parsed.hostname === host || parsed.hostname.endsWith(`.${host}`))
  );
}

/** A catalog's typed descriptor ("Capability Descriptors"): an enum's values. */
function enumOf(descriptor: unknown): (string | number)[] | undefined {
  const values = (descriptor as { type?: unknown; values?: unknown } | undefined)?.values;
  return Array.isArray(values)
    ? values.filter((value) => typeof value === "string" || typeof value === "number")
    : undefined;
}

/** A catalog's range descriptor: its bounds. */
function rangeOf(descriptor: unknown): { min?: number; max?: number } | undefined {
  if (typeof descriptor !== "object" || descriptor === null) return undefined;
  const { min, max } = descriptor as { min?: unknown; max?: unknown };
  return {
    ...(typeof min === "number" ? { min } : {}),
    ...(typeof max === "number" ? { max } : {}),
  };
}

function strings(values: readonly (string | number)[] | undefined): string[] {
  return (values ?? []).filter((value): value is string => typeof value === "string");
}

/** A video resolution's lines: `720p` is 720, `4K` 2160; undefined when unknown. */
function linesOf(resolution: string): number | undefined {
  const p = /^(\d+)p$/i.exec(resolution);
  if (p) return Number(p[1]);
  const k = /^(\d+(?:\.\d+)?)K$/i.exec(resolution);
  return k ? Math.round(Number(k[1]) * 1080) : undefined;
}

/** An image size tier's number: `1K` is 1, `0.5K` 0.5; undefined when unknown. */
function tierOf(resolution: string): number | undefined {
  const k = /^(\d+(?:\.\d+)?)K$/i.exec(resolution);
  return k ? Number(k[1]) : undefined;
}

const seed: Schema = {
  type: "integer",
  minimum: 0,
  maximum: 2 ** 31 - 1,
  description: "Fixes the result, where the model supports it.",
};
const prompt = (what: string): Schema => ({ type: "string", maxLength: 4000, description: what });
const choice = (values: readonly string[], what: string): Schema => ({
  type: "string",
  enum: [...values],
  description: what,
});
const sourceImage = (what: string): Schema => ({
  type: "string",
  description: `${what}: a path in your work tree, relative to the repository's root, of a PNG, JPEG or WebP image of at most 16 MiB.`,
});

/** A model's tools and how each becomes a request, from its catalog entry. */
interface Built {
  tools: ToolSpec[];
  /** Why the model serves no tool, for the log. */
  why?: string;
  /** The request's body of one generation, without the model. */
  body(generation: Generation): Record<string, unknown>;
}

function imageTools(entry: Record<string, unknown>): Built {
  const params = (entry.supported_parameters ?? {}) as Record<string, unknown>;
  const references = rangeOf(params.input_references);
  const formats = strings(enumOf(params.output_format));
  const known: FormatName[] = ["webp", "png", "jpeg"];
  // Decision 14: decision 9's WebP where the model takes it, else what it returns from the list.
  const asked = params.output_format ? known.filter((name) => formats.includes(name)) : known;
  if (asked.length === 0) {
    return {
      tools: [],
      why: `it returns only ${formats.join(", ") || "formats"} Codeman does not write`,
      body: () => ({}),
    };
  }
  const ratios = strings(enumOf(params.aspect_ratio));
  const tiers = strings(enumOf(params.resolution)).filter(
    (tier) => (tierOf(tier) ?? Number.POSITIVE_INFINITY) <= MAX_IMAGE_TIER,
  );
  const common: Record<string, Schema> = {
    ...(ratios.length > 0 ? { aspect_ratio: choice(ratios, "The image's aspect ratio.") } : {}),
    ...(tiers.length > 0 ? { resolution: choice(tiers, "The image's size tier.") } : {}),
    ...(params.seed ? { seed } : {}),
  };
  const tools: ToolSpec[] = [];
  if ((references?.min ?? 0) === 0) {
    tools.push({
      name: "generate_image",
      description: `Generates an image from a text prompt with the stage's image model on OpenRouter, and writes it as ${asked.map((name) => FORMATS[name].extension).join(", ")}, as the path's extension asks.`,
      properties: {
        prompt: prompt("What the image shows, in detail: subject, style, light, framing."),
        ...common,
      },
      required: ["prompt"],
      images: [],
      formats: asked,
      waitMs: 20 * MINUTE,
    });
  }
  if ((references?.max ?? 0) >= 1) {
    tools.push({
      name: "edit_image",
      description:
        "Edits an image of your work tree as a text prompt says, with the stage's image model on OpenRouter.",
      properties: {
        source: sourceImage("The image to edit"),
        prompt: prompt("What to change, and what to keep."),
        ...common,
      },
      required: ["source", "prompt"],
      images: ["source"],
      formats: asked,
      waitMs: 20 * MINUTE,
    });
  }
  return {
    tools,
    ...(tools.length === 0 ? { why: "it takes neither a prompt alone nor a source image" } : {}),
    body: ({ params: agent, images, format }) => ({
      ...agent,
      ...(params.output_format
        ? { output_format: asked.includes(format) ? format : asked[0] }
        : {}),
      ...(images.source ? { input_references: [imageReference(images.source)] } : {}),
    }),
  };
}

function videoTools(entry: Record<string, unknown>): Built {
  const tasks = strings(entry.supported_tasks as (string | number)[] | undefined);
  if (Array.isArray(entry.supported_tasks) && !tasks.includes("generate")) {
    return { tools: [], why: "it does not generate videos", body: () => ({}) };
  }
  const durations = Array.isArray(entry.supported_durations)
    ? (entry.supported_durations as unknown[]).filter(
        (value): value is number => typeof value === "number" && value <= MAX_VIDEO_SECONDS,
      )
    : undefined;
  const resolutions = Array.isArray(entry.supported_resolutions)
    ? strings(entry.supported_resolutions as string[]).filter(
        (one) => (linesOf(one) ?? Number.POSITIVE_INFINITY) <= MAX_VIDEO_LINES,
      )
    : undefined;
  if (durations?.length === 0 || resolutions?.length === 0) {
    return {
      tools: [],
      why: `it makes no video within ${MAX_VIDEO_SECONDS} seconds and ${MAX_VIDEO_LINES}p`,
      body: () => ({}),
    };
  }
  const ratios = Array.isArray(entry.supported_aspect_ratios)
    ? strings(entry.supported_aspect_ratios as string[])
    : [];
  const frames = Array.isArray(entry.supported_frame_images)
    ? strings(entry.supported_frame_images as string[])
    : [];
  const needsImage = strings(entry.required_input_modalities as string[] | undefined).includes(
    "image",
  );
  const firstFrame = frames.includes("first_frame");
  if (needsImage && !firstFrame) {
    return {
      tools: [],
      why: "it needs an image it does not take as a first frame",
      body: () => ({}),
    };
  }
  const shortest = durations ? Math.min(...durations) : undefined;
  const lowest = resolutions
    ? (resolutions.find((one) => one === "720p") ??
      [...resolutions].sort((a, b) => (linesOf(a) ?? 0) - (linesOf(b) ?? 0))[0])
    : undefined;
  const tool: ToolSpec = {
    name: "generate_video",
    description:
      "Generates a short video from a text prompt, and optionally from its first frame, with the stage's video model on OpenRouter, and writes it as MP4. It can take many minutes, and costs by the second.",
    properties: {
      prompt: prompt("What happens in the video, in detail: subject, motion, camera, style."),
      ...(firstFrame
        ? { image: sourceImage(needsImage ? "The first frame" : "The first frame, optional") }
        : {}),
      ...(durations
        ? {
            duration: {
              type: "integer",
              enum: durations,
              description: `Its length, in seconds. ${shortest} by default.`,
            },
          }
        : {}),
      ...(resolutions
        ? { resolution: choice(resolutions, `Its resolution. ${lowest} by default.`) }
        : {}),
      ...(ratios.length > 0 ? { aspect_ratio: choice(ratios, "Its aspect ratio.") } : {}),
      ...(entry.seed === true ? { seed } : {}),
    },
    required: ["prompt", ...(needsImage ? ["image"] : [])],
    images: firstFrame ? ["image"] : [],
    formats: ["mp4"],
    waitMs: 30 * MINUTE,
  };
  return {
    tools: [tool],
    body: ({ params: agent, images }) => ({
      ...(shortest !== undefined ? { duration: shortest } : {}),
      ...(lowest !== undefined ? { resolution: lowest } : {}),
      ...agent,
      ...(images.image
        ? { frame_images: [{ ...imageReference(images.image), frame_type: "first_frame" }] }
        : {}),
    }),
  };
}

function speechTools(entry: Record<string, unknown>): Built {
  const output = (
    Array.isArray(entry.output_modalities) ? (entry.output_modalities as unknown[]) : []
  ).find((one) => (one as { type?: unknown }).type === "speech") as
    | { supported_parameters?: Record<string, unknown> }
    | undefined;
  const params = output?.supported_parameters ?? {};
  const formats = strings(enumOf(params.response_format));
  // Decision 14: MP3 where the model takes it, else WAV; never raw PCM.
  const asked = (["mp3", "wav"] as const).filter((name) => formats.includes(name));
  if (asked.length === 0) {
    return { tools: [], why: "it returns neither MP3 nor WAV", body: () => ({}) };
  }
  const voices = strings(enumOf(params.voice));
  const speed = rangeOf(params.speed);
  const tool: ToolSpec = {
    name: "generate_speech",
    description: `Speaks a text with the stage's speech model on OpenRouter, and writes it as ${asked.map((name) => FORMATS[name].extension).join(" or ")}, as the path's extension asks.`,
    properties: {
      text: prompt("What to say, as it should be spoken."),
      ...(params.voice
        ? voices.length > 0
          ? { voice: choice(voices, "The voice.") }
          : { voice: { type: "string", maxLength: 100, description: "The voice's name." } }
        : {}),
      ...(params.instructions
        ? {
            instructions: {
              type: "string",
              maxLength: 1000,
              description: "How to speak: tone, pace, emotion.",
            },
          }
        : {}),
      ...(speed
        ? {
            speed: {
              type: "number",
              ...(speed.min !== undefined ? { minimum: speed.min } : {}),
              ...(speed.max !== undefined ? { maximum: speed.max } : {}),
              description: "How fast to speak; 1 is normal.",
            },
          }
        : {}),
    },
    required: ["text"],
    images: [],
    formats: [...asked],
    waitMs: 20 * MINUTE,
  };
  return {
    tools: [tool],
    body: ({ params: agent, format }) => {
      const { text, ...rest } = agent;
      return {
        input: text,
        ...rest,
        response_format: (asked as readonly string[]).includes(format) ? format : asked[0],
      };
    },
  };
}

/**
 * The descriptors every one of a model's providers takes, from each provider's
 * `supported_parameters` ("Per-Endpoint Records"). A model's own descriptors join its providers',
 * and a job may not route to each of them (an image or speech job never goes to a
 * zero-data-retention endpoint), so a value only one provider takes can find none to serve it:
 * FLUX.2 [klein] 4B lists WebP, which only one of its two providers writes.
 */
export function commonParameters(
  providers: readonly Record<string, unknown>[],
): Record<string, unknown> {
  const [first, ...rest] = providers;
  const common: Record<string, unknown> = {};
  for (const [name, descriptor] of Object.entries(first ?? {})) {
    const others = rest.map((one) => one[name]);
    if (others.some((one) => one === undefined || one === null)) continue;
    const values = enumOf(descriptor);
    if (values) {
      common[name] = {
        ...(descriptor as object),
        values: values.filter((value) =>
          others.every((other) => enumOf(other)?.includes(value) ?? true),
        ),
      };
      continue;
    }
    const bounds = [descriptor, ...others].map(rangeOf);
    const mins = bounds.flatMap((one) => (one?.min === undefined ? [] : [one.min]));
    const maxes = bounds.flatMap((one) => (one?.max === undefined ? [] : [one.max]));
    common[name] = {
      ...(descriptor as object),
      ...(mins.length > 0 ? { min: Math.max(...mins) } : {}),
      ...(maxes.length > 0 ? { max: Math.min(...maxes) } : {}),
    };
  }
  return common;
}

/** Each provider's speech descriptors, from an entry of the speech catalog. */
function speechParameters(holder: Record<string, unknown>): Record<string, unknown> | undefined {
  const outputs = Array.isArray(holder.output_modalities) ? holder.output_modalities : [];
  const speech = outputs.find(
    (one) =>
      typeof one === "object" && one !== null && (one as { type?: unknown }).type === "speech",
  ) as { supported_parameters?: unknown } | undefined;
  const params = speech?.supported_parameters;
  return typeof params === "object" && params !== null
    ? (params as Record<string, unknown>)
    : undefined;
}

/**
 * The entry with its descriptors narrowed to what every provider takes: an image model's from its
 * endpoints' record, read once more from the public catalog; a speech model's from the endpoints
 * its entry holds. The entry as it is when there are none, or the record cannot be read.
 */
async function narrowed(
  access: OpenRouterAccess,
  kind: ApiKind,
  entry: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (kind === "speech") {
    const endpoints = Array.isArray(entry.endpoints) ? (entry.endpoints as unknown[]) : [];
    const providers = endpoints.flatMap((one) =>
      typeof one === "object" && one !== null
        ? [speechParameters(one as Record<string, unknown>) ?? {}]
        : [],
    );
    if (providers.length === 0) return entry;
    return {
      ...entry,
      output_modalities: [{ type: "speech", supported_parameters: commonParameters(providers) }],
    };
  }
  if (kind !== "image" || typeof entry.id !== "string") return entry;
  const path = entry.id.split("/").map(encodeURIComponent).join("/");
  let value: unknown;
  try {
    // Public, as the catalog: no key goes with it.
    const response = await access.fetch(
      `${OPENROUTER_ORIGIN}${APIS.image.catalog}/${path}/endpoints`,
      { redirect: "error", signal: AbortSignal.timeout(REQUEST_MS) },
    );
    if (!response.ok) return entry;
    value = await response.json();
  } catch {
    return entry;
  }
  const record = (value as { data?: unknown } | undefined)?.data ?? value;
  const endpoints = (record as { endpoints?: unknown } | undefined)?.endpoints;
  const providers = Array.isArray(endpoints)
    ? endpoints.flatMap((one) => {
        const params = (one as { supported_parameters?: unknown } | undefined)
          ?.supported_parameters;
        return typeof params === "object" && params !== null
          ? [params as Record<string, unknown>]
          : [];
      })
    : [];
  return providers.length === 0
    ? entry
    : { ...entry, supported_parameters: commonParameters(providers) };
}

function imageReference(bytes: Buffer): { type: "image_url"; image_url: { url: string } } {
  const format = sniff(bytes) ?? "png";
  return {
    type: "image_url",
    image_url: { url: `data:${FORMATS[format].mediaType};base64,${bytes.toString("base64")}` },
  };
}

/**
 * The backend of an OpenRouter generator of `kind`, serving `model`, from its catalog entry;
 * undefined, with a warning, when the catalog does not list it or it serves no tool Codeman has.
 */
export async function openRouterBackend(
  access: OpenRouterAccess,
  kind: GeneratorKind,
  model: string,
  log: Log,
): Promise<GeneratorBackend | undefined> {
  if (kind !== "image" && kind !== "video" && kind !== "speech") {
    log.warning(`OpenRouter has no ${kind} generator Codeman uses: \`${model}\` serves no tool.`);
    return undefined;
  }
  const listed = await catalogEntry(access, kind, model);
  if (typeof listed === "string") {
    log.warning(`\`${model}\` serves no ${kind} tool: ${listed}.`);
    return undefined;
  }
  const entry = await narrowed(access, kind, listed);
  const built =
    kind === "image"
      ? imageTools(entry)
      : kind === "video"
        ? videoTools(entry)
        : speechTools(entry);
  if (built.tools.length === 0) {
    log.warning(`\`${model}\` serves no ${kind} tool: ${built.why ?? "none fits"}.`);
    return undefined;
  }
  return {
    kind,
    model,
    where: "OpenRouter",
    tools: built.tools,
    generate: (generation) =>
      new OpenRouterJob(access, kind).run({ model, ...built.body(generation) }, generation),
  };
}

/** The model's entry in its kind's catalog, or why there is none. */
async function catalogEntry(
  access: OpenRouterAccess,
  kind: ApiKind,
  model: string,
): Promise<Record<string, unknown> | string> {
  let value: unknown;
  try {
    // The catalogs are public: no key goes with them (docs/web/openrouter/models-api.md).
    const response = await access.fetch(`${OPENROUTER_ORIGIN}${APIS[kind].catalog}`, {
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_MS),
    });
    if (!response.ok) return `OpenRouter's ${kind} catalog answered ${response.status}`;
    value = await response.json();
  } catch (error) {
    return `OpenRouter's ${kind} catalog could not be read (${providerText(error instanceof Error ? error.message : String(error))})`;
  }
  const data = (value as { data?: unknown } | undefined)?.data;
  const entry = Array.isArray(data)
    ? data.find(
        (one) =>
          typeof one === "object" &&
          one !== null &&
          ((one as { id?: unknown }).id === model ||
            (one as { canonical_slug?: unknown }).canonical_slug === model),
      )
    : undefined;
  return entry
    ? (entry as Record<string, unknown>)
    : `OpenRouter's ${kind} catalog does not list it`;
}

interface JobAnswer {
  id?: unknown;
  polling_url?: unknown;
  status?: unknown;
  error?: unknown;
  urls?: unknown;
  url?: unknown;
  unsigned_urls?: unknown;
  usage?: { cost?: unknown } | null;
}

/** One generation on OpenRouter: submitted once, polled, and downloaded. */
class OpenRouterJob {
  readonly #access: OpenRouterAccess;
  readonly #kind: ApiKind;
  readonly #now: () => number;

  constructor(access: OpenRouterAccess, kind: ApiKind) {
    this.#access = access;
    this.#kind = kind;
    this.#now = access.now ?? Date.now;
  }

  async run(body: Record<string, unknown>, generation: Generation): Promise<Generated> {
    const job = await this.#submit(body, generation.signal);
    const done = await this.#poll(job, generation);
    const bytes = await this.#download(job.id, done, generation.signal);
    const cost = done.usage?.cost;
    return { bytes, metadata: typeof cost === "number" ? { cost_usd: cost } : {} };
  }

  /** Submits the job, once: a `5xx` may have started it, and it may bill. */
  async #submit(
    body: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<{ id: string; poll: string }> {
    const submit = APIS[this.#kind].submit;
    let response: Response;
    try {
      response = await this.#keyed(`${OPENROUTER_ORIGIN}${submit}`, signal, {
        method: "POST",
        body: JSON.stringify(body),
      });
    } catch (error) {
      if (error instanceof GenerationError) throw error;
      if (signal.aborted) throw new GenerationError("The agent's run ended.");
      throw new GenerationError(
        "OpenRouter did not answer the submission. The job may have started, and may be billed, so Codeman does not submit it again.",
      );
    }
    const value = await jsonOf(response);
    if (response.status >= 500) {
      throw new GenerationError(
        `OpenRouter answered ${response.status} to the submission. The job may have started, and may be billed, so Codeman does not submit it again.`,
      );
    }
    if (!response.ok) throw refusal(response.status, value, "refused the job");
    const answer = value as JobAnswer;
    const id = answer.id;
    if (typeof id !== "string" || !/^[\w.:-]{1,200}$/.test(id)) {
      throw new GenerationError("OpenRouter answered a job without an ID.");
    }
    const poll =
      typeof answer.polling_url === "string"
        ? answer.polling_url
        : `${OPENROUTER_ORIGIN}${submit}/${encodeURIComponent(id)}`;
    if (!onOrigin(poll)) {
      throw new GenerationError(
        "OpenRouter's polling URL is not on its origin, so Codeman sent no key there, and cannot follow the job.",
      );
    }
    return { id, poll };
  }

  async #poll(job: { id: string; poll: string }, generation: Generation): Promise<JobAnswer> {
    const deadline = this.#now() + generation.waitMs;
    const wait = this.#access.wait ?? ((ms, signal) => sleep(ms, undefined, { signal }));
    let pause = FIRST_POLL_MS;
    let failures = 0;
    for (;;) {
      const left = deadline - this.#now();
      if (left <= 0) {
        throw new GenerationError(
          `The job did not finish within ${Math.round(generation.waitMs / MINUTE)} minutes. OpenRouter may still finish it, and bill it; ask for less next time.`,
        );
      }
      await wait(Math.min(pause, left), generation.signal).catch(() => undefined);
      if (generation.signal.aborted) throw new GenerationError("The agent's run ended.");
      pause = Math.min(MOST_POLL_MS, Math.round(pause * 1.5));
      let response: Response;
      try {
        response = await this.#keyed(job.poll, generation.signal);
      } catch (error) {
        if (error instanceof GenerationError) throw error;
        if (generation.signal.aborted) throw new GenerationError("The agent's run ended.");
        if (++failures >= POLL_FAILURES) {
          throw new GenerationError(`OpenRouter did not answer ${POLL_FAILURES} polls in a row.`);
        }
        continue;
      }
      const value = await jsonOf(response);
      if (response.status === 429) {
        pause = MOST_POLL_MS;
        continue;
      }
      if (response.status >= 500 || response.status === 404) {
        if (++failures >= POLL_FAILURES) throw refusal(response.status, value, "answered the poll");
        continue;
      }
      if (!response.ok) throw refusal(response.status, value, "answered the poll");
      failures = 0;
      const answer = value as JobAnswer;
      switch (answer.status) {
        case "completed":
          return answer;
        case "failed":
        case "cancelled":
        case "expired": {
          const reason =
            typeof answer.error === "string"
              ? `: ${providerText(answer.error)}`
              : typeof (answer.error as { message?: unknown } | null)?.message === "string"
                ? `: ${providerText((answer.error as { message: string }).message)}`
                : ".";
          throw new GenerationError(`The job ${answer.status} on OpenRouter${reason}`);
        }
        default:
          continue;
      }
    }
  }

  /** The result: a video from its unsigned URL, with the key; an image or speech from its signed one. */
  async #download(id: string, answer: JobAnswer, signal: AbortSignal): Promise<Buffer> {
    const timed = AbortSignal.any([signal, AbortSignal.timeout(DOWNLOAD_MS)]);
    let response: Response;
    try {
      if (this.#kind === "video") {
        const unsigned = Array.isArray(answer.unsigned_urls) ? answer.unsigned_urls[0] : undefined;
        const url =
          typeof unsigned === "string"
            ? unsigned
            : `${OPENROUTER_ORIGIN}/api/v1/videos/${encodeURIComponent(id)}/content`;
        if (!onOrigin(url)) {
          throw new GenerationError(
            "OpenRouter's download URL is not on its origin, so Codeman sent no key there.",
          );
        }
        response = await this.#keyed(url, timed);
      } else {
        const signed =
          this.#kind === "image" && Array.isArray(answer.urls) ? answer.urls[0] : answer.url;
        if (typeof signed !== "string" || URL.parse(signed)?.protocol !== "https:") {
          throw new GenerationError("OpenRouter's job completed without a result to download.");
        }
        // A signed link opens the media without a key: none goes with it.
        response = await this.#access.fetch(signed, { signal: timed });
      }
    } catch (error) {
      if (error instanceof GenerationError) throw error;
      if (signal.aborted) throw new GenerationError("The agent's run ended.");
      throw new GenerationError("Downloading the result from OpenRouter failed.");
    }
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => undefined);
      throw new GenerationError(
        `Downloading the result from OpenRouter failed with ${response.status}.`,
      );
    }
    const bytes = await readCapped(response, MAX_GENERATED_BYTES).catch(() => undefined);
    if (!bytes) {
      throw new GenerationError(
        `The result could not be downloaded whole, within ${MAX_GENERATED_BYTES} bytes.`,
      );
    }
    return bytes;
  }

  /**
   * A request with the key, only to OpenRouter's origin: each redirect is checked, and one off the
   * origin is followed without the key.
   */
  async #keyed(url: string, signal: AbortSignal, init: RequestInit = {}): Promise<Response> {
    let target = url;
    for (let hop = 0; ; hop++) {
      const keyed = onOrigin(target);
      if (hop === 0 && !keyed) {
        throw new GenerationError("A URL off OpenRouter's origin: Codeman sent no key there.");
      }
      const response = await this.#access.fetch(target, {
        ...init,
        headers: {
          ...(keyed ? { Authorization: `Bearer ${this.#access.key}` } : {}),
          ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        redirect: "manual",
        signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_MS)]),
      });
      const location = response.headers.get("location");
      if (response.status < 300 || response.status >= 400 || !location) return response;
      await response.body?.cancel().catch(() => undefined);
      if (hop >= MAX_REDIRECTS) throw new GenerationError("OpenRouter redirected too many times.");
      target = new URL(location, target).href;
      if (!onOrigin(target)) {
        // Off the origin: only a download follows it, without the key.
        if (init.method && init.method !== "GET") {
          throw new GenerationError("OpenRouter redirected a submission off its origin.");
        }
        return this.#access.fetch(target, {
          signal: AbortSignal.any([signal, AbortSignal.timeout(DOWNLOAD_MS)]),
        });
      }
    }
  }
}

async function jsonOf(response: Response): Promise<unknown> {
  try {
    return JSON.parse(await response.text());
  } catch {
    return undefined;
  }
}

/**
 * Codeman's text for a refused request. A spent key limit is `402` or `403` with `limit_source`
 * `openrouter_key_limit` ("Budget limits" and "Handling 402 errors" in limits.md).
 */
function refusal(status: number, value: unknown, what: string): GenerationError {
  const error = (value as { error?: { message?: unknown; metadata?: { limit_source?: unknown } } })
    ?.error;
  if (
    (status === 402 || status === 403) &&
    error?.metadata?.limit_source === "openrouter_key_limit"
  ) {
    return new GenerationError(BUDGET_SPENT, true);
  }
  if (status === 401) {
    return new GenerationError("The run's task key no longer works on OpenRouter: the run ended.");
  }
  const said = typeof error?.message === "string" ? `: ${providerText(error.message)}` : ".";
  return new GenerationError(`OpenRouter ${what} with ${status}${said}`);
}
