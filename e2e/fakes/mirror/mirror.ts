import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import {
  type GeneratorManifest,
  type ModelFile,
  parseManifest,
} from "../../../src/inference/generator-manifest.ts";
import { FakeServer, json } from "../http.ts";

/**
 * The generators' downloads for the e2e suite's `generators` profile (decision 11 of the plan for
 * generators): pinned copies of what a group's pod downloads and of what `open-key` reads about
 * it, served from the `codeman-e2e-generators` volume, which `fill.ts` fills from the real hosts,
 * each file checked by its SHA-256, and `tiny-voxcpm2.ts` completes with the tiny random VoxCPM2
 * and the e2e manifest. The e2e build sends these origins here (src/e2e.ts), keeping each path:
 *
 * | Origin | Paths |
 * | --- | --- |
 * | `https://pypi.org` | `/pypi/{name}/{version}/json`, a release with its locked files only |
 * | `https://download.pytorch.org` | `/whl/{variant}/{name}/`, the index's links to its locked files |
 * | `https://files.pythonhosted.org`, `https://download-r2.pytorch.org` | the wheels |
 * | `https://github.com` | python-build-standalone's release, and TripoSR's sources |
 * | `https://huggingface.co` (pods only) | the models' files, `/{id}/resolve/{revision}/{path}` |
 *
 * The indexes' answers hold what the real indexes said when the volume was filled: SHA-256 and
 * upload time. The fake serves the bytes as stored; the pod checks each against the manifest, as
 * it does against the real hosts. Without a filled volume, every path answers 404.
 */

/** A locked file as an index lists it. */
export interface IndexedFile {
  filename: string;
  /** What the index gives as its SHA-256, which `open-key` compares with the lock's. */
  sha256: string | undefined;
  /** Its upload time, ISO 8601. */
  uploaded: string | undefined;
}

/** `index.json` in the volume: every file by its URL's path, and the indexes' pages. */
export interface MirrorIndex {
  version: 1;
  /** Each file, by its URL's path as `URL` writes it, stored as `blobs/<sha256>`. */
  files: Record<string, { sha256: string; size: number }>;
  /** PyPI's releases by `name/version`: their locked files. */
  pypi: Record<string, IndexedFile[]>;
  /** PyTorch's index pages by `variant/name`: their locked files. */
  pytorch: Record<string, IndexedFile[]>;
}

export const INDEX_FILE = "index.json";
export const BLOBS = "blobs";
/** The e2e manifest, which the session puts in Codeman's checkout and on the fake GitHub. */
export const E2E_MANIFEST_FILE = "manifest.json";

export function emptyIndex(): MirrorIndex {
  return { version: 1, files: {}, pypi: {}, pytorch: {} };
}

/** The volume's index, or an empty one while it has none. */
export async function readIndex(dir: string): Promise<MirrorIndex> {
  const text = await readFile(join(dir, INDEX_FILE), "utf8").catch(() => undefined);
  if (text === undefined) return emptyIndex();
  const index = JSON.parse(text) as MirrorIndex;
  if (index.version !== 1) throw new Error(`${INDEX_FILE} is not of version 1.`);
  return index;
}

/** The answer of the hosts to a path they do not have. */
const NOT_FOUND = { status: 404, body: "Not Found\n" };

export class Mirror {
  readonly server = new FakeServer("mirror");

  constructor(dir: string) {
    this.server.route("GET", "/{path*}", async (request, response) => {
      const index = await readIndex(dir);
      const file = index.files[request.path];
      if (file) {
        const size = await stat(join(dir, BLOBS, file.sha256)).then(
          (found) => found.size,
          () => undefined,
        );
        if (size !== file.size) {
          return json({ error: `${request.path} is not in the volume; run fill.ts.` }, 404);
        }
        response.writeHead(200, {
          "content-type": "application/octet-stream",
          "content-length": String(size),
        });
        await pipeline(createReadStream(join(dir, BLOBS, file.sha256)), response);
        return undefined;
      }
      const release = /^\/pypi\/([^/]+)\/([^/]+)\/json$/.exec(request.path);
      if (release) {
        const [name, version] = [release[1], release[2]].map((part) =>
          decodeURIComponent(part ?? ""),
        );
        const files = index.pypi[`${name}/${version}`];
        if (!files) return json({ message: "Not Found" }, 404);
        return json(pypiRelease(name ?? "", version ?? "", files));
      }
      const page = /^\/whl\/([a-z0-9.]+)\/([^/]+)\/$/.exec(request.path);
      if (page) {
        const files = index.pytorch[`${page[1]}/${decodeURIComponent(page[2] ?? "")}`];
        if (!files) return NOT_FOUND;
        return {
          status: 200,
          body: pytorchPage(page[1] ?? "", files),
          headers: { "content-type": "text/html" },
        };
      }
      return NOT_FOUND;
    });
  }
}

/** A release of PyPI's JSON API, with the fields `open-key` reads (docs/web/pypi/json-api.md). */
export function pypiRelease(name: string, version: string, files: IndexedFile[]): unknown {
  return {
    info: { name, version },
    urls: files.map((file) => ({
      filename: file.filename,
      digests: file.sha256 ? { sha256: file.sha256 } : {},
      ...(file.uploaded ? { upload_time_iso_8601: file.uploaded } : {}),
      packagetype: "bdist_wheel",
    })),
  };
}

