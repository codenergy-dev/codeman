import { type ChildProcess, spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { rootCertificates } from "node:tls";
import { fileURLToPath } from "node:url";
import { E2E } from "../e2e.ts";
import type { InferenceEngine } from "../inference/engine.ts";
import { VLLM_WEIGHTS_VARIABLE } from "../inference/generator-manifest.ts";
import { OLLAMA_URL, ollama } from "../inference/ollama.ts";
import { VLLM_URL, vllm } from "../inference/vllm.ts";
import { VLLM_GPU_MEMORY_UTILIZATION } from "./estimate.ts";
import { startFamily } from "./family.ts";
import { Gateway, gatewayBuild } from "./gateway.ts";
import {
  type Beside,
  checkGeneratorsGpu,
  familyCommand,
  familyGpuCap,
  GeneratorsPreparation,
  type GeneratorsVariable,
  generatorsCudaRefusal,
  generatorsPeakBytes,
  generatorsVariable,
  generatorVariant,
  gpuMemory,
  gpuMemoryTotal,
  hostMemoryAskGb,
  nvidiaSmiOutput,
  probeLibcuda,
  readGeneratorsCatalog,
  recheckGeneratorsGpu,
  servicesSwap,
  startBeside,
  vllmSleeps,
} from "./generators.ts";
import {
  driverLine,
  driverText,
  driverVersions,
  findCommand,
  gpuCheckContext,
  HostCudaTooOld,
  hostFaultCode,
  hostGpu,
  hostMemoryUsed,
  type LibcudaReading,
  libcudaText,
  listenEverywhere,
  memoryLimit,
  memoryRoom,
  oomKills,
  providerTermination,
  readOnce,
} from "./host.ts";
import { captureOutput, PodLog, podSecrets } from "./log.ts";
import {
  engineRefusal,
  expiry,
  FAILURE_GRACE_MS,
  FitFailure,
  type FitReport,
  fitOptions,
  GATEWAY_PORT,
  NO_ENGINE,
  ollamaBeside,
  ollamaPrimary,
  ollamaServeEnvironment,
  type PodSettings,
  podSettings,
  prepareOllama,
  serveGeneratorsOnly,
} from "./pod.ts";
import {
  HOME_VARIABLE,
  type RootsEnvironment,
  replacedRoots,
  rootsDirectory,
  writeRoots,
} from "./roots.ts";
import { type Primary, Supervisor } from "./supervisor.ts";
import {
  checkDriverCuda,
  prepareVllm,
  VllmFitFailure,
  type VllmFitReport,
  type VllmServer,
  vllmError,
  vllmKvCacheBytes,
  vllmPrimary,
  vllmServeArguments,
  vllmServeEnvironment,
} from "./vllm.ts";

/** The engines the gateway serves, by `CODEMAN_ENGINE`, and the command that starts each. */
const ENGINES: Readonly<Record<string, { engine: InferenceEngine; url: string; command: string }>> =
  {
    ollama: { engine: ollama, url: OLLAMA_URL, command: "ollama" },
    vllm: { engine: vllm, url: VLLM_URL, command: "vllm" },
  };

/** Lines of vLLM's output kept for the reasons of a failed start and its auto-fit. */
const KEPT_LINES = 400;

/**
 * The pod's entry point: serves the model through the gateway with the engine its environment
 * names, which its image holds, and terminates the pod when it is no longer useful. Runs as
 * `node gateway.js`, started by the pod's bootstrap (bootstrap.ts) or by Codeman's older images.
 */
async function main(): Promise<void> {
  // First, so that the pod's log keeps every line, each secret of its environment replaced.
  const podLog = new PodLog(podSecrets(process.env));
  captureOutput(podLog, process.stdout, "stdout");
  captureOutput(podLog, process.stderr, "stderr");
  // Read at the gateway's start, its container's: `CODEMAN_START_WITHIN_MINUTES` counts from now.
  const settings = podSettings(process.env, Date.now());
  const log = (message: string) => console.log(`[codeman] ${message}`);
  let engineProcess: ChildProcess | undefined;
  let supervisor: Supervisor | undefined;
  const providerTerminate = providerTermination(process.env);
  const terminate = async (reason: string): Promise<never> => {
    log(`Terminating the pod: ${reason}.`);
    await providerTerminate?.().catch((error: unknown) => {
      log(`Could not terminate the pod: ${error instanceof Error ? error.message : error}`);
    });
    await supervisor?.stop();
    await stop(engineProcess);
    // Should the provider not terminate it, or give it no way to, the container stops when its
    // main process exits.
    process.exit(0);
  };

  // A pod restarted after its first start must not serve again, nor pull the model again.
  if (Date.now() >= settings.policy.startBy) await terminate("it started after its start limit");
  const generatorsOnly = settings.engine === NO_ENGINE;
  // A requested setting is never dropped: a pod that cannot read them does not serve.
  if (!settings.ollama.ok) {
    await terminate(`its Ollama settings cannot be applied: ${settings.ollama.error}`);
  }
  if (!settings.vllm.ok) {
    await terminate(`its vLLM settings cannot be applied: ${settings.vllm.error}`);
  }
  let generators: GeneratorsVariable | undefined;
  try {
    generators = generatorsVariable(process.env);
  } catch (error) {
    await terminate(
      `its generators cannot be read: ${error instanceof Error ? error.message : error}`,
    );
  }
  const refusal = engineRefusal(settings.engine, Object.keys(ENGINES), generators !== undefined);
  if (refusal) await terminate(refusal);
  // A pod of generators only reaches no engine: its completions fail upstream.
  const served = generatorsOnly ? ENGINES.ollama : ENGINES[settings.engine];
  const { engine, url, command } = served as NonNullable<typeof served>;

  const gateway = new Gateway({
    upstream: `${url}/v1`,
    engine,
    adminSha256: settings.adminSha256,
    // The bundle's own file: the bootstrap runs it as `node <file>`, which is this module's URL.
    build: gatewayBuild(fileURLToPath(import.meta.url)),
    log,
    podLog,
  });
  await listenEverywhere((host) => gateway.listen(host, GATEWAY_PORT));
  log(`Gateway listening on port ${GATEWAY_PORT}.`);
  // `nvidia-smi`, read once: its line on the driver, then vLLM's check, the generators' variant
  // and a GPU's fault (decision 28 of the plan for generators). A failed read logs nothing here:
  // each reader says what it does without it. On a pod with generators, the line waits for what
  // `libcuda` says too, which the generators read (step 38).
  const smi = readOnce(nvidiaSmiOutput);
  const libcuda = generators ? settled<LibcudaReading | undefined>() : undefined;
  void smi().then(
    async (output) => log(driverLine(driverVersions(output), await libcuda?.value)),
    () => undefined,
  );
  let prepared: Promise<void> | undefined;
  if (generators && libcuda) {
    // The third stage runs beside the primary's start, and never stops it (generators.ts).
    ({ supervisor, prepared } = startGenerators(generators, gateway, log, {
      smi,
      libcuda,
      enginePid: () => engineProcess?.pid,
    }));
    const measuring = supervisor;
    void gpuMemoryTotal().then((mib) => {
      if (mib !== undefined) measuring.gpuTotalMib = mib;
    });
  }
  setInterval(() => {
    // Spent or silent runs stop, alone or all together, and take no more of the pod's time. A
    // pod left without a run waits for the key jobs that end them and read their usage.
    gateway.expireRuns(settings.policy.runIdleMs, settings.policy.aliveIdleMs);
    const reason = expiry(gateway, settings.policy, Date.now());
    if (reason) void terminate(reason);
  }, 15_000).unref();

  if (generatorsOnly) {
    await serveGeneratorsOnly(prepared, gateway, supervisor, { log, terminate });
    return;
  }

  try {
    // The image may lack it, such as one the `pod-image` input chose.
    if (!(await findCommand(command, process.env))) {
      throw new Error(
        `the pod's image has no \`${command}\` command on its PATH, so it cannot serve with ${settings.engine}`,
      );
    }
    // Before the engine starts, so that it never trusts its image's roots.
    const roots = await writeRoots(rootsDirectory(process.env));
    const replaced = replacedRoots(process.env, roots);
    if (replaced.length > 0) log(`The engine's roots replace the image's ${replaced.join(", ")}.`);
    log(`The engine trusts Node.js's ${rootCertificates.length} roots, in ${roots.SSL_CERT_FILE}.`);
    // When `open-key` found that the services coexist, the engine keeps the generators' peaks
    // free of its memory, or the pod swaps instead (step 26 of the plan for generators).
    const peakBytes =
      generators !== undefined && !servicesSwap(process.env)
        ? (generatorsPeakBytes(process.env) ?? 0)
        : undefined;
    const running = (child: ChildProcess) => {
      engineProcess = child;
    };
    const { fit, primary, swaps } =
      settings.engine === "vllm"
        ? await serveVllm(
            settings,
            gateway,
            log,
            roots,
            running,
            generators !== undefined,
            peakBytes,
            smi,
          )
        : await serveOllama(settings, gateway, log, roots, running, peakBytes, smi);
    gateway.fit = fit;
    gateway.contextLength = fit.contextLength;
    // Completions beyond the requests the engine serves at once wait in the gateway's queue, so
    // that each one's processing is measured from its forward.
    gateway.parallel = fit.parallel;
    gateway.ready = true;
    gateway.lastActivity = Date.now();
    if (supervisor) {
      supervisor.swaps = swaps;
      supervisor.primary = primary;
    }
    log("Ready.");
  } catch (error) {
    // The key jobs read why from the gateway's status while they wait for the pod, then
    // terminate it; it terminates itself in a while, should none of them.
    const message = error instanceof Error ? error.message : String(error);
    const reason = `the model could not be served: ${message}`;
    gateway.failure = message;
    gateway.failureCode = hostFaultCode(error);
    log(`Not serving ${settings.model}: ${message}`);
    await new Promise((resolve) => setTimeout(resolve, FAILURE_GRACE_MS));
    await terminate(reason);
  }
}

/** A value given once, later: `set` settles `value`, and later calls change nothing. */
interface Settled<T> {
  value: Promise<T>;
  set: (value: T) => void;
}

function settled<T>(): Settled<T> {
  let set: (value: T) => void = () => {};
  const value = new Promise<T>((resolve) => {
    set = resolve;
  });
  return { value, set };
}

/**
 * Starts the pod's third stage in the background (generators.ts), and the supervisor that serves
 * the generators (supervisor.ts): it reads the manifest at once, then prepares each generator once
 * a run asks for its kind, or its first job comes (decision 5 of the plan for media stages in
 * teams). A failure fails generators alone: the gateway reports it, and the primary goes on. On a
 * GPU, it first reads the driver's CUDA through `libcuda` (step 38 of the plan for generators),
 * with the image's `python3`, as vLLM's has, at once; else with the generators' own, once a run's
 * preparation installed it, before the rest downloads. `libcuda` gets the image's reading, or
 * undefined when there is none. `prepared` settles once the manifest is read.
 */
function startGenerators(
  variable: GeneratorsVariable,
  gateway: Gateway,
  log: (message: string) => void,
  host: {
    smi: () => Promise<string>;
    libcuda: Settled<LibcudaReading | undefined>;
    /** The primary engine's process, whose descendants' `libcuda` a failed GPU check logs. */
    enginePid: () => number | undefined;
  },
): { supervisor: Supervisor; prepared: Promise<void> } {
  const { smi, libcuda } = host;
  const base = process.env[HOME_VARIABLE] || "/tmp/codeman";
  const home = join(base, "generators");
  const supervisor = new Supervisor({
    swaps: servicesSwap(process.env),
    gpuMemory,
    hostMemoryUsed: () => hostMemoryUsed(),
    // The cgroup's OOM kills tell a server the host's memory killed (decision 23).
    hostMemory: {
      kills: () => oomKills(),
      limit: () => memoryLimit(),
      // Whether a job's generator fits what is left, before it loads (decision 39).
      room: () => memoryRoom(),
      askedGb: hostMemoryAskGb(process.env),
    },
    outputs: join(base, "outputs"),
    queue: gateway.primaryQueue,
    log,
  });
  gateway.generators = supervisor;
  // What `libcuda` said, for a failed GPU check's message.
  let reading: LibcudaReading | undefined;
  const probe = async (python: string) => {
    reading = await probeLibcuda(python, { home });
    return reading;
  };
  // The e2e build's pods reach the fakes (src/e2e.ts); the published build, the internet.
  const fetchFn = E2E?.fetch ?? fetch;
  // Whether each family's allocator runs with expandable segments, as its check found (decision 40).
  const expandable = new Map<string, boolean>();
  // What to compare a failed GPU check with, logged once on the pod (step 38).
  let contextLogged = false;
  const context = async () => {
    if (contextLogged) return [];
    contextLogged = true;
    return gpuCheckContext({ enginePid: host.enginePid(), smi });
  };
  const start = async (): Promise<GeneratorsPreparation> => {
    const python3 = await findCommand("python3", process.env);
    const variant = await generatorVariant(
      smi,
      python3
        ? async () => {
            const read = await probe(python3);
            libcuda.set(read);
            return read;
          }
        : undefined,
    );
    // Without the image's `python3`, the driver's line goes on without `libcuda`'s word.
    libcuda.set(reading);
    log(
      `Generators: ${variant} builds of ${variable.models.join(", ")}, each prepared once a run asks for its kind.`,
    );
    const catalog = await readGeneratorsCatalog({
      variable,
      home,
      variant,
      fetch: fetchFn,
      log,
      step: (text) => {
        supervisor.step = text ?? "starting";
      },
    });
    return new GeneratorsPreparation(catalog, {
      home,
      fetch: fetchFn,
      log,
      // Without the image's `python3`, the generators' own reads the driver, and refuses an old
      // one before the wheels and the models download.
      installedPython:
        variant === "cu130" && !python3
          ? async (python) => {
              const output = await smi();
              const read = await probe(python);
              log(`Generators: ${driverLine(driverVersions(output), read)}`);
              const refusal = generatorsCudaRefusal(output, read);
              if (refusal) throw refusal;
            }
          : undefined,
      // Before the family's server starts, beside the primary, which holds the GPU: a family whose
      // check fails serves no jobs, and the others and the primary go on (decision 28).
      checkFamily:
        variant === "cu130"
          ? async (family, prepared) => {
              const said = await smi().then(
                (output) => driverText(driverVersions(output)),
                () => "unread",
              );
              const failures = await checkGeneratorsGpu(
                { ...prepared, served: prepared.served.filter((one) => one.family === family) },
                {
                  home,
                  driver: `${said}; ${libcudaText(reading)}`,
                  log,
                  context,
                  expandable,
                },
              ).catch((error: unknown) => {
                log(
                  `Generators: the GPU check could not run: ${error instanceof Error ? error.message : error}`,
                );
                return new Map<string, string>();
              });
              return failures.get(family);
            }
          : undefined,
      failed: (failure) => {
        if (failure.family) supervisor.retire(failure.family, failure.reason);
        else if (failure.model) supervisor.failModel(failure.model, failure.reason);
        else supervisor.fail(failure.reason, failure.code);
      },
    });
  };
  const done = start().then(
    (preparation) => {
      const places = {
        home,
        sockets: join(base, "sockets"),
        outputs: join(base, "server-outputs"),
      };
      supervisor.ready(
        preparation.prepared.served,
        async (family) => {
          await mkdir(places.sockets, { recursive: true, mode: 0o700 });
          await mkdir(places.outputs, { recursive: true, mode: 0o700 });
          const prepared = preparation.prepared;
          // Beside the primary, PyTorch's cache must not grow into what the engine needs (step 50).
          // Read now: the gateway swaps instead when the primary could not start beside them, and
          // no job comes before the primary serves.
          const cap = familyGpuCap(prepared.served, family, {
            swaps: supervisor.swaps,
            keptBytes: generatorsPeakBytes(process.env),
          });
          if (cap !== undefined) {
            log(
              `The ${family} generators may reserve ${(cap / 2 ** 30).toFixed(2)} GiB of the GPU, beside the model.`,
            );
          }
          return startFamily(
            family,
            familyCommand(
              prepared,
              family,
              places,
              E2E?.fakeGenerators,
              cap,
              expandable.get(family) ?? false,
            ),
            { log },
          );
        },
        preparation.prepared.variant === "cu130"
          ? (family) =>
              recheckGeneratorsGpu(preparation.prepared, family, { home, log, expandable })
          : undefined,
        preparation,
      );
    },
    (error: unknown) => {
      libcuda.set(undefined);
      supervisor.fail(
        error instanceof Error ? error.message : String(error),
        error instanceof HostCudaTooOld ? error.code : undefined,
      );
      throw error;
    },
  );
  // Only a pod of generators only waits for them; the others' primary goes on without them.
  done.catch(() => undefined);
  return { supervisor, prepared: done };
}

/**
 * Starts Ollama with the pod's settings, and fits the model to the GPU. Beside generators
 * (`peakBytes`), its overhead keeps their peaks free, or the pod swaps instead.
 */
async function serveOllama(
  settings: PodSettings,
  gateway: Gateway,
  log: (message: string) => void,
  roots: RootsEnvironment,
  running: (child: ChildProcess) => void,
  peakBytes: number | undefined,
  smi: () => Promise<string>,
): Promise<{ fit: FitReport; primary: Primary; swaps: boolean }> {
  const variables = settings.ollama.ok ? settings.ollama.value : {};
  const names = Object.entries(variables).map(([name, value]) => `${name}=${value}`);
  if (names.length > 0) log(`Ollama settings: ${names.join(", ")}.`);
  // The settings as requested, which `open-key` compares: not the overhead the gateway adds.
  gateway.ollama = variables;
  let child: ChildProcess | undefined;
  const beside: Beside<Record<string, string>> =
    peakBytes === undefined
      ? undefined
      : peakBytes > 0
        ? { reserve: ollamaBeside(variables, peakBytes) }
        : { refused: "the pod got no generators' peaks" };
  const { served, swaps } = await startBeside({
    beside,
    start: async (reserved) => {
      const applied = reserved ?? variables;
      if (reserved) {
        log(
          `Ollama keeps ${reserved.OLLAMA_GPU_OVERHEAD} bytes of the GPU free (OLLAMA_GPU_OVERHEAD), its settings' and the generators' peaks.`,
        );
      }
      await stop(child);
      child = serveOllamaProcess(applied, undefined, roots);
      running(child);
      return prepareOllama(
        {
          url: OLLAMA_URL,
          restart: async (contextLength) => {
            await stop(child);
            child = serveOllamaProcess(applied, contextLength, roots);
            running(child);
          },
        },
        settings.model,
        log,
        // `nvidia-smi` says why, should Ollama put none of the model on the GPU (decision 24).
        { ...fitOptions(applied, settings), gpu: () => hostGpu(smi, gpuMemoryTotal) },
      );
    },
    fitFailure: (error) => error instanceof FitFailure,
    log,
  });
  return { fit: served, primary: ollamaPrimary({ url: OLLAMA_URL }, settings.model, log), swaps };
}

/**
 * Starts vLLM with the pod's settings, for the requests the pod serves at once. On a group's pod
 * (`group`) beside generators (`peakBytes`), its K/V cache keeps their peaks free, or the pod swaps
 * instead; a group's pod that swaps starts it with sleep mode, unless its `vllmSwap` asks for
 * restarts (step 19 of the plan for generators).
 */
async function serveVllm(
  settings: PodSettings,
  gateway: Gateway,
  log: (message: string) => void,
  roots: RootsEnvironment,
  running: (child: ChildProcess) => void,
  group: boolean,
  peakBytes: number | undefined,
  smi: () => Promise<string>,
): Promise<{ fit: VllmFitReport; primary: Primary; swaps: boolean }> {
  const values = settings.vllm.ok ? settings.vllm.value : {};
  const names = Object.entries(values).map(([key, value]) => `${key}=${value}`);
  log(`vLLM settings: ${names.join(", ")}.`);
  gateway.vllm = values;
  const toolCallParser = values["tool-call-parser"];
  if (!toolCallParser) throw new Error("CODEMAN_VLLM has no `tool-call-parser`.");
  await checkDriverCuda(smi, log);
  let child: ChildProcess | undefined;
  let lines: string[] = [];
  let stopped: string | undefined;
  const configured = Number(values["max-model-len"] ?? "") || undefined;
  /** vLLM, with sleep mode or a K/V cache of `kvCacheBytes`. */
  const vllmServer = (sleepMode: boolean, kvCacheBytes: number | undefined): VllmServer => ({
    url: VLLM_URL,
    start: async (maxModelLen) => {
      await stop(child);
      lines = [];
      stopped = undefined;
      const started = spawn(
        "vllm",
        vllmServeArguments(settings.model, values, maxModelLen, sleepMode, kvCacheBytes),
        {
          env: vllmServeEnvironment(process.env, roots, sleepMode),
          stdio: ["ignore", "pipe", "pipe"],
          // Its own process group, so stopping it stops the engine's processes too.
          detached: true,
        },
      );
      const keep = (stream: NodeJS.ReadableStream, out: NodeJS.WriteStream) => {
        let rest = "";
        stream.on("data", (chunk: Buffer) => {
          out.write(chunk);
          const text = rest + chunk.toString("utf8");
          const parts = text.split("\n");
          rest = parts.pop() ?? "";
          lines.push(...parts);
          if (lines.length > KEPT_LINES) lines = lines.slice(-KEPT_LINES);
        });
      };
      keep(started.stdout, process.stdout);
      keep(started.stderr, process.stderr);
      started.once("exit", (code, signal) => {
        // Its last lines may still be on their way through the pipes.
        setTimeout(() => {
          if (child !== started) return;
          stopped = vllmError(lines, `it exited with ${signal ?? `code ${code}`}`);
        }, 1_000);
      });
      started.once("error", (error) => {
        if (child === started) stopped = `it could not start: ${error.message}`;
      });
      child = started;
      running(started);
    },
    stopped: () => stopped,
    output: () => lines,
  });
  const weights = Number(process.env[VLLM_WEIGHTS_VARIABLE] ?? "");
  const weightsBytes = Number.isSafeInteger(weights) && weights > 0 ? weights : undefined;
  const beside: Beside<number> =
    peakBytes === undefined
      ? undefined
      : peakBytes > 0
        ? vllmKvCacheBytes({
            gpuTotalBytes: await gpuMemoryTotal().then((mib) =>
              mib === undefined ? undefined : mib * 2 ** 20,
            ),
            utilization:
              Number(values["gpu-memory-utilization"] ?? "") || VLLM_GPU_MEMORY_UTILIZATION,
            weightsBytes,
            peakBytes,
          })
        : { refused: "the pod got no generators' peaks" };
  let server: VllmServer | undefined;
  let sleepMode = false;
  const { served: fit, swaps } = await startBeside({
    beside,
    start: (kvCacheBytes) => {
      sleepMode = group && kvCacheBytes === undefined && vllmSleeps(process.env);
      if (kvCacheBytes !== undefined) {
        log(
          `vLLM's K/V cache gets ${(kvCacheBytes / 2 ** 30).toFixed(2)} GiB, so that the generators' peaks, ${((peakBytes ?? 0) / 2 ** 30).toFixed(2)} GiB, stay free beside it.`,
        );
      }
      server = vllmServer(sleepMode, kvCacheBytes);
      return prepareVllm(server, settings.model, log, {
        configured,
        maxNumSeqs: Number(values["max-num-seqs"] ?? "") || 1,
        hint: configured ? undefined : settings.contextHint,
        toolCallParser,
      });
    },
    // A cache below the floor, or a start vLLM refused: the whole budget may serve.
    fitFailure: (error) => error instanceof VllmFitFailure,
    log,
  });
  // A swap puts vLLM to sleep at level 1 when the host's memory holds its weights, else stops it
  // and starts it again with the context it fitted (decision 6 of the plan for generators, step 19).
  if (sleepMode) log("vLLM swaps out by sleeping at level 1, when the host's memory holds it.");
  const primary = vllmPrimary({
    server: server as VllmServer,
    contextLength: fit.contextLength,
    sleepMode,
    weightsBytes,
    stop: () => stop(child),
    room: () => memoryRoom(),
    log,
  });
  return { fit, primary, swaps };
}

/** Starts `ollama serve` on the loopback, keeping models loaded, with the pod's Ollama settings. */
function serveOllamaProcess(
  variables: Readonly<Record<string, string>>,
  contextLength: number | undefined,
  roots: RootsEnvironment,
): ChildProcess {
  const child = spawn("ollama", ["serve"], {
    // Passed on to the gateway's own output, which the pod's log keeps (log.ts).
    stdio: ["ignore", "pipe", "pipe"],
    env: ollamaServeEnvironment(process.env, variables, contextLength, roots),
  });
  child.stdout?.on("data", (chunk: Buffer) => process.stdout.write(chunk));
  child.stderr?.on("data", (chunk: Buffer) => process.stderr.write(chunk));
  // Unhandled, a failed spawn would stop the gateway; Ollama's start then times out with a reason.
  child.once("error", (error) => console.log(`[codeman] Ollama could not start: ${error.message}`));
  return child;
}

/**
 * Stops an engine: SIGTERM to its process group, which vLLM's engine processes share, then
 * SIGKILL to what is left, so the next start finds the GPU's memory free.
 */
async function stop(child: ChildProcess | undefined): Promise<void> {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  const group = (signal: NodeJS.Signals) => {
    try {
      process.kill(-(child.pid as number), signal);
    } catch {
      child.kill(signal);
    }
  };
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  group("SIGTERM");
  const killed = setTimeout(() => group("SIGKILL"), 30_000);
  await exited;
  clearTimeout(killed);
  try {
    // What is left of the group, such as an engine's process, still holds GPU memory.
    process.kill(-(child.pid as number), "SIGKILL");
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  } catch {
    // The whole group is gone.
  }
}

await main();
