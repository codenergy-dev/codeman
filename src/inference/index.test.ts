import assert from "node:assert/strict";
import { test } from "node:test";
import { parseSettings, resolveRun, resolveSettings, type Settings } from "../settings.ts";
import { LAYOUT } from "../store/layout.ts";
import { MemoryStore } from "../store/memory.ts";
import { FakeGateways, FakeGpu } from "../testing/fake-gpu.ts";
import { fakeReleases } from "../testing/fake-releases.ts";
import { FakeRuntime } from "../testing/fake-runtime.ts";
import { podImage } from "./images.ts";
import {
  choicePool,
  gpuAccount,
  gpuProvider,
  inferenceChoice,
  inferenceProvider,
  onPod,
  parseInferenceChoice,
  providerAccounts,
  selfHosted,
} from "./index.ts";
import { fitKey } from "./selfhosted.ts";
import { vllm } from "./vllm.ts";

/** The settings of a repository's file that sets `layer`. */
function settings(layer: Partial<Settings>): Settings {
  const resolved = resolveSettings({}, {}, layer);
  if (!resolved.ok) throw new Error(resolved.error);
  return resolved.value;
}

const record = { spent: 0.75, inference: { pods: [{ id: "p1", runs: ["1"], counted: 0.75 }] } };

test("hands the key jobs the task's choice of inference, with its spend and pods", () => {
  const openrouter = inferenceChoice(settings({ model: "a/b" }), record);
  assert.deepEqual(openrouter, {
    provider: "openrouter",
    accounts: ["openrouter"],
    recorded: { spent: 0.75 },
  });

  const pod = inferenceChoice(
    settings({
      provider: "runpod-pod",
      model: "qwen3-coder:30b",
      gpu: "GPU A",
      "pod-reuse": "run",
    }),
    record,
  );
  assert.deepEqual(pod, {
    provider: "runpod-pod",
    engine: "ollama",
    model: "qwen3-coder:30b",
    pods: ["p1"],
    accounts: ["runpod"],
    recorded: { spent: 0.75 },
    gpu: "GPU A",
    podReuse: "run",
  });

  const serverless = inferenceChoice(
    settings({ provider: "runpod-serverless", endpoint: "ep1", model: "org/model" }),
    null,
  );
  assert.deepEqual(serverless, {
    provider: "runpod-serverless",
    engine: "vllm",
    model: "org/model",
    pods: [],
    accounts: ["runpod"],
    recorded: { spent: 0 },
    endpoint: "ep1",
  });
  assert.deepEqual(parseInferenceChoice(JSON.stringify(pod)), pod);
});

test("a choice must be whole", () => {
  const choice = inferenceChoice(settings({ model: "a/b" }), null);
  for (const bad of [{ recorded: {} }, { accounts: [""] }, { profile: 4 }, { provider: "pod" }]) {
    assert.throws(
      () => parseInferenceChoice(JSON.stringify({ ...choice, ...bad })),
      /not a valid/,
      JSON.stringify(bad),
    );
  }
});

test("the billing of shared pods is not read as the task's", () => {
  const shared = {
    spent: 0.75,
    inference: {
      pods: [
        { id: "p1", runs: ["1"], counted: 0.5 },
        { id: "p2", runs: ["2"], counted: 0.25, shared: true },
      ],
    },
  };
  const pod = { provider: "runpod-pod" as const, model: "qwen3-coder:30b", gpu: "GPU A" };
  const choice = inferenceChoice(settings(pod), shared);
  assert.equal(choice.provider === "runpod-pod" && choice.pods.join(), "p1");
  assert.deepEqual(parseInferenceChoice(JSON.stringify(choice)), choice);
});

test("an empty choice, from older workflow files, is OpenRouter; anything else must be whole", () => {
  assert.deepEqual(parseInferenceChoice(""), {
    provider: "openrouter",
    accounts: ["openrouter"],
    recorded: { spent: 0 },
  });
  assert.throws(() => parseInferenceChoice('{"provider":"runpod-pod","model":"m"}'), /not a valid/);
});

