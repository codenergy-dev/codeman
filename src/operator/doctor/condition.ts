/**
 * Says what the attribute condition of the jobs' provider answers for a token of GitHub. It reads
 * the part of CEL that docs/installation/setup.md#choose-the-attribute-condition uses, and says
 * that it does not know the rest: a guess would call a wrong condition good.
 */

/** The claims of a token. One that is not here is not known, and neither is what depends on it. */
export type Claims = Readonly<Record<string, string>>;
export type Verdict = "admits" | "refuses" | "unknown";

type Value = string | boolean | readonly Value[] | undefined;

type Expression =
  | { readonly kind: "value"; readonly value: Value }
  | { readonly kind: "claim"; readonly name: string }
  | { readonly kind: "not"; readonly of: Expression }
  | {
      readonly kind: "&&" | "||" | "==" | "!=" | "+" | "in" | "startsWith" | "endsWith";
      readonly left: Expression;
      readonly right: Expression;
    }
  | { readonly kind: "list"; readonly items: readonly Expression[] };

export interface Condition {
  readonly expression: Expression;
}

const TOKEN =
  /\s*(?:('(?:[^'\\\n])*'|"(?:[^"\\\n])*")|([A-Za-z_][A-Za-z0-9_]*)|(&&|\|\||==|!=|[()[\],.+!]))/y;

/**
 * Reads a condition; undefined when it has something else than what is known here. `mapping` is
 * the provider's own, for the conditions that name an attribute instead of a claim.
 */
export function readCondition(text: string, mapping: Claims = {}): Condition | undefined {
  try {
    const reader = new Reader(tokensOf(text), mapping);
    return { expression: reader.whole() };
  } catch (error) {
    if (error instanceof Unknown) return undefined;
    throw error;
  }
}

export function verdictOf({ expression }: Condition, claims: Claims): Verdict {
  const value = evaluate(expression, claims);
  return value === true ? "admits" : value === false ? "refuses" : "unknown";
}

/** The claims in the first part of the condition that refuses a token. */
export function refusedBy({ expression }: Condition, claims: Claims): string[] {
  const part = partsOf(expression).find((one) => evaluate(one, claims) === false);
  return part ? claimsOf(part) : [];
}

class Unknown extends Error {}

function tokensOf(text: string): string[] {
  const tokens: string[] = [];
  const end = text.trimEnd().length;
  let at = 0;
  while (at < end) {
    TOKEN.lastIndex = at;
    const found = TOKEN.exec(text);
    if (!found) throw new Unknown();
    at = TOKEN.lastIndex;
    tokens.push(found[0].trim());
  }
  return tokens;
}

/** By CEL's precedence: `||`, `&&`, then the relations, which here do not follow one another. */
class Reader {
  readonly #tokens: string[];
  readonly #mapping: Claims;

  constructor(tokens: string[], mapping: Claims) {
    this.#tokens = tokens;
    this.#mapping = mapping;
  }

  whole(): Expression {
    const expression = this.#or();
    if (this.#tokens.length > 0) throw new Unknown();
    return expression;
  }

  #next(token: string): boolean {
    if (this.#tokens[0] !== token) return false;
    this.#tokens.shift();
    return true;
  }

  #need(token: string): void {
    if (!this.#next(token)) throw new Unknown();
  }

  #or(): Expression {
    let left = this.#and();
    while (this.#next("||")) left = { kind: "||", left, right: this.#and() };
    return left;
  }

  #and(): Expression {
    let left = this.#relation();
    while (this.#next("&&")) left = { kind: "&&", left, right: this.#relation() };
    return left;
  }

  #relation(): Expression {
    const left = this.#sum();
    for (const kind of ["==", "!=", "in"] as const) {
      if (this.#next(kind)) return { kind, left, right: this.#sum() };
    }
    return left;
  }

  #sum(): Expression {
    let left = this.#unary();
    while (this.#next("+")) left = { kind: "+", left, right: this.#unary() };
    return left;
  }

  #unary(): Expression {
    return this.#next("!") ? { kind: "not", of: this.#unary() } : this.#member();
  }

  #member(): Expression {
    let left = this.#primary();
    while (this.#next(".")) {
      const kind = this.#tokens.shift();
      if (kind !== "startsWith" && kind !== "endsWith") throw new Unknown();
      this.#need("(");
      left = { kind, left, right: this.#or() };
      this.#need(")");
    }
    return left;
  }

  #primary(): Expression {
    const token = this.#tokens.shift() ?? "";
    if (/^['"]/.test(token)) return { kind: "value", value: token.slice(1, -1) };
    if (token === "true" || token === "false") return { kind: "value", value: token === "true" };
    if (token === "(") {
      const expression = this.#or();
      this.#need(")");
      return expression;
    }
    if (token === "[") return this.#list();
    if (token !== "assertion" && token !== "attribute" && token !== "google") throw new Unknown();
    this.#need(".");
    const name = this.#tokens.shift() ?? "";
    if (!/^[a-z_]+$/.test(name)) throw new Unknown();
    if (token === "assertion") return { kind: "claim", name };
    // Only an attribute that copies a claim is the same as that claim.
    const claim = /^assertion\.([a-z_]+)$/.exec(this.#mapping[`${token}.${name}`] ?? "")?.[1];
    if (!claim) throw new Unknown();
    return { kind: "claim", name: claim };
  }

  #list(): Expression {
    const items: Expression[] = [];
    while (!this.#next("]")) {
      items.push(this.#or());
      if (!this.#next(",")) {
        this.#need("]");
        break;
      }
    }
    return { kind: "list", items };
  }
}

/** The value; undefined when it depends on a claim that is not known, or on other types. */
function evaluate(expression: Expression, claims: Claims): Value {
  switch (expression.kind) {
    case "value":
      return expression.value;
    case "claim":
      return claims[expression.name];
    case "list":
      return expression.items.map((item) => evaluate(item, claims));
    case "not": {
      const value = evaluate(expression.of, claims);
      return typeof value === "boolean" ? !value : undefined;
    }
  }
  const { kind } = expression;
  const left = evaluate(expression.left, claims);
  const right = evaluate(expression.right, claims);
  if (kind === "&&" || kind === "||") {
    // One side may decide alone, as in CEL.
    const decides = kind === "||";
    if (left === decides || right === decides) return decides;
    return typeof left === "boolean" && typeof right === "boolean" ? !decides : undefined;
  }
  if (kind === "in") {
    if (typeof left !== "string" || !Array.isArray(right)) return undefined;
    return right.includes(left) || (right.includes(undefined) ? undefined : false);
  }
  if (typeof left !== "string" || typeof right !== "string") return undefined;
  switch (kind) {
    case "==":
      return left === right;
    case "!=":
      return left !== right;
    case "+":
      return left + right;
    case "startsWith":
      return left.startsWith(right);
    case "endsWith":
      return left.endsWith(right);
  }
}

function partsOf(expression: Expression): Expression[] {
  return expression.kind === "&&"
    ? [...partsOf(expression.left), ...partsOf(expression.right)]
    : [expression];
}

function claimsOf(expression: Expression): string[] {
  switch (expression.kind) {
    case "value":
      return [];
    case "claim":
      return [expression.name];
    case "list":
      return expression.items.flatMap(claimsOf);
    case "not":
      return claimsOf(expression.of);
    default:
      return [...claimsOf(expression.left), ...claimsOf(expression.right)];
  }
}
