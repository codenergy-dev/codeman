import { randomBytes } from "node:crypto";
import type { Fetch } from "../budget.ts";
import { SALAD_COMMAND_LIMITS } from "../gateway/bootstrap.ts";
import {
  DEFAULT_HOSTS,
  type GpuAccount,
  type GpuProvider,
  type HostKind,
  isHostKind,
  isPodPhase,
  POD_PHASES,
  type Pod,
  type PodHost,
  type PodPhase,
  type PodSpec,
  type PodStatus,
} from "./gpu.ts";
import { IMAGES_BEFORE_SALAD } from "./images.ts";
import { describeProblem } from "./runpod.ts";

const API = "https://api.salad.com/api/public";
const GB = 1024 ** 3;

/**
 * The waits before each new try of a `GET` or a `DELETE` that Salad answered 502, 503 or 504, or
 * that failed on the network, in ms: 3 more tries (step 38 of the plan for generators).
 */
export const SALAD_RETRY_MS: readonly number[] = [2_000, 4_000, 8_000];

/** The answers of Salad's that a `GET` or a `DELETE` tries again after: its gateway's, for a moment. */
const RETRIED_STATUSES = new Set([502, 503, 504]);

/** Waits `ms`; tests give their own. */
export type Wait = (ms: number) => Promise<void>;

const sleep: Wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Sends a request to Salad's API, `init()` making it anew for each try: a `GET` or a `DELETE`,
 * which ask again for the same, is tried again after each of `SALAD_RETRY_MS`'s waits when Salad
 * answers 502, 503 or 504, or when `fetch` fails on the network (a `TypeError`); a `POST` never
 * is, since it may have created a group or moved an instance. Gives the last answer, and how many
 * tries it took; throws the last network error.
 */
export async function saladFetch(
  fetchFn: Fetch,
  url: string,
  init: () => RequestInit & { method: string },
  wait: Wait = sleep,
): Promise<{ response: Response; tries: number }> {
  const request = init();
  const retried = request.method === "GET" || request.method === "DELETE";
  for (let tries = 1; ; tries++) {
    const delay = retried ? SALAD_RETRY_MS[tries - 1] : undefined;
    let response: Response;
    try {
      response = await fetchFn(url, tries === 1 ? request : init());
    } catch (error) {
      if (delay === undefined || !(error instanceof TypeError)) throw error;
      await wait(delay);
      continue;
    }
    if (delay === undefined || !RETRIED_STATUSES.has(response.status)) {
      return { response, tries };
    }
    await response.body?.cancel().catch(() => {});
    await wait(delay);
  }
}

/** The priorities of a container group, highest first, as Salad's API names them. */
export const SALAD_PRIORITIES = ["high", "medium", "low", "batch"] as const;

/**
 * What a pod's container asks for beside its GPU, which the GPU's price includes: within the
 * GPU class's bounds when it lists them, else within Salad's (1 to 16 vCPU, 1 to 60 GB).
 */
const VCPU = 8;
const MEMORY_MB = 32 * 1024;
/**
 * The most memory a container may ask, in Salad's MB (MiB): 60 GB, when its GPU class lists no
 * bound (docs/web/salad/container-groups.md, docs/web/salad/create-container-group.md).
 */
const MAX_MEMORY_MB = 60 * 1024;
/** A container's disk, in GB (docs/web/salad/disk-space.md). */
const MAX_DISK_GB = 250;

/** Group states as Salad names them, in Codeman's terms; `running` waits for a running instance. */
const STATUS: Record<string, PodStatus> = {
  pending: "starting",
  deploying: "starting",
  running: "running",
  stopped: "stopped",
  succeeded: "stopped",
  failed: "failed",
};

/** The fields of Salad's `GpuClass` that Codeman reads. See docs/web/salad/list-the-gpu-classes.md. */
export interface SaladGpuClass {
  id: string;
  name: string;
  gpu_class_type?: string;
  prices?: { priority?: string | null; price?: string }[];
  min_vcpu?: number;
  max_vcpu?: number;
  /** In MB. */
  min_ram?: number;
  max_ram?: number;
  /** In bytes. */
  min_storage?: number;
  max_storage?: number;
}

