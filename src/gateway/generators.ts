import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, open, readFile, rename, rm, stat, statfs, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, normalize, sep } from "node:path";
import {
  GENERATORS_MANIFEST,
  GENERATORS_MIN_CUDA,
  GENERATORS_PEAK_VARIABLE,
  GENERATORS_SWAP_VARIABLE,
  GENERATORS_VARIABLE,
  type GeneratorLock,
  type GeneratorManifest,
  type GeneratorVariant,
  generatorBytes,
  HOST_MEMORY_VARIABLE,
  type ModelFile,
  parseLock,
  parseManifest,
  VLLM_SWAP_VARIABLE,
} from "../inference/generator-manifest.ts";
import { generatorCaps } from "../inference/generators.ts";
import type { GeneratorKind } from "../kinds.ts";
import { type FamilyCommand, keptLines, outputExcerpt } from "./family.ts";
import {
  cudaFromDriverVersion,
  cudaRefusal,
  driverText,
  driverVersions,
  generatorsDriverCuda,
  gpuMemoryShort,
  HostCudaTooOld,
  type LibcudaReading,
  nvidiaSmiSaid,
} from "./host.ts";
import { generatorServerFiles } from "./server-code.ts";

// The pod's third stage (step 7 of the plan to generate images, video, audio and 3D on pods):
// after the bootstrap's shell and Node.js stages, the gateway reads its generators' manifest; then,
// once a run asks for some kinds (decision 5 of the plan for media stages in teams), it downloads
// what their generators need, checks every file by its SHA-256, and installs it offline, in the
// background, while it serves its primary engine. A failure fails generators alone: the primary
// goes on.

/** What `CODEMAN_GENERATORS` gives a group's pod: the manifest by URL and SHA-256, and its models. */
export interface GeneratorsVariable {
  manifest: { url: string; sha256: string };
  /** The served models and their families' helpers, as `open-key` resolved them. */
  models: string[];
}

/**
 * Whether the pod's services swap (decision 6 of the plan for generators), from
 * `CODEMAN_GENERATORS_SWAP`: `0` when `open-key` found that they coexist; anything else swaps,
 * the safe way, since swapping only costs time.
 */
export const SWAP_VARIABLE = GENERATORS_SWAP_VARIABLE;

const SHA256 = /^[0-9a-f]{64}$/;
/** A model's ID on the Hub, as the generator server takes it. */
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}\/[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/;

/** The pod's generators, from its environment; undefined on a pod without any. Throws when unreadable. */
export function generatorsVariable(
  env: Readonly<Record<string, string | undefined>>,
): GeneratorsVariable | undefined {
  const text = env[GENERATORS_VARIABLE];
  if (!text) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(`${GENERATORS_VARIABLE} is not JSON.`);
  }
  const { manifest, models } = (value ?? {}) as Record<string, unknown>;
  const { url, sha256 } = (manifest ?? {}) as Record<string, unknown>;
  if (
    typeof url !== "string" ||
    !/^https?:\/\//.test(url) ||
    !url.endsWith(`/${GENERATORS_MANIFEST}`) ||
    typeof sha256 !== "string" ||
    !SHA256.test(sha256) ||
    !Array.isArray(models) ||
    models.length === 0 ||
    !models.every((model) => typeof model === "string" && MODEL_ID.test(model))
  ) {
    throw new Error(
      `${GENERATORS_VARIABLE} needs the manifest's URL, ending in ${GENERATORS_MANIFEST}, its SHA-256, and the models.`,
    );
  }
  return { manifest: { url, sha256 }, models: [...new Set(models as string[])] };
}

/** Whether the pod's services swap, from `SWAP_VARIABLE`. */
export function servicesSwap(env: Readonly<Record<string, string | undefined>>): boolean {
  return env[SWAP_VARIABLE] !== "0";
}

/**
 * The GPU memory the primary keeps free for the generators when the services coexist, in bytes,
 * from `GENERATORS_PEAK_VARIABLE`; undefined when unset or not a positive whole number.
 */
