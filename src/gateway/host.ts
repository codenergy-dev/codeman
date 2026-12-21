import { constants } from "node:fs";
import { access, readdir, readFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { E2E } from "../e2e.ts";
import { compareCuda } from "../inference/gpu.ts";
import { Runpod } from "../inference/runpod.ts";

/**
 * How a pod asks its provider to terminate it, from what the provider put in its environment:
 * Runpod gives each pod its ID and a key that may terminate it. Undefined on a provider that gives
 * none, such as Salad, whose only key reaches the whole account: the pod then ends by exiting,
 * which stops its container (decision 4 of the plan for Salad pods).
 */
export function providerTermination(
  env: Record<string, string | undefined>,
  runpod: (key: string) => Pick<Runpod, "pods"> = (key) =>
    // The e2e build's pods reach the fake Runpod (src/e2e.ts); the published build, Runpod.
    E2E ? E2E.gpu(new Runpod(key, E2E.fetch)) : new Runpod(key),
): (() => Promise<void>) | undefined {
  const podId = env.RUNPOD_POD_ID;
  const key = env.RUNPOD_API_KEY;
  if (!podId || !key) return undefined;
  return () => runpod(key).pods.terminate(podId);
}

/**
 * Listens on every address, IPv6 included, which Salad's Container Gateway reaches pods on; a
 * host without IPv6 gets IPv4's. `::` serves IPv4 too on Linux.
 */
export async function listenEverywhere<T>(listen: (host: string) => Promise<T>): Promise<T> {
  try {
    return await listen("::");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EAFNOSUPPORT") throw error;
    return listen("0.0.0.0");
  }
}

/**
 * The path of the executable `name` on the environment's `PATH`, as `spawn` would find it, or
 * undefined. A pod starts from an image Codeman did not build, which may lack its engine's
 * command: the gateway then says so, rather than fail to spawn it.
 */
export async function findCommand(
  name: string,
  env: Record<string, string | undefined>,
): Promise<string | undefined> {
  for (const directory of (env.PATH ?? "").split(delimiter)) {
    if (directory === "") continue;
    const file = join(directory, name);
    if (
      await access(file, constants.X_OK).then(
        () => true,
        () => false,
      )
    )
      return file;
  }
  return undefined;
}

/** The marker of a refusal for the host's CUDA, in the gateway's status and its errors. */
export const HOST_CUDA = "host-cuda";

/**
 * The host's driver supports a CUDA older than what the pod needs (decision 20 of the plan for
 * generators): a fault of the host, not of the settings, so another attempt may land on one that
 * fits. `code` is `HOST_CUDA`.
 */
export class HostCudaTooOld extends Error {
  readonly code = HOST_CUDA;
}

/**
 * The refusal of a host whose driver supports CUDA `version`, older than the `needed` one that
 * `what` needs, naming both; undefined when it is new enough.
 */
export function cudaRefusal(
  version: string,
  needed: string,
  what: string,
): HostCudaTooOld | undefined {
  if (compareCuda(version, needed) >= 0) return undefined;
  return new HostCudaTooOld(
    `The host's driver supports CUDA ${version}, older than the ${needed} that ${what} needs: a fault of this host, not of the settings, so another attempt may land on a host with a newer driver.`,
  );
}

/**
 * The CUDA version the GPU's driver supports, from `nvidia-smi`'s header: `CUDA Version: 13.0`,
 * or `CUDA UMD Version: 13.5` under WSL2, whose header names the user-mode driver's.
 */
export function driverCudaVersion(output: string): string | undefined {
  return /CUDA (?:UMD )?Version:\s*(\d+\.\d+)/.exec(output)?.[1];
}

/** What `nvidia-smi`'s header says of the host's driver: its version and its CUDA version. */
export interface DriverVersions {
  driver?: string | undefined;
  cuda?: string | undefined;
}

/**
 * The driver's versions, from `nvidia-smi`'s header: `Driver Version: 581.57`,
 * `CUDA Version: 13.0`; under WSL2, `KMD Version: 621.40` (the Windows kernel-mode driver's) and
 * `CUDA UMD Version: 13.5`.
 */
export function driverVersions(output: string): DriverVersions {
  return {
    driver: /(?:Driver|KMD) Version:\s*([\w.]+)/.exec(output)?.[1],
    cuda: driverCudaVersion(output),
  };
}

/**
 * What `libcuda` itself says of the driver, read without torch by a small Python probe
 * (`probeLibcuda` in generators.ts; step 38 of the plan for generators).
 */
export interface LibcudaReading {
  /** The CUDA version the driver supports, from `cuDriverGetVersion`, such as `13.0`. */
  version?: string | undefined;
  /** The absolute paths of the `libcuda` the probe's process mapped, from its `/proc/self/maps`. */
  paths: string[];
  /** What failed: the library's load, a `CUresult`, or the probe's own end, such as a signal. */
  error?: string | undefined;
}

/** The CUDA version of `cuDriverGetVersion`'s number: `13000` is `13.0`, `12080` is `12.8`. */
export function cudaFromDriverVersion(value: number): string | undefined {
  if (!Number.isSafeInteger(value) || value <= 0) return undefined;
  return `${Math.floor(value / 1000)}.${Math.floor((value % 1000) / 10)}`;
}

/**
 * The driver's CUDA version the generators' version check takes: `libcuda`'s, which is what the
 * CUDA runtime sees, else `nvidia-smi`'s; undefined when neither gave one.
 */
export function generatorsDriverCuda(
  output: string,
  libcuda: LibcudaReading | undefined,
): string | undefined {
  return libcuda?.version ?? driverCudaVersion(output);
}

/**
 * The gateway's line on the host's driver, logged once (decision 28 of the plan for generators):
 * its version and CUDA version, and which of them `nvidia-smi` did not give; on a pod with
 * generators, also what `libcuda` says (step 38).
 */
export function driverLine({ driver, cuda }: DriverVersions, libcuda?: LibcudaReading): string {
  const line =
    driver && cuda
      ? `The host's driver is ${driver}, for CUDA ${cuda}`
      : driver
        ? `The host's driver is ${driver}; nvidia-smi gave no CUDA version`
        : cuda
          ? `The host's driver is for CUDA ${cuda}; nvidia-smi gave no driver version`
          : "nvidia-smi gave neither the driver's version nor its CUDA version";
  return libcuda ? `${line}; ${libcudaClause(libcuda, cuda)}.` : `${line}.`;
}

/**
 * What `libcuda` says, in the driver's line: `libcuda says CUDA 13.0 (/usr/lib/wsl/lib/libcuda.so.1)`,
 * noting when its version, which the generators' check takes, differs from `nvidia-smi`'s
 * (`smiCuda`), and what failed.
 */
function libcudaClause({ version, paths, error }: LibcudaReading, smiCuda?: string): string {
  const where = paths.length > 0 ? ` (${paths.join(", ")})` : "";
  if (!version) return `libcuda${where} gave no CUDA version: ${error ?? "the probe said nothing"}`;
  const differs =
    smiCuda && smiCuda !== version ? ", which the generators' version check takes" : "";
  return `libcuda says CUDA ${version}${where}${differs}${error ? `, but ${error}` : ""}`;
}

/** What `libcuda` said, in a failed GPU check's message: `libcuda: CUDA 13.0`. */
export function libcudaText(libcuda: LibcudaReading | undefined): string {
  if (!libcuda) return "libcuda unread";
  return libcuda.version ? `libcuda: CUDA ${libcuda.version}` : "libcuda: no CUDA version";
}

/** The driver's versions in a message: `driver 581.57, CUDA 13.0`, or what is missing. */
export function driverText({ driver, cuda }: DriverVersions): string {
  return `${driver ? `driver ${driver}` : "no driver version"}, ${cuda ? `CUDA ${cuda}` : "no CUDA version"}`;
}

/** How the gateway reads `/proc`: its entries and a file of it. Tests give their own. */
export interface ProcFiles {
  entries: () => Promise<string[]>;
  read: (path: string) => Promise<string>;
}

const PROC: ProcFiles = {
  entries: () => readdir("/proc"),
  read: (path) => readFile(path, "utf8"),
};

/** The most entries of `/proc` read for the engine's processes, and the most processes read. */
const PROC_ENTRIES = 4096;
const ENGINE_PROCESSES = 64;

/**
 * The paths of the `libcuda` that the process `root` and its descendants mapped, from their
 * `/proc/<pid>/maps`, each once (step 38 of the plan for generators): the engine's, such as vLLM's
 * engine process, which its server starts as a child. Its descendants come from each process's
 * parent in `/proc/<pid>/stat`. Bounded, and empty when nothing can be read.
 */
export async function mappedLibcuda(
  root: number | undefined,
  proc: ProcFiles = PROC,
): Promise<string[]> {
  if (root === undefined) return [];
  const children = new Map<number, number[]>();
  const entries = await proc.entries().catch(() => [] as string[]);
  for (const name of entries.filter((entry) => /^\d+$/.test(entry)).slice(0, PROC_ENTRIES)) {
    const stat = await proc.read(`/proc/${name}/stat`).catch(() => "");
    // `pid (comm) state ppid …`, where `comm` may hold spaces and parentheses.
    const parent = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
    if (!Number.isSafeInteger(parent)) continue;
    children.set(parent, [...(children.get(parent) ?? []), Number(name)]);
  }
  const tree: number[] = [];
  const next = [root];
  while (next.length > 0 && tree.length < ENGINE_PROCESSES) {
    const pid = next.shift() as number;
    if (tree.includes(pid)) continue;
    tree.push(pid);
    next.push(...(children.get(pid) ?? []));
  }
  const paths: string[] = [];
  for (const pid of tree) {
    const maps = await proc.read(`/proc/${pid}/maps`).catch(() => "");
    for (const line of maps.split("\n")) {
      // `address perms offset dev inode path`
      const path = /^\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+(\S.*)$/.exec(line)?.[1]?.trim();
      if (path && /^libcuda\.so/.test(path.split("/").pop() ?? "") && !paths.includes(path)) {
        paths.push(path);
      }
    }
  }
  return paths;
}

/** The most of `nvidia-smi`'s output a failed GPU check's line quotes: its first lines, cut. */
const SMI_LINES = 6;
const SMI_CHARS = 400;

/**
 * What `nvidia-smi` printed, for a failed GPU check's line: its first lines that are not a
 * table's border, each in one line of single spaces and joined with ` / `, cut short; or its error.
 */
export function nvidiaSmiSaid(result: { text: string } | { error: string }): string {
  const cut = (text: string) =>
    text.length > SMI_CHARS ? `${text.slice(0, SMI_CHARS - 1)}…` : text;
  if ("error" in result)
    return `nvidia-smi failed: ${cut(result.error.replace(/\s+/g, " ").trim())}`;
  const lines = result.text
    .split("\n")
    .map((line) =>
      line
        .replace(/\s+/g, " ")
        .replace(/^[\s|]+|[\s|]+$/g, "")
        .trim(),
    )
    .filter((line) => line !== "" && !/^[-+=|\s]*$/.test(line))
    .slice(0, SMI_LINES);
  return lines.length > 0
    ? `nvidia-smi printed: ${cut(lines.join(" / "))}`
    : "nvidia-smi printed nothing";
}

/**
 * What a failed GPU check also logs (step 38 of the plan for generators): the `libcuda` the
 * engine's processes mapped, from `enginePid` and its descendants, and what `nvidia-smi` printed,
 * or its error. Never an environment.
 */
export async function gpuCheckContext(options: {
  enginePid: number | undefined;
  smi: () => Promise<string>;
  proc?: ProcFiles | undefined;
}): Promise<string[]> {
  const [paths, said] = await Promise.all([
    mappedLibcuda(options.enginePid, options.proc).catch(() => [] as string[]),
    options.smi().then(
      (text) => nvidiaSmiSaid({ text }),
      (error: unknown) =>
        nvidiaSmiSaid({ error: error instanceof Error ? error.message : String(error) }),
    ),
  ]);
  return [
    paths.length > 0
      ? `the engine's processes mapped ${paths.join(", ")}.`
      : "no engine process mapped libcuda.",
    /[.…]$/.test(said) ? said : `${said}.`,
  ];
}

/**
 * `read`, run once: every later call gets the first one's answer, or its error. The gateway reads
 * `nvidia-smi` once, for its line on the driver, vLLM's check, the generators' variant and a
 * GPU's fault, since what it says of the driver does not change.
 */
export function readOnce<T>(read: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | undefined;
  return () => {
    pending ??= read();
    return pending;
  };
}

/**
 * The marker of a GPU the host gave that does not work: one Ollama could not use, in the gateway's
 * status and its errors, or one that failed during a generator's job, in the job's answer.
 */
export const HOST_GPU = "host-gpu";

/**
 * Ollama found no GPU it could use on the host, and loaded the model in the host's memory instead
 * (decision 24 of the plan for generators): a fault of the host, such as its driver, not of the
 * settings, so another attempt may land on a working one. `code` is `HOST_GPU`.
 */
export class HostGpuUnusable extends Error {
  readonly code = HOST_GPU;
}

/**
 * The marker of a fault of the host a start failed for, which the gateway's status reports as
 * `failureCode`: `host-cuda` or `host-gpu`; undefined for any other error.
 */
export function hostFaultCode(error: unknown): string | undefined {
  return error instanceof HostCudaTooOld || error instanceof HostGpuUnusable
    ? error.code
    : undefined;
}

/** What `nvidia-smi` says of the host's first GPU, for a fault Ollama does not report. */
export interface HostGpu {
  /** Its total memory, in bytes; undefined when `nvidia-smi` did not give it. */
  totalBytes: number | undefined;
  /** Its name, driver and CUDA version, or why `nvidia-smi` failed, for the message. */
  said: string;
}

/** The most of `nvidia-smi`'s words a message quotes. */
const SAID_CHARS = 120;

/**
 * What `nvidia-smi` says of the host's first GPU: `read` gives its whole output (`nvidiaSmiOutput`
 * in generators.ts), whose header names the driver and its CUDA version and whose table the GPU's
 * name; `totalMib`, its total memory (`gpuMemoryTotal`).
 */
export async function hostGpu(
  read: () => Promise<string>,
  totalMib: () => Promise<number | undefined>,
): Promise<HostGpu> {
  const [output, mib] = await Promise.all([
    read().then(
      (text) => ({ text }),
      (error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }),
    ),
    totalMib().catch(() => undefined),
  ]);
  const totalBytes = mib === undefined ? undefined : mib * 2 ** 20;
  const cut = (text: string) => {
    const one = text.replace(/\s+/g, " ").trim();
    return one.length > SAID_CHARS ? `${one.slice(0, SAID_CHARS - 1)}…` : one;
  };
  if ("error" in output) return { totalBytes, said: `nvidia-smi failed: ${cut(output.error)}` };
  const name = /^\|\s+0\s+(.+?)\s+(?:On|Off)\s+\|/m.exec(output.text)?.[1];
  const { driver, cuda } = driverVersions(output.text);
  const parts = [
    name,
    driver && `driver ${driver}`,
    cuda && `CUDA ${cuda}`,
    mib !== undefined && `${mib} MiB`,
  ].filter((part): part is string => typeof part === "string");
  return {
    totalBytes,
    said:
      parts.length > 0
        ? `nvidia-smi: ${cut(parts.join(", "))}`
        : `nvidia-smi said: ${cut(output.text) || "nothing"}`,
  };
}

