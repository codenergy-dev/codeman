import assert from "node:assert/strict";
import { encodeBase64url } from "../operator/base64url.ts";
import { passwordKeys } from "../operator/caller-keys.ts";
import { COMMANDS } from "../operator/cli/commands.ts";
import { CLONE } from "../operator/cli/home.ts";
import { runCli } from "../operator/cli/run.ts";
import type { Connection, System } from "../operator/cli/session.ts";
import type { Person } from "../operator/cli/terminal.ts";
import type { Answer, ProofRequest } from "../operator/connection.ts";
import { KDF_BOUNDS, type Kdf, newKdf } from "../operator/kdf.ts";
import { computeProof } from "../operator/proof.ts";
import { Refusal, type RefusalCode } from "../operator/refusal.ts";
import { readRequest } from "../operator/request-reader.ts";
import { openVault, readVaultHeader, type VaultContents } from "../operator/vault.ts";
import type { Message, TestBroker, TestCaller } from "./operator.ts";

/** The CLI in the test's own process, with a person who answers from a list and no terminal. */

export const PASSWORD = "planted password of the test";

/** The parameters of the least memory that the vault takes, so that the tests are quick. */
export const quickKdf = (): Kdf => ({ ...newKdf(), memory: KDF_BOUNDS.memory[0] });

/** Gives the vault of a test's broker, which is unlocked, a password that can be typed. */
export async function setPassword(broker: TestBroker, caller: TestCaller): Promise<void> {
  const { vault } = (await caller.ask("status")).result as { vault: string };
  const kdf = quickKdf();
  const { wrapKey, proofKey } = await passwordKeys(PASSWORD, kdf, vault);
  const args = {
    "kdf-memory": kdf.memory,
    "kdf-passes": kdf.passes,
    "kdf-lanes": kdf.lanes,
    "kdf-salt": kdf.salt,
    "wrap-key": encodeBase64url(wrapKey),
    "proof-key": encodeBase64url(proofKey.export()),
  };
  const { error } = await caller.run("vault.change-password", args, broker.password.given());
  if (error) throw new Error(error.message);
}

/** What is in the file of a vault with that password, read as another process would. */
export async function stored({ place }: TestBroker): Promise<VaultContents> {
  const header = readVaultHeader(place);
  if (!header) throw new Error("There is no vault.");
  const { wrapKey } = await passwordKeys(PASSWORD, header.keys[0].kdf, header.vault);
  return openVault(place, "password", wrapKey).contents;
}

/** A text on one line, whatever the width it was broken for. */
export const flat = (text: string): string => text.replace(/\s+/g, " ");

/** What the CLI has of a connection, straight to a broker of the test. */
export class DirectConnection implements Connection {
  readonly #caller: TestCaller;
  /** Changes the bytes of a request on their way. */
  readonly #change: (bytes: Buffer) => Buffer;
  closed = false;
  /** The confirmations that were sent. */
  readonly confirmed: { bytes: Buffer; operation: string }[] = [];

  constructor(caller: TestCaller, change: (bytes: Buffer) => Buffer = (bytes) => bytes) {
    this.#caller = caller;
    this.#change = change;
  }

  async ask(operation: string, args: Record<string, unknown> = {}): Promise<Answer> {
    const answer = answered(await this.#caller.ask(operation, args));
    if (answer.request === undefined) return { result: answer.result };
    const bytes = this.#change(Buffer.from(answer.request, "base64url"));
    return { request: { bytes, read: readRequest(bytes) } };
  }

  async confirm(
    { bytes, read }: ProofRequest,
    method: "password" | "touch-id",
    { wrapKey, proofKey }: Parameters<Connection["confirm"]>[2],
  ) {
    this.confirmed.push({ bytes, operation: read.operation });
    const { result } = answered(
      await this.#caller.message({
        confirm: read.number,
        method,
        proof: encodeBase64url(computeProof(proofKey, bytes)),
        ...(read.operation === "vault.unlock" ? { key: encodeBase64url(wrapKey) } : {}),
      }),
    );
    return result;
  }

  close(): void {
    this.closed = true;
  }
}

function answered(message: Message): Message {
  if (message.error) {
    throw new Refusal(message.error.code as RefusalCode, message.error.message);
  }
  return message;
}

/** Answers each question with the next text of a list, and keeps what was shown. */
export class TestPerson implements Person {
  readonly #answers: string[];
  screen = "";
  /** The questions, in order. What was typed without showing is marked. */
  readonly asked: string[] = [];

  constructor(answers: readonly string[]) {
    this.#answers = [...answers];
  }

  write(text: string): void {
    this.screen += text;
  }

  async secret(label: string): Promise<string> {
    return this.#answer(`${label}(hidden)`);
  }

  async line(label: string): Promise<string> {
    return this.#answer(label);
  }

  #answer(label: string): string {
    this.asked.push(label);
    this.screen += `${label}\n`;
    const answer = this.#answers.shift();
    if (answer === undefined) throw new Error(`Nobody expected the question: ${label}`);
    return answer;
  }
}

export interface Ran {
  readonly code: number;
  readonly out: string;
  readonly errors: string;
  readonly person: TestPerson;
  /** The one line that `--json` gives. */
  // biome-ignore lint/suspicious/noExplicitAny: a test reads what it expects to be there.
  readonly json: any;
}

/** Runs a command line of the CLI, with what the person types. */
export async function runWith(
  connect: () => Connection | Promise<Connection>,
  args: readonly string[],
  answers: readonly string[] = [],
  more: Partial<System> = {},
  { isTTY = false, commands = COMMANDS } = {},
): Promise<Ran> {
  const person = new TestPerson(answers);
  let out = "";
  let errors = "";
  const code = await runCli(
    args,
    {
      home: CLONE,
      environment: { NO_COLOR: "1" },
      connect: async () => connect(),
      directory: "/the/vault",
      person: () => person,
      openAddress: () => false,
      newKdf: quickKdf,
      // A wait that no test expected would never end.
      pause: async () => assert.fail("The CLI waits for something."),
      ...more,
    },
    { write: (text) => (out += text) },
    { write: (text) => (errors += text), isTTY },
    commands,
  );
  const json = args.includes("--json") ? JSON.parse(out) : undefined;
  return { code, out, errors, person, json };
}
