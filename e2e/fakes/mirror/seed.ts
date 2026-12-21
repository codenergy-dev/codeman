import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readFile, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Fetch } from "../../../src/budget.ts";
import {
  GENERATORS_MANIFEST,
  type GeneratorLock,
  type GeneratorManifest,
  type ModelFile,
  parseLock,
  parseManifest,
} from "../../../src/inference/generator-manifest.ts";
import { pytorchLinks } from "../../../src/inference/generator-releases.ts";
import {
  BLOBS,
  E2E_GENERATORS,
  E2E_MANIFEST_FILE,
  e2eManifest,
  githubUrl,
  INDEX_FILE,
  type IndexedFile,
  type MirrorIndex,
  pinnedFiles,
  readIndex,
  tinyFileUrl,
  VOXCPM2,
  VOXCPM2_FILES,
  VOXCPM2_SEED,
} from "./mirror.ts";

/**
 * How the `codeman-e2e-generators` volume is filled, in two services of the `generators` profile
 * (e2e/infra/compose.yaml): `fill` downloads, on the egress network, and runs nothing it
 * downloads; `makeTiny` makes the tiny random VoxCPM2 without a network, with the diffusers
 * family's `cpu` wheels it installs offline, each checked by its SHA-256. A filled volume makes no
 * request: each file is stored as `blobs/<sha256>` only once its SHA-256 matched.
 */

/** Codeman's manifest and locks, as the fakes image holds them under `generators/`. */
export interface Codeman {
  manifest: GeneratorManifest;
  /** Every lock, by its path in the repository. */
  locks: Map<string, GeneratorLock>;
}

/** Reads `generators/manifest.json` and its locks from Codeman's root, each lock by its SHA-256. */
export async function readCodeman(root: string): Promise<Codeman> {
  const manifest = parseManifest(
    JSON.parse(await readFile(join(root, GENERATORS_MANIFEST), "utf8")),
  );
  const locks = new Map<string, GeneratorLock>();
  for (const family of Object.values(manifest.families)) {
    for (const lock of Object.values(family.locks)) {
      if (!lock) continue;
      const bytes = await readFile(join(root, lock.path));
      if (sha256(bytes) !== lock.sha256) {
        throw new Error(`${lock.path} does not match the SHA-256 in ${GENERATORS_MANIFEST}.`);
      }
      locks.set(lock.path, parseLock(JSON.parse(bytes.toString("utf8"))));
    }
  }
  return { manifest, locks };
}

/** Every lock of the `cpu` variant, which the e2e pods install. */
function cpuLocks(codeman: Codeman): GeneratorLock[] {
  return [...codeman.locks.values()].filter((lock) => lock.variant === "cpu");
}

/**
 * Fills the volume from the real hosts: the pinned files, each checked by its SHA-256, and what
 * PyPI and PyTorch's index say of every locked wheel, of both variants, for `open-key`.
 */
