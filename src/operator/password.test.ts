import assert from "node:assert/strict";
import { test } from "node:test";
import {
  isUnderRecommended,
  knownNames,
  type PasswordProblemCode,
  passwordProblem,
} from "./password.ts";

const NAMES = ["codeman", "maria", "Marias-MacBook"];

function refusal(password: string): PasswordProblemCode | undefined {
  return passwordProblem(password, NAMES)?.code;
}

test("V-10: a password has from 8 to 256 characters, counted as code points after NFC", () => {
  assert.equal(refusal("abdgkq7"), "too-short");
  assert.equal(refusal("abdgkq7x"), undefined);
  // 7 characters that are 14 UTF-16 units, and 7 that are 14 code points before NFC.
  assert.equal(refusal("😀😁😂😃😄😅😆"), "too-short");
  assert.equal(refusal("😀😁😂😃😄😅😆😇"), undefined);
  assert.equal(refusal("áéíóúàè".normalize("NFD")), "too-short");
  const long = "abdgkq7x".repeat(32);
  assert.equal(refusal(long), undefined);
  assert.equal(refusal(`${long}z`), "too-long");
  assert.equal(refusal("abdgkq7x\ud800"), "not-text");
});

test("V-10: too few different characters", () => {
  assert.equal(refusal("abcabcabcabc"), "few-characters");
  assert.equal(refusal("ababcdeabcde"), "few-characters");
  assert.equal(refusal("zxkpwqzxkpwq"), undefined);
});

test("V-10: the names of the product, the user and the computer do not count", () => {
  for (const password of ["codeman2026", "Maria-1990", "CodemanMaria!42", "marias-macbook-pro1"]) {
    assert.equal(refusal(password), "known-names", password);
  }
  assert.equal(refusal("maria sells seashells"), undefined);
  // An empty name removes nothing.
  assert.equal(passwordProblem("abdgkq7x", ["", ""]), undefined);
  assert.equal(knownNames()[0], "codeman");
  assert.ok(knownNames().every((name) => !name.includes(".local")));
});

test("V-10: a run of the alphabet, of digits or of a keyboard's row", () => {
  for (const password of [
    "12345678",
    "87654321",
    "1234567890123",
    "abcdefgh",
    "ZYXWVUTS",
    "qwertyui",
    "asdfghjkl",
    "poiuytrewq",
    "qwertyuiopasdf",
    "azertyuiop",
    "qwertzuiop",
    "!@#$%^&*",
  ]) {
    assert.equal(refusal(password), "run", password);
  }
  assert.equal(refusal("abcdefgx"), undefined);
});

test("V-10: a very common password, in any case", () => {
  for (const password of ["password", "Password123", "1q2w3e4r", "iloveyou"]) {
    assert.equal(refusal(password), "common", password);
  }
});

test("V-10: a refusal says why, and never quotes the password", () => {
  for (const password of ["qzxk", "codeman2026", "abcabcabcabc", "12345678", "Password123"]) {
    const problem = passwordProblem(password, NAMES);
    assert.ok(problem);
    assert.ok(problem.message.endsWith("."));
    assert.ok(!problem.message.includes(password));
  }
});

test("a password of 8 to 14 characters is accepted, and is under the recommended length", () => {
  assert.equal(isUnderRecommended("abdgkq7xabdgkq"), true);
  assert.equal(isUnderRecommended("abdgkq7xabdgkq7"), false);
  assert.equal(isUnderRecommended("áéíóúàèáéíóúàè".normalize("NFD")), true);
});
