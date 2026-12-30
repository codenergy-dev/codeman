import { hostname, userInfo } from "node:os";

/** Lengths in Unicode code points, after NFC. See docs/operator/vault.md#the-password. */
export const MIN_PASSWORD_LENGTH = 8;
export const RECOMMENDED_PASSWORD_LENGTH = 15;
export const MAX_PASSWORD_LENGTH = 256;
const MIN_DIFFERENT = 6;

export const PASSWORD_PROBLEM_CODES = [
  "not-text",
  "too-short",
  "too-long",
  "few-characters",
  "known-names",
  "run",
  "common",
] as const;
export type PasswordProblemCode = (typeof PASSWORD_PROBLEM_CODES)[number];

export interface PasswordProblem {
  code: PasswordProblemCode;
  /** Why, for the person who chose it. It never quotes the password. */
  message: string;
}

/**
 * Sequences a person types without thinking. Each goes around: `7890123` is a run too. The rows of
 * a keyboard are joined, so a run may go from one to the next.
 */
const SEQUENCES = [
  "abcdefghijklmnopqrstuvwxyz",
  "0123456789",
  "qwertyuiopasdfghjklzxcvbnm",
  "qwertzuiopasdfghjklyxcvbnm",
  "azertyuiopqsdfghjklmwxcvbn",
  "!@#$%^&*()",
];

/**
 * Passwords that guessing starts with, in lowercase, written for Codeman. A longer list would add
 * little: guessing the file offline is not stopped by any list.
 */
const COMMON = new Set([
  "password",
  "password1",
  "password12",
  "password123",
  "password1234",
  "password!",
  "passw0rd",
  "p@ssword",
  "p@ssw0rd",
  "mypassword",
  "newpassword",
  "changeme",
  "changeme1",
  "changeme123",
  "changeit",
  "letmein1",
  "letmein123",
  "welcome1",
  "welcome123",
  "iloveyou",
  "iloveyou1",
  "sunshine",
  "princess",
  "football",
  "baseball",
  "superman",
  "starwars",
  "whatever",
  "trustno1",
  "computer",
  "internet",
  "michelle",
  "jennifer",
  "dragon123",
  "monkey123",
  "master123",
  "admin123",
  "admin1234",
  "administrator",
  "root1234",
  "test1234",
  "testtest1",
  "user1234",
  "guest123",
  "default1",
  "secret123",
  "qwerty12",
  "qwerty123",
  "qwerty1234",
  "1q2w3e4r",
  "1q2w3e4r5t",
  "1qaz2wsx",
  "1qaz2wsx3edc",
  "q1w2e3r4",
  "q1w2e3r4t5",
  "zaq12wsx",
  "abc12345",
  "abcd1234",
  "abcde123",
  "a1b2c3d4",
  "a1b2c3d4e5",
  "asdf1234",
  "correcthorsebatterystaple",
  "correct horse battery staple",
  "senha123",
  "senha1234",
  "minhasenha",
  "mudar123",
  "brasil123",
  "flamengo",
  "corinthians",
  "palmeiras",
  "vault123",
]);

/** The names a password must not lean on: the product's, the user's and the computer's. */
export function knownNames(): string[] {
  // The rest of a host name, such as `.local`, comes from the network.
  return ["codeman", userInfo().username, hostname().split(".")[0] ?? ""];
}

/** Why a new password is refused; undefined if it is accepted. An existing one is never checked. */
export function passwordProblem(
  password: string,
  names: readonly string[] = knownNames(),
): PasswordProblem | undefined {
  if (!password.isWellFormed()) {
    return { code: "not-text", message: "The password is not valid Unicode text." };
  }
  const normal = password.normalize("NFC");
  const length = codePoints(normal);
  if (length < MIN_PASSWORD_LENGTH) {
    return {
      code: "too-short",
      message: `The password has fewer than ${MIN_PASSWORD_LENGTH} characters.`,
    };
  }
  if (length > MAX_PASSWORD_LENGTH) {
    return {
      code: "too-long",
      message: `The password has more than ${MAX_PASSWORD_LENGTH} characters.`,
    };
  }
  if (new Set(normal).size < MIN_DIFFERENT) {
    return {
      code: "few-characters",
      message: `The password has fewer than ${MIN_DIFFERENT} different characters.`,
    };
  }
  const folded = fold(normal);
  if (codePoints(without(folded, names)) < MIN_PASSWORD_LENGTH) {
    return {
      code: "known-names",
      message: `Without "codeman", your user name and the computer's name, the password has fewer than ${MIN_PASSWORD_LENGTH} characters.`,
    };
  }
  if (SEQUENCES.some((sequence) => isRun(folded, sequence))) {
    return {
      code: "run",
      message: "The password is a run of the alphabet, of digits or of a keyboard's row.",
    };
  }
  if (COMMON.has(folded)) {
    return { code: "common", message: "The password is one of the most common ones." };
  }
  return undefined;
}

/** Whether an accepted password is short enough to warn the person before keeping it. */
export function isUnderRecommended(password: string): boolean {
  return codePoints(password.normalize("NFC")) < RECOMMENDED_PASSWORD_LENGTH;
}

function codePoints(text: string): number {
  return [...text].length;
}

function fold(text: string): string {
  return text.toLowerCase().normalize("NFC");
}

/** The text without each name, the longest first, so that a short one does not break a longer. */
function without(folded: string, names: readonly string[]): string {
  return names
    .map((name) => fold(name))
    .filter((name) => name !== "")
    .sort((a, b) => b.length - a.length)
    .reduce((text, name) => text.replaceAll(name, ""), folded);
}

/** Whether the whole text follows a sequence, forwards or backwards, going around its end. */
function isRun(folded: string, sequence: string): boolean {
  const around = sequence.repeat(Math.ceil(folded.length / sequence.length) + 1);
  return around.includes(folded) || [...around].reverse().join("").includes(folded);
}
