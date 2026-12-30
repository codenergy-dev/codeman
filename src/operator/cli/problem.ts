import { VaultError } from "../errors.ts";
import { Refusal } from "../refusal.ts";

/** Exit codes. See docs/operator/cli.md#exit-codes. */
export const EXIT = {
  done: 0,
  failed: 1,
  usage: 2,
  needsPerson: 3,
  /** `doctor` did its work, and found a problem. */
  problems: 4,
  interrupted: 130,
} as const;

/** Why the CLI itself stopped. The broker's and the vault's errors have codes of their own. */
export type ProblemCode =
  /** The command line is not one that Codeman takes. */
  | "usage"
  /** Only a person at a terminal can do it. */
  | "needs-person"
  /** A variable of the environment could change what the CLI does with a password. */
  | "unsafe-environment"
  | "cancelled"
  | "failed";

/** An error whose message is for a person. It never repeats what was typed or given. */
export class Problem extends Error {
  readonly code: ProblemCode;

  constructor(code: ProblemCode, message: string) {
    super(message);
    this.name = "Problem";
    this.code = code;
  }
}

export const cancelled = () => new Problem("cancelled", "Cancelled: this was not confirmed.");

/** What is said of any error, and the exit code. An unexpected one may quote anything. */
export function problemOf(error: unknown): { code: string; message: string; exit: number } {
  if (error instanceof Problem) {
    const { code, message } = error;
    const exit =
      code === "usage"
        ? EXIT.usage
        : code === "needs-person"
          ? EXIT.needsPerson
          : code === "cancelled"
            ? EXIT.interrupted
            : EXIT.failed;
    return { code, message, exit };
  }
  if (error instanceof VaultError || error instanceof Refusal) {
    return { code: error.code, message: error.message, exit: EXIT.failed };
  }
  return { code: "failed", message: "Codeman failed, and cannot say why.", exit: EXIT.failed };
}
