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
import type { Secret } from "./secrets.ts";
import type { Services } from "./services.ts";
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
  /** For the log: the arguments with the service, and with the organization or account in it. */
  readonly target?: { readonly service: string; readonly within?: string };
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
  /** When the vault locks if no other proof comes; undefined while it is locked. */
  readonly locksAt: Date | undefined;
  /** The whole seconds left before another proof is looked at, after wrong ones in a row. */
  readonly wait: number;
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
  /** The services' calls, limits and sign-ins, which last as long as the vault is open. */
  readonly services: Services;
  /**
   * Work that goes on after the answer, such as waiting for the browser to come back. It ends when
   * the vault locks. The log says how it ended.
   */
  readonly background: (work: (context: Context) => Promise<void>) => void;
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

/** One name has several declarations when what it takes depends on the service. */
export type Registry = ReadonlyMap<string, readonly Operation[]>;

/**
 * The operations by name. It throws when one lacks something, so the broker does not start: a
 * mistake in a declaration must not become an operation that asks for too little.
 */
export function registry(operations: readonly Operation[]): Registry {
  const byName = new Map<string, Operation[]>();
  for (const operation of operations) {
    const problem = operationProblem(operation);
    if (problem) throw new TypeError(`The operation ${String(operation?.name)} ${problem}.`);
    const earlier = byName.get(operation.name) ?? [];
    if (earlier.some((other) => !toldApart(other, operation))) {
      throw new TypeError(`${operation.name} is declared twice.`);
    }
    if (earlier.some((other) => other.class !== operation.class)) {
      throw new TypeError(`${operation.name} is declared in two classes.`);
    }
    byName.set(operation.name, [...earlier, operation]);
  }
  return byName;
}

/** The arguments with one possible value, such as the service. */
function fixedArguments(operation: Operation): Map<string, string> {
  return new Map(
    Object.entries(operation.arguments).flatMap(([name, { form }]) =>
      form.type === "choice" && form.of.length === 1 ? [[name, form.of[0] as string]] : [],
    ),
  );
}

/** Whether no call could be of both. */
function toldApart(one: Operation, other: Operation): boolean {
  const fixed = fixedArguments(other);
  return [...fixedArguments(one)].some(
    ([name, value]) => fixed.has(name) && fixed.get(name) !== value,
  );
}

/** The declaration that a call is of. A name with several is told by the fixed arguments. */
export function findOperation(
  operations: Registry,
  name: string,
  given: Record<string, unknown>,
): Operation {
  const declared = operations.get(name) ?? [];
  const [only] = declared;
  if (!only) throw new Refusal("unknown-operation", "The broker has no such operation.");
  if (declared.length === 1) return only;
  const found = declared.find((operation) =>
    [...fixedArguments(operation)].every(
      ([argument, value]) => Object.hasOwn(given, argument) && given[argument] === value,
    ),
  );
  if (!found) {
    const names = [...new Set(declared.flatMap((one) => [...fixedArguments(one).keys()]))];
    throw new Refusal("bad-arguments", `${name} has no form for that ${names.join(" and ")}.`);
  }
  return found;
}

/** What the log says that a call is about; undefined for an operation without a service. */
export function targetOf({ target }: Operation, args: Arguments, whole: boolean) {
  if (!target) return undefined;
  const service = args.text(target.service);
  return whole && target.within ? `${service}/${args.text(target.within)}` : service;
}

function operationProblem(operation: unknown): string | undefined {
  if (!isPlainObject(operation)) return "is not declared";
  const { thenLock, target, ...rest } = operation;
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
  const wrongTarget = targetProblem(target, operation.arguments as Operation["arguments"]);
  if (wrongTarget) return wrongTarget;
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

/** The log copies these arguments, so they must be ones that hold no secret. */
function targetProblem(target: unknown, args: Operation["arguments"]): string | undefined {
  if (target === undefined) return undefined;
  if (!isPlainObject(target)) return "has a malformed target";
  const { service, within, ...rest } = target;
  const named = (name: unknown) =>
    typeof name === "string" && Object.hasOwn(args, name) ? args[name] : undefined;
  if (Object.keys(rest).length > 0 || named(service)?.form.type !== "choice") {
    return "has a target that is not a service";
  }
  if (within === undefined) return undefined;
  const inside = named(within);
  return inside && !inside.secret && inside.form.type === "text"
    ? undefined
    : "has a target within something that the log may not hold";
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
  if (["object", "list", "untrusted", "hidden"].includes(single.type)) {
    return "is not one value, or a list of them";
  }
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

/** The secret arguments by their names, which no answer and no line of the log may hold. */
export function secretArguments(operation: Operation, args: Arguments): Secret[] {
  return Object.entries(operation.arguments)
    .filter(([, argument]) => argument.secret)
    .map(([name]) => ({ name, value: args.text(name) }));
}
