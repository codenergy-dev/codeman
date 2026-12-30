import * as net from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { decodeBase64url, encodeBase64url } from "./base64url.ts";
import type { MethodKeys } from "./caller-keys.ts";
import { isPlainObject } from "./canonical.ts";
import { VaultError } from "./errors.ts";
import { LineReader, MAX_ANSWER_BYTES, PROTOCOL } from "./messages.ts";
import { checkDirectory, type Place } from "./place.ts";
import { computeProof } from "./proof.ts";
import { REFUSAL_CODES, Refusal, type RefusalCode } from "./refusal.ts";
import { type ReadRequest, readRequest } from "./request-reader.ts";
import type { Method } from "./vault-file.ts";

/**
 * A caller's connection to a broker that runs, and what it proves on it. Nothing here starts a
 * broker: the CLI of the Mac app, which must not, loads this file and not `client.ts`.
 */

export const RETRY_MS = 25;

/** What a caller needs of a place. It may be unable to see the rest. */
export type Door = Pick<Place, "run" | "socket">;

/** A request that waits for the person: read from the bytes received, which the proof covers. */
export interface ProofRequest {
  readonly bytes: Buffer;
  readonly read: ReadRequest;
}

export type Answer = { readonly result: unknown } | { readonly request: ProofRequest };

/** A connection to a broker that answers before the time ends; undefined when none does. */
export async function connectWithin(
  door: Door,
  patience: number,
  gaveUp: () => boolean = () => false,
): Promise<BrokerConnection | undefined> {
  const deadline = Date.now() + patience;
  for (;;) {
    const connection = await reach(door, deadline);
    if (connection || gaveUp() || Date.now() >= deadline) return connection;
    await sleep(RETRY_MS);
  }
}

/** A connection on which the broker answered; undefined when none does. */
export async function reach(door: Door, deadline: number): Promise<BrokerConnection | undefined> {
  try {
    // What is sent may open the vault, so the way there must be the user's alone.
    checkDirectory(door.run);
  } catch (error) {
    if (error instanceof VaultError && error.code === "missing") return undefined;
    throw error;
  }
  const connection = await BrokerConnection.open(door.socket);
  if (!connection) return undefined;
  const timer = setTimeout(() => connection.close(), Math.max(1, deadline - Date.now()));
  try {
    await connection.ask("status");
    return connection;
  } catch (error) {
    connection.close();
    // It is locking, or ended meanwhile: another one takes its place.
    if (error instanceof Refusal && error.code === "locked") return undefined;
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

interface Pending {
  readonly operation: string;
  readonly resolve: (answer: Answer) => void;
  readonly reject: (error: Error) => void;
}

export class BrokerConnection {
  readonly #socket: net.Socket;
  // Base64url makes a request a third larger than its bytes, still far under an answer's limit.
  readonly #lines = new LineReader(MAX_ANSWER_BYTES);
  readonly #pending = new Map<string, Pending>();
  #last = 0;
  #closed = false;

  constructor(socket: net.Socket) {
    this.#socket = socket;
    socket.on("data", (chunk) => this.#read(chunk));
    socket.on("error", () => {});
    socket.on("close", () => this.#end());
  }

  /** Undefined when nobody listens at the path. */
  static open(path: string): Promise<BrokerConnection | undefined> {
    return new Promise((resolve) => {
      const socket = net.connect(path);
      socket.once("connect", () => {
        socket.removeAllListeners("error");
        resolve(new BrokerConnection(socket));
      });
      socket.once("error", () => resolve(undefined));
    });
  }

  get closed(): boolean {
    return this.#closed;
  }

  /** Asks for an operation. The answer is its result, or a request for a proof. */
  ask(operation: string, args: Record<string, unknown> = {}): Promise<Answer> {
    return this.#send(operation, { op: operation, args });
  }

  /**
   * Answers a request with a proof over the bytes that were received. Only an unlock sends the
   * wrap key, and it is erased here in any case.
   */
  async confirm(request: ProofRequest, method: Method, keys: MethodKeys): Promise<unknown> {
    try {
      const { number, operation } = request.read;
      const answer = await this.#send(operation, {
        confirm: number,
        method,
        proof: encodeBase64url(computeProof(keys.proofKey, request.bytes)),
        ...(operation === "vault.unlock" ? { key: encodeBase64url(keys.wrapKey) } : {}),
      });
      if (!("result" in answer)) throw broken();
      return answer.result;
    } finally {
      keys.wrapKey.fill(0);
    }
  }

  close(): void {
    this.#socket.destroy();
    this.#end();
  }

  #send(operation: string, fields: Record<string, unknown>): Promise<Answer> {
    return new Promise((resolve, reject) => {
      if (this.#closed) return reject(endedError());
      this.#last += 1;
      const id = String(this.#last);
      this.#pending.set(id, { operation, resolve, reject });
      this.#socket.write(`${JSON.stringify({ v: PROTOCOL, id, ...fields })}\n`);
    });
  }

  #read(chunk: Buffer): void {
    const { lines, tooLong } = this.#lines.push(chunk);
    for (const line of lines) this.#answer(line);
    if (tooLong) this.close();
  }

  #answer(line: Buffer): void {
    const message = parsed(line);
    if (message?.v !== PROTOCOL) {
      this.close();
      return;
    }
    const { id, result, request, error } = message;
    // An error without an id is about the connection, so it is for every message on it.
    if (id === null && isPlainObject(error)) {
      const refusal = refusalIn(error);
      for (const { reject } of this.#pending.values()) reject(refusal);
      this.#pending.clear();
      this.close();
      return;
    }
    const pending = this.#pending.get(String(id));
    if (!pending) return;
    this.#pending.delete(String(id));
    if (isPlainObject(error)) pending.reject(refusalIn(error));
    else if (typeof request !== "string") pending.resolve({ result });
    else {
      try {
        pending.resolve({ request: requestIn(request, pending.operation) });
      } catch (cause) {
        pending.reject(cause as Error);
      }
    }
  }

  #end(): void {
    this.#closed = true;
    for (const { reject } of this.#pending.values()) reject(endedError());
    this.#pending.clear();
  }
}

function parsed(line: Buffer): Record<string, unknown> | undefined {
  try {
    const message: unknown = JSON.parse(line.toString("utf8"));
    return isPlainObject(message) ? message : undefined;
  } catch {
    return undefined;
  }
}

/** The request in an answer. One for something else than what was asked is not one to show. */
function requestIn(text: string, operation: string): ProofRequest {
  const bytes = decodeBase64url(text);
  const read = bytes && readRequest(bytes);
  if (read?.operation !== operation) throw broken();
  return { bytes: bytes as Buffer, read };
}

function refusalIn({ code, message }: Record<string, unknown>): Refusal {
  const known = REFUSAL_CODES.includes(code as RefusalCode);
  return new Refusal(known ? (code as RefusalCode) : "failed", String(message));
}

/** A broker ends when it locks, so what it did not answer is refused as locked. */
function endedError(): Refusal {
  return new Refusal("locked", "The broker ended before it answered. The vault is locked.");
}

function broken(): VaultError {
  return new VaultError("bad-input", "The broker answered with something that was not asked.");
}