test("builds the provider the choice names, with only the credentials it needs", () => {
  const openrouter = new FakeRuntime({ inputs: { "management-key": "mk" } });
  const store = () => new MemoryStore();
  assert.equal(inferenceProvider(openrouter, store).name, "openrouter");
  const choice = inferenceChoice(
    settings({ provider: "runpod-pod", model: "qwen3-coder:30b", gpu: "GPU A" }),
    null,
  );
  const pod = new FakeRuntime({ inputs: { inference: JSON.stringify(choice), "gpu-key": "rk" } });
  assert.equal(inferenceProvider(pod, store).name, "runpod pods");
  const missing = new FakeRuntime({ inputs: { inference: JSON.stringify(choice) } });
  assert.throws(() => inferenceProvider(missing, store), /gpu-key/);
});

test("a Salad pod opens Salad's account, with its key, organization and project", () => {
  const store = () => new MemoryStore();
  const choice = inferenceChoice(
    settings({
      provider: "salad-pod",
      model: "qwen3-coder:30b",
      gpu: "RTX 4090 (24 GB)",
      hosts: "community",
    }),
    null,
  );
  assert.ok(onPod(choice) && choice.provider === "salad-pod");
  assert.deepEqual(choice.accounts, ["salad"]);
  // Salad's highest priority is its default, left out like Runpod's.
  assert.equal("priority" in choice, false);
  assert.deepEqual(choice.hosts, ["community"]);
  assert.deepEqual(parseInferenceChoice(JSON.stringify(choice)), choice);
  const inputs = {
    inference: JSON.stringify(choice),
    "salad-key": "sk",
    "salad-organization": "acme",
    "salad-project": "codeman",
  };
  assert.equal(inferenceProvider(new FakeRuntime({ inputs }), store).name, "salad pods");
  assert.deepEqual(gpuAccount(new FakeRuntime({ inputs }), "salad"), {
    key: "sk",
    organization: "acme",
    project: "codeman",
  });
  // Runpod's key does not open Salad's account.
  const runpod = new FakeRuntime({ inputs: { inference: inputs.inference, "gpu-key": "rk" } });
  assert.throws(() => inferenceProvider(runpod, store), /salad-key/);
  const { "salad-project": _, ...noProject } = inputs;
  assert.throws(
    () => inferenceProvider(new FakeRuntime({ inputs: noProject }), store),
    /The run's salad account needs `CODEMAN_SALAD_PROJECT`, which the workflow passes as `salad-project`/,
  );
  assert.equal(
    gpuProvider("salad", gpuAccount(new FakeRuntime({ inputs }), "salad")).name,
    "salad",
  );
  assert.throws(() => gpuProvider("salad", { key: "sk" }), /CODEMAN_SALAD_ORGANIZATION/);
  // The budgets name what a run on Salad lacks: its key, or a variable beside it.
  const accounts = providerAccounts(new FakeRuntime({ inputs: noProject }));
  assert.equal(accounts.missing("salad"), "CODEMAN_SALAD_PROJECT");
  assert.equal(providerAccounts(new FakeRuntime()).missing("salad"), "CODEMAN_SALAD_API_KEY");
  assert.equal(providerAccounts(new FakeRuntime({ inputs })).missing("salad"), undefined);
});

test("a pod's choice carries its Ollama settings, checked again when read", () => {
  const choice = inferenceChoice(
    settings({
      provider: "runpod-pod",
      model: "qwen3-coder:30b",
      gpu: "GPU A",
      ollama: { "num-parallel": "4" },
    }),
    null,
  );
  assert.deepEqual(choice.provider === "runpod-pod" && choice.ollama, { "num-parallel": "4" });
  assert.deepEqual(parseInferenceChoice(JSON.stringify(choice)), choice);
  const none = inferenceChoice(
    settings({ provider: "runpod-pod", model: "qwen3-coder:30b", gpu: "GPU A" }),
    null,
  );
  assert.equal("ollama" in none, false, "none without settings");
  for (const ollama of [{ host: "0.0.0.0" }, { "num-parallel": 4 }, ["num-parallel"], "x"]) {
    assert.throws(
      () => parseInferenceChoice(JSON.stringify({ ...choice, ollama })),
      /not a valid|cannot set/,
      JSON.stringify(ollama),
    );
  }
});

