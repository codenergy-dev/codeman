import { encodeBase64url } from "../base64url.ts";
import { type MethodKeys, passwordKeys } from "../caller-keys.ts";
import type { BrokerConnection } from "../connection.ts";
import type { Kdf } from "../kdf.ts";
import { isUnderRecommended, passwordProblem } from "../password.ts";
import { Refusal } from "../refusal.ts";
import { refusedVariable } from "../self-check.ts";
import { type Shown, sentenceOf, shownRequest, shownText, texts } from "../sentences.ts";
import type { Home } from "./home.ts";
import {
  bullets,
  type Environment,
  indented,
  type Style,
  sections,
  styleFor,
  table,
} from "./output.ts";
import { Problem } from "./problem.ts";
import type { Person } from "./terminal.ts";

export type Connection = Pick<BrokerConnection, "ask" | "confirm" | "close" | "closed">;

/** What the CLI has of the computer. `main.ts` gives the real one, and tests another. */
export interface System {
  readonly home: Home;
  readonly environment: Environment;
  readonly connect: () => Promise<Connection>;
  /** Where the vault is, to say it. */
  readonly directory: string;
  /** Opens the terminal, or throws `needs-person`. */
  readonly person: () => Person;
  /** Opens an address in the browser. False when the person has to do it. */
  readonly openAddress: (address: string) => boolean;
  readonly newKdf: () => Kdf;
  readonly pause: (ms: number) => Promise<void>;
}

export interface Status {
  readonly state: "missing" | "locked" | "unlocked" | "unusable";
  readonly problem?: string;
  readonly vault?: string;
  readonly generation?: number;
  readonly kdf?: Kdf;
  readonly methods?: readonly string[];
  readonly dumps: boolean;
}

type Args = Readonly<Record<string, unknown>>;

/** How many times a confirmation is asked again before the command gives up. */
const TRIES = 3;
/** How long the CLI of the Mac app waits for the person to unlock the vault in the app. */
const UNLOCK_MS = 2 * 60_000;
const LOOK_MS = 1_000;
/** The refusals after which the person may look at a new request, and what they read. */
const AGAIN: Readonly<Record<string, string>> = {
  "not-confirmed": "That is not the vault's password. Try again.",
  expired: "More than two minutes passed, so the request is gone. This is a new one.",
  changed: "Something changed meanwhile. Look at it again.",
};

/** One command's talk with the broker and with the person. */
export class Session {
  readonly system: System;
  /** For what the person reads in the terminal. */
  readonly style: Style;
  /** Says something at once, where a person reads it; undefined when nobody does. */
  readonly #say: ((text: string) => void) | undefined;
  #connection: Connection | undefined;
  #person: Person | undefined;

  constructor(system: System, say?: (text: string) => void) {
    this.system = system;
    this.#say = say;
    this.style = styleFor(true, system.environment);
  }

  close(): void {
    this.#connection?.close();
  }

