/**
 * The subset of YAML that Codeman's settings and a repository's workflow files use, read without a
 * dependency: block mappings and lists, lists of scalars in brackets, plain, quoted and block
 * scalars, anchors and aliases, and `#` comments. Anything else is an error that names its line,
 * so a text never means something other than what it looks like, and whatever it accepts means
 * the same in YAML. Scalars are kept as text: what they mean is the reader's to decide.
 */

/** A value, with the line it starts on (1-based). Scalars are kept as text. */
export type YamlNode =
  | { kind: "scalar"; line: number; text: string }
  | { kind: "list"; line: number; items: YamlNode[] }
  | { kind: "map"; line: number; entries: YamlEntry[] };

export interface YamlEntry {
  key: string;
  line: number;
  value: YamlNode;
}

export type YamlMap = Extract<YamlNode, { kind: "map" }>;

export type ParsedYaml = { ok: true; value: YamlMap } | { ok: false; line: number; error: string };

interface Line {
  number: number;
  /** The line as it is, without its line break. */
  raw: string;
  indent: number;
  /** The line without its indentation, or the rest of a list item's line after its dash. */
  text: string;
  /** Empty, or only a comment. */
  blank: boolean;
  /** Its indentation holds a tab. */
  tab: boolean;
}

class YamlError extends Error {
  readonly line: number;

  constructor(line: number, message: string) {
    super(message);
    this.line = line;
  }
}

/**
 * A key: plain, starting with a letter or `_`, of letters, digits, `_`, `-` and `.`, as workflow
 * keys and settings are; or quoted.
 */
const KEY = /^([A-Za-z_][A-Za-z0-9_.-]*|"[^"\\]*"|'[^']*'):(?:\s+(.*))?$/;
/** A list item: a dash, then a space or the end of the line. */
const ITEM = /^-(?:\s|$)/;
/** An anchor or alias name: no spaces, and none of the flow indicators. */
const ANCHOR = /^([&*])([^\s,[\]{}]+)(?:\s+|$)/;

/** Parses a text whose top level is a mapping; an empty text is an empty one. */
export function parseYaml(text: string): ParsedYaml {
  const lines: Line[] = text.split(/\r?\n/).map((raw, index) => {
    const content = raw.trimStart();
    const indentation = raw.slice(0, raw.length - content.length);
    const blank = content.trim() === "" || content.startsWith("#");
    return {
      number: index + 1,
      raw,
      indent: indentation.length,
      text: content.trimEnd(),
      blank,
      tab: indentation.includes("\t"),
    };
  });
  try {
    const reader = new Reader(lines);
    const value = reader.mapping(0);
    const rest = reader.peek();
    if (rest) throw new YamlError(rest.number, "unexpected indentation.");
    return { ok: true, value };
  } catch (error) {
    if (error instanceof YamlError) return { ok: false, line: error.line, error: error.message };
    throw error;
  }
}

class Reader {
  readonly #lines: Line[];
  readonly #anchors = new Map<string, YamlNode>();
  #next = 0;

  constructor(lines: Line[]) {
    this.#lines = lines;
  }

