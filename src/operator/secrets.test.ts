import assert from "node:assert/strict";
import { createPrivateKey, randomBytes } from "node:crypto";
import { test } from "node:test";
import {
  holdsPiece,
  newPem,
  newSeed,
  randomFrom,
  SPELLINGS,
  SPLITTERS,
  split,
} from "../testing/planted.ts";
import { PIECE_LENGTH, type Secret, SecretIndex } from "./secrets.ts";

const indexOf = (...secrets: Secret[]) => {
  const index = new SecretIndex();
  for (const secret of secrets) index.add(secret);
  return index;
};

/** The text with what was found in it replaced by its name. */
function cleaned(index: SecretIndex, text: string): string {
  let result = "";
  let from = 0;
  for (const { start, end, name } of index.find(text)) {
    result += `${text.slice(from, start)}[${name}]`;
    from = end;
  }
  return result + text.slice(from);
}

/** Credentials with the characters that each spelling changes. */
const VALUES: Record<string, string> = {
  token: `ghu_${randomBytes(27).toString("base64url")}`,
  key: `sk-or-v1-${randomBytes(32).toString("hex")}`,
  symbols: 'planted/"é+?>~\\of,a`strange\u{1f511}%41service=="',
  // One with at most 2, since a piece must keep 12 characters that the search does not ignore.
  base64: Array.from({ length: 1000 }, () => randomBytes(48).toString("base64")).find(
    (value) => /\+/.test(value) && !/\+.*\+.*\+/.test(value),
  ) as string,
};

test("R-3: a value is found in every form, broken or not, and in the middle of a text", () => {
  for (const [name, value] of Object.entries(VALUES)) {
    const index = indexOf({ name, value });
    for (const [spelling, spell] of Object.entries(SPELLINGS)) {
      const text = `before <<${spell(value)}>> after`;
      const result = cleaned(index, text);
      assert.match(result, new RegExp(`^before <<.*\\[${name}\\].*>> after$`, "s"), spelling);
      assert.ok(!holdsPiece(result, [value]), `${name}, ${spelling}: ${result}`);
      // 5 is the harder one: it falls inside `%2F`, and inside each four characters of base64.
      for (const [splitter, by] of Object.entries(SPLITTERS)) {
        // What stands for one character of JSON is not a place where a line can break.
        if (spelling.includes("JSON")) continue;
        for (const each of [1, 5, 16]) {
          const broken = cleaned(index, `before <<${split(spell(value), by, each)}>> after`);
          const about = `${name}, ${spelling}, ${splitter} each ${each}`;
          assert.ok(broken.startsWith("before <<") && broken.endsWith(">> after"), about);
          assert.ok(!holdsPiece(broken, [value]), about);
        }
      }
    }
  }
});

test("R-3: a broken value is found inside JSON too, where each break has another spelling", () => {
  const { token = "" } = VALUES;
  const index = indexOf({ name: "token", value: token });
  for (const [splitter, by] of Object.entries(SPLITTERS)) {
    let text = split(token, by, 7);
    for (let depth = 1; depth <= 3; depth += 1) {
      text = JSON.stringify({ text });
      const result = cleaned(index, text);
      assert.ok(result.includes("[token]"), `${splitter}, ${depth} deep`);
      assert.ok(!holdsPiece(result, [token]), `${splitter}, ${depth} deep`);
    }
  }
});

test("R-4: any 16 characters in a row are found, and never 15", () => {
  for (const name of ["token", "key", "base64"]) {
    const value = VALUES[name] as string;
    const index = indexOf({ name, value });
    for (let at = 0; at + PIECE_LENGTH <= value.length; at += 1) {
      const piece = value.slice(at, at + PIECE_LENGTH);
      // A `+` at one end may stay: alone, it says nothing.
      const only = new RegExp(`^a <(?:\\+|%2b)*\\[${name}\\](?:\\+|%2b)*> b$`);
      assert.match(cleaned(index, `a <${piece}> b`), only);
      const shorter = `a <${piece.slice(1)}> b`;
      // A `+` beside it counts, since a text may have lost it.
      if (!value.includes("+")) assert.equal(cleaned(index, shorter), shorter);
      // Encoded, a piece alone gives all of its characters too.
      for (const spell of [SPELLINGS.hexadecimal, SPELLINGS["percent-encoded, every byte"]]) {
        assert.match(cleaned(index, `a <${spell?.(piece)}> b`), only);
      }
      for (const before of ["", "a", "ab"]) {
        const encoded = Buffer.from(`${before}${piece}`).toString("base64");
        assert.ok(index.holds(encoded), `${piece} after ${before.length} bytes`);
      }
    }
  }
});

