import { BETWEEN_GROUPS } from "./readings.ts";
import type { Range } from "./secrets.ts";

/**
 * Text with the form of a credential, whether or not the vault holds it. See
 * docs/operator/results.md#known-formats, which names the page of each form.
 *
 * A name may start like a token, such as `gha_cache_of_the_workflow`. So what follows must be 16
 * letters and digits in a row, and not only small letters.
 */
const RANDOM = "(?=[a-z]{0,15}[A-Z0-9])[A-Za-z0-9]{16,}";
const TOKENS = new RegExp(
  [
    // GitHub's.
    `gh[aoprsu]_${RANDOM}`,
    `github_pat_${RANDOM}[A-Za-z0-9_]*`,
    // OpenRouter's, such as `sk-or-v1-`.
    `sk-or-(?:[A-Za-z0-9]{1,12}-){0,2}${RANDOM}`,
    // Runpod's.
    `rpa_${RANDOM}`,
    // A Google Cloud API key, always this long.
    "AIza[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-])",
  ].join("|"),
  "g",
);
const KEY_START = /-----BEGIN [A-Z0-9 ]{0,60}PRIVATE KEY(?: BLOCK)?-----/g;
const KEY_END = /-----END [A-Z0-9 ]{0,60}PRIVATE KEY(?: BLOCK)?-----/g;

/**
 * The credentials in a text, in order and apart. Every pass is over the text once: no pattern looks
 * far from where it starts unless it matches.
 */
export function findFormats(text: string): Range[] {
  const found = [...matches(TOKENS, text), ...signedTokens(text), ...privateKeys(text)];
  const apart: { start: number; end: number }[] = [];
  for (const { start, end } of found.sort((one, other) => one.start - other.start)) {
    const last = apart.at(-1);
    if (last && start < last.end) last.end = Math.max(last.end, end);
    else apart.push({ start, end });
  }
  return apart;
}

/**
 * Something random, drawn again while what is shown of it looks like a credential. By coincidence,
 * one public key in 90,000 or so does, and the broker would replace a part of it.
 */
export function drawn<Value>(draw: () => Value, shown: (value: Value) => string): Value {
  for (;;) {
    const value = draw();
    if (findFormats(shown(value)).length === 0) return value;
  }
}

function* matches(pattern: RegExp, text: string): Generator<Range> {
  for (const { index, 0: match } of text.matchAll(pattern)) {
    yield { start: index, end: index + match.length };
  }
}

/** Three parts in base64url joined by dots, the first with a JSON object in it. */
function* signedTokens(text: string): Generator<Range> {
  if (!text.includes("eyJ")) return;
  let start = -1;
  let parts = 0;
  let end = -1;
  const isToken = () => start !== -1 && parts >= 3;
  for (const { index, 0: part } of text.matchAll(/[A-Za-z0-9_-]+/g)) {
    const follows = start !== -1 && index === end + 1 && text[end] === ".";
    if (!follows) {
      if (isToken()) yield { start, end };
      const at = part.indexOf("eyJ");
      start = at !== -1 && part.length - at >= 12 ? index + at : -1;
      parts = 0;
    } else if (parts === 2 && part.length < 16) {
      // No signature is this short, so these are names with dots.
      start = -1;
    }
    parts += 1;
    end = index + part.length;
  }
  if (isToken()) yield { start, end };
}

/** A private key, from its first line to its last one, or to the end when it has no last one. */
function* privateKeys(text: string): Generator<Range> {
  const starts = [...matches(KEY_START, text)];
  if (starts.length === 0) return;
  const ends = [...matches(KEY_END, text)];
  const between = String.fromCharCode(BETWEEN_GROUPS);
  let done = 0;
  let next = 0;
  let groupEnd = -1;
  for (const { start, end: from } of starts) {
    if (start < done) continue;
    if (groupEnd < start) {
      const at = text.indexOf(between, start);
      groupEnd = at === -1 ? text.length : at;
    }
    while (next < ends.length && (ends[next] as Range).start < from) next += 1;
    done = Math.min(groupEnd, ends[next]?.end ?? groupEnd);
    yield { start, end: done };
  }
}