/**
 * The refusal of a host whose GPU Ollama did not use: it put none of `model`'s `sizeBytes` on a
 * GPU of `gpuBytes`, which `said` describes.
 */
export function gpuRefusal(
  model: string,
  sizeBytes: number,
  gpuBytes: number,
  said: string,
): HostGpuUnusable {
  const gb = (bytes: number) => (bytes / 1e9).toFixed(1);
  return new HostGpuUnusable(
    `Ollama found no GPU it could use on this host and loaded \`${model}\` (${gb(sizeBytes)} GB) in the host's memory instead, though the GPU has ${gb(gpuBytes)} GB (${said}): a fault of this host, not of the settings, so another attempt may land on a working host.`,
  );
}

/**
 * Whether a failed job's error is CUDA's (decision 34 of the plan for generators), as
 * `AcceleratorError: CUDA error: unspecified launch failure`, or older torch's `RuntimeError: CUDA
 * error: …`. A lack of GPU memory is not: it is the job's.
 */
export function cudaFailed(error: string): boolean {
  return /\bAcceleratorError\b|\bCUDA (?:unknown )?error\b/.test(error) && !gpuMemoryShort(error);
}

/** Whether an error says the GPU has no memory left, as torch words it. */
export function gpuMemoryShort(error: string): boolean {
  return /\bOutOfMemoryError\b|\bCUDA (?:error: )?out of memory\b/i.test(error);
}

