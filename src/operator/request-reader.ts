import { decodeBase64url } from "./base64url.ts";
import { VaultError } from "./errors.ts";

/** What every request starts with, in this order. */
const HEAD = ["vault", "request", "operation", "class", "expires"] as const;

/** A request as an interface reads it, from the bytes that the proof covers. */
export interface ReadRequest {
  readonly vault: string;
  readonly number: string;
  readonly operation: string;
  readonly class: string;
  readonly expires: string;
  /** The arguments and the facts, with their whole names, such as `arg.service`, in order. */
  readonly rest: readonly (readonly [string, string])[];
}

/**
 * Reads the bytes of a request, or throws: it does not guess, skip or fill in anything. The caller
 * still compares it with what it asked for, and refuses a name it does not expect.
 * See docs/operator/security.md#the-request.
 */
export function readRequest(bytes: Uint8Array): ReadRequest {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes));
  } catch {
    throw malformed();
  }
  if (!Array.isArray(value)) throw malformed();
  const pairs = value.map((pair: unknown) => {
    if (!Array.isArray(pair) || pair.length !== 2) throw malformed();
    const [name, text] = pair;
    if (typeof name !== "string" || typeof text !== "string") throw malformed();
    if (!name.isWellFormed() || !text.isWellFormed()) throw malformed();
    return [name, text] as const;
  });
  if (new Set(pairs.map(([name]) => name)).size !== pairs.length) throw malformed();
  if (HEAD.some((name, index) => pairs[index]?.[0] !== name)) throw malformed();
  const [vault, number, operation, ofClass, expires] = pairs
    .slice(0, HEAD.length)
    .map(([, text]) => text) as [string, string, string, string, string];
  if (decodeBase64url(vault)?.length !== 16 || decodeBase64url(number)?.length !== 32) {
    throw malformed();
  }
  const rest = pairs.slice(HEAD.length);
  if (!rest.every(([name]) => /^(?:arg|fact)\./.test(name))) throw malformed();
  return { vault, number, operation, class: ofClass, expires, rest };
}

function malformed(): VaultError {
  return new VaultError("bad-input", "The broker's request does not have the form of one.");
}
