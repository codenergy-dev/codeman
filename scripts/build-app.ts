import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  type Build,
  DEVELOPMENT,
  identifierOf,
  PROCESSORS,
  PROGRAMS,
  type Program,
  releaseBuild,
} from "../src/app-build/builds.ts";
import { buildCore } from "../src/app-build/core.ts";
import { nodeFor } from "../src/app-build/nodejs.ts";
import {
  checkSigned,
  entitlementsOf,
  isHardened,
  plistOf,
  sign,
} from "../src/app-build/signing.ts";

// Builds the Mac app: Flutter's part, the entry of the CLI, Node.js and the core, signed from the
// inside out. See docs/operator/mac-app-build.md.
//
//   node scripts/build-app.ts [--flutter <directory>]
//   node scripts/build-app.ts --identity <name> --team <ID> --profile <file>

const FLUTTER_VERSION = "3.50.4";
const MACOS = "14.0";

const app = fileURLToPath(new URL("../app/", import.meta.url));
const { values } = parseArgs({
  options: {
    flutter: { type: "string" },
    identity: { type: "string" },
    team: { type: "string" },
    profile: { type: "string" },
  },
});
const build = chosenBuild();
const flutter = pinnedFlutter();
const work = mkdtempSync(join(mkdirAt(app, "build"), "work-"));
try {
  await main();
} catch (error) {
  process.stderr.write(`${(error as Error).message}\n`);
  process.exitCode = 1;
} finally {
  rmSync(work, { recursive: true, force: true });
}

async function main(): Promise<void> {
  const flags = ["--suppress-analytics", "--no-version-check"];
  run(flutter, [...flags, "build", "macos", "--release"], app);

  const bundle = join(mkdirAt(app, "build", build.kind), `${build.name}.app`);
  rmSync(bundle, { recursive: true, force: true });
  const built = join(app, "build", "macos", "Build", "Products", "Release", "Codeman.app");
  cpSync(built, bundle, { recursive: true, verbatimSymlinks: true });
  const contents = join(bundle, "Contents");
  const paths: Readonly<Record<Program, string>> = {
    app: join(contents, "MacOS", "Codeman"),
    node: join(contents, "MacOS", "node"),
    cli: join(contents, "MacOS", "codeman-cli"),
  };
  describe(join(contents, "Info.plist"));
  await buildCore(join(contents, "Resources", "core"), build);

  // Each processor's part is signed alone, since Node.js needs another entitlement on each.
  const [nodes, entries]: [string[], string[]] = [[], []];
  for (const processor of PROCESSORS) {
    const { program, license } = await nodeFor(processor, mkdirAt(app, "build", "node"));
    const node = join(work, `node-${processor}`);
    copyFileSync(program, node);
    signProgram(node, "node", processor);
    nodes.push(node);
    copyFileSync(license, join(contents, "Resources", "Node.js license.txt"));
    const entry = compiledEntry(processor);
    signProgram(entry, "cli", processor);
    entries.push(entry);
  }
  run("/usr/bin/lipo", ["-create", ...nodes, "-output", paths.node]);
  run("/usr/bin/lipo", ["-create", ...entries, "-output", paths.cli]);
  for (const path of [paths.node, paths.cli]) chmodSync(path, 0o755);

  for (const name of readdirSync(join(contents, "Frameworks"))) {
    sign(join(contents, "Frameworks", name), build, { hardened: isHardened(build, "app") });
  }
  if (build.profile) copyFileSync(build.profile, join(contents, "embedded.provisionprofile"));
  signProgram(bundle, "app", "x64");

  run("/usr/bin/codesign", ["--verify", "--deep", "--strict", bundle]);
  for (const program of PROGRAMS) {
    for (const processor of PROCESSORS) checkSigned(paths[program], build, program, processor);
  }
  process.stdout.write(`${bundle}\n`);
}

/** All the options of a release or none, so that nothing in between is taken for either. */
function chosenBuild(): Build {
  const { identity, team, profile } = values;
  if (identity === undefined && team === undefined && profile === undefined) return DEVELOPMENT;
  if (identity === undefined || team === undefined || profile === undefined) {
    throw new Error(
      "A release takes --identity, --team and --profile. Without them all, this makes a development build.",
    );
  }
  if (!existsSync(profile)) throw new Error("--profile names no file.");
  return releaseBuild(identity, team, resolve(profile));
}

function pinnedFlutter(): string {
  const root = resolve(values.flutter ?? join(homedir(), `.flutter-${FLUTTER_VERSION}`));
  let version: unknown;
  try {
    const file = join(root, "bin", "cache", "flutter.version.json");
    version = JSON.parse(readFileSync(file, "utf8")).frameworkVersion;
  } catch {
    // As below.
  }
  if (version !== FLUTTER_VERSION) {
    throw new Error(
      `Flutter ${FLUTTER_VERSION} is not in ${root}. Name its directory with --flutter.`,
    );
  }
  return join(root, "bin", "flutter");
}

/** Gives the app its own identifier and names, which the signature then seals. */
function describe(info: string): void {
  const set: Record<string, string> = {
    CFBundleIdentifier: build.id,
    CFBundleName: build.name,
    CFBundleDisplayName: build.name,
    ...(build.group === null ? {} : { CodemanGroup: build.group }),
  };
  for (const [key, value] of Object.entries(set)) {
    run("/usr/bin/plutil", ["-replace", key, "-string", value, info]);
  }
}

/** The entry of the CLI, with an identifier of its own in an `Info.plist` inside the file. */
function compiledEntry(processor: "x64" | "arm64"): string {
  const info = join(work, "cli-info.plist");
  writeFileSync(
    info,
    plistOf({
      CFBundleIdentifier: identifierOf(build, "cli"),
      CFBundleName: "codeman-cli",
      ...(build.group === null ? {} : { CodemanGroup: build.group }),
    }),
  );
  const output = join(work, `cli-${processor}`);
  run("/usr/bin/xcrun", [
    ...["--sdk", "macosx", "swiftc", "-O"],
    ...["-target", `${processor === "x64" ? "x86_64" : "arm64"}-apple-macos${MACOS}`],
    ...["-Xlinker", "-sectcreate", "-Xlinker", "__TEXT", "-Xlinker", "__info_plist"],
    ...["-Xlinker", info, "-o", output],
    join(app, "macos", "Cli", "main.swift"),
    join(app, "macos", "Shared", "Places.swift"),
  ]);
  return output;
}

function signProgram(path: string, program: Program, processor: "x64" | "arm64"): void {
  const entitlements = join(work, `${program}-${processor}.entitlements`);
  writeFileSync(entitlements, plistOf(entitlementsOf(build, program, processor)));
  const identifier = identifierOf(build, program);
  sign(path, build, { identifier, entitlements, hardened: isHardened(build, program) });
}

function run(program: string, args: readonly string[], cwd?: string): void {
  execFileSync(program, args, { stdio: ["ignore", "inherit", "inherit"], ...(cwd ? { cwd } : {}) });
}

function mkdirAt(...parts: string[]): string {
  const path = join(...parts);
  mkdirSync(path, { recursive: true });
  return path;
}
