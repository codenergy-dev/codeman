import { setTimeout as sleep } from "node:timers/promises";
import type { GeneratorKind } from "../../src/kinds.ts";
import type { Log } from "../../src/runtime/runtime.ts";
import type { Generation, ToolSpec } from "../../src/tools/generators.ts";
import { type FormatName, sniff } from "../../src/tools/media.ts";
import { OPENROUTER_ORIGIN, openRouterBackend } from "../../src/tools/openrouter.ts";
import { type Fields, Report } from "./report.ts";

/**
 * The OpenRouter check (decision 15 of the plan for generators): the generator tools' own
 * OpenRouter client makes one image, one video and one speech, each with its model's cheapest
 * settings, under a key whose remaining limit is at most `MAX_RUN_USD`. It records what
 * OpenRouter's pages leave unsaid: whether each job counts against the key's limit, speech's
 * above all, and the codecs of the video's tracks. It prints allowlisted fields only (report.ts),
 * never the key, a job's ID or a URL. See docs/development/e2e/openrouter-check.md.
 */

/** The most one run may spend, in USD: the key's remaining limit must be at most this. */
export const MAX_RUN_USD = 1;

/** The kinds OpenRouter generates that Codeman's tools use (decision 13: no music, no 3D). */
export const OPENROUTER_KINDS = ["image", "video", "speech"] as const;
export type OpenRouterKind = (typeof OPENROUTER_KINDS)[number];

/**
 * The models, from OpenRouter's public catalogs on 2026-12-09: FLUX.2 [klein] 4B, the image
 * model on pods too; Wan 3.0, which bills 0.05 USD a second at 480p for 2 seconds at least; and
 * Kokoro 82M, a small speech model that answers MP3.
 */
export const OPENROUTER_MODELS: Readonly<Record<OpenRouterKind, string>> = {
  image: "black-forest-labs/flux.2-klein-4b",
  video: "alibaba/wan-3.0",
  speech: "hexgrad/kokoro-82m",
};

/** What each kind asks, before the cheapest choices its tool's schema offers. */
const PROMPTS: Readonly<Record<OpenRouterKind, Record<string, unknown>>> = {
  image: { prompt: "A red apple on a white table, soft studio light." },
  video: { prompt: "A red apple rolls slowly across a white table, soft studio light." },
  speech: { text: "Codeman checks its speech generator." },
};

/** The formats asked: decision 9's where the tool offers them. */
const PREFERRED: readonly FormatName[] = ["webp", "mp4", "mp3", "opus", "png", "jpeg", "wav"];

/** A key, as far as the check needs to tell: printable, without spaces. */
const API_KEY = /^[\x21-\x7e]{16,512}$/;

/** How often, and how many times, the check reads the key's usage after a job until it moves. */
const USAGE_POLL_MS = 10_000;
const USAGE_POLLS = 9;

const OPTIONS = { kinds: "CODEMAN_OPENROUTER_CHECK_KINDS" } as const;

export interface OpenRouterInputs {
  kinds: OpenRouterKind[];
}

/** The check's inputs, each checked against a strict pattern; a problem never repeats one. */
export function parseOpenRouterInputs(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): { inputs: OpenRouterInputs } | { problem: string } {
  let given: string | undefined;
  for (const arg of argv) {
    const match = /^--kinds=([\s\S]*)$/.exec(arg);
    if (!match || given !== undefined) {
      return { problem: "Unknown or repeated argument; the only option is --kinds=." };
    }
    given = match[1] as string;
  }
  const text = (given ?? env[OPTIONS.kinds] ?? "").trim();
  const kinds = text === "" ? [...OPENROUTER_KINDS] : text.split(",").map((kind) => kind.trim());
  if (
    new Set(kinds).size !== kinds.length ||
    !kinds.every((kind) => (OPENROUTER_KINDS as readonly string[]).includes(kind))
  ) {
    return { problem: `The kinds must be a list of ${OPENROUTER_KINDS.join(", ")}, each once.` };
  }
  return { inputs: { kinds: kinds as OpenRouterKind[] } };
}

