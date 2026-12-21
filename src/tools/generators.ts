import { createHash } from "node:crypto";
import type { GeneratorKind } from "../kinds.ts";
import {
  failed,
  type McpHandler,
  McpSockets,
  mcpAnswer,
  ok,
  type ToolDef,
  type ToolResult,
} from "../mcp.ts";
import { OUTPUT_DIR } from "../prompt.ts";
import type { Log } from "../runtime/runtime.ts";
import { oneLine } from "../text.ts";
import {
  extensionsText,
  FORMATS,
  type FormatName,
  formatOfPath,
  KIND_FORMATS,
  providerText,
  SOURCE_FORMATS,
  sniff,
  withExtension,
} from "./media.ts";

/**
 * The generators' tools (decision 8 of the plan for generators): a local MCP server outside the
 * jail, one per agent, reached as the team's chat is (`mcp.ts`). Each tool calls the generator
 * profile of its kind that serves the stage, on the agent's pod or on OpenRouter (a backend), and
 * writes the result into the agent's work tree, as the agent, only where the stage may commit it.
 * It returns the path and the file's metadata: never the media, a URL, or a credential, which only
 * the backends hold.
 */

/** The name OpenCode knows the server by: its tools are `media_<tool>`. */
export const GENERATORS_SERVER_NAME = "media";

/** Each tool's kind: a tool is offered only when a generator of its kind serves the stage. */
export const TOOL_KINDS = {
  generate_image: "image",
  edit_image: "image",
  generate_video: "video",
  generate_speech: "speech",
  generate_music: "music",
  generate_3d: "3d",
} as const satisfies Record<string, GeneratorKind>;

export type ToolName = keyof typeof TOOL_KINDS;

/** The largest source image a tool reads from the work tree. */
export const MAX_SOURCE_BYTES = 16 * 1024 * 1024;
/** The largest file a tool writes: decision 9's cap of a contract's `max-file-bytes`. */
export const MAX_GENERATED_BYTES = 64 * 1024 * 1024;
/** The generations an agent may have running at once: a pod's run takes 4 jobs. */
export const MAX_CALLS = 4;
/** The longest path a tool writes or reads, in characters. */
const MAX_PATH_CHARS = 300;

/** A property of a tool's input, in the JSON Schema subset the tools use. */
export type Schema =
  | { type: "string"; description: string; maxLength?: number; enum?: string[] }
  | {
      type: "integer" | "number";
      description: string;
      minimum?: number;
      maximum?: number;
      multipleOf?: number;
      enum?: number[];
    }
  | { type: "boolean"; description: string };

/** A tool, as a backend offers it for its model. */
export interface ToolSpec {
  name: ToolName;
  description: string;
  /** Its input's properties, besides `path`, which every tool takes. */
  properties: Record<string, Schema>;
  /** Its required properties, besides `path`. */
  required: string[];
  /** The properties that name a source image in the work tree, which the backend gets as bytes. */
  images: string[];
  /** The formats `path` may name, which the backend asks for where its model takes them. */
  formats: FormatName[];
  /** How long the call waits for its result at most, in milliseconds. */
  waitMs: number;
}

/** One call, as a backend gets it. */
export interface Generation {
  tool: ToolName;
  /** The agent's parameters, without `path` and the source images' paths. */
  params: Record<string, unknown>;
  /** Each source image, by the property that named it. */
  images: Record<string, Buffer>;
  /** The format `path` names. */
  format: FormatName;
  waitMs: number;
  /** Aborted when the agent's run ends: the backend cancels what it can, and stops. */
  signal: AbortSignal;
}

/** What a backend generated: the file, and its metadata for the agent. */
export interface Generated {
  bytes: Buffer;
  metadata: Record<string, unknown>;
}

/**
 * A generation that failed, with Codeman's text for the agent; `budget` when the run is spent.
 * `code` marks a cause its callers tell apart: `host-memory` when the pod's host ran out of memory,
 * `memory-estimate` when it did with the memory Codeman asked for, `host-gpu` when its GPU failed.
 */
export class GenerationError extends Error {
  readonly budget: boolean;
  readonly code: string | undefined;

  constructor(message: string, budget = false, code?: string) {
    super(message);
    this.budget = budget;
    this.code = code;
  }
}

