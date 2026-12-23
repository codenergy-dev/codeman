import assert from "node:assert/strict";
import { after, test } from "node:test";
import { gatewayArtifact } from "../action.ts";
import { exchange } from "../board.ts";
import { claimFields, claimPath } from "../claims.ts";
import { decrypt } from "../crypto.ts";
import { ollama } from "../inference/ollama.ts";
import { ConcurrencyReached, OpenFailure, ProfileUnavailable } from "../inference/provider.ts";
import { MemoryReleaseCheckCache } from "../inference/release-policy.ts";
import { PodInference } from "../inference/selfhosted.ts";
import { MemoryStore } from "../store/memory.ts";
import { FakeGateways, FakeGpu } from "../testing/fake-gpu.ts";
import { FakeAccounts, FakeInference } from "../testing/fake-inference.ts";
import { FakePlatform, fakeServices } from "../testing/fake-platform.ts";
import { FakeOsv, fakeReleases, TEST_ENGINES } from "../testing/fake-releases.ts";
import { FakeRuntime } from "../testing/fake-runtime.ts";
import { seedRuns } from "../testing/ledger-runs.ts";
import { parseToolRuns, toolPodAccess } from "../tools/runs.ts";
import { closeKey, openKey, release } from "./keys.ts";
import { teamCloseKey, teamOpenKey } from "./team.ts";

const secret = "s".repeat(32);
const HOUR = 3_600_000;

function openInputs(extra: Record<string, string> = {}): Record<string, string> {
  return {
    "encryption-secret": secret,
    task: "7",
    "task-budget": "2",
    "monthly-budget": "20",
    "ledger-run": "300-1-7",
    // A reservation of two hours.
    "agent-job-minutes": "60",
    ...extra,
  };
}

async function open(
  store: MemoryStore,
  options: {
    inference?: FakeInference;
    accounts?: FakeAccounts;
    inputs?: Record<string, string>;
    repository?: { owner: string; name: string };
    /** The provider of the tools' pods. */
    tools?: FakeInference;
  } = {},
) {
  const inference = options.inference ?? new FakeInference();
  const runtime = new FakeRuntime({
    inputs: options.inputs ?? openInputs(),
    runId: "300",
    repository: options.repository,
  });
  const services = fakeServices(
    new FakePlatform(),
    runtime,
    undefined,
    inference,
    options.accounts,
    store,
    undefined,
    undefined,
    options.tools,
  );
  await openKey(services);
  return { runtime, inference };
}

/** The `inference` input of a run on a Runpod pod. */
const POD_CHOICE = JSON.stringify({
  provider: "runpod-pod",
  engine: "ollama",
  model: "qwen3-coder:30b",
  pods: [],
  accounts: ["runpod"],
  recorded: { spent: 0 },
  gpu: "GPU A",
});

async function close(
  store: MemoryStore,
  options: {
    inference: FakeInference;
    accounts?: FakeAccounts;
    inputs?: Record<string, string>;
    tools?: FakeInference;
  },
) {
  const runtime = new FakeRuntime({
    inputs: options.inputs ?? { handle: "h", "ledger-run": "300-1-7", inference: POD_CHOICE },
  });
  await closeKey(
    fakeServices(
      new FakePlatform(),
      runtime,
      undefined,
      options.inference,
      options.accounts,
      store,
      undefined,
      undefined,
      options.tools,
    ),
  );
  return runtime;
}

async function run(store: MemoryStore, id: string, owner = "o") {
  return (await store.get(`organizations/${owner}/runs/${id}`))?.fields;
}

test("opens a run limited to what remains of the task's budget, reserved in the ledger", async () => {
  const store = new MemoryStore();
  await seedRuns(store, {
    "200-1-7": { status: "closed", cost: 0.25 },
    "250-1-8": { status: "closed", cost: 2.75 },
    "300-1-7": {},
  });
  // An agent job of 130 minutes: the reservation, and a pod's run lease, last an hour more.
  const { runtime, inference } = await open(store, {
    inputs: openInputs({ "agent-job-minutes": "130" }),
  });
  // Its agent job signs its life, so a pod's gateway stops it once that job is gone.
  assert.deepEqual(inference.opened, [
    { task: "7", runId: "300", limit: 1.75, reservationMs: 190 * 60_000, alive: true },
  ]);
  assert.equal(runtime.outputs.status, "opened");
  assert.equal(runtime.outputs["key-limit"], "1.75");
  assert.equal(runtime.outputs["task-spent"], "0.2500");
  assert.equal(runtime.outputs["month-spent"], "3.0000");
  assert.equal(runtime.outputs["organization-month-spent"], undefined);
  assert.equal(runtime.outputs.handle, "handle-300");
  assert.equal(runtime.outputs["key-hash"], "handle-300");
  assert.equal(decrypt(runtime.outputs["encrypted-key"] ?? "", secret), "credential-300");
  assert.deepEqual(runtime.masked, ["credential-300"]);
  const reserved = await run(store, "300-1-7");
  assert.equal(reserved?.status, "open");
  assert.equal(reserved?.limit, 1.75);
  assert.equal(reserved?.carried, 0, "the task's record counted nothing the ledger does not");
  const { reservedAt, expiresAt } = reserved ?? {};
  assert.ok(reservedAt instanceof Date && expiresAt instanceof Date);
  assert.equal(expiresAt.getTime() - reservedAt.getTime(), 190 * 60_000);
  assert.ok(reserved?.openedAt instanceof Date);
  assert.ok(
    runtime
      .logged("info")
      .includes("This month, the repository's runs count US$ 3.00 of US$ 20.00."),
  );
});

test("opens nothing when the task's budget is spent or the month's would be passed", async () => {
  const spent = new MemoryStore();
  await seedRuns(spent, { "200-1-7": { status: "closed", cost: 1.95 }, "300-1-7": {} });
  const task = await open(spent);
  assert.equal(task.runtime.outputs.status, "task-budget-spent");
  assert.equal((await run(spent, "300-1-7"))?.status, "refused");

  const month = new MemoryStore();
  await seedRuns(month, { "250-1-8": { status: "closed", cost: 19 }, "300-1-7": {} });
  const full = await open(month);
  assert.equal(full.runtime.outputs.status, "over-budget");
  assert.equal(
    full.runtime.outputs.reason,
    "The monthly budget is reached: US$ 19.00 used of US$ 20.00, and this run may use up to US$ 2.00.",
  );
  assert.deepEqual([task.inference.opened, full.inference.opened], [[], []]);
  const refused = await run(month, "300-1-7");
  assert.equal(refused?.refusal, "over-budget");
  assert.equal(refused?.limit, undefined, "a refusal reserves nothing");
});

