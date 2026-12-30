import { shownText } from "../sentences.ts";
import { INVISIBLE } from "../untrusted.ts";

/** How the CLI writes: for a person, or as JSON. See docs/operator/cli.md#json. */

/** Goes up when a field changes its meaning or goes away, and not when one is added. */
export const JSON_VERSION = 2;
const WIDTH = 80;

/** Emphasis, which never says something that the words do not. */
export interface Style {
  title(text: string): string;
  problem(text: string): string;
  warning(text: string): string;
}

export type Environment = Readonly<Record<string, string | undefined>>;

/** Colors only where a terminal shows them, and nobody asked for none. */
export function styleFor(isTerminal: boolean, { NO_COLOR, TERM }: Environment): Style {
  const color = isTerminal && !NO_COLOR && TERM !== "dumb";
  const code = (on: number, off: number) => (text: string) =>
    color ? `\x1b[${on}m${text}\x1b[${off}m` : text;
  return { title: code(1, 22), problem: code(31, 39), warning: code(33, 39) };
}

/**
 * Text at an indent, broken only at spaces, so that no word of it is changed. What is between
 * backticks stays on one line, since it is a command to copy. So does an address, which has no
 * space, or a terminal would open only a part of it.
 */
export function indented(text: string, indent = 2, first = indent): string {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/ (?=(?:[^`]*`[^`]*`)*[^`]*$)/)) {
    if (line !== "" && indent + line.length + 1 + word.length > WIDTH) {
      lines.push(line);
      line = word;
    } else {
      line = line === "" ? word : `${line} ${word}`;
    }
  }
  lines.push(line);
  return lines.map((one, at) => `${" ".repeat(at === 0 ? first : indent)}${one}`).join("\n");
}

/** Labels and values, the values in a column. */
export function table(rows: readonly (readonly [string, string])[]): string {
  const width = Math.max(0, ...rows.map(([label]) => label.length)) + 4;
  return rows
    .map(([label, value]) => `  ${label.padEnd(width - 2)}${indented(value, width, 0)}`)
    .join("\n");
}

/** A list of steps or remarks. */
export function bullets(texts: readonly string[]): string {
  return texts.map((text) => `  - ${indented(shownText(text), 4, 0)}`).join("\n");
}

/** Parts with an empty line between them. */
export function sections(...parts: readonly (string | undefined)[]): string {
  return parts.filter((part) => part !== undefined && part !== "").join("\n\n");
}

/** One line of JSON, in which what a terminal obeys or nobody sees is escaped. */
export function jsonLine(value: unknown): string {
  const text = JSON.stringify(value).replace(INVISIBLE, (character) =>
    Array.from({ length: character.length }, (_, at) => {
      return `\\u${character.charCodeAt(at).toString(16).padStart(4, "0")}`;
    }).join(""),
  );
  return `${text}\n`;
}
