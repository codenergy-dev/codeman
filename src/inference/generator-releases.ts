import { createHash } from "node:crypto";
import type { BootstrapArtifact } from "../gateway/bootstrap.ts";
import { type GeneratorKind, isKind } from "../settings.ts";
import type { PodGenerator } from "./generators.ts";
import type { AdvisoryException, Reason, ReleaseArtifact } from "./release-policy.ts";

// Step 6 of the plan to generate images, video, audio and 3D on pods: what a group's pod
// downloads for its generators, and the release policy's view of it. `scripts/lock-generators.ts`
// resolves the locks and the manifest outside, Codeman commits them, and `open-key` checks them
// before any pod: the locks against the indexes that serve their files, their releases against
// the minimum age and OSV.dev. The pod verifies every file by its SHA-256 (step 7).

/** The manifest, in Codeman's checkout and at its commit on raw.githubusercontent.com. */
export const GENERATORS_MANIFEST = "generators/manifest.json";

/** The pod's variable that names the manifest and the generators it serves. */
export const GENERATORS_VARIABLE = "CODEMAN_GENERATORS";

/** Salad's limit on each environment variable's value (docs/web/salad/create-container-group.md). */
export const VARIABLE_CHARACTERS = 1_000;

/**
 * The builds of torch a family is locked for: `cu132` on a GPU, `cpu` without one, as in the
 * e2e suite. The pod picks its own; `open-key` checks both.
 */
export const GENERATOR_VARIANTS = ["cpu", "cu132"] as const;
export type GeneratorVariant = (typeof GENERATOR_VARIANTS)[number];

/** Advisories the generators' releases are allowed, each with its reason. None yet. */
export const GENERATOR_EXCEPTIONS: readonly AdvisoryException[] = [];

/** One wheel of a lock: what pip installs, by URL and SHA-256. */
export interface LockedPackage {
  /** The project's normalized name (PEP 503). */
  name: string;
  version: string;
  url: string;
  sha256: string;
}

/** A family's wheels for one variant, which the pod installs with `--require-hashes --no-deps`. */
export interface GeneratorLock {
  version: 1;
  family: string;
  variant: GeneratorVariant;
  requirements: string[];
  /** Requirements resolved without their own dependencies (decision 18). */
  noDeps?: string[];
  /** How pip resolved it, for people re-locking. */
  resolvedWith: string;
  packages: LockedPackage[];
}

/** A file the pod downloads and checks: a model's weights, or a family's source. */
export interface ModelFile {
  path: string;
  url: string;
  size?: number;
  sha256: string;
}

export interface GeneratorManifest {
  version: 1;
  /** python-build-standalone's CPython, which the pod's virtual environments run on. */
  python: {
    version: string;
    release: string;
    publishedAt: string;
    url: string;
    sha256: string;
  };
  /** Each family's locks, by variant, as paths in Codeman's repository; and its own code. */
  families: Record<
    string,
    {
      locks: Partial<Record<GeneratorVariant, { path: string; sha256: string }>>;
      sources?: ModelFile[];
    }
  >;
  /**
   * The models, by Hub ID, at a pinned revision. A model without `kind` is a family's helper,
   * such as TripoSR's background removal, which its family's pod downloads too.
   */
  models: Record<
    string,
    { kind?: GeneratorKind; family: string; revision: string; files: ModelFile[] }
  >;
}

/** Where `open-key` reads the manifest and its locks, and how it reads the indexes. */
export interface GeneratorFiles {
  /** A file of Codeman's checkout, by its path in the repository. */
  read(path: string): Buffer;
  /** Where a pod downloads that file: Codeman's commit on raw.githubusercontent.com. */
  url(path: string): string;
  fetch?: typeof fetch | undefined;
  timeoutMs?: number | undefined;
}

/** What `open-key` resolved for a pod's generators. */
export interface GeneratorsResolution {
  /** The manifest, by URL and SHA-256. */
  manifest: BootstrapArtifact;
  /** The served models, and the helpers their families need. */
  models: string[];
  families: string[];
  /** The value of `GENERATORS_VARIABLE`. */
  variable: string;
  /** What the release policy checks: Python, then every wheel of every variant. */
  artifacts: ReleaseArtifact[];
  /** Files whose digest or date could not be confirmed: each blocks the pod. */
  problems: Reason[];
}

const TIMEOUT_MS = 30_000;
/** At most this many index reads at once. */
const PARALLEL_READS = 8;

