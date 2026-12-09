import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { GeneratorKind } from "../kinds.ts";
import { quiet, SAMPLES, tempFiles } from "../testing/fake-tools.ts";
import {
  BUDGET_SPENT,
  type Generation,
  GenerationError,
  type GeneratorBackend,
  Generators,
  inputProblem,
  pathProblem,
  TOOL_KINDS,
  type ToolName,
  type ToolSpec,
} from "./generators.ts";
import { type FormatName, KIND_FORMATS } from "./media.ts";

const IMAGE_SPEC: Omit<ToolSpec, "name"> = {
  description: "",
  properties: { prompt: { type: "string", maxLength: 10, description: "" } },
  required: ["prompt"],
  images: [],
  formats: ["webp"],
  waitMs: 1000,
};

/** A backend of `kind` whose every tool answers `output`, recording each generation. */
function fakeBackend(
  kind: GeneratorKind,
  output: (generation: Generation) => Promise<Buffer> | Buffer,
): GeneratorBackend & { calls: Generation[] } {
  const calls: Generation[] = [];
  const names = (Object.keys(TOOL_KINDS) as ToolName[]).filter((name) => TOOL_KINDS[name] === kind);
  return {
    kind,
    model: `org/${kind}`,
    where: "the pod",
    calls,
    tools: names.map((name) => ({
      ...IMAGE_SPEC,
      name,
      properties: {
        ...IMAGE_SPEC.properties,
        ...(name === "edit_image" ? { source: { type: "string", description: "" } } : {}),
        ...(name === "generate_3d" ? { image: { type: "string", description: "" } } : {}),
      },
      required: name === "generate_3d" ? ["image"] : ["prompt"],
      images: name === "edit_image" ? ["source"] : name === "generate_3d" ? ["image"] : [],
      formats: [...KIND_FORMATS[kind]] as FormatName[],
    })),
    generate: async (generation) => {
      calls.push(generation);
      return { bytes: await output(generation), metadata: { seed: 7, url: "https://x/y" } };
    },
  };
}

const SAMPLE_OF: Record<GeneratorKind, Buffer> = {
  image: SAMPLES.webp,
  video: SAMPLES.mp4,
  speech: SAMPLES.mp3,
  music: SAMPLES.opus,
  "3d": SAMPLES.glb,
};

function server(
  backends: GeneratorBackend[],
  files = tempFiles(),
  refused: (path: string, bytes: number) => string | undefined = () => undefined,
  log = quiet,
) {
  return {
    files,
    generators: new Generators({ backends, files, refused, maxFileBytes: 1024, log }),
  };
}

test("each tool is offered only when a generator of its kind serves the stage", () => {
  const { generators } = server([fakeBackend("image", () => SAMPLES.webp)]);
  assert.deepEqual(
    generators.tools().map((tool) => tool.name),
    ["generate_image", "edit_image"],
  );
  const all = server(
    (["image", "video", "speech", "music", "3d"] as const).map((kind) =>
      fakeBackend(kind, () => SAMPLE_OF[kind]),
    ),
  );
  assert.deepEqual(
    all.generators.tools().map((tool) => tool.name),
    Object.keys(TOOL_KINDS),
  );
  const [image] = all.generators.tools();
  assert.deepEqual(image?.inputSchema.required, ["path", "prompt"]);
  assert.equal(image?.inputSchema.additionalProperties, false);
  assert.deepEqual(server([]).generators.tools(), []);
});

test("each tool writes its file in the work tree and answers its path and metadata", async () => {
  const kinds = ["image", "video", "speech", "music", "3d"] as const;
  const backends = kinds.map((kind) => fakeBackend(kind, () => SAMPLE_OF[kind]));
  const { generators, files } = server(backends);
  files.write("art/photo.png", SAMPLES.png);
  const paths: Record<ToolName, string> = {
    generate_image: "art/a.webp",
    edit_image: "art/b.webp",
    generate_video: "art/c.mp4",
    generate_speech: "art/d.mp3",
    generate_music: "art/e.opus",
    generate_3d: "art/f.glb",
  };
  for (const [name, path] of Object.entries(paths) as [ToolName, string][]) {
    const input: Record<string, unknown> = { path, prompt: "a cat" };
    if (name === "edit_image") input.source = "art/photo.png";
    if (name === "generate_3d") input.image = "art/photo.png";
    const answer = await generators.call(name, input);
    const text = answer.content[0]?.text ?? "";
    assert.equal(answer.isError, undefined, text);
    assert.match(text, new RegExp(`^Wrote \`${path}\``));
    assert.deepEqual(readFileSync(join(files.root, path)), SAMPLE_OF[TOOL_KINDS[name]]);
    const metadata = JSON.parse(text.slice(text.indexOf("{"))) as Record<string, unknown>;
    assert.equal(metadata.bytes, SAMPLE_OF[TOOL_KINDS[name]].length);
    assert.equal(metadata.seed, 7);
    assert.equal(metadata.url, undefined, "a backend's URL never reaches the agent");
    assert.doesNotMatch(text, /https?:/);
  }
  const edit = backends[0]?.calls.find((call) => call.tool === "edit_image");
  assert.deepEqual(edit?.images, { source: SAMPLES.png });
  assert.deepEqual(edit?.params, { prompt: "a cat" }, "neither the path nor the source's");
  assert.equal(backends[2]?.calls[0]?.format, "mp3");
});