export interface OpenRouterCheckOptions {
  argv: readonly string[];
  env: Readonly<Record<string, string | undefined>>;
  write: (line: string) => void;
  fetch?: typeof fetch;
  wait?: (ms: number) => Promise<void>;
  now?: () => number;
  signal?: AbortSignal;
}

/** The key's limit and usage, from `GET /api/v1/key` (docs/web/openrouter/get-current-api-key.md). */
interface KeyState {
  usage: number;
  limitRemaining: number | null;
  management: boolean;
}

/** Runs the check, and gives its exit code: 0 when every kind passes, 1 otherwise, 2 on an input. */
export async function openRouterCheck(options: OpenRouterCheckOptions): Promise<number> {
  const { env } = options;
  const report = new Report(options.write, env.GITHUB_ACTIONS === "true", "openrouter-check");
  const key = env.CODEMAN_OPENROUTER_CHECK_KEY?.trim() ?? "";
  // Masked before anything else, though GitHub masks a secret already.
  report.hide(key || undefined);
  const parsed = parseOpenRouterInputs(options.argv, env);
  if ("problem" in parsed) {
    report.line("inputs", { result: "fail", reason: parsed.problem });
    return 2;
  }
  if (!API_KEY.test(key)) {
    report.line("inputs", {
      result: "fail",
      reason: "CODEMAN_OPENROUTER_CHECK_KEY must hold an OpenRouter API key.",
    });
    return 2;
  }
  const { kinds } = parsed.inputs;
  report.line("inputs", { result: "pass", openrouter_kinds: kinds.join(",") });
  const fetchFn = options.fetch ?? fetch;
  const wait = options.wait ?? ((ms: number) => sleep(ms));
  const now = options.now ?? Date.now;
  const signal = options.signal ?? new AbortController().signal;
  const started = now();

  // The cap: OpenRouter refuses what would pass the key's limit, so a key with at most
  // `MAX_RUN_USD` left cannot spend more, whatever the check asks.
  const before = await keyState(fetchFn, key).catch(() => undefined);
  const capped =
    before !== undefined &&
    !before.management &&
    before.limitRemaining !== null &&
    before.limitRemaining > 0 &&
    before.limitRemaining <= MAX_RUN_USD;
  report.line("key", {
    result: capped ? "pass" : "fail",
    limit_remaining_usd: before?.limitRemaining ?? undefined,
    usage_micro_usd: before ? micro(before.usage) : undefined,
    reason:
      before === undefined
        ? "OpenRouter did not answer the key's state."
        : before.management
          ? "The key is a management key: give the check an API key with a limit."
          : capped
            ? undefined
            : `The key's remaining limit must be above 0 and at most ${MAX_RUN_USD} USD.`,
  });
  if (!capped || !before) return 1;

  const results: boolean[] = [];
  let usage = before.usage;
  for (const kind of kinds) {
    if (signal.aborted) break;
    const fields = await generateOne(
      { report, key, fetch: fetchFn, wait, now, signal },
      kind,
      usage,
    );
    if (typeof fields.usage_after_micro_usd === "number") {
      usage = fields.usage_after_micro_usd / 1e6;
    }
    report.line(kind, fields);
    results.push(fields.result === "pass");
  }
  const after = await keyState(fetchFn, key).catch(() => undefined);
  const passed = results.length === kinds.length && results.every(Boolean);
  report.line("done", {
    result: passed ? "pass" : "fail",
    total_s: Math.round((now() - started) / 100) / 10,
    spent_micro_usd: after ? micro(after.usage - before.usage) : undefined,
  });
  return passed ? 0 : 1;
}

interface Run {
  report: Report;
  key: string;
  fetch: typeof fetch;
  wait: (ms: number) => Promise<void>;
  now: () => number;
  signal: AbortSignal;
}

/**
 * One file of `kind`, through the tools' OpenRouter client, at its tool's cheapest settings; its
 * format read from its bytes, a video's codecs from its tracks, and the key's usage until it
 * moves, to tell whether the job counts against the key's limit.
 */