const PYPI_FILES = "files.pythonhosted.org";
const PYTORCH_FILES = "download-r2.pytorch.org";

/**
 * Resolves a pod's generators from the manifest: the families and models they need, and the
 * releases of their whole tree, each wheel's upload time read from the index that serves it,
 * PyPI's JSON API or PyTorch's index, whose SHA-256 must match the lock's. Throws when a
 * generator is not in the manifest, or Codeman's files do not match it; a wheel that cannot be
 * confirmed is a problem, which blocks the pod.
 */
export async function resolveGenerators(
  generators: readonly PodGenerator[],
  files: GeneratorFiles,
): Promise<GeneratorsResolution> {
  const text = files.read(GENERATORS_MANIFEST);
  const manifest = parseManifest(JSON.parse(text.toString("utf8")));
  const served: string[] = [];
  for (const { kind, model } of generators) {
    const entry = manifest.models[model];
    if (!entry || entry.kind === undefined) {
      const known = Object.entries(manifest.models)
        .filter(([, one]) => one.kind === kind)
        .map(([id]) => id);
      throw new Error(
        `${model} is not one of the ${kind} models Codeman locks for pods (${GENERATORS_MANIFEST}), so no pod was created: choose one of ${known.join(", ") || "none"}, or a provider that serves it.`,
      );
    }
    if (entry.kind !== kind) {
      throw new Error(
        `Codeman's manifest (${GENERATORS_MANIFEST}) lists ${model} as ${entry.kind}, not ${kind}: set the profile's \`kind\` to ${entry.kind}.`,
      );
    }
    served.push(model);
  }
  const families = [...new Set(served.map((model) => manifest.models[model]?.family ?? ""))].sort();
  const helpers = Object.entries(manifest.models)
    .filter(([, one]) => one.kind === undefined && families.includes(one.family))
    .map(([id]) => id);
  const models = [...new Set([...served, ...helpers])].sort();

  const packages = new Map<string, LockedPackage & { variant: GeneratorVariant }>();
  for (const family of families) {
    const locks = manifest.families[family]?.locks ?? {};
    for (const variant of GENERATOR_VARIANTS) {
      const lock = locks[variant];
      if (!lock) throw new Error(`Codeman's manifest has no ${variant} lock for ${family}.`);
      const bytes = files.read(lock.path);
      if (sha256(bytes) !== lock.sha256) {
        throw new Error(
          `${lock.path} does not match the SHA-256 in ${GENERATORS_MANIFEST}: run scripts/lock-generators.ts again, so no pod was created.`,
        );
      }
      for (const one of parseLock(JSON.parse(bytes.toString("utf8"))).packages) {
        packages.set(one.url, { ...one, variant });
      }
    }
  }

  const problems: Reason[] = [];
  const artifacts: ReleaseArtifact[] = [
    {
      name: "python-build-standalone",
      version: manifest.python.release,
      publishedAt: manifest.python.publishedAt,
      provenance: { cpython: manifest.python.version, sha256: manifest.python.sha256 },
    },
  ];
  const indexes = new Indexes(files);
  const sorted = [...packages.values()].sort((a, b) =>
    a.name !== b.name ? (a.name < b.name ? -1 : 1) : a.url < b.url ? -1 : 1,
  );
  const read = await inParallel(sorted, (one) => indexes.uploaded(one));
  for (const [i, one] of sorted.entries()) {
    const found = read[i] as Uploaded;
    if ("problem" in found) {
      problems.push({ level: "block", text: `${one.name} ${one.version}: ${found.problem}` });
      continue;
    }
    artifacts.push({
      name: one.name,
      version: one.version,
      publishedAt: found.publishedAt,
      osv: { ecosystem: "PyPI", package: one.name },
      provenance: { index: found.index, sha256: one.sha256 },
    });
  }
  const unique = new Map(artifacts.map((one) => [`${one.name} ${one.version}`, one]));
  const manifestArtifact = { url: files.url(GENERATORS_MANIFEST), sha256: sha256(text) };
  const variable = JSON.stringify({ manifest: manifestArtifact, models });
  if (variable.length > VARIABLE_CHARACTERS) {
    throw new Error(
      `The pod's ${GENERATORS_VARIABLE} would be ${variable.length} characters, more than the ${VARIABLE_CHARACTERS} Salad allows a variable: the group serves too many generators for one pod. Split it into groups.`,
    );
  }
  return {
    manifest: manifestArtifact,
    models,
    families,
    variable,
    artifacts: [...unique.values()],
    problems,
  };
}

