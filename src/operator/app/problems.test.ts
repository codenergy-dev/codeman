import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { problems } from "../sentences.ts";
import { ANSWER_CODES, STATE_CODES } from "./problems.ts";

test("every code that the window may get has words, and nothing else has", () => {
  assert.deepEqual(Object.keys(problems.state).sort(), [...STATE_CODES].sort());
  assert.deepEqual(Object.keys(problems.answer).sort(), [...ANSWER_CODES].sort());
});

test("the codes that the native side gives are among them", () => {
  const native = readFileSync(
    new URL("../../../app/macos/Runner/Core.swift", import.meta.url),
    "utf8",
  );
  const given = [...native.matchAll(/\bfail\(\s*"([^"]*)"/g)].map(([, code]) => code);
  assert.ok(given.length > 2);
  for (const code of given) assert.ok(STATE_CODES.includes(code as never), code);
});
