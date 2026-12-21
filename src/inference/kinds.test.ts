import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { parseSettings, resolveRun, type SettingsLayer } from "../settings.ts";
import type { HubFacts } from "./huggingface.ts";
import {
  DIFFUSERS_KINDS,
  inferKind,
  inferKinds,
  type KindSources,
  Kinds,
  TASK_KINDS,
} from "./kinds.ts";
import type { ModelRecord } from "./openrouter.ts";

/** What each source knows, by model; anything else it does not. Each call is counted. */
function sources(known: {
  ollama?: Record<string, string[]>;
  hub?: Record<string, HubFacts>;
  configs?: Record<string, Record<string, unknown>>;
  openrouter?: Record<string, ModelRecord>;
}): KindSources & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    ollama: {
      capabilities: async (name) => {
        calls.push(`ollama ${name}`);
        return known.ollama?.[name] ?? { unknown: "Ollama's registry answered 404." };
      },
    },
    hub: {
      facts: async (id) => {
        calls.push(`hub ${id}`);
        const facts = known.hub?.[id];
        if (!facts) throw new Error(`Hugging Face has no public model \`${id}\`.`);
        return facts;
      },
      config: async (id) => {
        calls.push(`config ${id}`);
        const config = known.configs?.[id];
        if (!config) throw new Error("Hugging Face answered 404.");
        return config;
      },
    },
    openrouter: {
      model: async (id) => {
        calls.push(`openrouter ${id}`);
        const record = known.openrouter?.[id];
        if (!record) throw new Error(`OpenRouter has no model \`${id}\`.`);
        return record;
      },
    },
  };
}

const pod = (model: string, engine?: string) => ({
  provider: "runpod-pod" as const,
  model,
  ...(engine ? { engine } : {}),
});

/** The Hub's facts of the models recorded in docs/web/hugging-face/. */
const HUB: Record<string, HubFacts> = {
  "black-forest-labs/FLUX.2-klein-4B": {
    tags: ["diffusers", "diffusers:Flux2KleinPipeline"],
    pipelineTag: "image-to-image",
  },
  "Wan-AI/Wan2.2-TI2V-5B-Diffusers": {
    tags: ["diffusers:WanPipeline"],
    pipelineTag: "text-to-video",
  },
  "ACE-Step/acestep-v15-xl-turbo-diffusers": {
    tags: ["diffusers:AceStepPipeline"],
    pipelineTag: "text-to-audio",
  },
  "Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice": { tags: [], pipelineTag: "text-to-speech" },
  "stabilityai/TripoSR": { tags: [], pipelineTag: "image-to-3d" },
  "Qwen/Qwen2.5-0.5B-Instruct": { tags: ["transformers"], pipelineTag: "text-generation" },
  "unsloth/Qwen3.8-27B-NVFP4": { tags: [] },
  "someone/sound": { tags: ["diffusers:SoundPipeline"], pipelineTag: "text-to-audio" },
};

