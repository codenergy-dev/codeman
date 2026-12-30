import { DOCTOR_OPERATIONS } from "./doctor/operations.ts";
import { ownLaunch } from "./launch.ts";
import { runBroker } from "./run.ts";
import { SERVICE_OPERATIONS } from "./service-operations.ts";
import { VAULT_OPERATIONS } from "./vault-operations.ts";

// The broker's process. `launch.ts` starts it; it is not a command for a person.
await runBroker(ownLaunch(), [...VAULT_OPERATIONS, ...SERVICE_OPERATIONS, ...DOCTOR_OPERATIONS]);
