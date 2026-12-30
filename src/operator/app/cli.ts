import type { Command } from "../cli/command.ts";
import { withHelp } from "../cli/commands.ts";
import { CONNECT } from "../cli/connect.ts";
import { DOCTOR } from "../cli/doctor.ts";
import { LOG } from "../cli/log.ts";
import { Problem } from "../cli/problem.ts";
import type { Connection } from "../cli/session.ts";
import { STATUS } from "../cli/status.ts";
import { VAULT } from "../cli/vault.ts";
import { connectWithin, type Door } from "../connection.ts";

/**
 * The CLI of the Mac app: it reads, and locks the vault. What needs a proof is done in the app.
 * See docs/operator/mac-app.md#the-cli-of-the-app.
 */

/** While the vault locks, one broker ends and another starts, which takes less than this. */
const PATIENCE_MS = 3_000;

function onScreen(screen: string): Problem {
  return new Problem(
    "needs-person",
    `This is done in the Codeman app, and not here. Open it, and use its ${screen} screen.`,
  );
}

export const APP_COMMANDS: readonly Command[] = withHelp([
  STATUS,
  DOCTOR,
  {
    ...CONNECT,
    summary: "Check how each service is connected",
    usage: CONNECT.usage.filter(([line]) => line.endsWith("--check")),
    remarks: ["To connect a service, or change one, use the Integrations screen of the app."],
    run: (invocation) => {
      if (!invocation.options.check) throw onScreen("Integrations");
      return CONNECT.run(invocation);
    },
  },
  {
    ...VAULT,
    summary: "Lock the vault",
    usage: VAULT.usage.filter(([line]) => line === "codeman vault lock"),
    remarks: ["To create or unlock the vault, or change its password, use the app."],
    run: (invocation) => {
      const [action] = invocation.words;
      if (action !== undefined && action !== "lock") throw onScreen("Vault");
      return VAULT.run(invocation);
    },
  },
  LOG,
]);

/** The app's broker. This never starts one: only the app does. */
export async function connectApp(door: Door, patience = PATIENCE_MS): Promise<Connection> {
  const connection = await connectWithin(door, patience);
  if (connection) return connection;
  throw new Problem("needs-person", "The Codeman app is closed. Open it, then run this again.");
}
