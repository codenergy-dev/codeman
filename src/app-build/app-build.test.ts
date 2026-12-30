import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  DEVELOPMENT,
  identifierOf,
  PROCESSORS,
  PROGRAMS,
  type Program,
  releaseBuild,
} from "./builds.ts";
import { buildCore } from "./core.ts";
import { NODE_SHA256, NODE_VERSION } from "./nodejs.ts";
import { entitlementsOf, isHardened, plistOf } from "./signing.ts";
import { charactersOf, symbolsOf } from "./symbols.ts";

const RELEASE = releaseBuild("A signing identity", "A1B2C3D4E5", "/a/profile");
const repository = fileURLToPath(new URL("../../", import.meta.url));
const read = (path: string) => readFileSync(join(repository, path), "utf8");

function temporary(t: TestContext): string {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "codeman-core-")));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

/** The table of docs/operator/mac-app.md: the entitlements of each program, on each processor. */
function documented(): Record<Program, Record<"x64" | "arm64", string[]>> {
  const of = () => ({ x64: [] as string[], arm64: [] as string[] });
  const table = { app: of(), node: of(), cli: of() };
  const [, text = ""] = read("docs/operator/mac-app.md").split("\n## The entitlements\n");
  for (const [, name = "", ...cells] of text.matchAll(
    /^\| `([^`]+)` \| ([^|]+) \| ([^|]+) \| ([^|]+) \|/gm,
  )) {
    const full = name === "keychain-access-groups" ? name : `com.apple.security.${name}`;
    for (const [index, program] of PROGRAMS.entries()) {
      const cell = (cells[index] ?? "").trim();
      if (cell === "Yes" || cell === "On Intel") table[program].x64.push(full);
      if (cell === "Yes" || cell === "On Apple silicon") table[program].arm64.push(full);
    }
  }
  return table;
}

test("B-14: a release has the hardened runtime and exactly the entitlements of the table", () => {
  const table = documented();
  for (const program of PROGRAMS) {
    assert.ok(isHardened(RELEASE, program));
    for (const processor of PROCESSORS) {
      const names = Object.keys(entitlementsOf(RELEASE, program, processor));
      assert.deepEqual(names.sort(), table[program][processor].sort(), `${program} ${processor}`);
    }
  }
  const { "com.apple.security.application-groups": groups, "keychain-access-groups": keychain } =
    entitlementsOf(RELEASE, "app", "x64");
  assert.deepEqual(groups, ["A1B2C3D4E5.codeman"]);
  assert.deepEqual(keychain, ["A1B2C3D4E5.dev.codenergy.codeman"]);
});

test("a development build differs only where nobody signs it", () => {
  for (const processor of PROCESSORS) {
    const [app, node, cli] = PROGRAMS.map((program) =>
      Object.keys(entitlementsOf(DEVELOPMENT, program, processor)),
    );
    const without = (names: string[], ...gone: string[]) =>
      names.filter((name) => !gone.includes(name));
    const group = "com.apple.security.application-groups";
    const release = (program: Program) => Object.keys(entitlementsOf(RELEASE, program, processor));
    assert.deepEqual(app, without(release("app"), group, "keychain-access-groups"));
    assert.deepEqual(node, release("node"));
    assert.deepEqual(cli, [
      ...without(release("cli"), group),
      "com.apple.security.temporary-exception.sbpl",
    ]);
  }
  assert.deepEqual(
    PROGRAMS.map((program) => isHardened(DEVELOPMENT, program)),
    [false, true, true],
  );
  // The two share no name, so neither reaches the other's containers.
  for (const program of PROGRAMS) {
    assert.notEqual(identifierOf(DEVELOPMENT, program), identifierOf(RELEASE, program));
  }
  assert.notEqual(DEVELOPMENT.name, RELEASE.name);
  assert.equal(DEVELOPMENT.group, null);
});

test("a release needs a team and an identity, and Xcode alone makes only a development build", () => {
  assert.throws(() => releaseBuild("An identity", "a1b2c3d4e5", "/a/profile"), /10 capital/);
  assert.throws(() => releaseBuild("-", "A1B2C3D4E5", "/a/profile"), /signing identity/);
  const settings = read("app/macos/Runner/Configs/AppInfo.xcconfig");
  assert.match(settings, new RegExp(`^PRODUCT_BUNDLE_IDENTIFIER = ${DEVELOPMENT.id}$`, "m"));
});

test("a list of properties holds any text", () => {
  assert.match(plistOf({ "a&b": "<c>", d: ["e"] }), /<key>a&amp;b<\/key><string>&lt;c&gt;</);
});

test("the page names the pinned Node.js", () => {
  assert.match(NODE_VERSION, /^24\./);
  const page = read("docs/operator/mac-app-build.md");
  assert.ok(page.includes(NODE_VERSION));
  for (const processor of PROCESSORS) assert.match(NODE_SHA256[processor], /^[0-9a-f]{64}$/);
});

test("V-15, B-18: the app's core has nothing of a clone's, and its CLI starts nothing", async (t) => {
  const directory = temporary(t);
  // It throws when a program names what it must not.
  await buildCore(directory, RELEASE);
  assert.deepEqual(readdirSync(directory).sort(), [
    "broker.mjs",
    "catalogue.json",
    "child.mjs",
    "cli.mjs",
    "google-setup.sh",
    "sentences.json",
  ]);
  for (const program of ["broker", "child", "cli"]) {
    const code = readFileSync(join(directory, `${program}.mjs`), "utf8");
    assert.ok(code.includes(RELEASE.id));
    assert.ok(!code.includes(repository), `${program}.mjs names this computer's directories`);
  }
  // The help reaches no vault, and shows that the file loads by itself.
  const cli = join(directory, "cli.mjs");
  const help = execFileSync(process.execPath, [cli, "help", "vault"], {
    encoding: "utf8",
    env: {},
  });
  assert.match(help, /codeman vault lock/);
  assert.doesNotMatch(help, /codeman vault create/);
});

test("the app's font of icons has exactly the icons that the app names", () => {
  const font = readFileSync(join(repository, "app", "fonts", "MaterialSymbols.ttf"));
  const named = symbolsOf(read("app/lib/symbols.dart"));
  assert.ok(named.length > 0);
  assert.deepEqual(charactersOf(font), named);
});
