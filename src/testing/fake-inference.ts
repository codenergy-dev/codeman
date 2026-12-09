import type { BilledHours } from "../budget.ts";
import type { ProviderAccounts } from "../inference/budget.ts";
import type { KindSources } from "../inference/kinds.ts";
import type { InferenceProvider, OpenedRun, RunRequest, RunUsage } from "../inference/provider.ts";
import type { Log } from "../runtime/runtime.ts";
import type { GeneratorKind } from "../settings.ts";

/** An inference provider for tests: the usage it reports, and the runs it opened and closed. */
export class FakeInference implements InferenceProvider {
  readonly name = "fake";
  usage: RunUsage;
  readonly opened: RunRequest[] = [];
  readonly closed: string[] = [];
  /** What `open` throws, when set. */
  failure: Error | undefined;
  /** Before its handles and credentials, to tell a tool's pod's from the agent's. */
  readonly prefix: string;
  /** The gateway's API it gives, when set, as a pod's. */
  baseUrl: string | undefined;

  constructor(options: { usage?: RunUsage; prefix?: string; baseUrl?: string } = {}) {
    this.usage = options.usage ?? { cost: 0 };
    this.prefix = options.prefix ?? "";
    this.baseUrl = options.baseUrl ?? (options.prefix ? "https://tool-pod.example/v1" : undefined);
  }

  async open(run: RunRequest, _log: Log): Promise<OpenedRun> {
    if (this.failure) throw this.failure;
    this.opened.push(run);
    return {
      handle: `${this.prefix}handle-${run.runId}`,
      credential: `${this.prefix}credential-${run.runId}`,
      ...(this.baseUrl ? { baseUrl: this.baseUrl } : {}),
    };
  }

  async close(handle: string, _log: Log): Promise<RunUsage> {
    this.closed.push(handle);
    return this.usage;
  }
}

/** The providers' accounts for tests: what each says, given up front. */
export class FakeAccounts implements ProviderAccounts {
  /** The secrets the job lacks, by provider. */
  readonly secrets: Record<string, string> = {};
  /** OpenRouter's costs of the task's runs; undefined as without its key. */
  costs: Record<string, number> | undefined;
  /** What reading OpenRouter's costs throws, when set. */
  costsFailure: Error | undefined;
  /** The tasks whose OpenRouter costs were read, in order. */
  readonly costsRead: string[] = [];
  /** Each GPU account's hourly billing. */
  readonly hours = new Map<string, Map<number, number>>();
  readonly billingRead: string[] = [];

  missing(provider: string): string | undefined {
    return this.secrets[provider];
  }

  async taskCosts(task: string): Promise<Record<string, number> | undefined> {
    this.costsRead.push(task);
    if (this.costsFailure) throw this.costsFailure;
    return this.costs;
  }

  async billedHours(provider: string): Promise<BilledHours> {
    this.billingRead.push(provider);
    return this.hours.get(provider) ?? new Map();
  }
}

/**
 * Where tests read profiles' kinds: each model is a language model, unless `generators` gives
 * its kind; one in `unknown` is known to no source. Every read is recorded, by model.
 */
export class FakeKindSources implements KindSources {
  /** The models read, in order, one entry per source's call. */
  readonly reads: string[] = [];
  readonly generators: Record<string, GeneratorKind>;
  readonly unknown: Set<string>;

  constructor(options: { generators?: Record<string, GeneratorKind>; unknown?: string[] } = {}) {
    this.generators = options.generators ?? {};
    this.unknown = new Set(options.unknown);
  }

  readonly ollama: KindSources["ollama"] = {
    capabilities: async (name) => {
      this.reads.push(name);
      if (this.unknown.has(name)) return { unknown: "Ollama's registry answered 404." };
      const kind = this.generators[name];
      if (kind === undefined) return ["completion"];
      // Ollama's capabilities name only these generators.
      return kind === "image" || kind === "speech" ? [kind] : { unknown: "No such capability." };
    },
  };

  readonly hub: KindSources["hub"] = {
    facts: async (id) => {
      this.reads.push(id);
      if (this.unknown.has(id)) throw new Error(`Hugging Face has no public model \`${id}\`.`);
      const kind = this.generators[id];
      const task = kind === undefined ? "text-generation" : TASKS[kind];
      return { tags: [], pipelineTag: task };
    },
    config: async () => {
      throw new Error("Hugging Face answered 404.");
    },
  };

  readonly openrouter: KindSources["openrouter"] = {
    model: async (id) => {
      this.reads.push(id);
      if (this.unknown.has(id)) throw new Error(`OpenRouter has no model \`${id}\`.`);
      const kind = this.generators[id];
      return kind === undefined
        ? { outputModalities: ["text"], endpoints: ["/api/v1/chat/completions"] }
        : { outputModalities: [kind], endpoints: [ENDPOINTS[kind] ?? "/api/v1/chat/completions"] };
    },
  };
}

/** The Hub's task of each generator kind, as Codeman reads it (`TASK_KINDS`). */
const TASKS: Record<GeneratorKind, string> = {
  image: "text-to-image",
  video: "text-to-video",
  speech: "text-to-speech",
  music: "text-to-audio",
  "3d": "image-to-3d",
};

/** OpenRouter's API of each generator kind it serves. */
const ENDPOINTS: Partial<Record<GeneratorKind, string>> = {
  image: "/api/v1/images",
  video: "/api/v1/videos",
  speech: "/api/v1/audio/speech",
};