describe("on a pod", () => {
  test("Ollama's capabilities come first", async () => {
    const known = sources({
      ollama: {
        "qwen3-coder:30b": ["completion", "tools"],
        "x/z-image-turbo": ["image"],
        phonon: ["speech"],
      },
    });
    assert.deepEqual(await inferKind(pod("qwen3-coder:30b"), known), {
      ok: true,
      kind: "text",
      source: "Ollama lists its capabilities `completion`, `tools`",
    });
    assert.equal((await inferKind(pod("x/z-image-turbo"), known)).ok && "image", "image");
    const speech = await inferKind(pod("phonon"), known);
    assert.ok(speech.ok && speech.kind === "speech");
    assert.deepEqual(known.calls, [
      "ollama qwen3-coder:30b",
      "ollama x/z-image-turbo",
      "ollama phonon",
    ]);
  });

  test("then the Hub's diffusers class, before its task", async () => {
    const known = sources({ hub: HUB });
    const image = await inferKind(pod("black-forest-labs/FLUX.2-klein-4B"), known);
    assert.deepEqual(image, {
      ok: true,
      kind: "image",
      source: "the Hub's diffusers class `Flux2KleinPipeline`",
    });
    const music = await inferKind(pod("ACE-Step/acestep-v15-xl-turbo-diffusers"), known);
    assert.ok(music.ok && music.kind === "music", "a class, where the task says no kind");
    const video = await inferKind(pod("Wan-AI/Wan2.2-TI2V-5B-Diffusers"), known);
    assert.ok(video.ok && video.kind === "video");
    assert.deepEqual(known.calls.slice(0, 2), [
      "ollama black-forest-labs/FLUX.2-klein-4B",
      "hub black-forest-labs/FLUX.2-klein-4B",
    ]);
  });

  test("then the Hub's task", async () => {
    const known = sources({ hub: HUB });
    for (const [model, kind] of [
      ["Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice", "speech"],
      ["stabilityai/TripoSR", "3d"],
      ["Qwen/Qwen2.5-0.5B-Instruct", "text"],
    ] as const) {
      const inferred = await inferKind(pod(model, "vllm"), known);
      assert.ok(inferred.ok && inferred.kind === kind, model);
      assert.ok(inferred.ok && inferred.source.startsWith("the Hub's task"));
    }
    assert.ok(
      known.calls.every((call) => !call.startsWith("ollama")),
      "vLLM serves Hugging Face models, which Ollama's registry would not know",
    );
  });

  test("then config.json's architectures", async () => {
    const known = sources({
      hub: HUB,
      configs: {
        "unsloth/Qwen3.8-27B-NVFP4": { architectures: ["Qwen3_5ForConditionalGeneration"] },
      },
    });
    assert.deepEqual(await inferKind(pod("unsloth/Qwen3.8-27B-NVFP4", "vllm"), known), {
      ok: true,
      kind: "text",
      source: "its architectures `Qwen3_5ForConditionalGeneration`",
    });
  });

  test("a model with two kinds needs `kind`", async () => {
    const inferred = await inferKind(
      pod("omni:latest"),
      sources({ ollama: { "omni:latest": ["completion", "image", "vision"] } }),
    );
    assert.deepEqual(inferred, {
      ok: false,
      error:
        "`omni:latest` has more than one kind, `text`, `image` (Ollama lists its capabilities `completion`, `image`, `vision`): set its profile's `kind` to the one it serves.",
    });
  });

  test("an unknown model needs `kind`, and the error says what each source said", async () => {
    const known = sources({ hub: HUB, configs: { "someone/sound": { architectures: ["Sound"] } } });
    const sound = await inferKind(pod("someone/sound"), known);
    assert.deepEqual(sound, {
      ok: false,
      error:
        "Codeman cannot infer the kind of `someone/sound` (Ollama's registry answered 404.; Codeman knows no kind of the diffusers class `SoundPipeline`; the task `text-to-audio` is no kind; its architectures `Sound` are no language model's): set its profile's `kind`, one of `text`, `image`, `video`, `speech`, `music`, `3d`.",
    });
    const missing = await inferKind(pod("nobody/nothing", "vllm"), known);
    assert.ok(!missing.ok && missing.error.includes("Hugging Face has no public model"));
    const local = await inferKind(pod("mystery:7b"), sources({}));
    assert.ok(!local.ok && local.error.includes("it is not a Hugging Face model ID"));
  });

  test("the tables only name kinds the Hub's classes and tasks give", () => {
    assert.equal(DIFFUSERS_KINDS.Flux2KleinPipeline, "image");
    assert.equal(TASK_KINDS["text-to-audio"], undefined, "music or sound: not said");
    assert.equal(TASK_KINDS["any-to-any"], undefined, "more than one kind");
  });
});

describe("on OpenRouter", () => {
  const record = (endpoints: string[], outputModalities = ["text"]): ModelRecord => ({
    outputModalities,
    endpoints,
  });
  const known = sources({
    openrouter: {
      "deepseek/deepseek-v4.1-flash": record(["/api/v1/chat/completions"]),
      "bytedance-seed/seedream-4.5": record(["/api/v1/images"], ["image"]),
      "google/veo-4": record(["/api/v1/videos"], ["video"]),
      "openai/gpt-tts": record(["/api/v1/audio/speech"], ["speech"]),
      "google/gemini-image": record(
        ["/api/v1/chat/completions", "/api/v1/images"],
        ["text", "image"],
      ),
      "google/lyria-3-clip-preview": record(["/api/v1/chat/completions"], ["audio"]),
      "openai/text-embedding": record(["/api/v1/embeddings"], ["embeddings"]),
    },
  });
  const openrouter = (model: string) => inferKind({ provider: "openrouter", model }, known);

  test("from the model's record: its APIs, and chat completions with text", async () => {
    for (const [model, kind] of [
      ["deepseek/deepseek-v4.1-flash", "text"],
      ["bytedance-seed/seedream-4.5", "image"],
      ["google/veo-4", "video"],
      ["openai/gpt-tts", "speech"],
    ] as const) {
      const inferred = await openrouter(model);
      assert.deepEqual(inferred, {
        ok: true,
        kind,
        source: "OpenRouter's record of its endpoints",
      });
    }
  });

  test("a model with two kinds, or audio only, or no record, needs something else", async () => {
    const two = await openrouter("google/gemini-image");
    assert.ok(!two.ok && /has more than one kind, `text`, `image`/.test(two.error));
    assert.deepEqual(await openrouter("google/lyria-3-clip-preview"), {
      ok: false,
      error:
        "`google/lyria-3-clip-preview` makes audio only through OpenRouter's chat completions, which Codeman does not use for music: run music on a pod.",
    });
    const embedding = await openrouter("openai/text-embedding");
    assert.ok(
      !embedding.ok && embedding.error.includes("lists no API Codeman uses: /api/v1/embeddings"),
    );
    const missing = await openrouter("nobody/nothing");
    assert.ok(!missing.ok && missing.error.includes("OpenRouter has no model `nobody/nothing`"));
  });

  test("Serverless serves language models only, and reads nothing", async () => {
    const none = sources({});
    assert.deepEqual(
      await inferKind({ provider: "runpod-serverless", model: "Qwen/Qwen3-8B" }, none),
      { ok: true, kind: "text", source: "`runpod-serverless` serves language models only" },
    );
    assert.deepEqual(none.calls, []);
  });
});

