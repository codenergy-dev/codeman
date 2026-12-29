import { ServiceError, VaultError } from "./errors.ts";

/** The codes of the broker's errors. See docs/operator/broker.md#messages. */
export const REFUSAL_CODES = [
  "bad-message",
  "unknown-operation",
  "bad-arguments",
  "locked",
  "not-confirmed",
  "expired",
  "slow-down",
  "busy",
  "changed",
  "failed",
] as const;
export type RefusalCode = (typeof REFUSAL_CODES)[number];

/**
 * An error as a caller sees it. Its message is for a person, and never repeats what the caller
 * sent, nor what a service answered.
 */
export class Refusal extends Error {
  readonly code: RefusalCode;

  constructor(code: RefusalCode, message: string) {
    super(message);
    this.name = "Refusal";
    this.code = code;
  }
}

/**
 * What a caller may know of an error. The messages of this code's own errors are written for a
 * person; those of any other may quote anything, so they stay here.
 */
export function refusalFrom(error: unknown): Refusal {
  if (error instanceof Refusal) return error;
  if (error instanceof VaultError) {
    return new Refusal(error.code === "bad-input" ? "bad-arguments" : "failed", error.message);
  }
  if (error instanceof ServiceError) return new Refusal("failed", error.message);
  return new Refusal("failed", "The operation failed in the broker.");
}