test("two tasks that open at once near the monthly budget: one opens, the other is refused", async () => {
  const store = new MemoryStore();
  await seedRuns(store, {
    "250-1-9": { status: "closed", cost: 16.5 },
    "300-1-7": {},
    "300-1-8": {},
  });
  const [seven, eight] = await Promise.all([
    open(store),
    open(store, { inputs: openInputs({ task: "8", "ledger-run": "300-1-8" }) }),
  ]);
  const statuses = [seven.runtime.outputs.status, eight.runtime.outputs.status];
  assert.deepEqual([...statuses].sort(), ["opened", "over-budget"]);
  const refused = statuses[0] === "over-budget" ? seven : eight;
  assert.equal(
    refused.runtime.outputs.reason,
    "The monthly budget is reached: US$ 18.50 used of US$ 20.00, and this run may use up to US$ 2.00.",
    "the other task's reservation counts as used",
  );
  assert.match(
    refused.runtime.logged("info").join("\n"),
    /of which 1 open run\(s\) reserve US\$ 2\.00/,
  );
});

test("two repositories at once: each has its month, and the organization's holds them together", async () => {
  const seed = async (store: MemoryStore) =>
    seedRuns(store, {
      "250-1-9": { status: "closed", cost: 15 },
      "300-1-7": {},
      "400-1-7": { repository: "o/s", workflowRun: "400" },
    });
  const both = (store: MemoryStore, extra: Record<string, string> = {}) =>
    Promise.all([
      open(store, { inputs: openInputs(extra) }),
      open(store, {
        inputs: openInputs({ "ledger-run": "400-1-7", ...extra }),
        repository: { owner: "o", name: "s" },
      }),
    ]);

  const apart = new MemoryStore();
  await seed(apart);
  const unlimited = await both(apart);
  assert.deepEqual(
    unlimited.map((one) => one.runtime.outputs.status),
    ["opened", "opened"],
    "without an organization's budget, other repositories' runs count in theirs only",
  );

  const together = new MemoryStore();
  await seed(together);
  const limited = await both(together, { "organization-monthly-budget": "18" });
  const statuses = limited.map((one) => one.runtime.outputs.status).sort();
  assert.deepEqual(statuses, ["opened", "over-organization-budget"]);
  const refused = limited.find((one) => one.runtime.outputs.status !== "opened");
  assert.equal(
    refused?.runtime.outputs.reason,
    "The organization's monthly budget is reached: US$ 17.00 used of US$ 18.00, and this run may use up to US$ 2.00.",
  );
  assert.equal(refused?.runtime.outputs["organization-month-spent"], "17.0000");
});

test("a run that never closes counts its limit; once expired, OpenRouter's keys tell its cost", async () => {
  const now = Date.now();
  const store = new MemoryStore();
  await seedRuns(store, {
    // A cancelled run: open-key reserved its limit, and no close-key followed.
    "100-1-7": {
      status: "open",
      limit: 1.5,
      reservedAt: new Date(now - 3 * HOUR),
      expiresAt: new Date(now - HOUR),
    },
    // Another task's run, open now.
    "290-1-8": {
      status: "open",
      limit: 1,
      reservedAt: new Date(now - 60_000),
      expiresAt: new Date(now + HOUR),
    },
    "300-1-7": {},
  });
  // Without OpenRouter's key, the expired run counts its whole limit.
  const blind = new MemoryStore();
  await store
    .query("organizations/o/runs")
    .then((documents) =>
      blind.write(documents.map(({ path, fields }) => ({ op: "set", path, fields }))),
    );
  const limited = await open(blind);
  assert.equal(limited.runtime.outputs["task-spent"], "1.5000");
  assert.equal(limited.runtime.outputs["month-spent"], "2.5000", "both reservations count");
  assert.equal(limited.runtime.outputs["key-limit"], "0.50");

  const accounts = new FakeAccounts();
  accounts.costs = { "100": 0.3 };
  const refreshed = await open(store, { accounts });
  assert.equal(refreshed.runtime.outputs["task-spent"], "0.3000");
  assert.equal(refreshed.runtime.outputs["key-limit"], "1.70");
  const cancelled = await run(store, "100-1-7");
  assert.deepEqual([cancelled?.status, cancelled?.cost], ["expired", 0.3]);
  assert.equal((await run(store, "290-1-8"))?.status, "open", "an open run is not refreshed");
});

test("a run whose provider fails to open ends its reservation, at no cost", async () => {
  const store = new MemoryStore();
  await seedRuns(store, { "300-1-7": {} });
  const inference = new FakeInference();
  inference.failure = new Error("Runpod POST /pods failed with 500.");
  await assert.rejects(open(store, { inference }), /failed with 500/);
  const failed = await run(store, "300-1-7");
  assert.deepEqual(
    [failed?.status, failed?.cost, failed?.reason],
    ["failed", 0, "Runpod POST /pods failed with 500."],
  );
  assert.ok(await store.get("organizations/o/events/300-1-7-key-failed"));
});

test("a failed open records what its provider did with pods, with the reasons it terminated them", async () => {
  const store = new MemoryStore();
  await seedRuns(store, { "300-1-7": {} });
  const inference = new FakeInference();
  inference.failure = new OpenFailure(new Error("Pod pod1 was not ready within 25 minutes."), [
    { pod: "pod1", event: "created" },
    { pod: "pod1", event: "terminated", reason: "it did not serve m" },
  ]);
  await assert.rejects(open(store, { inference }), /not ready within 25 minutes/);
  assert.ok(await store.get("organizations/o/events/300-1-7-pod-created-pod1"));
  const terminated = await store.get("organizations/o/events/300-1-7-pod-terminated-pod1");
  assert.equal(terminated?.fields.reason, "it did not serve m");
});

test("a profile's open runs at its concurrency: the next is refused, unreserved and unblocked", async () => {
  const store = new MemoryStore();
  const later = new Date(Date.now() + HOUR);
  const open1 = { status: "open", key: "0123456789abcdef", limit: 1, expiresAt: later };
  await seedRuns(store, {
    "290-1-5": open1,
    "291-1-6": { ...open1, key: "fedcba9876543210" },
    "300-1-7": { key: "0123456789abcdef" },
  });
  const choice = (instances: number) =>
    JSON.stringify({
      provider: "openrouter",
      profile: "small",
      accounts: ["openrouter"],
      recorded: { spent: 0 },
      concurrency: { key: "0123456789abcdef", instances, tasks: 1 },
    });
  const refused = await open(store, { inputs: openInputs({ inference: choice(1) }) });
  assert.equal(refused.runtime.outputs.status, "concurrency-reached");
  assert.match(
    refused.runtime.outputs.reason ?? "",
    /The 1 open run\(s\) of profile `small` in the organization are as many as its `concurrency` allows/,
  );
  assert.deepEqual(refused.inference.opened, [], "no key");
  const fields = await run(store, "300-1-7");
  assert.deepEqual([fields?.status, fields?.refusal], ["refused", "concurrency-reached"]);

  // With two instances, the other key's run counting for its own, it opens.
  await seedRuns(store, { "300-1-7": { key: "0123456789abcdef" } });
  const opened = await open(store, { inputs: openInputs({ inference: choice(2) }) });
  assert.equal(opened.runtime.outputs.status, "opened");
  assert.ok(
    opened.runtime
      .logged("info")
      .includes(
        "The organization has 1 other open run(s) of profile `small`, of 2 its `concurrency` allows.",
      ),
  );
});

