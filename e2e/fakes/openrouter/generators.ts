import { HttpError } from "../http.ts";

/**
 * The fake OpenRouter's generators: the public catalogs of image, video and speech models, the
 * records of their models, the media a job returns, and how a job ends. The shapes follow
 * docs/web/openrouter/ (image-generation.md, create-an-image-generation-job.md,
 * video-generation.md, video-generation-api.md, text-to-speech.md and
 * create-a-speech-generation-job.md), and the descriptors those pages describe in words, as the
 * tool reads them (src/tools/openrouter.ts).
 */

export const GENERATOR_KINDS = ["image", "video", "speech"] as const;
export type GeneratorKind = (typeof GENERATOR_KINDS)[number];

/** Where each kind's catalog, jobs and polls are, under `/api/v1`. */
export const GENERATOR_PATHS: Readonly<
  Record<GeneratorKind, { catalog: string; jobs: string; endpoint: string; output: string }>
> = {
  image: {
    catalog: "/images/models",
    jobs: "/images/jobs",
    endpoint: "/api/v1/images",
    output: "image",
  },
  video: {
    catalog: "/videos/models",
    jobs: "/videos",
    endpoint: "/api/v1/videos",
    output: "video",
  },
  speech: {
    catalog: "/audio/speech/models",
    jobs: "/audio/speech/jobs",
    endpoint: "/api/v1/audio/speech",
    output: "speech",
  },
};

/** The e2e suite's models, one per kind, by ID. */
export const E2E_MODELS: Readonly<Record<GeneratorKind, string>> = {
  image: "e2e/painter",
  video: "e2e/director",
  speech: "e2e/narrator",
};

/** Each kind's catalog entries, in the shapes the public catalogs give. */
export const CATALOGS: Readonly<Record<GeneratorKind, readonly Record<string, unknown>[]>> = {
  image: [
    {
      id: E2E_MODELS.image,
      canonical_slug: E2E_MODELS.image,
      name: "E2E Painter",
      architecture: { input_modalities: ["image", "text"], output_modalities: ["image"] },
      supported_parameters: {
        aspect_ratio: { type: "enum", values: ["1:1", "16:9", "9:16"] },
        resolution: { type: "enum", values: ["1K", "2K", "4K"] },
        output_format: { type: "enum", values: ["png", "jpeg", "webp"] },
        seed: { type: "boolean" },
        n: { type: "range", min: 1, max: 1 },
        input_references: { type: "range", min: 0, max: 4 },
      },
      supports_streaming: false,
    },
  ],
  video: [
    {
      id: E2E_MODELS.video,
      canonical_slug: E2E_MODELS.video,
      name: "E2E Director",
      hugging_face_id: null,
      supported_durations: [4, 8],
      supported_resolutions: ["480p", "720p"],
      supported_aspect_ratios: ["16:9", "9:16"],
      supported_sizes: null,
      supported_frame_images: ["first_frame"],
      supported_tasks: ["generate"],
      generate_audio: false,
      seed: true,
      pricing_skus: [{ sku: "per_second_720p", cost_usd: 0.05 }],
      allowed_passthrough_parameters: [],
    },
  ],
  speech: [
    {
      id: E2E_MODELS.speech,
      canonical_slug: E2E_MODELS.speech,
      name: "E2E Narrator",
      output_modalities: [
        {
          type: "speech",
          supported_parameters: {
            voice: { type: "enum", values: ["alloy", "nova"] },
            response_format: { type: "enum", values: ["mp3", "pcm"] },
            speed: { type: "range", min: 0.5, max: 2 },
          },
        },
      ],
    },
  ],
};

/** The catalog entry of `model`, with its kind; undefined for a model of no generator catalog. */
export function catalogEntry(
  model: string,
): { kind: GeneratorKind; entry: Record<string, unknown> } | undefined {
  for (const kind of GENERATOR_KINDS) {
    const entry = CATALOGS[kind].find((one) => one.id === model || one.canonical_slug === model);
    if (entry) return { kind, entry };
  }
  return undefined;
}

/**
 * A model's record (`GET /api/v1/model/{author}/{slug}`): a generator's for a model of a
 * catalog, with its API's path in `endpoints`; a language model's on chat completions for any
 * other, as the fake serves every model there.
 */
export function modelRecord(id: string): Record<string, unknown> {
  const found = catalogEntry(id);
  if (!found) {
    return {
      id,
      name: id,
      architecture: {
        modality: "text->text",
        input_modalities: ["text"],
        output_modalities: ["text"],
      },
      endpoints: ["/api/v1/chat/completions"],
    };
  }
  const paths = GENERATOR_PATHS[found.kind];
  const inputs = found.kind === "speech" ? ["text"] : ["text", "image"];
  return {
    id,
    name: found.entry.name,
    architecture: {
      modality: `${inputs.join("+")}->${paths.output}`,
      input_modalities: inputs,
      output_modalities: [paths.output],
    },
    endpoints: [paths.endpoint],
  };
}