/** The fields of Salad's `ContainerGroup` that Codeman reads. See docs/web/salad/get-container-group.md. */
interface SaladGroup {
  name: string;
  display_name?: string;
  create_time: string;
  priority?: string | null;
  container?: {
    image?: string;
    environment_variables?: Record<string, string> | null;
    resources?: { gpu_classes?: string[] | null };
  };
  current_state?: { status?: string; instance_status_counts?: { running_count?: number } };
  networking?: { dns?: string } | null;
}

/**
 * SaladCloud's Container Engine, for pods: each pod is a container group of one replica, in the
 * organization and project of the account (docs/web/salad/). Its only key is the user's, which
 * reaches every organization they belong to, so it never goes to a pod: a pod ends by exiting,
 * since its group never restarts it (decision 4 of the plan for Salad pods). Salad has no billing
 * API, so pods have no billing.
 */
export class Salad implements GpuProvider {
  readonly name = "salad";
  readonly pods: PodHost;
  readonly #apiKey: string;
  readonly #fetch: Fetch;
  readonly #organization: string;
  readonly #project: string;
  /** The organization's GPU classes, read once; a failed read is not kept. */
  #classes: Promise<SaladGpuClass[]> | undefined;
  /** What this process saw of each group's instance, for when Salad began billing it. */
  readonly #nodes = new NodeWatch();

  /** Waits before a request's next try (`saladFetch`). */
  readonly #wait: Wait;

