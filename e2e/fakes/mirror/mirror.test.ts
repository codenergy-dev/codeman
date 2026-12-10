import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Fetch } from "../../../src/budget.ts";
import { redirects } from "../../../src/e2e.ts";
import { parseManifest } from "../../../src/inference/generator-manifest.ts";
import { pytorchLinks } from "../../../src/inference/generator-releases.ts";
import {
  E2E_GENERATORS,
  E2E_MANIFEST_FILE,
  e2eManifest,
  githubUrl,
  INDEX_FILE,
  Mirror,
  pinnedFiles,
  pinnedModels,
  VOXCPM2_FILES,
} from "./mirror.ts";
import { type Codeman, fill, makeTiny, mirrorPath, type Run, readCodeman } from "./seed.ts";

const sha256 = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

/** A small Codeman: Python, one wheel per index and variant, two models and a source file. */
function smallCodeman(root: string): { codeman: Promise<Codeman>; bodies: Map<string, string> } {
  const bodies = new Map<string, string>();
  const file = (url: string, body: string) => {
    bodies.set(url, body);
    return { url, sha256: sha256(body), size: body.length };
  };
  const python = file(
    "https://github.com/astral-sh/python-build-standalone/releases/download/1/cpython%2B1.tar.gz",
    "python",
  );
  const wheel = (url: string, name: string, body: string) => ({
    name,
    version: "1.0",
    ...file(url, body),
  });
  const pypiWheel = wheel(
    "https://files.pythonhosted.org/packages/aa/bb/numpy-1.0-cp312-manylinux_x86_64.whl",
    "numpy",
    "numpy wheel",
  );
  const torchCpu = wheel(
    "https://download-r2.pytorch.org/whl/cpu/torch-1.0%2Bcpu-cp312-manylinux_x86_64.whl",
    "torch",
    "torch cpu wheel",
  );
  const torchCuda = wheel(
    "https://download-r2.pytorch.org/whl/cu132/torch-1.0%2Bcu132-cp312-manylinux_x86_64.whl",
    "torch",
    "torch cuda wheel",
  );
  const lock = (variant: string, packages: unknown[]) => ({
    version: 1,
    family: "diffusers",
    variant,
    requirements: [],
    resolvedWith: "test",
    packages,
  });
  const locks = {
    "generators/locks/diffusers-cpu.json": JSON.stringify(lock("cpu", [pypiWheel, torchCpu])),
    "generators/locks/diffusers-cu132.json": JSON.stringify(lock("cu132", [pypiWheel, torchCuda])),
  };
  const hub = (id: string, path: string, body: string) => ({
    path,
    ...file(`https://huggingface.co/${id}/resolve/abc/${path}`, body),
  });
  const manifest = {
    version: 1,
    python: { version: "3.12.16", release: "1", publishedAt: "2026-12-01T00:00:00Z", ...python },
    families: {
      diffusers: {
        locks: Object.fromEntries(
          Object.entries(locks).map(([path, text]) => [
            path.includes("cpu") ? "cpu" : "cu132",
            { path, sha256: sha256(text) },
          ]),
        ),
        sources: [
          {
            path: "tsr/system.py",
            ...file("https://raw.githubusercontent.com/o/TripoSR/c0ffee/tsr/system.py", "code"),
          },
        ],
      },
    },
    models: {
      [E2E_GENERATORS.image]: {
        kind: "image",
        family: "diffusers",
        revision: "abc",
        files: [hub(E2E_GENERATORS.image, "model_index.json", "{}")],
      },
      "black-forest-labs/FLUX.2-klein-4B": {
        kind: "image",
        family: "diffusers",
        revision: "abc",
        files: [
          {
            path: "big.safetensors",
            url: "https://huggingface.co/x/y/resolve/abc/big",
            sha256: "0".repeat(64),
          },
        ],
      },
      "openbmb/VoxCPM2": {
        kind: "speech",
        family: "diffusers",
        revision: "abc",
        files: [
          ...VOXCPM2_FILES.map((path) => hub("openbmb/VoxCPM2", path, `voxcpm2 ${path}`)),
          {
            path: "model.safetensors",
            url: "https://huggingface.co/openbmb/VoxCPM2/resolve/abc/model.safetensors",
            sha256: "1".repeat(64),
          },
        ],
      },
    },
  };
  mkdirSync(join(root, "generators", "locks"), { recursive: true });
  writeFileSync(join(root, "generators", "manifest.json"), JSON.stringify(manifest));
  for (const [path, text] of Object.entries(locks)) writeFileSync(join(root, path), text);
  return { codeman: readCodeman(root), bodies };
}