test("a pod's key at its concurrency: the run is refused, its reservation ends, its pods recorded", async () => {
  const store = new MemoryStore();
  await seedRuns(store, { "300-1-7": {} });
  const inference = new FakeInference();
  inference.failure = new ConcurrencyReached(
    "Every pod of these settings is full, and 1 of them run, as many as `concurrency` allows: no pod was created.",
    1,
    [{ pod: "pod9", event: "terminated", reason: "no live document holds it" }],
  );
  const choice = JSON.parse(POD_CHOICE);
  const { runtime } = await open(store, {
    inference,
    inputs: openInputs({
      inference: JSON.stringify({
        ...choice,
        concurrency: { key: "0123456789abcdef", instances: 1, tasks: 1 },
      }),
      "gpu-key": "k",
    }),
  });
  assert.equal(runtime.outputs.status, "concurrency-reached");
  assert.match(runtime.outputs.reason ?? "", /They serve the top-level settings\.$/);
  const fields = await run(store, "300-1-7");
  assert.deepEqual([fields?.status, fields?.refusal], ["refused", "concurrency-reached"]);
  assert.ok(await store.get("organizations/o/events/300-1-7-pod-terminated-pod9"));
});

test("a provider without room for a pod: the run is refused as unavailable, at no cost", async () => {
  const store = new MemoryStore();
  await seedRuns(store, { "300-1-7": {} });
  const inference = new FakeInference();
  inference.failure = new ProfileUnavailable(new Error("No GPU A has room."), [
    { pod: "pod9", event: "terminated", reason: "no live document holds it" },
  ]);
  const choice = JSON.parse(POD_CHOICE);
  const { runtime } = await open(store, {
    inference,
    inputs: openInputs({
      inference: JSON.stringify({ ...choice, profile: "salad" }),
      "gpu-key": "k",
    }),
  });
  assert.equal(runtime.outputs.status, "profile-unavailable");
  assert.equal(
    runtime.outputs.reason,
    "No GPU A has room. The provider of profile `salad` has no room for a pod now; it is set aside for 15 minutes.",
  );
  const fields = await run(store, "300-1-7");
  assert.deepEqual([fields?.status, fields?.refusal], ["refused", "profile-unavailable"]);
  assert.ok(await store.get("organizations/o/events/300-1-7-pod-terminated-pod9"));
});

test("a task that started before the ledger carries what its record counted", async () => {
  const store = new MemoryStore();
  // A run the ledger has, which the record also counted.
  await seedRuns(store, { "200-1-7": { status: "closed", cost: 0.2 }, "300-1-7": {} });
  const choice = JSON.stringify({
    provider: "openrouter",
    accounts: ["openrouter"],
    recorded: { spent: 1.5 },
  });
  const first = await open(store, { inputs: openInputs({ inference: choice }) });
  assert.equal(first.runtime.outputs["task-spent"], "1.5000");
  assert.equal((await run(store, "300-1-7"))?.carried, 1.3);
  assert.equal(first.runtime.outputs["month-spent"], "0.2000", "the month counts the ledger's");
});

test("a provider without its secret opens nothing, and says which", async () => {
  const store = new MemoryStore();
  await seedRuns(store, { "300-1-7": {} });
  const accounts = new FakeAccounts();
  accounts.secrets.runpod = "CODEMAN_RUNPOD_API_KEY";
  const choice = JSON.stringify({
    provider: "openrouter",
    profile: "plan-or",
    accounts: ["openrouter", "runpod"],
    recorded: { spent: 0 },
  });
  // Runpod's account counts only in the organization's month.
  const alone = await open(store, { accounts, inputs: openInputs({ inference: choice }) });
  assert.equal(alone.runtime.outputs.status, "opened");

  const runs = new MemoryStore();
  await seedRuns(runs, { "300-1-7": {} });
  const { runtime, inference } = await open(runs, {
    accounts,
    inputs: openInputs({ inference: choice, "organization-monthly-budget": "50" }),
  });
  assert.equal(runtime.outputs.status, "missing-credentials");
  assert.match(runtime.outputs.reason ?? "", /`CODEMAN_RUNPOD_API_KEY`/);
  assert.ok(runtime.logged("info").includes("The run uses the profile `plan-or`."));
  assert.equal(inference.opened.length, 0);
  assert.equal((await run(runs, "300-1-7"))?.status, "refused");
});

test("the organization's month counts Salad's runs from the ledger, and reads no billing of Salad's", async () => {
  const store = new MemoryStore();
  await seedRuns(store, {
    "250-1-8": { status: "closed", cost: 5, provider: "salad-pod" },
    "260-1-9": { status: "closed", cost: 1, provider: "runpod-pod", repository: "o/s" },
    "300-1-7": {},
  });
  const accounts = new FakeAccounts();
  // Salad's account counts in no reconciliation, so the job need not have its key.
  accounts.secrets.salad = "CODEMAN_SALAD_API_KEY";
  const { runtime } = await open(store, {
    accounts,
    inputs: openInputs({ "organization-monthly-budget": "50" }),
  });
  assert.equal(runtime.outputs.status, "opened");
  assert.deepEqual(accounts.billingRead, ["runpod"], "Runpod's billing only");
  assert.equal(runtime.outputs["organization-month-spent"], "6.0000");
  assert.match(
    runtime.logged("info").join("\n"),
    /the organization's runs count US\$ 6\.00 of US\$ 50\.00, with runpod's hourly billing\./,
  );
});

test("closes the run by its handle, and reports what it used and the task's spend from the ledger", async () => {
  const store = new MemoryStore();
  await seedRuns(store, {
    "100-1-7": { status: "closed", cost: 0.08 },
    "300-1-7": { status: "open", limit: 1.9, reservedAt: new Date() },
  });
  const inference = new FakeInference({
    usage: {
      cost: 0.0312,
      inputTokens: 1500,
      outputTokens: 40,
      requests: 3,
      maxInputTokens: 900,
      tokensPerSecond: 48.25,
      taskCosts: { "100": 0.1, "300": 0.0312 },
    },
  });
  const accounts = new FakeAccounts();
  accounts.costs = { "100": 0.5 };
  const runtime = await close(store, {
    inference,
    accounts,
    inputs: { handle: "h", "ledger-run": "300-1-7" },
  });
  assert.deepEqual(inference.closed, ["h"]);
  assert.deepEqual(accounts.costsRead, [], "the run's close read the task's keys already");
  assert.deepEqual(runtime.outputs, {
    "run-cost": "0.0312",
    "input-tokens": "1500",
    "output-tokens": "40",
    requests: "3",
    "max-input-tokens": "900",
    "tokens-per-second": "48.3",
    "task-total": "0.1312",
    "task-costs": '{"100":0.1,"300":0.0312}',
  });
  assert.equal((await run(store, "100-1-7"))?.cost, 0.1, "OpenRouter's keys refresh it");
  assert.equal((await run(store, "300-1-7"))?.status, "closed");
});

test("an older workflow file passes the handle as key-hash: the run closes, then the ledger asks for the templates", async () => {
  const inference = new FakeInference({ usage: { cost: 0 } });
  const runtime = new FakeRuntime({ inputs: { "key-hash": "old" } });
  await assert.rejects(
    closeKey(fakeServices(new FakePlatform(), runtime, undefined, inference)),
    /Input ledger-run must be the run's ID in the ledger, from select; copy the workflow templates again/,
  );
  assert.deepEqual(inference.closed, ["old"]);
  assert.deepEqual(runtime.outputs, { "run-cost": "0.0000" }, "unknown figures are left out");
});