  constructor(account: GpuAccount, fetchFn: Fetch = fetch, wait: Wait = sleep) {
    if (!account.organization || !account.project) {
      throw new Error(
        "Salad needs its organization and project names beside its key: set CODEMAN_SALAD_ORGANIZATION and CODEMAN_SALAD_PROJECT.",
      );
    }
    this.#apiKey = account.key;
    this.#fetch = fetchFn;
    this.#wait = wait;
    this.#organization = account.organization;
    this.#project = account.project;
    this.pods = {
      unservedImages: IMAGES_BEFORE_SALAD,
      price: async (gpuType, host = "secure", priority) =>
        price(await this.#class(gpuType, [host]), priority),
      memory: async (gpuType) => memoryGb((await this.#class(gpuType)).name),
      create: (spec) => this.#create(spec),
      get: (id) => this.#get(id),
      list: (env) => this.#list(env),
      terminate: (id) => this.#terminate(id),
      url: (id) => this.#url(id),
      billedSince: (id) => this.#billedSince(id),
      billedUntil: (id) => this.#billedUntil(id),
      reallocate: (id) => this.#reallocate(id),
    };
  }

  /** `GET /organizations/{organization}/gpu-classes`, once. */
  #gpuClasses(): Promise<SaladGpuClass[]> {
    if (!this.#classes) {
      this.#classes = (
        this.#request(
          `/organizations/${encodeURIComponent(this.#organization)}/gpu-classes`,
        ) as Promise<{ items?: SaladGpuClass[] }>
      ).then((list) => list.items ?? []);
      this.#classes.catch(() => {
        this.#classes = undefined;
      });
    }
    return this.#classes;
  }

  /**
   * The GPU class of this name, ignoring case. Throws when Salad has none, or when it runs on a
   * kind of host that `hosts` does not allow.
   */
  async #class(gpuType: string, hosts?: readonly HostKind[]): Promise<SaladGpuClass> {
    const wanted = gpuType.trim().toLowerCase();
    const found = (await this.#gpuClasses()).find(
      (gpu) => gpu.name.trim().toLowerCase() === wanted,
    );
    if (!found) {
      throw new Error(
        `Salad has no GPU class "${gpuType}". \`gpu\` takes a class's name, such as "RTX 4090 (24 GB)"; see https://salad.com/pricing.`,
      );
    }
    const kind = hostOf(found);
    if (hosts && !hosts.includes(kind)) {
      throw new Error(
        kind === "community"
          ? `Salad's ${found.name} runs on community hosts, machines third parties run, which \`hosts\` does not allow; add \`community\` to \`hosts\` to use it.`
          : `Salad's ${found.name} runs on secure hosts, which \`hosts\` does not allow; add \`secure\` to \`hosts\` to use it.`,
      );
    }
    return found;
  }

  /** `POST .../containers`, with `containerGroupRequest`'s body. */
  async #create(spec: PodSpec): Promise<Pod> {
    const gpu = await this.#class(spec.gpuType, spec.hosts ?? DEFAULT_HOSTS);
    const body = containerGroupRequest(spec, gpu, `codeman-${randomBytes(8).toString("hex")}`);
    const group = (await this.#request(this.#containers(), "POST", body)) as SaladGroup;
    return this.#toPod(group);
  }

  async #get(id: string): Promise<Pod | undefined> {
    const group = (await this.#request(this.#containers(id), "GET", undefined, [404])) as
      | SaladGroup
      | undefined;
    if (!group) return undefined;
    const pod = await this.#toPod(group);
    // A running group has a running instance: its instances are not read again.
    if (pod.status === "running") return { ...pod, phase: "running" };
    if (pod.status !== "starting") return pod;
    const listed = await this.#instances(id);
    if (listed === undefined) return pod;
    // A node holds the instance once it downloads, creates or runs it, rather than waits for one.
    const allocated = (listed.instances ?? []).some(
      ({ state }) => state === "downloading" || state === "creating" || state === "running",
    );
    return { ...pod, allocated, ...instancePhase(listed) };
  }

  /** `GET .../instances`, recorded in `#nodes`; undefined when Salad does not list them. */
  async #instances(id: string): Promise<{ instances?: { state?: unknown }[] } | undefined> {
    const listed = (await this.#request(
      `${this.#containers(id)}/instances`,
      "GET",
      undefined,
      [404],
    )) as { instances?: { state?: unknown }[] } | undefined;
    if (listed !== undefined) this.#nodes.record(id, parseInstances(listed), Date.now());
    return listed;
  }

  /**
   * When Salad began billing the group: its instance's start of `running`, as this process has
   * seen it, on one machine, from every read of its instances (decision 5 of the plan for Salad
   * pods, answered again on 2026-11-24). Undefined when it cannot tell: no instance runs, the
   * pod moved or ran again, or its time is unreadable.
   */
  async #billedSince(id: string): Promise<Date | undefined> {
    await this.#instances(id).catch(() => undefined);
    const billed = this.#nodes.billed(id);
    return billed && billed.to === undefined ? new Date(billed.from) : undefined;
  }

  /**
   * When Salad stopped billing a group whose instance stopped on its own, as when its gateway
   * exits (decision 2 of the plan to count Salad pods as Salad bills them): read before the group
   * is deleted, which would stop it then. Undefined while an instance runs, or when it cannot tell.
   */
  async #billedUntil(id: string): Promise<Date | undefined> {
    const listed = await this.#instances(id).catch(() => undefined);
    if (listed === undefined) return undefined;
    const stop = stoppedAt(parseInstances(listed), this.#nodes.billed(id));
    return stop === undefined ? undefined : new Date(stop);
  }

  /**
   * `POST .../instances/{id}/reallocate` for the group's instance that downloads its image, which
   * Salad moves to another node, answering 202
   * (docs/web/salad/reallocate-container-group-instance.md). False when none downloads it any
   * more, as one that finished meanwhile: nothing is asked. Its error leaves out the path, which
   * names the organization and the project.
   */
  async #reallocate(id: string): Promise<boolean> {
    const listed = await this.#instances(id);
    const items = (listed as { instances?: unknown } | undefined)?.instances;
    const instance = (Array.isArray(items) ? items : []).find(
      (item: { id?: unknown; state?: unknown } | null) =>
        item?.state === "downloading" && typeof item.id === "string" && item.id !== "",
    ) as { id: string } | undefined;
    if (!instance) return false;
    const path = `${this.#containers(id)}/instances/${encodeURIComponent(instance.id)}/reallocate`;
    try {
      await this.#request(path, "POST");
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      throw new Error(error.message.replace(path, ".../reallocate"));
    }
    return true;
  }

  /** `GET .../containers`, which returns the project's groups in one page of up to 100. */
  async #list(env: Record<string, string>): Promise<Pod[]> {
    const { items } = (await this.#request(this.#containers())) as { items?: SaladGroup[] };
    const pods = await Promise.all((items ?? []).map((group) => this.#toPod(group)));
    return pods.filter((pod) =>
      Object.entries(env).every(([name, value]) => pod.env[name] === value),
    );
  }

  /** `DELETE .../containers/{name}`, which stops its instance too. */
  async #terminate(id: string): Promise<void> {
    await this.#request(this.#containers(id), "DELETE", undefined, [404]);
  }

  /** The Container Gateway's address of the group, which Salad gives once it has one. */
  async #url(id: string): Promise<string> {
    const group = (await this.#request(this.#containers(id), "GET", undefined, [404])) as
      | SaladGroup
      | undefined;
    const dns = group?.networking?.dns;
    if (!dns) throw new Error(`Salad has no address for container group ${id} yet.`);
    return /^https?:\/\//.test(dns) ? dns : `https://${dns}`;
  }

  async #toPod(group: SaladGroup): Promise<Pod> {
    const classId = group.container?.resources?.gpu_classes?.[0];
    const gpu = classId
      ? (await this.#gpuClasses()).find((candidate) => candidate.id === classId)
      : undefined;
    const status = STATUS[group.current_state?.status ?? ""] ?? "starting";
    const running = (group.current_state?.instance_status_counts?.running_count ?? 0) > 0;
    let pricePerSecond: number | undefined;
    try {
      pricePerSecond = gpu ? price(gpu, group.priority ?? "high") : undefined;
    } catch {
      pricePerSecond = undefined;
    }
    return {
      id: group.name,
      name: group.display_name ?? group.name,
      status: status === "running" && !running ? "starting" : status,
      image: group.container?.image ?? "",
      env: group.container?.environment_variables ?? {},
      gpuType: gpu?.name,
      createdAt: new Date(group.create_time),
      // Salad bills no other rate than the class's listed price at the group's priority.
      pricePerSecond,
      ...(gpu ? { host: hostOf(gpu) } : {}),
    };
  }

  #containers(name?: string): string {
    const base = `/organizations/${encodeURIComponent(this.#organization)}/projects/${encodeURIComponent(this.#project)}/containers`;
    return name === undefined ? base : `${base}/${encodeURIComponent(name)}`;
  }

  async #request(
    path: string,
    method = "GET",
    body?: unknown,
    absent: readonly number[] = [],
  ): Promise<unknown> {
    const { response, tries } = await saladFetch(
      this.#fetch,
      `${API}${path}`,
      () => ({
        method,
        headers: {
          "Salad-Api-Key": this.#apiKey,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: body === undefined ? null : JSON.stringify(body),
      }),
      this.#wait,
    );
    if (absent.includes(response.status)) return undefined;
    // Salad's errors are problem details, or sometimes an HTML page, which is left out.
    const text = await response.text().catch(() => "");
    if (!response.ok) {
      const problem = describeProblem(text);
      const after = tries > 1 ? ` after ${tries} tries` : "";
      throw new Error(
        `Salad ${method} ${path.split("?")[0]} failed with ${response.status}${after}${problem ? `: ${problem}` : "."}`,
      );
    }
    return text.trim() === "" ? undefined : JSON.parse(text);
  }
}

