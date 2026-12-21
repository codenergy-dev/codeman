import assert from "node:assert/strict";
import { test } from "node:test";
import type { Fetch } from "../budget.ts";
import { podBootstrap } from "../gateway/bootstrap.ts";
import { TEST_BOOTSTRAP } from "../testing/fake-releases.ts";
import { containerMemoryMb, instancePhase, memoryGb, Salad, saladFetch } from "./salad.ts";

function near(actual: number | undefined, expected: number): void {
  assert.ok(actual !== undefined && Math.abs(actual - expected) < 1e-12, `${actual} ≉ ${expected}`);
}

function fakeFetch(responses: (unknown | Response)[]): {
  fetch: Fetch;
  calls: [string, RequestInit][];
} {
  const calls: [string, RequestInit][] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    calls.push([url, init]);
    const body = responses.shift();
    if (body instanceof Response) return body;
    return new Response(JSON.stringify(body), { status: 200 });
  }) as Fetch;
  return { fetch: fetchFn, calls };
}

const ACCOUNT = { key: "sk", organization: "acme", project: "codeman" };
/** Waits nothing, between a request's tries. */
const NO_WAIT = async () => {};
const BASE = "https://api.salad.com/api/public/organizations/acme";
const CONTAINERS = `${BASE}/projects/codeman/containers`;

const classes = {
  items: [
    {
      id: "11111111-1111-4111-8111-111111111111",
      name: "RTX 4090 (24 GB)",
      gpu_class_type: "community",
      prices: [
        { priority: "high", price: "0.440" },
        { priority: "medium", price: "0.347" },
        { priority: "low", price: "0.253" },
        { priority: "batch", price: "0.160" },
      ],
      min_vcpu: 1,
      max_vcpu: 16,
      min_ram: 1024,
      max_ram: 30720,
      max_storage: 268435456000,
    },
    {
      id: "22222222-2222-4222-8222-222222222222",
      name: "RTX PRO 6000 (96 GB)",
      gpu_class_type: "secure",
      prices: [{ priority: "high", price: "1.80" }],
    },
  ],
};

const group = {
  name: "codeman-0123456789abcdef",
  display_name: "codeman-acme-s",
  create_time: "2026-10-29T12:00:00Z",
  priority: "high",
  container: {
    image: "ghcr.io/x/pod@sha256:1",
    environment_variables: { CODEMAN_ORGANIZATION: "acme", CODEMAN_POD_SETTINGS: "s" },
    resources: { gpu_classes: ["11111111-1111-4111-8111-111111111111"] },
  },
  current_state: { status: "deploying", instance_status_counts: { running_count: 0 } },
  networking: { dns: "codeman-0123-abcd.salad.cloud" },
};

const spec = {
  name: "codeman-acme-s",
  image: "ghcr.io/x/pod@sha256:1",
  env: { CODEMAN_POD_SETTINGS: "s", CODEMAN_POOL: "" },
  port: 8080,
  gpuType: "RTX 4090 (24 GB)",
  diskGb: 80,
  hosts: ["community"] as const,
};

test("needs the organization and the project beside the key", () => {
  assert.throws(() => new Salad({ key: "sk" }), /CODEMAN_SALAD_ORGANIZATION/);
});