  /** The next line that holds something, past empty lines and comments. */
  peek(): Line | undefined {
    while (this.#lines[this.#next]?.blank) this.#next++;
    const line = this.#lines[this.#next];
    if (line?.tab) throw new YamlError(line.number, "indent with spaces, not tabs.");
    return line;
  }

  /** The `key: value` lines at `indent`, and what is nested under them. */
  mapping(indent: number): YamlMap {
    const map: YamlMap = { kind: "map", line: this.peek()?.number ?? 1, entries: [] };
    for (let line = this.peek(); line && line.indent >= indent; line = this.peek()) {
      if (line.indent > indent) throw new YamlError(line.number, "unexpected indentation.");
      if (line.text.startsWith("<<:")) {
        throw new YamlError(line.number, "merge keys (`<<`) are not read: repeat the entries.");
      }
      const match = KEY.exec(line.text);
      if (!match?.[1] || ITEM.test(line.text)) {
        throw new YamlError(line.number, "expected `name: value`.");
      }
      const key = unquoteKey(match[1]);
      if (map.entries.some((entry) => entry.key === key)) {
        throw new YamlError(line.number, `\`${key}\` appears twice.`);
      }
      this.#next++;
      map.entries.push({ key, line: line.number, value: this.#value(key, line, match[2] ?? "") });
    }
    return map;
  }

  /** A key's value: on its line, or the block nested under it. */
  #value(key: string, line: Line, text: string): YamlNode {
    const { anchor, rest } = this.#properties(line.number, text);
    if (rest.startsWith("*")) return this.#alias(line.number, rest, anchor);
    let node: YamlNode;
    if (rest === "" || rest.startsWith("#")) {
      const child = this.peek();
      if (child && child.indent > line.indent) {
        node = ITEM.test(child.text) ? this.#list(child.indent) : this.mapping(child.indent);
      } else if (child && child.indent === line.indent && ITEM.test(child.text)) {
        // YAML lets a list sit at its key's indentation.
        node = this.#list(child.indent);
      } else {
        node = { kind: "scalar", line: line.number, text: "" };
      }
    } else if (rest.startsWith("|") || rest.startsWith(">")) {
      node = this.#block(line, rest);
    } else if (rest.startsWith("[")) {
      node = flowList(key, line.number, rest);
    } else if (/^\{\s*\}\s*(?:#.*)?$/.test(rest)) {
      // `{}`, as in `permissions: {}`: an empty mapping.
      node = { kind: "map", line: line.number, entries: [] };
    } else if (rest.startsWith("{")) {
      throw new YamlError(
        line.number,
        `the value of \`${key}\` is in braces, which Codeman does not read: write each \`name: value\` on its own line, indented under \`${key}:\`.`,
      );
    } else {
      const value = scalar(rest);
      if (value === undefined) {
        throw new YamlError(line.number, `the value of \`${key}\` is not a plain value.`);
      }
      node = { kind: "scalar", line: line.number, text: value };
    }
    if (anchor) this.#anchors.set(anchor, node);
    return node;
  }

  /** An anchor before a value, which it names; tags are refused. */
  #properties(line: number, text: string): { anchor?: string; rest: string } {
    if (text.startsWith("!")) throw new YamlError(line, "tags (`!`) are not read.");
    const match = ANCHOR.exec(text);
    if (!match?.[2] || match[1] !== "&") return { rest: text };
    const rest = text.slice(match[0].length);
    if (rest.startsWith("!")) throw new YamlError(line, "tags (`!`) are not read.");
    if (rest.startsWith("*")) throw new YamlError(line, "an alias cannot have an anchor.");
    return { anchor: match[2], rest };
  }

  /** `*name`: the value the anchor of that name holds, then only a comment. */
  #alias(line: number, text: string, anchor: string | undefined): YamlNode {
    if (anchor) throw new YamlError(line, "an alias cannot have an anchor.");
    const match = ANCHOR.exec(text);
    const name = match?.[2];
    if (!match || !name) throw new YamlError(line, "expected an alias name after `*`.");
    const rest = text.slice(match[0].length);
    if (rest !== "" && !rest.startsWith("#")) {
      throw new YamlError(line, `expected only a comment after \`*${name}\`.`);
    }
    const node = this.#anchors.get(name);
    if (!node) throw new YamlError(line, `\`*${name}\` names no anchor before it.`);
    return node;
  }

  /** The `- item` lines at `indent`. An item is a scalar, an alias, or a mapping on its line. */
  #list(indent: number): YamlNode {
    const list: YamlNode = { kind: "list", line: this.peek()?.number ?? 1, items: [] };
    for (let line = this.peek(); line && line.indent >= indent; line = this.peek()) {
      if (line.indent > indent) throw new YamlError(line.number, "unexpected indentation.");
      if (!ITEM.test(line.text)) break;
      const after = line.text.slice(1);
      const content = after.trimStart();
      if (content === "" || content.startsWith("#")) {
        throw new YamlError(line.number, "expected a value after `-`, on the same line.");
      }
      if (ITEM.test(content) || content.startsWith("[")) {
        throw new YamlError(line.number, "a list item cannot be a list.");
      }
      const { anchor, rest } = this.#properties(line.number, content);
      if (rest.startsWith("*")) {
        this.#next++;
        list.items.push(this.#alias(line.number, rest, anchor));
        continue;
      }
      if (anchor && rest === "") {
        throw new YamlError(line.number, "expected a value after the anchor, on the same line.");
      }
      if (KEY.test(rest)) {
        // The item's first key stands where its text starts; the next ones line up with it.
        line.indent += 1 + after.length - rest.length;
        line.text = rest;
        const map = this.mapping(line.indent);
        if (anchor) this.#anchors.set(anchor, map);
        list.items.push(map);
        continue;
      }
      this.#next++;
      const value =
        rest.startsWith("|") || rest.startsWith(">") || rest.startsWith("{")
          ? undefined
          : scalar(rest);
      if (value === undefined) {
        throw new YamlError(line.number, "a list item is not a plain value.");
      }
      const node: YamlNode = { kind: "scalar", line: line.number, text: value };
      if (anchor) this.#anchors.set(anchor, node);
      list.items.push(node);
    }
    return list;
  }

  /**
   * A block scalar, `|` (literal) or `>` (folded), with its chomping (`-` strips the final line
   * breaks, `+` keeps them all) and an optional indentation digit: the lines below `line` that are
   * empty or indented further than it.
   */
  #block(line: Line, header: string): YamlNode {
    const match = /^([|>])([-+]?)([1-9]?)([-+]?)(?:\s+#.*)?\s*$/.exec(header);
    if (!match || (match[2] && match[4])) {
      throw new YamlError(line.number, "expected `|` or `>`, then `-` or `+` and a digit.");
    }
    const folded = match[1] === ">";
    const chomping = match[2] || match[4];
    const explicit = match[3] ? line.indent + Number(match[3]) : undefined;
    const lines: string[] = [];
    let indent = explicit;
    for (let index = this.#next; index < this.#lines.length; index++) {
      const raw = this.#lines[index]?.raw ?? "";
      if (raw.trim() === "") {
        lines.push(raw);
        continue;
      }
      const spaces = raw.length - raw.replace(/^ +/, "").length;
      indent ??= spaces;
      if (spaces < indent || indent <= line.indent) break;
      lines.push(raw);
    }
    // Trailing empty lines belong to the block only for its chomping; the next node starts after.
    let used = lines.length;
    while (used > 0 && (lines[used - 1] ?? "").trim() === "") used--;
    const content = lines.slice(0, used).map((raw) => raw.slice(indent ?? 0));
    const trailing = lines.length - used;
    this.#next += lines.length;
    let text = folded ? fold(content) : content.join("\n");
    if (content.length === 0) text = "";
    else if (chomping === "+") text += "\n".repeat(1 + trailing);
    else if (chomping !== "-") text += "\n";
    return { kind: "scalar", line: line.number, text };
  }
}

/**
 * Folds a `>` block's lines: a line break between two lines becomes a space, each empty line a
 * line break, and lines indented further than the block keep their breaks.
 */
function fold(lines: readonly string[]): string {
  let text = "";
  let previous: "start" | "text" | "indented" | "empty" = "start";
  let empties = 0;
  for (const line of lines) {
    if (line.trim() === "") {
      empties++;
      continue;
    }
    const indented = /^\s/.test(line);
    if (previous !== "start") {
      if (previous === "text" && !indented && empties === 0) text += " ";
      else text += "\n".repeat(empties + (previous === "text" && !indented ? 0 : 1));
    } else if (empties > 0) {
      text += "\n".repeat(empties);
    }
    text += line;
    previous = indented ? "indented" : "text";
    empties = 0;
  }
  return text;
}

/** `[a, b]`: plain or quoted scalars, then an optional comment. */
function flowList(key: string, line: number, text: string): YamlNode {
  const items: YamlNode[] = [];
  let rest = text.slice(1).trimStart();
  if (rest.startsWith("]")) {
    rest = rest.slice(1);
  } else {
    for (;;) {
      const match = /^(?:("(?:[^"\\]|\\.)*")|('(?:[^']|'')*')|([^,[\]{}"'#]*?))\s*([,\]])\s*/.exec(
        rest,
      );
      const plain = match?.[3];
      const value =
        plain === undefined
          ? match?.[1]
            ? doubleQuoted(match[1].slice(1, -1))
            : match?.[2]?.slice(1, -1).replace(/''/g, "'")
          : plainScalar(plain);
      if (!match || value === undefined || (plain !== undefined && plain === "")) {
        throw new YamlError(line, `an item of \`${key}\` is not a plain value.`);
      }
      items.push({ kind: "scalar", line, text: value });
      rest = rest.slice(match[0].length);
      if (match[4] === "]") break;
    }
  }
  if (!/^\s*(?:#.*)?$/.test(rest)) {
    throw new YamlError(line, `expected only a comment after the list of \`${key}\`.`);
  }
  return { kind: "list", line, items };
}

/**
 * A plain or quoted scalar on one line, with an optional trailing comment; undefined for
 * anything else.
 */
export function scalar(text: string): string | undefined {
  if (text.startsWith('"')) {
    const match = /^"((?:[^"\\]|\\.)*)"\s*(?:#.*)?$/.exec(text);
    return match?.[1] === undefined ? undefined : doubleQuoted(match[1]);
  }
  if (text.startsWith("'")) {
    const match = /^'((?:[^']|'')*)'\s*(?:#.*)?$/.exec(text);
    return match?.[1]?.replace(/''/g, "'");
  }
  return plainScalar(text.replace(/\s+#.*$/, "").trim());
}

const ESCAPES: Record<string, string> = {
  "0": "\0",
  a: "\x07",
  b: "\b",
  t: "\t",
  "\t": "\t",
  n: "\n",
  v: "\v",
  f: "\f",
  r: "\r",
  e: "\x1b",
  " ": " ",
  '"': '"',
  "/": "/",
  "\\": "\\",
  N: "\u0085",
  _: "\u00a0",
  L: "\u2028",
  P: "\u2029",
};

/** A double-quoted scalar's text, its escapes read; undefined for an unknown escape. */
function doubleQuoted(body: string): string | undefined {
  let text = "";
  for (let index = 0; index < body.length; index++) {
    const char = body[index] ?? "";
    if (char !== "\\") {
      text += char;
      continue;
    }
    const code = body[++index] ?? "";
    const known = ESCAPES[code];
    if (known !== undefined) {
      text += known;
      continue;
    }
    const digits = { x: 2, u: 4, U: 8 }[code];
    const hex = digits ? body.slice(index + 1, index + 1 + digits) : "";
    if (!digits || !new RegExp(`^[0-9A-Fa-f]{${digits}}$`).test(hex)) return undefined;
    const point = Number.parseInt(hex, 16);
    if (point > 0x10ffff) return undefined;
    text += String.fromCodePoint(point);
    index += digits;
  }
  return text;
}

/**
 * A plain scalar on one line: it does not start with one of YAML's indicators, and holds no
 * `: ` and no ` #`, which would make it a key or start a comment. `${{ inputs.task }}` is one.
 */
function plainScalar(text: string): string | undefined {
  if (text === "") return undefined;
  if (/^[,[\]{}#&*!|>'"%@`]/.test(text)) return undefined;
  if (/^[-?:](?:\s|$)/.test(text)) return undefined;
  if (/:(?:\s|$)/.test(text) || /\s#/.test(text)) return undefined;
  return text;
}

function unquoteKey(key: string): string {
  return /^["']/.test(key) ? key.slice(1, -1) : key;
}