/**
 * `POST .../containers`'s body for a pod on a GPU class: a group of one replica that starts at
 * once, never restarts its container, and is reached through the Container Gateway, which the
 * gateway's run tokens guard (docs/web/salad/create-container-group.md). Throws when the class
 * lists no price at the pod's priority, or the pod needs more disk than a container has.
 */
export function containerGroupRequest(
  spec: PodSpec,
  gpu: SaladGpuClass,
  name: string,
): Record<string, unknown> {
  const priority = spec.priority ?? "high";
  price(gpu, priority);
  if (spec.diskGb > MAX_DISK_GB) {
    throw new Error(
      `A Salad container has ${MAX_DISK_GB} GB of disk at most, and this pod needs ${spec.diskGb} GB.`,
    );
  }
  const memory = containerMemoryMb(spec, gpu);
  return {
    name,
    display_name: displayName(spec.name),
    container: {
      image: spec.image,
      ...(spec.command ? { command: command(spec.command) } : {}),
      environment_variables: environment(spec.env),
      priority,
      resources: {
        cpu: within(VCPU, gpu.min_vcpu, gpu.max_vcpu),
        memory,
        gpu_classes: [gpu.id],
        storage_amount: within(spec.diskGb * GB, gpu.min_storage, gpu.max_storage),
        ...(spec.sharedMemoryGb ? { shm_size: spec.sharedMemoryGb * 1024 } : {}),
      },
    },
    replicas: 1,
    // A pod that exits is done: Salad must not start it again, here or on another node.
    restart_policy: "never",
    autostart_policy: true,
    networking: {
      protocol: "http",
      port: spec.port,
      // The Container Gateway's own authentication takes the account key; the gateway's run
      // tokens guard the pod instead.
      auth: false,
      load_balancer: "least_number_of_connections",
      single_connection_limit: false,
      client_request_timeout: 100_000,
      server_response_timeout: 100_000,
    },
  };
}