test("creates a group of one replica that never restarts, behind an open Container Gateway", async () => {
  const { fetch, calls } = fakeFetch([classes, group]);
  const created = await new Salad(ACCOUNT, fetch).pods.create(spec);
  const [listUrl, listInit] = calls[0] ?? [];
  assert.equal(listUrl, `${BASE}/gpu-classes`);
  assert.equal(new Headers(listInit?.headers).get("salad-api-key"), "sk");
  const [url, init] = calls[1] ?? [];
  assert.equal(url, CONTAINERS);
  assert.equal(init?.method, "POST");
  assert.equal(new Headers(init?.headers).get("salad-api-key"), "sk");
  const body = JSON.parse(String(init?.body));
  assert.match(body.name, /^codeman-[0-9a-f]{16}$/);
  assert.deepEqual(
    { ...body, name: undefined },
    {
      name: undefined,
      display_name: "codeman-acme-s",
      container: {
        image: "ghcr.io/x/pod@sha256:1",
        // An empty value is left out: Salad takes values of 1 character or more.
        environment_variables: { CODEMAN_POD_SETTINGS: "s" },
        priority: "high",
        resources: {
          cpu: 8,
          // The class allows 30 GB at most.
          memory: 30720,
          gpu_classes: ["11111111-1111-4111-8111-111111111111"],
          storage_amount: 80 * 1024 ** 3,
        },
      },
      replicas: 1,
      restart_policy: "never",
      autostart_policy: true,
      networking: {
        protocol: "http",
        port: 8080,
        auth: false,
        load_balancer: "least_number_of_connections",
        single_connection_limit: false,
        client_request_timeout: 100000,
        server_response_timeout: 100000,
      },
    },
  );
  assert.equal(created.id, "codeman-0123456789abcdef");
  assert.equal(created.status, "starting");
  assert.equal(created.gpuType, "RTX 4090 (24 GB)");
  assert.equal(created.host, "community");
  near(created.pricePerSecond, 0.44 / 3600);
  assert.equal(created.createdAt.toISOString(), "2026-10-29T12:00:00.000Z");
});

test("creates at the settings' priority, with the shared memory vLLM asks for", async () => {
  const { fetch, calls } = fakeFetch([classes, { ...group, priority: "batch" }]);
  const created = await new Salad(ACCOUNT, fetch).pods.create({
    ...spec,
    priority: "batch",
    sharedMemoryGb: 8,
  });
  const body = JSON.parse(String(calls[1]?.[1]?.body));
  assert.equal(body.container.priority, "batch");
  assert.equal(body.container.resources.shm_size, 8192);
  near(created.pricePerSecond, 0.16 / 3600);
});

test("a group's pod gets the host memory its generators need, within its class's bounds", async () => {
  // 37 GB, in Salad's MB (MiB) rounded up to whole GB, above the 32 GB a pod gets by default.
  const { fetch, calls } = fakeFetch([classes, group]);
  const salad = new Salad(ACCOUNT, fetch);
  await salad.pods.create({
    ...spec,
    gpuType: "RTX PRO 6000 (96 GB)",
    hosts: ["secure"],
    hostMemoryGb: 37,
  });
  assert.equal(JSON.parse(String(calls[1]?.[1]?.body)).container.resources.memory, 35_840);
  // A need below the default keeps it; a class's floor still holds.
  assert.equal(containerMemoryMb({ hostMemoryGb: 8 }, { name: "A" }), 32_768);
  assert.equal(containerMemoryMb({}, { name: "A", min_ram: 40_960 }), 40_960);
  // Without a class's bound, Salad's 60 GB.
  assert.throws(
    () => containerMemoryMb({ hostMemoryGb: 70 }, { name: "RTX PRO 6000 (96 GB)" }),
    /60 GB of memory at most, and this pod.s generators need 70 GB/,
  );
});

test("refuses a class that cannot give the pod's host memory, before creating anything", async () => {
  const { fetch, calls } = fakeFetch([classes]);
  await assert.rejects(new Salad(ACCOUNT, fetch).pods.create({ ...spec, hostMemoryGb: 37 }), {
    message:
      "Salad gives a container of RTX 4090 (24 GB) 30 GB of memory at most, and this pod's generators need 37 GB (35840 MB), so no pod was created: use another GPU class, or fewer or smaller generators.",
  });
  assert.equal(calls.length, 1, "the classes' read only");
});

test("refuses a class on hosts that `hosts` does not allow, before creating anything", async () => {
  const { fetch, calls } = fakeFetch([classes]);
  await assert.rejects(
    new Salad(ACCOUNT, fetch).pods.create({ ...spec, hosts: undefined }),
    /runs on community hosts.*add `community` to `hosts`/,
  );
  assert.equal(calls.length, 1);
});

test("refuses an unknown class, priority or a disk beyond Salad's", async () => {
  const salad = new Salad(ACCOUNT, fakeFetch([classes]).fetch);
  await assert.rejects(
    salad.pods.create({ ...spec, gpuType: "RTX 9999" }),
    /no GPU class "RTX 9999"/,
  );
  await assert.rejects(
    salad.pods.create({ ...spec, priority: "on-demand" }),
    /no priority `on-demand`/,
  );
  await assert.rejects(salad.pods.create({ ...spec, diskGb: 300 }), /250 GB of disk at most/);
});

