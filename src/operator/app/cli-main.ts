import { setTimeout as sleep } from "node:timers/promises";
import { APP } from "../cli/home.ts";
import { Problem } from "../cli/problem.ts";
import { runCli } from "../cli/run.ts";
import { newKdf } from "../kdf.ts";
import { APP_COMMANDS, connectApp } from "./cli.ts";
import { appPlace } from "./place.ts";

// The process of the app's CLI. `codeman-cli`, a signed program in the app, replaces itself with
// it: see app/macos/Cli/main.swift.

const inApp = () => new Problem("needs-person", "This is done in the Codeman app, and not here.");

// Whoever reads the output may stop before its end, as `head` does.
process.stdout.on("error", () => {});
process.exitCode = await runCli(
  process.argv.slice(2),
  {
    home: APP,
    environment: process.env,
    connect: () => connectApp(appPlace()),
    get directory(): string {
      throw inApp();
    },
    person: () => {
      throw inApp();
    },
    openAddress: () => false,
    newKdf,
    pause: (ms) => sleep(ms),
  },
  process.stdout,
  process.stderr,
  APP_COMMANDS,
);