test("a path outside the stage's changes is refused before anything is generated", async () => {
  const backend = fakeBackend("image", () => SAMPLES.webp);
  const refused = (path: string) =>
    path.startsWith("docs/preview/") ? undefined : "the preview stage changes only its folder";
  const { generators, files } = server([backend], tempFiles(), refused);
  const outside = await generators.call("generate_image", { path: "src/a.webp", prompt: "x" });
  assert.equal(outside.isError, true);
  assert.match(outside.content[0]?.text ?? "", /would not commit `src\/a.webp`: the preview stage/);
  assert.equal(backend.calls.length, 0);
  assert.equal(existsSync(join(files.root, "src/a.webp")), false);
  const inside = await generators.call("generate_image", {
    path: "docs/preview/a.webp",
    prompt: "x",
  });
  assert.equal(inside.isError, undefined);
  for (const path of ["../a.webp", "/tmp/a.webp", "a/./b.webp", ".git/a.webp", ".codeman/a.webp"]) {
    const answer = await generators.call("generate_image", { path, prompt: "x" });
    assert.equal(answer.isError, true, path);
  }
  const wrong = await generators.call("generate_image", {
    path: "docs/preview/a.mp4",
    prompt: "x",
  });
  assert.match(wrong.content[0]?.text ?? "", /must end in `.webp`, `.png` or `.jpg`/);
  assert.equal(backend.calls.length, 1);
});

test("a file of another format than the path's is written with its own extension", async () => {
  const backend = fakeBackend("image", () => SAMPLES.png);
  const { generators, files } = server([backend]);
  const answer = await generators.call("generate_image", { path: "a.webp", prompt: "x" });
  assert.match(answer.content[0]?.text ?? "", /^Wrote `a.png`/);
  assert.ok(existsSync(join(files.root, "a.png")));
  const svg = server([fakeBackend("image", () => Buffer.from("<svg onload='x'/>".repeat(2)))]);
  const refused = await svg.generators.call("generate_image", { path: "a.webp", prompt: "x" });
  assert.equal(refused.isError, true);
  assert.match(refused.content[0]?.text ?? "", /image\/webp, image\/png or image\/jpeg/);
});

test("a file over max-file-bytes is not written", async () => {
  const big = Buffer.concat([SAMPLES.webp, Buffer.alloc(2000)]);
  const { generators, files } = server([fakeBackend("image", () => big)]);
  const answer = await generators.call("generate_image", { path: "a.webp", prompt: "x" });
  assert.match(answer.content[0]?.text ?? "", /more than the 1024 your stage commits/);
  assert.equal(existsSync(join(files.root, "a.webp")), false);
});

test("a source image must be an image of the work tree", async () => {
  const backend = fakeBackend("image", () => SAMPLES.webp);
  const { generators, files } = server([backend]);
  files.write("notes.txt", Buffer.from("not an image at all"));
  const missing = await generators.call("edit_image", {
    path: "a.webp",
    prompt: "x",
    source: "b.png",
  });
  assert.match(missing.content[0]?.text ?? "", /Cannot read `b.png`/);
  const text = await generators.call("edit_image", {
    path: "a.webp",
    prompt: "x",
    source: "notes.txt",
  });
  assert.match(text.content[0]?.text ?? "", /must be a PNG, JPEG or WebP image/);
  const outside = await generators.call("edit_image", {
    path: "a.webp",
    prompt: "x",
    source: "../x.png",
  });
  assert.match(outside.content[0]?.text ?? "", /`source` must be without empty/);
  assert.equal(backend.calls.length, 0);
});