test("prices a class by name, ignoring case, per host kind and priority, reading classes once", async () => {
  const { fetch, calls } = fakeFetch([classes]);
  const salad = new Salad(ACCOUNT, fetch);
  near(await salad.pods.price("rtx 4090 (24 gb)", "community"), 0.44 / 3600);
  near(await salad.pods.price("RTX 4090 (24 GB)", "community", "low"), 0.253 / 3600);
  near(await salad.pods.price("RTX PRO 6000 (96 GB)"), 1.8 / 3600);
  await assert.rejects(salad.pods.price("RTX 4090 (24 GB)"), /runs on community hosts/);
  await assert.rejects(salad.pods.price("RTX PRO 6000 (96 GB)", "secure", "batch"), /no price/);
  assert.equal(calls.length, 1);
});

test("a failed read of the classes is read again", async () => {
  const unavailable = () => new Response("", { status: 503 });
  const { fetch, calls } = fakeFetch([...Array.from({ length: 4 }, unavailable), classes]);
  const salad = new Salad(ACCOUNT, fetch, NO_WAIT);
  await assert.rejects(salad.pods.price("RTX 4090 (24 GB)", "community"), /failed with 503/);
  near(await salad.pods.price("RTX 4090 (24 GB)", "community"), 0.44 / 3600);
  assert.equal(calls.length, 5);
});

test("reads a GPU's memory from its class's name", async () => {
  const salad = new Salad(ACCOUNT, fakeFetch([classes]).fetch);
  assert.equal(await salad.pods.memory?.("RTX 4090 (24 GB)"), 24);
  assert.equal(memoryGb("RTX 5090 Laptop (24 GB)"), 24);
  assert.equal(memoryGb("Some GPU"), undefined);
});

test("maps a group's states, running only with a running instance", async () => {
  const states: [string, number, string][] = [
    ["pending", 0, "starting"],
    ["deploying", 0, "starting"],
    ["running", 0, "starting"],
    ["running", 1, "running"],
    ["stopped", 0, "stopped"],
    ["succeeded", 0, "stopped"],
    ["failed", 0, "failed"],
    ["something-new", 0, "starting"],
  ];
  const { fetch } = fakeFetch(
    states.flatMap(([status, running, expected], index) => [
      { ...group, current_state: { status, instance_status_counts: { running_count: running } } },
      // The classes once, then a starting group's instances, which say whether a node holds it.
      ...(index === 0 ? [classes] : []),
      ...(expected === "starting" ? [{ instances: [] }] : []),
    ]),
  );
  const salad = new Salad(ACCOUNT, fetch);
  for (const [status, running, expected] of states) {
    assert.equal((await salad.pods.get(group.name))?.status, expected, `${status}, ${running}`);
  }
});

test("a starting group is allocated once a node downloads, creates or runs its instance", async () => {
  const starting = { ...group, current_state: { status: "deploying" } };
  const instances = (state: string) => ({ instances: [{ state }] });
  const { fetch, calls } = fakeFetch([
    starting,
    classes,
    instances("allocating"),
    starting,
    instances("downloading"),
    starting,
    new Response("", { status: 404 }),
    {
      ...group,
      current_state: { status: "running", instance_status_counts: { running_count: 1 } },
    },
  ]);
  const salad = new Salad(ACCOUNT, fetch);
  assert.equal((await salad.pods.get(group.name))?.allocated, false);
  assert.equal(calls[2]?.[0], `${CONTAINERS}/${group.name}/instances`);
  assert.equal((await salad.pods.get(group.name))?.allocated, true);
  assert.equal((await salad.pods.get(group.name))?.allocated, undefined, "not listed");
  const running = await salad.pods.get(group.name);
  assert.deepEqual([running?.status, running?.allocated], ["running", undefined]);
  assert.equal(calls.length, 8, "a running group's instances are not read");
});

