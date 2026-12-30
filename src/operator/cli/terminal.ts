import * as fs from "node:fs";
import * as tty from "node:tty";
import { cancelled, Problem } from "./problem.ts";

/**
 * The person's terminal, `/dev/tty`, whatever the standard input and output are. It is the only
 * place where the CLI reads anything. See
 * docs/operator/security.md#asking-for-the-password-in-a-terminal.
 */

const DEVICE = "/dev/tty";
const { O_NOCTTY, O_NONBLOCK, O_RDONLY, O_RDWR } = fs.constants;
/** More than any password or key has. */
const MOST_BYTES = 8192;

const BACKSPACE = [0x08, 0x7f];
const ENTER = [0x0a, 0x0d];
/** Ctrl+C, Ctrl+D and Ctrl+\, which a terminal without echo gives as bytes. */
const LEAVE = [0x03, 0x04, 0x1c];
const CLEAR = 0x15;

/** The signals that end the CLI, for which the terminal must be put back first. */
const SIGNALS = ["SIGHUP", "SIGINT", "SIGQUIT", "SIGTERM"] as const;

/** What asks a person. Tests give another. */
export interface Person {
  write(text: string): void;
  /** What the person types without seeing it. */
  secret(label: string): Promise<string>;
  /** What the person types and sees. */
  line(label: string): Promise<string>;
}

export class Terminal implements Person {
  readonly #output: number;

  constructor() {
    try {
      this.#output = fs.openSync(DEVICE, O_RDWR | O_NOCTTY);
    } catch {
      throw new Problem(
        "needs-person",
        "This needs you at a terminal. Run the command in a terminal that you opened yourself, or use the Mac app.",
      );
    }
  }

  write(text: string): void {
    fs.writeSync(this.#output, text);
  }

  async secret(label: string): Promise<string> {
    for (;;) {
      const typed = await this.#ask(label, true);
      if (typed === undefined) {
        this.write("\nThat had a key that is not text, such as an arrow. Type it again.\n");
      } else if (typed === "") {
        this.write("\nNothing was typed. Type it, or press Ctrl+C to leave.\n");
      } else {
        this.write("\n");
        return typed;
      }
    }
  }

  line(label: string): Promise<string> {
    return this.#ask(label, false) as Promise<string>;
  }

  /**
   * Discards what was typed before, shows the label, and reads. On every way out, the terminal is
   * as it was: also when the read fails, and when a signal ends the process.
   */
  async #ask(label: string, hidden: boolean): Promise<string | undefined> {
    const input = new tty.ReadStream(fs.openSync(DEVICE, O_RDWR | O_NOCTTY));
    let restored = false;
    const restore = () => {
      if (restored) return;
      restored = true;
      // The lines after the first of a pasted text would go to the shell, which shows them.
      if (input.isRaw) discardTyped();
      input.setRawMode(false);
      input.destroy();
    };
    let onSignal: (signal: NodeJS.Signals) => void = () => {};
    const stopped = new Promise<never>((_, reject) => {
      input.on("error", () => reject(cancelled()));
      onSignal = (signal) => {
        restore();
        // The system's own answer to SIGQUIT is a dump of the memory, where the password may be.
        if (signal === "SIGINT" || signal === "SIGQUIT") return reject(cancelled());
        // Without this listener, the signal does what it does to any program.
        for (const one of SIGNALS) process.removeListener(one, onSignal);
        process.kill(process.pid, signal);
      };
    });
    stopped.catch(() => {});
    for (const signal of SIGNALS) process.on(signal, onSignal);
    try {
      // The echo goes off before anything is shown, and what is there is then readable.
      input.setRawMode(true);
      if (!input.isRaw) throw cancelled();
      discardTyped();
      if (!hidden) input.setRawMode(false);
      this.write(label);
      return await Promise.race([hidden ? readHidden(input) : readVisible(input), stopped]);
    } finally {
      restore();
      for (const signal of SIGNALS) process.removeListener(signal, onSignal);
    }
  }
}

/** Reads away what is waiting. The terminal must be raw, or a line without its end would stay. */
function discardTyped(): void {
  let descriptor: number;
  try {
    descriptor = fs.openSync(DEVICE, O_RDONLY | O_NOCTTY | O_NONBLOCK);
  } catch {
    // The terminal is gone, with what was typed in it.
    return;
  }
  const waste = Buffer.alloc(1024);
  try {
    while (fs.readSync(descriptor, waste) > 0) waste.fill(0);
  } catch {
    // Nothing is left.
  } finally {
    waste.fill(0);
    fs.closeSync(descriptor);
  }
}

/** A line of text without its end. Undefined when a key was pressed that is not text. */
function readHidden(input: tty.ReadStream): Promise<string | undefined> {
  const typed = Buffer.alloc(MOST_BYTES);
  let length = 0;
  let isText = true;
  return new Promise<string | undefined>((resolve, reject) => {
    const end = () => {
      const bytes = typed.subarray(0, length);
      try {
        resolve(isText ? new TextDecoder("utf-8", { fatal: true }).decode(bytes) : undefined);
      } catch {
        resolve(undefined);
      }
    };
    input.on("end", () => reject(cancelled()));
    input.on("data", (chunk: Buffer) => {
      for (const byte of chunk) {
        if (ENTER.includes(byte)) {
          end();
          break;
        }
        if (LEAVE.includes(byte)) {
          reject(cancelled());
          break;
        }
        if (BACKSPACE.includes(byte)) {
          // A character of UTF-8 is its first byte and those that go on from it.
          while (length > 0 && isContinuation(typed[length - 1])) length -= 1;
          length = Math.max(0, length - 1);
        } else if (byte === CLEAR) {
          length = 0;
          isText = true;
        } else if (byte < 0x20 || length === MOST_BYTES) {
          isText = false;
        } else {
          typed[length] = byte;
          length += 1;
        }
      }
      chunk.fill(0);
    });
  }).finally(() => typed.fill(0));
}

function isContinuation(byte: number | undefined): boolean {
  return byte !== undefined && (byte & 0xc0) === 0x80;
}

/** A line as the terminal gives it, which shows and corrects it on its own. */
function readVisible(input: tty.ReadStream): Promise<string> {
  let text = "";
  return new Promise((resolve, reject) => {
    input.setEncoding("utf8");
    input.on("end", () => reject(cancelled()));
    input.on("data", (chunk) => {
      text += chunk;
      const end = text.indexOf("\n");
      if (end !== -1) resolve(text.slice(0, end).trim());
    });
  });
}
