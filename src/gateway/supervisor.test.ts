import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { fakeEngine } from "../testing/fake-gpu.ts";
import { type Launch, readJson, socketRequest, startFamily } from "./family.ts";
import { Gateway, sha256 } from "./gateway.ts";
import type { ServedGenerator } from "./generators.ts";
import { NO_PRIMARY } from "./pod.ts";
import {
  type GpuCheck,
  type HostMemoryReaders,
  type Preparer,
  type Primary,
  RUN_PENDING,
  Supervisor,
} from "./supervisor.ts";

const FAKE = fileURLToPath(new URL("../testing/fake-generator-server.ts", import.meta.url));
const SERVED: ServedGenerator[] = [
  { model: "org/painter", kind: "image", family: "diffusers", bytes: 1_000 },
  { model: "org/sculptor", kind: "3d", family: "triposr", bytes: 5_000 },
];

const servers: Server[] = [];
const supervisors: Supervisor[] = [];
after(async () => {
  for (const server of servers) server.close();
  for (const supervisor of supervisors) await supervisor.stop();
});

/** An engine whose completions end when `release` is called, or at once without a hold. */
async function engine(): Promise<{ url: string; hold: () => () => void; started: () => number }> {
  let gate: Promise<void> | undefined;
  let count = 0;
  const server = createServer(async (request, response) => {
    for await (const _ of request) {
      // Read the body.
    }
    count++;
    await gate;
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(
      JSON.stringify({ choices: [], usage: { prompt_tokens: 1, completion_tokens: 1 } }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    hold: () => {
      let release = () => {};
      gate = new Promise<void>((resolve) => {
        release = () => {
          gate = undefined;
          resolve();
        };
      });
      return release;
    },
    started: () => count,
  };
}

interface Setup {
  url: string;
  gateway: Gateway;
  supervisor: Supervisor;
  events: string;
  sockets: string;
  outputs: string;
  log: string[];
  engine: Awaited<ReturnType<typeof engine>>;
  primary: string[];
  clock: { now: number };
}

/** A pod's gateway with a supervisor of fake generator servers, real processes on Unix sockets. */
async function setup(
  options: {
    swaps?: boolean;
    ready?: boolean;
    clock?: boolean;
    gpuMemory?: () => Promise<number | undefined>;
    hostMemory?: HostMemoryReaders;
    hostMemoryUsed?: () => Promise<number | undefined>;
    settleMs?: number;
    /** Whether a family's server fails to start, the `start`th time, from 1. */
    startFails?: (family: string, start: number) => boolean;
    gpuCheck?: GpuCheck;
    /** The primary, instead of one that records its unloads and loads in `primary`. */
    primary?: Primary;
    /** The models served; `SERVED` by default. */
    served?: ServedGenerator[];
    /** What the gateway does once the third stage is done, before the supervisor is ready. */
    beforeReady?: (supervisor: Supervisor) => void;
    /** What prepares the generators per run; without one, all are prepared. */
    preparer?: Preparer;
  } = {},
): Promise<Setup> {
  const served = options.served ?? SERVED;
  const dir = mkdtempSync(join(tmpdir(), "codeman-sup-"));
  const events = join(dir, "events");
  writeFileSync(events, "");
  const log: string[] = [];
  const clock = { now: Date.now() };
  const now = options.clock ? () => clock.now : Date.now;
  const upstream = await engine();
  const gateway = new Gateway({
    upstream: upstream.url,
    engine: fakeEngine,
    adminSha256: sha256("admin"),
    now,
  });
  gateway.ready = true;
  gateway.parallel = 1;
  const supervisor = new Supervisor({
    swaps: options.swaps ?? false,
    outputs: join(dir, "outputs"),
    queue: gateway.primaryQueue,
    log: (line) => log.push(line),
    now,
    pollMs: 20,
    ...(options.gpuMemory ? { gpuMemory: options.gpuMemory } : {}),
    ...(options.hostMemory ? { hostMemory: options.hostMemory } : {}),
    ...(options.hostMemoryUsed ? { hostMemoryUsed: options.hostMemoryUsed } : {}),
    ...(options.settleMs === undefined ? {} : { settleMs: options.settleMs }),
  });
  supervisors.push(supervisor);
  gateway.generators = supervisor;
  const sockets = join(dir, "s");
  const { mkdirSync } = await import("node:fs");
  mkdirSync(sockets);
  const primary: string[] = [];
  if (options.ready ?? true) {
    options.beforeReady?.(supervisor);
    const starts = new Map<string, number>();
    const launch: Launch = (family) => {
      const start = (starts.get(family) ?? 0) + 1;
      starts.set(family, start);
      if (options.startFails?.(family, start)) return Promise.reject(new Error("no such file"));
      return startFamily(
        family,
        {
          command: process.execPath,
          args: [
            FAKE,
            "--listen",
            `unix:${join(sockets, `${family}.sock`)}`,
            ...served
              .filter((one) => one.family === family)
              .flatMap((one) => ["--serve", `${one.kind}:${one.model}`]),
            "--events",
            events,
          ],
          env: { PATH: process.env.PATH ?? "" },
          socket: join(sockets, `${family}.sock`),
        },
        {
          log: (line) => log.push(line),
          wait: (ms) => new Promise((done) => setTimeout(done, Math.min(ms, 50))),
        },
      );
    };
    supervisor.ready(served, launch, options.gpuCheck, options.preparer);
    const fake: Primary = {
      unload: async () => {
        primary.push("unload");
      },
      load: async () => {
        primary.push("load");
      },
    };
    supervisor.primary = options.primary ?? fake;
  }
  const { server, url } = await gateway.listen();
  servers.push(server);
  return {
    url,
    gateway,
    supervisor,
    events,
    sockets,
    outputs: join(dir, "outputs"),
    log,
    engine: upstream,
    primary,
    clock,
  };
}

function startRun(gateway: Gateway, token: string, task?: string): void {
  gateway.startRun({
    tokenSha256: sha256(token),
    limit: 10,
    start: Date.now(),
    meter: { kind: "time", pricePerSecond: 0.001 },
    ...(task ? { task } : {}),
  });
}

async function call(
  url: string,
  token: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; json: Record<string, unknown>; text: string; type: string | null }> {
  const response = await fetch(`${url}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });
  const text = await response.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    // Not JSON: an output.
  }
  return { status: response.status, json, text, type: response.headers.get("content-type") };
}

async function until<T>(
  check: () => Promise<T | undefined> | T | undefined,
  ms = 10_000,
): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function finished(url: string, token: string, id: string): Promise<Record<string, unknown>> {
  return until(async () => {
    const { json } = await call(url, token, "GET", `/generators/jobs/${id}`);
    return ["succeeded", "failed", "cancelled"].includes(json.state as string) ? json : undefined;
  });
}

function events(file: string): string[] {
  return readFileSync(file, "utf8").trim().split("\n").filter(Boolean);
}

test("a job runs end to end: queued, generated, its output kept and streamed, then deleted", async () => {
  const { url, gateway, outputs } = await setup();
  startRun(gateway, "alpha", "1");
  const listed = await call(url, "alpha", "GET", "/generators");
  assert.equal(listed.status, 200);
  assert.deepEqual(listed.json.models, [
    { model: "org/painter", kind: "image" },
    { model: "org/sculptor", kind: "3d" },
  ]);
  const posted = await call(url, "alpha", "POST", "/generators/jobs", {
    model: "org/painter",
    task: "image",
    prompt: "a red fox",
  });
  assert.equal(posted.status, 202);
  assert.match(posted.json.id as string, /^[0-9a-f]{32}$/);
  const done = await finished(url, "alpha", posted.json.id as string);
  assert.equal(done.state, "succeeded");
  assert.equal((done.output as Record<string, unknown>).bytes, 9);
  const output = await call(url, "alpha", "GET", `/generators/jobs/${posted.json.id}/output`);
  assert.deepEqual([output.status, output.text, output.type], [200, "a red fox", "image/webp"]);
  assert.equal(readdirSync(outputs).length, 1);
  // A job is a request of its run.
  assert.equal(gateway.usage(sha256("alpha"))?.requests, 1);
  const deleted = await call(url, "alpha", "DELETE", `/generators/jobs/${posted.json.id}`);
  assert.equal(deleted.status, 200);
  assert.equal((await call(url, "alpha", "GET", `/generators/jobs/${posted.json.id}`)).status, 404);
  await until(() => (readdirSync(outputs).length === 0 ? true : undefined));
});

test("a token that opens no run, or another run's, gets nothing", async () => {
  const { url, gateway } = await setup();
  startRun(gateway, "alpha", "1");
  startRun(gateway, "beta", "2");
  const body = { model: "org/painter", task: "image", prompt: "a" };
  assert.equal((await call(url, "nobody", "POST", "/generators/jobs", body)).status, 401);
  assert.equal((await call(url, "nobody", "GET", "/generators")).status, 401);
  const posted = await call(url, "alpha", "POST", "/generators/jobs", body);
  assert.equal(posted.status, 202);
  assert.equal((await call(url, "beta", "GET", `/generators/jobs/${posted.json.id}`)).status, 404);
  assert.equal(
    (await call(url, "beta", "DELETE", `/generators/jobs/${posted.json.id}`)).status,
    404,
  );
  // Its run ended: its token is revoked, and its jobs and outputs go.
  await finished(url, "alpha", posted.json.id as string);
  gateway.endRun({ tokenSha256: sha256("alpha") });
  assert.equal((await call(url, "alpha", "GET", `/generators/jobs/${posted.json.id}`)).status, 401);
  // The gateway of a pod without generators has no such routes.
  const plain = new Gateway({ upstream: "http://127.0.0.1:1/v1", engine: fakeEngine });
  plain.ready = true;
  const { server, url: plainUrl } = await plain.listen();
  servers.push(server);
  startRun(plain, "alpha");
  assert.equal((await call(plainUrl, "alpha", "GET", "/generators")).status, 404);
});

test("a job the server refuses, or beyond the caps, is never queued", async () => {
  const { url, gateway } = await setup();
  startRun(gateway, "alpha", "1");
  const post = (body: unknown) => call(url, "alpha", "POST", "/generators/jobs", body);
  const bad = await post({ model: "org/painter", task: "image", prompt: "a", width: 8192 });
  assert.equal(bad.status, 400);
  assert.match(JSON.stringify(bad.json), /between 64 and 2048/);
  assert.equal((await post({ model: "org/other", task: "image", prompt: "a" })).status, 404);
  assert.equal((await post({ model: "org/painter", task: "video", prompt: "a" })).status, 400);
  assert.equal((await post("[1]")).status, 400);
  assert.equal((await post("x".repeat(25 * 1024 * 1024))).status, 413);
  assert.equal(gateway.usage(sha256("alpha"))?.requests, 0);
  for (let i = 0; i < RUN_PENDING; i++) {
    assert.equal((await post({ model: "org/painter", task: "image", prompt: "hold" })).status, 202);
  }
  assert.equal((await post({ model: "org/painter", task: "image", prompt: "a" })).status, 429);
});

test("a cancelled job stops on its server, and costs nothing more", async () => {
  const { url, gateway, events: file } = await setup();
  startRun(gateway, "alpha", "1");
  const posted = await call(url, "alpha", "POST", "/generators/jobs", {
    model: "org/painter",
    task: "image",
    prompt: "hold",
  });
  await until(() => (events(file).includes("start hold") ? true : undefined));
  assert.equal(
    (await call(url, "alpha", "DELETE", `/generators/jobs/${posted.json.id}`)).status,
    200,
  );
  await until(() => (events(file).includes("cancel hold") ? true : undefined));
  assert.equal((await call(url, "alpha", "GET", `/generators/jobs/${posted.json.id}`)).status, 404);
  const time = await until(() => {
    const podTime = gateway.usage(sha256("alpha"))?.podTime;
    return podTime && podTime.processingMs > 0 ? podTime : undefined;
  });
  const before = time.processingMs;
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(gateway.usage(sha256("alpha"))?.podTime?.processingMs, before);
});

test("a family whose server crashes fails the job, and starts again for the next", async () => {
  const { url, gateway, events: file, log } = await setup();
  startRun(gateway, "alpha", "1");
  const post = (prompt: string) =>
    call(url, "alpha", "POST", "/generators/jobs", { model: "org/painter", task: "image", prompt });
  const crashed = await post("crash");
  const failed = await finished(url, "alpha", crashed.json.id as string);
  assert.equal(failed.state, "failed");
  assert.match(failed.error as string, /stopped: it exited with code 3/);
  assert.ok(log.some((line) => /diffusers generator server stopped/.test(line)));
  const next = await post("after");
  assert.equal((await finished(url, "alpha", next.json.id as string)).state, "succeeded");
  assert.equal(events(file).filter((line) => line === "up").length, 2);
  // A job that fails on its own says why.
  const plain = await post("fail");
  const answer = await finished(url, "alpha", plain.json.id as string);
  assert.deepEqual([answer.state, answer.error], ["failed", "RuntimeError: the fake failed"]);
});

test("a job's CUDA error asks the GPU again, and blames the host when it fails too", async () => {
  const asked: string[] = [];
  const {
    url,
    gateway,
    supervisor,
    events: file,
    log,
  } = await setup({
    swaps: true,
    gpuMemory: async () => 31_317,
    gpuCheck: async (family) => {
      // The family's server is gone: the check has its memory, and the next job a new process.
      asked.push(`${family} ${events(file).at(-1)}`);
      return "its GPU check did not end within 120 s (nvidia-smi: failed).";
    },
  });
  startRun(gateway, "alpha", "1");
  const run = async (prompt: string) => {
    const body = { model: "org/painter", task: "image", prompt };
    const posted = await call(url, "alpha", "POST", "/generators/jobs", body);
    return finished(url, "alpha", posted.json.id as string);
  };
  for (const prompt of ["cuda", "old cuda"]) {
    const failed = await run(prompt);
    const kind = prompt === "cuda" ? "AcceleratorError" : "RuntimeError";
    assert.equal(failed.state, "failed");
    assert.equal(
      failed.error,
      `The host's GPU failed while org/painter loaded or ran (${kind}: CUDA error: unspecified launch failure), and still fails: a fault of this host, so another attempt may land on a working host. Asked again, its GPU check did not end within 120 s (nvidia-smi: failed).`,
    );
    assert.equal(failed.error_code, "host-gpu");
  }
  assert.deepEqual(asked, ["diffusers stopped", "diffusers stopped"]);
  // The job's own error stays in the log, whole.
  assert.ok(
    log.some((line) => line.includes("failed with: AcceleratorError") && /Search/.test(line)),
  );
  // A failed job is measured too, with PyTorch's peaks.
  const { measured } = supervisor.status() as { measured: { jobs: Record<string, unknown>[] } };
  assert.equal(measured.jobs.length, 2);
  assert.deepEqual(
    [
      measured.jobs[0]?.gpu_peak_mib,
      measured.jobs[0]?.gpu_allocated_peak_mib,
      measured.jobs[0]?.gpu_reserved_peak_mib,
    ],
    [31_317, 3_001, 4_000],
  );
});

test("a CUDA error stands when the GPU check passes or cannot run; other errors ask nothing", async () => {
  let asked = 0;
  for (const gpuCheck of [
    async () => undefined,
    async () => Promise.reject(new Error("EAGAIN")),
    undefined,
  ]) {
    const counted =
      gpuCheck &&
      (() => {
        asked++;
        return gpuCheck();
      });
    const { url, gateway } = await setup(counted ? { gpuCheck: counted } : {});
    startRun(gateway, "alpha", "1");
    const run = async (prompt: string) => {
      const body = { model: "org/painter", task: "image", prompt };
      const posted = await call(url, "alpha", "POST", "/generators/jobs", body);
      return finished(url, "alpha", posted.json.id as string);
    };
    const before = asked;
    const failed = await run("old cuda");
    assert.equal(failed.error, "RuntimeError: CUDA error: unspecified launch failure");
    assert.equal(failed.error_code, undefined);
    assert.equal(asked - before, gpuCheck ? 1 : 0);
    // Out of memory is the job's, not the GPU's.
    const short = await run("cuda memory");
    assert.match(short.error as string, /^OutOfMemoryError: CUDA out of memory/);
    assert.equal(short.error_code, undefined);
    assert.match((await run("fail")).error as string, /the fake failed/);
    assert.equal(asked - before, gpuCheck ? 1 : 0);
    assert.equal((await run("after")).state, "succeeded");
  }
});

test("a server that crashes with a faulthandler's dump fails its job with the crashed thread's last calls", async () => {
  const { url, gateway, log } = await setup();
  startRun(gateway, "alpha", "1");
  const posted = await call(url, "alpha", "POST", "/generators/jobs", {
    model: "org/painter",
    task: "image",
    prompt: "segfault",
  });
  const failed = await finished(url, "alpha", posted.json.id as string);
  assert.equal(failed.state, "failed");
  // The dump outgrows the last 40 lines; its start is kept, past the progress bar before it.
  assert.equal(
    failed.error,
    'The diffusers generator server stopped: it exited with SIGSEGV: Fatal Python error: Segmentation fault, most recent call first: File "torch/cuda/__init__.py", line 372 in _lazy_init / File "torch/nn/modules/module.py", line 1340 in to / File "/g/server/codeman_generators/families.py", line 88 in load / File "/g/server/codeman_generators/jobs.py", line 120 in run / …',
  );
  assert.ok(log.includes(failed.error as string));
});

test("a family whose GPU check failed serves no jobs, and the others and the primary go on", async () => {
  const failure =
    'its GPU check exited with SIGSEGV (nvidia-smi: driver 581.57, no CUDA version): Fatal Python error: Segmentation fault, most recent call first: File "torch/cuda/__init__.py", line 372 in _lazy_init';
  const {
    url,
    gateway,
    supervisor,
    events: file,
    log,
  } = await setup({
    swaps: true,
    beforeReady: (one) => one.retire("diffusers", failure),
  });
  startRun(gateway, "alpha", "1");
  assert.ok(log.includes(`The diffusers generators serve no more jobs: ${failure}`));
  const refused = await call(url, "alpha", "POST", "/generators/jobs", {
    model: "org/painter",
    task: "image",
    prompt: "a",
  });
  assert.equal(refused.status, 503);
  assert.deepEqual(refused.json.error, {
    message: `Codeman gateway: The diffusers generators failed: ${failure}`,
  });
  const sculpted = await call(url, "alpha", "POST", "/generators/jobs", {
    model: "org/sculptor",
    task: "3d",
    prompt: "a mesh",
  });
  assert.equal((await finished(url, "alpha", sculpted.json.id as string)).state, "succeeded");
  // Only the sculptor's server started.
  assert.deepEqual(
    events(file).filter((line) => line === "up"),
    ["up"],
  );
  const completion = await fetch(`${url}/v1/chat/completions`, {
    method: "POST",
    headers: { Authorization: "Bearer alpha", "Content-Type": "application/json" },
    body: JSON.stringify({ model: "m", messages: [] }),
  });
  assert.equal(completion.status, 200);
  const status = supervisor.status() as { state: string; failedFamilies?: Record<string, string> };
  assert.equal(status.state, "ready");
  assert.deepEqual(status.failedFamilies, { diffusers: failure });
});

test("a server the OOM killer killed fails its job as the host's memory, with its limit", async () => {
  // The cgroup's OOM kills: 4 before the server starts, 5 once the kernel killed it.
  let kills = 4;
  const { url, gateway, log } = await setup({
    hostMemory: { kills: async () => kills, limit: async () => 31.5 * 2 ** 30 },
  });
  startRun(gateway, "alpha", "1");
  const posted = await call(url, "alpha", "POST", "/generators/jobs", {
    model: "org/painter",
    task: "image",
    prompt: "kill",
  });
  kills = 5;
  const failed = await finished(url, "alpha", posted.json.id as string);
  assert.equal(failed.state, "failed");
  assert.equal(
    failed.error,
    "The host ran out of memory (its limit: 31.5 GiB) while org/painter loaded or ran: a fault of this host, so another attempt may land on a host with more memory.",
  );
  assert.equal(failed.error_code, "host-memory");
  assert.ok(log.some((line) => line.startsWith("The host ran out of memory (its limit: 31.5")));
});

test("a server the OOM killer killed at or above the memory the pod asked for blames Codeman's estimate", async () => {
  let kills = 0;
  const { url, gateway, log } = await setup({
    hostMemory: { kills: async () => kills, limit: async () => 46.57 * 2 ** 30, askedGb: 37 },
  });
  startRun(gateway, "alpha", "1");
  for (let crash = 1; crash <= 3; crash++) {
    const posted = await call(url, "alpha", "POST", "/generators/jobs", {
      model: "org/painter",
      task: "image",
      prompt: "kill",
    });
    kills++;
    const failed = await finished(url, "alpha", posted.json.id as string);
    assert.equal(failed.state, "failed");
    assert.equal(
      failed.error,
      "The host ran out of memory at its limit of 46.6 GiB, above the 37 GB Codeman asked for, while org/painter loaded or ran: Codeman's estimate of the host memory it needs falls short, not a fault of this host, so another attempt would likely fail again.",
    );
    assert.equal(failed.error_code, "memory-estimate");
  }
  assert.ok(log.some((line) => line.startsWith("The host ran out of memory at its limit of 46.6")));
  const refused = await until(async () => {
    const answer = await call(url, "alpha", "POST", "/generators/jobs", {
      model: "org/painter",
      task: "image",
      prompt: "after",
    });
    return answer.status === 503 ? answer : undefined;
  });
  assert.equal((refused.json.error as { code?: string }).code, "memory_estimate");
});

test("a server the OOM killer killed below the memory the pod asked for still blames the host", async () => {
  let kills = 4;
  const { url, gateway } = await setup({
    hostMemory: { kills: async () => kills, limit: async () => 31.5 * 2 ** 30, askedGb: 37 },
  });
  startRun(gateway, "alpha", "1");
  const posted = await call(url, "alpha", "POST", "/generators/jobs", {
    model: "org/painter",
    task: "image",
    prompt: "kill",
  });
  kills = 5;
  const failed = await finished(url, "alpha", posted.json.id as string);
  assert.equal(failed.error_code, "host-memory");
  assert.match(failed.error as string, /^The host ran out of memory \(its limit: 31\.5 GiB\)/);
});

test("a server killed without an OOM kill, or when the count cannot be read, names its signal first", async () => {
  for (const kills of [async () => 7, async () => undefined]) {
    const { url, gateway } = await setup({
      hostMemory: { kills, limit: async () => 2 ** 30 },
    });
    startRun(gateway, "alpha", "1");
    const posted = await call(url, "alpha", "POST", "/generators/jobs", {
      model: "org/painter",
      task: "image",
      prompt: "kill",
    });
    const failed = await finished(url, "alpha", posted.json.id as string);
    assert.equal(failed.state, "failed");
    // The signal first, and the server's last line, not its noisy last lines.
    assert.match(
      failed.error as string,
      /^The diffusers generator server was killed with SIGKILL while org\/painter loaded or ran; its last output: Loading pipeline components\.\.\.: 40%/,
    );
    assert.equal(failed.error_code, undefined);
  }
});

test("a family the host's memory failed 3 times answers new jobs with 503 host_memory", async () => {
  let kills = 0;
  const { url, gateway } = await setup({
    hostMemory: { kills: async () => kills, limit: async () => 2 ** 30 },
  });
  startRun(gateway, "alpha", "1");
  for (let crash = 1; crash <= 3; crash++) {
    const posted = await call(url, "alpha", "POST", "/generators/jobs", {
      model: "org/painter",
      task: "image",
      prompt: "kill",
    });
    kills++;
    assert.equal(
      (await finished(url, "alpha", posted.json.id as string)).error_code,
      "host-memory",
    );
  }
  const refused = await until(async () => {
    const answer = await call(url, "alpha", "POST", "/generators/jobs", {
      model: "org/painter",
      task: "image",
      prompt: "after",
    });
    return answer.status === 503 ? answer : undefined;
  });
  assert.equal((refused.json.error as { code?: string }).code, "host_memory");
  assert.match(
    (refused.json.error as { message: string }).message,
    /The diffusers generators failed: its server stopped 3 times in 30 minutes, the last: The host ran out of memory/,
  );
});

test("swapping: the primary unloads once its completions end, and loads again after the jobs", async () => {
  // The GPU's memory: 300 MiB once the primary unloads, 9,000 at most while a job runs.
  let gpu = 300;
  const {
    url,
    gateway,
    supervisor,
    events: file,
    primary,
    engine: upstream,
  } = await setup({
    swaps: true,
    gpuMemory: async () => {
      gpu = gpu === 300 ? 9_000 : 300;
      return gpu;
    },
  });
  startRun(gateway, "alpha", "1");
  const completion = (token: string) =>
    fetch(`${url}/v1/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: "m", messages: [] }),
    }).then((response) => response.status);
  // A completion at the engine: the generators wait for its end.
  const release = upstream.hold();
  const first = completion("alpha");
  await until(() => (upstream.started() === 1 ? true : undefined));
  const image = await call(url, "alpha", "POST", "/generators/jobs", {
    model: "org/painter",
    task: "image",
    prompt: "hold",
  });
  const mesh = await call(url, "alpha", "POST", "/generators/jobs", {
    model: "org/sculptor",
    task: "3d",
    prompt: "a mesh",
  });
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(primary, []);
  assert.ok(!events(file).includes("start hold"));
  release();
  assert.equal(await first, 200);
  await until(() => (events(file).includes("start hold") ? true : undefined));
  assert.deepEqual(primary, ["unload"]);
  // A completion while the generators have the GPU waits in the queue.
  const second = completion("alpha");
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(upstream.started(), 1);
  assert.equal(JSON.parse(JSON.stringify(gateway.status())).queued, 1);
  const sockets = readdirSync(join(file, "..", "s"));
  await socketRequest(join(file, "..", "s", "diffusers.sock"), "POST", "/release").then(readJson);
  assert.equal((await finished(url, "alpha", image.json.id as string)).state, "succeeded");
  assert.equal((await finished(url, "alpha", mesh.json.id as string)).state, "succeeded");
  assert.equal(await second, 200);
  assert.deepEqual(primary, ["unload", "load"]);
  // What the live checks read: each job's measures, and the swap's.
  const measured = (supervisor.status() as { measured: { jobs: Record<string, unknown>[] } })
    .measured;
  const [painted, sculpted] = measured.jobs;
  assert.deepEqual(
    [painted?.model, painted?.load_s, typeof painted?.unload_s, painted?.gpu_peak_mib],
    ["org/painter", 0.5, "number", 9_000],
  );
  assert.equal(sculpted?.unload_s, undefined, "the GPU was the generators' already");
  assert.equal(typeof sculpted?.run_s, "number");
  assert.equal(typeof sculpted?.server_start_s, "number");
  assert.deepEqual(
    Object.keys((supervisor.status() as { measured: { swap: object } }).measured.swap),
    ["unload_s", "gpu_after_unload_mib", "load_s", "gpu_after_load_mib"],
  );
  // Each family's server stopped before another's job ran, and every one before the load.
  const order = events(file);
  assert.ok(order.indexOf("stopped") < order.indexOf("start a mesh"), order.join(", "));
  // The image's server, before the mesh's job, and the mesh's, before the primary loads; the
  // mesh's server stayed up while it only checked its job, which holds no GPU memory.
  assert.equal(order.filter((line) => line === "stopped").length, 2);
  // A job checked right after the swap back finds its server up, and queues.
  const late = await call(url, "alpha", "POST", "/generators/jobs", {
    model: "org/painter",
    task: "image",
    prompt: "late",
  });
  assert.equal(late.status, 202);
  assert.equal((await finished(url, "alpha", late.json.id as string)).state, "succeeded");
  await until(() => (primary.length === 4 ? true : undefined));
  assert.deepEqual(primary, ["unload", "load", "unload", "load"]);
  assert.ok(sockets.includes("diffusers.sock"));
  assert.equal(upstream.started(), 2);
});

test("the pod's split counts a job's processing to its run, and its wait to no one", async () => {
  const { url, gateway, clock, events: file, sockets } = await setup({ clock: true });
  startRun(gateway, "alpha", "1");
  startRun(gateway, "beta", "2");
  const posted = await call(url, "alpha", "POST", "/generators/jobs", {
    model: "org/painter",
    task: "image",
    prompt: "hold",
  });
  await until(() => (events(file).includes("start hold") ? true : undefined));
  clock.now += 10_000;
  await socketRequest(join(sockets, "diffusers.sock"), "POST", "/release").then(readJson);
  await finished(url, "alpha", posted.json.id as string);
  const alpha = gateway.usage(sha256("alpha"))?.podTime;
  const beta = gateway.usage(sha256("beta"))?.podTime;
  assert.equal(alpha?.processingMs, 10_000);
  assert.equal(alpha?.waitingMs, 0);
  assert.equal(Math.round((alpha?.processing ?? 0) * 1000), 10);
  assert.equal(beta?.processing, 0);
  assert.equal(gateway.usage(sha256("alpha"))?.requests, 1);
});

test("the primary serves while the generators prepare, and after they fail", async () => {
  const { url, gateway, supervisor } = await setup({ ready: false });
  startRun(gateway, "alpha", "1");
  supervisor.step = "downloading 120 files";
  const completion = () =>
    fetch(`${url}/v1/chat/completions`, {
      method: "POST",
      headers: { Authorization: "Bearer alpha", "Content-Type": "application/json" },
      body: JSON.stringify({ model: "m", messages: [] }),
    }).then((response) => response.status);
  const body = { model: "org/painter", task: "image", prompt: "a" };
  assert.equal(await completion(), 200);
  const preparing = await call(url, "alpha", "POST", "/generators/jobs", body);
  assert.equal(preparing.status, 503);
  assert.match(JSON.stringify(preparing.json), /generators_preparing.*|downloading 120 files/);
  assert.deepEqual((await call(url, "alpha", "GET", "/generators")).json, {
    state: "preparing",
    step: "downloading 120 files",
    swaps: false,
    models: [],
  });
  supervisor.fail("Refused https://example.com/x: its SHA-256 is 00, not 11.");
  const failed = await call(url, "alpha", "POST", "/generators/jobs", body);
  assert.equal(failed.status, 503);
  assert.match(JSON.stringify(failed.json), /generators_failed/);
  assert.equal(await completion(), 200);
  const status = gateway.status() as { ready: boolean; generators: Record<string, unknown> };
  assert.equal(status.ready, true);
  assert.equal(status.generators.state, "failed");
});

test("swapping: each swap's way and reason, and a larger generator asks the primary again", async () => {
  const calls: unknown[] = [];
  const primary: Primary = {
    unload: async (next) => {
      calls.push(["unload", next]);
      // A sleep for the painter; the sculptor's files do not fit beside it.
      return calls.length === 1 ? { way: "sleep" } : { way: "restart", reason: "too large" };
    },
    load: async () => {
      calls.push(["load"]);
      return undefined;
    },
  };
  const { url, gateway, supervisor, events: file, sockets } = await setup({ swaps: true, primary });
  startRun(gateway, "alpha", "1");
  const painted = await call(url, "alpha", "POST", "/generators/jobs", {
    model: "org/painter",
    task: "image",
    prompt: "hold",
  });
  await until(() => (events(file).includes("start hold") ? true : undefined));
  const swap = () =>
    (supervisor.status() as { measured: { swap: Record<string, unknown> } }).measured.swap;
  assert.equal(swap().way, "sleep");
  assert.equal(swap().reason, undefined);
  const sculpted = await call(url, "alpha", "POST", "/generators/jobs", {
    model: "org/sculptor",
    task: "3d",
    prompt: "a mesh",
  });
  await socketRequest(join(sockets, "diffusers.sock"), "POST", "/release").then(readJson);
  assert.equal((await finished(url, "alpha", painted.json.id as string)).state, "succeeded");
  assert.equal((await finished(url, "alpha", sculpted.json.id as string)).state, "succeeded");
  await until(() => (calls.length === 3 ? true : undefined));
  assert.deepEqual(calls, [
    ["unload", { model: "org/painter", bytes: 1_000 }],
    ["unload", { model: "org/sculptor", bytes: 5_000 }],
    ["load"],
  ]);
  assert.deepEqual(
    [swap().way, swap().reason, typeof swap().load_s],
    ["restart", "too large", "number"],
  );
});

test("generators that failed for the host's CUDA say so, with their marker", async () => {
  const { url, gateway, supervisor } = await setup({ ready: false });
  startRun(gateway, "alpha", "1");
  supervisor.fail(
    "The host's driver supports CUDA 12.8, older than the 13.0 that the generators' torch needs.",
    "host-cuda",
  );
  const failed = await call(url, "alpha", "POST", "/generators/jobs", {
    model: "org/painter",
    task: "image",
    prompt: "a",
  });
  assert.equal(failed.status, 503);
  assert.equal((failed.json.error as { code?: string }).code, "host_cuda");
  assert.match(
    (failed.json.error as { message: string }).message,
    /CUDA 12\.8, older than the 13\.0/,
  );
  assert.equal((await call(url, "alpha", "GET", "/generators")).json.failureCode, "host-cuda");
  const status = gateway.status() as { generators: Record<string, unknown> };
  assert.equal(status.generators.failureCode, "host-cuda");
});

test("the gateway makes coexisting services swap before the primary serves, never after", () => {
  const supervisor = new Supervisor({
    swaps: false,
    outputs: join(tmpdir(), "codeman-sup-unused"),
    queue: { hold: async () => {}, release: () => {} },
    log: () => {},
  });
  assert.equal(supervisor.status().swaps, false);
  supervisor.swaps = true;
  supervisor.gpuTotalMib = 97_887;
  const status = supervisor.status();
  assert.equal(status.swaps, true);
  assert.equal((status.measured as { gpu_total_mib?: number }).gpu_total_mib, 97_887);
  supervisor.primary = { unload: async () => {}, load: async () => {} };
  assert.throws(() => {
    supervisor.swaps = false;
  }, /before the primary serves/);
});

/** Posts a job of the painter's or the sculptor's, and gives its ID. */
async function post(url: string, family: "diffusers" | "triposr", prompt: string): Promise<string> {
  const body =
    family === "diffusers"
      ? { model: "org/painter", task: "image", prompt }
      : { model: "org/sculptor", task: "3d", prompt };
  const posted = await call(url, "alpha", "POST", "/generators/jobs", body);
  assert.equal(posted.status, 202, posted.text);
  return posted.json.id as string;
}

/** The prompts of the jobs that started, in order. */
const startedJobs = (file: string) =>
  events(file)
    .filter((line) => line.startsWith("start "))
    .map((line) => line.slice("start ".length));

const releaseJob = (sockets: string, family = "diffusers") =>
  socketRequest(join(sockets, `${family}.sock`), "POST", "/release").then(readJson);

/** The supervisor's measures of its jobs, the newest last. */
const measuredJobs = (supervisor: Supervisor) =>
  (supervisor.status() as { measured: { jobs: Record<string, unknown>[] } }).measured.jobs;

test("side by side: one job runs at a time across families, in order, while the primary answers", async () => {
  // Beside a primary, and on a pod of generators only.
  for (const primary of [undefined, NO_PRIMARY]) {
    const pod = await setup(primary ? { primary } : {});
    const { url, gateway, supervisor, events: file, sockets } = pod;
    startRun(gateway, "alpha", "1");
    const ids = [
      await post(url, "diffusers", "hold"),
      await post(url, "triposr", "mesh 1"),
      await post(url, "diffusers", "image 2"),
      await post(url, "triposr", "mesh 2"),
    ];
    await until(() => (events(file).includes("start hold") ? true : undefined));
    const completion = await fetch(`${url}/v1/chat/completions`, {
      method: "POST",
      headers: { Authorization: "Bearer alpha", "Content-Type": "application/json" },
      body: JSON.stringify({ model: "m", messages: [] }),
    });
    assert.equal(completion.status, 200);
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.deepEqual(startedJobs(file), ["hold"], "the other family waits");
    const status = supervisor.status() as { running: number; queued: number };
    assert.deepEqual([status.running, status.queued], [1, 3]);
    await releaseJob(sockets);
    for (const id of ids) assert.equal((await finished(url, "alpha", id)).state, "succeeded");
    // Arrival order, so that neither family starves the other; each job ends before the next.
    assert.deepEqual(
      events(file).filter((line) => line !== "up"),
      ["hold", "mesh 1", "image 2", "mesh 2"].flatMap((prompt) => [
        `start ${prompt}`,
        `end ${prompt} succeeded`,
      ]),
    );
    assert.deepEqual(pod.primary, [], "the primary never unloads");
  }
});

test("side by side: a cancelled job lets the next one start, once its server is done with it", async () => {
  const { url, gateway, events: file, sockets } = await setup();
  startRun(gateway, "alpha", "1");
  const running = await post(url, "diffusers", "slow cancel");
  const waiting = await post(url, "triposr", "never");
  const next = await post(url, "triposr", "a mesh");
  await until(() => (startedJobs(file).length === 1 ? true : undefined));
  // A queued one leaves the queue; a running one, the caller at once.
  await call(url, "alpha", "DELETE", `/generators/jobs/${waiting}`);
  await call(url, "alpha", "DELETE", `/generators/jobs/${running}`);
  await until(() => (events(file).includes("cancel slow cancel") ? true : undefined));
  // Its pipeline still runs its step, with its memory: the other family's job waits for it.
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.deepEqual(startedJobs(file), ["slow cancel"]);
  await releaseJob(sockets);
  assert.equal((await finished(url, "alpha", next)).state, "succeeded");
  assert.deepEqual(startedJobs(file), ["slow cancel", "a mesh"]);
  assert.ok(!events(file).includes("stopped"), "its server stays up");
});

test("side by side: a cancelled job that goes on too long loses its server, and the next starts", async () => {
  const { url, gateway, events: file, log } = await setup({ settleMs: 100 });
  startRun(gateway, "alpha", "1");
  const running = await post(url, "diffusers", "slow cancel");
  const next = await post(url, "triposr", "a mesh");
  const after = await post(url, "diffusers", "after");
  await until(() => (startedJobs(file).length === 1 ? true : undefined));
  await call(url, "alpha", "DELETE", `/generators/jobs/${running}`);
  assert.equal((await finished(url, "alpha", next)).state, "succeeded");
  assert.equal((await finished(url, "alpha", after)).state, "succeeded");
  const order = events(file);
  assert.ok(order.indexOf("stopped") < order.indexOf("start a mesh"), order.join(", "));
  assert.ok(log.some((line) => /still runs a job that ended 0\.1 s ago: it stops/.test(line)));
});

test("side by side: a crash, a failed start and a late job each let the next one start", async () => {
  const {
    url,
    gateway,
    clock,
    events: file,
    sockets,
  } = await setup({
    clock: true,
    // The painter's server does not start again after its crash, the first time.
    startFails: (family, start) => family === "diffusers" && start === 2,
  });
  startRun(gateway, "alpha", "1");
  // Every job is checked, and waits, before the first crash.
  const first = await post(url, "triposr", "hold");
  const crashed = await post(url, "diffusers", "crash");
  const unstarted = await post(url, "diffusers", "unstarted");
  const late = await post(url, "triposr", "hold");
  await until(() => (startedJobs(file).length === 1 ? true : undefined));
  await releaseJob(sockets, "triposr");
  assert.equal((await finished(url, "alpha", first)).state, "succeeded");
  assert.match((await finished(url, "alpha", crashed)).error as string, /exited with code 3/);
  assert.match(
    (await finished(url, "alpha", unstarted)).error as string,
    /^The diffusers generator server did not start: no such file/,
  );
  await until(() => (startedJobs(file).length === 3 ? true : undefined));
  const last = await post(url, "diffusers", "last");
  // Past its timeout of 900 s and the load's 20 minutes.
  clock.now += 2_101_000;
  assert.match((await finished(url, "alpha", late)).error as string, /ran past its 900 s/);
  assert.equal((await finished(url, "alpha", last)).state, "succeeded");
  assert.deepEqual(startedJobs(file), ["hold", "crash", "hold", "last"]);
});

test("a job's measures: what its server keeps on the GPU, whether it was up before or not", async () => {
  // The GPU's memory after each job's end: 900 MiB of others' before the first. The painter's
  // server keeps 600 MiB, then 650, while the primary takes 100 more between its two jobs.
  const levels = [900, 1_500, 1_650];
  let file = "";
  const ends = () => (file ? events(file).filter((line) => line.startsWith("end ")).length : 0);
  let extra = 0;
  const pod = await setup({
    gpuMemory: async () => (ends() === 1 ? 1_500 + extra : (levels[ends()] as number)),
  });
  file = pod.events;
  startRun(pod.gateway, "alpha", "1");
  await finished(pod.url, "alpha", await post(pod.url, "diffusers", "one"));
  extra = 100;
  // A failed job is measured as another.
  await finished(pod.url, "alpha", await post(pod.url, "diffusers", "fail"));
  const [one, two] = measuredJobs(pod.supervisor);
  assert.deepEqual([one?.gpu_before_mib, one?.gpu_idle_mib], [900, 600]);
  assert.deepEqual([two?.gpu_before_mib, two?.gpu_idle_mib], [1_600, 650]);
});

test("a job's measures: a server that unloads a model for the next gives each one's own", async () => {
  // 900 MiB of others', and the server's context of 600, with the speech's model on the GPU, 5,000,
  // from its job's end until another model's job unloads it.
  let file = "";
  const pod = await setup({
    served: [...SERVED, { model: "org/speaker", kind: "speech", family: "diffusers" }],
    gpuMemory: async () => {
      const last = file ? events(file).findLast((line) => line.startsWith("end ")) : undefined;
      if (!last) return 900;
      return last.startsWith("end speech") ? 6_500 : 1_500;
    },
  });
  file = pod.events;
  startRun(pod.gateway, "alpha", "1");
  for (const [model, task, prompt] of [
    ["org/speaker", "speech", "speech 1"],
    ["org/painter", "image", "an image"],
    ["org/speaker", "speech", "speech 2"],
  ]) {
    const posted = await call(pod.url, "alpha", "POST", "/generators/jobs", {
      model,
      task,
      prompt,
    });
    await finished(pod.url, "alpha", posted.json.id as string);
  }
  assert.equal(events(file).filter((line) => line === "up").length, 1, "one server");
  assert.deepEqual(
    measuredJobs(pod.supervisor).map((job) => [job.gpu_before_mib, job.gpu_idle_mib]),
    [
      [900, 5_600],
      [6_500, 600],
      [1_500, 5_600],
    ],
  );
});

test("swapping: what each server keeps is read before it stops, from the memory without it", async () => {
  // 300 MiB once the primary is out; a server that ran a job adds 500, until it stops.
  let file = "";
  const pod = await setup({
    swaps: true,
    gpuMemory: async () => {
      const last = file ? events(file).findLast((line) => /^(end |stopped)/.test(line)) : undefined;
      return last?.startsWith("end ") ? 800 : 300;
    },
  });
  file = pod.events;
  startRun(pod.gateway, "alpha", "1");
  await finished(pod.url, "alpha", await post(pod.url, "diffusers", "one"));
  await finished(pod.url, "alpha", await post(pod.url, "triposr", "a mesh"));
  await until(() => (pod.primary.at(-1) === "load" ? true : undefined));
  assert.deepEqual(
    measuredJobs(pod.supervisor).map((job) => [job.gpu_before_mib, job.gpu_idle_mib]),
    [
      [300, 500],
      [300, 500],
    ],
  );
});

test("a job's measures leave out what cannot be known, and never fail it", async () => {
  const MIB = 2 ** 20;
  let host = 3_000;
  const pod = await setup({
    gpuMemory: async () => 900,
    hostMemoryUsed: async () => {
      host = host === 3_000 ? 19_000 : 3_000;
      return host * MIB;
    },
  });
  startRun(pod.gateway, "alpha", "1");
  const held = await post(pod.url, "diffusers", "hold");
  await until(() => (startedJobs(pod.events).length === 1 ? true : undefined));
  await call(pod.url, "alpha", "DELETE", `/generators/jobs/${held}`);
  await finished(pod.url, "alpha", await post(pod.url, "diffusers", "fail"));
  const [cancelled, failed] = measuredJobs(pod.supervisor);
  // Its server still ran it: what it keeps is not known, nor what the next one found there.
  assert.equal(cancelled?.gpu_before_mib, 900);
  assert.equal(cancelled?.gpu_idle_mib, undefined);
  assert.equal(failed?.gpu_idle_mib, undefined);
  for (const job of [cancelled, failed]) {
    assert.ok([3_000, 19_000].includes(job?.host_memory_before_mib as number));
    assert.equal(job?.host_memory_peak_mib, 19_000);
  }
  const unread = await setup({
    gpuMemory: async () => undefined,
    hostMemoryUsed: () => Promise.reject(new Error("EACCES")),
  });
  startRun(unread.gateway, "alpha", "1");
  const id = await post(unread.url, "diffusers", "one");
  assert.equal((await finished(unread.url, "alpha", id)).state, "succeeded");
  const keys = Object.keys(measuredJobs(unread.supervisor)[0] ?? {});
  assert.ok(!keys.some((key) => /^(gpu_(before|peak|idle)|host_memory)/.test(key)), keys.join());
});

test("a slow reading of the memory does not hold a job", async () => {
  let readings = 0;
  const pod = await setup({
    // The first reading, before the job, takes long.
    gpuMemory: async () => {
      if (readings++ === 0) await new Promise((resolve) => setTimeout(resolve, 2_500));
      return 900;
    },
  });
  startRun(pod.gateway, "alpha", "1");
  const started = Date.now();
  await post(pod.url, "diffusers", "one");
  await until(() => (events(pod.events).includes("end one succeeded") ? true : undefined));
  assert.ok(Date.now() - started < 2_400, "the job ran before the reading came");
});

const GIB = 2 ** 30;
/** Two models of one family and one of another, in sizes a host's memory counts. */
const SIZED: ServedGenerator[] = [
  { model: "org/painter", kind: "image", family: "diffusers", bytes: 10 * GIB },
  { model: "org/filmer", kind: "video", family: "diffusers", bytes: 20 * GIB },
  { model: "org/sculptor", kind: "3d", family: "triposr", bytes: 4 * GIB },
];
const TASK: Record<string, string> = { painter: "image", filmer: "video", sculptor: "3d" };

/**
 * A pod whose host has `total` GiB: each generator server keeps its last job's model there until
 * it stops, and the primary what `held` gives for its state. A job's prompt is its model's name.
 */
async function hosted(options: {
  total: number;
  held?: Partial<Record<"serving" | "out" | "stopped", number>>;
  swaps?: boolean;
  /** Whether the primary has something to stop once out, as a sleeping vLLM. */
  sleeps?: boolean;
  absent?: boolean;
  askedGb?: number;
  room?: HostMemoryReaders["room"];
}) {
  const primary: string[] = [];
  let state: "serving" | "out" | "stopped" = "serving";
  let file = "";
  // The events before the primary's last load, which found every server stopped.
  let past = 0;
  const used = () => {
    const loaded = new Map<string, number>();
    for (const line of file ? events(file).slice(past) : []) {
      const name = /^start (?:hold )?(\w+)/.exec(line)?.[1];
      const served = SIZED.find((one) => one.model === `org/${name}`);
      if (served?.bytes) loaded.set(served.family, served.bytes / GIB);
    }
    for (const family of loaded.keys()) if (!families().includes(family)) loaded.delete(family);
    return [...loaded.values()].reduce((sum, one) => sum + one, options.held?.[state] ?? 0);
  };
  const families = () => (pod.supervisor.status() as { families: string[] }).families;
  const pod = await setup({
    swaps: options.swaps ?? false,
    served: SIZED,
    hostMemory: {
      kills: async () => 0,
      limit: async () => options.total * GIB,
      askedGb: options.askedGb,
      room:
        options.room ??
        (async () => ({ bytes: (options.total - used()) * GIB, available: 90 * GIB })),
    },
    primary: options.absent
      ? NO_PRIMARY
      : {
          unload: async () => {
            if (state === "serving") primary.push("unload");
            if (state === "serving") state = "out";
            return undefined;
          },
          load: async () => {
            primary.push("load");
            state = "serving";
            past = events(file).length;
            return undefined;
          },
          ...(options.sleeps
            ? {
                stop: async (reason: string) => {
                  if (state !== "out") return undefined;
                  primary.push("stop");
                  state = "stopped";
                  return { way: "restart" as const, reason };
                },
              }
            : {}),
        },
  });
  file = pod.events;
  startRun(pod.gateway, "alpha", "1");
  const submit = async (name: string): Promise<string> => {
    const posted = await call(pod.url, "alpha", "POST", "/generators/jobs", {
      model: `org/${name}`,
      task: TASK[name],
      prompt: name,
    });
    assert.equal(posted.status, 202, posted.text);
    return posted.json.id as string;
  };
  const run = async (name: string) => finished(pod.url, "alpha", await submit(name));
  const last = () => measuredJobs(pod.supervisor).at(-1) ?? {};
  const stops = () => events(pod.events).filter((line) => line === "stopped").length;
  return { ...pod, primary, submit, run, last, stops };
}

/** The fields of a job's check of the host's memory. */
const checked = (job: Record<string, unknown>) => [
  job.host_memory_need_mib,
  job.host_memory_room_mib,
  job.host_memory_action,
];

test("a job runs when the host's memory holds its model, and a loaded one needs the margin alone", async () => {
  const pod = await hosted({ total: 13 });
  assert.equal((await pod.run("painter")).state, "succeeded");
  assert.deepEqual(checked(pod.last()), [12 * 1024, 13 * 1024, undefined]);
  // Its files are in memory already: 3 GiB are left, for the margin of 2.
  assert.equal((await pod.run("painter")).state, "succeeded");
  assert.deepEqual(checked(pod.last()), [2 * 1024, 3 * 1024, undefined]);
  assert.equal(pod.stops(), 0);
  assert.deepEqual(pod.primary, []);
  assert.ok(
    pod.log.includes(
      "The host's memory holds org/painter: its files (10.0 GiB) and a margin of 2.0 GiB take 12.0 GiB, and the pod may use 13.0 GiB more (MemAvailable 90.0 GiB).",
    ),
    pod.log.join("\n"),
  );
});

test("a job short of the host's memory stops the generators' servers it can do without, in turn", async () => {
  // The family's own server, which would unload its model for this job's anyway.
  const own = await hosted({ total: 23 });
  await own.run("painter");
  assert.equal((await own.run("filmer")).state, "succeeded");
  assert.deepEqual(checked(own.last()), [22 * 1024, 23 * 1024, "servers-stopped"]);
  assert.equal(own.stops(), 1);
  // Another family's, idle.
  const other = await hosted({ total: 23 });
  await other.run("sculptor");
  assert.equal((await other.run("filmer")).state, "succeeded");
  assert.deepEqual(checked(other.last()), [22 * 1024, 23 * 1024, "servers-stopped"]);
  assert.equal(other.stops(), 1);
  // Neither when the room is enough with both.
  const roomy = await hosted({ total: 36 });
  for (const name of ["painter", "sculptor", "filmer"]) await roomy.run(name);
  assert.equal(roomy.stops(), 0);
  for (const pod of [own, other, roomy]) assert.deepEqual(pod.primary, []);
});

test("side by side: a job the host's memory cannot hold beside the model takes it out, for that job", async () => {
  // The engine's caches hold 9 GiB, which its unload gives back: Ollama's llama-server.
  const pod = await hosted({ total: 24, held: { serving: 9 } });
  const id = await pod.submit("filmer");
  const completion = () =>
    fetch(`${pod.url}/v1/chat/completions`, {
      method: "POST",
      headers: { Authorization: "Bearer alpha", "Content-Type": "application/json" },
      body: JSON.stringify({ model: "m", messages: [] }),
    }).then((response) => response.status);
  await until(() => (pod.primary.length > 0 ? true : undefined));
  const during = (pod.supervisor.status() as { gpu?: string }).gpu;
  const waiting = completion();
  assert.equal((await finished(pod.url, "alpha", id)).state, "succeeded");
  assert.equal(await waiting, 200);
  assert.equal(during, "generators");
  assert.deepEqual(pod.primary, ["unload", "load"]);
  assert.deepEqual(checked(pod.last()), [22 * 1024, 24 * 1024, "engine-out"]);
  assert.equal(typeof pod.last().unload_s, "number");
  // The pod goes on side by side: the next job, which fits, leaves the model where it is.
  assert.equal(pod.supervisor.swaps, false);
  assert.equal((await pod.run("painter")).state, "succeeded");
  assert.deepEqual(checked(pod.last()), [12 * 1024, 15 * 1024, undefined]);
  assert.deepEqual(pod.primary, ["unload", "load"]);
  assert.equal((pod.supervisor.status() as { gpu?: string }).gpu, undefined);
});

test("side by side: a model put to sleep for the job stops when its sleep leaves no room", async () => {
  const pod = await hosted({ total: 24, held: { serving: 5, out: 8 }, sleeps: true });
  assert.equal((await pod.run("filmer")).state, "succeeded");
  await until(() => (pod.primary.length === 3 ? true : undefined));
  assert.deepEqual(pod.primary, ["unload", "stop", "load"]);
  assert.deepEqual(checked(pod.last()), [22 * 1024, 24 * 1024, "engine-out"]);
});

test("swapping: a model that sleeps stops when the host's memory has no room for the job", async () => {
  const pod = await hosted({ total: 24, held: { out: 6 }, swaps: true, sleeps: true });
  assert.equal((await pod.run("filmer")).state, "succeeded");
  await until(() => (pod.primary.length === 3 ? true : undefined));
  assert.deepEqual(pod.primary, ["unload", "stop", "load"]);
  const { swap } = (
    pod.supervisor.status() as { measured: { swap: { way?: string; reason?: string } } }
  ).measured;
  assert.equal(swap.way, "restart");
  assert.match(swap.reason ?? "", /^the host's memory has no room for org\/filmer: its files/);
  // With room beside its sleep, it sleeps on.
  const roomy = await hosted({ total: 30, held: { out: 6 }, swaps: true, sleeps: true });
  assert.equal((await roomy.run("filmer")).state, "succeeded");
  await until(() => (roomy.primary.length === 2 ? true : undefined));
  assert.deepEqual(roomy.primary, ["unload", "load"]);
});

test("a job the host's memory cannot hold fails before its model loads, in every mode", async () => {
  for (const [mode, asked, code] of [
    [{}, 30, "host-memory"],
    [{ swaps: true }, 30, "host-memory"],
    [{ swaps: true, sleeps: true }, 20, "memory-estimate"],
    [{ sleeps: true }, 20, "memory-estimate"],
    [{ absent: true }, 20, "memory-estimate"],
  ] as const) {
    const name = JSON.stringify(mode);
    const pod = await hosted({ total: 21, askedGb: asked, held: { serving: 1 }, ...mode });
    // More times than the crashes that retire a family.
    for (let tries = 1; tries <= 4; tries++) {
      const failed = await pod.run("filmer");
      assert.equal(failed.state, "failed", name);
      assert.equal(failed.error_code, code, name);
      assert.match(
        failed.error as string,
        /before org\/filmer loaded: its files \(20\.0 GiB\) and a margin of 2\.0 GiB take 22\.0 GiB, and the pod may use 2[01]\.0 GiB more/,
        name,
      );
    }
    assert.deepEqual(startedJobs(pod.events), [], name);
    const [need, , action] = checked(pod.last());
    assert.deepEqual([need, action], [22 * 1024, "refused"], name);
    // The model serves again, and the family takes the jobs that fit.
    if (!("absent" in mode)) {
      await until(() => (pod.primary.at(-1) === "load" ? true : undefined));
    }
    assert.equal((await pod.run("sculptor")).state, "succeeded", name);
    assert.equal((await pod.run("painter")).state, "succeeded", name);
    assert.equal(
      (pod.supervisor.status() as { failedFamilies?: object }).failedFamilies,
      undefined,
      name,
    );
  }
});

test("a host's memory that cannot be read lets the job run", async () => {
  for (const room of [async () => undefined, () => Promise.reject(new Error("EACCES"))]) {
    const pod = await hosted({ total: 1, room });
    assert.equal((await pod.run("filmer")).state, "succeeded");
    assert.deepEqual(checked(pod.last()), [undefined, undefined, undefined]);
    assert.ok(
      pod.log.includes("The host's free memory could not be read: org/filmer runs unchecked."),
    );
  }
});

test("a job cancelled while the host's memory is checked never reaches its server", async () => {
  let free = () => {};
  const reading = new Promise<void>((resolve) => {
    free = resolve;
  });
  let asked = false;
  const pod = await hosted({
    total: 90,
    room: async () => {
      asked = true;
      await reading;
      return { bytes: 90 * GIB, available: 90 * GIB };
    },
  });
  const id = await pod.submit("painter");
  await until(() => (asked ? true : undefined));
  await call(pod.url, "alpha", "DELETE", `/generators/jobs/${id}`);
  free();
  assert.equal((await pod.run("sculptor")).state, "succeeded");
  assert.deepEqual(startedJobs(pod.events), ["sculptor"]);
});

/** A preparation the test settles: each model's `ready` waits until `prepare` or `fail`. */
function preparation(prepared: string[] = []) {
  const ready = new Set(prepared);
  const requested: string[][] = [];
  const asked: string[] = [];
  const waiting = new Map<string, { resolve: () => void; reject: (error: Error) => void }[]>();
  const preparer: Preparer = {
    request: (kinds) => requested.push([...kinds]),
    isReady: (model) => ready.has(model),
    ready: (model) => {
      asked.push(model);
      if (ready.has(model)) return Promise.resolve();
      return new Promise((resolve, reject) => {
        waiting.set(model, [...(waiting.get(model) ?? []), { resolve, reject }]);
      });
    },
    status: () => ({ models: Object.fromEntries([...ready].map((model) => [model, "prepared"])) }),
  };
  return {
    preparer,
    requested,
    asked,
    prepare: (model: string) => {
      ready.add(model);
      for (const one of waiting.get(model) ?? []) one.resolve();
      waiting.delete(model);
    },
    fail: (model: string, error: Error) => {
      for (const one of waiting.get(model) ?? []) one.reject(error);
      waiting.delete(model);
    },
  };
}

test("a job whose generator is not prepared waits for it, lets prepared ones by, then is checked", async () => {
  const prep = preparation(["org/sculptor"]);
  const { url, gateway, events: file } = await setup({ preparer: prep.preparer });
  startRun(gateway, "alpha", "1");
  const painted = await call(url, "alpha", "POST", "/generators/jobs", {
    model: "org/painter",
    task: "image",
    prompt: "a fox",
  });
  // Taken at once, and it waits: no run asked for the painter, so its first job does.
  assert.equal(painted.status, 202);
  assert.equal(painted.json.preparing, true);
  assert.equal(painted.json.state, "queued");
  assert.deepEqual(prep.asked, ["org/painter"]);
  // A job of a prepared generator goes before it.
  const sculpted = await call(url, "alpha", "POST", "/generators/jobs", {
    model: "org/sculptor",
    task: "3d",
    prompt: "a mesh",
  });
  assert.equal((await finished(url, "alpha", sculpted.json.id as string)).state, "succeeded");
  const waiting = await call(url, "alpha", "GET", `/generators/jobs/${painted.json.id}`);
  assert.deepEqual([waiting.json.state, waiting.json.preparing], ["queued", true]);
  // No diffusers server started for it: nothing could check it yet.
  assert.ok(!events(file).includes("start a fox"));
  prep.prepare("org/painter");
  const done = await finished(url, "alpha", painted.json.id as string);
  assert.equal(done.state, "succeeded");
  assert.equal(done.preparing, undefined);
  assert.deepEqual(
    events(file).filter((line) => line.startsWith("start")),
    ["start a mesh", "start a fox"],
  );
  // The status says where the preparation stands.
  const status = gateway.status() as { generators: { preparation?: unknown } };
  assert.deepEqual(status.generators.preparation, {
    models: { "org/sculptor": "prepared", "org/painter": "prepared" },
  });
});

test("a waiting job that its server refuses once prepared, or whose preparation fails, fails", async () => {
  const prep = preparation();
  const { url, gateway } = await setup({ preparer: prep.preparer });
  startRun(gateway, "alpha", "1");
  const post = (body: Record<string, unknown>) =>
    call(url, "alpha", "POST", "/generators/jobs", body);
  const bad = await post({ model: "org/painter", task: "image", prompt: "a", width: 8192 });
  const mesh = await post({ model: "org/sculptor", task: "3d", prompt: "a mesh" });
  assert.deepEqual([bad.status, mesh.status], [202, 202]);
  prep.prepare("org/painter");
  const refused = await finished(url, "alpha", bad.json.id as string);
  assert.equal(refused.state, "failed");
  assert.match(refused.error as string, /between 64 and 2048/);
  prep.fail("org/sculptor", new Error("its install: pip exited with code 1"));
  const failed = await finished(url, "alpha", mesh.json.id as string);
  assert.equal(failed.state, "failed");
  assert.equal(
    failed.error,
    "org/sculptor could not be prepared: its install: pip exited with code 1",
  );
  // A pod-wide failure for the host's driver marks the job, for the tool to tell the agent.
  const cuda = await post({ model: "org/sculptor", task: "3d", prompt: "again" });
  prep.fail(
    "org/sculptor",
    Object.assign(new Error("The host's driver supports CUDA 12.8."), { code: "host-cuda" }),
  );
  const host = await finished(url, "alpha", cuda.json.id as string);
  assert.equal(host.error_code, "host-cuda");
});

test("a run's kinds start the preparation, also before the generators are known", async () => {
  const prep = preparation();
  let early: Supervisor | undefined;
  const { url, supervisor } = await setup({
    preparer: prep.preparer,
    beforeReady: (one) => {
      early = one;
      // A run that opened while the manifest downloaded: its kinds wait for it.
      one.prepare(["image"]);
      one.prepare([]);
    },
  });
  assert.equal(early, supervisor);
  assert.deepEqual(prep.requested, [["image"]]);
  // A run opened through the gateway's route asks for its kinds; one without asks for nothing.
  const open = (body: Record<string, unknown>) =>
    fetch(`${url}/admin/run`, {
      method: "POST",
      headers: { Authorization: "Bearer admin", "Content-Type": "application/json" },
      body: JSON.stringify({
        tokenSha256: sha256(String(body.token)),
        limit: 1,
        start: Date.now(),
        pricePerSecond: 0.001,
        task: String(body.task),
        ...(body.extra as object),
      }),
    }).then((response) => response.status);
  assert.equal(await open({ token: "beta", task: "2", extra: { generatorKinds: ["3d"] } }), 200);
  assert.equal(await open({ token: "gamma", task: "3", extra: {} }), 200);
  assert.equal(await open({ token: "delta", task: "4", extra: { generatorKinds: ["text"] } }), 400);
  assert.deepEqual(prep.requested, [["image"], ["3d"]]);
});

test("a model whose files failed serves no jobs, and its waiting jobs fail", async () => {
  const prep = preparation();
  const { url, gateway, supervisor } = await setup({ preparer: prep.preparer });
  startRun(gateway, "alpha", "1");
  const posted = await call(url, "alpha", "POST", "/generators/jobs", {
    model: "org/painter",
    task: "image",
    prompt: "a",
  });
  supervisor.failModel("org/painter", "downloading https://x/y failed: it answered 404");
  const failed = await finished(url, "alpha", posted.json.id as string);
  assert.equal(failed.error, "org/painter failed: downloading https://x/y failed: it answered 404");
  const again = await call(url, "alpha", "POST", "/generators/jobs", {
    model: "org/painter",
    task: "image",
    prompt: "b",
  });
  assert.equal(again.status, 503);
  assert.equal((again.json.error as { code?: string }).code, "generators_failed");
  const status = supervisor.status() as { failedModels?: Record<string, string> };
  assert.deepEqual(Object.keys(status.failedModels ?? {}), ["org/painter"]);
});
