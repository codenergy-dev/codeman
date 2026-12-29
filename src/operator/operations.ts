import type { KeyObject } from "node:crypto";
import { decodeBase64url } from "./base64url.ts";
import { hasExactly, isPlainObject } from "./canonical.ts";
import {
  type Fields,
  type Form,
  fieldsProblem,
  formProblem,
  isDeclaredName,
  takeForm,
  type Value,
} from "./forms.ts";
import type { LogEntry } from "./log.ts";
import type { Place } from "./place.ts";
import { proofKeyFrom } from "./proof.ts";
import { Refusal } from "./refusal.ts";
import type { OpenVault, VaultOptions } from "./vault.ts";

/**
 * What the broker offers, and what each operation needs before it runs. An operation that returns
 * a secret has no class, so it cannot be declared. See docs/operator/security.md#operations.
 */
export const CLASSES = ["safe-read", "sensitive-read", "write", "costs-money"] as const;
export type OperationClass = (typeof CLASSES)[number];

/** What an operation needs. `unlock` is a proof that comes with the key of the vault's file. */
export type Need = "nothing" | "unlocked" | "unlock" | "proof" | "password-proof";

const NEED_OF_CLASS: Readonly<Record<OperationClass, Need>> = {
  "safe-read": "unlocked",
  "sensitive-read": "proof",
  write: "proof",
  "costs-money": "proof",
};

/**
 * The operations that need something else than their class says, with the reasons in
 * docs/operator/security.md#operations-on-the-vault. The list is here, and not in the
 * declarations, so that no declaration can ask for less.
 */
const EXCEPTIONS: ReadonlyMap<string, readonly [OperationClass, Need]> = new Map([
  ["status", ["safe-read", "nothing"]],
  ["log", ["safe-read", "nothing"]],
  ["vault.lock", ["write", "nothing"]],
  ["vault.create", ["write", "nothing"]],
  ["vault.reset", ["write", "nothing"]],
  ["vault.unlock", ["write", "unlock"]],
  ["vault.change-password", ["write", "password-proof"]],
  ["vault.add-touch-id", ["write", "password-proof"]],
]);

/** The longest argument that a person reads: none is ever cut. */
export const MAX_ARGUMENT_LENGTH = 200;
const MAX_SECRET_LENGTH = 4096;
const OPERATION_NAME = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;
const MAX_NAME_LENGTH = 64;

export interface Argument {
  readonly form: Form;
  /** In a request, only its length and its SHA-256. */
  readonly secret?: true;
  /** In a request as it is, and not shown to the person: it means nothing to them. */
  readonly technical?: true;
}

/** Something the person must know that the arguments do not say. It is read again before the run. */
export interface Fact {
  readonly name: string;
  readonly read: (context: Context, args: Arguments) => string | Promise<string>;
}

export interface Operation {
  readonly name: string;
  readonly class: OperationClass;
  /** In the order in which a request has them. */
  readonly arguments: Readonly<Record<string, Argument>>;
  readonly facts: readonly Fact[];
  /** The fields of the answer. What is not here never leaves the broker. */
  readonly returns: Fields;
  readonly run: (context: Context, args: Arguments) => unknown;
  /** Locks the vault once it ran, with this reason in the log. */
  readonly thenLock?: "asked" | "reset";
}

/** What an operation may use of the broker. */
export interface Context {
  readonly place: Place;
  readonly options: VaultOptions;
  /** The open vault. Reading it throws while the vault is locked. */
  readonly vault: OpenVault;
  readonly unlocked: boolean;
  /** Aborted when the vault locks: give it to each call to a service. */
  readonly signal: AbortSignal;
  readonly now: () => Date;
  /** The latest lines of the log, the last one first. */
  readonly recentLog: () => LogEntry[];
  /** For an unlock: whether the log knows a later generation of this vault. */
  readonly olderCopy: boolean;
  /**
   * Work that a lock waits for, up to 10 seconds, such as renewing a sign-in and saving it. Only
   * what cannot be cut without losing something belongs here.
   */
  readonly finish: <T>(work: () => Promise<T>) => Promise<T>;
  /** Tells the log which generation of the vault was written, when `vault` is not open. */
  readonly wrote: (generation: number) => void;
}

/** The arguments of a call, once checked: only declared ones, each in its form. */
export class Arguments {
  readonly #values: ReadonlyMap<string, Value>;

  constructor(values: ReadonlyMap<string, Value>) {
    this.#values = values;
  }

  get(name: string): Value {
    const value = this.#values.get(name);
    if (value === undefined) throw new TypeError(`No argument is declared as ${name}.`);
    return value;
  }

  text(name: string): string {
    const value = this.get(name);
    if (typeof value !== "string") throw new TypeError(`${name} is not declared as a text.`);
    return value;
  }

  integer(name: string): number {
    const value = this.get(name);
    if (typeof value !== "number") throw new TypeError(`${name} is not declared as an integer.`);
    return value;
  }

  /** A copy of the bytes of an argument, for who erases it. */
  bytes(name: string): Buffer {
    return decodeBase64url(this.text(name)) as Buffer;
  }

  proofKey(name: string): KeyObject {
    return proofKeyFrom(this.bytes(name));
  }
}

export function needOf(operation: Pick<Operation, "name" | "class">): Need {
  return EXCEPTIONS.get(operation.name)?.[1] ?? NEED_OF_CLASS[operation.class];
}