test("a vLLM pod's choice carries its vLLM settings, checked again when read", () => {
  const choice = inferenceChoice(
    settings({
      provider: "runpod-pod",
      engine: "vllm",
      model: "unsloth/Qwen3.8-27B-NVFP4",
      gpu: "GPU A",
      vllm: { "tool-call-parser": "qwen3_xml", "kv-cache-dtype": "fp8" },
    }),
    null,
    { parallel: 4 },
  );
  assert.equal(choice.provider === "runpod-pod" && choice.engine, "vllm");
  assert.deepEqual(choice.provider === "runpod-pod" && choice.vllm, {
    "tool-call-parser": "qwen3_xml",
    "kv-cache-dtype": "fp8",
  });
  assert.deepEqual(parseInferenceChoice(JSON.stringify(choice)), choice);
  for (const vllm of [
    { host: "0.0.0.0" },
    { "max-num-seqs": 4 },
    { "speculative-method": "mtp" },
    ["tool-call-parser"],
  ]) {
    assert.throws(
      () => parseInferenceChoice(JSON.stringify({ ...choice, vllm })),
      /not a valid|cannot set|needs/,
      JSON.stringify(vllm),
    );
  }
});

test("a pod's choice carries the most tasks its profile serves, for num-parallel", () => {
  const pod = settings({ provider: "runpod-pod", model: "qwen3-coder:30b", gpu: "GPU A" });
  const choice = inferenceChoice(pod, null, { profile: "parallel-tasks", parallel: 4 });
  assert.equal(choice.provider === "runpod-pod" && choice.parallel, 4);
  assert.deepEqual(parseInferenceChoice(JSON.stringify(choice)), choice);
  const openrouter = inferenceChoice(settings({ model: "a/b" }), null, { parallel: 4 });
  assert.equal("parallel" in openrouter, false, "only pods take it");
  for (const parallel of [0, 11, 2.5, "4"]) {
    assert.throws(
      () => parseInferenceChoice(JSON.stringify({ ...choice, parallel })),
      /not a valid/,
      JSON.stringify(parallel),
    );
  }
});

test("a pod's choice carries its group's generators, checked again when read", () => {
  const pod = settings({ provider: "runpod-pod", model: "qwen3-coder:30b", gpu: "GPU A" });
  const image = { kind: "image" as const, model: "black-forest-labs/FLUX.2-klein-4B" };
  const choice = inferenceChoice(pod, null, {
    generators: [{ ...image, profile: "painter" } as typeof image],
  });
  assert.deepEqual(choice.provider === "runpod-pod" && choice.generators, [image]);
  assert.deepEqual(parseInferenceChoice(JSON.stringify(choice)), choice);
  assert.equal("generators" in inferenceChoice(pod, null, { generators: [] }), false);
  // The kinds of the run's tools its own pod serves, which `open-key` asks that pod to prepare.
  const tool = (kind: "image" | "speech", shared: boolean) => ({
    kind,
    profile: kind,
    settings: pod,
    shared,
  });
  const served = inferenceChoice(pod, null, {
    generators: [image],
    tools: [tool("image", true), tool("image", true), tool("speech", true), tool("image", false)],
  });
  assert.deepEqual(served.provider === "runpod-pod" && served.toolKinds, ["image"]);
  assert.deepEqual(parseInferenceChoice(JSON.stringify(served)), served);
  assert.equal("toolKinds" in choice, false);
  assert.equal(
    "toolKinds" in
      inferenceChoice(pod, null, { generators: [image], tools: [tool("image", false)] }),
    false,
  );
  for (const generators of [[], [{ kind: "text", model: "a/b" }], [{ kind: "image" }], "x"]) {
    assert.throws(
      () => parseInferenceChoice(JSON.stringify({ ...choice, generators })),
      /not a valid/,
      JSON.stringify(generators),
    );
  }
});

