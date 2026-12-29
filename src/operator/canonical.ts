/** What canonical JSON holds: strings, integers, lists and objects. */
export type Canonical =
  | string
  | number
  | readonly Canonical[]
  | { readonly [key: string]: Canonical };

/**
 * The only JSON text for a value: keys sorted by their UTF-16 code units, no space between tokens,
 * strings as `JSON.stringify` writes them. It throws on anything else, such as null, a fraction,
 * a missing value or half of a surrogate pair, instead of writing something close to it.
 */
export function canonicalJson(value: Canonical): string {
  if (typeof value === "string") {
    if (!value.isWellFormed()) throw new TypeError("Canonical JSON takes well-formed text only.");
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || Object.is(value, -0)) {
      throw new TypeError("Canonical JSON takes safe integers only.");
    }
    return String(value);
  }
  if (Array.isArray(value)) {
    // `Array.from` turns a hole into undefined, which is refused; `map` would skip it.
    return `[${Array.from(value as readonly Canonical[], canonicalJson).join(",")}]`;
  }
  if (!isPlainObject(value)) {
    throw new TypeError("Canonical JSON takes strings, integers, lists and objects only.");
  }
  const members = Object.keys(value)
    .sort()
    .map((key) => `${canonicalJson(key)}:${canonicalJson(value[key] as Canonical)}`);
  return `{${members.join(",")}}`;
}

/** Whether a value is an object of its own keys only: not null, a list or an instance. */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** Whether an object has exactly these fields: none missing, and none unknown. */
export function hasExactly(value: Record<string, unknown>, fields: readonly string[]): boolean {
  const own = Object.keys(value);
  return own.length === fields.length && fields.every((field) => Object.hasOwn(value, field));
}
