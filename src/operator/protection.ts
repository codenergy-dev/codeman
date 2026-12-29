import { isPlainObject } from "./canonical.ts";
import { findFormats } from "./credential-formats.ts";
import type { Fields, Form, Value } from "./forms.ts";
import { BETWEEN_GROUPS, BETWEEN_TEXTS } from "./readings.ts";
import { holdsSecret, type Range, type Secret, SecretIndex } from "./secrets.ts";
import { HIDDEN, isSensitive } from "./sensitive-fields.ts";
import { limitedText } from "./untrusted.ts";

/**
 * What an answer, an error or a line of the log goes through before it leaves the broker. The first
 * of the four layers, the declared fields, is `takeFields` in `forms.ts`; the others are here, in
 * their order. See docs/operator/results.md#the-four-layers.
 */

export const CREDENTIAL = "[credential]";
/** The most characters that are searched in one answer, before what is untrusted is cut. */
const MOST_CHARACTERS = 4 * 1024 * 1024;
const TEXTS = String.fromCharCode(BETWEEN_TEXTS);
const GROUPS = String.fromCharCode(BETWEEN_GROUPS);
const SEPARATORS = new RegExp(`[${TEXTS}${GROUPS}]`, "g");

/** The vault's values, with those of one call: its secret arguments. */
export class Protection {
  readonly #indexes: SecretIndex[];
  readonly #secrets: readonly string[];

  /**
   * `known` has every value since the unlock, and lasts as long as the vault is open. `held` are
   * those that the last look also searches in its own way.
   */
  constructor(known: SecretIndex, held: readonly Secret[], ofCall: readonly Secret[] = []) {
    const own = new SecretIndex();
    for (const secret of ofCall) own.add(secret);
    this.#indexes = ofCall.length === 0 ? [known] : [known, own];
    this.#secrets = [...held, ...ofCall].map(({ value }) => value);
  }

  /** Layers 2 to 4 over a value that has only declared fields. */
  value(value: Value): Value {
    const hidden = withoutSensitive(value);
    const { texts, names } = textsIn(hidden);
    const cleaned = this.#cleaned(texts);
    const ownNames = [...names];
    const cleanedNames = this.#cleaned(ownNames.map((text) => ({ text, group: text })));
    const nameOf = new Map(ownNames.map((name, at) => [name, cleanedNames[at] as string]));
    return rebuilt(hidden, cleaned.values(), nameOf);
  }

  /** The last look: whether a text, as it would be sent, still holds something. */
  stillHolds(text: string): boolean {
    return (
      findFormats(text).length > 0 ||
      this.#indexes.some((index) => index.holds(text)) ||
      this.holdsWhole(text)
    );
  }

  /** Whether it holds a whole value, for a text in which a piece would be a coincidence. */
  holdsWhole(text: string): boolean {
    return holdsSecret(text, this.#secrets);
  }

  /** All the texts at once, so that many short ones cost no more than a long one. */
  #cleaned(texts: readonly Text[]): string[] {
    if (texts.length === 0) return [];
    let joined = "";
    for (const [at, { text, group }] of texts.entries()) {
      const before = at === 0 ? "" : texts[at - 1]?.group === group ? TEXTS : GROUPS;
      joined += before + text;
    }
    if (joined.length > MOST_CHARACTERS) throw new Error("An answer is too long to search.");
    const found = this.#indexes.flatMap((index) => index.find(joined));
    joined = replaced(joined, found, ({ name }) => `[vault: ${name}]`);
    joined = replaced(joined, findFormats(joined), () => CREDENTIAL);
    const cleaned = joined.split(SEPARATORS);
    // One of the texts had a separator in it, so nothing says which part is of which.
    if (cleaned.length !== texts.length) throw new Error("An answer cannot be taken apart.");
    return cleaned;
  }
}

/** A text of an answer. A private key may go on over the texts of one group, such as a list. */
interface Text {
  readonly text: string;
  readonly group: unknown;
}

function textsIn(value: Value): { texts: Text[]; names: Set<string> } {
  const texts: Text[] = [];
  const names = new Set<string>();
  const visit = (item: Value, group: unknown) => {
    if (typeof item === "string") {
      texts.push({ text: item, group: group ?? texts.length });
    } else if (Array.isArray(item)) {
      for (const one of item) visit(one, group ?? item);
    } else if (typeof item === "object") {
      for (const [name, one] of Object.entries(item)) {
        names.add(name);
        visit(one, group);
      }
    }
  };
  visit(value, undefined);
  return { texts, names };
}

/** The same value with other texts, in the order in which `textsIn` gave them. */
function rebuilt(value: Value, texts: Iterator<string>, nameOf: Map<string, string>): Value {
  if (typeof value === "string") return texts.next().value as string;
  if (Array.isArray(value)) return value.map((item) => rebuilt(item, texts, nameOf));
  if (typeof value !== "object") return value;
  const fields = Object.entries(value).map(
    ([name, item]) => [nameOf.get(name) as string, rebuilt(item, texts, nameOf)] as const,
  );
  const object = Object.fromEntries(fields);
  if (Object.keys(object).length !== fields.length) throw new Error("Two fields have one name.");
  return object;
}

/** A text with each part replaced. What separates texts stays, so that they can be told apart. */
function replaced<Part extends Range>(
  text: string,
  parts: readonly Part[],
  by: (part: Part) => string,
): string {
  if (parts.length === 0) return text;
  const pieces: string[] = [];
  let from = 0;
  for (const part of [...parts].sort((one, other) => one.start - other.start)) {
    // The parts of two searches may overlap: the first one has replaced the start of the other.
    const start = Math.max(from, part.start);
    if (part.end <= from) continue;
    pieces.push(text.slice(from, start));
    const separators = text.slice(start, part.end).match(SEPARATORS) ?? [];
    pieces.push(by(part), ...separators.flatMap((separator) => [separator, by(part)]));
    from = part.end;
  }
  pieces.push(text.slice(from));
  return pieces.join("");
}

/** Layer 2: whatever a declaration says, no field with the name of a sensitive one has a value. */
export function withoutSensitive(value: Value): Value {
  if (Array.isArray(value)) return value.map(withoutSensitive);
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value as { readonly [name: string]: Value }).map(([name, item]) => [
      name,
      isSensitive(name) ? HIDDEN : withoutSensitive(item),
    ]),
  );
}

/**
 * The value with its untrusted texts at their limits. It comes after the layers: a credential that
 * was cut first could leave a piece too short to be found.
 */
export function withLimits(form: Form, value: Value): Value {
  if (form.type === "untrusted") {
    const { untrusted } = value as { untrusted: string };
    return { untrusted: limitedText(untrusted, form.kind) };
  }
  if (form.type === "list") {
    return (value as readonly Value[]).map((item) => withLimits(form.of, item));
  }
  if (form.type === "object") return withFieldLimits(form.fields, value);
  return value;
}

export function withFieldLimits(fields: Fields, value: Value): { readonly [name: string]: Value } {
  return Object.fromEntries(
    Object.entries(value as { readonly [name: string]: Value }).map(([name, item]) => {
      const field = Object.hasOwn(fields, name) ? fields[name] : undefined;
      return [name, field ? withLimits(field, item) : item];
    }),
  );
}