  /**
   * The person at the terminal. Nothing is asked of them when the environment may have changed
   * this process. See docs/operator/broker.md#environment.
   */
  needPerson(): Person {
    if (this.#person) return this.#person;
    const variable = refusedVariable(this.system.environment);
    if (variable) {
      throw new Problem(
        "unsafe-environment",
        `Codeman does not ask for a password while the variable ${shownText(variable)} is set, since it can change this program. Start Codeman with src/operator/cli/codeman, which leaves it out.`,
      );
    }
    this.#person = this.system.person();
    return this.#person;
  }

  get person(): Person {
    return this.needPerson();
  }

  /** The result of an operation that needs no proof. */
  async result<Result>(operation: string, args: Args = {}): Promise<Result> {
    const answer = await (await this.#reach()).ask(operation, args);
    if (!("result" in answer)) throw unexpected();
    return answer.result as Result;
  }

  async status(): Promise<Status> {
    try {
      return await this.result<Status>("status");
    } catch (error) {
      // The broker closes a connection that nobody uses, perhaps right now. Another one answers.
      if (!(error instanceof Refusal && error.code === "locked")) throw error;
      return this.result<Status>("status");
    }
  }

  /** Makes sure that the vault is open, which may take the person's password. */
  async open(): Promise<void> {
    const { home } = this.system;
    const { state, problem = "" } = await this.status();
    if (state === "missing") {
      throw new Problem("failed", `There is no vault yet. ${home.create}`);
    }
    if (state === "unusable") throw new Problem("failed", unusable(problem, home));
    if (state === "unlocked") return;
    if (home.name === "app") return this.#waitForUnlock();
    try {
      this.needPerson();
    } catch (error) {
      if (!(error instanceof Problem && error.code === "needs-person")) throw error;
      throw new Problem(
        "needs-person",
        "The vault is locked. Unlock it in a terminal that you opened yourself, with: codeman vault unlock",
      );
    }
    await this.unlock();
  }

  /**
   * Watches whether the vault opens. It asks the app for nothing: a window that opened on the
   * request of a program would teach people to trust any that appears.
   */
  async #waitForUnlock(): Promise<void> {
    const { home, pause } = this.system;
    const locked = `The vault is locked. ${home.unlock}`;
    if (!this.#say) throw new Problem("needs-person", `${locked} Then run this again.`);
    this.#say(`${locked} Waiting for up to 2 minutes.`);
    const since = performance.now();
    for (let looks = UNLOCK_MS / LOOK_MS; looks > 0; looks -= 1) {
      await pause(LOOK_MS);
      if ((await this.status()).state === "unlocked") return;
      if (performance.now() - since >= UNLOCK_MS) break;
    }
    throw new Problem("needs-person", "Nobody unlocked the vault in 2 minutes. Run this again.");
  }

  /** The result of a safe read, once the vault is open. */
  async read<Result>(operation: string, args: Args): Promise<Result> {
    await this.open();
    return this.result<Result>(operation, args);
  }

  async unlock(): Promise<{ generation: number; older: boolean }> {
    const result = await this.confirm<{ generation: number; older: boolean }>("vault.unlock");
    if (result.older) {
      const text =
        "Codeman's log knows a later version of this vault, so its file may come from a backup. If you did not restore one, look at what is connected with `codeman connect --check`.";
      this.person.write(`${this.style.warning("Warning:")} ${indented(text, 0)}\n`);
    }
    return result;
  }

  /**
   * An operation that needs a proof. The person reads what the broker's own bytes say, after they
   * were compared with what was asked, and types the password for this one operation. Its keys
   * are used once and dropped: the next operation asks again.
   */
  async confirm<Result>(operation: string, args: Args = {}): Promise<Result> {
    const { person } = this;
    sentenceOf({ operation, args });
    for (let tries = 1; ; tries += 1) {
      if (operation !== "vault.unlock") await this.open();
      const { vault = "", kdf } = await this.status();
      if (!kdf) throw new Problem("failed", "There is no vault to open. See: codeman status");
      let sent = false;
      try {
        const connection = await this.#reach();
        const answer = await connection.ask(operation, args);
        if (!("request" in answer)) throw unexpected();
        const shown = shownRequest(answer.request.read, { vault, operation, args });
        person.write(this.#confirmation(shown));
        const keys = await passwordKeys(await person.secret("Vault password: "), kdf, vault);
        if (connection.closed) throw new Refusal("expired", "The request is gone.");
        sent = true;
        return (await connection.confirm(answer.request, "password", keys)) as Result;
      } catch (error) {
        if (!(error instanceof Refusal)) throw error;
        if (error.code === "locked" && sent) {
          throw new Problem(
            "failed",
            "The broker ended before it answered, so this may have run or not. See: codeman log",
          );
        }
        // Its message has the name of the argument, and never what was given.
        const argument = /^The argument ([a-z-]+) of/.exec(error.message)?.[1];
        if (error.code === "bad-arguments" && argument) {
          throw new Problem("usage", `What was given with --${argument} is not one. Check it.`);
        }
        const why = error.code === "locked" ? "The vault locked meanwhile." : AGAIN[error.code];
        if (!why || tries === TRIES) throw error;
        person.write(`${this.style.problem(why)}\n`);
      }
    }
  }

  /** A new password, typed twice, with the advice of docs/operator/vault.md#the-password. */
  async newPassword(): Promise<string> {
    const { person, style } = this;
    person.write(
      `\n${style.title("Choose the vault's password")}\n${bullets([
        texts["choose-password"].en,
        texts["no-recovery"].en,
      ])}\n\n`,
    );
    for (;;) {
      const password = await person.secret("New password: ");
      const problem = passwordProblem(password);
      if (problem) {
        person.write(`${problem.message} Choose another.\n`);
        continue;
      }
      if (isUnderRecommended(password)) {
        person.write(`${style.warning(texts["short-password"].en)}\n`);
        const answer = await person.line("Keep it anyway? [y/N] ");
        if (!/^y(?:es)?$/i.test(answer)) continue;
      }
      if ((await person.secret("The same password again: ")) === password) return password;
      person.write("The two are not the same. Start again.\n");
    }
  }

  /** The arguments that give the broker a new password's keys, and not the password. */
  async newPasswordArguments(vault: string): Promise<Record<string, string | number>> {
    const password = await this.newPassword();
    const kdf = this.system.newKdf();
    const keys = await passwordKeys(password, kdf, vault);
    return {
      "kdf-memory": kdf.memory,
      "kdf-passes": kdf.passes,
      "kdf-lanes": kdf.lanes,
      "kdf-salt": kdf.salt,
      ...keyArguments(keys),
    };
  }

  /** A connection that is open. The broker ends one that nobody used for a minute. */
  async #reach(): Promise<Connection> {
    if (!this.#connection || this.#connection.closed) {
      this.#connection = await this.system.connect();
    }
    return this.#connection;
  }

  #confirmation({ title, rows, notes }: Shown): string {
    const text = sections(
      `${this.style.title(title)}${rows.length > 0 ? `\n${table(rows)}` : ""}`,
      notes.length > 0 ? bullets(notes) : undefined,
      texts.ending.en,
    );
    return `\n${text}\n`;
  }
}

function keyArguments({ wrapKey, proofKey }: MethodKeys): Record<string, string> {
  const proof = proofKey.export();
  try {
    return { "wrap-key": encodeBase64url(wrapKey), "proof-key": encodeBase64url(proof) };
  } finally {
    wrapKey.fill(0);
    proof.fill(0);
  }
}

/** What to do about a file that the broker cannot open. It says why in its own words. */
export function unusable(problem: string, { reset }: Home): string {
  return `${shownText(problem)} ${reset}`;
}

const unexpected = () =>
  new Problem("failed", "The broker answered with something that was not asked.");
