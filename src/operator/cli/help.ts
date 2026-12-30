import type { Command, Outcome } from "./command.ts";
import { bullets, sections, table } from "./output.ts";

const RULE =
  "Codeman asks for passwords and keys only in the terminal, when it needs them. Never give one in the command line. Type the vault's password only for a command that you typed yourself.";

/** The help of a command, or the list of them all. */
export function helpOf(commands: readonly Command[], one?: Command): Outcome {
  const result = {
    commands: (one ? [one] : commands).map(({ name, summary, usage }) => ({
      name,
      summary,
      usage: usage.map(([line, does]) => ({ line, does })),
    })),
  };
  if (one) {
    const lines = one.usage.map(([line, does]) => `  ${line}\n      ${does}`).join("\n");
    const remarks = [...(one.remarks ?? []), "With --json, the result is one line of JSON."];
    return { result, text: sections(`${one.summary}.`, lines, bullets(remarks)) };
  }
  return {
    result,
    text: sections(
      "Codeman's operator: how Codeman is set up, seen from your own computer.",
      table(commands.map(({ name, summary }) => [`codeman ${name}`, summary] as const)),
      bullets([
        "See how to use one with `codeman help <command>`.",
        "Each command takes --json.",
        RULE,
      ]),
    ),
  };
}
