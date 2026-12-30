import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { connectBroker } from "../client.ts";
import { vaultPlace } from "../clone.ts";
import { newKdf } from "../kdf.ts";
import { CLONE } from "./home.ts";
import { runCli } from "./run.ts";
import { Terminal } from "./terminal.ts";

// The CLI's process. The script `codeman`, beside this file, starts it with a clean environment.

/**
 * Opens an address in the Mac's browser, without a shell. On Linux the person opens it: what does
 * it there is a shell script, which needs variables that the CLI does not keep.
 */
function openAddress(address: string): boolean {
  if (process.platform !== "darwin") return false;
  const child = spawn("/usr/bin/open", [address], { env: {}, stdio: "ignore", detached: true });
  // The address is in the terminal too.
  child.on("error", () => {});
  child.unref();
  return true;
}

// Whoever reads the output may stop before its end, as `head` does.
process.stdout.on("error", () => {});
process.exitCode = await runCli(
  process.argv.slice(2),
  {
    home: CLONE,
    environment: process.env,
    connect: connectBroker,
    get directory() {
      return vaultPlace().directory;
    },
    person: () => new Terminal(),
    openAddress,
    newKdf,
    pause: (ms) => sleep(ms),
  },
  process.stdout,
  process.stderr,
);
