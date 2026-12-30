import { codeEnd } from "./readings.ts";

/**
 * Text that Codeman did not write, which anyone may have written to deceive a person or an agent.
 * See docs/operator/results.md#untrusted-text.
 */

/** A name is one line. Any other text keeps its lines. */
export const UNTRUSTED_KINDS = ["name", "text"] as const;
export type UntrustedKind = (typeof UNTRUSTED_KINDS)[number];

const MOST_CHARACTERS: Readonly<Record<UntrustedKind, number>> = { name: 200, text: 4000 };
/** What is read of a longer text. The rest could not be in the answer. */
const READ_TIMES = 10;

export const INVISIBLE =
  /[\p{Cc}\p{Default_Ignorable_Code_Point}\p{Bidi_Control}\p{Noncharacter_Code_Point}\ufff9-\ufffb]/gu;

/**
 * A text without terminal codes, control characters, and characters that change the direction of
 * text or have no width. It is not at its limit yet: a credential cut there would not be found.
 */
export function cleanedText(text: string, kind: UntrustedKind): string {
  const read = text.slice(0, MOST_CHARACTERS[kind] * READ_TIMES).toWellFormed();
  const lines = withoutCodes(read)
    .split(/\r\n|[\n\r\u0085\u2028\u2029]/)
    // A tab has a width, which each terminal chooses.
    .map((line) => line.replaceAll("\t", " ").replace(INVISIBLE, ""));
  return kind === "name" ? lines.join(" ").trim() : lines.join("\n");
}

/** A cleaned text at its limit. One that was cut ends with an ellipsis. */
export function limitedText(text: string, kind: UntrustedKind): string {
  const characters = [...text];
  const most = MOST_CHARACTERS[kind];
  return characters.length <= most ? text : `${characters.slice(0, most - 1).join("")}…`;
}

function withoutCodes(text: string): string {
  const kept: string[] = [];
  let from = 0;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: terminal codes are what it finds.
  for (const { index } of text.matchAll(/[\x1b\x80-\x9f]/g)) {
    if (index < from) continue;
    const end = codeEnd(text, index);
    // One that ends nothing is a control character, which is removed with the others.
    if (end === index + 1) continue;
    kept.push(text.slice(from, index));
    from = end;
  }
  return kept.join("") + text.slice(from);
}
