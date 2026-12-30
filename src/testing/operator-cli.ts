import { appendFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { CLONE } from "../operator/cli/home.ts";
import { runCli } from "../operator/cli/run.ts";
import { Terminal } from "../operator/cli/terminal.ts";
import { connectTo } from "../operator/client.ts";
import { KDF_BOUNDS, newKdf } from "../operator/kdf.ts";
import { placeIn } from "../operator/place.ts";
import { testLaunch } from "./operator.ts";

// The CLI for tests, in a process of its own and at a real terminal. Only this file takes the
// vault's directory from its command line, and no address that it is given opens a browser.
const [directory = "", ...args] = process.argv.slice(2);
if (directory === "" || directory.startsWith(userInfo().homedir)) {
  throw new Error("This CLI is for tests: it reaches no vault in a home directory.");
}
process.exitCode = await runCli(
  args,
  {
    home: CLONE,
    environment: process.env,
    connect: () => connectTo(testLaunch(placeIn(directory)), 15_000),
    directory,
    person: () => new Terminal(),
    openAddress: (address) => {
      appendFileSync(join(directory, "..", "opened"), `${address}\n`);
      return true;
    },
    // The least memory that the vault takes, so that the tests are quick.
    newKdf: () => ({ ...newKdf(), memory: KDF_BOUNDS.memory[0] }),
    pause: (ms) => sleep(ms),
  },
  process.stdout,
  process.stderr,
);