/**
 * A container's memory, in Salad's MB (MiB): `MEMORY_MB`, or the pod's host memory when it needs
 * more (step 29 of the plan for generators), rounded up to whole GB, within the GPU class's
 * bounds. Salad refused 36,240 MB with "Invalid RAM option" on 2026-12-11, having taken 32,768
 * every time; its portal offers memory in GB, and its troubleshooting asks the disk in whole GB
 * (docs/web/salad/troubleshooting-salad-container-engine-workloads.md). Throws when the class
 * cannot give the pod's need, before any group is created.
 */
export function containerMemoryMb(
  spec: Pick<PodSpec, "hostMemoryGb">,
  gpu: Pick<SaladGpuClass, "name" | "min_ram" | "max_ram">,
): number {
  const needMb = spec.hostMemoryGb ? Math.ceil((spec.hostMemoryGb * 1e9) / 2 ** 30) * 1024 : 0;
  const most = typeof gpu.max_ram === "number" && gpu.max_ram > 0 ? gpu.max_ram : MAX_MEMORY_MB;
  if (needMb > most) {
    throw new Error(
      `Salad gives a container of ${gpu.name} ${(most / 1024).toFixed(0)} GB of memory at most, and this pod's generators need ${spec.hostMemoryGb} GB (${needMb} MB), so no pod was created: use another GPU class, or fewer or smaller generators.`,
    );
  }
  return within(Math.max(MEMORY_MB, needMb), gpu.min_ram, most);
}

/** The kind of host of a GPU class; a class that does not say counts as community, the least trusted. */
function hostOf(gpu: SaladGpuClass): HostKind {
  return gpu.gpu_class_type && isHostKind(gpu.gpu_class_type) ? gpu.gpu_class_type : "community";
}

/** A GPU class's price at a priority (`high` by default), in USD per second. */
function price(gpu: SaladGpuClass, priority = "high"): number {
  if (!(SALAD_PRIORITIES as readonly string[]).includes(priority)) {
    throw new Error(
      `Salad offers no priority \`${priority}\`; it offers ${SALAD_PRIORITIES.map((p) => `\`${p}\``).join(", ")}.`,
    );
  }
  const listed = Number(gpu.prices?.find((entry) => entry.priority === priority)?.price);
  if (!Number.isFinite(listed) || !(listed > 0)) {
    throw new Error(`Salad lists no price for ${gpu.name} at the priority \`${priority}\`.`);
  }
  return listed / 3600;
}

/** The memory a class's name states, such as 24 for `RTX 4090 (24 GB)`. */
export function memoryGb(name: string): number | undefined {
  const memory = Number(/\((\d+(?:\.\d+)?)\s*GB\)/i.exec(name)?.[1]);
  return memory > 0 ? memory : undefined;
}

/** A value within a GPU class's bounds, when it lists them. */
function within(value: number, min: number | undefined, max: number | undefined): number {
  const floor = typeof min === "number" && min > 0 ? Math.max(value, min) : value;
  return typeof max === "number" && max > 0 ? Math.min(floor, max) : floor;
}

