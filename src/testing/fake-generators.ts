import { createHash } from "node:crypto";
import {
  GENERATORS_MANIFEST,
  type GeneratorFiles,
  type GeneratorLock,
  type GeneratorManifest,
  type LockedPackage,
} from "../inference/generator-releases.ts";
import { TEST_COMMIT } from "./fake-releases.ts";

/** A wheel of the test locks, with the file name its index lists. */
interface TestWheel extends LockedPackage {
  file: string;
  /** Where its upload time is read: PyPI, or a variant of PyTorch's index. */
  index: "pypi" | "cpu" | "cu132";
}

function pypi(name: string, version: string, digit: string): TestWheel {
  const file = `${name}-${version}-py3-none-any.whl`;
  return {
    name,
    version,
    file,
    url: `https://files.pythonhosted.org/packages/00/11/${file}`,
    sha256: digit.repeat(64),
    index: "pypi",
  };
}

function torch(variant: "cpu" | "cu132", digit: string): TestWheel {
  const file = `torch-2.15.0+${variant}-cp312-cp312-manylinux_2_28_x86_64.whl`;
  return {
    name: "torch",
    version: `2.15.0+${variant}`,
    file,
    url: `https://download-r2.pytorch.org/whl/${variant}/${file.replace("+", "%2B")}`,
    sha256: digit.repeat(64),
    index: variant,
  };
}

/** The test locks' wheels, by family and variant. */
export const TEST_WHEELS = {
  pillow: pypi("pillow", "12.0.0", "1"),
  qwenTts: pypi("qwen-tts", "0.1.1", "4"),
  trimesh: pypi("trimesh", "5.2.2", "5"),
  torchCpu: torch("cpu", "2"),
  torchCu132: torch("cu132", "3"),
};

const FAMILIES: Record<string, TestWheel[]> = {
  diffusers: [TEST_WHEELS.pillow],
  "qwen-tts": [TEST_WHEELS.qwenTts],
  triposr: [TEST_WHEELS.trimesh, TEST_WHEELS.pillow],
};

/** When the test wheels were uploaded, long before the tests' clocks. */
export const TEST_UPLOADED = "2026-08-01T00:00:00Z";

export interface FakeGeneratorOptions {
  /** Upload times by file name, instead of `TEST_UPLOADED`. */
  uploaded?: Record<string, string>;
  /** The SHA-256 an index serves, by file name, instead of the lock's. */
  served?: Record<string, string>;
  /** The indexes answer 503. */
  down?: boolean;
  /** More models of the manifest, by Hub ID, each of a family it has, with test weights. */
  models?: Record<string, { kind: GeneratorManifest["models"][string]["kind"]; family: string }>;
  /** The size the manifest gives each model's file, by Hub ID; none by default. */
  sizes?: Record<string, number>;
}

/**
 * Codeman's generator files for tests: a manifest of an image, a speech and a 3D model with
 * TripoSR's helper, their locks, and PyPI's and PyTorch's indexes behind `fetch`.
 */