test("a choice carries its tools' pods, one per pod, and what a media stage needs of them", () => {
  const file = parseSettings(
    [
      "model: openai/gpt-5",
      "profiles:",
      "  - name: sculptor",
      "    stages: [model-3d]",
      "    provider: runpod-pod",
      "    gpu: NVIDIA A40",
      "    model: stabilityai/TripoSR",
      "    kind: 3d",
      "    group: media",
      "  - name: drawer",
      "    stages: [model-3d, preview]",
      "    model: black-forest-labs/FLUX.2-klein-4B",
      "    kind: image",
      "    group: media",
    ].join("\n"),
  );
  assert.ok(file.ok);
  const resolved = resolveRun([{}, {}, file.value], { stage: "model-3d", tasks: 1 });
  assert.ok(resolved.ok, resolved.ok ? "" : resolved.error);
  const { settings: agent, tools } = resolved.value;
  const pool = { id: "acme", members: ["acme"] };
  const choice = inferenceChoice(agent, null, { tools, stage: "model-3d", pool });
  assert.equal(choice.provider, "openrouter");
  assert.deepEqual(
    choice.tools?.map(({ profiles, kinds }) => [profiles, kinds]),
    [
      [
        ["sculptor", "drawer"],
        ["3d", "image"],
      ],
    ],
    "one pod serves the group's two tools",
  );
  const pod = choice.tools?.[0]?.pod;
  assert.deepEqual(
    pod && {
      provider: pod.provider,
      model: pod.model,
      gpu: pod.gpu,
      profile: pod.profile,
      generatorsOnly: pod.generatorsOnly,
      generators: pod.generators,
      parallel: pod.parallel,
      pool: pod.pool,
      key: pod.concurrency?.key === tools[0]?.pod?.key,
      accounts: pod.accounts,
    },
    {
      provider: "runpod-pod",
      model: "stabilityai/TripoSR",
      gpu: "NVIDIA A40",
      profile: "sculptor",
      generatorsOnly: true,
      generators: [
        { kind: "3d", model: "stabilityai/TripoSR" },
        { kind: "image", model: "black-forest-labs/FLUX.2-klein-4B" },
      ],
      parallel: 1,
      pool,
      key: true,
      accounts: ["runpod"],
    },
  );
  assert.deepEqual(choice.toolsNeed, ["3d"], "the model-3d stage runs only with its tool's pod");
  assert.deepEqual(parseInferenceChoice(JSON.stringify(choice)), choice);
  // The preview needs no tool: its pod opens when it can.
  const preview = resolveRun([{}, {}, file.value], { stage: "preview", tasks: 1 });
  assert.ok(preview.ok);
  const optional = inferenceChoice(preview.value.settings, null, {
    tools: preview.value.tools,
    stage: "preview",
  });
  assert.equal(optional.tools?.length, 1);
  assert.equal(optional.toolsNeed, undefined);
  // Without tools, or for a run without an agent's tools, the choice is as before.
  assert.equal("tools" in inferenceChoice(agent, null, { stage: "model-3d" }), false);
  for (const tools of [
    [],
    [{ profiles: [], kinds: ["3d"], pod }],
    [{ profiles: ["sculptor"], kinds: ["text"], pod }],
    [{ profiles: ["sculptor"], kinds: ["3d"], pod: { ...pod, generators: undefined } }],
    [{ profiles: ["sculptor"], kinds: ["3d"], pod: { ...pod, tools: choice.tools } }],
    [{ profiles: ["sculptor"], kinds: ["3d"], pod: { ...pod, generatorsOnly: false } }],
    [{ profiles: ["sculptor"], kinds: ["3d"], pod: { provider: "openrouter" } }],
  ]) {
    assert.throws(
      () => parseInferenceChoice(JSON.stringify({ ...choice, tools })),
      /not a valid/,
      JSON.stringify(tools),
    );
  }
  assert.throws(
    () => parseInferenceChoice(JSON.stringify({ ...choice, toolsNeed: ["text"] })),
    /not a valid/,
  );
  for (const toolKinds of [[], ["text"], "image"]) {
    assert.throws(
      () => parseInferenceChoice(JSON.stringify({ ...choice, toolKinds })),
      /not a valid/,
      JSON.stringify(toolKinds),
    );
  }
});

