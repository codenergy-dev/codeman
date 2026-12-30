import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, lstatSync, mkdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { temporaryPlace } from "../testing/vaults.ts";
import { directoryFor } from "./clone.ts";
import { checkDirectory, ensureDirectory, placeIn, placeProblem, userId } from "./place.ts";

test("V-8: each system has its directory, and the files their names", () => {
  assert.equal(directoryFor("darwin", "/Users/a"), "/Users/a/Library/Application Support/Codeman");
  assert.equal(directoryFor("linux", "/home/a"), "/home/a/.local/share/codeman");
  assert.throws(() => directoryFor("win32", "C:\\Users\\a"), { code: "unsupported" });
  assert.throws(() => directoryFor("linux", ""), { code: "unsupported" });
  assert.deepEqual(placeIn("/d"), {
    directory: "/d",
    vault: "/d/vault.json",
    run: "/d/run",
    socket: "/d/run/broker.sock",
    log: "/d/log",
  });
});

test("V-9: HOME and XDG_DATA_HOME do not change where the vault is", (t) => {
  if (process.platform !== "darwin" && process.platform !== "linux") return t.skip("no place");
  const elsewhere = temporaryPlace(t).directory;
  // Another process, which only computes the path.
  const module = new URL("./clone.ts", import.meta.url).href;
  const script = `const { vaultPlace } = await import(${JSON.stringify(module)});
    process.stdout.write(vaultPlace().vault);`;
  const vault = execFileSync(process.execPath, ["--input-type=module", "-e", script], {
    env: { HOME: elsewhere, XDG_DATA_HOME: elsewhere },
    encoding: "utf8",
  });
  assert.equal(vault, placeIn(directoryFor(process.platform, userInfo().homedir)).vault);
  assert.ok(!vault.startsWith(elsewhere));
});

test("V-8: a new directory is 0700, whatever the umask, and an existing one is not changed", (t) => {
  const { directory, run } = temporaryPlace(t);
  const umask = process.umask(0);
  try {
    ensureDirectory(run);
  } finally {
    process.umask(umask);
  }
  assert.equal(lstatSync(run).mode & 0o777, 0o700);
  assert.equal(lstatSync(directory).mode & 0o777, 0o700);
  chmodSync(run, 0o750);
  assert.throws(() => ensureDirectory(run), { code: "unsafe-place", message: /chmod 700/ });
  assert.equal(lstatSync(run).mode & 0o777, 0o750);
});

test("V-8: a link, a file or a mode that lets others in is refused", (t) => {
  const { directory } = temporaryPlace(t);
  assert.throws(() => checkDirectory(directory), { code: "missing" });
  mkdirSync(directory, { mode: 0o700 });
  checkDirectory(directory);
  for (const mode of [0o710, 0o740, 0o720, 0o701, 0o704, 0o702]) {
    chmodSync(directory, mode);
    assert.throws(() => checkDirectory(directory), { code: "unsafe-place" }, mode.toString(8));
  }
  chmodSync(directory, 0o700);
  const real = `${directory}-real`;
  renameSync(directory, real);
  symlinkSync(real, directory);
  assert.throws(() => checkDirectory(directory), { code: "unsafe-place", message: /symbolic/ });
  assert.throws(() => ensureDirectory(directory), { code: "unsafe-place" });
  const broken = `${directory}-broken`;
  symlinkSync(join(real, "nothing"), broken);
  assert.throws(() => ensureDirectory(broken), { code: "unsafe-place", message: /symbolic/ });
  const file = join(real, "file");
  writeFileSync(file, "", { mode: 0o600 });
  assert.throws(() => ensureDirectory(file), { code: "unsafe-place", message: /not a directory/ });
});

test("V-8: another owner is refused", (t) => {
  const stats = lstatSync(".");
  const own = Object.assign(Object.create(stats), { mode: 0o040700 }) as typeof stats;
  assert.equal(placeProblem(own, "directory", "/d", stats.uid), undefined);
  assert.match(placeProblem(own, "directory", "/d", stats.uid + 1) ?? "", /another user/);
  if (userId() === 0) return t.skip("root owns the system's directories");
  assert.throws(() => checkDirectory("/usr"), { code: "unsafe-place", message: /another user/ });
});