/** A display name Salad takes: 2 to 63 letters, digits, spaces, commas, hyphens and dots. */
function displayName(name: string): string {
  const shown = name.replace(/[^ ,\-.0-9A-Za-z]/g, "-").slice(0, 63);
  return shown.length >= 2 ? shown : "codeman";
}

/**
 * The container's command, which replaces its image's entry point and command
 * (docs/web/salad/specifying-a-command.md): Salad takes at most 100 items of 1 to 1,000
 * characters, so a command beyond them stops the creation rather than be cut.
 */
function command(items: readonly string[]): string[] {
  const { items: most, itemCharacters } = SALAD_COMMAND_LIMITS;
  if (items.length > most) {
    throw new Error(
      `Salad takes a command of ${most} items at most; this one has ${items.length}.`,
    );
  }
  for (const [index, item] of items.entries()) {
    if (item.length === 0 || item.length > itemCharacters) {
      throw new Error(
        `Salad takes command items of 1 to ${itemCharacters.toLocaleString("en-US")} characters; item ${index} has ${item.length}.`,
      );
    }
  }
  return [...items];
}

/**
 * The container's environment: Salad takes values of 1 to 1,000 characters, so empty ones are
 * left out, and a longer one stops the creation rather than be cut.
 */
function environment(env: Record<string, string>): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value === "") continue;
    if (value.length > 1000) {
      throw new Error(
        `Salad takes environment values of 1,000 characters at most; ${name} has ${value.length}.`,
      );
    }
    kept[name] = value;
  }
  return kept;
}

/**
 * Where a group's instance is on its way to running, from one read of its instances
 * (docs/web/salad/list-container-group-instances.md): its state, its `update_time`, when it
 * entered that state, and `pulling_progress` while it downloads its image: a fraction from 0 to 1,
 * though the docs call it a percentage (0.24 on 2026-12-11, when Salad's console had passed about
 * 19%), given as a percentage to a tenth of a point, within 0 to 100. Of several instances, the
 * one furthest on its way, a stopping one last. Nothing when Salad lists no instance yet.
 */
export function instancePhase(
  listed: unknown,
): Pick<Pod, "phase" | "phaseSince" | "pullingProgress"> {
  const items = (listed as { instances?: unknown } | undefined)?.instances;
  if (!Array.isArray(items)) return {};
  const rank = (phase: PodPhase) => (phase === "stopping" ? -1 : POD_PHASES.indexOf(phase));
  const seen = items.flatMap(
    (item: { state?: unknown; update_time?: unknown; pulling_progress?: unknown }) => {
      const { state, update_time, pulling_progress } = item ?? {};
      if (!isPodPhase(state)) return [];
      const since = typeof update_time === "string" ? Date.parse(update_time) : Number.NaN;
      const progress =
        state === "downloading" &&
        typeof pulling_progress === "number" &&
        Number.isFinite(pulling_progress)
          ? // Rounded first: 0.29 * 100 is 28.999999999999996.
            Math.max(0, Math.min(100, Math.round(pulling_progress * 1000) / 10))
          : undefined;
      return [{ phase: state, since, progress }];
    },
  );
  const [furthest] = seen.sort((a, b) => rank(b.phase) - rank(a.phase));
  if (!furthest) return {};
  return {
    phase: furthest.phase,
    ...(Number.isFinite(furthest.since) ? { phaseSince: new Date(furthest.since) } : {}),
    ...(furthest.progress === undefined ? {} : { pullingProgress: furthest.progress }),
  };
}

/** A group's instance as Codeman reads it: its machine, its state, and since when, in ms. */
export interface SeenInstance {
  machine: string;
  state: string;
  /** `update_time`: when the instance last changed its state; undefined when unreadable. */
  since?: number | undefined;
}