test("a choice carries the pool its organization agrees on, and a pod's its batch", () => {
  const pod = settings({ provider: "runpod-pod", model: "qwen3-coder:30b", gpu: "GPU A" });
  const pool = { id: "a+b", members: ["a", "b"] };
  const choice = inferenceChoice(pod, null, { pool, batch: "300-1-0" });
  assert.deepEqual(choice.pool, pool);
  assert.equal(choice.provider === "runpod-pod" && choice.batch, "300-1-0");
  assert.deepEqual(parseInferenceChoice(JSON.stringify(choice)), choice);
  assert.deepEqual(choicePool(choice, "B"), pool);
  assert.throws(() => choicePool(choice, "c"), /pool a\+b, without c/);
  // Older choices name no pool: the organization alone.
  const older = inferenceChoice(settings({ model: "a/b" }), null);
  assert.equal("pool" in older, false);
  assert.deepEqual(choicePool(older, "A"), { id: "a", members: ["a"] });
  const openrouter = inferenceChoice(settings({ model: "a/b" }), null, { pool, batch: "1-1-1" });
  assert.equal("batch" in openrouter, false, "only pods take a batch");
  for (const wrong of [
    { pool: { id: "b+a", members: ["a"] } },
    { pool: { id: "a+b", members: ["c"] } },
    { pool: { id: "a+b", members: [] } },
    { pool: { id: "a+b", members: ["A"] } },
    { pool: "a+b" },
    { batch: "x" },
    { batch: 3 },
  ]) {
    assert.throws(
      () => parseInferenceChoice(JSON.stringify({ ...choice, ...wrong })),
      /not a valid/,
      JSON.stringify(wrong),
    );
  }
});

test("a vLLM pod's choice reaches its pod: the vLLM image, its settings and max-num-seqs", async () => {
  const choice = inferenceChoice(
    settings({
      provider: "runpod-pod",
      engine: "vllm",
      model: "unsloth/Qwen3.8-27B-NVFP4",
      gpu: "GPU-A",
      vllm: { "tool-call-parser": "qwen3_xml" },
    }),
    null,
    { parallel: 3 },
  );
  if (choice.provider !== "runpod-pod") throw new Error("a pod's choice");
  const gpu = new FakeGpu();
  const gateways = new FakeGateways(gpu, { real: true });
  try {
    const provider = selfHosted(
      choice,
      { owner: "o", name: "r" },
      {
        account: { key: "k" },
        image: "ghcr.io/o/codeman-vllm@sha256:2",
        usage: "",
        store: () => new MemoryStore(),
        gpu,
        fetch: gateways.fetch,
        hub: { model: async (id) => ({ id, weightsBytes: 1e9 }), vision: async () => false },
        releases: fakeReleases(),
      },
    );
    await provider.open(
      { task: "7", runId: "300", limit: 1, reservationMs: 2 * 3_600_000 },
      new FakeRuntime(),
    );
    assert.equal(
      gpu.created[0]?.env.CODEMAN_VLLM,
      '{"max-num-seqs":"3","tool-call-parser":"qwen3_xml"}',
    );
    assert.equal(gpu.created[0]?.env.CODEMAN_ENGINE, "vllm");
  } finally {
    gateways.close();
  }
  // The `pod-image` input is Ollama's: a vLLM run takes the pinned vLLM image, or none yet.
  const runtime = new FakeRuntime({
    inputs: { inference: JSON.stringify(choice), "gpu-key": "rk", "pod-image": "x@sha256:1" },
  });
  if (podImage("vllm") === "") {
    await assert.rejects(
      inferenceProvider(runtime, () => new MemoryStore()).open(
        { task: "7", runId: "300", limit: 1, reservationMs: 2 * 3_600_000 },
        new FakeRuntime(),
      ),
      /pins no vLLM pod image yet/,
    );
  }
});

test("a pod's choice carries its kinds of host and its priority, only when not the defaults", () => {
  const pod = (layer: Partial<Settings>) =>
    inferenceChoice(
      settings({ provider: "runpod-pod", model: "qwen3-coder:30b", gpu: "GPU A", ...layer }),
      null,
    );
  const plain = pod({ hosts: "secure", priority: "on-demand" });
  assert.equal("hosts" in plain, false);
  assert.equal("priority" in plain, false);
  const community = pod({ hosts: "community,secure" });
  assert.ok(community.provider === "runpod-pod");
  assert.deepEqual(community.hosts, ["community", "secure"]);
  assert.deepEqual(parseInferenceChoice(JSON.stringify(community)), community);
  for (const hosts of [[], ["secure", "secure"], ["datacenter"], "secure"]) {
    assert.throws(
      () => parseInferenceChoice(JSON.stringify({ ...community, hosts })),
      /not a valid choice/,
      JSON.stringify(hosts),
    );
  }
  assert.throws(
    () => parseInferenceChoice(JSON.stringify({ ...community, priority: "spot" })),
    /not a valid choice/,
  );
});

