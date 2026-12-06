import { createRequire } from "node:module";
const require = createRequire(import.meta.url);

// src/gateway/main.ts
import { execFile, spawn } from "node:child_process";
import { rootCertificates as rootCertificates2 } from "node:tls";
import { fileURLToPath } from "node:url";

// src/inference/engine.ts
function openAiUsage(body, cachedApart = false) {
  if (typeof body !== "object" || body === null) return void 0;
  const usage = body.usage;
  if (typeof usage !== "object" || usage === null) return void 0;
  const fields = usage;
  const input = count(fields.prompt_tokens);
  const output = count(fields.completion_tokens);
  if (input === void 0 || output === void 0) return void 0;
  const cached = cachedApart ? count(fields.prompt_tokens_details?.cached_tokens) ?? 0 : 0;
  return { input: input + cached, output };
}
function count(value) {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : void 0;
}

// src/inference/ollama.ts
var SINGLE_RUN_IMAGES = /* @__PURE__ */ new Set([
  "ghcr.io/codenergy-dev/codeman-pod@sha256:6a7617fc8772c43600349a971a424bc918982c6d38972e7d1802a1a607e76d27"
]);
var IMAGES_WITHOUT_OLLAMA_SETTINGS = /* @__PURE__ */ new Set([
  ...SINGLE_RUN_IMAGES,
  "ghcr.io/codenergy-dev/codeman-pod@sha256:3252d41775a230249490b5af79aec050151e49c4722bb62f9ce3d247d02f6ca3"
]);
var OLLAMA_URL = "http://127.0.0.1:11434";
var OLLAMA_VERSION = "0.40.10";
var OLLAMA_SERIAL_FAMILIES = /* @__PURE__ */ new Set([
  "mllama",
  "qwen3vl",
  "qwen3vlmoe",
  "qwen35",
  "qwen35moe",
  "qwen3next",
  "lfm2",
  "lfm2moe",
  "nemotron_h",
  "nemotron_h_moe",
  "nemotron_h_omni"
]);
var OLLAMA_SETTINGS = {
  "context-length": { variable: "OLLAMA_CONTEXT_LENGTH", value: { kind: "count", min: 1 } },
  "num-parallel": { variable: "OLLAMA_NUM_PARALLEL", value: { kind: "count", min: 1 } },
  "max-queue": { variable: "OLLAMA_MAX_QUEUE", value: { kind: "count", min: 1 } },
  "flash-attention": { variable: "OLLAMA_FLASH_ATTENTION", value: { kind: "boolean" } },
  "kv-cache-type": {
    variable: "OLLAMA_KV_CACHE_TYPE",
    value: { kind: "choice", values: ["f16", "q8_0", "q4_0"] }
  },
  "gpu-overhead": { variable: "OLLAMA_GPU_OVERHEAD", value: { kind: "count", min: 0 } },
  "sched-spread": { variable: "OLLAMA_SCHED_SPREAD", value: { kind: "boolean" } },
  "load-timeout": { variable: "OLLAMA_LOAD_TIMEOUT", value: { kind: "duration" } }
};
var REFUSED_OLLAMA_SETTINGS = {
  host: "Codeman runs Ollama on the pod's loopback, where only its gateway reaches it",
  origins: "only Codeman's gateway calls Ollama, from the pod's loopback",
  "keep-alive": "Codeman keeps the model loaded for as long as the pod lives",
  models: "Codeman pulls the model where the pod image keeps models, on the disk it sizes for it",
  remotes: "remote models would send the runs' requests off the pod",
  "debug-log-requests": "it writes the runs' requests, with the repository's code in them, to the pod's disk"
};
var DURATION = /^(?:[0-9]+|(?:[0-9]+(?:\.[0-9]+)?(?:h|m|s|ms))+)$/;
function keyOf(written) {
  return written.toLowerCase().replace(/^ollama_/, "").replaceAll("_", "-");
}
function ollamaSetting(key, text) {
  const fail = (error2) => ({ ok: false, error: error2 });
  const setting = OLLAMA_SETTINGS[key];
  if (!setting) {
    const kebab = keyOf(key);
    const refused = REFUSED_OLLAMA_SETTINGS[kebab];
    if (refused) return fail(`\`ollama\` cannot set \`${kebab}\`: ${refused}.`);
    if (kebab !== key && OLLAMA_SETTINGS[kebab]) {
      return fail(
        `\`ollama\` takes its keys in kebab-case, without \`OLLAMA_\`: write \`${kebab}\`, not \`${key}\`.`
      );
    }
    return fail(
      `\`ollama\` does not accept \`${key}\`; it takes ${list(Object.keys(OLLAMA_SETTINGS).map((name) => `\`${name}\``))} (docs/settings/ollama.md).`
    );
  }
  const { value } = setting;
  switch (value.kind) {
    case "count": {
      const number = /^[0-9]+$/.test(text) ? Number(text) : Number.NaN;
      return Number.isSafeInteger(number) && number >= value.min ? { ok: true, value: String(number) } : fail(`\`ollama\`'s \`${key}\` must be a whole number, at least ${value.min}.`);
    }
    case "boolean":
      return text === "true" || text === "false" ? { ok: true, value: text } : fail(`\`ollama\`'s \`${key}\` must be \`true\` or \`false\`.`);
    case "choice":
      return value.values.includes(text) ? { ok: true, value: text } : fail(
        `\`ollama\`'s \`${key}\` must be one of ${value.values.map((v) => `\`${v}\``).join(", ")}.`
      );
    case "duration":
      return DURATION.test(text) ? { ok: true, value: text } : fail(
        `\`ollama\`'s \`${key}\` must be a duration, such as \`10m\` or \`1h30m\`, or whole seconds.`
      );
  }
}
function parseOllamaVariables(text) {
  if (text === void 0 || text.trim() === "") return { ok: true, value: {} };
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: "CODEMAN_OLLAMA is not JSON." };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { ok: false, error: "CODEMAN_OLLAMA is not an object of variables." };
  }
  const byVariable = new Map(
    Object.entries(OLLAMA_SETTINGS).map(([key, { variable }]) => [variable, key])
  );
  const variables = {};
  for (const [variable, value] of Object.entries(parsed)) {
    const key = byVariable.get(variable);
    if (!key || typeof value !== "string") {
      return { ok: false, error: `CODEMAN_OLLAMA sets \`${variable}\`, which Codeman does not.` };
    }
    const checked = ollamaSetting(key, value);
    if (!checked.ok) return { ok: false, error: `CODEMAN_OLLAMA: ${checked.error}` };
    variables[variable] = checked.value;
  }
  return { ok: true, value: variables };
}
function list(items) {
  return items.length < 2 ? items[0] ?? "" : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}
var MODEL = /^[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*){0,2}(:[a-z0-9][a-z0-9._-]*)?$/i;
var ollama = {
  name: "ollama",
  example: "qwen3-coder:30b",
  isModel: (model) => model.length <= 100 && MODEL.test(model),
  usage: (body) => openAiUsage(body)
};
function ollamaContextLength(show) {
  const info = show?.model_info;
  if (typeof info !== "object" || info === null) return void 0;
  for (const [key, value] of Object.entries(info)) {
    if (key.endsWith(".context_length") && typeof value === "number" && value > 0) return value;
  }
  return void 0;
}