test("a pod's phase is its instance's state, since its update_time, with the image's progress", async () => {
  const starting = { ...group, current_state: { status: "deploying" } };
  const { fetch } = fakeFetch([
    starting,
    classes,
    { instances: [] },
    starting,
    { instances: [{ machine_id: "m1", state: "allocating", update_time: "2026-10-29T12:00:01Z" }] },
    starting,
    {
      instances: [
        {
          machine_id: "m1",
          state: "downloading",
          update_time: "2026-10-29T12:00:08Z",
          // A fraction, though the docs say a percentage.
          pulling_progress: 0.425,
        },
      ],
    },
    starting,
    // Of two instances, the one furthest on its way; a stopping one last.
    {
      instances: [
        { machine_id: "m1", state: "stopping", update_time: "2026-10-29T12:11:00Z" },
        { machine_id: "m2", state: "creating", pulling_progress: 1 },
      ],
    },
    {
      ...group,
      current_state: { status: "running", instance_status_counts: { running_count: 1 } },
    },
  ]);
  const salad = new Salad(ACCOUNT, fetch);
  const read = async () => {
    const pod = await salad.pods.get(group.name);
    return [pod?.phase, pod?.phaseSince?.toISOString(), pod?.pullingProgress, pod?.allocated];
  };
  assert.deepEqual(await read(), [undefined, undefined, undefined, false], "no instance yet");
  assert.deepEqual(await read(), ["allocating", "2026-10-29T12:00:01.000Z", undefined, false]);
  assert.deepEqual(await read(), ["downloading", "2026-10-29T12:00:08.000Z", 42.5, true]);
  assert.deepEqual(await read(), ["creating", undefined, undefined, true]);
  // A running group's instances are not read: running, since an unknown time.
  assert.deepEqual(await read(), ["running", undefined, undefined, undefined]);
});

test("Salad's pulling_progress is a fraction, read as a percentage to a tenth, within 0 to 100", () => {
  const progress = (pulling_progress: unknown) =>
    instancePhase({ instances: [{ state: "downloading", pulling_progress }] }).pullingProgress;
  // 0.24 on 2026-12-11, when Salad's console had passed about 19%.
  assert.equal(progress(0.24), 24);
  assert.equal(progress(0.29), 29, "not 28.999999999999996");
  assert.equal(progress(0.4567), 45.7);
  assert.equal(progress(0), 0);
  assert.equal(progress(1), 100);
  assert.equal(progress(1.5), 100);
  assert.equal(progress(-0.1), 0);
  assert.equal(progress(Number.NaN), undefined);
  assert.equal(progress("0.5"), undefined);
});

test("Salad bills a group from its instance's start of running, as seen on one machine", async () => {
  const T = "2026-11-24T12:04:00Z";
  const starting = { ...group, current_state: { status: "deploying" } };
  const on = (machine_id: string, state: string, update_time?: string) => ({
    instances: [{ machine_id, state, ...(update_time ? { update_time } : {}) }],
  });
  // Seen downloading on m1 while starting, then running there.
  const watched = fakeFetch([
    starting,
    classes,
    on("m1", "downloading", "2026-11-24T12:00:30Z"),
    on("m1", "running", T),
  ]);
  const salad = new Salad(ACCOUNT, watched.fetch);
  await salad.pods.get(group.name);
  assert.deepEqual(await salad.pods.billedSince?.(group.name), new Date(T));
  assert.equal(watched.calls.at(-1)?.[0], `${CONTAINERS}/${group.name}/instances`);

  const billed = async (...reads: unknown[]) => {
    const { fetch } = fakeFetch([starting, classes, ...reads]);
    const fresh = new Salad(ACCOUNT, fetch);
    await fresh.pods.get(group.name);
    return fresh.pods.billedSince?.(group.name);
  };
  // It moved: Salad placed it on another machine.
  assert.equal(
    await billed(on("m1", "running", T), on("m2", "running", "2026-11-24T12:20:00Z")),
    undefined,
  );
  // It does not run yet, or its time is unreadable, or Salad lists no instances.
  assert.equal(await billed(on("m1", "downloading", T), on("m1", "creating", T)), undefined);
  assert.equal(await billed(on("m1", "creating", T), on("m1", "running")), undefined);
  assert.equal(await billed(on("m1", "creating", T), new Response("", { status: 404 })), undefined);
});

