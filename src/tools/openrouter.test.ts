import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { GeneratorKind } from "../kinds.ts";
import { quiet, SAMPLES, tempFiles } from "../testing/fake-tools.ts";
import { BUDGET_SPENT, GenerationError, type GeneratorBackend, Generators } from "./generators.ts";
import {
  commonParameters,
  type OpenRouterAccess,
  onOrigin,
  openRouterBackend,
} from "./openrouter.ts";

const KEY = "sk-or-v1-task-key";
const API = "https://openrouter.ai/api/v1";
const SIGNED = "https://storage.example/results/abc?signature=SIGNED-SECRET";

/** Catalog entries in the shapes of docs/web/openrouter/ and the public catalogs. */
const CATALOGS: Record<string, unknown[]> = {
  "/api/v1/images/models": [
    {
      id: "acme/painter",
      architecture: { input_modalities: ["image", "text"], output_modalities: ["image"] },
      supported_parameters: {
        aspect_ratio: { type: "enum", values: ["1:1", "16:9"] },
        resolution: { type: "enum", values: ["1K", "2K", "4K"] },
        output_format: { type: "enum", values: ["png", "jpeg", "webp"] },
        seed: { type: "boolean" },
        n: { type: "range", min: 1, max: 1 },
        input_references: { type: "range", min: 0, max: 4 },
      },
    },
    {
      id: "acme/editor",
      supported_parameters: {
        output_format: { type: "enum", values: ["png"] },
        input_references: { type: "range", min: 1, max: 2 },
      },
    },
    {
      // As FLUX.2 [klein] 4B on 2026-12-10: the model lists what either provider takes.
      id: "acme/split",
      supported_parameters: {
        aspect_ratio: { type: "enum", values: ["1:1", "16:9", "auto"] },
        output_format: { type: "enum", values: ["png", "jpeg", "webp"] },
        seed: { type: "boolean" },
        input_references: { type: "range", min: 0, max: 4 },
      },
    },
    {
      id: "acme/vector",
      supported_parameters: { output_format: { type: "enum", values: ["svg"] } },
    },
  ],
  "/api/v1/videos/models": [
    {
      id: "acme/director",
      canonical_slug: "acme/director-20261201",
      supported_durations: [4, 8, 30],
      supported_resolutions: ["480p", "720p", "4K"],
      supported_aspect_ratios: ["16:9", "9:16"],
      supported_frame_images: ["first_frame", "last_frame"],
      supported_tasks: ["generate", "edit"],
      seed: true,
    },
    { id: "acme/long", supported_durations: [60], supported_resolutions: ["720p"] },
  ],
  "/api/v1/audio/speech/models": [
    {
      id: "acme/voice",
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
    {
      // The model lists MP3, which one of its providers does not return.
      id: "acme/mixed",
      output_modalities: [
        {
          type: "speech",
          supported_parameters: { response_format: { type: "enum", values: ["mp3", "pcm"] } },
        },
      ],
      endpoints: [
        {
          provider_name: "Both",
          output_modalities: [
            {
              type: "speech",
              supported_parameters: { response_format: { type: "enum", values: ["mp3", "pcm"] } },
            },
          ],
        },
        {
          provider_name: "Raw only",
          output_modalities: [
            {
              type: "speech",
              supported_parameters: { response_format: { type: "enum", values: ["pcm"] } },
            },
          ],
        },
      ],
    },
    {
      id: "acme/raw",
      output_modalities: [
        {
          type: "speech",
          supported_parameters: { response_format: { type: "enum", values: ["pcm"] } },
        },
      ],
    },
  ],
};

interface Seen {
  method: string;
  url: string;
  authorization: string | null;
  body?: Record<string, unknown>;
}

type Handler = (seen: Seen) => Response | Promise<Response>;

/** OpenRouter's routes the tool uses; each job route answers its handlers in order. */
function fakeOpenRouter(routes: Record<string, Handler[]>): OpenRouterAccess & { seen: Seen[] } {
  const seen: Seen[] = [];
  return {
    key: KEY,
    seen,
    wait: async () => {},
    fetch: async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      const one: Seen = {
        method: init?.method ?? "GET",
        url,
        authorization: headers.get("authorization"),
        ...(typeof init?.body === "string"
          ? { body: JSON.parse(init.body) as Record<string, unknown> }
          : {}),
      };
      seen.push(one);
      const path = URL.parse(url)?.pathname ?? "";
      const catalog = url.startsWith("https://openrouter.ai") ? CATALOGS[path] : undefined;
      if (catalog && one.method === "GET") return json(200, { data: catalog });
      const handler = routes[`${one.method} ${url}`]?.shift();
      return handler ? handler(one) : json(404, { error: { code: 404, message: "Not found" } });
    },
  };
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

const submitted = (id: string, kind: string) => () =>
  json(202, {
    id,
    generation_id: `gen-${kind}-1`,
    polling_url: `${API}/${kind}/${id}`,
    status: "pending",
  });

async function backend(
  access: OpenRouterAccess,
  kind: GeneratorKind,
  model: string,
): Promise<GeneratorBackend> {
  const found = await openRouterBackend(access, kind, model, quiet);
  assert.ok(found, `${model} serves ${kind}`);
  return found;
}

/** The tools' server over `backends`, whose answers and log the test reads. */
function tools(backends: GeneratorBackend[]) {
  const files = tempFiles();
  files.write("art/photo.png", SAMPLES.png);
  const log: string[] = [];
  const generators = new Generators({
    backends,
    files,
    refused: () => undefined,
    maxFileBytes: 1024 * 1024,
    log: { info: (line) => log.push(line), warning: (line) => log.push(line), error() {} },
  });
  return { generators, files, log };
}

test("the key goes only to OpenRouter's origin, its subdomains included", () => {
  for (const url of [`${API}/videos/1`, "https://eu.openrouter.ai/api/v1/videos/1"]) {
    assert.equal(onOrigin(url), true, url);
  }
  for (const url of [
    "http://openrouter.ai/api/v1",
    "https://openrouter.ai.example.com/x",
    "https://evilopenrouter.ai/x",
    "https://openrouter.ai:8443/x",
    "https://user@openrouter.ai/x",
    "not a url",
  ]) {
    assert.equal(onOrigin(url), false, url);
  }
});

test("an image job: checked against the catalog, submitted, polled and downloaded", async () => {
  const access = fakeOpenRouter({
    [`POST ${API}/images/jobs`]: [submitted("img-1", "images/jobs")],
    [`GET ${API}/images/jobs/img-1`]: [
      () => json(200, { id: "img-1", status: "in_progress" }),
      () =>
        json(200, {
          id: "img-1",
          status: "completed",
          urls: [SIGNED],
          expires_at: "2026-12-10T00:00:00Z",
          usage: { cost: 0.04 },
        }),
    ],
    [`GET ${SIGNED}`]: [() => new Response(SAMPLES.webp)],
  });
  const painter = await backend(access, "image", "acme/painter");
  const [generate, edit] = painter.tools;
  assert.deepEqual(
    painter.tools.map((tool) => tool.name),
    ["generate_image", "edit_image"],
  );
  assert.deepEqual(generate?.properties.resolution, {
    type: "string",
    enum: ["1K", "2K"],
    description: "The image's size tier.",
  });
  assert.deepEqual(edit?.images, ["source"]);
  const { generators, files, log } = tools([painter]);
  const answer = await generators.call("generate_image", {
    path: "art/cat.webp",
    prompt: "a cat",
    aspect_ratio: "16:9",
    seed: 4,
  });
  const text = answer.content[0]?.text ?? "";
  assert.equal(answer.isError, undefined, text);
  assert.deepEqual(readFileSync(join(files.root, "art/cat.webp")), SAMPLES.webp);
  assert.match(text, /"cost_usd":0.04/);
  const submit = access.seen.find(({ method }) => method === "POST");
  assert.deepEqual(submit?.body, {
    model: "acme/painter",
    prompt: "a cat",
    aspect_ratio: "16:9",
    seed: 4,
    output_format: "webp",
  });
  assert.equal(submit?.authorization, `Bearer ${KEY}`);
  const download = access.seen.find(({ url }) => url === SIGNED);
  assert.equal(download?.authorization, null, "a signed link gets no key");
  // No signed URL reaches the agent or the log.
  for (const line of [text, ...log]) {
    assert.doesNotMatch(line, /SIGNED-SECRET|storage\.example/);
    assert.ok(!line.includes(KEY));
  }
  const catalog = access.seen.find(({ url }) => url.endsWith("/images/models"));
  assert.equal(catalog?.authorization, null, "the catalog is public");
});

test("an edit sends its source as a data URL, and takes the format the model returns", async () => {
  const access = fakeOpenRouter({
    [`POST ${API}/images/jobs`]: [submitted("img-2", "images/jobs")],
    [`GET ${API}/images/jobs/img-2`]: [
      () => json(200, { id: "img-2", status: "completed", urls: [SIGNED] }),
    ],
    [`GET ${SIGNED}`]: [() => new Response(SAMPLES.png)],
  });
  const editor = await backend(access, "image", "acme/editor");
  assert.deepEqual(
    editor.tools.map((tool) => tool.name),
    ["edit_image"],
    "a model that needs a reference does not generate from text alone",
  );
  const { generators, files } = tools([editor]);
  const answer = await generators.call("edit_image", {
    path: "art/out.png",
    source: "art/photo.png",
    prompt: "make it blue",
  });
  assert.equal(answer.isError, undefined, answer.content[0]?.text);
  assert.ok(readFileSync(join(files.root, "art/out.png")).equals(SAMPLES.png));
  const body = access.seen.find(({ method }) => method === "POST")?.body;
  assert.deepEqual(body, {
    model: "acme/editor",
    prompt: "make it blue",
    output_format: "png",
    input_references: [
      {
        type: "image_url",
        image_url: { url: `data:image/png;base64,${SAMPLES.png.toString("base64")}` },
      },
    ],
  });
});

test("an image model's tools take only what every one of its providers takes", async () => {
  const access = fakeOpenRouter({
    [`GET ${API}/images/models/acme/split/endpoints`]: [
      () =>
        json(200, {
          id: "acme/split",
          endpoints: [
            {
              provider_name: "Retains nothing",
              supported_parameters: {
                aspect_ratio: { type: "enum", values: ["1:1", "16:9", "auto"] },
                output_format: { type: "enum", values: ["png", "jpeg", "webp"] },
                seed: { type: "boolean" },
                input_references: { type: "range", min: 0, max: 4 },
              },
            },
            {
              provider_name: "Keeps its output",
              supported_parameters: {
                aspect_ratio: { type: "enum", values: ["1:1", "16:9"] },
                output_format: { type: "enum", values: ["png", "jpeg"] },
                input_references: { type: "range", min: 0, max: 2 },
              },
            },
          ],
        }),
    ],
    [`POST ${API}/images/jobs`]: [submitted("img-3", "images/jobs")],
    [`GET ${API}/images/jobs/img-3`]: [
      () => json(200, { id: "img-3", status: "completed", urls: [SIGNED] }),
    ],
    [`GET ${SIGNED}`]: [() => new Response(SAMPLES.png)],
  });
  const split = await backend(access, "image", "acme/split");
  const [generate] = split.tools;
  assert.deepEqual(generate?.formats, ["png", "jpeg"], "no WebP: one provider does not write it");
  assert.deepEqual(generate?.properties.aspect_ratio, {
    type: "string",
    enum: ["1:1", "16:9"],
    description: "The image's aspect ratio.",
  });
  assert.equal(generate?.properties.seed, undefined, "one provider takes no seed");
  const endpoints = access.seen.find(({ url }) => url.endsWith("/endpoints"));
  assert.equal(endpoints?.authorization, null, "the endpoints' record is public");
  const { generators } = tools([split]);
  const answer = await generators.call("generate_image", { path: "art/cat.png", prompt: "a cat" });
  assert.equal(answer.isError, undefined, answer.content[0]?.text);
  const body = access.seen.find(({ method }) => method === "POST")?.body;
  assert.deepEqual(body, { model: "acme/split", prompt: "a cat", output_format: "png" });
});

test("what every provider takes: enums meet, ranges narrow, a missing one drops", () => {
  assert.deepEqual(
    commonParameters([
      {
        response_format: { type: "enum", values: ["mp3", "pcm", "wav"] },
        speed: { type: "range", min: 0.25, max: 4 },
        instructions: { type: "boolean" },
        voice: { type: "enum", values: ["a", "b"] },
      },
      {
        response_format: { type: "enum", values: ["pcm", "mp3"] },
        speed: { type: "range", min: 0.5, max: 2 },
        voice: { type: "enum", values: ["b", "c"] },
      },
    ]),
    {
      response_format: { type: "enum", values: ["mp3", "pcm"] },
      speed: { type: "range", min: 0.5, max: 2 },
      voice: { type: "enum", values: ["b"] },
    },
  );
  assert.deepEqual(commonParameters([]), {});
});

test("a video from its first frame, downloaded from its unsigned URL with the key", async () => {
  const unsigned = `${API}/videos/vid-1/content?index=0`;
  const access = fakeOpenRouter({
    [`POST ${API}/videos`]: [submitted("vid-1", "videos")],
    [`GET ${API}/videos/vid-1`]: [
      () => json(200, { id: "vid-1", status: "in_progress", progress: 40 }),
      () =>
        json(200, {
          id: "vid-1",
          status: "completed",
          generation_id: "gen-1",
          unsigned_urls: [unsigned],
          urls: [SIGNED],
          usage: { cost: 0.5, is_byok: false },
        }),
    ],
    [`GET ${unsigned}`]: [() => new Response(SAMPLES.mp4)],
  });
  const director = await backend(access, "video", "acme/director");
  const [video] = director.tools;
  assert.deepEqual(video?.properties.duration, {
    type: "integer",
    enum: [4, 8],
    description: "Its length, in seconds. 4 by default.",
  });
  assert.deepEqual(
    video?.properties.resolution?.type === "string" && video.properties.resolution.enum,
    ["480p", "720p"],
  );
  const { generators, files, log } = tools([director]);
  const answer = await generators.call("generate_video", {
    path: "art/clip.mp4",
    prompt: "the cat walks",
    image: "art/photo.png",
  });
  const text = answer.content[0]?.text ?? "";
  assert.equal(answer.isError, undefined, text);
  assert.ok(readFileSync(join(files.root, "art/clip.mp4")).equals(SAMPLES.mp4));
  const body = access.seen.find(({ method }) => method === "POST")?.body;
  assert.equal(body?.duration, 4, "the shortest by default");
  assert.equal(body?.resolution, "720p");
  assert.deepEqual(body?.frame_images, [
    {
      type: "image_url",
      image_url: { url: `data:image/png;base64,${SAMPLES.png.toString("base64")}` },
      frame_type: "first_frame",
    },
  ]);
  assert.equal(access.seen.find(({ url }) => url === unsigned)?.authorization, `Bearer ${KEY}`);
  assert.ok(!access.seen.some(({ url }) => url === SIGNED), "the signed link is never used");
  for (const line of [text, ...log]) assert.doesNotMatch(line, /SIGNED-SECRET|content\?index/);
});

test("speech asks for MP3 where the model takes it, and never raw PCM", async () => {
  const access = fakeOpenRouter({
    [`POST ${API}/audio/speech/jobs`]: [submitted("tts-1", "audio/speech/jobs")],
    [`GET ${API}/audio/speech/jobs/tts-1`]: [
      () => json(200, { id: "tts-1", status: "completed", url: SIGNED, media_type: "audio/mpeg" }),
    ],
    [`GET ${SIGNED}`]: [() => new Response(SAMPLES.mp3)],
  });
  const voice = await backend(access, "speech", "acme/voice");
  assert.deepEqual(voice.tools[0]?.formats, ["mp3"]);
  const { generators, files } = tools([voice]);
  const answer = await generators.call("generate_speech", {
    path: "art/hello.mp3",
    text: "Hello.",
    voice: "nova",
    speed: 1.2,
  });
  assert.equal(answer.isError, undefined, answer.content[0]?.text);
  assert.ok(readFileSync(join(files.root, "art/hello.mp3")).equals(SAMPLES.mp3));
  assert.deepEqual(access.seen.find(({ method }) => method === "POST")?.body, {
    model: "acme/voice",
    input: "Hello.",
    voice: "nova",
    speed: 1.2,
    response_format: "mp3",
  });
  assert.equal(access.seen.find(({ url }) => url === SIGNED)?.authorization, null);
});

test("models the tools cannot serve get no tool", async () => {
  const warnings: string[] = [];
  const log = { ...quiet, warning: (line: string) => warnings.push(line) };
  const access = fakeOpenRouter({});
  for (const [kind, model] of [
    ["image", "acme/vector"],
    ["image", "acme/unlisted"],
    ["video", "acme/long"],
    ["speech", "acme/raw"],
    ["speech", "acme/mixed"],
    ["music", "google/lyria"],
    ["3d", "acme/mesh"],
  ] as const) {
    assert.equal(await openRouterBackend(access, kind, model, log), undefined, model);
  }
  assert.deepEqual(
    warnings.map((line) => line.replace(/^`[^`]+` serves no \w+ tool: /, "")),
    [
      "it returns only svg Codeman does not write.",
      "OpenRouter's image catalog does not list it.",
      "it makes no video within 20 seconds and 1080p.",
      "it returns neither MP3 nor WAV.",
      "it returns neither MP3 nor WAV.",
      "OpenRouter has no music generator Codeman uses: `google/lyria` serves no tool.",
      "OpenRouter has no 3d generator Codeman uses: `acme/mesh` serves no tool.",
    ],
  );
  assert.ok(access.seen.every(({ authorization }) => authorization === null));
  assert.ok(await openRouterBackend(access, "video", "acme/director-20261201", log));
});

/** Runs one image generation against `routes`, and returns its error. */
async function failure(routes: Record<string, Handler[]>, waitMs = 60_000) {
  const access = fakeOpenRouter(routes);
  const painter = await backend(access, "image", "acme/painter");
  const error = await painter
    .generate({
      tool: "generate_image",
      params: { prompt: "x" },
      images: {},
      format: "webp",
      waitMs,
      signal: new AbortController().signal,
    })
    .then(
      () => undefined,
      (caught: unknown) => caught,
    );
  assert.ok(error instanceof GenerationError, String(error));
  return { error, seen: access.seen };
}

test("a failed and an expired job end the call with OpenRouter's reason", async () => {
  const failed = await failure({
    [`POST ${API}/images/jobs`]: [submitted("img-3", "images/jobs")],
    [`GET ${API}/images/jobs/img-3`]: [
      () => json(200, { id: "img-3", status: "failed", error: "Content moderation: refused." }),
    ],
  });
  assert.equal(failed.error.message, "The job failed on OpenRouter: Content moderation: refused.");
  const expired = await failure({
    [`POST ${API}/images/jobs`]: [submitted("img-4", "images/jobs")],
    [`GET ${API}/images/jobs/img-4`]: [() => json(200, { id: "img-4", status: "expired" })],
  });
  assert.equal(expired.error.message, "The job expired on OpenRouter.");
});

test("a 5xx or no answer at submit is never resubmitted", async () => {
  for (const answer of [
    () => json(502, { error: { code: 502, message: "Provider down" } }),
    () => json(524, {}),
    () => Promise.reject(new TypeError("fetch failed")),
  ]) {
    const { error, seen } = await failure({ [`POST ${API}/images/jobs`]: [answer, answer] });
    assert.match(
      error.message,
      /may have started, and may be billed, so Codeman does not submit it again/,
    );
    assert.equal(seen.filter(({ method }) => method === "POST").length, 1);
  }
});

test("a spent key, by 402 or 403, ends the call with the budget spent", async () => {
  for (const status of [402, 403]) {
    const { error } = await failure({
      [`POST ${API}/images/jobs`]: [
        () =>
          json(status, {
            error: {
              code: status,
              message: "Key limit exceeded",
              metadata: { limit_source: "openrouter_key_limit", scope: "key_limit" },
            },
          }),
      ],
    });
    assert.equal(error.message, BUDGET_SPENT);
    assert.equal(error.budget, true);
  }
  const { error } = await failure({
    [`POST ${API}/images/jobs`]: [
      () =>
        json(
          402,
          {
            error: {
              code: 402,
              message: "In-flight budget exhausted",
              metadata: { limit_source: "openrouter_in_flight_budget" },
            },
          },
          { "Retry-After": "5" },
        ),
    ],
  });
  assert.equal(error.budget, false);
  assert.equal(error.message, "OpenRouter refused the job with 402: In-flight budget exhausted");
});

test("a URL off OpenRouter's origin never gets the key", async () => {
  const polling = await failure({
    [`POST ${API}/images/jobs`]: [
      () =>
        json(202, { id: "img-5", polling_url: "https://poll.example/img-5", status: "pending" }),
    ],
  });
  assert.match(polling.error.message, /polling URL is not on its origin/);
  assert.ok(!polling.seen.some(({ url }) => url.startsWith("https://poll.example")));

  const elsewhere = "https://cdn.example/vid-2.mp4";
  const access = fakeOpenRouter({
    [`POST ${API}/videos`]: [submitted("vid-2", "videos")],
    [`GET ${API}/videos/vid-2`]: [
      () => json(200, { id: "vid-2", status: "completed", unsigned_urls: [elsewhere] }),
    ],
  });
  const director = await backend(access, "video", "acme/director");
  await assert.rejects(
    director.generate({
      tool: "generate_video",
      params: { prompt: "x" },
      images: {},
      format: "mp4",
      waitMs: 60_000,
      signal: new AbortController().signal,
    }),
    /download URL is not on its origin, so Codeman sent no key there/,
  );
  assert.ok(!access.seen.some(({ url }) => url === elsewhere));

  // A redirect off the origin is followed without the key.
  const content = `${API}/videos/vid-3/content`;
  const redirected = fakeOpenRouter({
    [`POST ${API}/videos`]: [submitted("vid-3", "videos")],
    [`GET ${API}/videos/vid-3`]: [() => json(200, { id: "vid-3", status: "completed" })],
    [`GET ${content}`]: [
      () => new Response(null, { status: 302, headers: { Location: elsewhere } }),
    ],
    [`GET ${elsewhere}`]: [() => new Response(SAMPLES.mp4)],
  });
  const result = await (await backend(redirected, "video", "acme/director")).generate({
    tool: "generate_video",
    params: { prompt: "x" },
    images: {},
    format: "mp4",
    waitMs: 60_000,
    signal: new AbortController().signal,
  });
  assert.ok(result.bytes.equals(SAMPLES.mp4));
  assert.equal(redirected.seen.find(({ url }) => url === content)?.authorization, `Bearer ${KEY}`);
  assert.equal(redirected.seen.find(({ url }) => url === elsewhere)?.authorization, null);
});

test("polls every 10 to 30 seconds, backs off on 429, and stops at its cap", async () => {
  const waits: number[] = [];
  let now = 0;
  const access = fakeOpenRouter({
    [`POST ${API}/images/jobs`]: [submitted("img-6", "images/jobs")],
    [`GET ${API}/images/jobs/img-6`]: Array.from(
      { length: 40 },
      (_, index) => () =>
        index === 2 ? json(429, {}) : json(200, { id: "img-6", status: "in_progress" }),
    ),
  });
  access.wait = async (ms) => {
    waits.push(ms);
    now += ms;
  };
  access.now = () => now;
  const painter = await backend(access, "image", "acme/painter");
  await assert.rejects(
    painter.generate({
      tool: "generate_image",
      params: { prompt: "x" },
      images: {},
      format: "webp",
      waitMs: 3 * 60_000,
      signal: new AbortController().signal,
    }),
    /did not finish within 3 minutes. OpenRouter may still finish it, and bill it/,
  );
  assert.deepEqual(waits.slice(0, 6), [10_000, 15_000, 22_500, 30_000, 30_000, 30_000]);
  assert.ok(waits.every((ms) => ms <= 30_000));
  assert.equal(access.seen.filter(({ method }) => method === "POST").length, 1);
});
