// Writes the generators' locks and manifest (generators/), which pods download at Codeman's
// commit and `open-key` checks against the release policy before any pod (step 6 of the plan to
// generate images, video, audio and 3D on pods, docs/development/dependencies.md#generators-on-pods).
//
//   node scripts/lock-generators.ts
//
// It needs Docker and the network: pip 26.3 resolves each family in `python:3.12-slim` for
// linux/amd64, first on PyPI with the policy's minimum age and the committed locks' versions as
// constraints, then once per variant against PyTorch's index with that pass's versions as
// constraints. The models' files come from the Hub's API at their pinned revisions, and TripoSR's
// code from GitHub at its commit; files the Hub keeps in git, which it gives no SHA-256 for, are
// downloaded and hashed. Nothing it downloads runs.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  GENERATOR_VARIANTS,
  GENERATORS_MANIFEST,
  type GeneratorLock,
  type GeneratorManifest,
  type LockedPackage,
  type ModelFile,
  parseLock,
} from "../src/inference/generator-releases.ts";

/** pip refuses anything uploaded after this: the release policy's 7 days before the lock. */
const UPLOADED_PRIOR_TO = "2026-12-17T00:00:00Z";
const PIP = "26.3";
const IMAGE = "python:3.12-slim";
/** Versions pip would otherwise take too young on PyPI for the CUDA tree (the audit). */
const CUDA_CONSTRAINTS = ["cuda-bindings==13.5.0", "nvidia-nvjitlink==13.5.37"];
/**
 * torch's build on the CUDA 13.0 runtime, as vLLM's image: the 13.2 runtime crashed in CUDA's
 * initialization under WSL2 (decision 31 of the plan for generators). Its companions are pinned to
 * the releases PyTorch built for `cu130`: unpinned, pip takes torchvision 0.29.2 and torchaudio
 * 2.11.1 from PyPI, CUDA 13.2 builds, the first with its own CUDA 13.2 runtime.
 */
const TORCH = "2.14.1";
const TORCHVISION = "torchvision==0.29.1";
const TORCHAUDIO = "torchaudio==2.11.0";

/** Each family's requirements, beside torch; `noDeps` are installed without their own. */
const FAMILIES: Record<string, { requirements: string[]; noDeps?: string[] }> = {
  // Image, video and music, and speech with VoxCPM2 in the same environment (decision 18,
  // revised): voxcpm without its declared tree, on the modules it imports for inference.
  diffusers: {
    requirements: [
      "diffusers==0.43.0",
      "transformers==5.27.1",
      "accelerate==1.16.0",
      "ftfy==6.3.1",
      "imageio-ffmpeg==0.8.2",
      TORCHAUDIO,
      "einops",
      "pydantic",
      "safetensors",
      "tqdm",
      "librosa",
      "soundfile",
      "huggingface-hub",
      "numpy",
    ],
    noDeps: ["voxcpm==2.0.3"],
  },
  // Decision 16, with TripoSR's patches: no torchmcubes, rembg, gradio, xatlas nor moderngl.
  triposr: {
    requirements: [
      "transformers==5.27.1",
      "einops",
      "omegaconf",
      "trimesh==5.2.2",
      "scikit-image==0.26.0",
      "huggingface-hub",
      "pillow",
      "timm==1.0.31",
      "kornia==0.9.2",
      TORCHVISION,
    ],
  },
};

