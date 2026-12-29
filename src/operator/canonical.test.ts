import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeBase64url, encodeBase64url } from "./base64url.ts";
import { type Canonical, canonicalJson } from "./canonical.ts";

test("V-2: canonical JSON has one form for each value", () => {
  const value = { b: [1, "é\n\u0001", {}], a: { z: "", B: -7 }, "": [] };
  assert.equal(canonicalJson(value), '{"":[],"a":{"B":-7,"z":""},"b":[1,"é\\n\\u0001",{}]}');
  assert.equal(canonicalJson({ a: "1", b: "2" }), canonicalJson({ b: "2", a: "1" }));
  // A key that is special in JavaScript is a key like another.
  assert.equal(canonicalJson(JSON.parse('{"__proto__":"x"}')), '{"__proto__":"x"}');
});

test("V-2: canonical JSON refuses what has no single form", () => {
  const refused: unknown[] = [
    null,
    undefined,
    true,
    1.5,
    -0,
    Number.NaN,
    2 ** 53,
    1n,
    "\ud800",
    { "\udc00": "x" },
    { a: undefined },
    [undefined],
    new Array(1),
    new Date(0),
    new Map(),
    Buffer.from("x"),
    { toJSON: () => "x" },
  ];
  for (const value of refused) {
    assert.throws(() => canonicalJson(value as Canonical), TypeError);
    assert.throws(() => canonicalJson([value] as Canonical), TypeError);
  }
});

test("V-2: base64url has one spelling for each value", () => {
  for (const length of [0, 1, 2, 3, 16, 32, 257]) {
    const bytes = Buffer.alloc(length, 0xfb);
    assert.deepEqual(decodeBase64url(encodeBase64url(bytes)), bytes);
  }
  // RFC 4648, section 10, without padding.
  assert.equal(encodeBase64url(Buffer.from("foobar")), "Zm9vYmFy");
  assert.equal(decodeBase64url("Zm9vYg")?.toString(), "foob");
  // Padding, the other alphabet, spaces, an impossible length, and stray last bits.
  for (const text of ["Zg==", "+/+/", "Zm9v Zm9v", "Zm9v\n", "Z", "Zh", "Zm9", "é"]) {
    assert.equal(decodeBase64url(text), undefined, text);
  }
});