// src/inference/vllm.ts
var MODEL2 = /^[A-Za-z0-9][A-Za-z0-9._-]*(\/[A-Za-z0-9][A-Za-z0-9._-]*)?$/;
var vllm = {
  name: "vllm",
  example: "Qwen/Qwen3-Coder-30B-A3B-Instruct",
  isModel: (model) => model.length <= 100 && MODEL2.test(model),
  usage: (body) => openAiUsage(body)
};
var HUB_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,94}[A-Za-z0-9])?$/;
function isHuggingFaceId(text) {
  const [namespace = "", name = "", ...rest] = text.split("/");
  return rest.length === 0 && [namespace, name].every((part) => HUB_NAME.test(part) && !/--|\.\./.test(part));
}
var VLLM_VERSION = "0.32.0";
var VLLM_MIN_CUDA = "13.0";
var VLLM_PORT = 8e3;
var VLLM_URL = `http://127.0.0.1:${VLLM_PORT}`;
var VLLM_TOOL_PARSERS = [
  "dots",
  "deepseek_v3",
  "deepseek_v31",
  "deepseek_v32",
  "deepseek_v4",
  "deepseek_v41",
  "cohere_command3",
  "cohere_command4",
  "ernie45",
  "glm45",
  "glm47",
  "ling3",
  "granite-20b-fc",
  "granite",
  "granite4",
  "hermes",
  "hf",
  "poolside_v1",
  "hunyuan_a13b",
  "hy_v3",
  "hy_v4",
  "internlm",
  "jamba",
  "lfm2",
  "kimi_k2",
  "kimi_k3",
  "k2_horizon",
  "llama3_json",
  "llama4_json",
  "llama4_pythonic",
  "longcat",
  "mimo",
  "minimax_m2",
  "minimax_m3",
  "minicpm5",
  "mistral",
  "olmo3",
  "plamo3",
  "muse_glimmer",
  "openai",
  "phi4_mini_json",
  "pythonic",
  "qwen3_coder",
  "qwen3_json",
  "qwen3_xml",
  "seed_oss",
  "step3",
  "step3p5",
  "inkling",
  "xlam",
  "gigachat3",
  "functiongemma",
  "gemma4",
  "apertus"
];
var VLLM_REASONING_PARSERS = [
  "deepseek_r1",
  "deepseek_v3",
  "deepseek_v4",
  "deepseek_v41",
  "poolside_v1",
  "cohere_command3",
  "cohere_command4",
  "ernie45",
  "gemma4",
  "glm45",
  "glm47",
  "ling3",
  "openai_gptoss",
  "granite",
  "granite_thinking_parser",
  "hf",
  "holo2",
  "hunyuan_a13b",
  "hy_v3",
  "hy_v4",
  "kimi_k2",
  "kimi_k3",
  "k2_horizon",
  "mimo",
  "minicpmv",
  "minimax_m2",
  "minimax_m2_append_think",
  "minimax_m3",
  "mistral",
  "nemotron_v3",
  "olmo3",
  "plamo3",
  "muse_glimmer",
  "qwen3",
  "seed_oss",
  "step3",
  "step3p5",
  "inkling"
];
var VLLM_SPECULATIVE_METHODS = [
  "mtp",
  "ngram",
  "eagle3",
  "dflash",
  "dspark",
  "draft_model"
];
var DRAFT_MODEL_METHODS = /* @__PURE__ */ new Set([
  "eagle3",
  "dflash",
  "dspark",
  "draft_model"
]);
var VLLM_SETTINGS = {
  "max-model-len": { argument: "--max-model-len", value: { kind: "count", min: 1 } },
  "max-num-seqs": { argument: "--max-num-seqs", value: { kind: "count", min: 1 } },
  "gpu-memory-utilization": { argument: "--gpu-memory-utilization", value: { kind: "fraction" } },
  "kv-cache-dtype": {
    argument: "--kv-cache-dtype",
    value: {
      kind: "choice",
      values: ["auto", "bfloat16", "float16", "fp8", "fp8_e4m3", "fp8_e5m2"]
    }
  },
  "enable-prefix-caching": { argument: "--enable-prefix-caching", value: { kind: "boolean" } },
  "max-num-batched-tokens": {
    argument: "--max-num-batched-tokens",
    value: { kind: "count", min: 1 }
  },
  "tool-call-parser": {
    argument: "--tool-call-parser",
    value: { kind: "choice", values: VLLM_TOOL_PARSERS }
  },
  "reasoning-parser": {
    argument: "--reasoning-parser",
    value: { kind: "choice", values: VLLM_REASONING_PARSERS }
  },
  "speculative-method": {
    argument: "method",
    value: { kind: "choice", values: VLLM_SPECULATIVE_METHODS }
  },
  "speculative-tokens": { argument: "num_speculative_tokens", value: { kind: "count", min: 1 } },
  "speculative-model": { argument: "model", value: { kind: "model" } },
  "language-model-only": { argument: "--language-model-only", value: { kind: "boolean" } },
  "enforce-eager": { argument: "--enforce-eager", value: { kind: "boolean" } },
  "async-scheduling": { argument: "--async-scheduling", value: { kind: "boolean" } }
};
var SPECULATIVE_KEYS = ["speculative-method", "speculative-tokens", "speculative-model"];
var SERVED = "Codeman serves the run's model on the pod's loopback, behind its gateway";
var LOOPBACK = "only Codeman's gateway calls vLLM, from the pod's loopback";
var CODE = "it loads code or files that Codeman does not ship in the pod image";
var DOWNLOADS = "Codeman has vLLM download public models from Hugging Face, onto the pod's disk";
var ONE_GPU = "a pod has one GPU";
var OFF_GPU = "it moves weights or the cache off the GPU, which runs much slower";
var SENDS = "it sends the runs' data, with the repository's code in it, off the pod";
var WRITES = "it writes the runs' requests, with the repository's code in them, to the pod's log";
var REFUSED_VLLM_SETTINGS = {
  host: SERVED,
  port: SERVED,
  uds: SERVED,
  "api-key": SERVED,
  "served-model-name": SERVED,
  model: SERVED,
  "enable-auto-tool-choice": "Codeman always turns it on: its agents work through tool calls",
  "allowed-origins": LOOPBACK,
  "ssl-keyfile": LOOPBACK,
  "root-path": LOOPBACK,
  middleware: CODE,
  "tool-parser-plugin": CODE,
  "reasoning-parser-plugin": CODE,
  "chat-template": CODE,
  "trust-remote-code": "it runs the model repository's code beside the runs' requests",
  "download-dir": DOWNLOADS,
  "load-format": DOWNLOADS,
  "hf-token": DOWNLOADS,
  "tensor-parallel-size": ONE_GPU,
  "pipeline-parallel-size": ONE_GPU,
  "data-parallel-size": ONE_GPU,
  "cpu-offload-gb": OFF_GPU,
  "kv-offloading-size": OFF_GPU,
  "kv-offloading-backend": OFF_GPU,
  "kv-transfer-config": SENDS,
  "kv-events-config": SENDS,
  "otlp-traces-endpoint": SENDS,
  "enable-log-requests": WRITES,
  "enable-log-outputs": WRITES
};
function refusal(key) {
  return REFUSED_VLLM_SETTINGS[key.startsWith("ssl-") ? "ssl-keyfile" : key];
}
function keyOf2(written) {
  return written.toLowerCase().replace(/^--/, "").replaceAll("_", "-");
}
var FRACTION = /^(?:0?\.[0-9]+|0|1|[01]\.[0-9]+)$/;
function vllmSetting(key, text) {
  const fail = (error2) => ({ ok: false, error: error2 });
  const setting = VLLM_SETTINGS[key];
  if (!setting) {
    const kebab = keyOf2(key);
    const refused = refusal(kebab);
    if (refused) return fail(`\`vllm\` cannot set \`${kebab}\`: ${refused}.`);
    if (kebab !== key && VLLM_SETTINGS[kebab]) {
      return fail(
        `\`vllm\` takes its keys in kebab-case, without \`--\`: write \`${kebab}\`, not \`${key}\`.`
      );
    }
    if (kebab === "speculative-config") {
      return fail(
        "`vllm` takes speculative decoding as keys of their own, since the settings file holds no JSON: `speculative-method`, `speculative-tokens` and `speculative-model`."
      );
    }
    return fail(
      `\`vllm\` does not accept \`${key}\`; it takes ${list2(Object.keys(VLLM_SETTINGS).map((name) => `\`${name}\``))} (docs/settings/vllm.md).`
    );
  }
  const { value } = setting;
  switch (value.kind) {
    case "count": {
      const number = /^[0-9]+$/.test(text) ? Number(text) : Number.NaN;
      return Number.isSafeInteger(number) && number >= value.min ? { ok: true, value: String(number) } : fail(`\`vllm\`'s \`${key}\` must be a whole number, at least ${value.min}.`);
    }
    case "fraction": {
      const number = FRACTION.test(text) ? Number(text) : Number.NaN;
      return number > 0 && number <= 1 ? { ok: true, value: String(number) } : fail(`\`vllm\`'s \`${key}\` must be a number above 0 and at most 1, such as \`0.9\`.`);
    }
    case "boolean":
      return text === "true" || text === "false" ? { ok: true, value: text } : fail(`\`vllm\`'s \`${key}\` must be \`true\` or \`false\`.`);
    case "choice":
      if (value.values.includes(text)) return { ok: true, value: text };
      return fail(
        value.values.length > 10 ? `\`vllm\`'s \`${key}\` must be one of vLLM ${VLLM_VERSION}'s, such as \`${value.values.includes("qwen3_xml") ? "qwen3_xml" : "qwen3"}\`, not \`${text}\` (docs/settings/vllm.md).` : `\`vllm\`'s \`${key}\` must be one of ${value.values.map((v) => `\`${v}\``).join(", ")}.`
      );
    case "model":
      return isHuggingFaceId(text) ? { ok: true, value: text } : fail(
        `\`vllm\`'s \`${key}\` must be a Hugging Face model ID, such as \`Qwen/Qwen3-0.6B\`.`
      );
  }
}
function vllmBlockProblem(settings) {
  const method = settings?.["speculative-method"];
  const tokens = settings?.["speculative-tokens"];
  const model = settings?.["speculative-model"];
  if (method === void 0) {
    return tokens !== void 0 || model !== void 0 ? "`vllm`'s `speculative-tokens` and `speculative-model` go with `speculative-method`." : void 0;
  }
  if (tokens === void 0) {
    return `\`vllm\`'s \`speculative-method\` needs \`speculative-tokens\`, the tokens drafted per step, such as \`3\`.`;
  }
  if (DRAFT_MODEL_METHODS.has(method) && model === void 0) {
    return `\`vllm\`'s \`speculative-method: ${method}\` needs \`speculative-model\`, its draft model's Hugging Face ID.`;
  }
  if (!DRAFT_MODEL_METHODS.has(method) && model !== void 0) {
    return `\`vllm\`'s \`speculative-method: ${method}\` takes no \`speculative-model\`.`;
  }
  return void 0;
}
function vllmArguments(settings) {
  const checked = checkedVllm(settings);
  const problem = vllmBlockProblem(checked);
  if (problem) throw new Error(problem);
  const args = [];
  const speculative = {};
  for (const [key, value] of Object.entries(checked)) {
    const setting = VLLM_SETTINGS[key];
    if (SPECULATIVE_KEYS.includes(key)) {
      speculative[setting.argument] = setting.value.kind === "count" ? Number(value) : value;
    } else if (setting.value.kind === "boolean") {
      args.push(value === "true" ? setting.argument : setting.argument.replace(/^--/, "--no-"));
    } else {
      args.push(setting.argument, value);
    }
  }
  if (Object.keys(speculative).length > 0) {
    const { method, num_speculative_tokens, model } = speculative;
    args.push(
      "--speculative-config",
      JSON.stringify({ method, num_speculative_tokens, ...model ? { model } : {} })
    );
  }
  return args;
}
function checkedVllm(settings) {
  const entries = Object.entries(settings ?? {}).map(([key, text]) => {
    const checked = vllmSetting(key, text);
    if (!checked.ok) throw new Error(checked.error);
    return [key, checked.value];
  });
  return Object.fromEntries(entries.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
}
function parseVllmSettings(text) {
  if (text === void 0 || text.trim() === "") return { ok: true, value: {} };
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: "CODEMAN_VLLM is not JSON." };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { ok: false, error: "CODEMAN_VLLM is not an object of settings." };
  }
  for (const [key, value] of Object.entries(parsed)) {
    if (!VLLM_SETTINGS[key] || typeof value !== "string") {
      return { ok: false, error: `CODEMAN_VLLM sets \`${key}\`, which Codeman does not.` };
    }
  }
  try {
    const value = checkedVllm(parsed);
    const problem = vllmBlockProblem(value);
    if (problem) return { ok: false, error: `CODEMAN_VLLM: ${problem}` };
    return { ok: true, value };
  } catch (error2) {
    return {
      ok: false,
      error: `CODEMAN_VLLM: ${error2 instanceof Error ? error2.message : String(error2)}`
    };
  }
}
function list2(items) {
  return items.length < 2 ? items[0] ?? "" : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

// src/gateway/gateway.ts
import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  createServer,
  request as httpRequest
} from "node:http";
import { request as httpsRequest } from "node:https";

