import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanedText, limitedText } from "./untrusted.ts";

test("R-9: nothing that a terminal obeys, or that nobody sees, stays in a text", () => {
  const cases: [string, string][] = [
    ["\x1b[31mred\x1b[0m", "red"],
    ["\x9b31mred\x9b0m", "red"],
    ["\x1b]0;a title\x07name", "name"],
    ["\x1b]8;;https://example.com\x1b\\link\x1b]8;;\x1b\\", "link"],
    ["\x1b(Bplain\x1bc", "plain"],
    // One that never ends removes only what starts it, and not the text after it.
    ["\x1b]0;a name", "]0;a name"],
    ["\x1b[31", "[31"],
    ["evil\u202etxt.exe\u202c", "eviltxt.exe"],
    ["a\u2066b\u2069c\u200bd\u200de\ufefff\u00adg", "abcdefg"],
    ["tag\u{e0041}\u{e0042}s", "tags"],
    ["nul\0 bell\x07 del\x7f", "nul bell del"],
    ["half \ud800 of one", "half \ufffd of one"],
  ];
  for (const kind of ["name", "text"] as const) {
    for (const [text, clean] of cases) assert.equal(cleanedText(text, kind), clean);
  }
});

test("R-9: a name is one line, and a text keeps its lines", () => {
  const text = "one\r\ntwo\nthree\u2028four\rfive\tsix ";
  assert.equal(cleanedText(text, "name"), "one two three four five six");
  assert.equal(cleanedText(text, "text"), "one\ntwo\nthree\nfour\nfive six ");
});

test("R-9: ordinary names come out as they are", () => {
  for (const name of [
    "octocat",
    "José Ñandú",
    "Ação e reação",
    "東京",
    "a (b) #3 — c/d",
    "\u{1f511}",
  ]) {
    assert.equal(cleanedText(name, "name"), name);
    assert.equal(limitedText(name, "name"), name);
  }
});

test("R-9: a name has 200 characters at most, and a text 4,000", () => {
  for (const [kind, most] of [
    ["name", 200],
    ["text", 4000],
  ] as const) {
    for (const character of ["a", "\u{1f511}"]) {
      const whole = character.repeat(most);
      assert.equal(limitedText(whole, kind), whole);
      const cut = limitedText(`${whole}${character}`, kind);
      assert.equal(cut, `${character.repeat(most - 1)}…`);
    }
  }
  // What is never returned is not read either.
  assert.ok(cleanedText("a".repeat(2 ** 20), "text").length <= 40_000);
});