test("R-3, R-4: random pieces, forms and breaks of random values are found", (t) => {
  const seed = newSeed();
  t.diagnostic(`PLANTED_SEED=${seed}`);
  const random = randomFrom(seed);
  const pick = <Item>(items: readonly Item[]) => items[random(items.length)] as Item;
  const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  const alphabets = [
    letters,
    `${letters}-_`,
    `${letters}+/`,
    "0123456789abcdef",
    `${letters}é~%&=:`,
  ];
  const text = (length: number, alphabet: string) =>
    Array.from({ length }, () => alphabet[random(alphabet.length)]).join("");
  const spellings = Object.entries(SPELLINGS);
  for (let round = 0; round < 60; round += 1) {
    const secrets = Array.from({ length: 1 + random(5) }, (_, at) => ({
      name: `s${at}`,
      value: `${pick(["", "ghu_", "sk-or-v1-", "rpa_"])}${text(24 + random(200), pick(alphabets))}`,
    }));
    const index = indexOf(...secrets);
    for (let turn = 0; turn < 25; turn += 1) {
      const { name, value } = pick(secrets);
      // Up to 4 of its characters may be ones that the search ignores.
      const length = PIECE_LENGTH + 4 + random(value.length - PIECE_LENGTH - 3);
      const at = random(value.length - length + 1);
      const [spelling, spell] = pick(spellings);
      let written = spell(value.slice(at, at + length));
      const [splitter, by] = pick(Object.entries(SPLITTERS));
      const isBroken = !spelling.includes("JSON") && random(2) === 0;
      if (isBroken) written = split(written, by, 1 + random(30));
      const [before, after] = [text(random(300), "xyz .\n"), text(random(300), "xyz .\n")];
      const about = `round ${round}, ${turn}: ${name}, ${spelling}, ${isBroken ? splitter : "whole"}`;
      const result = cleaned(index, `${before}<${written}>${after}`);
      assert.ok(result.startsWith(`${before}<`) && result.endsWith(`>${after}`), about);
      const values = secrets.map((secret) => secret.value);
      assert.ok(!holdsPiece(result, values), `${about}\n${written}\n${result}`);
    }
  }
});

test("R-3: a private key is found by its lines and its secret numbers, and not by its header", () => {
  const pem = newPem();
  const key = createPrivateKey(pem);
  const index = indexOf({ name: "key", value: pem });
  const lines = pem.trim().split("\n");
  assert.ok(lines.length > 20);
  for (const line of lines.slice(1, -1)) {
    assert.ok(index.holds(`log: ${line}`), line);
    if (line.length >= 32) assert.ok(index.holds(`log: ${line.slice(7, 7 + PIECE_LENGTH)}`));
  }
  const jwk = key.export({ format: "jwk" });
  for (const number of ["d", "p", "q", "dp", "dq", "qi"] as const) {
    const bytes = Buffer.from(jwk[number] as string, "base64url");
    for (const written of [
      jwk[number] as string,
      bytes.toString("base64"),
      bytes.toString("hex"),
      bytes.toString("hex").toUpperCase(),
      bytes.toString("hex").slice(40, 72),
    ]) {
      assert.ok(index.holds(`"${number}": "${written}"`), number);
    }
  }
  // In another container, the same numbers are at other places.
  const pkcs8 = key.export({ type: "pkcs8", format: "pem" }).toString();
  assert.ok(!holdsPiece(cleaned(index, pkcs8), [jwk.d as string]));
  for (const common of [lines[0], lines.at(-1), "-----BEGIN PRIVATE KEY-----"]) {
    assert.equal(index.holds(common as string), false);
  }
});

test("R-3: the vault's own key is found as text and as a number", () => {
  const bytes = randomBytes(32);
  const index = indexOf({ name: "google.key", value: bytes.toString("base64url") });
  for (const encoding of ["base64url", "base64", "hex"] as const) {
    assert.equal(cleaned(index, `d=${bytes.toString(encoding)}`).includes("[google.key]"), true);
  }
});

test("R-3: a key that Node.js cannot read is still found as text", () => {
  const line = randomBytes(48).toString("base64url");
  const value = `-----BEGIN PRIVATE KEY-----\n${line}\n-----END PRIVATE KEY-----`;
  assert.equal(cleaned(indexOf({ name: "key", value }), `x ${line} y`), "x [key] y");
});

test("each part has the name of its value, and parts that touch the same text are one", () => {
  const [one = "", two = ""] = [VALUES.token, VALUES.key];
  const index = indexOf({ name: "one", value: one }, { name: "two", value: two });
  assert.equal(cleaned(index, `${one} and ${two}`), "[one] and [two]");
  assert.equal(cleaned(index, `${one}${two}`), "[one][two]");
  assert.equal(cleaned(index, `${one.slice(0, 20)}|${one.slice(-20)}`), "[one]|[one]");
  // A value that is inside another one.
  const both = indexOf({ name: "part", value: one }, { name: "whole", value: `${two}${one}` });
  assert.equal(cleaned(both, `<${two}${one}>`), "<[whole]>");
});

test("many values of one kind are each found, whatever their number", () => {
  const values = Array.from({ length: 600 }, () => `ghu_${randomBytes(20).toString("hex")}`);
  const index = indexOf(...values.map((value, at) => ({ name: `t${at}`, value })));
  for (const [at, value] of values.entries()) {
    if (at % 97 === 0) assert.equal(cleaned(index, `<${value}>`), `<[t${at}]>`);
  }
  assert.equal(index.holds(`ghu_${randomBytes(20).toString("hex")}`), false);
});

test("a text that takes too many comparisons is refused, and never let through", () => {
  const index = indexOf({ name: "a", value: "a".repeat(60) });
  assert.throws(() => index.find("a".repeat(2 ** 20)), /too long to search/);
});

test("nothing to look for finds nothing", () => {
  assert.deepEqual(new SecretIndex().find("any text at all, of any length"), []);
});
