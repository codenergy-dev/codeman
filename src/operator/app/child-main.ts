import { fstatSync } from "node:fs";
import { checkProcess, checkTied } from "../self-check.ts";
import { serveApp } from "./child.ts";
import { appLaunch } from "./launch.ts";

// The child process of the Mac app. The app starts it with an empty environment, and it ends when
// the app does.

// Node.js would print the message and the stack, which may quote what the person typed.
process.setUncaughtExceptionCaptureCallback(() => process.exit(1));
checkProcess(
  process.env,
  { options: process.execArgv, args: process.argv.slice(2) },
  { options: ["--disable-sigusr1"], args: [] },
);
checkTied(fstatSync(0));
await serveApp(appLaunch(), process.stdin, process.stdout);
process.exit(0);