test("Salad stopped billing a group whose instance stopped: at its stop, else when it was last seen running", async () => {
  const on = (machine_id: string, state: string, update_time?: string) => ({
    instances: [{ machine_id, state, ...(update_time ? { update_time } : {}) }],
  });
  const until = async (...reads: unknown[]) => {
    const { fetch, calls } = fakeFetch(reads);
    const salad = new Salad(ACCOUNT, fetch);
    for (let i = 1; i < reads.length; i++) await salad.pods.billedSince?.(group.name);
    const stopped = await salad.pods.billedUntil?.(group.name);
    assert.equal(calls.at(-1)?.[0], `${CONTAINERS}/${group.name}/instances`);
    return stopped;
  };
  // A sweep's first read: its instance stops since 12:51, which a gateway's exit begins.
  assert.deepEqual(
    await until(on("m1", "stopping", "2026-11-26T12:51:00Z")),
    new Date("2026-11-26T12:51:00Z"),
  );
  // This process saw it run, and then no instance at all: its stop is the first read without it.
  const T = "2026-11-26T12:28:00Z";
  const seen = await until(on("m1", "running", T), { instances: [] }, { instances: [] });
  assert.ok(seen && seen.getTime() >= Date.parse(T), "after its start, at the read without it");
  // It still runs, or Salad lists none and this process never saw it run, or not at all.
  assert.equal(await until(on("m1", "running", T)), undefined);
  assert.equal(await until({ instances: [] }), undefined);
  assert.equal(await until(on("m1", "stopping")), undefined);
  assert.equal(await until(new Response("", { status: 404 })), undefined);
});

test("a deleted group is gone, and deleting it again is not an error", async () => {
  const { fetch, calls } = fakeFetch([
    new Response("", { status: 404 }),
    new Response("", { status: 202 }),
    new Response("", { status: 404 }),
  ]);
  const salad = new Salad(ACCOUNT, fetch);
  assert.equal(await salad.pods.get(group.name), undefined);
  await salad.pods.terminate(group.name);
  await salad.pods.terminate(group.name);
  assert.equal(calls[1]?.[0], `${CONTAINERS}/${group.name}`);
  assert.equal(calls[1]?.[1]?.method, "DELETE");
});

test("the gateway's address is the group's DNS name, once Salad gives one", async () => {
  const { fetch } = fakeFetch([
    { ...group, networking: null },
    group,
    { ...group, networking: { dns: "https://already.salad.cloud" } },
  ]);
  const salad = new Salad(ACCOUNT, fetch);
  await assert.rejects(salad.pods.url(group.name, 8080), /no address/);
  assert.equal(await salad.pods.url(group.name, 8080), "https://codeman-0123-abcd.salad.cloud");
  assert.equal(await salad.pods.url(group.name, 8080), "https://already.salad.cloud");
});

test("lists the project's groups whose environment matches", async () => {
  const other = {
    ...group,
    name: "someone-else",
    container: { ...group.container, environment_variables: { APP: "x" } },
  };
  const { fetch, calls } = fakeFetch([{ items: [group, other] }, classes]);
  const pods = await new Salad(ACCOUNT, fetch).pods.list({ CODEMAN_ORGANIZATION: "acme" });
  assert.equal(calls[0]?.[0], CONTAINERS);
  assert.deepEqual(
    pods.map(({ id }) => id),
    [group.name],
  );
});

test("errors say what Salad's problem details say, never an HTML page nor the key", async () => {
  const problem = new Response(
    JSON.stringify({ type: "x", title: "Bad Request", detail: "The image is not valid." }),
    { status: 400 },
  );
  const page = () => new Response("<html><body>sk Gateway error</body></html>", { status: 502 });
  const salad = new Salad(
    ACCOUNT,
    fakeFetch([classes, problem, ...Array.from({ length: 4 }, page)]).fetch,
    NO_WAIT,
  );
  await assert.rejects(
    salad.pods.create(spec),
    (error: Error) =>
      /failed with 400: Bad Request — The image is not valid\./.test(error.message) &&
      !error.message.includes("sk"),
  );
  await assert.rejects(
    salad.pods.get(group.name),
    (error: Error) =>
      error.message.endsWith("failed with 502 after 4 tries.") && !error.message.includes("html"),
  );
});

