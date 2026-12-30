import type { Command } from "./command.ts";
import { CONNECT } from "./connect.ts";
import { DOCTOR } from "./doctor.ts";
import { helpOf } from "./help.ts";
import { LOG } from "./log.ts";
import { STATUS } from "./status.ts";
import { VAULT } from "./vault.ts";

const HELP: Command = {
  name: "help",
  summary: "Say how to use Codeman, or one command",
  usage: [
    ["codeman help", "All the commands"],
    ["codeman help <command>", "How to use one"],
  ],
  get words() {
    return COMMANDS.map(({ name }) => name);
  },
  run: ({ words }) => helpOf(COMMANDS, commandNamed(words[0])),
};

/** In the order in which `help` shows them. */
export const COMMANDS: readonly Command[] = [STATUS, DOCTOR, CONNECT, VAULT, LOG, HELP];

export function commandNamed(name: string | undefined): Command | undefined {
  return COMMANDS.find((command) => command.name === name);
}