/**
 * The operations by name. It throws when one lacks something, so the broker does not start: a
 * mistake in a declaration must not become an operation that asks for too little.
 */
export function registry(operations: readonly Operation[]): ReadonlyMap<string, Operation> {
  const byName = new Map<string, Operation>();
  for (const operation of operations) {
    const problem = operationProblem(operation);
    if (problem) throw new TypeError(`The operation ${String(operation?.name)} ${problem}.`);
    if (byName.has(operation.name)) throw new TypeError(`${operation.name} is declared twice.`);
    byName.set(operation.name, operation);
  }
  return byName;
}

function operationProblem(operation: unknown): string | undefined {
  if (!isPlainObject(operation)) return "is not declared";
  const { thenLock, ...rest } = operation;
  if (!hasExactly(rest, ["name", "class", "arguments", "facts", "returns", "run"])) {
    return "does not declare exactly its name, class, arguments, facts, returned fields and code";
  }
  if (thenLock !== undefined && thenLock !== "asked" && thenLock !== "reset") {
    return "locks for an unknown reason";
  }
  const { name, facts, returns, run } = operation;
  if (typeof name !== "string" || !OPERATION_NAME.test(name) || name.length > MAX_NAME_LENGTH) {
    return "does not have a name of the right form";
  }
  if (!CLASSES.includes(operation.class as OperationClass)) return "has no known class";
  const given = operation.class as OperationClass;
  const exception = EXCEPTIONS.get(name);
  if (exception && exception[0] !== given) return `is not declared as a ${exception[0]}`;
  if (typeof run !== "function") return "has no code";
  const problem = fieldsProblem(returns);
  if (problem) return `returns something that ${problem}`;
  if (!isPlainObject(operation.arguments)) return "has no arguments declared";
  for (const [argument, declaration] of Object.entries(operation.arguments)) {
    const wrong = argumentProblem(argument, declaration);
    if (wrong) return `has an argument, ${argument}, which ${wrong}`;
  }
  if (!Array.isArray(facts)) return "has no facts declared";
  const names = new Set<string>();
  for (const fact of facts) {
    if (!isPlainObject(fact) || !hasExactly(fact, ["name", "read"])) return "has a malformed fact";
    if (typeof fact.name !== "string" || !isDeclaredName(fact.name) || names.has(fact.name)) {
      return "has a fact without a name of its own";
    }
    if (typeof fact.read !== "function") return `has a fact, ${fact.name}, that nothing reads`;
    names.add(fact.name);
  }
  const need = needOf({ name, class: given });
  // No request would show them, so nobody would see them.
  if (facts.length > 0 && (need === "nothing" || need === "unlocked")) {
    return "has facts, and asks for no proof";
  }
  return undefined;
}

function argumentProblem(name: string, declaration: unknown): string | undefined {
  if (!isDeclaredName(name)) return "does not have a name of the right form";
  if (!isPlainObject(declaration)) return "is not declared";
  const { secret, technical, ...rest } = declaration;
  if (!hasExactly(rest, ["form"])) return "does not declare exactly its form";
  for (const flag of [secret, technical]) {
    if (flag !== undefined && flag !== true) return "has a wrong mark";
  }
  if (secret && technical) return "is both secret and technical";
  const problem = formProblem(rest.form);
  if (problem) return problem;
  const form = rest.form as Form & { optional?: true };
  if (form.optional) return "is optional, and a request could not say that it is missing";
  const single = form.type === "list" ? form.of : form;
  if (single.type === "object" || single.type === "list")
    return "is not one value, or a list of them";
  if (secret) {
    if (form.type !== "text" && form.type !== "bytes")
      return "is secret, and neither text nor bytes";
    if (form.type === "text" && form.max > MAX_SECRET_LENGTH) return "is a secret without a limit";
  } else if (single.type === "text" && single.max > MAX_ARGUMENT_LENGTH) {
    return `may be longer than ${MAX_ARGUMENT_LENGTH} characters`;
  }
  return undefined;
}

/** The arguments of a message in their declared forms, or a refusal that quotes none of them. */
export function readArguments(operation: Operation, given: Record<string, unknown>): Arguments {
  const declared = Object.entries(operation.arguments);
  for (const [name] of declared) {
    if (!Object.hasOwn(given, name)) {
      throw new Refusal("bad-arguments", `${operation.name} needs the argument ${name}.`);
    }
  }
  if (!hasExactly(given, Object.keys(operation.arguments))) {
    throw new Refusal("bad-arguments", `${operation.name} was given an argument it does not have.`);
  }
  const values = new Map<string, Value>();
  for (const [name, { form }] of declared) {
    const value = takeForm(form, given[name]);
    // A request has one pair for each value, so it could not show an empty list.
    if (value === undefined || (Array.isArray(value) && value.length === 0)) {
      throw new Refusal(
        "bad-arguments",
        `The argument ${name} of ${operation.name} does not have its form.`,
      );
    }
    values.set(name, value);
  }
  return new Arguments(values);
}

/** The values of the secret arguments, which no answer and no line of the log may hold. */
export function secretValues(operation: Operation, args: Arguments): string[] {
  return Object.entries(operation.arguments)
    .filter(([, argument]) => argument.secret)
    .map(([name]) => args.text(name));
}