type Uploaded = { publishedAt: string; index: string } | { problem: string };

/**
 * The indexes that serve the locks' files: PyPI's JSON API, by release, and PyTorch's index, by
 * variant and project, each page read once.
 */
class Indexes {
  readonly #files: GeneratorFiles;
  readonly #pages = new Map<string, Promise<unknown>>();

  constructor(files: GeneratorFiles) {
    this.#files = files;
  }

  async uploaded(one: LockedPackage): Promise<Uploaded> {
    let url: URL;
    try {
      url = new URL(one.url);
    } catch {
      return { problem: `its URL is not one: '${one.url}'.` };
    }
    const file = decodeURIComponent(url.pathname.split("/").pop() ?? "");
    try {
      if (url.protocol === "https:" && url.hostname === PYPI_FILES) {
        return await this.#pypi(one, file);
      }
      const variant = /^\/whl\/([a-z0-9.]+)\/[^/]+$/.exec(url.pathname)?.[1];
      if (url.protocol === "https:" && url.hostname === PYTORCH_FILES && variant) {
        return await this.#pytorch(one, file, variant);
      }
    } catch (error) {
      return {
        problem: `its index could not be read (${error instanceof Error ? error.message : error}), so its age is unknown; try again later.`,
      };
    }
    return {
      problem: `it comes from ${url.host}, which is neither PyPI's ${PYPI_FILES} nor PyTorch's ${PYTORCH_FILES}.`,
    };
  }

  /** PyPI's release: its files' SHA-256 and upload times (docs/web/pypi/json-api.md#get-a-release). */
  async #pypi(one: LockedPackage, file: string): Promise<Uploaded> {
    const page = `https://pypi.org/pypi/${encodeURIComponent(one.name)}/${encodeURIComponent(one.version)}/json`;
    const release = (await this.#json(page)) as {
      urls?: {
        filename?: unknown;
        digests?: { sha256?: unknown };
        upload_time_iso_8601?: unknown;
      }[];
    };
    const entry = (release.urls ?? []).find((url) => url.filename === file);
    if (!entry) return { problem: `PyPI lists no ${file} in this release.` };
    if (entry.digests?.sha256 !== one.sha256) {
      return {
        problem: `the lock's SHA-256 of ${file} is not the one PyPI serves: the lock was tampered with or is wrong.`,
      };
    }
    const at = entry.upload_time_iso_8601;
    if (typeof at !== "string" || Number.isNaN(Date.parse(at))) {
      return { problem: `PyPI gives no upload time for ${file}.` };
    }
    return { publishedAt: at, index: "PyPI" };
  }

  /**
   * PyTorch's index, which gives pip no upload time: its links' `data-upload-time` and
   * `#sha256=` (docs/web/tools/pytorch.md).
   */
  async #pytorch(one: LockedPackage, file: string, variant: string): Promise<Uploaded> {
    const page = `https://download.pytorch.org/whl/${variant}/${encodeURIComponent(one.name)}/`;
    const links = (await this.#read(page, async (response) =>
      pytorchLinks(await response.text()),
    )) as Map<string, { sha256?: string; uploaded?: string }>;
    const link = links.get(file);
    if (!link) return { problem: `PyTorch's ${variant} index lists no ${file}.` };
    if (link.sha256 !== one.sha256) {
      return {
        problem: `the lock's SHA-256 of ${file} is not the one PyTorch's ${variant} index serves: the lock was tampered with or is wrong.`,
      };
    }
    if (!link.uploaded || Number.isNaN(Date.parse(link.uploaded))) {
      return { problem: `PyTorch's ${variant} index gives no upload time for ${file}.` };
    }
    return { publishedAt: link.uploaded, index: `PyTorch ${variant}` };
  }

  #json(url: string): Promise<unknown> {
    return this.#read(url, (response) => response.json());
  }

  #read(url: string, parse: (response: Response) => Promise<unknown>): Promise<unknown> {
    let page = this.#pages.get(url);
    if (!page) {
      const get = this.#files.fetch ?? fetch;
      page = get(url, {
        signal: AbortSignal.timeout(this.#files.timeoutMs ?? TIMEOUT_MS),
        headers: { accept: "application/json, text/html" },
      }).then((response) => {
        if (!response.ok) throw new Error(`${url} answered ${response.status}`);
        return parse(response);
      });
      this.#pages.set(url, page);
    }
    return page;
  }
}

