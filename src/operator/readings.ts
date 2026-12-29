/**
 * The ways to read a text in which a credential may be: broken by spaces, quotes or terminal
 * codes, inside JSON, or in percent-encoding. Each keeps where every character came from, so what
 * is found in a reading can be replaced in the text. See docs/operator/results.md#what-is-looked-for.
 *
 * Every pass here goes over the text once, whatever it holds: a service chooses the text, and the
 * broker is one process.
 */

/** A text without the characters that the search ignores. */
export interface Reading {
  readonly units: Uint16Array;
  /** Where in the text each unit starts, and where it ends. */
  readonly starts: Uint32Array;
  readonly ends: Uint32Array;
  readonly length: number;
}

const IGNORED =
  /[\p{White_Space}\p{Cc}\p{Default_Ignorable_Code_Point}\p{Bidi_Control}\p{Quotation_Mark}`,+\\]/gu;
/** For each unit of UTF-16, 1 when the search ignores it. */
const ignored = new Uint8Array(0x10000);
// All at once, since the broker does this as it starts.
const everyUnit = Buffer.from(Uint16Array.from(ignored, (_, unit) => unit).buffer);
for (const { index } of everyUnit.toString("utf16le").matchAll(IGNORED)) ignored[index] = 1;

const BACKSLASH = 0x5c;
const PERCENT = 0x25;
const ESCAPE = 0x1b;
const NEWLINE = 0x0a;

/** The characters without width that take two units, such as the tags at U+E0000. */
function isIgnoredPair(high: number, low: number): boolean {
  const code = (high - 0xd800) * 0x400 + (low - 0xdc00) + 0x10000;
  return (
    (code >= 0xe0000 && code <= 0xe0fff) ||
    (code >= 0x1bca0 && code <= 0x1bca3) ||
    (code >= 0x1d173 && code <= 0x1d17a)
  );
}
const isHigh = (unit: number) => unit >= 0xd800 && unit <= 0xdbff;
const isLow = (unit: number) => unit >= 0xdc00 && unit <= 0xdfff;

class Writer implements Reading {
  readonly units: Uint16Array;
  readonly starts: Uint32Array;
  readonly ends: Uint32Array;
  length = 0;

  constructor(most: number) {
    this.units = new Uint16Array(most);
    this.starts = new Uint32Array(most);
    this.ends = new Uint32Array(most);
  }

  push(unit: number, start: number, end: number): void {
    this.units[this.length] = unit;
    this.starts[this.length] = start;
    this.ends[this.length] = end;
    this.length += 1;
  }
}

/** The readings of a text, the plain one first. The others only when the text has what they undo. */
export function* readings(text: string): Generator<Reading> {
  const plain = squeezed(text);
  yield* withPercents(plain);
  // biome-ignore lint/suspicious/noControlCharactersInRegex: terminal codes are what it finds.
  if (/[\x1b\x80-\x9f]/.test(text)) yield* withPercents(squeezed(text, { codes: true }));
  if (text.includes("\\")) {
    const { units, starts, ends, length } = withoutEscapes(text);
    const inside = Buffer.from(units.buffer, 0, length * 2).toString("utf16le");
    yield* withPercents(squeezed(inside, { codes: true, starts, ends }));
  }
}

/** A text in the form in which the search compares it, and where each unit was. */
export function squeezed(
  text: string,
  {
    codes = false,
    starts,
    ends,
  }: {
    /** Whether whole terminal codes are left out, and not only the character that starts them. */
    codes?: boolean;
    /** For a text that was read from another: where its units are in that one. */
    starts?: Uint32Array;
    ends?: Uint32Array;
  } = {},
): Reading {
  const written = new Writer(text.length);
  for (let at = 0; at < text.length; at += 1) {
    const unit = text.charCodeAt(at);
    if (ignored[unit]) {
      if (codes) at = codeEnd(text, at) - 1;
      continue;
    }
    if (isHigh(unit) && isLow(text.charCodeAt(at + 1))) {
      if (isIgnoredPair(unit, text.charCodeAt(at + 1))) {
        at += 1;
        continue;
      }
    }
    written.push(unit, starts?.[at] ?? at, ends?.[at] ?? at + 1);
  }
  return written;
}

function* withPercents(reading: Reading): Generator<Reading> {
  yield reading;
  const { units, length } = reading;
  // `subarray`, since the end of the array was never written.
  if (units.subarray(0, length).includes(PERCENT)) yield withoutPercents(reading);
}

/**
 * Where the terminal code that starts at an index ends; the next index when none does. A code that
 * holds text, such as the title of a window, counts only when it ends, and holds no other.
 */
export function codeEnd(text: string, at: number): number {
  const first = text.charCodeAt(at);
  if (first !== ESCAPE && !(first >= 0x80 && first <= 0x9f)) return at + 1;
  // Each two-character code from `ESC @` to `ESC _` has a form of one character, from U+0080.
  const [kind, after] =
    first === ESCAPE ? [text.charCodeAt(at + 1), at + 2] : [first - 0x40, at + 1];
  const skip = (from: number, least: number, most: number) => {
    let end = from;
    while (text.charCodeAt(end) >= least && text.charCodeAt(end) <= most) end += 1;
    return end;
  };
  switch (kind) {
    case 0x5b: {
      // `ESC [`, parameters, and one letter.
      const end = skip(skip(after, 0x30, 0x3f), 0x20, 0x2f);
      const last = text.charCodeAt(end);
      return last >= 0x40 && last <= 0x7e ? end + 1 : at + 1;
    }
    case 0x50: // P
    case 0x58: // X
    case 0x5d: // ]
    case 0x5e: // ^
    case 0x5f: {
      // `ESC ]` and the like, a text, and a bell or `ESC \`.
      let end = after;
      for (; end < text.length; end += 1) {
        const unit = text.charCodeAt(end);
        if (unit === 0x07 || unit === 0x9c) return end + 1;
        if (unit === ESCAPE) return text.charCodeAt(end + 1) === BACKSLASH ? end + 2 : at + 1;
        // Another code starts here, or another text. Going on would read the same part many times.
        if ((unit >= 0x80 && unit <= 0x9f) || unit >= BETWEEN_GROUPS) break;
      }
      return at + 1;
    }
    default: {
      if (first !== ESCAPE) return at + 1;
      // Such as `ESC ( B`, which chooses a set of characters.
      const end = skip(at + 1, 0x20, 0x2f);
      const last = text.charCodeAt(end);
      return last >= 0x30 && last <= 0x7e ? end + 1 : at + 1;
    }
  }
}

/** What separates texts that are searched together. Neither is a character of any text. */
export const BETWEEN_TEXTS = 0xffff;
export const BETWEEN_GROUPS = 0xfffe;

/** A text as JSON reads it, however many times it was put inside JSON: that only adds backslashes. */
function withoutEscapes(text: string): Reading {
  const written = new Writer(text.length);
  for (let at = 0; at < text.length; ) {
    let next = at;
    while (text.charCodeAt(next) === BACKSLASH) next += 1;
    if (next > at) {
      const kind = text[next];
      if (kind === "u") {
        const unit = hexAt(text, next + 1, 4);
        if (unit !== undefined) {
          written.push(unit, at, next + 5);
          at = next + 5;
          continue;
        }
      } else if (kind !== undefined && "bfnrt".includes(kind)) {
        written.push(NEWLINE, at, next + 1);
        at = next + 1;
        continue;
      }
      at = next;
      if (at === text.length) break;
    }
    written.push(text.charCodeAt(at), at, at + 1);
    at += 1;
  }
  return written;
}

function hexAt(text: string, at: number, digits: number): number | undefined {
  let value = 0;
  for (let index = at; index < at + digits; index += 1) {
    const digit = hexDigit(text.charCodeAt(index));
    if (digit === undefined) return undefined;
    value = value * 16 + digit;
  }
  return value;
}

function hexDigit(unit: number): number | undefined {
  if (unit >= 0x30 && unit <= 0x39) return unit - 0x30;
  const lower = unit | 0x20;
  return lower >= 0x61 && lower <= 0x66 ? lower - 0x57 : undefined;
}

/** A reading with its percent-encoding undone, whichever characters were encoded. */
function withoutPercents({ units, starts, ends, length }: Reading): Reading {
  const written = new Writer(length);
  const byteAt = (at: number): number | undefined => {
    if (at + 2 >= length || units[at] !== PERCENT) return undefined;
    const high = hexDigit(units[at + 1] as number);
    const low = hexDigit(units[at + 2] as number);
    return high === undefined || low === undefined ? undefined : high * 16 + low;
  };
  for (let at = 0; at < length; ) {
    const byte = byteAt(at);
    if (byte === undefined) {
      written.push(units[at] as number, starts[at] as number, ends[at] as number);
      at += 1;
      continue;
    }
    // The bytes of one character in UTF-8, or this one alone.
    const more = byte >= 0xf0 ? 3 : byte >= 0xe0 ? 2 : byte >= 0xc0 ? 1 : 0;
    let code = more === 0 ? byte : byte & (0x3f >> more);
    let read = 1;
    for (; read <= more; read += 1) {
      const next = byteAt(at + read * 3);
      if (next === undefined || next >> 6 !== 2) break;
      code = code * 64 + (next & 0x3f);
    }
    if (read <= more || code > 0x10ffff) [code, read] = [byte, 1];
    const start = starts[at] as number;
    const end = ends[at + read * 3 - 1] as number;
    const character = String.fromCodePoint(code);
    for (let index = 0; index < character.length; index += 1) {
      const unit = character.charCodeAt(index);
      if (!ignored[unit]) written.push(unit, start, end);
    }
    at += read * 3;
  }
  return written;
}
