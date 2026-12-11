import { StringDecoder } from "node:string_decoder";

/**
 * The pod's log (decision 26 of the plan for generators): the last lines the gateway's process
 * writes to its standard output and error, its own `[codeman]` lines and those of the engine and
 * the generator servers it passes on, kept in memory for `GET /admin/log`. Each value the gateway
 * holds as a secret is replaced before a line is kept, and the lines are bounded in number and
 * bytes. See docs/inference/pods.md#the-pods-log.
 */

/** The most lines kept: the oldest go first. */
export const LOG_LINES = 5_000;
/** The most bytes the kept lines take, in UTF-8, each with its line break. */
export const LOG_BYTES = 4 * 2 ** 20;
/** A longer line keeps only its start, followed by `CUT`. */
export const LOG_LINE_CHARS = 8_192;
/** What replaces a secret. */
export const REDACTED = "[redacted]";
/** What ends a line that was cut. */
export const CUT = " [cut]";
/** Values shorter than this are never replaced: replacing them would hide common words. */
export const MIN_SECRET = 8;

/**
 * The variables the pod is given whose values are secret: Runpod's pod-scoped key, the admin
 * credential's hash and the nonce it derives from, and any other whose name says it holds a key,
 * a token, a password or a secret, such as one a provider adds.
 */
const SECRET_VARIABLES = ["RUNPOD_API_KEY", "CODEMAN_ADMIN_SHA256", "CODEMAN_NONCE"];
const SECRET_NAME =
  /(?:^|_)(?:API_?KEY|KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIALS?|AUTH)(?:_|$)|^RUNPOD_SECRET_/i;

/** The secret values of the pod's environment. */
export function podSecrets(env: Readonly<Record<string, string | undefined>>): string[] {
  const values = new Set<string>();
  for (const [name, value] of Object.entries(env)) {
    if (value && (SECRET_VARIABLES.includes(name) || SECRET_NAME.test(name))) values.add(value);
  }
  return [...values];
}

export interface PodLogOptions {
  maxLines?: number;
  maxBytes?: number;
  maxLineChars?: number;
  /** Starts each line kept; the time by default. */
  now?: () => Date;
}

/** A stream's line being written: its text so far, and whether it was cut and is skipped. */
interface Pending {
  decoder: StringDecoder;
  text: string;
  skipping: boolean;
}

export class PodLog {
  readonly #maxLines: number;
  readonly #maxBytes: number;
  readonly #maxLineChars: number;
  readonly #now: () => Date;
  /** Longest first, so that a secret holding another is replaced whole. */
  #secrets: string[] = [];
  #lines: string[] = [];
  #bytes = 0;
  readonly #pending = new Map<string, Pending>();

  constructor(secrets: readonly string[] = [], options: PodLogOptions = {}) {
    this.#maxLines = options.maxLines ?? LOG_LINES;
    this.#maxBytes = options.maxBytes ?? LOG_BYTES;
    this.#maxLineChars = options.maxLineChars ?? LOG_LINE_CHARS;
    this.#now = options.now ?? (() => new Date());
    for (const secret of secrets) this.addSecret(secret);
  }

