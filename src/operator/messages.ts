import { decodeBase64url } from "./base64url.ts";
import { hasExactly, isPlainObject } from "./canonical.ts";
import { PROOF_KEY_BYTES } from "./proof.ts";
import type { RefusalCode } from "./refusal.ts";
import { REQUEST_NUMBER_BYTES } from "./request.ts";
import type { Method } from "./vault-file.ts";

/** One JSON object per line, each way. See docs/operator/broker.md#messages. */

export const PROTOCOL = 1;
export const MAX_LINE_BYTES = 64 * 1024;
export const MAX_ANSWER_BYTES = 1024 * 1024;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const NEWLINE = 0x0a;

export interface OperationMessage {
  readonly kind: "operation";
  readonly id: string;
  readonly op: string;
  readonly args: Record<string, unknown>;
}

export interface ConfirmationMessage {
  readonly kind: "confirmation";
  readonly id: string;
  /** The request's number. */
  readonly confirm: string;
  readonly method: Method;
  readonly proof: Buffer;
  /** The wrap key, for an unlock. Whoever takes it erases it. */
  readonly key: Buffer | undefined;
}

/** A line that is not a message. `id` is the caller's when it can be read. */
export interface BadMessage {
  readonly kind: "bad";
  readonly id: string | null;
  /** Whether it is not even a JSON object, so what follows it cannot be trusted either. */
  readonly fatal: boolean;
  readonly why: string;
}

/** What the broker answers, but `v` and `id`. */
export type AnswerBody =
  | { readonly result: unknown }
  | { readonly request: string }
  | { readonly error: { readonly code: RefusalCode; readonly message: string } };

/** Reads a line from a caller. It throws nothing, and quotes nothing. */
export function readMessage(line: Buffer): OperationMessage | ConfirmationMessage | BadMessage {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(line));
  } catch {
    return { kind: "bad", id: null, fatal: true, why: "A line is not JSON in UTF-8." };
  }
  if (!isPlainObject(value)) {
    return { kind: "bad", id: null, fatal: true, why: "A line is not a JSON object." };
  }
  const id = typeof value.id === "string" && ID.test(value.id) ? value.id : null;
  const bad = (why: string): BadMessage => ({ kind: "bad", id, fatal: false, why });
  if (value.v !== PROTOCOL) return bad(`This broker speaks version ${PROTOCOL} of the protocol.`);
  if (id === null) return bad("A message has no id of 1 to 64 letters, digits, - or _.");
  if (Object.hasOwn(value, "op")) {
    const { op, args } = value;
    if (!hasExactly(value, ["v", "id", "op", "args"]) || typeof op !== "string") {
      return bad("An operation has exactly v, id, op and args.");
    }
    if (!isPlainObject(args)) return bad("The arguments are not an object.");
    return { kind: "operation", id, op, args };
  }
  const { confirm, method, proof, key } = value;
  const fields = ["v", "id", "confirm", "method", "proof"];
  if (!hasExactly(value, fields) && !hasExactly(value, [...fields, "key"])) {
    return bad("A message is not an operation, nor a confirmation with exactly its fields.");
  }
  if (method !== "password" && method !== "touch-id") return bad("The method is unknown.");
  const proofBytes = bytesOf(proof, PROOF_KEY_BYTES);
  const keyBytes = bytesOf(key, PROOF_KEY_BYTES);
  if (!bytesOf(confirm, REQUEST_NUMBER_BYTES) || !proofBytes || ("key" in value && !keyBytes)) {
    return bad("A confirmation has its number, proof and key as 32 bytes each, in base64url.");
  }
  return {
    kind: "confirmation",
    id,
    confirm: confirm as string,
    method,
    proof: proofBytes,
    key: keyBytes,
  };
}

/** The line of an answer, with its end. */
export function answerLine(id: string | null, body: AnswerBody): string {
  return `${JSON.stringify({ v: PROTOCOL, id, ...body })}\n`;
}

function bytesOf(value: unknown, length: number): Buffer | undefined {
  const bytes = typeof value === "string" ? decodeBase64url(value) : undefined;
  return bytes?.length === length ? bytes : undefined;
}

/** Cuts what arrives into lines, and holds no more than one line that has not ended. */
export class LineReader {
  readonly #limit: number;
  #parts: Buffer[] = [];
  #length = 0;

  constructor(limit: number) {
    this.#limit = limit;
  }

  /** Whether a line began and did not end. */
  get unfinished(): boolean {
    return this.#length > 0;
  }

  /** The lines that end in a chunk, without their ends, and whether one passed the limit. */
  push(chunk: Buffer): { lines: Buffer[]; tooLong: boolean } {
    const lines: Buffer[] = [];
    for (let at = 0; at < chunk.length; ) {
      const end = chunk.indexOf(NEWLINE, at);
      const part = chunk.subarray(at, end === -1 ? chunk.length : end);
      if (this.#length + part.length > this.#limit) return { lines, tooLong: true };
      this.#parts.push(part);
      this.#length += part.length;
      if (end === -1) break;
      lines.push(this.#parts.length === 1 ? part : Buffer.concat(this.#parts));
      this.#parts = [];
      this.#length = 0;
      at = end + 1;
    }
    return { lines, tooLong: false };
  }
}
