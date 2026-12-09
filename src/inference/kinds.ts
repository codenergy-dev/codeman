import type { Parsed } from "../output.ts";
import {
  KINDS,
  type Kind,
  type Profile,
  profileSettings,
  type Settings,
  type SettingsLayer,
  withKinds,
} from "../settings.ts";
import type { KindHub } from "./huggingface.ts";
import type { OllamaCapabilities } from "./ollama-registry.ts";
import type { OpenRouterModels } from "./openrouter.ts";
import { isPodProvider } from "./providers.ts";
import { isHuggingFaceId } from "./vllm.ts";

/**
 * Where a model's kind is read (decision 3 of the plan for generators): Ollama's registry, the
 * Hugging Face Hub and OpenRouter's catalog. Each is a public, read-only source.
 */
export interface KindSources {
  ollama: OllamaCapabilities;
  hub: KindHub;
  openrouter: OpenRouterModels;
}

/**
 * The diffusers pipelines whose kind Codeman knows, by the class the Hub tags a model with
 * (`diffusers:<class>`), from the models recorded in docs/web/hugging-face/. A class it does not
 * know says nothing, and the model's task is read next.
 */
export const DIFFUSERS_KINDS: Readonly<Record<string, Kind>> = {
  Flux2KleinPipeline: "image",
  ZImagePipeline: "image",
  WanPipeline: "video",
  WanImageToVideoPipeline: "video",
  Kandinsky5T2VPipeline: "video",
  AceStepPipeline: "music",
};

/**
 * The kind of each of the Hub's tasks, its `pipeline_tag`, that is one
 * (docs/web/hugging-face/huggingface-js-packages-tasks-src-pipelines-ts-at-9e6a8fa.md).
 * `text-to-audio` is not: it may be music or sound.
 */
export const TASK_KINDS: Readonly<Record<string, Kind>> = {
  "text-generation": "text",
  "image-text-to-text": "text",
  "text-to-image": "image",
  "image-to-image": "image",
  "image-text-to-image": "image",
  "text-to-video": "video",
  "image-to-video": "video",
  "image-text-to-video": "video",
  "text-to-speech": "speech",
  "text-to-3d": "3d",
  "image-to-3d": "3d",
};

/** The kind of each of Ollama's capabilities that is one (`types/model/capability.go`). */
const OLLAMA_KINDS: Readonly<Record<string, Kind>> = {
  completion: "text",
  image: "image",
  speech: "speech",
};

/** The language models' classes in a `config.json`'s `architectures`, as transformers names them. */
const TEXT_ARCHITECTURE = /For(?:CausalLM|ConditionalGeneration)$/;

/** OpenRouter's generation APIs, by the path its records list in `endpoints`, and their kinds. */
const OPENROUTER_ENDPOINTS: readonly (readonly [string, Kind])[] = [
  ["/api/v1/images", "image"],
  ["/api/v1/videos", "video"],
  ["/api/v1/audio/speech", "speech"],
];
const CHAT = "/api/v1/chat/completions";

/** A model's kind, with what said it, or why it needs a `kind` in its profile. */
export type Inference = { ok: true; kind: Kind; source: string } | { ok: false; error: string };

/** What one source says: the kinds it gives, or why it gives none. */
type Said = { kinds: Kind[]; source: string } | { silent: string };

/**
 * A model's kind, from what serves it (decision 3): on `openrouter`, its record; on a pod, in
 * this order, Ollama's capabilities, the Hub's diffusers class, its task, then its
 * `config.json`'s `architectures`. The first source that gives kinds decides. None, or more than
 * one kind, is an error that asks for `kind`. Never throws.
 */