export async function fill(
  dir: string,
  codeman: Codeman,
  options: { fetch?: Fetch; log?: (text: string) => void; parallel?: number } = {},
): Promise<{ downloaded: number; pages: number }> {
  const fetchFn = options.fetch ?? fetch;
  const log = options.log ?? (() => undefined);
  await mkdir(join(dir, BLOBS), { recursive: true });
  const index = await readIndex(dir);
  let downloaded = 0;
  const files = pinnedFiles(codeman.manifest, cpuLocks(codeman));
  await inParallel(files, options.parallel ?? 4, async (file) => {
    const path = mirrorPath(file.url);
    const known = index.files[path];
    if (known && known.sha256 !== file.sha256) {
      throw new Error(`Two files have the path ${path}: the mirror cannot serve both.`);
    }
    const size = await stored(dir, file.sha256);
    if (size === undefined) {
      log(`Downloading ${file.url}.`);
      await download(fetchFn, file.url, file.sha256, dir);
      downloaded++;
    }
    index.files[path] = { sha256: file.sha256, size: (await stored(dir, file.sha256)) as number };
  });

  // The indexes, for every lock: `open-key` checks both variants' wheels.
  const pages = new Map<string, { url: string; files: Map<string, IndexedFile | undefined> }>();
  for (const lock of codeman.locks.values()) {
    for (const one of lock.packages) {
      const url = new URL(one.url);
      const filename = decodeURIComponent(url.pathname.split("/").pop() ?? "");
      const variant = /^\/whl\/([a-z0-9.]+)\/[^/]+$/.exec(url.pathname)?.[1];
      const [kind, key, page] =
        url.hostname === "download-r2.pytorch.org" && variant
          ? ([
              "pytorch",
              `${variant}/${one.name}`,
              `https://download.pytorch.org/whl/${variant}/${encodeURIComponent(one.name)}/`,
            ] as const)
          : ([
              "pypi",
              `${one.name}/${one.version}`,
              `https://pypi.org/pypi/${encodeURIComponent(one.name)}/${encodeURIComponent(one.version)}/json`,
            ] as const);
      if (index[kind][key]?.some((file) => file.filename === filename)) continue;
      const entry = pages.get(`${kind} ${key}`) ?? { url: page, files: new Map() };
      entry.files.set(filename, undefined);
      pages.set(`${kind} ${key}`, entry);
    }
  }
  await inParallel([...pages.entries()], options.parallel ?? 4, async ([id, page]) => {
    const [kind, key] = id.split(" ") as ["pypi" | "pytorch", string];
    log(`Reading ${page.url}.`);
    const response = await fetchFn(page.url, { signal: AbortSignal.timeout(60_000) });
    if (!response.ok) throw new Error(`${page.url} answered ${response.status}.`);
    const listed =
      kind === "pypi" ? pypiFiles(await response.json()) : pytorchFiles(await response.text());
    const kept = index[kind][key] ?? [];
    index[kind][key] = kept;
    for (const filename of page.files.keys()) {
      const found = listed.get(filename);
      // What the index lacks stays out: `open-key` then finds no such file, as it would.
      if (found && !kept.some((one) => one.filename === filename)) kept.push(found);
    }
  });
  await writeIndex(dir, index);
  return { downloaded, pages: pages.size };
}

/** The files of a release of PyPI's JSON API, by name. */
function pypiFiles(release: unknown): Map<string, IndexedFile> {
  const files = new Map<string, IndexedFile>();
  const urls = (release as { urls?: unknown }).urls;
  for (const url of Array.isArray(urls) ? urls : []) {
    const { filename, digests, upload_time_iso_8601: uploaded } = url as Record<string, unknown>;
    if (typeof filename !== "string") continue;
    const sha = (digests as { sha256?: unknown } | undefined)?.sha256;
    files.set(filename, {
      filename,
      sha256: typeof sha === "string" ? sha : undefined,
      uploaded: typeof uploaded === "string" ? uploaded : undefined,
    });
  }
  return files;
}

function pytorchFiles(html: string): Map<string, IndexedFile> {
  const files = new Map<string, IndexedFile>();
  for (const [filename, link] of pytorchLinks(html)) {
    files.set(filename, { filename, sha256: link.sha256, uploaded: link.uploaded });
  }
  return files;
}

/** Runs a command; rejects with its last lines when it fails. */
export type Run = (command: string, args: string[], env: Record<string, string>) => Promise<void>;

/**
 * Makes the tiny random VoxCPM2 (generators/server/tiny_voxcpm2.py) once, and writes the e2e
 * manifest: Python from the volume, a virtual environment with the diffusers family's `cpu`
 * wheels installed offline by their SHA-256, then the script with VoxCPM2's configuration and
 * tokenizer and a fixed seed. Its files go in the volume under huggingface.co's paths, at a
 * revision made from their SHA-256. Returns whether it made them.
 */