test("a run on another provider refreshes the cost an OpenRouter run of the task read too soon", async () => {
  const seed = async (store: MemoryStore) =>
    seedRuns(store, {
      // The plan, on OpenRouter, closed before OpenRouter counted its key's usage.
      "100-1-7": { status: "closed", cost: 0 },
      "300-1-7": { provider: "runpod-pod", status: "open", limit: 1.9, reservedAt: new Date() },
    });
  const accounts = new FakeAccounts();
  accounts.costs = { "100": 0.42 };

  const closed = new MemoryStore();
  await seed(closed);
  const runtime = await close(closed, {
    inference: new FakeInference({ usage: { cost: 0.05 } }),
    accounts,
  });
  assert.deepEqual(accounts.costsRead, ["7"]);
  assert.equal((await run(closed, "100-1-7"))?.cost, 0.42);
  assert.equal(runtime.outputs["task-total"], "0.4700");
  assert.equal(runtime.outputs["task-costs"], '{"100":0.42,"300":0.05}');

  const opening = new MemoryStore();
  await seedRuns(opening, { "100-1-7": { status: "closed", cost: 0 }, "300-1-7": {} });
  const opened = await open(opening, { accounts, inputs: openInputs({ inference: POD_CHOICE }) });
  assert.equal(opened.runtime.outputs["task-spent"], "0.4200");
  assert.equal(opened.runtime.outputs["key-limit"], "1.58");
  assert.equal((await run(opening, "100-1-7"))?.cost, 0.42);
});

test("without OpenRouter's key, or when its keys cannot be read, the task's OpenRouter runs keep their costs", async () => {
  const seed = async () => {
    const store = new MemoryStore();
    await seedRuns(store, {
      "100-1-7": { status: "closed", cost: 0 },
      "300-1-7": { provider: "runpod-pod", status: "open", limit: 1.9, reservedAt: new Date() },
    });
    return store;
  };
  const keyless = new FakeAccounts();
  keyless.secrets.openrouter = "CODEMAN_OPENROUTER_MANAGEMENT_KEY";
  const blind = await seed();
  const runtime = await close(blind, {
    inference: new FakeInference({ usage: { cost: 0.05 } }),
    accounts: keyless,
  });
  assert.deepEqual(keyless.costsRead, []);
  assert.equal(runtime.outputs["task-costs"], '{"100":0,"300":0.05}');
  assert.ok(
    runtime
      .logged("info")
      .includes(
        "The task's OpenRouter runs keep the costs the ledger has: the job has no `CODEMAN_OPENROUTER_MANAGEMENT_KEY` to read their keys.",
      ),
  );
  const opening = new MemoryStore();
  await seedRuns(opening, { "100-1-7": { status: "closed", cost: 0 }, "300-1-7": {} });
  const opened = await open(opening, {
    accounts: keyless,
    inputs: openInputs({ inference: POD_CHOICE }),
  });
  assert.equal(opened.runtime.outputs.status, "opened", "a pod run does not need OpenRouter's key");

  const failing = new FakeAccounts();
  failing.costsFailure = new Error("OpenRouter GET /keys failed with 500.");
  const unread = await seed();
  const warned = await close(unread, {
    inference: new FakeInference({ usage: { cost: 0.05 } }),
    accounts: failing,
  });
  assert.equal((await run(unread, "100-1-7"))?.cost, 0);
  assert.equal(warned.outputs["task-total"], "0.0500");
  assert.deepEqual(warned.logged("warning"), [
    "Could not read what the task's OpenRouter runs spent: OpenRouter GET /keys failed with 500.",
  ]);
});

test("a task without an ended OpenRouter run does not read OpenRouter", async () => {
  const store = new MemoryStore();
  await seedRuns(store, {
    "100-1-7": { provider: "runpod-pod", status: "closed", cost: 0.2 },
    "300-1-7": { provider: "runpod-pod", status: "open", limit: 1.8, reservedAt: new Date() },
  });
  const accounts = new FakeAccounts();
  accounts.costs = {};
  await close(store, { inference: new FakeInference({ usage: { cost: 0.05 } }), accounts });
  assert.deepEqual(accounts.costsRead, []);
});

test("release-pod opens the account of the kept pod's provider, and nothing for other providers", async () => {
  const run = (inputs: Record<string, string>) => {
    const runtime = new FakeRuntime({ inputs: { task: "7", ...inputs }, runId: "300" });
    return { runtime, done: release(fakeServices(new FakePlatform(), runtime)) };
  };
  const openrouter = run({
    inference: JSON.stringify({ ...JSON.parse(POD_CHOICE), provider: "openrouter" }),
  });
  await openrouter.done;
  assert.deepEqual(openrouter.runtime.logged("info"), [
    "No pod to release: the run had none.",
    "#7 had no claim to end.",
  ]);
  assert.equal(openrouter.runtime.outputs.wanted, "false");
  assert.equal(openrouter.runtime.outputs["handed-over"], "false");
  // A Salad pod needs Salad's key, organization and project, not Runpod's key.
  const salad = JSON.stringify({
    ...JSON.parse(POD_CHOICE),
    provider: "salad-pod",
    gpu: "RTX 4090 (24 GB)",
  });
  const kept = { "kept-pod": "pod-1", handle: "h" };
  await assert.rejects(run({ inference: salad, "gpu-key": "rk", ...kept }).done, /salad-key/);
  await assert.rejects(
    run({ inference: salad, "salad-key": "sk", "salad-project": "codeman", ...kept }).done,
    /needs `CODEMAN_SALAD_ORGANIZATION`/,
  );
  // The pod stays kept when close-key kept none, or the task goes on to another run.
  for (const inputs of [{}, { ...kept, continues: "true" }]) {
    const left = run({ inference: salad, ...inputs });
    await left.done;
    assert.match(left.runtime.logged("info")[0] ?? "", /^No pod to release/);
  }
});

test("release-pod ends this run's claim on its task, even when the pod's release fails", async () => {
  const store = new MemoryStore();
  const claim = (number: number, workflowRun: string, wanted = false) => ({
    op: "set" as const,
    path: claimPath("acme/app", number),
    fields: claimFields({
      repository: "acme/app",
      number,
      workflowRun,
      attempt: 1,
      claimedAt: new Date(),
      expiresAt: new Date(Date.now() + HOUR),
      wanted,
    }),
  });
  await store.write([claim(7, "300"), claim(8, "300", true), claim(9, "400")]);
  const run = (task: string, inputs: Record<string, string> = {}) => {
    const runtime = new FakeRuntime({
      inputs: { task, inference: POD_CHOICE, ...inputs },
      runId: "300",
      repository: { owner: "acme", name: "app" },
    });
    const platform = new FakePlatform({}, { owner: "acme", name: "app" });
    return {
      runtime,
      done: release(fakeServices(platform, runtime, undefined, undefined, undefined, store)),
    };
  };
  const seven = run("7");
  await seven.done;
  assert.deepEqual(seven.runtime.logged("info").slice(-1), ["Ended this run's claim on #7."]);
  assert.equal(seven.runtime.outputs.wanted, "false");
  assert.equal(await store.get(claimPath("acme/app", 7)), undefined);

  // Another run skipped #8 while it had new commands: the next run starts for them.
  const eight = run("8", { "kept-pod": "pod-1", handle: "h" });
  await assert.rejects(eight.done, /gpu-key|CODEMAN_RUNPOD_API_KEY/);
  assert.equal(eight.runtime.outputs.wanted, "true");
  assert.equal(await store.get(claimPath("acme/app", 8)), undefined);

  const nine = run("9");
  await nine.done;
  assert.deepEqual(nine.runtime.logged("info").slice(-1), [
    "#9 is claimed by run 400 now: left to it.",
  ]);
  assert.ok(await store.get(claimPath("acme/app", 9)));
});

