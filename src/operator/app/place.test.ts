import assert from "node:assert/strict";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadedBy } from "../../testing/modules.ts";
import { nodeOptions } from "../launch.ts";
import { checkSocketPath } from "../socket.ts";
import { appPlaceIn } from "./place.ts";

const ID = "dev.codenergy.codeman";
const GROUP = "ABCDE12345.codeman";

test("V-8: the app has its vault and log in its container, and the socket in the group's", () => {
  const directory = `/Users/a/Library/Containers/${ID}/Data/Library/Application Support/Codeman`;
  const run = `/Users/a/Library/Group Containers/${GROUP}/run`;
  const place = appPlaceIn("/Users/a", { id: ID, group: GROUP });
  assert.deepEqual(place, {
    directory,
    vault: `${directory}/vault.json`,
    run,
    socket: `${run}/broker.sock`,
    log: `${directory}/log`,
  });
  // The broker may write in both places, and nowhere between them.
  const launch = { place, entry: "/core/broker.mjs", code: ["/core"], args: [], tied: true };
  assert.deepEqual(nodeOptions(launch, "darwin"), [
    "--disable-sigusr1",
    "--permission",
    "--allow-fs-read=/core",
    `--allow-fs-read=${directory}`,
    `--allow-fs-read=${run}`,
    `--allow-fs-write=${directory}`,
    `--allow-fs-write=${run}`,
  ]);
  assert.throws(() => appPlaceIn("", { id: ID, group: GROUP }), { code: "unsupported" });
});

test("V-8: a build that no team signs has no group, and its socket is in its container", () => {
  const { run } = appPlaceIn("/Users/a", { id: `${ID}.development`, group: null });
  assert.equal(run, `/Users/a/Library/Containers/${ID}.development/Data/run`);
});

test("B-20: a short name of 36 bytes fits the socket's path, and a longer one is refused", () => {
  const socketOf = (name: string) => appPlaceIn(`/Users/${name}`, { id: ID, group: GROUP }).socket;
  assert.equal(Buffer.byteLength(socketOf("a".repeat(36))), 103);
  checkSocketPath(socketOf("a".repeat(36)), "darwin");
  assert.throws(() => checkSocketPath(socketOf("a".repeat(37)), "darwin"), {
    code: "unsupported",
    message: /a path of 104 bytes, and the system takes 103/,
  });
});

test("V-15, B-18: neither a clone nor the app loads what leads to the other's places", () => {
  const operator = fileURLToPath(new URL("../", import.meta.url));
  const loaded = (entry: string) =>
    [...loadedBy(join(operator, entry))].map((file) => relative(operator, file));
  for (const entry of ["broker-main.ts", "cli/main.ts"]) {
    const files = loaded(entry);
    assert.ok(files.includes("clone.ts"), entry);
    assert.deepEqual(
      files.filter((file) => dirname(file) === "app"),
      [],
    );
  }
  for (const entry of ["app/broker-main.ts", "app/child-main.ts", "app/cli-main.ts"]) {
    const files = loaded(entry);
    assert.ok(files.includes("app/place.ts"), entry);
    assert.ok(!files.includes("clone.ts") && !files.includes("client.ts"), entry);
  }
  // The app's CLI cannot start a broker, nor read a password from a terminal.
  const cli = loaded("app/cli-main.ts");
  for (const file of ["launch.ts", "app/launch.ts", "app/keeper.ts", "cli/terminal.ts"]) {
    assert.ok(!cli.includes(file), file);
  }
});

test("V-15: outside the app, its code has no place at all", async () => {
  const { appPlace } = await import("./place.ts");
  assert.throws(appPlace, { code: "unsupported", message: /only inside the Mac app/ });
});