export async function inferKind(
  settings: Pick<Settings, "provider" | "model" | "engine">,
  sources: KindSources,
): Promise<Inference> {
  const { provider, model } = settings;
  const said: Said[] = [];
  if (provider === "openrouter") {
    said.push(await fromOpenRouter(model, sources.openrouter));
  } else if (isPodProvider(provider)) {
    // vLLM serves Hugging Face models only; Ollama's registry would not know them.
    if (settings.engine !== "vllm") said.push(await fromOllama(model, sources.ollama));
    if (!said.some((one) => "kinds" in one)) {
      if (isHuggingFaceId(model)) {
        said.push(...(await fromHub(model, sources.hub)));
      } else {
        said.push({ silent: "it is not a Hugging Face model ID" });
      }
    }
  } else {
    return { ok: true, kind: "text", source: `\`${provider}\` serves language models only` };
  }
  const first = said.find((one) => "kinds" in one);
  if (first && "kinds" in first) {
    const [kind, ...others] = [...new Set(first.kinds)];
    if (kind !== undefined && others.length === 0) {
      return { ok: true, kind, source: first.source };
    }
    return {
      ok: false,
      error: `\`${model}\` has more than one kind, ${list(first.kinds)} (${first.source}): set its profile's \`kind\` to the one it serves.`,
    };
  }
  const audioOnly = said.find((one) => "silent" in one && one.silent === AUDIO_ONLY);
  if (audioOnly) {
    return {
      ok: false,
      error: `\`${model}\` makes audio only through OpenRouter's chat completions, which Codeman does not use for music: run music on a pod.`,
    };
  }
  const why = said.map((one) => ("silent" in one ? one.silent : "")).filter(Boolean);
  return {
    ok: false,
    error: `Codeman cannot infer the kind of \`${model}\`${why.length > 0 ? ` (${why.join("; ")})` : ""}: set its profile's \`kind\`, one of ${list(KINDS)}.`,
  };
}

/**
 * How long each request that reads a model's kind may take. A source that does not answer in
 * time says nothing, and the profile then needs its `kind`: a run never guesses one.
 */
export const KIND_TIMEOUT_MS = 10_000;

/**
 * A job's reader of its profiles' kinds (decision 3 of the plan for generators): it reads only the
 * profiles a resolution needs, in the list's order, and each model at most once, whichever
 * profiles and stages name it.
 */
export class Kinds {
  readonly #sources: KindSources;
  readonly #read = new Map<string, Promise<Inference>>();

  constructor(sources: KindSources) {
    this.#sources = sources;
  }

  /**
   * `layers`, as `resolveRun` takes them, with the kind filled in of each profile that declares
   * none and may serve one of `stages`: its `stages` condition, when it has one, names one of
   * them. Its count conditions are not read, since a batch or a team may take any count. On a
   * pod, the other profiles of its group are read too, since one pod serves them all. Every
   * profile when `stages` is undefined. An error names the profile whose kind cannot be inferred.
   *
   * A profile it leaves without a kind does not serve these stages, so `resolveRun` never puts it
   * in their agent's seat.
   */
  async fill(
    layers: readonly SettingsLayer[],
    stages?: readonly string[],
  ): Promise<Parsed<SettingsLayer[]>> {
    const profiles = profileSettings(layers);
    if (!profiles.ok) return profiles;
    const serves = ({ conditions }: Profile) =>
      stages === undefined ||
      conditions.stages === undefined ||
      conditions.stages.some((stage) => stages.includes(stage));
    const podGroups = new Set(
      profiles.value.flatMap(({ profile, settings }) =>
        serves(profile) && profile.group !== undefined && isPodProvider(settings.provider)
          ? [profile.group]
          : [],
      ),
    );
    const kinds = new Map<string, Kind>();
    for (const { profile, settings } of profiles.value) {
      if (profile.kind !== undefined) continue;
      if (!serves(profile) && !(profile.group !== undefined && podGroups.has(profile.group))) {
        continue;
      }
      const inferred = await this.#infer(settings);
      if (!inferred.ok)
        return { ok: false, error: `Profile \`${profile.name}\`: ${inferred.error}` };
      kinds.set(profile.name, inferred.kind);
    }
    if (kinds.size === 0) return { ok: true, value: [...layers] };
    const filled = withKinds(layers, kinds);
    // The kinds bring their own checks, such as an OpenRouter generator outside its agent's group.
    const checked = profileSettings(filled);
    return checked.ok ? { ok: true, value: filled } : checked;
  }

  #infer(settings: Settings): Promise<Inference> {
    const key = JSON.stringify([settings.provider, settings.engine ?? null, settings.model]);
    const inference = this.#read.get(key) ?? inferKind(settings, this.#sources);
    this.#read.set(key, inference);
    return inference;
  }
}

