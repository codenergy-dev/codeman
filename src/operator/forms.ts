import { decodeBase64url } from "./base64url.ts";
import { hasExactly, isPlainObject } from "./canonical.ts";

/** The form of an argument or of a returned field: what the broker accepts, and nothing else. */
export type Form =
  /** At most `max` Unicode code points. `pattern`, when there is one, covers the whole text. */
  | { readonly type: "text"; readonly max: number; readonly pattern?: RegExp }
  | { readonly type: "choice"; readonly of: readonly string[] }
  | { readonly type: "integer"; readonly least: number; readonly most: number }
  | { readonly type: "boolean" }
  /** Exactly `length` bytes, in base64url. */
  | { readonly type: "bytes"; readonly length: number }
  /** From 1 to `max` values as an argument, and from none as a returned field. */
  | { readonly type: "list"; readonly of: Form; readonly max: number }
  | { readonly type: "object"; readonly fields: Fields };

/** The fields of an object by name. One that is `optional` may be missing. */
export type Fields = Readonly<Record<string, Field>>;
export type Field = Form & { readonly optional?: true };

export type Value =
  | string
  | number
  | boolean
  | readonly Value[]
  | { readonly [name: string]: Value };

const PROPERTIES: Readonly<Record<Form["type"], readonly string[]>> = {
  text: ["max"],
  choice: ["of"],
  integer: ["least", "most"],
  boolean: [],
  bytes: ["length"],
  list: ["of", "max"],
  object: ["fields"],
};
const FIELD_NAME = /^[a-z][a-z0-9-]{0,39}$/;

/** Whether a name may be declared. It has no dot, which a request uses to add `.length` or `.1`. */
export function isDeclaredName(name: string): boolean {
  return FIELD_NAME.test(name);
}

/**
 * Why a declaration is not a form; undefined if it is. A property that is not of the form is a
 * mistake too: a returned field marked `secret` must stop the broker, not be ignored.
 */
export function formProblem(form: unknown): string | undefined {
  if (!isPlainObject(form) || !Object.hasOwn(PROPERTIES, String(form.type))) {
    return "has no known form";
  }
  const type = form.type as Form["type"];
  const { optional, pattern, ...rest } = form;
  if (optional !== undefined && optional !== true) return "has a wrong `optional`";
  if (pattern !== undefined && !(type === "text" && pattern instanceof RegExp)) {
    return "has a wrong `pattern`";
  }
  if (!hasExactly(rest, ["type", ...PROPERTIES[type]])) {
    return "does not have exactly the properties of its form";
  }
  const value = form as Record<string, unknown>;
  const count = (name: string) => Number.isSafeInteger(value[name]) && (value[name] as number) > 0;
  switch (type) {
    case "text":
      return count("max") ? undefined : "has no limit";
    case "bytes":
      return count("length") ? undefined : "has no length";
    case "integer":
      return Number.isSafeInteger(value.least) &&
        Number.isSafeInteger(value.most) &&
        (value.least as number) <= (value.most as number)
        ? undefined
        : "has no bounds";
    case "choice":
      return Array.isArray(value.of) &&
        value.of.length > 0 &&
        value.of.every((item) => typeof item === "string")
        ? undefined
        : "has no choices";
    case "list":
      return count("max") ? formProblem(value.of) : "has no limit";
    case "object":
      return fieldsProblem(value.fields);
    case "boolean":
      return undefined;
  }
}

/** Why a declaration is not a set of fields; undefined if it is. */
export function fieldsProblem(fields: unknown): string | undefined {
  if (!isPlainObject(fields)) return "has no fields";
  for (const [name, field] of Object.entries(fields)) {
    if (!isDeclaredName(name)) return `has a field named ${JSON.stringify(name)}`;
    const problem = formProblem(field);
    if (problem) return `has a field, ${name}, which ${problem}`;
  }
  return undefined;
}

/**
 * A copy of a value in its form, with only the declared fields; undefined when it does not have
 * the form. It never copies a name that comes from the value.
 */
export function takeForm(form: Form, value: unknown): Value | undefined {
  switch (form.type) {
    case "text":
      return typeof value === "string" &&
        value.isWellFormed() &&
        // The second length is the exact one, and counting it is slow on a long text.
        value.length <= form.max * 2 &&
        [...value].length <= form.max &&
        (!form.pattern || new RegExp(`^(?:${form.pattern.source})$`, "u").test(value))
        ? value
        : undefined;
    case "choice":
      return typeof value === "string" && form.of.includes(value) ? value : undefined;
    case "integer":
      return typeof value === "number" &&
        Number.isSafeInteger(value) &&
        value >= form.least &&
        value <= form.most
        ? value
        : undefined;
    case "boolean":
      return typeof value === "boolean" ? value : undefined;
    case "bytes":
      return typeof value === "string" && decodeBase64url(value)?.length === form.length
        ? value
        : undefined;
    case "list": {
      if (!Array.isArray(value) || value.length > form.max) return undefined;
      const items = Array.from(value, (item) => takeForm(form.of, item));
      return items.includes(undefined) ? undefined : (items as Value[]);
    }
    case "object":
      return takeFields(form.fields, value);
  }
}

/** The declared fields of a value; undefined when one is missing or does not have its form. */
export function takeFields(
  fields: Fields,
  value: unknown,
): { readonly [name: string]: Value } | undefined {
  if (!isPlainObject(value)) return undefined;
  const taken: Record<string, Value> = {};
  for (const [name, field] of Object.entries(fields)) {
    const given = Object.hasOwn(value, name) ? value[name] : undefined;
    if (given === undefined && field.optional) continue;
    const item = takeForm(field, given);
    if (item === undefined) return undefined;
    taken[name] = item;
  }
  return taken;
}