/**
 * The marker of a job the pod's host ran out of memory for (`HOST_MEMORY` in src/gateway/host.ts,
 * which the tools do not import).
 */
export const HOST_MEMORY_CODE = "host-memory";

/**
 * The marker of a job the pod's host ran out of memory for though it gave what Codeman asked:
 * Codeman's estimate's fault (`MEMORY_ESTIMATE` in src/gateway/host.ts).
 */
export const MEMORY_ESTIMATE_CODE = "memory-estimate";

/** The marker of a job the pod's GPU failed (`HOST_GPU` in src/gateway/host.ts). */
export const HOST_GPU_CODE = "host-gpu";

/** The run's budget is spent: as the gateway's `402`, no generation can run any more. */
export const BUDGET_SPENT =
  "The run's budget is spent: no generation can run any more. Finish with what you have.";

/** Where a kind's model runs, and the tools it offers. */
export interface GeneratorBackend {
  readonly kind: GeneratorKind;
  readonly model: string;
  /** Where it runs, for the log: "the pod" or "OpenRouter". */
  readonly where: string;
  readonly tools: readonly ToolSpec[];
  generate(generation: Generation): Promise<Generated>;
}

/** The agent's work tree, read and written as the agent; paths are relative to it. */
export interface AgentFiles {
  /** A regular file of at most `maxBytes`; undefined when there is none the agent could read. */
  read(path: string, maxBytes: number): Buffer | undefined;
  write(path: string, bytes: Buffer): void;
}

export interface GeneratorsOptions {
  backends: readonly GeneratorBackend[];
  files: AgentFiles;
  /** Why the stage would not commit a file of `bytes` at `path`; undefined when it would. */
  refused(path: string, bytes: number): string | undefined;
  /** The largest file the stage commits (`max-file-bytes`). */
  maxFileBytes: number;
  log: Log;
  now?: () => number;
}

/** Why `path` is not a path in the work tree that a tool may name; undefined when it is. */
export function pathProblem(path: string): string | undefined {
  if (path === "" || path.length > MAX_PATH_CHARS) {
    return `a path of 1 to ${MAX_PATH_CHARS} characters`;
  }
  if (path.startsWith("/")) return "relative to the repository's root, not absolute";
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are refused.
  if (/[\u0000-\u001f\u007f\\]/.test(path)) return "without control characters or backslashes";
  const segments = path.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    return "without empty, `.` or `..` segments";
  }
  if (segments.includes(".git") || segments[0] === OUTPUT_DIR) {
    return `outside \`.git\` and \`${OUTPUT_DIR}\``;
  }
  return undefined;
}

/** Why `input` does not fit `spec`; undefined when it does. */
export function inputProblem(spec: ToolSpec, input: Record<string, unknown>): string | undefined {
  for (const name of Object.keys(input)) {
    if (name !== "path" && !(name in spec.properties)) {
      return `\`${oneLine(name).slice(0, 60)}\` is not a parameter of ${spec.name}.`;
    }
  }
  for (const name of ["path", ...spec.required]) {
    if (input[name] === undefined) return `\`${name}\` is required.`;
  }
  if (typeof input.path !== "string") return "`path` must be a string.";
  for (const [name, schema] of Object.entries(spec.properties)) {
    const value = input[name];
    if (value === undefined) continue;
    const problem = valueProblem(schema, value);
    if (problem) return `\`${name}\` must be ${problem}.`;
  }
  return undefined;
}

function valueProblem(schema: Schema, value: unknown): string | undefined {
  switch (schema.type) {
    case "string":
      if (typeof value !== "string") return "a string";
      if (schema.enum && !schema.enum.includes(value)) return `one of ${listOf(schema.enum)}`;
      if (schema.maxLength !== undefined && value.length > schema.maxLength) {
        return `at most ${schema.maxLength} characters`;
      }
      return undefined;
    case "boolean":
      return typeof value === "boolean" ? undefined : "true or false";
    default: {
      const integer = schema.type === "integer";
      if (
        typeof value !== "number" ||
        !Number.isFinite(value) ||
        (integer && !Number.isInteger(value))
      ) {
        return integer ? "a whole number" : "a number";
      }
      if (schema.enum && !schema.enum.includes(value)) return `one of ${listOf(schema.enum)}`;
      if (schema.minimum !== undefined && value < schema.minimum)
        return `at least ${schema.minimum}`;
      if (schema.maximum !== undefined && value > schema.maximum)
        return `at most ${schema.maximum}`;
      if (schema.multipleOf !== undefined && value % schema.multipleOf !== 0) {
        return `a multiple of ${schema.multipleOf}`;
      }
      return undefined;
    }
  }
}

