import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { Fetch } from "../budget.ts";
import type { GeneratorKind } from "../kinds.ts";
import {
  BUDGET_SPENT,
  type Generated,
  type Generation,
  GenerationError,
  type GeneratorBackend,
  HOST_GPU_CODE,
  HOST_MEMORY_CODE,
  MAX_GENERATED_BYTES,
  MEMORY_ESTIMATE_CODE,
  type ToolSpec,
} from "./generators.ts";
import { providerText } from "./media.ts";

/**
 * The generators' tools on a group's pod: jobs submitted to its gateway's generator routes
 * (docs/inference/self-hosted.md#generator-routes) and polled, since the provider's proxy cuts a
 * request at 100 seconds. Every request carries the run's token, which only this client, outside
 * the jail, holds for the tools; each job is a request of the run, which the pod's split prices.
 */

/** How a tool reaches its pod: the gateway's origin and the run's token. */
export interface PodAccess {
  /** The gateway's URL, without `/v1`. */
  gateway: string;
  token: string;
  fetch: Fetch;
  /** For tests: waits between polls. */
  wait?: (ms: number, signal: AbortSignal) => Promise<void>;
  now?: () => number;
}

/** The first poll's wait, then the longest, in milliseconds. */
const FIRST_POLL_MS = 2_000;
const MOST_POLL_MS = 10_000;
/** Polls that may fail in a row before the call does. */
const POLL_FAILURES = 5;
/** How long a request to the gateway may take: each answers at once. */
const REQUEST_MS = 90_000;
/** How long the output's download may take. */
const DOWNLOAD_MS = 10 * 60_000;

const MINUTE = 60_000;

const seed = {
  type: "integer",
  minimum: 0,
  maximum: 2 ** 32 - 1,
  description: "Fixes the result: the same seed and parameters give the same file.",
} as const;
const steps = (most: number, fallback: number) =>
  ({
    type: "integer",
    minimum: 1,
    maximum: most,
    description: `The pipeline's steps: more is slower and often better. ${fallback} by default.`,
  }) as const;
const prompt = (most: number, what: string) =>
  ({ type: "string", maxLength: most, description: what }) as const;
const image = (what: string) =>
  ({
    type: "string",
    description: `${what}: a path in your work tree, relative to the repository's root, of a PNG, JPEG or WebP image of at most 16 MiB.`,
  }) as const;

/**
 * Each kind's tools on a pod, with the generator server's caps (docs/inference/generator-server.md,
 * "A job"), which the server also enforces: the tool and its task there.
 */