  /** Replaces `value` in every line kept from now on; a short one is ignored. */
  addSecret(value: string | undefined): void {
    if (!value || value.length < MIN_SECRET || this.#secrets.includes(value)) return;
    this.#secrets = [...this.#secrets, value].sort((a, b) => b.length - a.length);
  }

  /** What a stream wrote, as many lines as it ends; the rest waits for its line break. */
  write(stream: string, chunk: string | Uint8Array, encoding?: BufferEncoding): void {
    let pending = this.#pending.get(stream);
    if (!pending) {
      pending = { decoder: new StringDecoder("utf8"), text: "", skipping: false };
      this.#pending.set(stream, pending);
    }
    const text =
      typeof chunk === "string"
        ? encoding && encoding !== "utf8" && encoding !== "utf-8"
          ? Buffer.from(chunk, encoding).toString("utf8")
          : chunk
        : pending.decoder.write(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
    let rest = pending.text + text;
    let end = rest.indexOf("\n");
    while (end >= 0) {
      const line = rest.slice(0, end);
      rest = rest.slice(end + 1);
      if (pending.skipping) pending.skipping = false;
      else this.#keep(line);
      end = rest.indexOf("\n");
    }
    if (pending.skipping) {
      pending.text = "";
      return;
    }
    const longest = this.#secrets[0]?.length ?? 0;
    if (rest.length > this.#maxLineChars + longest) {
      // A progress bar draws its line again after each carriage return: only its last state
      // matters. A secret holds no carriage return, so none is split.
      const redrawn = rest.lastIndexOf("\r");
      if (redrawn >= 0) rest = rest.slice(redrawn + 1);
    }
    if (rest.length > this.#maxLineChars + longest) {
      this.#keep(this.#safeStart(rest), true);
      pending.skipping = true;
      rest = "";
    }
    pending.text = rest;
  }

  /**
   * The lines kept, each ended by a line break, scrubbed again with every secret known now, such
   * as a token first matched after a line was kept.
   */
  text(): string {
    return this.scrub(this.#lines.map((line) => `${line}\n`).join(""));
  }

  /** How many lines are kept. */
  get size(): number {
    return this.#lines.length;
  }

  /** `text` with each secret replaced. */
  scrub(text: string): string {
    let clean = text;
    for (const secret of this.#secrets) clean = clean.split(secret).join(REDACTED);
    return clean;
  }

  /**
   * The start of a line still being written, without a secret it may end with: `text` holds more
   * than the longest secret after the cut, so a secret that starts before the cut ends within it,
   * and the cut moves before it.
   */
  #safeStart(text: string): string {
    const longest = this.#secrets[0]?.length ?? 0;
    let cut = text.length - longest;
    let moved = true;
    while (moved) {
      moved = false;
      for (const secret of this.#secrets) {
        let at = cut > 0 ? text.lastIndexOf(secret, cut - 1) : -1;
        while (at >= 0 && at < cut && at + secret.length > cut) {
          cut = at;
          moved = true;
          at = text.lastIndexOf(secret, cut - 1);
        }
      }
    }
    return text.slice(0, cut);
  }

  /** Keeps a line: its last state after a carriage return, scrubbed, cut, then bounded. */
  #keep(raw: string, cut = false): void {
    let line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    const redrawn = line.lastIndexOf("\r");
    if (redrawn >= 0) line = line.slice(redrawn + 1);
    line = this.scrub(line);
    if (cut || line.length > this.#maxLineChars)
      line = `${line.slice(0, this.#maxLineChars)}${CUT}`;
    line = `${this.#now().toISOString()} ${line}`;
    const bytes = Buffer.byteLength(line, "utf8") + 1;
    if (bytes > this.#maxBytes) return;
    this.#lines.push(line);
    this.#bytes += bytes;
    while (this.#lines.length > this.#maxLines || this.#bytes > this.#maxBytes) {
      const first = this.#lines.shift() as string;
      this.#bytes -= Buffer.byteLength(first, "utf8") + 1;
    }
  }
}

/**
 * Keeps in `log` what is written to `stream`, the process's standard output or error, then writes
 * it as before: the container prints the same.
 */
export function captureOutput(log: PodLog, stream: NodeJS.WriteStream, name: string): void {
  const write = stream.write.bind(stream) as (...args: unknown[]) => boolean;
  stream.write = ((...args: unknown[]): boolean => {
    const [chunk, encoding] = args;
    try {
      if (typeof chunk === "string" || chunk instanceof Uint8Array) {
        log.write(
          name,
          chunk,
          typeof encoding === "string" ? (encoding as BufferEncoding) : undefined,
        );
      }
    } catch {
      // The log never stops what the container prints.
    }
    return write(...args);
  }) as typeof stream.write;
}
