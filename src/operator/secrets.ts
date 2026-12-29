import { createPrivateKey, randomInt } from "node:crypto";
import { decodeBase64url } from "./base64url.ts";
import { type Reading, readings, squeezed } from "./readings.ts";

/**
 * Finding the vault's values in what leaves the broker: whole or in pieces, broken or encoded. See
 * docs/operator/results.md#values-of-the-vault.
 */

/** A value that must not leave, with the name that takes its place. */
export interface Secret {
  readonly name: string;
  readonly value: string;
}

/** A part of a text, up to `end` and without it. */
export interface Range {
  readonly start: number;
  readonly end: number;
}

export interface Found extends Range {
  readonly name: string;
}

/** The least characters in a row of a value that are looked for. */
export const PIECE_LENGTH = 16;
/** What 16 bytes make at least, whatever comes before them, in hexadecimal and in base64. */
const HEX_PIECE = 32;
const BASE64_PIECE = 20;
/** The least of a piece that is left without the characters that the search ignores. */
const LEAST_LEFT = 12;
/** The search looks for this many units in a row, then compares what is around them. */
const GRAM = 8;
/** The most comparisons in one text, some ten times what a real one takes. Past them, it fails. */
const MOST_STEPS = 60_000_000;

/** One spelling of a value, as a reading would have it. */
interface Pattern {
  readonly name: string;
  readonly reading: Reading;
  /** How many characters of this spelling a piece has, the ignored ones included. */
  readonly least: number;
  /** The units of the reading, and the characters it was made from. */
  readonly size: number;
  readonly characters: number;
}

/**
 * The values to look for, and where their parts are. A search goes over the text once for each of
 * its readings, however many values there are: at each place, a hash says whether 8 units there
 * are also in a value. Values are only added, since those already replaced still must not leave.
 */
export class SecretIndex {
  readonly #values = new Set<string>();
  readonly #patterns: Pattern[] = [];
  /** For each entry: its hash, its pattern, its place there, and the next entry of its slot. */
  #entries = new Int32Array(4 * 256);
  #count = 0;
  /** The last entry of each slot, plus one. */
  #slots = new Int32Array(4096);
  /** Drawn for each index, so that nobody can write a text whose hashes are all known here. */
  readonly #factor = randomInt(1, 2 ** 30) * 2 + 1;
  readonly #leaving = power(this.#factor, GRAM);