/** A group's instances, as `GET .../instances` lists them; none when the answer lists none. */
export function parseInstances(listed: unknown): SeenInstance[] {
  const items = (listed as { instances?: unknown } | undefined)?.instances;
  if (!Array.isArray(items)) return [];
  return items.flatMap((item: { machine_id?: unknown; state?: unknown; update_time?: unknown }) => {
    const { machine_id, state, update_time } = item ?? {};
    if (typeof machine_id !== "string" || typeof state !== "string") return [];
    const since = typeof update_time === "string" ? Date.parse(update_time) : Number.NaN;
    return [{ machine: machine_id, state, since: Number.isFinite(since) ? since : undefined }];
  });
}

/**
 * When a group's instance stopped, in ms since the epoch, from one read of its instances and what
 * this process saw before (`known`): a `stopping` instance's `update_time`, the moment it began to
 * stop, else the end `NodeWatch` saw. Undefined while an instance is placed or runs, and when
 * neither tells: Salad lists no instance of a group that no longer runs, and the start of a
 * stopped one is no longer told either (docs/web/salad/get-container-group-instance.md).
 */
export function stoppedAt(
  seen: readonly SeenInstance[],
  known: BilledSpan | undefined,
): number | undefined {
  if (seen.some((instance) => instance.state !== "stopping")) return undefined;
  const stops = seen.flatMap(({ since }) => (since === undefined ? [] : [since]));
  if (stops.length > 0) return Math.max(...stops);
  return known?.to;
}

/** The time Salad bills a pod for, in ms since the epoch: `to` is unset while it runs. */
export interface BilledSpan {
  from: number;
  to?: number | undefined;
}

/**
 * What was seen of each group's instance, over the reads of one process: the pod check's, or
 * one key job's.
 *
 * - **Its machines.** A group of one replica whose instance is seen creating or running its
 *   container on a second machine moved: Salad lost the first node and placed the pod on another,
 *   which a pod's own exit does not cause, its group never restarting it (`restart_policy: never`;
 *   risk 1 of the plan for Salad pods). A node lost with no replacement seen yet is not told apart.
 *   A machine seen only downloading the image does not count: the container never ran there, and
 *   Salad billed nothing, as on a node Codeman moved the pod from (`Salad.reallocate`).
 * - **When it ran.** Salad bills an instance per second while it is `running`, not while it is
 *   allocated, downloads its image or is created (docs/web/salad/saladcloud-pricing.md,
 *   "Billing"). A running instance's `update_time` is when it started running; the first read that
 *   no longer shows it running ends it, at a `stopping` instance's `update_time`, else at that
 *   read. Its billed time is unknown when it moved, ran on two instances at once, ran again after
 *   it stopped, or was never seen running with a readable time.
 */
export class NodeWatch {
  readonly #machines = new Map<string, Set<string>>();
  readonly #runs = new Map<string, { from?: number; to?: number; unclear: boolean }>();

  /** Records one read of a group's instances, made at `at`. */
  record(id: string, seen: readonly SeenInstance[], at: number): void {
    const machines = this.#machines.get(id) ?? new Set<string>();
    for (const { machine, state } of seen) {
      if (state === "creating" || state === "running") machines.add(machine);
    }
    this.#machines.set(id, machines);

    const run = this.#runs.get(id) ?? { unclear: false };
    this.#runs.set(id, run);
    const running = seen.filter((one) => one.state === "running");
    const [instance] = running;
    if (
      running.length > 1 ||
      (instance && (instance.since === undefined || run.to !== undefined))
    ) {
      run.unclear = true;
    } else if (instance?.since !== undefined) {
      run.from = Math.min(run.from ?? instance.since, instance.since);
    } else if (run.from !== undefined && run.to === undefined) {
      const stopping = seen.find((one) => one.state === "stopping" && one.since !== undefined);
      run.to = Math.max(run.from, stopping?.since ?? at);
    }
  }

  moved(id: string): boolean {
    return (this.#machines.get(id)?.size ?? 0) > 1;
  }

  /** The time Salad bills the group for, as far as the reads saw it; undefined when unknown. */
  billed(id: string): BilledSpan | undefined {
    const run = this.#runs.get(id);
    if (!run || run.unclear || run.from === undefined || this.moved(id)) return undefined;
    return { from: run.from, to: run.to };
  }
}
