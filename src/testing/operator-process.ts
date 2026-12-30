import { userInfo } from "node:os";
import { placeIn } from "../operator/place.ts";
import { runBroker } from "../operator/run.ts";
import { SERVICE_OPERATIONS } from "../operator/service-operations.ts";
import { VAULT_OPERATIONS } from "../operator/vault-operations.ts";
import { testLaunch } from "./operator.ts";
import { processOperations, testOperations, World } from "./operator-operations.ts";

// A broker for tests, in a process of its own and under the same options as the real one. Only
// this file takes a directory from its command line; `broker-main.ts` takes nothing.
const [directory = "", tied] = process.argv.slice(2);
if (directory === "" || directory.startsWith(userInfo().homedir)) {
  throw new Error("This broker is for tests: it serves no vault in a home directory.");
}
const place = placeIn(directory);
await runBroker(testLaunch(place, tied === "tied"), [
  ...VAULT_OPERATIONS,
  ...SERVICE_OPERATIONS,
  ...testOperations(new World()),
  ...processOperations(),
]);
