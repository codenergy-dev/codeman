import type { Stats } from "node:fs";
import { VaultError } from "./errors.ts";

/**
 * What a broker checks of its own process before it does anything. It guards against settings
 * left in a shell or an editor, not against a program that means harm.
 * See docs/operator/broker.md#environment.
 */

/** Variables that load code, write files, trust other certificates or send traffic elsewhere. */
const REFUSED = [
  /^NODE_/,
  /^DYLD_/,
  /^LD_/,
  /^SSL_CERT_(?:FILE|DIR)$/,
  /^OPENSSL_/,
  // Programs read these in lower case too.
  /^(?:HTTP|HTTPS|ALL)_PROXY$/i,
];

/** The first variable with which a broker must not run; undefined when there is none. */
export function refusedVariable(environment: NodeJS.ProcessEnv): string | undefined {
  return Object.keys(environment).find((name) => REFUSED.some((pattern) => pattern.test(name)));
}

export interface CommandLine {
  /** Node.js's options, as `process.execArgv` has them. */
  readonly options: readonly string[];
  /** What follows the script, as in `process.argv.slice(2)`. */
  readonly args: readonly string[];
}

/** Throws unless the process has a clean environment and exactly the expected command line. */
export function checkProcess(
  environment: NodeJS.ProcessEnv,
  actual: CommandLine,
  expected: CommandLine,
): void {
  const variable = refusedVariable(environment);
  if (variable) {
    throw new VaultError("unsupported", `The broker does not run with the variable ${variable}.`);
  }
  if (!isSame(actual.options, expected.options)) {
    throw new VaultError("unsupported", "The broker does not run with other options of Node.js.");
  }
  if (!isSame(actual.args, expected.args)) {
    throw new VaultError("unsupported", "The broker takes no argument.");
  }
}

/**
 * Throws unless the standard input is a pipe, whose end tells that the program that started this
 * one is gone. Node.js makes its pipes between processes as pairs of sockets.
 */
export function checkTied(input: Pick<Stats, "isFIFO" | "isSocket">): void {
  if (!input.isFIFO() && !input.isSocket()) {
    throw new VaultError("unsupported", "This broker runs only inside the Mac app.");
  }
}

function isSame(one: readonly string[], other: readonly string[]): boolean {
  return one.length === other.length && one.every((item, index) => item === other[index]);
}
