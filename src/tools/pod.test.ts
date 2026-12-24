import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { startFamily } from "../gateway/family.ts";
import { Gateway, sha256 } from "../gateway/gateway.ts";
import { Supervisor } from "../gateway/supervisor.ts";
import { fakeEngine } from "../testing/fake-gpu.ts";
import { quiet, SAMPLES, tempFiles } from "../testing/fake-tools.ts";
import { BUDGET_SPENT, type Generation, GenerationError, Generators } from "./generators.ts";
import { gatewayOf, type PodAccess, podBackend } from "./pod.ts";

const TOKEN = "run-token-0123456789";
const GATEWAY = "https://pod-8000.proxy.example";

interface Seen {
  method: string;
  url: string;
  authorization: string | null;
  body?: Record<string, unknown>;
}

/** A fake gateway's generator routes: `answers` gives each request's response, in order. */
function fakeGateway(answers: ((seen: Seen) => Response)[]): { access: PodAccess; seen: Seen[] } {
  const seen: Seen[] = [];
  const access: PodAccess = {
    gateway: GATEWAY,
    token: TOKEN,
    wait: async () => {},
    fetch: async (input, init) => {
      const headers = new Headers(init?.headers);
      const one: Seen = {
        method: init?.method ?? "GET",
        url: String(input),
        authorization: headers.get("authorization"),
        ...(typeof init?.body === "string"
          ? { body: JSON.parse(init.body) as Record<string, unknown> }
          : {}),
      };
      seen.push(one);
      const answer = answers.shift();
      return answer ? answer(one) : json(200, {});
    },
  };
  return { access, seen };
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const ID = "0123456789abcdef0123456789abcdef";

function generation(overrides: Partial<Generation> = {}): Generation {
  return {
    tool: "generate_image",
    params: { prompt: "a cat" },
    images: {},
    format: "webp",
    waitMs: 60_000,
    signal: new AbortController().signal,
    ...overrides,
  };
}

const succeeded = (bytes: Buffer) =>
  json(200, {
    id: ID,
    state: "succeeded",
    output: {
      media_type: "image/webp",
      bytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      width: 64,
      height: 64,
      seed: 3,
    },
  });

test("a job is submitted, polled, downloaded and deleted, under the run's token", async () => {
  const { access, seen } = fakeGateway([
    () => json(202, { id: ID, state: "queued" }),
    () => json(200, { id: ID, state: "running" }),
    () => succeeded(SAMPLES.webp),
    () => new Response(SAMPLES.webp, { status: 200 }),
    () => json(200, { deleted: ID }),
  ]);
  const result = await podBackend(access, "image", "org/painter").generate(generation());
  assert.deepEqual(result.bytes, SAMPLES.webp);
  assert.deepEqual(result.metadata, { width: 64, height: 64, seed: 3 });
  assert.deepEqual(
    seen.map(({ method, url }) => `${method} ${url.replace(GATEWAY, "")}`),
    [
      "POST /generators/jobs",
      `GET /generators/jobs/${ID}`,
      `GET /generators/jobs/${ID}`,
      `GET /generators/jobs/${ID}/output`,
      `DELETE /generators/jobs/${ID}`,
    ],
  );
  assert.ok(seen.every(({ authorization }) => authorization === `Bearer ${TOKEN}`));
  assert.deepEqual(seen[0]?.body, { model: "org/painter", task: "image", prompt: "a cat" });
});

test("an edit's source and a video's first frame go as `image`, audio's format as asked", async () => {
  for (const [kind, tool, images, format, expected] of [
    ["image", "edit_image", { source: SAMPLES.png }, "webp", { task: "edit", image: "png" }],
    ["video", "generate_video", { image: SAMPLES.png }, "mp4", { task: "video", image: "png" }],
    ["speech", "generate_speech", {}, "opus", { task: "speech", format: "opus" }],
    ["music", "generate_music", {}, "mp3", { task: "music", format: "mp3" }],
    ["3d", "generate_3d", { image: SAMPLES.png }, "glb", { task: "3d", image: "png" }],
  ] as const) {
    const { access, seen } = fakeGateway([() => json(400, { error: { message: "stop here" } })]);
    await assert.rejects(
      podBackend(access, kind, "org/model").generate(
        generation({ tool, images: { ...images }, format, params: {} }),
      ),
      /The pod refused the job: stop here/,
    );
    const body = seen[0]?.body ?? {};
    assert.equal(body.task, expected.task);
    if ("image" in expected) assert.equal(body.image, SAMPLES.png.toString("base64"));
    if ("format" in expected) assert.equal(body.format, expected.format);
    assert.equal(body.source, undefined);
  }
});

test("each kind's tools carry the generator server's caps", () => {
  const { access } = fakeGateway([]);
  const names = (["image", "video", "speech", "music", "3d"] as const).flatMap((kind) =>
    podBackend(access, kind, "m").tools.map((tool) => tool.name),
  );
  assert.deepEqual(names, [
    "generate_image",
    "edit_image",
    "generate_video",
    "generate_speech",
    "generate_music",
    "generate_3d",
  ]);
  const [image] = podBackend(access, "image", "m").tools;
  assert.deepEqual(image?.properties.width, {
    type: "integer",
    minimum: 64,
    maximum: 2048,
    multipleOf: 16,
    description: "In pixels, a multiple of 16. 1024 by default.",
  });
  const [video] = podBackend(access, "video", "m").tools;
  assert.equal(
    video?.properties.frames?.type === "integer" && video.properties.frames.maximum,
    121,
  );
});

test("a spent run, generators still preparing or on a host too old, and a full queue end the call", async () => {
  const cases: [Response, RegExp | string, boolean][] = [
    [json(402, { error: { message: "spent", code: "budget_exceeded" } }), BUDGET_SPENT, true],
    [
      json(503, {
        error: { message: "Codeman gateway: downloading", code: "generators_preparing" },
      }),
      /still preparing its generators: Codeman gateway: downloading Do other work/,
      false,
    ],
    [
      json(503, {
        error: {
          message:
            "Codeman gateway: The generators failed: The host's driver supports CUDA 12.8, older than the 13.0 that the generators' torch needs.",
          code: "host_cuda",
        },
      }),
      /^The pod's host cannot run the generators: .*CUDA 12\.8, older than the 13\.0 .* go on without this tool; another run may get a host that fits\.$/,
      false,
    ],
    [
      json(503, {
        error: {
          message:
            "Codeman gateway: The diffusers generators failed: its server stopped 3 times in 30 minutes, the last: The host ran out of memory (its limit: 31.5 GiB) while m loaded or ran.",
          code: "host_memory",
        },
      }),
      /^The pod's host has too little memory for this generator: .* No job of it on this pod can succeed: go on without this tool; another run may get a host with more memory\.$/,
      false,
    ],
    [
      json(503, {
        error: {
          message:
            "Codeman gateway: The diffusers generators failed: its server stopped 3 times in 30 minutes, the last: The host ran out of memory at its limit of 46.6 GiB, above the 37 GB Codeman asked for, while m loaded or ran.",
          code: "memory_estimate",
        },
      }),
      /^The pod's host ran out of the memory Codeman asked for this generator: .* No job of it on this pod can succeed: go on without this tool\.$/,
      false,
    ],
    [json(429, { error: { message: "4 jobs" } }), /too many jobs: 4 jobs/, false],
    [json(401, { error: { message: "Invalid token." } }), /the run ended/, false],
    [json(500, {}), /answered 500/, false],
  ];
  for (const [response, expected, budget] of cases) {
    const { access, seen } = fakeGateway([() => response]);
    const error = await podBackend(access, "image", "m")
      .generate(generation())
      .catch((caught: unknown) => caught);
    assert.ok(error instanceof GenerationError);
    if (typeof expected === "string") assert.equal(error.message, expected);
    else assert.match(error.message, expected);
    assert.equal(error.budget, budget);
    assert.equal(seen.length, 1, "nothing is resubmitted");
  }
});

test("a failed job, one past its wait, and a mismatched output fail, and the job is deleted", async () => {
  const failed = fakeGateway([
    () => json(202, { id: ID, state: "queued" }),
    () =>
      json(200, { id: ID, state: "failed", error: "RuntimeError: out of memory at https://x/y" }),
  ]);
  await assert.rejects(podBackend(failed.access, "image", "m").generate(generation()), {
    message: "The job failed on the pod: RuntimeError: out of memory at [a URL]",
  });
  assert.equal(failed.seen.at(-1)?.method, "DELETE");

  // The host's memory, not the job (decision 23 of the plan for generators): marked for the
  // check, and the agent is told not to insist.
  const host = fakeGateway([
    () => json(202, { id: ID, state: "queued" }),
    () =>
      json(200, {
        id: ID,
        state: "failed",
        error:
          "The host ran out of memory (its limit: 31.5 GiB) while m loaded or ran: a fault of this host, so another attempt may land on a host with more memory.",
        error_code: "host-memory",
      }),
  ]);
  const killed = await podBackend(host.access, "image", "m")
    .generate(generation())
    .catch((caught: unknown) => caught);
  assert.ok(killed instanceof GenerationError);
  assert.equal(killed.code, "host-memory");
  assert.match(
    killed.message,
    /^The job failed on the pod: its host ran out of memory\. The host ran out of memory \(its limit: 31\.5 GiB\) .* go on without it, or ask for a smaller one; another run may get a host with more memory\.$/,
  );
  assert.equal(host.seen.at(-1)?.method, "DELETE");

  // The host's GPU, which failed its check after the job (decision 34).
  const lost = fakeGateway([
    () => json(202, { id: ID, state: "queued" }),
    () =>
      json(200, {
        id: ID,
        state: "failed",
        error:
          "The host's GPU failed while m loaded or ran (AcceleratorError: CUDA error: unspecified launch failure), and still fails: a fault of this host, so another attempt may land on a working host.",
        error_code: "host-gpu",
      }),
  ]);
  const gone = await podBackend(lost.access, "image", "m")
    .generate(generation())
    .catch((caught: unknown) => caught);
  assert.ok(gone instanceof GenerationError);
  assert.equal(gone.code, "host-gpu");
  assert.match(
    gone.message,
    /^The job failed on the pod: its host's GPU stopped working\. The host's GPU failed while m .* go on without this tool; another run may get a working host\.$/,
  );
  assert.equal(lost.seen.at(-1)?.method, "DELETE");

  // The host gave what Codeman asked: Codeman's estimate, with no hope of another host (step 41).
  const estimate = fakeGateway([
    () => json(202, { id: ID, state: "queued" }),
    () =>
      json(200, {
        id: ID,
        state: "failed",
        error:
          "The host ran out of memory at its limit of 46.6 GiB, above the 37 GB Codeman asked for, while m loaded or ran: Codeman's estimate of the host memory it needs falls short, not a fault of this host, so another attempt would likely fail again.",
        error_code: "memory-estimate",
      }),
  ]);
  const short = await podBackend(estimate.access, "image", "m")
    .generate(generation())
    .catch((caught: unknown) => caught);
  assert.ok(short instanceof GenerationError);
  assert.equal(short.code, "memory-estimate");
  assert.match(
    short.message,
    /^The job failed on the pod: its host ran out of the memory Codeman asked for it\. The host ran out of memory at its limit of 46\.6 GiB, above the 37 GB .* go on without it, or ask for a smaller one\.$/,
  );
  assert.equal(estimate.seen.at(-1)?.method, "DELETE");

  let now = 0;
  const slow = fakeGateway([
    () => json(202, { id: ID, state: "queued" }),
    ...Array.from({ length: 50 }, () => () => {
      now += 10_000;
      return json(200, { id: ID, state: "running" });
    }),
  ]);
  slow.access.now = () => now;
  await assert.rejects(
    podBackend(slow.access, "image", "m").generate(generation({ waitMs: 60_000 })),
    /did not finish within 1 minutes, so Codeman cancelled it/,
  );
  assert.equal(slow.seen.at(-1)?.method, "DELETE");

  // A job that still waits for its generator's download when time is up: the download goes on.
  let later = 0;
  const preparing = fakeGateway([
    () => json(202, { id: ID, state: "queued", preparing: true }),
    ...Array.from({ length: 50 }, () => () => {
      later += 10_000;
      return json(200, { id: ID, state: "queued", preparing: true });
    }),
  ]);
  preparing.access.now = () => later;
  await assert.rejects(
    podBackend(preparing.access, "image", "m").generate(generation({ waitMs: 60_000 })),
    /The pod is still preparing this generator: .* try again in a few minutes\.$/,
  );
  assert.equal(preparing.seen.at(-1)?.method, "DELETE");
  // One whose preparation found the host's driver too old.
  const cuda = fakeGateway([
    () => json(202, { id: ID, state: "queued", preparing: true }),
    () =>
      json(200, {
        id: ID,
        state: "failed",
        error: "m could not be prepared: the host's driver supports CUDA 12.8.",
        error_code: "host-cuda",
      }),
  ]);
  await assert.rejects(
    podBackend(cuda.access, "image", "m").generate(generation()),
    /The pod's host cannot run the generators\. m could not be prepared: .* go on without this tool/,
  );

  const tampered = fakeGateway([
    () => json(202, { id: ID, state: "queued" }),
    () => succeeded(SAMPLES.webp),
    () => new Response(SAMPLES.png, { status: 200 }),
  ]);
  await assert.rejects(
    podBackend(tampered.access, "image", "m").generate(generation()),
    /does not match the job's size and SHA-256/,
  );
  assert.equal(tampered.seen.at(-1)?.method, "DELETE");
});

test("the gateway's URL drops the API's `/v1`", () => {
  assert.equal(gatewayOf("https://pod-8000.proxy.example/v1"), "https://pod-8000.proxy.example");
  assert.equal(gatewayOf("http://127.0.0.1:9/v1/"), "http://127.0.0.1:9");
});

const FAKE = fileURLToPath(new URL("../testing/fake-generator-server.ts", import.meta.url));
const servers: Server[] = [];
const supervisors: Supervisor[] = [];
after(async () => {
  for (const server of servers) server.close();
  for (const supervisor of supervisors) await supervisor.stop();
});

test("the tool runs a job through a real gateway and its supervisor", async () => {
  const dir = mkdtempSync(join(tmpdir(), "codeman-pod-tool-"));
  const gateway = new Gateway({
    upstream: "http://127.0.0.1:9/v1",
    engine: fakeEngine,
    adminSha256: sha256("admin"),
  });
  gateway.ready = true;
  const supervisor = new Supervisor({
    swaps: false,
    outputs: join(dir, "outputs"),
    queue: gateway.primaryQueue,
    log: () => {},
    pollMs: 20,
  });
  supervisors.push(supervisor);
  gateway.generators = supervisor;
  mkdirSync(join(dir, "s"));
  const socket = join(dir, "s", "diffusers.sock");
  supervisor.ready([{ model: "org/painter", kind: "image", family: "diffusers" }], (family) =>
    startFamily(
      family,
      {
        command: process.execPath,
        args: [FAKE, "--listen", `unix:${socket}`, "--serve", "image:org/painter"],
        env: { PATH: process.env.PATH ?? "" },
        socket,
      },
      { log: () => {}, wait: (ms) => new Promise((done) => setTimeout(done, Math.min(ms, 50))) },
    ),
  );
  supervisor.primary = { unload: async () => {}, load: async () => {} };
  const { server, url } = await gateway.listen();
  servers.push(server);
  gateway.startRun({
    tokenSha256: sha256(TOKEN),
    limit: 10,
    start: Date.now(),
    meter: { kind: "time", pricePerSecond: 0.001 },
  });
  const log: string[] = [];
  const files = tempFiles();
  const access: PodAccess = {
    gateway: gatewayOf(`${url}/v1`),
    token: TOKEN,
    fetch,
    wait: (ms) => new Promise((done) => setTimeout(done, Math.min(ms, 20))),
  };
  const tools = new Generators({
    backends: [podBackend(access, "image", "org/painter")],
    files,
    refused: () => undefined,
    maxFileBytes: 1024 * 1024,
    log: { ...quiet, info: (line) => log.push(line) },
  });
  // The fake server's output is its prompt's bytes: a WebP's header.
  const prompt = SAMPLES.webp.toString("latin1");
  const answer = await tools.call("generate_image", { path: "art/cat.webp", prompt });
  const text = answer.content[0]?.text ?? "";
  assert.equal(answer.isError, undefined, text);
  assert.deepEqual(readFileSync(join(files.root, "art/cat.webp")), Buffer.from(prompt));
  const failed = await tools.call("generate_image", { path: "art/dog.webp", prompt: "fail" });
  assert.match(failed.content[0]?.text ?? "", /The job failed on the pod: RuntimeError/);
  // The run's token reaches neither the agent's answers nor the log.
  assert.ok(![text, failed.content[0]?.text, ...log].some((line) => line?.includes(TOKEN)));
  // Each job was deleted after it ended: the run keeps none.
  const listed = await fetch(`${url}/generators/jobs/${"0".repeat(32)}`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
  });
  assert.equal(listed.status, 404);
  const other = new Generators({
    backends: [podBackend({ ...access, token: "another-token" }, "image", "org/painter")],
    files,
    refused: () => undefined,
    maxFileBytes: 1024,
    log: quiet,
  });
  const refused = await other.call("generate_image", { path: "a.webp", prompt });
  assert.match(refused.content[0]?.text ?? "", /no longer works on the pod/);
});