/**
 * The layers with the kind of every profile that declares none, inferred from its model; an
 * error, naming the profile, when one cannot be. A model is read once, whichever profiles name
 * it. The kinds then decide which profiles serve the agent and which its tools (`resolveRun`).
 */
export function inferKinds(
  layers: readonly SettingsLayer[],
  sources: KindSources,
): Promise<Parsed<SettingsLayer[]>> {
  return new Kinds(sources).fill(layers);
}

/** Why OpenRouter's record gives no kind of a model that makes only audio (decision 13). */
const AUDIO_ONLY = "its record lists only audio output, through chat completions";

async function fromOpenRouter(model: string, catalog: OpenRouterModels): Promise<Said> {
  let record: Awaited<ReturnType<OpenRouterModels["model"]>>;
  try {
    record = await catalog.model(model);
  } catch (error) {
    return { silent: error instanceof Error ? error.message : String(error) };
  }
  const serves = (path: string) =>
    record.endpoints.some((endpoint) => endpoint === path || endpoint.startsWith(`${path}/`));
  const kinds = OPENROUTER_ENDPOINTS.filter(([path]) => serves(path)).map(([, kind]) => kind);
  if (serves(CHAT) && record.outputModalities.includes("text")) kinds.unshift("text");
  if (kinds.length > 0) return { kinds, source: "OpenRouter's record of its endpoints" };
  if (record.outputModalities.includes("audio")) return { silent: AUDIO_ONLY };
  return {
    silent: `OpenRouter's record lists no API Codeman uses: ${record.endpoints.join(", ") || "none"}`,
  };
}

async function fromOllama(model: string, ollama: OllamaCapabilities): Promise<Said> {
  const capabilities = await ollama.capabilities(model);
  if ("unknown" in capabilities) return { silent: capabilities.unknown };
  const kinds = capabilities.flatMap((capability) => OLLAMA_KINDS[capability] ?? []);
  return kinds.length > 0
    ? { kinds, source: `Ollama lists its capabilities ${list(capabilities)}` }
    : { silent: `Ollama lists none of its capabilities as a kind: ${list(capabilities)}` };
}

/** The Hub's diffusers class, then its task, then its `config.json`'s `architectures`. */
async function fromHub(model: string, hub: KindHub): Promise<Said[]> {
  let facts: Awaited<ReturnType<KindHub["facts"]>>;
  try {
    facts = await hub.facts(model);
  } catch (error) {
    return [{ silent: `Hugging Face: ${error instanceof Error ? error.message : error}` }];
  }
  const classes = facts.tags.flatMap((tag) =>
    tag.startsWith("diffusers:") ? [tag.slice("diffusers:".length)] : [],
  );
  const known = classes.flatMap((name) => DIFFUSERS_KINDS[name] ?? []);
  if (known.length > 0)
    return [{ kinds: known, source: `the Hub's diffusers class ${list(classes)}` }];
  const said: Said[] = [
    classes.length > 0
      ? { silent: `Codeman knows no kind of the diffusers class ${list(classes)}` }
      : { silent: "the Hub gives no diffusers class" },
  ];
  const task = facts.pipelineTag;
  const kind = task === undefined ? undefined : TASK_KINDS[task];
  if (kind) return [...said, { kinds: [kind], source: `the Hub's task \`${task}\`` }];
  said.push({
    silent: task === undefined ? "the Hub gives no task" : `the task \`${task}\` is no kind`,
  });
  let config: Readonly<Record<string, unknown>>;
  try {
    config = await hub.config(model);
  } catch (error) {
    return [
      ...said,
      { silent: `its config.json: ${error instanceof Error ? error.message : error}` },
    ];
  }
  const architectures = Array.isArray(config.architectures)
    ? config.architectures.filter((one): one is string => typeof one === "string")
    : [];
  if (architectures.some((one) => TEXT_ARCHITECTURE.test(one))) {
    return [...said, { kinds: ["text"], source: `its architectures ${list(architectures)}` }];
  }
  return [
    ...said,
    {
      silent:
        architectures.length > 0
          ? `its architectures ${list(architectures)} are no language model's`
          : "its config.json lists no architectures",
    },
  ];
}

function list(items: readonly string[]): string {
  return items.map((item) => `\`${item}\``).join(", ");
}