/**
 * A run on a pod of a fake GPU cloud, from the catalog's Ollama image: `open-key` resolves its
 * releases and checks them before any pod.
 */
async function openOnPod(
  store: MemoryStore,
  releases: ReturnType<typeof fakeReleases>,
  now = new Date("2026-10-03T12:00:00Z"),
) {
  await seedRuns(store, { "300-1-7": {} });
  const gpu = new FakeGpu({ now: () => now });
  const gateways = new FakeGateways(gpu, { real: true });
  after(() => gateways.close());
  const inference = new PodInference(
    {
      model: "qwen3-coder:30b",
      engine: ollama,
      pods: [],
      gpuType: "GPU-A",
      image: TEST_ENGINES.ollama?.image ?? "",
      reuse: "task",
    },
    {
      repository: { owner: "o", name: "r" },
      gpu,
      account: { key: "account-key" },
      store,
      now: () => now,
      fetch: gateways.fetch,
      wait: async () => undefined,
      releases,
    },
  );
  const runtime = new FakeRuntime({
    inputs: openInputs({ inference: POD_CHOICE, "gpu-key": "k" }),
    runId: "300",
  });
  const services = fakeServices(
    new FakePlatform(),
    runtime,
    undefined,
    inference,
    undefined,
    store,
  );
  const opened = await openKey(services).then(
    () => undefined,
    (error: unknown) => error,
  );
  return { runtime, gpu, error: opened, ledger: await run(store, "300-1-7") };
}

test("a pod whose releases pass the policy opens the run, and the step logs the verdict", async () => {
  const { runtime, gpu, error, ledger } = await openOnPod(new MemoryStore(), fakeReleases());
  assert.equal(error, undefined);
  assert.equal(runtime.outputs.status, "opened");
  assert.equal(ledger?.status, "open");
  assert.equal(gpu.created.length, 1);
  assert.ok(
    runtime.logged("info").includes("The release policy passes ollama 0.40.10 and node 24.22.1."),
  );
});

test("a release the policy blocks fails the run at no cost, with the policy's reason, and falls back to nothing", async () => {
  const osv = new FakeOsv();
  osv.advise("Go", "github.com/ollama/ollama", "0.40.10", { id: "GHSA-aaaa-bbbb-cccc" });
  const store = new MemoryStore();
  const { runtime, gpu, error, ledger } = await openOnPod(store, fakeReleases({ osv }));
  assert.ok(error instanceof Error);
  assert.match(error.message, /^The release policy blocks ollama 0\.40\.10 and node 24\.22\.1/);
  assert.equal(runtime.outputs.status, undefined, "neither refused nor unavailable");
  assert.deepEqual([ledger?.status, ledger?.cost], ["failed", 0]);
  assert.match(String(ledger?.reason), /GHSA-aaaa-bbbb-cccc \(high\)/);
  assert.ok(await store.get("organizations/o/events/300-1-7-key-failed"));
  assert.deepEqual(gpu.created, []);
});

test("an exception the catalog gives an advisory lets the run open", async () => {
  const osv = new FakeOsv();
  osv.advise("Go", "github.com/ollama/ollama", "0.40.10", { id: "GHSA-aaaa-bbbb-cccc" });
  const ollamaRelease = TEST_ENGINES.ollama as NonNullable<typeof TEST_ENGINES.ollama>;
  const engines = {
    ...TEST_ENGINES,
    ollama: {
      ...ollamaRelease,
      exceptions: [{ id: "GHSA-aaaa-bbbb-cccc", reason: "It does not reach the pod's Ollama." }],
    },
  };
  const { runtime, error } = await openOnPod(new MemoryStore(), fakeReleases({ osv, engines }));
  assert.equal(error, undefined);
  assert.equal(runtime.outputs.status, "opened");
});

test("when OSV.dev does not answer, a check of the last 24 hours opens the run with a warning; none fails it", async () => {
  const cache = new MemoryReleaseCheckCache();
  const first = await openOnPod(new MemoryStore(), fakeReleases({ cache }));
  assert.equal(first.error, undefined);
  const osv = new FakeOsv();
  osv.down = true;
  const later = await openOnPod(
    new MemoryStore(),
    fakeReleases({ osv, cache }),
    new Date("2026-10-04T11:00:00Z"),
  );
  assert.equal(later.error, undefined);
  assert.equal(later.runtime.outputs.status, "opened");
  assert.ok(
    later.runtime
      .logged("warning")
      .some((line) => line.startsWith("Release policy: OSV.dev could not be reached")),
  );
  const none = await openOnPod(new MemoryStore(), fakeReleases({ osv }));
  assert.ok(none.error instanceof Error);
  assert.match(none.error.message, /^The release policy could not check/);
  assert.deepEqual([none.ledger?.status, none.ledger?.cost], ["failed", 0]);
});