// src/gateway/usage.ts
function busySpans(records, idleMs, now, samples = []) {
  const spans = merge(records.map((record) => [record.start, (record.end ?? now) + idleMs]));
  const unbilledSpans = [];
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1];
    const b = samples[i];
    if (unbilled(a) && unbilled(b)) unbilledSpans.push([a.at, b.at]);
  }
  return subtract(spans, merge(unbilledSpans));
}
function busyMs(records, idleMs, now, samples = []) {
  return busySpans(records, idleMs, now, samples).reduce((sum, [from, to]) => sum + to - from, 0);
}
function merge(spans) {
  const merged = [];
  for (const [from, to] of [...spans].sort((a, b) => a[0] - b[0])) {
    const last = merged[merged.length - 1];
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  return merged;
}
function subtract(spans, holes) {
  const left = [];
  let first = 0;
  for (const [from, to] of spans) {
    let start = from;
    while (first < holes.length && holes[first][1] <= start) first++;
    for (let i = first; i < holes.length && holes[i][0] < to; i++) {
      const [holeFrom, holeTo] = holes[i];
      if (holeFrom > start) left.push([start, holeFrom]);
      start = Math.max(start, holeTo);
    }
    if (start < to) left.push([start, to]);
  }
  return left;
}
function unbilled(sample) {
  return sample.workers === "starting" || sample.workers === "none";
}
function meterCost(meter, start, records, now, samples = []) {
  const ms = meter.kind === "time" ? Math.max(0, now - start) : busyMs(records, meter.idleMs, now, samples);
  return ms / 1e3 * meter.pricePerSecond;
}
function partsCost(parts) {
  return parts ? parts.processing + parts.idle + parts.start : 0;
}
function podSplit(runs, kept, now, pricePerSecond) {
  const changes = [];
  const span = (from, to, enter, leave) => {
    const end = Math.min(to ?? now, now);
    if (end <= from) return;
    changes.push({ at: from, apply: enter }, { at: end, apply: leave });
  };
  const waiting = /* @__PURE__ */ new Set();
  const open = /* @__PURE__ */ new Set();
  const openByTask = /* @__PURE__ */ new Map();
  const processing = /* @__PURE__ */ new Map();
  let inProcess = 0;
  const keepers = /* @__PURE__ */ new Map();
  const count2 = (map, key, delta) => {
    const value = (map.get(key) ?? 0) + delta;
    if (value > 0) map.set(key, value);
    else map.delete(key);
  };
  for (const run of runs) {
    const opened = Math.max(run.opened, run.start);
    const end = run.end === void 0 ? void 0 : Math.max(run.end, opened);
    span(
      run.start,
      opened,
      () => waiting.add(run),
      () => waiting.delete(run)
    );
    span(
      opened,
      end,
      () => {
        open.add(run);
        count2(openByTask, run.task, 1);
      },
      () => {
        open.delete(run);
        count2(openByTask, run.task, -1);
      }
    );
    const until = Math.min(end ?? now, now);
    for (const request of run.requests) {
      span(
        Math.max(request.from, opened),
        Math.min(request.to ?? until, until),
        () => {
          count2(processing, run, 1);
          inProcess++;
        },
        () => {
          count2(processing, run, -1);
          inProcess--;
        }
      );
    }
  }
  for (const keep of kept) {
    span(
      keep.from,
      keep.to,
      () => count2(keepers, keep.task, 1),
      () => count2(keepers, keep.task, -1)
    );
  }
  changes.sort((a, b) => a.at - b.at);
  const split = { runs: /* @__PURE__ */ new Map(), kept: /* @__PURE__ */ new Map() };
  for (const run of runs) split.runs.set(run.id, { processing: 0, idle: 0, start: 0 });
  const add = (run, kind, amount2) => {
    const parts = split.runs.get(run.id);
    parts[kind] += amount2;
  };
  for (let i = 0; i < changes.length; ) {
    const at = changes[i].at;
    while (i < changes.length && changes[i].at === at) {
      changes[i].apply();
      i++;
    }
    const next = changes[i]?.at;
    if (next === void 0) break;
    const seconds = (next - at) / 1e3;
    if (inProcess > 0) {
      for (const [run, requests3] of processing) {
        add(run, "processing", seconds * run.pricePerSecond * requests3 / inProcess);
      }
    } else if (open.size > 0) {
      for (const run of open) {
        const runsOfTask = openByTask.get(run.task) ?? 1;
        add(run, "idle", seconds * run.pricePerSecond / (openByTask.size * runsOfTask));
      }
    } else if (waiting.size > 0) {
      for (const run of waiting) add(run, "start", seconds * run.pricePerSecond / waiting.size);
    } else {
      for (const task of keepers.keys()) {
        split.kept.set(
          task,
          (split.kept.get(task) ?? 0) + seconds * pricePerSecond / keepers.size
        );
      }
    }
  }
  return split;
}
function requestTimes(records, now) {
  let processingMs = 0;
  let waitingMs = 0;
  for (const record of records) {
    const end = Math.min(record.end ?? now, now);
    if (record.forwarded !== void 0) processingMs += Math.max(0, end - record.forwarded);
    waitingMs += Math.max(0, Math.min(record.forwarded ?? end, end) - record.start);
  }
  return { processingMs, waitingMs };
}
function summarize(records, meter, start, now, samples = []) {
  let inputTokens = 0;
  let outputTokens = 0;
  let maxInputTokens;
  let rates = 0;
  let measured = 0;
  for (const record of records) {
    inputTokens += record.input ?? 0;
    outputTokens += record.output ?? 0;
    if (record.input !== void 0) maxInputTokens = Math.max(maxInputTokens ?? 0, record.input);
    const from = record.firstByte ?? record.start;
    if (record.streamed && record.output && record.end !== void 0 && record.end > from) {
      rates += record.output / ((record.end - from) / 1e3);
      measured++;
    }
  }
  return {
    requests: records.length,
    inputTokens,
    outputTokens,
    maxInputTokens,
    tokensPerSecond: measured > 0 ? rates / measured : void 0,
    cost: meterCost(meter, start, records, now, samples),
    start,
    end: now,
    ...meter.kind === "busy" ? { busy: busySpans(records, meter.idleMs, now, samples) } : {}
  };
}
var EventReader = class {
  #buffer = "";
  #onData;
  constructor(onData) {
    this.#onData = onData;
  }
  /** Whether the text read so far ends at an event's end. */
  get atBoundary() {
    return this.#buffer === "" && this.#ended;
  }
  #ended = true;
  feed(text) {
    this.#buffer += text;
    const lines = this.#buffer.split(/\r?\n/);
    this.#buffer = lines.pop() ?? "";
    for (const line of lines) {
      this.#ended = line === "";
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (payload === "" || payload === "[DONE]") continue;
      try {
        this.#onData(JSON.parse(payload));
      } catch {
      }
    }
    if (this.#buffer !== "") this.#ended = false;
  }
};

// src/gateway/gateway.ts
var ROUTES = /* @__PURE__ */ new Set(["POST /v1/chat/completions", "POST /v1/completions", "GET /v1/models"]);
var COMPLETIONS = /* @__PURE__ */ new Set(["POST /v1/chat/completions", "POST /v1/completions"]);
var RUN_ROUTE = "/run";
var TASK = /^\d{1,12}$/;
var GROUP = /^[\w.-]{1,100}$/;
var AGENT = /^[a-z][a-z0-9-]{0,63}$/;
var MAX_BODY_BYTES = 32 * 1024 * 1024;
var KEEP_ALIVE_MS = 2e4;
function sha256(text) {
  return createHash("sha256").update(text).digest("hex");
}
function gatewayBuild(file, node = process.version) {
  try {
    return { node, sha256: createHash("sha256").update(readFileSync(file)).digest("hex") };
  } catch {
    return { node, sha256: void 0 };
  }
}
function matches(token, hash) {
  if (!token || !hash) return false;
  const given = Buffer.from(sha256(token), "hex");
  const expected = Buffer.from(hash, "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}
var SPENT = {
  status: 402,
  code: "budget_exceeded",
  message: "This run's budget is spent."
};
function otherStop(message) {
  return { status: 503, code: "run_stopped", message };
}
var RunStopped = class extends Error {
  stop;
  constructor(stop2) {
    super(stop2.message);
    this.stop = stop2;
  }
};
var GATEWAY_VERSION = 2;
var Gateway = class {
  #options;
  #now;
  /** Every run, in the order they started. */
  #runs = [];
  /** When each task kept the pod between its runs. */
  #kept = [];
  #nextId = 1;
  /** The requests forwarded to the engine and not ended yet, which hold a place each. */
  #atEngine = 0;
  /** The requests waiting for a place, first come, first served. */
  #queue = [];
  #parallel;
  /** The group of runs that share the pod, as the last run that named one gave it. */
  group;
  /** The last time a request arrived or a run started or ended. */
  lastActivity;
  ready = false;
  contextLength;
  /** The Ollama variables from the pod's settings that it gave Ollama, which the status reports. */
  ollama = {};
  /** The vLLM settings of the pod that it gave vLLM, by key, which the status reports. */
  vllm;
  /** How the pod's model was fitted to its GPU, once it serves; the status reports it. */
  fit;
  /**
   * Why the model could not be served, which `/admin/status` reports; `/health` says only that
   * it failed, since it takes no token.
   */
  failure;
  constructor(options) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
    this.lastActivity = this.#now();
  }
  /**
   * The requests the engine processes at once, its parallel requests as the fit served them
   * (the plan to count a pod's cost by its requests, decision 1): completions beyond them wait in
   * the gateway's queue, so that a request's processing starts when the gateway forwards it.
   * Undefined forwards every request at once, as the agent job's gateway for Serverless does.
   */
  get parallel() {
    return this.#parallel;
  }
  set parallel(value) {
    this.#parallel = value === void 0 ? void 0 : Math.max(1, Math.floor(value));
    this.#drain();
  }
  /** How many completions wait in the queue now. */
  get queued() {
    return this.#queue.length;
  }
  /**
   * Takes a place at the engine for a completion, at once when one is free and nothing waits,
   * else once the requests before it took theirs and one ended. Rejects with the signal's reason
   * when it is aborted first, as when its agent stops waiting or its run stops: it then leaves the
   * queue, and takes no place.
   */
  #take(signal) {
    if (signal.aborted) return Promise.reject(signal.reason);
    if (this.#queue.length === 0 && this.#free()) {
      this.#atEngine++;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const waiter = {
        grant: () => {
          signal.removeEventListener("abort", leave);
          this.#atEngine++;
          resolve();
        }
      };
      const leave = () => {
        const index = this.#queue.indexOf(waiter);
        if (index >= 0) this.#queue.splice(index, 1);
        reject(signal.reason);
      };
      signal.addEventListener("abort", leave, { once: true });
      this.#queue.push(waiter);
    });
  }
  /** Frees a place at the engine, and gives it to the first request waiting. */
  #leave() {
    this.#atEngine--;
    this.#drain();
  }
  #free() {
    return this.#parallel === void 0 || this.#atEngine < this.#parallel;
  }
  #drain() {
    while (this.#queue.length > 0 && this.#free()) this.#queue.shift().grant();
  }
  /**
   * Starts a run. A run of a task replaces that task's earlier one; a run that names no task
   * replaces every run, as when the gateway served one at a time. A team's agents, which name
   * themselves, run at once: each replaces only its own agent's earlier run, and its task's runs
   * that name no agent.
   */
  startRun(settings) {
    const now = this.#now();
    const task = settings.task ?? "";
    const replaces = (run) => task === "" || run.task === task && (settings.agent === void 0 || run.agent === void 0 || run.agent === settings.agent);
    for (const run of this.#runs) {
      if (!run.closed && replaces(run)) {
        this.#end(run, now);
        run.closed = true;
      }
    }
    this.release(task);
    this.#runs.push({
      ...settings,
      id: this.#nextId++,
      task,
      opened: now,
      active: true,
      records: [],
      samples: [],
      lastActivity: now,
      open: /* @__PURE__ */ new Set()
    });
    if (settings.group) this.group = settings.group;
    this.lastActivity = now;
  }
  /**
   * Records what the provider said of the workers, for each run's busy meter. A request that
   * waits `noWorkerMs` while every sample sees no worker starting or running stops its run;
   * unknown samples neither prove a worker nor its absence.
   */
  observe(sample) {
    for (const run of this.#runs.filter((one) => one.active)) {
      run.samples.push(sample);
      const limit = this.#options.noWorkerMs;
      const waiting = run.records.some((record) => record.end === void 0);
      if (limit === void 0 || sample.workers === void 0) continue;
      if (!waiting || sample.workers !== "none") {
        run.noWorkerSince = void 0;
        continue;
      }
      run.noWorkerSince ??= sample.at;
      if (sample.at - run.noWorkerSince >= limit) {
        const minutes = Math.round(limit / 6e4);
        this.#stop(
          run,
          otherStop(
            `No worker of the endpoint started or ran for ${minutes} minutes while a request waited, as when it has no GPU.`
          )
        );
      }
    }
  }
  /** Stops serving a run: its waiting requests get `stop`'s answer, and so do new ones. */
  #stop(run, stop2) {
    if (!run.active) return;
    this.#end(run, this.#now());
    run.stopped = stop2;
    this.#log(stop2.message);
    for (const abort of run.open) abort.abort(new RunStopped(stop2));
    this.#options.onStop?.(stop2.message);
  }
  #end(run, now) {
    run.active = false;
    run.end ??= now;
    this.lastActivity = now;
  }
  /**
   * Ends a run, by its token's hash, or the last one: its token stops working. With `keep`, its
   * task keeps the pod for its next run, and is given the pod's time while no run uses it.
   * Returns what the run used. A run already ended or stopped keeps its end, so calling it again,
   * as a key job that retries does, returns the same usage.
   */
  endRun(options = {}) {
    const run = this.#find(options.tokenSha256);
    if (!run) return void 0;
    const now = this.#now();
    this.#end(run, now);
    run.closed = true;
    if (options.keep && run.task && !this.#keepers().includes(run.task)) {
      this.#kept.push({ task: run.task, from: now });
    }
    const usage = this.usage(run.tokenSha256);
    return run.task ? { ...usage, share: this.#share(run.task, now) } : usage;
  }
  /** The task no longer keeps the pod: it does not go on to another run now. */
  release(task) {
    const now = this.#now();
    for (const span of this.#kept) if (span.task === task && span.to === void 0) span.to = now;
  }
  /**
   * What a run, by its token's hash, or the last one, used so far. On a pod, also its processing,
   * idle and start costs, which add up to its cost, and its requests' processing and waiting times.
   */
  usage(tokenSha256) {
    const run = this.#find(tokenSha256);
    if (!run) return void 0;
    const now = run.end ?? this.#now();
    const usage = summarize(run.records, run.meter, run.start, now, run.samples);
    if (run.meter.kind !== "time") return { ...usage, cost: this.#cost(run) };
    const parts = this.#split(this.#now()).runs.get(run.id) ?? { processing: 0, idle: 0, start: 0 };
    const podTime = { ...parts, ...requestTimes(run.records, now) };
    return { ...usage, cost: partsCost(parts), podTime };
  }
  #find(tokenSha256) {
    if (tokenSha256 === void 0) return this.#runs.at(-1);
    return this.#runs.findLast((run) => run.tokenSha256 === tokenSha256);
  }
  /** Whether a run is being served. */
  get serving() {
    return this.#runs.some((run) => run.active);
  }
  /** Whether a run the gateway stopped, for its budget or its silence, waits for its key job. */
  get awaitingClose() {
    return this.#runs.some((run) => run.stopped !== void 0 && !run.closed);
  }
  /** The runs being served, for the pod's limits. */
  get runs() {
    return this.#runs.filter((run) => run.active).map((run) => ({ deadline: this.#deadline(run), lastActivity: run.lastActivity }));
  }
  /** When the first of the runs' budgets is spent, for a meter that knows in advance. */
  get deadline() {
    const deadlines = this.runs.flatMap(
      (run) => run.deadline === void 0 ? [] : [run.deadline]
    );
    return deadlines.length > 0 ? Math.min(...deadlines) : void 0;
  }
  /**
   * When a pod's run would spend its budget, were it alone from now on: other runs only make it
   * later, so the pod checks again.
   */
  #deadline(run) {
    if (!run.active || run.meter.kind !== "time") return void 0;
    const now = this.#now();
    return now + Math.floor((run.limit - this.#cost(run)) / run.meter.pricePerSecond * 1e3);
  }
  /**
   * Stops the runs whose budget is spent or whose agent made no request for `runIdleMs`, alone or
   * all together: from then on they take none of the pod's time. Their key jobs still end them
   * and read their usage; a pod left without a run waits for them (`expiry`).
   */
  expireRuns(runIdleMs) {
    const now = this.#now();
    for (const run of this.#runs.filter((one) => one.active)) {
      if (!this.#withinBudget(run)) this.#stop(run, SPENT);
      else if (now - run.lastActivity >= runIdleMs) {
        this.#stop(run, otherStop("This run made no request for too long."));
      }
    }
  }
  /**
   * What a run cost so far: on a pod, its processing, idle and start together; on Serverless,
   * its workers' busy time.
   */
  #cost(run) {
    const now = this.#now();
    if (run.meter.kind === "busy") {
      return meterCost(run.meter, run.start, run.records, run.end ?? now, run.samples);
    }
    return partsCost(this.#split(now).runs.get(run.id));
  }
  /** The pod's split among its runs, by their requests, and the tasks that keep it. */
  #split(now) {
    const runs = [];
    for (const run of this.#runs) {
      if (run.meter.kind !== "time") continue;
      runs.push({
        id: run.id,
        task: run.task,
        start: run.start,
        opened: run.opened,
        end: run.end,
        pricePerSecond: run.meter.pricePerSecond,
        requests: run.records.flatMap(
          (record) => record.forwarded === void 0 ? [] : [{ from: record.forwarded, to: record.end }]
        )
      });
    }
    return podSplit(runs, this.#kept, now, runs.at(-1)?.pricePerSecond ?? 0);
  }
  #share(task, now) {
    const split = this.#split(now);
    let taskCost = split.kept.get(task) ?? 0;
    for (const run of this.#runs) {
      if (run.task === task) taskCost += partsCost(split.runs.get(run.id));
    }
    const tasks = (runs) => [
      ...new Set(runs.map((run) => run.task).filter((one) => one !== ""))
    ];
    return {
      taskCost,
      tasks: tasks(this.#runs),
      active: tasks(this.#runs.filter((run) => run.active)),
      keepers: this.#keepers()
    };
  }
  #keepers() {
    return [...new Set(this.#kept.filter((span) => span.to === void 0).map((s) => s.task))];
  }
  /** Whether a run may still spend. */
  #withinBudget(run) {
    return this.#cost(run) < run.limit;
  }
  status() {
    const active = this.#runs.filter((run) => run.active);
    return {
      version: GATEWAY_VERSION,
      engine: this.#options.engine.name,
      // Optional fields: Codeman reads neither, so older gateways' lack of them changes nothing.
      ...this.#options.build ? { node: this.#options.build.node, gatewaySha256: this.#options.build.sha256 } : {},
      ready: this.ready,
      contextLength: this.contextLength,
      ollama: this.ollama,
      vllm: this.vllm,
      fit: this.fit,
      failure: this.failure,
      serving: this.serving,
      deadline: this.deadline,
      // Optional too: the queue's width and its length now.
      ...this.#parallel === void 0 ? {} : { parallel: this.#parallel, queued: this.queued },
      lastActivity: this.lastActivity,
      group: this.group,
      tasks: [...new Set(this.#runs.map((run) => run.task).filter((task) => task !== ""))],
      active: [...new Set(active.map((run) => run.task).filter((task) => task !== ""))],
      keepers: this.#keepers()
    };
  }
  /** Listens on `host` (the loopback by default) and a free port unless one is given. */
  async listen(host = "127.0.0.1", port = 0) {
    const server = createServer((request, response) => {
      this.handle(request, response).catch((error2) => {
        this.#log(`Request failed: ${error2 instanceof Error ? error2.message : String(error2)}`);
        if (!response.headersSent) send(response, 500, { error: { message: "Gateway error." } });
        else response.end();
      });
    });
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, host, () => {
        server.off("error", reject);
        resolve();
      });
    });
    const address = server.address();
    return { server, url: `http://${host}:${address.port}` };
  }
  async handle(request, response) {
    const path = (request.url ?? "/").split("?")[0] ?? "/";
    const route = `${request.method} ${path}`;
    if (route === "GET /health") {
      return send(response, 200, { ready: this.ready, ...this.failure ? { failed: true } : {} });
    }
    if (path.startsWith("/admin/") || path === "/usage")
      return this.#admin(route, request, response);
    if (route === `GET ${RUN_ROUTE}`) return this.#spend(request, response);
    if (!ROUTES.has(route)) return send(response, 404, error("Not found."));
    const token = bearer(request);
    const run = this.#runs.findLast((one) => matches(token, one.tokenSha256));
    if (run?.stopped) return answer(response, run.stopped);
    if (!run?.active) return send(response, 401, error("Invalid token."));
    this.lastActivity = run.lastActivity = this.#now();
    if (!this.#withinBudget(run)) return answer(response, SPENT);
    if (!this.ready) return send(response, 503, error("The model is not loaded yet."));
    await this.#forward(run, request, response, path);
  }
  /**
   * A run's spend, to its own token, until its key job ends it. A read is not the agent's
   * activity: the agent job watches a silent run too, which must still stop.
   */
  #spend(request, response) {
    const token = bearer(request);
    const run = this.#runs.findLast((one) => matches(token, one.tokenSha256));
    if (!run || run.closed) {
      send(response, 401, error("Invalid token."));
      return;
    }
    const cost = this.#cost(run);
    const spent = run.stopped === SPENT || cost >= run.limit;
    send(response, 200, { cost, limit: run.limit, spent });
  }
  async #admin(route, request, response) {
    if (!matches(bearer(request), this.#options.adminSha256)) {
      return send(response, 401, error("Invalid token."));
    }
    if (route === "GET /usage") return send(response, 200, this.usage() ?? null);
    if (route === "GET /admin/status") return send(response, 200, this.status());
    if (route === "POST /admin/run") {
      const body = parseJson(await readBody(request, 64 * 1024));
      const run = runSettings(body);
      if (!run) return send(response, 400, error("Invalid run."));
      this.startRun(run);
      return send(response, 200, this.status());
    }
    if (route === "POST /admin/end") {
      const body = parseJson(await readBody(request, 64 * 1024)) ?? {};
      const tokenSha256 = typeof body.tokenSha256 === "string" ? body.tokenSha256 : void 0;
      return send(response, 200, this.endRun({ tokenSha256, keep: body.keep === true }) ?? null);
    }
    if (route === "POST /admin/release") {
      const body = parseJson(await readBody(request, 64 * 1024)) ?? {};
      if (typeof body.task !== "string" || !TASK.test(body.task)) {
        return send(response, 400, error("Invalid task."));
      }
      this.release(body.task);
      return send(response, 200, this.status());
    }
    return send(response, 404, error("Not found."));
  }
  async #forward(run, request, response, path) {
    let body;
    let stream = false;
    if (request.method === "POST") {
      const json = parseJson(await readBody(request, MAX_BODY_BYTES));
      if (typeof json !== "object" || json === null) {
        return send(response, 400, error("The body must be a JSON object."));
      }
      const payload = json;
      stream = payload.stream === true;
      if (stream) {
        const options = typeof payload.stream_options === "object" ? payload.stream_options : {};
        payload.stream_options = { ...options, include_usage: true };
      }
      body = JSON.stringify(payload);
    }
    const record = { start: this.#now(), streamed: stream };
    run.records.push(record);
    const queued = COMPLETIONS.has(`${request.method} ${path}`);
    let placed = false;
    const abort = new AbortController();
    run.open.add(abort);
    response.on("close", () => {
      if (!response.writableFinished) abort.abort();
    });
    let lastWrite = this.#now();
    const reader = new EventReader((data) => {
      const usage = this.#options.engine.usage(data);
      if (usage) Object.assign(record, usage);
    });
    const keepAlive = stream ? setInterval(
      () => {
        if (this.#now() - lastWrite < (this.#options.keepAliveMs ?? KEEP_ALIVE_MS)) return;
        if (!response.headersSent) response.writeHead(200, SSE_HEADERS);
        if (reader.atBoundary) response.write(": keep-alive\n\n");
        lastWrite = this.#now();
      },
      Math.max(1, Math.floor((this.#options.keepAliveMs ?? KEEP_ALIVE_MS) / 2))
    ) : void 0;
    try {
      if (queued) {
        await this.#take(abort.signal);
        placed = true;
        if (!run.active) {
          record.end = this.#now();
          const stop2 = run.stopped;
          const body2 = stop2 ? error(stop2.message, stop2.code) : error("Invalid token.");
          if (!response.headersSent) send(response, stop2 ? stop2.status : 401, body2);
          else response.end(`data: ${JSON.stringify(body2)}

`);
          return;
        }
      }
      record.forwarded = this.#now();
      const reach = this.#options.send ?? this.#http;
      const upstream = await reach({
        method: request.method ?? "GET",
        path,
        body,
        signal: abort.signal
      });
      const contentType = upstream.contentType ?? "application/json";
      const status = upstream.status;
      const decoder = new TextDecoder();
      const decode = (chunk) => typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
      if (status < 200 || status >= 300) {
        let text2 = "";
        for await (const chunk of upstream.body) {
          if (text2.length < 4e3) text2 += decode(chunk);
        }
        text2 = text2.slice(0, 4e3);
        record.end = this.#now();
        if (response.headersSent) {
          response.end(
            `data: ${JSON.stringify(error(text2 || "Engine error.", `upstream_${status}`))}

`
          );
        } else {
          response.writeHead(status, { "Content-Type": contentType });
          response.end(text2);
        }
        return;
      }
      if (!response.headersSent) {
        response.writeHead(status, { "Content-Type": contentType, "Cache-Control": "no-cache" });
      }
      let text = "";
      for await (const chunk of upstream.body) {
        record.firstByte ??= this.#now();
        const part = decode(chunk);
        if (stream) reader.feed(part);
        else text += part;
        response.write(chunk);
        lastWrite = this.#now();
      }
      record.end = this.#now();
      if (!stream) {
        const usage = this.#options.engine.usage(parseJson(text));
        if (usage) Object.assign(record, usage);
      }
      response.end();
    } catch (failure) {
      record.end ??= this.#now();
      const reason = abort.signal.reason;
      const stop2 = reason instanceof RunStopped ? reason.stop : void 0;
      if (abort.signal.aborted && !stop2) return;
      if (!stop2) {
        this.#log(
          `The engine failed: ${failure instanceof Error ? failure.message : String(failure)}`
        );
      }
      const body2 = stop2 ? error(stop2.message, stop2.code) : error("The engine did not answer.");
      if (!response.headersSent) send(response, stop2 ? stop2.status : 502, body2);
      else response.end(`data: ${JSON.stringify(body2)}

`);
    } finally {
      if (placed) this.#leave();
      run.open.delete(abort);
      clearInterval(keepAlive);
      this.lastActivity = run.lastActivity = this.#now();
    }
  }
  /** The engine at `upstream`, over HTTP. */
  #http = async (request) => {
    const response = await forward(`${this.#options.upstream}${request.path.slice("/v1".length)}`, {
      method: request.method,
      headers: {
        ...request.body === void 0 ? {} : { "Content-Type": "application/json" },
        ...this.#options.upstreamHeaders
      },
      body: request.body,
      signal: request.signal
    });
    return {
      status: response.statusCode ?? 502,
      contentType: header(response.headers["content-type"]),
      body: response
    };
  };
  #log(message) {
    this.#options.log?.(message);
  }
};
function forward(url, options) {
  const request = url.startsWith("https:") ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const outgoing = request(url, {
      method: options.method,
      headers: options.headers,
      signal: options.signal
    });
    outgoing.on("response", resolve);
    outgoing.on("error", reject);
    outgoing.end(options.body);
  });
}
function header(value) {
  return Array.isArray(value) ? value[0] : value;
}
var SSE_HEADERS = {
  "Content-Type": "text/event-stream",
  "Cache-Control": "no-cache",
  Connection: "keep-alive"
};
function error(message, code) {
  return { error: { message: `Codeman gateway: ${message}`, ...code ? { code } : {} } };
}
function answer(response, stop2) {
  send(response, stop2.status, error(stop2.message, stop2.code));
}
function send(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(JSON.stringify(body));
}
function bearer(request) {
  const header2 = request.headers.authorization ?? "";
  return /^Bearer (\S+)$/.exec(header2)?.[1];
}
async function readBody(request, max) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > max) throw new Error("The request body is too large.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}
function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return void 0;
  }
}
function runSettings(body) {
  if (typeof body !== "object" || body === null) return void 0;
  const { tokenSha256, limit, start, pricePerSecond, idleSeconds, task, group, agent } = body;
  const positive2 = (value) => typeof value === "number" && Number.isFinite(value) && value > 0;
  if (typeof tokenSha256 !== "string" || !/^[0-9a-f]{64}$/.test(tokenSha256)) return void 0;
  if (!positive2(limit) || !positive2(start) || !positive2(pricePerSecond)) return void 0;
  if (task !== void 0 && (typeof task !== "string" || !TASK.test(task))) return void 0;
  if (group !== void 0 && (typeof group !== "string" || !GROUP.test(group))) return void 0;
  if (agent !== void 0 && (typeof agent !== "string" || !AGENT.test(agent) || !task)) {
    return void 0;
  }
  const named = {
    ...task ? { task } : {},
    ...group ? { group } : {},
    ...agent ? { agent } : {}
  };
  if (idleSeconds === void 0) {
    return { tokenSha256, limit, start, meter: { kind: "time", pricePerSecond }, ...named };
  }
  if (typeof idleSeconds !== "number" || !Number.isFinite(idleSeconds) || idleSeconds < 0) {
    return void 0;
  }
  return {
    tokenSha256,
    limit,
    start,
    meter: { kind: "busy", pricePerSecond, idleMs: idleSeconds * 1e3 },
    ...named
  };
}

