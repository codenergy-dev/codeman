import { type ChildProcess, spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { rootCertificates } from "node:tls";
import { fileURLToPath } from "node:url";
import { E2E } from "../e2e.ts";
import type { InferenceEngine } from "../inference/engine.ts";
import { OLLAMA_URL, ollama } from "../inference/ollama.ts";
import { VLLM_URL, vllm } from "../inference/vllm.ts";
import { startFamily } from "./family.ts";
import { Gateway, gatewayBuild } from "./gateway.ts";
import {
  familyCommand,
  type GeneratorsVariable,
  generatorsVariable,
  generatorVariant,
  gpuMemory,
  nvidiaSmiOutput,
  type PreparedGenerators,
  prepareGenerators,
  servicesSwap,
  vllmSleeps,
} from "./generators.ts";
import { findCommand, listenEverywhere, providerTermination } from "./host.ts";
import {
  expiry,
  FAILURE_GRACE_MS,
  type FitReport,
  fitOptions,
  GATEWAY_PORT,
  ollamaPrimary,
  ollamaServeEnvironment,
  type PodSettings,
  podSettings,
  prepareOllama,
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
  untilVllmServes,
  type VllmFitReport,
  type VllmServer,
  vllmError,
  vllmServeArguments,
  vllmServeEnvironment,
} from "./vllm.ts";

/** The engines the gateway serves, by `CODEMAN_ENGINE`, and the command that starts each. */
const ENGINES: Readonly<Record<string, { engine: InferenceEngine; url: string; command: string }>> =
  {
    ollama: { engine: ollama, url: OLLAMA_URL, command: "ollama" },
    vllm: { engine: vllm, url: VLLM_URL, command: "vllm" },
  };

/**
 * The pod's `CODEMAN_ENGINE` when it serves its generators only (decision 4 of the plan for
 * generators): no engine starts, and the pod serves once its generators do.
 */
const NO_ENGINE = "none";

/** A pod of generators only has no primary to swap out: they take turns among themselves. */
const NO_PRIMARY: Primary = { unload: async () => undefined, load: async () => undefined };

/** Lines of vLLM's output kept for the reasons of a failed start and its auto-fit. */
const KEPT_LINES = 400;

/**
 * The pod's entry point: serves the model through the gateway with the engine its environment
 * names, which its image holds, and terminates the pod when it is no longer useful. Runs as
 * `node gateway.js`, started by the pod's bootstrap (bootstrap.ts) or by Codeman's older images.
 */
async function main(): Promise<void> {
  const settings = podSettings(process.env);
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
  // A pod of generators only reaches no engine: its completions fail upstream.
  const served = generatorsOnly ? ENGINES.ollama : ENGINES[settings.engine];
  if (!served) {
    await terminate(
      `it was created for the engine ${settings.engine}, which the gateway does not serve`,
    );
  }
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
  if (generatorsOnly && !generators) {
    await terminate("it serves generators only, and its environment names none");
  }
  const { engine, url, command } = served as NonNullable<typeof served>;

  const gateway = new Gateway({
    upstream: `${url}/v1`,
    engine,
    adminSha256: settings.adminSha256,
    // The bundle's own file: the bootstrap runs it as `node <file>`, which is this module's URL.
    build: gatewayBuild(fileURLToPath(import.meta.url)),
    log,
  });
  await listenEverywhere((host) => gateway.listen(host, GATEWAY_PORT));
  log(`Gateway listening on port ${GATEWAY_PORT}.`);
  let prepared: Promise<void> | undefined;
  if (generators) {
    // The third stage runs beside the primary's start, and never stops it (generators.ts).
    ({ supervisor, prepared } = startGenerators(generators, gateway, log));
  }
  setInterval(() => {
    // Spent or silent runs stop, alone or all together, and take no more of the pod's time. A
    // pod left without a run waits for the key jobs that end them and read their usage.
    gateway.expireRuns(settings.policy.runIdleMs);
    const reason = expiry(gateway, settings.policy, Date.now());
    if (reason) void terminate(reason);
  }, 15_000).unref();

  if (generatorsOnly) {
    try {
      // The pod serves once its generators do; their failure is the pod's.
      await prepared;
      if (supervisor) supervisor.primary = NO_PRIMARY;
      gateway.ready = true;
      gateway.lastActivity = Date.now();
      log("Ready: the pod serves its generators only.");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      gateway.failure = message;
      log(`Not serving its generators: ${message}`);
      await new Promise((resolve) => setTimeout(resolve, FAILURE_GRACE_MS));
      await terminate(`its generators could not be served: ${message}`);
    }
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
    const { fit, primary } =
      settings.engine === "vllm"
        ? await serveVllm(
            settings,
            gateway,
            log,
            roots,
            (child) => {
              engineProcess = child;
            },
            // Only a group's pod whose services swap puts vLLM to sleep, as the live checks ask.
            generators !== undefined && servicesSwap(process.env) && vllmSleeps(process.env),
          )
        : await serveOllama(settings, gateway, log, roots, (child) => {
            engineProcess = child;
          });
    gateway.fit = fit;
    gateway.contextLength = fit.contextLength;
    // Completions beyond the requests the engine serves at once wait in the gateway's queue, so
    // that each one's processing is measured from its forward.
    gateway.parallel = fit.parallel;
    gateway.ready = true;
    gateway.lastActivity = Date.now();
    if (supervisor) supervisor.primary = primary;
    log("Ready.");
  } catch (error) {
    // The key jobs read why from the gateway's status while they wait for the pod, then
    // terminate it; it terminates itself in a while, should none of them.
    const message = error instanceof Error ? error.message : String(error);
    const reason = `the model could not be served: ${message}`;
    gateway.failure = message;
    log(`Not serving ${settings.model}: ${message}`);
    await new Promise((resolve) => setTimeout(resolve, FAILURE_GRACE_MS));
    await terminate(reason);
  }
}

/**
 * Starts the pod's third stage in the background (generators.ts), and the supervisor that serves
 * the generators once it is done (supervisor.ts). A failure fails the generators alone: the
 * gateway reports it, and the primary goes on.
 */
function startGenerators(
  variable: GeneratorsVariable,
  gateway: Gateway,
  log: (message: string) => void,
): { supervisor: Supervisor; prepared: Promise<void> } {
  const base = process.env[HOME_VARIABLE] || "/tmp/codeman";
  const home = join(base, "generators");
  const supervisor = new Supervisor({
    swaps: servicesSwap(process.env),
    gpuMemory,
    outputs: join(base, "outputs"),
    queue: gateway.primaryQueue,
    log,
  });
  gateway.generators = supervisor;
  const prepare = async (): Promise<PreparedGenerators> => {
    const variant = await generatorVariant(nvidiaSmiOutput);
    log(`Generators: installing ${variant} builds for ${variable.models.join(", ")}.`);
    return prepareGenerators({
      variable,
      home,
      variant,
      // The e2e build's pods reach the fakes (src/e2e.ts); the published build, the internet.
      fetch: E2E?.fetch ?? fetch,
      log,
      step: (text) => {
        supervisor.step = text;
      },
    });
  };
  const started = Date.now();
  const done = prepare().then(
    (prepared) => {
      log(`Generators: ready after ${((Date.now() - started) / 60_000).toFixed(1)} minutes.`);
      const places = {
        home,
        sockets: join(base, "sockets"),
        outputs: join(base, "server-outputs"),
      };
      supervisor.ready(prepared.served, async (family) => {
        await mkdir(places.sockets, { recursive: true, mode: 0o700 });
        await mkdir(places.outputs, { recursive: true, mode: 0o700 });
        return startFamily(family, familyCommand(prepared, family, places), { log });
      });
    },
    (error: unknown) => {
      supervisor.fail(error instanceof Error ? error.message : String(error));
      throw error;
    },
  );
  // Only a pod of generators only waits for them; the others' primary goes on without them.
  done.catch(() => undefined);
  return { supervisor, prepared: done };
}

/** Starts Ollama with the pod's settings, and fits the model to the GPU. */
async function serveOllama(
  settings: PodSettings,
  gateway: Gateway,
  log: (message: string) => void,
  roots: RootsEnvironment,
  running: (child: ChildProcess) => void,
): Promise<{ fit: FitReport; primary: Primary }> {
  const variables = settings.ollama.ok ? settings.ollama.value : {};
  const names = Object.entries(variables).map(([name, value]) => `${name}=${value}`);
  if (names.length > 0) log(`Ollama settings: ${names.join(", ")}.`);
  gateway.ollama = variables;
  let child = serveOllamaProcess(variables, undefined, roots);
  running(child);
  const fit = await prepareOllama(
    {
      url: OLLAMA_URL,
      restart: async (contextLength) => {
        await stop(child);
        child = serveOllamaProcess(variables, contextLength, roots);
        running(child);
      },
    },
    settings.model,
    log,
    fitOptions(variables, settings),
  );
  return { fit, primary: ollamaPrimary({ url: OLLAMA_URL }, settings.model, log) };
}

/** Starts vLLM with the pod's settings, for the requests the pod serves at once. */
async function serveVllm(
  settings: PodSettings,
  gateway: Gateway,
  log: (message: string) => void,
  roots: RootsEnvironment,
  running: (child: ChildProcess) => void,
  sleepMode: boolean,
): Promise<{ fit: VllmFitReport; primary: Primary }> {
  const values = settings.vllm.ok ? settings.vllm.value : {};
  const names = Object.entries(values).map(([key, value]) => `${key}=${value}`);
  log(`vLLM settings: ${names.join(", ")}.`);
  gateway.vllm = values;
  const toolCallParser = values["tool-call-parser"];
  if (!toolCallParser) throw new Error("CODEMAN_VLLM has no `tool-call-parser`.");
  await checkDriverCuda(nvidiaSmiOutput, log);
  let child: ChildProcess | undefined;
  let lines: string[] = [];
  let stopped: string | undefined;
  const configured = Number(values["max-model-len"] ?? "") || undefined;
  const server: VllmServer = {
    url: VLLM_URL,
    start: async (maxModelLen) => {
      await stop(child);
      lines = [];
      stopped = undefined;
      const started = spawn(
        "vllm",
        vllmServeArguments(settings.model, values, maxModelLen, sleepMode),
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
  };
  const fit = await prepareVllm(server, settings.model, log, {
    configured,
    maxNumSeqs: Number(values["max-num-seqs"] ?? "") || 1,
    hint: configured ? undefined : settings.contextHint,
    toolCallParser,
  });
  // Until the live checks decide between sleep mode and a restart (decision 6 of the plan for
  // generators, step 13), a swap stops vLLM, which frees the GPU surely, and starts it again with
  // the context it fitted; with sleep mode, which only the live checks ask for, it sleeps at
  // level 1, its weights in the host's memory, and wakes up.
  if (sleepMode) log("vLLM swaps out by sleeping at level 1.");
  const primary: Primary = sleepMode
    ? {
        unload: () => vllmControl("/sleep?level=1"),
        load: async () => {
          await vllmControl("/wake_up");
          await untilVllmServes(server);
        },
      }
    : {
        unload: () => stop(child),
        load: async () => {
          await server.start(fit.contextLength);
          await untilVllmServes(server);
        },
      };
  return { fit, primary };
}

/** Calls one of vLLM's sleep mode endpoints on the loopback; throws unless it answers 2xx. */
async function vllmControl(path: string): Promise<void> {
  const response = await fetch(`${VLLM_URL}${path}`, {
    method: "POST",
    signal: AbortSignal.timeout(10 * 60_000),
  });
  await response.body?.cancel();
  if (!response.ok) throw new Error(`vLLM answered ${response.status} to ${path}`);
}

/** Starts `ollama serve` on the loopback, keeping models loaded, with the pod's Ollama settings. */
function serveOllamaProcess(
  variables: Readonly<Record<string, string>>,
  contextLength: number | undefined,
  roots: RootsEnvironment,
): ChildProcess {
  const child = spawn("ollama", ["serve"], {
    stdio: "inherit",
    env: ollamaServeEnvironment(process.env, variables, contextLength, roots),
  });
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