/** The real hosts, from `bodies`, PyPI's release and PyTorch's pages; each request recorded. */
function hosts(bodies: Map<string, string>, urls: string[]): Fetch {
  return (async (input: string | URL) => {
    const url = String(input);
    urls.push(url);
    const body = bodies.get(url);
    if (body !== undefined) return new Response(body);
    if (url === "https://pypi.org/pypi/numpy/1.0/json") {
      return Response.json({
        urls: [
          {
            filename: "numpy-1.0-cp312-manylinux_x86_64.whl",
            digests: { sha256: sha256("numpy wheel") },
            upload_time_iso_8601: "2026-11-01T10:00:00.000000Z",
          },
          { filename: "numpy-1.0.tar.gz", digests: { sha256: "2".repeat(64) } },
        ],
      });
    }
    const page = /^https:\/\/download\.pytorch\.org\/whl\/(cpu|cu132)\/torch\/$/.exec(url);
    if (page) {
      const name = `torch-1.0+${page[1]}-cp312-manylinux_x86_64.whl`;
      return new Response(
        `<a href="/whl/${page[1]}/${encodeURIComponent(name)}#sha256=${sha256(`torch ${page[1] === "cpu" ? "cpu" : "cuda"} wheel`)}" data-upload-time="2026-10-01T00:00:00Z">${name}</a>`,
      );
    }
    return new Response("Not Found", { status: 404 });
  }) as Fetch;
}

const root = mkdtempSync(join(tmpdir(), "codeman-mirror-"));
const volume = join(root, "volume");
const mirror = new Mirror(volume);
let origin = "";
before(async () => {
  origin = await mirror.server.listen();
});
after(async () => {
  await mirror.server.close();
  rmSync(root, { recursive: true, force: true });
});