// src/gateway/host.ts
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { delimiter, join } from "node:path";

// src/e2e.ts
var PODS = { runpod: "runpodPods", salad: "saladPods" };
var PODS_KEYS = Object.values(PODS);
var E2E = false ? redirects(process.env) : void 0;

// src/inference/gpu.ts
var DEFAULT_HOSTS = ["secure"];
var PodUnavailable = class extends Error {
};

// src/inference/runpod.ts
var API = "https://api.runpod.io/v2";
var HOUR_MS = 36e5;
var STATUS = {
  PROVISIONING: "starting",
  STARTING: "starting",
  RUNNING: "running",
  EXITED: "stopped",
  ERROR: "failed",
  TERMINATED: "terminated"
};
var CLOUDS = {
  secure: "SECURE",
  community: "COMMUNITY"
};
var CLOUD_NAMES = {
  secure: "Secure Cloud",
  community: "Community Cloud"
};
var PRIORITIES = ["on-demand"];
var Runpod = class {
  name = "runpod";
  pods;
  serverless;
  #apiKey;
  #fetch;
  #now;
  /** The catalog's GPU types, by ID, as read so far. */
  #gpus = /* @__PURE__ */ new Map();
  constructor(apiKey, fetchFn = fetch, now = () => /* @__PURE__ */ new Date()) {
    this.#apiKey = apiKey;
    this.#fetch = fetchFn;
    this.#now = now;
    this.pods = {
      price: (gpuType, host) => this.#podPrice(gpuType, host),
      memory: async (gpuType) => {
        const memory = (await this.#gpu(gpuType))?.memory;
        return typeof memory === "number" && memory > 0 ? memory : void 0;
      },
      cudaVersions: (gpuType, min, host) => this.#cudaVersions(gpuType, min, host),
      create: (spec) => this.#createPod(spec),
      get: (id) => this.#getPod(id),
      list: (env) => this.#listPods(env),
      terminate: (id) => this.#terminatePod(id),
      url: async (id, port) => `https://${id}-${port}.proxy.runpod.net`,
      billing: (ids, since) => this.#podBilling(ids, since)
    };
    this.serverless = {
      endpoint: (id) => this.#endpoint(id),
      price: (id) => this.#serverlessPrice(id),
      queueUrl: (id) => `https://api.runpod.ai/v2/${encodeURIComponent(id)}`
    };
  }
  /**
   * `GET /v2/billing`, by hour: the account's total for each hour from `start` (UTC). The API
   * snaps the window to whole hours, and takes `startTime` only with `endTime`.
   */
  async billedHours(start, end) {
    const from = new Date(start.getTime() - start.getTime() % HOUR_MS);
    const to = new Date(Math.ceil(end.getTime() / HOUR_MS) * HOUR_MS);
    const response = await this.#request(`/billing?bucketSize=hour&${window(from, to)}`);
    const hours = /* @__PURE__ */ new Map();
    for (const record of response.records ?? []) {
      const at = Date.parse(record.startTime ?? "");
      if (!Number.isFinite(at) || at < from.getTime()) continue;
      const hour = at - at % HOUR_MS;
      hours.set(hour, (hours.get(hour) ?? 0) + amount(record.totalAmount));
    }
    return hours;
  }
  /** A GPU type from Runpod's catalog, read once per type; undefined when Runpod has none. */
  #gpu(gpuType) {
    let gpu = this.#gpus.get(gpuType);
    if (!gpu) {
      gpu = this.#request(
        `/catalog/gpus/${encodeURIComponent(gpuType)}`,
        "GET",
        void 0,
        [404]
      );
      gpu.catch(() => this.#gpus.delete(gpuType));
      this.#gpus.set(gpuType, gpu);
    }
    return gpu;
  }
  async #podPrice(gpuType, host = "secure") {
    const gpu = await this.#gpu(gpuType);
    if (!gpu) {
      throw new Error(
        `Runpod has no GPU type "${gpuType}". \`gpu\` takes the GPU's ID, such as "NVIDIA RTX A6000", not its display name; see https://docs.runpod.io/references/gpu-types.`
      );
    }
    const hourly = gpu.price?.[host];
    if (gpu[host] === false || typeof hourly !== "number" || !(hourly > 0)) {
      throw new Error(`Runpod does not offer ${gpuType} on ${CLOUD_NAMES[host]}.`);
    }
    return hourly / 3600;
  }
  /**
   * `GET /v2/catalog/gpus/{id}` with the pods' availability on a cloud, from a CUDA version when
   * one is given (docs/web/runpod/get-a-gpu-type.md); undefined when Runpod has no such GPU type.
   */
  #availability(gpuType, host, minCudaVersion) {
    const query = `include=AVAILABILITY&product=POD&cloud=${CLOUDS[host]}${minCudaVersion ? `&minCudaVersion=${encodeURIComponent(minCudaVersion)}` : ""}`;
    return this.#request(
      `/catalog/gpus/${encodeURIComponent(gpuType)}?${query}`,
      "GET",
      void 0,
      [404]
    );
  }
  /** The CUDA versions a cloud offers from `min`: a missing `cudaVersions` is an empty one. */
  async #cudaVersions(gpuType, min, host = "secure") {
    const gpu = await this.#availability(gpuType, host, min);
    return (gpu?.cudaVersions ?? []).flatMap(
      ({ version, available }) => typeof version === "string" ? [{ version, available: available === true }] : []
    );
  }
  /**
   * Creates the pod on the first cloud of its `hosts` whose hosts have room (decision 9 of the
   * plan for Salad pods). With one kind of host, the pod is created there without asking, as
   * before; with several, the clouds without room, or that do not offer the GPU type, are passed
   * over, and a creation that fails moves on to the next. A `PodUnavailable` when a cloud that
   * offers the GPU type had no room, or answered `400`, Runpod's only sign of no capacity
   * (decision 3 of the plan for falling back to the next profile).
   */
  async #createPod(spec) {
    if (spec.priority !== void 0 && !PRIORITIES.includes(spec.priority)) {
      throw new Error(
        `Runpod offers no pod with the priority \`${spec.priority}\`; it offers ${PRIORITIES.map((p) => `\`${p}\``).join(", ")}.`
      );
    }
    const hosts = spec.hosts ?? DEFAULT_HOSTS;
    const [only] = hosts;
    const problems = [];
    let full = false;
    const create = async (host) => {
      try {
        return await this.#createOn(spec, host);
      } catch (error2) {
        if (hosts.length === 1 && !(error2 instanceof RunpodError && error2.status === 400)) {
          throw error2;
        }
        full ||= error2 instanceof RunpodError && error2.status === 400;
        problems.push(`${CLOUD_NAMES[host]}: ${error2 instanceof Error ? error2.message : error2}`);
        return void 0;
      }
    };
    if (hosts.length === 1 && only) {
      const pod = await create(only);
      if (pod) return pod;
    } else {
      for (const host of hosts) {
        const gpu = await this.#availability(spec.gpuType, host, spec.minCudaVersion);
        if (!gpu || gpu[host] === false) {
          problems.push(`${CLOUD_NAMES[host]} does not offer it`);
          continue;
        }
        if (!gpu.availability || gpu.availability === "NONE") {
          full = true;
          problems.push(`${CLOUD_NAMES[host]} has no room`);
          continue;
        }
        const pod = await create(host);
        if (pod) return pod;
      }
    }
    const message = `Runpod created no pod with ${spec.gpuType}${spec.minCudaVersion ? ` and CUDA ${spec.minCudaVersion} or newer` : ""}: ${problems.join("; ")}.`;
    throw full ? new PodUnavailable(message) : new Error(message);
  }
  async #createOn(spec, host) {
    const pod = await this.#request("/pods", "POST", {
      name: spec.name,
      image: spec.image,
      // The command in exec form, its program as the entry point
      // (docs/web/runpod/runpod-rest-api.md#the-containers-command).
      ...spec.command ? { entrypoint: spec.command.slice(0, 1), cmd: spec.command.slice(1) } : {},
      gpu: {
        id: spec.gpuType,
        count: 1,
        ...spec.minCudaVersion ? { minCudaVersion: spec.minCudaVersion } : {}
      },
      // Secure Cloud unless the settings' `hosts` allow Community Cloud (decision 1 of the plan
      // for Salad pods, which made decision 6 of the self-hosted inference plan a default).
      cloud: CLOUDS[host],
      env: spec.env,
      ports: [`${spec.port}/http`],
      disk: spec.diskGb
    });
    return { host, ...toPod(pod) };
  }
  async #getPod(id) {
    const pod = await this.#request(`/pods/${encodeURIComponent(id)}`, "GET", void 0, [404]);
    return pod ? toPod(pod) : void 0;
  }
  async #listPods(env) {
    const pods = [];
    let cursor;
    for (let page = 0; page < 100; page++) {
      const response = await this.#request(
        `/pods${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`
      );
      for (const pod of response.pods ?? []) {
        const found = toPod(pod);
        if (Object.entries(env).every(([name, value]) => found.env[name] === value)) {
          pods.push(found);
        }
      }
      cursor = response.pagination?.nextCursor;
      if (!response.pagination?.hasNextPage || !cursor) return pods;
    }
    throw new Error("Too many Runpod pods to list.");
  }
  async #terminatePod(id) {
    await this.#request(`/pods/${encodeURIComponent(id)}`, "DELETE", void 0, [404]);
  }
  /** `GET /v2/billing/pods`, by day, once for every pod; records are per pod per bucket. */
  async #podBilling(ids, since) {
    if (ids.length === 0) return {};
    const start = new Date(
      Date.UTC(since.getUTCFullYear(), since.getUTCMonth(), since.getUTCDate())
    );
    const now = this.#now();
    const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
    const response = await this.#request(
      `/billing/pods?bucketSize=day&${window(start, end)}`
    );
    const wanted = new Set(ids);
    const billed = {};
    for (const record of response.records ?? []) {
      if (!record.podId || !wanted.has(record.podId)) continue;
      billed[record.podId] = (billed[record.podId] ?? 0) + amount(record.totalAmount);
    }
    return billed;
  }
  async #endpoint(id) {
    const endpoint = await this.#request(
      `/serverless/${encodeURIComponent(id)}`
    );
    return {
      id: endpoint.id,
      type: endpoint.type,
      workersMin: endpoint.workers?.min ?? 0,
      workersMax: endpoint.workers?.max ?? 0,
      idleTimeoutSeconds: endpoint.workers?.idleTimeout,
      gpuCount: endpoint.gpu?.count ?? 1,
      env: endpoint.env ?? {}
    };
  }
  /**
   * The flex price of the endpoint's dearest GPU type, times its GPUs per worker: a worker may
   * land on any type of its pools. Throws when no price is listed.
   */
  async #serverlessPrice(id) {
    const endpoint = await this.#request(
      `/serverless/${encodeURIComponent(id)}`
    );
    const pools = new Set(endpoint.gpu?.pools ?? []);
    const excluded = new Set(endpoint.gpu?.excludedTypes ?? []);
    const { gpus } = await this.#request("/catalog/gpus");
    const prices = (gpus ?? []).filter((gpu) => gpu.pool && pools.has(gpu.pool) && !excluded.has(gpu.id)).map((gpu) => gpu.price?.serverless).filter((price) => typeof price === "number" && price > 0);
    if (prices.length === 0)
      throw new Error(`Runpod lists no Serverless price for endpoint ${id}.`);
    return Math.max(...prices) * (endpoint.gpu?.count ?? 1) / 3600;
  }
  async #request(path, method = "GET", body, absent = []) {
    const response = await this.#fetch(`${API}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.#apiKey}`,
        ...body === void 0 ? {} : { "Content-Type": "application/json" }
      },
      body: body === void 0 ? null : JSON.stringify(body)
    });
    if (absent.includes(response.status)) return void 0;
    if (!response.ok) {
      const problem = describeProblem(await response.text().catch(() => ""));
      throw new RunpodError(
        `Runpod ${method} ${path.split("?")[0]} failed with ${response.status}${problem ? `: ${problem}` : "."}`,
        response.status
      );
    }
    return response.status === 204 ? void 0 : response.json();
  }
};
var RunpodError = class extends Error {
  status;
  constructor(message, status) {
    super(message);
    this.status = status;
  }
};
function toPod(pod) {
  return {
    id: pod.id,
    name: pod.name,
    status: STATUS[pod.status] ?? "starting",
    image: pod.image ?? "",
    env: pod.env ?? {},
    gpuType: pod.gpu?.id,
    createdAt: new Date(pod.createdAt),
    pricePerSecond: typeof pod.cost === "number" && pod.cost > 0 ? pod.cost / 3600 : void 0,
    ...typeof pod.cudaVersion === "string" && pod.cudaVersion !== "" ? { cudaVersion: pod.cudaVersion } : {},
    ...pod.cloud === "SECURE" ? { host: "secure" } : {},
    ...pod.cloud === "COMMUNITY" ? { host: "community" } : {}
  };
}
function timestamp(date) {
  return `${date.toISOString().slice(0, 19)}Z`;
}
function window(start, end) {
  return `startTime=${encodeURIComponent(timestamp(start))}&endTime=${encodeURIComponent(timestamp(end))}`;
}
function describeProblem(body) {
  let problem;
  try {
    problem = JSON.parse(body);
  } catch {
    return void 0;
  }
  if (typeof problem !== "object" || problem === null) return void 0;
  const { title, detail, errors } = problem;
  const parts = [title, detail, ...validationErrors(errors)].filter(
    (part) => typeof part === "string" && part.trim() !== ""
  );
  if (parts.length === 0) return void 0;
  const text = parts.join(" \u2014 ").replace(/\s+/g, " ").trim();
  return text.length > 500 ? `${text.slice(0, 499)}\u2026` : text;
}
function validationErrors(errors) {
  if (Array.isArray(errors)) return errors;
  if (typeof errors !== "object" || errors === null) return [];
  return Object.entries(errors).flatMap(
    ([field, messages]) => (Array.isArray(messages) ? messages : [messages]).filter((message) => typeof message === "string").map((message) => field ? `${field}: ${message}` : message)
  );
}
function amount(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

// src/gateway/host.ts
function providerTermination(env, runpod = (key) => (
  // The e2e build's pods reach the fake Runpod (src/e2e.ts); the published build, Runpod.
  E2E ? E2E.gpu(new Runpod(key, E2E.fetch)) : new Runpod(key)
)) {
  const podId = env.RUNPOD_POD_ID;
  const key = env.RUNPOD_API_KEY;
  if (!podId || !key) return void 0;
  return () => runpod(key).pods.terminate(podId);
}
async function listenEverywhere(listen) {
  try {
    return await listen("::");
  } catch (error2) {
    if (error2.code !== "EAFNOSUPPORT") throw error2;
    return listen("0.0.0.0");
  }
}
async function findCommand(name, env) {
  for (const directory of (env.PATH ?? "").split(delimiter)) {
    if (directory === "") continue;
    const file = join(directory, name);
    if (await access(file, constants.X_OK).then(
      () => true,
      () => false
    ))
      return file;
  }
  return void 0;
}

// src/gateway/fit.ts
var FLOOR_CONTEXT = 64e3;
var CONTEXT_STEP = 4096;
var FIT_MARGIN_BYTES = 1024 * 1024 * 1024;
var KV_BYTES = { f16: 2, q8_0: 34 / 32, q4_0: 18 / 32 };
function floorContext(modelContext) {
  return Math.min(FLOOR_CONTEXT, modelContext ?? FLOOR_CONTEXT);
}
function contextCandidates(modelContext) {
  const floor = floorContext(modelContext);
  const top = modelContext ?? floor;
  const contexts = [floor];
  for (let context = (Math.floor(floor / CONTEXT_STEP) + 1) * CONTEXT_STEP; context < top; ) {
    contexts.push(context);
    context += CONTEXT_STEP;
  }
  if (top > floor) contexts.push(top);
  return contexts;
}
function kvBytesPerToken(info, kvCacheType) {
  const architecture = info["general.architecture"];
  if (typeof architecture !== "string") return void 0;
  const field = (name) => info[`${architecture}.${name}`];
  const number = (value) => typeof value === "number" && Number.isFinite(value) && value > 0 ? value : void 0;
  const numbers = (value) => Array.isArray(value) && value.every((item) => typeof item === "number" && item >= 0) ? value : void 0;
  if (field("attention.sliding_window") !== void 0) return void 0;
  const headsKv = field("attention.head_count_kv");
  const headCount = field("attention.head_count");
  const heads = number(headCount) ?? Math.max(0, ...numbers(headCount) ?? []);
  const embedding = number(field("embedding_length"));
  const keyLength = number(field("attention.key_length")) ?? (embedding && heads > 0 ? embedding / heads : void 0);
  const valueLength = number(field("attention.value_length")) ?? keyLength;
  if (!keyLength || !valueLength) return void 0;
  let kvHeads;
  const perLayer = numbers(headsKv);
  if (perLayer) kvHeads = perLayer.reduce((sum, count2) => sum + count2, 0);
  else {
    const blocks = number(field("block_count"));
    const each = number(headsKv);
    const interval = number(field("full_attention_interval"));
    if (blocks && each) kvHeads = Math.floor(blocks / (interval ?? 1)) * each;
  }
  if (!kvHeads) return void 0;
  return kvHeads * (keyLength + valueLength) * (KV_BYTES[kvCacheType ?? "f16"] ?? 2);
}
function estimateContext(candidates, facts) {
  const perToken = kvBytesPerToken(facts.info, facts.kvCacheType);
  if (!perToken || !facts.size || !facts.gpuMemoryGb) return void 0;
  const free = facts.gpuMemoryGb * 2 ** 30 - facts.size - FIT_MARGIN_BYTES - facts.gpuOverhead;
  const tokens = free / (perToken * Math.max(1, facts.parallel));
  return candidates.findLast((context) => context <= tokens) ?? candidates[0];
}
async function searchContext(candidates, start, fits) {
  if (await fits(start)) return start;
  let low = 0;
  let high = candidates.findLastIndex((context) => context < start);
  let best;
  while (low <= high) {
    const middle = low + high >> 1;
    const context = candidates[middle];
    if (await fits(context)) {
      best = context;
      low = middle + 1;
    } else high = middle - 1;
  }
  return best;
}
function placementOf(ps, model, digest) {
  const models = ps?.models;
  if (!Array.isArray(models)) return void 0;
  const entries = models;
  const named = (entry2) => [model, `${model}:latest`].some((name) => entry2.name === name || entry2.model === name);
  const entry = (digest ? entries.find((one) => one.digest === digest) : void 0) ?? entries.find(named) ?? (entries.length === 1 ? entries[0] : void 0);
  if (!entry || typeof entry.size !== "number" || typeof entry.size_vram !== "number") {
    return void 0;
  }
  return {
    size: entry.size,
    sizeVram: entry.size_vram,
    contextLength: typeof entry.context_length === "number" ? entry.context_length : void 0
  };
}
function onGpu(placement) {
  return placement !== void 0 && placement.sizeVram > 0 && placement.sizeVram >= placement.size;
}
function requests(parallel) {
  return `${parallel} parallel request${parallel === 1 ? "" : "s"}`;
}
function where(placement, error2) {
  if (!placement) return `Ollama could not load it${error2 ? ` (${error2})` : ""}`;
  const gb = (bytes) => (bytes / 1e9).toFixed(1);
  return `Ollama put ${gb(placement.size - placement.sizeVram)} of its ${gb(placement.size)} GB off the GPU, which runs much slower`;
}
function explicitMessage(model, parallel, context, placement, error2) {
  return `\`${model}\` does not fit the GPU with ${requests(parallel)} and a context of ${context} tokens: ${where(placement, error2)}. Lower \`context-length\` or \`num-parallel\` in the \`ollama\` settings, set \`kv-cache-type: q8_0\`, or use a GPU with more memory.`;
}
function floorMessage(model, parallel, context, placement, error2) {
  return `\`${model}\` does not fit the GPU with ${requests(parallel)} and a context of ${context} tokens, the least Codeman gives an agent: ${where(placement, error2)}. Give the profile fewer tasks (\`tasks\` or \`max-tasks\`) or set a smaller \`num-parallel\`, set \`kv-cache-type: q8_0\` in the \`ollama\` settings, or use a GPU with more memory.`;
}

// src/gateway/pod.ts
var GATEWAY_PORT = 8080;
var FAILURE_GRACE_MS = 2 * 6e4;
function expiry(state, policy, now) {
  if (!state.ready) {
    return now >= policy.startBy ? "the model was not served in time" : void 0;
  }
  if (state.serving || now - state.lastActivity < policy.keptIdleMs) return void 0;
  return state.awaitingClose ? "it stopped its runs, and no key job ended them in time" : "no run came to use it";
}
function podSettings(env) {
  const model = env.CODEMAN_MODEL;
  const adminSha256 = env.CODEMAN_ADMIN_SHA256;
  const startBy = Date.parse(env.CODEMAN_START_BY ?? "");
  const keptIdle = Number(env.CODEMAN_KEPT_IDLE_MINUTES ?? "15");
  const runIdle = Number(env.CODEMAN_RUN_IDLE_MINUTES ?? "30");
  if (!model || !adminSha256 || !/^[0-9a-f]{64}$/.test(adminSha256) || Number.isNaN(startBy)) {
    throw new Error("CODEMAN_MODEL, CODEMAN_ADMIN_SHA256 and CODEMAN_START_BY are required.");
  }
  if (!(keptIdle > 0) || !(runIdle > 0)) throw new Error("Idle limits must be positive.");
  return {
    model,
    engine: env.CODEMAN_ENGINE || "ollama",
    adminSha256,
    policy: { startBy, keptIdleMs: keptIdle * 6e4, runIdleMs: runIdle * 6e4 },
    ollama: parseOllamaVariables(env.CODEMAN_OLLAMA),
    vllm: parseVllmSettings(env.CODEMAN_VLLM),
    fitHint: parseFitHint(env.CODEMAN_FIT),
    contextHint: parseContextHint(env.CODEMAN_FIT),
    gpuMemoryGb: positive(Number(env.CODEMAN_GPU_MEMORY_GB ?? ""))
  };
}
function positive(value) {
  return Number.isFinite(value) && value > 0 ? value : void 0;
}
function parseFitHint(text) {
  if (!text) return void 0;
  try {
    const { contextLength, digest } = JSON.parse(text);
    return Number.isSafeInteger(contextLength) && (contextLength ?? 0) > 0 && typeof digest === "string" && digest !== "" ? { contextLength, digest } : void 0;
  } catch {
    return void 0;
  }
}
function parseContextHint(text) {
  if (!text) return void 0;
  try {
    const { contextLength } = JSON.parse(text);
    return Number.isSafeInteger(contextLength) && contextLength > 0 ? contextLength : void 0;
  } catch {
    return void 0;
  }
}
function fitOptions(variables, settings) {
  return {
    configured: positive(Number(variables.OLLAMA_CONTEXT_LENGTH ?? "")),
    parallel: positive(Number(variables.OLLAMA_NUM_PARALLEL ?? "")) ?? 1,
    kvCacheType: variables.OLLAMA_KV_CACHE_TYPE,
    gpuOverhead: Number(variables.OLLAMA_GPU_OVERHEAD ?? "") || 0,
    gpuMemoryGb: settings.gpuMemoryGb,
    hint: settings.fitHint
  };
}
function ollamaServeEnvironment(base, variables, contextLength, roots) {
  return {
    ...base,
    ...variables,
    OLLAMA_HOST: "127.0.0.1:11434",
    OLLAMA_KEEP_ALIVE: "-1",
    ...contextLength ? { OLLAMA_CONTEXT_LENGTH: String(contextLength) } : {},
    ...roots
  };
}
var FitFailure = class extends Error {
};
async function prepareOllama(server, model, log, options = { parallel: 1 }) {
  const fetchFn = server.fetch ?? fetch;
  const call = async (path, body) => {
    const response = await fetchFn(`${server.url}${path}`, {
      method: body === void 0 ? "GET" : "POST",
      ...body === void 0 ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
    });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      const error2 = /"error"\s*:\s*"([^"]*)"/.exec(text)?.[1];
      throw new Error(`Ollama ${path} failed with ${response.status}${error2 ? `: ${error2}` : ""}.`);
    }
    return response.json();
  };
  await untilUp(server);
  log(`Pulling ${model}.`);
  await pull(server, model);
  const show = await call("/api/show", { model });
  const modelContext = ollamaContextLength(show);
  const family = typeof show?.details?.family === "string" ? show.details.family : void 0;
  const vision = Array.isArray(show?.capabilities) && show.capabilities.includes("vision");
  const listed = modelEntry(await call("/api/tags"), model);
  const parallel = family && OLLAMA_SERIAL_FAMILIES.has(family) ? 1 : options.parallel;
  if (parallel < options.parallel) {
    log(
      `Warning: Ollama ${OLLAMA_VERSION} serves the ${family} family one request at a time, whatever num-parallel says: the requests of the runs on this pod wait for each other.`
    );
  }
  let current = options.configured;
  let loads = 0;
  const placements = /* @__PURE__ */ new Map();
  const load = async (context) => {
    if (current !== context) {
      await server.restart(context);
      current = context;
      await untilUp(server);
    }
    loads++;
    let error2;
    try {
      await call("/api/generate", { model, keep_alive: -1 });
    } catch (failure) {
      error2 = failure instanceof Error ? failure.message : String(failure);
    }
    const placement2 = error2 === void 0 ? placementOf(await call("/api/ps"), model, listed.digest) : void 0;
    placements.set(context, { placement: placement2, ...error2 ? { error: error2 } : {} });
    const off = placement2 ? placement2.size - placement2.sizeVram : 0;
    const outcome = !placement2 ? `not loaded${error2 ? ` (${error2})` : ""}` : onGpu(placement2) ? "wholly on the GPU" : `${(off / 1e9).toFixed(1)} GB off the GPU`;
    log(
      `Loaded ${model} with ${parallel} parallel request(s) and a context of ${context} tokens: ${outcome}.`
    );
    return placement2;
  };
  const report = (context, placement2, source) => ({
    contextLength: placement2.contextLength ?? context,
    modelContextLength: modelContext,
    requestedParallel: options.parallel,
    parallel,
    source,
    loads,
    digest: listed.digest,
    size: placement2.size,
    sizeVram: placement2.sizeVram,
    family,
    vision
  });
  if (options.configured) {
    const context = options.configured;
    const placement2 = await load(context);
    if (!onGpu(placement2)) {
      const { error: error2 } = placements.get(context) ?? {};
      throw new FitFailure(explicitMessage(model, parallel, context, placement2, error2));
    }
    log(`Serving ${model} with a context length of ${context}, from the pod's settings.`);
    return report(context, placement2, "settings");
  }
  const candidates = contextCandidates(modelContext);
  const top = candidates.at(-1);
  const { hint } = options;
  const cached = hint && hint.digest === listed.digest && hint.contextLength <= top ? Math.max(hint.contextLength, candidates[0]) : void 0;
  const estimate = estimateContext(candidates, {
    info: show?.model_info ?? {},
    size: listed.size,
    gpuMemoryGb: options.gpuMemoryGb,
    parallel,
    kvCacheType: options.kvCacheType,
    gpuOverhead: options.gpuOverhead ?? 0
  });
  const start = cached ?? estimate ?? top;
  log(
    cached ? `Trying the context that fitted these settings before: ${cached} tokens.` : `Fitting ${model} to the GPU, from ${start} tokens (the model's own is ${modelContext ?? "unknown"}).`
  );
  const best = await searchContext(
    candidates,
    start,
    async (context) => onGpu(await load(context))
  );
  if (best === void 0) {
    const floor = candidates[0];
    const { placement: placement2, error: error2 } = placements.get(floor) ?? { placement: void 0 };
    throw new FitFailure(floorMessage(model, parallel, floor, placement2, error2));
  }
  const placement = current === best ? placements.get(best)?.placement : await load(best);
  if (!onGpu(placement)) {
    const { error: error2 } = placements.get(best) ?? {};
    throw new FitFailure(explicitMessage(model, parallel, best, placement, error2));
  }
  log(`Serving ${model} with a context length of ${best}.`);
  return report(best, placement, cached === best && loads === 1 ? "cache" : "search");
}
function modelEntry(tags, model) {
  const models = tags?.models;
  if (!Array.isArray(models)) return {};
  const names = [model, `${model}:latest`];
  const entry = models.find((one) => names.some((name) => one.name === name || one.model === name));
  return {
    ...typeof entry?.digest === "string" ? { digest: entry.digest } : {},
    ...typeof entry?.size === "number" ? { size: entry.size } : {}
  };
}
async function pull(server, model) {
  const response = await (server.fetch ?? fetch)(`${server.url}/api/pull`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model, stream: true })
  });
  if (!response.ok || !response.body)
    throw new Error(`Ollama /api/pull failed with ${response.status}.`);
  const decoder = new TextDecoder();
  let rest = "";
  let last = {};
  for await (const chunk of response.body) {
    const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) {
      if (line.trim() === "") continue;
      last = JSON.parse(line);
      if (last.error) throw new Error(`Ollama could not pull ${model}: ${last.error}`);
    }
  }
  if (rest.trim() !== "") last = JSON.parse(rest);
  if (last.error || last.status !== "success") {
    throw new Error(`Ollama could not pull ${model}: ${last.error ?? last.status ?? "no status"}`);
  }
}
async function untilUp(server) {
  const wait = server.wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  for (let attempt = 0; attempt < 120; attempt++) {
    try {
      if ((await (server.fetch ?? fetch)(`${server.url}/api/version`)).ok) return;
    } catch {
    }
    await wait(1e3);
  }
  throw new Error("Ollama did not start.");
}

