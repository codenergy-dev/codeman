import { constants } from "node:fs";
import { access, readFile } from "node:fs/promises";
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
 * What the pod's processes may still take of the host's memory, in bytes: the lesser of
 * `MemAvailable` and, when the pod's cgroup has a limit, the limit less its use without its
 * inactive file cache, which the kernel reclaims first, as `docker stats` counts it. Each is given
 * too, for the log. Undefined when neither can be read.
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
  const inactive = (stat: string | undefined, key: string) =>
    Number(new RegExp(`^${key} (\\d+)$`, "m").exec(stat ?? "")?.[1] ?? 0);
  let cgroup: number | undefined;
  const max = (await text("/sys/fs/cgroup/memory.max"))?.trim();
  if (max !== undefined) {
    const current = Number((await text("/sys/fs/cgroup/memory.current"))?.trim());
    if (max !== "max" && Number.isFinite(Number(max)) && Number.isFinite(current)) {
      const used = current - inactive(await text("/sys/fs/cgroup/memory.stat"), "inactive_file");
      cgroup = Math.max(0, Number(max) - used);
    }
  } else {
    const limit = Number((await text("/sys/fs/cgroup/memory/memory.limit_in_bytes"))?.trim());
    const usage = Number((await text("/sys/fs/cgroup/memory/memory.usage_in_bytes"))?.trim());
    if (Number.isFinite(limit) && limit < CGROUP_V1_UNLIMITED && Number.isFinite(usage)) {
      const stat = await text("/sys/fs/cgroup/memory/memory.stat");
      cgroup = Math.max(0, limit - (usage - inactive(stat, "total_inactive_file")));
    }
  }
  const bounds = [available, cgroup].filter((one): one is number => one !== undefined);
  if (bounds.length === 0) return undefined;
  return { bytes: Math.min(...bounds), available, cgroup };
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

function gibText(bytes: number): string {
  return (bytes / 2 ** 30).toFixed(1);
}
