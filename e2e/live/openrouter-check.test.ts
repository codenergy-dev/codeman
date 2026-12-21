import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  MAX_RUN_USD,
  mp4Codecs,
  OPENROUTER_MODELS,
  openRouterCheck,
  parseOpenRouterInputs,
} from "./openrouter-check.ts";

const KEY = "sk-or-v1-check-key-0123456789abcdef";
const API = "https://openrouter.ai/api/v1";
const SIGNED = "https://storage.example/results/abc?signature=SIGNED-SECRET";

/** A box of ISO/IEC 14496-12: its size, its type, then its content. */
function box(type: string, ...content: Buffer[]): Buffer {
  const body = Buffer.concat(content);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + body.length);
  head.write(type, 4, "latin1");
  return Buffer.concat([head, body]);
}

/** A track whose first sample entry is `codec`. */
function track(codec: string): Buffer {
  const stsd = box("stsd", Buffer.from([0, 0, 0, 0, 0, 0, 0, 1]), box(codec, Buffer.alloc(8)));
  return box("trak", box("mdia", box("minf", box("stbl", stsd))));
}

/** An MP4 with an H.264 video track and an AAC audio track. */
const MP4 = Buffer.concat([
  box("ftyp", Buffer.from("isom\0\0\0\0isom", "latin1")),
  box("moov", track("avc1"), track("mp4a")),
]);
const PNG = Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), Buffer.alloc(32)]);
const MP3 = Buffer.concat([Buffer.from("ID3\x04\0\0", "latin1"), Buffer.alloc(32)]);

/** The public catalogs' entries of the check's models, trimmed to what the tools read. */
const CATALOGS: Record<string, unknown[]> = {
  "/api/v1/images/models": [
    {
      id: OPENROUTER_MODELS.image,
      supported_parameters: {
        aspect_ratio: { type: "enum", values: ["1:1", "4:3", "16:9"] },
        output_format: { type: "enum", values: ["png", "jpeg", "webp"] },
        input_references: { type: "range", min: 0, max: 4 },
        seed: { type: "boolean" },
      },
    },
  ],
  "/api/v1/videos/models": [
    {
      id: OPENROUTER_MODELS.video,
      supported_resolutions: ["480p", "720p", "1080p"],
      supported_aspect_ratios: ["16:9", "4:3", "1:1"],
      supported_durations: [2, 3, 4, 5],
      supported_frame_images: ["first_frame", "last_frame"],
      supported_tasks: null,
      seed: true,
      required_input_modalities: ["text"],
    },
  ],
  "/api/v1/audio/speech/models": [
    {
      id: OPENROUTER_MODELS.speech,
      output_modalities: [
        {
          type: "speech",
          supported_parameters: {
            voice: { type: "enum", values: ["af_alloy", "af_bella"] },
            response_format: { type: "enum", values: ["mp3", "pcm"] },
          },
        },
      ],
    },
  ],
};

/**
 * FLUX.2 [klein] 4B's providers on 2026-12-10, trimmed: the model's catalog entry joins them, and
 * only AkashML writes WebP.
 */
const IMAGE_ENDPOINTS = [
  {
    provider_name: "AkashML",
    supported_parameters: {
      aspect_ratio: { type: "enum", values: ["1:1", "4:3", "16:9"] },
      output_format: { type: "enum", values: ["png", "jpeg", "webp"] },
      input_references: { type: "range", min: 0, max: 4 },
      seed: { type: "boolean" },
    },
  },
  {
    provider_name: "Black Forest Labs",
    supported_parameters: {
      aspect_ratio: { type: "enum", values: ["1:1", "4:3", "16:9"] },
      output_format: { type: "enum", values: ["png", "jpeg"] },
      input_references: { type: "range", min: 0, max: 4 },
      seed: { type: "boolean" },
    },
  },
];

interface FakeOptions {
  /** The key's state: its remaining limit, and whether it is a management key. */
  limitRemaining?: number | null;
  management?: boolean;
  /** Speech does not count against the key's limit. */
  speechUncounted?: boolean;
  /** The video job fails. */
  videoFails?: boolean;
}

