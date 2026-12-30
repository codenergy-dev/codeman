import { PLACE_CODES } from "../errors.ts";
import { PASSWORD_PROBLEM_CODES } from "../password.ts";
import { REFUSAL_CODES } from "../refusal.ts";

/**
 * Every code that the app's window may get, with the vault's state or with an answer. The window
 * says each in its own language, from `problems` of `sentences.json`, and a test compares the two.
 * See docs/operator/mac-app.md#what-the-core-says-in-each-language.
 */

/** Why the vault cannot be used, or why no broker runs. The last three are the window's own. */
export const STATE_CODES = [
  ...PLACE_CODES,
  "another-copy",
  "not-started",
  "no-core",
  "core-ended",
  "not-understood",
] as const;
export type StateCode = (typeof STATE_CODES)[number];

const OWN_CODES = [
  "short-password",
  "exists",
  "missing",
  /** The broker ended after it got a proof, and before it answered. */
  "unanswered",
  /** What came to be confirmed is not what was asked. */
  "different",
  /** The person stopped a check. */
  "stopped",
] as const;
export const ANSWER_CODES = [...REFUSAL_CODES, ...PASSWORD_PROBLEM_CODES, ...OWN_CODES] as const;
export type AnswerCode = (typeof ANSWER_CODES)[number];

/** Why the child did not do what the window asked. Its message is in English, as the broker's. */
export class AppProblem extends Error {
  readonly code: AnswerCode;

  constructor(code: AnswerCode, message: string) {
    super(message);
    this.name = "AppProblem";
    this.code = code;
  }
}
