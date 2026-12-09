import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { ggufHeader, QWEN25_05B_INFO, QWEN25_05B_WEIGHTS } from "../testing/gguf.ts";
import { HEADER_BYTES, OllamaRegistry, registryName } from "./ollama-registry.ts";

const MODEL = `sha256:${"c".repeat(64)}`;
const PROJECTOR = `sha256:${"d".repeat(64)}`;

function manifest(layers: { mediaType: string; digest: string; size: number }[]) {
  return {
    schemaVersion: 2,
    mediaType: "application/vnd.docker.distribution.manifest.v2+json",
    config: { mediaType: "application/vnd.docker.container.image.v1+json", digest: "x", size: 1 },
    layers,
  };
}

/** The registry, in memory: each request, and its answer. */
function registry(answers: Record<string, Response | (() => Response)>) {
  const calls: { url: string; headers: Headers }[] = [];
  const fetchFn = (async (url: string, init?: RequestInit) => {
    calls.push({ url, headers: new Headers(init?.headers) });
    const answer = answers[url];
    if (!answer) return new Response("{}", { status: 404 });
    return typeof answer === "function" ? answer() : answer;
  }) as typeof fetch;
  return { registry: new OllamaRegistry(fetchFn), calls };
}

const BASE = "https://registry.ollama.ai/v2/library/qwen2.5";

test("a model's name is read as Ollama reads it", () => {
  assert.deepEqual(registryName("qwen2.5:0.5b"), {
    host: "registry.ollama.ai",
    namespace: "library",
    model: "qwen2.5",
    tag: "0.5b",
  });
  assert.deepEqual(registryName("someone/model"), {
    host: "registry.ollama.ai",
    namespace: "someone",
    model: "model",
    tag: "latest",
  });
  assert.equal(registryName("hf.co/someone/model:q4")?.host, "hf.co");
  assert.equal(registryName("a/b/c/d"), undefined);
  assert.equal(registryName("model:"), undefined);
});

test("a model's facts: its weights from the manifest, its metadata from a ranged read", async () => {
  const header = ggufHeader(QWEN25_05B_INFO, 100);
  const { registry: hub, calls } = registry({
    [`${BASE}/manifests/0.5b`]: Response.json(
      manifest([
        {
          mediaType: "application/vnd.ollama.image.model",
          digest: MODEL,
          size: QWEN25_05B_WEIGHTS,
        },
        { mediaType: "application/vnd.ollama.image.projector", digest: PROJECTOR, size: 1000 },
        { mediaType: "application/vnd.ollama.image.license", digest: "y", size: 11_343 },
      ]),
    ),
    [`${BASE}/blobs/${MODEL}`]: () => new Response(header, { status: 206 }),
  });
  const facts = await hub.model("qwen2.5:0.5b");
  assert.ok("info" in facts);
  assert.equal(facts.weightsBytes, QWEN25_05B_WEIGHTS + 1000);
  assert.equal(facts.info["qwen2.block_count"], 24);
  assert.equal(
    calls[0]?.headers.get("accept"),
    "application/vnd.docker.distribution.manifest.v2+json",
  );
  assert.equal(calls[1]?.headers.get("range"), `bytes=0-${HEADER_BYTES - 1}`);
  assert.equal(calls.length, 2);
});

test("a registry that ignores the range is read only up to its limit", async () => {
  const header = ggufHeader(QWEN25_05B_INFO, 50_000);
  assert.ok(header.byteLength > HEADER_BYTES);
  const { registry: hub } = registry({
    [`${BASE}/manifests/latest`]: Response.json(
      manifest([{ mediaType: "application/vnd.ollama.image.model", digest: MODEL, size: 5 }]),
    ),
    [`${BASE}/blobs/${MODEL}`]: () => new Response(header, { status: 200 }),
  });
  const facts = await hub.model("qwen2.5");
  assert.ok("info" in facts);
  assert.equal(facts.info["qwen2.context_length"], 32_768);
});