async function generateOne(run: Run, kind: OpenRouterKind, usageBefore: number): Promise<Fields> {
  const model = OPENROUTER_MODELS[kind];
  const warnings: string[] = [];
  const log: Log = {
    info: () => {},
    warning: (message) => warnings.push(message),
    error: (message) => warnings.push(message),
  };
  const backend = await openRouterBackend(
    { key: run.key, fetch: run.fetch, wait: (ms) => run.wait(ms), now: run.now },
    kind as GeneratorKind,
    model,
    log,
  );
  const [tool] = backend?.tools ?? [];
  if (!backend || !tool) {
    return {
      result: "fail",
      kind,
      model,
      message: warnings[0] ? run.report.cleanMessage(warnings[0]) : undefined,
      reason: "The tools' client offers no tool for the model.",
    };
  }
  const format = PREFERRED.find((one) => tool.formats.includes(one)) ?? tool.formats[0];
  if (!format) return { result: "fail", kind, model, reason: "The tool names no format." };
  const generation: Generation = {
    tool: tool.name,
    params: { ...PROMPTS[kind], ...cheapest(tool) },
    images: {},
    format,
    waitMs: tool.waitMs,
    signal: run.signal,
  };
  const start = run.now();
  let bytes: Buffer;
  let cost: unknown;
  try {
    const generated = await backend.generate(generation);
    bytes = generated.bytes;
    cost = generated.metadata.cost_usd;
  } catch (error) {
    return {
      result: "fail",
      kind,
      model,
      error:
        error instanceof Error && /^[A-Za-z]{1,40}$/.test(error.constructor.name)
          ? error.constructor.name
          : "Error",
      message: error instanceof Error ? run.report.cleanMessage(error.message) : undefined,
      generate_s: seconds(start, run.now()),
    };
  }
  const generated = run.now();
  const found = sniff(bytes);
  const usageAfter = await movedUsage(run, usageBefore);
  const codecs = found === "mp4" ? mp4Codecs(bytes) : undefined;
  const params = generation.params;
  return {
    result: found !== undefined && tool.formats.includes(found) ? "pass" : "fail",
    kind,
    model,
    format: found ?? "unknown",
    bytes: bytes.length,
    generate_s: seconds(start, generated),
    duration_s: typeof params.duration === "number" ? params.duration : undefined,
    resolution_p: typeof params.resolution === "string" ? linesOf(params.resolution) : undefined,
    codecs: codecs && codecs.length > 0 ? codecs.join(",") : undefined,
    // The job's cost as OpenRouter reports it, and the key's usage before and after: whether the
    // job counts against the key's limit. In millionths of a USD: a speech costs that little.
    cost_micro_usd: typeof cost === "number" ? micro(cost) : undefined,
    usage_before_micro_usd: micro(usageBefore),
    usage_after_micro_usd: usageAfter === undefined ? undefined : micro(usageAfter),
    counted: usageAfter === undefined ? undefined : usageAfter > usageBefore,
    reason: found === undefined ? "The file's format is none Codeman writes." : undefined,
  };
}

/**
 * The cheapest values a tool's schema offers: the shortest duration, the lowest resolution, a
 * square or the first aspect ratio, the first voice, and a seed where it takes one.
 */
export function cheapest(tool: ToolSpec): Record<string, unknown> {
  const params: Record<string, unknown> = {};
  const values = (name: string) => {
    const schema = tool.properties[name] as { enum?: readonly (string | number)[] } | undefined;
    return schema?.enum;
  };
  const durations = values("duration")?.filter((one): one is number => typeof one === "number");
  if (durations && durations.length > 0) params.duration = Math.min(...durations);
  const resolutions = values("resolution")?.filter((one): one is string => typeof one === "string");
  if (resolutions && resolutions.length > 0) {
    params.resolution = [...resolutions].sort(
      (a, b) => (linesOf(a) ?? Infinity) - (linesOf(b) ?? Infinity),
    )[0];
  }
  const ratios = values("aspect_ratio");
  if (ratios && ratios.length > 0) {
    params.aspect_ratio = ratios.includes("1:1") && !durations ? "1:1" : ratios[0];
  }
  const voices = values("voice");
  if (voices && voices.length > 0) params.voice = voices[0];
  if (tool.properties.seed) params.seed = 1;
  return params;
}