/** A page of PyTorch's index, with its links' SHA-256 and upload times (docs/web/tools/pytorch.md). */
export function pytorchPage(variant: string, files: IndexedFile[]): string {
  const html = (text: string) =>
    text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
  const links = files.map((file) => {
    const href = `/whl/${variant}/${encodeURIComponent(file.filename)}${file.sha256 ? `#sha256=${file.sha256}` : ""}`;
    const uploaded = file.uploaded ? ` data-upload-time="${html(file.uploaded)}"` : "";
    return `    <a href="${html(href)}"${uploaded}>${html(file.filename)}</a><br/>`;
  });
  return `<!DOCTYPE html>\n<html>\n  <body>\n${links.join("\n")}\n  </body>\n</html>\n`;
}

/** The volume in `FAKE_MIRROR_DIR`, read-only. */
export function fromEnv(env: NodeJS.ProcessEnv): FakeServer {
  const dir = env.FAKE_MIRROR_DIR;
  if (!dir) throw new Error("The mirror fake needs FAKE_MIRROR_DIR, the volume's directory.");
  return new Mirror(dir).server;
}

/**
 * The generators of the e2e suite, by kind: tiny checkpoints, a tiny random VoxCPM2 made from
 * VoxCPM2's pinned configuration, the server's fake music, and the real TripoSR (decision 11).
 * The e2e manifest lists them, and the families' helpers, such as BiRefNet.
 */
export const E2E_GENERATORS = {
  image: "optimum-intel-internal-testing/tiny-random-flux.2-klein",
  video: "Erland/tiny-wan2.1-t2v-debug",
  speech: "codeman-e2e/tiny-random-voxcpm2",
  music: "codeman-e2e/fake-music",
  "3d": "stabilityai/TripoSR",
} as const;

/** The model whose configuration and tokenizer the tiny random VoxCPM2 is made from. */
export const VOXCPM2 = "openbmb/VoxCPM2";
/** Its files that `generators/server/tiny_voxcpm2.py` reads. */
export const VOXCPM2_FILES = [
  "config.json",
  "tokenizer.json",
  "tokenizer_config.json",
  "special_tokens_map.json",
];
/** The fixed seed of the tiny random VoxCPM2's weights. */
export const VOXCPM2_SEED = 0;

/** The models of Codeman's manifest that the volume holds: the tiny ones, TripoSR and helpers. */
export function pinnedModels(manifest: GeneratorManifest): string[] {
  const real = Object.values(E2E_GENERATORS).filter((id) => manifest.models[id]);
  const helpers = Object.entries(manifest.models)
    .filter(([, model]) => model.kind === undefined)
    .map(([id]) => id);
  return [...real, ...helpers];
}

/**
 * The files the volume holds from the real hosts, by URL: Python, the `cpu` wheels, the pinned
 * models' files, VoxCPM2's configuration and tokenizer, and the families' sources.
 */
export function pinnedFiles(
  manifest: GeneratorManifest,
  cpuLocks: readonly { packages: readonly { url: string; sha256: string }[] }[],
): { url: string; sha256: string; size?: number | undefined }[] {
  const files = new Map<string, { url: string; sha256: string; size?: number | undefined }>();
  const add = (file: { url: string; sha256: string; size?: number | undefined }) =>
    files.set(file.url, { url: file.url, sha256: file.sha256, size: file.size });
  add(manifest.python);
  for (const lock of cpuLocks) for (const one of lock.packages) add(one);
  for (const id of pinnedModels(manifest))
    for (const one of manifest.models[id]?.files ?? []) add(one);
  for (const one of manifest.models[VOXCPM2]?.files ?? []) {
    if (VOXCPM2_FILES.includes(one.path)) add(one);
  }
  for (const family of Object.values(manifest.families)) {
    for (const one of family.sources ?? []) add(one);
  }
  return [...files.values()];
}

/**
 * A file of raw.githubusercontent.com as github.com serves the same one,
 * `https://github.com/{owner}/{repo}/raw/{ref}/{path}`: the e2e build sends github.com to the
 * mirror, while raw.githubusercontent.com is the fake GitHub's.
 */
export function githubUrl(url: string): string {
  const parsed = new URL(url);
  if (parsed.hostname !== "raw.githubusercontent.com") return url;
  const [, owner, repo, ref, ...path] = parsed.pathname.split("/");
  return `https://github.com/${owner}/${repo}/raw/${ref}/${path.join("/")}`;
}

/**
 * The e2e manifest: Codeman's Python and families, its families' sources on github.com, and the
 * e2e generators, the tiny random VoxCPM2 at `tiny`'s revision on huggingface.co's paths and the
 * fake music without files.
 */
export function e2eManifest(
  manifest: GeneratorManifest,
  tiny: { revision: string; files: ModelFile[] },
): GeneratorManifest {
  const families = Object.fromEntries(
    Object.entries(manifest.families).map(([name, family]) => [
      name,
      {
        ...family,
        ...(family.sources
          ? { sources: family.sources.map((one) => ({ ...one, url: githubUrl(one.url) })) }
          : {}),
      },
    ]),
  );
  const models: GeneratorManifest["models"] = {};
  for (const id of pinnedModels(manifest)) {
    models[id] = manifest.models[id] as GeneratorManifest["models"][string];
  }
  const family = manifest.models[VOXCPM2]?.family ?? "diffusers";
  models[E2E_GENERATORS.speech] = {
    kind: "speech",
    family,
    revision: tiny.revision,
    files: tiny.files,
  };
  models[E2E_GENERATORS.music] = { kind: "music", family, revision: "fake", files: [] };
  return parseManifest({ version: 1, python: manifest.python, families, models });
}

/** A file of the tiny random VoxCPM2, as the e2e manifest names it on huggingface.co. */
export function tinyFileUrl(revision: string, path: string): string {
  return `https://huggingface.co/${E2E_GENERATORS.speech}/resolve/${revision}/${path}`;
}
