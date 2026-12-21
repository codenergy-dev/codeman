import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { redirects } from "../../../src/e2e.ts";
import { quiet } from "../../../src/testing/fake-tools.ts";
import { BUDGET_SPENT, GenerationError } from "../../../src/tools/generators.ts";
import { sniff } from "../../../src/tools/media.ts";
import { type OpenRouterAccess, openRouterBackend } from "../../../src/tools/openrouter.ts";
import { E2E_MODELS } from "./generators.ts";
import { OpenRouterFake } from "./openrouter.ts";

// biome-ignore lint/suspicious/noExplicitAny: the bodies are the fake's, checked field by field.
type Json = any;

const MANAGEMENT = "sk-or-v1-management-e2e";
let now = Date.parse("2026-12-09T12:00:00Z");
const fake = new OpenRouterFake({ managementKey: MANAGEMENT }, { now: () => now });
let origin = "";
before(async () => {
  origin = await fake.server.listen();
});
after(() => fake.server.close());
beforeEach(() => {
  fake.server.reset();
  now = Date.parse("2026-12-09T12:00:00Z");
});

/** A path of OpenRouter's, or one of its absolute URLs, on the fake. */
async function call(
  path: string,
  options: { method?: string; token?: string; body?: unknown; control?: boolean } = {},
): Promise<{ status: number; body: Json; bytes: Buffer; type: string | null }> {
  const url = path.startsWith("https://openrouter.ai")
    ? `${origin}${path.slice("https://openrouter.ai".length)}`
    : `${origin}${path}`;
  const response = await fetch(url, {
    method: options.method ?? "GET",
    headers: {
      "content-type": "application/json",
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
    },
    body: options.body === undefined ? null : JSON.stringify(options.body),
  });
  const bytes = Buffer.from(await response.arrayBuffer());
  const type = response.headers.get("content-type");
  let body: Json;
  try {
    body = JSON.parse(bytes.toString("utf8"));
  } catch {
    body = undefined;
  }
  return { status: response.status, body, bytes, type };
}

async function key(limit: number | null = 1): Promise<{ key: string; hash: string }> {
  const created = await call("/api/v1/keys", {
    method: "POST",
    token: MANAGEMENT,
    body: { name: "codeman/acme/app/1/7", limit },
  });
  assert.equal(created.status, 201);
  return { key: created.body.key, hash: created.body.data.hash };
}

function usage(hash: string): number {
  return fake.keys().find((one) => one.hash === hash)?.spend ?? Number.NaN;
}

/** The tool's own client, on the fake through the e2e build's redirect of OpenRouter's origin. */
function access(taskKey: string): OpenRouterAccess {
  return {
    key: taskKey,
    fetch: redirects({ CODEMAN_E2E_ENDPOINTS: JSON.stringify({ openRouter: origin }) }).fetch,
    wait: async () => {},
  };
}

function generation(
  tool: "generate_image" | "edit_image" | "generate_video" | "generate_speech",
  params: Record<string, unknown>,
  format: "webp" | "png" | "mp4" | "mp3",
  images: Record<string, Buffer> = {},
) {
  return { tool, params, images, format, waitMs: 60_000, signal: new AbortController().signal };
}

test("the catalogs are public and the tool builds each kind's tools from them", async () => {
  const run = access("unused");
  const image = await openRouterBackend(run, "image", E2E_MODELS.image, quiet);
  assert.deepEqual(
    image?.tools.map((tool) => tool.name),
    ["generate_image", "edit_image"],
  );
  const video = await openRouterBackend(run, "video", E2E_MODELS.video, quiet);
  assert.deepEqual(video?.tools[0]?.images, ["image"]);
  const speech = await openRouterBackend(run, "speech", E2E_MODELS.speech, quiet);
  assert.deepEqual(speech?.tools[0]?.formats, ["mp3"]);
  for (const path of ["/api/v1/images/models", "/api/v1/videos/models"]) {
    assert.equal((await call(path)).status, 200);
  }
  const endpoints = await call(`/api/v1/images/models/${E2E_MODELS.image}/endpoints`);
  assert.equal(endpoints.status, 200);
  assert.deepEqual(endpoints.body.endpoints[0].supported_parameters.output_format.values, [
    "png",
    "jpeg",
    "webp",
  ]);
  assert.equal((await call("/api/v1/images/models/e2e/unknown/endpoints")).status, 404);
});

test("a model's record gives its kind's endpoint, and any other model is a language model", async () => {
  const record = async (id: string) => (await call(`/api/v1/model/${id}`)).body.data;
  assert.deepEqual((await record(E2E_MODELS.image)).endpoints, ["/api/v1/images"]);
  assert.deepEqual((await record(E2E_MODELS.video)).architecture.output_modalities, ["video"]);
  assert.deepEqual((await record(E2E_MODELS.speech)).endpoints, ["/api/v1/audio/speech"]);
  assert.deepEqual((await record("deepseek/deepseek-v4.1-flash")).endpoints, [
    "/api/v1/chat/completions",
  ]);
});