/** The links of a page of PyTorch's index, by file name: their SHA-256 and upload time. */
export function pytorchLinks(html: string): Map<string, { sha256?: string; uploaded?: string }> {
  const links = new Map<string, { sha256?: string; uploaded?: string }>();
  for (const [anchor] of html.matchAll(/<a\s[^>]*>/gi)) {
    const href = /\shref="([^"]*)"/i.exec(anchor)?.[1];
    if (!href) continue;
    const [path = "", fragment = ""] = href.replaceAll("&amp;", "&").split("#");
    const file = decodeURIComponent(path.split("/").pop() ?? "");
    const sha = /^sha256=([0-9a-f]{64})$/.exec(fragment)?.[1];
    const uploaded = /\sdata-upload-time="([^"]*)"/i.exec(anchor)?.[1];
    links.set(file, { ...(sha ? { sha256: sha } : {}), ...(uploaded ? { uploaded } : {}) });
  }
  return links;
}

/** Runs `task` on each item, at most `PARALLEL_READS` at once, keeping their order. */
async function inParallel<T, R>(items: readonly T[], task: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await task(items[i] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL_READS, items.length) }, worker));
  return results;
}

const SHA256 = /^[0-9a-f]{64}$/;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFile(value: unknown): value is ModelFile {
  return (
    isObject(value) &&
    typeof value.path === "string" &&
    typeof value.url === "string" &&
    typeof value.sha256 === "string" &&
    SHA256.test(value.sha256)
  );
}

/** The manifest, checked for the fields `open-key` and the pod rely on. */
export function parseManifest(value: unknown): GeneratorManifest {
  const bad = (what: string) => new Error(`${GENERATORS_MANIFEST} is not valid: ${what}.`);
  if (!isObject(value) || value.version !== 1) throw bad("its version is not 1");
  const { python, families, models } = value;
  if (
    !isObject(python) ||
    typeof python.release !== "string" ||
    typeof python.publishedAt !== "string" ||
    typeof python.url !== "string" ||
    typeof python.sha256 !== "string" ||
    !SHA256.test(python.sha256)
  ) {
    throw bad("`python` needs a release, its date, a URL and a SHA-256");
  }
  if (!isObject(families) || !isObject(models)) throw bad("it needs `families` and `models`");
  for (const [name, family] of Object.entries(families)) {
    if (!isObject(family) || !isObject(family.locks)) throw bad(`family ${name} has no locks`);
    for (const lock of Object.values(family.locks)) {
      if (!isObject(lock) || typeof lock.path !== "string" || typeof lock.sha256 !== "string") {
        throw bad(`a lock of ${name} needs a path and a SHA-256`);
      }
    }
    if (
      family.sources !== undefined &&
      !(Array.isArray(family.sources) && family.sources.every(isFile))
    ) {
      throw bad(`family ${name}'s sources need a path, a URL and a SHA-256 each`);
    }
  }
  for (const [id, model] of Object.entries(models)) {
    if (
      !isObject(model) ||
      typeof model.family !== "string" ||
      !isObject(families[model.family]) ||
      typeof model.revision !== "string" ||
      !Array.isArray(model.files) ||
      !model.files.every(isFile) ||
      (model.kind !== undefined &&
        (typeof model.kind !== "string" || !isKind(model.kind) || model.kind === "text"))
    ) {
      throw bad(
        `model ${id} needs a known family, a revision and its files, and a generator's kind`,
      );
    }
  }
  return value as unknown as GeneratorManifest;
}

/** A lock, checked for its packages. */
export function parseLock(value: unknown): GeneratorLock {
  if (
    !isObject(value) ||
    value.version !== 1 ||
    !Array.isArray(value.packages) ||
    !value.packages.every(
      (one) =>
        isObject(one) &&
        typeof one.name === "string" &&
        typeof one.version === "string" &&
        typeof one.url === "string" &&
        typeof one.sha256 === "string" &&
        SHA256.test(one.sha256),
    )
  ) {
    throw new Error(
      "A generator lock is not valid: each package needs a name, a version, a URL and a SHA-256.",
    );
  }
  return value as unknown as GeneratorLock;
}

function sha256(data: Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}