test("refuses an environment value longer than Salad takes", async () => {
  const salad = new Salad(ACCOUNT, fakeFetch([classes]).fetch);
  await assert.rejects(
    salad.pods.create({ ...spec, env: { CODEMAN_FIT: "x".repeat(1001) } }),
    /CODEMAN_FIT has 1001/,
  );
});

test("the bootstrap's command replaces the image's, and its environment fits Salad's values", async () => {
  const bootstrap = podBootstrap(TEST_BOOTSTRAP);
  const { fetch, calls } = fakeFetch([classes, group]);
  await new Salad(ACCOUNT, fetch).pods.create({
    ...spec,
    command: bootstrap.command,
    env: { ...bootstrap.env, CODEMAN_POD_SETTINGS: "s" },
  });
  const { container } = JSON.parse(String(calls[1]?.[1]?.body));
  assert.deepEqual(container.command, bootstrap.command);
  assert.deepEqual(container.environment_variables, {
    ...bootstrap.env,
    CODEMAN_POD_SETTINGS: "s",
  });
  // A gateway's URL at a long repository's commit stays far below Salad's 1,000 characters.
  for (const value of Object.values(bootstrap.env)) assert.ok(value.length < 200, value);
});

test("refuses a command beyond Salad's items, before creating anything", async () => {
  const cases: [string[], RegExp][] = [
    [Array.from({ length: 101 }, () => "x"), /a command of 100 items at most; this one has 101/],
    [["/bin/sh", "x".repeat(1001)], /items of 1 to 1,000 characters; item 1 has 1001/],
    [["/bin/sh", ""], /item 1 has 0/],
  ];
  for (const [command, message] of cases) {
    const { fetch, calls } = fakeFetch([classes]);
    await assert.rejects(new Salad(ACCOUNT, fetch).pods.create({ ...spec, command }), message);
    assert.equal(calls.length, 1, "only the classes were read");
  }
});

test("reallocates the group's downloading instance with a POST that Salad accepts with 202", async () => {
  const instance = "db3a4591-efc3-46c0-b06a-3d820c0ec100";
  const listed = (state: string) => ({
    instances: [{ id: instance, machine_id: "m1", state, update_time: "2026-12-11T12:00:08Z" }],
  });
  const { fetch, calls } = fakeFetch([listed("downloading"), new Response(null, { status: 202 })]);
  const salad = new Salad(ACCOUNT, fetch);
  assert.equal(await salad.pods.reallocate?.(group.name), true);
  assert.equal(calls[0]?.[0], `${CONTAINERS}/${group.name}/instances`);
  assert.equal(calls[1]?.[0], `${CONTAINERS}/${group.name}/instances/${instance}/reallocate`);
  assert.equal(calls[1]?.[1].method, "POST");
  assert.equal(calls[1]?.[1].body, null);
  assert.deepEqual(calls[1]?.[1].headers, { "Salad-Api-Key": "sk" });

  // An instance past its download, or none listed: nothing is asked.
  const done = fakeFetch([listed("creating"), { instances: [] }]);
  const finished = new Salad(ACCOUNT, done.fetch);
  assert.equal(await finished.pods.reallocate?.(group.name), false);
  assert.equal(await finished.pods.reallocate?.(group.name), false);
  assert.equal(done.calls.length, 2);
});

test("a refused reallocation says why, without the path that names the organization and the project", async () => {
  const instance = "db3a4591-efc3-46c0-b06a-3d820c0ec100";
  const refused = new Response(
    JSON.stringify({ title: "Too Many Requests", status: 429, instance: `${CONTAINERS}/x` }),
    { status: 429 },
  );
  const { fetch } = fakeFetch([
    { instances: [{ id: instance, machine_id: "m1", state: "downloading" }] },
    refused,
  ]);
  const salad = new Salad(ACCOUNT, fetch);
  await assert.rejects(salad.pods.reallocate?.(group.name) ?? Promise.resolve(), (error: Error) => {
    assert.equal(error.message, "Salad POST .../reallocate failed with 429: Too Many Requests");
    return true;
  });
});