/** The most a failed GPU's message quotes of the job's error: its first line, cut. */
const JOB_ERROR_CHARS = 120;

/**
 * Why a job failed whose CUDA error was followed by a failed GPU check: the host's GPU, a fault of
 * the host, marked `HOST_GPU`. `failure` is the check's, as `checkGeneratorsGpu` words it.
 */
export function hostGpuText(model: string, error: string, failure: string): string {
  const first = (error.split("\n")[0] as string).trim();
  const said = first.length > JOB_ERROR_CHARS ? `${first.slice(0, JOB_ERROR_CHARS - 1)}…` : first;
  return `The host's GPU failed while ${model} loaded or ran (${said}), and still fails: a fault of this host, so another attempt may land on a working host. Asked again, ${failure}`;
}

/**
 * What the pod's processes may still take of the host's memory, in bytes: the lesser of
 * `MemAvailable` and, when the pod's cgroup has a limit, the limit less its use without its files'
 * cache, active or not, which the kernel reclaims before it kills a process: a pod that just
 * downloaded or loaded its generators has its limit full of it. Each is given too, for the log.
 * Undefined when neither can be read.
 */
export interface MemoryRoom {
  bytes: number;
  /** `/proc/meminfo`'s `MemAvailable`. */
  available?: number | undefined;
  /** The cgroup's limit less its use, when it has a limit. */
  cgroup?: number | undefined;
}