test("a pod's fit margin reaches its pod: 0 gives it the cached context as it is", async () => {
  const model = "unsloth/Qwen3.8-27B-NVFP4";
  const image = "ghcr.io/o/codeman-vllm@sha256:2";
  const choice = inferenceChoice(
    settings({
      provider: "runpod-pod",
      engine: "vllm",
      model,
      gpu: "GPU-A",
      vllm: { "tool-call-parser": "qwen3_xml" },
      "fit-margin": 0,
    }),
    null,
    { parallel: 3 },
  );
  if (choice.provider !== "runpod-pod") throw new Error("a pod's choice");
  const store = new MemoryStore();
  const values = { "max-num-seqs": "3", "tool-call-parser": "qwen3_xml" };
  const key = fitKey({ model, gpuType: "GPU-A", image, ollama: {}, engine: vllm, vllm: values });
  await store.write([
    {
      op: "set",
      path: LAYOUT.context(key),
      fields: { contextLength: 131200, modelContextLength: 262144 },
    },
  ]);
  const gpu = new FakeGpu();
  const gateways = new FakeGateways(gpu, { real: true });
  try {
    const provider = selfHosted(
      choice,
      { owner: "o", name: "r" },
      {
        account: { key: "k" },
        image,
        usage: "",
        store: () => store,
        gpu,
        fetch: gateways.fetch,
        hub: { model: async (id) => ({ id, weightsBytes: 1e9 }), vision: async () => false },
        releases: fakeReleases(),
      },
    );
    await provider.open(
      { task: "7", runId: "300", limit: 1, reservationMs: 2 * 3_600_000 },
      new FakeRuntime(),
    );
    assert.equal(gpu.created[0]?.env.CODEMAN_FIT, '{"contextLength":131200}');
  } finally {
    gateways.close();
  }
});

test("a pod's choice carries its fit margin, only when not the default", () => {
  const pod = (layer: Partial<Settings>) =>
    inferenceChoice(
      settings({ provider: "salad-pod", model: "qwen3-coder:30b", gpu: "GPU A", ...layer }),
      null,
    );
  assert.equal("fitMargin" in pod({}), false);
  assert.equal("fitMargin" in pod({ "fit-margin": 10 }), false);
  const none = pod({ "fit-margin": 0 });
  assert.ok(none.provider === "salad-pod");
  assert.equal(none.fitMargin, 0);
  assert.deepEqual(parseInferenceChoice(JSON.stringify(none)), none);
  for (const fitMargin of [-1, 51, 12.5, "20"]) {
    assert.throws(
      () => parseInferenceChoice(JSON.stringify({ ...none, fitMargin })),
      /not a valid choice/,
      JSON.stringify(fitMargin),
    );
  }
});

test("a pod's choice carries `warm-pods: in-order`, and not the default", () => {
  const pod = (warmPods?: "first" | "in-order") =>
    inferenceChoice(
      settings({ provider: "runpod-pod", model: "qwen3-coder:30b", gpu: "GPU A" }),
      null,
      warmPods ? { warmPods } : {},
    );
  assert.equal("warmPods" in pod(), false);
  assert.equal("warmPods" in pod("first"), false);
  const inOrder = pod("in-order");
  assert.ok(inOrder.provider === "runpod-pod");
  assert.equal(inOrder.warmPods, "in-order");
  assert.deepEqual(parseInferenceChoice(JSON.stringify(inOrder)), inOrder);
  for (const warmPods of ["first", "last", true]) {
    assert.throws(
      () => parseInferenceChoice(JSON.stringify({ ...inOrder, warmPods })),
      /not a valid choice/,
      JSON.stringify(warmPods),
    );
  }
  // Off a pod, the choice leaves it out.
  const openrouter = inferenceChoice(settings({ model: "a/b" }), null, { warmPods: "in-order" });
  assert.equal("warmPods" in openrouter, false);
});