/** The models, by Hub ID: kind (none for a family's helper), family and pinned revision. */
const MODELS: Record<string, { kind?: string; family: string; revision: string; only?: string[] }> =
  {
    "black-forest-labs/FLUX.2-klein-4B": {
      kind: "image",
      family: "diffusers",
      revision: "e7b7dc27f91deacad38e78976d1f2b499d76a294",
    },
    "Wan-AI/Wan2.2-TI2V-5B-Diffusers": {
      kind: "video",
      family: "diffusers",
      revision: "b8fff7315c768468a5333511427288870b2e9635",
    },
    "ACE-Music/acestep-v15-xl-turbo-diffusers": {
      kind: "music",
      family: "diffusers",
      revision: "200ba991ae448051e14b0183157e35c2d27c9fb0",
    },
    // tokenization_voxcpm2.py is for serving frameworks; voxcpm does not load it.
    "openbmb/VoxCPM2": {
      kind: "speech",
      family: "diffusers",
      revision: "7936080b41163874f38610f46f438e2c0757f9fd",
      only: [
        "config.json",
        "model.safetensors",
        "audiovae.pth",
        "tokenizer.json",
        "tokenizer_config.json",
        "special_tokens_map.json",
      ],
    },
    "stabilityai/TripoSR": {
      kind: "3d",
      family: "triposr",
      revision: "5b521936b01fbe1890f6f9baed0254ab6351c04a",
      only: ["model.ckpt", "config.yaml"],
    },
    // TripoSR's background removal (decision 1), loaded with its own code at this revision.
    "ZhengPeng7/BiRefNet": {
      family: "triposr",
      revision: "e2bf8e4460fc8fa32bba5ea4d94b3233d367b0e4",
      only: ["config.json", "birefnet.py", "BiRefNet_config.py", "model.safetensors"],
    },
    // The e2e suite's tiny checkpoints, on CPU (decision 11). Its tiny VoxCPM2 is generated from
    // openbmb/VoxCPM2's config.json while its image is built (generators/server/tiny_voxcpm2.py).
    "optimum-intel-internal-testing/tiny-random-flux.2-klein": {
      kind: "image",
      family: "diffusers",
      revision: "98b78e86129b69eb3c94031f66298b759433a398",
    },
    "Erland/tiny-wan2.1-t2v-debug": {
      kind: "video",
      family: "diffusers",
      revision: "f7f0c2439a5728ad0ef1a009053128ee6eeb1889",
    },
  };

/** TripoSR's code, which is not on PyPI (decision 16): its package at this commit. */
const TRIPOSR = {
  repository: "VAST-AI-Research/TripoSR",
  commit: "107cefdc244c39106fa830359024f6a2f1c78871",
  prefix: "tsr/",
};

/** python-build-standalone's CPython (docs/web/python-build-standalone/python-build-standalone-20261201.md). */
const PYTHON: GeneratorManifest["python"] = {
  version: "3.12.16",
  release: "20261201",
  publishedAt: "2026-12-01T17:37:37Z",
  url: "https://github.com/astral-sh/python-build-standalone/releases/download/20261201/cpython-3.12.16%2B20261201-x86_64-unknown-linux-gnu-install_only_stripped.tar.gz",
  sha256: "9c494efad4224aa6f6ed2e0083ff26abd2a743c6698451fd99758974b453a617",
};

/** Files no generator loads: cards, licenses, pictures and repository settings. */
const SKIPPED =
  /(^|\/)(README\.md|LICENSE[^/]*|\.gitattributes)$|\.(png|jpe?g|gif|webp|mp4|wav|mp3)$/i;

const root = join(import.meta.dirname, "..");
const out = join(root, "generators");

