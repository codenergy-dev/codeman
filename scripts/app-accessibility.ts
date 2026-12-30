import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

// Walks every page of the Mac app in a real window with the system's accessibility on, and fails if
// it crashes. It works on a copy of the app, which has no core, vault or sandbox. See
// docs/operator/mac-app-build.md#walk-the-app-with-the-accessibility-on.
//
//   node scripts/app-accessibility.ts

const LIMIT = 180_000;
const NOT_COPIED = new Set(["build", ".dart_tool", "macos/Flutter/ephemeral"]);

const app = fileURLToPath(new URL("../app/", import.meta.url));
const flutter = join(homedir(), ".flutter-3.50.4", "bin", "flutter");
const work = mkdtempSync(join(realpathSync(tmpdir()), "codeman-accessibility-"));
const copy = join(work, "app");
try {
  makeCopy();
  build();
  await walk();
} catch (error) {
  process.stderr.write(`${(error as Error).message}\n`);
  process.exitCode = 1;
} finally {
  rmSync(work, { recursive: true, force: true });
}

/** The app, but for its core, its sandbox and its identifier, and with the accessibility on. */
function makeCopy(): void {
  cpSync(app, copy, {
    recursive: true,
    dereference: true,
    filter: (source) => !NOT_COPIED.has(relative(app, source)),
  });
  const runner = join(copy, "macos", "Runner");
  replace(join(runner, "AppDelegate.swift"), "    core.start()\n", "");
  replace(
    join(runner, "MainFlutterWindow.swift"),
    "    super.awakeFromNib()\n",
    `    DispatchQueue.main.asyncAfter(deadline: .now() + 1) {
      controller.engine.setValue(true, forKey: "semanticsEnabled")
    }
    super.awakeFromNib()
`,
  );
  replace(
    join(runner, "Release.entitlements"),
    "\t<key>com.apple.security.app-sandbox</key>\n\t<true/>\n",
    "",
  );
  replace(
    join(runner, "Configs", "AppInfo.xcconfig"),
    "dev.codenergy.codeman.development",
    "dev.codenergy.codeman.accessibility",
  );
}

/** Fails when the app's file changed, so that the copy is never something else than it says. */
function replace(path: string, old: string, now: string): void {
  const parts = readFileSync(path, "utf8").split(old);
  if (parts.length !== 2) {
    throw new Error(`${relative(copy, path)} does not have this once: ${old.trim()}`);
  }
  writeFileSync(path, parts.join(now));
}

function build(): void {
  const args = ["--suppress-analytics", "--no-version-check", "build", "macos", "--release"];
  const { status } = spawnSync(flutter, [...args, "--target", "accessibility/walk.dart"], {
    cwd: copy,
    stdio: ["ignore", "inherit", "inherit"],
  });
  if (status !== 0) throw new Error("The copy was not built.");
}

async function walk(): Promise<void> {
  const log = join(work, "walk.log");
  const program = join(
    copy,
    "build/macos/Build/Products/Release/Codeman.app/Contents/MacOS/Codeman",
  );
  const started = Date.now();
  const child = spawn(program, {
    env: { ...process.env, CODEMAN_WALK_LOG: log },
    stdio: ["ignore", "ignore", "inherit"],
    timeout: LIMIT,
    killSignal: "SIGKILL",
  });
  const [code, signal] = (await once(child, "exit")) as [number | null, string | null];
  const lines = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
  const seconds = Math.round((Date.now() - started) / 1000);
  if (code === 0 && lines.at(-1) === "END") {
    const presses = lines.filter((line) => line.startsWith("press ")).length;
    process.stdout.write(`${presses} buttons pressed in ${seconds} seconds, and no crash.\n`);
    return;
  }
  process.stderr.write(`${lines.slice(-12).join("\n")}\n`);
  throw new Error(`The walk ended after ${seconds} seconds by ${signal ?? `code ${code}`}.`);
}
