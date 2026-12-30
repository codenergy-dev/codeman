import type { Command } from "./command.ts";
import { CONNECT } from "./connect.ts";
import { DOCTOR } from "./doctor.ts";
import { helpOf } from "./help.ts";
import { LOG } from "./log.ts";
import { STATUS } from "./status.ts";
import { VAULT } from "./vault.ts";

/** Commands with `help`, which explains them, in the order in which it shows them. */
export function withHelp(commands: readonly Command[]): readonly Command[] {
  const help: Command = {
    name: "help",
    summary: "Say how to use Codeman, or one command",
    usage: [
      ["codeman help", "All the commands"],
      ["codeman help <command>", "How to use one"],
    ],
    get words() {
      return all.map(({ name }) => name);
    },
    run: ({ session, words }) => helpOf(all, session.system.home.rule, commandNamed(all, words[0])),
  };
  const all = [...commands, help];
  return all;
}

export const COMMANDS = withHelp([STATUS, DOCTOR, CONNECT, VAULT, LOG]);

export function commandNamed(
  commands: readonly Command[],
  name: string | undefined,
): Command | undefined {
  return commands.find((command) => command.name === name);
}
