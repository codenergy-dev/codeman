import { readFileSync } from "node:fs";
import { VaultError } from "./errors.ts";
import { secretDigest } from "./request.ts";
import type { ReadRequest } from "./request-reader.ts";
import { INVISIBLE } from "./untrusted.ts";

/**
 * What a person reads before a confirmation, made only from the bytes that the proof covers. The
 * sentences are in `sentences.json`, which the app shares. See
 * docs/operator/security.md#what-the-person-sees.
 */

/** The languages of the app. The CLI has English only. */
export const LANGUAGES = ["en", "pt-BR"] as const;
export type Language = (typeof LANGUAGES)[number];
export type Text = Readonly<Record<Language, string>>;

/** One name of a request. What is neither secret nor technical is shown whole. */
interface Pair {
  readonly label?: Text;
  readonly kind?: "secret" | "technical";
  /** What stands for the values that mean nothing to a person. */
  readonly values?: Readonly<Record<string, Text>>;
}

export interface Sentence {
  readonly operation: string;
  /** The arguments that tell it from the other sentences of the same operation. */
  readonly when?: Readonly<Record<string, string>>;
  readonly class: string;
  readonly title: Text;
  /** Every argument and fact of the operation, in the order of a request. */
  readonly pairs: readonly string[];
  /** What the person reads before giving a key. */
  readonly before?: readonly Text[];
  readonly notes?: readonly Text[];
}

/**
 * What the app says in place of an error's English message, by its code. With `detail`, that
 * message says more than the text, such as a path, so the app shows it too.
 */
interface ProblemText {
  readonly text: Text;
  readonly detail?: true;
}

type TextName = "ending" | "hidden" | "choose-password" | "short-password" | "no-recovery";

export const { texts, pairs, problems, sentences } = JSON.parse(
  readFileSync(new URL("./sentences.json", import.meta.url), "utf8"),
) as {
  texts: Readonly<Record<TextName, Text>>;
  pairs: Readonly<Record<string, Pair>>;
  /** Of the vault's state, and of an answer. The codes are in `app/problems.ts`. */
  problems: Readonly<Record<"state" | "answer", Readonly<Record<string, ProblemText>>>>;
  sentences: readonly Sentence[];
};

/** What an interface asked the broker for, and keeps to compare with the request. */
export interface Asked {
  readonly vault: string;
  readonly operation: string;
  readonly args: Readonly<Record<string, unknown>>;
}

/** A confirmation as the person reads it. */
export interface Shown {
  readonly title: string;
  readonly rows: readonly (readonly [label: string, value: string])[];
  readonly notes: readonly string[];
}

/** The sentence of an operation with these arguments. Without one, nobody can confirm it. */
export function sentenceOf({ operation, args }: Omit<Asked, "vault">): Sentence {
  const found = sentences.filter(
    (one) =>
      one.operation === operation &&
      Object.entries(one.when ?? {}).every(([name, value]) => args[name] === value),
  );
  const [sentence] = found;
  if (!sentence || found.length > 1) {
    throw new VaultError(
      "unsupported",
      "Codeman has no text for this operation, so it cannot be confirmed here.",
    );
  }
  return sentence;
}

/**
 * The text of a request, or an error when the request is not exactly what was asked: another
 * operation, vault or argument, or names that are not the operation's, each once and in order. Do
 * this before asking for a password.
 */
export function shownRequest(request: ReadRequest, asked: Asked, language: Language = "en"): Shown {
  const sentence = sentenceOf(asked);
  if (
    request.operation !== asked.operation ||
    request.vault !== asked.vault ||
    request.class !== sentence.class
  ) {
    throw different();
  }
  const given = new Set(Object.keys(asked.args).map((name) => `arg.${name}`));
  const rows: [string, string][] = [];
  const left = [...request.rest];
  const next = (name: string): string => {
    const pair = left.shift();
    if (pair?.[0] !== name) throw different();
    return pair[1];
  };
  for (const name of sentence.pairs) {
    if (name.startsWith("arg.") && !given.delete(name)) throw different();
    const { label, kind, values } = pairs[name] as Pair;
    if (kind === "secret") {
      const sent = asked.args[name.slice("arg.".length)];
      const length = next(`${name}.length`);
      const digest = next(`${name}.sha256`);
      if (typeof sent !== "string") throw different();
      if (length !== String([...sent].length) || digest !== secretDigest(sent)) throw different();
      rows.push([(label as Text)[language], texts.hidden[language].replace("{length}", length)]);
    } else {
      const value = next(name);
      if (name.startsWith("arg.") && value !== String(asked.args[name.slice("arg.".length)])) {
        throw different();
      }
      const known = values && Object.hasOwn(values, value) ? values[value]?.[language] : undefined;
      if (kind !== "technical") rows.push([(label as Text)[language], known ?? shownText(value)]);
    }
  }
  if (left.length > 0 || given.size > 0) throw different();
  return {
    title: sentence.title[language],
    rows,
    notes: (sentence.notes ?? []).map((note) => note[language]),
  };
}

const TRICKY = new RegExp(`${INVISIBLE.source}|[\\p{Cf}\\p{Zl}\\p{Zp}]`, "gu");

/**
 * A text on one line, with codes such as `\u{202e}` for what a terminal obeys, what changes the
 * direction of text and what nobody sees. Nothing in it is lost.
 */
export function shownText(text: string): string {
  return text.replace(TRICKY, (character) => {
    return `\\u{${(character.codePointAt(0) as number).toString(16)}}`;
  });
}

function different(): VaultError {
  return new VaultError(
    "bad-input",
    "The broker's request is not what was asked, so nothing was confirmed. Lock the vault with `codeman vault lock`, then try again.",
  );
}
