import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { GENERATORS_MANIFEST, GENERATORS_VARIABLE } from "../inference/generator-manifest.ts";
import {
  bareEnvironment,
  type CheckEnd,
  type CheckRun,
  checkGeneratorsGpu,
  DiskFull,
  download,
  familyCommand,
  familyEnvironment,
  familyGpuCap,
  GeneratorsPreparation,
  GPU_CHECK_CODE,
  generatorsCudaRefusal,
  generatorsPeakBytes,
  generatorsVariable,
  generatorVariant,
  gpuMemoryUsed,
  hostMemoryAskGb,
  LIBCUDA_PROBE_CODE,
  libcudaReading,
  PreparationError,
  type PreparationFailure,
  type PreparedGenerators,
  probeLibcuda,
  readGeneratorsCatalog,
  recheckGeneratorsGpu,
  servicesSwap,
  spawnCheck,
  startBeside,
  TamperedFile,
  vllmSleeps,
} from "./generators.ts";
import { HostCudaTooOld } from "./host.ts";
import { generatorServerFiles, readServerSources, serverSourcePaths } from "./server-code.ts";

const sha = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

const servers: Server[] = [];
after(() => {
  for (const server of servers) server.close();
});

/** Codeman's files and the indexes' as a file server would serve them, by path. */
async function fileServer(files: Map<string, string>, failOnce = new Set<string>()) {
  const requests: string[] = [];
  const server = createServer((request, response) => {
    const path = request.url ?? "/";
    requests.push(path);
    if (failOnce.delete(path)) {
      response.writeHead(503);
      return response.end();
    }
    const body = files.get(path);
    if (body === undefined) {
      response.writeHead(404);
      return response.end();
    }
    response.writeHead(200, { "Content-Length": Buffer.byteLength(body) });
    response.end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests };
}

/** A manifest and its locks for a painter in the diffusers family, and a mesher with a helper. */
async function world(options: { tamper?: string; failOnce?: string } = {}) {
  const files = new Map<string, string>();
  const served = await fileServer(files, new Set(options.failOnce ? [options.failOnce] : []));
  const url = (path: string) => `${served.origin}${path}`;
  const content = (path: string, text: string) => {
    files.set(path, text);
    return { url: url(path), sha256: sha(text), size: text.length };
  };
  const lock = (family: string, variant: string, wheels: string[]) => ({
    version: 1,
    family,
    variant,
    requirements: [],
    resolvedWith: "test",
    packages: wheels.map((name) => {
      const file = content(`/wheels/${name}-${variant}-py3-none-any.whl`, `${name} ${variant}`);
      return { name, version: "1.0", url: file.url, sha256: file.sha256 };
    }),
  });
  const locks: Record<string, { path: string; sha256: string }> = {};
  for (const [family, wheels] of [
    ["diffusers", ["torch", "diffusers"]],
    ["triposr", ["torch", "trimesh"]],
  ] as const) {
    for (const variant of ["cpu", "cu130"]) {
      const path = `generators/locks/${family}-${variant}.json`;
      const text = `${JSON.stringify(lock(family, variant, [...wheels]))}\n`;
      files.set(`/commit/${path}`, text);
      locks[`${family}-${variant}`] = { path, sha256: sha(text) };
    }
  }
  const python = content("/python.tar.gz", "python");
  const manifest = {
    version: 1,
    python: { version: "3.12.16", release: "1", publishedAt: "2026-12-01T00:00:00Z", ...python },
    families: {
      diffusers: { locks: { cpu: locks["diffusers-cpu"], cu130: locks["diffusers-cu130"] } },
      triposr: {
        locks: { cpu: locks["triposr-cpu"], cu130: locks["triposr-cu130"] },
        sources: [{ path: "tsr/system.py", ...content("/tsr/system.py", "# tsr") }],
      },
    },
    models: {
      "org/painter": {
        kind: "image",
        family: "diffusers",
        revision: "a",
        files: [
          { path: "model_index.json", ...content("/painter/model_index.json", "{}") },
          { path: "unet/weights.safetensors", ...content("/painter/unet.safetensors", "weights") },
        ],
      },
      "org/mesher": {
        kind: "3d",
        family: "triposr",
        revision: "b",
        files: [{ path: "model.ckpt", ...content("/mesher/model.ckpt", "mesh weights") }],
      },
      "org/helper": {
        family: "triposr",
        revision: "c",
        files: [{ path: "birefnet.py", ...content("/helper/birefnet.py", "# helper") }],
      },
    },
  };
  const manifestText = `${JSON.stringify(manifest)}\n`;
  files.set(`/commit/${GENERATORS_MANIFEST}`, manifestText);
  if (options.tamper) files.set(options.tamper, "not the bytes the manifest names");
  return {
    served,
    variable: {
      manifest: { url: url(`/commit/${GENERATORS_MANIFEST}`), sha256: sha(manifestText) },
      models: ["org/helper", "org/mesher", "org/painter"],
    },
  };
}

/** Records each command; pip's requirements are read when pip runs, before they are removed. */
function runner() {
  const commands: { command: string; args: string[]; env: Record<string, string> }[] = [];
  const requirements: string[] = [];
  return {
    commands,
    requirements,
    run: async (command: string, args: string[], env: Record<string, string>) => {
      commands.push({ command, args, env });
      const file = args[args.indexOf("-r") + 1];
      if (args.includes("pip") && file) requirements.push(readFileSync(file, "utf8"));
    },
  };
}

const FREE = async () => 100e9;

/** What a preparation's tests pass: the catalog's options, and the preparation's. */
type Prepare = Omit<ConstructorParameters<typeof GeneratorsPreparation>[1], "failed"> &
  Pick<Parameters<typeof readGeneratorsCatalog>[0], "variable" | "variant">;

/** The manifest read at the gateway's start; then a preparation, each failure it tells kept. */
async function preparation(options: Prepare) {
  const catalog = await readGeneratorsCatalog(options);
  const failures: PreparationFailure[] = [];
  const preparing = new GeneratorsPreparation(catalog, {
    ...options,
    failed: (failure) => failures.push(failure),
  });
  return { preparing, failures };
}

/** As a run whose tools may use every kind the pod serves. */
async function prepareAll(options: Prepare) {
  const { preparing, failures } = await preparation(options);
  await preparing.request(["image", "video", "speech", "music", "3d"]);
  return { prepared: preparing.prepared, failures, preparing };
}

test("the third stage downloads, checks and installs everything for its variant", async () => {
  const { served, variable } = await world({ failOnce: "/painter/unet.safetensors" });
  const home = join(mkdtempSync(join(tmpdir(), "codeman-gen-")), "generators");
  const commands = runner();
  const steps: string[] = [];
  const { prepared, failures, preparing } = await prepareAll({
    variable,
    home,
    variant: "cu130",
    log: () => {},
    step: (step) => {
      if (step) steps.push(step);
    },
    run: commands.run,
    free: FREE,
    retryMs: 1,
  });
  assert.deepEqual(failures, []);
  // Each generator's bytes count its files and its family's helpers', from the manifest.
  assert.deepEqual(prepared.served, [
    { model: "org/mesher", kind: "3d", family: "triposr", bytes: 12 + 8 },
    { model: "org/painter", kind: "image", family: "diffusers", bytes: 2 + 7 },
  ]);
  assert.equal(prepared.variant, "cu130");
  // Only the variant's wheels, and the weights where the server reads them.
  assert.ok(served.requests.every((path) => !path.includes("-cpu")));
  assert.equal(
    readFileSync(join(home, "models/org/painter/unet/weights.safetensors"), "utf8"),
    "weights",
  );
  assert.equal(readFileSync(join(home, "models/org/helper/birefnet.py"), "utf8"), "# helper");
  assert.equal(readFileSync(join(home, "code/triposr/tsr/system.py"), "utf8"), "# tsr");
  // A download that failed on the way was tried again.
  assert.equal(served.requests.filter((path) => path === "/painter/unet.safetensors").length, 2);
  // Python unpacked, then each family in its own environment, offline, by hash, without deps.
  assert.deepEqual(
    commands.commands.map(({ command, args }) => [command.split("/").pop(), ...args.slice(0, 3)]),
    [
      ["tar", "-xzf", join(home, "downloads/python.tar.gz"), "-C"],
      ["python3", "-I", "-m", "venv"],
      ["python", "-I", "-m", "pip"],
      ["python3", "-I", "-m", "venv"],
      ["python", "-I", "-m", "pip"],
    ],
  );
  const pip = commands.commands[2]?.args ?? [];
  for (const flag of ["--no-index", "--no-deps", "--require-hashes", "--only-binary=:all:"]) {
    assert.ok(pip.includes(flag), flag);
  }
  assert.match(
    commands.requirements[0] ?? "",
    /torch-cu130-py3-none-any\.whl --hash=sha256:[0-9a-f]{64}\n/,
  );
  assert.equal(commands.requirements[0]?.split("\n").filter(Boolean).length, 2);
  // Nothing of the pod's environment but what finding programs needs; the variables kept from the
  // test's own environment, such as LANG on CI's runners, depend on where it runs.
  const env = commands.commands[0]?.env ?? {};
  assert.deepEqual(Object.keys(env).sort(), Object.keys(bareEnvironment(env.HOME ?? "")).sort());
  for (const name of ["HOME", "PATH", "PYTHONDONTWRITEBYTECODE"]) assert.ok(name in env, name);
  // The wheels go once installed; the server's code comes from the gateway itself.
  assert.deepEqual(readdirSync(join(home, "downloads")), []);
  assert.equal(readFileSync(prepared.server, "utf8"), generatorServerFiles()["main.py"]);
  assert.deepEqual(prepared.python, {
    diffusers: join(home, "venv/diffusers/bin/python"),
    triposr: join(home, "venv/triposr/bin/python"),
  });
  assert.equal(steps.at(-1), "checking the triposr family's GPU");
  assert.deepEqual(preparing.status(), {
    python: "prepared",
    families: { diffusers: "prepared", triposr: "prepared" },
    models: { "org/helper": "prepared", "org/mesher": "prepared", "org/painter": "prepared" },
  });
});

test("a file whose SHA-256 differs is refused, and never kept", async () => {
  for (const tampered of [
    "/painter/unet.safetensors",
    "/python.tar.gz",
    "/wheels/torch-cpu-py3-none-any.whl",
    `/commit/generators/locks/triposr-cpu.json`,
    `/commit/${GENERATORS_MANIFEST}`,
  ]) {
    const { served, variable } = await world({ tamper: tampered });
    const home = join(mkdtempSync(join(tmpdir(), "codeman-gen-")), "generators");
    const commands = runner();
    const options = { variable, home, variant: "cpu" as const, log: () => {}, run: commands.run };
    const refused = (error: unknown) =>
      error instanceof TamperedFile && error.message.includes(tampered);
    if (tampered.endsWith(GENERATORS_MANIFEST)) {
      // The manifest, at the gateway's start.
      await assert.rejects(prepareAll({ ...options, free: FREE }), refused, tampered);
    } else {
      // Any other file fails every generator, as the pod's failure.
      const { failures, preparing } = await prepareAll({ ...options, free: FREE });
      assert.equal(failures.length, 1, tampered);
      assert.ok(refused(failures[0]?.error), tampered);
      assert.equal(failures[0]?.family ?? failures[0]?.model, undefined, tampered);
      assert.equal(preparing.isReady("org/painter"), false);
      await assert.rejects(preparing.ready("org/painter"), PreparationError);
    }
    // Tried once, and nothing ran but Python, checked and installed before the other files.
    assert.equal(served.requests.filter((path) => path === tampered).length, 1, tampered);
    assert.deepEqual(
      commands.commands.map(({ command }) => command),
      tampered.startsWith("/painter/") || tampered.startsWith("/wheels/") ? ["tar"] : [],
      tampered,
    );
    const kept = existsSync(join(home, "downloads"))
      ? readdirSync(join(home, "downloads"), { recursive: true }).map(String)
      : [];
    assert.ok(!kept.some((name) => name.endsWith(".part")), tampered);
    if (tampered === "/painter/unet.safetensors") {
      assert.ok(!existsSync(join(home, "models/org/painter/unet/weights.safetensors")));
    }
  }
});

test("a disk without room for the models fails before any download", async () => {
  const { served, variable } = await world();
  let free = 0;
  const home = join(mkdtempSync(join(tmpdir(), "codeman-gen-")), "generators");
  const { failures, preparing } = await prepareAll({
    variable,
    home,
    variant: "cpu",
    log: () => {},
    run: runner().run,
    // Room for the manifest and the two locks, each checked as it downloads; then too little.
    free: async () => [100e9, 100e9, 100e9][free++] ?? 1e9,
  });
  // The preparation's own families and models fail, not the pod: a later run may need less.
  assert.deepEqual(
    failures.map((one) => one.family ?? one.model),
    ["diffusers", "triposr", "org/helper", "org/mesher", "org/painter"],
  );
  for (const failure of failures) {
    assert.ok(failure.error instanceof DiskFull);
    assert.match(failure.reason, /give the pod more disk/);
  }
  assert.ok(!served.requests.includes("/python.tar.gz"));
  assert.equal((preparing.status() as { python: string }).python, "not requested");
});

test("a run's kinds download their families and models alone; a second run of them, nothing", async () => {
  const { served, variable } = await world();
  const home = join(mkdtempSync(join(tmpdir(), "codeman-gen-")), "generators");
  const commands = runner();
  const { preparing, failures } = await preparation({
    variable,
    home,
    variant: "cpu",
    log: () => {},
    run: commands.run,
    free: FREE,
  });
  // The manifest alone at the start: nothing else before a run asks.
  assert.deepEqual(served.requests, [`/commit/${GENERATORS_MANIFEST}`]);
  assert.deepEqual(preparing.status(), {
    python: "not requested",
    families: { diffusers: "not requested", triposr: "not requested" },
    models: {
      "org/helper": "not requested",
      "org/mesher": "not requested",
      "org/painter": "not requested",
    },
  });
  // A run without tools, or with kinds the pod does not serve, downloads nothing.
  await preparing.request([]);
  await preparing.request(["video", "speech"]);
  assert.equal(served.requests.length, 1);
  // A run of 3D: triposr's lock, wheels and code, the mesher and its helper; no diffusers.
  const first = preparing.request(["3d"]);
  const second = preparing.request(["3d"]);
  await Promise.all([first, second]);
  assert.deepEqual(failures, []);
  const asked = served.requests.slice(1).sort();
  assert.deepEqual(asked, [
    "/commit/generators/locks/triposr-cpu.json",
    "/helper/birefnet.py",
    "/mesher/model.ckpt",
    "/python.tar.gz",
    "/tsr/system.py",
    "/wheels/torch-cpu-py3-none-any.whl",
    "/wheels/trimesh-cpu-py3-none-any.whl",
  ]);
  assert.ok(preparing.isReady("org/mesher"));
  assert.ok(!preparing.isReady("org/painter"));
  assert.deepEqual(Object.keys(preparing.prepared.python), ["triposr"]);
  assert.deepEqual(preparing.status(), {
    python: "prepared",
    families: { diffusers: "not requested", triposr: "prepared" },
    models: { "org/helper": "prepared", "org/mesher": "prepared", "org/painter": "not requested" },
  });
  // Another run of the same kinds downloads and installs nothing more.
  const before = { requests: served.requests.length, commands: commands.commands.length };
  await preparing.request(["3d"]);
  await preparing.ready("org/mesher");
  assert.deepEqual(
    { requests: served.requests.length, commands: commands.commands.length },
    before,
  );
  // Then a run of images: diffusers and the painter, and Python is not downloaded again.
  await preparing.request(["image", "3d"]);
  assert.equal(served.requests.filter((path) => path === "/python.tar.gz").length, 1);
  assert.ok(served.requests.includes("/painter/unet.safetensors"));
  assert.ok(preparing.isReady("org/painter"));
  assert.deepEqual(
    commands.commands.map(({ command }) => command.split("/").pop()),
    ["tar", "python3", "python", "python3", "python"],
  );
});

test("a job's generator no run asked for prepares at its first job, and a waiting one resolves", async () => {
  const { served, variable } = await world();
  const home = join(mkdtempSync(join(tmpdir(), "codeman-gen-")), "generators");
  const { preparing } = await preparation({
    variable,
    home,
    variant: "cpu",
    log: () => {},
    run: runner().run,
    free: FREE,
  });
  assert.equal(preparing.isReady("org/painter"), false);
  const ready = preparing.ready("org/painter");
  assert.equal(
    (preparing.status() as { families: Record<string, string> }).families.diffusers,
    "preparing",
  );
  await ready;
  assert.ok(preparing.isReady("org/painter"));
  assert.ok(served.requests.includes("/painter/unet.safetensors"));
  assert.ok(!served.requests.includes("/mesher/model.ckpt"));
  await assert.rejects(preparing.ready("org/nobody"), /not served here/);
});

test("a download or an install that fails, fails its family or its model alone", async () => {
  // triposr's trimesh wheel is gone: triposr fails, diffusers and the models do not.
  const gone = await world();
  const commands = runner();
  const first = await preparation({
    variable: gone.variable,
    home: join(mkdtempSync(join(tmpdir(), "codeman-gen-")), "generators"),
    variant: "cpu",
    log: () => {},
    run: commands.run,
    free: FREE,
    retryMs: 1,
    fetch: async (input, init) =>
      String(input).endsWith("/wheels/trimesh-cpu-py3-none-any.whl")
        ? new Response("gone", { status: 404 })
        : fetch(input, init),
  });
  await first.preparing.request(["image", "3d"]);
  assert.equal(first.failures.length, 1);
  assert.equal(first.failures[0]?.family, "triposr");
  assert.match(first.failures[0]?.reason ?? "", /trimesh-cpu-py3-none-any\.whl.*404/);
  assert.ok(first.preparing.isReady("org/painter"));
  assert.ok(!first.preparing.isReady("org/mesher"));
  await assert.rejects(first.preparing.ready("org/mesher"), /trimesh/);
  assert.deepEqual(first.preparing.status(), {
    python: "prepared",
    families: { diffusers: "prepared", triposr: "failed" },
    models: { "org/helper": "prepared", "org/mesher": "prepared", "org/painter": "prepared" },
  });
  // triposr's wheels installed nowhere: its pip never ran.
  assert.equal(commands.commands.filter(({ args }) => args.includes("pip")).length, 1);

  // An install that fails, and a GPU check that fails, fail their family alone.
  const install = await world();
  const failing = runner();
  const second = await preparation({
    variable: install.variable,
    home: join(mkdtempSync(join(tmpdir(), "codeman-gen-")), "generators"),
    variant: "cu130",
    log: () => {},
    run: async (command, args, env) => {
      await failing.run(command, args, env);
      if (args.includes("pip") && command.includes("/venv/triposr/")) {
        throw new Error("pip exited with code 1: no space left");
      }
    },
    free: FREE,
    checkFamily: async (family, prepared) => {
      assert.ok(prepared.python[family]);
      return family === "diffusers" ? "its GPU check exited with SIGSEGV" : undefined;
    },
  });
  await second.preparing.request(["image", "3d"]);
  assert.deepEqual(
    second.failures.map(({ family, reason }) => [family, reason]),
    [
      ["diffusers", "its GPU check exited with SIGSEGV"],
      ["triposr", "its install: pip exited with code 1: no space left"],
    ],
  );
  assert.deepEqual(second.preparing.prepared.python, {});

  // A model whose file fails fails alone: its family serves its other generators.
  const model = await world();
  const third = await preparation({
    variable: model.variable,
    home: join(mkdtempSync(join(tmpdir(), "codeman-gen-")), "generators"),
    variant: "cpu",
    log: () => {},
    run: runner().run,
    free: FREE,
    retryMs: 1,
    fetch: async (input, init) =>
      String(input).endsWith("/mesher/model.ckpt")
        ? new Response("gone", { status: 404 })
        : fetch(input, init),
  });
  await third.preparing.request(["image", "3d"]);
  assert.deepEqual(
    third.failures.map(({ family, model: name }) => family ?? name),
    ["org/mesher"],
  );
  assert.deepEqual((third.preparing.status() as { families: Record<string, string> }).families, {
    diffusers: "prepared",
    triposr: "prepared",
  });
});

/**
 * A file server that `answer` decides for each request, by its number from 1 and its `Range`,
 * behind a redirect from another origin, as Hugging Face's `resolve` URLs redirect to its CDN.
 */
async function rangeServer(
  answer: (index: number, start: number, response: ServerResponse) => void,
): Promise<{ url: string; ranges: (string | undefined)[] }> {
  const ranges: (string | undefined)[] = [];
  const files = createServer((request, response) => {
    ranges.push(request.headers.range);
    const start = Number(/^bytes=(\d+)-$/.exec(request.headers.range ?? "")?.[1] ?? 0);
    answer(ranges.length, start, response);
  });
  await new Promise<void>((resolve) => files.listen(0, "127.0.0.1", resolve));
  const port = (files.address() as AddressInfo).port;
  const redirect = createServer((request, response) => {
    response.writeHead(302, { Location: `http://localhost:${port}${request.url}` });
    response.end();
  });
  await new Promise<void>((resolve) => redirect.listen(0, "127.0.0.1", resolve));
  servers.push(files, redirect);
  return { url: `http://127.0.0.1:${(redirect.address() as AddressInfo).port}/file`, ranges };
}

/**
 * Sends `body` from `start`: a `206` with its `Content-Range` when `start` is past 0, unless
 * `whole`. With `cut`, the connection breaks after that many bytes.
 */
function send(
  response: ServerResponse,
  body: Buffer,
  options: { start?: number; whole?: boolean; contentRange?: string; cut?: number } = {},
): void {
  const start = options.whole ? 0 : (options.start ?? 0);
  const rest = body.subarray(start);
  const headers: Record<string, string | number> = { "Content-Length": rest.length };
  if (start > 0 || options.contentRange) {
    headers["Content-Range"] =
      options.contentRange ?? `bytes ${start}-${body.length - 1}/${body.length}`;
  }
  response.writeHead(headers["Content-Range"] ? 206 : 200, headers);
  if (options.cut === undefined) return void response.end(rest);
  response.write(rest.subarray(0, options.cut), () =>
    setTimeout(() => response.socket?.destroy(), 30),
  );
}

/** `size` bytes that differ from one place to the next. */
const bytes = (size: number) => Buffer.from(Array.from({ length: size }, (_, i) => (i * 7) % 251));

/** Downloads `url` into a new directory; returns the file, the directory's files and the log. */
async function downloaded(url: string, sha256: string, free = FREE) {
  const directory = mkdtempSync(join(tmpdir(), "codeman-download-"));
  const file = join(directory, "model.safetensors");
  const log: string[] = [];
  const result = await download(fetch, url, sha256, file, {
    free,
    retryMs: 1,
    log: (line) => log.push(line),
  }).then(
    () => undefined,
    (error: unknown) => error,
  );
  return {
    error: result,
    content: existsSync(file) ? readFileSync(file) : undefined,
    files: readdirSync(directory),
    log,
  };
}

test("a download that breaks goes on from its last byte, through the redirect", async () => {
  const body = bytes(3_000_000);
  const server = await rangeServer((index, start, response) =>
    send(response, body, { start, ...(index === 1 ? { cut: 1_200_000 } : {}) }),
  );
  const result = await downloaded(server.url, sha(body));
  assert.equal(result.error, undefined);
  assert.deepEqual(result.content, body);
  assert.deepEqual(result.files, ["model.safetensors"]);
  // Range survived the redirect to the other origin.
  assert.deepEqual(server.ranges, [undefined, "bytes=1200000-"]);
  assert.deepEqual(result.log, [
    `Generators: downloading ${server.url} failed at 1.2 of 3.0 MB (terminated); trying again from there.`,
  ]);
});

test("a server that ignores Range sends the whole file again, and it is kept", async () => {
  const body = bytes(100_000);
  const server = await rangeServer((index, start, response) =>
    send(response, body, index === 1 ? { cut: 40_000 } : { start, whole: true }),
  );
  const result = await downloaded(server.url, sha(body));
  assert.equal(result.error, undefined);
  assert.deepEqual(result.content, body);
  assert.deepEqual(server.ranges, [undefined, "bytes=40000-"]);
});

test("another range, a malformed one or a 416 starts the file again", async () => {
  const body = bytes(100_000);
  for (const second of [
    { contentRange: "bytes 0-99999/100000" },
    { contentRange: "bytes 39000-99999/100000" },
    { contentRange: "bytes 40000-99999" },
    { contentRange: "items 40000-99999/100000" },
    { status: 416 },
  ]) {
    const server = await rangeServer((index, start, response) => {
      if (index === 1) return send(response, body, { cut: 40_000 });
      if (index === 2 && second.status) {
        response.writeHead(second.status, { "Content-Range": `bytes */${body.length}` });
        return void response.end();
      }
      if (index === 2) return send(response, body, { start: 0, contentRange: second.contentRange });
      send(response, body, { start });
    });
    const result = await downloaded(server.url, sha(body));
    assert.equal(result.error, undefined, JSON.stringify(second));
    assert.deepEqual(result.content, body, JSON.stringify(second));
    assert.deepEqual(result.files, ["model.safetensors"], JSON.stringify(second));
    // The third try asks the whole file.
    assert.deepEqual(server.ranges, [undefined, "bytes=40000-", undefined], JSON.stringify(second));
    assert.match(
      result.log[1] ?? "",
      /failed \(it answered (206|416) .* to bytes=40000-\); trying again\.$/,
    );
  }
});

test("a download fails after 3 tries in a row that add no byte, and keeps nothing", async () => {
  const body = bytes(100_000);
  const server = await rangeServer((index, _, response) => {
    if (index === 1) return send(response, body, { cut: 40_000 });
    response.writeHead(503);
    response.end();
  });
  const result = await downloaded(server.url, sha(body));
  assert.equal(
    (result.error as Error).message,
    `Could not download ${server.url}: it answered 503.`,
  );
  assert.deepEqual(server.ranges, [undefined, "bytes=40000-", "bytes=40000-", "bytes=40000-"]);
  assert.deepEqual(result.files, []);
});

test("a download that adds bytes on each try goes on past 3 tries", async () => {
  const body = bytes(100_000);
  const server = await rangeServer((index, start, response) =>
    send(response, body, { start, ...(index < 10 ? { cut: 10_000 } : {}) }),
  );
  const result = await downloaded(server.url, sha(body));
  assert.equal(result.error, undefined);
  assert.deepEqual(result.content, body);
  assert.equal(server.ranges.length, 10);
  assert.equal(server.ranges.at(-1), "bytes=90000-");
});

test("a download stops at 20 tries, however far each goes", async () => {
  const body = bytes(100_000);
  const server = await rangeServer((_, start, response) =>
    send(response, body, { start, cut: 1_000 }),
  );
  const result = await downloaded(server.url, sha(body));
  assert.equal((result.error as Error).message, `Could not download ${server.url}: terminated.`);
  assert.equal(server.ranges.length, 20);
  assert.equal(result.log.length, 19);
  assert.deepEqual(result.files, []);
});

test("a resumed file whose SHA-256 differs is refused, and never kept", async () => {
  const body = bytes(100_000);
  const other = Buffer.from(body).fill(0, 60_000);
  const server = await rangeServer((index, start, response) =>
    send(response, index === 1 ? body : other, { start, ...(index === 1 ? { cut: 40_000 } : {}) }),
  );
  const result = await downloaded(server.url, sha(body));
  assert.ok(result.error instanceof TamperedFile);
  assert.equal(server.ranges.length, 2);
  assert.deepEqual(result.files, []);
});

test("the disk must hold what is left of a resumed download, and 2 GB", async () => {
  const body = bytes(100_000);
  const server = await rangeServer((index, start, response) =>
    send(response, body, { start, ...(index === 1 ? { cut: 40_000 } : {}) }),
  );
  // Room for the 60,000 bytes left, not for the whole file.
  let asked = 0;
  const free = async () => (++asked === 1 ? 100e9 : 2 * 2 ** 30 + 60_000);
  const result = await downloaded(server.url, sha(body), free);
  assert.equal(result.error, undefined);
  assert.deepEqual(result.content, body);
  const full = await rangeServer((_, start, response) => send(response, body, { start }));
  const refused = await downloaded(full.url, sha(body), async () => 2 * 2 ** 30 + 60_000);
  assert.ok(refused.error instanceof DiskFull);
  assert.deepEqual(refused.files, []);
});

test("Python installs before the other files, and what reads the driver with it may stop them", async () => {
  const { served, variable } = await world();
  const home = join(mkdtempSync(join(tmpdir(), "codeman-gen-")), "generators");
  const commands = runner();
  const steps: string[] = [];
  let seen: { python: string; requests: string[] } | undefined;
  await prepareAll({
    variable,
    home,
    variant: "cu130",
    log: () => {},
    step: (step) => {
      if (step) steps.push(step);
    },
    run: commands.run,
    free: FREE,
    installedPython: async (python) => {
      seen = { python, requests: [...served.requests] };
    },
  });
  // The manifest, the locks and Python only: no wheel nor model yet.
  assert.equal(seen?.python, join(home, "python/bin/python3"));
  assert.deepEqual(seen?.requests.slice(-1), ["/python.tar.gz"]);
  assert.ok(
    seen?.requests.every((path) => !path.startsWith("/wheels/") && !path.startsWith("/painter/")),
  );
  assert.deepEqual(steps.slice(2, 5), [
    "downloading Python",
    "installing Python",
    "downloading 8 files",
  ]);
  // A refusal there downloads nothing more, and installs no wheel.
  const refused = await world();
  const again = runner();
  const { failures, preparing } = await prepareAll({
    variable: refused.variable,
    home: join(mkdtempSync(join(tmpdir(), "codeman-gen-")), "generators"),
    variant: "cu130",
    log: () => {},
    run: again.run,
    free: FREE,
    installedPython: async () => {
      throw generatorsCudaRefusal("", { version: "12.8", paths: [] });
    },
  });
  // The pod's failure, once, with the host's marker; every generator fails with it.
  assert.equal(failures.length, 1);
  assert.ok(failures[0]?.error instanceof HostCudaTooOld);
  assert.match(failures[0]?.reason ?? "", /CUDA 12\.8, older than the 13\.0/);
  assert.equal(failures[0]?.code, "host-cuda");
  await assert.rejects(
    preparing.ready("org/mesher"),
    (error: unknown) => error instanceof PreparationError && error.code === "host-cuda",
  );
  assert.equal((preparing.status() as { python: string }).python, "failed");
  assert.ok(refused.served.requests.every((path) => !path.startsWith("/wheels/")));
  assert.deepEqual(
    again.commands.map(({ command }) => command),
    ["tar"],
  );
});

test("CODEMAN_GENERATORS names the manifest by URL and SHA-256, and the models", () => {
  const manifest = {
    url: `https://raw.githubusercontent.com/o/r/abc/${GENERATORS_MANIFEST}`,
    sha256: "a".repeat(64),
  };
  const env = (value: unknown) => ({ [GENERATORS_VARIABLE]: JSON.stringify(value) });
  assert.equal(generatorsVariable({}), undefined);
  assert.deepEqual(generatorsVariable(env({ manifest, models: ["org/a", "org/a"] })), {
    manifest,
    models: ["org/a"],
  });
  for (const bad of [
    { manifest: { ...manifest, sha256: "x" }, models: ["org/a"] },
    { manifest: { ...manifest, url: "https://example.com/other.json" }, models: ["org/a"] },
    { manifest, models: [] },
    { manifest, models: ["../a"] },
  ]) {
    assert.throws(() => generatorsVariable(env(bad)), /needs the manifest's URL/);
  }
  assert.throws(() => generatorsVariable({ [GENERATORS_VARIABLE]: "{" }), /not JSON/);
  assert.equal(servicesSwap({}), true);
  assert.equal(servicesSwap({ CODEMAN_GENERATORS_SWAP: "0" }), false);
  assert.equal(generatorsPeakBytes({ CODEMAN_GENERATORS_PEAK_BYTES: "8589934592" }), 2 ** 33);
  for (const bad of [undefined, "", "0", "-1", "1e9", "1.5", "x"]) {
    assert.equal(generatorsPeakBytes({ CODEMAN_GENERATORS_PEAK_BYTES: bad }), undefined, bad);
  }
  assert.equal(hostMemoryAskGb({ CODEMAN_HOST_MEMORY_GB: "37" }), 37);
  for (const bad of [undefined, "", "0", "-1", "37.5", "1e3", "x"]) {
    assert.equal(hostMemoryAskGb({ CODEMAN_HOST_MEMORY_GB: bad }), undefined, bad);
  }
});

test("the primary starts beside the generators, or swaps instead when it cannot, saying why", async () => {
  class Unfit extends Error {}
  const run = async (
    beside: Parameters<typeof startBeside<number, string>>[0]["beside"],
    fail?: (reserve: number | undefined) => Error | undefined,
  ) => {
    const starts: (number | undefined)[] = [];
    const logs: string[] = [];
    const result = await startBeside<number, string>({
      beside,
      start: async (reserve) => {
        starts.push(reserve);
        const error = fail?.(reserve);
        if (error) throw error;
        return reserve === undefined ? "whole" : "beside";
      },
      fitFailure: (error) => error instanceof Unfit,
      log: (line) => logs.push(line),
    });
    return { ...result, starts, logs };
  };
  // Services that swap, or a pod without generators: the primary as before.
  assert.deepEqual(await run(undefined), {
    served: "whole",
    swaps: true,
    starts: [undefined],
    logs: [],
  });
  // Beside them, with what it keeps for them.
  assert.deepEqual(await run({ reserve: 7 }), {
    served: "beside",
    swaps: false,
    starts: [7],
    logs: [],
  });
  // It cannot: the pod swaps, and says why.
  const refused = await run({ refused: "the GPU's memory could not be read" });
  assert.deepEqual([refused.served, refused.swaps, refused.starts], ["whole", true, [undefined]]);
  assert.deepEqual(refused.logs, [
    "Generators: the generators swap with the model instead of running beside it, since the GPU's memory could not be read.",
  ]);
  // Its start beside them fails for its fit: it starts again on the whole GPU, and swaps.
  const unfit = await run({ reserve: 7 }, (reserve) =>
    reserve === undefined ? undefined : new Unfit("its cache is below the floor."),
  );
  assert.deepEqual([unfit.served, unfit.swaps, unfit.starts], ["whole", true, [7, undefined]]);
  assert.deepEqual(unfit.logs, [
    "Generators: the generators swap with the model instead of running beside it, since the model does not fit beside them: its cache is below the floor.",
  ]);
  // Any other failure is the start's own.
  await assert.rejects(
    run({ reserve: 7 }, () => new Error("no vllm command")),
    /no vllm command/,
  );
});

test("vLLM sleeps unless the pod asks for restarts, and nvidia-smi's memory reads in MiB", () => {
  assert.equal(vllmSleeps({}), true);
  assert.equal(vllmSleeps({ CODEMAN_VLLM_SWAP: "sleep" }), true);
  assert.equal(vllmSleeps({ CODEMAN_VLLM_SWAP: "restart" }), false);
  assert.equal(gpuMemoryUsed("20480\n1024\n"), 20480);
  assert.equal(gpuMemoryUsed("[N/A]\n"), undefined);
  assert.equal(gpuMemoryUsed(""), undefined);
});

test("the variant is cu130 on a GPU whose driver has CUDA 13, cpu without nvidia-smi", async () => {
  const smi = (version: string) => async () =>
    `| NVIDIA-SMI 580.82 Driver Version: 580.82 CUDA Version: ${version} |`;
  assert.equal(await generatorVariant(smi("13.0")), "cu130");
  assert.equal(await generatorVariant(smi("13.2")), "cu130");
  // The refusal names both versions and blames the host, with its marker (decision 20).
  await assert.rejects(generatorVariant(smi("12.8")), (error: unknown) => {
    assert.ok(error instanceof HostCudaTooOld);
    assert.equal(error.code, "host-cuda");
    assert.match(
      error.message,
      /^The host's driver supports CUDA 12\.8, older than the 13\.0 that the generators' torch needs: a fault of this host, not of the settings, so another attempt may land on a host with a newer driver\.$/,
    );
    return true;
  });
  assert.equal(await generatorVariant(async () => Promise.reject(new Error("ENOENT"))), "cpu");
});

test("libcuda's version, when read, decides the generators' check of the driver over nvidia-smi's", async () => {
  const smi = (version?: string) => async () =>
    `| NVIDIA-SMI 580.82 Driver Version: 581.57 ${version ? `CUDA Version: ${version}` : ""} |`;
  const reading = (version?: string) => async () => ({
    ...(version ? { version } : {}),
    paths: ["/usr/lib/wsl/lib/libcuda.so.1"],
  });
  // nvidia-smi gives no CUDA version, as on Salad: libcuda's decides.
  assert.equal(await generatorVariant(smi(), reading("13.0")), "cu130");
  await assert.rejects(
    generatorVariant(smi(), reading("12.8")),
    (error: unknown) =>
      error instanceof HostCudaTooOld &&
      error.message.startsWith("The host's driver supports CUDA 12.8, older than the 13.0"),
  );
  // Both: libcuda's, which the CUDA runtime sees.
  assert.equal(await generatorVariant(smi("12.8"), reading("13.0")), "cu130");
  await assert.rejects(generatorVariant(smi("13.0"), reading("12.8")), HostCudaTooOld);
  // Neither, or a probe that read nothing: no check.
  assert.equal(await generatorVariant(smi(), reading()), "cu130");
  assert.equal(await generatorVariant(smi(), async () => undefined), "cu130");
  // No nvidia-smi: the CPU, and libcuda is not read.
  let read = false;
  const none = async () => Promise.reject(new Error("ENOENT"));
  assert.equal(
    await generatorVariant(none, async () => {
      read = true;
      return undefined;
    }),
    "cpu",
  );
  assert.equal(read, false);
});

test("the probe of libcuda runs Python's ctypes alone, isolated, and reads what it printed or how it ended", async () => {
  const calls: {
    command: string;
    args: string[];
    env: Record<string, string>;
    timeoutMs: number;
  }[] = [];
  const end = (more: Partial<CheckEnd>): CheckEnd => ({
    code: 0,
    signal: null,
    timedOut: false,
    stdout: "",
    lines: [],
    ...more,
  });
  const reading = await probeLibcuda("/usr/bin/python3", {
    home: "/g",
    run: async (command, args, env, timeoutMs) => {
      calls.push({ command, args, env, timeoutMs });
      return end({
        stdout:
          "libcuda.path=/usr/lib/wsl/lib/libcuda.so.1\nlibcuda.path=/usr/lib/wsl/drivers/nv/libcuda.so.1.1\nlibcuda.version=13000\nlibcuda.init=ok\n",
      });
    },
  });
  assert.deepEqual(reading, {
    version: "13.0",
    paths: ["/usr/lib/wsl/lib/libcuda.so.1", "/usr/lib/wsl/drivers/nv/libcuda.so.1.1"],
  });
  assert.deepEqual(calls, [
    {
      command: "/usr/bin/python3",
      args: ["-X", "faulthandler", "-I", "-c", LIBCUDA_PROBE_CODE],
      env: bareEnvironment("/g"),
      timeoutMs: 30_000,
    },
  ]);
  assert.match(LIBCUDA_PROBE_CODE, /ctypes\.CDLL\("libcuda\.so\.1"\)/);
  assert.match(LIBCUDA_PROBE_CODE, /cuDriverGetVersion[\s\S]*cuInit\(0\)/);
  assert.doesNotMatch(LIBCUDA_PROBE_CODE, /torch|environ/);
  const wsl = "libcuda.path=/usr/lib/wsl/lib/libcuda.so.1\n";
  assert.deepEqual(
    [
      // A crash in cuInit, after the version.
      end({ code: null, signal: "SIGSEGV", stdout: `${wsl}libcuda.version=13000\n` }),
      end({ stdout: `${wsl}libcuda.version=13000\nlibcuda.init=CUDA_ERROR_NO_DEVICE (100)\n` }),
      end({ stdout: "libcuda.error=libcuda.so.1 could not be loaded: not found\n" }),
      end({ stdout: `${wsl}libcuda.error=cuDriverGetVersion returned 999\nlibcuda.init=ok\n` }),
      end({ code: null, signal: "SIGSEGV", stdout: wsl }),
      end({ code: null, signal: "SIGKILL", timedOut: true }),
      end({ code: null, error: "spawn python3 ENOENT" }),
      end({ stdout: "nothing\n" }),
    ].map((one) => libcudaReading(one, 30_000)),
    [
      {
        version: "13.0",
        paths: ["/usr/lib/wsl/lib/libcuda.so.1"],
        error: "cuInit did not return: the probe exited with SIGSEGV",
      },
      {
        version: "13.0",
        paths: ["/usr/lib/wsl/lib/libcuda.so.1"],
        error: "cuInit returned CUDA_ERROR_NO_DEVICE (100)",
      },
      { paths: [], error: "libcuda.so.1 could not be loaded: not found" },
      {
        paths: ["/usr/lib/wsl/lib/libcuda.so.1"],
        error: "cuDriverGetVersion returned 999",
      },
      { paths: ["/usr/lib/wsl/lib/libcuda.so.1"], error: "the probe exited with SIGSEGV" },
      { paths: [], error: "the probe did not end within 30 s" },
      { paths: [], error: "the probe could not start (spawn python3 ENOENT)" },
      { paths: [], error: "the probe printed no version" },
    ],
  );
});

test("the processes it starts get no variable of the pod's own", () => {
  const env = bareEnvironment("/home", {
    PATH: "/bin",
    RUNPOD_API_KEY: "secret",
    CODEMAN_ADMIN_SHA256: "x",
    NVIDIA_VISIBLE_DEVICES: "all",
    LD_LIBRARY_PATH: "/usr/lib/wsl/lib",
  });
  assert.deepEqual(env, {
    HOME: "/home",
    PYTHONDONTWRITEBYTECODE: "1",
    PATH: "/bin",
    LD_LIBRARY_PATH: "/usr/lib/wsl/lib",
    NVIDIA_VISIBLE_DEVICES: "all",
  });
});

test("the gateway carries the generator server's sources, as the build bundles them", () => {
  const root = fileURLToPath(new URL("../../generators/server/", import.meta.url));
  const paths = serverSourcePaths(root);
  assert.equal(paths[0], "main.py");
  assert.ok(paths.includes("codeman_generators/server.py"));
  assert.ok(!paths.some((path) => path.includes("tests") || path.includes("spot")));
  assert.deepEqual(generatorServerFiles(), readServerSources(root));
  assert.ok(existsSync(join(root, "main.py")));
});

test("a family's server serves its own generators, and fakes only the kinds it is asked to", () => {
  const prepared = {
    variant: "cpu" as const,
    python: { diffusers: "/g/venv/diffusers/bin/python", triposr: "/g/venv/triposr/bin/python" },
    server: "/g/server/main.py",
    models: "/g/models",
    code: "/g/code",
    manifest: "/g/manifest.json",
    served: [
      { model: "a/image", kind: "image" as const, family: "diffusers" },
      { model: "a/music", kind: "music" as const, family: "diffusers" },
      { model: "a/mesh", kind: "3d" as const, family: "triposr" },
    ],
  };
  const places = { home: "/g", sockets: "/s", outputs: "/o" };
  const args = (family: string, fakes?: string[]) =>
    familyCommand(prepared, family, places, fakes).args.join(" ");
  assert.equal(
    args("diffusers"),
    "-X faulthandler -I /g/server/main.py --family diffusers --models /g/models --serve image:a/image --serve music:a/music --listen unix:/s/diffusers.sock --code /g/code --manifest /g/manifest.json --device cpu --outputs /o",
  );
  assert.match(args("diffusers", ["music"]), / --serve music:a\/music --fake music --listen /);
  // A family that serves no music fakes none.
  assert.doesNotMatch(args("triposr", ["music"]), /--fake/);
  assert.throws(() => familyCommand(prepared, "other", places), /has no other generators/);
  // The GPU's cap, on a GPU only.
  const capped = (variant: "cpu" | "cu130") =>
    familyCommand({ ...prepared, variant }, "diffusers", places, [], 2 ** 30).args.join(" ");
  assert.match(capped("cu130"), / --device cuda --gpu-cap-bytes 1073741824 --outputs \/o$/);
  assert.doesNotMatch(capped("cpu"), /--gpu-cap-bytes/);
});

test("a family's GPU cap: only beside a primary, whatever its engine", () => {
  const mib = 2 ** 20;
  const served = [
    { model: "Wan-AI/Wan2.2-TI2V-5B-Diffusers", kind: "video" as const, family: "diffusers" },
    { model: "stabilityai/TripoSR", kind: "3d" as const, family: "triposr" },
  ];
  const keptBytes = 30_673 * mib;
  assert.equal(familyGpuCap(served, "diffusers", { swaps: false, keptBytes }), 25_948 * mib);
  // Swapping, by `open-key`'s choice or the gateway's own.
  assert.equal(familyGpuCap(served, "diffusers", { swaps: true, keptBytes }), undefined);
  // Generators only: the pod keeps nothing free of an engine.
  const alone = { swaps: false, keptBytes: undefined };
  assert.equal(familyGpuCap(served, "diffusers", alone), undefined);
});

/** A pod's generators of three families, on a GPU. */
const ON_GPU: PreparedGenerators = {
  variant: "cu130",
  python: {
    diffusers: "/g/venv/diffusers/bin/python",
    "qwen-tts": "/g/venv/qwen-tts/bin/python",
    triposr: "/g/venv/triposr/bin/python",
  },
  server: "/g/server/main.py",
  models: "/g/models",
  code: "/g/code",
  manifest: "/g/manifest.json",
  served: [
    { model: "a/image", kind: "image", family: "diffusers" },
    { model: "a/voice", kind: "speech", family: "qwen-tts" },
    { model: "a/mesh", kind: "3d", family: "triposr" },
  ],
};

/** A check that ends as `ends` says for each family, by its Python's path. */
function fakeCheck(ends: Record<string, Partial<CheckEnd>>): {
  run: CheckRun;
  calls: { command: string; args: string[]; env: Record<string, string>; timeoutMs: number }[];
  overlapped: () => boolean;
} {
  const calls: {
    command: string;
    args: string[];
    env: Record<string, string>;
    timeoutMs: number;
  }[] = [];
  let running = 0;
  let overlapped = false;
  return {
    calls,
    overlapped: () => overlapped,
    run: async (command, args, env, timeoutMs) => {
      calls.push({ command, args, env, timeoutMs });
      running++;
      if (running > 1) overlapped = true;
      await new Promise((resolve) => setTimeout(resolve, 5));
      running--;
      const family = command.split("/").at(-3) as string;
      return {
        code: 0,
        signal: null,
        timedOut: false,
        stdout: "",
        lines: [],
        ...ends[family],
      };
    },
  };
}

test("the GPU check runs each family's Python, isolated as its server, one after the other", async () => {
  const log: string[] = [];
  const ok = { stdout: "2.14.1+cu130\t13.0\tNVIDIA GeForce RTX 3090 Ti\n" };
  const check = fakeCheck({ diffusers: ok, "qwen-tts": ok, triposr: ok });
  const failures = await checkGeneratorsGpu(ON_GPU, {
    home: "/g",
    driver: "driver 581.57, CUDA 13.0",
    log: (line) => log.push(line),
    run: check.run,
  });
  assert.equal(failures.size, 0);
  assert.deepEqual(
    check.calls.map((one) => one.command),
    ["/g/venv/diffusers/bin/python", "/g/venv/qwen-tts/bin/python", "/g/venv/triposr/bin/python"],
  );
  assert.equal(check.overlapped(), false);
  for (const call of check.calls) {
    assert.deepEqual(call.args, ["-X", "faulthandler", "-I", "-c", GPU_CHECK_CODE]);
    assert.deepEqual(call.env, familyEnvironment("/g", true));
    assert.equal(call.env.PYTORCH_ALLOC_CONF, "expandable_segments:True");
    assert.equal(call.timeoutMs, 120_000);
  }
  assert.match(GPU_CHECK_CODE, /torch\.zeros\(1, device="cuda"\); torch\.cuda\.synchronize\(\)/);
  assert.deepEqual(log, [
    "Generators: the diffusers family's torch 2.14.1+cu130 (CUDA 13.0) runs on the GPU NVIDIA GeForce RTX 3090 Ti.",
    "Generators: the qwen-tts family's torch 2.14.1+cu130 (CUDA 13.0) runs on the GPU NVIDIA GeForce RTX 3090 Ti.",
    "Generators: the triposr family's torch 2.14.1+cu130 (CUDA 13.0) runs on the GPU NVIDIA GeForce RTX 3090 Ti.",
  ]);
  // A pod without a GPU checks nothing.
  const cpu = fakeCheck({});
  const none = await checkGeneratorsGpu(
    { ...ON_GPU, variant: "cpu" },
    { home: "/g", driver: "", log: () => {}, run: cpu.run },
  );
  assert.deepEqual([none.size, cpu.calls.length], [0, 0]);
});

test("a GPU check that fails, crashes or times out names its family's end, the driver and its last lines", async () => {
  const log: string[] = [];
  const check = fakeCheck({
    diffusers: {
      code: null,
      signal: "SIGSEGV",
      lines: [
        "Fatal Python error: Segmentation fault",
        "Current thread 0x00007f0000000030 (most recent call first):",
        '  File "/g/venv/diffusers/lib/python3.12/site-packages/torch/cuda/__init__.py", line 372 in _lazy_init',
        '  File "<string>", line 1 in <module>',
        "Extension modules: torch._C (total: 1)",
      ],
    },
    "qwen-tts": {
      code: 1,
      lines: [
        "Traceback (most recent call last):",
        '  File "<string>", line 1, in <module>',
        "torch.AcceleratorError: CUDA error: no kernel image is available for execution on the device",
      ],
    },
    triposr: { code: null, signal: "SIGKILL", timedOut: true, lines: [] },
  });
  const failures = await checkGeneratorsGpu(ON_GPU, {
    home: "/g",
    driver: "driver 581.57, no CUDA version",
    log: (line) => log.push(line),
    run: check.run,
  });
  assert.deepEqual(Object.fromEntries(failures), {
    diffusers:
      'its GPU check exited with SIGSEGV (nvidia-smi: driver 581.57, no CUDA version): Fatal Python error: Segmentation fault, most recent call first: File "torch/cuda/__init__.py", line 372 in _lazy_init / File "<string>", line 1 in <module>',
    "qwen-tts":
      'its GPU check exited with code 1 (nvidia-smi: driver 581.57, no CUDA version): Traceback (most recent call last): /   File "<string>", line 1, in <module> / torch.AcceleratorError: CUDA error: no kernel image is available for execution on the device',
    triposr: "its GPU check did not end within 120 s (nvidia-smi: driver 581.57, no CUDA version).",
  });
  // Each failed with expandable segments, then without them.
  assert.deepEqual(log, [
    "Generators: the diffusers family's GPU check failed with expandable segments; it runs again without them.",
    "Generators: the diffusers family's GPU check failed.",
    "Generators: the qwen-tts family's GPU check failed with expandable segments; it runs again without them.",
    "Generators: the qwen-tts family's GPU check failed.",
    "Generators: the triposr family's GPU check failed with expandable segments; it runs again without them.",
    "Generators: the triposr family's GPU check failed.",
  ]);
});

test("a failed GPU check logs its context once, after the families' results; a passed one does not", async () => {
  const context = async () => [
    "the engine's processes mapped /usr/lib/wsl/lib/libcuda.so.1.",
    "nvidia-smi printed: Mon Dec 14 12:00:00 2026.",
  ];
  const log: string[] = [];
  const failed = fakeCheck({ diffusers: { code: null, signal: "SIGSEGV" } });
  await checkGeneratorsGpu(ON_GPU, {
    home: "/g",
    driver: "no driver version, no CUDA version; libcuda: CUDA 13.0",
    log: (line) => log.push(line),
    run: failed.run,
    context,
  });
  assert.deepEqual(log.slice(-2), [
    "Generators: the engine's processes mapped /usr/lib/wsl/lib/libcuda.so.1.",
    "Generators: nvidia-smi printed: Mon Dec 14 12:00:00 2026.",
  ]);
  assert.equal(log.filter((line) => line.includes("nvidia-smi printed")).length, 1);
  const passed: string[] = [];
  await checkGeneratorsGpu(ON_GPU, {
    home: "/g",
    driver: "",
    log: (line) => passed.push(line),
    run: fakeCheck({}).run,
    context,
  });
  assert.ok(passed.every((line) => !line.includes("nvidia-smi")));
  // A context that cannot be read says so.
  const broken: string[] = [];
  await checkGeneratorsGpu(ON_GPU, {
    home: "/g",
    driver: "",
    log: (line) => broken.push(line),
    run: failed.run,
    context: async () => Promise.reject(new Error("EACCES")),
  });
  assert.equal(
    broken.at(-1),
    "Generators: could not read what the engine and nvidia-smi say: EACCES",
  );
});

test("after a job's CUDA error, its family's check runs again alone, and nvidia-smi is read afresh", async () => {
  const ask = async (
    end: Partial<CheckEnd>,
    smi: () => Promise<string> = async () => "Driver Version: 581.57  CUDA Version: 13.0",
  ) => {
    const log: string[] = [];
    const check = fakeCheck({ diffusers: end });
    // The mode its first check found: one run, in that mode alone.
    const failure = await recheckGeneratorsGpu(ON_GPU, "diffusers", {
      home: "/g",
      log: (line) => log.push(line),
      run: check.run,
      smi,
      smiMs: 50,
      expandable: new Map([["diffusers", true]]),
    });
    assert.deepEqual(
      check.calls.map((one) => [one.command, one.timeoutMs, one.env.PYTORCH_ALLOC_CONF]),
      [["/g/venv/diffusers/bin/python", 120_000, "expandable_segments:True"]],
    );
    return { failure, log };
  };
  const said =
    "Generators: after a job's CUDA error, nvidia-smi printed: Driver Version: 581.57 CUDA Version: 13.0";
  const passed = await ask({});
  assert.equal(passed.failure, undefined);
  assert.equal(passed.log[0], said);
  const lines = ["torch.AcceleratorError: CUDA error: unspecified launch failure"];
  const failed = await ask({ code: 1, lines });
  assert.equal(
    failed.failure,
    "its GPU check exited with code 1 (nvidia-smi: driver 581.57, CUDA 13.0): torch.AcceleratorError: CUDA error: unspecified launch failure",
  );
  assert.equal(failed.log[0], said);
  // A driver that answers nothing holds neither the check nor the job.
  const silent = await ask(
    { code: null, signal: "SIGKILL", timedOut: true },
    () => new Promise(() => {}),
  );
  assert.equal(silent.failure, "its GPU check did not end within 120 s (nvidia-smi: failed).");
  assert.equal(
    silent.log[0],
    "Generators: after a job's CUDA error, nvidia-smi failed: no answer within 0.05 s",
  );
  // No memory left for the check, as beside another service: not the host's fault.
  const full = await ask({ code: 1, lines: ["torch.OutOfMemoryError: CUDA out of memory."] });
  assert.equal(full.failure, undefined);
  assert.match(full.log.at(-1) ?? "", /found no GPU memory left/);
});

test("the GPU check keeps expandable segments where they work, and runs without them elsewhere", async () => {
  const gpu = "2.14.1+cu130\t13.0\tNVIDIA RTX PRO 6000 Blackwell Server Edition";
  const crash = { code: null, signal: "SIGSEGV" as const, lines: ["Fatal Python error"] };
  const log: string[] = [];
  const calls: { family: string; allocator: string | undefined }[] = [];
  const outcome: Record<string, (allocator: string | undefined) => Partial<CheckEnd>> = {
    // Expandable segments work.
    diffusers: () => ({ stdout: `${gpu}\texpandable\n` }),
    // PyTorch does not support them here, and says so with a fixed segment.
    "qwen-tts": () => ({ stdout: `${gpu}\tfixed\n` }),
    // The check crashes with them, and passes without.
    triposr: (allocator) => (allocator ? crash : { stdout: `${gpu}\tfixed\n` }),
  };
  const run: CheckRun = async (command, _args, env) => {
    const family = command.split("/").at(-3) as string;
    calls.push({ family, allocator: env.PYTORCH_ALLOC_CONF });
    return {
      code: 0,
      signal: null,
      timedOut: false,
      stdout: "",
      lines: [],
      ...outcome[family]?.(env.PYTORCH_ALLOC_CONF),
    };
  };
  const expandable = new Map<string, boolean>();
  const failures = await checkGeneratorsGpu(ON_GPU, {
    home: "/g",
    driver: "",
    log: (line) => log.push(line),
    run,
    expandable,
  });
  assert.equal(failures.size, 0);
  assert.deepEqual(Object.fromEntries(expandable), {
    diffusers: true,
    "qwen-tts": false,
    triposr: false,
  });
  assert.deepEqual(
    calls.map(({ family, allocator }) => `${family} ${allocator ?? "default"}`),
    [
      "diffusers expandable_segments:True",
      "qwen-tts expandable_segments:True",
      "triposr expandable_segments:True",
      "triposr default",
    ],
  );
  assert.deepEqual(log, [
    "Generators: the diffusers family's torch 2.14.1+cu130 (CUDA 13.0) runs on the GPU NVIDIA RTX PRO 6000 Blackwell Server Edition. Its allocator grows one region per stream (expandable segments).",
    "Generators: the qwen-tts family's torch 2.14.1+cu130 (CUDA 13.0) runs on the GPU NVIDIA RTX PRO 6000 Blackwell Server Edition. PyTorch does not support expandable segments here: it runs without them.",
    "Generators: the triposr family's GPU check failed with expandable segments; it runs again without them.",
    "Generators: the triposr family's torch 2.14.1+cu130 (CUDA 13.0) runs on the GPU NVIDIA RTX PRO 6000 Blackwell Server Edition.",
  ]);
  // The servers start in the mode found; never on a pod without a GPU.
  const places = { home: "/g", sockets: "/s", outputs: "/o" };
  const env = (family: string, variant = ON_GPU.variant) =>
    familyCommand({ ...ON_GPU, variant }, family, places, [], undefined, expandable.get(family)).env
      .PYTORCH_ALLOC_CONF;
  assert.deepEqual(
    [env("diffusers"), env("triposr"), env("diffusers", "cpu")],
    ["expandable_segments:True", undefined, undefined],
  );
});

test("a check's process gives its exit, its signal with a faulthandler's dump, or its timeout", async () => {
  const node = (code: string, timeoutMs = 10_000) =>
    spawnCheck(process.execPath, ["-e", code], { PATH: process.env.PATH ?? "" }, timeoutMs);
  const passed = await node('console.log("2.11.0\\t13.2\\tGPU")');
  assert.deepEqual([passed.code, passed.signal, passed.timedOut], [0, null, false]);
  assert.equal(passed.stdout, "2.11.0\t13.2\tGPU\n");
  const failed = await node('console.error("one\\n\\ntwo"); process.exitCode = 1');
  assert.deepEqual([failed.code, failed.signal, failed.lines], [1, null, ["one", "two"]]);
  const crashed = await node(
    'process.stderr.write("Fatal Python error: Segmentation fault\\n\\nCurrent thread 0x1 (most recent call first):\\n  File \\"<string>\\", line 1 in <module>", () => process.kill(process.pid, "SIGSEGV"))',
  );
  assert.deepEqual([crashed.code, crashed.signal], [null, "SIGSEGV"]);
  assert.deepEqual(crashed.lines, [
    "Fatal Python error: Segmentation fault",
    "Current thread 0x1 (most recent call first):",
    '  File "<string>", line 1 in <module>',
  ]);
  const late = await node('console.log("waiting"); setTimeout(() => {}, 60_000)', 3_000);
  assert.deepEqual([late.code, late.timedOut, late.lines], [null, true, ["waiting"]]);
  const missing = await spawnCheck("/nonexistent/python", [], {}, 1_000);
  assert.match(missing.error ?? "", /ENOENT/);
});
