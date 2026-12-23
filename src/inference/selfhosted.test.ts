import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { after, test } from "node:test";
import { podBootstrap } from "../gateway/bootstrap.ts";
import { GATEWAY_VERSION, sha256 } from "../gateway/gateway.ts";
import type { FitReport } from "../gateway/pod.ts";
import { closeKey, openKey } from "../steps/keys.ts";
import { LAYOUT } from "../store/layout.ts";
import { MemoryStore } from "../store/memory.ts";
import type { Fields } from "../store/store.ts";
import { fakeGeneratorFiles } from "../testing/fake-generators.ts";
import { FakeGateways, FakeGpu } from "../testing/fake-gpu.ts";
import { FakePlatform, fakeServices } from "../testing/fake-platform.ts";
import {
  FakeOsv,
  fakeReleases,
  TEST_BOOTSTRAP,
  TEST_COMMIT,
  TEST_ENGINES,
  TEST_GATEWAY,
  TEST_NODE,
} from "../testing/fake-releases.ts";
import { FakeRuntime } from "../testing/fake-runtime.ts";
import {
  QWEN25_05B_CONFIG,
  QWEN25_05B_INFO,
  QWEN25_05B_SAFETENSORS,
  QWEN25_05B_WEIGHTS,
} from "../testing/gguf.ts";
import { seedRuns } from "../testing/ledger-runs.ts";
import { generatorsAlone } from "./generators.ts";
import { FitRefused, type PodSpec, PodStartFailure, RUNPOD_PHASE_WORDS } from "./gpu.ts";
import type { ModelHub } from "./huggingface.ts";
import { ENGINE_RELEASES, IMAGES_BEFORE_SALAD } from "./images.ts";
import { IMAGES_WITHOUT_OLLAMA_SETTINGS, ollama, SINGLE_RUN_IMAGES } from "./ollama.ts";
import type { OllamaModels } from "./ollama-registry.ts";
import { ConcurrencyReached, OpenFailure, ProfileUnavailable } from "./provider.ts";
import {
  CREATE_LEASE_MS,
  POOL_HOLDER,
  PodRegistry,
  type RegisteredPod,
  UNAVAILABLE_MINUTES,
} from "./registry.ts";
import {
  ALLOCATION_MINUTES,
  accountFingerprint,
  adminToken,
  END_ATTEMPTS,
  END_RETRY_MS,
  fitKey,
  generatorsDiskGb,
  ofOrganization,
  type PodHandle,
  PodInference,
  type PodSettings,
  type PodTakers,
  podCapacity,
  podSettingsKey,
  podVllm,
  releasePod,
  START_MINUTES,
  vllmDiskGb,
  waitedLine,
} from "./selfhosted.ts";
import { vllm } from "./vllm.ts";

const repository = { owner: "o", name: "r" };
/** The image pinned before shared pods: each task gets a pod of its own. */
const [ONE_RUN_IMAGE = ""] = [...SINGLE_RUN_IMAGES];
const settings: PodSettings = {
  model: "qwen3-coder:30b",
  engine: ollama,
  pods: [],
  gpuType: "GPU-A",
  image: ONE_RUN_IMAGE,
  reuse: "task",
};
/** An image built since shared pods: its gateway serves several runs. */
const SHARED_IMAGE = "ghcr.io/o/codeman-pod@sha256:1";
/** The settings key of a pod that a run creates: with what its bootstrap downloads. */
const keyOf = (pod: Parameters<typeof podSettingsKey>[0], holder: string) =>
  podSettingsKey({ ...pod, bootstrap: TEST_BOOTSTRAP }, holder);
const noWait = async () => undefined;
const near = (actual: number | undefined, expected: number) =>
  assert.ok(Math.abs((actual ?? Number.NaN) - expected) < 1e-9, `${actual} is not ${expected}`);

/**
 * Pods on a fake GPU cloud, with the pod registry in memory. By default each pod's gateway answers
 * as one that serves one run at a time; with `real`, Codeman's own gateway answers.
 */
function setup(
  options: {
    real?: boolean;
    image?: string;
    hub?: ModelHub;
    ollamaModels?: OllamaModels;
    noBilling?: boolean;
    billsWhileRunning?: boolean;
    releases?: ReturnType<typeof fakeReleases>;
    generatorPeaks?: Readonly<Record<string, number>>;
    generatorIdle?: Readonly<Record<string, number>>;
    reallocates?: boolean;
    replacesSlowPods?: boolean;
    imageSizes?: Readonly<Record<string, number>>;
  } = {},
) {
  const releases = options.releases ?? fakeReleases();
  let now = new Date("2026-10-03T12:00:00Z");
  const gpu = new FakeGpu({
    now: () => now,
    noBilling: options.noBilling === true,
    billsWhileRunning: options.billsWhileRunning === true,
    reallocates: options.reallocates === true,
    ...(options.replacesSlowPods ? { replacesSlowPods: true, phaseWords: RUNPOD_PHASE_WORDS } : {}),
  });
  const gateways = new FakeGateways(gpu, { real: options.real === true });
  after(() => gateways.close());
  const store = new MemoryStore();
  let wait: (ms: number) => Promise<void> = noWait;
  const make = (more: Partial<PodSettings> = {}, of = repository) =>
    new PodInference(
      { ...settings, ...(options.image ? { image: options.image } : {}), ...more },
      {
        repository: of,
        gpu,
        account: { key: "account-key" },
        store,
        now: () => now,
        fetch: gateways.fetch,
        wait: (ms) => wait(ms),
        ...(options.hub ? { hub: options.hub } : {}),
        ...(options.ollamaModels ? { ollamaModels: options.ollamaModels } : {}),
        ...(options.generatorPeaks ? { generatorPeaks: options.generatorPeaks } : {}),
        ...(options.generatorIdle ? { generatorIdle: options.generatorIdle } : {}),
        ...(options.imageSizes ? { imageSizes: options.imageSizes } : {}),
        releases,
      },
    );
  const open = async (
    task: string,
    runId: string,
    more: Partial<PodSettings> = {},
    of = repository,
    limit = 1,
  ) => {
    const provider = make(more, of);
    const runtime = new FakeRuntime();
    const opened = await provider.open(
      { task, runId, limit, reservationMs: 2 * 3_600_000 },
      runtime,
    );
    return { provider, opened, handle: JSON.parse(opened.handle) as PodHandle, runtime };
  };
  const registry = new PodRegistry(store, "o", () => now);
  const handOver = (
    handle: string,
    runtime = new FakeRuntime(),
    takers?: (pod: RegisteredPod) => Promise<PodTakers | undefined>,
  ) =>
    releasePod(gpu.pods, registry, handle, runtime, {
      provider: gpu.name,
      now: () => now,
      gateway: { accountKey: "account-key", fetch: gateways.fetch },
      ...(takers ? { takers } : {}),
    });
  const release = async (handle: string, runtime = new FakeRuntime()) =>
    (await handOver(handle, runtime)).pods;
  return {
    gpu,
    gateways,
    store,
    registry,
    releases,
    make,
    open,
    release,
    handOver,
    now: () => now,
    advance: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
    setWait: (next: (ms: number) => Promise<void>) => {
      wait = next;
    },
  };
}

test("a run creates a pod for its settings, held in the registry, and gives the agent a token for its gateway", async () => {
  const { gpu, gateways, registry, open } = setup();
  const { opened, handle } = await open("7", "300", {}, repository, 1.5);
  const spec = gpu.created[0];
  assert.equal(spec?.gpuType, "GPU-A");
  assert.equal(spec?.image, ONE_RUN_IMAGE);
  assert.equal(spec?.port, 8080);
  assert.equal(spec?.env.CODEMAN_ORGANIZATION, "o");
  assert.equal(spec?.env.CODEMAN_POD_SETTINGS, keyOf(settings, "o/r#7"));
  assert.equal(spec?.env.CODEMAN_MODEL, "qwen3-coder:30b");
  assert.equal(spec?.env.CODEMAN_START_BY, "2026-10-03T12:25:00.000Z");
  assert.equal(
    spec?.env.CODEMAN_START_WITHIN_MINUTES,
    undefined,
    "a provider that never moves a pod",
  );
  for (const name of ["CODEMAN_REPOSITORY", "CODEMAN_TASK", "CODEMAN_RUN", "CODEMAN_GROUP"]) {
    assert.equal(spec?.env[name], undefined, name);
  }
  const nonce = spec?.env.CODEMAN_NONCE ?? "";
  assert.equal(spec?.env.CODEMAN_ADMIN_SHA256, sha256(adminToken("account-key", nonce)));
  assert.ok(!JSON.stringify(spec?.env).includes("account-key"));
  // The bootstrap starts it: it downloads Node.js and the gateway, and checks both.
  const bootstrap = podBootstrap(TEST_BOOTSTRAP);
  assert.deepEqual(spec?.command, bootstrap.command);
  for (const [name, value] of Object.entries(bootstrap.env)) {
    assert.equal(spec?.env[name], value, name);
  }
  assert.equal(spec?.env.CODEMAN_BOOTSTRAP_GATEWAY_URL, TEST_GATEWAY.url);
  assert.equal(spec?.env.CODEMAN_BOOTSTRAP_NODE_SHA256, TEST_NODE.sha256);

  assert.equal(handle.podId, "pod1");
  assert.equal(handle.nonce, nonce);
  assert.equal(handle.holder, "o/r#7");
  assert.equal(handle.shared, undefined, "the image serves one run at a time");
  assert.equal(handle.start, Date.parse("2026-10-03T12:00:00Z"), "billing starts with the pod");
  assert.equal(opened.baseUrl, "https://pod1-8080.pods.test/v1");
  assert.equal(opened.contextLength, 65536);
  assert.deepEqual(opened.pods, [{ pod: "pod1", event: "created" }]);
  const run = gateways.state("pod1").run;
  assert.equal(run?.tokenSha256, sha256(opened.credential));
  assert.equal(run?.limit, 1.5);
  assert.equal(run?.pricePerSecond, 0.0002);
  assert.equal(run?.task, undefined);
  assert.equal(run?.alive, undefined, "a run whose job signs no life, as a check's");
  assert.ok(!opened.handle.includes(opened.credential));

  const [record] = await registry.live();
  assert.equal(record?.nonce, nonce);
  assert.equal(record?.status, "serving");
  assert.equal(record?.pod, "pod1");
  assert.deepEqual(
    record?.leases.map((lease) => [lease.holder, lease.kind, lease.run]),
    [["o/r#7", "run", "300"]],
  );
});

test("close reads the run's usage, costs its time, and keeps the pod for the task; a release terminates it", async () => {
  const { gpu, registry, open, advance, release } = setup();
  const { provider, opened } = await open("7", "300", {}, repository, 1.5);
  advance(30 * 60_000);
  gpu.billed.pod1 = 0.3;
  const usage = await provider.close(opened.handle, new FakeRuntime());
  assert.ok(Math.abs(usage.cost - 0.36) < 1e-9, "half an hour at US$ 0.72 per hour");
  assert.equal(usage.inputTokens, 3000);
  assert.equal(usage.requests, 2);
  assert.equal(usage.pod, "pod1");
  assert.equal(usage.keptPod, "pod1");
  assert.deepEqual(usage.podCosts, { pod1: 0.36 }, "its life so far, above its late billing");
  assert.ok(gpu.live.has("pod1"));
  assert.deepEqual(usage.pods, []);
  const [kept] = await registry.live();
  assert.deepEqual(
    kept?.leases.map((lease) => [lease.holder, lease.kind, lease.until.toISOString()]),
    [["o/r#7", "keep", "2026-10-03T12:45:00.000Z"]],
  );

  advance(60_000);
  const runtime = new FakeRuntime();
  const pods = await release(opened.handle, runtime);
  assert.deepEqual(pods, [
    {
      pod: "pod1",
      event: "terminated",
      reason: "the task does not go on to another run now, and no other task uses or keeps it",
      life: {
        record: kept?.nonce,
        provider: "fake",
        from: Date.parse("2026-10-03T12:00:00Z"),
        to: Date.parse("2026-10-03T12:31:00Z"),
        pricePerSecond: 0.0002,
      },
    },
  ]);
  assert.deepEqual(gpu.terminated, ["pod1"]);
  assert.deepEqual(await registry.live(), []);
});

test("the task's next run reuses its kept pod, with a new token and its own start", async () => {
  const { gpu, gateways, open, make, registry, advance } = setup();
  const first = await open("7", "300", {}, repository, 1.5);
  advance(10 * 60_000);
  await first.provider.close(first.opened.handle, new FakeRuntime());
  const [kept] = await registry.live();
  assert.deepEqual(
    kept?.leases.map((lease) => [lease.kind, lease.from?.toISOString()]),
    [["keep", "2026-10-03T12:10:00.000Z"]],
    "the keep lease records its start, the run's close",
  );
  advance(2 * 60_000);
  const second = await open("7", "301");
  assert.match(
    second.runtime.logged("info").join("\n"),
    /Pod pod1 waited 2\.0 minutes for this run since the task's run that kept it closed\./,
  );
  assert.equal(gpu.created.length, 1, "no new pod");
  assert.deepEqual(second.opened.pods, [{ pod: "pod1", event: "joined" }]);
  assert.equal(second.handle.podId, "pod1");
  assert.equal(second.handle.start, Date.parse("2026-10-03T12:12:00Z"));
  assert.notEqual(second.opened.credential, first.opened.credential);
  assert.equal(gateways.state("pod1").run?.tokenSha256, sha256(second.opened.credential));
  assert.match(
    second.runtime.logged("info").join("\n"),
    /Reusing pod pod1, kept from the task's last run/,
  );
  // The agent job of open-key's runs signs their life: the gateway is asked to stop them without.
  await second.provider.close(second.opened.handle, new FakeRuntime());
  const third = make();
  await third.open(
    { task: "7", runId: "302", limit: 1, reservationMs: 3_600_000, alive: true },
    new FakeRuntime(),
  );
  assert.equal(gateways.state("pod1").run?.alive, true);
});

test("a model change ends the task's keep lease on its pod, which no other task holds", async () => {
  const { gpu, open } = setup();
  const first = await open("7", "300");
  await first.provider.close(first.opened.handle, new FakeRuntime());
  const other = await open("7", "301", { model: "llama3.2" });
  assert.deepEqual(gpu.terminated, ["pod1"]);
  assert.equal(other.handle.podId, "pod2");
  assert.deepEqual(
    other.opened.pods?.map(({ pod, event, reason }) => [pod, event, reason]),
    [
      ["pod1", "terminated", "the task that kept it runs on other settings now"],
      ["pod2", "created", undefined],
    ],
  );
});

test("a run that opens its tools' pods too keeps the task's keep leases on other settings", async () => {
  const { gpu, store, make, open } = setup();
  const first = await open("7", "300");
  await first.provider.close(first.opened.handle, new FakeRuntime());
  // Its tool's pod, on other settings, opens beside the agent's, which may be the kept one.
  const tool = make({ model: "llama3.2" });
  await tool.open({ task: "7", runId: "301", ...RUN, siblings: true }, new FakeRuntime());
  assert.deepEqual(gpu.terminated, []);
  const kept = (await store.query("pools/o/pods")).find(({ fields }) => fields.pod === "pod1");
  assert.deepEqual(
    ((kept?.fields.leases ?? []) as { holder: string; kind: string }[]).map(({ holder, kind }) => [
      holder,
      kind,
    ]),
    [["o/r#7", "keep"]],
  );
});

test("with one pod per run, close terminates it", async () => {
  const { gpu, open } = setup();
  const { provider, opened } = await open("7", "300", { reuse: "run" });
  const usage = await provider.close(opened.handle, new FakeRuntime());
  assert.equal(usage.keptPod, undefined);
  assert.deepEqual(gpu.terminated, ["pod1"]);
  assert.deepEqual(
    usage.pods?.map(({ pod, event, reason }) => [pod, event, reason]),
    [["pod1", "terminated", "no run uses it and no task keeps it"]],
  );
});