  add({ name, value }: Secret): void {
    if (this.#values.has(value)) return;
    this.#values.add(value);
    for (const [text, least] of spellings(value)) this.#addPattern(name, text, least);
  }

  /** The parts of a text that hold a value or a piece of one, in order and apart. */
  find(text: string): Found[] {
    if (this.#count === 0 || text.length < LEAST_LEFT) return [];
    const found: Found[] = [];
    let steps = 0;
    for (const reading of readings(text)) steps = this.#search(reading, found, steps);
    return merged(found);
  }

  holds(text: string): boolean {
    return this.find(text).length > 0;
  }

  #search({ units, starts, ends, length }: Reading, found: Found[], before: number): number {
    const factor = this.#factor;
    const leaving = this.#leaving;
    const slots = this.#slots;
    const mask = slots.length - 1;
    let steps = before;
    let hash = 0;
    for (let at = 0; at < length; at += 1) {
      hash = (Math.imul(hash, factor) + (units[at] as number)) | 0;
      if (at >= GRAM) hash = (hash - Math.imul(units[at - GRAM] as number, leaving)) | 0;
      let entry = slots[(hash ^ (hash >>> 15)) & mask] as number;
      if (entry === 0 || at < GRAM - 1) continue;
      for (; entry !== 0; entry = this.#entries[entry * 4 - 1] as number) {
        steps += 1;
        if (this.#entries[entry * 4 - 4] !== hash) continue;
        const pattern = this.#patterns[this.#entries[entry * 4 - 3] as number] as Pattern;
        const place = this.#entries[entry * 4 - 2] as number;
        const { units: own } = pattern.reading;
        // As far as a piece goes on each side: the next entries of the value see what is beyond.
        const first = Math.max(0, place - pattern.least);
        const last = Math.min(pattern.size, place + GRAM + pattern.least);
        const shift = at - GRAM + 1 - place;
        let from = place + GRAM;
        while (from > first && from + shift > 0 && own[from - 1] === units[from - 1 + shift]) {
          from -= 1;
        }
        let to = place + GRAM;
        while (to < last && to + shift < length && own[to] === units[to + shift]) to += 1;
        steps += to - from;
        if (from <= place && isPiece(pattern, from, to)) {
          found.push({
            start: starts[from + shift] as number,
            end: ends[to - 1 + shift] as number,
            name: pattern.name,
          });
        }
      }
      if (steps > MOST_STEPS) throw new Error("A text takes too long to search.");
    }
    return steps;
  }

  #addPattern(name: string, text: string, least: number): void {
    const reading = squeezed(text);
    const pattern = { name, reading, least, size: reading.length, characters: text.length };
    const step = leastLeft(pattern) - GRAM + 1;
    const index = this.#patterns.push(pattern) - 1;
    // Any piece has one of these inside it.
    for (let place = 0; place + GRAM <= pattern.size; place += step) {
      let hash = 0;
      for (let at = place; at < place + GRAM; at += 1) {
        hash = (Math.imul(hash, this.#factor) + (reading.units[at] as number)) | 0;
      }
      this.#addEntry(hash, index, place);
    }
  }

  #addEntry(hash: number, pattern: number, place: number): void {
    if (this.#count * 4 >= this.#slots.length) this.#grow();
    const slot = (hash ^ (hash >>> 15)) & (this.#slots.length - 1);
    // Tokens of one kind start alike. Without this, that start would be compared with each.
    for (let entry = this.#slots[slot] as number; entry !== 0; ) {
      const [known, other, there, next] = this.#entries.subarray(entry * 4 - 4, entry * 4);
      if (known === hash && this.#isAlike(pattern, place, other as number, there as number)) return;
      entry = next as number;
    }
    if (this.#count * 4 === this.#entries.length) this.#entries = longer(this.#entries);
    this.#entries.set([hash, pattern, place, this.#slots[slot] as number], this.#count * 4);
    this.#count += 1;
    this.#slots[slot] = this.#count;
  }

  /** Whether a search would find the same at both places, except for the name. */
  #isAlike(one: number, at: number, other: number, there: number): boolean {
    const a = this.#patterns[one] as Pattern;
    const b = this.#patterns[other] as Pattern;
    if (a.least !== b.least) return false;
    for (let by = -a.least; by < GRAM + a.least; by += 1) {
      const inA = at + by >= 0 && at + by < a.size;
      const inB = there + by >= 0 && there + by < b.size;
      if (inA !== inB) return false;
      if (inA && a.reading.units[at + by] !== b.reading.units[there + by]) return false;
    }
    return true;
  }

  #grow(): void {
    this.#slots = new Int32Array(this.#slots.length * 4);
    for (let entry = 1; entry <= this.#count; entry += 1) {
      const hash = this.#entries[entry * 4 - 4] as number;
      const slot = (hash ^ (hash >>> 15)) & (this.#slots.length - 1);
      this.#entries[entry * 4 - 1] = this.#slots[slot] as number;
      this.#slots[slot] = entry;
    }
  }
}

/**
 * Whether a part of a spelling is as long as a piece, with the ignored characters that it had. Those
 * at its two ends count too, since a text may or may not have them.
 */
function isPiece({ reading, least, size, characters }: Pattern, from: number, to: number): boolean {
  if (to - from < LEAST_LEFT) return false;
  const start = from === 0 ? 0 : (reading.ends[from - 1] as number);
  const end = to === size ? characters : (reading.starts[to] as number);
  return end - start >= least;
}

/** The fewest units that a piece of a spelling leaves, but never fewer than are looked for. */
function leastLeft({ reading: { starts }, least, size, characters }: Pattern): number {
  let fewest = least;
  for (let start = 0, from = 0, to = 0; start + least <= characters; start += 1) {
    while (from < size && (starts[from] as number) < start) from += 1;
    while (to < size && (starts[to] as number) < start + least) to += 1;
    fewest = Math.min(fewest, to - from);
  }
  return Math.max(LEAST_LEFT, fewest);
}

function power(base: number, exponent: number): number {
  let value = 1;
  for (let count = 0; count < exponent; count += 1) value = Math.imul(value, base);
  return value;
}

function longer(entries: Int32Array<ArrayBuffer>): Int32Array<ArrayBuffer> {
  const next = new Int32Array(entries.length * 2);
  next.set(entries);
  return next;
}

/** In order, with those that overlap made one, which keeps the first name. */
function merged(found: Found[]): Found[] {
  const inOrder = found.sort((one, other) => one.start - other.start || other.end - one.end);
  const apart: { start: number; end: number; name: string }[] = [];
  for (const { start, end, name } of inOrder) {
    const last = apart.at(-1);
    if (last && start < last.end) last.end = Math.max(last.end, end);
    else apart.push({ start, end, name });
  }
  return apart;
}

/** How a value may be written, each with how many characters 16 of the value take there. */
function* spellings(value: string): Generator<[text: string, least: number]> {
  const numbers = secretNumbers(value);
  // The lines of a private key, without the first and the last one, which every key shares.
  const text = value.replace(/-----(?:BEGIN|END) [A-Z0-9 ]{1,60}-----/g, "\n");
  yield [text, PIECE_LENGTH];
  for (const bytes of [Buffer.from(text, "utf8"), ...numbers]) {
    const hex = bytes.toString("hex");
    yield [hex, HEX_PIECE];
    yield [hex.toUpperCase(), HEX_PIECE];
    for (const spelling of new Set(base64Spellings(bytes))) yield [spelling, BASE64_PIECE];
  }
}

/** The numbers that make a private key; none for any other value. */
function secretNumbers(value: string): Buffer[] {
  // The vault's own key is its number alone, 32 bytes in base64url.
  const bytes = decodeBase64url(value);
  if (bytes?.length === 32) return [bytes];
  if (!value.includes("PRIVATE KEY-----")) return [];
  try {
    const jwk = createPrivateKey(value).export({ format: "jwk" });
    return (["d", "p", "q", "dp", "dq", "qi"] as const).flatMap((name) => {
      const number = jwk[name];
      return typeof number === "string" ? [Buffer.from(number, "base64url")] : [];
    });
  } catch {
    // One that Node.js cannot read is still looked for as text.
    return [];
  }
}

/**
 * The last look at what leaves the broker, once it was cleaned: whether a text holds a whole
 * secret, as it is or in another spelling. It shares nothing with the index above, so a mistake
 * there does not hide itself.
 */
export function holdsSecret(text: string, secrets: readonly string[]): boolean {
  if (secrets.length === 0) return false;
  const lower = text.toLowerCase();
  const bare = withoutBackslashes(text);
  return secrets.some((secret) => {
    if (secret.length < PIECE_LENGTH) return false;
    const bytes = Buffer.from(secret, "utf8");
    return (
      text.includes(secret) ||
      // JSON inside JSON only adds backslashes, however deep it is.
      bare.includes(withoutBackslashes(JSON.stringify(secret).slice(1, -1))) ||
      text.includes(encodeURIComponent(secret)) ||
      lower.includes(bytes.toString("hex")) ||
      base64Spellings(bytes).some((spelling) => text.includes(spelling))
    );
  });
}

function withoutBackslashes(text: string): string {
  return text.replaceAll("\\", "");
}

/**
 * Base64 depends on where the value starts in what was encoded, so there are three results. The
 * characters at each end also depend on its neighbours, and are left out.
 */
function base64Spellings(bytes: Buffer): string[] {
  return [0, 1, 2].flatMap((before) => {
    const encoded = Buffer.concat([Buffer.alloc(before), bytes]).toString("base64url");
    const whole = encoded.slice(
      Math.ceil((before * 8) / 6),
      Math.floor(((before + bytes.length) * 8) / 6),
    );
    return [whole, whole.replaceAll("-", "+").replaceAll("_", "/")];
  });
}