test("what the registry cannot tell is said, never thrown", async () => {
  const list = {
    schemaVersion: 2,
    mediaType: "application/vnd.ollama.manifest.list.v2+json",
    manifests: [],
  };
  const cases: [string, Record<string, Response | (() => Response)>, RegExp][] = [
    ["hf.co/someone/model", {}, /is on hf\.co, not on Ollama's registry/],
    ["qwen2.5:0.5b", {}, /answered 404/],
    ["qwen2.5:0.5b", { [`${BASE}/manifests/0.5b`]: Response.json(list) }, /manifest list/],
    [
      "qwen2.5:0.5b",
      {
        [`${BASE}/manifests/0.5b`]: Response.json(
          manifest([{ mediaType: "application/vnd.ollama.image.model", digest: MODEL, size: 1 }]),
        ),
        [`${BASE}/blobs/${MODEL}`]: () => new Response("safetensors", { status: 206 }),
      },
      /not a GGUF file/,
    ],
    [
      "qwen2.5:0.5b",
      {
        [`${BASE}/manifests/0.5b`]: () => {
          throw new TypeError("fetch failed");
        },
      },
      /could not be read \(fetch failed\)/,
    ],
  ];
  for (const [name, answers, why] of cases) {
    const facts = await registry(answers).registry.model(name);
    assert.ok("unknown" in facts, name);
    assert.match(facts.unknown, why);
  }
});

describe("capabilities, as `/api/show` lists them", () => {
  const CONFIG = `sha256:${"e".repeat(64)}`;
  const withConfig = (layers: { mediaType: string; digest: string; size: number }[]) => ({
    ...manifest(layers),
    config: {
      mediaType: "application/vnd.docker.container.image.v1+json",
      digest: CONFIG,
      size: 1,
    },
  });
  const gguf = [{ mediaType: "application/vnd.ollama.image.model", digest: MODEL, size: 5 }];

  test("a GGUF model completes, unless it pools or decides; vision and audio from its metadata", async () => {
    const cases: [Record<string, string | number>, string[]][] = [
      [QWEN25_05B_INFO, ["completion"]],
      [{ ...QWEN25_05B_INFO, "qwen2.pooling_type": 1 }, ["embedding"]],
      [{ ...QWEN25_05B_INFO, "qwen2.decision.type": "classifier" }, ["decision"]],
      [
        { ...QWEN25_05B_INFO, "qwen2.vision.block_count": 4, "qwen2.audio.block_count": 2 },
        ["completion", "vision", "audio"],
      ],
    ];
    for (const [info, expected] of cases) {
      const { registry: hub } = registry({
        [`${BASE}/manifests/0.5b`]: Response.json(withConfig(gguf)),
        [`${BASE}/blobs/${CONFIG}`]: () => Response.json({ model_format: "gguf" }),
        [`${BASE}/blobs/${MODEL}`]: () => new Response(ggufHeader(info), { status: 206 }),
      });
      assert.deepEqual(await hub.capabilities("qwen2.5:0.5b"), expected);
    }
  });

  test("a safetensors model's come from its config blob alone", async () => {
    const base = "https://registry.ollama.ai/v2/x/z-image-turbo";
    const { registry: hub, calls } = registry({
      [`${base}/manifests/latest`]: Response.json(
        withConfig([{ mediaType: "application/vnd.ollama.image.tensor", digest: MODEL, size: 5 }]),
      ),
      [`${base}/blobs/${CONFIG}`]: () =>
        Response.json({ model_format: "safetensors", capabilities: ["image", 1, "image"] }),
    });
    assert.deepEqual(await hub.capabilities("x/z-image-turbo"), ["image"]);
    assert.equal(calls.length, 2, "no model layer is read");
  });

  test("the config's list comes first, then the metadata's", async () => {
    const { registry: hub } = registry({
      [`${BASE}/manifests/0.5b`]: Response.json(withConfig(gguf)),
      [`${BASE}/blobs/${CONFIG}`]: () => Response.json({ capabilities: ["vision"] }),
      [`${BASE}/blobs/${MODEL}`]: () => new Response(ggufHeader(QWEN25_05B_INFO), { status: 206 }),
    });
    assert.deepEqual(await hub.capabilities("qwen2.5:0.5b"), ["vision", "completion"]);
  });

  test("what the registry cannot tell is said, never thrown", async () => {
    const cases: [Record<string, Response | (() => Response)>, RegExp][] = [
      [{}, /answered 404/],
      [{ [`${BASE}/manifests/0.5b`]: Response.json(manifest(gguf)) }, /no config blob/],
      [{ [`${BASE}/manifests/0.5b`]: Response.json(withConfig(gguf)) }, /404 for its config blob/],
      [
        {
          [`${BASE}/manifests/0.5b`]: Response.json(withConfig(gguf)),
          [`${BASE}/blobs/${CONFIG}`]: () => new Response("not json"),
        },
        /not a JSON object/,
      ],
      [
        {
          [`${BASE}/manifests/0.5b`]: Response.json(withConfig(gguf)),
          [`${BASE}/blobs/${CONFIG}`]: () => Response.json({}),
          [`${BASE}/blobs/${MODEL}`]: () => new Response("safetensors", { status: 206 }),
        },
        /not a GGUF file/,
      ],
    ];
    for (const [answers, why] of cases) {
      const capabilities = await registry(answers).registry.capabilities("qwen2.5:0.5b");
      assert.ok("unknown" in capabilities);
      assert.match(capabilities.unknown, why);
    }
  });
});