// src/gateway/roots.ts
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join as join2 } from "node:path";
import { rootCertificates } from "node:tls";
var ROOTS_VARIABLES = [
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "REQUESTS_CA_BUNDLE",
  "CURL_CA_BUNDLE"
];
function rootsPem(roots = rootCertificates) {
  return roots.map((root) => `${root}
`).join("");
}
var HOME_VARIABLE = "CODEMAN_BOOTSTRAP_HOME";
function rootsDirectory(env) {
  return join2(env[HOME_VARIABLE] || "/tmp/codeman", "roots");
}
async function writeRoots(directory, roots = rootCertificates) {
  await rm(directory, { recursive: true, force: true });
  await mkdir(directory, { recursive: true, mode: 493 });
  const file = join2(directory, "roots.pem");
  await writeFile(file, rootsPem(roots), { mode: 420 });
  return {
    SSL_CERT_FILE: file,
    SSL_CERT_DIR: directory,
    REQUESTS_CA_BUNDLE: file,
    CURL_CA_BUNDLE: file
  };
}
function replacedRoots(base, roots) {
  return ROOTS_VARIABLES.filter((name) => base[name] && base[name] !== roots[name]).map(
    (name) => `${name}=${base[name]}`
  );
}

// src/gateway/vllm.ts
var VllmFitFailure = class extends Error {
};
var VllmStopped = class extends Error {
};
function vllmServeArguments(model, settings, maxModelLen) {
  const { "max-model-len": _, ...rest } = settings;
  return [
    "serve",
    model,
    "--host",
    "127.0.0.1",
    "--port",
    "8000",
    "--served-model-name",
    model,
    "--enable-auto-tool-choice",
    ...vllmArguments(rest),
    "--max-model-len",
    String(maxModelLen)
  ];
}
var MIG_UUID = /^MIG-/;
function vllmServeEnvironment(base, roots) {
  const { RUNPOD_API_KEY: _, ...rest } = base;
  return {
    ...rest,
    VLLM_NO_USAGE_STATS: "1",
    DO_NOT_TRACK: "1",
    ...roots,
    ...MIG_UUID.test(base.CUDA_VISIBLE_DEVICES ?? "") ? { CUDA_VISIBLE_DEVICES: "0" } : {}
  };
}
function cacheCapacity(metrics) {
  const line = metrics.split("\n").find((one) => one.startsWith("vllm:cache_config_info{"));
  if (!line) return void 0;
  const labels = new Map(
    [...line.matchAll(/([A-Za-z_][A-Za-z0-9_]*)="((?:[^"\\]|\\.)*)"/g)].map((match) => [
      match[1],
      match[2]
    ])
  );
  const cacheTokens = Number(labels.get("kv_cache_size_tokens"));
  const concurrency = Number(labels.get("kv_cache_max_concurrency"));
  return Number.isFinite(cacheTokens) && cacheTokens > 0 && Number.isFinite(concurrency) ? { cacheTokens, concurrency } : void 0;
}
function servedContext(models, model) {
  const data = models?.data;
  if (!Array.isArray(data)) return void 0;
  const entries = data;
  const entry = entries.find((one) => one.id === model) ?? entries[0];
  const length = entry?.max_model_len;
  return typeof length === "number" && Number.isSafeInteger(length) && length > 0 ? length : void 0;
}
function autoFitModelContext(lines) {
  for (const line of [...lines].reverse()) {
    const match = /Auto-fit max_model_len: full model context length (\d+) fits/.exec(line) ?? /Auto-fit max_model_len: reduced from (\d+) to \d+/.exec(line);
    if (match) return Number(match[1]);
  }
  return void 0;
}
function vllmError(lines, exit) {
  const errors = lines.filter((line) => /\b[A-Za-z]*(Error|Exception):/.test(line)).map((line) => line.replace(/^.*?\b([A-Za-z]*(Error|Exception):)/, "$1").trim());
  const text = errors.findLast((error2) => !/root cause above|initialization failed/i.test(error2)) ?? errors.at(-1);
  return text ? text.length > 600 ? `${text.slice(0, 599)}\u2026` : text : exit;
}
function driverCudaVersion(output) {
  return /CUDA Version:\s*(\d+\.\d+)/.exec(output)?.[1];
}
async function checkDriverCuda(read, log) {
  const output = await read().catch((error2) => {
    log(
      `Could not read the driver's CUDA version (${error2 instanceof Error ? error2.message : error2}); starting vLLM anyway.`
    );
    return void 0;
  });
  if (output === void 0) return;
  const version = driverCudaVersion(output);
  if (!version) {
    log("The driver reported no CUDA version; starting vLLM anyway.");
    return;
  }
  const [major = 0, minor = 0] = version.split(".").map(Number);
  const [minMajor = 0, minMinor = 0] = VLLM_MIN_CUDA.split(".").map(Number);
  if (major < minMajor || major === minMajor && minor < minMinor) {
    throw new Error(
      `The host's driver supports CUDA ${version}, older than the ${VLLM_MIN_CUDA} that vLLM's image needs.`
    );
  }
  log(`The host's driver supports CUDA ${version}.`);
}
var MAX_RESTARTS = 2;
function nextContext(measures, n) {
  const last = measures.at(-1);
  const step = (tokens) => Math.floor(tokens / CONTEXT_STEP) * CONTEXT_STEP;
  let target = step(last.cacheTokens / n);
  const before = measures.at(-2);
  if (before && before.contextLength !== last.contextLength) {
    const slope = (1 / last.concurrency - 1 / before.concurrency) / (last.contextLength - before.contextLength);
    const base = 1 / last.concurrency - slope * last.contextLength;
    if (slope > 0) target = step((1 / n - base) / slope);
  }
  return Math.min(target, last.contextLength - CONTEXT_STEP);
}
function requests2(n) {
  return `${n} parallel request${n === 1 ? "" : "s"}`;
}
function holds(measure) {
  return `vLLM's K/V cache holds ${measure.concurrency.toFixed(2)} of them (${Math.round(measure.cacheTokens)} tokens)`;
}
function vllmExplicitMessage(model, n, measure) {
  return `\`${model}\` does not fit the GPU with ${requests2(n)} and a context of ${measure.contextLength} tokens: ${holds(measure)}. Lower \`max-model-len\` or \`max-num-seqs\` in the \`vllm\` settings, set \`kv-cache-dtype: fp8\` or \`language-model-only: true\`, or use a GPU with more memory.`;
}
function vllmFloorMessage(model, n, floor, measure) {
  return `\`${model}\` does not fit the GPU with ${requests2(n)} and a context of ${floor} tokens, the least Codeman gives an agent: with a context of ${measure.contextLength} tokens, ${holds(measure)}. Give the profile fewer tasks (\`tasks\` or \`max-tasks\`) or set a smaller \`max-num-seqs\`, set \`kv-cache-dtype: fp8\` or \`language-model-only: true\` in the \`vllm\` settings, or use a GPU with more memory.`;
}
function vllmUnfitMessage(model, n, loads, measure) {
  return `vLLM found no context of \`${model}\` for ${requests2(n)} in ${loads} starts: with a context of ${measure.contextLength} tokens, ${holds(measure)}. Set \`max-model-len\` in the \`vllm\` settings, give the profile fewer tasks, or use a GPU with more memory.`;
}
function vllmStartMessage(model, context, reason, explicit) {
  const with_ = context === "auto" ? "" : ` with a context of ${context} tokens`;
  const fix = explicit ? " Lower `max-model-len` in the `vllm` settings, set `kv-cache-dtype: fp8` or `language-model-only: true`, or use a GPU with more memory." : "";
  return `vLLM did not start \`${model}\`${with_}: ${reason}${fix}`;
}
function vllmProbeMessage(model, parser, detail) {
  return `vLLM did not return a tool call with the parser \`${parser}\`: it may not match \`${model}\` (${detail}). Set the \`tool-call-parser\` that the model's card or vLLM's recipe gives in the \`vllm\` settings.`;
}
async function prepareVllm(server, model, log, options) {
  const fetchFn = server.fetch ?? fetch;
  const now = server.now ?? Date.now;
  const wait = server.wait ?? ((ms) => new Promise((done) => setTimeout(done, ms)));
  const n = options.maxNumSeqs;
  let loads = 0;
  const get = async (path) => {
    const response = await fetchFn(`${server.url}${path}`);
    if (!response.ok) throw new Error(`vLLM ${path} answered ${response.status}.`);
    return response;
  };
  const launch = async (context) => {
    loads++;
    const started = now();
    log(
      context === "auto" ? `Starting vLLM for ${model}, with the largest context that fits the GPU for one request.` : `Starting vLLM for ${model}, with a context of ${context} tokens.`
    );
    await server.start(context);
    for (; ; ) {
      const reason = server.stopped();
      if (reason !== void 0) throw new VllmStopped(reason);
      const healthy = await fetchFn(`${server.url}/health`).then((response) => response.ok).catch(() => false);
      if (healthy) break;
      await wait(2e3);
    }
    const contextLength = servedContext(await (await get("/v1/models")).json(), model);
    const capacity = cacheCapacity(await (await get("/metrics")).text());
    if (contextLength === void 0 || capacity === void 0) {
      throw new Error("vLLM did not report its context and its cache's capacity.");
    }
    const measure2 = { contextLength, ...capacity };
    log(
      `vLLM serves ${model} after ${((now() - started) / 1e3).toFixed(0)} s, with a context of ${contextLength} tokens: its K/V cache holds ${capacity.concurrency.toFixed(2)} requests of it (${Math.round(capacity.cacheTokens)} tokens).`
    );
    return measure2;
  };
  const failed = (error2, context, explicit) => {
    if (error2 instanceof VllmStopped) {
      throw new VllmFitFailure(vllmStartMessage(model, context, error2.message, explicit));
    }
    throw error2;
  };
  let measure;
  let source;
  let modelContext;
  if (options.configured) {
    const context = options.configured;
    measure = await launch(context).catch((error2) => failed(error2, context, true));
    if (measure.concurrency < n) throw new VllmFitFailure(vllmExplicitMessage(model, n, measure));
    source = "settings";
  } else {
    const measures = [];
    if (options.hint) {
      const hint = options.hint;
      log(`Trying the context that fitted these settings before: ${hint} tokens.`);
      try {
        measures.push(await launch(hint));
      } catch (error2) {
        if (!(error2 instanceof VllmStopped)) throw error2;
        log(`vLLM did not start with the cached context (${error2.message}); fitting again.`);
      }
    }
    if (measures.length === 0) {
      measures.push(await launch("auto").catch((error2) => failed(error2, "auto", false)));
      modelContext = autoFitModelContext(server.output());
    }
    measure = measures.at(-1);
    source = options.hint && measures.length === 1 && loads === 1 ? "cache" : "search";
    const floor = floorContext(modelContext);
    for (let restarts = 0; measure.concurrency < n; restarts++) {
      const target = nextContext(measures, n);
      if (target < floor) throw new VllmFitFailure(vllmFloorMessage(model, n, floor, measure));
      if (restarts === MAX_RESTARTS) {
        throw new VllmFitFailure(vllmUnfitMessage(model, n, loads, measure));
      }
      log(
        `vLLM's cache holds ${measure.concurrency.toFixed(2)} requests of ${measure.contextLength} tokens, fewer than ${n}: restarting it with ${target}.`
      );
      measure = await launch(target).catch((error2) => failed(error2, target, false));
      measures.push(measure);
      source = "search";
    }
    if (measure.contextLength < floor) {
      throw new VllmFitFailure(vllmFloorMessage(model, n, floor, measure));
    }
  }
  await probe(server, model, options.toolCallParser, log, measure.contextLength);
  return {
    engine: "vllm",
    contextLength: measure.contextLength,
    modelContextLength: modelContext,
    requestedParallel: n,
    parallel: n,
    concurrency: measure.concurrency,
    cacheTokens: measure.cacheTokens,
    source,
    loads,
    toolCallParser: options.toolCallParser
  };
}
var PROBE_TRIES = 2;
var PROBE_TRY_MS = 10 * 6e4;
var postPatiently = async (url, init) => {
  const answer2 = await forward(url, init);
  const chunks = [];
  for await (const chunk of answer2) chunks.push(chunk);
  return new Response(Buffer.concat(chunks), { status: answer2.statusCode ?? 502 });
};
var PROBE_MAX_TOKENS = 4096;
function probeMaxTokens(contextLength) {
  return Math.max(1, Math.min(PROBE_MAX_TOKENS, Math.floor(contextLength / 2)));
}
async function probe(server, model, parser, log, contextLength) {
  const post = server.fetch ?? postPatiently;
  let detail = "no answer";
  for (let attempt = 1; attempt <= PROBE_TRIES; attempt++) {
    try {
      const response = await post(`${server.url}/v1/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          messages: [{ role: "user", content: "Call the ping tool now, with no arguments." }],
          tools: [
            {
              type: "function",
              function: {
                name: "ping",
                description: "Checks that tools work. Takes no arguments.",
                parameters: { type: "object", properties: {} }
              }
            }
          ],
          tool_choice: "auto",
          max_tokens: probeMaxTokens(contextLength),
          temperature: 0
        }),
        signal: AbortSignal.timeout(PROBE_TRY_MS)
      });
      const text = await response.text();
      const body = (() => {
        try {
          return JSON.parse(text);
        } catch {
          return {};
        }
      })();
      const calls = body.choices?.[0]?.message?.tool_calls ?? [];
      if (response.ok && calls.some((call) => call.function?.name === "ping")) {
        log(`vLLM returned a tool call with the parser ${parser}.`);
        return;
      }
      detail = response.ok ? "it answered without a parsed tool call" : `it answered ${response.status}${text.trim() ? `: ${text.trim().slice(0, 300)}` : ""}`;
    } catch (error2) {
      detail = error2 instanceof Error ? error2.message : String(error2);
    }
    log(`The probe of tool calls failed (try ${attempt} of ${PROBE_TRIES}): ${detail}.`);
  }
  throw new VllmFitFailure(vllmProbeMessage(model, parser, detail));
}

// src/gateway/main.ts
var ENGINES = {
  ollama: { engine: ollama, url: OLLAMA_URL, command: "ollama" },
  vllm: { engine: vllm, url: VLLM_URL, command: "vllm" }
};
var KEPT_LINES = 400;
async function main() {
  const settings = podSettings(process.env);
  const log = (message) => console.log(`[codeman] ${message}`);
  let engineProcess;
  const providerTerminate = providerTermination(process.env);
  const terminate = async (reason) => {
    log(`Terminating the pod: ${reason}.`);
    await providerTerminate?.().catch((error2) => {
      log(`Could not terminate the pod: ${error2 instanceof Error ? error2.message : error2}`);
    });
    await stop(engineProcess);
    process.exit(0);
  };
  if (Date.now() >= settings.policy.startBy) await terminate("it started after its start limit");
  const served = ENGINES[settings.engine];
  if (!served) {
    await terminate(
      `it was created for the engine ${settings.engine}, which the gateway does not serve`
    );
  }
  if (!settings.ollama.ok) {
    await terminate(`its Ollama settings cannot be applied: ${settings.ollama.error}`);
  }
  if (!settings.vllm.ok) {
    await terminate(`its vLLM settings cannot be applied: ${settings.vllm.error}`);
  }
  const { engine, url, command } = served;
  const gateway = new Gateway({
    upstream: `${url}/v1`,
    engine,
    adminSha256: settings.adminSha256,
    // The bundle's own file: the bootstrap runs it as `node <file>`, which is this module's URL.
    build: gatewayBuild(fileURLToPath(import.meta.url)),
    log
  });
  await listenEverywhere((host) => gateway.listen(host, GATEWAY_PORT));
  log(`Gateway listening on port ${GATEWAY_PORT}.`);
  setInterval(() => {
    gateway.expireRuns(settings.policy.runIdleMs);
    const reason = expiry(gateway, settings.policy, Date.now());
    if (reason) void terminate(reason);
  }, 15e3).unref();
  try {
    if (!await findCommand(command, process.env)) {
      throw new Error(
        `the pod's image has no \`${command}\` command on its PATH, so it cannot serve with ${settings.engine}`
      );
    }
    const roots = await writeRoots(rootsDirectory(process.env));
    const replaced = replacedRoots(process.env, roots);
    if (replaced.length > 0) log(`The engine's roots replace the image's ${replaced.join(", ")}.`);
    log(`The engine trusts Node.js's ${rootCertificates2.length} roots, in ${roots.SSL_CERT_FILE}.`);
    const fit = settings.engine === "vllm" ? await serveVllm(settings, gateway, log, roots, (child) => {
      engineProcess = child;
    }) : await serveOllama(settings, gateway, log, roots, (child) => {
      engineProcess = child;
    });
    gateway.fit = fit;
    gateway.contextLength = fit.contextLength;
    gateway.parallel = fit.parallel;
    gateway.ready = true;
    gateway.lastActivity = Date.now();
    log("Ready.");
  } catch (error2) {
    const message = error2 instanceof Error ? error2.message : String(error2);
    const reason = `the model could not be served: ${message}`;
    gateway.failure = message;
    log(`Not serving ${settings.model}: ${message}`);
    await new Promise((resolve) => setTimeout(resolve, FAILURE_GRACE_MS));
    await terminate(reason);
  }
}
async function serveOllama(settings, gateway, log, roots, running) {
  const variables = settings.ollama.ok ? settings.ollama.value : {};
  const names = Object.entries(variables).map(([name, value]) => `${name}=${value}`);
  if (names.length > 0) log(`Ollama settings: ${names.join(", ")}.`);
  gateway.ollama = variables;
  let child = serveOllamaProcess(variables, void 0, roots);
  running(child);
  return prepareOllama(
    {
      url: OLLAMA_URL,
      restart: async (contextLength) => {
        await stop(child);
        child = serveOllamaProcess(variables, contextLength, roots);
        running(child);
      }
    },
    settings.model,
    log,
    fitOptions(variables, settings)
  );
}
async function serveVllm(settings, gateway, log, roots, running) {
  const values = settings.vllm.ok ? settings.vllm.value : {};
  const names = Object.entries(values).map(([key, value]) => `${key}=${value}`);
  log(`vLLM settings: ${names.join(", ")}.`);
  gateway.vllm = values;
  const toolCallParser = values["tool-call-parser"];
  if (!toolCallParser) throw new Error("CODEMAN_VLLM has no `tool-call-parser`.");
  await checkDriverCuda(nvidiaSmi, log);
  let child;
  let lines = [];
  let stopped;
  const configured = Number(values["max-model-len"] ?? "") || void 0;
  return prepareVllm(
    {
      url: VLLM_URL,
      start: async (maxModelLen) => {
        await stop(child);
        lines = [];
        stopped = void 0;
        const started = spawn("vllm", vllmServeArguments(settings.model, values, maxModelLen), {
          env: vllmServeEnvironment(process.env, roots),
          stdio: ["ignore", "pipe", "pipe"],
          // Its own process group, so stopping it stops the engine's processes too.
          detached: true
        });
        const keep = (stream, out) => {
          let rest = "";
          stream.on("data", (chunk) => {
            out.write(chunk);
            const text = rest + chunk.toString("utf8");
            const parts = text.split("\n");
            rest = parts.pop() ?? "";
            lines.push(...parts);
            if (lines.length > KEPT_LINES) lines = lines.slice(-KEPT_LINES);
          });
        };
        keep(started.stdout, process.stdout);
        keep(started.stderr, process.stderr);
        started.once("exit", (code, signal) => {
          setTimeout(() => {
            if (child !== started) return;
            stopped = vllmError(lines, `it exited with ${signal ?? `code ${code}`}`);
          }, 1e3);
        });
        started.once("error", (error2) => {
          if (child === started) stopped = `it could not start: ${error2.message}`;
        });
        child = started;
        running(started);
      },
      stopped: () => stopped,
      output: () => lines
    },
    settings.model,
    log,
    {
      configured,
      maxNumSeqs: Number(values["max-num-seqs"] ?? "") || 1,
      hint: configured ? void 0 : settings.contextHint,
      toolCallParser
    }
  );
}
async function nvidiaSmi() {
  const run = (file) => new Promise(
    (resolve, reject) => execFile(
      file,
      { timeout: 3e4 },
      (error2, stdout) => error2 ? reject(error2) : resolve(stdout)
    )
  );
  return run("nvidia-smi").catch(() => run("/usr/lib/wsl/lib/nvidia-smi"));
}
function serveOllamaProcess(variables, contextLength, roots) {
  const child = spawn("ollama", ["serve"], {
    stdio: "inherit",
    env: ollamaServeEnvironment(process.env, variables, contextLength, roots)
  });
  child.once("error", (error2) => console.log(`[codeman] Ollama could not start: ${error2.message}`));
  return child;
}
async function stop(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  const group = (signal) => {
    try {
      process.kill(-child.pid, signal);
    } catch {
      child.kill(signal);
    }
  };
  const exited = new Promise((resolve) => child.once("exit", () => resolve()));
  group("SIGTERM");
  const killed = setTimeout(() => group("SIGKILL"), 3e4);
  await exited;
  clearTimeout(killed);
  try {
    process.kill(-child.pid, "SIGKILL");
    await new Promise((resolve) => setTimeout(resolve, 2e3));
  } catch {
  }
}
await main();