export function generatorsPeakBytes(
  env: Readonly<Record<string, string | undefined>>,
): number | undefined {
  const text = env[GENERATORS_PEAK_VARIABLE] ?? "";
  const value = Number(text);
  return /^\d{1,16}$/.test(text) && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/**
 * The host memory the pod asked for, in GB, from `HOST_MEMORY_VARIABLE`; undefined when unset or
 * not a positive whole number.
 */
export function hostMemoryAskGb(
  env: Readonly<Record<string, string | undefined>>,
): number | undefined {
  const text = env[HOST_MEMORY_VARIABLE] ?? "";
  const value = Number(text);
  return /^\d{1,6}$/.test(text) && value > 0 ? value : undefined;
}

/**
 * How the primary starts beside the generators (step 26 of the plan for generators): `undefined`
 * when the services swap, or the pod has no generators; else what it keeps for them, or why it
 * cannot.
 */
export type Beside<R> = undefined | { reserve: R } | { refused: string };

/**
 * Starts the primary, and says whether the services swap. When they coexist, it starts with what
 * it keeps for the generators; when it cannot, or that start fails for its fit, such as a K/V
 * cache below the floor, the gateway swaps instead, and says why: the primary then starts as on a
 * pod that swaps. Any other failure is thrown.
 */
export async function startBeside<R, T>(options: {
  beside: Beside<R>;
  start: (reserve: R | undefined) => Promise<T>;
  /** Whether a start's failure is its fit's, which the whole GPU may cure. */
  fitFailure: (error: unknown) => boolean;
  log: (message: string) => void;
}): Promise<{ served: T; swaps: boolean }> {
  const { beside, start, log } = options;
  if (beside === undefined) return { served: await start(undefined), swaps: true };
  const instead = "the generators swap with the model instead of running beside it";
  if ("refused" in beside) {
    log(`Generators: ${instead}, since ${beside.refused}.`);
    return { served: await start(undefined), swaps: true };
  }
  try {
    return { served: await start(beside.reserve), swaps: false };
  } catch (error) {
    if (!options.fitFailure(error)) throw error;
    const why = error instanceof Error ? error.message : String(error);
    log(`Generators: ${instead}, since the model does not fit beside them: ${why}`);
    return { served: await start(undefined), swaps: true };
  }
}

/**
 * Whether vLLM starts with sleep mode, so that a swap may put it to sleep (level 1) rather than
 * stop it: unless `VLLM_SWAP_VARIABLE` is `restart` (step 19 of the plan for generators).
 */
export function vllmSleeps(env: Readonly<Record<string, string | undefined>>): boolean {
  return env[VLLM_SWAP_VARIABLE] !== "restart";
}

/**
 * A memory figure of the pod's first GPU, in MiB, from `nvidia-smi --query-gpu=<field>`'s first
 * line: `memory.used` or `memory.total`.
 */
export function gpuMemoryUsed(output: string): number | undefined {
  const value = Number(output.split("\n")[0]?.trim());
  return output.trim() !== "" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** The memory in use on the pod's first GPU, in MiB; undefined without `nvidia-smi`. */
export function gpuMemory(): Promise<number | undefined> {
  return gpuQuery("memory.used");
}

/** The pod's first GPU's total memory, in MiB; undefined without `nvidia-smi`. */
export function gpuMemoryTotal(): Promise<number | undefined> {
  return gpuQuery("memory.total");
}

/** A memory figure of the pod's first GPU, in MiB, from `nvidia-smi --query-gpu=<field>`. */
function gpuQuery(field: "memory.used" | "memory.total"): Promise<number | undefined> {
  const run = (file: string) =>
    new Promise<string>((resolve, reject) =>
      execFile(
        file,
        [`--query-gpu=${field}`, "--format=csv,noheader,nounits"],
        { timeout: 10_000 },
        (error, stdout) => (error ? reject(error) : resolve(stdout)),
      ),
    );
  return run("nvidia-smi")
    .catch(() => run("/usr/lib/wsl/lib/nvidia-smi"))
    .then(gpuMemoryUsed, () => undefined);
}

/** A generator the pod serves: a model of the manifest, its kind and its family. */
export interface ServedGenerator {
  model: string;
  kind: GeneratorKind;
  family: string;
  /**
   * The bytes of its files and of its family's helpers on the pod, from the manifest's sizes:
   * what it may hold in the host's memory as it loads (step 19 of the plan for generators).
   */
  bytes?: number | undefined;
}

/** What the third stage installed, for the supervisor to start each family's server with. */
export interface PreparedGenerators {
  variant: GeneratorVariant;
  /** Each prepared family's Python, in its virtual environment. */
  python: Record<string, string>;
  /** The generator server's `main.py`. */
  server: string;
  /** `--models`, `--code` and `--manifest` of the server. */
  models: string;
  code: string;
  manifest: string;
  served: ServedGenerator[];
}

/** The generators the pod serves, from the manifest: helpers left out, each model known. */
export function servedGenerators(
  manifest: GeneratorManifest,
  models: readonly string[],
): ServedGenerator[] {
  const served: ServedGenerator[] = [];
  const sizes = generatorBytes(manifest, models);
  for (const model of models) {
    const entry = manifest.models[model];
    if (!entry) throw new Error(`${model} is not in Codeman's generators manifest.`);
    if (entry.kind === undefined) continue;
    served.push({ model, kind: entry.kind, family: entry.family, bytes: sizes.get(model) });
  }
  if (served.length === 0) throw new Error(`${GENERATORS_VARIABLE} names no generator.`);
  return served;
}

/** A file whose bytes are not the ones the manifest names: it is never used. */
export class TamperedFile extends Error {}

/** The pod's disk cannot hold what the generators need. */
export class DiskFull extends Error {}

/** How the third stage downloads, and where. */
export interface DownloadOptions {
  /** Where everything goes: the bootstrap's working area's `generators/`. */
  home: string;
  fetch?: typeof fetch | undefined;
  log: (message: string) => void;
  /** What the stage is doing, for the gateway's status. */
  step?: (step: string | undefined) => void;
  /** Bytes free on the disk under `home`; the default asks the file system. */
  free?: ((directory: string) => Promise<number>) | undefined;
  /** Waits between a download's tries. */
  retryMs?: number | undefined;
}

/** Runs `command` with `args` in a bare environment; rejects with its output's end when it fails. */
export type Run = (command: string, args: string[], env: Record<string, string>) => Promise<void>;

/** Bytes kept free beside any download, for the installs and the outputs. */
const RESERVE_BYTES = 2 * 2 ** 30;
/** Tries of a download in all; a file with the wrong SHA-256 is never tried again. */
const MAX_TRIES = 20;
/** Tries in a row that add no byte to a download before it fails. */
const IDLE_TRIES = 3;
/** The longest wait between a download's tries. */
const MAX_RETRY_WAIT_MS = 60_000;
/** A download that receives nothing for this long has stalled. */
const STALL_MS = 120_000;

/** What the gateway reads of its generators at its start: the manifest, and what it names. */
export interface GeneratorsCatalog {
  variable: GeneratorsVariable;
  /** `cu130` on a GPU, `cpu` without one (`generatorVariant`). */
  variant: GeneratorVariant;
  manifest: GeneratorManifest;
  /** The manifest's file on the pod, which the generator server checks the code it imports by. */
  manifestFile: string;
  /** Where the families' locks are: beside the manifest, at Codeman's commit. */
  base: string;
  served: ServedGenerator[];
}

/**
 * The third stage's start, at the gateway's: downloads the manifest, checks it against
 * `CODEMAN_GENERATORS`, and checks that it names each model and a lock of the pod's variant for
 * each family. Nothing else downloads before a run asks for it (`GeneratorsPreparation`).
 */
export async function readGeneratorsCatalog(
  options: DownloadOptions & { variable: GeneratorsVariable; variant: GeneratorVariant },
): Promise<GeneratorsCatalog> {
  const { variable, home, variant } = options;
  await rm(home, { recursive: true, force: true });
  await mkdir(join(home, "downloads"), { recursive: true, mode: 0o700 });
  options.step?.("downloading the manifest");
  options.log("Generators: downloading the manifest.");
  const manifestFile = join(home, "manifest.json");
  await download(
    options.fetch ?? fetch,
    variable.manifest.url,
    variable.manifest.sha256,
    manifestFile,
    options,
  );
  const manifest = parseManifest(JSON.parse(await readText(manifestFile)));
  const served = servedGenerators(manifest, variable.models);
  for (const model of variable.models) {
    if (!manifest.models[model]) throw new Error(`${model} is not in the manifest.`);
  }
  for (const family of familiesOf(manifest, variable.models)) {
    const entry = manifest.families[family]?.locks[variant];
    if (!entry || !SHA256.test(entry.sha256)) {
      throw new Error(`The manifest has no ${variant} lock for ${family}.`);
    }
    checkedPath(entry.path);
  }
  options.step?.(undefined);
  return {
    variable,
    variant,
    manifest,
    manifestFile,
    // The locks sit beside the manifest at Codeman's commit, by their paths in the repository.
    base: variable.manifest.url.slice(0, -GENERATORS_MANIFEST.length),
    served,
  };
}

/** The families of `models`, sorted. */
function familiesOf(manifest: GeneratorManifest, models: readonly string[]): string[] {
  return [...new Set(models.map((model) => manifest.models[model]?.family))]
    .filter((family): family is string => family !== undefined)
    .sort();
}

/**
 * Where a generator, a family or Python stands in the pod's preparation: not asked for by any run
 * yet, downloading and installing, ready, or failed for good on this pod.
 */
export type PreparationState = "not requested" | "preparing" | "prepared" | "failed";

/**
 * A failure of the preparation: the pod's, which fails every generator, when neither `family` nor
 * `model` is set; otherwise that family's or that model's alone. `code` marks a cause the callers
 * tell apart: `host-cuda` for the host's driver.
 */
export interface PreparationFailure {
  family?: string | undefined;
  model?: string | undefined;
  reason: string;
  code?: string | undefined;
  /** What was thrown. */
  error?: unknown;
}

export interface PreparationOptions extends DownloadOptions {
  /** Runs a command; the default spawns it, with its output in the pod's log. */
  run?: Run | undefined;
  /** Downloads at once. */
  parallel?: number | undefined;
  /**
   * Runs once Python is installed, before the other files download, with its interpreter: the
   * gateway reads the driver's CUDA with it when the pod's image has no `python3` (step 38 of the
   * plan for generators). What it throws fails the generators, as a `HostCudaTooOld` does.
   */
  installedPython?: ((python: string) => Promise<void>) | undefined;
  /**
   * Checks a family on the GPU once it is installed, before its server may start
   * (`checkGeneratorsGpu`), with what is prepared then; gives why the check failed, which fails
   * the family, or undefined when it passed.
   */
  checkFamily?:
    | ((family: string, prepared: PreparedGenerators) => Promise<string | undefined>)
    | undefined;
  /** Told of each failure, once. */
  failed?: ((failure: PreparationFailure) => void) | undefined;
}

/** A family's or a model's part of the preparation. */
interface Part {
  state: PreparationState;
  /** Settles, never rejects, once the part is prepared or failed. */
  done: Promise<void>;
  settle: () => void;
  failure?: PreparationFailure | undefined;
}

/** A file to download, and the parts it serves. */
interface PartFile {
  url: string;
  sha256: string;
  file: string;
  size?: number | undefined;
  parts: Part[];
}

/** Why a generator cannot be prepared on this pod. */
export class PreparationError extends Error {
  readonly code: string | undefined;
  constructor(failure: PreparationFailure) {
    super(failure.reason);
    this.code = failure.code;
  }
}

/**
 * The third stage, per run (decision 5 of the plan for media stages in teams): what the
 * generators of the kinds a run asks for need, prepared once per pod, in the background. Python
 * first, once, alone: the gateway may read the driver with it before the rest downloads. Then, for
 * each family not asked for yet, its lock for the pod's variant, its wheels, installed offline
 * with `pip --require-hashes --no-deps` in its own environment, and its code; for each model not
 * asked for yet, its files. Every file is checked by its SHA-256, and nothing it downloaded runs
 * before its check. Each family is checked on the GPU before its server may start.
 *
 * One preparation runs at a time, so the disk's check before it counts what it downloads alone.
 * A file whose SHA-256 differs, Python that cannot be installed, or a host whose driver is too old
 * fails every generator; any other failure fails the families and models it concerns alone.
 */
export class GeneratorsPreparation {
  readonly #catalog: GeneratorsCatalog;
  readonly #options: PreparationOptions;
  readonly #families = new Map<string, Part>();
  readonly #models = new Map<string, Part>();
  /** Each prepared family's Python. */
  readonly #pythons: Record<string, string> = {};
  #python: PreparationState = "not requested";
  /** The interpreter, once installed. */
  #interpreter: string | undefined;
  #pod: PreparationFailure | undefined;
  #step: string | undefined;
  #chain: Promise<void> = Promise.resolve();
  #batches = 0;

  constructor(catalog: GeneratorsCatalog, options: PreparationOptions) {
    this.#catalog = catalog;
    this.#options = options;
  }

  /** What is prepared, for the supervisor to start a family's server with. */
  get prepared(): PreparedGenerators {
    const { home } = this.#options;
    return {
      variant: this.#catalog.variant,
      python: { ...this.#pythons },
      server: join(home, "server", "main.py"),
      models: join(home, "models"),
      code: join(home, "code"),
      manifest: this.#catalog.manifestFile,
      served: this.#catalog.served,
    };
  }

  /**
   * Prepares, in the background, what the generators of `kinds` need, unless a run asked for it
   * already; kinds the pod does not serve are left out. Settles once all of it is prepared or failed.
   */
  request(kinds: readonly string[]): Promise<void> {
    return this.#ensure(this.#catalog.served.filter((one) => kinds.includes(one.kind)));
  }

  /** Whether `model`'s generator may run now: its family, its files and its helpers' prepared. */
  isReady(model: string): boolean {
    const generator = this.#catalog.served.find((one) => one.model === model);
    if (!generator || this.#pod) return false;
    return this.#partsOf(generator).every((part) => part?.state === "prepared");
  }

  /**
   * Resolves once `model`'s generator is prepared, and prepares it when no run asked for it yet;
   * rejects with a `PreparationError` that says why it cannot be.
   */
  async ready(model: string): Promise<void> {
    const generator = this.#catalog.served.find((one) => one.model === model);
    if (!generator) throw new Error(`${model} is not served here.`);
    await this.#ensure([generator]);
    if (this.#pod) throw new PreparationError(this.#pod);
    for (const part of this.#partsOf(generator)) {
      if (part?.failure) throw new PreparationError(part.failure);
    }
  }

  /** Where each part stands, for `/admin/status`. */
  status(): Record<string, unknown> {
    const { manifest, variable } = this.#catalog;
    const state = (part: Part | undefined) => part?.state ?? "not requested";
    return {
      ...(this.#step ? { step: this.#step } : {}),
      python: this.#python,
      families: Object.fromEntries(
        familiesOf(manifest, variable.models).map((family) => [
          family,
          state(this.#families.get(family)),
        ]),
      ),
      models: Object.fromEntries(
        [...variable.models].sort().map((model) => [model, state(this.#models.get(model))]),
      ),
    };
  }

  /** A generator's parts: its family, its files and its family's helpers'. */
  #partsOf(generator: ServedGenerator): (Part | undefined)[] {
    return [
      this.#families.get(generator.family),
      ...this.#modelsOf(generator).map((model) => this.#models.get(model)),
    ];
  }

  /** The models a generator needs on the disk: its own, and its family's helpers. */
  #modelsOf(generator: ServedGenerator): string[] {
    const { manifest, variable } = this.#catalog;
    const helpers = variable.models.filter(
      (one) =>
        manifest.models[one]?.kind === undefined &&
        manifest.models[one]?.family === generator.family,
    );
    return [generator.model, ...helpers];
  }

  /** Schedules the parts of `generators` no run asked for yet; settles once all are done. */
  #ensure(generators: readonly ServedGenerator[]): Promise<void> {
    const families = [...new Set(generators.map((one) => one.family))].sort();
    const models = [...new Set(generators.flatMap((one) => this.#modelsOf(one)))].sort();
    const fresh = { families: [] as string[], models: [] as string[] };
    for (const [names, parts, list] of [
      [families, this.#families, fresh.families],
      [models, this.#models, fresh.models],
    ] as const) {
      for (const name of names) {
        if (parts.has(name)) continue;
        let settle = () => {};
        const done = new Promise<void>((resolve) => {
          settle = resolve;
        });
        parts.set(name, { state: "preparing", done, settle });
        list.push(name);
      }
    }
    if (fresh.families.length > 0 || fresh.models.length > 0) {
      this.#chain = this.#chain.then(() => this.#batch(fresh.families, fresh.models));
    }
    const parts = [
      ...families.map((family) => this.#families.get(family)),
      ...models.map((model) => this.#models.get(model)),
    ];
    return Promise.all(parts.map((part) => part?.done)).then(() => undefined);
  }

  /** One preparation: what one run asked for that no run had. Never rejects. */
  async #batch(families: string[], models: string[]): Promise<void> {
    const parts = [
      ...families.map((family) => this.#families.get(family) as Part),
      ...models.map((model) => this.#models.get(model) as Part),
    ];
    try {
      if (!this.#pod) await this.#prepare(families, models);
    } catch (error) {
      this.#failPod(error);
    } finally {
      // Whatever the pod's failure left preparing fails with it.
      for (const part of parts) {
        if (part.state === "preparing" && this.#pod) this.#fail(part, this.#pod);
      }
      this.#setStep(undefined);
    }
  }

  async #prepare(families: string[], models: string[]): Promise<void> {
    const { manifest, variant, base } = this.#catalog;
    const { home, log } = this.#options;
    const fetchFn = this.#options.fetch ?? fetch;
    const run = this.#options.run ?? spawnRun(log);
    const free = this.#options.free ?? freeBytes;
    const started = Date.now();
    const downloads = join(home, "downloads", String(++this.#batches));
    await mkdir(downloads, { recursive: true, mode: 0o700 });
    const family = (name: string) => this.#families.get(name) as Part;
    const model = (name: string) => this.#models.get(name) as Part;
    const names = [...families, ...models].join(", ");
    log(`Generators: a run asked for ${names}.`);

    this.#setStep(`downloading the ${variant} locks of ${families.join(", ")}`);
    const locks = new Map<string, GeneratorLock>();
    for (const name of families) {
      const entry = manifest.families[name]?.locks[variant] as { path: string; sha256: string };
      const file = join(downloads, `${name}-${variant}.json`);
      try {
        await download(
          fetchFn,
          `${base}${checkedPath(entry.path)}`,
          entry.sha256,
          file,
          this.#options,
        );
        const lock = parseLock(JSON.parse(await readText(file)));
        if (lock.family !== name || lock.variant !== variant) {
          throw new TamperedFile(`${entry.path} is not the ${variant} lock of ${name}.`);
        }
        locks.set(name, lock);
      } catch (error) {
        if (error instanceof TamperedFile) throw error;
        this.#fail(family(name), { family: name, reason: `its lock: ${message(error)}`, error });
      }
    }

    // Every file, by where it goes: the wheels, the models' files and the families' code.
    const weights = join(home, "models");
    const code = join(home, "code");
    const files: PartFile[] = [];
    const wheelFiles = new Map<string, PartFile>();
    for (const [name, lock] of locks) {
      for (const one of lock.packages) {
        const known = wheelFiles.get(one.sha256);
        if (known) {
          known.parts.push(family(name));
          continue;
        }
        const wheel = decodeURIComponent(new URL(one.url).pathname.split("/").pop() ?? "");
        if (!/^[\w.+-]+\.whl$/.test(wheel)) throw new Error(`${one.url} does not name a wheel.`);
        const entry = {
          url: one.url,
          sha256: one.sha256,
          file: join(downloads, "wheels", one.sha256.slice(0, 16), wheel),
          parts: [family(name)],
        };
        wheelFiles.set(one.sha256, entry);
        files.push(entry);
      }
    }
    for (const name of models) {
      const entry = manifest.models[name] as GeneratorManifest["models"][string];
      for (const one of entry.files) files.push(placed(one, join(weights, name), model(name)));
    }
    for (const name of locks.keys()) {
      for (const one of manifest.families[name]?.sources ?? []) {
        files.push(placed(one, join(code, name), family(name)));
      }
    }
    const known = files.reduce((total, one) => total + (one.size ?? 0), 0);
    const available = await free(home);
    if (known + RESERVE_BYTES > available) {
      const error = new DiskFull(
        `The files of ${names} take ${gb(known)} GB and the pod's disk has ${gb(available)} GB free: give the pod more disk.`,
      );
      log(`Generators: ${error.message}`);
      for (const name of families)
        this.#fail(family(name), { family: name, reason: error.message, error });
      for (const name of models)
        this.#fail(model(name), { model: name, reason: error.message, error });
      return;
    }

    if (this.#interpreter === undefined) await this.#installPython(run);
    const interpreter = this.#interpreter as string;

    this.#setStep(`downloading ${files.length} files`);
    let done = 0;
    await inParallel(files, this.#options.parallel ?? 4, async (one) => {
      if (one.parts.every((part) => part.state === "failed")) return;
      try {
        await download(fetchFn, one.url, one.sha256, one.file, this.#options);
      } catch (error) {
        if (error instanceof TamperedFile) throw error;
        for (const part of one.parts)
          this.#fail(part, this.#failureOf(part, message(error), error));
      }
      done++;
      if (done % 25 === 0) {
        this.#step = `downloaded ${done} of ${files.length} files`;
        this.#options.step?.(this.#step);
      }
    });
    log(`Generators: checked the SHA-256 of ${done} files.`);
    for (const name of models) this.#prepared(model(name));

    const installed: string[] = [];
    for (const name of locks.keys()) {
      if (family(name).state === "failed") continue;
      this.#setStep(`installing the ${variant} wheels of ${name}`);
      const venv = join(home, "venv", name);
      const lock = locks.get(name) as GeneratorLock;
      try {
        await run(interpreter, ["-I", "-m", "venv", venv], bareEnvironment(home));
        const requirements = join(downloads, `${name}-requirements.txt`);
        await writeFile(
          requirements,
          lock.packages
            .map((one) => `${wheelFiles.get(one.sha256)?.file} --hash=sha256:${one.sha256}\n`)
            .join(""),
        );
        await run(
          join(venv, "bin", "python"),
          [
            "-I",
            "-m",
            "pip",
            "install",
            "--no-index",
            "--no-deps",
            "--require-hashes",
            "--only-binary=:all:",
            "--no-cache-dir",
            "--disable-pip-version-check",
            "--no-input",
            "-q",
            "-r",
            requirements,
          ],
          bareEnvironment(home),
        );
      } catch (error) {
        this.#fail(family(name), { family: name, reason: `its install: ${message(error)}`, error });
        continue;
      }
      // Checked on the GPU before its server may start (decision 28 of the plan for generators).
      this.#setStep(`checking the ${name} family's GPU`);
      const python = join(venv, "bin", "python");
      const prepared = this.prepared;
      const failure = await this.#options.checkFamily?.(name, {
        ...prepared,
        python: { ...prepared.python, [name]: python },
      });
      if (failure !== undefined) {
        this.#fail(family(name), { family: name, reason: failure });
        continue;
      }
      this.#pythons[name] = python;
      installed.push(name);
    }
    // The wheels go once installed.
    await rm(downloads, { recursive: true, force: true });
    for (const name of installed) this.#prepared(family(name));
    log(
      `Generators: prepared what a run asked for (${names}) after ${((Date.now() - started) / 60_000).toFixed(1)} minutes.`,
    );
  }

  /** Python, downloaded alone, checked, unpacked; then the server's code, from the gateway. */
  async #installPython(run: Run): Promise<void> {
    const { home } = this.#options;
    const { manifest } = this.#catalog;
    this.#python = "preparing";
    this.#setStep("downloading Python");
    const archive = join(home, "downloads", "python.tar.gz");
    await download(
      this.#options.fetch ?? fetch,
      manifest.python.url,
      manifest.python.sha256,
      archive,
      this.#options,
    );
    this.#setStep("installing Python");
    const runtime = join(home, "python");
    await mkdir(runtime, { recursive: true });
    // python-build-standalone's `install_only` archives hold `python/`.
    await run("tar", ["-xzf", archive, "-C", home, "--no-same-owner"], bareEnvironment(home));
    await rm(archive);
    const interpreter = join(runtime, "bin", "python3");
    await this.#options.installedPython?.(interpreter);
    // The server's code travels inside the gateway, which the bootstrap checked.
    const server = join(home, "server");
    for (const [path, content] of Object.entries(generatorServerFiles())) {
      const file = join(server, checkedPath(path));
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, content, { mode: 0o644 });
    }
    this.#interpreter = interpreter;
    this.#python = "prepared";
  }

  #setStep(step: string | undefined): void {
    this.#step = step;
    this.#options.step?.(step);
    if (step) this.#options.log(`Generators: ${step}.`);
  }

  /** A part's failure, by whether it is a family's or a model's. */
  #failureOf(part: Part, reason: string, error: unknown): PreparationFailure {
    for (const [family, one] of this.#families) {
      if (one === part) return { family, reason, error };
    }
    for (const [model, one] of this.#models) {
      if (one === part) return { model, reason, error };
    }
    return { reason, error };
  }

  #prepared(part: Part): void {
    if (part.state !== "preparing") return;
    part.state = "prepared";
    part.settle();
  }

  #fail(part: Part, failure: PreparationFailure): void {
    if (part.state !== "preparing") return;
    part.state = "failed";
    part.failure = failure;
    part.settle();
    // The pod's failure is told once, by `#failPod`.
    if (failure !== this.#pod) this.#options.failed?.(failure);
  }

  /** Every generator fails, for what the whole pod shares: Python, the driver, a tampered file. */
  #failPod(error: unknown): void {
    if (this.#pod) return;
    if (this.#python === "preparing") this.#python = "failed";
    this.#pod = {
      reason: message(error),
      code: error instanceof HostCudaTooOld ? error.code : undefined,
      error,
    };
    this.#options.failed?.(this.#pod);
    for (const part of [...this.#families.values(), ...this.#models.values()]) {
      this.#fail(part, this.#pod);
    }
  }
}

/** A path of the manifest, relative and inside its directory, or an error. */
function checkedPath(path: string): string {
  const clean = normalize(path);
  if (isAbsolute(clean) || clean === ".." || clean.startsWith(`..${sep}`) || clean !== path) {
    throw new Error(`The manifest names a path outside its directory: ${path}.`);
  }
  return clean;
}

function placed(one: ModelFile, directory: string, part: Part): PartFile {
  return {
    url: one.url,
    sha256: one.sha256,
    file: join(directory, checkedPath(one.path)),
    size: one.size,
    parts: [part],
  };
}

/**
 * Downloads `url` to `file`, hashing as it writes, and keeps it only when its SHA-256 is
 * `sha256`. A try that breaks keeps the bytes written, and the next asks the rest with `Range`;
 * a server that answers another range, or the whole file, starts it again. The download fails
 * after `IDLE_TRIES` tries in a row that add no byte, or `MAX_TRIES` in all. A file with other
 * bytes throws `TamperedFile` at once. Checks that the disk keeps room for what is left first.
 */
export async function download(
  fetchFn: typeof fetch,
  url: string,
  sha256: string,
  file: string,
  options: Pick<DownloadOptions, "free" | "retryMs" | "log">,
): Promise<void> {
  const free = options.free ?? freeBytes;
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const partial = `${file}.${randomBytes(4).toString("hex")}.part`;
  // `partial` holds exactly `kept` bytes, and `hash` has seen exactly those.
  let kept = 0;
  let hash = createHash("sha256");
  let total: number | undefined;
  const restart = async () => {
    kept = 0;
    hash = createHash("sha256");
    await rm(partial, { force: true });
  };
  let lastError: unknown;
  let idle = 0;
  for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
    let added = 0;
    const stall = new AbortController();
    let timer = setTimeout(() => stall.abort(), STALL_MS);
    try {
      const asked = kept;
      const response = await fetchFn(url, {
        redirect: "follow",
        signal: stall.signal,
        ...(asked > 0 ? { headers: { Range: `bytes=${asked}-` } } : {}),
      });
      const contentRange = response.headers.get("content-range");
      if (
        response.status === 416 ||
        (response.status === 206 && contentRangeStart(contentRange) !== asked)
      ) {
        await response.body?.cancel().catch(() => {});
        await restart();
        throw new Error(
          `it answered ${response.status} ${contentRange ?? "without Content-Range"} to bytes=${asked}-`,
        );
      }
      if (!response.ok || !response.body) throw new Error(`it answered ${response.status}`);
      // A 200 sends the whole file, whatever was asked.
      if (response.status !== 206 && kept > 0) await restart();
      const length = Number(response.headers.get("content-length") ?? "");
      const known = Number.isFinite(length) && length > 0;
      total =
        response.status === 206
          ? (contentRangeTotal(contentRange) ?? total)
          : known
            ? length
            : undefined;
      if (known) {
        const available = await free(dirname(file));
        if (length + RESERVE_BYTES > available) {
          await response.body.cancel().catch(() => {});
          throw new DiskFull(
            `${url} takes ${gb(length)} GB and the pod's disk has ${gb(available)} GB free: give the pod more disk.`,
          );
        }
      }
      const out = await open(partial, kept > 0 ? "r+" : "w", 0o600);
      try {
        for await (const chunk of response.body as AsyncIterable<Uint8Array>) {
          clearTimeout(timer);
          timer = setTimeout(() => stall.abort(), STALL_MS);
          // Written whole before it is hashed and counted: a chunk is in both or in neither.
          for (let offset = 0; offset < chunk.length; ) {
            const { bytesWritten } = await out.write(
              chunk,
              offset,
              chunk.length - offset,
              kept + offset,
            );
            offset += bytesWritten;
          }
          hash.update(chunk);
          kept += chunk.length;
          added += chunk.length;
        }
      } finally {
        await out.close();
      }
      const actual = hash.digest("hex");
      if (actual !== sha256) {
        throw new TamperedFile(`Refused ${url}: its SHA-256 is ${actual}, not ${sha256}.`);
      }
      await rename(partial, file);
      return;
    } catch (error) {
      if (error instanceof TamperedFile || error instanceof DiskFull) {
        await rm(partial, { force: true });
        throw error;
      }
      lastError = stall.signal.aborted ? new Error("it stalled") : error;
      // Bytes on disk that the count does not know of: the file starts again.
      if (kept > 0 && (await fileSize(partial)) !== kept) await restart();
      idle = added > 0 ? 0 : idle + 1;
      if (idle >= IDLE_TRIES || attempt === MAX_TRIES) break;
      options.log(
        kept > 0
          ? `Generators: downloading ${url} failed at ${progress(kept, total)} (${message(lastError)}); trying again from there.`
          : `Generators: downloading ${url} failed (${message(lastError)}); trying again.`,
      );
      const wait = (options.retryMs ?? 5_000) * Math.max(1, idle);
      await new Promise((resolve) => setTimeout(resolve, Math.min(wait, MAX_RETRY_WAIT_MS)));
    } finally {
      clearTimeout(timer);
    }
  }
  await rm(partial, { force: true });
  throw new Error(`Could not download ${url}: ${message(lastError)}.`);
}

/** Where a `Content-Range` such as `bytes 100-199/200` starts, or `undefined` when malformed. */
function contentRangeStart(header: string | null): number | undefined {
  const match = /^bytes (\d+)-(\d+)\/(\d+|\*)$/.exec(header?.trim() ?? "");
  if (!match || Number(match[2]) < Number(match[1])) return undefined;
  return Number(match[1]);
}

/** The whole file's length in a `Content-Range`, when it says. */
function contentRangeTotal(header: string | null): number | undefined {
  const match = /\/(\d+)$/.exec(header?.trim() ?? "");
  return match ? Number(match[1]) : undefined;
}

/** The size of `file`, or -1 when it is not there. */
async function fileSize(file: string): Promise<number> {
  try {
    return (await stat(file)).size;
  } catch {
    return -1;
  }
}

/** How far a download got: "1.2 of 2.3 GB", or in MB below a GB. */
function progress(done: number, total: number | undefined): string {
  const unit = (total ?? done) < 1e9 ? { name: "MB", size: 1e6 } : { name: "GB", size: 1e9 };
  const amount = (bytes: number) => (bytes / unit.size).toFixed(1);
  return total
    ? `${amount(done)} of ${amount(total)} ${unit.name}`
    : `${amount(done)} ${unit.name}`;
}

/** Runs `task` on each item, `parallel` at once; the first failure stops the rest from starting. */
async function inParallel<T>(
  items: readonly T[],
  parallel: number,
  task: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (!failed && next < items.length) {
      const item = items[next++] as T;
      try {
        await task(item);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  const results = await Promise.allSettled(
    Array.from({ length: Math.min(parallel, items.length) }, worker),
  );
  const rejected = results.find((result) => result.status === "rejected");
  if (rejected) throw (rejected as PromiseRejectedResult).reason;
}

/** Bytes free for the pod's user under `directory`. */
async function freeBytes(directory: string): Promise<number> {
  const stats = await statfs(directory);
  return stats.bavail * stats.bsize;
}

function readText(file: string): Promise<string> {
  return readFile(file, "utf8");
}

/**
 * The environment of Python, pip and the generator server: no variable of the pod's own, whose
 * environment holds its provider's key, only what finding programs and libraries needs.
 */
export function bareEnvironment(
  home: string,
  base: Readonly<Record<string, string | undefined>> = process.env,
): Record<string, string> {
  const kept = ["PATH", "LANG", "LC_ALL", "TZ", "LD_LIBRARY_PATH", "CUDA_VISIBLE_DEVICES"];
  const env: Record<string, string> = { HOME: home, PYTHONDONTWRITEBYTECODE: "1" };
  for (const name of kept) {
    const value = base[name];
    if (value) env[name] = value;
  }
  for (const [name, value] of Object.entries(base)) {
    if (value && name.startsWith("NVIDIA_")) env[name] = value;
  }
  env.PATH ??= "/usr/local/bin:/usr/bin:/bin";
  return env;
}

/**
 * PyTorch's allocator setting for the generators on a GPU (decision 40 of the plan for generators):
 * one region per stream that grows and gives back its free pages, instead of a segment per
 * request, whose pieces a cap leaves too small for a large block
 * (docs/web/pytorch/c10-cuda-cudacachingallocator-cpp-at-v2-14-1.md).
 */
export const ALLOCATOR_VARIABLE = "PYTORCH_ALLOC_CONF";
export const EXPANDABLE_SEGMENTS = "expandable_segments:True";

/**
 * A family's environment on a GPU: the bare one, with `EXPANDABLE_SEGMENTS` when its GPU check
 * found that they work on the host (`checkGeneratorsGpu`).
 */
export function familyEnvironment(home: string, expandable: boolean): Record<string, string> {
  return {
    ...bareEnvironment(home),
    ...(expandable ? { [ALLOCATOR_VARIABLE]: EXPANDABLE_SEGMENTS } : {}),
  };
}

/** Runs a command, its output in the pod's log, and rejects with its last lines when it fails. */
function spawnRun(log: (message: string) => void): Run {
  return (command, args, env) =>
    new Promise((resolve, reject) => {
      const child = spawn(command, args, { env, stdio: ["ignore", "pipe", "pipe"] });
      let tail = "";
      const keep = (chunk: Buffer) => {
        process.stdout.write(chunk);
        tail = (tail + chunk.toString("utf8")).slice(-2000);
      };
      child.stdout.on("data", keep);
      child.stderr.on("data", keep);
      child.once("error", reject);
      child.once("exit", (code, signal) => {
        if (code === 0) resolve();
        else {
          const last = tail.trim().split("\n").slice(-5).join(" / ");
          log(`Generators: ${command} failed.`);
          reject(
            new Error(
              `${command.split("/").pop()} exited with ${signal ?? `code ${code}`}: ${last}`,
            ),
          );
        }
      });
    });
}

/**
 * The variant of the pod's torch: `cu130` when the GPU's driver supports CUDA 13.0 or newer,
 * which PyTorch's CUDA 13.0 builds need (decision 31 of the plan for generators); `cpu` when the pod has no `nvidia-smi`. A GPU whose
 * driver is older throws a `HostCudaTooOld`, which names both versions and blames the host
 * (decision 20 of the plan for generators): its generators would run on the CPU, unseen. The
 * driver's version is `libcuda`'s, when `libcuda` gives the reading, else `nvidia-smi`'s
 * (`generatorsCudaRefusal`).
 */
export async function generatorVariant(
  read: () => Promise<string>,
  libcuda?: () => Promise<LibcudaReading | undefined>,
): Promise<GeneratorVariant> {
  let output: string;
  try {
    output = await read();
  } catch {
    return "cpu";
  }
  const refusal = generatorsCudaRefusal(output, await libcuda?.());
  if (refusal) throw refusal;
  return "cu130";
}

/**
 * The refusal of a host whose driver's CUDA is older than the generators' torch needs, from
 * `libcuda`'s version, which is what the CUDA runtime sees, else from `nvidia-smi`'s `output`
 * (step 38 of the plan for generators); undefined when it is new enough, or neither gave one.
 */
export function generatorsCudaRefusal(
  output: string,
  libcuda: LibcudaReading | undefined,
): HostCudaTooOld | undefined {
  const version = generatorsDriverCuda(output, libcuda);
  return version === undefined
    ? undefined
    : cudaRefusal(version, GENERATORS_MIN_CUDA, "the generators' torch");
}

/** How long the probe of `libcuda` may take: Python's start, the library's load and `cuInit`. */
export const LIBCUDA_PROBE_MS = 30_000;

/**
 * The probe of `libcuda` (step 38 of the plan for generators), in Python with `ctypes` only, no
 * torch: it loads `libcuda.so.1` as the CUDA runtime would, prints the paths its process mapped,
 * then `cuDriverGetVersion`'s number, then `cuInit(0)`'s result, each on a line of its own as
 * `libcuda.<key>=<value>`, at once, so that a crash in `cuInit` leaves the version printed. A
 * library that does not load, or a `CUresult` other than 0, is printed as `libcuda.error`.
 */
export const LIBCUDA_PROBE_CODE = `import ctypes, os, sys
def say(key, value):
    print(f"libcuda.{key}={value}", flush=True)
try:
    cuda = ctypes.CDLL("libcuda.so.1")
except OSError as error:
    say("error", f"libcuda.so.1 could not be loaded: {error}")
    sys.exit(0)
try:
    with open("/proc/self/maps") as maps:
        seen = []
        for line in maps:
            fields = line.split(None, 5)
            path = fields[5].strip() if len(fields) == 6 else ""
            if os.path.basename(path).startswith("libcuda.so") and path not in seen:
                seen.append(path)
                say("path", path)
except OSError:
    pass
def name(result):
    text = ctypes.c_char_p()
    try:
        if cuda.cuGetErrorName(result, ctypes.byref(text)) == 0 and text.value:
            return f"{text.value.decode()} ({result})"
    except Exception:
        pass
    return str(result)
version = ctypes.c_int(0)
result = cuda.cuDriverGetVersion(ctypes.byref(version))
if result != 0:
    say("error", f"cuDriverGetVersion returned {name(result)}")
else:
    say("version", version.value)
result = cuda.cuInit(0)
say("init", "ok" if result == 0 else name(result))
`;

/** The most of a probe's error kept. */
const PROBE_ERROR_CHARS = 200;

/**
 * Reads the driver's CUDA version through `libcuda` with `python`, as a process of its own that
 * a crash or a hang cannot take the gateway with: `LIBCUDA_PROBE_CODE`, isolated as the
 * generators' Python runs, in their bare environment, killed after `LIBCUDA_PROBE_MS`. Never
 * rejects: what failed is in the reading's `error`.
 */
export async function probeLibcuda(
  python: string,
  options: { home: string; run?: CheckRun | undefined; timeoutMs?: number | undefined },
): Promise<LibcudaReading> {
  const timeoutMs = options.timeoutMs ?? LIBCUDA_PROBE_MS;
  const end = await (options.run ?? spawnCheck)(
    python,
    [...PYTHON_ISOLATED, "-c", LIBCUDA_PROBE_CODE],
    bareEnvironment(options.home),
    timeoutMs,
  );
  return libcudaReading(end, timeoutMs);
}

/** The probe's reading, from its printed lines and its end. */
export function libcudaReading(end: CheckEnd, timeoutMs: number): LibcudaReading {
  const printed = new Map<string, string[]>();
  for (const line of end.stdout.split("\n")) {
    const match = /^libcuda\.(\w+)=(.*)$/.exec(line.trim());
    if (match)
      printed.set(match[1] as string, [
        ...(printed.get(match[1] as string) ?? []),
        match[2] as string,
      ]);
  }
  const paths = [...new Set(printed.get("path") ?? [])].filter((path) => path !== "");
  const version = cudaFromDriverVersion(Number(printed.get("version")?.[0] ?? ""));
  const init = printed.get("init")?.[0];
  const ended = end.timedOut
    ? `the probe did not end within ${timeoutMs / 1000} s`
    : end.error !== undefined
      ? `the probe could not start (${end.error})`
      : end.code !== 0
        ? `the probe exited with ${end.signal ?? `code ${end.code}`}`
        : undefined;
  const error =
    printed.get("error")?.[0] ??
    (init !== undefined && init !== "ok" ? `cuInit returned ${init}` : undefined) ??
    (ended && version !== undefined && init === undefined
      ? `cuInit did not return: ${ended}`
      : ended) ??
    (version === undefined ? "the probe printed no version" : undefined);
  return {
    ...(version === undefined ? {} : { version }),
    paths,
    ...(error === undefined
      ? {}
      : {
          error:
            error.length > PROBE_ERROR_CHARS ? `${error.slice(0, PROBE_ERROR_CHARS - 1)}…` : error,
        }),
  };
}

/** `nvidia-smi`'s output, as the gateway reads it for vLLM too. */
export function nvidiaSmiOutput(): Promise<string> {
  const run = (file: string) =>
    new Promise<string>((resolve, reject) =>
      execFile(file, { timeout: 30_000 }, (error, stdout) =>
        error ? reject(error) : resolve(stdout),
      ),
    );
  // A failed WSL fallback keeps the first error, which says why `nvidia-smi` failed.
  return run("nvidia-smi").catch((error: unknown) =>
    run("/usr/lib/wsl/lib/nvidia-smi").catch(() => {
      throw error;
    }),
  );
}

/**
 * How the gateway runs a family's Python, for its server and its GPU check: isolated, and with
 * `faulthandler` on, which `-I` would not turn on from `PYTHONFAULTHANDLER`.
 */
const PYTHON_ISOLATED = ["-X", "faulthandler", "-I"];

/**
 * How the supervisor starts a family's generator server (docs/inference/generator-server.md):
 * the family's Python, isolated, on a Unix socket in `sockets`, offline, with the code checked
 * against the manifest, on the device of the pod's variant, in a bare environment.
 */
export function familyCommand(
  prepared: PreparedGenerators,
  family: string,
  places: { home: string; sockets: string; outputs: string },
  /** Kinds the server serves with its fake model: the e2e build's music only (src/e2e.ts). */
  fakes: readonly string[] = [],
  /** The most PyTorch may reserve on the GPU, in bytes: side by side only (`generatorCaps`). */
  gpuCapBytes?: number | undefined,
  /** Whether PyTorch's allocator runs with expandable segments, as the GPU check found. */
  expandable = false,
): FamilyCommand {
  const python = prepared.python[family];
  if (!python) throw new Error(`The pod has no ${family} generators.`);
  const socket = join(places.sockets, `${family}.sock`);
  const served = prepared.served.filter((one) => one.family === family);
  const faked = fakes.filter((kind) => served.some((one) => one.kind === kind));
  return {
    command: python,
    // `-X faulthandler`, since `-I` ignores `PYTHONFAULTHANDLER`: a crash prints each thread's
    // stack to its standard error.
    args: [
      ...PYTHON_ISOLATED,
      prepared.server,
      "--family",
      family,
      "--models",
      prepared.models,
      ...served.flatMap((one) => ["--serve", `${one.kind}:${one.model}`]),
      ...faked.flatMap((kind) => ["--fake", kind]),
      "--listen",
      `unix:${socket}`,
      "--code",
      prepared.code,
      "--manifest",
      prepared.manifest,
      "--device",
      prepared.variant === "cu130" ? "cuda" : "cpu",
      ...(prepared.variant === "cu130" && gpuCapBytes !== undefined
        ? ["--gpu-cap-bytes", String(gpuCapBytes)]
        : []),
      "--outputs",
      places.outputs,
    ],
    env: familyEnvironment(places.home, prepared.variant === "cu130" && expandable),
    socket,
  };
}

/**
 * The most PyTorch may reserve in a family's process, in bytes (`generatorCaps`): only beside a
 * primary, whose engine keeps `keptBytes` free for the generators (`generatorsPeakBytes`). None
 * when the services swap, nor on a pod of generators only, where nothing else asks the GPU for
 * memory while a job runs (step 50 of the plan for generators).
 */
export function familyGpuCap(
  served: readonly ServedGenerator[],
  family: string,
  pod: { swaps: boolean; keptBytes: number | undefined },
): number | undefined {
  if (pod.swaps || !pod.keptBytes) return undefined;
  return generatorCaps({ generators: served, keptBytes: pod.keptBytes }).get(family);
}

/** How long a family's GPU check may take: torch's import and CUDA's start. */
export const GPU_CHECK_MS = 120_000;

/**
 * The GPU check's Python (step 34 of the plan for generators): a tiny CUDA operation and a block
 * of 64 MiB, large enough for the allocator's large pool, then torch's version, its CUDA version,
 * the GPU's name and whether that block's segment is expandable (decision 40), tab-separated:
 * PyTorch runs without, with a warning, where its platform does not support them.
 */
export const GPU_CHECK_CODE = String.raw`import torch; torch.zeros(1, device="cuda"); torch.cuda.synchronize(); block = torch.empty(64 << 20, dtype=torch.uint8, device="cuda"); torch.cuda.synchronize(); grows = any(one.get("is_expandable") for one in torch.cuda.memory_snapshot(include_traces=False)); print(torch.__version__, torch.version.cuda, torch.cuda.get_device_name(0), "expandable" if grows else "fixed", sep="\t")`;

/** How a GPU check ended. */
export interface CheckEnd {
  /** Its exit code; null when a signal ended it, or it timed out or could not start. */
  code: number | null;
  signal: NodeJS.Signals | null;
  /** Whether it outlived its time, and was killed. */
  timedOut: boolean;
  /** Why it could not start, when it could not. */
  error?: string | undefined;
  /** Its standard output. */
  stdout: string;
  /** Its output's last lines that are not empty, with a dump of `faulthandler` whole (`keptLines`). */
  lines: string[];
}

/** Runs a check: `command` with `args` in `env`, killed after `timeoutMs`. Never rejects. */
export type CheckRun = (
  command: string,
  args: string[],
  env: Record<string, string>,
  timeoutMs: number,
) => Promise<CheckEnd>;

/**
 * Runs each family's Python on the GPU once, one family after the other, isolated as its server
 * (decision 28 of the plan for generators): only on a `cu130` pod, after the third stage and
 * before any server starts, beside the primary engine, which holds the GPU then. Logs each
 * result, and gives the families whose check failed, crashed or timed out, each with why, which
 * names the exit or signal, the driver as `nvidia-smi` and `libcuda` gave it (`driver`, as
 * `driverText` and `libcudaText` in host.ts say it) and the check's last lines; the supervisor
 * then retires them.
 *
 * `expandable` holds, by family, whether its allocator runs with expandable segments (decision 40):
 * a family it does not name is checked with them first, and again without when that fails; one
 * that passes is recorded, with them only when the check's block got an expandable segment. A
 * family it names is checked in that mode alone, as after a job's CUDA error.
 */
export async function checkGeneratorsGpu(
  prepared: PreparedGenerators,
  options: {
    home: string;
    driver: string;
    log: (message: string) => void;
    run?: CheckRun | undefined;
    timeoutMs?: number | undefined;
    /**
     * What else to log once when a family's check failed: the `libcuda` the engine mapped and
     * what `nvidia-smi` printed (`gpuCheckContext` in host.ts; step 38).
     */
    context?: (() => Promise<string[]>) | undefined;
    expandable?: Map<string, boolean> | undefined;
  },
): Promise<Map<string, string>> {
  const failures = new Map<string, string>();
  if (prepared.variant !== "cu130") return failures;
  const run = options.run ?? spawnCheck;
  const timeoutMs = options.timeoutMs ?? GPU_CHECK_MS;
  const families = [...new Set(prepared.served.map((one) => one.family))].sort();
  for (const family of families) {
    const python = prepared.python[family];
    if (!python) continue;
    const known = options.expandable?.get(family);
    const check = (expandable: boolean) =>
      run(
        python,
        [...PYTHON_ISOLATED, "-c", GPU_CHECK_CODE],
        familyEnvironment(options.home, expandable),
        timeoutMs,
      );
    let end = await check(known ?? true);
    let expandable = known ?? true;
    if (known === undefined && !passed(end)) {
      options.log(
        `Generators: the ${family} family's GPU check failed with expandable segments; it runs again without them.`,
      );
      expandable = false;
      end = await check(false);
    }
    if (passed(end)) {
      const last = end.stdout.trim().split("\n").at(-1)?.trim() ?? "";
      const [torch, cuda, gpu, segments] = last.split("\t");
      const grows = expandable && segments === "expandable";
      options.expandable?.set(family, grows);
      const allocator = grows
        ? " Its allocator grows one region per stream (expandable segments)."
        : expandable && segments === "fixed"
          ? " PyTorch does not support expandable segments here: it runs without them."
          : "";
      options.log(
        torch && cuda && gpu
          ? `Generators: the ${family} family's torch ${torch} (CUDA ${cuda}) runs on the GPU ${gpu}.${allocator}`
          : `Generators: the ${family} family's GPU check passed${last ? `: ${last}` : "."}${allocator}`,
      );
      continue;
    }
    const how = end.timedOut
      ? `did not end within ${timeoutMs / 1000} s`
      : end.error !== undefined
        ? `could not start (${end.error})`
        : `exited with ${end.signal ?? `code ${end.code}`}`;
    const excerpt = outputExcerpt(end.lines);
    const failure = `its GPU check ${how} (nvidia-smi: ${options.driver})${excerpt ? `: ${excerpt}` : "."}`;
    options.log(`Generators: the ${family} family's GPU check failed.`);
    failures.set(family, failure);
  }
  if (failures.size > 0 && options.context) {
    const lines = await options
      .context()
      .catch((error: unknown) => [
        `could not read what the engine and nvidia-smi say: ${message(error)}`,
      ]);
    for (const line of lines) options.log(`Generators: ${line}`);
  }
  return failures;
}

/** Whether a GPU check passed. */
function passed(end: CheckEnd): boolean {
  return end.code === 0 && !end.timedOut;
}

/** How long `nvidia-smi` may take to say what it sees after a job's CUDA error. */
const SMI_MS = 30_000;

/**
 * Asks the GPU again after a job of `family` failed with a CUDA error (decision 34 of the plan for
 * generators): runs the family's GPU check once, in a new process, and logs what `nvidia-smi` says
 * now, whatever the check gives. Resolves with why the check failed, or undefined when it passed.
 * A check that finds no GPU memory left, which another service may hold, says nothing of the host.
 */
export async function recheckGeneratorsGpu(
  prepared: PreparedGenerators,
  family: string,
  options: {
    home: string;
    log: (message: string) => void;
    /** Reads `nvidia-smi` now, never an earlier answer. */
    smi?: (() => Promise<string>) | undefined;
    smiMs?: number | undefined;
    run?: CheckRun | undefined;
    /** Each family's allocator mode, from its first check (`checkGeneratorsGpu`). */
    expandable?: Map<string, boolean> | undefined;
  },
): Promise<string | undefined> {
  const { home, log, run, expandable } = options;
  const smiMs = options.smiMs ?? SMI_MS;
  let timer: NodeJS.Timeout | undefined;
  // A process stuck in the driver may outlive its own timeout's signal.
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer within ${smiMs / 1000} s`)), smiMs);
  });
  const said = await Promise.race([(options.smi ?? nvidiaSmiOutput)(), late])
    .then(
      (text) => ({ text }),
      (error: unknown) => ({ error: message(error) }),
    )
    .finally(() => clearTimeout(timer));
  log(`Generators: after a job's CUDA error, ${nvidiaSmiSaid(said)}`);
  const served = prepared.served.filter((one) => one.family === family);
  const failures = await checkGeneratorsGpu(
    { ...prepared, served },
    {
      home,
      log,
      run,
      expandable,
      driver: "text" in said ? driverText(driverVersions(said.text)) : "failed",
    },
  );
  const failure = failures.get(family);
  if (failure === undefined || !gpuMemoryShort(failure)) return failure;
  log(`Generators: the ${family} family's GPU check found no GPU memory left: ${failure}`);
  return undefined;
}

/** Lines of a check's output kept for its failure. */
const CHECK_LINES = 40;
/** How long a killed check may take to end: one stuck in the driver may never. */
const CHECK_END_MS = 5_000;
/** The most of a check's standard output kept, for its result. */
const CHECK_STDOUT_CHARS = 4096;

/**
 * Runs a check in its own process group, its output in the pod's log, and kills the group once
 * `timeoutMs` passes; it resolves soon after, even if the process does not end.
 */
export const spawnCheck: CheckRun = (command, args, env, timeoutMs) =>
  new Promise((resolve) => {
    let lines: string[] = [];
    let stdout = "";
    let timedOut = false;
    const child = spawn(command, args, { env, stdio: ["ignore", "pipe", "pipe"], detached: true });
    const keep = (stream: NodeJS.ReadableStream, out: boolean) => {
      let rest = "";
      stream.on("data", (chunk: Buffer) => {
        process.stdout.write(chunk);
        const text = chunk.toString("utf8");
        if (out) stdout = (stdout + text).slice(-CHECK_STDOUT_CHARS);
        const parts = (rest + text).split("\n");
        rest = parts.pop() ?? "";
        lines = keptLines(lines, parts, CHECK_LINES);
      });
      stream.on("end", () => {
        if (rest !== "") lines = keptLines(lines, [rest], CHECK_LINES);
        rest = "";
      });
    };
    keep(child.stdout, true);
    keep(child.stderr, false);
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-(child.pid as number), "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
      setTimeout(
        () => resolve({ code: null, signal: null, timedOut, stdout, lines: kept() }),
        CHECK_END_MS,
      ).unref();
    }, timeoutMs);
    const kept = () => lines.filter((line) => line.trim() !== "");
    child.once("error", (error) => {
      clearTimeout(timer);
      resolve({ code: null, signal: null, timedOut, error: error.message, stdout, lines: kept() });
    });
    // Once its pipes closed, with its last lines.
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ code: timedOut ? null : code, signal, timedOut, stdout, lines: kept() });
    });
  });

function gb(bytes: number): string {
  return (bytes / 1e9).toFixed(1);
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
