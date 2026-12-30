import type { Session } from "./session.ts";

/** What a command gives: its result for `--json`, and the same for a person. */
export interface Outcome {
  readonly result: unknown;
  readonly text: string;
  /** The exit code, when the command has another than 0 for what it found. */
  readonly exit?: number;
}

/** A command line once it was read. */
export interface Invocation {
  readonly session: Session;
  /** Whether the result is for a program, so nothing more is asked than what is needed. */
  readonly json: boolean;
  /** Shows a part of the result at once, to a person who needs it to go on. */
  readonly print: (text: string) => void;
  /** Says how far a long command is, on one line that the next one takes. Only a terminal has it. */
  readonly progress: (line: string) => void;
  /** What follows the command's name, without the options. */
  readonly words: readonly string[];
  readonly options: Readonly<Record<string, string | boolean | undefined>>;
}

/**
 * One command. To add another, write it in a file of its own and name it in
 * `commands.ts`: `help`, `--json` and the refusal of unknown arguments come with it.
 */
export interface Command {
  readonly name: string;
  readonly summary: string;
  /** Each way to call it, with what it does. */
  readonly usage: readonly (readonly [line: string, does: string])[];
  readonly remarks?: readonly string[];
  /** Besides `--json` and `--help`. None may ever take a password or a key. */
  readonly options?: Readonly<Record<string, { readonly type: "string" | "boolean" }>>;
  /** The words that may follow the name. None, when missing. */
  readonly words?: readonly string[];
  readonly run: (invocation: Invocation) => Outcome | Promise<Outcome>;
}
