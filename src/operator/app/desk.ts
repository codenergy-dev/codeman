import { join } from "node:path";
import { decodeBase64url, encodeBase64url } from "../base64url.ts";
import { newPasswordArguments, passwordKeys } from "../caller-keys.ts";
import type { Status } from "../cli/session.ts";
import { type BrokerConnection, connectWithin, type ProofRequest } from "../connection.ts";
import { VaultError } from "../errors.ts";
import type { Kdf } from "../kdf.ts";
import { isUnderRecommended, passwordProblem } from "../password.ts";
import type { Place } from "../place.ts";
import { Refusal } from "../refusal.ts";
import { shownRequest, texts } from "../sentences.ts";
import { newVaultId } from "../vault.ts";
import { type AnswerCode, AppProblem } from "./problems.ts";

/**
 * What the person does in the app's window that a broker must agree to. It turns a password into
 * keys, and answers the broker with proofs. It keeps no password and no key made from one: only
 * those of a new password, while the person confirms the change.
 * See docs/operator/mac-app.md#where-the-password-goes.
 */

const PATIENCE_MS = 5_000;
/** The refusals after which the person may answer a new request for the same thing. */
const AGAIN: readonly AnswerCode[] = ["not-confirmed", "expired", "changed", "slow-down"];

type Args = Readonly<Record<string, unknown>>;

/** What waits for the person's answer. At most one thing does. */
interface Waiting {
  readonly operation: string;
  readonly args: Args;
  readonly connection: BrokerConnection;
  readonly vault: string;
  readonly kdf: Kdf;
  /** Undefined once it was answered. */
  request: ProofRequest | undefined;
}

export class Desk {
  readonly #place: Place;
  readonly #newKdf: () => Kdf;
  #waiting: Waiting | undefined;

  constructor(place: Place, newKdf: () => Kdf) {
    this.#place = place;
    this.#newKdf = newKdf;
  }

  /** Makes the vault, which stays locked. */
  async create(password: string, acceptsShort: boolean): Promise<object> {
    checkNew(password, acceptsShort);
    return this.#with(async (connection) => {
      if ((await statusOf(connection)).state !== "missing") {
        throw new AppProblem("exists", "There is a vault already.");
      }
      const vault = newVaultId();
      const args = await newPasswordArguments(password, this.#newKdf(), vault);
      await resultOf(connection, "vault.create", { vault, ...args });
      return {};
    });
  }

  /** Moves the vault aside, and says where. The person typed the word for it in the window. */
  async reset(): Promise<{ path: string }> {
    this.cancel();
    return this.#with(async (connection) => {
      const { file } = (await resultOf(connection, "vault.reset")) as { file: string };
      return { path: join(this.#place.directory, file) };
    });
  }

  /** Asks to open the vault. What it gives are the bytes that a proof will cover, in base64url. */
  unlock(): Promise<string> {
    return this.#ask("vault.unlock", () => ({}));
  }

  /** Asks to change the password. The person confirms it with the current one. */
  changePassword(password: string, acceptsShort: boolean): Promise<string> {
    checkNew(password, acceptsShort);
    return this.#ask("vault.change-password", (vault) =>
      newPasswordArguments(password, this.#newKdf(), vault),
    );
  }

  /** A new request for what was being confirmed, after one that was spent or is too old. */
  again(): Promise<string> {
    const { operation, args } = this.#need();
    return this.#ask(operation, () => args);
  }

  /** Forgets what waits. The end of its connection drops the broker's request. */
  cancel(): void {
    this.#waiting?.connection.close();
    this.#waiting = undefined;
  }

  /**
   * Answers the request with a proof. `shown` are the bytes that the window read and showed, and
   * they must be the broker's own: the proof is made over those.
   */
  async confirm(shown: string, password: string): Promise<object> {
    const waiting = this.#need();
    const { request, connection, kdf, vault } = waiting;
    if (!request) throw new AppProblem("expired", "The request was answered.");
    if (!decodeBase64url(shown)?.equals(request.bytes)) throw different();
    waiting.request = undefined;
    let sent = false;
    try {
      const keys = await passwordKeys(password, kdf, vault);
      if (connection.closed) throw new Refusal("locked", "The vault is locked.");
      sent = true;
      const result = await connection.confirm(request, "password", keys);
      this.cancel();
      return result as object;
    } catch (error) {
      const code = error instanceof Refusal ? error.code : undefined;
      if (code === undefined || !AGAIN.includes(code)) this.cancel();
      if (code === "locked" && sent) {
        throw new AppProblem("unanswered", "The broker ended before it answered.");
      }
      throw error;
    }
  }

  /** The seconds that the broker lets no password be tried, after wrong ones in a row. */
  async wait(): Promise<number> {
    try {
      return await this.#with(async (connection) => (await statusOf(connection)).wait ?? 0);
    } catch {
      // The broker still refuses what comes too early, and says so.
      return 0;
    }
  }

  async #ask(operation: string, argsFor: (vault: string) => Args | Promise<Args>): Promise<string> {
    this.cancel();
    const connection = await connected(this.#place);
    try {
      const { state, vault = "", kdf } = await statusOf(connection);
      if (!kdf) {
        throw state === "missing"
          ? new AppProblem("missing", "There is no vault yet.")
          : new AppProblem("failed", "The vault cannot be used.");
      }
      const args = await argsFor(vault);
      const answer = await connection.ask(operation, args);
      if (!("request" in answer)) throw different();
      const { request } = answer;
      try {
        // The window reads the same bytes, but knows nothing of the keys made here.
        shownRequest(request.read, { vault, operation, args });
      } catch (error) {
        throw error instanceof VaultError ? different() : error;
      }
      this.#waiting = { operation, args, connection, vault, kdf, request };
      return encodeBase64url(request.bytes);
    } catch (error) {
      connection.close();
      throw error;
    }
  }

  #need(): Waiting {
    if (!this.#waiting) throw new AppProblem("expired", "Nothing waits to be confirmed.");
    return this.#waiting;
  }

  async #with<Result>(use: (connection: BrokerConnection) => Promise<Result>): Promise<Result> {
    const connection = await connected(this.#place);
    try {
      return await use(connection);
    } finally {
      connection.close();
    }
  }
}

/** A connection to the broker, once one answers. */
export async function connected(place: Place): Promise<BrokerConnection> {
  const connection = await connectWithin(place, PATIENCE_MS);
  if (!connection) throw new AppProblem("busy", "No broker answers yet.");
  return connection;
}

/** The rules of docs/operator/vault.md#the-password, for a password that the person chose. */
function checkNew(password: string, acceptsShort: boolean): void {
  const problem = passwordProblem(password);
  if (problem) throw new AppProblem(problem.code, problem.message);
  if (isUnderRecommended(password) && !acceptsShort) {
    throw new AppProblem("short-password", texts["short-password"].en);
  }
}

async function resultOf(
  connection: BrokerConnection,
  operation: string,
  args: Record<string, unknown> = {},
): Promise<unknown> {
  const answer = await connection.ask(operation, args);
  if (!("result" in answer)) throw different();
  return answer.result;
}

const statusOf = async (connection: BrokerConnection) =>
  (await resultOf(connection, "status")) as Status;

const different = () =>
  new AppProblem("different", "What came to be confirmed is not what was asked.");
