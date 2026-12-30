import { join } from "node:path";
import { shownText } from "../sentences.ts";
import { newVaultId } from "../vault.ts";
import type { Command, Outcome } from "./command.ts";
import { bullets, sections } from "./output.ts";
import { cancelled, Problem } from "./problem.ts";
import type { Session } from "./session.ts";

const RESET_WORD = "reset";

async function create(session: Session): Promise<Outcome> {
  const { person } = session;
  const { state } = await session.status();
  if (state !== "missing") {
    throw new Problem(
      "failed",
      "There is a vault already. If you forgot its password, move it aside first with: codeman vault reset",
    );
  }
  const vault = newVaultId();
  const args = await session.newPasswordArguments(vault);
  const result = await session.result<object>("vault.create", { vault, ...args });
  person.write("\n");
  return {
    result,
    text: "The vault is created, and it is locked. Unlock it with: codeman vault unlock",
  };
}

async function unlock(session: Session): Promise<Outcome> {
  const { state } = await session.status();
  if (state === "unlocked") {
    return { result: { already: true }, text: "The vault is unlocked already." };
  }
  if (state !== "locked") await session.open();
  return {
    result: await session.unlock(),
    text: "The vault is unlocked. Lock it at any time with: codeman vault lock",
  };
}

async function lock(session: Session): Promise<Outcome> {
  return { result: await session.result("vault.lock"), text: "The vault is locked." };
}

async function changePassword(session: Session): Promise<Outcome> {
  // Without a terminal, this stops before anything is asked of the broker.
  session.needPerson();
  await session.open();
  const { vault = "" } = await session.status();
  const args = await session.newPasswordArguments(vault);
  session.person.write("\nNow confirm it with the vault's current password.\n");
  return {
    result: await session.confirm("vault.change-password", args),
    text: sections(
      "The vault has a new password.",
      bullets([
        "Old copies of the vault's file, such as backups, still open with the old password. If someone may know it, also revoke the credentials at their services.",
      ]),
    ),
  };
}

/** For a forgotten password, so no proof can be asked: the person types a word instead. */
async function reset(session: Session): Promise<Outcome> {
  const { person, style } = session;
  if ((await session.status()).state === "missing") {
    throw new Problem("failed", "There is no vault to move aside.");
  }
  person.write(
    `\n${sections(
      style.title("Move the vault aside, and start again"),
      bullets([
        "This is for a password that you forgot, or a file that is damaged.",
        "The vault's file gets another name. It is not deleted, and still opens with its password.",
        "You then make a new vault and connect the services again. Nothing in them is lost.",
      ]),
    )}\n\n`,
  );
  const word = await person.line(`Type ${RESET_WORD} to go on: `);
  if (word !== RESET_WORD) throw cancelled();
  const result = await session.result<{ file: string }>("vault.reset");
  return {
    result,
    text: sections(
      "The old vault is now this file:",
      `  ${shownText(join(session.system.directory, result.file))}`,
      bullets([
        "It still holds the old credentials. Revoke them at their services, then delete the file.",
        "Create a new vault with `codeman vault create`.",
      ]),
    ),
  };
}

function touchId(): never {
  throw new Problem(
    "failed",
    "Touch ID belongs to the Mac app: add it or remove it there. In a terminal, the vault opens with its password.",
  );
}

const ACTIONS: Readonly<Record<string, (session: Session) => Outcome | Promise<Outcome>>> = {
  create,
  unlock,
  lock,
  "change-password": changePassword,
  reset,
  "touch-id": touchId,
};

export const VAULT: Command = {
  name: "vault",
  summary: "Create, unlock or lock the vault, or change its password",
  usage: [
    ["codeman vault create", "Make the vault, with a password you choose"],
    ["codeman vault unlock", "Open it, until 15 minutes after your last confirmation"],
    ["codeman vault lock", "Close it now. Needs no password"],
    ["codeman vault change-password", "Give it another password"],
    ["codeman vault reset", "Move it aside, when you forgot the password"],
  ],
  remarks: ["Touch ID belongs to the Mac app: add it or remove it there."],
  words: Object.keys(ACTIONS),
  run: ({ session, words }) => {
    const action = ACTIONS[words[0] ?? ""];
    if (!action) throw new Problem("usage", "Say what to do with the vault.");
    return action(session);
  },
};
