import { parseArgs } from "node:util";
import { findFormats } from "../credential-formats.ts";
import type { Command, Invocation, Outcome } from "./command.ts";
import { COMMANDS, commandNamed } from "./commands.ts";
import { helpOf } from "./help.ts";
import { JSON_VERSION, jsonLine, styleFor } from "./output.ts";
import { EXIT, Problem, problemOf } from "./problem.ts";
import { Session, type System } from "./session.ts";

export interface Output {
  write(text: string): unknown;
  readonly isTTY?: boolean;
}

interface CommandLine extends Pick<Invocation, "words" | "options"> {
  readonly command: Command | undefined;
}

/** Runs one command line, and gives the exit code. See docs/operator/cli.md. */
export async function runCli(
  args: readonly string[],
  system: System,
  stdout: Output,
  stderr: Output,
  commands: readonly Command[] = COMMANDS,
): Promise<number> {
  const json = args.includes("--json");
  const isRead = stderr.isTTY === true && !json;
  const session = new Session(system, isRead ? (text) => stderr.write(`${text}\n`) : undefined);
  // One line that is written over, only where a person sees it: never in what a program reads.
  const isSeen = stderr.isTTY === true && system.environment.TERM !== "dumb";
  let hasLine = false;
  const progress = (line: string) => {
    if (!isSeen || (line === "" && !hasLine)) return;
    hasLine = line !== "";
    stderr.write(`\r\x1b[K${line.slice(0, 79)}`);
  };
  let name: string | null = null;
  try {
    const { command, words, options } = read(args, commands);
    name = command?.name ?? "help";
    const print = (text: string) => void stdout.write(`${text.trimEnd()}\n`);
    const outcome: Outcome =
      !command || options.help
        ? helpOf(commands, system.home.rule, command)
        : await command.run({ session, json, print, progress, words, options });
    progress("");
    if (json) {
      stdout.write(jsonLine({ version: JSON_VERSION, command: name, result: outcome.result }));
    } else {
      print(outcome.text);
    }
    return outcome.exit ?? EXIT.done;
  } catch (error) {
    progress("");
    const { code, message, exit } = problemOf(error);
    if (json) {
      stdout.write(jsonLine({ version: JSON_VERSION, command: name, error: { code, message } }));
    } else {
      const style = styleFor(stderr.isTTY === true, system.environment);
      stderr.write(`${style.problem("Error:")} ${message}\n`);
    }
    return exit;
  } finally {
    session.close();
  }
}

/**
 * Reads a command line. What it refuses, it does not repeat: a person may have put a password or
 * a key there, and an error is often copied into a chat or an issue.
 */
function read(args: readonly string[], commands: readonly Command[]): CommandLine {
  if (args.some((arg) => findFormats(arg).length > 0)) {
    throw new Problem(
      "usage",
      "One of the arguments looks like a key or a token, so nothing was done with it. Codeman asks for a key in the terminal, and no option takes one. Your shell may have kept it in its history: make another at the service, and delete that one.",
    );
  }
  const at = args.findIndex((arg) => !arg.startsWith("-"));
  const command = commandNamed(commands, args[at]);
  if (at !== -1 && !command) {
    throw new Problem("usage", "There is no such command. See them all with: codeman help");
  }
  const refused = () =>
    new Problem(
      "usage",
      `The command line has something that this command does not take. It is not repeated here, in case it is a password or a key: Codeman asks for those in the terminal, and no option takes one. If it was one, change it, since your shell may have kept it in its history. See: codeman help${command ? ` ${command.name}` : ""}`,
    );
  let values: Invocation["options"];
  let words: string[];
  try {
    const parsed = parseArgs({
      args: args.filter((_, index) => index !== at),
      options: {
        ...command?.options,
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
      allowPositionals: true,
      strict: true,
    });
    values = parsed.values as Invocation["options"];
    words = parsed.positionals;
  } catch {
    // Its message quotes the argument.
    throw refused();
  }
  if (words.length > 1 || words.some((word) => !command?.words?.includes(word))) throw refused();
  return { command, words, options: values };
}