function listOf(values: readonly (string | number)[]): string {
  const shown = values.slice(0, 20).map((value) => `\`${value}\``);
  return values.length > 20 ? `${shown.join(", ")}, …` : shown.join(", ");
}

/** A tool's definition, as `tools/list` gives it. */
export function toolDef(spec: ToolSpec): ToolDef {
  return {
    name: spec.name,
    description: spec.description,
    inputSchema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: `Where to write the file, relative to the repository's root: a path your stage may change, ending in ${extensionsText(spec.formats)}. An existing file there is replaced.`,
        },
        ...spec.properties,
      },
      required: ["path", ...spec.required],
      additionalProperties: false,
    },
  };
}

/** Only what a tool's answer may carry of a backend's metadata: numbers, flags and short words. */
function cleanMetadata(
  metadata: Record<string, unknown>,
): Record<string, string | number | boolean> {
  const kept: Record<string, string | number | boolean> = {};
  for (const [name, value] of Object.entries(metadata)) {
    if (!/^[a-z_]{1,40}$/.test(name)) continue;
    if (typeof value === "number" && Number.isFinite(value)) kept[name] = value;
    else if (typeof value === "boolean") kept[name] = value;
    else if (typeof value === "string" && /^[\w.:-]{1,64}$/.test(value)) kept[name] = value;
  }
  return kept;
}

/** The generators' tools of one agent: see the comment at the top of this module. */
export class Generators {
  readonly #options: GeneratorsOptions;
  readonly #specs = new Map<string, { spec: ToolSpec; backend: GeneratorBackend }>();
  readonly #closing = new AbortController();
  readonly #now: () => number;
  #sockets: McpSockets | undefined;
  #calls = 0;