test("a machine the instance only downloaded on is no move: Salad billed nothing there", async () => {
  const T = "2026-12-11T12:20:00Z";
  const starting = { ...group, current_state: { status: "deploying" } };
  const on = (machine_id: string, state: string, update_time?: string) => ({
    instances: [{ machine_id, state, ...(update_time ? { update_time } : {}) }],
  });
  const { fetch } = fakeFetch([
    starting,
    classes,
    on("m1", "downloading", "2026-12-11T12:00:08Z"),
    on("m2", "running", T),
  ]);
  const salad = new Salad(ACCOUNT, fetch);
  await salad.pods.get(group.name);
  assert.deepEqual(await salad.pods.billedSince?.(group.name), new Date(T));
});

/** Records each wait between a request's tries, in ms. */
function waits(): { wait: (ms: number) => Promise<void>; seen: number[] } {
  const seen: number[] = [];
  return { seen, wait: async (ms) => void seen.push(ms) };
}

test("a DELETE that Salad's gateway answers 504 is tried again, after a wait", async () => {
  const { fetch, calls } = fakeFetch([
    new Response("", { status: 504 }),
    new Response("", { status: 202 }),
  ]);
  const { wait, seen } = waits();
  await new Salad(ACCOUNT, fetch, wait).pods.terminate(group.name);
  assert.deepEqual(
    calls.map(([url, init]) => [init.method, url]),
    [
      ["DELETE", `${CONTAINERS}/${group.name}`],
      ["DELETE", `${CONTAINERS}/${group.name}`],
    ],
  );
  assert.deepEqual(seen, [2_000]);
  // A 404 is no group to delete, as before: never tried again.
  const gone = fakeFetch([new Response("", { status: 404 })]);
  await new Salad(ACCOUNT, gone.fetch, wait).pods.terminate(group.name);
  assert.equal(gone.calls.length, 1);
});

test("a GET answered 503 three times, then 200, waits 2, 4 and 8 s, and reads the answer", async () => {
  const unavailable = () => new Response("", { status: 503 });
  const { fetch, calls } = fakeFetch([...Array.from({ length: 3 }, unavailable), group]);
  const { wait, seen } = waits();
  const pod = await new Salad(ACCOUNT, fetch, wait).pods.url(group.name, 8080);
  assert.equal(pod, "https://codeman-0123-abcd.salad.cloud");
  assert.equal(calls.length, 4);
  assert.deepEqual(seen, [2_000, 4_000, 8_000]);
  // The key goes with each try.
  for (const [, init] of calls) {
    assert.equal((init.headers as Record<string, string>)["Salad-Api-Key"], "sk");
  }
});

test("a POST answered 503 is never tried again: it may have created the group", async () => {
  const { fetch, calls } = fakeFetch([classes, new Response("", { status: 503 })]);
  const { wait, seen } = waits();
  await assert.rejects(new Salad(ACCOUNT, fetch, wait).pods.create(spec), (error: Error) =>
    /^Salad POST \S+ failed with 503\.$/.test(error.message),
  );
  assert.deepEqual(
    calls.map(([, init]) => init.method),
    ["GET", "POST"],
  );
  assert.deepEqual(seen, []);
});

test("a request that keeps failing gives up after 4 tries, its error keeping the last status", async () => {
  const failing = () => new Response("", { status: 504 });
  const { fetch, calls } = fakeFetch(Array.from({ length: 4 }, failing));
  const { wait, seen } = waits();
  await assert.rejects(new Salad(ACCOUNT, fetch, wait).pods.terminate(group.name), (error: Error) =>
    /^Salad DELETE \S+ failed with 504 after 4 tries\.$/.test(error.message),
  );
  assert.equal(calls.length, 4);
  assert.deepEqual(seen, [2_000, 4_000, 8_000]);
  // A network error on a GET is tried again too; on a POST, it is thrown at once.
  let tries = 0;
  const flaky = (async () => {
    tries++;
    if (tries === 1) throw new TypeError("fetch failed");
    return new Response("{}", { status: 200 });
  }) as Fetch;
  const { response } = await saladFetch(
    flaky,
    "https://api.salad.com/x",
    () => ({ method: "GET" }),
    wait,
  );
  assert.deepEqual([response.status, tries], [200, 2]);
  tries = 0;
  await assert.rejects(
    saladFetch(flaky, "https://api.salad.com/x", () => ({ method: "POST" }), wait),
    TypeError,
  );
  assert.equal(tries, 1);
});