/** A cgroup v1 limit this high is no limit: the kernel's `PAGE_COUNTER_MAX` in pages. */
const CGROUP_V1_UNLIMITED = 2 ** 60;

/**
 * The pod's memory room (`MemoryRoom`), from cgroup v2's `memory.max`, `memory.current` and
 * `memory.stat`, else cgroup v1's `memory.limit_in_bytes`, `memory.usage_in_bytes` and
 * `memory.stat`, and `/proc/meminfo`. `read` reads a file; tests give their own.
 */
export async function memoryRoom(
  read: (path: string) => Promise<string> = (path) => readFile(path, "utf8"),
): Promise<MemoryRoom | undefined> {
  const text = (path: string) => read(path).catch(() => undefined);
  const meminfo = await text("/proc/meminfo");
  const kib = meminfo && /^MemAvailable:\s+(\d+)\s*kB/m.exec(meminfo)?.[1];
  const available = kib ? Number(kib) * 1024 : undefined;
  const cached = (stat: string | undefined, prefix = "") =>
    ["inactive_file", "active_file"].reduce(
      (total, key) =>
        total + Number(new RegExp(`^${prefix}${key} (\\d+)$`, "m").exec(stat ?? "")?.[1] ?? 0),
      0,
    );
  let cgroup: number | undefined;
  const max = (await text("/sys/fs/cgroup/memory.max"))?.trim();
  if (max !== undefined) {
    const current = Number((await text("/sys/fs/cgroup/memory.current"))?.trim());
    if (max !== "max" && Number.isFinite(Number(max)) && Number.isFinite(current)) {
      const used = current - cached(await text("/sys/fs/cgroup/memory.stat"));
      cgroup = Math.max(0, Number(max) - used);
    }
  } else {
    const limit = Number((await text("/sys/fs/cgroup/memory/memory.limit_in_bytes"))?.trim());
    const usage = Number((await text("/sys/fs/cgroup/memory/memory.usage_in_bytes"))?.trim());
    if (Number.isFinite(limit) && limit < CGROUP_V1_UNLIMITED && Number.isFinite(usage)) {
      const stat = await text("/sys/fs/cgroup/memory/memory.stat");
      cgroup = Math.max(0, limit - (usage - cached(stat, "total_")));
    }
  }
  const bounds = [available, cgroup].filter((one): one is number => one !== undefined);
  if (bounds.length === 0) return undefined;
  return { bytes: Math.min(...bounds), available, cgroup };
}

