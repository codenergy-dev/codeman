import { DOCTOR_OPERATIONS } from "../doctor/operations.ts";
import { runBroker } from "../run.ts";
import { SERVICE_OPERATIONS } from "../service-operations.ts";
import { VAULT_OPERATIONS } from "../vault-operations.ts";
import { appLaunch } from "./launch.ts";

// The process of the Mac app's broker. The app's child process starts it, and it ends with it.
await runBroker(appLaunch(), [...VAULT_OPERATIONS, ...SERVICE_OPERATIONS, ...DOCTOR_OPERATIONS]);