/** How a job ends: its terminal status, after how many polls, and what it costs. */
export interface JobPlan {
  outcome: "completed" | "failed" | "cancelled" | "expired";
  /** Polls that answer `in_progress` before the terminal status: at least 0. */
  polls: number;
  /**
   * USD billed to the key when the job completes; `remaining`, what remains of the key's limit
   * when the job is submitted, holds included, so the job spends the key.
   */
  cost: number | "remaining";
  /** A video's hold at submit, in USD; its cost by default. Images and speech hold nothing. */
  hold?: number | "remaining";
  /** The failed job's `error`. */
  error?: string;
}

/** Each kind's plan until a scenario sets another, and again after each reset. */
export const DEFAULT_PLANS: Readonly<Record<GeneratorKind, JobPlan>> = {
  image: { outcome: "completed", polls: 0, cost: 0.04 },
  video: { outcome: "completed", polls: 1, cost: 0.4 },
  speech: { outcome: "completed", polls: 0, cost: 0.01 },
};

const OUTCOMES = ["completed", "failed", "cancelled", "expired"] as const;

/** A plan from the control API's JSON; a 400 that says what is wrong otherwise. */
export function planOf(value: unknown): JobPlan {
  const body = (typeof value === "object" && value !== null ? value : {}) as Record<
    string,
    unknown
  >;
  const usd = (field: unknown) =>
    field === "remaining" || (typeof field === "number" && Number.isFinite(field) && field >= 0);
  const known = ["outcome", "polls", "cost", "hold", "error"];
  const unknown = Object.keys(body).find((key) => !known.includes(key));
  if (
    unknown !== undefined ||
    !OUTCOMES.includes(body.outcome as JobPlan["outcome"]) ||
    !(Number.isInteger(body.polls) && (body.polls as number) >= 0) ||
    !usd(body.cost) ||
    (body.hold !== undefined && !usd(body.hold)) ||
    (body.error !== undefined && typeof body.error !== "string")
  ) {
    throw new HttpError(400, {
      message: `A job's plan is { outcome: ${OUTCOMES.join(" | ")}, polls: an integer of at least 0, cost: USD or "remaining", hold?: USD or "remaining", error?: text }.`,
    });
  }
  return {
    outcome: body.outcome as JobPlan["outcome"],
    polls: body.polls as number,
    cost: body.cost as JobPlan["cost"],
    ...(body.hold !== undefined ? { hold: body.hold as JobPlan["hold"] } : {}),
    ...(body.error !== undefined ? { error: body.error as string } : {}),
  };
}

/** The formats the fake makes, with bytes each tool reads as that format. */
export type MediaName = "png" | "jpeg" | "webp" | "mp4" | "mp3" | "wav" | "pcm";

const MEDIA_TYPES: Readonly<Record<MediaName, string>> = {
  png: "image/png",
  jpeg: "image/jpeg",
  webp: "image/webp",
  mp4: "video/mp4",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  pcm: "audio/pcm",
};

export function mediaType(name: MediaName): string {
  return MEDIA_TYPES[name];
}

/** One pixel, or a few silent milliseconds: small, and each a valid file of its format. */
export function mediaBytes(name: MediaName): Buffer {
  switch (name) {
    case "png":
      return Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
        "base64",
      );
    case "webp":
      return Buffer.from("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA", "base64");
    case "jpeg":
      return Buffer.from(
        "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=",
        "base64",
      );
    case "mp4":
      // An `ftyp` box and an empty `mdat`.
      return Buffer.concat([
        Buffer.from("\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isomiso2", "latin1"),
        Buffer.from("\x00\x00\x00\x08mdat", "latin1"),
      ]);
    case "mp3": {
      // An empty ID3v2 tag, then one silent MPEG-1 Layer III frame at 128 kb/s and 44.1 kHz.
      const frame = Buffer.alloc(417);
      frame.set([0xff, 0xfb, 0x90, 0x00]);
      return Buffer.concat([Buffer.from("ID3\x04\x00\x00\x00\x00\x00\x00", "latin1"), frame]);
    }
    case "wav": {
      const header = Buffer.alloc(44);
      header.write("RIFF", 0, "latin1");
      header.writeUInt32LE(36, 4);
      header.write("WAVEfmt ", 8, "latin1");
      header.writeUInt32LE(16, 16);
      header.writeUInt16LE(1, 20);
      header.writeUInt16LE(1, 22);
      header.writeUInt32LE(24_000, 24);
      header.writeUInt32LE(48_000, 28);
      header.writeUInt16LE(2, 32);
      header.writeUInt16LE(16, 34);
      header.write("data", 36, "latin1");
      return header;
    }
    case "pcm":
      return Buffer.alloc(480);
  }
}