/** A room, as the pod's log gives it. */
export function roomText(room: MemoryRoom): string {
  const bounds = [
    ...(room.available === undefined ? [] : [`MemAvailable ${gibText(room.available)} GiB`]),
    ...(room.cgroup === undefined ? [] : [`the cgroup's room ${gibText(room.cgroup)} GiB`]),
  ];
  return `the pod may use ${gibText(room.bytes)} GiB more (${bounds.join(", ")})`;
}

/**
 * The host's memory the pod's processes use, in bytes, without the files' cache, which the kernel
 * takes back when it needs: their anonymous and shared memory, from the `anon` and `shmem` of
 * cgroup v2's `memory.stat`, else v1's `total_rss` and `total_shmem` (step 48 of the plan for
 * generators). Undefined when neither can be read. `read` reads a file; tests give their own.
 */
export async function hostMemoryUsed(
  read: (path: string) => Promise<string> = (path) => readFile(path, "utf8"),
): Promise<number | undefined> {
  for (const [path, ...keys] of [
    ["/sys/fs/cgroup/memory.stat", "anon", "shmem"],
    ["/sys/fs/cgroup/memory/memory.stat", "total_rss", "total_shmem"],
  ] as const) {
    const stat = (await read(path).catch(() => undefined)) ?? "";
    const values = keys.map((key) => new RegExp(`^${key} (\\d+)$`, "m").exec(stat)?.[1]);
    if (values.every((value) => value !== undefined)) {
      return values.reduce((total, value) => total + Number(value), 0);
    }
  }
  return undefined;
}

