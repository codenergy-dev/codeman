import { createHash, randomBytes } from "node:crypto";
import { appendFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";

/**
 * A stand-in for Codeman's generator server (docs/inference/generator-server.md), for the
 * gateway's tests: run as `node fake-generator-server.ts --listen unix:<path> --serve kind:model
 * [--events <file>]`, as the supervisor starts the real one. Its jobs succeed with their prompt's
 * bytes as the output, unless the prompt says otherwise:
 *
 * - `fail`: the job fails;
 * - `cuda`, `old cuda` and `cuda memory`: the job fails with that error of CUDA's (`CUDA_ERRORS`);
 * - `crash`: the process exits with code 3 when the job runs;
 * - `kill`: the process kills itself with `SIGKILL` when the job runs, as the OOM killer would;
 * - `segfault`: the process prints a dump of Python's `faulthandler` (`FAULT_DUMP`), after an
 *   unfinished progress bar, then kills itself with `SIGSEGV`, as a crash in CUDA would;
 * - `hold`: the job runs until `POST /release`, which is not the real server's;
 * - `slow cancel`: as `hold`, and its cancellation waits for that release too, as a pipeline's for
 *   its next step.
 *
 * Each job's start and end, and the process's start, go to the events file, one per line.
 */

/**
 * A dump of Python's `faulthandler` after a `SIGSEGV`: the fault, three threads, the crashed one
 * last, and the extension modules, longer than the 40 lines the gateway keeps of a server's end.
 */
const FAULT_DUMP = [
  "Fatal Python error: Segmentation fault",
  "",
  ...[1, 2].flatMap((thread) => [
    `Thread 0x00007f00000000${thread}0 (most recent call first):`,
    ...Array.from(
      { length: 15 },
      (_, index) =>
        `  File "/usr/lib/python3.12/threading.py", line ${300 + index} in wait_${thread}`,
    ),
    "",
  ]),
  "Current thread 0x00007f0000000030 (most recent call first):",
  '  File "/g/venv/diffusers/lib/python3.12/site-packages/torch/cuda/__init__.py", line 372 in _lazy_init',
  '  File "/g/venv/diffusers/lib/python3.12/site-packages/torch/nn/modules/module.py", line 1340 in to',
  '  File "/g/server/codeman_generators/families.py", line 88 in load',
  '  File "/g/server/codeman_generators/jobs.py", line 120 in run',
  '  File "/usr/lib/python3.12/threading.py", line 1012 in run',
  "",
  "Extension modules: numpy._core._multiarray_umath, torch._C (total: 2)",
  "",
].join("\n");

/** CUDA's errors, as the real server gives them: torch 2.14's, an older torch's, and no memory. */
const CUDA_ERRORS: Record<string, string> = {
  cuda: "AcceleratorError: CUDA error: unspecified launch failure\nSearch for `cudaErrorLaunchFailure' in https://docs.nvidia.com/cuda/ for more information.",
  "old cuda": "RuntimeError: CUDA error: unspecified launch failure",
  "cuda memory": "OutOfMemoryError: CUDA out of memory. Tried to allocate 2.60 GiB.",
};

interface FakeJob {
  id: string;
  model: string;
  task: string;
  prompt: string;
  state: "queued" | "running" | "succeeded" | "failed" | "cancelled";
  output?: Buffer | undefined;
  error?: string | undefined;
}

/** The states whose job gives its peaks. */
const PEAKS_AFTER = new Set<FakeJob["state"]>(["succeeded", "failed"]);

const TASKS: Record<string, string> = {
  image: "image",
  edit: "image",
  video: "video",
  speech: "speech",
  music: "music",
  "3d": "3d",
};

function main(argv: string[]): void {
  const option = (name: string) => {
    const index = argv.indexOf(name);
    return index >= 0 ? argv[index + 1] : undefined;
  };
  const listen = option("--listen") ?? "";
  const events = option("--events");
  const served = new Map<string, string>();
  argv.forEach((arg, index) => {
    if (arg === "--serve") {
      const [kind, model] = (argv[index + 1] ?? "").split(/:(.*)/s);
      served.set(model as string, kind as string);
    }
  });
  const event = (line: string) => {
    if (events) appendFileSync(events, `${line}\n`);
  };
  const jobs = new Map<string, FakeJob>();
  const queue: FakeJob[] = [];
  let release: (() => void) | undefined;
  let running = false;

  const runNext = async () => {
    if (running) return;
    const job = queue.shift();
    if (!job) return;
    running = true;
    job.state = "running";
    event(`start ${job.prompt}`);
    if (job.prompt === "crash") process.exit(3);
    if (job.prompt === "kill") {
      console.log("Loading pipeline components...: 40%|████      | 2/5 [00:30<00:45, 15.0s/it]");
      setTimeout(() => process.kill(process.pid, "SIGKILL"), 50);
      return;
    }
    if (job.prompt === "segfault") {
      process.stderr.write(
        `Loading pipeline components...: 40%|████      | 2/5\r${FAULT_DUMP}`,
        () => process.kill(process.pid, "SIGSEGV"),
      );
      return;
    }
    if (job.prompt === "hold" || job.prompt === "slow cancel")
      await new Promise<void>((resolve) => (release = resolve));
    await new Promise((resolve) => setTimeout(resolve, 20));
    if (job.state === "running") {
      const error =
        job.prompt === "fail" ? "RuntimeError: the fake failed" : CUDA_ERRORS[job.prompt];
      if (error) {
        job.state = "failed";
        job.error = error;
      } else {
        job.state = "succeeded";
        job.output = Buffer.from(job.prompt);
      }
    }
    event(`end ${job.prompt} ${job.state}`);
    running = false;
    void runNext();
  };

  const describe = (job: FakeJob) => ({
    id: job.id,
    model: job.model,
    task: job.task,
    state: job.state,
    progress: { step: job.state === "succeeded" ? 1 : 0, steps: 1 },
    error: job.error ?? null,
    // As the real server: the seconds its model took to load, for the job that loaded it.
    load_seconds: job.state === "queued" ? null : 0.5,
    // PyTorch's peaks, once the job ended: 3,000 MiB and a byte, and 4,000 MiB.
    gpu_allocated_peak_bytes: PEAKS_AFTER.has(job.state) ? 3_000 * 2 ** 20 + 1 : null,
    gpu_reserved_peak_bytes: PEAKS_AFTER.has(job.state) ? 4_000 * 2 ** 20 : null,
    output: job.output
      ? {
          media_type: "image/webp",
          bytes: job.output.length,
          sha256: createHash("sha256").update(job.output).digest("hex"),
        }
      : null,
  });

  const send = (response: ServerResponse, status: number, body: unknown) => {
    response.writeHead(status, { "Content-Type": "application/json" });
    response.end(JSON.stringify(body));
  };

  const server = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    const path = request.url ?? "/";
    const route = `${request.method} ${path}`;
    const check = (): { error: [number, string] } | { job: Omit<FakeJob, "id" | "state"> } => {
      let body: Record<string, unknown>;
      try {
        body = JSON.parse(text) as Record<string, unknown>;
      } catch {
        return { error: [400, "The body is not JSON."] };
      }
      const { model, task, prompt, width, timeout: _timeout, ...rest } = body;
      if (typeof model !== "string" || !served.has(model)) {
        return { error: [404, "`model` is not served here."] };
      }
      if (typeof task !== "string" || TASKS[task] !== served.get(model)) {
        return { error: [400, "`task` does not fit the model."] };
      }
      if (typeof prompt !== "string") return { error: [400, "`prompt` is required."] };
      if (typeof width === "number" && width > 2048) {
        return { error: [400, "`width` must be between 64 and 2048."] };
      }
      if (Object.keys(rest).length > 0) {
        return { error: [400, `Unknown parameters for ${task}: ${Object.keys(rest).join(", ")}.`] };
      }
      return { job: { model, task, prompt } };
    };
    if (route === "GET /health") {
      const counts = { queued: queue.length, running: running ? 1 : 0 };
      return send(response, 200, { status: "ok", family: "fake", jobs: counts });
    }
    if (route === "POST /release") {
      release?.();
      release = undefined;
      return send(response, 200, {});
    }
    if (route === "POST /validate" || route === "POST /jobs") {
      const checked = check();
      if ("error" in checked) return send(response, checked.error[0], { error: checked.error[1] });
      if (route === "POST /validate") return send(response, 200, { ...checked.job, params: {} });
      const job: FakeJob = { ...checked.job, id: randomBytes(16).toString("hex"), state: "queued" };
      jobs.set(job.id, job);
      queue.push(job);
      // As the real server, it answers before the job runs, in its own thread.
      setImmediate(() => void runNext());
      return send(response, 202, describe(job));
    }
    const match = /^\/jobs\/([0-9a-f]{32})(\/output)?$/.exec(path);
    const job = match ? jobs.get(match[1] as string) : undefined;
    if (!job) return send(response, 404, { error: "no such job" });
    if (request.method === "GET" && match?.[2]) {
      if (!job.output) return send(response, 409, { error: `the job is ${job.state}` });
      response.writeHead(200, { "Content-Type": "image/webp" });
      return response.end(job.output);
    }
    if (request.method === "GET") return send(response, 200, describe(job));
    if (request.method === "DELETE") {
      if (job.state === "queued" || job.state === "running") {
        job.state = "cancelled";
        event(`cancel ${job.prompt}`);
        if (queue.includes(job)) queue.splice(queue.indexOf(job), 1);
        if (job.prompt !== "slow cancel") release?.();
      }
      jobs.delete(job.id);
      return send(response, 200, { deleted: job.id });
    }
    return send(response, 404, { error: "not found" });
  });
  const socket = listen.replace(/^unix:/, "");
  server.listen(socket, () => event("up"));
  process.on("SIGTERM", () => {
    event("stopped");
    process.exit(0);
  });
}

main(process.argv.slice(2));
