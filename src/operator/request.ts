import { createHash, randomBytes } from "node:crypto";
import { encodeBase64url } from "./base64url.ts";
import { drawn } from "./credential-formats.ts";
import type { Arguments, Operation } from "./operations.ts";

/** How long a person has to answer a request. */
export const REQUEST_LIFE_MS = 2 * 60_000;
export const MAX_REQUEST_BYTES = 16 * 1024;
export const REQUEST_NUMBER_BYTES = 32;

export function newRequestNumber(): string {
  return drawn(() => encodeBase64url(randomBytes(REQUEST_NUMBER_BYTES)), String);
}

export interface RequestContent {
  readonly vault: string;
  readonly number: string;
  readonly operation: Operation;
  readonly expires: Date;
  readonly args: Arguments;
  /** The values of the operation's facts, in their order. */
  readonly facts: readonly string[];
}

/**
 * The bytes a proof covers: a list of pairs of strings, in one order. Only the broker calls this,
 * once for each request; an interface reads the bytes it gets, and never writes them.
 * See docs/operator/security.md#the-request.
 */
export function requestBytes(content: RequestContent): Buffer {
  const { vault, number, operation, expires, args, facts } = content;
  const pairs: [string, string][] = [
    ["vault", vault],
    ["request", number],
    ["operation", operation.name],
    ["class", operation.class],
    ["expires", expires.toISOString().replace(/\.\d+/, "")],
  ];
  for (const [name, { secret }] of Object.entries(operation.arguments)) {
    const value = args.get(name);
    if (secret) {
      const text = args.text(name);
      pairs.push([`arg.${name}.length`, String([...text].length)]);
      pairs.push([`arg.${name}.sha256`, secretDigest(text)]);
    } else if (Array.isArray(value)) {
      for (const [index, item] of value.entries()) {
        pairs.push([`arg.${name}.${index + 1}`, String(item)]);
      }
    } else {
      pairs.push([`arg.${name}`, String(value)]);
    }
  }
  for (const [index, { name }] of operation.facts.entries()) {
    pairs.push([`fact.${name}`, facts[index] as string]);
  }
  return Buffer.from(JSON.stringify(pairs), "utf8");
}

/** What stands for a secret argument: the SHA-256 of its text as it was sent, in UTF-8. */
export function secretDigest(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("base64url");
}