/** The marker of a generator server the host's memory killed, in its jobs and their answers. */
export const HOST_MEMORY = "host-memory";

/**
 * The processes the kernel's OOM killer killed in the pod's cgroup, of any kind of OOM: cgroup
 * v2's `memory.events`, else cgroup v1's `memory.oom_control`, each its `oom_kill` line (decision
 * 23 of the plan for generators). Undefined when neither can be read. `read` reads a file; tests
 * give their own.
 */
export async function oomKills(
  read: (path: string) => Promise<string> = (path) => readFile(path, "utf8"),
): Promise<number | undefined> {
  for (const path of ["/sys/fs/cgroup/memory.events", "/sys/fs/cgroup/memory/memory.oom_control"]) {
    const text = await read(path).catch(() => undefined);
    const count = text && /^oom_kill (\d+)$/m.exec(text)?.[1];
    if (count) return Number(count);
  }
  return undefined;
}

/**
 * The memory the pod's processes may use, in bytes: its cgroup's limit (v2 or v1) when it has
 * one, else `/proc/meminfo`'s `MemTotal`. Undefined when none can be read.
 */
export async function memoryLimit(
  read: (path: string) => Promise<string> = (path) => readFile(path, "utf8"),
): Promise<number | undefined> {
  const text = (path: string) =>
    read(path).then(
      (one) => one.trim(),
      () => undefined,
    );
  const max = await text("/sys/fs/cgroup/memory.max");
  if (max !== undefined && max !== "max" && Number(max) > 0) return Number(max);
  const limit = Number(await text("/sys/fs/cgroup/memory/memory.limit_in_bytes"));
  if (limit > 0 && limit < CGROUP_V1_UNLIMITED) return limit;
  const kib = /^MemTotal:\s+(\d+)\s*kB/m.exec((await text("/proc/meminfo")) ?? "")?.[1];
  return kib ? Number(kib) * 1024 : undefined;
}