  constructor(options: GeneratorsOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
    for (const backend of options.backends) {
      for (const spec of backend.tools) {
        if (TOOL_KINDS[spec.name] !== backend.kind || this.#specs.has(spec.name)) continue;
        this.#specs.set(spec.name, { spec, backend });
      }
    }
  }

  /** The tools offered, in their order. */
  tools(): ToolDef[] {
    return [...this.#specs.values()].map(({ spec }) => toolDef(spec));
  }

  /** The longest any call waits, in milliseconds: what the harness gives a call, with a margin. */
  get longestWaitMs(): number {
    return Math.max(0, ...[...this.#specs.values()].map(({ spec }) => spec.waitMs));
  }

  /** The agent's session: the JSON-RPC lines it sends, answered in order. */
  session(): (line: string) => Promise<string | undefined> {
    const handler: McpHandler = {
      serverInfo: { name: "codeman-media", version: "1" },
      instructions:
        "Codeman's generators: each tool generates a file and writes it into your work tree, at a path your stage may change. Write prompts in detail, then look at the result before you use it.",
      tools: () => this.tools(),
      call: (name, input) => this.call(name, input),
    };
    return (line) => mcpAnswer(handler, line);
  }

  /** Listens on the agent's socket. */
  async listen(socket: string): Promise<void> {
    this.#sockets ??= new McpSockets("the generators' tools", this.#options.log);
    await this.#sockets.listen(socket, "The agent", this.session());
  }

  /** Stops serving: running calls are cancelled, and every connection ends. */
  async close(): Promise<void> {
    this.#closing.abort(new Error("The agent's run ended."));
    await this.#sockets?.close();
  }

  async call(name: string, input: Record<string, unknown>): Promise<ToolResult> {
    const entry = this.#specs.get(name);
    if (!entry) return failed(`Unknown tool: ${oneLine(name).slice(0, 100)}`);
    const { spec, backend } = entry;
    const { files, log } = this.#options;
    const problem = inputProblem(spec, input);
    if (problem) return failed(problem);
    const path = input.path as string;
    const wrong = pathProblem(path);
    if (wrong) return failed(`\`path\` must be ${wrong}.`);
    const format = formatOfPath(path, spec.formats);
    if (!format) return failed(`\`path\` must end in ${extensionsText(spec.formats)}.`);
    const refused = this.#options.refused(path, 0);
    if (refused) {
      return failed(
        `Codeman would not commit \`${path}\`: ${refused}. Choose a path your stage may change.`,
      );
    }
    if (this.#closing.signal.aborted) return failed("The agent's run ended.");
    if (this.#calls >= MAX_CALLS) {
      return failed(
        `${MAX_CALLS} generations are running already: wait for one to end before you start another.`,
      );
    }
    const images: Record<string, Buffer> = {};
    const params: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(input)) {
      if (key === "path") continue;
      if (!spec.images.includes(key)) {
        params[key] = value;
        continue;
      }
      const source = value as string;
      const bad = pathProblem(source);
      if (bad) return failed(`\`${key}\` must be ${bad}.`);
      const bytes = files.read(source, MAX_SOURCE_BYTES);
      if (!bytes) {
        return failed(
          `Cannot read \`${source}\`: \`${key}\` must name a regular file of your work tree, of at most ${MAX_SOURCE_BYTES / 1024 / 1024} MiB.`,
        );
      }
      const kind = sniff(bytes);
      if (!kind || !SOURCE_FORMATS.includes(kind)) {
        return failed(`\`${source}\` must be a PNG, JPEG or WebP image.`);
      }
      images[key] = bytes;
    }

    this.#calls += 1;
    const started = this.#now();
    let generated: Generated;
    try {
      generated = await backend.generate({
        tool: spec.name,
        params,
        images,
        format,
        waitMs: spec.waitMs,
        signal: this.#closing.signal,
      });
    } catch (error) {
      const text =
        error instanceof GenerationError
          ? error.message
          : `The generation failed: ${providerText(error instanceof Error ? error.message : String(error))}`;
      log.info(`${spec.name} with ${backend.model} on ${backend.where} failed: ${oneLine(text)}`);
      return failed(text);
    } finally {
      this.#calls -= 1;
    }
    if (this.#closing.signal.aborted) return failed("The agent's run ended.");

    const { bytes } = generated;
    const most = Math.min(this.#options.maxFileBytes, MAX_GENERATED_BYTES);
    if (bytes.length > most) {
      return failed(
        `The generated file has ${bytes.length} bytes, more than the ${most} your stage commits (\`max-file-bytes\`): ask for a smaller one.`,
      );
    }
    const made = sniff(bytes);
    const allowed = KIND_FORMATS[backend.kind];
    if (!made || !allowed.includes(made)) {
      return failed(
        `${backend.where} returned a file Codeman does not write: ${backend.kind} files must be ${listFormats(allowed)}.`,
      );
    }
    // The format is the file's: a path that names another gets the file's extension.
    const target = formatOfPath(path, [made]) ? path : withExtension(path, made);
    const refusedTarget = this.#options.refused(target, bytes.length);
    if (refusedTarget) {
      return failed(`Codeman would not commit \`${target}\`: ${refusedTarget}.`);
    }
    try {
      files.write(target, bytes);
    } catch (error) {
      log.warning(
        `Could not write ${oneLine(target)}: ${oneLine(error instanceof Error ? error.message : String(error))}`,
      );
      return failed(`Codeman could not write \`${target}\` in your work tree.`);
    }
    const seconds = Math.round((this.#now() - started) / 1000);
    log.info(
      `${spec.name} with ${backend.model} on ${backend.where} wrote ${oneLine(target)}: ${bytes.length} bytes, in ${seconds} s.`,
    );
    const metadata = {
      media_type: FORMATS[made].mediaType,
      bytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      ...cleanMetadata(generated.metadata),
    };
    const renamed =
      target === path
        ? ""
        : ` Its format is ${FORMATS[made].mediaType}, so Codeman wrote it with that extension instead of \`${path}\`.`;
    return ok(
      `Wrote \`${target}\` in ${seconds} s.${renamed} Look at it before you use it.\n\n${JSON.stringify(metadata)}`,
    );
  }
}

function listFormats(formats: readonly FormatName[]): string {
  const names = formats.map((name) => FORMATS[name].mediaType);
  return names.length > 1
    ? `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`
    : (names[0] ?? "");
}