test("a close whose pod does not answer still costs the run's time and terminates the pod", async () => {
  const { gpu, gateways, open, advance } = setup();
  const { provider, opened } = await open("7", "300");
  gateways.state("pod1").reachable = false;
  advance(5 * 60_000);
  const runtime = new FakeRuntime();
  const usage = await provider.close(opened.handle, runtime);
  assert.ok(Math.abs(usage.cost - 0.06) < 1e-9);
  assert.equal(usage.inputTokens, undefined);
  assert.equal(usage.keptPod, undefined);
  assert.deepEqual(gpu.terminated, ["pod1"]);
  assert.match(runtime.logged("warning")[0] ?? "", /Could not read the run's usage/);
});

test("a pod that never serves the model is terminated, and the failure says what was done with it", async () => {
  const { gpu, gateways, registry, open } = setup();
  gateways.state("pod1").ready = false;
  const failure = await open("7", "300").then(
    () => undefined,
    (error: unknown) => error,
  );
  assert.ok(failure instanceof OpenFailure);
  assert.match(failure.message, /not ready within 25 minutes/);
  assert.deepEqual(
    failure.pods.map(({ pod, event }) => [pod, event]),
    [
      ["pod1", "created"],
      ["pod1", "terminated"],
    ],
  );
  assert.equal(failure.pods[1]?.life?.from, Date.parse("2026-10-03T12:00:00Z"));
  assert.deepEqual(gpu.terminated, ["pod1"]);
  assert.deepEqual(await registry.live(), []);
});

test("a run that would pass the month's budget creates no pod", async () => {
  const { gpu, gateways, store, make } = setup();
  await seedRuns(store, {
    "100-1-7": { status: "closed", cost: 0.5, provider: "runpod", mode: "pod", month: "2000-01" },
    "200-1-8": { status: "closed", cost: 18.6, provider: "runpod", mode: "pod" },
    "300-1-7": { provider: "runpod", mode: "pod" },
  });
  const runtime = new FakeRuntime({
    inputs: {
      "encryption-secret": "s".repeat(32),
      task: "7",
      "task-budget": "2",
      "monthly-budget": "20",
      "ledger-run": "300-1-7",
      "agent-job-minutes": "60",
    },
  });
  await openKey(fakeServices(new FakePlatform(), runtime, undefined, make(), undefined, store));
  assert.equal(runtime.outputs.status, "over-budget");
  assert.equal(runtime.outputs["task-spent"], "0.5000");
  assert.equal(gpu.created.length, 0);
  assert.equal(gateways.calls.length, 0);
});

test("close-key reports the pod and whether it was kept, and records its pods' costs", async () => {
  const { gpu, store, make } = setup();
  const runpod = { provider: "runpod", mode: "pod" };
  await seedRuns(store, {
    "200-1-7": { ...runpod, status: "closed", cost: 0.3, pod: "old", podCost: 0.3 },
    "300-1-7": { ...runpod, status: "open", limit: 1, reservedAt: new Date() },
  });
  const provider = make({ pods: ["old"] });
  const opened = await provider.open(
    { task: "7", runId: "300", limit: 1, reservationMs: 2 * 3_600_000 },
    new FakeRuntime(),
  );
  gpu.billed.old = 0.42;
  const runtime = new FakeRuntime({ inputs: { handle: opened.handle, "ledger-run": "300-1-7" } });
  await closeKey(fakeServices(new FakePlatform(), runtime, undefined, provider, undefined, store));
  assert.equal(runtime.outputs.pod, "pod1");
  assert.equal(runtime.outputs["kept-pod"], "pod1");
  assert.equal(runtime.outputs["input-tokens"], "3000");
  // The old pod's billing passed what the task counted for it: its kept time counts too.
  assert.equal((await store.get("organizations/o/runs/200-1-7"))?.fields.podCost, 0.42);
  assert.equal((await store.get("organizations/o/runs/300-1-7"))?.fields.podCost, 0);
  assert.equal(runtime.outputs["task-total"], "0.4200");
  assert.equal(runtime.outputs["task-costs"], '{"200":0.42,"300":0}');
});

test("a kept pod's time between runs counts in its cost, before Runpod bills it", async () => {
  const { open, advance } = setup();
  const first = await open("7", "300", {}, repository, 1.5);
  advance(10 * 60_000);
  await first.provider.close(first.opened.handle, new FakeRuntime());
  advance(2 * 60_000);
  const second = await open("7", "301", {}, repository, 1.1);
  assert.equal(second.handle.created, Date.parse("2026-10-03T12:00:00Z"));
  advance(5 * 60_000);
  const usage = await second.provider.close(second.opened.handle, new FakeRuntime());
  assert.ok(Math.abs(usage.cost - 0.06) < 1e-9, "the run: 5 minutes");
  assert.equal(usage.podCosts?.pod1, 0.204, "the pod: 17 minutes, 2 of them between runs");
});

test("without the provider's billing, as on Salad, a run costs its pod's time from its creation at the price of its priority", async () => {
  const { gpu, open, advance } = setup({ noBilling: true });
  gpu.priorityPrices.medium = { "GPU-A": 0.0001 };
  // What a billing would say, were it read.
  gpu.billed.pod1 = 9;
  const first = await open("7", "300", { priority: "medium" }, repository, 1.5);
  assert.equal(first.handle.pricePerSecond, 0.0001, "the listed price at its priority");
  assert.equal(first.handle.start, first.handle.created, "from the pod's creation");
  advance(10 * 60_000);
  const runtime = new FakeRuntime();
  const usage = await first.provider.close(first.opened.handle, runtime);
  near(usage.cost, 0.06);
  assert.deepEqual(usage.podCosts, { pod1: 0.06 }, "the pod's lifetime, no billing");
  assert.deepEqual(runtime.logged("warning"), [], "an estimate by design, not a failure");
  // The next run counts the kept pod's time between runs, still without billing.
  advance(2 * 60_000);
  const second = await open("7", "301", { priority: "medium" }, repository, 1.1);
  advance(5 * 60_000);
  const next = await second.provider.close(second.opened.handle, new FakeRuntime());
  near(next.cost, 0.03);
  assert.deepEqual(next.podCosts, { pod1: 0.102 }, "17 minutes of the pod");
});

test("on a cloud that bills a pod only while it runs, as Salad, the pod counts from then", async () => {
  const { gpu, gateways, open, advance, setWait, release } = setup({
    noBilling: true,
    billsWhileRunning: true,
  });
  // Salad allocates the pod and downloads its image for 4 minutes, which it does not bill.
  gpu.startAfter = 4;
  setWait(async () => advance(60_000));
  const first = await open("7", "300", {}, repository, 1.5);
  const created = Date.parse("2026-10-03T12:00:00Z");
  assert.equal(first.handle.created, created);
  assert.equal(first.handle.start, created, "close's fallback, when Salad tells another time");
  assert.equal(first.handle.billedFrom, created + 4 * 60_000);
  assert.equal(
    gateways.state("pod1").run?.start,
    created + 4 * 60_000,
    "the gateway counts the run's limit from then",
  );
  assert.match(
    first.runtime.logged("info").join("\n"),
    /The provider began billing pod pod1 4\.0 minutes after its creation: the run counts from then\./,
  );
  advance(10 * 60_000);
  const usage = await first.provider.close(first.opened.handle, new FakeRuntime());
  // 0.0002 USD a second: the 10 minutes it ran, not the 4 before.
  near(usage.cost, 0.12);
  assert.deepEqual(usage.podCosts, { pod1: 0.12 });
  assert.equal(usage.keptPod, "pod1");
  // The release that ends the kept pod records its life from the same time.
  advance(60_000);
  const events = await release(first.opened.handle);
  assert.equal(events[0]?.life?.from, created + 4 * 60_000);
});

test("a pod counts from its creation when the provider no longer tells the time open saw", async () => {
  const { gpu, open, advance, setWait } = setup({ noBilling: true, billsWhileRunning: true });
  gpu.startAfter = 4;
  setWait(async () => advance(60_000));
  const first = await open("7", "300", { reuse: "run" }, repository, 1.5);
  assert.equal(first.handle.billedFrom, Date.parse("2026-10-03T12:04:00Z"));
  advance(10 * 60_000);
  // Salad placed the pod on another node: a new instance, running since later.
  gpu.runningSince.set("pod1", new Date("2026-10-03T12:09:00Z"));
  const usage = await first.provider.close(first.opened.handle, new FakeRuntime());
  // The 14 minutes since its creation.
  near(usage.cost, 0.168);
  assert.deepEqual(usage.podCosts, { pod1: 0.168 });
  const ended = usage.pods?.find((event) => event.event === "terminated");
  assert.equal(ended?.life?.from, Date.parse("2026-10-03T12:00:00Z"));
});

test("a shared run's limit counts from when Salad began billing its pod, and close takes the credit back when Salad then tells another time", async () => {
  const opened = async (limit: number) => {
    const fake = setup({
      real: true,
      image: SHARED_IMAGE,
      noBilling: true,
      billsWhileRunning: true,
    });
    // 4 minutes of allocation and download, which Salad does not bill.
    fake.gpu.startAfter = 4;
    fake.setWait(async () => fake.advance(60_000));
    const run = await fake.open("7", "300", {}, repository, limit);
    return { ...fake, run, token: sha256(run.opened.credential) };
  };
  const created = Date.parse("2026-10-03T12:00:00Z");
  const billed = created + 4 * 60_000;

  const same = await opened(1);
  assert.equal(same.run.handle.start, created);
  assert.equal(same.run.handle.billedFrom, billed);
  const gateway = same.gateways.gateway("pod1");
  assert.equal(gateway?.usage(same.token)?.start, billed);
  same.advance(10 * 60_000);
  // The 10 minutes Salad billed, at 0.0002 USD a second, as the agent job's watch reads them.
  near(gateway?.usage(same.token)?.cost, 0.12);
  const deadline = (gateway?.runs[0]?.deadline ?? 0) - same.now().getTime();
  assert.ok(Math.abs(deadline - 4_400_000) <= 1, "the US$ 0.88 left, 4,400 seconds alone");
  const kept = await same.run.provider.close(same.run.opened.handle, new FakeRuntime());
  near(kept.cost, 0.12);
  assert.deepEqual(kept.podCosts, { pod1: 0.12 });
  // Its parts, as the gateway measured them, add up to its cost: no request, so start and idle.
  const parts = (time: typeof kept.podTime) =>
    (time?.processing ?? Number.NaN) + (time?.idle ?? 0) + (time?.start ?? 0);
  near(parts(kept.podTime), 0.12);
  assert.equal(kept.podTime?.processing, 0);

  // Salad placed the pod on another node: the 4 minutes count again, as from its creation.
  const moved = await opened(1);
  moved.advance(10 * 60_000);
  moved.gpu.runningSince.set("pod1", new Date("2026-10-03T12:09:00Z"));
  const runtime = new FakeRuntime();
  const recounted = await moved.run.provider.close(moved.run.opened.handle, runtime);
  near(recounted.cost, 0.168);
  assert.deepEqual(recounted.podCosts, { pod1: 0.168 });
  // The 4 minutes counted again are the pod's start.
  near(parts(recounted.podTime), 0.168);
  assert.ok((recounted.podTime?.start ?? 0) >= 0.048 - 1e-9);
  assert.match(runtime.logged("info").join("\n"), /no longer tells when it began billing pod pod1/);

  // Never past the run's limit, which the gateway stopped it at.
  const capped = await opened(0.15);
  capped.advance(10 * 60_000);
  capped.gpu.runningSince.set("pod1", new Date("2026-10-03T12:09:00Z"));
  const limited = await capped.run.provider.close(capped.run.opened.handle, new FakeRuntime());
  near(limited.cost, 0.15);
  near(parts(limited.podTime), 0.15);
  assert.deepEqual(limited.podCosts, { pod1: 0.15 });
});

test("a run that waits for the pod's start counts from when Salad began billing it, as its creator does", async () => {
  const { gpu, gateways, registry, open, advance, setWait } = setup({
    real: true,
    image: SHARED_IMAGE,
    noBilling: true,
    billsWhileRunning: true,
  });
  const description = {
    settings: keyOf({ ...settings, image: SHARED_IMAGE }, "o/r#7"),
    model: settings.model,
    gpuType: "GPU-A",
    image: SHARED_IMAGE,
    reuse: "task",
    provider: "fake",
  };
  const claim = await registry.claim(description, "o/r#7", "300", 2 * 3_600_000);
  const nonce = claim.pod.nonce;
  const pod = await gpu.pods.create({
    name: "n",
    image: SHARED_IMAGE,
    port: 8080,
    gpuType: "GPU-A",
    diskGb: 1,
    env: {
      CODEMAN_ORGANIZATION: "o",
      CODEMAN_NONCE: nonce,
      CODEMAN_ADMIN_SHA256: sha256(adminToken("account-key", nonce)),
    },
  });
  // Its node downloads the image until the second read, then runs it; it serves a minute later.
  gpu.startAfter = 1;
  gateways.state(pod.id).ready = false;
  let waits = 0;
  setWait(async () => {
    waits++;
    if (waits === 1) {
      await registry.register(nonce, {
        pod: pod.id,
        createdAt: pod.createdAt,
        pricePerSecond: 0.0002,
      });
      return;
    }
    if (waits === 3) gateways.state(pod.id).ready = true;
    advance(60_000);
  });
  const b = await open("8", "300");
  const billed = Date.parse("2026-10-03T12:01:00Z");
  assert.equal(b.handle.start, pod.createdAt.getTime(), "it shares the pod from its start");
  assert.equal(b.handle.billedFrom, billed);
  assert.equal(gateways.gateway(pod.id)?.usage(sha256(b.opened.credential))?.start, billed);
  assert.match(b.runtime.logged("info").join("\n"), /Sharing pod pod1, from its start/);
});

test("a run that joins a serving pod counts from when it joined, and its pod from when Salad began billing it", async () => {
  const { gpu, gateways, open, advance, setWait } = setup({
    noBilling: true,
    billsWhileRunning: true,
  });
  gpu.startAfter = 4;
  setWait(async () => advance(60_000));
  const first = await open("7", "300", {}, repository, 1.5);
  advance(10 * 60_000);
  await first.provider.close(first.opened.handle, new FakeRuntime());
  // The task's next run takes the pod it kept, two minutes later, at 12:16.
  advance(2 * 60_000);
  const second = await open("7", "301", {}, repository, 1.5);
  const joined = Date.parse("2026-10-03T12:16:00Z");
  assert.equal(second.handle.start, joined);
  assert.equal(second.handle.billedFrom, Date.parse("2026-10-03T12:04:00Z"));
  assert.equal(gateways.state("pod1").run?.start, joined, "the gateway too");
  advance(5 * 60_000);
  const usage = await second.provider.close(second.opened.handle, new FakeRuntime());
  near(usage.cost, 0.06);
  // The pod's 17 minutes since 12:04, not the 21 since its creation.
  assert.deepEqual(usage.podCosts, { pod1: 0.204 });
});

test("a pod that stopped itself and is deleted later ends its life at its stop", async () => {
  const stopped = async (
    end: (fake: ReturnType<typeof setup>, handle: string) => Promise<unknown>,
  ) => {
    const fake = setup({ noBilling: true, billsWhileRunning: true });
    fake.gpu.startAfter = 4;
    fake.setWait(async () => fake.advance(60_000));
    const first = await fake.open("7", "300", {}, repository, 1.5);
    fake.advance(10 * 60_000);
    await first.provider.close(first.opened.handle, new FakeRuntime());
    // Kept, it served no other run: its gateway exited 15 idle minutes later, at 12:29.
    fake.advance(15 * 60_000);
    fake.gpu.setStatus("pod1", "stopped");
    fake.gpu.stoppedAt.set("pod1", fake.now());
    // Deleted 21 minutes after its stop.
    fake.advance(21 * 60_000);
    await end(fake, first.opened.handle);
    return fake;
  };
  // By the next open's sweep.
  let events: { event: string; life?: { from: number; to: number } }[] = [];
  const swept = await stopped(async (fake) => {
    const next = await fake.open("8", "301");
    events = next.opened.pods ?? [];
  });
  const life = events.find((event) => event.event === "terminated")?.life;
  assert.deepEqual(swept.gpu.terminated, ["pod1"]);
  assert.equal(life?.to, Date.parse("2026-10-03T12:29:00Z"), "its stop, not the sweep at 12:50");
  // Salad no longer tells when a stopped pod began running: its life starts at its creation.
  assert.equal(life?.from, Date.parse("2026-10-03T12:00:00Z"));

  // By the release of the task that kept it.
  await stopped(async (fake, handle) => {
    events = await fake.release(handle);
  });
  assert.equal(events[0]?.life?.to, Date.parse("2026-10-03T12:29:00Z"));

  // A pod that runs until its deletion ends then.
  const fake = setup({ noBilling: true, billsWhileRunning: true });
  const run = await fake.open("7", "300", {}, repository, 1.5);
  fake.advance(10 * 60_000);
  await run.provider.close(run.opened.handle, new FakeRuntime());
  fake.advance(60_000);
  const released = await fake.release(run.opened.handle);
  assert.equal(released[0]?.life?.to, Date.parse("2026-10-03T12:11:00Z"));
});

test("a pod that never served counts from its creation, or from when it ran when it did", async () => {
  const failed = async (configure: (fake: ReturnType<typeof setup>) => void) => {
    const fake = setup({ noBilling: true, billsWhileRunning: true });
    fake.setWait(async () => fake.advance(60_000));
    configure(fake);
    const failure = await fake.open("7", "300").then(
      () => undefined,
      (error: unknown) => error,
    );
    assert.ok(failure instanceof OpenFailure);
    return failure.pods.find((event) => event.event === "terminated")?.life?.from;
  };
  // No node ever ran it: the provider cannot tell, and it counts from its creation.
  assert.equal(
    await failed(({ gpu }) => {
      gpu.unallocated = true;
    }),
    Date.parse("2026-10-03T12:00:00Z"),
  );
  // It ran from 12:04, and its model never served.
  assert.equal(
    await failed(({ gpu, gateways }) => {
      gpu.startAfter = 4;
      gateways.state("pod1").ready = false;
    }),
    Date.parse("2026-10-03T12:04:00Z"),
  );
});

test("without the provider's billing, runs on a shared pod each count their share of its time", async () => {
  const { gpu, open, advance } = setup({ real: true, image: SHARED_IMAGE, noBilling: true });
  gpu.billed.pod1 = 9;
  const a = await open("7", "300");
  const b = await open("8", "300");
  assert.equal(gpu.created.length, 1);
  advance(10 * 60_000);
  const first = await a.provider.close(a.opened.handle, new FakeRuntime());
  near(first.cost, 0.06);
  assert.deepEqual(first.podCosts, { pod1: 0.06 }, "its share, as the gateway measured it");
  assert.equal(first.podShared, true);
  advance(10 * 60_000);
  const second = await b.provider.close(b.opened.handle, new FakeRuntime());
  near(second.cost, 0.18);
  assert.deepEqual(second.podCosts, { pod1: 0.18 });
});

test("Codeman's environment for an organization: its own, or a repository's from before the registry", () => {
  assert.ok(ofOrganization({ env: { CODEMAN_ORGANIZATION: "o" } }, "O"));
  assert.ok(ofOrganization({ env: { CODEMAN_REPOSITORY: "O/r" } }, "o"));
  assert.ok(!ofOrganization({ env: { CODEMAN_REPOSITORY: "other/r" } }, "o"));
  assert.ok(!ofOrganization({ env: { CODEMAN_ORGANIZATION: "other" } }, "o"));
  assert.ok(!ofOrganization({ env: {} }, "o"));
  assert.ok(!ofOrganization({ env: { CODEMAN_REPOSITORY: "" } }, "o"));
});

test("open terminates the organization's pods that nothing holds, and never another pod", async () => {
  const { gpu, registry, open, now } = setup();
  const spec: PodSpec = {
    image: ONE_RUN_IMAGE,
    port: 8080,
    gpuType: "GPU-A",
    diskGb: 1,
    name: "n",
    env: {},
  };
  const create = (env: Record<string, string>) => gpu.pods.create({ ...spec, env });
  const description = {
    model: "m",
    gpuType: "GPU-A",
    image: ONE_RUN_IMAGE,
    reuse: "task",
    provider: "fake",
  };
  /** A pod the registry holds, with its creator's run lease. */
  const held = async (settings: string, holder: string) => {
    const claim = await registry.claim({ ...description, settings }, holder, "200", 2 * 3_600_000);
    assert.equal(claim.kind, "create");
    const pod = await create({ CODEMAN_ORGANIZATION: "o", CODEMAN_NONCE: claim.pod.nonce });
    await registry.register(claim.pod.nonce, {
      pod: pod.id,
      createdAt: pod.createdAt,
      pricePerSecond: 0.0002,
    });
    return { nonce: claim.pod.nonce, pod: pod.id };
  };
  // pod1: created before the registry, for a repository of the organization; pod2: Codeman's
  // environment, not in the registry; pod3: no Codeman environment; pod4 and pod5: another
  // organization's.
  await create({ CODEMAN_REPOSITORY: "O/r", CODEMAN_TASK: "7", CODEMAN_NONCE: "a" });
  await create({ CODEMAN_ORGANIZATION: "o", CODEMAN_NONCE: "b" });
  await create({ SOMETHING: "else" });
  await create({ CODEMAN_ORGANIZATION: "other", CODEMAN_NONCE: "c" });
  await create({ CODEMAN_REPOSITORY: "other/r", CODEMAN_NONCE: "d" });
  // pod6: held by a run of another repository's task; pod7: kept by a task; pod8: its leases
  // expired; pod9: gone from the provider; pod10: stopped.
  const run = await held("s6", "o/s#3");
  const kept = await held("s7", "o/s#4");
  await registry.leave(kept.nonce, "o/s#4", { keepUntil: new Date(now().getTime() + 60_000) });
  const expired = { nonce: "", pod: "pod8" };
  {
    const claim = await registry.claim(
      { ...description, settings: "s8" },
      "o/r#9",
      "100",
      2 * 3_600_000,
    );
    const pod = await create({ CODEMAN_ORGANIZATION: "o", CODEMAN_NONCE: claim.pod.nonce });
    await registry.register(claim.pod.nonce, {
      pod: pod.id,
      createdAt: pod.createdAt,
      pricePerSecond: 0.0002,
    });
    expired.nonce = claim.pod.nonce;
    await registry.change(claim.pod.nonce, (pod) => ({
      leases: pod.leases.map((lease) => ({ ...lease, until: new Date(now().getTime() - 1) })),
    }));
  }
  const gone = await held("s9", "o/r#10");
  gpu.live.delete(gone.pod);
  const stopped = await held("s10", "o/r#11");
  gpu.setStatus(stopped.pod, "stopped");
  // A task that holds the creation lease of other settings, and whose pod the provider just
  // created: it is held.
  const creating = await registry.claim(
    { ...description, settings: "s11" },
    "o/r#12",
    "300",
    2 * 3_600_000,
  );
  const fresh = await create({ CODEMAN_ORGANIZATION: "o", CODEMAN_NONCE: creating.pod.nonce });

  const { opened } = await open("13", "300");
  assert.deepEqual(gpu.terminated.sort(), ["pod1", "pod2", expired.pod, stopped.pod].sort());
  for (const id of ["pod3", "pod4", "pod5", kept.pod, run.pod, fresh.id]) {
    assert.ok(gpu.live.has(id), `${id} stays`);
  }
  const reasons = new Map(
    opened.pods?.filter((one) => one.event === "terminated").map((one) => [one.pod, one.reason]),
  );
  assert.equal(
    reasons.get("pod1"),
    "it carries Codeman's environment, and the pod registry does not hold it",
  );
  assert.equal(reasons.get("pod2"), reasons.get("pod1"));
  assert.equal(reasons.get(expired.pod), "its leases all expired");
  assert.equal(reasons.get(stopped.pod), "it stopped");
  assert.equal(reasons.size, 4);
  const live = new Set((await registry.live()).map((pod) => pod.nonce));
  assert.ok(live.has(run.nonce) && live.has(kept.nonce) && live.has(creating.pod.nonce));
  assert.ok(!live.has(expired.nonce) && !live.has(gone.nonce) && !live.has(stopped.nonce));
});

test("two tasks of a run share one pod: the first creates it, the other joins, and each pays its share", async () => {
  const { gpu, gateways, store, open, advance, release } = setup({
    real: true,
    image: SHARED_IMAGE,
  });
  const a = await open("7", "300");
  const b = await open("8", "300");
  assert.equal(gpu.created.length, 1);
  assert.equal(a.handle.podId, "pod1");
  assert.equal(b.handle.podId, "pod1");
  assert.deepEqual(a.handle.shared?.task, "1", "task 7's seat");
  assert.deepEqual(b.handle.shared?.task, "2");
  assert.equal(b.handle.shared?.tokenSha256, sha256(b.opened.credential));
  assert.notEqual(a.opened.credential, b.opened.credential);
  assert.match(b.runtime.logged("info").join("\n"), /Sharing pod pod1, already serving/);
  assert.deepEqual(gateways.gateway("pod1")?.status().active, ["1", "2"]);

  // Ten minutes on the pod, US$ 0.12, of which each run pays half; then task 8 alone.
  advance(10 * 60_000);
  const runtime = new FakeRuntime({
    inputs: { handle: a.opened.handle, "ledger-run": "300-1-7" },
  });
  await closeKey(
    fakeServices(new FakePlatform(), runtime, undefined, a.provider, undefined, store),
  );
  assert.equal(runtime.outputs["run-cost"], "0.0600");
  assert.equal(runtime.outputs["pod-shared"], "true");
  // The task's count of the shared pod is its share, as the gateway measured it.
  assert.equal((await store.get("organizations/o/runs/300-1-7"))?.fields.podCost, 0.06);
  assert.equal(runtime.outputs["kept-pod"], "pod1");
  assert.match(
    runtime.logged("info").join("\n"),
    /Kept pod pod1 for the next runs on its settings/,
  );
  advance(10 * 60_000);
  const second = await b.provider.close(b.opened.handle, new FakeRuntime());
  near(second.cost, 0.18);
  assert.deepEqual(second.podCosts, { pod1: 0.18 }, "the shares add up to the pod's 20 minutes");
  assert.ok(gpu.live.has("pod1"), "both tasks keep it");

  // Task 7 does not go on: the pod stays for task 8, until it does not either.
  const released = new FakeRuntime();
  assert.deepEqual(await release(a.opened.handle, released), []);
  assert.match(
    released.logged("info")[0] ?? "",
    /stays for the tasks that still use or keep it \(o\/r#8\)/,
  );
  assert.ok(gpu.live.has("pod1"));
  await release(b.opened.handle);
  assert.deepEqual(gpu.terminated, ["pod1"]);
});

test("at its concurrency, a full pod's key creates no other pod, and the run is refused", async () => {
  const { gpu, store, open } = setup({ real: true, image: SHARED_IMAGE });
  const capped: Partial<PodSettings> = {
    parallel: 1,
    ollama: { OLLAMA_NUM_PARALLEL: "1" },
    concurrency: { key: "0123456789abcdef", pods: 1 },
  };
  const first = await open("7", "300", capped);
  assert.equal(first.handle.podId, "pod1");
  const [document] = await store.query("pools/o/pods");
  assert.equal(document?.fields.key, "0123456789abcdef", "the pod records its key");
  await assert.rejects(open("8", "300", capped), (error: unknown) => {
    assert.ok(error instanceof ConcurrencyReached);
    assert.equal(error.instances, 1);
    assert.match(error.message, /1 of them run, as many as `concurrency` allows/);
    return true;
  });
  assert.equal(gpu.created.length, 1, "no other pod");
  // Two instances allow a second pod.
  const second = await open("8", "300", {
    ...capped,
    concurrency: { key: "0123456789abcdef", pods: 2 },
  });
  assert.equal(second.handle.podId, "pod2");
});

test("a team's agents share their task's seat on a pod of capacity 1, each with its own run", async () => {
  const { gpu, gateways, registry, make, release } = setup({ real: true, image: SHARED_IMAGE });
  const capped: Partial<PodSettings> = {
    parallel: 1,
    ollama: { OLLAMA_NUM_PARALLEL: "1" },
    concurrency: { key: "0123456789abcdef", pods: 1 },
  };
  const open = async (task: string, agent?: string) => {
    const provider = make(capped);
    const opened = await provider.open(
      { task, runId: "300", limit: 0.3, reservationMs: 2 * 3_600_000, agent },
      new FakeRuntime(),
    );
    return { provider, opened, handle: JSON.parse(opened.handle) as PodHandle };
  };
  const agents = [await open("7", "build"), await open("7", "code"), await open("7", "test")];
  assert.equal(gpu.created.length, 1, "one pod, within `concurrency: 1`");
  assert.deepEqual(
    agents.map(({ handle }) => [handle.podId, handle.shared?.task, handle.agent]),
    [
      ["pod1", "1", "build"],
      ["pod1", "1", "code"],
      ["pod1", "1", "test"],
    ],
  );
  assert.equal(new Set(agents.map(({ opened }) => opened.credential)).size, 3);
  // The gateway serves the three runs at once: none replaced another.
  const gateway = gateways.gateway("pod1");
  for (const { handle } of agents) {
    assert.ok(gateway?.usage(handle.shared?.tokenSha256), handle.agent);
  }
  assert.equal(gateway?.runs.length, 3);
  // Another task finds the pod full, and no other pod may be created.
  await assert.rejects(open("8"), ConcurrencyReached);

  // Each agent's close ends its own run; the pod stays while the others run, then for the task.
  const [build, code, test] = agents;
  await build?.provider.close(build.opened.handle, new FakeRuntime());
  assert.equal(gateway?.runs.length, 2);
  assert.deepEqual(gpu.terminated, []);
  await code?.provider.close(code.opened.handle, new FakeRuntime());
  await test?.provider.close(test.opened.handle, new FakeRuntime());
  const [pod] = await registry.live();
  assert.deepEqual(
    pod?.leases.map((lease) => [lease.holder, lease.kind]),
    [["o/r#7", "keep"]],
  );
  await release(build?.opened.handle ?? "");
  assert.deepEqual(gpu.terminated, ["pod1"]);
});

test("tasks of two repositories with the same issue number share a pod, each with its own seat and share", async () => {
  const { gpu, gateways, open, advance } = setup({ real: true, image: SHARED_IMAGE });
  const a = await open("7", "300");
  const b = await open("7", "900", {}, { owner: "O", name: "s" });
  assert.equal(gpu.created.length, 1);
  assert.equal(b.handle.podId, "pod1");
  assert.equal(b.handle.holder, "o/s#7");
  assert.deepEqual([a.handle.shared?.task, b.handle.shared?.task], ["1", "2"]);
  assert.deepEqual(gateways.gateway("pod1")?.status().active, ["1", "2"]);
  advance(10 * 60_000);
  const first = await b.provider.close(b.opened.handle, new FakeRuntime());
  near(first.cost, 0.06);
  advance(5 * 60_000);
  const second = await a.provider.close(a.opened.handle, new FakeRuntime());
  near(second.cost, 0.12);
  assert.ok(gpu.live.has("pod1"), "both keep it");
});

test("a task that waits for another's creation lease joins its pod, from its start", async () => {
  const { gpu, gateways, registry, open, advance, setWait } = setup({
    real: true,
    image: SHARED_IMAGE,
  });
  // Task 7 of another job holds the creation lease, and its pod starts.
  const description = {
    settings: keyOf({ ...settings, image: SHARED_IMAGE }, "o/r#7"),
    model: settings.model,
    gpuType: "GPU-A",
    image: SHARED_IMAGE,
    reuse: "task",
    provider: "fake",
  };
  const claim = await registry.claim(description, "o/r#7", "300", 2 * 3_600_000);
  const nonce = claim.pod.nonce;
  const pod = await gpu.pods.create({
    name: "n",
    image: SHARED_IMAGE,
    port: 8080,
    gpuType: "GPU-A",
    diskGb: 1,
    env: {
      CODEMAN_ORGANIZATION: "o",
      CODEMAN_NONCE: nonce,
      CODEMAN_ADMIN_SHA256: sha256(adminToken("account-key", nonce)),
    },
  });
  gateways.state(pod.id).ready = false;
  let waits = 0;
  setWait(async () => {
    waits++;
    if (waits === 1) {
      // While task 8 waits, task 7 registers its pod.
      await registry.register(nonce, {
        pod: pod.id,
        createdAt: pod.createdAt,
        pricePerSecond: 0.0002,
      });
    } else {
      gateways.state(pod.id).ready = true;
      advance(60_000);
    }
  });
  const b = await open("8", "300");
  assert.equal(gpu.created.length, 1);
  assert.equal(b.handle.podId, pod.id);
  assert.equal(b.handle.start, pod.createdAt.getTime(), "its share starts with the pod");
  assert.deepEqual(b.opened.pods, [{ pod: pod.id, event: "joined" }]);
  const log = b.runtime.logged("info").join("\n");
  assert.match(log, /Another task is creating the pod for these settings; waiting for it/);
  assert.match(log, /Sharing pod pod1, from its start/);
});

test("a creator whose lease another task took terminates its own pod and joins the other's", async () => {
  const { gpu, registry, open, advance } = setup({ real: true, image: SHARED_IMAGE });
  const create = gpu.pods.create;
  gpu.pods.create = async (spec) => {
    gpu.pods.create = create;
    // The provider took long: task 8 took the lease over, and created its pod first.
    advance(CREATE_LEASE_MS);
    const description = {
      settings: spec.env.CODEMAN_POD_SETTINGS ?? "",
      model: settings.model,
      gpuType: "GPU-A",
      image: SHARED_IMAGE,
      reuse: "task",
      provider: "fake",
    };
    const claim = await registry.claim(description, "o/r#8", "300", 2 * 3_600_000);
    assert.equal(claim.kind, "create");
    const rival = await create({
      ...spec,
      env: {
        ...spec.env,
        CODEMAN_NONCE: claim.pod.nonce,
        CODEMAN_ADMIN_SHA256: sha256(adminToken("account-key", claim.pod.nonce)),
      },
    });
    await registry.register(claim.pod.nonce, {
      pod: rival.id,
      createdAt: rival.createdAt,
      pricePerSecond: 0.0002,
    });
    advance(1_000);
    return create(spec);
  };
  const a = await open("7", "300");
  assert.deepEqual(gpu.terminated, ["pod2"], "its own, later pod");
  assert.equal(a.handle.podId, "pod1");
  assert.match(
    a.runtime.logged("info").join("\n"),
    /Terminated pod pod2: another task created the pod for these settings first/,
  );
  assert.deepEqual(
    a.opened.pods?.map(({ pod, event }) => [pod, event]),
    [
      ["pod2", "created"],
      ["pod2", "terminated"],
      ["pod1", "joined"],
    ],
  );
});

test("the next run's tasks share the pod they kept, and the time between runs goes to its keepers", async () => {
  const { gpu, open, advance } = setup({ real: true, image: SHARED_IMAGE });
  const first = [await open("7", "300"), await open("8", "300")];
  advance(10 * 60_000);
  for (const run of first) await run.provider.close(run.opened.handle, new FakeRuntime());
  // Both keep the pod for ten minutes, then the next run takes them both on.
  advance(10 * 60_000);
  const a = await open("7", "301");
  const b = await open("8", "301");
  assert.equal(gpu.created.length, 1, "no new pod");
  assert.equal(a.handle.podId, "pod1");
  assert.equal(b.handle.podId, "pod1");
  assert.equal(a.handle.start, Date.parse("2026-10-03T12:20:00Z"));
  assert.deepEqual([a.handle.shared?.task, b.handle.shared?.task], ["1", "2"], "their seats");
  advance(10 * 60_000);
  const usage = await a.provider.close(a.opened.handle, new FakeRuntime());
  near(usage.cost, 0.06);
  // Task 7: half of each run's ten minutes, and half of the ten kept between them.
  near(usage.podCosts?.pod1, 0.18);
});

test("with one pod per run, the last task to leave a shared pod terminates it", async () => {
  const { gpu, open } = setup({ real: true, image: SHARED_IMAGE });
  const a = await open("7", "300", { reuse: "run" });
  const b = await open("8", "300", { reuse: "run" });
  const runtime = new FakeRuntime();
  const left = await a.provider.close(a.opened.handle, runtime);
  assert.equal(left.keptPod, undefined);
  assert.match(
    runtime.logged("info")[0] ?? "",
    /Left pod pod1 to the tasks that still use or keep it \(o\/r#8\)/,
  );
  assert.deepEqual(gpu.terminated, []);
  await b.provider.close(b.opened.handle, new FakeRuntime());
  assert.deepEqual(gpu.terminated, ["pod1"]);
});

test("a shared pod whose gateway does not answer a close stays for the task that still uses it, and takes no other", async () => {
  const { gpu, gateways, registry, open } = setup({ real: true, image: SHARED_IMAGE });
  const a = await open("7", "300");
  await open("8", "300");
  gateways.state("pod1").reachable = false;
  await a.provider.close(a.opened.handle, new FakeRuntime());
  assert.deepEqual(gpu.terminated, []);
  assert.equal((await registry.live())[0]?.status, "abandoned");
  gateways.state("pod1").reachable = true;
  const c = await open("9", "300");
  assert.equal(c.handle.podId, "pod2");
});

test("close tries /admin/end again when the pod's gateway fails for a moment", async () => {
  const { gateways, open, advance, setWait } = setup({ real: true, image: SHARED_IMAGE });
  const a = await open("7", "300");
  assert.equal(a.handle.limit, 1, "the handle carries the run's limit");
  advance(10 * 60_000);
  gateways.state("pod1").reachable = false;
  const waits: number[] = [];
  setWait(async (ms) => {
    waits.push(ms);
    gateways.state("pod1").reachable = true;
  });
  const runtime = new FakeRuntime();
  const usage = await a.provider.close(a.opened.handle, runtime);
  near(usage.cost, 0.12);
  assert.equal(usage.keptPod, "pod1");
  assert.deepEqual(waits, [END_RETRY_MS]);
  assert.equal(gateways.calls.filter((call) => call.endsWith(" /admin/end")).length, 2);
  assert.deepEqual(runtime.logged("warning"), []);
});

test("a shared pod's run whose gateway never answers counts the pod's time, capped at its limit", async () => {
  const { gateways, open, advance } = setup({ real: true, image: SHARED_IMAGE });
  const a = await open("7", "300", {}, repository, 0.05);
  const b = await open("8", "300", {}, repository, 0.05);
  // Ten minutes: US$ 0.12 of the pod's time, of which the gateway would give each run its limit.
  advance(10 * 60_000);
  gateways.state("pod1").reachable = false;
  const runtime = new FakeRuntime();
  const usage = await a.provider.close(a.opened.handle, runtime);
  assert.equal(usage.cost, 0.05);
  assert.equal(usage.inputTokens, undefined);
  assert.equal(gateways.calls.filter((call) => call.endsWith(" /admin/end")).length, END_ATTEMPTS);
  const warnings = runtime.logged("warning").join("\n");
  assert.match(warnings, /Could not read the run's usage from its pod after 3 tries/);
  assert.match(
    warnings,
    /The run's cost is an estimate, since its pod's gateway did not report it: the pod's time since the run started, US\$ 0\.12, capped at the run's limit, US\$ 0\.05\./,
  );
  // A handle from before it carried the limit keeps the pod's whole time.
  const { limit: _, ...older } = b.handle;
  near((await b.provider.close(JSON.stringify(older), new FakeRuntime())).cost, 0.12);
});

test("a close whose gateway does not know the run warns, and counts the estimate", async () => {
  const { open, advance } = setup({ real: true, image: SHARED_IMAGE });
  const a = await open("7", "300");
  advance(5 * 60_000);
  const shared = { task: a.handle.shared?.task, tokenSha256: "0".repeat(64) };
  const runtime = new FakeRuntime();
  const usage = await a.provider.close(JSON.stringify({ ...a.handle, shared }), runtime);
  near(usage.cost, 0.06);
  const warnings = runtime.logged("warning").join("\n");
  assert.match(warnings, /Pod pod1's gateway does not know this run, as after a restart/);
  assert.match(warnings, /The run's cost is an estimate/);
});

test("a task that cannot join its settings' pod abandons it and creates another", async () => {
  const { gpu, gateways, registry, open, advance } = setup({ real: true, image: SHARED_IMAGE });
  await open("7", "300");
  advance(30 * 60_000);
  gateways.state("pod1").reachable = false;
  const b = await open("8", "300");
  assert.equal(b.handle.podId, "pod2");
  assert.match(b.runtime.logged("warning")[0] ?? "", /Could not join pod pod1/);
  assert.deepEqual(gpu.terminated, [], "task 7's run still holds pod 1");
  const statuses = (await registry.live()).map((pod) => [pod.pod, pod.status]);
  assert.deepEqual(statuses, [
    ["pod1", "abandoned"],
    ["pod2", "serving"],
  ]);
});

test("a pod whose gateway serves one run at a time, on an image not listed as such, fails the run", async () => {
  const { gpu, open } = setup({ image: SHARED_IMAGE });
  await assert.rejects(
    open("7", "300"),
    /serves one run at a time: list its image in SINGLE_RUN_IMAGES/,
  );
  assert.deepEqual(gpu.terminated, ["pod1"]);
});

test("the image pinned before shared pods gives each task a pod of its own", async () => {
  const { gpu, open } = setup({ real: true });
  const a = await open("7", "300");
  const b = await open("8", "300");
  assert.deepEqual([a.handle.podId, b.handle.podId], ["pod1", "pod2"]);
  assert.notEqual(
    gpu.created[0]?.env.CODEMAN_POD_SETTINGS,
    gpu.created[1]?.env.CODEMAN_POD_SETTINGS,
  );
});

test("Ollama settings are part of a pod's settings, only when there are some", () => {
  const shared = { ...settings, image: SHARED_IMAGE };
  // Without them, the hash pods had before Ollama settings: those pods are still found.
  const before = sha256(["qwen3-coder:30b", "GPU-A", SHARED_IMAGE, "task"].join("\n")).slice(0, 16);
  assert.equal(podSettingsKey(shared, "o/r#7"), before);
  assert.equal(podSettingsKey({ ...shared, ollama: {} }, "o/r#7"), before);
  const four = podSettingsKey({ ...shared, ollama: { OLLAMA_NUM_PARALLEL: "4" } }, "o/r#7");
  assert.notEqual(four, before);
  assert.notEqual(
    four,
    podSettingsKey({ ...shared, ollama: { OLLAMA_NUM_PARALLEL: "2" } }, "o/r#7"),
  );
});

test("a pod gets its Ollama settings in its environment, and tasks with others get another pod", async () => {
  const { gpu, open } = setup({ real: true, image: SHARED_IMAGE });
  const variables = { OLLAMA_CONTEXT_LENGTH: "65536", OLLAMA_NUM_PARALLEL: "4" };
  const a = await open("7", "300", { ollama: variables });
  const b = await open("8", "300", { ollama: variables });
  assert.equal(a.handle.podId, b.handle.podId, "the same settings share the pod");
  assert.equal(
    gpu.created[0]?.env.CODEMAN_OLLAMA,
    '{"OLLAMA_CONTEXT_LENGTH":"65536","OLLAMA_NUM_PARALLEL":"4"}',
  );
  const c = await open("9", "300", { ollama: { OLLAMA_NUM_PARALLEL: "2" } });
  const d = await open("10", "300");
  assert.deepEqual([c.handle.podId, d.handle.podId], ["pod2", "pod3"]);
  assert.equal(gpu.created[2]?.env.CODEMAN_OLLAMA, undefined, "none without settings");
});

test("an image that cannot apply Ollama settings is refused before any pod is created", async () => {
  assert.equal(IMAGES_WITHOUT_OLLAMA_SETTINGS.size, 2);
  for (const image of IMAGES_WITHOUT_OLLAMA_SETTINGS) {
    const { gpu, open } = setup({ image, real: true });
    await assert.rejects(
      open("7", "300", { ollama: { OLLAMA_NUM_PARALLEL: "4" } }),
      (error: unknown) =>
        error instanceof OpenFailure &&
        error.message ===
          `The pod image ${image} cannot apply Ollama settings (\`OLLAMA_NUM_PARALLEL=4\`), so no pod was created: use a version of Codeman whose pod image can, or remove \`ollama\` from the settings. See docs/settings/ollama.md#pod-images.`,
    );
    assert.deepEqual(gpu.created, []);
    // Without Ollama settings, the image serves as before.
    assert.ok((await open("8", "300")).handle.podId);
  }
});

test("an image whose gateway cannot serve on the provider is refused before any pod is created", async () => {
  const image = [...IMAGES_BEFORE_SALAD][0] ?? "";
  const gpu = new FakeGpu({ unservedImages: IMAGES_BEFORE_SALAD });
  const inference = new PodInference(
    { ...settings, image },
    {
      repository,
      gpu,
      account: { key: "account-key" },
      store: new MemoryStore(),
      releases: fakeReleases(),
    },
  );
  await assert.rejects(
    inference.open(
      { task: "7", runId: "300", limit: 1, reservationMs: 3_600_000 },
      new FakeRuntime(),
    ),
    (error: unknown) =>
      error instanceof OpenFailure &&
      error.message.startsWith(
        `The pod image ${image} cannot serve on Fake, so no pod was created`,
      ),
  );
  assert.deepEqual(gpu.created, []);
  // The images pinned now serve on Salad: the ones they replaced stay listed.
  for (const { image: pinned } of Object.values(ENGINE_RELEASES)) {
    assert.ok(!IMAGES_BEFORE_SALAD.has(pinned));
  }
  assert.ok(!IMAGES_BEFORE_SALAD.has(SHARED_IMAGE));
});

test("an Ollama model reads images when the pod's gateway says Ollama lists its vision capability", async () => {
  const { gateways, open } = setup({ real: true, image: SHARED_IMAGE });
  const a = await open("7", "300", { parallel: 4 });
  assert.equal(a.handle.vision, undefined);
  assert.ok(
    a.runtime
      .logged("info")
      .includes(
        "Ollama does not list the vision capability of qwen3-coder:30b: the agent reads text only.",
      ),
  );
  const gateway = gateways.gateway("pod1");
  assert.ok(gateway);
  gateway.fit = { ...(gateway.fit as FitReport), vision: true };
  const b = await open("8", "300", { parallel: 4 });
  assert.equal(b.handle.podId, "pod1");
  assert.equal(b.handle.vision, true);
  assert.ok(
    b.runtime
      .logged("info")
      .includes("Ollama lists the vision capability of qwen3-coder:30b: the agent reads images."),
  );
});

test("a gateway that does not report it leaves an Ollama model text only", async () => {
  const { open } = setup();
  const { handle, runtime } = await open("7", "300");
  assert.equal(handle.vision, undefined);
  assert.ok(
    runtime
      .logged("info")
      .includes(
        "Pod pod1's gateway does not say whether qwen3-coder:30b reads images: the agent reads text only.",
      ),
  );
});

test("a pod whose gateway does not apply the Ollama settings fails the run, and is terminated", async () => {
  const { gpu, gateways, open } = setup({ image: SHARED_IMAGE });
  gateways.state("pod1").version = GATEWAY_VERSION;
  await assert.rejects(
    open("7", "300", { ollama: { OLLAMA_NUM_PARALLEL: "4" } }),
    /Pod pod1's gateway did not apply the Ollama settings \(`OLLAMA_NUM_PARALLEL=4`\): its image cannot\./,
  );
  assert.deepEqual(gpu.terminated, ["pod1"]);
});

test("on an image that fits the GPU, num-parallel defaults to the profile's count; the settings' own wins", async () => {
  const { gpu, open } = setup({ real: true, image: SHARED_IMAGE });
  const a = await open("7", "300", { parallel: 4 });
  const pod = gpu.created[0];
  assert.equal(pod?.env.CODEMAN_OLLAMA, '{"OLLAMA_NUM_PARALLEL":"4"}');
  assert.equal(pod?.env.CODEMAN_GPU_MEMORY_GB, "48", "the GPU type's memory, for the estimate");
  assert.equal(pod?.env.CODEMAN_FIT, undefined, "nothing cached yet");
  const shared = { ...settings, image: SHARED_IMAGE };
  const key = keyOf({ ...shared, ollama: { OLLAMA_NUM_PARALLEL: "4" } }, "o/r#7");
  assert.equal(pod?.name, `codeman-o-${key}`, "the derived value is part of the settings key");
  assert.ok(
    a.runtime
      .logged("info")
      .includes(
        "Pod pod1 serves qwen3-coder:30b with 4 parallel request(s) and a context of 65536 tokens (the model's own is 262144), wholly on the GPU; found in 5 load(s).",
      ),
  );
  assert.equal(a.opened.contextLength, 65536, "the agent is told the context served");
  const b = await open("8", "300", { parallel: 4, ollama: { OLLAMA_NUM_PARALLEL: "2" } });
  assert.equal(b.handle.podId, "pod2");
  assert.equal(gpu.created[1]?.env.CODEMAN_OLLAMA, '{"OLLAMA_NUM_PARALLEL":"2"}');
  const c = await open("9", "300", { parallel: 4 });
  assert.equal(c.handle.podId, "pod1", "the same derived settings share the pod");
});

test("an image pinned before Ollama settings gets no derived settings, no cache, and keeps its key", async () => {
  for (const image of IMAGES_WITHOUT_OLLAMA_SETTINGS) {
    const { gpu, store, open } = setup({ image, real: true });
    const { runtime } = await open("7", "300", { parallel: 4 });
    const env = gpu.created[0]?.env ?? {};
    assert.equal(env.CODEMAN_OLLAMA, undefined);
    assert.equal(env.CODEMAN_FIT, undefined);
    assert.equal(env.CODEMAN_GPU_MEMORY_GB, undefined);
    const key = keyOf({ ...settings, image }, "o/r#7");
    assert.equal(gpu.created[0]?.name, `codeman-o-${key}`, "the key it had before");
    assert.ok(
      runtime
        .logged("info")
        .includes(
          `The pod image ${image} predates Ollama settings: its pods serve one request at a time, with the model's own context length, and nothing checks that the model fits the GPU. See docs/settings/ollama.md#pod-images.`,
        ),
    );
    assert.deepEqual(await store.query(LAYOUT.contexts()), []);
  }
});

test("the cache of fits: written after a search by the pod's creator, read into the next pod", async () => {
  const { gpu, store, open } = setup({ real: true, image: SHARED_IMAGE });
  await open("7", "300", { parallel: 4 });
  await open("8", "300", { parallel: 4 });
  const variables = { OLLAMA_NUM_PARALLEL: "4" };
  const key = fitKey({ ...settings, image: SHARED_IMAGE, ollama: variables });
  const path = LAYOUT.context(key);
  const cached = await store.get(path);
  const { recordedAt, ...fields } = cached?.fields ?? {};
  assert.deepEqual(fields, {
    image: SHARED_IMAGE,
    model: "qwen3-coder:30b",
    digest: "digest-1",
    gpuType: "GPU-A",
    ollama: variables,
    contextLength: 65536,
    modelContextLength: 262144,
    parallel: 4,
    loads: 5,
    pod: "pod1",
  });
  assert.ok(recordedAt instanceof Date);
  assert.equal(
    fitKey({
      ...settings,
      image: SHARED_IMAGE,
      ollama: { ...variables, OLLAMA_CONTEXT_LENGTH: "9" },
    }),
    key,
    "the context length is not part of the key",
  );
  assert.notEqual(
    fitKey({
      ...settings,
      image: SHARED_IMAGE,
      ollama: { ...variables, OLLAMA_KV_CACHE_TYPE: "q8_0" },
    }),
    key,
  );

  // The next pod of these settings starts from the cached context; nothing is written again.
  gpu.setStatus("pod1", "terminated");
  const { runtime } = await open("9", "301", { parallel: 4 });
  // 10% below 65536 is under the floor: the pod starts with the floor.
  assert.equal(gpu.created[1]?.env.CODEMAN_FIT, '{"contextLength":64000,"digest":"digest-1"}');
  assert.ok(
    runtime
      .logged("info")
      .some((line) => line.endsWith("wholly on the GPU; from the cache of fits.")),
  );
  assert.equal((await store.get(path))?.version, cached?.version);

  // A context in the settings needs no cache.
  await open("10", "302", { parallel: 4, ollama: { OLLAMA_CONTEXT_LENGTH: "32768" } });
  assert.equal(gpu.created[2]?.env.CODEMAN_FIT, undefined);
  assert.equal((await store.query(LAYOUT.contexts())).length, 1);
});

test("a cache of fits that cannot be read leaves the pod to search", async () => {
  const { gpu, store, open } = setup({ real: true, image: SHARED_IMAGE });
  const get = store.get.bind(store);
  store.get = async (path: string) => {
    if (path.startsWith("contexts/")) throw new Error("unavailable");
    return get(path);
  };
  const { runtime } = await open("7", "300", { parallel: 4 });
  assert.equal(gpu.created[0]?.env.CODEMAN_FIT, undefined);
  assert.ok(
    runtime
      .logged("warning")
      .includes(
        "Could not read the cache of fits (unavailable); the pod searches for the context that fits.",
      ),
  );
});

test("a gateway that applies Ollama settings but does not report the fit fails the run", async () => {
  const { gpu, gateways, open } = setup({ image: SHARED_IMAGE });
  gateways.state("pod1").version = GATEWAY_VERSION;
  await assert.rejects(
    open("7", "300"),
    /Pod pod1's gateway did not report how qwen3-coder:30b fits the GPU: its image cannot check it\. List the image in IMAGES_WITHOUT_OLLAMA_SETTINGS/,
  );
  assert.deepEqual(gpu.terminated, ["pod1"]);
});

test("a model that does not fit fails the run with the gateway's reason, and no other pod is tried", async () => {
  const reason =
    "`qwen3-coder:30b` does not fit the GPU with 4 parallel requests and a context of 64000 tokens, the least Codeman gives an agent: Ollama put 3.2 of its 43.6 GB off the GPU, which runs much slower.";
  const failing = setup({ real: true, image: SHARED_IMAGE });
  failing.gateways.state("pod1").ready = false;
  failing.gateways.state("pod1").failure = reason;
  await assert.rejects(
    failing.open("7", "300", { parallel: 4 }),
    (error: Error) => error.message === `Pod pod1 did not serve qwen3-coder:30b: ${reason}`,
  );
  assert.deepEqual(failing.gpu.terminated, ["pod1"]);
  assert.equal(failing.gpu.created.length, 1);

  // A task that joins a pod whose start failed fails too, without creating another.
  const joining = setup({ real: true, image: SHARED_IMAGE });
  await joining.open("7", "300", { parallel: 4 });
  joining.gateways.state("pod1").ready = false;
  joining.gateways.state("pod1").failure = reason;
  await assert.rejects(joining.open("8", "300", { parallel: 4 }), /did not serve/);
  assert.equal(joining.gpu.created.length, 1);
});

test("a start failed for the host's CUDA or GPU keeps the gateway's marker", async () => {
  const reasons = {
    "host-cuda":
      "The host's driver supports CUDA 12.8, older than the 13.0 that vLLM's image needs: a fault of this host, not of the settings, so another attempt may land on a host with a newer driver.",
    "host-gpu":
      "Ollama found no GPU it could use on this host and loaded `qwen3-coder:30b` (18.0 GB) in the host's memory instead, though the GPU has 51.5 GB (nvidia-smi failed: Failed to initialize NVML: Unknown Error): a fault of this host, not of the settings, so another attempt may land on a working host.",
  };
  for (const [code, reason] of Object.entries(reasons)) {
    const failing = setup({ real: true, image: SHARED_IMAGE });
    failing.gateways.state("pod1").ready = false;
    failing.gateways.state("pod1").failure = reason;
    failing.gateways.state("pod1").failureCode = code;
    await assert.rejects(failing.open("7", "300"), (error: unknown) => {
      const cause = error instanceof OpenFailure ? error.cause : error;
      assert.ok(cause instanceof PodStartFailure);
      assert.equal(cause.code, code);
      assert.equal(cause.message, `Pod pod1 did not serve qwen3-coder:30b: ${reason}`);
      return true;
    });
  }
});

test("a task that waits for a pod whose start fails fails with it, after its creator terminated it", async () => {
  const reason = "`qwen3-coder:30b` does not fit the GPU.";
  const message = `Pod pod1 did not serve qwen3-coder:30b: ${reason}`;
  const { gpu, gateways, registry, open, setWait } = setup({ real: true, image: SHARED_IMAGE });
  gateways.state("pod1").ready = false;
  let joining: Promise<unknown> | undefined;
  let joinerWaits = () => {};
  const joinerWaiting = new Promise<void>((resolve) => {
    joinerWaits = resolve;
  });
  let creatorFailed = () => {};
  const creatorDone = new Promise<void>((resolve) => {
    creatorFailed = resolve;
  });
  let waits = 0;
  setWait(async () => {
    waits++;
    if (waits === 1) {
      // Task 7 created pod 1 and waits for it; task 8 joins it and waits too.
      joining = open("8", "300", { parallel: 4 }).then(
        () => undefined,
        (error: unknown) => error,
      );
      await Promise.race([joinerWaiting, joining]);
      gateways.state("pod1").failure = reason;
    } else if (waits === 2) {
      joinerWaits();
      // Task 8 polls again only once task 7 read the failure and terminated the pod.
      await creatorDone;
    }
  });
  await assert.rejects(
    open("7", "300", { parallel: 4 }),
    (error: Error) => error.message === message,
  );
  assert.deepEqual(gpu.terminated, ["pod1"]);
  creatorFailed();
  const failure = await joining;
  assert.ok(failure instanceof Error, "task 8 fails too");
  assert.equal(failure.message, message);
  assert.equal(gpu.created.length, 1, "no other pod");
  assert.deepEqual(await registry.live(), []);
});

test("a cloud without room refuses the run as unavailable, and its key gets no pod for a while", async () => {
  const { gpu, registry, open, advance } = setup({ real: true, image: SHARED_IMAGE });
  const keyed: Partial<PodSettings> = { concurrency: { key: "0123456789abcdef", pods: 1 } };
  gpu.full = true;
  await assert.rejects(open("7", "300", keyed), (error: unknown) => {
    assert.ok(error instanceof ProfileUnavailable);
    assert.equal(error.message, "No GPU-A has room.");
    return true;
  });
  assert.deepEqual(gpu.created, []);
  const marked = (await registry.instances()).get("0123456789abcdef");
  assert.deepEqual(marked, {
    pods: 0,
    free: 0,
    unavailableUntil: new Date(Date.parse("2026-10-03T12:00:00Z") + UNAVAILABLE_MINUTES * 60_000),
  });
  // The mark expires; a pod that ended otherwise leaves none.
  advance(UNAVAILABLE_MINUTES * 60_000 + 1);
  assert.equal((await registry.instances()).get("0123456789abcdef"), undefined);
  gpu.full = false;
  await open("8", "300", keyed);
  assert.equal((await registry.instances()).get("0123456789abcdef")?.unavailableUntil, undefined);
});

test("the run's log shows the pod's phases while it starts, and a start that times out names its phase", async () => {
  const { gpu, make, setWait, advance } = setup();
  setWait(async (ms) => advance(ms));
  gpu.startAfter = 3;
  gpu.phases = (get) =>
    get === 1
      ? { phase: "downloading", pullingProgress: 0 }
      : get === 2
        ? { phase: "downloading", pullingProgress: 30 }
        : { phase: "creating" };
  const runtime = new FakeRuntime();
  await make().open({ task: "7", runId: "300", limit: 1, reservationMs: 3_600_000 }, runtime);
  const info = runtime.logged("info");
  const at = info.findIndex((line) => line.startsWith("Created pod pod1 "));
  assert.deepEqual(info.slice(at + 1, at + 4), [
    "Pod pod1 is downloading its image, 0 s after its creation.",
    "Pod pod1 has pulled 30% of its image, 10 s after its creation.",
    "Pod pod1 is creating its container, 20 s after its creation.",
  ]);

  // Still downloading when the start's minutes run out.
  const slow = setup();
  slow.setWait(async (ms) => slow.advance(ms));
  slow.gpu.startAfter = Number.POSITIVE_INFINITY;
  slow.gpu.phases = (get) => ({ phase: "downloading", pullingProgress: Math.min(63, get) });
  const failed = await slow
    .make()
    .open({ task: "7", runId: "300", limit: 1, reservationMs: 3_600_000 }, new FakeRuntime())
    .catch((error: unknown) => error);
  assert.ok(failed instanceof OpenFailure);
  assert.equal(
    failed.message,
    `Pod pod1 was not ready within ${START_MINUTES} minutes: it was still downloading its image (63%).`,
  );
});

test("a Salad pod's creator moves it off a slow node, and its start counts again from the move", async () => {
  const sizes = { [ONE_RUN_IMAGE]: 9.21e9 };
  const { gpu, make, setWait, advance, now } = setup({ reallocates: true, imageSizes: sizes });
  setWait(async (ms) => advance(ms));
  const created = Date.parse("2026-10-03T12:00:00Z");
  gpu.startAfter = Number.POSITIVE_INFINITY;
  let moved = 0;
  gpu.phases = (get) => {
    const at = now().getTime();
    if (gpu.reallocated.length === 0) {
      // 3 points a minute: within twice the budget, but not within the budget itself.
      return {
        phase: "downloading",
        phaseSince: new Date(created),
        pullingProgress: (3 * (at - created)) / 60_000,
      };
    }
    moved ||= at;
    // The next node waits 9 minutes for a machine, then pulls the image in 4 and runs.
    if (at - moved < 9 * 60_000) return { phase: "allocating", phaseSince: new Date(moved) };
    if (at - moved >= 13 * 60_000) gpu.startAfter = get - 1;
    return { phase: "downloading", pullingProgress: 50 };
  };
  const runtime = new FakeRuntime();
  await make().open({ task: "7", runId: "300", limit: 1, reservationMs: 3_600_000 }, runtime);
  assert.deepEqual(gpu.reallocated, ["pod1"]);
  // Served about 31 min 30 s after its creation, past the 25 minutes counted from it.
  assert.ok(now().getTime() - created > 31 * 60_000);
  assert.ok(
    runtime
      .logged("info")
      .includes(
        "Pod pod1 moves to another node (2 of 4): it pulled 55% of its image in 18 min 30 s, past the 18 min 25 s allowed for 9.2 GB.",
      ),
    runtime.logged("info").join("\n"),
  );
  // The gateway's own limit allows the 3 moves: 4 times 25 minutes from the creation.
  assert.equal(gpu.created[0]?.env.CODEMAN_START_BY, "2026-10-03T13:40:00.000Z");
  // And 25 minutes from its container's start, when Salad begins billing it.
  assert.equal(gpu.created[0]?.env.CODEMAN_START_WITHIN_MINUTES, "25");
});

test("a Salad pod that found no fast node in 4 is deleted, and the run falls back", async () => {
  const sizes = { [SHARED_IMAGE]: 3.37e9 };
  const { gpu, registry, make, setWait, advance } = setup({
    real: true,
    image: SHARED_IMAGE,
    reallocates: true,
    imageSizes: sizes,
  });
  setWait(async (ms) => advance(ms));
  gpu.startAfter = Number.POSITIVE_INFINITY;
  gpu.phases = () => ({ phase: "downloading", pullingProgress: 0 });
  const keyed: Partial<PodSettings> = { concurrency: { key: "0123456789abcdef", pods: 1 } };
  const failure = await make(keyed)
    .open({ task: "7", runId: "300", limit: 1, reservationMs: 3_600_000 }, new FakeRuntime())
    .catch((error: unknown) => error);
  assert.ok(failure instanceof ProfileUnavailable);
  assert.equal(
    failure.message,
    "Pod pod1 found no node that downloads its image fast enough: 4 nodes, the last at 0% after 5 min.",
  );
  assert.deepEqual(gpu.reallocated, ["pod1", "pod1", "pod1"]);
  assert.deepEqual(gpu.terminated, ["pod1"]);
  assert.ok((await registry.instances()).get("0123456789abcdef")?.unavailableUntil);
});

test("a pod whose image's size is unknown is never moved", async () => {
  const { gpu, make, setWait, advance } = setup({ reallocates: true, imageSizes: {} });
  setWait(async (ms) => advance(ms));
  gpu.startAfter = Number.POSITIVE_INFINITY;
  gpu.phases = () => ({ phase: "downloading", pullingProgress: 0 });
  const failure = await make()
    .open({ task: "7", runId: "300", limit: 1, reservationMs: 3_600_000 }, new FakeRuntime())
    .catch((error: unknown) => error);
  assert.ok(failure instanceof OpenFailure);
  assert.equal(
    failure.message,
    `Pod pod1 was not ready within ${START_MINUTES} minutes: it was still downloading its image (0%).`,
  );
  assert.deepEqual(gpu.reallocated, []);
});

test("a Runpod pod still starting past its image's budget is replaced by a new pod, which serves", async () => {
  const sizes = { [ONE_RUN_IMAGE]: 9.21e9 };
  const { gpu, registry, make, setWait, advance } = setup({
    replacesSlowPods: true,
    imageSizes: sizes,
  });
  setWait(async (ms) => advance(ms));
  gpu.startAfterById.set("pod1", Number.POSITIVE_INFINITY);
  gpu.startAfterById.set("pod2", 30);
  gpu.phases = () => ({ phase: "downloading" });
  const runtime = new FakeRuntime();
  const opened = await make().open(
    { task: "7", runId: "300", limit: 1, reservationMs: 3_600_000 },
    runtime,
  );
  const handle = JSON.parse(opened.handle) as PodHandle;
  assert.equal(handle.podId, "pod2");
  assert.deepEqual(gpu.terminated, ["pod1"]);
  // The same settings and nonce, and a start limit of its own, 25 minutes from its creation.
  const [first, second] = gpu.created;
  assert.equal(second?.env.CODEMAN_NONCE, first?.env.CODEMAN_NONCE);
  assert.equal(second?.env.CODEMAN_START_BY, "2026-10-03T12:43:30.000Z");
  assert.equal(second?.env.CODEMAN_START_WITHIN_MINUTES, undefined);
  assert.equal(second?.gpuType, first?.gpuType);
  // The registry names the new pod, from its creation; the run counts from then.
  const [record] = await registry.live();
  assert.equal(record?.pod, "pod2");
  assert.equal(record?.status, "serving");
  assert.equal(record?.createdAt?.toISOString(), "2026-10-03T12:18:30.000Z");
  assert.equal(handle.start, Date.parse("2026-10-03T12:18:30Z"));
  const info = runtime.logged("info");
  assert.ok(
    info.includes(
      "Pod pod1 is replaced by a new pod (2 of 4): its gateway had not answered after 18 min 30 s, past the 18 min 25 s allowed for 9.2 GB.",
    ),
    info.join("\n"),
  );
  assert.ok(info.some((line) => line.startsWith("Created pod pod2 with GPU-A")));
  assert.ok(
    runtime
      .logged("warning")
      .includes(
        "Terminated pod pod1: its gateway had not answered after 18 min 30 s, past the 18 min 25 s allowed for 9.2 GB; pod pod2 replaces it; it cost about US$ 0.22.",
      ),
  );
  // The pod given up reaches the ledger with its life, on a document of its own.
  const nonce = first?.env.CODEMAN_NONCE ?? "";
  assert.deepEqual(
    opened.pods?.map(({ pod, event, life }) => [pod, event, life]),
    [
      ["pod1", "created", undefined],
      ["pod2", "created", undefined],
      [
        "pod1",
        "terminated",
        {
          record: `${nonce}-pod1`,
          provider: "fake",
          from: Date.parse("2026-10-03T12:00:00Z"),
          to: Date.parse("2026-10-03T12:18:30Z"),
          pricePerSecond: 0.0002,
        },
      ],
    ],
  );
});

test("a Runpod pod running from its first read whose gateway stays silent past the budget is replaced", async () => {
  const sizes = { [ONE_RUN_IMAGE]: 9.21e9 };
  const { gpu, gateways, make, setWait, advance } = setup({
    replacesSlowPods: true,
    imageSizes: sizes,
  });
  setWait(async (ms) => advance(ms));
  // Runpod says running at once; its proxy answers for the first pod's gateway, which never
  // listens: a 502 of its own is no answer of the gateway's.
  gpu.phases = () => ({ phase: "running" });
  gateways.state("pod1").reachable = false;
  gateways.state("pod1").proxied = true;
  const runtime = new FakeRuntime();
  const opened = await make().open(
    { task: "7", runId: "300", limit: 1, reservationMs: 3_600_000 },
    runtime,
  );
  const handle = JSON.parse(opened.handle) as PodHandle;
  assert.equal(handle.podId, "pod2");
  assert.deepEqual(gpu.terminated, ["pod1"]);
  assert.ok(gateways.calls.includes("GET pod1 /health"), "the silent gateway was asked");
  assert.ok(
    runtime
      .logged("info")
      .includes(
        "Pod pod1 is replaced by a new pod (2 of 4): its gateway had not answered after 18 min 30 s, past the 18 min 25 s allowed for 9.2 GB.",
      ),
    runtime.logged("info").join("\n"),
  );
});

test("a Runpod pod whose image never starts downloading is replaced 2 minutes after its creation", async () => {
  const { gpu, gateways, registry, make, setWait, advance } = setup({
    replacesSlowPods: true,
    imageSizes: { [ONE_RUN_IMAGE]: 9.21e9 },
  });
  setWait(async (ms) => advance(ms));
  gpu.phases = () => ({ phase: "running" });
  gpu.stuckPull = (id) => id === "pod1";
  gateways.state("pod1").reachable = false;
  const runtime = new FakeRuntime();
  const opened = await make().open(
    { task: "7", runId: "300", limit: 1, reservationMs: 3_600_000 },
    runtime,
  );
  assert.equal((JSON.parse(opened.handle) as PodHandle).podId, "pod2");
  assert.deepEqual(gpu.pullReads, ["pod1"]);
  assert.deepEqual(gpu.terminated, ["pod1"]);
  assert.equal((await registry.live())[0]?.pod, "pod2");
  assert.equal(gpu.created[1]?.env.CODEMAN_START_BY, "2026-10-03T12:27:00.000Z");
  assert.ok(
    runtime
      .logged("info")
      .includes(
        "Pod pod1 is replaced by a new pod (2 of 4): its image had not started downloading after 2 min.",
      ),
    runtime.logged("info").join("\n"),
  );
  assert.ok(
    runtime
      .logged("warning")
      .includes(
        "Terminated pod pod1: its image had not started downloading after 2 min; pod pod2 replaces it; it cost about US$ 0.02.",
      ),
    runtime.logged("warning").join("\n"),
  );
  // The pod given up reaches the ledger as a slow host's does.
  const life = opened.pods?.find(({ event }) => event === "terminated")?.life;
  assert.equal(life?.record, `${gpu.created[0]?.env.CODEMAN_NONCE}-pod1`);
  assert.equal(life?.to, Date.parse("2026-10-03T12:02:00Z"));
});

test("a Runpod pod whose gateway answered within the budget is not replaced while it starts its engine", async () => {
  const sizes = { [ONE_RUN_IMAGE]: 9.21e9 };
  const { gpu, gateways, make, setWait, advance, now } = setup({
    replacesSlowPods: true,
    imageSizes: sizes,
  });
  const created = Date.parse("2026-10-03T12:00:00Z");
  // The gateway answers not ready from its first read, and serves at 22 minutes.
  gateways.state("pod1").ready = false;
  setWait(async (ms) => {
    advance(ms);
    if (now().getTime() - created >= 22 * 60_000) gateways.state("pod1").ready = true;
  });
  gpu.phases = () => ({ phase: "running" });
  const runtime = new FakeRuntime();
  const opened = await make().open(
    { task: "7", runId: "300", limit: 1, reservationMs: 3_600_000 },
    runtime,
  );
  assert.equal((JSON.parse(opened.handle) as PodHandle).podId, "pod1");
  assert.deepEqual(gpu.terminated, []);
  assert.ok(
    runtime
      .logged("info")
      .includes("Pod pod1's gateway answered, 0 s after its creation; it does not serve yet."),
    runtime.logged("info").join("\n"),
  );
});

test("a Runpod start that found no fast host in 4 pods terminates each, and the run falls back", async () => {
  const sizes = { [SHARED_IMAGE]: 3.37e9 };
  const { gpu, registry, make, setWait, advance } = setup({
    real: true,
    image: SHARED_IMAGE,
    replacesSlowPods: true,
    imageSizes: sizes,
  });
  setWait(async (ms) => advance(ms));
  gpu.startAfter = Number.POSITIVE_INFINITY;
  gpu.phases = () => ({ phase: "downloading" });
  const keyed: Partial<PodSettings> = { concurrency: { key: "0123456789abcdef", pods: 1 } };
  const failure = await make(keyed)
    .open({ task: "7", runId: "300", limit: 1, reservationMs: 3_600_000 }, new FakeRuntime())
    .catch((error: unknown) => error);
  assert.ok(failure instanceof ProfileUnavailable);
  assert.equal(
    failure.message,
    "Pod pod4 found no host that starts its image fast enough: 4 pods, the last with no answer from its gateway after 6 min 50 s.",
  );
  assert.equal(gpu.created.length, 4);
  assert.deepEqual(gpu.terminated, ["pod1", "pod2", "pod3", "pod4"]);
  assert.equal(gpu.live.size, 0, "no pod left");
  assert.deepEqual(await registry.live(), []);
  assert.ok((await registry.instances()).get("0123456789abcdef")?.unavailableUntil);
  // Each pod's life reaches the ledger: the three given up on documents of their own.
  const nonce = gpu.created[0]?.env.CODEMAN_NONCE ?? "";
  const lives = failure.pods.flatMap(({ event, life }) =>
    event === "terminated" && life ? [life.record] : [],
  );
  assert.deepEqual(lives, [`${nonce}-pod1`, `${nonce}-pod2`, `${nonce}-pod3`, nonce]);
});

test("a task that joined a starting Runpod pod follows the pod that replaced it", async () => {
  const sizes = { [SHARED_IMAGE]: 3.37e9 };
  const { gpu, registry, open, setWait, advance } = setup({
    real: true,
    image: SHARED_IMAGE,
    replacesSlowPods: true,
    imageSizes: sizes,
  });
  gpu.startAfterById.set("pod1", Number.POSITIVE_INFINITY);
  gpu.startAfterById.set("pod2", 20);
  gpu.phases = () => ({ phase: "downloading" });
  let joining: ReturnType<typeof open> | undefined;
  let joined = () => {};
  const joinerWaits = new Promise<void>((resolve) => {
    joined = resolve;
  });
  let waits = 0;
  setWait(async (ms) => {
    waits++;
    // Task 8 joins the pod task 7 created, while it starts; then both wait, each half the time.
    if (waits === 1) {
      joining = open("8", "300", { parallel: 4 });
      await joinerWaits;
    } else if (waits === 2) {
      joined();
    }
    advance(ms / 2);
    // Each turn lets the other task's reads and its gateway's answers through.
    await new Promise((resolve) => setImmediate(resolve));
  });
  const creator = await open("7", "300", { parallel: 4 });
  const joiner = await (joining as ReturnType<typeof open>);
  assert.equal(creator.handle.podId, "pod2");
  assert.equal(joiner.handle.podId, "pod2");
  assert.equal(joiner.handle.nonce, creator.handle.nonce);
  assert.deepEqual(gpu.terminated, ["pod1"]);
  assert.equal(gpu.created.length, 2, "no other pod");
  assert.deepEqual(gpu.pullReads, ["pod1"], "the creator alone asks about the pull, once");
  assert.ok(
    joiner.runtime.logged("info").includes("Pod pod1 was replaced by pod pod2; waiting for it."),
    joiner.runtime.logged("info").join("\n"),
  );
  assert.ok(joiner.runtime.logged("info").some((line) => line.startsWith("Sharing pod pod2, ")));
  const [record] = await registry.live();
  assert.deepEqual(record?.seats, ["o/r#7", "o/r#8"]);
});

test("while its creator replaces a pod, no sweep terminates the old pod or the new one", async () => {
  const { gpu, registry, open } = setup({ real: true, image: SHARED_IMAGE });
  const { handle } = await open("7", "300", { parallel: 4 });
  assert.equal(await registry.replacing(handle.nonce, "pod9"), false, "not its pod");
  assert.equal(await registry.replacing(handle.nonce, "pod1"), true);
  // The new pod exists before the registry names it.
  const spec = gpu.created[0] as NonNullable<(typeof gpu.created)[0]>;
  await gpu.pods.create(spec);
  // Another task on other settings sweeps.
  await open("9", "301", { parallel: 2 });
  assert.deepEqual(gpu.terminated, []);
  assert.ok(gpu.live.has("pod1") && gpu.live.has("pod2"));
  // New tasks on its settings wait for it meanwhile.
  const [record] = (await registry.live()).filter((one) => one.nonce === handle.nonce);
  assert.equal(record?.status, "creating");
});

test("a pod that gets no machine in time is deleted, and its creator and joiners fall back", async () => {
  const { gpu, registry, open, setWait, advance } = setup({ real: true, image: SHARED_IMAGE });
  const keyed: Partial<PodSettings> = {
    parallel: 4,
    concurrency: { key: "0123456789abcdef", pods: 1 },
  };
  gpu.unallocated = true;
  let joining: Promise<unknown> | undefined;
  let joined = () => {};
  const joinerWaits = new Promise<void>((resolve) => {
    joined = resolve;
  });
  let waits = 0;
  setWait(async (ms) => {
    waits++;
    // Task 8 joins the pod task 7 created while it waits for a machine, then both wait.
    if (waits === 1) {
      joining = open("8", "300", keyed).then(
        () => undefined,
        (error: unknown) => error,
      );
      await joinerWaits;
    } else if (waits === 2) {
      joined();
    }
    advance(ms);
  });
  await assert.rejects(open("7", "300", keyed), (error: unknown) => {
    assert.ok(error instanceof ProfileUnavailable);
    assert.equal(error.message, `Pod pod1 got no machine within ${ALLOCATION_MINUTES} minutes.`);
    return true;
  });
  assert.deepEqual(gpu.terminated, ["pod1"]);
  const failure = await joining;
  assert.ok(failure instanceof ProfileUnavailable, "task 8 falls back too");
  assert.equal(gpu.created.length, 1, "no other pod");
  assert.ok((await registry.instances()).get("0123456789abcdef")?.unavailableUntil);
});

/**
 * vLLM pods: an image of their own, a fake Hugging Face, and the test model. `vision` says which
 * models read images; the others read text only.
 */
function vllmSetup(
  models: Record<string, number | Error> = { "unsloth/Qwen3.8-27B-NVFP4": 23.4e9 },
  vision: Record<string, boolean | Error> = {},
  more: Pick<Parameters<typeof setup>[0] & {}, "releases"> = {},
) {
  const asked: string[] = [];
  const configs: string[] = [];
  const hub: ModelHub = {
    model: async (id) => {
      asked.push(id);
      const found = models[id];
      if (found instanceof Error) throw found;
      if (found === undefined) throw new Error(`Hugging Face has no public model \`${id}\`.`);
      return { id, weightsBytes: found };
    },
    vision: async (id) => {
      configs.push(id);
      const found = vision[id] ?? false;
      if (found instanceof Error) throw found;
      return found;
    },
  };
  return { ...setup({ real: true, image: VLLM_IMAGE, hub, ...more }), asked, configs };
}
const VLLM_IMAGE = "ghcr.io/o/codeman-vllm@sha256:2";
const onVllm: Partial<PodSettings> = {
  engine: vllm,
  model: "unsloth/Qwen3.8-27B-NVFP4",
  vllm: { "kv-cache-dtype": "fp8", "tool-call-parser": "qwen3_xml" },
  parallel: 4,
};

test("a vLLM pod gets its settings with max-num-seqs, vLLM's CUDA, and a disk for its model", async () => {
  const { gpu, open, asked } = vllmSetup();
  const { opened, runtime } = await open("7", "300", onVllm);
  const spec = gpu.created[0];
  assert.equal(spec?.image, VLLM_IMAGE);
  assert.equal(spec?.minCudaVersion, "13.0");
  assert.equal(spec?.diskGb, 80, "23.4 GB of weights fit the least disk");
  assert.equal(spec?.env.CODEMAN_ENGINE, "vllm");
  assert.equal(
    spec?.env.CODEMAN_VLLM,
    '{"kv-cache-dtype":"fp8","max-num-seqs":"4","tool-call-parser":"qwen3_xml"}',
  );
  for (const name of ["CODEMAN_OLLAMA", "CODEMAN_GPU_MEMORY_GB", "CODEMAN_FIT"]) {
    assert.equal(spec?.env[name], undefined, name);
  }
  assert.deepEqual(asked, ["unsloth/Qwen3.8-27B-NVFP4"]);
  const key = keyOf({ ...settings, ...onVllm, image: VLLM_IMAGE, vllm: podVllm(onVllm) }, "o/r#7");
  assert.equal(spec?.name, `codeman-o-${key}`);
  const info = runtime.logged("info");
  assert.ok(info.includes("Pod pod1 runs on a host with CUDA 13.0."));
  assert.ok(
    info.includes(
      "Hugging Face serves unsloth/Qwen3.8-27B-NVFP4: 23.4 GB of weights, so the pod gets 80 GB of disk.",
    ),
  );
  assert.ok(
    info.includes(
      "Pod pod1 serves unsloth/Qwen3.8-27B-NVFP4 with vLLM, 4 parallel request(s) and a context of 131072 tokens (the model's own is 262144), wholly on the GPU: its K/V cache holds 4.50 requests of it (589824 tokens); found in 2 start(s). Its tool calls work with the parser qwen3_xml.",
    ),
  );
  assert.equal(opened.contextLength, 131072, "the agent is told the context served");
  const joined = await open("8", "300", onVllm);
  assert.equal(joined.handle.podId, "pod1", "the same settings share the pod");
  assert.deepEqual(asked, ["unsloth/Qwen3.8-27B-NVFP4"], "only a new pod checks the model");
});

test("a vLLM pod's settings key has its engine and settings; Ollama pods keep theirs", () => {
  const shared = { ...settings, image: SHARED_IMAGE };
  const before = sha256(["qwen3-coder:30b", "GPU-A", SHARED_IMAGE, "task"].join("\n")).slice(0, 16);
  assert.equal(podSettingsKey({ ...shared, engine: ollama }, "o/r#7"), before);
  const vllmPod = { ...shared, engine: vllm, vllm: { "max-num-seqs": "4" } };
  const four = podSettingsKey(vllmPod, "o/r#7");
  assert.equal(
    four,
    sha256(
      ["qwen3-coder:30b", "GPU-A", SHARED_IMAGE, "task", "engine vllm", "vllm max-num-seqs=4"].join(
        "\n",
      ),
    ).slice(0, 16),
  );
  assert.notEqual(four, podSettingsKey({ ...vllmPod, vllm: { "max-num-seqs": "3" } }, "o/r#7"));
  assert.deepEqual(
    podVllm({ vllm: { "max-num-seqs": "2", "tool-call-parser": "hermes" }, parallel: 4 }),
    {
      "max-num-seqs": "2",
      "tool-call-parser": "hermes",
    },
  );
  assert.deepEqual(podVllm({ vllm: { "tool-call-parser": "hermes" } }), {
    "tool-call-parser": "hermes",
  });
  assert.notEqual(
    fitKey({ ...vllmPod, ollama: {} }),
    fitKey({ ...shared, ollama: {} }),
    "the cache of fits keys the engine too",
  );
  assert.equal(
    fitKey({ ...vllmPod, ollama: {}, vllm: { ...vllmPod.vllm, "max-model-len": "9" } }),
    fitKey({ ...vllmPod, ollama: {} }),
    "the context is not part of the key",
  );
  assert.deepEqual([vllmDiskGb(0), vllmDiskGb(23.4e9), vllmDiskGb(100e9)], [80, 80, 165]);
});

const QWEN = "unsloth/Qwen3.8-27B-NVFP4";

test("a vLLM model with a vision tower reads images, on a created pod and a joined one", async () => {
  const { open, configs } = vllmSetup(undefined, { [QWEN]: true });
  const created = await open("7", "300", onVllm);
  assert.equal(created.handle.vision, true, "the agent job reads it from the handle");
  assert.ok(
    created.runtime
      .logged("info")
      .includes(
        `${QWEN}'s configuration on Hugging Face has a vision tower, which vLLM serves: the agent reads images.`,
      ),
  );
  const joined = await open("8", "300", onVllm);
  assert.equal(joined.handle.podId, "pod1");
  assert.equal(joined.handle.vision, true);
  assert.deepEqual(configs, [QWEN, QWEN], "each run checks it, a join too");
});

test("with language-model-only, or without a vision tower, a vLLM model reads text only", async () => {
  const skipped = vllmSetup(undefined, { [QWEN]: true });
  const languageOnly = { ...onVllm, vllm: { ...onVllm.vllm, "language-model-only": "true" } };
  const a = await skipped.open("7", "300", languageOnly);
  assert.equal(a.handle.vision, undefined);
  assert.deepEqual(skipped.configs, [], "nothing to ask Hugging Face");
  assert.ok(
    a.runtime
      .logged("info")
      .includes(
        `\`language-model-only\` keeps vLLM from serving ${QWEN}'s vision tower: the agent reads text only.`,
      ),
  );
  const textOnly = vllmSetup();
  const b = await textOnly.open("7", "300", onVllm);
  assert.equal(b.handle.vision, undefined);
  assert.ok(
    b.runtime
      .logged("info")
      .includes(
        `${QWEN}'s configuration on Hugging Face has no vision tower: the agent reads text only.`,
      ),
  );
});

test("a configuration that cannot be read leaves a vLLM model text only, and the run goes on", async () => {
  const { open } = vllmSetup(undefined, { [QWEN]: new Error("Hugging Face answered 503.") });
  const { opened, handle, runtime } = await open("7", "300", onVllm);
  assert.equal(handle.vision, undefined);
  assert.ok(opened.credential, "the run has its access");
  assert.ok(
    runtime
      .logged("info")
      .includes(
        `Could not tell whether ${QWEN} reads images: Hugging Face answered 503. The agent reads text only.`,
      ),
  );
});

test("without a pinned vLLM image, a run stops before any pod, at no cost", async () => {
  const { gpu, registry, open, asked } = vllmSetup();
  await assert.rejects(
    open("7", "300", { ...onVllm, image: "" }),
    (error: unknown) =>
      error instanceof OpenFailure &&
      error.message ===
        "This version of Codeman pins no vLLM pod image yet (`ENGINE_RELEASES` in src/inference/images.ts), so no pod was created: use a version that pins one, or `engine: ollama`. See docs/settings/vllm.md#pod-images.",
  );
  assert.deepEqual(gpu.created, []);
  assert.deepEqual(asked, []);
  assert.deepEqual(await registry.live(), []);
});

test("without a host that offers vLLM's CUDA now, a run stops before creating the pod", async () => {
  const { gpu, registry, open } = vllmSetup();
  gpu.cuda["GPU-A"] = [
    { version: "12.8", available: true },
    { version: "13.0", available: false },
    { version: "13.1", available: false },
  ];
  await assert.rejects(open("7", "300", onVllm), (error: unknown) => {
    // No room is not a mistake in the settings: the run falls back to the next profile.
    assert.ok(error instanceof ProfileUnavailable);
    assert.equal(
      error.message,
      "No host with GPU-A and CUDA 13.0 or newer has room now (Fake offers 13.0, 13.1), which vLLM's image needs, so no pod was created: try again later, or use another GPU type.",
    );
    return true;
  });
  gpu.cuda["GPU-A"] = [{ version: "12.8", available: true }];
  await assert.rejects(open("8", "300", onVllm), (error: unknown) => {
    assert.ok(!(error instanceof ProfileUnavailable));
    assert.match(String(error), /Fake offers no host with GPU-A and CUDA 13\.0 or newer/);
    return true;
  });
  assert.deepEqual(gpu.created, []);
  assert.deepEqual(await registry.live(), [], "the creation leases ended");
  // Ollama pods ask for no CUDA version.
  const ollamaPods = setup({ real: true, image: SHARED_IMAGE });
  ollamaPods.gpu.cuda["GPU-A"] = [];
  await ollamaPods.open("7", "300");
  assert.equal(ollamaPods.gpu.created[0]?.minCudaVersion, undefined);
});

test("a model Hugging Face does not serve publicly stops the run before creating the pod", async () => {
  const gated = new Error("`a/gated` is gated on Hugging Face.");
  const { gpu, open, asked } = vllmSetup({ "a/gated": gated, "org/drafter": 1e9 });
  await assert.rejects(
    open("7", "300", { ...onVllm, model: "a/gated" }),
    /is gated on Hugging Face/,
  );
  await assert.rejects(
    open("8", "300", { ...onVllm, model: "a/missing" }),
    /no public model `a\/missing`/,
  );
  assert.deepEqual(gpu.created, []);
  assert.deepEqual(asked, ["a/gated", "a/missing"]);
});

test("a draft model is checked too, and its weights count in the disk", async () => {
  const { gpu, open, asked } = vllmSetup({ "org/big": 90e9, "org/drafter": 10e9 });
  await open("7", "300", {
    ...onVllm,
    model: "org/big",
    vllm: {
      "tool-call-parser": "hermes",
      "speculative-method": "eagle3",
      "speculative-tokens": "3",
      "speculative-model": "org/drafter",
    },
  });
  assert.deepEqual(asked, ["org/big", "org/drafter"]);
  assert.equal(gpu.created[0]?.diskGb, 165);
});

test("vLLM's cache of fits: written after the creator's search, read into the next pod", async () => {
  const { gpu, store, open } = vllmSetup();
  await open("7", "300", onVllm);
  const values = { "kv-cache-dtype": "fp8", "max-num-seqs": "4", "tool-call-parser": "qwen3_xml" };
  const key = fitKey({ ...settings, ...onVllm, image: VLLM_IMAGE, ollama: {}, vllm: values });
  const cached = await store.get(LAYOUT.context(key));
  const { recordedAt, ...fields } = cached?.fields ?? {};
  assert.deepEqual(fields, {
    engine: "vllm",
    image: VLLM_IMAGE,
    model: "unsloth/Qwen3.8-27B-NVFP4",
    gpuType: "GPU-A",
    vllm: values,
    contextLength: 131072,
    modelContextLength: 262144,
    parallel: 4,
    concurrency: 4.5,
    cacheTokens: 589824,
    loads: 2,
    pod: "pod1",
  });
  assert.ok(recordedAt instanceof Date);
  gpu.setStatus("pod1", "terminated");
  const { runtime } = await open("8", "301", onVllm);
  // 10% below 131072, the margin's default, in multiples of 1024.
  assert.equal(gpu.created[1]?.env.CODEMAN_FIT, '{"contextLength":117760}');
  assert.ok(runtime.logged("info").some((line) => line.includes("; from the cache of fits.")));
  assert.equal((await store.get(LAYOUT.context(key)))?.version, cached?.version);
  // An explicit context needs no cache, and writes none.
  await open("9", "302", { ...onVllm, vllm: { ...onVllm.vllm, "max-model-len": "65536" } });
  assert.equal(gpu.created[2]?.env.CODEMAN_FIT, undefined);
  assert.equal((await store.query(LAYOUT.contexts())).length, 1);
});

/** Records a fit in the cache of fits, as a pod of `pod`'s settings found it. */
async function recordFit(store: MemoryStore, pod: Parameters<typeof fitKey>[0], fields: Fields) {
  await store.write([{ op: "set", path: LAYOUT.context(fitKey(pod)), fields }]);
}

test("a cached fit the GPU's memory bounded starts below it, by the margin", async () => {
  const { gpu, store, open } = vllmSetup();
  const values = { "kv-cache-dtype": "fp8", "max-num-seqs": "4", "tool-call-parser": "qwen3_xml" };
  const pod = { ...settings, ...onVllm, image: VLLM_IMAGE, ollama: {}, vllm: values };
  await recordFit(store, pod, { contextLength: 131200, modelContextLength: 262144 });
  const { runtime } = await open("7", "300", onVllm);
  assert.equal(gpu.created[0]?.env.CODEMAN_FIT, '{"contextLength":117760}');
  assert.ok(
    runtime
      .logged("info")
      .includes(
        "The cache of fits gives these settings a context of 131200 tokens; with the margin of 10% (`fit-margin`), the pod starts with 117760.",
      ),
  );
  assert.ok(runtime.logged("info").some((line) => line.includes("; from the cache of fits.")));
  // A cached start writes nothing: the next pod starts from the same record.
  assert.equal((await store.get(LAYOUT.context(fitKey(pod))))?.fields.contextLength, 131200);

  await open("8", "300", { ...onVllm, fitMargin: 20 });
  assert.equal(gpu.created[1]?.env.CODEMAN_FIT, '{"contextLength":104448}');
  const off = await open("9", "300", { ...onVllm, fitMargin: 0 });
  assert.equal(gpu.created[2]?.env.CODEMAN_FIT, '{"contextLength":131200}');
  assert.ok(
    off.runtime
      .logged("info")
      .includes("The cache of fits gives these settings a context of 131200 tokens."),
  );
});

test("a cached fit without the model's own context counts as bounded", async () => {
  const { gpu, store, open } = vllmSetup();
  const values = { "kv-cache-dtype": "fp8", "max-num-seqs": "4", "tool-call-parser": "qwen3_xml" };
  const pod = { ...settings, ...onVllm, image: VLLM_IMAGE, ollama: {}, vllm: values };
  await recordFit(store, pod, { contextLength: 131200 });
  await open("7", "300", onVllm);
  assert.equal(gpu.created[0]?.env.CODEMAN_FIT, '{"contextLength":117760}');
});

test("a cached fit at the model's own context, or at the floor, starts as it is", async () => {
  const { gpu, store, open } = setup({ real: true, image: SHARED_IMAGE });
  const variables = { OLLAMA_NUM_PARALLEL: "4" };
  const pod = { ...settings, image: SHARED_IMAGE, ollama: variables };
  const fit = { digest: "digest-1", modelContextLength: 262144 };
  await recordFit(store, pod, { ...fit, contextLength: 262144 });
  const own = await open("7", "300", { parallel: 4 });
  assert.equal(gpu.created[0]?.env.CODEMAN_FIT, '{"contextLength":262144,"digest":"digest-1"}');
  assert.ok(
    own.runtime
      .logged("info")
      .includes(
        "The cache of fits gives these settings a context of 262144 tokens, the model's own: the pod starts with it.",
      ),
  );
  // 10% below 65536 would be under the floor of 64000: the floor.
  gpu.setStatus("pod1", "terminated");
  await recordFit(store, pod, { ...fit, contextLength: 65536 });
  const floor = await open("8", "301", { parallel: 4 });
  assert.equal(gpu.created[1]?.env.CODEMAN_FIT, '{"contextLength":64000,"digest":"digest-1"}');
  assert.ok(
    floor.runtime
      .logged("info")
      .includes(
        "The cache of fits gives these settings a context of 65536 tokens; with the margin of 10% (`fit-margin`), the pod starts with 64000, the floor.",
      ),
  );
  // At the floor, or below it for an older record that does not say the model's own, it stays.
  for (const [contextLength, task] of [
    [64000, "9"],
    [32768, "10"],
  ] as const) {
    gpu.setStatus(`pod${Number(task) - 7}`, "terminated");
    await recordFit(store, pod, { digest: "digest-1", contextLength });
    await open(task, "302", { parallel: 4 });
    assert.equal(
      gpu.created.at(-1)?.env.CODEMAN_FIT,
      `{"contextLength":${contextLength},"digest":"digest-1"}`,
    );
  }
});

test("a vLLM search from the cache keeps the model's own context the record had", async () => {
  const { gpu, gateways, store, open } = vllmSetup();
  await open("7", "300", onVllm);
  const values = { "kv-cache-dtype": "fp8", "max-num-seqs": "4", "tool-call-parser": "qwen3_xml" };
  const path = LAYOUT.context(
    fitKey({ ...settings, ...onVllm, image: VLLM_IMAGE, ollama: {}, vllm: values }),
  );
  gpu.setStatus("pod1", "terminated");
  // The cached start held too few requests, so the gateway restarted vLLM with a smaller context:
  // a search, without the auto-fit that tells the model's own context.
  gateways.adjustFit = (fit) => ({
    ...fit,
    contextLength: 129600,
    modelContextLength: undefined,
    source: "search",
    loads: 2,
  });
  await open("8", "301", onVllm);
  const fields = (await store.get(path))?.fields;
  assert.equal(fields?.contextLength, 129600);
  assert.equal(fields?.pod, "pod2");
  assert.equal(fields?.modelContextLength, 262144, "kept from the record before it");

  // A record without it, from before, gives none.
  const { modelContextLength: _own, ...older } = fields ?? {};
  await store.write([{ op: "set", path, fields: { ...older, pod: "pod0" } }]);
  gpu.setStatus("pod2", "terminated");
  await open("9", "302", onVllm);
  const after = (await store.get(path))?.fields;
  assert.equal(after?.pod, "pod3");
  assert.equal(after?.modelContextLength, undefined);
});

test("a vLLM pod whose gateway does not report vLLM's settings and fit fails the run", async () => {
  // Not Codeman's gateway: it answers as one that knows nothing of vLLM.
  const hub: ModelHub = {
    model: async (id) => ({ id, weightsBytes: 1e9 }),
    vision: async () => false,
  };
  const { gpu, gateways, open } = setup({ image: VLLM_IMAGE, hub });
  gateways.state("pod1").version = GATEWAY_VERSION;
  await assert.rejects(
    open("7", "300", onVllm),
    /Pod pod1's gateway did not apply the vLLM settings \(`kv-cache-dtype=fp8`, `max-num-seqs=4`, `tool-call-parser=qwen3_xml`\): its image cannot\./,
  );
  assert.deepEqual(gpu.terminated, ["pod1"]);
});

test("a pod carries its pool and its account's fingerprint, never the key; its document its capacity", async () => {
  const { gpu, store, open } = setup({ image: SHARED_IMAGE });
  await open("7", "300", { parallel: 4, ollama: { OLLAMA_NUM_PARALLEL: "4" } }).catch(
    () => undefined,
  );
  const env = gpu.created[0]?.env ?? {};
  assert.equal(env.CODEMAN_POOL, "o");
  assert.equal(env.CODEMAN_ACCOUNT, accountFingerprint({ key: "account-key" }));
  assert.match(env.CODEMAN_ACCOUNT ?? "", /^[0-9a-f]{16}$/);
  assert.notEqual(
    accountFingerprint({ key: "account-key" }),
    accountFingerprint({ key: "another-key" }),
  );
  const [pod] = await store.query("pools/o/pods");
  assert.deepEqual(
    [pod?.fields.account, pod?.fields.capacity, pod?.fields.organization],
    [accountFingerprint({ key: "account-key" }), 4, "o"],
  );
  assert.equal(podCapacity({ ollama: { OLLAMA_NUM_PARALLEL: "3" } }), 3);
  assert.equal(podCapacity({ vllm: { "max-num-seqs": "2" } }), 2);
  assert.equal(podCapacity({ ollama: {} }), undefined, "no limit, as before batches");
});

test("an account that names its organization and project gets a fingerprint of its own for each", () => {
  // Runpod's names neither: its fingerprint is the one its pods carried before Salad's.
  assert.equal(
    accountFingerprint({ key: "account-key" }),
    createHmac("sha256", "account-key")
      .update("codeman-account-fingerprint")
      .digest("hex")
      .slice(0, 16),
  );
  const salad = { key: "account-key", organization: "acme", project: "codeman" };
  const fingerprints = [
    accountFingerprint({ key: "account-key" }),
    accountFingerprint(salad),
    accountFingerprint({ ...salad, project: "other" }),
    accountFingerprint({ ...salad, organization: "globex" }),
  ];
  assert.equal(new Set(fingerprints).size, 4);
  assert.equal(accountFingerprint(salad), accountFingerprint({ ...salad }));
});

test("the sweep ends the pool's pods and this organization's older ones that no registry holds", async () => {
  const { gpu, store, open } = setup();
  const spec: PodSpec = {
    image: ONE_RUN_IMAGE,
    port: 8080,
    gpuType: "GPU-A",
    diskGb: 1,
    name: "n",
    env: {},
  };
  const create = async (env: Record<string, string>) =>
    (await gpu.pods.create({ ...spec, env })).id;
  const pool = await create({ CODEMAN_POOL: "o", CODEMAN_ORGANIZATION: "o", CODEMAN_NONCE: "a" });
  const older = await create({ CODEMAN_ORGANIZATION: "o", CODEMAN_NONCE: "b" });
  const heldElsewhere = await create({
    CODEMAN_POOL: "o+z",
    CODEMAN_ORGANIZATION: "o",
    CODEMAN_NONCE: "c",
  });
  const leftElsewhere = await create({
    CODEMAN_POOL: "o+z",
    CODEMAN_ORGANIZATION: "o",
    CODEMAN_NONCE: "d",
  });
  const othersInPool = await create({
    CODEMAN_POOL: "o+z",
    CODEMAN_ORGANIZATION: "z",
    CODEMAN_NONCE: "e",
  });
  const anotherPool = await create({
    CODEMAN_POOL: "q",
    CODEMAN_ORGANIZATION: "q",
    CODEMAN_NONCE: "f",
  });
  await store.write([
    { op: "create", path: "pools/o+z/pods/c", fields: { live: true, status: "serving" } },
    { op: "create", path: "pools/o+z/pods/d", fields: { live: false, status: "ended" } },
  ]);
  await open("7", "300");
  assert.deepEqual(gpu.terminated.sort(), [pool, older, leftElsewhere].sort());
  for (const id of [heldElsewhere, othersInPool, anotherPool]) assert.ok(gpu.live.has(id), id);
});

test("a registered pod of another account is neither joined nor swept", async () => {
  const { gpu, registry, open } = setup();
  const claim = await registry.claim(
    {
      settings: keyOf(settings, "o/r#7"),
      model: settings.model,
      gpuType: "GPU-A",
      image: ONE_RUN_IMAGE,
      reuse: "task",
      provider: "fake",
      account: "another-account",
    },
    "o/s#1",
    "200",
    2 * 3_600_000,
  );
  await registry.register(claim.pod.nonce, {
    pod: "elsewhere",
    createdAt: new Date("2026-10-03T11:00:00Z"),
    pricePerSecond: 0.0002,
  });
  const { handle } = await open("7", "300");
  assert.notEqual(handle.nonce, claim.pod.nonce, "a pod of its own account");
  assert.ok(!gpu.terminated.includes("elsewhere"));
  assert.ok((await registry.live()).some((pod) => pod.nonce === claim.pod.nonce));
});

test("a pod's kinds of host and priority reach its creation, and its price is its host's", async () => {
  const { gpu, open } = setup();
  gpu.communityPrices["GPU-A"] = 0.0001;
  const { handle, runtime } = await open("7", "300", {
    hosts: ["community", "secure"],
    priority: "on-demand",
  });
  assert.deepEqual(gpu.created[0]?.hosts, ["community", "secure"]);
  assert.equal(gpu.created[0]?.priority, "on-demand");
  assert.equal(handle.pricePerSecond, 0.0001);
  const infos = runtime.logs.map(({ message }) => message);
  assert.ok(
    infos.some((line) => line.includes("on community hosts, at US$ 0.36 per hour")),
    infos.join("\n"),
  );
  // The defaults leave the spec as it was: the provider's own defaults apply.
  await open("8", "300");
  assert.equal(gpu.created[1]?.hosts, undefined);
  assert.equal(gpu.created[1]?.priority, undefined);
});

test("kinds of host and a priority are part of a pod's settings, only when not the defaults", () => {
  const shared = { ...settings, image: SHARED_IMAGE };
  const before = sha256(["qwen3-coder:30b", "GPU-A", SHARED_IMAGE, "task"].join("\n")).slice(0, 16);
  assert.equal(podSettingsKey({ ...shared, hosts: ["secure"] }, "o/r#7"), before);
  const community = podSettingsKey({ ...shared, hosts: ["community", "secure"] }, "o/r#7");
  assert.notEqual(community, before);
  assert.notEqual(
    podSettingsKey({ ...shared, hosts: ["secure", "community"] }, "o/r#7"),
    community,
  );
  assert.notEqual(podSettingsKey({ ...shared, priority: "low" }, "o/r#7"), before);
});

test("the fit margin is part of a pod's settings, only when not the default", () => {
  const shared = { ...settings, image: SHARED_IMAGE };
  const before = podSettingsKey(shared, "o/r#7");
  assert.equal(podSettingsKey({ ...shared, fitMargin: 10 }, "o/r#7"), before);
  const none = podSettingsKey({ ...shared, fitMargin: 0 }, "o/r#7");
  assert.notEqual(none, before);
  assert.notEqual(podSettingsKey({ ...shared, fitMargin: 20 }, "o/r#7"), none);
});

/** The catalog's Ollama image in tests, which the release policy checks. */
const OLLAMA_IMAGE = TEST_ENGINES.ollama?.image ?? "";
const RUN = { limit: 1, reservationMs: 2 * 3_600_000 };

/** Opens a run for `task`, with its own runtime, whether it opens or fails. */
async function tryOpen(make: (more?: Partial<PodSettings>) => PodInference, task: string) {
  const runtime = new FakeRuntime();
  const opened = await make()
    .open({ task, runId: "300", ...RUN }, runtime)
    .then(
      (value) => ({ value, error: undefined }),
      (error: unknown) => ({ value: undefined, error }),
    );
  return { ...opened, runtime };
}

test("a pod of the catalog's image: its releases pass the policy, logged, and its document records them", async () => {
  const { store, releases, open } = setup({ real: true, image: OLLAMA_IMAGE });
  const { handle, runtime } = await open("7", "300");
  assert.deepEqual(releases.osv.asked, [
    { package: { ecosystem: "Go", name: "github.com/ollama/ollama" }, version: "0.40.10" },
  ]);
  assert.ok(
    runtime.logged("info").includes("The release policy passes ollama 0.40.10 and node 24.22.1."),
  );
  assert.ok(
    runtime
      .logged("info")
      .some((line) => line.startsWith("Release policy: node 24.22.1: no advisory database")),
  );
  const resolution = (await store.get(LAYOUT.pod("o", handle.nonce)))?.fields.resolution;
  assert.deepEqual(resolution, {
    verdict: "pass",
    source: "live",
    image: {
      reference: OLLAMA_IMAGE,
      digest: `sha256:${"c".repeat(64)}`,
      checked: true,
      name: "ollama",
      version: "0.40.10",
      publishedAt: "2026-08-01T00:00:00Z",
      ageDays: 63.5,
      verdict: "pass",
      advisories: [],
      exceptions: [],
      provenance: { commitVerified: true },
    },
    node: {
      url: TEST_NODE.url,
      sha256: TEST_NODE.sha256,
      name: "node",
      version: "24.22.1",
      publishedAt: "2026-08-01T00:00:00Z",
      ageDays: 63.5,
      verdict: "pass",
      advisories: [],
      exceptions: [],
      provenance: { shasumsSigned: true },
    },
    gateway: { url: TEST_GATEWAY.url, sha256: TEST_GATEWAY.sha256, commit: TEST_COMMIT },
    reasons: [
      {
        level: "note",
        text: "node 24.22.1: no advisory database is named for it, so OSV.dev was not asked; its advisories are checked by hand when it is pinned.",
      },
    ],
    checkedAt: new Date("2026-10-03T12:00:00Z"),
  });
  assert.equal(releases.cache.entries.size, 1, "a passing check stands in for an outage");
});

test("a release the policy blocks stops the run before any pod, naming the advisory and how to move on", async () => {
  const osv = new FakeOsv();
  osv.advise("Go", "github.com/ollama/ollama", "0.40.10", {
    id: "GHSA-aaaa-bbbb-cccc",
    fixed: "0.41.0",
    summary: "Ollama leaks the model's files",
  });
  const releases = fakeReleases({ osv });
  const { gpu, registry, make } = setup({ real: true, image: OLLAMA_IMAGE, releases });
  const { error, runtime } = await tryOpen(make, "7");
  assert.ok(error instanceof OpenFailure && !(error instanceof ProfileUnavailable));
  assert.equal(
    error.message,
    "The release policy blocks ollama 0.40.10 and node 24.22.1, so no pod was created, and the run stops rather than fall back to another profile: ollama 0.40.10: it has GHSA-aaaa-bbbb-cccc (high): Ollama leaks the model's files. It is fixed in 0.41.0; pin that release, or add an exception for GHSA-aaaa-bbbb-cccc with its reason. Codeman pins these releases (`ENGINE_RELEASES` and `NODE_RELEASE` in src/inference/images.ts): pin a commit of Codeman whose releases pass, or, for Ollama, choose an image with the `pod-image` input, which the policy does not check.",
  );
  assert.deepEqual(runtime.logged("error"), [
    "Release policy: ollama 0.40.10: it has GHSA-aaaa-bbbb-cccc (high): Ollama leaks the model's files. It is fixed in 0.41.0; pin that release, or add an exception for GHSA-aaaa-bbbb-cccc with its reason.",
  ]);
  assert.deepEqual(gpu.created, []);
  assert.deepEqual(await registry.live(), []);
  assert.equal(releases.cache.entries.size, 0, "a block is never cached");
});

test("an exception accepts its advisory with its reason, and the pod's document records it", async () => {
  const osv = new FakeOsv();
  osv.advise("Go", "github.com/ollama/ollama", "0.40.10", { id: "GHSA-aaaa-bbbb-cccc" });
  const ollama = TEST_ENGINES.ollama as NonNullable<typeof TEST_ENGINES.ollama>;
  const exception = {
    id: "GHSA-aaaa-bbbb-cccc",
    reason: "The pod's Ollama listens on its loopback.",
  };
  const releases = fakeReleases({
    osv,
    engines: { ...TEST_ENGINES, ollama: { ...ollama, exceptions: [exception] } },
  });
  const { store, open } = setup({ real: true, image: OLLAMA_IMAGE, releases });
  const { handle, runtime } = await open("7", "300");
  assert.ok(
    runtime
      .logged("info")
      .includes(
        "Release policy: ollama 0.40.10: GHSA-aaaa-bbbb-cccc (high) is accepted by the exception for GHSA-aaaa-bbbb-cccc: The pod's Ollama listens on its loopback.",
      ),
  );
  const resolution = (await store.get(LAYOUT.pod("o", handle.nonce)))?.fields.resolution as {
    verdict: string;
    image: { exceptions: unknown[]; advisories: { id: string; acceptedBecause?: string }[] };
  };
  assert.equal(resolution.verdict, "pass");
  assert.deepEqual(resolution.image.exceptions, [exception]);
  assert.equal(resolution.image.advisories[0]?.acceptedBecause, exception.reason);
});

test("when OSV.dev does not answer, a check that passed within 24 hours stands, with a warning; an older one does not", async () => {
  const { gpu, store, releases, make, advance } = setup({ real: true, image: OLLAMA_IMAGE });
  assert.ok((await tryOpen(make, "7")).value);
  releases.osv.down = true;
  advance(3_600_000);
  const later = await tryOpen(make, "8");
  assert.ok(later.value, "the cached check stands");
  assert.ok(
    later.runtime
      .logged("info")
      .includes(
        "The release policy passes, with warnings, ollama 0.40.10 and node 24.22.1, from its check at 2026-10-03T12:00:00.000Z.",
      ),
  );
  assert.ok(
    later.runtime
      .logged("warning")
      .includes(
        "Release policy: OSV.dev could not be reached: connect ECONNREFUSED. The same releases passed at 2026-10-03T12:00:00.000Z, within the last 24 hours, so that result stands.",
      ),
  );
  assert.equal(gpu.created.length, 1, "it joined the pod: the document records the first check");
  const first = (await store.query(LAYOUT.pods("o")))[0]?.fields.resolution as { source: string };
  assert.equal(first.source, "live");

  advance(24 * 3_600_000);
  const stale = await tryOpen(make, "9");
  assert.ok(stale.error instanceof OpenFailure);
  assert.equal(
    stale.error.message,
    "The release policy could not check ollama 0.40.10 and node 24.22.1, so no pod was created and the run stops: ollama 0.40.10: its advisories could not be read from OSV.dev. OSV.dev could not be reached: connect ECONNREFUSED. No passing check of the same releases and exceptions from the last 24 hours is cached, so they cannot be checked; try again later.",
  );
});

test("when OSV.dev does not answer and no check is cached, the run stops before any pod", async () => {
  const releases = fakeReleases();
  releases.osv.down = true;
  const { gpu, make } = setup({ real: true, image: OLLAMA_IMAGE, releases });
  const { error } = await tryOpen(make, "7");
  assert.ok(error instanceof OpenFailure);
  assert.match(
    error.message,
    /^The release policy could not check ollama 0\.40\.10 and node 24\.22\.1/,
  );
  assert.match(error.message, /try again later\.$/);
  assert.deepEqual(gpu.created, []);
});

test("a run whose Codeman commit is unknown stops before any pod, and asks OSV.dev nothing", async () => {
  const releases = fakeReleases({
    gateway: () => {
      throw new Error("Codeman's commit is unknown.");
    },
  });
  const { gpu, registry, make } = setup({ real: true, image: OLLAMA_IMAGE, releases });
  const { error } = await tryOpen(make, "7");
  assert.ok(error instanceof OpenFailure);
  assert.equal(error.message, "Codeman's commit is unknown.");
  assert.deepEqual(gpu.created, []);
  assert.deepEqual(await registry.live(), []);
  assert.deepEqual(releases.osv.asked, []);
});

test("an image the `pod-image` input chose gets the bootstrap, and the policy checks only Node.js", async () => {
  const osv = new FakeOsv();
  osv.advise("Go", "github.com/ollama/ollama", "0.40.10", { id: "GHSA-aaaa-bbbb-cccc" });
  const { gpu, store, open } = setup({
    real: true,
    image: SHARED_IMAGE,
    releases: fakeReleases({ osv }),
  });
  const { handle, runtime } = await open("7", "300");
  assert.deepEqual(osv.asked, [], "Node.js names no advisory database");
  assert.ok(
    runtime
      .logged("info")
      .includes(
        `The pod image ${SHARED_IMAGE} is not the one Codeman pins for ollama, as when the \`pod-image\` input chooses it: the release policy checks Node.js only.`,
      ),
  );
  assert.equal(gpu.created[0]?.image, SHARED_IMAGE);
  assert.deepEqual(gpu.created[0]?.command, podBootstrap(TEST_BOOTSTRAP).command);
  const resolution = (await store.get(LAYOUT.pod("o", handle.nonce)))?.fields.resolution as {
    image: Record<string, unknown>;
  };
  assert.deepEqual(resolution.image, { reference: SHARED_IMAGE, checked: false });
});

test("pods whose gateways differ never share: the gateway's SHA-256 is part of the settings", async () => {
  let gateway = TEST_GATEWAY;
  const releases = fakeReleases({ gateway: () => gateway });
  const { gpu, open } = setup({ real: true, image: SHARED_IMAGE, releases });
  const a = await open("7", "300");
  gateway = { ...TEST_GATEWAY, sha256: "e".repeat(64) };
  const b = await open("8", "300");
  assert.notEqual(a.handle.podId, b.handle.podId);
  assert.equal(gpu.created[1]?.env.CODEMAN_BOOTSTRAP_GATEWAY_SHA256, "e".repeat(64));
  const shared = { ...settings, image: SHARED_IMAGE };
  const key = podSettingsKey({ ...shared, bootstrap: TEST_BOOTSTRAP }, "o/r#7");
  assert.equal(gpu.created[0]?.env.CODEMAN_POD_SETTINGS, key);
  assert.notEqual(key, podSettingsKey(shared, "o/r#7"), "nor with pods from before the bootstrap");
  // Another Node.js changes it; the same gateway at another commit does not.
  const node = { ...TEST_BOOTSTRAP.node, sha256: "f".repeat(64) };
  assert.notEqual(
    podSettingsKey({ ...shared, bootstrap: { ...TEST_BOOTSTRAP, node } }, "o/r#7"),
    key,
  );
  const moved = {
    ...TEST_BOOTSTRAP.gateway,
    url: TEST_GATEWAY.url.replace(TEST_COMMIT, "f".repeat(40)),
  };
  assert.equal(
    podSettingsKey({ ...shared, bootstrap: { ...TEST_BOOTSTRAP, gateway: moved } }, "o/r#7"),
    key,
  );
});

/** The registry's documents of the pool's pods: why each ended. */
async function endReasons(store: MemoryStore): Promise<unknown[]> {
  return (await store.query(LAYOUT.pods("o"), {})).map((document) => document.fields.reason);
}

const QWEN_VLLM: Partial<PodSettings> = {
  engine: vllm,
  model: "Qwen/Qwen2.5-0.5B-Instruct",
  vllm: { "tool-call-parser": "hermes", "max-model-len": "32768", "max-num-seqs": "256" },
};
const qwenHub = (config: ModelHub["config"]): ModelHub => ({
  model: async (id) => ({ id, weightsBytes: QWEN25_05B_SAFETENSORS }),
  vision: async () => false,
  ...(config ? { config } : {}),
});

test("Codeman's estimate refuses a vLLM pod that cannot fit, before creating it", async () => {
  const { gpu, store, registry, open } = setup({
    real: true,
    image: VLLM_IMAGE,
    hub: qwenHub(async () => QWEN25_05B_CONFIG),
  });
  gpu.memories["GPU-A"] = 16;
  await assert.rejects(open("7", "300", QWEN_VLLM), (error: unknown) => {
    const cause = error instanceof OpenFailure ? error.cause : error;
    assert.ok(cause instanceof FitRefused, String(error));
    assert.ok(!(error instanceof ProfileUnavailable), "a mistake in the settings: no fallback");
    assert.equal(
      cause.message,
      "`Qwen/Qwen2.5-0.5B-Instruct` does not fit the GPU with 256 parallel requests and a context of 32768 tokens, by Codeman's estimate, so no pod was created: its K/V cache needs 96.00 GiB, and the GPU's 16 GB at vLLM's memory utilization, less 0.92 GiB of weights, leave at most 13.80 GiB. Lower `max-model-len` or `max-num-seqs` in the `vllm` settings, set `kv-cache-dtype: fp8` or `language-model-only: true`, or use a GPU with more memory.",
    );
    return true;
  });
  assert.deepEqual(gpu.created, []);
  assert.deepEqual(await registry.live(), [], "the creation lease ended");
  const reasons = await endReasons(store);
  assert.equal(reasons.length, 1);
  assert.match(
    String(reasons[0]),
    /^its start failed: `Qwen\/Qwen2\.5-0\.5B-Instruct` does not fit/,
  );
});

test("a vLLM pod that the estimate allows, or cannot count, is created as before", async () => {
  const fits = setup({
    real: true,
    image: VLLM_IMAGE,
    hub: qwenHub(async () => QWEN25_05B_CONFIG),
  });
  const { runtime } = await fits.open("7", "300", {
    ...QWEN_VLLM,
    vllm: { "tool-call-parser": "hermes", "max-num-seqs": "1" },
  });
  assert.equal(fits.gpu.created.length, 1);
  assert.ok(
    runtime
      .logged("info")
      .includes(
        "By Codeman's estimate, Qwen/Qwen2.5-0.5B-Instruct's K/V cache needs 0.38 GiB for 1 parallel request(s) of 32768 tokens, of the 43.24 GiB at most that the GPU leaves it; the pod's gateway fits it.",
      ),
  );
  for (const [config, why] of [
    [undefined, "no configuration of the model"],
    [
      async () => {
        throw new Error("Hugging Face answered 404.");
      },
      "its config.json: Hugging Face answered 404.",
    ],
    [
      async () => ({ ...QWEN25_05B_CONFIG, kv_lora_rank: 512 }),
      "its architecture is not one the estimate counts",
    ],
  ] as const) {
    const unknown = setup({ real: true, image: VLLM_IMAGE, hub: qwenHub(config) });
    const opened = await unknown.open("7", "300", QWEN_VLLM);
    assert.equal(unknown.gpu.created.length, 1, why);
    assert.ok(
      opened.runtime
        .logged("info")
        .includes(
          `Codeman cannot estimate how Qwen/Qwen2.5-0.5B-Instruct fits the GPU (${why}); the pod's gateway fits it.`,
        ),
      why,
    );
  }
});

/** Ollama's registry, in memory: `qwen2.5:0.5b`'s facts, and the names asked. */
function qwenRegistry(): OllamaModels & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    model: async (name) => {
      asked.push(name);
      return name === "qwen2.5:0.5b"
        ? { weightsBytes: QWEN25_05B_WEIGHTS, info: QWEN25_05B_INFO }
        : { unknown: "Ollama's registry answered 404." };
    },
  };
}

test("Codeman's estimate refuses an Ollama pod that cannot fit, before creating it", async () => {
  const ollamaModels = qwenRegistry();
  const { gpu, store, open } = setup({ real: true, image: SHARED_IMAGE, ollamaModels });
  gpu.memories["GPU-A"] = 1;
  await assert.rejects(
    open("7", "300", { model: "qwen2.5:0.5b", parallel: 2 }),
    (error: unknown) => {
      const cause = error instanceof OpenFailure ? error.cause : error;
      assert.ok(cause instanceof FitRefused, String(error));
      assert.match(
        cause.message,
        /^`qwen2\.5:0\.5b` does not fit the GPU with 2 parallel requests and a context of 32768 tokens, the least Codeman gives an agent, by Codeman's estimate, so no pod was created: .* Give the profile fewer tasks \(`tasks` or `max-tasks`\) or set a smaller `num-parallel`/,
      );
      return true;
    },
  );
  assert.deepEqual(gpu.created, []);
  assert.deepEqual(ollamaModels.asked, ["qwen2.5:0.5b"]);
  assert.match(String((await endReasons(store))[0]), /^its start failed: `qwen2\.5:0\.5b`/);
});

test("an Ollama pod that the estimate allows, or cannot read, is created as before", async () => {
  const ollamaModels = qwenRegistry();
  const fits = setup({ real: true, image: SHARED_IMAGE, ollamaModels });
  const { runtime } = await fits.open("7", "300", { model: "qwen2.5:0.5b", parallel: 2 });
  assert.equal(fits.gpu.created.length, 1);
  assert.ok(
    runtime
      .logged("info")
      .some((line) =>
        line.startsWith(
          "By Codeman's estimate, qwen2.5:0.5b's K/V cache needs 0.75 GiB for 2 parallel request(s) of 32768 tokens",
        ),
      ),
  );
  const unknown = setup({ real: true, image: SHARED_IMAGE, ollamaModels });
  const opened = await unknown.open("7", "300");
  assert.equal(unknown.gpu.created.length, 1);
  assert.ok(
    opened.runtime
      .logged("info")
      .includes(
        "Codeman cannot estimate how qwen3-coder:30b fits the GPU (Ollama's registry answered 404.); the pod's gateway fits it.",
      ),
  );
  // An image pinned before the fit to the GPU gets no estimate: its gateway does not fit.
  const before = setup({ real: true, image: ONE_RUN_IMAGE, ollamaModels: qwenRegistry() });
  await before.open("7", "300", { model: "qwen2.5:0.5b" });
  assert.equal(before.gpu.created.length, 1);
});

test("a release that would end the pod hands it over to the ready tasks a batch on its key takes", async () => {
  const { gpu, gateways, registry, open, handOver, advance } = setup({
    real: true,
    image: SHARED_IMAGE,
  });
  const a = await open("7", "300");
  advance(10 * 60_000);
  await a.provider.close(a.opened.handle, new FakeRuntime());
  advance(60_000);
  let asked: RegisteredPod | undefined;
  const runtime = new FakeRuntime();
  const released = await handOver(a.opened.handle, runtime, async (pod) => {
    asked = pod;
    return { tasks: ["o/s#8"], profile: "solo" };
  });
  assert.deepEqual(released, { pods: [], handedOver: { tasks: ["o/s#8"], profile: "solo" } });
  assert.equal(asked?.pod, "pod1");
  assert.match(
    runtime.logged("info").join("\n"),
    /Handed pod pod1 to o\/s#8 of profile `solo`: their batch takes it now\. The pool keeps it for 15 minutes at most, a time no task counts\./,
  );
  assert.ok(gpu.live.has("pod1"));
  const [pod] = await registry.live();
  assert.deepEqual(
    pod?.leases.map((lease) => [lease.holder, lease.kind, lease.until.toISOString()]),
    [[POOL_HOLDER, "keep", "2026-10-03T12:26:00.000Z"]],
  );
  // The gateway gives the kept time to no task: the task was released on it first.
  assert.ok(
    gateways.calls.some((call) => call.endsWith(" /admin/release")),
    "released on the gateway",
  );
  // The taker joins the pod, and drops the pool's lease.
  const b = await open("8", "301", {}, { owner: "o", name: "s" });
  assert.equal(b.handle.podId, "pod1");
  assert.deepEqual(
    (await registry.live())[0]?.leases.map((lease) => lease.holder),
    ["o/s#8"],
  );
});

test("a release hands no pod over when none takes it, nor when another task still holds it", async () => {
  const { gpu, open, handOver, advance } = setup({ real: true, image: SHARED_IMAGE });
  const a = await open("7", "300");
  const b = await open("8", "300");
  advance(10 * 60_000);
  await a.provider.close(a.opened.handle, new FakeRuntime());
  await b.provider.close(b.opened.handle, new FakeRuntime());
  let asked = 0;
  const takers = async () => {
    asked++;
    return undefined;
  };
  // Task 8 still keeps it: no taker is looked for.
  assert.deepEqual(await handOver(a.opened.handle, new FakeRuntime(), takers), { pods: [] });
  assert.equal(asked, 0);
  // The last release looks, finds none, and terminates it.
  const runtime = new FakeRuntime();
  const released = await handOver(b.opened.handle, runtime, takers);
  assert.equal(asked, 1);
  assert.equal(
    released.pods[0]?.reason,
    "the task does not go on to another run now, no other task uses or keeps it, and no ready task takes it",
  );
  assert.deepEqual(gpu.terminated, ["pod1"]);
});

test("a release whose takers cannot be read ends the pod as before, with a warning", async () => {
  const { gpu, open, handOver, advance } = setup();
  const a = await open("7", "300");
  advance(10 * 60_000);
  await a.provider.close(a.opened.handle, new FakeRuntime());
  const runtime = new FakeRuntime();
  const released = await handOver(a.opened.handle, runtime, async () => {
    throw new Error("the board is down");
  });
  assert.equal(released.pods.length, 1);
  assert.deepEqual(gpu.terminated, ["pod1"]);
  assert.match(
    runtime.logged("warning").join("\n"),
    /Could not read whether a ready task takes pod pod1 \(the board is down\): it is released as before\./,
  );
});

test("a group's generators are part of its pod's settings, in any order; a pod without keeps its hash", () => {
  const shared = { ...settings, image: SHARED_IMAGE };
  const alone = podSettingsKey(shared, "o/r#7");
  const image = { kind: "image" as const, model: "black-forest-labs/FLUX.2-klein-4B" };
  const speech = { kind: "speech" as const, model: "Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice" };
  const group = podSettingsKey({ ...shared, generators: [speech, image] }, "o/r#7");
  assert.equal(podSettingsKey({ ...shared, generators: [] }, "o/r#7"), alone);
  assert.notEqual(group, alone);
  assert.equal(podSettingsKey({ ...shared, generators: [image, speech] }, "o/r#7"), group);
  assert.notEqual(podSettingsKey({ ...shared, generators: [image] }, "o/r#7"), group);
  // vLLM's restarts, which only the live checks ask for, make another pod; its sleep, the
  // default, keeps the hash.
  assert.notEqual(
    podSettingsKey({ ...shared, generators: [image, speech], vllmSwap: "restart" }, "o/r#7"),
    group,
  );
  // So are their locks, through the manifest's digest.
  const locked = (sha256: string) =>
    podSettingsKey(
      {
        ...shared,
        generators: [image],
        bootstrap: { ...TEST_BOOTSTRAP, generators: { url: "https://x/manifest.json", sha256 } },
      },
      "o/r#7",
    );
  assert.notEqual(locked("1".repeat(64)), locked("2".repeat(64)));
  // Coexisting services name the memory kept for the generators; swapping ones keep their hash,
  // as does their key in the cache of fits.
  const both = { ...shared, generators: [image, speech] };
  assert.equal(podSettingsKey(both, "o/r#7", undefined), group);
  assert.notEqual(podSettingsKey(both, "o/r#7", 2 ** 30), group);
  assert.notEqual(podSettingsKey(both, "o/r#7", 2 ** 30), podSettingsKey(both, "o/r#7", 2 ** 31));
  assert.equal(fitKey(both, undefined), fitKey(both));
  assert.notEqual(fitKey(both, 2 ** 30), fitKey(both));
});

test("a group's pod records its manifest; its services swap, and it takes one task, until their peaks are known", async () => {
  const image = { kind: "image" as const, model: "black-forest-labs/FLUX.2-klein-4B" };
  const more = { parallel: 4, ollama: { OLLAMA_NUM_PARALLEL: "4" }, generators: [image] };
  const swapping = setup({ real: true, image: SHARED_IMAGE, generatorPeaks: {} });
  const { runtime, handle } = await swapping.open("7", "300", more);
  const [pod] = await swapping.store.query("pools/o/pods");
  assert.deepEqual(
    [pod?.fields.capacity, pod?.fields.manifest],
    [1, { generators: [image], swaps: true }],
  );
  assert.ok(
    runtime
      .logged("info")
      .includes(
        "The pod's generators swap with its model, since the peak memory of `black-forest-labs/FLUX.2-klein-4B` is not measured yet: it serves one task at a time.",
      ),
  );
  // Its gateway is told where the manifest is, and which models it serves; the pod records it.
  const variable = JSON.parse(swapping.gpu.created[0]?.env.CODEMAN_GENERATORS ?? "{}");
  assert.deepEqual(variable.models, [image.model]);
  assert.equal(swapping.gpu.created[0]?.env.CODEMAN_GENERATORS_SWAP, "1");
  assert.equal(swapping.gpu.created[0]?.env.CODEMAN_GENERATORS_PEAK_BYTES, undefined);
  // Its disk holds the model's files and its family's wheels, beside the primary's.
  assert.ok((swapping.gpu.created[0]?.diskGb ?? 0) > 80);
  assert.match(
    variable.manifest.url,
    /^https:\/\/raw\.githubusercontent\.com\/.+\/generators\/manifest\.json$/,
  );
  assert.deepEqual((pod?.fields.resolution as { generators?: unknown } | undefined)?.generators, {
    manifest: variable.manifest,
    models: [image.model],
    families: ["diffusers"],
    releases: 4,
  });
  // Another task of the same group does not join it: its one seat is taken.
  const other = await swapping.open("8", "300", more);
  assert.deepEqual([handle.podId, other.handle.podId], ["pod1", "pod2"]);
  // A run whose tools may use its generators asks its gateway to prepare their kinds; one without
  // asks for none, and a pod without generators is never asked.
  for (const [generators, generatorKinds, expected] of [
    [[image], ["image"], ["image"]],
    [[image], undefined, undefined],
    [undefined, ["image"], undefined],
  ] as const) {
    const fake = setup({ generatorPeaks: {} });
    await fake.make({ ...(generators ? { generators: [...generators] } : {}) }).open(
      {
        task: "7",
        runId: "300",
        limit: 1,
        reservationMs: 3_600_000,
        ...(generatorKinds ? { generatorKinds: [...generatorKinds] } : {}),
      },
      new FakeRuntime(),
    );
    assert.deepEqual(fake.gateways.state("pod1").run?.generatorKinds, expected);
  }

  // With the peaks measured, and room for both on the GPU, the services coexist.
  const roomy = setup({
    real: true,
    image: SHARED_IMAGE,
    generatorPeaks: { [image.model]: 2 ** 30 },
    ollamaModels: {
      model: async () => ({ weightsBytes: QWEN25_05B_WEIGHTS, info: QWEN25_05B_INFO }),
    },
  });
  roomy.gpu.memories["GPU-A"] = 80;
  await roomy.open("7", "300", more);
  await roomy.open("8", "300", more);
  assert.equal(roomy.gpu.created.length, 1, "both tasks share it");
  const [shared] = await roomy.store.query("pools/o/pods");
  assert.deepEqual(
    [shared?.fields.capacity, shared?.fields.manifest],
    [4, { generators: [image], swaps: false }],
  );
  // Its gateway keeps the generators' need free of its engine (step 26), which its hash names: it
  // never mixes with a pod of the same settings that swaps.
  const env = roomy.gpu.created[0]?.env ?? {};
  assert.deepEqual(
    [env.CODEMAN_GENERATORS_SWAP, env.CODEMAN_GENERATORS_PEAK_BYTES],
    ["0", String(2 ** 30)],
  );
  assert.notEqual(shared?.fields.settings, pod?.fields.settings);

  // A peak above the GPU's memory refuses no pod: its services swap (decision 35).
  const small = setup({
    real: true,
    image: SHARED_IMAGE,
    generatorPeaks: { [image.model]: 30 * 2 ** 30 },
    ollamaModels: {
      model: async () => ({ weightsBytes: QWEN25_05B_WEIGHTS, info: QWEN25_05B_INFO }),
    },
  });
  small.gpu.memories["GPU-A"] = 24;
  await small.open("7", "300", more);
  assert.equal(small.gpu.created.length, 1);
  assert.equal(small.gpu.created[0]?.env.CODEMAN_GENERATORS_SWAP, "1");
  assert.equal(small.gpu.created[0]?.env.CODEMAN_GENERATORS_PEAK_BYTES, undefined);
});

test("a group's pod asks for CUDA 13.0 whatever its engine, and stops before any pod without a host that offers it", async () => {
  const image = { kind: "image" as const, model: "black-forest-labs/FLUX.2-klein-4B" };
  const group = { generators: [image] };
  // Ollama's image needs no CUDA version, but the generators' torch does (decision 20).
  const ollamaGroup = setup({ real: true, image: SHARED_IMAGE });
  await ollamaGroup.open("7", "300", group);
  assert.equal(ollamaGroup.gpu.created[0]?.minCudaVersion, "13.0");
  const old = setup({ real: true, image: SHARED_IMAGE });
  old.gpu.cuda["GPU-A"] = [{ version: "12.8", available: true }];
  await assert.rejects(old.open("7", "300", group), (error: unknown) => {
    assert.ok(!(error instanceof ProfileUnavailable));
    assert.equal(
      (error as Error).message,
      "Fake offers no host with GPU-A and CUDA 13.0 or newer, which the generators' torch needs, so no pod was created: use another GPU type.",
    );
    return true;
  });
  old.gpu.cuda["GPU-A"] = [{ version: "13.0", available: false }];
  await assert.rejects(old.open("8", "300", group), (error: unknown) => {
    assert.ok(error instanceof ProfileUnavailable);
    assert.match(
      String(error),
      /has room now \(Fake offers 13\.0\), which the generators' torch needs/,
    );
    return true;
  });
  assert.deepEqual(old.gpu.created, []);

  // A vLLM group's pod: both need it; its gateway gets the weights' bytes, and sleeps by default.
  const vllmGroup = vllmSetup();
  await vllmGroup.open("7", "300", { ...onVllm, ...group });
  const spec = vllmGroup.gpu.created[0];
  assert.equal(spec?.minCudaVersion, "13.0");
  assert.equal(spec?.env.CODEMAN_VLLM_WEIGHTS_BYTES, String(23.4e9));
  assert.equal(spec?.env.CODEMAN_VLLM_SWAP, undefined);
  const restarting = vllmSetup();
  await restarting.open("7", "300", { ...onVllm, ...group, vllmSwap: "restart" });
  assert.equal(restarting.gpu.created[0]?.env.CODEMAN_VLLM_SWAP, "restart");
  const none = vllmSetup();
  none.gpu.cuda["GPU-A"] = [{ version: "12.8", available: true }];
  await assert.rejects(
    none.open("7", "300", { ...onVllm, ...group }),
    /CUDA 13\.0 or newer, which vLLM's image and the generators' torch need, so no pod was created: use another GPU type\.$/,
  );
  // A vLLM pod without generators gets no weights' bytes: it never swaps.
  const alone = vllmSetup();
  await alone.open("7", "300", onVllm);
  assert.equal(alone.gpu.created[0]?.env.CODEMAN_VLLM_WEIGHTS_BYTES, undefined);
});

test("a group's pod asks for the host memory its largest generator needs, and vLLM's weights while it sleeps", async () => {
  const image = { kind: "image" as const, model: "black-forest-labs/FLUX.2-klein-4B" };
  const video = { kind: "video" as const, model: "Wan-AI/Wan2.2-TI2V-5B-Diffusers" };
  // The manifest's sizes of FLUX.2 klein's and Wan2.2's files.
  const files = () =>
    fakeGeneratorFiles({
      models: { [video.model]: { kind: "video", family: "diffusers" } },
      sizes: { [image.model]: 15_980_131_745, [video.model]: 34_201_418_400 },
    });
  const releases = () => fakeReleases({ generators: files });
  // FLUX.2 klein's 15.98 GB of files and the margin of 2 GiB: 18.13 GB, rounded up.
  const ollamaGroup = setup({ real: true, image: SHARED_IMAGE, releases: releases() });
  const { runtime } = await ollamaGroup.open("7", "300", { generators: [image] });
  assert.equal(ollamaGroup.gpu.created[0]?.hostMemoryGb, 19);
  assert.ok(
    runtime
      .logged("info")
      .includes(
        "The pod asks for a host with 19 GB of memory: its largest generator's files (16.0 GB), a margin of 2 GiB.",
      ),
  );
  // The largest of the group's: Wan2.2's 34.2 GB.
  const both = setup({ real: true, image: SHARED_IMAGE, releases: releases() });
  await both.open("7", "300", { generators: [image, video] });
  assert.equal(both.gpu.created[0]?.hostMemoryGb, 37);
  // Its gateway gets the ask, to tell whose fault a generator the host's memory killed is.
  assert.equal(both.gpu.created[0]?.env.CODEMAN_HOST_MEMORY_GB, "37");
  // vLLM sleeps beside the generators, its 4.5 GiB of processes and 23.4 GB of weights in the
  // host's memory.
  const sleeping = vllmSetup(undefined, undefined, { releases: releases() });
  await sleeping.open("7", "300", { ...onVllm, generators: [image] });
  assert.equal(sleeping.gpu.created[0]?.hostMemoryGb, 47);
  // Its image cache too, for a model with a vision tower that vLLM serves, or that may have one.
  for (const [vision, vllm, gb] of [
    [true, {}, 51],
    [new Error("Hugging Face is down"), {}, 51],
    [true, { "language-model-only": "true" }, 47],
  ] as const) {
    const pods = vllmSetup(undefined, { [QWEN]: vision }, { releases: releases() });
    const settings = { ...onVllm, vllm: { ...onVllm.vllm, ...vllm } };
    await pods.open("7", "300", { ...settings, generators: [image] });
    assert.equal(pods.gpu.created[0]?.hostMemoryGb, gb, String(vision));
  }
  const restarting = vllmSetup(undefined, undefined, { releases: releases() });
  await restarting.open("7", "300", { ...onVllm, generators: [image], vllmSwap: "restart" });
  assert.equal(restarting.gpu.created[0]?.hostMemoryGb, 19);
  // A pod without generators asks for none, and keeps its hash.
  const alone = vllmSetup();
  await alone.open("7", "300", onVllm);
  assert.equal(alone.gpu.created[0]?.hostMemoryGb, undefined);
  assert.equal(alone.gpu.created[0]?.env.CODEMAN_HOST_MEMORY_GB, undefined);

  // A GPU type whose hosts with that memory have no room creates no pod: the next profile serves.
  const small = setup({ real: true, image: SHARED_IMAGE, releases: releases() });
  small.gpu.hostMemories["GPU-A"] = 32;
  await assert.rejects(small.open("7", "300", { generators: [image, video] }), (error: unknown) => {
    assert.ok(error instanceof ProfileUnavailable);
    assert.match(
      String(error),
      /No host with GPU-A, CUDA 13\.0 or newer and 37 GB of memory has room now on Fake, which the pod's generators need, so no pod was created/,
    );
    return true;
  });
  assert.deepEqual(small.gpu.created, []);
});

test("side by side: a group's pod keeps one job's need free on the GPU, and asks memory for a model of each family", async () => {
  const image = { kind: "image" as const, model: "black-forest-labs/FLUX.2-klein-4B" };
  const video = { kind: "video" as const, model: "Wan-AI/Wan2.2-TI2V-5B-Diffusers" };
  const mesh = { kind: "3d" as const, model: "stabilityai/TripoSR" };
  const gib = 2 ** 30;
  const files = () =>
    fakeGeneratorFiles({
      models: {
        [video.model]: { kind: "video", family: "diffusers" },
      },
      sizes: {
        [image.model]: 15_980_131_745,
        [video.model]: 34_201_418_400,
        [mesh.model]: 1_677_247_729,
        "ZhengPeng7/BiRefNet": 444_566_195,
      },
    });
  const pods = setup({
    real: true,
    image: SHARED_IMAGE,
    releases: fakeReleases({ generators: files }),
    generatorPeaks: {
      [image.model]: 14 * gib,
      [video.model]: 20 * gib,
      [mesh.model]: 6 * gib,
    },
    generatorIdle: { [image.model]: gib, [video.model]: gib, [mesh.model]: 3 * gib },
    ollamaModels: {
      model: async () => ({ weightsBytes: QWEN25_05B_WEIGHTS, info: QWEN25_05B_INFO }),
    },
  });
  pods.gpu.memories["GPU-A"] = 96;
  const group = { generators: [image, video, mesh] };
  await pods.open("7", "300", group);
  const created = pods.gpu.created[0];
  assert.equal(created?.env.CODEMAN_GENERATORS_SWAP, "0");
  // The video's peak, beside what the mesh's family holds: the image's and it share a process.
  assert.equal(created?.env.CODEMAN_GENERATORS_PEAK_BYTES, String(23 * gib));
  // The video's 34.20 GB, TripoSR's 1.68 with BiRefNet's 0.44, Ollama's 9 GiB, and 2 GiB: 48.13 GB.
  assert.equal(created?.hostMemoryGb, 49);
  assert.equal(created?.env.CODEMAN_HOST_MEMORY_GB, "49");

  // The same group swapping asks for its largest generator only.
  const swapping = setup({
    real: true,
    image: SHARED_IMAGE,
    releases: fakeReleases({ generators: files }),
    generatorPeaks: {},
  });
  await swapping.open("7", "300", group);
  assert.equal(swapping.gpu.created[0]?.env.CODEMAN_GENERATORS_SWAP, "1");
  assert.equal(swapping.gpu.created[0]?.hostMemoryGb, 37);
});

test("a tool's pod of generators only starts no engine, takes its profile's tasks, and has a hash of its own", async () => {
  const image = { kind: "image" as const, model: "black-forest-labs/FLUX.2-klein-4B" };
  const mesh = { kind: "3d" as const, model: "stabilityai/TripoSR" };
  const more = {
    model: image.model,
    parallel: 3,
    generators: [image],
    generatorsOnly: true as const,
  };
  const shared = { ...settings, image: SHARED_IMAGE };
  assert.notEqual(
    podSettingsKey({ ...shared, ...more }, "o/r#7"),
    podSettingsKey({ ...shared, ...more, generatorsOnly: undefined }, "o/r#7"),
    "never a group's pod with a language model",
  );
  const pods = setup({ real: true, image: SHARED_IMAGE });
  const { runtime, opened } = await pods.open("7", "300", more);
  const env = pods.gpu.created[0]?.env ?? {};
  assert.equal(env.CODEMAN_ENGINE, "none", "the gateway starts no engine");
  assert.equal(env.CODEMAN_MODEL, image.model);
  for (const name of ["CODEMAN_OLLAMA", "CODEMAN_VLLM", "CODEMAN_FIT", "CODEMAN_GPU_MEMORY_GB"]) {
    assert.equal(env[name], undefined, name);
  }
  assert.equal(env.CODEMAN_GENERATORS_SWAP, "0");
  assert.deepEqual(JSON.parse(env.CODEMAN_GENERATORS ?? "{}").models, [image.model]);
  const [pod] = await pods.store.query("pools/o/pods");
  assert.deepEqual(
    [pod?.fields.capacity, pod?.fields.manifest],
    [3, { generators: [image], swaps: false }],
  );
  assert.ok(
    runtime
      .logged("info")
      .includes("The pod serves generators only, together, since it serves one generator."),
  );
  assert.ok(
    runtime.logged("info").some((line) => line.includes(`its generators (image=${image.model})`)),
  );
  assert.match(opened.baseUrl ?? "", /\/v1$/);
  // Its profile's tasks share it, as an agent's pod.
  await pods.open("8", "300", more);
  assert.equal(pods.gpu.created.length, 1);

  // Two generators whose peaks are not measured take turns, and keep the profile's tasks.
  const turns = setup({ real: true, image: SHARED_IMAGE, generatorPeaks: {} });
  const both = await turns.open("7", "300", { ...more, generators: [image, mesh] });
  assert.equal(turns.gpu.created[0]?.env.CODEMAN_GENERATORS_SWAP, "1");
  const [taking] = await turns.store.query("pools/o/pods");
  assert.equal(taking?.fields.capacity, 3);
  assert.ok(
    both.runtime
      .logged("info")
      .some((line) => line.startsWith("The pod serves generators only, which take turns")),
  );
});

test("generators alone: one keeps its server, several take turns unless they fit together", () => {
  const image = { kind: "image" as const, model: "a/image" };
  const mesh = { kind: "3d" as const, model: "a/mesh" };
  const families = { [image.model]: "diffusers", [mesh.model]: "triposr" };
  const gib = 2 ** 30;
  const swaps = (facts: Parameters<typeof generatorsAlone>[0]) => generatorsAlone(facts).swaps;
  assert.deepEqual(generatorsAlone({ generators: [image], peaks: {}, idle: {}, families }), {
    swaps: false,
    why: "it serves one generator",
  });
  assert.equal(swaps({ generators: [image, mesh], peaks: {}, idle: {}, families }), true);
  const peaks = { [image.model]: 10 * gib, [mesh.model]: 6 * gib };
  assert.equal(
    swaps({ generators: [image, mesh], peaks, idle: {}, families, gpuMemory: 24 * gib }),
    false,
  );
  assert.equal(
    swaps({ generators: [image, mesh], peaks, idle: {}, families, gpuMemory: 12 * gib }),
    true,
  );
  assert.equal(
    swaps({ generators: [image], peaks, idle: {}, families, gpuMemory: 8 * gib }),
    false,
  );
});

test("a group's pod gets disk for its generators' files and each family's wheels", () => {
  assert.equal(generatorsDiskGb(undefined), 0);
  // FLUX.2 klein's 16.0 GB of files, and the diffusers family's wheels.
  assert.equal(generatorsDiskGb({ modelBytes: 15_980_131_745, families: ["diffusers"] }), 32);
  assert.equal(generatorsDiskGb({ modelBytes: 1, families: ["diffusers", "triposr"] }), 33);
});

test("open-key's line tells how long the pod waited since its keep lease began", () => {
  const now = new Date("2026-10-03T12:20:00Z");
  const from = new Date("2026-10-03T12:12:30Z");
  const until = new Date("2026-10-03T12:27:30Z");
  assert.equal(
    waitedLine("pod1", { holder: "o/r#7", run: "300", kind: "keep", until, from }, now),
    "Pod pod1 waited 7.5 minutes for this run since the task's run that kept it closed.",
  );
  assert.equal(
    waitedLine("pod1", { holder: POOL_HOLDER, run: "300", kind: "keep", until, from }, now),
    "Pod pod1 waited 7.5 minutes for this run since release-pod handed it over to the pool's ready tasks.",
  );
  assert.equal(
    waitedLine("pod1", { holder: "o/r#7", run: "300", kind: "keep", until }, now),
    undefined,
    "a lease from before its start was recorded",
  );
  assert.equal(waitedLine("pod1", undefined, now), undefined, "a pod no lease kept for the task");
});