const POD_TOOLS: Readonly<Record<GeneratorKind, readonly (ToolSpec & { task: string })[]>> = {
  image: [
    {
      name: "generate_image",
      task: "image",
      description:
        "Generates an image from a text prompt with the stage's image model, and writes it as WebP.",
      properties: {
        prompt: prompt(4000, "What the image shows, in detail: subject, style, light, framing."),
        width: dimension(64, 2048, 16, 1024),
        height: dimension(64, 2048, 16, 1024),
        steps: steps(50, 4),
        seed,
      },
      required: ["prompt"],
      images: [],
      formats: ["webp"],
      waitMs: 20 * MINUTE,
    },
    {
      name: "edit_image",
      task: "edit",
      description:
        "Edits an image of your work tree as a text prompt says, with the stage's image model, and writes the result as WebP.",
      properties: {
        source: image("The image to edit"),
        prompt: prompt(4000, "What to change, and what to keep."),
        width: dimension(64, 2048, 16, undefined),
        height: dimension(64, 2048, 16, undefined),
        steps: steps(50, 4),
        seed,
      },
      required: ["source", "prompt"],
      images: ["source"],
      formats: ["webp"],
      waitMs: 20 * MINUTE,
    },
  ],
  video: [
    {
      name: "generate_video",
      task: "video",
      description:
        "Generates a short video from a text prompt, and optionally from its first frame, with the stage's video model, and writes it as H.264 MP4. It can take many minutes.",
      properties: {
        prompt: prompt(
          4000,
          "What happens in the video, in detail: subject, motion, camera, style.",
        ),
        image: image("The first frame, optional"),
        width: dimension(64, 1280, 32, 1280),
        height: dimension(64, 1280, 32, 704),
        frames: {
          type: "integer",
          minimum: 5,
          maximum: 121,
          description: "How many frames: 4k + 1, such as 49 or 121. 121 by default.",
        },
        fps: {
          type: "integer",
          minimum: 8,
          maximum: 30,
          description: "Frames per second. 24 by default.",
        },
        steps: steps(50, 50),
        seed,
      },
      required: ["prompt"],
      images: ["image"],
      formats: ["mp4"],
      waitMs: 60 * MINUTE,
    },
  ],
  speech: [
    {
      name: "generate_speech",
      task: "speech",
      description:
        "Speaks a text with the stage's speech model, and writes it as Opus (`.opus`) or MP3 (`.mp3`), as the path's extension says.",
      properties: {
        text: prompt(2000, "What to say, as it should be spoken."),
        voice: prompt(300, "The voice, described: such as a calm, low female voice."),
        max_seconds: {
          type: "integer",
          minimum: 1,
          maximum: 120,
          description: "The longest the speech may last, in seconds. 30 by default.",
        },
        steps: steps(30, 10),
        seed,
      },
      required: ["text"],
      images: [],
      formats: ["opus", "mp3"],
      waitMs: 20 * MINUTE,
    },
  ],
  music: [
    {
      name: "generate_music",
      task: "music",
      description:
        "Composes music from a text prompt, with optional lyrics, with the stage's music model, and writes it as Opus (`.opus`) or MP3 (`.mp3`), as the path's extension says.",
      properties: {
        prompt: prompt(1000, "The music: genre, mood, instruments, tempo."),
        lyrics: prompt(4000, "The lyrics, if any."),
        seconds: {
          type: "integer",
          minimum: 10,
          maximum: 240,
          description: "How long it lasts, in seconds. 30 by default.",
        },
        bpm: { type: "integer", minimum: 30, maximum: 300, description: "Beats per minute." },
        steps: steps(60, 8),
        seed,
      },
      required: ["prompt"],
      images: [],
      formats: ["opus", "mp3"],
      waitMs: 30 * MINUTE,
    },
  ],
  "3d": [
    {
      name: "generate_3d",
      task: "3d",
      description:
        "Makes a 3D mesh with vertex colours from an image of one object, with the stage's 3D model, and writes it as GLB. A transparent background is kept; another one is removed.",
      properties: {
        image: image("The object's image"),
        resolution: {
          type: "integer",
          minimum: 32,
          maximum: 512,
          description: "The marching cubes' resolution: finer meshes, slower. 256 by default.",
        },
        foreground_ratio: {
          type: "number",
          minimum: 0.5,
          maximum: 1,
          description: "How much of the frame the object fills. 0.85 by default.",
        },
        seed,
      },
      required: ["image"],
      images: ["image"],
      formats: ["glb"],
      waitMs: 20 * MINUTE,
    },
  ],
};

function dimension(least: number, most: number, multiple: number, fallback: number | undefined) {
  return {
    type: "integer",
    minimum: least,
    maximum: most,
    multipleOf: multiple,
    description: `In pixels, a multiple of ${multiple}.${fallback === undefined ? " The source's, within 1,024, by default." : ` ${fallback} by default.`}`,
  } as const;
}

/** The backend of a pod's generator of `kind`, serving `model`. */
export function podBackend(
  access: PodAccess,
  kind: GeneratorKind,
  model: string,
): GeneratorBackend {
  const specs = POD_TOOLS[kind];
  return {
    kind,
    model,
    where: "the pod",
    tools: specs,
    generate: (generation) => {
      const task = specs.find((spec) => spec.name === generation.tool)?.task;
      if (!task) throw new GenerationError(`${generation.tool} has no task on the pod.`);
      return new PodJob(access, model, task).run(generation);
    },
  };
}

interface JobState {
  id?: unknown;
  state?: unknown;
  error?: unknown;
  /** `host-memory` or `host-gpu` when the host's memory or GPU, not the job, failed it. */
  error_code?: unknown;
  /** Set while its generator downloads on the pod, which a run's tools or its first job ask for. */
  preparing?: unknown;
  output?: Record<string, unknown> | null;
}

/** One job on the pod: submitted, polled, downloaded and deleted. */
class PodJob {
  readonly #access: PodAccess;
  readonly #model: string;
  readonly #task: string;
  readonly #now: () => number;

  constructor(access: PodAccess, model: string, task: string) {
    this.#access = access;
    this.#model = model;
    this.#task = task;
    this.#now = access.now ?? Date.now;
  }

