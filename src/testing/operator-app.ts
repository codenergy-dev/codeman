import { userInfo } from "node:os";
import { serveApp } from "../operator/app/child.ts";
import { placeIn } from "../operator/place.ts";
import { testLaunch } from "./operator.ts";

// The child process of the Mac app for tests, in a process of its own. Only this file takes the
// vault's directory from its command line.
const directory = process.argv[2] ?? "";
if (directory === "" || directory.startsWith(userInfo().homedir)) {
  throw new Error("This process is for tests: it serves no vault in a home directory.");
}
await serveApp(testLaunch(placeIn(directory), true), process.stdin, process.stdout);
process.exit(0);
