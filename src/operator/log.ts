import * as fs from "node:fs";
import { join } from "node:path";
import type { Clock } from "./clock.ts";
import { VaultError } from "./errors.ts";
import { type Fields, takeFields } from "./forms.ts";
import { ensureDirectory, type Place, placeProblem, userId } from "./place.ts";

/** What the broker keeps of each call. See docs/operator/results.md#the-log. */

const CURRENT = "broker.jsonl";
/** How many older files are kept, besides the current one. */
const OLDER = 4;
export const MAX_LOG_BYTES = 5 * 1024 * 1024;
/** Calls that repeat, with the same outcome, have one line for each of these. */
const REPEAT_MS = 60_000;
/** The most lines that `log` returns. */
export const RECENT_LINES = 500;

export type Outcome = "done" | "refused" | "not-confirmed" | "expired" | "cancelled" | "failed";

export interface LogEntry {
  time: string;
  event: "operation" | "unlock" | "lock" | "wrong-proof" | "start" | "end";
  operation?: string | undefined;
  class?: string | undefined;
  /** The service, with the organization or account when a proof was accepted for it. */
  target?: string | undefined;
  /** Missing on the line that a confirmed operation leaves as it starts. */
  outcome?: Outcome | undefined;
  method?: string | undefined;
  code?: string | undefined;
  /** In milliseconds. */
  duration?: number | undefined;
  generation?: number | undefined;
  /** How many more calls the line stands for, when it stands for several. */
  count?: number | undefined;
}

/** What `protection.ts` puts in the place of a credential, also in a line. */
const PLACEHOLDER = /\[(?:credential|vault: [a-z0-9.-]{1,64})\]/.source;
const WORD = {
  type: "text",
  max: 200,
  pattern: new RegExp(`(?:[A-Za-z]|${PLACEHOLDER})(?:[A-Za-z0-9_.-]|${PLACEHOLDER})*`),
} as const;
const TARGET = {
  type: "text",
  max: 300,
  pattern: new RegExp(`[a-z][a-z0-9-]*(?:/(?:[A-Za-z0-9._-]|${PLACEHOLDER})+)*`),
} as const;
const COUNT = { type: "integer", least: 0, most: Number.MAX_SAFE_INTEGER } as const;

/** The form of a line, for who reads the file: any program of the user can write to it. */
export const LOG_FIELDS: Fields = {
  time: { type: "text", max: 24, pattern: /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/ },
  event: {
    type: "choice",
    of: ["operation", "unlock", "lock", "wrong-proof", "start", "end"],
  },
  operation: { ...WORD, optional: true },
  class: { ...WORD, optional: true },
  target: { ...TARGET, optional: true },
  outcome: {
    type: "choice",
    of: ["done", "refused", "not-confirmed", "expired", "cancelled", "failed"],
    optional: true,
  },
  method: { ...WORD, optional: true },
  code: { ...WORD, optional: true },
  duration: { ...COUNT, optional: true },
  generation: { ...COUNT, optional: true },
  count: { ...COUNT, optional: true },
};

/** The calls to the file system, which tests replace to make the log fail. */
export type LogFiles = Pick<
  typeof fs,
  "closeSync" | "fstatSync" | "openSync" | "readFileSync" | "renameSync" | "writeSync"
>;

const { O_APPEND, O_CREAT, O_NOFOLLOW, O_NONBLOCK, O_RDONLY, O_WRONLY } = fs.constants;

export class Log {
  readonly #place: Place;
  readonly #clock: Clock;
  readonly #files: LogFiles;
  /** Calls that may repeat, whose line was written less than a minute ago. */
  readonly #repeats = new Map<string, { entry: LogEntry; since: number; count: number }>();
  /** Whether the last line may have no end, after a write that failed halfway. */
  #broken = false;

  constructor(place: Place, clock: Clock, files: LogFiles = fs) {
    this.#place = place;
    this.#clock = clock;
    this.#files = files;
  }

  /** Whether a line could be written now. A disk that is full shows only when writing. */
  writable(): boolean {
    try {
      this.#files.closeSync(this.#open());
      return true;
    } catch {
      return false;
    }
  }