test("an image is generated and edited through the tool, each job billed to its key", async () => {
  const { key: taskKey, hash } = await key();
  const image = await openRouterBackend(access(taskKey), "image", E2E_MODELS.image, quiet);
  assert.ok(image);
  const made = await image.generate(generation("generate_image", { prompt: "A lake" }, "webp"));
  assert.equal(sniff(made.bytes), "webp");
  assert.deepEqual(made.metadata, { cost_usd: 0.04 });
  const edited = await image.generate(
    generation("edit_image", { prompt: "Add a boat" }, "webp", { source: made.bytes }),
  );
  assert.equal(sniff(edited.bytes), "webp");
  assert.equal(usage(hash), 0.08);
  const jobs = fake.jobs();
  assert.deepEqual(
    jobs.map((job) => [job.kind, job.status, job.billed, job.keyHash === hash]),
    [
      ["image", "completed", true, true],
      ["image", "completed", true, true],
    ],
  );
  // The edit's source went as a data URL.
  const submitted = fake.server.requests.filter(
    (one) => one.method === "POST" && one.path === "/api/v1/images/jobs",
  );
  assert.match(submitted[1]?.body ?? "", /"input_references":\[\{"type":"image_url"/);
});

test("a video from an image and speech, through the tool; the video downloads with the key", async () => {
  const { key: taskKey, hash } = await key();
  const run = access(taskKey);
  const video = await openRouterBackend(run, "video", E2E_MODELS.video, quiet);
  assert.ok(video);
  const clip = await video.generate(
    generation("generate_video", { prompt: "The lake at dawn" }, "mp4", {
      image: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
        "base64",
      ),
    }),
  );
  assert.equal(sniff(clip.bytes), "mp4");
  const speech = await openRouterBackend(run, "speech", E2E_MODELS.speech, quiet);
  assert.ok(speech);
  const spoken = await speech.generate(
    generation("generate_speech", { text: "Hello", voice: "nova" }, "mp3"),
  );
  assert.equal(sniff(spoken.bytes), "mp3");
  assert.equal(Math.round(usage(hash) * 100) / 100, 0.41);
  const content = fake.server.requests.find((one) => one.path.endsWith("/content"));
  assert.equal(content?.headers.authorization, `Bearer ${taskKey}`);
  assert.equal(content?.status, 200);
});

test("a video's content needs the key and answers 404 before it completes", async () => {
  const { key: taskKey } = await key();
  const submitted = await call("/api/v1/videos", {
    method: "POST",
    token: taskKey,
    body: { model: E2E_MODELS.video, prompt: "Waves", duration: 4, resolution: "720p" },
  });
  assert.equal(submitted.status, 202);
  assert.match(submitted.body.polling_url, /^https:\/\/openrouter\.ai\/api\/v1\/videos\//);
  const content = `/api/v1/videos/${submitted.body.id}/content`;
  assert.equal((await call(content, { token: taskKey })).status, 404);
  assert.equal(
    (await call(submitted.body.polling_url, { token: taskKey })).body.status,
    "in_progress",
  );
  const done = await call(submitted.body.polling_url, { token: taskKey });
  assert.equal(done.body.status, "completed");
  assert.deepEqual(done.body.usage, { cost: 0.4, is_byok: false });
  assert.equal((await call(content)).status, 401);
  const other = await key();
  assert.equal((await call(content, { token: other.key })).status, 404);
  const bytes = await call(content, { token: taskKey });
  assert.equal(bytes.type, "video/mp4");
  // The signed link opens without a key.
  const signed = await call(done.body.urls[0]);
  assert.equal(sniff(signed.bytes), "mp4");
});

test("a failed job is not billed, and the tool tells the agent why", async () => {
  const { key: taskKey, hash } = await key();
  const plan = await call("/_fake/openrouter/jobs/image", {
    method: "PUT",
    body: { outcome: "failed", polls: 1, cost: 0.04, error: "Flagged by moderation." },
  });
  assert.equal(plan.status, 204);
  const image = await openRouterBackend(access(taskKey), "image", E2E_MODELS.image, quiet);
  await assert.rejects(
    image?.generate(generation("generate_image", { prompt: "A lake" }, "webp")) as Promise<unknown>,
    (error: unknown) =>
      error instanceof GenerationError &&
      error.message === "The job failed on OpenRouter: Flagged by moderation.",
  );
  assert.equal(usage(hash), 0);
  assert.deepEqual(
    fake.jobs().map((job) => [job.status, job.polls, job.billed]),
    [["failed", 2, false]],
  );
});

test("a video's hold that reaches the key's limit spends it while the video runs", async () => {
  const { key: taskKey, hash } = await key(0.5);
  await call("/_fake/openrouter/jobs/video", {
    method: "PUT",
    body: { outcome: "completed", polls: 2, cost: "remaining" },
  });
  const submitted = await call("/api/v1/videos", {
    method: "POST",
    token: taskKey,
    body: { model: E2E_MODELS.video, prompt: "Waves" },
  });
  assert.equal(submitted.status, 202);
  assert.deepEqual(
    fake.jobs().map((job) => [job.hold, job.cost]),
    [[0.5, 0.5]],
  );
  // While it runs, the hold spends the key: a job, and the agent's chat, are refused.
  const image = await call("/api/v1/images/jobs", {
    method: "POST",
    token: taskKey,
    body: { model: E2E_MODELS.image, prompt: "A lake" },
  });
  assert.equal(image.status, 403);
  assert.equal(image.body.error.metadata.limit_source, "openrouter_key_limit");
  const chat = await call("/api/v1/chat/completions", {
    method: "POST",
    token: taskKey,
    body: { model: "deepseek/deepseek-v4.1-flash", messages: [{ role: "user", content: "Hi" }] },
  });
  assert.equal(chat.status, 402);
  assert.equal(usage(hash), 0);
  // The video completes, billed what it held; the key stays spent.
  for (let poll = 0; poll < 3; poll++) await call(submitted.body.polling_url, { token: taskKey });
  assert.equal(fake.jobs()[0]?.status, "completed");
  assert.equal(usage(hash), 0.5);
  const speech = await openRouterBackend(access(taskKey), "speech", E2E_MODELS.speech, quiet);
  await assert.rejects(
    speech?.generate(generation("generate_speech", { text: "Hi" }, "mp3")) as Promise<unknown>,
    (error: unknown) => error instanceof GenerationError && error.message === BUDGET_SPENT,
  );
});

test("a video whose hold the key's limit cannot cover answers 402 before any job", async () => {
  const { key: taskKey } = await key(0.3);
  const submitted = await call("/api/v1/videos", {
    method: "POST",
    token: taskKey,
    body: { model: E2E_MODELS.video, prompt: "Waves" },
  });
  assert.equal(submitted.status, 402);
  assert.equal(submitted.body.error.metadata.limit_source, "openrouter_key_limit");
  assert.deepEqual(fake.jobs(), []);
});

test("jobs refuse a value the model does not take, an unknown model and a missing key", async () => {
  const { key: taskKey } = await key();
  const submit = (path: string, body: unknown, token = taskKey) =>
    call(path, { method: "POST", token, body });
  assert.equal(
    (await submit("/api/v1/videos", { model: E2E_MODELS.video, prompt: "x", duration: 30 })).status,
    400,
  );
  assert.equal(
    (await submit("/api/v1/images/jobs", { model: E2E_MODELS.video, prompt: "x" })).status,
    400,
  );
  assert.equal(
    (
      await submit("/api/v1/audio/speech/jobs", {
        model: E2E_MODELS.speech,
        input: "x",
        voice: "x",
      })
    ).status,
    400,
  );
  assert.equal(
    (await submit("/api/v1/images/jobs", { model: E2E_MODELS.image, prompt: "x" }, "")).status,
    401,
  );
});

test("the control API sets each kind's plan, refuses a bad one, and a reset restores the default", async () => {
  const bad = await call("/_fake/openrouter/jobs/video", {
    method: "PUT",
    body: { outcome: "done", polls: 0, cost: 1 },
  });
  assert.equal(bad.status, 400);
  assert.equal(
    (await call("/_fake/openrouter/jobs/music", { method: "PUT", body: {} })).status,
    404,
  );
  await call("/_fake/openrouter/jobs/speech", {
    method: "PUT",
    body: { outcome: "expired", polls: 0, cost: 0 },
  });
  const { key: taskKey } = await key();
  const submit = () =>
    call("/api/v1/audio/speech/jobs", {
      method: "POST",
      token: taskKey,
      body: { model: E2E_MODELS.speech, input: "Hi", response_format: "mp3" },
    });
  const first = await submit();
  assert.equal((await call(first.body.polling_url, { token: taskKey })).body.status, "expired");
  fake.server.reset();
  const again = await key();
  const second = await call("/api/v1/audio/speech/jobs", {
    method: "POST",
    token: again.key,
    body: { model: E2E_MODELS.speech, input: "Hi", response_format: "mp3" },
  });
  const done = await call(second.body.polling_url, { token: again.key });
  assert.equal(done.body.status, "completed");
  assert.equal(done.body.media_type, "audio/mpeg");
  const listed = (await call("/_fake/openrouter/jobs")).body;
  assert.equal(listed.length, 1);
  assert.equal(listed[0].keyHash, again.hash);
});