  async run(generation: Generation): Promise<Generated> {
    const body: Record<string, unknown> = {
      model: this.#model,
      task: this.#task,
      ...generation.params,
    };
    for (const [name, bytes] of Object.entries(generation.images)) {
      // The generator server names every source image `image`: the edit's, the first frame's.
      body[name === "source" ? "image" : name] = bytes.toString("base64");
    }
    if (generation.format === "opus" || generation.format === "mp3")
      body.format = generation.format;
    const submitted = await this.#request("POST", "/generators/jobs", generation.signal, body);
    if (submitted.status !== 202) throw this.#refusal(submitted.status, submitted.value, "submit");
    const id = (submitted.value as JobState | undefined)?.id;
    if (typeof id !== "string" || !/^[0-9a-f]{32}$/.test(id)) {
      throw new GenerationError("The pod's gateway answered a job without an ID.");
    }
    try {
      const job = await this.#poll(id, generation);
      return await this.#download(id, job, generation.signal);
    } finally {
      // Its output stays on the pod otherwise, up to an hour; a job still running is cancelled.
      await this.#request(
        "DELETE",
        `/generators/jobs/${id}`,
        AbortSignal.timeout(REQUEST_MS),
      ).catch(() => undefined);
    }
  }

  async #poll(id: string, generation: Generation): Promise<JobState> {
    const deadline = this.#now() + generation.waitMs;
    const wait = this.#access.wait ?? ((ms, signal) => sleep(ms, undefined, { signal }));
    let pause = FIRST_POLL_MS;
    let failures = 0;
    // Whether the job waited for its generator's download at the last poll.
    let preparing = false;
    for (;;) {
      const left = deadline - this.#now();
      if (left <= 0 && preparing) {
        // Its download goes on without the job (decision 5 of the plan for media stages in teams).
        throw new GenerationError(
          `The pod is still preparing this generator: it downloads its files once. Do other work, and try again in a few minutes.`,
        );
      }
      if (left <= 0) {
        throw new GenerationError(
          `The job did not finish within ${Math.round(generation.waitMs / MINUTE)} minutes, so Codeman cancelled it. Ask for less: fewer steps, frames or seconds, or a smaller size.`,
        );
      }
      await wait(Math.min(pause, left), generation.signal).catch(() => undefined);
      if (generation.signal.aborted) throw new GenerationError("The agent's run ended.");
      pause = Math.min(MOST_POLL_MS, pause * 2);
      let answer: { status: number; value: unknown };
      try {
        answer = await this.#request("GET", `/generators/jobs/${id}`, generation.signal);
      } catch {
        if (generation.signal.aborted) throw new GenerationError("The agent's run ended.");
        if (++failures >= POLL_FAILURES) {
          throw new GenerationError(
            `The pod's gateway did not answer ${POLL_FAILURES} polls in a row.`,
          );
        }
        continue;
      }
      if (answer.status !== 200) {
        if (answer.status >= 500 && ++failures < POLL_FAILURES) continue;
        throw this.#refusal(answer.status, answer.value, "poll");
      }
      failures = 0;
      const job = answer.value as JobState;
      preparing = job.preparing === true;
      if (job.state === "succeeded") return job;
      if (job.state === "failed" && job.error_code === "host-cuda") {
        // The host's driver, found as the generator's preparation installed Python (decision 20).
        const reason = typeof job.error === "string" ? ` ${providerText(job.error)}` : "";
        throw new GenerationError(
          `The pod's host cannot run the generators.${reason} No job on this pod can succeed: go on without this tool; another run may get a host that fits.`,
        );
      }
      if (job.state === "failed" && job.error_code === HOST_MEMORY_CODE) {
        // The host, not the request (decision 23 of the plan for generators).
        const reason = typeof job.error === "string" ? ` ${providerText(job.error)}` : "";
        throw new GenerationError(
          `The job failed on the pod: its host ran out of memory.${reason} The same job on this pod would likely fail again: go on without it, or ask for a smaller one; another run may get a host with more memory.`,
          false,
          HOST_MEMORY_CODE,
        );
      }
      if (job.state === "failed" && job.error_code === MEMORY_ESTIMATE_CODE) {
        // Codeman's estimate of the host memory, not the host (step 41 of the plan for generators).
        const reason = typeof job.error === "string" ? ` ${providerText(job.error)}` : "";
        throw new GenerationError(
          `The job failed on the pod: its host ran out of the memory Codeman asked for it.${reason} The same job would likely fail again: go on without it, or ask for a smaller one.`,
          false,
          MEMORY_ESTIMATE_CODE,
        );
      }
      if (job.state === "failed" && job.error_code === HOST_GPU_CODE) {
        // The host's GPU, not the request (decision 34 of the plan for generators).
        const reason = typeof job.error === "string" ? ` ${providerText(job.error)}` : "";
        throw new GenerationError(
          `The job failed on the pod: its host's GPU stopped working.${reason} No job on this pod is likely to succeed: go on without this tool; another run may get a working host.`,
          false,
          HOST_GPU_CODE,
        );
      }
      if (job.state === "failed" || job.state === "cancelled") {
        const reason = typeof job.error === "string" ? `: ${providerText(job.error)}` : ".";
        throw new GenerationError(`The job ${job.state} on the pod${reason}`);
      }
    }
  }

  async #download(id: string, job: JobState, signal: AbortSignal): Promise<Generated> {
    const output = job.output ?? {};
    const response = await this.#access.fetch(
      `${this.#access.gateway}/generators/jobs/${id}/output`,
      {
        headers: { Authorization: `Bearer ${this.#access.token}` },
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(DOWNLOAD_MS)]),
      },
    );
    if (response.status !== 200) throw this.#refusal(response.status, undefined, "download");
    const bytes = await readCapped(response, MAX_GENERATED_BYTES);
    if (!bytes) {
      throw new GenerationError(`The output is larger than ${MAX_GENERATED_BYTES} bytes.`);
    }
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    if (
      (typeof output.bytes === "number" && output.bytes !== bytes.length) ||
      (typeof output.sha256 === "string" && output.sha256 !== sha256)
    ) {
      throw new GenerationError("The output downloaded does not match the job's size and SHA-256.");
    }
    const { media_type: _type, bytes: _bytes, sha256: _sha, ...metadata } = output;
    return { bytes, metadata };
  }

  /** Codeman's text for an answer that is not the one expected. */
  #refusal(status: number, value: unknown, when: "submit" | "poll" | "download"): GenerationError {
    const error = (value as { error?: { message?: unknown; code?: unknown } } | undefined)?.error;
    const said = typeof error?.message === "string" ? `: ${providerText(error.message)}` : ".";
    if (status === 402) return new GenerationError(BUDGET_SPENT, true);
    if (status === 401) {
      return new GenerationError("The run's token no longer works on the pod: the run ended.");
    }
    if (status === 503 && error?.code === "generators_preparing") {
      return new GenerationError(
        `The pod is still preparing its generators${said} Do other work, and try again in a few minutes.`,
      );
    }
    if (status === 503 && error?.code === "host_cuda") {
      // The host's driver, not the request (decision 20 of the plan for generators).
      return new GenerationError(
        `The pod's host cannot run the generators${said} No job on this pod can succeed: go on without this tool; another run may get a host that fits.`,
      );
    }
    if (status === 503 && error?.code === "host_memory") {
      // The host's memory killed this model's server again and again (decision 23).
      return new GenerationError(
        `The pod's host has too little memory for this generator${said} No job of it on this pod can succeed: go on without this tool; another run may get a host with more memory.`,
        false,
        HOST_MEMORY_CODE,
      );
    }
    if (status === 503 && error?.code === "memory_estimate") {
      // The host's memory killed this model's server again and again, at what Codeman asked for.
      return new GenerationError(
        `The pod's host ran out of the memory Codeman asked for this generator${said} No job of it on this pod can succeed: go on without this tool.`,
        false,
        MEMORY_ESTIMATE_CODE,
      );
    }
    if (when === "submit" && (status === 400 || status === 404 || status === 413)) {
      return new GenerationError(`The pod refused the job${said}`);
    }
    if (status === 429) return new GenerationError(`The pod has too many jobs${said}`);
    if (status === 404 && when !== "submit") {
      return new GenerationError("The job is gone from the pod: its run ended or it expired.");
    }
    return new GenerationError(`The pod's gateway answered ${status}${said}`);
  }

  async #request(
    method: string,
    path: string,
    signal: AbortSignal,
    body?: unknown,
  ): Promise<{ status: number; value: unknown }> {
    const response = await this.#access.fetch(`${this.#access.gateway}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.#access.token}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_MS)]),
    });
    const text = await response.text();
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      value = undefined;
    }
    return { status: response.status, value };
  }
}

/** The body of `response`, or undefined once it exceeds `most` bytes. */
export async function readCapped(response: Response, most: number): Promise<Buffer | undefined> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > most) {
    await response.body?.cancel().catch(() => undefined);
    return undefined;
  }
  if (!response.body) return Buffer.alloc(0);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    // Leaving the loop cancels the stream.
    if (size > most) return undefined;
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

/** The gateway's origin, from the agent's API URL, which ends in `/v1`. */
export function gatewayOf(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, "").replace(/\/v1$/, "");
}