test("the e2e manifest has the tiny generators, the fake music and TripoSR, from Codeman's", async () => {
  const codeman = await readCodeman(ROOT);
  const manifest = e2eManifest(codeman.manifest, {
    revision: "f".repeat(40),
    files: [
      {
        path: "config.json",
        url: "https://huggingface.co/a/b/resolve/f/config.json",
        sha256: "3".repeat(64),
      },
    ],
  });
  assert.deepEqual(
    Object.keys(manifest.models).sort(),
    [...Object.values(E2E_GENERATORS), "ZhengPeng7/BiRefNet"].sort(),
  );
  assert.equal(manifest.models[E2E_GENERATORS.speech]?.kind, "speech");
  assert.deepEqual(manifest.models[E2E_GENERATORS.music], {
    kind: "music",
    family: "diffusers",
    revision: "fake",
    files: [],
  });
  assert.deepEqual(manifest.python, codeman.manifest.python);
  const sources = manifest.families.triposr?.sources ?? [];
  assert.ok(sources.length > 0);
  for (const one of sources)
    assert.match(one.url, /^https:\/\/github\.com\/VAST-AI-Research\/TripoSR\/raw\/[0-9a-f]{40}\//);
  // The pods download the cpu wheels of both families, and no model they do not serve.
  const files = pinnedFiles(
    codeman.manifest,
    [...codeman.locks.values()].filter((lock) => lock.variant === "cpu"),
  );
  assert.ok(files.some((one) => one.url.includes("triposr") || one.url.includes("TripoSR")));
  assert.ok(!files.some((one) => one.url.includes("FLUX.2-klein-4B")));
  assert.ok(!files.some((one) => one.url.includes("cu132")));
  assert.deepEqual(
    pinnedModels(codeman.manifest).sort(),
    [
      E2E_GENERATORS.image,
      E2E_GENERATORS["3d"],
      E2E_GENERATORS.video,
      "ZhengPeng7/BiRefNet",
    ].sort(),
  );
});

test("a raw.githubusercontent.com file is github.com's raw path; any other URL stays", () => {
  assert.equal(
    githubUrl("https://raw.githubusercontent.com/o/r/c0ffee/tsr/models/a.py"),
    "https://github.com/o/r/raw/c0ffee/tsr/models/a.py",
  );
  assert.equal(githubUrl("https://huggingface.co/a/b"), "https://huggingface.co/a/b");
});

test("the fill checks every file, reads both variants' indexes, and a filled volume asks nothing", async () => {
  const codemanRoot = join(root, "codeman");
  const { codeman, bodies } = smallCodeman(codemanRoot);
  const small = await codeman;
  const urls: string[] = [];
  const result = await fill(volume, small, { fetch: hosts(bodies, urls) });
  // Python, two cpu wheels, a model's file, VoxCPM2's four and a source file.
  assert.equal(result.downloaded, 9);
  assert.equal(result.pages, 3);
  assert.ok(
    !urls.some((url) => url.includes("FLUX.2-klein-4B") || url.endsWith("model.safetensors")),
  );
  assert.ok(
    !urls.includes(
      "https://download-r2.pytorch.org/whl/cu132/torch-1.0%2Bcu132-cp312-manylinux_x86_64.whl",
    ),
  );
  const index = JSON.parse(readFileSync(join(volume, INDEX_FILE), "utf8"));
  assert.ok(index.files["/o/TripoSR/raw/c0ffee/tsr/system.py"]);
  assert.deepEqual(index.pypi["numpy/1.0"], [
    {
      filename: "numpy-1.0-cp312-manylinux_x86_64.whl",
      sha256: sha256("numpy wheel"),
      uploaded: "2026-11-01T10:00:00.000000Z",
    },
  ]);
  assert.deepEqual(Object.keys(index.pytorch).sort(), ["cpu/torch", "cu132/torch"]);

  const again: string[] = [];
  assert.deepEqual(await fill(volume, small, { fetch: hosts(bodies, again) }), {
    downloaded: 0,
    pages: 0,
  });
  assert.deepEqual(again, []);
});

test("a file whose SHA-256 differs is refused, and never kept", async () => {
  const dir = join(root, "tampered");
  const { codeman, bodies } = smallCodeman(join(root, "codeman-tampered"));
  const small = await codeman;
  bodies.set(small.manifest.python.url, "another python");
  await assert.rejects(
    fill(dir, small, { fetch: hosts(bodies, []) }),
    /Refused .*cpython.*its SHA-256 is/,
  );
  assert.ok(!readdirSync(join(dir, "blobs")).includes(sha256("another python")));
  assert.ok(!readdirSync(join(dir, "blobs")).some((name) => name.startsWith(".partial")));
});

test("the tiny VoxCPM2 is made offline from the volume, once, and the e2e manifest names it", async () => {
  const small = await smallCodeman(join(root, "codeman")).codeman;
  const calls: string[][] = [];
  const run: Run = async (command, args, env) => {
    calls.push([command, ...args]);
    assert.deepEqual(Object.keys(env).sort(), [
      "HOME",
      "PATH",
      "PYTHONDONTWRITEBYTECODE",
      "TMPDIR",
    ]);
    if (args.includes("--seed")) {
      const output = args[args.indexOf("--seed") - 1] as string;
      mkdirSync(output);
      for (const name of [...VOXCPM2_FILES, "model.safetensors", "audiovae.safetensors"]) {
        writeFileSync(join(output, name), `tiny ${name}`);
      }
    }
    if (args.includes("pip")) {
      const requirements = readFileSync(args[args.length - 1] as string, "utf8");
      // Each wheel by its own name, which pip reads its tags from, and by its SHA-256.
      assert.match(
        requirements,
        /wheels\/torch-1\.0\+cpu-cp312-manylinux_x86_64\.whl --hash=sha256:[0-9a-f]{64}\n/,
      );
      assert.ok(!requirements.includes("cu132"));
    }
  };
  assert.equal(await makeTiny(volume, small, { script: "/opt/tiny_voxcpm2.py", run }), true);
  assert.deepEqual(
    calls.map((call) =>
      call
        .slice(1)
        .filter((arg) => !arg.startsWith("/"))
        .join(" "),
    ),
    [
      "-xzf -C --no-same-owner",
      "-I -m venv",
      "-I -m pip install --no-index --no-deps --require-hashes --only-binary=:all: --no-cache-dir --disable-pip-version-check --no-input -q -r",
      "-I -B --seed 0",
    ],
  );
  const manifest = parseManifest(JSON.parse(readFileSync(join(volume, E2E_MANIFEST_FILE), "utf8")));
  const tiny = manifest.models[E2E_GENERATORS.speech];
  assert.equal(tiny?.files.length, 6);
  assert.ok(!readdirSync(volume).includes("scratch"));

  // The mirror serves each file at the path the manifest names, through the e2e build.
  const { fetch: pod } = redirects({
    CODEMAN_E2E_ENDPOINTS: JSON.stringify({
      huggingFace: origin,
      githubDownloads: origin,
      pythonFiles: origin,
      pytorchFiles: origin,
    }),
  });
  for (const one of [
    ...(tiny?.files ?? []),
    ...(manifest.families.diffusers?.sources ?? []),
    manifest.python,
  ]) {
    const answer = await pod(one.url);
    assert.equal(answer.status, 200, one.url);
    assert.equal(sha256(Buffer.from(await answer.arrayBuffer())), one.sha256);
  }
  assert.equal((await pod("https://huggingface.co/a/b/resolve/abc/none.json")).status, 404);

  assert.equal(
    await makeTiny(volume, small, {
      script: "/opt/tiny_voxcpm2.py",
      run: async () => assert.fail("made again"),
    }),
    false,
  );
});

test("the indexes answer as PyPI and PyTorch's index do, for open-key", async () => {
  const { fetch: job } = redirects({
    CODEMAN_E2E_ENDPOINTS: JSON.stringify({ pypi: origin, pytorch: origin }),
  });
  const release = (await (await job("https://pypi.org/pypi/numpy/1.0/json")).json()) as {
    urls: { filename: string; digests: { sha256: string }; upload_time_iso_8601: string }[];
  };
  assert.deepEqual(
    release.urls.map((one) => [one.filename, one.digests.sha256, one.upload_time_iso_8601]),
    [
      [
        "numpy-1.0-cp312-manylinux_x86_64.whl",
        sha256("numpy wheel"),
        "2026-11-01T10:00:00.000000Z",
      ],
    ],
  );
  const page = await (await job("https://download.pytorch.org/whl/cu132/torch/")).text();
  assert.deepEqual(pytorchLinks(page).get("torch-1.0+cu132-cp312-manylinux_x86_64.whl"), {
    sha256: sha256("torch cuda wheel"),
    uploaded: "2026-10-01T00:00:00Z",
  });
  assert.equal((await job("https://pypi.org/pypi/numpy/2.0/json")).status, 404);
  assert.equal((await job("https://download.pytorch.org/whl/cpu/numpy/")).status, 404);
  assert.equal(mirrorPath("https://raw.githubusercontent.com/o/r/c/a.py"), "/o/r/raw/c/a.py");
});