/** OpenRouter's routes the check uses, in memory. */
function fakeOpenRouter(options: FakeOptions = {}) {
  const seen: { method: string; url: string; authorization: string | null; body?: unknown }[] = [];
  let usage = 0.5;
  const costs: Record<string, number> = { image: 0.014, video: 0.1, speech: 0.00012 };
  const jobs: Record<string, string> = {};
  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const authorization = new Headers(init?.headers).get("authorization");
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    seen.push({ method, url, authorization, body });
    const path = URL.parse(url)?.pathname ?? "";
    if (url === SIGNED) return new Response(jobs.last === "image" ? PNG : MP3);
    if (!url.startsWith("https://openrouter.ai")) return json(404, {});
    if (method === "GET" && CATALOGS[path]) return json(200, { data: CATALOGS[path] });
    if (method === "GET" && path === `/api/v1/images/models/${OPENROUTER_MODELS.image}/endpoints`) {
      return json(200, { id: OPENROUTER_MODELS.image, endpoints: IMAGE_ENDPOINTS });
    }
    if (path === "/api/v1/key") {
      if (authorization !== `Bearer ${KEY}`) return json(401, {});
      const remaining =
        options.limitRemaining === undefined ? MAX_RUN_USD - usage : options.limitRemaining;
      return json(200, {
        data: {
          label: "sk-or-v1-che...def",
          usage,
          limit: 1.5,
          limit_remaining: remaining,
          is_management_key: options.management ?? false,
        },
      });
    }
    const submit: Record<string, string> = {
      "/api/v1/images/jobs": "image",
      "/api/v1/videos": "video",
      "/api/v1/audio/speech/jobs": "speech",
    };
    if (method === "POST" && submit[path]) {
      const kind = submit[path] as string;
      // As on 2026-12-10: a job finds no provider for WebP, which only AkashML writes.
      if (kind === "image" && body?.output_format === "webp") {
        return json(400, { error: { code: 400, message: "No provider supports output_format." } });
      }
      jobs[`job-${kind}`] = kind;
      return json(202, { id: `job-${kind}`, status: "pending" });
    }
    const polled = /^\/api\/v1\/(?:images\/jobs|videos|audio\/speech\/jobs)\/(job-[a-z]+)$/.exec(
      path,
    );
    if (method === "GET" && polled) {
      const kind = jobs[polled[1] as string] as string;
      jobs.last = kind;
      if (kind === "video" && options.videoFails) {
        return json(200, { id: polled[1], status: "failed", error: "No capacity." });
      }
      if (!(kind === "speech" && options.speechUncounted)) usage += costs[kind] ?? 0;
      return json(200, {
        id: polled[1],
        status: "completed",
        usage: { cost: costs[kind] },
        ...(kind === "video"
          ? { unsigned_urls: [`${API}/videos/${polled[1]}/content`] }
          : kind === "image"
            ? { urls: [SIGNED] }
            : { url: SIGNED }),
      });
    }
    if (method === "GET" && path === "/api/v1/videos/job-video/content") {
      return new Response(MP4);
    }
    return json(404, {});
  };
  return { fetch: fetch as typeof globalThis.fetch, seen };
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function run(argv: string[], options: FakeOptions = {}, env: Record<string, string> = {}) {
  const lines: string[] = [];
  const fake = fakeOpenRouter(options);
  const code = await openRouterCheck({
    argv,
    env: { CODEMAN_OPENROUTER_API_KEY: KEY, GITHUB_ACTIONS: "true", ...env },
    write: (line) => lines.push(line),
    fetch: fake.fetch,
    wait: async () => {},
  });
  return { code, lines, ...fake };
}

function line(lines: readonly string[], event: string): string {
  const found = lines.find((one) => one.startsWith(`[openrouter-check] ${event} `));
  assert.ok(found, `No line for ${event} in:\n${lines.join("\n")}`);
  return found;
}