/** The lines of a resolution such as `480p` or `1280x720`; undefined for another text. */
function linesOf(resolution: string): number | undefined {
  const p = /^(\d{3,4})p$/i.exec(resolution);
  if (p) return Number(p[1]);
  const size = /^(\d{3,4})x(\d{3,4})$/i.exec(resolution);
  return size ? Math.min(Number(size[1]), Number(size[2])) : undefined;
}

/**
 * The key's usage once it moved past `before`, read every `USAGE_POLL_MS` up to `USAGE_POLLS`
 * times, since OpenRouter may count a job a little after it ends; the last read when it did not.
 */
async function movedUsage(run: Run, before: number): Promise<number | undefined> {
  let last: number | undefined;
  for (let poll = 0; poll < USAGE_POLLS; poll++) {
    if (poll > 0) await run.wait(USAGE_POLL_MS);
    const state = await keyState(run.fetch, run.key).catch(() => undefined);
    if (state) last = state.usage;
    if (last !== undefined && last > before) return last;
  }
  return last;
}

/** `GET /api/v1/key` with the key itself: its usage and remaining limit. */
async function keyState(fetchFn: typeof fetch, key: string): Promise<KeyState> {
  const response = await fetchFn(`${OPENROUTER_ORIGIN}/api/v1/key`, {
    headers: { Authorization: `Bearer ${key}` },
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`OpenRouter answered ${response.status}.`);
  }
  const data = ((await response.json()) as { data?: Record<string, unknown> }).data ?? {};
  const usage = data.usage;
  const remaining = data.limit_remaining;
  if (typeof usage !== "number") throw new Error("OpenRouter gave no usage.");
  return {
    usage,
    limitRemaining: typeof remaining === "number" ? remaining : null,
    management: data.is_management_key === true || data.is_provisioning_key === true,
  };
}

/**
 * The codecs of an MP4's tracks, as each track's first sample entry names it (`avc1`, `hvc1`,
 * `av01`, `mp4a`, `Opus`...): ISO/IEC 14496-12's boxes, `moov` > `trak` > `mdia` > `minf` >
 * `stbl` > `stsd`. Empty when it has none it can read.
 */
export function mp4Codecs(bytes: Uint8Array): string[] {
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const codecs: string[] = [];
  const containers = new Set(["moov", "trak", "mdia", "minf", "stbl"]);
  const walk = (from: number, to: number, depth: number) => {
    let at = from;
    while (at + 8 <= to && depth < 8) {
      let size = view.readUInt32BE(at);
      const type = view.toString("latin1", at + 4, at + 8);
      let header = 8;
      if (size === 1 && at + 16 <= to) {
        size = Number(view.readBigUInt64BE(at + 8));
        header = 16;
      } else if (size === 0) {
        size = to - at;
      }
      if (size < header || at + size > to) return;
      if (containers.has(type)) walk(at + header, at + size, depth + 1);
      // `stsd`: a full box's version and flags, the entry count, then the first entry's size and
      // type.
      if (type === "stsd" && at + header + 16 <= at + size) {
        const entry = view.toString("latin1", at + header + 12, at + header + 16);
        if (/^[A-Za-z0-9.]{4}$/.test(entry)) codecs.push(entry);
      }
      at += size;
    }
  };
  walk(0, view.length, 0);
  return codecs.slice(0, 8);
}

function seconds(from: number, to: number): number {
  return Math.round((to - from) / 100) / 10;
}

/** USD in millionths, whole: the report rounds other numbers to the thousandth. */
function micro(amount: number): number {
  return Math.round(amount * 1e6);
}