test("a spent budget and a failed job end the call with Codeman's text", async () => {
  const spent = server([
    fakeBackend("image", () => {
      throw new GenerationError(BUDGET_SPENT, true);
    }),
  ]);
  const answer = await spent.generators.call("generate_image", { path: "a.webp", prompt: "x" });
  assert.equal(answer.isError, true);
  assert.equal(answer.content[0]?.text, BUDGET_SPENT);
  const broken = server([
    fakeBackend("image", () => {
      throw new Error("socket hang up at https://signed.example/x?token=1");
    }),
  ]);
  const failed = await broken.generators.call("generate_image", { path: "a.webp", prompt: "x" });
  assert.equal(failed.content[0]?.text, "The generation failed: socket hang up at [a URL]");
});

test("the input is checked against the tool's schema", () => {
  const spec: ToolSpec = {
    ...IMAGE_SPEC,
    name: "generate_image",
    properties: {
      prompt: { type: "string", maxLength: 3, description: "" },
      width: { type: "integer", minimum: 64, maximum: 128, multipleOf: 16, description: "" },
      ratio: { type: "string", enum: ["1:1"], description: "" },
      audio: { type: "boolean", description: "" },
    },
  };
  const cases: [Record<string, unknown>, string | undefined][] = [
    [{ path: "a", prompt: "abc", width: 64, ratio: "1:1", audio: true }, undefined],
    [{ prompt: "a" }, "`path` is required."],
    [{ path: "a" }, "`prompt` is required."],
    [{ path: 1, prompt: "a" }, "`path` must be a string."],
    [{ path: "a", prompt: "abcd" }, "`prompt` must be at most 3 characters."],
    [{ path: "a", prompt: "a", width: 65 }, "`width` must be a multiple of 16."],
    [{ path: "a", prompt: "a", width: 64.5 }, "`width` must be a whole number."],
    [{ path: "a", prompt: "a", width: 256 }, "`width` must be at most 128."],
    [{ path: "a", prompt: "a", ratio: "2:1" }, "`ratio` must be one of `1:1`."],
    [{ path: "a", prompt: "a", audio: "yes" }, "`audio` must be true or false."],
    [{ path: "a", prompt: "a", steps: 4 }, "`steps` is not a parameter of generate_image."],
  ];
  for (const [input, expected] of cases) assert.equal(inputProblem(spec, input), expected);
  assert.equal(pathProblem("docs/a b.webp"), undefined);
  assert.match(pathProblem("a\nb") ?? "", /control characters/);
});

test("the server answers MCP on its socket, and its calls end with the run", async () => {
  let release = () => {};
  const backend = fakeBackend(
    "image",
    (generation) =>
      new Promise<Buffer>((resolve, reject) => {
        release = () => resolve(SAMPLES.webp);
        generation.signal.addEventListener("abort", () => reject(new Error("aborted")));
      }),
  );
  const { generators } = server([backend]);
  const socket = join(mkdtempSync(join(tmpdir(), "codeman-mcp-")), "media.sock");
  await generators.listen(socket);
  const client = connect(socket);
  client.setEncoding("utf8");
  const answers: Record<string, unknown>[] = [];
  let buffer = "";
  client.on("data", (chunk: string) => {
    buffer += chunk;
    for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
      answers.push(JSON.parse(buffer.slice(0, at)) as Record<string, unknown>);
      buffer = buffer.slice(at + 1);
    }
  });
  const send = (id: number, method: string, params?: unknown) =>
    client.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  const answered = async (count: number) => {
    while (answers.length < count) await new Promise((resolve) => setTimeout(resolve, 5));
  };
  send(1, "initialize", { protocolVersion: "2025-06-18" });
  send(2, "tools/list");
  await answered(2);
  const [initialized, listed] = answers as [
    { result: { protocolVersion: string } },
    { result: { tools: unknown[] } },
  ];
  assert.equal(initialized.result.protocolVersion, "2025-06-18");
  assert.equal(listed.result.tools.length, 2);
  send(3, "tools/call", { name: "generate_image", arguments: { path: "a.webp", prompt: "x" } });
  while (backend.calls.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
  // The run ends while the job runs: the call fails, and nothing is written.
  await generators.close();
  release();
  const after = await generators.call("generate_image", { path: "a.webp", prompt: "x" });
  assert.equal(after.content[0]?.text, "The agent's run ended.");
  client.destroy();
});