describe("the OpenRouter check", () => {
  test("makes an image, a video and a speech at their cheapest, and tells what counts and the codecs", async () => {
    const { code, lines, seen } = await run([]);
    assert.equal(code, 0, lines.join("\n"));
    // The key is masked first, then never shown, nor a signed URL or a job's ID.
    assert.equal(lines[0], `::add-mask::${KEY}`);
    for (const one of lines.slice(1)) {
      assert.match(one, /^\[openrouter-check\] [a-z.-]+( [a-z0-9_]+=("[^"]*"|\S+))*$/);
      assert.ok(!one.includes("SIGNED") && !one.includes("job-"), one);
    }
    assert.match(line(lines, "key"), /result=pass limit_remaining_usd=0.5 usage_micro_usd=500000/);
    assert.match(
      line(lines, "image"),
      /result=pass kind=image model=black-forest-labs\/flux.2-klein-4b format=png bytes=\d+ generate_s=[\d.]+ cost_micro_usd=14000 usage_before_micro_usd=500000 usage_after_micro_usd=514000 counted=true/,
    );
    assert.match(
      line(lines, "video"),
      /result=pass kind=video model=alibaba\/wan-3.0 format=mp4 bytes=\d+ generate_s=[\d.]+ duration_s=2 resolution_p=480 codecs=avc1,mp4a cost_micro_usd=100000 .* counted=true/,
    );
    assert.match(line(lines, "speech"), /result=pass kind=speech .* format=mp3 .* counted=true/);
    assert.match(line(lines, "done"), /result=pass total_s=[\d.]+ spent_micro_usd=114120/);
    // The cheapest settings, and the key only on OpenRouter's origin.
    const bodies = seen.filter((one) => one.method === "POST").map((one) => one.body);
    assert.deepEqual(bodies[1], {
      duration: 2,
      resolution: "480p",
      model: OPENROUTER_MODELS.video,
      prompt: "A red apple rolls slowly across a white table, soft studio light.",
      aspect_ratio: "16:9",
      seed: 1,
    });
    assert.equal((bodies[2] as { voice?: unknown }).voice, "af_alloy");
    assert.equal((bodies[2] as { response_format?: unknown }).response_format, "mp3");
    for (const one of seen) {
      if (one.authorization) assert.ok(one.url.startsWith("https://openrouter.ai/"), one.url);
    }
  });

  test("records a speech that does not count against the key's limit", async () => {
    const { code, lines } = await run(["--kinds=speech"], { speechUncounted: true });
    assert.equal(code, 0);
    assert.match(line(lines, "speech"), /usage_after_micro_usd=500000 counted=false/);
  });

  test("refuses a key without a limit, above the cap, or a management key, before any job", async () => {
    for (const options of [
      { limitRemaining: null },
      { limitRemaining: 1.5 },
      { limitRemaining: 0 },
      { management: true },
    ]) {
      const { code, lines, seen } = await run([], options);
      assert.equal(code, 1);
      assert.match(line(lines, "key"), /result=fail/);
      assert.ok(!seen.some((one) => one.method === "POST"), JSON.stringify(options));
    }
  });

  test("fails a kind whose job fails, and goes on with the others", async () => {
    const { code, lines } = await run(["--kinds=video,image"], { videoFails: true });
    assert.equal(code, 1);
    assert.match(
      line(lines, "video"),
      /result=fail kind=video model=alibaba\/wan-3.0 error=GenerationError message="The job failed on OpenRouter: No capacity."/,
    );
    assert.match(line(lines, "image"), /result=pass/);
    assert.match(line(lines, "done"), /result=fail/);
  });

  test("refuses a wrong input or a missing key without repeating it", async () => {
    const wrong = await run(["--kinds=music"]);
    assert.equal(wrong.code, 2);
    assert.match(line(wrong.lines, "inputs"), /result=fail reason="The kinds must be a list/);
    const missing = await run([], {}, { CODEMAN_OPENROUTER_API_KEY: "" });
    assert.equal(missing.code, 2);
    assert.equal(missing.seen.length, 0);
  });
});

describe("parseOpenRouterInputs", () => {
  test("takes the argument over the environment, every kind by default", () => {
    assert.deepEqual(parseOpenRouterInputs([], {}), {
      inputs: { kinds: ["image", "video", "speech"] },
    });
    assert.deepEqual(
      parseOpenRouterInputs(["--kinds=speech"], { CODEMAN_OPENROUTER_CHECK_KINDS: "image" }),
      { inputs: { kinds: ["speech"] } },
    );
    for (const argv of [["--kinds=image,image"], ["--kinds=3d"], ["--other=1"]]) {
      assert.ok("problem" in parseOpenRouterInputs(argv, {}), argv.join(" "));
    }
  });
});

describe("mp4Codecs", () => {
  test("reads each track's sample entry, and nothing from bytes that are no MP4", () => {
    assert.deepEqual(mp4Codecs(MP4), ["avc1", "mp4a"]);
    assert.deepEqual(mp4Codecs(Buffer.from("not an mp4 at all")), []);
    assert.deepEqual(mp4Codecs(MP4.subarray(0, MP4.length - 5)), []);
  });
});