  /** Writes a line. False when it was not written. */
  write(entry: Omit<LogEntry, "time">): boolean {
    const line = { time: new Date(this.#clock.wall()).toISOString(), ...entry };
    const bytes = Buffer.from(`${this.#broken ? "\n" : ""}${JSON.stringify(line)}\n`, "utf8");
    let descriptor: number;
    try {
      descriptor = this.#open(bytes.length);
    } catch {
      return false;
    }
    try {
      for (let at = 0; at < bytes.length; ) {
        at += this.#files.writeSync(descriptor, bytes, at, bytes.length - at);
        this.#broken = at < bytes.length;
      }
      return true;
    } catch {
      this.#broken = true;
      return false;
    } finally {
      this.#files.closeSync(descriptor);
    }
  }

  /**
   * Writes a call that any program can repeat without a proof, or counts it when the same one was
   * written less than a minute ago. So repeating it does not push the rest of the log out.
   */
  writeRepeated(entry: Omit<LogEntry, "time">): boolean {
    this.flushRepeats();
    const key = `${entry.operation} ${entry.target} ${entry.outcome} ${entry.code}`;
    const earlier = this.#repeats.get(key);
    if (earlier) {
      earlier.count += 1;
      return true;
    }
    if (!this.write(entry)) return false;
    const { duration: _, ...same } = entry;
    this.#repeats.set(key, {
      entry: same as LogEntry,
      since: this.#clock.monotonic(),
      count: 0,
    });
    return true;
  }

  /** Writes the counts of the calls whose minute ended, or all of them when the broker ends. */
  flushRepeats(all = false): void {
    for (const [key, { entry, since, count }] of this.#repeats) {
      if (!all && this.#clock.monotonic() - since < REPEAT_MS) continue;
      this.#repeats.delete(key);
      if (count > 0) this.write({ ...entry, count });
    }
  }

  /** The latest lines, the last one first. A line without the form of one is skipped. */
  recent(limit: number = RECENT_LINES): LogEntry[] {
    const entries: LogEntry[] = [];
    for (const entry of this.#backwards()) {
      if (entries.push(entry) === limit) break;
    }
    return entries;
  }

  /** The generation of the vault that the log saw last; undefined when it saw none. */
  lastGeneration(): number | undefined {
    for (const { generation } of this.#backwards('"generation":')) {
      if (generation !== undefined) return generation;
    }
    return undefined;
  }

  *#backwards(having = ""): Generator<LogEntry> {
    for (let index = 0; index <= OLDER; index += 1) {
      const lines = this.#read(index).split("\n");
      for (let at = lines.length - 1; at >= 0; at -= 1) {
        const line = lines[at] as string;
        if (line === "" || !line.includes(having)) continue;
        let value: unknown;
        try {
          value = JSON.parse(line);
        } catch {
          continue;
        }
        const entry = takeFields(LOG_FIELDS, value);
        if (entry) yield entry as unknown as LogEntry;
      }
    }
  }

  #path(index: number): string {
    return join(this.#place.log, index === 0 ? CURRENT : `broker.${index}.jsonl`);
  }

  /** The text of a file of the log; empty when there is none that is the user's alone. */
  #read(index: number): string {
    let descriptor: number;
    try {
      descriptor = this.#files.openSync(this.#path(index), O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    } catch {
      return "";
    }
    try {
      const stats = this.#files.fstatSync(descriptor);
      // Another program may have made it larger than the broker ever does.
      if (placeProblem(stats, "file", "", userId()) || stats.size > 2 * MAX_LOG_BYTES) return "";
      return this.#files.readFileSync(descriptor, "utf8");
    } catch {
      return "";
    } finally {
      this.#files.closeSync(descriptor);
    }
  }

  /** The current file, opened to add to it, after moving a full one away. */
  #open(adding = 0): number {
    ensureDirectory(this.#place.log);
    const flags = O_WRONLY | O_APPEND | O_CREAT | O_NOFOLLOW | O_NONBLOCK;
    for (;;) {
      const path = this.#path(0);
      const descriptor = this.#files.openSync(path, flags, 0o600);
      try {
        const stats = this.#files.fstatSync(descriptor);
        const problem = placeProblem(stats, "file", path, userId());
        if (problem) throw new VaultError("unsafe-place", problem);
        if (stats.size === 0 || stats.size + adding <= MAX_LOG_BYTES) return descriptor;
        this.#moveOn();
      } catch (error) {
        this.#files.closeSync(descriptor);
        throw error;
      }
      this.#files.closeSync(descriptor);
    }
  }

  /** Each file takes the next number, and the last one is replaced. */
  #moveOn(): void {
    for (let index = OLDER - 1; index >= 0; index -= 1) {
      try {
        this.#files.renameSync(this.#path(index), this.#path(index + 1));
      } catch (error) {
        if ((error as { code?: unknown }).code !== "ENOENT") throw error;
      }
    }
  }
}
