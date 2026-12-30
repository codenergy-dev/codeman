import { type ChildProcess, spawn } from "node:child_process";
import { constants } from "node:os";
import { createInterface } from "node:readline";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";

/** A program in a terminal of its own, with a person's hands and eyes. See `terminal.py`. */

export interface TerminalState {
  /** Whether what is typed shows. */
  readonly echo: boolean;
  /** Whether the terminal gives whole lines, as a shell leaves it. */
  readonly lines: boolean;
  /** Everything, to compare. */
  readonly all: string;
}

const SCRIPT = fileURLToPath(new URL("./terminal.py", import.meta.url));
const PATIENCE_MS = 20_000;

export class TestTerminal {
  readonly #child: ChildProcess;
  readonly #states: ((state: TerminalState) => void)[] = [];
  readonly #waiting = new Set<() => void>();
  #seen = 0;
  /** Everything that the terminal showed. */
  screen = "";
  /** The program's exit code, or minus the signal that ended it. */
  code: number | undefined;
  /** How the terminal was before the program. */
  before!: TerminalState;

  constructor(t: TestContext, command: readonly string[], env: Record<string, string> = {}) {
    this.#child = spawn("python3", ["-I", SCRIPT, ...command], {
      env: { PATH: process.env.PATH ?? "", TERM: "xterm", ...env },
      stdio: ["pipe", "pipe", "inherit"],
    });
    t.after(() => this.#child.stdin?.end());
    createInterface({ input: this.#child.stdout as NodeJS.ReadableStream }).on("line", (line) => {
      const message = JSON.parse(line);
      if (message.started) this.before = message.started;
      if (message.output) {
        this.screen += Buffer.from(message.output, "latin1").toString("utf8");
      }
      if (message.ended !== undefined) this.code = message.ended;
      if (message.state) this.#states.shift()?.(message.state);
      for (const look of this.#waiting) look();
    });
  }

  type(text: string): void {
    this.#send({ type: text });
  }

  signal(name: NodeJS.Signals): void {
    this.#send({ signal: constants.signals[name] });
  }

  state(): Promise<TerminalState> {
    return new Promise((resolve) => {
      this.#states.push(resolve);
      this.#send({ state: true });
    });
  }

  /** Waits until a text shows, after what an earlier call waited for. */
  async shows(text: string): Promise<void> {
    await this.#until(() => this.screen.indexOf(text, this.#seen) !== -1, text);
    this.#seen = this.screen.indexOf(text, this.#seen) + text.length;
  }

  /** Waits for a question, and types the answer with Enter. */
  async answers(question: string, answer: string): Promise<void> {
    await this.shows(question);
    this.type(`${answer}\r`);
  }

  async ends(): Promise<number> {
    await this.#until(() => this.code !== undefined, "the end");
    return this.code as number;
  }

  #send(command: object): void {
    this.#child.stdin?.write(`${JSON.stringify(command)}\n`);
  }

  #until(isTrue: () => boolean, what: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#waiting.delete(look);
        reject(new Error(`The terminal never showed ${what}. It has:\n${this.screen}`));
      }, PATIENCE_MS);
      const look = () => {
        if (!isTrue()) return;
        clearTimeout(timer);
        this.#waiting.delete(look);
        resolve();
      };
      this.#waiting.add(look);
      look();
    });
  }
}
