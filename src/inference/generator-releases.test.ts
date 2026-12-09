import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { fakeGeneratorFiles, TEST_WHEELS } from "../testing/fake-generators.ts";
import { fakeReleases } from "../testing/fake-releases.ts";
import { FakeRuntime } from "../testing/fake-runtime.ts";
import {
  GENERATORS_MANIFEST,
  pytorchLinks,
  resolveGenerators,
  VARIABLE_CHARACTERS,
} from "./generator-releases.ts";
import { ReleaseBlocked, resolvePod } from "./resolution.ts";

const NOW = new Date("2026-12-08T12:00:00Z");
const image = { kind: "image" as const, model: "black-forest-labs/FLUX.2-klein-4B" };
const shape = { kind: "3d" as const, model: "stabilityai/TripoSR" };

function resolve(
  files = fakeGeneratorFiles(),
  releases = fakeReleases({ generators: () => files }),
) {
  const log = new FakeRuntime();
  return {
    log,
    releases,
    files,
    resolution: resolvePod("ollama", releases.engines?.ollama?.image ?? "", releases, NOW, log, [
      image,
    ]),
  };
}

test("a lock that passes: Python and every wheel of both variants are checked, torch's builds on OSV.dev as its release", async () => {
  const { resolution, releases, files, log } = resolve();
  const resolved = await resolution;
  assert.equal(resolved.check.verdict, "pass");
  assert.deepEqual(
    resolved.check.artifacts.map(({ name, version }) => `${name} ${version}`),
    [
      "ollama 0.40.10",
      "node 24.22.1",
      "python-build-standalone 20261201",
      "pillow 12.0.0",
      "torch 2.15.0+cpu",
      "torch 2.15.0+cu132",
    ],
  );
  assert.deepEqual(
    releases.osv.asked.map(({ package: { name }, version }) => `${name} ${version}`),
    ["github.com/ollama/ollama 0.40.10", "pillow 12.0.0", "torch 2.15.0"],
  );
  // PyPI's release once, and PyTorch's index once per variant.
  assert.deepEqual(files.asked.sort(), [
    "https://download.pytorch.org/whl/cpu/torch/",
    "https://download.pytorch.org/whl/cu132/torch/",
    "https://pypi.org/pypi/pillow/12.0.0/json",
  ]);
  const manifest = {
    url: files.url(GENERATORS_MANIFEST),
    sha256: createHash("sha256").update(files.read(GENERATORS_MANIFEST)).digest("hex"),
  };
  assert.deepEqual(resolved.artifacts.generators, manifest);
  assert.deepEqual(JSON.parse(resolved.generators?.variable ?? ""), {
    manifest,
    models: [image.model],
  });
  assert.match(
    log.logged("info").join("\n"),
    /The release policy passes ollama 0\.40\.10 and node 24\.22\.1 and the generators' 4 releases\./,
  );
});

test("a lock with a wheel younger than the minimum age blocks, its date read from its index", async () => {
  for (const wheel of [TEST_WHEELS.pillow, TEST_WHEELS.torchCu132]) {
    const files = fakeGeneratorFiles({ uploaded: { [wheel.file]: "2026-12-05T00:00:00Z" } });
    const { resolution } = resolve(files);
    await assert.rejects(resolution, (error: unknown) => {
      assert.ok(error instanceof ReleaseBlocked);
      assert.match(
        error.message,
        new RegExp(
          `${wheel.name} ${wheel.version.replace("+", "\\+")}: it was published 3\\.5 days ago`,
        ),
      );
      assert.match(error.message, /scripts\/lock-generators\.ts/);
      return true;
    });
  }
});

test("a lock with a high advisory blocks", async () => {
  const releases = fakeReleases({ generators: () => fakeGeneratorFiles() });
  releases.osv.advise("PyPI", "torch", "2.15.0", { id: "GHSA-aaaa-bbbb-cccc", fixed: "2.15.1" });
  await assert.rejects(resolve(undefined, releases).resolution, (error: unknown) => {
    assert.ok(error instanceof ReleaseBlocked);
    assert.match(error.message, /torch 2\.15\.0\+cpu: it has GHSA-aaaa-bbbb-cccc/);
    assert.match(error.message, /torch 2\.15\.0\+cu132: it has GHSA-aaaa-bbbb-cccc/);
    return true;
  });
});

test("a lock whose SHA-256 its index does not serve blocks before OSV.dev is asked", async () => {
  for (const wheel of [TEST_WHEELS.pillow, TEST_WHEELS.torchCpu]) {
    const files = fakeGeneratorFiles({ served: { [wheel.file]: "9".repeat(64) } });
    const { resolution, releases } = resolve(files);
    await assert.rejects(resolution, (error: unknown) => {
      assert.ok(error instanceof ReleaseBlocked);
      assert.match(error.message, /could not confirm the generators' wheels/);
      assert.match(error.message, /the lock was tampered with or is wrong/);
      return true;
    });
    assert.deepEqual(releases.osv.asked, []);
  }
});

test("an index that does not answer blocks: the minimum age needs its dates", async () => {
  const { resolution } = resolve(fakeGeneratorFiles({ down: true }));
  await assert.rejects(
    resolution,
    /its index could not be read \(https:\/\/.+ answered 503\), so its age is unknown/,
  );
});

test("a lock that does not match the manifest, or a model it does not list, creates no pod", async () => {
  const files = fakeGeneratorFiles();
  files.files.set("generators/locks/diffusers-cpu.json", Buffer.from("{}"));
  await assert.rejects(
    resolveGenerators([image], files),
    /generators\/locks\/diffusers-cpu\.json does not match the SHA-256/,
  );
  await assert.rejects(
    resolveGenerators([{ kind: "image", model: "someone/else" }], fakeGeneratorFiles()),
    /someone\/else is not one of the image models Codeman locks for pods .*: choose one of black-forest-labs\/FLUX\.2-klein-4B/,
  );
  await assert.rejects(
    resolveGenerators([{ kind: "video", model: image.model }], fakeGeneratorFiles()),
    /lists black-forest-labs\/FLUX\.2-klein-4B as image, not video: set the profile's `kind` to image/,
  );
});

test("a family's helper comes with it; the pod's variable stays within Salad's limit", async () => {
  const resolved = await resolveGenerators([shape, image], fakeGeneratorFiles());
  assert.deepEqual(resolved.models, ["ZhengPeng7/BiRefNet", image.model, shape.model]);
  assert.deepEqual(resolved.families, ["diffusers", "triposr"]);
  assert.ok(resolved.variable.length <= VARIABLE_CHARACTERS);
  assert.deepEqual(resolved.problems, []);
});

test("PyTorch's index: each link's file, SHA-256 and upload time", () => {
  const links = pytorchLinks(
    '<a href="https://download-r2.pytorch.org/whl/cpu/torch-2.15.0%2Bcpu-cp312-cp312-manylinux_2_28_x86_64.whl#sha256=0955c7e3446326293f48af18fad67872fa31dee5a36a87690eb9e5be8b465be3" data-dist-info-metadata="sha256=ab" data-upload-time="2026-10-28T13:18:39Z">torch</a><a href="/whl/x.whl">x</a>',
  );
  assert.deepEqual(Object.fromEntries(links), {
    "torch-2.15.0+cpu-cp312-cp312-manylinux_2_28_x86_64.whl": {
      sha256: "0955c7e3446326293f48af18fad67872fa31dee5a36a87690eb9e5be8b465be3",
      uploaded: "2026-10-28T13:18:39Z",
    },
    "x.whl": {},
  });
});