export async function makeTiny(
  dir: string,
  codeman: Codeman,
  options: { script: string; run?: Run; log?: (text: string) => void },
): Promise<boolean> {
  const log = options.log ?? (() => undefined);
  const index = await readIndex(dir);
  const done = await readFile(join(dir, E2E_MANIFEST_FILE), "utf8").then(
    (text) => parseManifest(JSON.parse(text)),
    () => undefined,
  );
  const tiny = done?.models[E2E_GENERATORS.speech];
  if (
    tiny &&
    (await Promise.all(tiny.files.map((one) => stored(dir, one.sha256)))).every(Boolean)
  ) {
    await writeManifest(dir, codeman, { revision: tiny.revision, files: tiny.files });
    return false;
  }
  const blob = (url: string): string => {
    const file = index.files[mirrorPath(url)];
    if (!file) throw new Error(`${url} is not in the volume: run fill.ts first.`);
    return join(dir, BLOBS, file.sha256);
  };
  const run = options.run ?? spawnRun;
  const scratch = join(dir, "scratch");
  await rm(scratch, { recursive: true, force: true });
  await mkdir(join(scratch, "wheels"), { recursive: true });
  // Everything it writes stays in the volume: the image's file system is read-only.
  const env = {
    HOME: scratch,
    TMPDIR: scratch,
    PATH: "/usr/local/bin:/usr/bin:/bin",
    PYTHONDONTWRITEBYTECODE: "1",
  };
  try {
    log("Installing Python and the diffusers family's cpu wheels, offline.");
    await run(
      "tar",
      ["-xzf", blob(codeman.manifest.python.url), "-C", scratch, "--no-same-owner"],
      env,
    );
    const python = join(scratch, "python", "bin", "python3");
    const venv = join(scratch, "venv");
    await run(python, ["-I", "-m", "venv", venv], env);
    const lock = cpuLocks(codeman).find(
      (one) => one.family === codeman.manifest.models[VOXCPM2]?.family,
    );
    if (!lock) throw new Error(`No cpu lock has ${VOXCPM2}'s family.`);
    const requirements: string[] = [];
    for (const one of lock.packages) {
      // pip reads a wheel's tags from its name.
      const name = decodeURIComponent(new URL(one.url).pathname.split("/").pop() ?? "");
      const wheel = join(scratch, "wheels", basename(name));
      await symlink(blob(one.url), wheel);
      requirements.push(`${wheel} --hash=sha256:${one.sha256}\n`);
    }
    await writeFile(join(scratch, "requirements.txt"), requirements.join(""));
    await run(
      join(venv, "bin", "python"),
      [
        "-I",
        "-m",
        "pip",
        "install",
        "--no-index",
        "--no-deps",
        "--require-hashes",
        "--only-binary=:all:",
        "--no-cache-dir",
        "--disable-pip-version-check",
        "--no-input",
        "-q",
        "-r",
        join(scratch, "requirements.txt"),
      ],
      env,
    );
    const source = join(scratch, "voxcpm2");
    await mkdir(source);
    for (const one of codeman.manifest.models[VOXCPM2]?.files ?? []) {
      if (VOXCPM2_FILES.includes(one.path)) {
        await symlink(blob(one.url), join(source, one.path));
      }
    }
    log(`Making the tiny random VoxCPM2, seed ${VOXCPM2_SEED}.`);
    const output = join(scratch, "tiny");
    await run(
      join(venv, "bin", "python"),
      ["-I", "-B", options.script, source, output, "--seed", String(VOXCPM2_SEED)],
      env,
    );
    const made: { path: string; sha256: string; size: number }[] = [];
    for (const path of [...VOXCPM2_FILES, "model.safetensors", "audiovae.safetensors"]) {
      const file = join(output, path);
      const digest = await fileSha256(file);
      await rename(file, join(dir, BLOBS, digest));
      made.push({ path, sha256: digest, size: (await stored(dir, digest)) as number });
    }
    const revision = sha256(
      Buffer.from(made.map((one) => `${one.sha256}  ${one.path}\n`).join("")),
    ).slice(0, 40);
    const files: ModelFile[] = made.map((one) => ({
      path: one.path,
      url: tinyFileUrl(revision, one.path),
      size: one.size,
      sha256: one.sha256,
    }));
    for (const one of files) {
      index.files[mirrorPath(one.url)] = { sha256: one.sha256, size: one.size ?? 0 };
    }
    await writeIndex(dir, index);
    await writeManifest(dir, codeman, { revision, files });
    return true;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/** Writes the e2e manifest beside the index. */
async function writeManifest(
  dir: string,
  codeman: Codeman,
  tiny: { revision: string; files: ModelFile[] },
): Promise<void> {
  const manifest = e2eManifest(codeman.manifest, tiny);
  await atomicWrite(join(dir, E2E_MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`);
}

/**
 * A URL's path as the e2e build keeps it, which the mirror finds a file by; a file of
 * raw.githubusercontent.com is stored under github.com's path, which the e2e manifest names.
 */
export function mirrorPath(url: string): string {
  return new URL(githubUrl(url)).pathname;
}

async function stored(dir: string, digest: string): Promise<number | undefined> {
  return stat(join(dir, BLOBS, digest)).then(
    (found) => (found.isFile() ? found.size : undefined),
    () => undefined,
  );
}

/** Streams a download into the volume, kept as `blobs/<sha256>` only when its SHA-256 matches. */
async function download(fetchFn: Fetch, url: string, digest: string, dir: string): Promise<void> {
  const partial = join(dir, BLOBS, `.partial-${randomBytes(6).toString("hex")}`);
  try {
    const response = await fetchFn(url, { signal: AbortSignal.timeout(1_800_000) });
    if (!response.ok || !response.body) throw new Error(`${url} answered ${response.status}.`);
    const hash = createHash("sha256");
    await pipeline(
      Readable.fromWeb(response.body as import("node:stream/web").ReadableStream),
      new Transform({
        transform(chunk, _encoding, done) {
          hash.update(chunk);
          done(null, chunk);
        },
      }),
      createWriteStream(partial),
    );
    const actual = hash.digest("hex");
    if (actual !== digest) {
      throw new Error(`Refused ${url}: its SHA-256 is ${actual}, not ${digest}.`);
    }
    await rename(partial, join(dir, BLOBS, digest));
  } finally {
    await rm(partial, { force: true });
  }
}

async function fileSha256(file: string): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(file), hash);
  return hash.digest("hex");
}

async function writeIndex(dir: string, index: MirrorIndex): Promise<void> {
  const sorted = (record: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(record).sort(([a], [b]) => (a < b ? -1 : 1)));
  await atomicWrite(
    join(dir, INDEX_FILE),
    `${JSON.stringify({ ...index, files: sorted(index.files), pypi: sorted(index.pypi), pytorch: sorted(index.pytorch) }, null, 1)}\n`,
  );
}

async function atomicWrite(file: string, text: string): Promise<void> {
  const partial = `${file}.partial`;
  await writeFile(partial, text);
  await rename(partial, file);
}

async function inParallel<T>(items: readonly T[], limit: number, work: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) await work(items[next++] as T);
    }),
  );
}

const spawnRun: Run = (command, args, env) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, stdio: ["ignore", "pipe", "pipe"] });
    const lines: string[] = [];
    const keep = (chunk: Buffer) => {
      process.stdout.write(chunk);
      lines.push(...chunk.toString("utf8").split("\n"));
      lines.splice(0, Math.max(0, lines.length - 40));
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    child.on("error", reject);
    child.on("exit", (code) =>
      code === 0
        ? resolve()
        : reject(new Error(`${basename(command)} exited with ${code}:\n${lines.join("\n")}`)),
    );
  });

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}