describe("the profiles' kinds", () => {
  const parse = (lines: string[]): SettingsLayer[] => {
    const parsed = parseSettings(lines.join("\n"));
    assert.ok(parsed.ok, parsed.ok ? "" : parsed.error);
    return [{}, {}, parsed.ok ? parsed.value : {}];
  };
  const example = [
    "model: openai/gpt-5",
    "profiles:",
    "  - name: director",
    "    stages: [image, preview]",
    "    provider: runpod-pod",
    "    gpu: NVIDIA RTX 4090",
    "    model: qwen3-coder:30b",
    "    group: studio",
    "  - name: painter",
    "    stages: [image, preview]",
    "    model: black-forest-labs/FLUX.2-klein-4B",
    "    group: studio",
    "  - name: writer",
    "    stages: [design]",
    "    model: deepseek/deepseek-v4.1-flash",
    "    group: atelier",
    "  - name: illustrator",
    "    stages: [design]",
    "    model: bytedance-seed/seedream-4.5",
    "    group: atelier",
    "  - name: second-writer",
    "    stages: [web]",
    "    model: deepseek/deepseek-v4.1-flash",
  ];
  const known = () =>
    sources({
      ollama: { "qwen3-coder:30b": ["completion", "tools"] },
      hub: HUB,
      openrouter: {
        "deepseek/deepseek-v4.1-flash": {
          outputModalities: ["text"],
          endpoints: ["/api/v1/chat/completions"],
        },
        "bytedance-seed/seedream-4.5": {
          outputModalities: ["image"],
          endpoints: ["/api/v1/images"],
        },
      },
    });

  test("fill in each profile's kind, reading each model once, and decide the agent and its tools", async () => {
    const reads = known();
    const filled = await inferKinds(parse(example), reads);
    assert.ok(filled.ok, filled.ok ? "" : filled.error);
    const layers = filled.ok ? filled.value : [];
    assert.deepEqual(
      layers[2]?.profiles?.map(({ name, kind }) => [name, kind]),
      [
        ["director", "text"],
        ["painter", "image"],
        ["writer", "text"],
        ["illustrator", "image"],
        ["second-writer", "text"],
      ],
    );
    assert.equal(
      reads.calls.filter((call) => call === "openrouter deepseek/deepseek-v4.1-flash").length,
      1,
    );
    const image = resolveRun(layers, { stage: "image", tasks: 1 });
    assert.ok(image.ok, image.ok ? "" : image.error);
    assert.deepEqual(
      image.ok && [
        image.value.profile,
        image.value.tools.map(({ kind, profile }) => [kind, profile]),
      ],
      ["director", [["image", "painter"]]],
    );
    const design = resolveRun(layers, { stage: "design", tasks: 1 });
    assert.deepEqual(
      design.ok && [design.value.profile, design.value.tools.map(({ profile }) => profile)],
      ["writer", ["illustrator"]],
    );
  });

  test("a declared kind is not read", async () => {
    const reads = known();
    const lines = example.flatMap((line) =>
      line === "    model: black-forest-labs/FLUX.2-klein-4B" ? [line, "    kind: image"] : [line],
    );
    const filled = await inferKinds(parse(lines), reads);
    assert.ok(filled.ok, filled.ok ? "" : filled.error);
    assert.ok(!reads.calls.some((call) => call.includes("FLUX")));
  });

  test("an error names the profile, and the kinds bring the settings' checks", async () => {
    const unknown = await inferKinds(
      parse([
        "profiles:",
        "  - name: mystery",
        "    provider: runpod-pod",
        "    gpu: NVIDIA RTX 4090",
        "    model: mystery:7b",
      ]),
      known(),
    );
    assert.ok(
      !unknown.ok &&
        unknown.error.startsWith(
          "Profile `mystery`: Codeman cannot infer the kind of `mystery:7b`",
        ),
    );
    // Once inferred, an OpenRouter image model outside its agent's group is a settings error.
    const ungrouped = await inferKinds(
      parse([
        "model: deepseek/deepseek-v4.1-flash",
        "profiles:",
        "  - name: illustrator",
        "    model: bytedance-seed/seedream-4.5",
      ]),
      known(),
    );
    assert.deepEqual(ungrouped, {
      ok: false,
      error:
        "Profile `illustrator` is an `image` generator on OpenRouter, so it needs the `group` of the agent profiles of its stages, on OpenRouter too: the run's one task key pays for both.",
    });
  });

  test("a job reads only the profiles its stages need, and each model once", async () => {
    const reads = known();
    const kinds = new Kinds(reads);
    const layers = parse(example);
    // The video stage: no profile serves it, so nothing is read.
    const none = await kinds.fill(layers, ["video"]);
    assert.ok(none.ok, none.ok ? "" : none.error);
    assert.deepEqual(reads.calls, []);
    // The design stage: its two profiles, on OpenRouter.
    const design = await kinds.fill(layers, ["design"]);
    assert.ok(design.ok, design.ok ? "" : design.error);
    assert.deepEqual(reads.calls, [
      "openrouter deepseek/deepseek-v4.1-flash",
      "openrouter bytedance-seed/seedream-4.5",
    ]);
    assert.deepEqual(
      design.ok && design.value[2]?.profiles?.map(({ name, kind }) => [name, kind]),
      [
        ["director", undefined],
        ["painter", undefined],
        ["writer", "text"],
        ["illustrator", "image"],
        ["second-writer", undefined],
      ],
    );
    // The web stage's model was read for design already.
    const web = await kinds.fill(design.ok ? design.value : layers, ["web"]);
    assert.ok(web.ok, web.ok ? "" : web.error);
    assert.equal(reads.calls.length, 2);
  });

  test("on a pod, the other profiles of a group are read with the one a stage needs", async () => {
    const reads = known();
    const lines = example.map((line) =>
      line === "    stages: [image, preview]" ? "    stages: [image]" : line,
    );
    // Only the director serves the preview stage, but its pod serves the painter's model too.
    const layers = parse([...lines.slice(0, 3), "    stages: [image, preview]", ...lines.slice(4)]);
    const filled = await new Kinds(reads).fill(layers, ["preview"]);
    assert.ok(filled.ok, filled.ok ? "" : filled.error);
    assert.deepEqual(reads.calls, [
      "ollama qwen3-coder:30b",
      "ollama black-forest-labs/FLUX.2-klein-4B",
      "hub black-forest-labs/FLUX.2-klein-4B",
    ]);
  });

  test("a generator listed first never takes the agent's seat", async () => {
    const layers = parse([
      "profiles:",
      "  - name: painter",
      "    stages: [image]",
      "    provider: runpod-pod",
      "    gpu: NVIDIA RTX 4090",
      "    model: black-forest-labs/FLUX.2-klein-4B",
      "  - name: director",
      "    stages: [image]",
      "    provider: runpod-pod",
      "    gpu: NVIDIA RTX 4090",
      "    model: qwen3-coder:30b",
    ]);
    // Without its kind, the painter would serve the agent.
    const unread = resolveRun(layers, { stage: "image", tasks: 1 });
    assert.equal(unread.ok && unread.value.profile, "painter");
    const filled = await new Kinds(known()).fill(layers, ["image"]);
    assert.ok(filled.ok, filled.ok ? "" : filled.error);
    const run = resolveRun(filled.ok ? filled.value : [], { stage: "image", tasks: 1 });
    assert.deepEqual(run.ok && [run.value.profile, run.value.tools.map(({ profile }) => profile)], [
      "director",
      ["painter"],
    ]);
  });

  test("a lookup that fails is an error naming the profile, which asks for its kind", async () => {
    const reads = known();
    reads.openrouter.model = async () => {
      throw new Error(
        "OpenRouter's catalog could not be read (The operation was aborted due to timeout).",
      );
    };
    const filled = await new Kinds(reads).fill(parse(example), ["design"]);
    assert.deepEqual(filled, {
      ok: false,
      error:
        "Profile `writer`: Codeman cannot infer the kind of `deepseek/deepseek-v4.1-flash` (OpenRouter's catalog could not be read (The operation was aborted due to timeout).): set its profile's `kind`, one of `text`, `image`, `video`, `speech`, `music`, `3d`.",
    });
  });
});