/**
 * Why a generator server the OOM killer killed failed its jobs: the host's memory, a fault of the
 * host, not of the settings (decision 23 of the plan for generators). `what` names what loaded
 * or ran, such as the job's model.
 */
export function hostMemoryText(what: string, limitBytes: number | undefined): string {
  const limit =
    limitBytes === undefined ? "its limit unknown" : `its limit: ${gibText(limitBytes)} GiB`;
  return `The host ran out of memory (${limit}) while ${what} loaded or ran: a fault of this host, so another attempt may land on a host with more memory.`;
}

/**
 * The marker of a generator server the host's memory killed though the host gave what `open-key`
 * asked: Codeman's estimate of the host memory, not the host (step 41 of the plan for generators).
 */
export const MEMORY_ESTIMATE = "memory-estimate";

/**
 * Who a generator server the OOM killer killed blames: Codeman's estimate when the host's limit is
 * at or above the `askedGb` GB the pod asked for, else the host (`hostMemoryText`), as when the
 * limit or the ask is unknown.
 */
export function hostMemoryBlame(
  what: string,
  limitBytes: number | undefined,
  askedGb: number | undefined,
): { text: string; code: string } {
  if (limitBytes === undefined || askedGb === undefined || limitBytes < askedGb * 1e9) {
    return { text: hostMemoryText(what, limitBytes), code: HOST_MEMORY };
  }
  const where = limitBytes > askedGb * 1e9 ? "above" : "at";
  return {
    text: `The host ran out of memory at its limit of ${gibText(limitBytes)} GiB, ${where} the ${askedGb} GB Codeman asked for, while ${what} loaded or ran: Codeman's estimate of the host memory it needs falls short, not a fault of this host, so another attempt would likely fail again.`,
    code: MEMORY_ESTIMATE,
  };
}

/**
 * Why a job whose generator the host's memory has no room for fails before it loads (decision 39
 * of the plan for generators): `sum` gives what it needs and what is left. It blames whom
 * `hostMemoryBlame` would after the OOM killer, with its words, which the live check reads.
 */
export function hostMemoryRefusal(
  model: string,
  sum: string,
  limitBytes: number | undefined,
  askedGb: number | undefined,
): { text: string; code: string } {
  if (limitBytes === undefined || askedGb === undefined || limitBytes < askedGb * 1e9) {
    const limit =
      limitBytes === undefined ? "its limit unknown" : `its limit: ${gibText(limitBytes)} GiB`;
    return {
      text: `The host ran out of memory (${limit}) before ${model} loaded: ${sum}. A fault of this host, so another attempt may land on a host with more memory.`,
      code: HOST_MEMORY,
    };
  }
  const where = limitBytes > askedGb * 1e9 ? "above" : "at";
  return {
    text: `The host ran out of memory at its limit of ${gibText(limitBytes)} GiB, ${where} the ${askedGb} GB Codeman asked for, before ${model} loaded: ${sum}. Codeman's estimate of the host memory falls short, not a fault of this host, so another attempt would likely fail again.`,
    code: MEMORY_ESTIMATE,
  };
}

export function gibText(bytes: number): string {
  return (bytes / 2 ** 30).toFixed(1);
}