export function fakeGeneratorFiles(
  options: FakeGeneratorOptions = {},
): GeneratorFiles & { files: Map<string, Buffer>; asked: string[] } {
  const files = new Map<string, Buffer>();
  const families: GeneratorManifest["families"] = {};
  const wheels = new Map<string, TestWheel>();
  for (const [family, own] of Object.entries(FAMILIES)) {
    families[family] = { locks: {} };
    for (const variant of ["cpu", "cu132"] as const) {
      const all = [...own, variant === "cpu" ? TEST_WHEELS.torchCpu : TEST_WHEELS.torchCu132];
      for (const wheel of all) wheels.set(wheel.file, wheel);
      const lock: GeneratorLock = {
        version: 1,
        family,
        variant,
        requirements: [],
        resolvedWith: "a test",
        packages: all.map(({ name, version, url, sha256 }) => ({ name, version, url, sha256 })),
      };
      const path = `generators/locks/${family}-${variant}.json`;
      const text = Buffer.from(JSON.stringify(lock));
      files.set(path, text);
      (families[family] as { locks: Record<string, unknown> }).locks[variant] = {
        path,
        sha256: createHash("sha256").update(text).digest("hex"),
      };
    }
  }
  const weights = (id: string, model = id) => [
    {
      path: "model.safetensors",
      url: `https://huggingface.co/${id}/resolve/abc/model.safetensors`,
      sha256: "e".repeat(64),
      ...(options.sizes?.[model] === undefined ? {} : { size: options.sizes[model] }),
    },
  ];
  const manifest: GeneratorManifest = {
    version: 1,
    python: {
      version: "3.12.16",
      release: "20261201",
      publishedAt: "2026-08-01T00:00:00Z",
      url: "https://github.com/astral-sh/python-build-standalone/releases/download/20261201/cpython.tar.gz",
      sha256: "f".repeat(64),
    },
    families,
    models: {
      "black-forest-labs/FLUX.2-klein-4B": {
        kind: "image",
        family: "diffusers",
        revision: "abc",
        files: weights("a", "black-forest-labs/FLUX.2-klein-4B"),
      },
      "Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice": {
        kind: "speech",
        family: "qwen-tts",
        revision: "abc",
        files: weights("b", "Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice"),
      },
      "stabilityai/TripoSR": {
        kind: "3d",
        family: "triposr",
        revision: "abc",
        files: weights("c", "stabilityai/TripoSR"),
      },
      "ZhengPeng7/BiRefNet": {
        family: "triposr",
        revision: "abc",
        files: weights("d", "ZhengPeng7/BiRefNet"),
      },
      ...Object.fromEntries(
        Object.entries(options.models ?? {}).map(([id, { kind, family }]) => [
          id,
          { ...(kind ? { kind } : {}), family, revision: "abc", files: weights(id) },
        ]),
      ),
    },
  };
  files.set(GENERATORS_MANIFEST, Buffer.from(JSON.stringify(manifest)));
  const asked: string[] = [];
  const uploaded = (file: string) => options.uploaded?.[file] ?? TEST_UPLOADED;
  const served = (wheel: TestWheel) => options.served?.[wheel.file] ?? wheel.sha256;
  const fetch = async (input: string | URL | Request): Promise<Response> => {
    const url = new URL(String(input));
    asked.push(url.href);
    if (options.down) return new Response("unavailable", { status: 503 });
    const release = /^\/pypi\/([^/]+)\/([^/]+)\/json$/.exec(url.pathname);
    if (url.host === "pypi.org" && release) {
      const [, name, version] = release;
      const listed = [...wheels.values()].filter(
        (one) => one.index === "pypi" && one.name === name && one.version === version,
      );
      if (listed.length === 0) return new Response("{}", { status: 404 });
      return Response.json({
        urls: listed.map((one) => ({
          filename: one.file,
          digests: { sha256: served(one) },
          upload_time_iso_8601: uploaded(one.file),
        })),
      });
    }
    const project = /^\/whl\/([a-z0-9.]+)\/([^/]+)\/$/.exec(url.pathname);
    if (url.host === "download.pytorch.org" && project) {
      const [, variant, name] = project;
      const anchors = [...wheels.values()]
        .filter((one) => one.index === variant && one.name === name)
        .map(
          (one) =>
            `<a href="${one.url}#sha256=${served(one)}" data-dist-info-metadata="sha256=0" data-upload-time="${uploaded(one.file)}">${one.file}</a><br/>`,
        );
      return new Response(`<!DOCTYPE html><html><body>${anchors.join("\n")}</body></html>`);
    }
    return new Response("not found", { status: 404 });
  };
  return {
    files,
    asked,
    read: (path) => {
      const file = files.get(path);
      if (!file) throw new Error(`ENOENT: ${path}`);
      return file;
    },
    url: (path) => `https://raw.githubusercontent.com/codenergy-dev/codeman/${TEST_COMMIT}/${path}`,
    fetch: fetch as typeof globalThis.fetch,
  };
}
