import { generateKeyPairSync } from "node:crypto";

/**
 * Credentials planted in what the broker reads, and the search for them in what it gives. The
 * search is written apart from the broker's, so a mistake of one does not hide in the other.
 */

/** The forms of docs/operator/results.md#what-is-looked-for. */
export const SPELLINGS: Record<string, (value: string) => string> = {
  "as it is": (value) => value,
  "inside JSON": (value) => JSON.stringify({ value }),
  "inside JSON inside JSON": (value) => JSON.stringify(JSON.stringify({ value })),
  "as JSON's numbers": (value) =>
    [...Array(value.length).keys()]
      .map((at) => `\\u${value.charCodeAt(at).toString(16).padStart(4, "0")}`)
      .join(""),
  "percent-encoded": (value) => encodeURIComponent(value),
  "percent-encoded, every byte": (value) =>
    [...Buffer.from(value)].map((byte) => `%${byte.toString(16).padStart(2, "0")}`).join(""),
  hexadecimal: (value) => Buffer.from(value).toString("hex"),
  "upper-case hexadecimal": (value) => Buffer.from(value).toString("hex").toUpperCase(),
  ...Object.fromEntries(
    ["", "a", "ab"].flatMap((before) =>
      (["base64", "base64url"] as const).map((encoding) => [
        `${encoding} after ${before.length} bytes`,
        (value: string) => Buffer.from(`${before}${value} and more`).toString(encoding),
      ]),
    ),
  ),
};

/** What may break a value without hiding it. */
export const SPLITTERS: Record<string, string> = {
  spaces: "  ",
  "a line break": "\r\n    ",
  quotes: `" '\u201c`,
  "a string of a program": '" + "',
  "a list": '", "',
  "a line that goes on": "\\\n",
  "a color": "\x1b[1;31m",
  "a color in one character": "\x9b0m",
  "the title of a window": "\x1b]0;title\x07",
  "no width": "\u200b\u2060\ufeff",
  "another direction": "\u202e\u2066",
  "a tag": "\u{e0041}",
};

export function split(text: string, by: string, each: number): string {
  // Whole characters, since half of one is not text.
  return [...text]
    .map((character, at) => (at > 0 && at % each === 0 ? `${by}${character}` : character))
    .join("");
}

/** Numbers that a seed repeats, to run a failure again. */
export function randomFrom(seed: number): (below: number) => number {
  let state = seed >>> 0;
  return (below) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return Math.floor((((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32) * below);
  };
}

/** The seed of a run, which `PLANTED_SEED` gives again. */
export function newSeed(): number {
  return Number(process.env.PLANTED_SEED ?? Math.floor(Math.random() * 2 ** 32));
}

export const newPem = (): string =>
  generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs1", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  }).privateKey;

const IGNORED =
  /[\s\p{Cc}\p{Default_Ignorable_Code_Point}\p{Bidi_Control}\p{Quotation_Mark}`,+\\]/gu;
const bare = (text: string) => text.replace(IGNORED, "");

/** Whether a text has 16 characters in a row of a secret, in any of the forms, broken or not. */
export function holdsPiece(text: string, secrets: Iterable<string>): boolean {
  const readings = new Set<string>();
  for (const whole of [text, withoutCodes(text)]) {
    const plain = whole
      .replace(/\\+u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)))
      .replace(/\\+[bfnrt]/g, "\n");
    for (const one of [whole, plain, withoutCodes(plain)]) {
      readings.add(bare(one));
      readings.add(bare(withoutPercents(bare(one))));
    }
  }
  const sizes = new Map<number, Set<string>>();
  for (const secret of secrets) {
    for (const [size, piece] of piecesOf(secret)) {
      const known = sizes.get(size) ?? new Set();
      sizes.set(size, known.add(piece));
    }
  }
  for (const reading of readings) {
    for (const [size, pieces] of sizes) {
      for (let at = 0; at + size <= reading.length; at += 1) {
        if (pieces.has(reading.slice(at, at + size))) return true;
      }
    }
  }
  return false;
}

const known = new Map<string, [number, string][]>();

function piecesOf(secret: string): [number, string][] {
  const before = known.get(secret);
  if (before) return before;
  // Every key has the same first and last line, which are not looked for.
  const text = secret.replace(/-----(?:BEGIN|END) [A-Z ]+-----/g, "");
  const spelled: [number, string][] = [[16, bare(text)]];
  const bytes = Buffer.from(text);
  spelled.push([32, bytes.toString("hex")], [32, bytes.toString("hex").toUpperCase()]);
  for (const before of [0, 1, 2]) {
    const encoded = Buffer.concat([Buffer.alloc(before), bytes]).toString("base64");
    // The characters at both ends depend on what is around the value.
    const inner = encoded.replace(/=+$/, "").slice(before === 0 ? 0 : before + 1, -1);
    spelled.push([22, bare(inner)], [22, inner.replaceAll("+", "-").replaceAll("/", "_")]);
  }
  const pieces = spelled.flatMap(([size, from]) =>
    Array.from(
      { length: Math.max(0, from.length - size + 1) },
      (_, at) => [size, from.slice(at, at + size)] as [number, string],
    ),
  );
  known.set(secret, pieces);
  return pieces;
}

function withoutCodes(text: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: terminal codes are what it finds.
  return text.replace(/(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "");
}

function withoutPercents(text: string): string {
  return text.replace(/(?:%[0-9a-fA-F]{2})+/g, (run) =>
    Buffer.from(run.replaceAll("%", ""), "hex").toString("utf8"),
  );
}