test("a run whose Codeman commit is unknown fails before any pod, at no cost", async () => {
  const releases = fakeReleases({
    gateway: () => gatewayArtifact("/nowhere", undefined),
  });
  const { error, gpu, ledger } = await openOnPod(new MemoryStore(), releases);
  assert.ok(error instanceof Error);
  assert.match(error.message, /^Codeman's commit is unknown/);
  assert.deepEqual([ledger?.status, ledger?.cost], ["failed", 0]);
  assert.deepEqual(gpu.created, []);
  assert.deepEqual(releases.osv.asked, []);
});

/** The run key of the kept pod in `releaseKept`, its profile's settings key. */
const KEPT_KEY = "0123456789abcdef";

/**
 * release-pod for #7, whose run kept pod-1 of the `solo` profile while #8 waits on the board for
 * it, with `inputs` added; `leg` gives #7's claim a leg in this run, on its code node.
 */
async function releaseKept(inputs: Record<string, string> = {}, leg = false) {
  const store = new MemoryStore();
  const now = Date.now();
  const solo = {
    tasks: 1,
    profile: "solo",
    place: 0,
    key: KEPT_KEY,
    pod: true,
    concurrency: { instances: 1, tasks: 1 },
  };
  // #8 waits on the board for solo's one busy instance, which #7 kept.
  await exchange(store, {
    pool: { id: "acme", members: ["acme"] },
    repository: "acme/app",
    run: { id: "299", attempt: 1 },
    now: new Date(now - 60_000),
    own: [{ number: 8, stage: "plan", offers: [solo] }],
    places: 4,
    seats: () => 0,
  });
  await store.write([
    {
      op: "set",
      path: "pools/acme/pods/n1",
      fields: {
        status: "serving",
        live: true,
        pod: "pod-1",
        key: KEPT_KEY,
        capacity: 1,
        createdAt: new Date(now - 600_000),
        leases: [
          { holder: "acme/app#7", run: "300", kind: "keep", until: new Date(now + 600_000) },
        ],
        seats: ["acme/app#7"],
      },
    },
  ]);
  const handle = JSON.stringify({
    mode: "pod",
    podId: "pod-1",
    nonce: "n1",
    url: "http://127.0.0.1:9",
    start: now - 600_000,
    pricePerSecond: 0.0002,
    reuse: "task",
    holder: "acme/app#7",
  });
  const runtime = new FakeRuntime({
    inputs: {
      task: "7",
      inference: JSON.stringify({
        ...JSON.parse(POD_CHOICE),
        concurrency: { key: KEPT_KEY, instances: 1, tasks: 1 },
      }),
      "kept-pod": "pod-1",
      handle,
      "gpu-key": "rk",
      "ledger-run": "300-1-7",
      ...inputs,
    },
    runId: "300",
    repository: { owner: "acme", name: "app" },
  });
  const platform = new FakePlatform({}, { owner: "acme", name: "app" });
  if (leg) {
    await store.write([
      {
        op: "set",
        path: claimPath("acme/app", 7),
        fields: claimFields({
          repository: "acme/app",
          number: 7,
          workflowRun: "300",
          attempt: 1,
          claimedAt: new Date(now),
          expiresAt: new Date(now + HOUR),
          wanted: false,
          leg: { first: "code", next: "code", settle: false, nodes: { code: "working" } },
        }),
      },
    ]);
  }
  await release(fakeServices(platform, runtime, undefined, undefined, undefined, store));
  const pod = await store.get("pools/acme/pods/n1");
  const leases = ((pod?.fields.leases ?? []) as { holder: string; kind: string }[]).map((lease) => [
    lease.holder,
    lease.kind,
  ]);
  return { runtime, store, pod, leases };
}

test("release-pod hands the pod it would end over to a ready task of its key, and the next run starts", async () => {
  const { runtime, pod, leases } = await releaseKept();
  assert.equal(runtime.outputs["handed-over"], "true");
  const logged = runtime.logged("info");
  assert.ok(
    logged.some((line) => line.startsWith("Handed pod pod-1 to acme/app#8 of profile `solo`")),
    logged.join("\n"),
  );
  assert.equal(pod?.fields.live, true);
  assert.deepEqual(leases, [["pool", "keep"]]);
});

test("release-pod keeps a pod for the task's next node only when that node runs on its key", async () => {
  // The next node runs on the pod's key, or apply could not read its keys: the pod stays kept.
  const kept: Record<string, string>[] = [
    { continues: "true", "next-keys": JSON.stringify(["00aa", KEPT_KEY]) },
    { continues: "true" },
    { continues: "true", "next-keys": "" },
  ];
  for (const inputs of kept) {
    const { runtime, leases } = await releaseKept(inputs);
    assert.equal(runtime.outputs["handed-over"], "false", JSON.stringify(inputs));
    assert.ok(
      runtime
        .logged("info")
        .includes("No pod to release: the task goes on to another run, which the pod is kept for."),
    );
    assert.deepEqual(leases, [["acme/app#7", "keep"]]);
  }
  // The next node runs on another key, or on OpenRouter, whose node has no key: the pod goes to
  // the ready task of its key, as for a task that does not go on.
  for (const inputs of [
    { continues: "true", "next-keys": JSON.stringify(["00aa"]) },
    { continues: "true", "next-keys": "[]" },
    { continues: "false", "next-keys": JSON.stringify([KEPT_KEY]) },
  ]) {
    const { runtime, leases } = await releaseKept(inputs);
    assert.equal(runtime.outputs["handed-over"], "true", JSON.stringify(inputs));
    assert.equal(runtime.outputs["goes-on"], "false");
    assert.equal(
      runtime
        .logged("info")
        .includes(
          "The task goes on to a node whose settings do not run on this pod: it is released for it.",
        ),
      inputs.continues === "true",
    );
    assert.deepEqual(leases, [["pool", "keep"]]);
  }
});

test("release-pod hands over a pod the node due next in this run cannot use, and the next run starts", async () => {
  const leg = { stage: "code", continues: "true", next: "review" };
  const other = await releaseKept({ ...leg, "next-keys": JSON.stringify(["00aa"]) }, true);
  assert.equal(other.runtime.outputs["goes-on"], "true");
  assert.equal(other.runtime.outputs["handed-over"], "true");
  assert.equal(other.runtime.outputs.wanted, "false");
  assert.deepEqual(other.leases, [["pool", "keep"]]);
  // The claim stays for the review node.
  assert.ok(await other.store.get(claimPath("acme/app", 7)));
  // The node due next runs on the pod's key: it stays kept, and no next run starts.
  const same = await releaseKept({ ...leg, "next-keys": JSON.stringify([KEPT_KEY]) }, true);
  assert.equal(same.runtime.outputs["goes-on"], "true");
  assert.equal(same.runtime.outputs["handed-over"], "false");
  assert.deepEqual(same.leases, [["acme/app#7", "keep"]]);
});

test("a pod run's close gives its processing, idle and start costs and its requests' times", async () => {
  const store = new MemoryStore();
  await seedRuns(store, { "300-1-7": { status: "open", limit: 1.9, reservedAt: new Date() } });
  const inference = new FakeInference({
    usage: {
      cost: 0.36,
      pod: "pod1",
      podTime: {
        processing: 0.2,
        idle: 0.1000004,
        start: 0.06,
        processingMs: 1_000_000.4,
        waitingMs: 65_000,
      },
    },
  });
  const runtime = await close(store, {
    inference,
    inputs: { handle: "h", "ledger-run": "300-1-7" },
  });
  assert.equal(
    runtime.outputs["pod-time"],
    '{"processing":0.2,"idle":0.1,"start":0.06,"processingMs":1000000,"waitingMs":65000}',
  );
  assert.match(
    runtime.logged("info").join("\n"),
    /US\$ 0\.2000 on its requests' processing.*processed for 1000 s and waited 65 s/,
  );
  assert.equal((await run(store, "300-1-7"))?.processingCost, 0.2);
});

/** A tool profile's pod of generators only, as `inference` carries it beside the agent's. */
const TOOL_POD = {
  provider: "runpod-pod",
  engine: "ollama",
  model: "black-forest-labs/FLUX.2-klein-4B",
  pods: [],
  accounts: ["runpod"],
  recorded: { spent: 0 },
  gpu: "GPU A",
  profile: "painter",
  generatorsOnly: true,
  generators: [{ kind: "image", model: "black-forest-labs/FLUX.2-klein-4B" }],
  concurrency: { key: "0123456789abcdef", instances: 1, tasks: 1 },
};

/** An agent on OpenRouter whose image tool runs on a pod of its own; `need` for a media stage. */
function toolChoice(need = false): string {
  return JSON.stringify({
    provider: "openrouter",
    accounts: ["openrouter"],
    recorded: { spent: 0 },
    tools: [{ profiles: ["painter"], kinds: ["image"], pod: TOOL_POD }],
    ...(need ? { toolsNeed: ["image"] } : {}),
  });
}

test("open-key gives the agent's group's pod the kinds of the tools it serves, and none without", async () => {
  for (const [toolKinds, expected] of [
    [["image", "speech"], { generatorKinds: ["image", "speech"] }],
    [undefined, {}],
  ] as const) {
    const store = new MemoryStore();
    await seedRuns(store, { "300-1-7": {} });
    const choice = {
      ...JSON.parse(POD_CHOICE),
      generators: [{ kind: "image", model: "black-forest-labs/FLUX.2-klein-4B" }],
      ...(toolKinds ? { toolKinds } : {}),
    };
    const { inference } = await open(store, {
      inputs: openInputs({ inference: JSON.stringify(choice) }),
    });
    assert.equal(inference.opened.length, 1);
    const { generatorKinds } = inference.opened[0] ?? {};
    assert.deepEqual(generatorKinds === undefined ? {} : { generatorKinds }, expected);
  }
});

test("open-key opens a run on a tool's own pod too, with half the limit, its token encrypted", async () => {
  const store = new MemoryStore();
  await seedRuns(store, { "300-1-7": {} });
  const tools = new FakeInference({ prefix: "tool-" });
  const { runtime, inference } = await open(store, {
    inputs: openInputs({ inference: toolChoice() }),
    tools,
  });
  // The task's US$ 2 split evenly: the agent's run, then its tool's pod's.
  const request = {
    task: "7",
    runId: "300",
    reservationMs: 120 * 60_000,
    siblings: true,
    alive: true,
  };
  assert.deepEqual(inference.opened, [{ ...request, limit: 1 }]);
  // The tool's pod prepares the generators of its kinds for the run (decision 5 of the plan for
  // media stages in teams); the agent's instance serves no tool, so its run asks for none.
  assert.deepEqual(tools.opened, [{ ...request, limit: 1, generatorKinds: ["image"] }]);
  assert.equal(runtime.outputs["key-limit"], "1.00");
  const toolRuns = runtime.outputs["tool-runs"] ?? "";
  assert.deepEqual(parseToolRuns(toolRuns), [
    {
      index: 0,
      profiles: ["painter"],
      kinds: ["image"],
      run: "300-1-tool.1-7",
      handle: "tool-handle-300",
      baseUrl: "https://tool-pod.example/v1",
    },
  ]);
  assert.doesNotMatch(toolRuns, /credential/, "the tokens travel apart, encrypted");
  const encrypted = runtime.outputs["encrypted-tool-keys"] ?? "";
  assert.equal(decrypt(encrypted, secret), '["tool-credential-300"]');
  assert.deepEqual(runtime.masked, ["tool-credential-300", "credential-300"]);
  const tool = await run(store, "300-1-tool.1-7");
  assert.deepEqual(
    [tool?.status, tool?.limit, tool?.agentRun, tool?.tools, tool?.task, tool?.provider],
    ["open", 1, "300-1-7", ["painter"], 7, "runpod-pod"],
  );
  assert.equal((await run(store, "300-1-7"))?.limit, 1);
  // The agent job reaches the pod with its token, masked in its log.
  const masked: string[] = [];
  assert.deepEqual(
    toolPodAccess(toolRuns, encrypted, secret, (one) => masked.push(one)),
    [
      {
        profiles: ["painter"],
        baseUrl: "https://tool-pod.example/v1",
        token: "tool-credential-300",
      },
    ],
  );
  assert.deepEqual(masked, ["tool-credential-300"]);
});

test("a tool's pod that cannot open: the agent goes without it, a media stage's with a warning", async () => {
  const store = new MemoryStore();
  await seedRuns(store, { "300-1-7": {}, "301-1-7": {} });
  const tools = new FakeInference({ prefix: "tool-" });
  tools.failure = new Error("Runpod POST /pods failed with 500.");
  const { runtime } = await open(store, { inputs: openInputs({ inference: toolChoice() }), tools });
  assert.equal(runtime.outputs.status, "opened");
  assert.equal(runtime.outputs["tool-runs"], undefined);
  assert.match(
    runtime.logged("warning").join("\n"),
    /\[painter\] Its pod could not open, so the agent goes without its tools: .*failed with 500/,
  );
  const failed = await run(store, "300-1-tool.1-7");
  assert.deepEqual([failed?.status, failed?.cost], ["failed", 0]);

  // A media stage's agent runs without its tool, with a warning (decision 2 of the plan for media
  // stages in teams): its run stays open, its tool's run is recorded as failed.
  const inference = new FakeInference();
  const media = await open(store, {
    inference,
    inputs: openInputs({ inference: toolChoice(true), "ledger-run": "301-1-7" }),
    tools,
  });
  assert.equal(media.runtime.outputs.status, "opened");
  assert.equal(media.runtime.outputs.handle, "handle-300");
  assert.equal(media.runtime.outputs["tool-runs"], undefined);
  assert.match(
    media.runtime.logged("warning").join("\n"),
    /tool of kind `image`, whose pod could not open: see the warnings above\. Its agent runs without it/,
  );
  assert.deepEqual(media.runtime.logged("error"), []);
  assert.deepEqual(inference.closed, [], "the agent's run goes on");
  assert.deepEqual(tools.closed, []);
  assert.equal((await run(store, "301-1-7"))?.status, "open");
  assert.equal((await run(store, "301-1-tool.1-7"))?.status, "failed");
});

test("an agent's instance that cannot open ends its tool's pod's run", async () => {
  const store = new MemoryStore();
  await seedRuns(store, { "300-1-7": {} });
  const inference = new FakeInference();
  inference.failure = new Error("OpenRouter refused the key.");
  const tools = new FakeInference({ prefix: "tool-" });
  await assert.rejects(
    open(store, { inference, inputs: openInputs({ inference: toolChoice() }), tools }),
    /refused the key/,
  );
  assert.deepEqual(tools.closed, ["tool-handle-300"]);
  assert.equal((await run(store, "300-1-tool.1-7"))?.status, "closed");
  assert.equal((await run(store, "300-1-7"))?.status, "failed");
});

test("close-key ends the tool's pod's run too: the run's cost sums both, its kept pod is told", async () => {
  const store = new MemoryStore();
  const open1 = { status: "open", limit: 1, reservedAt: new Date(), task: 7 };
  await seedRuns(store, { "300-1-7": open1, "300-1-tool.1-7": open1 });
  const inference = new FakeInference({ usage: { cost: 0.1 } });
  const tools = new FakeInference({ prefix: "tool-", usage: { cost: 0.25, keptPod: "pod-9" } });
  const toolRuns = JSON.stringify([
    {
      index: 0,
      profiles: ["painter"],
      kinds: ["image"],
      run: "300-1-tool.1-7",
      handle: "tool-handle-300",
      baseUrl: "https://tool-pod.example/v1",
    },
  ]);
  const runtime = await close(store, {
    inference,
    tools,
    inputs: {
      handle: "h",
      "ledger-run": "300-1-7",
      inference: toolChoice(),
      "tool-runs": toolRuns,
    },
  });
  assert.deepEqual(tools.closed, ["tool-handle-300"]);
  assert.equal(runtime.outputs["run-cost"], "0.3500");
  assert.equal(runtime.outputs["kept-tool-pods"], '{"300-1-tool.1-7":"pod-9"}');
  assert.equal(runtime.outputs["kept-pod"], undefined, "the agent's run kept none");
  assert.deepEqual(
    [(await run(store, "300-1-tool.1-7"))?.status, (await run(store, "300-1-tool.1-7"))?.cost],
    ["closed", 0.25],
  );
  assert.equal(runtime.outputs["task-total"], "0.3500");

  // When the agent's close fails, the tool's pod's run still ends.
  const failing = new FakeInference();
  failing.close = async () => {
    throw new Error("The gateway did not answer.");
  };
  const again = new FakeInference({ prefix: "tool-", usage: { cost: 0.05 } });
  await assert.rejects(
    close(store, {
      inference: failing,
      tools: again,
      inputs: {
        handle: "h",
        "ledger-run": "300-1-7",
        inference: toolChoice(),
        "tool-runs": toolRuns,
      },
    }),
    /did not answer/,
  );
  assert.deepEqual(again.closed, ["tool-handle-300"]);
});

test("release-pod releases the tool's kept pod: handed over to a ready task of its key", async () => {
  const store = new MemoryStore();
  const now = Date.now();
  const painter = {
    tasks: 1,
    profile: "painter",
    place: 0,
    key: "0123456789abcdef",
    pod: true,
    concurrency: { instances: 1, tasks: 1 },
  };
  await exchange(store, {
    pool: { id: "acme", members: ["acme"] },
    repository: "acme/app",
    run: { id: "299", attempt: 1 },
    now: new Date(now - 60_000),
    own: [{ number: 8, stage: "plan", offers: [painter] }],
    places: 4,
    seats: () => 0,
  });
  await store.write([
    {
      op: "set",
      path: "pools/acme/pods/n1",
      fields: {
        status: "serving",
        live: true,
        pod: "pod-9",
        key: "0123456789abcdef",
        capacity: 1,
        createdAt: new Date(now - 600_000),
        leases: [
          { holder: "acme/app#7", run: "300", kind: "keep", until: new Date(now + 600_000) },
        ],
        seats: ["acme/app#7"],
      },
    },
  ]);
  const handle = JSON.stringify({
    mode: "pod",
    podId: "pod-9",
    nonce: "n1",
    url: "http://127.0.0.1:9",
    start: now - 600_000,
    pricePerSecond: 0.0002,
    reuse: "task",
    holder: "acme/app#7",
  });
  const toolRuns = JSON.stringify([
    {
      index: 0,
      profiles: ["painter"],
      kinds: ["image"],
      run: "300-1-tool.1-7",
      handle,
      baseUrl: "http://127.0.0.1:9/v1",
    },
  ]);
  const released = (inputs: Record<string, string>) => {
    const runtime = new FakeRuntime({
      inputs: {
        task: "7",
        inference: toolChoice(),
        "tool-runs": toolRuns,
        "kept-tool-pods": '{"300-1-tool.1-7":"pod-9"}',
        "gpu-key": "rk",
        "ledger-run": "300-1-7",
        ...inputs,
      },
      runId: "300",
      repository: { owner: "acme", name: "app" },
    });
    const platform = new FakePlatform({}, { owner: "acme", name: "app" });
    return {
      runtime,
      done: release(fakeServices(platform, runtime, undefined, undefined, undefined, store)),
    };
  };
  // The task goes on to another run whose node runs the tool's key: its tool's pod is kept for it.
  const goes = released({ continues: "true", "next-keys": '["0123456789abcdef"]' });
  await goes.done;
  assert.equal(goes.runtime.outputs["handed-over"], "false");
  assert.equal((await store.get("pools/acme/pods/n1"))?.fields.seats?.toString(), "acme/app#7");

  // Its next node runs on other keys only: the tool's pod is released for it.
  const ends = released({ continues: "true", "next-keys": '["00aa"]' });
  await ends.done;
  assert.equal(ends.runtime.outputs["handed-over"], "true");
  const logged = ends.runtime.logged("info");
  assert.ok(logged.includes("No pod to release: the run had none."), "the agent had none");
  assert.ok(
    logged.some((line) => line.startsWith("[painter] Handed pod pod-9 to acme/app#8")),
    logged.join("\n"),
  );
  const pod = await store.get("pools/acme/pods/n1");
  assert.deepEqual(
    ((pod?.fields.leases ?? []) as { holder: string; kind: string }[]).map((lease) => [
      lease.holder,
      lease.kind,
    ]),
    [["pool", "keep"]],
  );
});

test("a team's agent opens its tool's pod in its part of the budget, and closes it", async () => {
  const store = new MemoryStore();
  await seedRuns(store, { "300-1-build-7": { task: 7 }, "300-1-code-7": { task: 7 } });
  const inference = new FakeInference({ usage: { cost: 0.1 } });
  const tools = new FakeInference({ prefix: "tool-", usage: { cost: 0.2 } });
  const services = (runtime: FakeRuntime) =>
    fakeServices(
      new FakePlatform(),
      runtime,
      undefined,
      inference,
      undefined,
      store,
      undefined,
      undefined,
      tools,
    );
  const agents = JSON.stringify([
    { stage: "build", inference: "", "ledger-run": "300-1-build-7" },
    { stage: "code", inference: toolChoice(), "ledger-run": "300-1-code-7" },
  ]);
  const opened = new FakeRuntime({
    inputs: openInputs({ agents, "task-budget": "4" }),
    runId: "300",
  });
  await teamOpenKey(services(opened));
  // Half of US$ 4 for the merge agent; the member's half split with its tool's pod.
  assert.deepEqual(
    inference.opened.map((one) => [one.agent, one.limit, one.siblings]),
    [
      ["build", 2, undefined],
      ["code", 1, true],
    ],
  );
  assert.deepEqual(
    tools.opened.map((one) => [one.agent, one.limit]),
    [["code", 1]],
  );
  assert.equal(opened.outputs["key-limit"], "3.00");
  const keys = JSON.parse(opened.outputs.keys ?? "{}") as Record<string, Record<string, string>>;
  assert.equal(keys.build?.["tool-runs"], undefined);
  assert.equal(parseToolRuns(keys.code?.["tool-runs"] ?? "")[0]?.run, "300-1-code-tool.1-7");
  assert.equal(
    decrypt(keys.code?.["encrypted-tool-keys"] ?? "", secret),
    '["tool-credential-300"]',
  );
  assert.equal((await run(store, "300-1-code-tool.1-7"))?.agentRun, "300-1-code-7");

  const closed = new FakeRuntime({
    inputs: { task: "7", agents, keys: opened.outputs.keys ?? "", "agent-job-result": "success" },
    runId: "300",
  });
  await teamCloseKey(services(closed));
  assert.deepEqual(tools.closed, ["tool-handle-300"]);
  assert.equal(closed.outputs["run-cost"], "0.4000");
  assert.equal((await run(store, "300-1-code-tool.1-7"))?.status, "closed");
});