async function main(): Promise<void> {
  const work = mkdtempSync(join(tmpdir(), "codeman-locks-"));
  try {
    const locks = resolveLocks(work);
    mkdirSync(join(out, "locks"), { recursive: true });
    const families: GeneratorManifest["families"] = {};
    for (const lock of locks) {
      const path = `generators/locks/${lock.family}-${lock.variant}.json`;
      const text = `${JSON.stringify(lock, null, 2)}\n`;
      writeFileSync(join(root, path), text);
      const family = families[lock.family] ?? { locks: {} };
      family.locks[lock.variant] = { path, sha256: sha256(text) };
      families[lock.family] = family;
    }
    const triposr = families.triposr;
    if (triposr) triposr.sources = await triposrSources();
    const models: GeneratorManifest["models"] = {};
    for (const [id, model] of Object.entries(MODELS)) {
      models[id] = {
        ...(model.kind ? { kind: model.kind } : {}),
        family: model.family,
        revision: model.revision,
        files: await modelFiles(id, model.revision, model.only),
      } as GeneratorManifest["models"][string];
    }
    const manifest: GeneratorManifest = { version: 1, python: PYTHON, families, models };
    writeFileSync(join(root, GENERATORS_MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** Each family's lock for each variant, from pip's reports in Docker. */
function resolveLocks(work: string): GeneratorLock[] {
  const input = join(work, "in");
  const output = join(work, "out");
  mkdirSync(input);
  mkdirSync(output);
  for (const [family, { requirements, noDeps }] of Object.entries(FAMILIES)) {
    writeFileSync(join(input, `${family}.txt`), `${requirements.join("\n")}\n`);
    writeFileSync(join(input, `${family}-nodeps.txt`), `${(noDeps ?? []).join("\n")}\n`);
    const pinned = [...requirements, ...(noDeps ?? [])];
    writeFileSync(join(input, `${family}-held.txt`), `${held(family, pinned).join("\n")}\n`);
  }
  writeFileSync(join(input, "cuda.txt"), `${CUDA_CONSTRAINTS.join("\n")}\n`);
  writeFileSync(join(input, "resolve.sh"), RESOLVE);
  execFileSync(
    "docker",
    [
      "run",
      "--rm",
      "--platform",
      "linux/amd64",
      "-v",
      `${input}:/in:ro`,
      "-v",
      `${output}:/out`,
      "-e",
      `FAMILIES=${Object.keys(FAMILIES).join(" ")}`,
      "-e",
      `VARIANTS=${GENERATOR_VARIANTS.join(" ")}`,
      IMAGE,
      "sh",
      "/in/resolve.sh",
    ],
    { stdio: "inherit" },
  );
  const locks: GeneratorLock[] = [];
  for (const [family, { requirements, noDeps }] of Object.entries(FAMILIES)) {
    for (const variant of GENERATOR_VARIANTS) {
      const packages = [
        ...installed(join(output, `${family}-${variant}.json`)),
        ...(noDeps?.length ? installed(join(output, `${family}-nodeps.json`)) : []),
      ].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      locks.push({
        version: 1,
        family,
        variant,
        requirements: [...requirements, `torch==${TORCH}+${variant}`],
        ...(noDeps?.length ? { noDeps } : {}),
        resolvedWith: `pip ${PIP}, ${IMAGE} for linux/amd64, --only-binary=:all:; PyPI uploaded prior to ${UPLOADED_PRIOR_TO}, then https://download.pytorch.org/whl/${variant}`,
        packages,
      });
    }
  }
  return locks;
}

/**
 * The versions a family's committed locks hold, as constraints, so a relock moves only what a
 * changed requirement needs: without their local labels, which PyTorch's builds add, and without
 * torch and the packages the family pins (`name==version`), which keep their own pins. Delete a
 * family's locks to resolve its whole tree again at `UPLOADED_PRIOR_TO`.
 */
function held(family: string, requirements: string[]): string[] {
  const pins = requirements.filter((one) => one.includes("==")).map((one) => one.split("==")[0]);
  const pinned = new Set(["torch", ...pins].map((one) => normalized(one ?? "")));
  const versions = new Map<string, string>();
  for (const variant of GENERATOR_VARIANTS) {
    const path = join(out, "locks", `${family}-${variant}.json`);
    if (!existsSync(path)) continue;
    for (const { name, version } of parseLock(JSON.parse(readFileSync(path, "utf8"))).packages) {
      if (!pinned.has(name)) versions.set(name, version.split("+")[0] ?? version);
    }
  }
  return [...versions].map(([name, version]) => `${name}==${version}`).sort();
}

function normalized(name: string): string {
  return name.toLowerCase().replace(/[-_.]+/g, "-");
}

/** The packages of one of pip's installation reports. */
function installed(file: string): LockedPackage[] {
  const report = JSON.parse(readFileSync(file, "utf8")) as {
    install: {
      metadata: { name: string; version: string };
      download_info: { url: string; archive_info?: { hashes?: { sha256?: string } } };
    }[];
  };
  return report.install.map(({ metadata, download_info }) => {
    const sha = download_info.archive_info?.hashes?.sha256;
    if (!sha) throw new Error(`pip gave no SHA-256 for ${metadata.name} ${metadata.version}.`);
    return {
      name: normalized(metadata.name),
      version: metadata.version,
      url: download_info.url,
      sha256: sha,
    };
  });
}

/** pip's two passes, in the container: PyPI with the minimum age and the held versions, then each variant. */
const RESOLVE = `set -eu
python -m pip install -q --disable-pip-version-check --root-user-action=ignore pip==${PIP}
P="pip install --disable-pip-version-check --root-user-action=ignore -q --dry-run --ignore-installed --only-binary=:all:"
for family in $FAMILIES; do
  $P --uploaded-prior-to ${UPLOADED_PRIOR_TO} -c /in/$family-held.txt -r /in/$family.txt "torch==${TORCH}" \\
    --report /tmp/$family-pypi.json
  python - "$family" <<'PY'
import json, sys
family = sys.argv[1]
report = json.load(open(f"/tmp/{family}-pypi.json"))
# A version without a local label also admits PyTorch's builds of it, such as 2.14.1+cpu.
with open(f"/tmp/{family}-constraints.txt", "w") as out:
    for item in report["install"]:
        name = item["metadata"]["name"].lower()
        out.write(f"{name}=={item['metadata']['version']}\\n")
PY
  for variant in $VARIANTS; do
    $P --index-url https://download.pytorch.org/whl/$variant --extra-index-url https://pypi.org/simple \\
      -c /tmp/$family-constraints.txt -c /in/cuda.txt -r /in/$family.txt "torch==${TORCH}+$variant" \\
      --report /out/$family-$variant.json
  done
  if [ -s /in/$family-nodeps.txt ]; then
    $P --no-deps --uploaded-prior-to ${UPLOADED_PRIOR_TO} -r /in/$family-nodeps.txt --report /out/$family-nodeps.json
  fi
done
`;

/** A model's files at its revision, from the Hub's API; those in git are downloaded and hashed. */
async function modelFiles(id: string, revision: string, only?: string[]): Promise<ModelFile[]> {
  const info = (await json(
    `https://huggingface.co/api/models/${id}/revision/${revision}?blobs=true`,
  )) as {
    sha: string;
    siblings: { rfilename: string; size: number; lfs?: { sha256: string } }[];
  };
  if (info.sha !== revision) throw new Error(`The Hub gave ${id} at ${info.sha}, not ${revision}.`);
  let siblings = info.siblings.filter(({ rfilename }) => !SKIPPED.test(rfilename));
  if (only) siblings = siblings.filter(({ rfilename }) => only.includes(rfilename));
  // A diffusers pipeline loads model_index.json and the folders of its components only.
  if (siblings.some(({ rfilename }) => rfilename === "model_index.json")) {
    const index = (await json(fileUrl(id, revision, "model_index.json"))) as Record<
      string,
      unknown
    >;
    const components = Object.entries(index)
      .filter(([key, value]) => !key.startsWith("_") && Array.isArray(value) && value[0] !== null)
      .map(([key]) => `${key}/`);
    siblings = siblings.filter(
      ({ rfilename }) =>
        rfilename === "model_index.json" ||
        components.some((folder) => rfilename.startsWith(folder)),
    );
  }
  const files: ModelFile[] = [];
  for (const sibling of siblings.sort((a, b) => (a.rfilename < b.rfilename ? -1 : 1))) {
    const url = fileUrl(id, revision, sibling.rfilename);
    const sha = sibling.lfs?.sha256 ?? sha256(Buffer.from(await (await get(url)).arrayBuffer()));
    files.push({ path: sibling.rfilename, url, size: sibling.size, sha256: sha });
  }
  return files;
}

/** TripoSR's package at its commit, from GitHub, each file hashed. */
async function triposrSources(): Promise<
  NonNullable<GeneratorManifest["families"][string]["sources"]>
> {
  const { repository, commit, prefix } = TRIPOSR;
  const tree = (await json(
    `https://api.github.com/repos/${repository}/git/trees/${commit}?recursive=1`,
  )) as { tree: { path: string; type: string }[]; truncated: boolean };
  if (tree.truncated) throw new Error(`GitHub truncated ${repository}'s tree.`);
  const sources = [];
  for (const { path } of tree.tree.filter(
    (one) => one.type === "blob" && one.path.startsWith(prefix),
  )) {
    if (!path.endsWith(".py")) continue;
    const url = `https://raw.githubusercontent.com/${repository}/${commit}/${path}`;
    sources.push({ path, url, sha256: sha256(Buffer.from(await (await get(url)).arrayBuffer())) });
  }
  return sources.sort((a, b) => (a.path < b.path ? -1 : 1));
}

function fileUrl(id: string, revision: string, path: string): string {
  return `https://huggingface.co/${id}/resolve/${revision}/${path.split("/").map(encodeURIComponent).join("/")}`;
}

async function get(url: string): Promise<Response> {
  const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`${url} answered ${response.status}.`);
  return response;
}

async function json(url: string): Promise<unknown> {
  return (await get(url)).json();
}

function sha256(data: string | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

await main();
